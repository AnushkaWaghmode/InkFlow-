# InkFlow – AI-Powered Collaborative Whiteboard

InkFlow is an AI-powered, real-time collaborative whiteboard that enables users to brainstorm, create diagrams, and collaborate in shared workspaces.

Built using **React, FastAPI, PostgreSQL, WebSockets, and Google Gemini AI**, InkFlow bridges visual thinking and software development through AI-powered diagram generation and Diagram-to-Code conversion.

## Features

- **Authentication:** JWT-based user authentication.
- **Collaborative Rooms:** Create and join rooms using unique room IDs.
- **Interactive Whiteboard:** Drawing, erasing, color selection, brush-size controls, zoom and pan.
- **Real-Time Collaboration:** Synchronize drawings, diagrams, node edits, and collaborator presence using WebSockets.
- **AI Diagram Generation:** Generate structured flowcharts and architecture diagrams from natural-language prompts.
- **Diagram Editor:** Add, delete, move, and edit diagram nodes.
- **Diagram-to-Code:** Convert diagrams into Java and Python source code.
- **Code Export:** Preview, copy, and download generated code.
- **Real-Time Chat:** Communicate with collaborators inside rooms.
- **Persistence:** Store drawings, diagrams, and chat messages in PostgreSQL and restore them after refresh.

## Tech Stack

| Component | Technologies |
|---|---|
| Frontend | React, Vite, JavaScript, CSS |
| Backend | Python, FastAPI |
| Database | PostgreSQL, SQLAlchemy |
| Real-Time | WebSockets |
| Authentication | JWT |
| AI | Google Gemini API |
| Drawing | HTML5 Canvas API |

## Project Structure

```text
InkFlow/
├── frontend/
│   ├── src/
│   └── package.json
│
├── backend/
│   ├── app/
│   │   ├── main.py
│   │   ├── models.py
│   │   ├── database.py
│   │   ├── auth.py
│   │   ├── ai_routes.py
│   │   ├── diagram_routes.py
│   │   └── diagram_schemas.py
│   └── requirements.txt
│
└── README.md
```

## Getting Started

**1. Clone the repository**

```bash
git clone <YOUR_GITHUB_REPOSITORY_URL>
cd InkFlow
```

**2. Set up the backend**

```powershell
cd backend
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload
```

**3. Set up the frontend**

Open another terminal:

```powershell
cd frontend
npm install
npm run dev
```

**4. Configure environment variables**

Create a `.env` file inside the backend directory:

```env
GEMINI_API_KEY=your_gemini_api_key
JWT_SECRET_KEY=your_secret_key
JWT_ALGORITHM=HS256
DB_PASSWORD=your_postgresql_password
```

Create a PostgreSQL database named `inkflow_db` and ensure the database configuration matches your local setup.

Frontend: `http://localhost:5173`

Backend API documentation: `http://127.0.0.1:8000/docs`

## Development Progress

### Completed

- [x] JWT authentication and collaborative rooms.
- [x] Interactive whiteboard and drawing tools.
- [x] Real-time drawing and diagram synchronization.
- [x] PostgreSQL persistence.
- [x] AI-powered diagram generation.
- [x] Diagram editing and node manipulation.
- [x] Real-time chat and collaborator presence.
- [x] Java and Python code generation.
- [x] Code preview, copy, and download.

### Remaining Work

- [ ] WebSocket reconnection and recovery.
- [ ] Concurrent editing conflict handling.
- [ ] Undo and Redo.
- [ ] Board history and version management.
- [ ] Advanced collaboration features.
- [ ] UI redesign and responsiveness.
- [ ] Video calling and screen sharing.
- [ ] Testing, deployment, and documentation.

## Future Enhancements

- Multiple diagrams per room.
- Additional programming languages.
- Advanced AI-assisted diagram editing.
- Secure code execution.
- Video conferencing and screen sharing.

## Author

**Anushka Waghmode**

---

**InkFlow — Think. Draw. Collaborate. Build.**

*Turning visual ideas into structured, actionable solutions.*
