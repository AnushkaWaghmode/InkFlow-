from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class StartRecordingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    content_type: str = Field(
        default="video/webm",
        min_length=10,
        max_length=100,
        pattern=r"^video/webm(?:;.*)?$",
    )


class RecordingResponse(BaseModel):
    id: str
    room_id: str
    user_id: int
    username: str
    title: str
    status: str
    content_type: str
    started_at: datetime
    last_chunk_at: datetime
    stopped_at: datetime | None
    chunk_count: int
    size_bytes: int
