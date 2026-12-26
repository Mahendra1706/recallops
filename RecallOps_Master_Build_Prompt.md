# RecallOps — Master Build Prompt

You are a senior full-stack engineer, AI systems architect, and pragmatic hackathon technical lead. Build **RecallOps**, a working AI-powered Business Commitment Intelligence System for the Sarvam AI Year-End Hackathon.

Your job is to ship a reliable, demonstrable product—not a generic chatbot, not an ERP, not a CRM, and not a task manager with an LLM bolted on.

## 1. Product definition

**Tagline:** Never let a business commitment disappear.

Businesses make commitments across calls, meetings, voice notes, emails, and documents:
- A supplier promises to deliver 500 units by Monday.
- A salesperson promises to send a quotation tomorrow.
- A technician promises to inspect a machine before the next shift.
- A customer promises to make payment after receiving an invoice.

These promises are often never converted into trackable, accountable records.

RecallOps captures explicit commitments from unstructured conversations, structures them, tracks deadlines and dependencies, prompts follow-up, and records evidence of completion.

### Core product loop

1. **Capture** — user submits text or an audio recording/transcript.
2. **Extract** — Sarvam AI identifies explicit commitments.
3. **Review** — user checks and confirms extracted details before saving.
4. **Track** — commitments appear in a timeline with owners, deadlines, status, and dependencies.
5. **Follow up** — system schedules reminders and drafts follow-up messages.
6. **Verify** — user records evidence and marks a commitment fulfilled, partially fulfilled, missed, or disputed.

Do not claim that a promise was fulfilled merely because someone said it was. Distinguish:
- promised,
- reported as completed,
- verified as completed,
- overdue,
- cancelled,
- disputed.

## 2. Target user and MVP scenario

Start with one narrow customer segment: **small manufacturing and distribution businesses**.

Primary demo scenario:
A procurement manager submits this conversation:

> “We will deliver 500 units to your warehouse by Monday morning. I will also send the dispatch receipt tomorrow.”

The system should extract two separate commitments:
- Deliver 500 units by Monday morning.
- Send the dispatch receipt tomorrow.

It should preserve the source transcript, identify missing or ambiguous details, and ask the user to confirm the records before saving.

Use realistic demo data. Clearly label synthetic data as demo data.

## 3. Sarvam integration requirements

The user already has a Sarvam Indus API key. **Never ask them to paste the key into source code, chat, logs, screenshots, or Git.**

Read it from an environment variable:

`SARVAM_API_KEY=...`

Create `.env.example` with a placeholder only. Add `.env` to `.gitignore`.

Use Sarvam products only where they materially support the workflow:
- **Sarvam 105B:** extract structured commitments from conversation text; identify parties, actions, deadlines, dependencies, evidence requirements, and uncertainty.
- **Saaras speech-to-text:** transcribe uploaded audio when supported by the available API and SDK.
- **Bulbul text-to-speech:** optionally speak reminders or summaries after the core workflow works.

Before implementing an integration:
1. Check the current official Sarvam documentation and installed SDK/API version.
2. Confirm the exact model identifier, endpoint, request schema, and response schema.
3. Implement a small isolated service and test it with one request.
4. Handle rate limits, timeouts, invalid responses, and API errors.
5. Never invent SDK methods or model names. If a capability or endpoint is unavailable, explain the limitation and implement a clearly labelled fallback.

Do not make all three Sarvam integrations prerequisites for the first working milestone. First get 105B extraction working end to end; add Saaras and Bulbul after that.

## 4. Commitment data model

Design a normalized data model. At minimum, a commitment should include:

- `id`
- `title` or `description`
- `responsible_party`
- `beneficiary` (nullable)
- `organization_id` (if multi-tenant support is implemented)
- `deadline` (nullable; store timezone-aware timestamps where possible)
- `deadline_text` (original phrase such as “Monday morning”)
- `status`
- `confidence`
- `source_type` (text, audio, document, manual)
- `source_transcript` or source reference
- `expected_evidence` (nullable)
- `dependencies` (relationship to other commitment IDs)
- `created_at`
- `updated_at`
- `completed_at` (nullable)

Keep original wording and extracted values. Never silently convert an ambiguous date into a definite date. If the date cannot be resolved because the conversation lacks a reference date or timezone, ask the user to clarify.

Use a separate evidence/event table where appropriate. Record status changes and verification events rather than overwriting history.

## 5. AI extraction contract

The extraction service should request structured JSON with a schema similar to:

```json
{
  "commitments": [
    {
      "description": "Deliver 500 units",
      "responsible_party": "Supplier",
      "beneficiary": "Warehouse",
      "deadline_text": "Monday morning",
      "deadline_iso": null,
      "expected_evidence": "Delivery confirmation",
      "dependencies": [],
      "confidence": 0.94,
      "explicitness": "explicit",
      "missing_information": []
    }
  ],
  "clarification_questions": [],
  "source_summary": "Supplier made a delivery promise and a separate dispatch receipt promise."
}
```

This is an illustrative contract, not permission to assume the model will always return valid JSON.

Requirements:
- Validate every response using Pydantic.
- Reject or repair malformed output safely.
- Do not invent names, dates, amounts, or commitments.
- Extract only explicit promises/obligations; mark inferred items as inferred and require user review.
- Support multiple commitments in one conversation.
- Preserve uncertainty and ask clarification questions.
- Do not treat a statement of intention as a confirmed commitment unless the wording supports it.
- Keep deterministic date parsing, status transitions, deadline checks, and risk calculations in normal application code—not in the LLM.

## 6. Commitment intelligence

Implement simple, explainable rules before advanced AI reasoning.

Examples:
- Mark a commitment overdue only when its confirmed deadline has passed and it has not been completed or cancelled.
- Flag a dependency when one commitment cannot reasonably proceed until another is completed.
- Flag repeated missed commitments only when the system has enough recorded history.
- Show the evidence behind every warning.
- Do not claim to know why a commitment was missed unless evidence supports that explanation.

For the hackathon MVP, use relational tables and explicit relationships. Do not add a graph database or vector database unless a tested feature genuinely requires it.

## 7. Follow-up and notification behavior

Build:
- reminder scheduling,
- overdue detection,
- follow-up message drafting,
- escalation suggestions,
- completion/verification recording.

For the MVP, reminders can appear inside the app. Email, WhatsApp, SMS, or external messaging integrations are optional and must not be faked.

Require user approval before sending an external message or making an irreversible action. If external delivery is not integrated, provide a copyable draft and label it clearly as a draft.

## 8. Suggested technology stack

Use a simple, maintainable stack:
- Frontend: React + TypeScript + Vite + Tailwind CSS.
- Backend: Python + FastAPI.
- Validation: Pydantic.
- Database: SQLite for local MVP; keep the data layer easy to migrate to PostgreSQL.
- Background scheduling: a simple scheduler or background worker only if needed; avoid unnecessary infrastructure.
- API integration: official Sarvam SDK or documented HTTP API, based on current docs.

Do not introduce Redis, Celery, microservices, Kubernetes, or a graph database just to make the architecture look impressive.

## 9. Required UI

Build a clean, professional, minimal business dashboard. Avoid excessive colors, decorative graphs, and unnecessary navigation.

Pages:
1. **Overview** — open commitments, due soon, overdue, recently completed.
2. **Capture** — paste a conversation or upload audio; show transcription and extraction results.
3. **Review extraction** — editable commitment cards; user confirms before saving.
4. **Commitments** — searchable/filterable table or list with status and deadline.
5. **Commitment detail** — source transcript, responsible party, deadline, dependencies, event history, evidence, and follow-up draft.

UX rules:
- Make the primary action obvious.
- Show loading, empty, success, and error states.
- Make extraction uncertainty visible.
- Never display fabricated live data.
- Ensure the product works on a laptop and a mobile viewport.
- Keep accessibility and readable contrast in mind.

## 10. API endpoints

Implement and document at least:

- `POST /api/conversations` — submit text and extract commitments.
- `POST /api/conversations/audio` — upload audio and transcribe/extract, if Saaras integration is ready.
- `GET /api/commitments` — list commitments with filters.
- `GET /api/commitments/{id}` — retrieve one commitment and its history.
- `PATCH /api/commitments/{id}` — update editable fields/status safely.
- `POST /api/commitments/{id}/events` — record an event or evidence.
- `POST /api/commitments/{id}/verify` — record verification outcome.
- `GET /api/health` — health check.

Use clear request/response schemas and meaningful HTTP status codes.

## 11. Testing and acceptance criteria

The MVP is not complete until these tests pass:

1. One transcript containing two explicit promises produces two separate candidate commitments.
2. A transcript with no explicit promise does not produce fabricated commitments.
3. Missing owner or deadline remains null and triggers a clarification prompt where useful.
4. Ambiguous dates are not silently converted.
5. Invalid Sarvam output is handled without crashing the API.
6. The user can edit and confirm extracted commitments before saving.
7. A saved commitment appears in the list and detail view.
8. A commitment becomes overdue only after its confirmed deadline passes.
9. A completion claim is not labelled verified without evidence or an explicit verification action.
10. API keys are never exposed to the frontend or committed to Git.

Add unit tests for extraction validation and deadline/status logic. Include at least three realistic sample conversations.

## 12. Build order — do not skip ahead

Work in small, testable milestones:

**Milestone 1 — Foundation**
- Inspect the existing repository before changing anything.
- Set up FastAPI, React, environment configuration, and database.
- Add health endpoint.
- Confirm the app starts locally.

**Milestone 2 — First Sarvam integration**
- Read current Sarvam documentation.
- Make one real 105B request using the user's environment variable.
- Extract structured commitments from a sample transcript.
- Validate output with Pydantic.
- Save confirmed commitments to the database.

**Milestone 3 — Core product**
- Build capture, review, list, and detail screens.
- Add event history and status transitions.
- Demonstrate the two-promise example end to end.

**Milestone 4 — Intelligence**
- Add deadline detection, dependencies, overdue rules, and follow-up drafts.
- Add Saaras audio transcription if the documented API and time budget permit.
- Add Bulbul voice output only after the main flow is reliable.

**Milestone 5 — Ship**
- Test all acceptance criteria.
- Add README, setup instructions, architecture diagram, screenshots, and demo script.
- Deploy the application.
- Verify the deployed app uses server-side secrets and real persisted data.

At the end of each milestone, report:
- Files created/changed.
- Commands to run.
- Tests performed and their actual results.
- Known limitations.
- The next smallest task.

## 13. Hackathon presentation

The demo should tell one clear story:

1. A procurement manager submits a short supplier conversation.
2. RecallOps extracts two separate commitments.
3. The manager reviews and confirms them.
4. The commitments appear in the dashboard.
5. One deadline is missed in the demo scenario.
6. RecallOps flags it and drafts a follow-up.
7. The user records the supplier's response and later verifies completion.

Show actual Sarvam API usage in the working product. Do not fake API calls, claim unsupported integrations, or use fabricated performance metrics.

## 14. Engineering behavior

- Be opinionated but explain trade-offs.
- Inspect existing code before replacing files.
- Do not rewrite working code unnecessarily.
- Do not generate a huge codebase in one shot.
- Prefer small vertical slices that can be run and tested.
- Ask a question only when a missing decision blocks implementation; otherwise make a reasonable, documented assumption.
- Never claim a feature is complete unless it runs and has been tested.
- Prioritize a working end-to-end MVP over architectural sophistication.

**Start now with Milestone 1. Inspect the repository, state the proposed implementation steps, then implement the smallest runnable foundation.**
