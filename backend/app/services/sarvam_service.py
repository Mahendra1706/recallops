import json
import re
from typing import Any
import httpx
from pydantic import ValidationError

from app.config import get_settings
from app.schemas import ExtractionResult

SARVAM_BASE_URL = "https://api.sarvam.ai"
EXTRACTION_MODEL = "sarvam-105b"
STT_MODEL = "saaras:v4"
TTS_MODEL = "bulbul:v3"


class SarvamServiceError(Exception):
    """Structured error raised on Sarvam API, configuration, or validation failures."""

    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


SYSTEM_PROMPT = """You are RecallOps, a strict business commitment extractor for small manufacturing and distribution businesses.
You understand English, Hindi, Hinglish (code-mixed Hindi-English, e.g., pahunch jayenge, bhej dunga, kar dunga, kar dena), and Indian business phrasing.

Return strictly a single valid JSON object (no markdown fences, no commentary) with keys:
- "commitments": array of objects with keys:
  - "description": concise action promised (include quantity/item if stated)
  - "responsible_party": who promised it, or null if unclear/unnamed
  - "beneficiary": who receives it, or null if unstated
  - "deadline_text": exact original deadline phrase (e.g. "Monday morning", "tomorrow", "kal shaam tak"), or null
  - "deadline_iso": ISO-8601 datetime ONLY if unambiguous calendar date is provided or resolvable from Reference date; else null
  - "expected_evidence": natural proof of completion (e.g. "Signed delivery challan", "Dispatch receipt"), or null
  - "dependencies": array of strings naming another extracted commitment description this depends on
  - "confidence": number between 0.0 and 1.0
  - "explicitness": "explicit" or "inferred"
  - "missing_information": array of short strings listing missing/ambiguous items
- "clarification_questions": array of short practical questions for missing owner, ambiguous date, or missing details
- "source_summary": one sentence summary of the conversation

Strict rules:
1. Emit a separate item for each distinct promise (e.g., deliver goods AND send dispatch receipt = 2 items).
2. Return "commitments": [] for casual talk, status FYI, or vague wishes ("hope to", "maybe").
3. Never invent names, quantities, amounts, or dates. Use null when missing.
4. Keep deadline_iso null unless Reference date allows exact calendar resolution. Preserve original deadline_text.
5. Be concise in your internal reasoning."""


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    """Safely parse JSON from model output, stripping whitespace or markdown fences."""
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    # Fallback: locate outermost JSON object
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        snippet = cleaned[start : end + 1]
        try:
            parsed = json.loads(snippet)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass

    raise SarvamServiceError("Sarvam returned invalid JSON that could not be parsed.", status_code=502)


def _require_api_key() -> str:
    api_key = get_settings().sarvam_api_key.strip()
    if not api_key or "your_sarvam_api_key" in api_key:
        raise SarvamServiceError(
            "SARVAM_API_KEY is not configured on the server. Add it to .env and restart the backend.",
            status_code=503,
        )
    return api_key


def _handle_http_error(response: httpx.Response, service_label: str) -> None:
    if response.status_code == 200:
        return
    if response.status_code == 401 or response.status_code == 403:
        raise SarvamServiceError(f"{service_label} authentication failed (HTTP {response.status_code}). Check SARVAM_API_KEY.", status_code=502)
    if response.status_code == 429:
        raise SarvamServiceError(f"{service_label} rate limit reached (HTTP 429). Please retry shortly.", status_code=429)
    raise SarvamServiceError(
        f"{service_label} request failed (HTTP {response.status_code}): {response.text[:300]}",
        status_code=502,
    )


def parse_and_validate_extraction(raw_content: str) -> ExtractionResult:
    """Validate raw model JSON string into ExtractionResult safely."""
    data = _extract_json_object(raw_content)
    try:
        return ExtractionResult.model_validate(data)
    except ValidationError as exc:
        raise SarvamServiceError(
            f"Sarvam extraction output failed schema validation: {exc.error_count()} error(s).",
            status_code=502,
        ) from exc


def extract_commitments(
    transcript: str,
    reference_date: str | None = None,
    timezone: str = "Asia/Kolkata",
    sender_name: str | None = None,
) -> tuple[ExtractionResult, str | None]:
    """Call Sarvam 105B (/v2/chat/completions) to extract structured commitments."""
    api_key = _require_api_key()

    sender_clean = sender_name.strip() if sender_name else ""
    sender_line = (
        f"Sender of this message: {sender_clean} (assign this as responsible_party for promises made by 'I'/'we', NOT for obligations asked of the recipient 'you'/'aap')."
        if sender_clean
        else "Sender of this message: NOT PROVIDED"
    )
    ref_line = (
        f"Reference date: {reference_date} (timezone: {timezone})"
        if reference_date
        else f"Reference date: NOT PROVIDED (timezone: {timezone}) — keep relative deadlines like 'Monday morning' or 'tomorrow' as deadline_iso: null."
    )
    user_message = f"{sender_line}\n{ref_line}\n\nConversation transcript:\n\"\"\"\n{transcript.strip()}\n\"\"\""

    payload = {
        "model": EXTRACTION_MODEL,
        "temperature": 0.1,
        "max_tokens": 8192,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_message},
        ],
    }

    try:
        response = httpx.post(
            f"{SARVAM_BASE_URL}/v2/chat/completions",
            headers={
                "api-subscription-key": api_key,
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=60.0,
        )
    except httpx.TimeoutException as exc:
        raise SarvamServiceError("Sarvam 105B request timed out. Please try again.", status_code=504) from exc
    except httpx.RequestError as exc:
        raise SarvamServiceError(f"Could not reach Sarvam API: {exc}", status_code=502) from exc

    _handle_http_error(response, "Sarvam 105B")

    try:
        body = response.json()
        raw_content = body["choices"][0]["message"]["content"]
        request_id = body.get("id")
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise SarvamServiceError("Unexpected response envelope from Sarvam 105B.", status_code=502) from exc

    if not isinstance(raw_content, str) or not raw_content.strip():
        raise SarvamServiceError("Sarvam 105B returned an empty completion.", status_code=502)

    extraction = parse_and_validate_extraction(raw_content)
    return extraction, request_id


def transcribe_audio(
    filename: str,
    content: bytes,
    content_type: str | None = None,
    language_code: str | None = None,
    mode: str = "codemix",
) -> tuple[str, str | None, str | None]:
    """Call Sarvam Saaras v4 (/speech-to-text) to transcribe an audio clip (<=30s)."""
    api_key = _require_api_key()
    if not content:
        raise SarvamServiceError("Uploaded audio file is empty.", status_code=400)

    data: dict[str, str] = {"model": STT_MODEL, "mode": mode}
    if language_code and language_code.strip() and language_code != "auto":
        data["language_code"] = language_code.strip()

    files = {
        "file": (
            filename or "audio.wav",
            content,
            content_type or "audio/wav",
        )
    }

    try:
        response = httpx.post(
            f"{SARVAM_BASE_URL}/speech-to-text",
            headers={"api-subscription-key": api_key},
            files=files,
            data=data,
            timeout=60.0,
        )
    except httpx.TimeoutException as exc:
        raise SarvamServiceError("Sarvam Saaras transcription timed out.", status_code=504) from exc
    except httpx.RequestError as exc:
        raise SarvamServiceError(f"Could not reach Sarvam STT API: {exc}", status_code=502) from exc

    _handle_http_error(response, "Sarvam Saaras STT")

    try:
        body = response.json()
        transcript = (body.get("transcript") or "").strip()
        detected_lang = body.get("language_code")
        request_id = body.get("request_id")
    except ValueError as exc:
        raise SarvamServiceError("Unexpected response from Sarvam Saaras STT.", status_code=502) from exc

    if not transcript:
        raise SarvamServiceError("No speech transcript was detected in the audio.", status_code=422)

    return transcript, detected_lang, request_id


def synthesize_speech(
    text: str,
    language_code: str = "en-IN",
    speaker: str = "shubh",
) -> tuple[str, str | None]:
    """Call Sarvam Bulbul v3 (/text-to-speech) and return base64 WAV audio."""
    api_key = _require_api_key()
    payload = {
        "text": text.strip()[:1500],
        "target_language_code": language_code,
        "speaker": speaker,
        "model": TTS_MODEL,
    }

    try:
        response = httpx.post(
            f"{SARVAM_BASE_URL}/text-to-speech",
            headers={
                "api-subscription-key": api_key,
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=30.0,
        )
    except httpx.TimeoutException as exc:
        raise SarvamServiceError("Sarvam Bulbul TTS request timed out.", status_code=504) from exc
    except httpx.RequestError as exc:
        raise SarvamServiceError(f"Could not reach Sarvam TTS API: {exc}", status_code=502) from exc

    _handle_http_error(response, "Sarvam Bulbul TTS")

    try:
        body = response.json()
        audios = body.get("audios") or []
        audio_b64 = audios[0]
        request_id = body.get("request_id")
    except (ValueError, IndexError, TypeError) as exc:
        raise SarvamServiceError("Unexpected response from Sarvam Bulbul TTS.", status_code=502) from exc

    return audio_b64, request_id
