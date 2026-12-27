export type CommitmentStatus =
  | "promised"
  | "reported_completed"
  | "verified_completed"
  | "overdue"
  | "cancelled"
  | "disputed";

export type SourceType = "text" | "audio" | "document" | "manual";

export interface ExtractedCommitment {
  description: string;
  responsible_party: string | null;
  beneficiary: string | null;
  deadline_text: string | null;
  deadline_iso: string | null;
  expected_evidence: string | null;
  dependencies: string[];
  confidence: number;
  explicitness: "explicit" | "inferred";
  missing_information: string[];
}

export interface ExtractionResult {
  commitments: ExtractedCommitment[];
  clarification_questions: string[];
  source_summary: string;
}

export interface ConversationExtractionResponse {
  source_type: SourceType;
  source_transcript: string;
  detected_language: string | null;
  extraction: ExtractionResult;
  sarvam_model: string;
  stt_model: string | null;
  request_id: string | null;
  stt_request_id: string | null;
  warning: string | null;
}

export interface WarningItem {
  code: string;
  severity: "info" | "warning" | "high";
  message: string;
  evidence: string;
}

export interface CommitmentEvent {
  id: string;
  commitment_id: string;
  event_type: string;
  previous_status: string | null;
  new_status: string | null;
  notes: string | null;
  evidence: string | null;
  created_at: string;
}

export interface DependencyRef {
  id: string;
  description: string;
  responsible_party: string | null;
  status: CommitmentStatus;
}

export interface FollowUpDraft {
  is_draft: boolean;
  subject: string;
  message: string;
  channel_note: string;
  escalation_suggestion: string | null;
}

export interface Commitment {
  id: string;
  description: string;
  responsible_party: string | null;
  beneficiary: string | null;
  organization_id: string | null;
  deadline: string | null;
  deadline_text: string | null;
  status: CommitmentStatus;
  stored_status: string;
  confidence: number | null;
  explicitness: string;
  source_type: string;
  source_transcript: string | null;
  source_summary: string | null;
  expected_evidence: string | null;
  dependencies: string[];
  missing_information: string[];
  is_overdue: boolean;
  is_due_soon: boolean;
  needs_clarification: boolean;
  missing_fields: string[];
  unconfirmed_age_hours: number | null;
  warnings: WarningItem[];
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface CommitmentDetail extends Commitment {
  events: CommitmentEvent[];
  dependency_details: DependencyRef[];
  dependent_items: DependencyRef[];
  follow_up_draft: FollowUpDraft;
}

export interface DashboardSummary {
  total: number;
  open_count: number;
  due_soon_count: number;
  overdue_count: number;
  awaiting_verification_count: number;
  needs_clarification_count: number;
  verified_completed_count: number;
  disputed_count: number;
  cancelled_count: number;
  recent_completed: Commitment[];
  attention_items: Commitment[];
  demo_data_present: boolean;
}

export interface SampleConversation {
  id: string;
  title: string;
  language: string;
  tag: string;
  transcript: string;
}

export interface HealthStatus {
  status: string;
  service: string;
  database: string;
  sarvam_configured: boolean;
  models: { extraction: string; stt: string; tts: string };
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = `Request failed (HTTP ${res.status})`;
    try {
      const body = (await res.json()) as { detail?: string };
      if (body.detail) message = body.detail;
    } catch {
      // ignore non-JSON error
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => request<HealthStatus>("/api/health"),
  samples: () => request<{ samples: SampleConversation[]; note: string }>("/api/samples"),
  dashboard: () => request<DashboardSummary>("/api/dashboard"),
  seedDemo: () => request<{ inserted: number; message: string }>("/api/demo/seed", { method: "POST" }),
  clearDemo: () => request<{ deleted: number }>("/api/demo/clear", { method: "DELETE" }),
  extractText: (transcript: string, referenceDate?: string, senderName?: string) =>
    request<ConversationExtractionResponse>("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transcript,
        source_type: "text",
        sender_name: senderName?.trim() || null,
        reference_date: referenceDate || null,
      }),
    }),
  extractAudio: (file: File, mode: string, languageCode: string, referenceDate?: string, senderName?: string) => {
    const form = new FormData();
    form.append("file", file);
    form.append("mode", mode);
    form.append("language_code", languageCode);
    if (senderName?.trim()) form.append("sender_name", senderName.trim());
    if (referenceDate) form.append("reference_date", referenceDate);
    return request<ConversationExtractionResponse>("/api/conversations/audio", {
      method: "POST",
      body: form,
    });
  },
  listCommitments: (params: { q?: string; status?: string; source_type?: string }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.status && params.status !== "all") qs.set("status", params.status);
    if (params.source_type && params.source_type !== "all") qs.set("source_type", params.source_type);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<Commitment[]>(`/api/commitments${suffix}`);
  },
  getCommitment: (id: string) => request<CommitmentDetail>(`/api/commitments/${id}`),
  saveBatch: (
    items: Array<{
      description: string;
      responsible_party: string | null;
      beneficiary: string | null;
      deadline_iso: string | null;
      deadline_text: string | null;
      confidence: number | null;
      explicitness: "explicit" | "inferred";
      source_type: SourceType;
      source_transcript: string | null;
      source_summary: string | null;
      expected_evidence: string | null;
      dependencies: string[];
      missing_information: string[];
    }>
  ) =>
    request<Commitment[]>("/api/commitments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    }),
  updateCommitment: (
    id: string,
    patch: {
      responsible_party?: string;
      deadline_iso?: string;
      clear_deadline?: boolean;
      expected_evidence?: string;
      status?: "promised" | "reported_completed" | "cancelled" | "disputed";
      note?: string;
    }
  ) =>
    request<CommitmentDetail>(`/api/commitments/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
  addEvent: (
    id: string,
    payload: {
      event_type: "note" | "evidence_recorded" | "reported_completed" | "follow_up_drafted";
      notes: string;
      evidence?: string;
    }
  ) =>
    request<CommitmentEvent>(`/api/commitments/${id}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  verify: (
    id: string,
    payload: {
      outcome: "verified_completed" | "partially_fulfilled" | "reported_completed" | "missed" | "disputed";
      evidence?: string;
      notes?: string;
    }
  ) =>
    request<CommitmentDetail>(`/api/commitments/${id}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  speak: (text: string, languageCode = "en-IN", speaker = "shubh") =>
    request<{ audio_base64: string; mime_type: string; model: string; request_id: string | null }>("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, language_code: languageCode, speaker }),
    }),
};

export function formatDate(iso: string | null): string {
  if (!iso) return "Not set";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatShortDate(iso: string | null): string {
  if (!iso) return "No date";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

export function todayLocalDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function quickDateOptions(): Array<{ label: string; value: string }> {
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const addDays = (n: number) => {
    const dt = new Date();
    dt.setDate(dt.getDate() + n);
    return fmt(dt);
  };
  const nextMonday = () => {
    const dt = new Date();
    const day = dt.getDay(); // 0=Sun..6=Sat
    const diff = day === 0 ? 1 : 8 - day;
    dt.setDate(dt.getDate() + diff);
    return fmt(dt);
  };
  return [
    { label: "Today", value: addDays(0) },
    { label: "Tomorrow", value: addDays(1) },
    { label: "+3 days", value: addDays(3) },
    { label: "Next Mon", value: nextMonday() },
  ];
}

export function toDateInputValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function playBase64Wav(base64: string, mime = "audio/wav"): HTMLAudioElement {
  const audio = new Audio(`data:${mime};base64,${base64}`);
  void audio.play();
  return audio;
}
