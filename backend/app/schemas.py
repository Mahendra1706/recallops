from datetime import datetime
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator

CommitmentStatus = Literal[
    "promised",
    "reported_completed",
    "verified_completed",
    "overdue",
    "cancelled",
    "disputed",
]

SourceType = Literal["text", "audio", "document", "manual"]
Explicitness = Literal["explicit", "inferred"]
VerificationOutcome = Literal[
    "verified_completed",
    "partially_fulfilled",
    "reported_completed",
    "missed",
    "disputed",
]


class ExtractedCommitment(BaseModel):
    description: str = Field(..., min_length=1)
    responsible_party: str | None = None
    beneficiary: str | None = None
    deadline_text: str | None = None
    deadline_iso: str | None = None
    expected_evidence: str | None = None
    dependencies: list[str] = Field(default_factory=list)
    confidence: float = Field(default=0.7, ge=0.0, le=1.0)
    explicitness: Explicitness = "explicit"
    missing_information: list[str] = Field(default_factory=list)

    @field_validator("responsible_party", "beneficiary", "deadline_text", "deadline_iso", "expected_evidence", mode="before")
    @classmethod
    def blank_to_none(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("confidence", mode="before")
    @classmethod
    def clamp_confidence(cls, value: object) -> float:
        if isinstance(value, str):
            mapped = {"high": 0.9, "medium": 0.7, "low": 0.4}.get(value.strip().lower())
            if mapped is not None:
                return mapped
        try:
            num = float(value)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return 0.7
        return max(0.0, min(1.0, num))

    @field_validator("dependencies", "missing_information", mode="before")
    @classmethod
    def coerce_string_list(cls, value: object) -> list[str]:
        if value is None:
            return []
        if isinstance(value, str):
            parts = [p.strip() for p in value.split(";") if p.strip()]
            return parts
        if isinstance(value, list):
            return [str(v).strip() for v in value if v is not None and str(v).strip()]
        return []


class ExtractionResult(BaseModel):
    commitments: list[ExtractedCommitment] = Field(default_factory=list)
    clarification_questions: list[str] = Field(default_factory=list)
    source_summary: str = ""


class ConversationTextRequest(BaseModel):
    transcript: str = Field(..., min_length=1, max_length=20000)
    source_type: SourceType = "text"
    sender_name: str | None = Field(default=None, max_length=255)
    reference_date: str | None = None
    timezone: str = "Asia/Kolkata"


class ConversationExtractionResponse(BaseModel):
    source_type: SourceType
    source_transcript: str
    detected_language: str | None = None
    extraction: ExtractionResult
    sarvam_model: str
    stt_model: str | None = None
    request_id: str | None = None
    stt_request_id: str | None = None
    warning: str | None = None


class CommitmentCreateItem(BaseModel):
    description: str = Field(..., min_length=1, max_length=1000)
    responsible_party: str | None = None
    beneficiary: str | None = None
    organization_id: str | None = None
    deadline_iso: str | None = None
    deadline_text: str | None = None
    confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    explicitness: Explicitness = "explicit"
    source_type: SourceType = "text"
    source_transcript: str | None = None
    source_summary: str | None = None
    expected_evidence: str | None = None
    dependencies: list[str] = Field(default_factory=list)
    missing_information: list[str] = Field(default_factory=list)


class CommitmentBatchCreate(BaseModel):
    items: list[CommitmentCreateItem] = Field(..., min_length=1)


class CommitmentUpdate(BaseModel):
    description: str | None = Field(default=None, min_length=1, max_length=1000)
    responsible_party: str | None = None
    beneficiary: str | None = None
    deadline_iso: str | None = None
    clear_deadline: bool = False
    deadline_text: str | None = None
    expected_evidence: str | None = None
    dependencies: list[str] | None = None
    status: Literal["promised", "reported_completed", "cancelled", "disputed"] | None = None
    note: str | None = None


class EventCreate(BaseModel):
    event_type: Literal["note", "evidence_recorded", "reported_completed", "follow_up_drafted"] = "note"
    notes: str = Field(..., min_length=1, max_length=4000)
    evidence: str | None = None


class VerifyRequest(BaseModel):
    outcome: VerificationOutcome
    evidence: str | None = None
    notes: str | None = None


class WarningItem(BaseModel):
    code: str
    severity: Literal["info", "warning", "high"]
    message: str
    evidence: str


class FollowUpDraft(BaseModel):
    is_draft: bool = True
    subject: str
    message: str
    channel_note: str
    escalation_suggestion: str | None = None


class CommitmentEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    commitment_id: str
    event_type: str
    previous_status: str | None
    new_status: str | None
    notes: str | None
    evidence: str | None
    created_at: datetime


class CommitmentOut(BaseModel):
    id: str
    description: str
    responsible_party: str | None
    beneficiary: str | None
    organization_id: str | None
    deadline: datetime | None
    deadline_text: str | None
    status: CommitmentStatus
    stored_status: str
    confidence: float | None
    explicitness: str
    source_type: str
    source_transcript: str | None
    source_summary: str | None
    expected_evidence: str | None
    dependencies: list[str]
    missing_information: list[str]
    is_overdue: bool
    is_due_soon: bool
    needs_clarification: bool = False
    missing_fields: list[str] = Field(default_factory=list)
    unconfirmed_age_hours: int | None = None
    warnings: list[WarningItem]
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None


class DependencyRef(BaseModel):
    id: str
    description: str
    responsible_party: str | None
    status: CommitmentStatus


class CommitmentDetailOut(CommitmentOut):
    events: list[CommitmentEventOut]
    dependency_details: list[DependencyRef]
    dependent_items: list[DependencyRef]
    follow_up_draft: FollowUpDraft


class DashboardSummaryOut(BaseModel):
    total: int
    open_count: int
    due_soon_count: int
    overdue_count: int
    awaiting_verification_count: int
    needs_clarification_count: int = 0
    verified_completed_count: int
    disputed_count: int
    cancelled_count: int
    recent_completed: list[CommitmentOut]
    attention_items: list[CommitmentOut]
    demo_data_present: bool


class TTSRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1500)
    language_code: str = "en-IN"
    speaker: str = "shubh"


class TTSResponse(BaseModel):
    audio_base64: str
    mime_type: str = "audio/wav"
    model: str
    request_id: str | None = None
