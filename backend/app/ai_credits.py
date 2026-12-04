
import uuid
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from . import models


MONTHLY_AI_CREDITS = 50


def get_current_month_period():
    """Return the current calendar-month period in UTC."""
    now = datetime.now(timezone.utc)

    period_start = datetime(
        now.year,
        now.month,
        1,
        tzinfo=timezone.utc,
    )

    if now.month == 12:
        period_end = datetime(
            now.year + 1,
            1,
            1,
            tzinfo=timezone.utc,
        )
    else:
        period_end = datetime(
            now.year,
            now.month + 1,
            1,
            tzinfo=timezone.utc,
        )

    return period_start, period_end


def reserve_ai_credit(db: Session, user_id: int):
    """
    Reserve one AI credit and create a unique reservation.

    The credit deduction and reservation creation happen
    in the same transaction.

    Returns the reservation ID.
    """

    period_start, period_end = get_current_month_period()

    reservation_id = str(uuid.uuid4())

    try:
        # Create the account if it does not exist.
        insert_statement = (
            pg_insert(models.AICreditAccount)
            .values(
                user_id=user_id,
                credits_remaining=MONTHLY_AI_CREDITS,
                monthly_allowance=MONTHLY_AI_CREDITS,
                period_start=period_start,
                period_end=period_end,
            )
            .on_conflict_do_nothing(
                index_elements=["user_id"]
            )
        )

        db.execute(insert_statement)

        # Lock the account before modifying its balance.
        account = (
            db.query(models.AICreditAccount)
            .filter(
                models.AICreditAccount.user_id == user_id
            )
            .with_for_update()
            .first()
        )

        if not account:
            raise RuntimeError(
                "AI credit account could not be created."
            )

        # Reset credits when a new UTC calendar month begins.
        if account.period_start != period_start:
            account.monthly_allowance = MONTHLY_AI_CREDITS
            account.credits_remaining = MONTHLY_AI_CREDITS
            account.period_start = period_start
            account.period_end = period_end

        if account.credits_remaining <= 0:
            db.commit()

            raise HTTPException(
                status_code=429,
                detail={
                    "message": (
                        "You have used all your free AI credits "
                        "for this month."
                    ),
                    "credits_remaining": 0,
                    "monthly_allowance": MONTHLY_AI_CREDITS,
                    "resets_at": period_end.isoformat(),
                },
            )

        # Deduct the credit.
        account.credits_remaining -= 1

        # Create a unique reservation in the same transaction.
        reservation = models.AICreditReservation(
            id=reservation_id,
            user_id=user_id,
            period_start=account.period_start,
            status="reserved",
        )

        db.add(reservation)

        db.commit()

        return reservation_id

    except HTTPException:
        raise

    except Exception:
        db.rollback()
        raise


def consume_ai_credit(
    db: Session,
    user_id: int,
    reservation_id: str,
):
    """
    Mark a reservation as consumed after successful generation.

    A reservation can only be consumed once.
    """

    try:
        reservation = (
            db.query(models.AICreditReservation)
            .filter(
                models.AICreditReservation.id == reservation_id,
                models.AICreditReservation.user_id == user_id,
            )
            .with_for_update()
            .first()
        )

        if not reservation:
            db.rollback()
            return False

        if reservation.status != "reserved":
            db.rollback()
            return False

        reservation.status = "consumed"

        db.commit()
        return True

    except Exception:
        db.rollback()
        raise


def refund_ai_credit(
    db: Session,
    user_id: int,
    reservation_id: str,
):
    """
    Refund a reservation when AI generation fails.

    A reservation can only be refunded once.

    Credits are returned only if the reservation belongs
    to the user's current monthly credit period.
    """

    try:
        # Lock the reservation first to prevent duplicate refunds.
        reservation = (
            db.query(models.AICreditReservation)
            .filter(
                models.AICreditReservation.id == reservation_id,
                models.AICreditReservation.user_id == user_id,
            )
            .with_for_update()
            .first()
        )

        if not reservation:
            db.rollback()
            return False

        # Do not refund an already consumed or refunded request.
        if reservation.status != "reserved":
            db.rollback()
            return False

        account = (
            db.query(models.AICreditAccount)
            .filter(
                models.AICreditAccount.user_id == user_id
            )
            .with_for_update()
            .first()
        )

        # Mark it refunded even if the account no longer exists.
        if not account:
            reservation.status = "refunded"
            db.commit()
            return False

        # Mark the reservation first so it cannot be refunded again.
        reservation.status = "refunded"

        # Never add an old month's credit to a new month's balance.
        if account.period_start != reservation.period_start:
            db.commit()
            return False

        # Prevent the balance from exceeding the monthly allowance.
        db.execute(
            update(models.AICreditAccount)
            .where(
                models.AICreditAccount.id == account.id,
                models.AICreditAccount.credits_remaining
                < models.AICreditAccount.monthly_allowance,
            )
            .values(
                credits_remaining=(
                    models.AICreditAccount.credits_remaining + 1
                )
            )
        )

        db.commit()
        return True

    except Exception:
        db.rollback()
        raise


def get_ai_credit_balance(db: Session, user_id: int):
    """Return the user's current AI credit balance."""

    period_start, period_end = get_current_month_period()

    try:
        insert_statement = (
            pg_insert(models.AICreditAccount)
            .values(
                user_id=user_id,
                credits_remaining=MONTHLY_AI_CREDITS,
                monthly_allowance=MONTHLY_AI_CREDITS,
                period_start=period_start,
                period_end=period_end,
            )
            .on_conflict_do_nothing(
                index_elements=["user_id"]
            )
        )

        db.execute(insert_statement)

        account = (
            db.query(models.AICreditAccount)
            .filter(
                models.AICreditAccount.user_id == user_id
            )
            .with_for_update()
            .first()
        )

        if not account:
            raise RuntimeError(
                "AI credit account could not be created."
            )

        # Reset the monthly allowance when necessary.
        if account.period_start != period_start:
            account.monthly_allowance = MONTHLY_AI_CREDITS
            account.credits_remaining = MONTHLY_AI_CREDITS
            account.period_start = period_start
            account.period_end = period_end

        result = {
            "credits_remaining": account.credits_remaining,
            "monthly_allowance": account.monthly_allowance,
            "period_start": account.period_start.isoformat(),
            "resets_at": account.period_end.isoformat(),
        }

        db.commit()
        return result

    except Exception:
        db.rollback()
        raise

