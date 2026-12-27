"""Deterministic target-date resolver for English, Hindi, and Hinglish phrases.

Runs strictly in application code (never relying on the LLM alone for calendar math).
Resolves unambiguous relative phrases when a reference_date is provided, while
leaving genuinely vague phrases (e.g. 'soon', 'next week', 'main bhej dunga')
or event-triggered phrases (e.g. 'invoice milne ke 3 din baad') as None.
"""

from datetime import date, datetime, time, timedelta, timezone as dt_timezone
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

IST_FALLBACK = dt_timezone(timedelta(hours=5, minutes=30))

# Event-conditional triggers that do NOT map to a fixed date from today
CONDITIONAL_PATTERNS = re.compile(
    r"\b(?:after\s+(?:receiving|getting|payment|invoice|approval|delivery|confirmation)|"
    r"once\s+|upon\s+|milne\s+ke|aane\s+ke|hone\s+ke|dene\s+ke|after\s+receipt)\b",
    re.IGNORECASE,
)

# Truly vague phrases that must stay unconfirmed (None)
VAGUE_PATTERNS = re.compile(
    r"\b(?:soon|asap|later|sometime|eventually|shortly|jaldi|jald|jab\s+ho\s+sake|"
    r"next\s+week|early\s+next\s+week|late\s+next\s+week|agle\s+hafte|agle\s+mahine|"
    r"next\s+month|later\s+this\s+year|before\s+the\s+next\s+(?:big\s+)?order|"
    r"before\s+the\s+next\s+shift|when\s+ready)\b",
    re.IGNORECASE,
)

WEEKDAYS = {
    "monday": 0, "mon": 0, "somwar": 0, "somvaar": 0,
    "tuesday": 1, "tue": 1, "tues": 1, "mangalwar": 1, "mangalvaar": 1,
    "wednesday": 2, "wed": 2, "budhwar": 2, "budhvaar": 2,
    "thursday": 3, "thu": 3, "thur": 3, "thurs": 3, "guruwar": 3, "guruvaar": 3, "veerwar": 3,
    "friday": 4, "fri": 4, "shukrawar": 4, "shukravaar": 4,
    "saturday": 5, "sat": 5, "shaniwar": 5, "shanivaar": 5,
    "sunday": 6, "sun": 6, "raviwar": 6, "ravivaar": 6, "itwar": 6,
}

MONTHS = {
    "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3,
    "apr": 4, "april": 4, "may": 5, "jun": 6, "june": 6,
    "jul": 7, "july": 7, "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10, "nov": 11, "november": 11, "dec": 12, "december": 12,
}


def get_tz(tz_name: str = "Asia/Kolkata") -> dt_timezone | ZoneInfo:
    try:
        return ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, KeyError, ValueError):
        return IST_FALLBACK


def parse_reference_date(reference_date: str | None, tz_name: str = "Asia/Kolkata") -> date | None:
    """Parse reference_date (YYYY-MM-DD or ISO-8601 datetime) into a local calendar date."""
    if not reference_date or not reference_date.strip():
        return None
    raw = reference_date.strip()
    if len(raw) >= 10 and re.match(r"^\d{4}-\d{2}-\d{2}$", raw[:10]):
        try:
            return date.fromisoformat(raw[:10])
        except ValueError:
            pass
    try:
        cleaned = raw[:-1] + "+00:00" if raw.endswith("Z") else raw
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is not None:
            dt = dt.astimezone(get_tz(tz_name))
        return dt.date()
    except ValueError:
        return None


def format_reference_for_llm(reference_date: str | None, tz_name: str = "Asia/Kolkata") -> str:
    """Format reference date with weekday so LLM reasoning gets unambiguous context."""
    ref_d = parse_reference_date(reference_date, tz_name)
    if ref_d is None:
        return (
            f"Reference date: NOT PROVIDED (timezone: {tz_name}) — "
            "keep relative deadlines like 'Monday morning' or 'kal shaam tak' as deadline_iso: null."
        )
    return (
        f"Reference date: {ref_d.strftime('%A, %Y-%m-%d')} (timezone: {tz_name}). "
        "Resolve clear relative phrases (today/aaj, tomorrow/kal, day after tomorrow/parso, named weekdays) "
        "relative to this date. Keep truly vague phrases (soon, next week, sometime) and event-triggered phrases "
        "(after receiving invoice, invoice milne ke 3 din baad) as deadline_iso: null."
    )


def _pick_time_of_day(text: str) -> time:
    """Map spoken time-of-day hints to practical Indian business hours."""
    if re.search(r"\b(?:morning|subah|savere|am)\b", text):
        return time(10, 0)
    if re.search(r"\b(?:noon|dopahar|midday|afternoon|baje)\b", text):
        return time(14, 0)
    if re.search(r"\b(?:evening|sham|shaam|eod|end\s+of\s+(?:the\s+)?day|closing)\b", text):
        return time(18, 0)
    if re.search(r"\b(?:night|tonight|raat|midnight)\b", text):
        return time(21, 0)
    return time(18, 0)


def is_unresolvable_phrase(deadline_text: str | None) -> bool:
    """True when phrase is explicitly vague or event-conditional (never guess)."""
    if not deadline_text or not deadline_text.strip():
        return False
    low = deadline_text.strip().lower()
    return bool(CONDITIONAL_PATTERNS.search(low) or VAGUE_PATTERNS.search(low))


def resolve_target_date(
    deadline_text: str | None,
    reference_date: str | None,
    tz_name: str = "Asia/Kolkata",
) -> str | None:
    """Deterministically resolve an English/Hinglish deadline phrase into ISO-8601.

    Returns None when reference_date is missing, phrase is empty, conditional,
    or genuinely vague (never guesses).
    """
    if not deadline_text or not deadline_text.strip():
        return None
    ref_d = parse_reference_date(reference_date, tz_name)
    if ref_d is None:
        return None

    low = re.sub(r"\s+", " ", deadline_text.strip().lower())
    low = re.sub(r"[,.;!?]+$", "", low)

    # Never convert conditional / event-triggered phrases
    if CONDITIONAL_PATTERNS.search(low):
        return None

    # Never convert genuinely vague phrases
    if VAGUE_PATTERNS.search(low):
        return None

    tod = _pick_time_of_day(low)
    tz = get_tz(tz_name)
    target_d: date | None = None

    # Explicit "28 Dec" / "28 December 2026"
    m_month = re.search(
        r"\b(\d{1,2})(?:st|nd|rd|th)?\s+(" + "|".join(MONTHS.keys()) + r")(?:\s+(\d{4}))?\b",
        low,
    )
    if m_month:
        day_num = int(m_month.group(1))
        month_num = MONTHS[m_month.group(2)]
        year_num = int(m_month.group(3)) if m_month.group(3) else ref_d.year
        try:
            cand = date(year_num, month_num, day_num)
            if not m_month.group(3) and cand < ref_d:
                cand = date(year_num + 1, month_num, day_num)
            target_d = cand
        except ValueError:
            return None

    # Explicit "28/12" or "28/12/2026" or "28-12-2026" (day-first, Indian convention)
    if target_d is None:
        m_slash = re.search(r"\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b", low)
        if m_slash:
            day_num = int(m_slash.group(1))
            month_num = int(m_slash.group(2))
            raw_yr = m_slash.group(3)
            year_num = (2000 + int(raw_yr) if len(raw_yr) == 2 else int(raw_yr)) if raw_yr else ref_d.year
            try:
                cand = date(year_num, month_num, day_num)
                if not raw_yr and cand < ref_d:
                    cand = date(year_num + 1, month_num, day_num)
                target_d = cand
            except ValueError:
                return None

    # Day after tomorrow / parso
    if target_d is None and re.search(r"\b(?:day\s+after\s+tomorrow|parso|parson)\b", low):
        target_d = ref_d + timedelta(days=2)

    # Tomorrow / kal (note: in future commitment context 'kal' means tomorrow)
    if target_d is None and re.search(r"\b(?:tomorrow|tmrw|tmr|kal|kall)\b", low):
        target_d = ref_d + timedelta(days=1)

    # Today / tonight / aaj / eod
    if target_d is None and re.search(
        r"\b(?:today|tonight|aaj|this\s+(?:morning|afternoon|evening)|eod|end\s+of\s+(?:the\s+)?day)\b",
        low,
    ):
        target_d = ref_d

    # "in 3 days" / "within 2 days" / "3 din baad" / "3 din mein"
    if target_d is None:
        m_days = re.search(r"\b(?:in|within|after)\s+(\d+)\s+days?\b|\b(\d+)\s+din\s+(?:mein|me|baad|tak)\b", low)
        if m_days:
            n = int(m_days.group(1) or m_days.group(2))
            if 0 <= n <= 365:
                target_d = ref_d + timedelta(days=n)

    # Named weekdays: Monday / Somwar / etc.
    if target_d is None:
        m_wd = re.search(r"\b(" + "|".join(WEEKDAYS.keys()) + r")\b", low)
        if m_wd:
            target_wd = WEEKDAYS[m_wd.group(1)]
            delta = (target_wd - ref_d.weekday()) % 7
            # "by Monday" on Sunday -> tomorrow (delta=1); "Monday" on Monday -> today only if explicitly "this monday", else next Monday
            if delta == 0 and not re.search(r"\bthis\b", low):
                delta = 7
            target_d = ref_d + timedelta(days=delta)

    if target_d is None:
        return None

    return datetime.combine(target_d, tod, tzinfo=tz).isoformat()
