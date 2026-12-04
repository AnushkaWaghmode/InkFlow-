
from sqlalchemy import (
    Column,
    Integer,
    BigInteger,
    String,
    DateTime,
    ForeignKey,
    JSON,
    UniqueConstraint,
    CheckConstraint,
)
from sqlalchemy.sql import func
from .database import Base


class Room(Base):
    __tablename__ = "rooms"

    id = Column(Integer, primary_key=True, index=True)
    room_code = Column(String(20), unique=True, index=True, nullable=False)
    title = Column(
        String(60),
        nullable=False,
        server_default="Untitled board",
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    last_edited_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        index=True,
    )


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String(100), unique=True, nullable=False, index=True)
    email = Column(String(255), unique=True, nullable=False, index=True)
    hashed_password = Column(String(255), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class RoomMember(Base):
    __tablename__ = "room_members"

    id = Column(Integer, primary_key=True, index=True)

    room_code = Column(
        String(20),
        ForeignKey("rooms.room_code"),
        nullable=False,
        index=True,
    )

    user_id = Column(
        Integer,
        ForeignKey("users.id"),
        nullable=False,
        index=True,
    )

    role = Column(String(20), nullable=False, default="member")

    joined_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
    )

    __table_args__ = (
        UniqueConstraint(
            "room_code",
            "user_id",
            name="uq_room_member",
        ),
    )

class RoomJoinAttempt(Base):
    __tablename__ = "room_join_attempts"

    id = Column(Integer, primary_key=True, index=True)

    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
        index=True,
    )

    attempts = Column(Integer, nullable=False, default=0)

    window_started_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

class AuthRateLimit(Base):
    __tablename__ = "auth_rate_limits"

    id = Column(Integer, primary_key=True, index=True)

    key_hash = Column(String(64), unique=True, nullable=False, index=True)

    attempts = Column(Integer, nullable=False, default=0)

    window_started_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class DrawingEvent(Base):
    __tablename__ = "drawing_events"

    id = Column(Integer, primary_key=True, index=True)

    room_id = Column(
        String(20),
        ForeignKey("rooms.room_code"),
        nullable=False,
        index=True,
    )

    event_type = Column(String(20), nullable=False)
    payload = Column(JSON, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class BoardRecording(Base):
    __tablename__ = "board_recordings"

    id = Column(String(36), primary_key=True)
    room_code = Column(
        String(20),
        ForeignKey("rooms.room_code", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    title = Column(String(60), nullable=False)
    status = Column(String(20), nullable=False, default="recording")
    content_type = Column(String(100), nullable=False, default="video/webm")
    started_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    last_chunk_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    stopped_at = Column(DateTime(timezone=True), nullable=True)
    chunk_count = Column(Integer, nullable=False, default=0, server_default="0")
    size_bytes = Column(BigInteger, nullable=False, default=0, server_default="0")

    __table_args__ = (
        CheckConstraint(
            "status IN ('recording', 'ready', 'interrupted', 'failed')",
            name="check_board_recording_status",
        ),
        CheckConstraint(
            "chunk_count >= 0 AND size_bytes >= 0",
            name="check_board_recording_size_nonnegative",
        ),
    )


class ChatMessage(Base):
    __tablename__ = "chat_messages"

    id = Column(Integer, primary_key=True, index=True)

    room_id = Column(
        String(20),
        ForeignKey("rooms.room_code"),
        nullable=False,
        index=True,
    )

    user_id = Column(String(100), nullable=False)
    username = Column(String(100), nullable=False)
    message = Column(String(2000), nullable=False)

    created_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
    )


class AICreditAccount(Base):
    __tablename__ = "ai_credit_accounts"

    id = Column(Integer, primary_key=True, index=True)

    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
        index=True,
    )

    credits_remaining = Column(
        Integer,
        nullable=False,
        default=50,
    )

    monthly_allowance = Column(
        Integer,
        nullable=False,
        default=50,
    )

    period_start = Column(
        DateTime(timezone=True),
        nullable=False,
    )

    period_end = Column(
        DateTime(timezone=True),
        nullable=False,
    )

    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        CheckConstraint(
            "credits_remaining >= 0",
            name="check_ai_credits_nonnegative",
        ),
        CheckConstraint(
            "credits_remaining <= monthly_allowance",
            name="check_ai_credits_within_allowance",
        ),
    )

class AICreditReservation(Base):
    __tablename__ = "ai_credit_reservations"

    # Unique ID for each AI generation request
    id = Column(String(36), primary_key=True)

    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    # The monthly credit period in which the credit was reserved
    period_start = Column(
        DateTime(timezone=True),
        nullable=False,
    )

    # reserved, consumed, or refunded
    status = Column(
        String(20),
        nullable=False,
        default="reserved",
        server_default="reserved",
        index=True,
    )

    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    __table_args__ = (
        CheckConstraint(
            "status IN ('reserved', 'consumed', 'refunded')",
            name="check_ai_credit_reservation_status",
        ),
    )


