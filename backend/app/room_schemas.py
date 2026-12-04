from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class RenameRoomRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: str = Field(min_length=1, max_length=60)


class RoomResponse(BaseModel):
    room_id: str
    title: str
    role: str
    created_at: datetime
    last_edited_at: datetime
