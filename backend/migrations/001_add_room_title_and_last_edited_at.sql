-- Apply once before deploying code that selects Room.title/last_edited_at.
-- Idempotent for safe retries; existing rooms and their relations are preserved.
BEGIN;

ALTER TABLE rooms
    ADD COLUMN IF NOT EXISTS title VARCHAR(60),
    ADD COLUMN IF NOT EXISTS last_edited_at TIMESTAMPTZ;

UPDATE rooms AS room
SET title = 'Untitled board'
WHERE room.title IS NULL;

UPDATE rooms AS room
SET last_edited_at = COALESCE(
    (
        SELECT MAX(drawing_event.created_at)
        FROM drawing_events AS drawing_event
        WHERE drawing_event.room_id = room.room_code
    ),
    room.created_at,
    CURRENT_TIMESTAMP
)
WHERE room.last_edited_at IS NULL;

ALTER TABLE rooms
    ALTER COLUMN title SET DEFAULT 'Untitled board',
    ALTER COLUMN title SET NOT NULL,
    ALTER COLUMN last_edited_at SET DEFAULT CURRENT_TIMESTAMP,
    ALTER COLUMN last_edited_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS ix_rooms_last_edited_at
    ON rooms (last_edited_at);

COMMIT;
