# CdMento

### A place to understand what you study.

[![React](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-8-646cff?logo=vite&logoColor=white)](https://vite.dev/)
[![FastAPI](https://img.shields.io/badge/API-FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![License: ISC](https://img.shields.io/badge/License-ISC-blue.svg)](https://opensource.org/license/isc-license-txt/)

**Live application:** [cdmento-study-7.vercel.app](https://cdmento-study-7.vercel.app/)

CdMento is a web-based study workspace and Progressive Web App (PWA) developed as a **BSIT Integrated Final Project at Colegio de Montalban**. It helps learners organize course materials, understand difficult topics, and turn reading into notes and active-recall practice.

## Features

### Study workspace

- **Notebooks** organize a learner’s sources, notes, and study activities.
- **Sources** accept PDF, DOCX, TXT, and pasted text. The source reader shows original files alongside extracted text and page references.
- **Notes** provide a rich-text editor, saved notes, and a heading-based outline.
- **Reviewer Studio** creates source-grounded reviewers, section explanations, and practice questions; reviewers can be saved as notes.
- **AI Assistant** answers questions using selected sources, cites supporting passages, and keeps conversations by notebook.
- **Flashcards** create and edit decks, support practice and review scheduling with FSRS, and save review results.
- **Quizzes** generate or author questions, with practice and timed exam modes, saved attempts, grading, and feedback.
- **Mind Maps** create and edit concept maps with connected nodes and edges.
- **Focus Timer and Tasks** track focus sessions and manage a study checklist.
- **MentoSearch** searches supported scholarly indexes, filters by publication year, displays paper citations, and creates evidence-based topic briefs. Google Scholar results require a configured server-side SerpApi or Serper key; without one, the source reports that it is not configured.

### Accounts and administration

- **Authentication** supports local demo mode, Google sign-in, and Firebase-backed identity, along with email/password signup, verification, and password reset flows.
- **Profile and feedback** provide account settings and a form for support requests and bug reports.
- **Admin Panel** includes dashboard metrics, account and role management, access logs, activity feed, feedback tickets, error logs, and system information.

### Documents, security, and installability

- **Document ingestion** extracts text from PDF, DOCX, and TXT. RapidOCR can recognize eligible scanned PDF pages on the backend CPU; OCR itself does not call an AI provider.
- **Account-scoped data access** checks authenticated ownership and parent notebook access in the API.
- **PWA support** includes a web app manifest, install flow, and service worker asset caching.

## AI architecture

AI features share the server-side gateway in `backend/providers/gateway.py`. Provider credentials remain in backend environment configuration; they are not placed in frontend `VITE_` settings or returned by the status endpoint.

| Route order                   | Provider                                                | Model and behavior                                                                                                                                                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Primary when configured       | **Numes AI**                                            | Default model `deepseek/deepseek-v4.1-flash:free`; gateway places Numes first when its key, HTTPS endpoint, and free model pass validation.                                                                                                                                                        |
| Default fallbacks             | **Cloudflare Workers AI, FreeLLMAPI, Groq, OpenRouter** | Default order is Cloudflare, FreeLLMAPI, Groq, then OpenRouter. Defaults include Cloudflare `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, FreeLLMAPI `ministral-8b-latest`, and Groq `openai/gpt-oss-120b` (or the allowed `openai/gpt-oss-20b`). OpenRouter requires a configured `:free` model ID. |
| Optional built-in presets     | **Google AI Studio (Gemini), Cerebras, NVIDIA NIM**     | Defaults are `gemini-2.5-flash`, `gpt-oss-120b`, and `meta/llama-3.3-70b-instruct`, respectively.                                                                                                                                                                                                  |
| Optional additional providers | **OpenAI-compatible endpoints**                         | `EXTRA_AI_PROVIDERS_JSON` can configure additional endpoints; entries are validated and malformed entries are skipped.                                                                                                                                                                             |

The Numes defaults in `backend/config.py` are `https://api.numes.ai/api/v1` and `deepseek/deepseek-v4.1-flash:free`. The model and endpoint are configurable through the server-side variables listed below. Numes is included only when its key, HTTPS URL, and free-model checks pass.

The gateway applies request and attempt limits, bounded timeouts, provider health tracking, and cooldowns. Temporary upstream failures, rate limits, authentication or payment errors, timeouts, and invalid structured output can move a request to another configured provider. Upstream error bodies and credentials are not returned to clients. A configured provider may still have its own rate limits, retention policy, or account terms; review those directly with the provider.

| AI feature                        | Gateway use                                                                                                                 |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| AI Assistant                      | Generates answers using retrieved passages from selected sources and conversation context.                                  |
| Reviewer Studio                   | Generates a reviewer in bounded sections and validates source references.                                                   |
| Flashcards                        | Generates source-grounded cards with validated source IDs.                                                                  |
| Quiz Generator                    | Generates source-grounded questions and explanations.                                                                       |
| Mind Maps                         | Generates concepts and validates node and edge references.                                                                  |
| MentoSearch topic brief           | Summarizes retrieved scholarly evidence; an extractive, cited brief is available when AI generation cannot run.             |
| OCR and scholarly paper retrieval | Do not use the AI gateway: OCR runs locally on the backend, while scholarly search uses its configured retrieval providers. |

See [AI setup and provider behavior](docs/AI_SETUP.md) for setup details and limits.

## Technology stack

| Area               | Technologies in this repository                                                                                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend           | React `^19.3.1`, React DOM `^19.3.1`, TypeScript `^7.0.2`, Vite `^8.3.5`, Tailwind CSS `^4.3.3`, Zustand `^5.0.16`, React Router DOM `^7.18.4`, TipTap `^3.32.0`, `@xyflow/react` `^12.12.0`, Firebase JS SDK `^13.1.0`, PDF.js `^6.4.299`, Motion `^14.6.0`, Lucide React `^1.61.0`. |
| Backend            | Python 3.12, FastAPI, Pydantic Settings, Uvicorn, HTTPX, Firebase Admin SDK, PyFSRS, RapidOCR, ONNX Runtime, PyPDFium2, pypdf, python-docx, Pillow, and `vercel-blob`.                                                                                                                |
| Data and identity  | SQLite repository for local mode; Firestore repository for configured cloud mode; Firebase Authentication/Google identity integrations; local file storage, Google Cloud Storage, or private Vercel Blob depending on deployment configuration.                                       |
| AI and research    | Numes AI and optional providers described above; Crossref, OpenAlex, Semantic Scholar, arXiv, PubMed, Europe PMC, plus optional Google Scholar through SerpApi or Serper.                                                                                                             |
| Email and OCR      | Brevo for transactional email; RapidOCR for local scanned-page text recognition.                                                                                                                                                                                                      |
| Hosting and checks | Vercel web and FastAPI services, GitHub, Vitest, Testing Library, and pytest.                                                                                                                                                                                                         |

Dependency ranges are taken from `package.json` and `backend/requirements.txt`; see those files for the complete lists.

## System diagrams

### End-to-end workflow and AI failover

```mermaid
flowchart TD
    Learner["Student or researcher"] --> PWA["CdMento React PWA"]
    Admin["Administrator"] --> PWA
    PWA --> API["FastAPI API"]
    API --> Auth["Authentication and ownership checks"]
    Auth --> Workspace["Workspace and study features"]
    Workspace --> Data["SQLite or Firestore repository"]
    Workspace --> Files["Private source-file storage"]
    Workspace --> Ingest["Text extraction and local OCR"]
    Ingest --> Workspace
    Workspace --> Gateway["Shared AI Gateway"]
    Gateway --> Numes["Numes AI primary when configured"]
    Numes -->|"Failure, timeout, or rate limit"| Fallback["Next configured provider"]
    Gateway -->|"No valid primary provider"| Fallback
    Fallback --> Cloudflare["Cloudflare Workers AI"]
    Fallback --> FreeLLMAPI["FreeLLMAPI"]
    Fallback --> Other["Groq, OpenRouter, built-in presets, or extra endpoints"]
    Workspace --> Scholar["Scholarly search providers"]
    Scholar --> Brief["Evidence and optional AI topic brief"]
```

### Persistence model

The backend uses a generic owner-and-kind repository. SQLite stores one JSON body per record in `records`. Firestore stores records in owner-specific kind subcollections. Large Firestore record payloads can be split into `record_payloads` documents and `parts` subcollections. Admin and gateway bookkeeping use reserved owner identifiers in the same repository model.

```mermaid
erDiagram
    OWNER ||--o{ WORKSPACE_RECORD : owns
    WORKSPACE_RECORD ||--o| PAYLOAD_POINTER : may_reference
    PAYLOAD_POINTER ||--|{ PAYLOAD_PART : splits_into
    SQLITE_RECORD }o--|| WORKSPACE_RECORD : stores_local_equivalent

    OWNER {
        string owner_id
    }
    WORKSPACE_RECORD {
        string id
        string kind
        json body
    }
    PAYLOAD_POINTER {
        string chunk_id
    }
    PAYLOAD_PART {
        string part_id
        string text
    }
    SQLITE_RECORD {
        string owner
        string kind
        string id
        string body
    }
```

Firestore paths represented by this model are `users/{owner}/{kind}/{id}`, `record_payloads/{chunk_id}`, and `record_payloads/{chunk_id}/parts/{part_id}`. The local SQLite schema is one `records(owner, kind, id, body)` table; it is not a set of separate SQL tables for notebooks, sources, and notes.

### Data flow diagram — Level 0 context

```mermaid
flowchart LR
    Student["Student or researcher"] -->|"Study requests and materials"| CdMento["CdMento study platform"]
    Admin["Administrator"] -->|"Account and support management"| CdMento
    CdMento -->|"Configured prompts and selected study context"| AI["AI providers"]
    AI -->|"Generated study content"| CdMento
    CdMento -->|"Identity and persistence requests"| Firebase["Firebase services"]
    Firebase -->|"Identity, Firestore, and storage responses"| CdMento
    CdMento -->|"Verification and reset email requests"| Email["Brevo email service"]
    Email -->|"Delivery result"| CdMento
    CdMento -->|"Scholarly search requests"| Papers["Scholarly indexes and search APIs"]
    Papers -->|"Paper metadata and evidence"| CdMento
```

### Data flow diagram — Level 1 processes and stores

```mermaid
flowchart LR
    User["Student or administrator"] --> Web["Web app and PWA"]
    Web --> Auth["1. Authenticate and authorize"]
    Auth -->|"Verified owner context"| Study["2. Manage notebooks, sources, notes, and study activities"]
    Study -->|"PDF, DOCX, TXT, or pasted text"| Ingest["3. Extract text and run local OCR when needed"]
    Ingest -->|"Extracted text and page references"| Study
    Study <--> DB["D1. SQLite records or Firestore owner records"]
    Study <--> Blob["D2. Local, Google Cloud, or private Vercel file storage"]
    Study -->|"Selected source passages"| AI["4. AI Gateway and provider failover"]
    AI -->|"Completion request"| Provider["Configured AI providers"]
    Provider -->|"Generated response"| AI
    AI -->|"Generated answer or study artifact"| Study
    AI <--> Counters["D3. Gateway usage, health, and cooldown records"]
    Study -->|"Query and year filters"| Search["5. MentoSearch retrieval"]
    Search -->|"Papers and cited evidence"| Study
    Auth -->|"Signup and reset messages"| Mail["Brevo"]
    Admin["Administrator"] -->|"Authorized admin requests"| Logs["6. Admin, access, feedback, and error records"]
    Logs <--> DB
    Web -->|"User requests"| Auth
    Study -->|"Responses"| Web
    Search -->|"Evidence results"| Web
```

## Repository structure

```text
.
├── backend/       FastAPI app, AI gateway, persistence, ingestion, tests
├── docs/          Setup, architecture notes, plans, history, and attributions
├── firebase/      Firestore and Firebase Storage rules
├── frontend/      React app, feature pages, styles, PWA assets, and tests
├── postman/       Local Postman collection and environment
├── scripts/       Local and Vercel install/run helpers
├── package.json   Frontend scripts and dependency manifest
├── pyproject.toml Python tooling configuration
├── vercel.json    Vercel web/API services, rewrites, and headers
└── .env.example   Environment variable names and local placeholders
```

For a feature-by-feature source map, see [Project structure](docs/PROJECT_STRUCTURE.md).

## Getting started

### Prerequisites

- Node.js and npm compatible with Vite 8 and the repository lockfile.
- Python 3.12, matching `.python-version`.
- A copy of the repository. Some sign-in, email, cloud persistence, and AI features need their corresponding external services configured.

### Install and run locally

From the repository root in PowerShell:

```powershell
npm ci
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements-dev.txt
Copy-Item .env.example .env
npm run dev:all
```

The Vite app runs on the configured local development port and the API on port 8000. Open the API documentation at [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs). For Google sign-in setup, see [Google authentication](docs/GOOGLE_AUTH.md). Set only the server-side integrations you intend to use; keep local environment files untracked.

### Tests and build

```powershell
npm run test:backend
npm test
npm run build
```

## Environment variable reference

The names below are taken from `.env.example`; this table intentionally contains no credentials or configured values. Variables beginning with `VITE_` are compiled into the browser bundle and must contain public client configuration only. Do not put provider secrets in them.

| Purpose                                                 | Variable names                                                                                                                                                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication, application URL, and data backend       | `AUTH_MODE`, `DATA_BACKEND`, `APP_BASE_URL`, `GOOGLE_CLIENT_ID`, `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `FIREBASE_STORAGE_BUCKET`                                                                                          |
| Public Firebase client configuration                    | `VITE_GOOGLE_CLIENT_ID`, `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_APP_ID`                                                                           |
| Transactional email                                     | `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`                                                                                                                                                                                  |
| Gateway behavior and limits                             | `AI_ENABLED`, `AI_FREE_TIER_CONFIRMED`, `AI_DAILY_REQUESTS`, `AI_MAX_OUTPUT_TOKENS`, `AI_PROVIDER_ORDER`, `AI_MAX_FAILOVER_ATTEMPTS`, `AI_REQUEST_TIMEOUT_SECONDS`                                                                          |
| Numes AI                                                | `NUMES_API_KEY`, `NUMES_BASE_URL`, `NUMES_MODEL`                                                                                                                                                                                            |
| Cloudflare Workers AI                                   | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_MODEL`, `CLOUDFLARE_FREE_TIER_CONFIRMED`                                                                                                                                       |
| Other built-in AI providers                             | `GROQ_API_KEY`, `GROQ_MODEL`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `GEMINI_API_KEY`, `GEMINI_BASE_URL`, `GEMINI_MODEL`, `CEREBRAS_API_KEY`, `CEREBRAS_BASE_URL`, `CEREBRAS_MODEL`, `NVIDIA_API_KEY`, `NVIDIA_BASE_URL`, `NVIDIA_MODEL` |
| FreeLLMAPI and dynamic AI providers                     | `FREELLMAPI_ENABLED`, `FREELLMAPI_API_KEY`, `FREELLMAPI_BASE_URL`, `FREELLMAPI_MODEL`, `FREELLMAPI_FREE_TIER_CONFIRMED`, `EXTRA_AI_PROVIDERS_JSON`                                                                                          |
| Scholarly search, OCR, and optional queue configuration | `SEMANTIC_SCHOLAR_API_KEY`, `SERPAPI_API_KEY`, `SERPER_API_KEY`, `OCR_ENABLED`, `OCR_MAX_PAGES`, `REDIS_URL`                                                                                                                                |

## Security and deployment

- `vercel.json` routes `/api/*` and API documentation paths to FastAPI, routes frontend paths to the Vite output, configures a 300-second API function limit, and sets browser security headers including CSP, HSTS, frame protection, and a restrictive Permissions Policy.
- FastAPI uses a CORS origin allowlist, validates bearer identity in Google/Firebase modes, rejects non-loopback clients in local mode, and checks owner and parent notebook access on records.
- Admin endpoints require an admin claim, configured admin email, or permitted local-demo admin context. Authentication and ownership checks are enforced server-side.
- Firestore rules restrict direct user document access to the matching authenticated UID and limit direct `/admin` collection access to admin claims. Firebase Storage rules deny direct browser access; the backend uses configured server credentials and private file storage.
- API keys and service credentials belong in server-side deployment environment settings. `.env` files are gitignored; never commit them or add secrets to `VITE_` variables.
- Vercel Git-triggered deployments are disabled in `vercel.json`; use the project’s approved manual deployment/redeploy workflow when publishing changes.

## Project team and license

CdMento is the BSIT Integrated Final Project of **Colegio de Montalban**. The current repository documentation does not list individual team member names, so no individual credits are inferred here.

The project’s package metadata declares the **ISC License**.
