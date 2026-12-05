<div align="center">

<img src="docs/images/inkflow-banner.svg" alt="InkFlow" width="100%" />

<br />

**A real-time collaborative whiteboard that turns a sentence into a diagram, and a diagram into code.**

[Live Demo](https://inkflow-collab.vercel.app/) &nbsp;·&nbsp; [Repository](https://github.com/AnushkaWaghmode/InkFlow-)

<br />

![React](https://img.shields.io/badge/React_19-111111?style=flat-square&logo=react&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-111111?style=flat-square&logo=vite&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-111111?style=flat-square&logo=fastapi&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-111111?style=flat-square&logo=postgresql&logoColor=white)
![WebSockets](https://img.shields.io/badge/WebSockets-111111?style=flat-square&logo=socketdotio&logoColor=white)
![Gemini](https://img.shields.io/badge/Gemini_API-111111?style=flat-square&logo=googlegemini&logoColor=white)

</div>

---

## Overview

InkFlow keeps planning, diagramming and implementation on one shared canvas. Teams create a room, share its Room ID, and work together in real time with live cursors, chat and persistent boards.

- **Real-time collaboration:** drawing, diagram edits, cursors, presence and chat are synchronised over WebSockets.
- **AI diagram generation:** describe a flowchart or architecture in plain language and Gemini returns a diagram that is validated and normalised before it reaches the board.
- **Diagram-to-code:** convert the diagram on the board into Java or Python source.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/landing-page.png" alt="Landing page and sign-in" /><br /><sub><b>Landing page and authentication</b></sub></td>
    <td width="50%"><img src="docs/images/landing-ai-canvas.png" alt="AI-assisted canvas preview" /><br /><sub><b>AI-assisted canvas preview</b></sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/dashboard.png" alt="Signed-in home with boards" /><br /><sub><b>Home: create, join and reopen boards</b></sub></td>
    <td width="50%"><img src="docs/images/whiteboard-ai-assistant.png" alt="Whiteboard with AI assistant" /><br /><sub><b>Whiteboard with the AI assistant</b></sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/collaborators.png" alt="Collaborators online in one room" /><br /><sub><b>Collaborators online in the same room</b></sub></td>
    <td width="50%"><img src="docs/images/diagram-to-code.png" alt="Diagram to code" /><br /><sub><b>Diagram converted to Java</b></sub></td>
  </tr>
</table>

## Key Features

| Area | Feature |
| :-- | :-- |
| **Access** | JWT-based registration and login; create a room or join with a Room ID |
| **Whiteboard** | Freehand drawing, eraser, shapes, colour and brush size, zoom and pan, undo and redo, PNG and JSON export |
| **Real-time** | Live sync of drawing and diagram events, participant presence, collaborator cursors, room chat |
| **Persistence** | Drawings, diagrams and chat stored in PostgreSQL and restored after a refresh |
| **AI** | Prompt to flowchart or architecture diagram; Java and Python code generation with preview, copy and download |
| **AI controls** | 50 monthly AI credits per user plus rate limiting |
| **Recording** | Record the board as WebM, then play it back or delete it |

## How It Works

1. A user signs in and receives a JWT.
2. They create a room (getting a Room ID) or join one with an ID.
3. Each client connects to the room over a WebSocket; the server replays the saved board state.
4. Strokes, diagram edits, cursors and chat messages are saved and broadcast to everyone in the room.
5. An AI prompt goes to the backend, Gemini returns a diagram, and the backend validates and normalises it before the board receives it. The diagram can then be converted to Java or Python.

## Architecture

```mermaid
flowchart LR
    subgraph Client["Frontend · React 19 + Vite · Vercel"]
        UI["Whiteboard UI<br/>HTML Canvas"]
    end

    subgraph Server["Backend · FastAPI · Render"]
        REST["REST API<br/>auth · rooms · AI · recordings"]
        WS["WebSocket endpoint<br/>/ws/ROOM_ID"]
        AI["AI service<br/>validation + normalisation<br/>credits + rate limit"]
    end

    DB[("PostgreSQL<br/>Neon")]
    FS[("Recording storage<br/>WebM chunks")]
    GEM["Gemini API"]

    UI -->|"HTTPS + JWT"| REST
    UI <-->|"WebSocket events"| WS
    REST --> DB
    WS --> DB
    REST --> AI
    AI -->|"prompt / structured JSON"| GEM
    REST --> FS
```

## Tech Stack

| Layer | Technologies |
| :-- | :-- |
| **Frontend** | React 19, Vite, JavaScript, CSS, HTML Canvas API |
| **Backend** | Python, FastAPI, Uvicorn, SQLAlchemy |
| **Database** | PostgreSQL (Neon in production) |
| **Real-time** | WebSockets |
| **Authentication** | JWT, Argon2 password hashing |
| **AI** | Google Gemini API |
| **Deployment** | Vercel (frontend), Render (backend), Neon (database) |

## AI Diagram Assistant

1. **Request:** a prompt such as "Login flowchart with error handling" is sent to `/ai/generate`. One credit is reserved and refunded if generation fails.
2. **Validation:** the response is checked independently of the model, with unique IDs, coordinates within range, and every edge pointing to an existing node.
3. **Normalisation:** node terminology is standardised and negative coordinates are shifted onto the visible canvas.
4. **Board update:** the diagram is synced to all collaborators, and nodes can be added, moved, edited and deleted.
5. **Diagram-to-code:** `/ai/generate-code` converts the diagram into formatted Java or Python for preview, copy and download.

## Getting Started

**Requirements:** Python 3.10+, a current Node.js LTS, PostgreSQL (local or hosted), and a Gemini API key.

```bash
git clone https://github.com/AnushkaWaghmode/InkFlow-.git
cd InkFlow-
```

<details>
<summary><b>Backend setup</b></summary>

**Windows PowerShell**

```powershell
cd backend
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload
```

**macOS / Linux / Git Bash**

```bash
cd backend
python -m venv venv
source venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload
```

Create `backend/.env` first:

```env
DATABASE_URL=            # or DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD
JWT_SECRET_KEY=
JWT_ALGORITHM=HS256
GEMINI_API_KEY=
CORS_ORIGINS=http://localhost:5173
INKFLOW_RECORDINGS_DIR=  # optional
```

The API runs at `http://127.0.0.1:8000` (docs at `/docs`). Tables are created on startup.

</details>

<details>
<summary><b>Frontend setup</b></summary>

```bash
cd frontend
npm install
npm run dev
```

Optional `frontend/.env`:

```env
VITE_API_URL=http://127.0.0.1:8000
VITE_WS_URL=ws://127.0.0.1:8000
```

The app runs at `http://localhost:5173`. Never commit `.env` files.

</details>

## API and WebSocket

<details>
<summary><b>REST endpoints</b></summary>

All endpoints except registration, login and `/health` require a Bearer JWT.

| Group | Endpoints |
| :-- | :-- |
| Auth | `POST /auth/register` · `POST /auth/login` · `GET /auth/me` |
| Rooms | `POST /rooms` · `GET /rooms` · `GET /rooms/{room_id}` · `PATCH /rooms/{room_id}` · `POST /rooms/join` · `DELETE /rooms/{room_id}` |
| AI | `GET /ai/credits` · `POST /ai/generate` · `POST /ai/generate-code` |
| Diagrams | `POST /diagrams/validate` |
| Recordings | `GET` and `POST /rooms/{room_id}/recordings` · `PUT /recordings/{id}/chunks/{index}` · `POST /recordings/{id}/stop` · `POST /recordings/{id}/interrupt` · `POST /recordings/{id}/playback-url` · `GET /recordings/{id}/media` · `GET /recordings/{id}/stream` · `DELETE /recordings/{id}` |

</details>

<details>
<summary><b>WebSocket events: <code>/ws/{ROOM_ID}</code></b></summary>

| Direction | Event `type` |
| :-- | :-- |
| Client → Server | `draw`, `draw_undo`, `draw_redo`, `diagram`, `clear` (owner only), `cursor`, `chat` |
| Server → Client | `presence`, `sync_complete`, `diagram_ack`, `diagram_conflict`, `error` |

</details>

<details>
<summary><b>Project structure</b></summary>

```text
InkFlow-/
├── backend/
│   ├── app/
│   │   ├── main.py              # App, rooms, recordings, WebSocket endpoint
│   │   ├── auth.py              # Register, login, JWT
│   │   ├── ai_routes.py         # Diagram and code generation (Gemini)
│   │   ├── ai_credits.py        # Monthly AI credits
│   │   ├── ai_rate_limit.py     # AI rate limiting
│   │   ├── diagram_routes.py    # Diagram validation endpoint
│   │   ├── diagram_schemas.py   # Diagram models
│   │   ├── models.py            # SQLAlchemy models
│   │   ├── database.py          # Engine and sessions
│   │   └── recording_storage.py # Recording chunks on disk
│   ├── migrations/              # SQL migrations
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── App.jsx              # Landing, auth, board dashboard
│   │   ├── Board.jsx            # Whiteboard, panels, real-time client
│   │   ├── diagramRenderer.js
│   │   └── components/LandingCanvas.jsx
│   └── package.json
└── docs/images/                 # README assets
```

</details>

## Deployment

The frontend is deployed on **Vercel**, the backend on **Render**, and the database on **Neon** (PostgreSQL). Recordings are stored on the backend's file system, so hosts with ephemeral disks need persistent storage for recordings to survive restarts.

## Future Improvements

Not implemented yet:

- Distinct colours for each collaborator
- WebSocket reconnection with automatic state recovery
- Stronger conflict handling for simultaneous diagram edits
- Image upload on the canvas
- Automated tests and CI

## Author

**Anushka Waghmode**

[GitHub](https://github.com/AnushkaWaghmode) &nbsp;·&nbsp; [LinkedIn](https://www.linkedin.com/in/anushka-waghmode/) &nbsp;·&nbsp; [Portfolio](https://anushkawaghmode.vercel.app/)

