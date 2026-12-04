
import os
import time
from dotenv import load_dotenv
from google import genai
from google.genai import types
from app.diagram_schemas import Diagram

load_dotenv()

client = genai.Client(
    api_key=os.getenv("GEMINI_API_KEY"),
    http_options=types.HttpOptions(
        api_version="v1",
        timeout=120000
    )
)

simple_schema = {
    "type": "OBJECT",
    "properties": {
        "title": {"type": "STRING"},
        "diagram_type": {"type": "STRING"},
        "nodes": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "id": {"type": "STRING"},
                    "type": {"type": "STRING"},
                    "label": {"type": "STRING"},
                    "x": {"type": "NUMBER"},
                    "y": {"type": "NUMBER"}
                },
                "required": ["id", "type", "label", "x", "y"]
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
                "required": ["id", "source", "target"]
            }
        }
    },
    "required": ["title", "diagram_type", "nodes", "edges"]
}

prompt = """
Generate a login flowchart.
Include Start, Enter Credentials, Validate Credentials,
Dashboard for valid credentials, and Error for invalid credentials.
Use unique IDs and connect the nodes correctly.
Coordinates must be numbers.
"""

print("Testing simplified structured diagram generation...")
start = time.time()

try:
    interaction = client.interactions.create(
        model="gemini-3.1-flash-lite",
        input=prompt,
        response_format={
            "type": "text",
            "mime_type": "application/json",
            "schema": simple_schema
        },
        timeout=120
    )

    print("\nRaw response:")
    print(interaction.output_text)
    diagram = Diagram.model_validate_json(interaction.output_text)

    print("\nPYDANTIC VALIDATION SUCCESS!")
    print("Title:", diagram.title)
    print("Nodes:", len(diagram.nodes))
    print("Edges:", len(diagram.edges))

    print("\nSUCCESS! Structured JSON generated.")
    print("Time:", round(time.time() - start, 2), "seconds")

except Exception as error:
    print("\nFAILED:", repr(error))
    print("Time:", round(time.time() - start, 2), "seconds")
