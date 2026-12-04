from fastapi import APIRouter, Depends

from .auth import get_current_user
from .diagram_schemas import Diagram
from . import models

router = APIRouter(
    prefix="/diagrams",
    tags=["Diagrams"],
    dependencies=[Depends(get_current_user)],
)


@router.post("/validate")
def validate_diagram(diagram: Diagram):
    return {
        "valid": True,
        "diagram": diagram.model_dump(),
    }