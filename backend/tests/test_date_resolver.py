from app.services.date_resolver import format_reference_for_llm, resolve_target_date


def test_hinglish_relative_dates_resolve_deterministically():
    ref = "2026-12-27"  # Sunday
    assert resolve_target_date("kal sham tak", ref) == "2026-12-28T18:00:00+05:30"
    assert resolve_target_date("kal shaam tak", ref) == "2026-12-28T18:00:00+05:30"
    assert resolve_target_date("kal subah", ref) == "2026-12-28T10:00:00+05:30"
    assert resolve_target_date("aaj raat", ref) == "2026-12-27T21:00:00+05:30"
    assert resolve_target_date("parso dopahar", ref) == "2026-12-29T14:00:00+05:30"


def test_english_relative_dates_resolve_deterministically():
    ref = "2026-12-27"  # Sunday
    assert resolve_target_date("by Monday morning", ref) == "2026-12-28T10:00:00+05:30"
    assert resolve_target_date("tomorrow", ref) == "2026-12-28T18:00:00+05:30"
    assert resolve_target_date("in 3 days", ref) == "2026-12-30T18:00:00+05:30"
    assert resolve_target_date("28 Dec", ref) == "2026-12-28T18:00:00+05:30"
    assert resolve_target_date("05/01/2027", ref) == "2027-01-05T18:00:00+05:30"


def test_vague_and_conditional_phrases_stay_none():
    ref = "2026-12-27"
    assert resolve_target_date(None, ref) is None
    assert resolve_target_date("soon", ref) is None
    assert resolve_target_date("early next week", ref) is None
    assert resolve_target_date("agle hafte", ref) is None
    assert resolve_target_date("invoice milne ke 3 din baad", ref) is None
    assert resolve_target_date("after receiving invoice", ref) is None


def test_missing_reference_date_never_guesses():
    assert resolve_target_date("kal sham tak", None) is None
    assert resolve_target_date("tomorrow", None) is None


def test_reference_line_includes_weekday():
    line = format_reference_for_llm("2026-12-27")
    assert "Sunday, 2026-12-27" in line
