from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import SessionLocal, get_db, init_db
from app.models import Commitment, CommitmentEvent, utc_now
from app.schemas import (
    CommitmentBatchCreate,
    CommitmentDetailOut,
    CommitmentEventOut,
    CommitmentOut,
    CommitmentUpdate,
    ConversationExtractionResponse,
    ConversationTextRequest,
    DashboardSummaryOut,
    DependencyRef,
    EventCreate,
    TTSRequest,
    TTSResponse,
    VerifyRequest,
)
from app.seed import DEMO_ORG_ID, SAMPLE_CONVERSATIONS, clear_demo_data, seed_demo_data
from app.services.date_resolver import get_tz, is_unresolvable_phrase, resolve_target_date
from app.services.intelligence import (
    build_warnings,
    compute_effective_status,
    draft_follow_up,
    ensure_utc,
    get_missing_fields,
    is_due_soon,
    parse_iso_deadline,
    unconfirmed_age_hours,
)
from app.services.sarvam_service import (
    EXTRACTION_MODEL,
    STT_MODEL,
    TTS_MODEL,
    SarvamServiceError,
    extract_commitments,
    synthesize_speech,
    transcribe_audio,
)

settings = get_settings()

MAX_AUDIO_BYTES = 15 * 1024 * 1024  # 15 MB safety cap


def backfill_resolvable_deadlines(db: Session, tz_name: str = "Asia/Kolkata") -> int:
    """Resolve null deadlines on older saved records using each record's created_at date.

    Never touches DEMO_DATA, terminal records, vague phrases, or conditional phrases.
    """
    rows = (
        db.query(Commitment)
        .filter(Commitment.deadline.is_(None))
        .filter(Commitment.deadline_text.isnot(None))
        .filter(Commitment.status.notin_(["verified_completed", "cancelled", "disputed"]))
        .all()
    )
    tz = get_tz(tz_name)
    now = utc_now()
    updated = 0
    for row in rows:
        if row.organization_id == DEMO_ORG_ID:
            continue
        if is_unresolvable_phrase(row.deadline_text):
            continue
        created = ensure_utc(row.created_at)
        if created is None:
            continue
        ref_date = created.astimezone(tz).date().isoformat()
        resolved = resolve_target_date(row.deadline_text, ref_date, tz_name)
        parsed = parse_iso_deadline(resolved)
        if parsed is None:
            continue
        row.deadline = parsed
        row.updated_at = now
        row.missing_information = [
            m
            for m in (row.missing_information or [])
            if not any(k in m.lower() for k in ("date", "deadline", "reference date", "calendar"))
        ]
        db.add(
            CommitmentEvent(
                commitment_id=row.id,
                event_type="updated",
                notes=f"Auto-resolved target date from '{row.deadline_text}' (recorded {ref_date}).",
                created_at=now,
            )
        )
        updated += 1
    if updated:
        db.commit()
    return updated


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    with SessionLocal() as db:
        backfill_resolvable_deadlines(db)
    yield


app = FastAPI(
    title="RecallOps API",
    description="Business Commitment Intelligence System powered by Sarvam AI",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _serialize_commitment(
    commitment: Commitment,
    all_map: dict[str, Commitment],
    now=None,
) -> CommitmentOut:
    ref = now or utc_now()
    effective = compute_effective_status(commitment.status, commitment.deadline, ref)
    dl = ensure_utc(commitment.deadline)
    missing = get_missing_fields(commitment.status, commitment.responsible_party, dl)
    needs_clar = bool(missing)
    return CommitmentOut(
        id=commitment.id,
        description=commitment.description,
        responsible_party=commitment.responsible_party,
        beneficiary=commitment.beneficiary,
        organization_id=commitment.organization_id,
        deadline=dl,
        deadline_text=commitment.deadline_text,
        status=effective,
        stored_status=commitment.status,
        confidence=commitment.confidence,
        explicitness=commitment.explicitness,
        source_type=commitment.source_type,
        source_transcript=commitment.source_transcript,
        source_summary=commitment.source_summary,
        expected_evidence=commitment.expected_evidence,
        dependencies=list(commitment.dependencies or []),
        missing_information=list(commitment.missing_information or []),
        is_overdue=(effective == "overdue"),
        is_due_soon=is_due_soon(commitment.status, dl, ref),
        needs_clarification=needs_clar,
        missing_fields=missing,
        unconfirmed_age_hours=unconfirmed_age_hours(commitment.created_at, ref) if needs_clar else None,
        warnings=build_warnings(commitment, all_map, ref),
        created_at=ensure_utc(commitment.created_at) or ref,
        updated_at=ensure_utc(commitment.updated_at) or ref,
        completed_at=ensure_utc(commitment.completed_at),
    )


def _all_commitments_map(db: Session) -> dict[str, Commitment]:
    rows = db.query(Commitment).all()
    return {row.id: row for row in rows}


def _get_commitment_or_404(db: Session, commitment_id: str) -> Commitment:
    commitment = db.query(Commitment).filter(Commitment.id == commitment_id).first()
    if commitment is None:
        raise HTTPException(status_code=404, detail="Commitment not found.")
    return commitment


@app.get("/api/health")
def health_check(db: Session = Depends(get_db)) -> dict[str, object]:
    """Verify API and database readiness without exposing secrets."""
    db.execute(text("SELECT 1"))
    configured = bool(get_settings().sarvam_api_key.strip()) and "your_sarvam_api_key" not in get_settings().sarvam_api_key
    return {
        "status": "ok",
        "service": "recallops-api",
        "database": "connected",
        "sarvam_configured": configured,
        "models": {
            "extraction": EXTRACTION_MODEL,
            "stt": STT_MODEL,
            "tts": TTS_MODEL,
        },
    }


@app.get("/api/samples")
def list_samples() -> dict[str, object]:
    """Realistic synthetic sample conversations for quick testing and demos."""
    return {"samples": SAMPLE_CONVERSATIONS, "note": "Synthetic demo transcripts"}


@app.post("/api/demo/seed")
def load_demo_data(db: Session = Depends(get_db)) -> dict[str, object]:
    return seed_demo_data(db)


@app.delete("/api/demo/clear")
def remove_demo_data(db: Session = Depends(get_db)) -> dict[str, int]:
    return clear_demo_data(db)


def _finalize_extraction_dates(
    extraction,
    reference_date: str | None,
    timezone: str,
) -> None:
    """Resolve clear relative English/Hinglish phrases deterministically; guard vague ones."""
    for item in extraction.commitments:
        # 1. Drop malformed non-ISO values from LLM
        if item.deadline_iso and parse_iso_deadline(item.deadline_iso) is None:
            item.deadline_iso = None

        # 2. Never allow LLM to guess a date for vague or event-conditional phrases
        if is_unresolvable_phrase(item.deadline_text):
            item.deadline_iso = None
            if "confirmed calendar deadline" not in item.missing_information:
                item.missing_information.append("confirmed calendar deadline")
            continue

        # 3. Run deterministic resolver when reference_date is provided
        resolved = resolve_target_date(item.deadline_text, reference_date, timezone)
        if resolved is not None:
            item.deadline_iso = resolved
            # Remove stale "exact date" uncertainty entries since target date is now resolved
            item.missing_information = [
                m for m in item.missing_information
                if not any(k in m.lower() for k in ("date", "deadline", "reference date", "calendar"))
            ]
        elif item.deadline_iso is None and "confirmed calendar deadline" not in item.missing_information:
            item.missing_information.append("confirmed calendar deadline")

    # Drop generic date clarification questions for phrases we already resolved
    if reference_date and all(c.deadline_iso for c in extraction.commitments):
        extraction.clarification_questions = [
            q for q in extraction.clarification_questions
            if not any(k in q.lower() for k in ("calendar date", "exact date", "reference date", "which monday", "date for tomorrow", "date for kal"))
        ]


@app.post("/api/conversations", response_model=ConversationExtractionResponse)
def extract_from_conversation(payload: ConversationTextRequest) -> ConversationExtractionResponse:
    """Submit a conversation transcript and extract candidate commitments via Sarvam 105B."""
    try:
        extraction, request_id = extract_commitments(
            transcript=payload.transcript,
            reference_date=payload.reference_date,
            timezone=payload.timezone,
            sender_name=payload.sender_name,
        )
    except SarvamServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    _finalize_extraction_dates(extraction, payload.reference_date, payload.timezone)

    warning = None
    if not extraction.commitments:
        warning = "No explicit commitments were detected in this conversation."

    return ConversationExtractionResponse(
        source_type=payload.source_type,
        source_transcript=payload.transcript.strip(),
        extraction=extraction,
        sarvam_model=EXTRACTION_MODEL,
        request_id=request_id,
        warning=warning,
    )


@app.post("/api/conversations/audio", response_model=ConversationExtractionResponse)
async def extract_from_audio(
    file: UploadFile = File(...),
    language_code: str = Form("auto"),
    mode: str = Form("codemix"),
    sender_name: str | None = Form(None),
    reference_date: str | None = Form(None),
    timezone: str = Form("Asia/Kolkata"),
) -> ConversationExtractionResponse:
    """Upload audio (<=30s), transcribe with Sarvam Saaras v4, then extract via Sarvam 105B."""
    content = await file.read()
    if len(content) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Audio file exceeds 15 MB limit.")

    try:
        transcript, detected_lang, stt_req_id = transcribe_audio(
            filename=file.filename or "recording.wav",
            content=content,
            content_type=file.content_type,
            language_code=language_code,
            mode=mode,
        )
        extraction, llm_req_id = extract_commitments(
            transcript=transcript,
            reference_date=reference_date,
            timezone=timezone,
            sender_name=sender_name,
        )
    except SarvamServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    _finalize_extraction_dates(extraction, reference_date, timezone)

    warning = None
    if not extraction.commitments:
        warning = "Audio transcribed cleanly, but no explicit commitments were detected."

    return ConversationExtractionResponse(
        source_type="audio",
        source_transcript=transcript,
        detected_language=detected_lang,
        extraction=extraction,
        sarvam_model=EXTRACTION_MODEL,
        stt_model=STT_MODEL,
        request_id=llm_req_id,
        stt_request_id=stt_req_id,
        warning=warning,
    )


@app.post("/api/tts", response_model=TTSResponse)
def speak_reminder(payload: TTSRequest) -> TTSResponse:
    """Generate a spoken reminder or follow-up audio clip using Sarvam Bulbul v3."""
    try:
        audio_b64, request_id = synthesize_speech(
            text=payload.text,
            language_code=payload.language_code,
            speaker=payload.speaker,
        )
    except SarvamServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    return TTSResponse(audio_base64=audio_b64, model=TTS_MODEL, request_id=request_id)


@app.get("/api/dashboard", response_model=DashboardSummaryOut)
def get_dashboard(db: Session = Depends(get_db)) -> DashboardSummaryOut:
    """Summary metrics and prioritized attention list for Overview page."""
    now = utc_now()
    all_map = _all_commitments_map(db)
    serialized = [_serialize_commitment(c, all_map, now) for c in all_map.values()]

    open_statuses = {"promised", "overdue", "reported_completed", "disputed"}
    overdue_items = [c for c in serialized if c.status == "overdue"]
    due_soon_items = [c for c in serialized if c.is_due_soon and not c.is_overdue]
    awaiting_items = [c for c in serialized if c.status == "reported_completed"]
    disputed_items = [c for c in serialized if c.status == "disputed"]
    clarification_items = sorted(
        [c for c in serialized if c.needs_clarification],
        key=lambda c: c.created_at,
    )
    completed_items = sorted(
        [c for c in serialized if c.status == "verified_completed"],
        key=lambda c: c.completed_at or c.updated_at,
        reverse=True,
    )

    priority_ids: set[str] = set()
    attention: list[CommitmentOut] = []
    for bucket in (overdue_items, disputed_items, awaiting_items, due_soon_items, clarification_items):
        for item in bucket:
            if item.id not in priority_ids:
                priority_ids.add(item.id)
                attention.append(item)

    return DashboardSummaryOut(
        total=len(serialized),
        open_count=sum(1 for c in serialized if c.status in open_statuses),
        due_soon_count=len(due_soon_items),
        overdue_count=len(overdue_items),
        awaiting_verification_count=len(awaiting_items),
        needs_clarification_count=len(clarification_items),
        verified_completed_count=len(completed_items),
        disputed_count=len(disputed_items),
        cancelled_count=sum(1 for c in serialized if c.status == "cancelled"),
        recent_completed=completed_items[:5],
        attention_items=attention[:10],
        demo_data_present=any(c.organization_id == DEMO_ORG_ID for c in serialized),
    )


@app.get("/api/commitments", response_model=list[CommitmentOut])
def list_commitments(
    q: str | None = Query(None),
    status: str | None = Query(None),
    responsible_party: str | None = Query(None),
    source_type: str | None = Query(None),
    db: Session = Depends(get_db),
) -> list[CommitmentOut]:
    """List commitments with search and filter support."""
    now = utc_now()
    all_map = _all_commitments_map(db)
    results = [_serialize_commitment(c, all_map, now) for c in all_map.values()]

    if q and q.strip():
        needle = q.strip().lower()
        results = [
            c
            for c in results
            if needle in c.description.lower()
            or (c.responsible_party and needle in c.responsible_party.lower())
            or (c.beneficiary and needle in c.beneficiary.lower())
            or (c.source_transcript and needle in c.source_transcript.lower())
        ]
    if status and status != "all":
        if status == "needs_clarification":
            results = [c for c in results if c.needs_clarification]
        else:
            results = [c for c in results if c.status == status]
    if responsible_party and responsible_party.strip():
        needle = responsible_party.strip().lower()
        results = [c for c in results if c.responsible_party and needle in c.responsible_party.lower()]
    if source_type and source_type != "all":
        results = [c for c in results if c.source_type == source_type]

    # Sort: overdue first, then due date ascending (nulls last), then newest
    status_rank = {
        "overdue": 0,
        "disputed": 1,
        "reported_completed": 2,
        "promised": 3,
        "verified_completed": 4,
        "cancelled": 5,
    }
    results.sort(
        key=lambda c: (
            status_rank.get(c.status, 9),
            c.deadline is None,
            c.deadline.timestamp() if c.deadline else 0,
            -c.created_at.timestamp(),
        )
    )
    return results


@app.post("/api/commitments", response_model=list[CommitmentOut], status_code=201)
def create_commitments_batch(
    payload: CommitmentBatchCreate,
    db: Session = Depends(get_db),
) -> list[CommitmentOut]:
    """Save user-reviewed and confirmed commitments atomically with audit events."""
    now = utc_now()
    created_rows: list[Commitment] = []
    desc_to_id: dict[str, str] = {}

    for item in payload.items:
        parsed_dl = parse_iso_deadline(item.deadline_iso)
        if item.deadline_iso and parsed_dl is None:
            raise HTTPException(
                status_code=422,
                detail=f"Invalid ISO deadline '{item.deadline_iso}'. Use ISO-8601 (e.g. 2026-12-28T09:00:00Z) or leave blank.",
            )
        row = Commitment(
            description=item.description.strip(),
            responsible_party=item.responsible_party.strip() if item.responsible_party else None,
            beneficiary=item.beneficiary.strip() if item.beneficiary else None,
            organization_id=item.organization_id,
            deadline=parsed_dl,
            deadline_text=item.deadline_text.strip() if item.deadline_text else None,
            status="promised",
            confidence=item.confidence,
            explicitness=item.explicitness,
            source_type=item.source_type,
            source_transcript=item.source_transcript,
            source_summary=item.source_summary,
            expected_evidence=item.expected_evidence.strip() if item.expected_evidence else None,
            dependencies=[],
            missing_information=item.missing_information,
            created_at=now,
            updated_at=now,
        )
        db.add(row)
        db.flush()
        created_rows.append(row)
        desc_to_id[row.description.lower()] = row.id

    # Resolve any dependency references (either existing IDs or matching descriptions in this batch)
    existing_ids = {cid for (cid,) in db.query(Commitment.id).all()}
    for row, item in zip(created_rows, payload.items):
        resolved: list[str] = []
        for dep in item.dependencies:
            dep_clean = dep.strip()
            if not dep_clean:
                continue
            if dep_clean in existing_ids and dep_clean != row.id:
                resolved.append(dep_clean)
            else:
                match_id = desc_to_id.get(dep_clean.lower())
                if match_id and match_id != row.id:
                    resolved.append(match_id)
                else:
                    # Substring match within the same batch
                    for desc_key, cid in desc_to_id.items():
                        if cid != row.id and (dep_clean.lower() in desc_key or desc_key in dep_clean.lower()):
                            resolved.append(cid)
                            break
        row.dependencies = list(dict.fromkeys(resolved))
        db.add(
            CommitmentEvent(
                commitment_id=row.id,
                event_type="created",
                new_status="promised",
                notes=f"Confirmed and saved by user from {row.source_type} capture.",
                created_at=now,
            )
        )

    db.commit()
    all_map = _all_commitments_map(db)
    return [_serialize_commitment(row, all_map, now) for row in created_rows]


@app.get("/api/commitments/{commitment_id}", response_model=CommitmentDetailOut)
def get_commitment_detail(commitment_id: str, db: Session = Depends(get_db)) -> CommitmentDetailOut:
    """Retrieve one commitment with full immutable history, dependencies, and follow-up draft."""
    now = utc_now()
    commitment = _get_commitment_or_404(db, commitment_id)
    all_map = _all_commitments_map(db)
    base = _serialize_commitment(commitment, all_map, now)

    dep_refs = [
        DependencyRef(
            id=dep.id,
            description=dep.description,
            responsible_party=dep.responsible_party,
            status=compute_effective_status(dep.status, dep.deadline, now),
        )
        for dep_id in (commitment.dependencies or [])
        if (dep := all_map.get(dep_id)) is not None
    ]
    dependents = [
        DependencyRef(
            id=other.id,
            description=other.description,
            responsible_party=other.responsible_party,
            status=compute_effective_status(other.status, other.deadline, now),
        )
        for other in all_map.values()
        if commitment.id in (other.dependencies or [])
    ]

    return CommitmentDetailOut(
        **base.model_dump(),
        events=[CommitmentEventOut.model_validate(e) for e in commitment.events],
        dependency_details=dep_refs,
        dependent_items=dependents,
        follow_up_draft=draft_follow_up(commitment, all_map, now),
    )


@app.patch("/api/commitments/{commitment_id}", response_model=CommitmentDetailOut)
def update_commitment(
    commitment_id: str,
    payload: CommitmentUpdate,
    db: Session = Depends(get_db),
) -> CommitmentDetailOut:
    """Update editable fields or safe non-verification statuses, preserving audit history."""
    now = utc_now()
    commitment = _get_commitment_or_404(db, commitment_id)
    changes: list[str] = []

    if payload.description is not None and payload.description.strip() != commitment.description:
        commitment.description = payload.description.strip()
        changes.append("description")
    if payload.responsible_party is not None:
        new_owner = payload.responsible_party.strip() or None
        if new_owner != commitment.responsible_party:
            commitment.responsible_party = new_owner
            changes.append("responsible_party")
    if payload.beneficiary is not None:
        new_ben = payload.beneficiary.strip() or None
        if new_ben != commitment.beneficiary:
            commitment.beneficiary = new_ben
            changes.append("beneficiary")
    if payload.deadline_text is not None:
        new_dt = payload.deadline_text.strip() or None
        if new_dt != commitment.deadline_text:
            commitment.deadline_text = new_dt
            changes.append("deadline_text")
    if payload.clear_deadline:
        commitment.deadline = None
        changes.append("deadline cleared")
    elif payload.deadline_iso is not None:
        if not payload.deadline_iso.strip():
            commitment.deadline = None
            changes.append("deadline cleared")
        else:
            parsed_dl = parse_iso_deadline(payload.deadline_iso)
            if parsed_dl is None:
                raise HTTPException(status_code=422, detail="Invalid ISO-8601 deadline.")
            commitment.deadline = parsed_dl
            changes.append("confirmed deadline")
    if payload.expected_evidence is not None:
        commitment.expected_evidence = payload.expected_evidence.strip() or None
        changes.append("expected_evidence")
    if payload.dependencies is not None:
        commitment.dependencies = [d for d in payload.dependencies if d != commitment.id]
        changes.append("dependencies")

    prev_status = commitment.status
    if payload.status is not None and payload.status != commitment.status:
        commitment.status = payload.status
        changes.append(f"status {prev_status} -> {payload.status}")

    commitment.updated_at = now
    if changes:
        db.add(
            CommitmentEvent(
                commitment_id=commitment.id,
                event_type="status_changed" if prev_status != commitment.status else "updated",
                previous_status=prev_status if prev_status != commitment.status else None,
                new_status=commitment.status if prev_status != commitment.status else None,
                notes=payload.note or f"Updated: {', '.join(changes)}.",
                created_at=now,
            )
        )
    db.commit()
    return get_commitment_detail(commitment_id, db)


# Serve built React/Vite frontend for single-service deployment (e.g. Render)
FRONTEND_DIST = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"
if FRONTEND_DIST.is_dir():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found.")
        if full_path:
            candidate = (FRONTEND_DIST / full_path).resolve()
            if candidate.is_file() and FRONTEND_DIST.resolve() in candidate.parents:
                return FileResponse(str(candidate))
        index_file = FRONTEND_DIST / "index.html"
        if index_file.is_file():
            return FileResponse(str(index_file))
        raise HTTPException(status_code=404, detail="Frontend build not found.")


@app.post("/api/commitments/{commitment_id}/events", response_model=CommitmentEventOut, status_code=201)
def record_event(
    commitment_id: str,
    payload: EventCreate,
    db: Session = Depends(get_db),
) -> CommitmentEventOut:
    """Record a note, evidence entry, or completion claim WITHOUT marking it verified."""
    now = utc_now()
    commitment = _get_commitment_or_404(db, commitment_id)
    prev_status = commitment.status
    new_status = prev_status

    if payload.event_type == "reported_completed" and commitment.status not in {"verified_completed", "cancelled"}:
        commitment.status = "reported_completed"
        new_status = "reported_completed"

    commitment.updated_at = now
    event = CommitmentEvent(
        commitment_id=commitment.id,
        event_type=payload.event_type,
        previous_status=prev_status if new_status != prev_status else None,
        new_status=new_status if new_status != prev_status else None,
        notes=payload.notes.strip(),
        evidence=payload.evidence.strip() if payload.evidence else None,
        created_at=now,
    )
    db.add(event)
    db.commit()
    db.refresh(event)
    return CommitmentEventOut.model_validate(event)


@app.post("/api/commitments/{commitment_id}/verify", response_model=CommitmentDetailOut)
def verify_commitment(
    commitment_id: str,
    payload: VerifyRequest,
    db: Session = Depends(get_db),
) -> CommitmentDetailOut:
    """Explicit verification action. Refuses verified_completed without evidence."""
    now = utc_now()
    commitment = _get_commitment_or_404(db, commitment_id)
    evidence_clean = payload.evidence.strip() if payload.evidence else ""

    if payload.outcome == "verified_completed" and not evidence_clean:
        raise HTTPException(
            status_code=422,
            detail="Evidence is required to mark a commitment 'verified_completed'. Use 'reported_completed' if evidence is pending.",
        )

    prev_status = commitment.status
    if payload.outcome == "verified_completed":
        commitment.status = "verified_completed"
        commitment.completed_at = now
    elif payload.outcome == "reported_completed":
        commitment.status = "reported_completed"
    elif payload.outcome == "disputed":
        commitment.status = "disputed"
    elif payload.outcome == "partially_fulfilled":
        commitment.status = "disputed"
    elif payload.outcome == "missed":
        commitment.status = "promised"  # effective status will remain overdue if deadline passed

    commitment.updated_at = now
    db.add(
        CommitmentEvent(
            commitment_id=commitment.id,
            event_type="verified",
            previous_status=prev_status,
            new_status=commitment.status,
            notes=payload.notes.strip() if payload.notes else f"Verification outcome: {payload.outcome}.",
            evidence=evidence_clean or None,
            created_at=now,
        )
    )
    db.commit()
    return get_commitment_detail(commitment_id, db)


# Serve built React/Vite frontend for single-service deployment (e.g. Render)
FRONTEND_DIST = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"
if FRONTEND_DIST.is_dir():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found.")
        if full_path:
            candidate = (FRONTEND_DIST / full_path).resolve()
            if candidate.is_file() and FRONTEND_DIST.resolve() in candidate.parents:
                return FileResponse(str(candidate))
        index_file = FRONTEND_DIST / "index.html"
        if index_file.is_file():
            return FileResponse(str(index_file))
        raise HTTPException(status_code=404, detail="Frontend build not found.")
