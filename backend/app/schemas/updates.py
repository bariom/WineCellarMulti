from typing import Literal

from pydantic import BaseModel


class UpdatesResponse(BaseModel):
    """What appeared since the user's last visit: wines with new offers, new articles."""

    offers: int
    news: int


class UpdatesSeen(BaseModel):
    section: Literal["offers", "news"]
