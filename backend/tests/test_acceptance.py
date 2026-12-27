from datetime import datetime, timedelta, timezone
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base, get_db
from app.main import app
from app.models import Commitment
from app.services.intelligence import compute_effective_status, parse_iso_deadline
from app.services.sarvam_service import SarvamServiceError, parse_and_validate_extraction


@pytest.fixture()
def client(tmp_path):
    db_file = tmp_path / "test_recallops.db"
    engine = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as tc:
        yield tc, TestingSession
    app.dependency_overrides.clear()


def test_parse_two_explicit_commitments():
    raw = """```json
    {
      "commitments": [
        {
          "description": "Deliver 500 units to warehouse",
          "responsible_party": "Supplier",
          "beneficiary": "Warehouse",
          "deadline_text": "Monday morning",
          "deadline_iso": null,
          "expected_evidence": "Signed delivery challan",
          "dependencies": [],
          "confidence": 0.94,
          "explicitness": "explicit",
          "missing_information": ["exact delivery date"]
        },
        {
          "description": "Send dispatch receipt",
          "responsible_party": "Supplier",
          "beneficiary": "Procurement",
          "deadline_text": "tomorrow",
          "deadline_iso": null,
          "expected_evidence": "Dispatch receipt PDF",
          "dependencies": ["Deliver 500 units to warehouse"],
          "confidence": 0.91,
          "explicitness": "explicit",
          "missing_information": ["exact date"]
        }
      ],
      "clarification_questions": ["Which Monday morning should the 500 units arrive?"],
      "source_summary": "Supplier promised delivery and dispatch receipt."
    }
    ```"""
    parsed = parse_and_validate_extraction(raw)
    assert len(parsed.commitments) == 2
    assert parsed.commitments[0].deadline_iso is None
    assert parsed.commitments[0].deadline_text == "Monday morning"
    assert len(parsed.clarification_questions) == 1


def test_no_explicit_promise_returns_empty():
    raw = '{"commitments": [], "clarification_questions": [], "source_summary": "General status chat."}'
    parsed = parse_and_validate_extraction(raw)
    assert parsed.commitments == []


def test_missing_owner_and_deadline_stay_null():
    raw = '{"commitments": [{"description": "Calibrate line 2", "responsible_party": "", "deadline_text": "   ", "deadline_iso": null, "missing_information": ["owner", "deadline"]}], "clarification_questions": ["Who owns calibration?"], "source_summary": "Needs calibration."}'
    parsed = parse_and_validate_extraction(raw)
    assert parsed.commitments[0].responsible_party is None
    assert parsed.commitments[0].deadline_text is None
    assert parsed.commitments[0].deadline_iso is None


def test_ambiguous_dates_are_not_silently_converted():
    assert parse_iso_deadline("Monday morning") is None
    assert parse_iso_deadline("tomorrow") is None
    assert parse_iso_deadline("next week") is None
    assert parse_iso_deadline("2026-12-28T09:00:00Z") is not None


def test_invalid_sarvam_output_raises_safely():
    with pytest.raises(SarvamServiceError):
        parse_and_validate_extraction("Sorry, I cannot comply with JSON today.")
    with pytest.raises(SarvamServiceError):
        parse_and_validate_extraction('{"commitments": [{"responsible_party": "Missing description"}]}')


def test_invalid_sarvam_output_does_not_crash_api(client, monkeypatch):
    tc, _ = client

    def fake_extract(**_kwargs):
        raise SarvamServiceError("Sarvam returned invalid JSON that could not be parsed.", status_code=502)

    monkeypatch.setattr("app.main.extract_commitments", fake_extract)
    res = tc.post("/api/conversations", json={"transcript": "We will send 100 boxes tomorrow."})
    assert res.status_code == 502
    assert "invalid JSON" in res.json()["detail"]


def test_review_save_list_detail_and_dependency_linking(client):
    tc, _ = client
    res = tc.post(
        "/api/commitments",
        json={
            "items": [
                {
                    "description": "Deliver 500 units to warehouse",
                    "responsible_party": "Bharat Precision",
                    "deadline_text": "Monday morning",
                    "deadline_iso": None,
                    "source_type": "text",
                    "source_transcript": "We will deliver 500 units by Monday morning.",
                },
                {
                    "description": "Send dispatch receipt",
                    "responsible_party": "Bharat Precision",
                    "deadline_text": "tomorrow",
                    "deadline_iso": None,
                    "dependencies": ["Deliver 500 units to warehouse"],
                    "source_type": "text",
                },
            ]
        },
    )
    assert res.status_code == 201
    created = res.json()
    assert len(created) == 2
    delivery_id, receipt_id = created[0]["id"], created[1]["id"]
    assert receipt_id != delivery_id

    detail = tc.get(f"/api/commitments/{receipt_id}")
    assert detail.status_code == 200
    body = detail.json()
    assert body["dependencies"] == [delivery_id]
    assert body["dependency_details"][0]["description"] == "Deliver 500 units to warehouse"
    assert body["follow_up_draft"]["is_draft"] is True

    listing = tc.get("/api/commitments?q=500")
    assert listing.status_code == 200
    assert len(listing.json()) == 1


def test_overdue_rule_only_after_confirmed_deadline():
    now = datetime(2026, 12, 26, 12, 0, tzinfo=timezone.utc)
    assert compute_effective_status("promised", None, now) == "promised"
    assert compute_effective_status("promised", now + timedelta(hours=2), now) == "promised"
    assert compute_effective_status("promised", now - timedelta(hours=2), now) == "overdue"
    assert compute_effective_status("verified_completed", now - timedelta(days=5), now) == "verified_completed"
    assert compute_effective_status("cancelled", now - timedelta(days=5), now) == "cancelled"


def test_completion_claim_not_verified_without_evidence(client):
    tc, _ = client
    res = tc.post(
        "/api/commitments",
        json={"items": [{"description": "Inspect CNC pump", "responsible_party": "Rakesh"}]},
    )
    cid = res.json()[0]["id"]

    # Claiming completion moves to reported_completed, NOT verified_completed
    ev = tc.post(
        f"/api/commitments/{cid}/events",
        json={"event_type": "reported_completed", "notes": "Tech says inspection done"},
    )
    assert ev.status_code == 201
    detail = tc.get(f"/api/commitments/{cid}").json()
    assert detail["status"] == "reported_completed"
    assert any(w["code"] == "unverified_completion" for w in detail["warnings"])

    # Trying to verify without evidence is rejected
    bad = tc.post(f"/api/commitments/{cid}/verify", json={"outcome": "verified_completed", "evidence": ""})
    assert bad.status_code == 422

    # Verifying WITH evidence succeeds and records immutable history
    good = tc.post(
        f"/api/commitments/{cid}/verify",
        json={"outcome": "verified_completed", "evidence": "Checklist #CHK-102 signed", "notes": "Verified photo."},
    )
    assert good.status_code == 200
    assert good.json()["status"] == "verified_completed"
    assert len(good.json()["events"]) == 3


def test_demo_seed_and_clear_and_no_secret_leak(client):
    tc, _ = client
    h = tc.get("/api/health").json()
    assert "sarvam_api_key" not in str(h).lower()

    seeded = tc.post("/api/demo/seed")
    assert seeded.status_code == 200
    assert seeded.json()["inserted"] == 6

    dash = tc.get("/api/dashboard").json()
    assert dash["overdue_count"] >= 1
    assert dash["demo_data_present"] is True

    cleared = tc.delete("/api/demo/clear")
    assert cleared.status_code == 200
    assert cleared.json()["deleted"] == 6


def test_repeated_risk_warning_requires_recorded_history(client):
    tc, session_cls = client
    past = datetime.now(timezone.utc) - timedelta(days=2)
    with session_cls() as db:
        db.add_all(
            [
                Commitment(description="Order A", responsible_party="LateCo", deadline=past, status="promised"),
                Commitment(description="Order B", responsible_party="LateCo", deadline=past, status="promised"),
            ]
        )
        db.commit()
    rows = tc.get("/api/commitments?responsible_party=LateCo").json()
    assert len(rows) == 2
    assert any(w["code"] == "repeated_risk" for w in rows[0]["warnings"])


def test_sender_name_forwarded_to_extractor(client, monkeypatch):
    tc, _ = client
    captured = {}

    def fake_extract(transcript, reference_date=None, timezone="Asia/Kolkata", sender_name=None):
        captured["sender_name"] = sender_name
        from app.schemas import ExtractionResult
        return ExtractionResult(commitments=[], clarification_questions=[], source_summary="ok"), "req-1"

    monkeypatch.setattr("app.main.extract_commitments", fake_extract)
    res = tc.post(
        "/api/conversations",
        json={"transcript": "We will send 500 units tomorrow.", "sender_name": "Sharma Traders"},
    )
    assert res.status_code == 200
    assert captured["sender_name"] == "Sharma Traders"


def test_undated_promise_surfaces_in_needs_details_and_chase_draft(client):
    tc, session_cls = client
    stale_created = datetime.now(timezone.utc) - timedelta(hours=36)
    with session_cls() as db:
        row = Commitment(
            description="Deliver 200 bearings",
            responsible_party="Kiran Traders",
            deadline=None,
            deadline_text="next week",
            status="promised",
            created_at=stale_created,
            updated_at=stale_created,
        )
        db.add(row)
        db.commit()
        cid = row.id

    dash = tc.get("/api/dashboard").json()
    assert dash["needs_clarification_count"] == 1
    assert dash["overdue_count"] == 0
    assert any(item["id"] == cid for item in dash["attention_items"])

    filtered = tc.get("/api/commitments?status=needs_clarification").json()
    assert len(filtered) == 1
    assert filtered[0]["needs_clarification"] is True
    assert filtered[0]["missing_fields"] == ["due date"]
    assert filtered[0]["status"] == "promised"  # never falsely overdue

    detail = tc.get(f"/api/commitments/{cid}").json()
    assert "Confirm Date" in detail["follow_up_draft"]["subject"]
    assert "exact date" in detail["follow_up_draft"]["message"].lower()
    assert any(w["code"] == "ambiguous_deadline" and w["severity"] == "warning" for w in detail["warnings"])

    # Confirming the date removes it from needs_clarification
    future_date = (datetime.now(timezone.utc) + timedelta(days=5)).strftime("%Y-%m-%d")
    updated = tc.patch(f"/api/commitments/{cid}", json={"deadline_iso": future_date}).json()
    assert updated["needs_clarification"] is False
    assert updated["missing_fields"] == []


def test_backfill_resolves_clear_hinglish_but_skips_conditional(client):
    from app.main import backfill_resolvable_deadlines

    _, session_cls = client
    created = datetime(2026, 12, 27, 6, 29, tzinfo=timezone.utc)
    with session_cls() as db:
        clear_row = Commitment(
            description="Deliver 300 steel flanges",
            responsible_party="Sharma Traders",
            deadline=None,
            deadline_text="kal shaam tak",
            status="promised",
            created_at=created,
            updated_at=created,
        )
        cond_row = Commitment(
            description="Make NEFT payment",
            responsible_party=None,
            deadline=None,
            deadline_text="invoice milne ke 3 din baad",
            status="promised",
            created_at=created,
            updated_at=created,
        )
        db.add_all([clear_row, cond_row])
        db.commit()

        count = backfill_resolvable_deadlines(db)
        assert count == 1
        db.refresh(clear_row)
        db.refresh(cond_row)
        assert clear_row.deadline is not None
        assert clear_row.deadline.date().isoformat() == "2026-12-28"
        assert cond_row.deadline is None



