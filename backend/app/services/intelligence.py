from datetime import datetime, timedelta, timezone
import re

from app.models import Commitment
from app.schemas import CommitmentStatus, FollowUpDraft, WarningItem

TERMINAL_STATUSES = {"verified_completed", "cancelled"}
OVERDUE_EXEMPT_STATUSES = {"verified_completed", "cancelled", "disputed"}

ISO_DATETIME_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$"
)


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def parse_iso_deadline(value: str | None) -> datetime | None:
    """Strictly parse explicit ISO-8601 date/datetime strings only.

    Never silently convert ambiguous phrases like 'Monday morning' or 'tomorrow'.
    """
    if not value:
        return None
    cleaned = value.strip()
    if not ISO_DATETIME_RE.match(cleaned):
        return None
    # Date-only string -> store at 23:59:00 UTC so it doesn't prematurely turn overdue mid-day
    if len(cleaned) == 10:
        cleaned = f"{cleaned}T23:59:00+00:00"
    elif cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(cleaned)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def compute_effective_status(
    stored_status: str,
    deadline: datetime | None,
    now: datetime | None = None,
) -> CommitmentStatus:
    """Deterministic overdue rule: only overdue when confirmed deadline has passed."""
    ref = ensure_utc(now) or utc_now()
    dl = ensure_utc(deadline)
    if stored_status in OVERDUE_EXEMPT_STATUSES:
        return stored_status  # type: ignore[return-value]
    if dl is not None and dl < ref:
        return "overdue"
    return stored_status  # type: ignore[return-value]


def is_due_soon(
    stored_status: str,
    deadline: datetime | None,
    now: datetime | None = None,
    window_hours: int = 48,
) -> bool:
    ref = ensure_utc(now) or utc_now()
    dl = ensure_utc(deadline)
    if dl is None or stored_status in OVERDUE_EXEMPT_STATUSES:
        return False
    return ref <= dl <= ref + timedelta(hours=window_hours)


def build_warnings(
    commitment: Commitment,
    all_commitments: dict[str, Commitment],
    now: datetime | None = None,
) -> list[WarningItem]:
    """Explainable rule-based warnings backed by recorded evidence."""
    ref = ensure_utc(now) or utc_now()
    dl = ensure_utc(commitment.deadline)
    effective = compute_effective_status(commitment.status, dl, ref)
    warnings: list[WarningItem] = []

    if effective == "overdue" and dl is not None:
        hours_late = int((ref - dl).total_seconds() // 3600)
        lateness = f"{hours_late // 24}d {hours_late % 24}h" if hours_late >= 24 else f"{max(hours_late, 1)}h"
        warnings.append(
            WarningItem(
                code="overdue",
                severity="high",
                message=f"Past confirmed deadline by {lateness}.",
                evidence=f"Confirmed deadline was {dl.isoformat()} and status is '{commitment.status}'.",
            )
        )

    if commitment.status == "reported_completed":
        warnings.append(
            WarningItem(
                code="unverified_completion",
                severity="warning",
                message="Reported as completed, awaiting verification evidence.",
                evidence=f"Expected evidence: {commitment.expected_evidence or 'Not specified'}. Not yet marked verified.",
            )
        )

    if not commitment.responsible_party:
        warnings.append(
            WarningItem(
                code="missing_owner",
                severity="warning",
                message="No responsible party recorded.",
                evidence="Responsible party is null; assign an owner before following up.",
            )
        )

    if dl is None and effective not in TERMINAL_STATUSES:
        if commitment.deadline_text:
            warnings.append(
                WarningItem(
                    code="ambiguous_deadline",
                    severity="info",
                    message=f"Deadline phrase '{commitment.deadline_text}' is unconfirmed.",
                    evidence="RecallOps does not auto-convert ambiguous dates without confirmation.",
                )
            )
        else:
            warnings.append(
                WarningItem(
                    code="missing_deadline",
                    severity="info",
                    message="No deadline recorded.",
                    evidence="Overdue detection is inactive until a confirmed deadline is set.",
                )
            )

    for dep_id in commitment.dependencies or []:
        blocker = all_commitments.get(dep_id)
        if blocker is None:
            continue
        blocker_status = compute_effective_status(blocker.status, blocker.deadline, ref)
        if blocker_status != "verified_completed":
            warnings.append(
                WarningItem(
                    code="blocked_dependency",
                    severity="warning" if blocker_status == "overdue" else "info",
                    message=f"Depends on unfinished commitment: {blocker.description}",
                    evidence=f"Dependency {blocker.id[:8]} has status '{blocker_status}'.",
                )
            )

    # Repeated missed commitment rule: requires >= 2 recorded missed/overdue/disputed items
    if commitment.responsible_party and effective not in TERMINAL_STATUSES:
        party = commitment.responsible_party.strip().lower()
        history_hits = [
            c
            for c in all_commitments.values()
            if c.responsible_party
            and c.responsible_party.strip().lower() == party
            and compute_effective_status(c.status, c.deadline, ref) in {"overdue", "disputed"}
        ]
        if len(history_hits) >= 2:
            warnings.append(
                WarningItem(
                    code="repeated_risk",
                    severity="high",
                    message=f"{commitment.responsible_party} has {len(history_hits)} overdue/disputed commitments on record.",
                    evidence="Ids: " + ", ".join(c.id[:8] for c in history_hits[:4]),
                )
            )

    return warnings


def draft_follow_up(
    commitment: Commitment,
    all_commitments: dict[str, Commitment],
    now: datetime | None = None,
) -> FollowUpDraft:
    """Draft a copyable, human-approved follow-up message (never fake-sent)."""
    ref = ensure_utc(now) or utc_now()
    dl = ensure_utc(commitment.deadline)
    effective = compute_effective_status(commitment.status, dl, ref)
    party = commitment.responsible_party or "team"
    evidence_hint = commitment.expected_evidence or "supporting confirmation"
    deadline_ref = (
        f"{commitment.deadline_text} ({dl.strftime('%d %b %Y, %H:%M UTC')})"
        if commitment.deadline_text and dl
        else (dl.strftime("%d %b %Y, %H:%M UTC") if dl else (commitment.deadline_text or "the agreed time"))
    )

    if effective == "overdue":
        subject = f"Follow-up (Overdue): {commitment.description}"
        message = (
            f"Hi {party}, checking in on the commitment: \"{commitment.description}\", "
            f"which was due by {deadline_ref}. Could you please share the current status, "
            f"an updated ETA, and {evidence_hint} once completed?"
        )
        escalation = (
            f"If no response within 24 hours, escalate to the {party} account manager "
            "and review dependent commitments."
        )
    elif effective == "reported_completed":
        subject = f"Verification Needed: {commitment.description}"
        message = (
            f"Hi {party}, thanks for reporting \"{commitment.description}\" as completed. "
            f"To close this out in our records, please share {evidence_hint}."
        )
        escalation = "Keep status as 'Reported as Completed' until evidence is verified."
    elif effective == "disputed":
        subject = f"Resolution Needed: {commitment.description}"
        message = (
            f"Hi {party}, we have recorded a discrepancy regarding \"{commitment.description}\". "
            "Could we review the original agreement and confirm the corrective step and timeline?"
        )
        escalation = "Assign an operations lead to review transcript and evidence before resolving."
    elif is_due_soon(commitment.status, dl, ref):
        subject = f"Upcoming Reminder: {commitment.description}"
        message = (
            f"Hi {party}, friendly reminder that \"{commitment.description}\" is due by {deadline_ref}. "
            f"Please confirm everything is on track and share {evidence_hint} once done."
        )
        escalation = None
    else:
        subject = f"Status Check: {commitment.description}"
        message = (
            f"Hi {party}, following up on \"{commitment.description}\" (target: {deadline_ref}). "
            f"Please confirm the schedule and let us know if anything is blocking delivery."
        )
        escalation = (
            "Confirm an exact calendar deadline so RecallOps can track overdue alerts."
            if dl is None
            else None
        )

    # Check if blocked by another commitment
    for dep_id in commitment.dependencies or []:
        blocker = all_commitments.get(dep_id)
        if blocker and compute_effective_status(blocker.status, blocker.deadline, ref) != "verified_completed":
            message += f" (Note: this depends on '{blocker.description}'.)"
            break

    return FollowUpDraft(
        is_draft=True,
        subject=subject,
        message=message,
        channel_note="DRAFT ONLY — Copy and send manually via WhatsApp, email, or call after review.",
        escalation_suggestion=escalation,
    )
