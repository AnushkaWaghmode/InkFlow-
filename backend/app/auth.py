
import os
import hashlib
from datetime import datetime, timedelta, timezone

import jwt
from dotenv import load_dotenv
from pwdlib import PasswordHash
from sqlalchemy import case
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Request,
    status,
)
from fastapi.security import (
    HTTPBearer,
    HTTPAuthorizationCredentials,
)
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy.orm import Session

from .database import get_db
from . import models


load_dotenv()

router = APIRouter(
    prefix="/auth",
    tags=["Authentication"],
)

password_hash = PasswordHash.recommended()
security = HTTPBearer(auto_error=False)

JWT_SECRET_KEY = os.getenv("JWT_SECRET_KEY")
JWT_ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")


# ==========================================
# RATE LIMIT CONFIGURATION
# ==========================================

LOGIN_EMAIL_LIMIT = 10
LOGIN_IP_LIMIT = 30
LOGIN_WINDOW_SECONDS = 900

REGISTER_IP_LIMIT = 5
REGISTER_WINDOW_SECONDS = 3600


# ==========================================
# REQUEST MODELS
# ==========================================

class RegisterRequest(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    email: EmailStr
    password: str = Field(min_length=8, max_length=256)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=256)


# ==========================================
# JWT CONFIGURATION
# ==========================================

def _require_jwt_config():
    if (
        not JWT_SECRET_KEY
        or len(JWT_SECRET_KEY.encode("utf-8")) < 32
    ):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Authentication service is not securely configured",
        )

    if JWT_ALGORITHM != "HS256":
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Unsupported JWT signing configuration",
        )


def create_access_token(user_id: int):
    _require_jwt_config()

    now = datetime.now(timezone.utc)

    payload = {
        "sub": str(user_id),
        "iat": now,
        "exp": now + timedelta(hours=24),
    }

    return jwt.encode(
        payload,
        JWT_SECRET_KEY,
        algorithm=JWT_ALGORITHM,
    )


# ==========================================
# RATE LIMIT HELPERS
# ==========================================

def _get_client_ip(request: Request) -> str:
    """
    Get the direct client address.

    Do not trust forwarded headers unless a trusted
    reverse proxy has been configured.
    """

    if request.client:
        return request.client.host

    return "unknown"


def _get_rate_limit_key(value: str) -> str:
    return hashlib.sha256(
        value.encode("utf-8")
    ).hexdigest()


def _consume_rate_limit(
    db: Session,
    key: str,
    limit: int,
    window_seconds: int,
):
    """
    Atomically record an attempt using PostgreSQL UPSERT.

    Returns the attempt count and window start time.
    """

    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(seconds=window_seconds)

    key_hash = _get_rate_limit_key(key)

    expired = (
        models.AuthRateLimit.window_started_at < cutoff
    )

    statement = (
        pg_insert(models.AuthRateLimit)
        .values(
            key_hash=key_hash,
            attempts=1,
            window_started_at=now,
        )
        .on_conflict_do_update(
            index_elements=["key_hash"],
            set_={
                "attempts": case(
                    (expired, 1),
                    else_=models.AuthRateLimit.attempts + 1,
                ),
                "window_started_at": case(
                    (expired, now),
                    else_=models.AuthRateLimit.window_started_at,
                ),
            },
        )
        .returning(
            models.AuthRateLimit.attempts,
            models.AuthRateLimit.window_started_at,
        )
    )

    try:
        result = db.execute(statement).one()
        db.commit()

        return result.attempts, result.window_started_at

    except Exception:
        db.rollback()
        raise


def _enforce_rate_limit(
    db: Session,
    key: str,
    limit: int,
    window_seconds: int,
    message: str,
):
    attempts, window_started_at = _consume_rate_limit(
        db=db,
        key=key,
        limit=limit,
        window_seconds=window_seconds,
    )

    if attempts > limit:
        now = datetime.now(timezone.utc)

        remaining = (
            window_started_at
            + timedelta(seconds=window_seconds)
            - now
        ).total_seconds()

        retry_after = max(1, int(remaining) + 1)

        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=message,
            headers={
                "Retry-After": str(retry_after),
            },
        )


# ==========================================
# REGISTRATION
# ==========================================

@router.post(
    "/register",
    status_code=status.HTTP_201_CREATED,
)
def register(
    data: RegisterRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    ip = _get_client_ip(request)

    _enforce_rate_limit(
        db=db,
        key=f"register:{ip}",
        limit=REGISTER_IP_LIMIT,
        window_seconds=REGISTER_WINDOW_SECONDS,
        message="Too many registration attempts. Try again later.",
    )

    username = data.username.strip()
    email = str(data.email).strip().lower()

    if not username:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Username is required",
        )

    existing_user = (
        db.query(models.User)
        .filter(
            (models.User.email == email)
            | (models.User.username == username)
        )
        .first()
    )

    if existing_user:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username or email already exists",
        )

    new_user = models.User(
        username=username,
        email=email,
        hashed_password=password_hash.hash(data.password),
    )

    try:
        db.add(new_user)
        db.commit()
        db.refresh(new_user)

    except IntegrityError:
        db.rollback()

        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username or email already exists",
        )

    except Exception:
        db.rollback()

        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Unable to create account",
        )

    return {
        "message": "Account created successfully",
        "user": {
            "id": new_user.id,
            "username": new_user.username,
            "email": new_user.email,
        },
    }


# ==========================================
# LOGIN
# ==========================================

@router.post("/login")
def login(
    data: LoginRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    email = str(data.email).strip().lower()
    ip = _get_client_ip(request)

    # Limit attempts by both email and IP.
    # These are counted before credential verification,
    # so concurrent requests cannot bypass the limit.

    _enforce_rate_limit(
        db=db,
        key=f"login:email:{email}",
        limit=LOGIN_EMAIL_LIMIT,
        window_seconds=LOGIN_WINDOW_SECONDS,
        message="Too many login attempts. Try again later.",
    )

    _enforce_rate_limit(
        db=db,
        key=f"login:ip:{ip}",
        limit=LOGIN_IP_LIMIT,
        window_seconds=LOGIN_WINDOW_SECONDS,
        message="Too many login attempts from this network. Try again later.",
    )

    user = (
        db.query(models.User)
        .filter(models.User.email == email)
        .first()
    )

    if not user or not password_hash.verify(
        data.password,
        user.hashed_password,
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
            headers={
                "WWW-Authenticate": "Bearer",
            },
        )

    return {
        "message": "Login successful",
        "access_token": create_access_token(user.id),
        "token_type": "bearer",
        "user": {
            "id": user.id,
            "username": user.username,
            "email": user.email,
        },
    }


# ==========================================
# AUTHENTICATED USER
# ==========================================

def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
    db: Session = Depends(get_db),
):
    _require_jwt_config()

    if (
        credentials is None
        or credentials.scheme.lower() != "bearer"
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
            headers={
                "WWW-Authenticate": "Bearer",
            },
        )

    token = credentials.credentials

    if not token or len(token) > 4096:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token",
            headers={
                "WWW-Authenticate": "Bearer",
            },
        )

    try:
        payload = jwt.decode(
            token,
            JWT_SECRET_KEY,
            algorithms=[JWT_ALGORITHM],
            options={
                "require": ["exp", "sub", "iat"],
            },
        )

        subject = payload.get("sub")

        if (
            not isinstance(subject, str)
            or not subject.isdigit()
        ):
            raise ValueError("Invalid token subject")

        user_id = int(subject)

    except (
        jwt.InvalidTokenError,
        TypeError,
        ValueError,
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token",
            headers={
                "WWW-Authenticate": "Bearer",
            },
        )

    user = (
        db.query(models.User)
        .filter(models.User.id == user_id)
        .first()
    )

    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found",
            headers={
                "WWW-Authenticate": "Bearer",
            },
        )

    return user


# ==========================================
# USER PROFILE
# ==========================================

@router.get("/me")
def get_profile(
    current_user: models.User = Depends(get_current_user),
):
    return {
        "id": current_user.id,
        "username": current_user.username,
        "email": current_user.email,
    }
