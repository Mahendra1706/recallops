from datetime import timedelta
from sqlalchemy.orm import Session

from app.models import Commitment, CommitmentEvent, utc_now

DEMO_ORG_ID = "DEMO_DATA"

SAMPLE_CONVERSATIONS = [
    {
        "id": "primary-two-promises",
        "title": "Supplier delivery + dispatch receipt (Primary demo)",
        "language": "English",
        "tag": "2 promises",
        "transcript": (
            "We will deliver 500 units to your warehouse by Monday morning. "
            "I will also send the dispatch receipt tomorrow."
        ),
    },
    {
        "id": "hinglish-supplier",
        "title": "Hinglish supplier voice note",
        "language": "Hinglish",
        "tag": "Sarvam edge",
        "transcript": (
            "Bhaiya, Sharma Traders se bol raha hoon. 300 steel flanges kal shaam tak "
            "aapke Bhiwandi godown pahunch jayenge. Payment aap invoice milne ke 3 din baad "
            "NEFT se kar dena, main GST invoice aaj raat WhatsApp kar dunga."
        ),
    },
    {
        "id": "no-promise-fyi",
        "title": "General status update (No promises)",
        "language": "English",
        "tag": "Negative test",
        "transcript": (
            "Just checking in on last quarter's demand numbers. The team is discussing "
            "whether to expand storage capacity later this year. Let's stay in touch."
        ),
    },
    {
        "id": "ambiguous-owner-deadline",
        "title": "Missing owner & ambiguous deadline",
        "language": "English",
        "tag": "Uncertainty test",
        "transcript": (
            "Someone needs to calibrate Packaging Line 2 soon before the next big order starts. "
            "We should probably also double-check the spare bearing stock sometime next week."
        ),
    },
]


def seed_demo_data(db: Session) -> dict[str, object]:
    """Insert realistic synthetic manufacturing & distribution demo commitments."""
    existing = db.query(Commitment).filter(Commitment.organization_id == DEMO_ORG_ID).count()
    if existing > 0:
        return {"inserted": 0, "message": "Demo data already loaded."}

    now = utc_now()

    c1 = Commitment(
        description="Deliver 500 units to main warehouse",
        responsible_party="Bharat Precision Parts (Demo)",
        beneficiary="Main Warehouse",
        organization_id=DEMO_ORG_ID,
        deadline=now - timedelta(hours=18),
        deadline_text="Monday morning",
        status="promised",
        confidence=0.94,
        explicitness="explicit",
        source_type="text",
        source_transcript=(
            "We will deliver 500 units to your warehouse by Monday morning. "
            "I will also send the dispatch receipt tomorrow."
        ),
        source_summary="Supplier promised a 500-unit delivery and a separate dispatch receipt.",
        expected_evidence="Signed GRN / delivery challan at warehouse gate",
        dependencies=[],
        missing_information=[],
        created_at=now - timedelta(days=3),
        updated_at=now - timedelta(days=3),
    )
    db.add(c1)
    db.flush()

    c2 = Commitment(
        description="Send dispatch receipt for 500-unit shipment",
        responsible_party="Bharat Precision Parts (Demo)",
        beneficiary="Procurement Desk",
        organization_id=DEMO_ORG_ID,
        deadline=now + timedelta(hours=20),
        deadline_text="tomorrow",
        status="promised",
        confidence=0.91,
        explicitness="explicit",
        source_type="text",
        source_transcript=(
            "We will deliver 500 units to your warehouse by Monday morning. "
            "I will also send the dispatch receipt tomorrow."
        ),
        source_summary="Supplier promised a 500-unit delivery and a separate dispatch receipt.",
        expected_evidence="Dispatch receipt PDF / LR number",
        dependencies=[c1.id],
        missing_information=[],
        created_at=now - timedelta(days=3),
        updated_at=now - timedelta(days=3),
    )

    c3 = Commitment(
        description="Inspect CNC press #3 coolant pump before next shift",
        responsible_party="Rakesh Maintenance (Demo)",
        beneficiary="Production Floor",
        organization_id=DEMO_ORG_ID,
        deadline=now + timedelta(hours=6),
        deadline_text="before the next shift",
        status="reported_completed",
        confidence=0.89,
        explicitness="explicit",
        source_type="audio",
        source_transcript="Main shift se pehle CNC press 3 ka coolant pump check karke report de dunga.",
        source_summary="Technician promised a pre-shift inspection of CNC press #3.",
        expected_evidence="Signed inspection checklist and pressure gauge photo",
        dependencies=[],
        missing_information=[],
        created_at=now - timedelta(days=1),
        updated_at=now - timedelta(hours=2),
    )

    c4 = Commitment(
        description="Deliver 300 steel flanges to Bhiwandi godown",
        responsible_party="Sharma Traders (Demo)",
        beneficiary="Bhiwandi Godown",
        organization_id=DEMO_ORG_ID,
        deadline=now - timedelta(days=2),
        deadline_text="kal shaam tak",
        status="disputed",
        confidence=0.87,
        explicitness="explicit",
        source_type="audio",
        source_transcript="300 steel flanges kal shaam tak aapke Bhiwandi godown pahunch jayenge.",
        source_summary="Supplier promised 300 steel flanges; only 260 arrived.",
        expected_evidence="Gate weight slip and quantity count",
        dependencies=[],
        missing_information=[],
        created_at=now - timedelta(days=5),
        updated_at=now - timedelta(days=1),
    )

    c5 = Commitment(
        description="Send revised quotation for corrugated boxes (Q1 batch)",
        responsible_party="Apex Packaging (Demo)",
        beneficiary="Procurement Desk",
        organization_id=DEMO_ORG_ID,
        deadline=None,
        deadline_text="early next week",
        status="promised",
        confidence=0.82,
        explicitness="explicit",
        source_type="text",
        source_transcript="I will share the revised quotation for the Q1 corrugated boxes early next week.",
        source_summary="Vendor promised a revised quotation with an unconfirmed relative deadline.",
        expected_evidence="PDF quotation email",
        dependencies=[],
        missing_information=["exact calendar deadline"],
        created_at=now - timedelta(days=1),
        updated_at=now - timedelta(days=1),
    )

    c6 = Commitment(
        description="Release payment for Invoice #INV-4092",
        responsible_party="Accounts Payable (Demo)",
        beneficiary="Vardhman Fasteners",
        organization_id=DEMO_ORG_ID,
        deadline=now - timedelta(days=2),
        deadline_text="Friday 5 PM",
        status="verified_completed",
        confidence=0.95,
        explicitness="explicit",
        source_type="manual",
        source_transcript="We will clear Invoice #INV-4092 by Friday 5 PM via NEFT.",
        source_summary="Accounts committed to NEFT payment for INV-4092.",
        expected_evidence="Bank NEFT UTR reference",
        dependencies=[],
        missing_information=[],
        created_at=now - timedelta(days=6),
        updated_at=now - timedelta(days=2),
        completed_at=now - timedelta(days=2),
    )

    db.add_all([c2, c3, c4, c5, c6])
    db.flush()

    db.add_all(
        [
            CommitmentEvent(
                commitment_id=c1.id,
                event_type="created",
                new_status="promised",
                notes="Captured and confirmed from supplier call transcript [DEMO DATA].",
                created_at=now - timedelta(days=3),
            ),
            CommitmentEvent(
                commitment_id=c2.id,
                event_type="created",
                new_status="promised",
                notes="Captured and linked as dependent on 500-unit delivery [DEMO DATA].",
                created_at=now - timedelta(days=3),
            ),
            CommitmentEvent(
                commitment_id=c3.id,
                event_type="created",
                new_status="promised",
                notes="Extracted from pre-shift voice note [DEMO DATA].",
                created_at=now - timedelta(days=1),
            ),
            CommitmentEvent(
                commitment_id=c3.id,
                event_type="reported_completed",
                previous_status="promised",
                new_status="reported_completed",
                notes="Technician called saying inspection is done; checklist photo still pending.",
                created_at=now - timedelta(hours=2),
            ),
            CommitmentEvent(
                commitment_id=c4.id,
                event_type="created",
                new_status="promised",
                notes="Captured from Hinglish voice note [DEMO DATA].",
                created_at=now - timedelta(days=5),
            ),
            CommitmentEvent(
                commitment_id=c4.id,
                event_type="verified",
                previous_status="promised",
                new_status="disputed",
                notes="Gate count recorded 260 of 300 flanges; 40 units short.",
                evidence="Gate inward slip #GRN-884",
                created_at=now - timedelta(days=1),
            ),
            CommitmentEvent(
                commitment_id=c5.id,
                event_type="created",
                new_status="promised",
                notes="Saved with unconfirmed deadline phrase 'early next week' [DEMO DATA].",
                created_at=now - timedelta(days=1),
            ),
            CommitmentEvent(
                commitment_id=c6.id,
                event_type="verified",
                previous_status="promised",
                new_status="verified_completed",
                notes="Payment confirmed against bank statement.",
                evidence="NEFT UTR: AXISN26358019442",
                created_at=now - timedelta(days=2),
            ),
        ]
    )
    db.commit()
    return {"inserted": 6, "message": "Loaded 6 clearly labeled demo commitments."}


def clear_demo_data(db: Session) -> dict[str, int]:
    rows = db.query(Commitment).filter(Commitment.organization_id == DEMO_ORG_ID).all()
    count = len(rows)
    for row in rows:
        db.delete(row)
    db.commit()
    return {"deleted": count}
