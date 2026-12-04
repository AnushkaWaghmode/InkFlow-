
import hashlib
import math
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from .models import AuthRateLimit


AI_REQUEST_LIMIT = 5
AI_WINDOW_SECONDS = 60


def enforce_ai_rate_limit(db: Session, user_id: int) -> None:
    """
    Allow up to 5 AI generation requests per user per 60 seconds.
    The limit is shared by /ai/generate and /ai/generate-code.
    Uses PostgreSQL row locking for concurrent requests.
    """

    key = f"inkflow-ai:{user_id}"
    key_hash = hashlib.sha256(key.encode("utf-8")).hexdigest()
    now = datetime.now(timezone.utc)

    try:
        # Create the limiter row if this user has not used AI before.
        statement = (
            pg_insert(AuthRateLimit)
            .values(
                key_hash=key_hash,
                attempts=0,
                window_started_at=now,
            )
            .on_conflict_do_nothing(
                index_elements=[AuthRateLimit.key_hash]
            )
        )
        db.execute(statement)

        # Lock the user's row so concurrent requests cannot bypass the limit.
        rate_limit = db.execute(
            select(AuthRateLimit)
            .where(AuthRateLimit.key_hash == key_hash)
            .with_for_update()
        ).scalar_one()

        elapsed = (now - rate_limit.window_started_at).total_seconds()

        if elapsed >= AI_WINDOW_SECONDS:
            rate_limit.attempts = 1
            rate_limit.window_started_at = now
        else:
            rate_limit.attempts += 1

        if rate_limit.attempts > AI_REQUEST_LIMIT:
            remaining = max(0, AI_WINDOW_SECONDS - elapsed)
            retry_after = max(1, math.ceil(remaining))

            db.commit()

            raise HTTPException(
                status_code=429,
                detail="Too many AI requests. Please try again shortly.",
                headers={"Retry-After": str(retry_after)},
            )

        db.commit()

    except HTTPException:
        raise
    except Exception:
        db.rollback()
        raise
