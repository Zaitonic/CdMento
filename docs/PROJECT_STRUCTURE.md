# Project structure

Run the frontend and backend together from the repository root with `npm run dev:all`. Vite serves the frontend; the Python API runs on port 8000. The deployed application uses separate Vercel web and API services defined in `vercel.json`.

## Root directories

| Path        | Purpose                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `frontend/` | React application, feature pages, styles, PWA assets, and frontend tests.                       |
| `backend/`  | FastAPI application, schemas, AI gateway, repositories, document processing, and backend tests. |
| `firebase/` | Firestore and Firebase Storage security rules.                                                  |
| `docs/`     | Setup guides, project documentation, plans, history, examples, and third-party license notices. |
| `scripts/`  | Local development and Vercel install/run helpers.                                               |
| `postman/`  | Postman API collection and local environment template.                                          |

Root configuration includes `package.json`, `package-lock.json`, `pyproject.toml`, `.python-version`, `requirements.txt`, `.env.example`, `.gitignore`, `Dockerfile`, and `vercel.json`. Generated build output, local databases/uploads, caches, virtual environments, dependency folders, and local environment files are ignored by Git.

## Frontend features

Feature implementations live under `frontend/src/features/`:

- `home/` — workspace landing page and study shortcuts.
- `notebooks/` — notebook library and notebook actions.
- `sources/` — source management, upload/paste, reading, extraction status, and Reviewer Studio.
- `notes/` — TipTap editor, note list, and heading outline.
- `assistant/` — source-grounded chat, conversation history, and reference desk.
- `flashcards/`, `quizzes/`, and `mindmaps/` — generated and manually edited study materials and practice.
- `focus/` — focus sessions and tasks.
- `mentosearch/` — scholarly search, year filters, citations, and topic briefs.
- `profile/` and `admin/` — profile/support and administration screens.
- `study/` — shared AI artifact, evidence, and feature helpers.
- `cloud/` — workspace data/export panel.

`frontend/src/Root.tsx` handles public and protected app routing. `frontend/src/App.tsx` owns the signed-in workspace shell and feature routes. Shared session, API, paths, and workspace state helpers live in `frontend/src/lib/`.

## Backend and persistence

- `backend/main.py` defines the FastAPI routes, authentication dependencies, ownership checks, and admin APIs.
- `backend/schemas.py` defines validated request and response models.
- `backend/ai.py` assembles grounded AI requests and validates generated artifacts.
- `backend/providers/gateway.py` routes requests through configured providers, applies provider order, timeouts, cooldowns, and safe error handling.
- `backend/repository.py` implements the generic SQLite and Firestore record stores.
- `backend/services.py`, `backend/documents.py`, and `backend/ocr.py` manage ingestion jobs, text extraction, and local OCR.
- `backend/storage.py` handles local or configured cloud storage for original files.

Local SQLite mode uses one `records` table with owner, record kind, ID, and JSON body columns. Firestore mode stores records in per-owner kind subcollections; large record payloads can use `record_payloads` and its `parts` subcollection. These are generic records rather than separate SQL tables for each feature. See the root README for the diagrams and security boundaries.

## Local configuration

Copy `.env.example` to `.env` for local configuration and keep `.env` untracked. Only public client configuration belongs in `VITE_` variables. AI-provider credentials, Firebase service credentials, and email credentials must remain server-side. See [AI setup](AI_SETUP.md), [Google authentication](GOOGLE_AUTH.md), and the root [README](../README.md).
