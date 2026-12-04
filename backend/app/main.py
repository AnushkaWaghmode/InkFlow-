
import os
import secrets
import asyncio
import logging
import json
import uuid
import math
import re
from contextlib import AsyncExitStack, asynccontextmanager
from datetime import datetime, timedelta, timezone

import jwt
from dotenv import load_dotenv
from pydantic import ValidationError

from fastapi import (
    FastAPI,
    Depends,
    HTTPException,
    Request,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import case, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from .auth import router as auth_router, get_current_user
from .database import engine, Base, get_db, SessionLocal
from .diagram_routes import router as diagram_router
from .ai_routes import router as ai_router
from .diagram_schemas import Diagram
from .room_schemas import RenameRoomRequest, RoomResponse
from .recording_schemas import RecordingResponse, StartRecordingRequest
from . import recording_storage
from . import models


load_dotenv()

logger = logging.getLogger(__name__)
MAX_RECORDING_CHUNK_BYTES = 10 * 1024 * 1024
MAX_RECORDING_BYTES = 1024 * 1024 * 1024
MAX_WEBSOCKET_MESSAGE_BYTES = 2 * 1024 * 1024
WEBM_SIGNATURE = b"\x1A\x45\xDF\xA3"
RECORDING_STALE_AFTER = timedelta(seconds=90)

JWT_SECRET_KEY = os.getenv("JWT_SECRET_KEY")
JWT_ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")


# ==========================================
# APPLICATION CONFIGURATION
# ==========================================

app = FastAPI(
    title="InkFlow API",
    version="1.0.0",
    docs_url="/docs",
    redoc_url="/redoc",
    openapi_url="/openapi.json",
)

app.include_router(auth_router)
app.include_router(diagram_router)
app.include_router(ai_router, dependencies=[Depends(get_current_user)])

def get_cors_origins() -> list[str]:
    """Read exact allowed browser origins from the environment."""
    configured = os.getenv("CORS_ORIGINS", "")
    origins = [origin.strip().rstrip("/") for origin in configured.split(",") if origin.strip()]

    # Keep local development working when CORS_ORIGINS is not configured.
    if not origins:
        origins = [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
        ]

    return origins


CORS_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in os.getenv(
        "CORS_ORIGINS",
        "http://localhost:5173"
    ).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
# Creates missing tables without deleting existing data.
Base.metadata.create_all(bind=engine)


# ==========================================
# JWT VERIFICATION FOR WEBSOCKETS
# ==========================================

def get_user_from_token(token: str, db: Session):
    if not JWT_SECRET_KEY:
        raise HTTPException(
            status_code=500,
            detail="JWT secret is not configured",
        )

    try:
        if JWT_ALGORITHM != "HS256":
            raise HTTPException(
                status_code=500,
                detail="Unsupported JWT signing configuration",
            )

        payload = jwt.decode(
            token,
            JWT_SECRET_KEY,
            algorithms=["HS256"],
            options={"require": ["exp", "sub", "iat"]},
        )

        subject = payload.get("sub")

        if not isinstance(subject, str) or not subject.isdigit():
            raise ValueError("Invalid token subject")

        user_id = int(subject)

    except (jwt.InvalidTokenError, TypeError, ValueError):
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired token",
        )

    user = db.query(models.User).filter(
        models.User.id == user_id
    ).first()

    if not user:
        raise HTTPException(
            status_code=401,
            detail="User not found",
        )

    return user


# ==========================================
# WEBSOCKET CONNECTION MANAGER
# ==========================================

class ConnectionManager:

    def __init__(self):
        self.rooms = {}
        self.user_data = {}
        self.closing_rooms = set()

    async def connect(
        self,
        room_id,
        websocket,
        user_id,
        username,
        color,
        role,
    ):
        if room_id in self.closing_rooms:
            await websocket.close(
                code=1008,
                reason="Room is unavailable",
            )
            return False

        # The endpoint accepts the socket before authentication.
        # This method registers only authenticated connections.
        self.rooms.setdefault(room_id, []).append(websocket)

        self.user_data[websocket] = {
            "user_id": user_id,
            "username": username,
            "color": color,
            "role": role,
        }

        return True

    def is_closing(self, room_id):
        return room_id in self.closing_rooms

    async def close_room(self, room_id):
        self.closing_rooms.add(room_id)

        for websocket in list(self.rooms.get(room_id, [])):
            try:
                await websocket.close(
                    code=1008,
                    reason="Room deleted",
                )
            except Exception:
                pass

            self.disconnect(room_id, websocket)

    def allow_room_connections(self, room_id):
        self.closing_rooms.discard(room_id)

    def disconnect(self, room_id, websocket):
        if room_id in self.rooms:
            if websocket in self.rooms[room_id]:
                self.rooms[room_id].remove(websocket)

            if not self.rooms[room_id]:
                del self.rooms[room_id]

        self.user_data.pop(websocket, None)

    def get_users(self, room_id):
        users = []

        for connection in self.rooms.get(room_id, []):
            user = self.user_data.get(connection)

            if user:
                users.append(user)

        return users

    async def broadcast(self, room_id, message, sender=None):
        connections = list(self.rooms.get(room_id, []))
        removed_stale_connection = False

        for connection in connections:
            if connection == sender:
                continue

            try:
                await connection.send_json(message)
            except Exception:
                self.disconnect(room_id, connection)
                removed_stale_connection = True

        if removed_stale_connection and message.get("type") != "presence":
            await self.broadcast_presence(room_id)

    async def broadcast_presence(self, room_id):
        await self.broadcast(
            room_id,
            {
                "type": "presence",
                "users": self.get_users(room_id),
            },
        )


manager = ConnectionManager()

_recording_locks = {}
_recording_lock_references = {}


@asynccontextmanager
async def recording_lock(recording_id: str):
    if recording_id not in _recording_locks:
        _recording_locks[recording_id] = asyncio.Lock()

    _recording_lock_references[recording_id] = (
        _recording_lock_references.get(recording_id, 0) + 1
    )

    lock = _recording_locks[recording_id]

    try:
        async with lock:
            yield
    finally:
        remaining = _recording_lock_references[recording_id] - 1

        if remaining == 0:
            _recording_lock_references.pop(recording_id, None)
            _recording_locks.pop(recording_id, None)
        else:
            _recording_lock_references[recording_id] = remaining


# Serializes diagram/clear revision checks for each room in this backend
# process. The database room-row lock below additionally protects the
# transaction when the database supports SELECT ... FOR UPDATE.
_room_diagram_locks = {}


def get_room_diagram_lock(room_id: str):
    if room_id not in _room_diagram_locks:
        _room_diagram_locks[room_id] = asyncio.Lock()

    return _room_diagram_locks[room_id]


def get_latest_diagram_state(db: Session, room_id: str):
    """
    Return (revision, diagram) from the latest diagram or clear event.
    DrawingEvent.id is used as the monotonically increasing revision.
    """
    latest_event = (
        db.query(models.DrawingEvent)
        .filter(
            models.DrawingEvent.room_id == room_id,
            models.DrawingEvent.event_type.in_(["diagram", "clear"]),
        )
        .order_by(models.DrawingEvent.id.desc())
        .first()
    )

    if not latest_event:
        return 0, {"nodes": [], "edges": []}

    if latest_event.event_type == "clear":
        return latest_event.id, {"nodes": [], "edges": []}

    return (
        latest_event.id,
        (latest_event.payload or {}).get(
            "diagram",
            {"nodes": [], "edges": []},
        ),
    )


def get_diagram_history_metadata(data, event_type: str, user_id: str):
    history_action = data.get("history_action")
    history_id = data.get("history_id")

    if history_action is None and history_id is None:
        return {"user_id": str(user_id)}

    allowed_actions = {"edit", "undo", "redo"}

    if event_type == "clear":
        allowed_actions = {"undo"}

    if (
        not isinstance(history_action, str)
        or history_action not in allowed_actions
        or not isinstance(history_id, str)
        or not history_id
        or len(history_id) > 100
    ):
        raise ValueError("Invalid diagram history metadata")

    return {
        "user_id": str(user_id),
        "history_action": history_action,
        "history_id": history_id,
    }


def get_diagram_state_at_revision(db: Session, room_id: str, revision: int):
    """Load the exact diagram snapshot a client based its edit on."""
    if revision == 0:
        return {"nodes": [], "edges": []}

    event = (
        db.query(models.DrawingEvent)
        .filter(
            models.DrawingEvent.room_id == room_id,
            models.DrawingEvent.id == revision,
            models.DrawingEvent.event_type.in_(["diagram", "clear"]),
        )
        .first()
    )

    if not event:
        return None

    if event.event_type == "clear":
        return {"nodes": [], "edges": []}

    return (event.payload or {}).get("diagram")


def merge_entity_collection(
    base_items,
    current_items,
    incoming_items,
    collection_name,
):
    """Three-way merge nodes/edges by ID, detecting property-level conflicts."""
    base = {item["id"]: item for item in base_items}
    current = {item["id"]: item for item in current_items}
    incoming = {item["id"]: item for item in incoming_items}

    merged = dict(current)
    conflicts = []

    for item_id in set(base) | set(incoming):
        before = base.get(item_id)
        proposed = incoming.get(item_id)
        latest = current.get(item_id)

        if before is None:
            if proposed is None:
                continue

            if latest is None:
                merged[item_id] = proposed
            elif latest != proposed:
                conflicts.append(
                    f"{collection_name} '{item_id}' was created differently"
                )

            continue

        if proposed is None:
            if latest is None:
                continue

            if latest == before:
                merged.pop(item_id, None)
            else:
                conflicts.append(
                    f"{collection_name} '{item_id}' was changed while being deleted"
                )

            continue

        if latest is None:
            if proposed != before:
                conflicts.append(
                    f"{collection_name} '{item_id}' was deleted while being edited"
                )

            continue

        merged_item = dict(latest)

        for field in set(before) | set(proposed) | set(latest):
            base_value = before.get(field)
            proposed_value = proposed.get(field)
            latest_value = latest.get(field)

            local_changed = proposed_value != base_value
            remote_changed = latest_value != base_value

            if (
                local_changed
                and remote_changed
                and proposed_value != latest_value
            ):
                conflicts.append(
                    f"{collection_name} '{item_id}' property '{field}' changed in both sessions"
                )
            elif local_changed:
                if field in proposed:
                    merged_item[field] = proposed_value
                else:
                    merged_item.pop(field, None)

        merged[item_id] = merged_item

    ordered_ids = [
        item["id"]
        for item in current_items
        if item["id"] in merged
    ]

    ordered_ids.extend(
        item_id
        for item_id in merged
        if item_id not in set(ordered_ids)
    )

    return [merged[item_id] for item_id in ordered_ids], conflicts


def merge_diagram_snapshots(base_diagram, current_diagram, incoming_diagram):
    """Three-way merge a submitted full diagram against its original base."""
    base_diagram = base_diagram or {}
    current_diagram = current_diagram or {}
    incoming_diagram = incoming_diagram or {}

    merged = dict(current_diagram)
    conflicts = []

    for field in ("title", "diagram_type"):
        base_value = base_diagram.get(field)
        incoming_value = incoming_diagram.get(field)
        current_value = current_diagram.get(field)

        incoming_changed = incoming_value != base_value
        current_changed = current_value != base_value

        if (
            incoming_changed
            and current_changed
            and incoming_value != current_value
        ):
            conflicts.append(
                f"diagram property '{field}' changed in both sessions"
            )
        elif incoming_changed:
            merged[field] = incoming_value

    for collection_name in ("nodes", "edges"):
        merged_items, collection_conflicts = merge_entity_collection(
            base_diagram.get(collection_name, []),
            current_diagram.get(collection_name, []),
            incoming_diagram.get(collection_name, []),
            collection_name[:-1],
        )

        merged[collection_name] = merged_items
        conflicts.extend(collection_conflicts)

    return merged, conflicts


# ==========================================
# BASIC ROUTES
# ==========================================

@app.get("/")
def root():
    return {
        "message": "Welcome to InkFlow API",
    }


@app.get("/health")
def health_check():
    """Render health check; verify both the API process and database."""
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except Exception:
        logger.exception("Health check database connection failed")
        raise HTTPException(status_code=503, detail="Database unavailable")

    return {"status": "ok", "database": "connected"}


def serialize_room(room: models.Room, role: str):
    return {
        "room_id": room.room_code,
        "title": room.title,
        "role": role,
        "created_at": room.created_at,
        "last_edited_at": room.last_edited_at,
    }


def touch_room(db: Session, room_code: str):
    room = db.query(models.Room).filter(
        models.Room.room_code == room_code
    ).first()

    if room:
        room.last_edited_at = datetime.now(timezone.utc)


# ==========================================
# CREATE ROOM
# CREATOR BECOMES OWNER
# ==========================================

@app.post("/rooms")
def create_room(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    room_code = "INK-" + secrets.token_hex(8).upper()

    while (
        manager.is_closing(room_code)
        or db.query(models.Room).filter(
            models.Room.room_code == room_code
        ).first()
    ):
        room_code = "INK-" + secrets.token_hex(8).upper()

    new_room = models.Room(
        room_code=room_code,
    )

    try:
        db.add(new_room)
        db.flush()

        owner_membership = models.RoomMember(
            room_code=room_code,
            user_id=current_user.id,
            role="owner",
        )

        db.add(owner_membership)

        db.commit()
        db.refresh(new_room)

    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to create room",
        )

    return {
        "message": "Room created successfully",
        **serialize_room(new_room, "owner"),
        "created_by": current_user.username,
    }


@app.get("/rooms", response_model=list[RoomResponse])
def list_rooms(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    memberships = (
        db.query(models.Room, models.RoomMember)
        .join(
            models.RoomMember,
            models.RoomMember.room_code == models.Room.room_code,
        )
        .filter(models.RoomMember.user_id == current_user.id)
        .order_by(
            models.Room.last_edited_at.desc(),
            models.Room.id.desc(),
        )
        .all()
    )

    return [
        serialize_room(room, membership.role)
        for room, membership in memberships
    ]


@app.get("/rooms/{room_id}", response_model=RoomResponse)
def get_room(
    room_id: str,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    normalized_room_id = room_id.strip().upper()

    result = (
        db.query(models.Room, models.RoomMember)
        .join(
            models.RoomMember,
            models.RoomMember.room_code == models.Room.room_code,
        )
        .filter(
            models.Room.room_code == normalized_room_id,
            models.RoomMember.user_id == current_user.id,
        )
        .first()
    )

    if not result:
        raise HTTPException(status_code=404, detail="Room not found")

    room, membership = result

    return serialize_room(room, membership.role)


@app.patch("/rooms/{room_id}", response_model=RoomResponse)
def rename_room(
    room_id: str,
    data: RenameRoomRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    normalized_room_id = room_id.strip().upper()

    result = (
        db.query(models.Room, models.RoomMember)
        .join(
            models.RoomMember,
            models.RoomMember.room_code == models.Room.room_code,
        )
        .filter(
            models.Room.room_code == normalized_room_id,
            models.RoomMember.user_id == current_user.id,
        )
        .first()
    )

    if not result:
        raise HTTPException(status_code=404, detail="Room not found")

    room, membership = result

    if membership.role != "owner":
        raise HTTPException(
            status_code=403,
            detail="Only the room owner can rename it",
        )

    room.title = data.title
    room.last_edited_at = datetime.now(timezone.utc)

    db.commit()
    db.refresh(room)

    return serialize_room(room, membership.role)


def serialize_recording(recording: models.BoardRecording, username: str):
    return {
        "id": recording.id,
        "room_id": recording.room_code,
        "user_id": recording.user_id,
        "username": username,
        "title": recording.title,
        "status": recording.status,
        "content_type": recording.content_type,
        "started_at": recording.started_at,
        "last_chunk_at": recording.last_chunk_at,
        "stopped_at": recording.stopped_at,
        "chunk_count": recording.chunk_count,
        "size_bytes": recording.size_bytes,
    }


def find_recording_for_member(
    db: Session,
    recording_id: str,
    user_id: int,
    *,
    lock: bool = False,
):
    query = (
        db.query(models.BoardRecording, models.User.username)
        .join(
            models.RoomMember,
            models.RoomMember.room_code == models.BoardRecording.room_code,
        )
        .join(
            models.User,
            models.User.id == models.BoardRecording.user_id,
        )
        .filter(
            models.BoardRecording.id == recording_id,
            models.RoomMember.user_id == user_id,
        )
    )

    if lock:
        query = query.with_for_update(of=models.BoardRecording)

    return query.first()


@app.get(
    "/rooms/{room_id}/recordings",
    response_model=list[RecordingResponse],
)
def list_room_recordings(
    room_id: str,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    normalized_room_id = room_id.strip().upper()

    membership = db.query(models.RoomMember).filter(
        models.RoomMember.room_code == normalized_room_id,
        models.RoomMember.user_id == current_user.id,
    ).first()

    if not membership:
        raise HTTPException(status_code=404, detail="Room not found")

    now = datetime.now(timezone.utc)
    stale_before = now - RECORDING_STALE_AFTER

    recordings = (
        db.query(models.BoardRecording, models.User.username)
        .join(
            models.User,
            models.User.id == models.BoardRecording.user_id,
        )
        .filter(models.BoardRecording.room_code == normalized_room_id)
        .order_by(models.BoardRecording.started_at.desc())
        .all()
    )

    changed = False
    result = []

    for recording, username in recordings:
        last_chunk_at = recording.last_chunk_at

        if last_chunk_at.tzinfo is None:
            last_chunk_at = last_chunk_at.replace(tzinfo=timezone.utc)

        if (
            recording.status == "recording"
            and last_chunk_at < stale_before
        ):
            recording.status = "interrupted"
            recording.stopped_at = now
            changed = True

        result.append(serialize_recording(recording, username))

    if changed:
        db.commit()

    return result


@app.post(
    "/rooms/{room_id}/recordings",
    response_model=RecordingResponse,
)
def start_room_recording(
    room_id: str,
    data: StartRecordingRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    normalized_room_id = room_id.strip().upper()

    if manager.is_closing(normalized_room_id):
        raise HTTPException(status_code=404, detail="Room not found")

    room = db.query(models.Room).filter(
        models.Room.room_code == normalized_room_id
    ).with_for_update().first()

    if not room:
        raise HTTPException(status_code=404, detail="Room not found")

    membership = db.query(models.RoomMember).filter(
        models.RoomMember.room_code == normalized_room_id,
        models.RoomMember.user_id == current_user.id,
    ).first()

    if not membership:
        raise HTTPException(status_code=404, detail="Room not found")

    stale_before = datetime.now(timezone.utc) - RECORDING_STALE_AFTER

    existing_recordings = db.query(models.BoardRecording).filter(
        models.BoardRecording.room_code == normalized_room_id,
        models.BoardRecording.user_id == current_user.id,
        models.BoardRecording.status == "recording",
    ).all()

    for existing in existing_recordings:
        last_chunk_at = existing.last_chunk_at

        if last_chunk_at.tzinfo is None:
            last_chunk_at = last_chunk_at.replace(tzinfo=timezone.utc)

        if last_chunk_at >= stale_before:
            raise HTTPException(
                status_code=409,
                detail="You already have a recording in progress",
            )

        existing.status = "interrupted"
        existing.stopped_at = datetime.now(timezone.utc)

    requested_content_type = data.content_type.strip().lower()
    allowed_recording_types = {
        "video/webm",
        "video/webm;codecs=vp8",
        "video/webm;codecs=vp9",
    }

    if requested_content_type not in allowed_recording_types:
        raise HTTPException(
            status_code=415,
            detail="Only WebM recordings are supported",
        )

    recording = models.BoardRecording(
        id=str(uuid.uuid4()),
        room_code=normalized_room_id,
        user_id=current_user.id,
        title=f"{room.title} recording"[:60],
        status="recording",
        content_type="video/webm",
    )

    try:
        recording_storage.prepare_recording(recording.id)

        db.add(recording)
        db.commit()
        db.refresh(recording)

    except Exception:
        db.rollback()
        recording_storage.remove_recording_files(recording.id)

        logger.exception("Unable to create board recording metadata")

        raise HTTPException(
            status_code=500,
            detail="Unable to start recording",
        )

    return serialize_recording(recording, current_user.username)


@app.put("/recordings/{recording_id}/chunks/{chunk_index}")
async def upload_recording_chunk(
    recording_id: str,
    chunk_index: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    if chunk_index < 0 or chunk_index > 99_999_999:
        raise HTTPException(
            status_code=422,
            detail="Invalid recording chunk index",
        )

    content_length = request.headers.get("content-length")

    if content_length:
        try:
            if int(content_length) > MAX_RECORDING_CHUNK_BYTES:
                raise HTTPException(
                    status_code=413,
                    detail="Recording chunk is too large",
                )
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail="Invalid content length",
            )

    async with recording_lock(recording_id):
        result = find_recording_for_member(
            db,
            recording_id,
            current_user.id,
            lock=True,
        )

        if not result:
            raise HTTPException(
                status_code=404,
                detail="Recording not found",
            )

        recording, _ = result

        if recording.user_id != current_user.id:
            raise HTTPException(
                status_code=403,
                detail="Only the recorder can upload chunks",
            )

        if recording.status != "recording":
            raise HTTPException(
                status_code=409,
                detail="Recording is no longer active",
            )

        if chunk_index < recording.chunk_count:
            return {
                "accepted": True,
                "duplicate": True,
                "chunk_count": recording.chunk_count,
            }

        if chunk_index != recording.chunk_count:
            raise HTTPException(
                status_code=409,
                detail="Recording chunks must be uploaded in order",
            )

        request_type = (
            request.headers.get("content-type", "")
            .split(";")[0]
            .strip()
            .lower()
        )

        if request_type != "video/webm" or recording.content_type != "video/webm":
            raise HTTPException(
                status_code=415,
                detail="Recording chunks must use the WebM media type",
            )

        target = recording_storage.chunk_path(recording_id, chunk_index)
        target.parent.mkdir(parents=True, exist_ok=True)

        temporary = target.with_name(f"{target.name}.uploading")
        chunk_bytes = 0
        first_bytes = bytearray()

        try:
            with temporary.open("wb") as output:
                async for body_part in request.stream():
                    if not body_part:
                        continue

                    if len(first_bytes) < len(WEBM_SIGNATURE):
                        needed = len(WEBM_SIGNATURE) - len(first_bytes)
                        first_bytes.extend(body_part[:needed])

                    chunk_bytes += len(body_part)

                    if chunk_bytes > MAX_RECORDING_CHUNK_BYTES:
                        raise HTTPException(
                            status_code=413,
                            detail="Recording chunk is too large",
                        )

                    if recording.size_bytes + chunk_bytes > MAX_RECORDING_BYTES:
                        raise HTTPException(
                            status_code=413,
                            detail="Recording exceeds the storage limit",
                        )

                    output.write(body_part)

                output.flush()
                os.fsync(output.fileno())

            if chunk_bytes == 0:
                raise HTTPException(
                    status_code=400,
                    detail="Recording chunk is empty",
                )

            # MediaRecorder's first WebM chunk contains the EBML signature.
            # Subsequent chunks are continuation data and must not be checked
            # for a new container header.
            if chunk_index == 0 and bytes(first_bytes) != WEBM_SIGNATURE:
                raise HTTPException(
                    status_code=415,
                    detail="Uploaded data is not a valid WebM recording",
                )

            os.replace(temporary, target)

            recording.chunk_count += 1
            recording.size_bytes += chunk_bytes
            recording.last_chunk_at = datetime.now(timezone.utc)

            db.commit()

        except HTTPException:
            db.rollback()
            temporary.unlink(missing_ok=True)
            raise

        except Exception:
            db.rollback()
            temporary.unlink(missing_ok=True)
            target.unlink(missing_ok=True)

            logger.exception("Unable to persist board recording chunk")

            raise HTTPException(
                status_code=500,
                detail="Unable to save recording chunk",
            )

        return {
            "accepted": True,
            "duplicate": False,
            "chunk_count": recording.chunk_count,
        }


@app.post(
    "/recordings/{recording_id}/stop",
    response_model=RecordingResponse,
)
async def stop_room_recording(
    recording_id: str,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    async with recording_lock(recording_id):
        result = find_recording_for_member(
            db,
            recording_id,
            current_user.id,
            lock=True,
        )

        if not result:
            raise HTTPException(
                status_code=404,
                detail="Recording not found",
            )

        recording, username = result

        if recording.user_id != current_user.id:
            raise HTTPException(
                status_code=403,
                detail="Only the recorder can stop this recording",
            )

        if recording.status == "ready":
            return serialize_recording(recording, username)

        if recording.status != "recording":
            raise HTTPException(
                status_code=409,
                detail="Recording is no longer active",
            )

        if recording.chunk_count == 0:
            recording.status = "failed"
            recording.stopped_at = datetime.now(timezone.utc)
            db.commit()

            raise HTTPException(
                status_code=409,
                detail="No recording data was captured",
            )

        try:
            media = recording_storage.media_path(recording_id)

            if media.exists():
                actual_size = media.stat().st_size
            else:
                _, actual_size = recording_storage.assemble_recording(
                    recording_id,
                    recording.chunk_count,
                )

            recording.size_bytes = actual_size
            recording.status = "ready"
            recording.stopped_at = datetime.now(timezone.utc)

            db.commit()
            db.refresh(recording)

        except Exception:
            db.rollback()

            logger.exception("Unable to finalize board recording")

            raise HTTPException(
                status_code=500,
                detail="Unable to finalize recording",
            )

        return serialize_recording(recording, username)


@app.post(
    "/recordings/{recording_id}/interrupt",
    response_model=RecordingResponse,
)
def interrupt_room_recording(
    recording_id: str,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    result = find_recording_for_member(
        db,
        recording_id,
        current_user.id,
        lock=True,
    )

    if not result:
        raise HTTPException(
            status_code=404,
            detail="Recording not found",
        )

    recording, username = result

    if recording.user_id != current_user.id:
        raise HTTPException(
            status_code=403,
            detail="Only the recorder can interrupt this recording",
        )

    if recording.status == "recording":
        recording.status = "interrupted"
        recording.stopped_at = datetime.now(timezone.utc)

        db.commit()
        db.refresh(recording)

    return serialize_recording(recording, username)


def recording_media_response(
    recording_id: str,
    user_id: int,
    db: Session,
):
    result = find_recording_for_member(
        db,
        recording_id,
        user_id,
    )

    if not result:
        raise HTTPException(
            status_code=404,
            detail="Recording not found",
        )

    recording, _ = result

    if recording.status == "recording":
        last_chunk_at = recording.last_chunk_at

        if last_chunk_at.tzinfo is None:
            last_chunk_at = last_chunk_at.replace(tzinfo=timezone.utc)

        if last_chunk_at >= datetime.now(timezone.utc) - RECORDING_STALE_AFTER:
            raise HTTPException(
                status_code=409,
                detail="Recording is still in progress",
            )

        recording.status = "interrupted"
        recording.stopped_at = datetime.now(timezone.utc)
        db.commit()

    if recording.status not in ("ready", "interrupted"):
        raise HTTPException(
            status_code=409,
            detail="Recording is not available for playback",
        )

    try:
        media = recording_storage.media_path(recording_id)

        if not media.exists():
            if recording.chunk_count == 0:
                raise HTTPException(
                    status_code=404,
                    detail="Recording has no playable data",
                )

            _, actual_size = recording_storage.assemble_recording(
                recording_id,
                recording.chunk_count,
            )

            recording.size_bytes = actual_size
            db.commit()

    except HTTPException:
        raise

    except Exception:
        db.rollback()

        logger.exception(
            "Unable to prepare interrupted recording for playback"
        )

        raise HTTPException(
            status_code=500,
            detail="Unable to load recording",
        )

    return FileResponse(
        media,
        media_type=recording.content_type,
        headers={"Cache-Control": "private, no-store"},
        filename=f"{recording.id}.webm",
        content_disposition_type="inline",
    )


@app.get("/recordings/{recording_id}/media")
def get_recording_media(
    recording_id: str,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    return recording_media_response(
        recording_id,
        current_user.id,
        db,
    )


@app.post("/recordings/{recording_id}/playback-url")
def create_recording_playback_url(
    recording_id: str,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    result = find_recording_for_member(
        db,
        recording_id,
        current_user.id,
    )

    if not result:
        raise HTTPException(
            status_code=404,
            detail="Recording not found",
        )

    recording, _ = result

    if (
        recording.status not in ("ready", "interrupted")
        or recording.chunk_count == 0
    ):
        raise HTTPException(
            status_code=409,
            detail="Recording is not available for playback",
        )

    if not JWT_SECRET_KEY or JWT_ALGORITHM != "HS256":
        raise HTTPException(
            status_code=500,
            detail="Recording playback is not configured",
        )

    expires_at = datetime.now(timezone.utc) + timedelta(hours=2)

    ticket = jwt.encode(
        {
            "sub": str(current_user.id),
            "recording_id": recording.id,
            "purpose": "recording-media",
            "exp": expires_at,
        },
        JWT_SECRET_KEY,
        algorithm="HS256",
    )

    return {
        "path": f"/recordings/{recording.id}/stream?ticket={ticket}",
        "expires_at": expires_at,
    }


@app.get("/recordings/{recording_id}/stream")
def stream_recording_media(
    recording_id: str,
    ticket: str,
    db: Session = Depends(get_db),
):
    if not JWT_SECRET_KEY or JWT_ALGORITHM != "HS256":
        raise HTTPException(
            status_code=500,
            detail="Recording playback is not configured",
        )

    try:
        payload = jwt.decode(
            ticket,
            JWT_SECRET_KEY,
            algorithms=["HS256"],
            options={"require": ["exp", "sub"]},
        )

        subject = payload.get("sub")

        if (
            payload.get("purpose") != "recording-media"
            or payload.get("recording_id") != recording_id
            or not isinstance(subject, str)
            or not subject.isdigit()
        ):
            raise ValueError("Invalid recording playback ticket")

        user_id = int(subject)

    except (jwt.InvalidTokenError, TypeError, ValueError):
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired playback link",
        )

    user = db.query(models.User).filter(
        models.User.id == user_id
    ).first()

    if not user:
        raise HTTPException(
            status_code=401,
            detail="User not found",
        )

    return recording_media_response(
        recording_id,
        user.id,
        db,
    )


@app.delete("/recordings/{recording_id}")
def delete_room_recording(
    recording_id: str,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    result = (
        db.query(models.BoardRecording, models.RoomMember.role)
        .join(
            models.RoomMember,
            models.RoomMember.room_code == models.BoardRecording.room_code,
        )
        .filter(
            models.BoardRecording.id == recording_id,
            models.RoomMember.user_id == current_user.id,
        )
        .with_for_update(of=models.BoardRecording)
        .first()
    )

    if not result:
        raise HTTPException(
            status_code=404,
            detail="Recording not found",
        )

    recording, room_role = result

    if recording.user_id != current_user.id and room_role != "owner":
        raise HTTPException(
            status_code=403,
            detail="You cannot delete this recording",
        )

    db.delete(recording)
    db.commit()

    recording_storage.remove_recording_files(recording_id)

    return {
        "message": "Recording deleted successfully",
    }


@app.delete("/rooms/{room_id}")
async def delete_room(
    room_id: str,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    normalized_room_id = room_id.strip().upper()

    room = db.query(models.Room).filter(
        models.Room.room_code == normalized_room_id
    ).with_for_update().first()

    if not room:
        raise HTTPException(
            status_code=404,
            detail="Room not found",
        )

    membership = db.query(models.RoomMember).filter(
        models.RoomMember.room_code == normalized_room_id,
        models.RoomMember.user_id == current_user.id,
    ).first()

    if not membership:
        raise HTTPException(
            status_code=404,
            detail="Room not found",
        )

    if membership.role != "owner":
        raise HTTPException(
            status_code=403,
            detail="Only the room owner can delete it",
        )

    await manager.close_room(normalized_room_id)

    try:
        recording_ids = [
            row[0]
            for row in db.query(models.BoardRecording.id).filter(
                models.BoardRecording.room_code == normalized_room_id
            ).all()
        ]

        async with AsyncExitStack() as lock_stack:
            for recording_id in sorted(recording_ids):
                await lock_stack.enter_async_context(
                    recording_lock(recording_id)
                )

            db.query(models.DrawingEvent).filter(
                models.DrawingEvent.room_id == normalized_room_id
            ).delete(synchronize_session=False)

            db.query(models.ChatMessage).filter(
                models.ChatMessage.room_id == normalized_room_id
            ).delete(synchronize_session=False)

            db.query(models.RoomMember).filter(
                models.RoomMember.room_code == normalized_room_id
            ).delete(synchronize_session=False)

            db.query(models.BoardRecording).filter(
                models.BoardRecording.room_code == normalized_room_id
            ).delete(synchronize_session=False)

            db.delete(room)
            db.commit()

    except Exception:
        db.rollback()
        manager.allow_room_connections(normalized_room_id)

        logger.exception(
            "Unable to delete board and its related records"
        )

        raise HTTPException(
            status_code=500,
            detail="Unable to delete board",
        )

    for recording_id in recording_ids:
        try:
            recording_storage.remove_recording_files(recording_id)
        except Exception:
            logger.exception(
                "Unable to clean up deleted board recording files"
            )

    return {
        "message": "Board deleted successfully",
        "room_id": normalized_room_id,
    }


# ==========================================
# JOIN ROOM
# USER BECOMES MEMBER
# ==========================================

@app.post("/rooms/join")
def join_room(
    room_id: str,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    normalized_room_id = room_id.strip().upper()

    # Rate limit: 10 attempts per fixed 15-minute window, per user.
    now = datetime.now(timezone.utc)
    window_start = now - timedelta(minutes=15)

    rate_limit_table = models.RoomJoinAttempt.__table__
    reset_window = (
        rate_limit_table.c.window_started_at <= window_start
    )

    rate_limit_stmt = (
        pg_insert(rate_limit_table)
        .values(
            user_id=current_user.id,
            attempts=1,
            window_started_at=now,
        )
        .on_conflict_do_update(
            index_elements=[rate_limit_table.c.user_id],
            set_={
                "attempts": case(
                    (reset_window, 1),
                    else_=rate_limit_table.c.attempts + 1,
                ),
                "window_started_at": case(
                    (reset_window, now),
                    else_=rate_limit_table.c.window_started_at,
                ),
            },
        )
        .returning(rate_limit_table.c.attempts)
    )

    # Atomic PostgreSQL upsert prevents concurrent requests from bypassing
    # the per-user attempt counter.
    try:
        attempt_count = db.execute(rate_limit_stmt).scalar_one()
        db.commit()

    except Exception:
        db.rollback()
        logger.exception("Room join rate-limit update failed")
        raise HTTPException(
            status_code=503,
            detail="Unable to process room join request",
        )

    if attempt_count > 10:
        raise HTTPException(
            status_code=429,
            detail="Too many room join attempts. Please try again later.",
            headers={"Retry-After": "900"},
        )

    room = db.query(models.Room).filter(
        models.Room.room_code == normalized_room_id
    ).first()

    if not room:
        raise HTTPException(
            status_code=404,
            detail="Room not found",
        )

    membership = db.query(models.RoomMember).filter(
        models.RoomMember.room_code == normalized_room_id,
        models.RoomMember.user_id == current_user.id,
    ).first()

    if not membership:
        membership = models.RoomMember(
            room_code=normalized_room_id,
            user_id=current_user.id,
            role="member",
        )

        try:
            db.add(membership)
            db.commit()
            db.refresh(membership)

        except Exception:
            db.rollback()

            # Handle simultaneous join requests.
            membership = db.query(models.RoomMember).filter(
                models.RoomMember.room_code == normalized_room_id,
                models.RoomMember.user_id == current_user.id,
            ).first()

            if not membership:
                raise HTTPException(
                    status_code=500,
                    detail="Unable to join room",
                )

    return {
        "message": "Joined room successfully",
        "room_id": room.room_code,
        "title": room.title,
        "created_at": room.created_at,
        "last_edited_at": room.last_edited_at,
        "username": current_user.username,
        "role": membership.role,
    }


# ==========================================
# WEBSOCKET ENDPOINT
# AUTHENTICATION + MEMBERSHIP REQUIRED
# ==========================================

async def receive_websocket_json(websocket: WebSocket):
    """Receive and validate one bounded JSON text frame."""
    message = await websocket.receive()

    if message["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(message.get("code", 1000))

    raw_text = message.get("text")
    if raw_text is None:
        await websocket.close(code=1003, reason="Text messages only")
        raise WebSocketDisconnect(1003)

    # Measure UTF-8 bytes, not Python characters, before parsing JSON.
    if len(raw_text.encode("utf-8")) > MAX_WEBSOCKET_MESSAGE_BYTES:
        await websocket.close(code=1009, reason="Message too large")
        raise WebSocketDisconnect(1009)

    try:
        return json.loads(raw_text)
    except (json.JSONDecodeError, TypeError):
        await websocket.close(code=1008, reason="Invalid JSON")
        raise WebSocketDisconnect(1008)


def is_finite_number_in_range(value, minimum: float, maximum: float) -> bool:
    """Reject booleans, non-numbers, NaN/Infinity, and out-of-range values."""
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return False

    try:
        return math.isfinite(value) and minimum <= value <= maximum
    except (OverflowError, TypeError, ValueError):
        return False


def is_valid_hex_color(value) -> bool:
    return isinstance(value, str) and re.fullmatch(
        r"#[0-9a-fA-F]{6}", value
    ) is not None


def validate_draw_event(data: dict):
    """Return a safe drawing payload matching Board.jsx's event format."""
    stroke_id = data.get("stroke_id")
    if (
        not isinstance(stroke_id, str)
        or not stroke_id.strip()
        or len(stroke_id) > 100
    ):
        return None

    coordinate_keys = ("x1", "y1", "x2", "y2")
    if not all(
        is_finite_number_in_range(data.get(key), -10000, 10000)
        for key in coordinate_keys
    ):
        return None

    color = data.get("color")
    if not is_valid_hex_color(color):
        return None

    eraser = data.get("eraser")
    if not isinstance(eraser, bool):
        return None

    # Board.jsx uses brush sizes 1..20 and triples the width for the eraser.
    line_width = data.get("lineWidth")
    if not is_finite_number_in_range(line_width, 1, 60):
        return None

    return {
        "stroke_id": stroke_id,
        "x1": data["x1"],
        "y1": data["y1"],
        "x2": data["x2"],
        "y2": data["y2"],
        "color": color,
        "eraser": eraser,
        "lineWidth": line_width,
    }


@app.websocket("/ws/{room_id}")
async def websocket_endpoint(websocket: WebSocket, room_id: str):
    room_id = room_id.strip().upper()

    # Accept the WebSocket before receiving authentication.
    await websocket.accept()

    db = SessionLocal()
    connected = False

    try:
        # The first WebSocket message must authenticate the user.
        try:
            auth_message = await asyncio.wait_for(
                receive_websocket_json(websocket),
                timeout=10,
            )

        except (
            asyncio.TimeoutError,
            ValueError,
            WebSocketDisconnect,
        ):
            await websocket.close(
                code=1008,
                reason="Authentication required",
            )
            return

        if (
            not isinstance(auth_message, dict)
            or auth_message.get("type") != "auth"
        ):
            await websocket.close(
                code=1008,
                reason="Invalid authentication message",
            )
            return

        token = auth_message.get("token")

        if (
            not isinstance(token, str)
            or not token
            or len(token) > 4096
        ):
            await websocket.close(
                code=1008,
                reason="Invalid authentication token",
            )
            return

        # Authenticate user.
        try:
            current_user = get_user_from_token(token, db)

        except HTTPException:
            await websocket.close(
                code=1008,
                reason="Authentication failed",
            )
            return

        user_id = str(current_user.id)
        username = current_user.username

        # Verify room exists.
        room = db.query(models.Room).filter(
            models.Room.room_code == room_id
        ).first()

        if not room:
            await websocket.close(
                code=1008,
                reason="Room not found",
            )
            return

        # Verify user is a room member.
        membership = db.query(models.RoomMember).filter(
            models.RoomMember.room_code == room_id,
            models.RoomMember.user_id == current_user.id,
        ).first()

        if not membership:
            await websocket.close(
                code=1008,
                reason="Room access denied",
            )
            return

        role = membership.role

        # Load drawing and diagram history.
        drawing_history = db.query(models.DrawingEvent).filter(
            models.DrawingEvent.room_id == room_id
        ).order_by(
            models.DrawingEvent.id.asc()
        ).all()

        # Load chat history.
        chat_history = db.query(models.ChatMessage).filter(
            models.ChatMessage.room_id == room_id
        ).order_by(
            models.ChatMessage.id.asc()
        ).all()

        diagram_revision, _ = get_latest_diagram_state(db, room_id)

        # User display color. The frontend currently sends #6366f1.
        requested_color = websocket.query_params.get("color")
        color = requested_color if is_valid_hex_color(requested_color) else "#6366f1"

        # Register the authenticated member.
        connected = await manager.connect(
            room_id,
            websocket,
            user_id,
            username,
            color,
            role,
        )

        if not connected:
            return

        # Replay previous drawing and diagram events.
        for event in drawing_history:
            replay_message = {
                "type": event.event_type,
                **(event.payload or {}),
            }

            if event.event_type in ["diagram", "clear"]:
                replay_message["revision"] = event.id

            await websocket.send_json(replay_message)

        # Replay previous chat messages.
        for message in chat_history:
            await websocket.send_json({
                "type": "chat",
                "id": message.id,
                "user_id": message.user_id,
                "username": message.username,
                "message": message.message,
                "timestamp": (
                    message.created_at.isoformat()
                    if message.created_at
                    else None
                ),
            })

        # Tell the frontend persisted room history has finished replaying.
        await websocket.send_json({
            "type": "sync_complete",
            "diagram_revision": diagram_revision,
        })

        # The database is only needed for authentication and history replay.
        db.close()

        # Notify connected users about presence and roles.
        await manager.broadcast_presence(room_id)

        while True:
            data = await receive_websocket_json(websocket)

            if manager.is_closing(room_id):
                break

            if not isinstance(data, dict):
                continue

            event_type = data.get("type")

            # ==================================
            # LIVE CURSOR
            # ==================================

            if event_type == "cursor":
                cursor_x = data.get("x")
                cursor_y = data.get("y")

                if not (
                    is_finite_number_in_range(cursor_x, -10000, 10000)
                    and is_finite_number_in_range(cursor_y, -10000, 10000)
                ):
                    continue

                await manager.broadcast(
                    room_id,
                    {
                        "type": "cursor",
                        "user_id": user_id,
                        "username": username,
                        "color": color,
                        "x": cursor_x,
                        "y": cursor_y,
                    },
                    sender=websocket,
                )

                continue

            # ==================================
            # REAL-TIME CHAT
            # ==================================

            if event_type == "chat":
                raw_message = data.get("message")

                if not isinstance(raw_message, str):
                    continue

                message_text = raw_message.strip()

                if not message_text or len(message_text) > 2000:
                    continue

                db = SessionLocal()

                try:
                    new_message = models.ChatMessage(
                        room_id=room_id,
                        user_id=user_id,
                        username=username,
                        message=message_text,
                    )

                    db.add(new_message)
                    db.commit()
                    db.refresh(new_message)

                    chat_data = {
                        "type": "chat",
                        "id": new_message.id,
                        "user_id": user_id,
                        "username": username,
                        "message": message_text,
                        "timestamp": (
                            new_message.created_at.isoformat()
                            if new_message.created_at
                            else datetime.now(timezone.utc).isoformat()
                        ),
                    }

                finally:
                    db.close()

                await manager.broadcast(
                    room_id,
                    chat_data,
                )

                continue

            # ==================================
            # DRAWING, CLEARING AND DIAGRAMS
            # ==================================

            if event_type not in [
                "draw",
                "draw_undo",
                "draw_redo",
                "clear",
                "diagram",
            ]:
                continue

            # Clearing a shared room is an owner-only destructive action.
            if event_type == "clear" and role != "owner":
                await websocket.send_json({
                    "type": "error",
                    "message": "Only the room owner can clear the board",
                })

                continue

            # Validate structured diagram data.
            payload = None

            if event_type == "diagram":
                try:
                    validated_diagram = Diagram.model_validate(
                        data.get("diagram")
                    )

                    payload = {
                        "diagram": validated_diagram.model_dump(),
                        **get_diagram_history_metadata(
                            data,
                            event_type,
                            user_id,
                        ),
                    }

                except (ValidationError, TypeError, ValueError):
                    await websocket.send_json({
                        "type": "error",
                        "message": "Invalid diagram data",
                    })

                    continue

            elif event_type == "clear":
                payload = {
                    key: value
                    for key, value in data.items()
                    if key not in ["type", "base_revision"]
                }

                try:
                    payload.update(
                        get_diagram_history_metadata(
                            data,
                            event_type,
                            user_id,
                        )
                    )

                except ValueError:
                    await websocket.send_json({
                        "type": "error",
                        "message": "Invalid diagram history metadata",
                    })

                    continue

            elif event_type == "draw":
                payload = validate_draw_event(data)

                if payload is None:
                    await websocket.send_json({
                        "type": "error",
                        "message": "Invalid drawing event",
                    })

                    continue

                # Stroke ownership is assigned by the authenticated server,
                # never trusted from the browser payload.
                payload["user_id"] = str(user_id)

            elif event_type in ["draw_undo", "draw_redo"]:
                stroke_id = data.get("stroke_id")

                if (
                    not isinstance(stroke_id, str)
                    or not stroke_id
                    or len(stroke_id) > 100
                ):
                    await websocket.send_json({
                        "type": "error",
                        "message": "Invalid drawing stroke reference",
                    })

                    continue

                # Validate ownership and current stroke state from persisted events.
                validation_db = SessionLocal()

                try:
                    stroke_events = validation_db.query(
                        models.DrawingEvent
                    ).filter(
                        models.DrawingEvent.room_id == room_id,
                        models.DrawingEvent.event_type.in_(
                            ["draw", "draw_undo", "draw_redo"]
                        ),
                    ).order_by(
                        models.DrawingEvent.id.asc()
                    ).all()

                    stroke_owner = None
                    stroke_is_active = False

                    for stroke_event in stroke_events:
                        event_payload = stroke_event.payload or {}

                        if event_payload.get("stroke_id") != stroke_id:
                            continue

                        if stroke_event.event_type == "draw":
                            stroke_owner = str(
                                event_payload.get("user_id", "")
                            )
                            stroke_is_active = True

                        elif stroke_event.event_type == "draw_undo":
                            stroke_is_active = False

                        elif stroke_event.event_type == "draw_redo":
                            stroke_is_active = True

                finally:
                    validation_db.close()

                if stroke_owner != str(user_id):
                    await websocket.send_json({
                        "type": "error",
                        "message": "You can only change the history of your own strokes",
                    })

                    continue

                if event_type == "draw_undo" and not stroke_is_active:
                    await websocket.send_json({
                        "type": "error",
                        "message": "This stroke is already undone",
                    })

                    continue

                if event_type == "draw_redo" and stroke_is_active:
                    await websocket.send_json({
                        "type": "error",
                        "message": "This stroke is not currently undone",
                    })

                    continue

                payload = {
                    "stroke_id": stroke_id,
                    "user_id": str(user_id),
                }

            else:
                payload = {
                    key: value
                    for key, value in data.items()
                    if key != "type"
                }

            # ==================================
            # CONFLICT-AWARE DIAGRAM SYNCHRONIZATION
            # ==================================

            if event_type in ["diagram", "clear"]:
                room_lock = get_room_diagram_lock(room_id)

                async with room_lock:
                    db = SessionLocal()

                    try:
                        db.query(models.Room).filter(
                            models.Room.room_code == room_id
                        ).with_for_update().first()

                        current_revision, current_diagram = (
                            get_latest_diagram_state(db, room_id)
                        )

                        try:
                            base_revision = int(
                                data.get(
                                    "base_revision",
                                    current_revision,
                                )
                            )

                        except (TypeError, ValueError):
                            base_revision = -1

                        if (
                            base_revision < 0
                            or base_revision > current_revision
                        ):
                            await websocket.send_json({
                                "type": "diagram_conflict",
                                "revision": current_revision,
                                "diagram": current_diagram,
                                "message": "Invalid diagram revision. The latest board was restored.",
                            })

                            continue

                        # Clear is destructive. Do not merge stale clears.
                        if event_type == "clear":
                            if base_revision != current_revision:
                                await websocket.send_json({
                                    "type": "diagram_conflict",
                                    "revision": current_revision,
                                    "diagram": current_diagram,
                                    "message": "The board changed before it could be cleared. Review the latest version and try again.",
                                })

                                continue

                            accepted_payload = payload
                            accepted_diagram = None

                        else:
                            base_diagram = get_diagram_state_at_revision(
                                db,
                                room_id,
                                base_revision,
                            )

                            if base_diagram is None:
                                await websocket.send_json({
                                    "type": "diagram_conflict",
                                    "revision": current_revision,
                                    "diagram": current_diagram,
                                    "message": "The original edit version is no longer available. The latest board was restored.",
                                })

                                continue

                            incoming_diagram = payload["diagram"]

                            if base_revision == current_revision:
                                accepted_diagram = incoming_diagram
                                merge_conflicts = []

                            else:
                                (
                                    accepted_diagram,
                                    merge_conflicts,
                                ) = merge_diagram_snapshots(
                                    base_diagram,
                                    current_diagram,
                                    incoming_diagram,
                                )

                            if merge_conflicts:
                                await websocket.send_json({
                                    "type": "diagram_conflict",
                                    "revision": current_revision,
                                    "diagram": current_diagram,
                                    "message": "Some properties were edited differently in another session. Review the latest board before retrying.",
                                    "conflicts": merge_conflicts,
                                })

                                continue

                            try:
                                accepted_diagram = Diagram.model_validate(
                                    accepted_diagram
                                ).model_dump()

                            except (
                                ValidationError,
                                TypeError,
                                ValueError,
                            ):
                                await websocket.send_json({
                                    "type": "diagram_conflict",
                                    "revision": current_revision,
                                    "diagram": current_diagram,
                                    "message": "The combined diagram is invalid. The latest saved version was restored.",
                                })

                                continue

                            accepted_payload = {
                                **payload,
                                "diagram": accepted_diagram,
                            }

                        new_event = models.DrawingEvent(
                            room_id=room_id,
                            event_type=event_type,
                            payload=accepted_payload,
                        )

                        touch_room(db, room_id)

                        db.add(new_event)
                        db.commit()
                        db.refresh(new_event)

                        new_revision = new_event.id

                    except Exception:
                        db.rollback()

                        await websocket.send_json({
                            "type": "error",
                            "message": "Unable to save diagram update",
                        })

                        continue

                    finally:
                        db.close()

                # Return the authoritative merged snapshot to the sender.
                await websocket.send_json({
                    "type": "diagram_ack",
                    "revision": new_revision,
                    "diagram": accepted_diagram,
                    "event_type": event_type,
                })

                await manager.broadcast(
                    room_id,
                    {
                        "type": event_type,
                        **accepted_payload,
                        "revision": new_revision,
                    },
                    sender=websocket,
                )

                continue

            # ==================================
            # REGULAR DRAWING EVENT PERSISTENCE
            # ==================================

            db = SessionLocal()

            try:
                new_event = models.DrawingEvent(
                    room_id=room_id,
                    event_type=event_type,
                    payload=payload,
                )

                touch_room(db, room_id)

                db.add(new_event)
                db.commit()

            except Exception:
                db.rollback()

                await websocket.send_json({
                    "type": "error",
                    "message": "Unable to save event",
                })

                continue

            finally:
                db.close()

            # Broadcast drawing event to other room members.
            await manager.broadcast(
                room_id,
                {
                    "type": event_type,
                    **payload,
                },
                sender=websocket,
            )

    except WebSocketDisconnect:
        pass

    finally:
        # Always close the session, including failures during history replay.
        db.close()

        # Remove registered sockets even if disconnect happens during replay.
        if connected:
            manager.disconnect(
                room_id,
                websocket,
            )

            await manager.broadcast_presence(room_id)


