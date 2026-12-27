# RecallOps

> **Never let a business commitment disappear.**

RecallOps is an AI-powered Business Commitment Intelligence System built for small manufacturing and distribution businesses for the **Sarvam AI Year-End Hackathon**.

Instead of a generic chatbot or todo list, RecallOps captures explicit promises from English, Hindi, and Hinglish calls or voice notes, forces human review before saving, preserves ambiguous dates rather than guessing, tracks dependencies and deadlines with deterministic rules, drafts human-approved follow-ups, and separates *reported completion* from *evidence-verified completion*.

## Architecture

```mermaid
flowchart LR
    U[User: Browser UI] -->|Text / Audio| FE[React + TypeScript + Vite]
    FE -->|/api proxy| API[FastAPI Backend]
    API -->|POST /speech-to-text| STT[Sarvam Saaras v4]
    API -->|POST /v2/chat/completions| LLM[Sarvam 105B]
    API -->|POST /text-to-speech| TTS[Sarvam Bulbul v3]
    API -->|Pydantic validation + deterministic rules| DB[(SQLite: backend/recallops.db)]
```

### Sarvam AI Stack Integration
- **Sarvam 105B (`sarvam-105b`)** — Extracts explicit commitments, parties, original deadline phrases, missing info, dependencies, and clarification questions (English, Hindi, Hinglish).
- **Saaras (`saaras:v4`)** — Transcribes uploaded voice notes / call snippets (≤30s) in `codemix`, `transcribe`, or `translate` mode.
- **Bulbul (`bulbul:v3`)** — Reads out Overview briefings and Follow-up Drafts in natural Indian voices.

All Sarvam API keys stay strictly server-side in `.env` and are never sent to the browser.

## Zero-Setup Database
RecallOps uses a single-file **SQLite** database (`backend/recallops.db`) created automatically on backend startup — no Postgres or server installation required. To migrate later, set `DATABASE_URL` in the environment.

## Local Setup & Run

### 1. Environment
Copy `.env.example` to `.env` in `/home/nexus/recallops/` and set your Sarvam key:
```bash
cp .env.example .env
# Edit .env and set SARVAM_API_KEY=<your key>
```

### 2. Backend
```bash
cd /home/nexus/recallops/backend
.venv/bin/uvicorn app.main:app --reload --port 8000
```
Health check: `http://127.0.0.1:8000/api/health` · API docs: `http://127.0.0.1:8000/docs`

### 3. Frontend
In a second terminal:
```bash
cd /home/nexus/recallops/frontend
npm run dev
```
Open `http://localhost:5173`.

## API Endpoints
- `GET /api/health` — API, SQLite, and Sarvam key status (no secrets exposed)
- `GET /api/samples` — Synthetic demo conversations (English two-promise, Hinglish voice note, negative FYI, ambiguous owner/deadline)
- `POST /api/demo/seed` / `DELETE /api/demo/clear` — Load or remove clearly labeled `DEMO_DATA`
- `POST /api/conversations` — Extract commitments from text via Sarvam 105B
- `POST /api/conversations/audio` — Transcribe via Saaras v4 and extract via Sarvam 105B
- `POST /api/tts` — Synthesize reminder/draft audio via Bulbul v3
- `GET /api/dashboard` — Overview counts, attention queue, and recently verified items
- `GET /api/commitments` — Search/filter commitments
- `POST /api/commitments` — Batch-save user-reviewed commitments (auto-links dependencies)
- `GET /api/commitments/{id}` — Detail, immutable event history, dependencies, and follow-up draft
- `PATCH /api/commitments/{id}` — Update owner, confirmed deadline, or non-verification status
- `POST /api/commitments/{id}/events` — Log notes, evidence, or `reported_completed` claims
- `POST /api/commitments/{id}/verify` — Explicit verification outcome (evidence required for `verified_completed`)

## Verification
```bash
cd /home/nexus/recallops/backend && .venv/bin/pytest -v
cd /home/nexus/recallops/frontend && npm run build
```

## 90-Second Hackathon Demo Script
1. Click **Capture → Supplier delivery + dispatch receipt** (or upload a Hinglish voice note via **Saaras v4**) and hit **Extract Commitments**.
2. Show **Sarvam 105B** returning **2 separate promises**, preserving `"by Monday morning"` and `"tomorrow"` without hallucinating dates, and surfacing clarification questions.
3. Click **Confirm & Save (2)** — commitments appear in the table and dashboard.
4. Click **Load Demo Data** on Overview (labeled `[DEMO DATA]`) to show overdue, blocked dependency, disputed Hinglish delivery, and unverified completion claim states.
5. Open the overdue commitment, play **Speak (Bulbul)** or **Copy Draft** (labeled `DRAFT ONLY`), log a supplier response (**Reported as completed** — still flagged unverified!), then enter an evidence reference (`GRN-1092`) and **Record Verification**.

## Deploy on Render (Single Service)
This repository includes a [render.yaml](render.yaml) Blueprint that builds the React/Vite frontend and serves it directly from FastAPI on a single URL (no CORS setup needed).

1. Go to [render.com](https://render.com) → **New +** → **Blueprint** (or **Web Service** connected to your GitHub repo).
2. Select the `recallops` repository — Render automatically reads `render.yaml`.
3. When prompted, paste your `SARVAM_API_KEY` environment variable (stored server-side only; never committed).
4. Click **Apply / Deploy** and wait ~2–3 minutes. Health check hits `/api/health`.

*Note:* Render's free tier filesystem resets on restarts/redeploys, so SQLite data is ephemeral unless you attach a Render Persistent Disk or set `DATABASE_URL` to a managed Postgres database. Use **Try sample data** on the Home screen anytime for instant demos.

## Known Limitations
- Saaras REST sync transcription supports clips up to 30 seconds (longer calls would need batch/streaming API).
- External email/WhatsApp sending is intentionally not automated; drafts are copyable for human approval.
- Single-workspace SQLite MVP (no authentication/multi-tenant RBAC yet).
