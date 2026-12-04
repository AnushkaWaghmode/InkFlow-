-- Session recordings are stored as files; PostgreSQL keeps metadata only.
BEGIN;

CREATE TABLE IF NOT EXISTS board_recordings (
    id VARCHAR(36) PRIMARY KEY,
    room_code VARCHAR(20) NOT NULL REFERENCES rooms(room_code) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(60) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'recording',
    content_type VARCHAR(100) NOT NULL DEFAULT 'video/webm',
    started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_chunk_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    stopped_at TIMESTAMPTZ NULL,
    chunk_count INTEGER NOT NULL DEFAULT 0,
    size_bytes BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT check_board_recording_status
        CHECK (status IN ('recording', 'ready', 'interrupted', 'failed')),
    CONSTRAINT check_board_recording_size_nonnegative
        CHECK (chunk_count >= 0 AND size_bytes >= 0)
);

CREATE INDEX IF NOT EXISTS ix_board_recordings_room_code
    ON board_recordings (room_code);
CREATE INDEX IF NOT EXISTS ix_board_recordings_user_id
    ON board_recordings (user_id);
CREATE INDEX IF NOT EXISTS ix_board_recordings_room_started
    ON board_recordings (room_code, started_at DESC);

COMMIT;
