
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class DiagramNode(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    type: Literal[
        "start",
        "end",
        "process",
        "decision",
        "input",
        "output"
    ]
    label: str = Field(min_length=1, max_length=120)
    x: float = Field(ge=0, le=10000)
    y: float = Field(ge=0, le=10000)


class DiagramEdge(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    source: str
    target: str
    label: str | None = Field(default=None, max_length=100)


class Diagram(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=150)
    diagram_type: Literal["flowchart", "architecture"] = "flowchart"
    nodes: list[DiagramNode] = Field(min_length=1, max_length=100)
    edges: list[DiagramEdge] = Field(default_factory=list, max_length=200)

    @model_validator(mode="after")
    def validate_diagram(self):
        node_ids = [node.id for node in self.nodes]
        edge_ids = [edge.id for edge in self.edges]

        if len(node_ids) != len(set(node_ids)):
            raise ValueError("Node IDs must be unique")

        if len(edge_ids) != len(set(edge_ids)):
            raise ValueError("Edge IDs must be unique")

        known_nodes = set(node_ids)

        for edge in self.edges:
            if edge.source not in known_nodes:
                raise ValueError(
                    f"Unknown source node: {edge.source}"
                )

            if edge.target not in known_nodes:
                raise ValueError(
                    f"Unknown target node: {edge.target}"
                )

        return self
