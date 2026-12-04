
import json
import logging
import math
import os
import re
from typing import Literal

from dotenv import load_dotenv
from fastapi import APIRouter, HTTPException, Depends
from sqlalchemy.orm import Session
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
)
from google import genai
from google.genai import types

from .ai_rate_limit import enforce_ai_rate_limit
from .diagram_schemas import Diagram
from .auth import get_current_user
from .database import get_db
from .ai_credits import (
    reserve_ai_credit,
    consume_ai_credit,
    refund_ai_credit,
    get_ai_credit_balance,
)
from . import models


load_dotenv()

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/ai",
    tags=["AI Diagram Generation"]
)


# ==========================================
# GEMINI API CONFIGURATION
# ==========================================

api_key = os.getenv("GEMINI_API_KEY")

client = (
    genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(
            api_version="v1",
            timeout=120000
        )
    )
    if api_key else None
)


# ==========================================
# REQUEST MODELS
# ==========================================

class DiagramPrompt(BaseModel):
    prompt: str = Field(
        min_length=5,
        max_length=1000
    )


class CodeGenerationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    diagram: Diagram

    language: Literal["java", "python"]


# ==========================================
# RESPONSE MODELS
# ==========================================

class CodeGenerationResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    language: Literal["java", "python"]

    filename: str

    code: str = Field(
        min_length=1,
        max_length=30000
    )

    explanation: str = Field(
        min_length=1,
        max_length=2000
    )


class AICreditBalance(BaseModel):
    credits_remaining: int
    monthly_allowance: int
    period_start: str
    resets_at: str


# ==========================================
# DIAGRAM NODE VALIDATION
# ==========================================

VALID_NODE_TYPES = [
    "start",
    "end",
    "process",
    "decision",
    "input",
    "output"
]


GEMINI_DIAGRAM_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "title": {"type": "STRING"},
        "diagram_type": {
            "type": "STRING",
            "enum": ["flowchart", "architecture"]
        },
        "nodes": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "id": {"type": "STRING"},
                    "type": {
                        "type": "STRING",
                        "enum": VALID_NODE_TYPES
                    },
                    "label": {"type": "STRING"},
                    "x": {"type": "NUMBER"},
                    "y": {"type": "NUMBER"}
                },
                "required": [
                    "id", "type", "label", "x", "y"
                ]
            }
        },
        "edges": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "id": {"type": "STRING"},
                    "source": {"type": "STRING"},
                    "target": {"type": "STRING"},
                    "label": {"type": "STRING"}
                },
                "required": [
                    "id", "source", "target"
                ]
            }
        }
    },
    "required": [
        "title", "diagram_type", "nodes", "edges"
    ]
}


# ==========================================
# GEMINI CODE GENERATION SCHEMA
# ==========================================

GEMINI_CODE_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "language": {
            "type": "STRING",
            "enum": ["java", "python"]
        },
        "filename": {"type": "STRING"},
        "code": {"type": "STRING"},
        "explanation": {"type": "STRING"}
    },
    "required": [
        "language", "filename", "code", "explanation"
    ]
}


# ==========================================
# DIAGRAM NORMALIZATION
# ==========================================

def normalize_diagram_nodes(payload: dict) -> dict:
    """
    Normalize node terminology and shift negative
    coordinates into the positive canvas area.
    """

    nodes = payload.get("nodes", [])

    start_terms = {
        "start", "begin", "beginning",
        "initialize", "initialization"
    }

    end_terms = {
        "end", "stop", "finish", "exit",
        "terminate", "termination",
        "complete", "completed"
    }

    for node in nodes:
        if not isinstance(node, dict):
            continue

        node_type = str(
            node.get("type", "")
        ).strip().lower()

        if node_type != "terminator":
            continue

        label = str(
            node.get("label", "")
        ).lower()

        label_words = set(
            re.findall(r"[a-z]+", label)
        )

        if label_words & start_terms:
            node["type"] = "start"

        elif label_words & end_terms:
            node["type"] = "end"

        else:
            raise ValueError(
                f"Ambiguous terminator node: "
                f"id={node.get('id')}, "
                f"label={node.get('label')}"
            )

    # Shift all nodes together to preserve relative layout.
    if nodes:
        try:
            coordinates = [
                (float(node["x"]), float(node["y"]))
                for node in nodes
            ]

            min_x = min(x for x, y in coordinates)
            min_y = min(y for x, y in coordinates)

            offset_x = max(0, 50 - min_x)
            offset_y = max(0, 50 - min_y)

            for node in nodes:
                node["x"] = round(
                    float(node["x"]) + offset_x, 2
                )
                node["y"] = round(
                    float(node["y"]) + offset_y, 2
                )

        except (KeyError, TypeError, ValueError):
            # Let validation report missing or invalid coordinates.
            pass

    return payload


# ==========================================
# SERVER-SIDE DIAGRAM GRAPH VALIDATION
# ==========================================

def validate_diagram_graph(payload: dict) -> None:
    """
    Validate diagram structure independently of Gemini's output.

    Checks:
    - Node and edge IDs are unique and non-empty.
    - Coordinates are finite numbers between 0 and 10000.
    - Every edge references existing nodes.
    """

    if not isinstance(payload, dict):
        raise ValueError("Diagram response must be a JSON object.")

    nodes = payload.get("nodes")
    edges = payload.get("edges")

    if not isinstance(nodes, list):
        raise ValueError("Diagram nodes must be a list.")

    if not isinstance(edges, list):
        raise ValueError("Diagram edges must be a list.")

    node_ids = set()
    edge_ids = set()

    # Validate nodes.
    for index, node in enumerate(nodes):

        if not isinstance(node, dict):
            raise ValueError(
                f"Node at index {index} must be an object."
            )

        node_id = node.get("id")

        if (
            not isinstance(node_id, str)
            or not node_id.strip()
        ):
            raise ValueError(
                f"Node at index {index} has an invalid ID."
            )

        if node_id in node_ids:
            raise ValueError(
                f"Duplicate node ID: {node_id}"
            )

        node_ids.add(node_id)

        for coordinate in ("x", "y"):

            value = node.get(coordinate)

            if (
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or not math.isfinite(value)
            ):
                raise ValueError(
                    f"Node {node_id} has an invalid {coordinate} coordinate."
                )

            if not 0 <= value <= 10000:
                raise ValueError(
                    f"Node {node_id} has a {coordinate} coordinate "
                    "outside the allowed range."
                )

    # Validate edges.
    for index, edge in enumerate(edges):

        if not isinstance(edge, dict):
            raise ValueError(
                f"Edge at index {index} must be an object."
            )

        edge_id = edge.get("id")

        if (
            not isinstance(edge_id, str)
            or not edge_id.strip()
        ):
            raise ValueError(
                f"Edge at index {index} has an invalid ID."
            )

        if edge_id in edge_ids:
            raise ValueError(
                f"Duplicate edge ID: {edge_id}"
            )

        edge_ids.add(edge_id)

        source = edge.get("source")
        target = edge.get("target")

        if not isinstance(source, str) or not source.strip():
            raise ValueError(
                f"Edge {edge_id} has an invalid source."
            )

        if not isinstance(target, str) or not target.strip():
            raise ValueError(
                f"Edge {edge_id} has an invalid target."
            )

        if source not in node_ids:
            raise ValueError(
                f"Edge {edge_id} references a non-existent source node."
            )

        if target not in node_ids:
            raise ValueError(
                f"Edge {edge_id} references a non-existent target node."
            )


# ==========================================
# SOURCE CODE NORMALIZATION
# ==========================================

def normalize_source_code(code: str) -> str:

    code = code.strip()

    code = re.sub(
        r"^\s*```(?:java|python)?\s*\n?",
        "",
        code,
        flags=re.IGNORECASE
    )

    code = re.sub(
        r"\n?```\s*$",
        "",
        code
    )

    if "\n" not in code and "\\n" in code:
        code = code.replace("\\r\\n", "\n")
        code = code.replace("\\n", "\n")
        code = code.replace("\\t", "    ")

    code = code.replace("\r\n", "\n")
    code = code.replace("\r", "\n")

    return code.strip() + "\n"


# ==========================================
# AI CODE FORMATTING REPAIR
# ==========================================

def format_generated_code(
    code: str,
    language: str
) -> str:

    code = normalize_source_code(code)

    if len(code.splitlines()) > 1:
        return code

    if len(code.strip()) < 80:
        return code

    formatting_instruction = f"""
    You are a professional {language} code formatter.

    Reformat the following source code into properly
    formatted, readable {language} source code.

    STRICT RULES:

    1. Preserve the exact existing program logic.
    2. Do not add new functionality.
    3. Do not remove any functionality.
    4. Do not rename variables, methods, classes or functions.
    5. Do not change conditions or expressions.
    6. Do not change the program's behavior.
    7. Insert proper line breaks between statements.
    8. Use four spaces for each indentation level.
    9. Format nested blocks and methods correctly.
    10. Keep comments and TODOs intact.
    11. Return only formatted source code.
    12. Do not return JSON or Markdown code fences.
    13. Do not add explanations.

    SOURCE CODE:

    {code}
    """

    interaction = client.interactions.create(
        model="gemini-3.1-flash-lite",
        input=formatting_instruction,
        response_format={
            "type": "text",
            "mime_type": "text/plain"
        },
        timeout=120
    )

    if not interaction.output_text:
        raise ValueError(
            "Gemini could not format the generated source code."
        )

    formatted_code = normalize_source_code(
        interaction.output_text
    )

    if len(formatted_code.splitlines()) <= 1:
        raise ValueError(
            "Generated code could not be formatted into "
            "multiple lines. Please try again."
        )

    return formatted_code


# ==========================================
# SAFE CREDIT REFUND
# ==========================================

def refund_reserved_credit_safely(
    db: Session,
    user_id: int,
    reservation_id: str,
):
    """Attempt a refund without masking the original generation error."""

    try:
        refunded = refund_ai_credit(
            db,
            user_id,
            reservation_id,
        )

        if not refunded:
            logger.info(
                "AI credit reservation %s was not refunded; "
                "it may already be finalized or belong to an expired period.",
                reservation_id,
            )

    except Exception:
        logger.exception(
            "Failed to refund AI credit reservation %s.",
            reservation_id,
        )


# ==========================================
# AI CREDIT BALANCE
# ==========================================

@router.get(
    "/credits",
    response_model=AICreditBalance
)
def get_ai_credits(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    balance = get_ai_credit_balance(
        db,
        current_user.id
    )

    return AICreditBalance(
        credits_remaining=balance["credits_remaining"],
        monthly_allowance=balance["monthly_allowance"],
        period_start=balance["period_start"],
        resets_at=balance["resets_at"]
    )


# ==========================================
# DIAGRAM GENERATION
# ==========================================

@router.post(
    "/generate",
    response_model=Diagram
)
def generate_diagram(
    data: DiagramPrompt,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):

    if client is None:
        raise HTTPException(
            status_code=500,
            detail="Gemini API key is not configured."
        )

    # Apply short-term rate limit before reserving a credit.
    enforce_ai_rate_limit(
        db,
        current_user.id
    )

    reservation_id = reserve_ai_credit(
        db,
        current_user.id
    )

    try:
        # Build the instruction inside the protected block.
        instruction = f"""
        You are an expert software architect, system designer,
        and professional diagram generator.

        Transform the user's idea into a complete, clear,
        logically structured and visually organized diagram.

        USER PROMPT:
        {data.prompt}

        IMPORTANT:
        Users may provide short, incomplete or non-technical prompts.
        Do not expect users to specify every component.
        Understand their intent and intelligently infer
        the important components, steps and relationships.

        1. UNDERSTAND THE REQUEST

        - Identify the main purpose of the requested system or process.
        - Infer reasonable missing details from the user's description.
        - Identify essential components and their responsibilities.
        - Do not ask the user for additional details.
        - Do not invent unnecessary functionality.
        - Keep the diagram relevant to the original request.

        2. CHOOSE THE DIAGRAM TYPE

        - Use architecture for applications, software systems,
          platforms, networks and technical system designs.
        - Use flowchart for workflows, algorithms, procedures,
          decision-making and sequential processes.
        - Choose the most appropriate type automatically.

        3. DIAGRAM COMPLETENESS

        - Include all important components needed to explain the concept.
        - For architecture diagrams, include relevant clients,
          services, processing components, databases and integrations.
        - For flowcharts, include a meaningful start, important steps,
          decisions, branches and appropriate endpoints.
        - Include important inputs and outputs where relevant.
        - Use approximately 6-12 nodes for a typical system diagram.
        - Use fewer nodes for genuinely simple processes.
        - Use additional nodes only when the concept requires them.
        - Never add nodes just to reach a target count.

        4. ARCHITECTURE ORGANIZATION

        - Organize components into logical visual layers.
        - Put users and external clients toward the top.
        - Put gateways and entry points below clients.
        - Put application services in the middle.
        - Put databases and storage toward the bottom.
        - Put supporting services and integrations in appropriate positions.
        - Represent communication using directional edges.
        - Keep related services close together.

        5. FLOWCHART ORGANIZATION

        - Arrange the flow primarily from top to bottom.
        - Use start and end nodes appropriately.
        - Place decisions at meaningful branching points.
        - Label decision branches clearly, such as Yes and No.
        - Keep related operations close together.
        - Avoid unnecessary crossing connections.

        6. VISUAL LAYOUT AND COORDINATES

        - All coordinates must be non-negative.
        - Keep coordinates between 0 and 10000.
        - Use consistent horizontal and vertical spacing.
        - Use a structured grid rather than random positions.
        - Avoid overlapping nodes.
        - Avoid placing all nodes at the same coordinates.
        - Distribute components evenly across the canvas.
        - Leave sufficient space for edge labels.
        - Keep the diagram balanced and readable.

        7. CONNECTIONS

        - Every edge must have a unique ID.
        - Every node must have a unique ID.
        - Every edge source and target must reference existing node IDs.
        - Use directional connections that represent meaningful relationships.
        - Do not create unnecessary connections between unrelated components.
        - Use concise edge labels where they improve understanding.
        - Do not leave important components disconnected.

        8. NODE TYPES

        Node types MUST be exactly one of:
        start, end, process, decision, input, output.

        - Use start and end for flowchart entry and exit.
        - Use process for services, operations and system components.
        - Use decision for branching conditions.
        - Use input and output for data entering or leaving a process.
        - Never use terminator, terminal or any other node type.

        9. LABEL QUALITY

        - Use concise, meaningful labels.
        - Prefer names that clearly describe each component.
        - Avoid long paragraphs inside nodes.
        - Avoid vague labels such as Step 1 or Component 1.

        10. FINAL VALIDATION

        Before returning:
        - Verify the diagram represents the user's request.
        - Verify important components are present.
        - Verify all edges reference existing nodes.
        - Verify IDs are unique.
        - Verify coordinates are non-negative.
        - Verify the layout is balanced and readable.
        - Verify the output follows the JSON schema.

        Return only structured JSON matching the provided schema.
        """

        interaction = client.interactions.create(
            model="gemini-3.1-flash-lite",
            input=instruction,
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": GEMINI_DIAGRAM_SCHEMA
            },
            timeout=120
        )

        if not interaction.output_text:
            raise ValueError(
                "Gemini returned an empty response."
            )

        generated_data = json.loads(
            interaction.output_text
        )

        generated_data = normalize_diagram_nodes(
            generated_data
        )

        # Enforce graph and coordinate rules on the server.
        validate_diagram_graph(generated_data)

        diagram = Diagram.model_validate(
            generated_data
        )

        if not consume_ai_credit(
            db,
            current_user.id,
            reservation_id,
        ):
            raise RuntimeError(
                "AI credit reservation could not be finalized."
            )

        return diagram

    except HTTPException:
        refund_reserved_credit_safely(
            db,
            current_user.id,
            reservation_id,
        )
        raise

    except ValidationError:
        logger.exception(
            "Generated diagram failed schema validation."
        )

        refund_reserved_credit_safely(
            db,
            current_user.id,
            reservation_id,
        )

        raise HTTPException(
            status_code=502,
            detail="The generated diagram was invalid. Please try again.",
        )

    except Exception:
        logger.exception(
            "Diagram generation failed."
        )

        refund_reserved_credit_safely(
            db,
            current_user.id,
            reservation_id,
        )

        raise HTTPException(
            status_code=502,
            detail="Diagram generation failed. Please try again.",
        )


# ==========================================
# DIAGRAM-TO-CODE GENERATION
# ==========================================

def build_code_generation_instruction(
    diagram: Diagram,
    language: str
) -> str:

    diagram_json = json.dumps(
        diagram.model_dump(),
        indent=2
    )

    if language == "java":
        language_instructions = """
        JAVA REQUIREMENTS:

        - Generate valid Java source code.
        - Use a public class named GeneratedProgram.
        - The filename must be GeneratedProgram.java.
        - For flowcharts, include a public static void main method.
        - Use appropriate Java data types and control structures.
        - Represent decisions using if/else statements.
        - Represent repeated paths using loops when supported.
        - Use meaningful variable and method names.
        - Keep code readable and properly formatted.
        - Use actual newline characters between statements.
        - Never return the entire program on a single line.
        - Use four spaces for every indentation level.
        - Put braces on appropriate lines.
        - Do not use external libraries.
        """

    else:
        language_instructions = """
        PYTHON REQUIREMENTS:

        - Generate valid Python 3 source code.
        - Use clear function and variable names.
        - For flowcharts, include a main() function.
        - Include the standard __main__ entry point.
        - Represent decisions using if/elif/else statements.
        - Represent repeated paths using loops when supported.
        - Use meaningful variable and method names.
        - Keep code readable and properly formatted.
        - Use actual newline characters between statements.
        - Never return the entire program on a single line.
        - Use four spaces for each indentation level.
        - Do not use external libraries.
        """

    return f"""
    You are an experienced software engineer.

    Convert the following structured diagram into source code.

    DIAGRAM:
    {diagram_json}

    TARGET LANGUAGE:
    {language}

    DIAGRAM TYPE:
    {diagram.diagram_type}

    {language_instructions}

    GENERAL REQUIREMENTS:

    1. Understand the diagram before generating code.
    2. Use node labels to understand operations and decisions.
    3. Use edges to determine execution flow and relationships.
    4. Preserve the meaning and logical order of the diagram.
    5. Use edge labels such as Yes, No, True and False
       to identify decision branches.
    6. Do not invent major functionality.
    7. Use TODO comments for unspecified implementation details.
    8. Never claim unspecified business logic is implemented.

    FLOWCHART REQUIREMENTS:

    - Convert start and end nodes into program entry and exit flow.
    - Convert process nodes into executable statements or functions.
    - Convert input nodes into appropriate input operations.
    - Convert output nodes into print/output statements.
    - Convert decision nodes into conditional statements.
    - Use edge connections and branch labels to determine flow.
    - Handle cycles as loops when their structure supports it.
    - Do not silently discard branches.

    ARCHITECTURE REQUIREMENTS:

    - Generate a structured class/module skeleton.
    - Use meaningful class names derived from node labels.
    - Represent process nodes as classes, methods or components.
    - Represent relationships using fields, parameters,
      references or comments where appropriate.
    - Include useful constructors and method signatures.
    - Do not pretend a class skeleton is a complete application.
    - Use TODO comments for unspecified implementation details.

    OUTPUT REQUIREMENTS:

    Return only JSON matching the provided response schema.

    The JSON must contain:
    - language
    - filename
    - code
    - explanation

    The code field must contain real newline characters
    and proper indentation.

    Do not encode the entire source code as one long line.
    Do not wrap JSON in Markdown code fences.
    Do not include extra text outside the JSON.
    """


@router.post(
    "/generate-code",
    response_model=CodeGenerationResult
)
def generate_code(
    data: CodeGenerationRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):

    if client is None:
        raise HTTPException(
            status_code=500,
            detail="Gemini API key is not configured."
        )

    # Apply short-term rate limit before reserving a credit.
    enforce_ai_rate_limit(
        db,
        current_user.id
    )

    # Reserve one shared monthly credit.
    reservation_id = reserve_ai_credit(
        db,
        current_user.id
    )

    try:
        instruction = build_code_generation_instruction(
            data.diagram,
            data.language
        )

        interaction = client.interactions.create(
            model="gemini-3.1-flash-lite",
            input=instruction,
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": GEMINI_CODE_SCHEMA
            },
            timeout=120
        )

        if not interaction.output_text:
            raise ValueError(
                "Gemini returned an empty code response."
            )

        generated_data = json.loads(
            interaction.output_text
        )

        result = CodeGenerationResult.model_validate(
            generated_data
        )

        if result.language != data.language:
            raise ValueError(
                "Gemini returned code in a different language "
                "than the requested language."
            )

        formatted_code = format_generated_code(
            result.code,
            data.language
        )

        filename = (
            "GeneratedProgram.java"
            if data.language == "java"
            else "generated_program.py"
        )

        response = CodeGenerationResult(
            language=data.language,
            filename=filename,
            code=formatted_code,
            explanation=result.explanation
        )

        if not consume_ai_credit(
            db,
            current_user.id,
            reservation_id,
        ):
            raise RuntimeError(
                "AI credit reservation could not be finalized."
            )

        return response

    except HTTPException:
        refund_reserved_credit_safely(
            db,
            current_user.id,
            reservation_id,
        )
        raise

    except ValidationError:
        logger.exception(
            "Generated code failed schema validation."
        )

        refund_reserved_credit_safely(
            db,
            current_user.id,
            reservation_id,
        )

        raise HTTPException(
            status_code=502,
            detail="Generated code was invalid. Please try again.",
        )

    except Exception:
        logger.exception(
            "Code generation failed."
        )

        refund_reserved_credit_safely(
            db,
            current_user.id,
            reservation_id,
        )

        raise HTTPException(
            status_code=502,
            detail="Code generation failed. Please try again.",
        )
