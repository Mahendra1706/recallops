import { useCallback, useEffect, useState } from "react";
import {
  api,
  formatDate,
  playBase64Wav,
  type Commitment,
  type CommitmentDetail,
  type ConversationExtractionResponse,
  type DashboardSummary,
  type ExtractedCommitment,
  type HealthStatus,
  type SampleConversation,
} from "./api";
import { StatusBadge } from "./components/StatusBadge";

type View = "overview" | "capture" | "review" | "commitments" | "detail";

interface EditableCandidate extends ExtractedCommitment {
  localId: string;
}

export default function App() {
  const [view, setView] = useState<View>("overview");
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [samples, setSamples] = useState<SampleConversation[]>([]);
  const [commitments, setCommitments] = useState<Commitment[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<CommitmentDetail | null>(null);

  // Capture state
  const [captureMode, setCaptureMode] = useState<"text" | "audio">("text");
  const [transcript, setTranscript] = useState("");
  const [referenceDate, setReferenceDate] = useState("");
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [sttMode, setSttMode] = useState("codemix");
  const [sttLang, setSttLang] = useState("auto");

  // Review state
  const [extractionResp, setExtractionResp] = useState<ConversationExtractionResponse | null>(null);
  const [candidates, setCandidates] = useState<EditableCandidate[]>([]);

  // Filter state
  const [searchQ, setSearchQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");

  // Detail action state
  const [eventType, setEventType] = useState<"note" | "evidence_recorded" | "reported_completed">("reported_completed");
  const [eventNotes, setEventNotes] = useState("");
  const [eventEvidence, setEventEvidence] = useState("");
  const [verifyOutcome, setVerifyOutcome] = useState<"verified_completed" | "partially_fulfilled" | "disputed" | "missed">("verified_completed");
  const [verifyEvidence, setVerifyEvidence] = useState("");
  const [verifyNotes, setVerifyNotes] = useState("");
  const [editDeadlineIso, setEditDeadlineIso] = useState("");
  const [editOwner, setEditOwner] = useState("");

  // Shared UI feedback
  const [busy, setBusy] = useState(false);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const flash = (msg: string) => {
    setNotice(msg);
    setError(null);
  };

  const loadOverview = useCallback(async () => {
    try {
      const [h, d, s] = await Promise.all([api.health(), api.dashboard(), api.samples()]);
      setHealth(h);
      setDashboard(d);
      setSamples(s.samples);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load dashboard.");
    }
  }, []);

  const loadCommitments = useCallback(async () => {
    try {
      const rows = await api.listCommitments({
        q: searchQ,
        status: statusFilter,
        source_type: sourceFilter,
      });
      setCommitments(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load commitments.");
    }
  }, [searchQ, statusFilter, sourceFilter]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (view === "commitments") {
      void loadCommitments();
    }
  }, [view, loadCommitments]);

  const openDetail = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const detail = await api.getCommitment(id);
      setSelectedDetail(detail);
      setEditDeadlineIso(detail.deadline ? detail.deadline.slice(0, 16) : "");
      setEditOwner(detail.responsible_party ?? "");
      setVerifyEvidence("");
      setVerifyNotes("");
      setEventNotes("");
      setEventEvidence("");
      setView("detail");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load commitment.");
    } finally {
      setBusy(false);
    }
  };

  const handleExtract = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const refIso = referenceDate ? new Date(referenceDate).toISOString() : undefined;
      let resp: ConversationExtractionResponse;
      if (captureMode === "audio") {
        if (!audioFile) throw new Error("Please choose an audio file (<=30s WAV/MP3/M4A/OGG).");
        resp = await api.extractAudio(audioFile, sttMode, sttLang, refIso);
      } else {
        if (!transcript.trim()) throw new Error("Please paste a conversation transcript first.");
        resp = await api.extractText(transcript, refIso);
      }
      setExtractionResp(resp);
      setCandidates(
        resp.extraction.commitments.map((c, idx) => ({
          ...c,
          localId: `${Date.now()}-${idx}`,
        }))
      );
      setView("review");
      if (resp.extraction.commitments.length === 0) {
        flash("No explicit commitments detected. Nothing was saved.");
      } else {
        flash(
          `Extracted ${resp.extraction.commitments.length} candidate commitment(s) with ${resp.sarvam_model}. Review and confirm before saving.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Extraction failed.");
    } finally {
      setBusy(false);
    }
  };

  const updateCandidate = (localId: string, patch: Partial<EditableCandidate>) => {
    setCandidates((prev) => prev.map((c) => (c.localId === localId ? { ...c, ...patch } : c)));
  };

  const removeCandidate = (localId: string) => {
    setCandidates((prev) => prev.filter((c) => c.localId !== localId));
  };

  const addBlankCandidate = () => {
    setCandidates((prev) => [
      ...prev,
      {
        localId: `${Date.now()}-new`,
        description: "",
        responsible_party: null,
        beneficiary: null,
        deadline_text: null,
        deadline_iso: null,
        expected_evidence: null,
        dependencies: [],
        confidence: 1.0,
        explicitness: "explicit",
        missing_information: [],
      },
    ]);
  };

  const handleConfirmSave = async () => {
    const valid = candidates.filter((c) => c.description.trim().length > 0);
    if (valid.length === 0) {
      setError("Add at least one commitment with a description before saving.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await api.saveBatch(
        valid.map((c) => ({
          description: c.description.trim(),
          responsible_party: c.responsible_party?.trim() || null,
          beneficiary: c.beneficiary?.trim() || null,
          deadline_iso: c.deadline_iso?.trim() || null,
          deadline_text: c.deadline_text?.trim() || null,
          confidence: c.confidence,
          explicitness: c.explicitness,
          source_type: extractionResp?.source_type ?? "text",
          source_transcript: extractionResp?.source_transcript ?? null,
          source_summary: extractionResp?.extraction.source_summary ?? null,
          expected_evidence: c.expected_evidence?.trim() || null,
          dependencies: c.dependencies,
          missing_information: c.missing_information,
        }))
      );
      setExtractionResp(null);
      setCandidates([]);
      setTranscript("");
      setAudioFile(null);
      await Promise.all([loadOverview(), loadCommitments()]);
      flash(`Saved ${saved.length} confirmed commitment(s) to SQLite.`);
      setView("commitments");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save commitments.");
    } finally {
      setBusy(false);
    }
  };

  const handleSeedDemo = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.seedDemo();
      await Promise.all([loadOverview(), loadCommitments()]);
      flash(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load demo data.");
    } finally {
      setBusy(false);
    }
  };

  const handleClearDemo = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.clearDemo();
      await Promise.all([loadOverview(), loadCommitments()]);
      flash(`Removed ${res.deleted} demo commitment(s).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear demo data.");
    } finally {
      setBusy(false);
    }
  };

  const handleSpeak = async (text: string) => {
    setTtsBusy(true);
    setError(null);
    try {
      const res = await api.speak(text);
      playBase64Wav(res.audio_base64, res.mime_type);
      flash(`Playing voice audio via Sarvam ${res.model}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Voice synthesis failed.");
    } finally {
      setTtsBusy(false);
    }
  };

  const handleRecordEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDetail || !eventNotes.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.addEvent(selectedDetail.id, {
        event_type: eventType,
        notes: eventNotes,
        evidence: eventEvidence || undefined,
      });
      setEventNotes("");
      setEventEvidence("");
      const updated = await api.getCommitment(selectedDetail.id);
      setSelectedDetail(updated);
      void loadOverview();
      flash("Event recorded in immutable history. Completion claims remain unverified until explicitly verified.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record event.");
    } finally {
      setBusy(false);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDetail) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.verify(selectedDetail.id, {
        outcome: verifyOutcome,
        evidence: verifyEvidence || undefined,
        notes: verifyNotes || undefined,
      });
      setSelectedDetail(updated);
      setVerifyEvidence("");
      setVerifyNotes("");
      void loadOverview();
      flash(`Verification recorded: ${verifyOutcome.replace("_", " ")}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDetails = async () => {
    if (!selectedDetail) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updateCommitment(selectedDetail.id, {
        responsible_party: editOwner,
        deadline_iso: editDeadlineIso ? new Date(editDeadlineIso).toISOString() : undefined,
        clear_deadline: !editDeadlineIso && Boolean(selectedDetail.deadline),
      });
      setSelectedDetail(updated);
      void loadOverview();
      flash("Commitment owner/deadline updated and logged.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed.");
    } finally {
      setBusy(false);
    }
  };

  const navItems: Array<{ id: View; label: string; show?: boolean }> = [
    { id: "overview", label: "Overview" },
    { id: "capture", label: "Capture" },
    { id: "review", label: `Review${candidates.length ? ` (${candidates.length})` : ""}`, show: Boolean(extractionResp) || candidates.length > 0 },
    { id: "commitments", label: "Commitments" },
  ];

  const briefingText = dashboard
    ? `RecallOps briefing. You have ${dashboard.open_count} open commitments, ${dashboard.overdue_count} overdue, ${dashboard.awaiting_verification_count} awaiting verification, and ${dashboard.verified_completed_count} verified complete.`
    : "";

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setView("overview")}
              className="text-left"
            >
              <span className="block text-base font-semibold tracking-tight text-slate-900">
                RecallOps
              </span>
              <span className="block text-[11px] text-slate-500">
                Never let a business commitment disappear.
              </span>
            </button>
          </div>

          <nav className="flex flex-wrap items-center gap-1" aria-label="Main navigation">
            {navItems
              .filter((n) => n.show !== false)
              .map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setError(null);
                    setView(item.id);
                  }}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition ${
                    view === item.id || (view === "detail" && item.id === "commitments")
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  {item.label}
                </button>
              ))}
          </nav>

          <div className="flex items-center gap-2">
            {health && (
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  health.sarvam_configured
                    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "border-amber-200 bg-amber-50 text-amber-800"
                }`}
                title={`Extraction: ${health.models.extraction} | STT: ${health.models.stt} | TTS: ${health.models.tts}`}
              >
                {health.sarvam_configured ? "Sarvam Live" : "Sarvam Key Missing"}
              </span>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        {error && (
          <div role="alert" className="mb-4 flex items-center justify-between rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} className="ml-4 text-xs font-semibold underline">
              Dismiss
            </button>
          </div>
        )}
        {notice && (
          <div className="mb-4 flex items-center justify-between rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} className="ml-4 text-xs font-semibold underline">
              Dismiss
            </button>
          </div>
        )}

        {/* OVERVIEW */}
        {view === "overview" && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-xl font-semibold text-slate-900">Commitment Overview</h1>
                <p className="text-sm text-slate-500">
                  Track promises from calls, voice notes, and messages — verified by evidence.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {dashboard && dashboard.total > 0 && health?.sarvam_configured && (
                  <button
                    type="button"
                    disabled={ttsBusy}
                    onClick={() => void handleSpeak(briefingText)}
                    className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {ttsBusy ? "Generating audio…" : "Listen (Bulbul)"}
                  </button>
                )}
                {!dashboard?.demo_data_present ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSeedDemo()}
                    className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Load Demo Data
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleClearDemo()}
                    className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                  >
                    Clear Demo Data
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setView("capture")}
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  + Capture Conversation
                </button>
              </div>
            </div>

            {dashboard?.demo_data_present && (
              <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                Synthetic <strong>DEMO DATA</strong> is currently loaded for presentation alongside any real captured commitments.
              </p>
            )}

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {[
                { label: "Open", value: dashboard?.open_count ?? 0, tone: "text-slate-900" },
                { label: "Overdue", value: dashboard?.overdue_count ?? 0, tone: "text-red-700" },
                { label: "Due Soon (48h)", value: dashboard?.due_soon_count ?? 0, tone: "text-slate-900" },
                { label: "Awaiting Verification", value: dashboard?.awaiting_verification_count ?? 0, tone: "text-amber-700" },
                { label: "Verified Done", value: dashboard?.verified_completed_count ?? 0, tone: "text-emerald-700" },
              ].map((stat) => (
                <div key={stat.label} className="rounded-lg border border-slate-200 bg-white p-4">
                  <p className="text-xs font-medium text-slate-500">{stat.label}</p>
                  <p className={`mt-1 text-2xl font-semibold ${stat.tone}`}>{stat.value}</p>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
              <section className="rounded-lg border border-slate-200 bg-white lg:col-span-2">
                <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                  <h2 className="text-sm font-semibold text-slate-900">Needs Attention</h2>
                  <button
                    type="button"
                    onClick={() => setView("commitments")}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900"
                  >
                    View all →
                  </button>
                </div>
                {!dashboard || dashboard.attention_items.length === 0 ? (
                  <div className="p-6 text-center text-sm text-slate-500">
                    {dashboard?.total === 0
                      ? "No commitments yet. Capture a conversation or load demo data to get started."
                      : "Nothing overdue, disputed, or due soon right now."}
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {dashboard.attention_items.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => void openDetail(item.id)}
                          className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-slate-900">
                              {item.description}
                            </p>
                            <p className="mt-0.5 text-xs text-slate-500">
                              {item.responsible_party ?? "Unassigned"} ·{" "}
                              {item.deadline ? formatDate(item.deadline) : item.deadline_text ? `"${item.deadline_text}" (unconfirmed)` : "No deadline"}
                            </p>
                            {item.warnings[0] && (
                              <p className="mt-1 text-xs text-amber-800">
                                ⚠ {item.warnings[0].message}
                              </p>
                            )}
                          </div>
                          <StatusBadge status={item.status} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="rounded-lg border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-4 py-3">
                  <h2 className="text-sm font-semibold text-slate-900">Recently Verified</h2>
                </div>
                {!dashboard || dashboard.recent_completed.length === 0 ? (
                  <p className="p-6 text-center text-sm text-slate-500">No verified completions yet.</p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {dashboard.recent_completed.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => void openDetail(item.id)}
                          className="block w-full px-4 py-3 text-left hover:bg-slate-50"
                        >
                          <p className="text-sm font-medium text-slate-900">{item.description}</p>
                          <p className="mt-0.5 text-xs text-slate-500">
                            {item.responsible_party ?? "Unassigned"} · Verified {formatDate(item.completed_at)}
                          </p>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        )}

        {/* CAPTURE */}
        {view === "capture" && (
          <div className="mx-auto max-w-3xl space-y-5">
            <div>
              <h1 className="text-xl font-semibold text-slate-900">Capture Conversation</h1>
              <p className="text-sm text-slate-500">
                Paste a call transcript / message or upload a voice note (≤30s). Sarvam AI extracts explicit commitments for your review before saving.
              </p>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setCaptureMode("text")}
                className={`rounded-md border px-3 py-1.5 text-sm font-medium ${
                  captureMode === "text"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                Text Transcript (Sarvam 105B)
              </button>
              <button
                type="button"
                onClick={() => setCaptureMode("audio")}
                className={`rounded-md border px-3 py-1.5 text-sm font-medium ${
                  captureMode === "audio"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                Voice Note / Audio (Saaras v4 + 105B)
              </button>
            </div>

            <form onSubmit={handleExtract} className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
              {captureMode === "text" ? (
                <>
                  <div>
                    <label htmlFor="transcript" className="block text-sm font-medium text-slate-700">
                      Conversation transcript (English, Hindi, or Hinglish)
                    </label>
                    <textarea
                      id="transcript"
                      rows={5}
                      value={transcript}
                      onChange={(e) => setTranscript(e.target.value)}
                      placeholder="e.g. We will deliver 500 units to your warehouse by Monday morning. I will also send the dispatch receipt tomorrow."
                      className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <p className="text-xs font-medium text-slate-500">Quick demo transcripts (synthetic):</p>
                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {samples.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setTranscript(s.transcript)}
                          className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs hover:border-slate-400"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-slate-800">{s.title}</span>
                            <span className="shrink-0 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] text-slate-700">
                              {s.tag}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-2 text-slate-500">{s.transcript}</p>
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="space-y-3">
                  <div>
                    <label htmlFor="audio-file" className="block text-sm font-medium text-slate-700">
                      Upload audio file (WAV, MP3, M4A, OGG, FLAC — max 30s for sync REST)
                    </label>
                    <input
                      id="audio-file"
                      type="file"
                      accept="audio/*"
                      onChange={(e) => setAudioFile(e.target.files?.[0] ?? null)}
                      className="mt-1.5 block w-full text-sm text-slate-600 file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-slate-50 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-slate-700"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="stt-mode" className="block text-xs font-medium text-slate-600">
                        Saaras mode
                      </label>
                      <select
                        id="stt-mode"
                        value={sttMode}
                        onChange={(e) => setSttMode(e.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                      >
                        <option value="codemix">codemix (Hinglish / code-mixed)</option>
                        <option value="transcribe">transcribe (original script)</option>
                        <option value="translate">translate (to English)</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="stt-lang" className="block text-xs font-medium text-slate-600">
                        Language hint
                      </label>
                      <select
                        id="stt-lang"
                        value={sttLang}
                        onChange={(e) => setSttLang(e.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                      >
                        <option value="auto">Auto-detect</option>
                        <option value="en-IN">English (India)</option>
                        <option value="hi-IN">Hindi</option>
                        <option value="ta-IN">Tamil</option>
                        <option value="te-IN">Telugu</option>
                        <option value="mr-IN">Marathi</option>
                        <option value="bn-IN">Bengali</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="ref-date" className="block text-xs font-medium text-slate-600">
                  Reference date/time (optional — leave blank to keep relative phrases like “Monday morning” unconfirmed)
                </label>
                <input
                  id="ref-date"
                  type="datetime-local"
                  value={referenceDate}
                  onChange={(e) => setReferenceDate(e.target.value)}
                  className="mt-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {busy
                    ? captureMode === "audio"
                      ? "Transcribing & extracting with Sarvam…"
                      : "Extracting with Sarvam 105B…"
                    : "Extract Commitments"}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* REVIEW */}
        {view === "review" && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h1 className="text-xl font-semibold text-slate-900">Review Extracted Commitments</h1>
                <p className="text-sm text-slate-500">
                  Edit details, clarify ambiguous dates, or remove false positives before saving.
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setView("capture")}
                  className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700"
                >
                  Back to Capture
                </button>
                <button
                  type="button"
                  onClick={addBlankCandidate}
                  className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700"
                >
                  + Add Manual Row
                </button>
                <button
                  type="button"
                  disabled={busy || candidates.length === 0}
                  onClick={() => void handleConfirmSave()}
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {busy ? "Saving…" : `Confirm & Save (${candidates.length})`}
                </button>
              </div>
            </div>

            {extractionResp && (
              <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    Source: <strong>{extractionResp.source_type}</strong>
                    {extractionResp.stt_model ? ` · STT: ${extractionResp.stt_model}` : ""}
                    {` · Extraction: ${extractionResp.sarvam_model}`}
                  </span>
                  {extractionResp.detected_language && (
                    <span>Language: {extractionResp.detected_language}</span>
                  )}
                </div>
                <p className="mt-2 whitespace-pre-wrap rounded bg-slate-50 p-3 text-slate-800">
                  {extractionResp.source_transcript}
                </p>
                {extractionResp.extraction.source_summary && (
                  <p className="mt-2 text-xs text-slate-600">
                    <strong>Summary:</strong> {extractionResp.extraction.source_summary}
                  </p>
                )}
                {extractionResp.extraction.clarification_questions.length > 0 && (
                  <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3">
                    <p className="text-xs font-semibold text-amber-900">Clarification questions</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-amber-800">
                      {extractionResp.extraction.clarification_questions.map((q, i) => (
                        <li key={i}>{q}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {candidates.length === 0 ? (
              <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                No candidate commitments to save. You can capture another conversation or add a manual row above.
              </div>
            ) : (
              <div className="space-y-4">
                {candidates.map((c, idx) => (
                  <div key={c.localId} className="rounded-lg border border-slate-200 bg-white p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-500">#{idx + 1}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${c.explicitness === "explicit" ? "bg-slate-100 text-slate-700" : "bg-amber-50 text-amber-800"}`}>
                          {c.explicitness}
                        </span>
                        <span className="text-xs text-slate-500">
                          Confidence: {Math.round(c.confidence * 100)}%
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeCandidate(c.localId)}
                        className="text-xs font-medium text-red-600 hover:underline"
                      >
                        Remove
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-slate-600">Description</label>
                        <input
                          type="text"
                          value={c.description}
                          onChange={(e) => updateCandidate(c.localId, { description: e.target.value })}
                          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600">Responsible party</label>
                        <input
                          type="text"
                          value={c.responsible_party ?? ""}
                          placeholder="Missing — clarify owner"
                          onChange={(e) => updateCandidate(c.localId, { responsible_party: e.target.value || null })}
                          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600">Beneficiary</label>
                        <input
                          type="text"
                          value={c.beneficiary ?? ""}
                          placeholder="Optional"
                          onChange={(e) => updateCandidate(c.localId, { beneficiary: e.target.value || null })}
                          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600">Original deadline phrase</label>
                        <input
                          type="text"
                          value={c.deadline_text ?? ""}
                          placeholder="e.g. Monday morning"
                          onChange={(e) => updateCandidate(c.localId, { deadline_text: e.target.value || null })}
                          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600">
                          Confirmed deadline (optional ISO date/time)
                        </label>
                        <input
                          type="datetime-local"
                          value={c.deadline_iso ? c.deadline_iso.slice(0, 16) : ""}
                          onChange={(e) =>
                            updateCandidate(c.localId, {
                              deadline_iso: e.target.value ? new Date(e.target.value).toISOString() : null,
                            })
                          }
                          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-slate-600">Expected evidence</label>
                        <input
                          type="text"
                          value={c.expected_evidence ?? ""}
                          placeholder="e.g. Signed GRN, dispatch receipt, NEFT UTR"
                          onChange={(e) => updateCandidate(c.localId, { expected_evidence: e.target.value || null })}
                          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                        />
                      </div>
                    </div>

                    {c.missing_information.length > 0 && (
                      <p className="mt-2 text-xs text-amber-800">
                        Missing / ambiguous: {c.missing_information.join(", ")}
                      </p>
                    )}
                    {c.dependencies.length > 0 && (
                      <p className="mt-1 text-xs text-slate-600">
                        Depends on: {c.dependencies.join(", ")}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* COMMITMENTS LIST */}
        {view === "commitments" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className="text-xl font-semibold text-slate-900">All Commitments</h1>
              <button
                type="button"
                onClick={() => setView("capture")}
                className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
              >
                + Capture
              </button>
            </div>

            <div className="flex flex-wrap gap-2 rounded-lg border border-slate-200 bg-white p-3">
              <input
                type="search"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Search description, owner, or transcript…"
                className="min-w-[200px] flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
              />
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
              >
                <option value="all">All statuses</option>
                <option value="overdue">Overdue</option>
                <option value="promised">Promised</option>
                <option value="reported_completed">Reported Done</option>
                <option value="verified_completed">Verified</option>
                <option value="disputed">Disputed</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <select
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
                className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
              >
                <option value="all">All sources</option>
                <option value="text">Text</option>
                <option value="audio">Audio</option>
                <option value="manual">Manual</option>
              </select>
            </div>

            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
              {commitments.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No commitments match your filters.
                </div>
              ) : (
                <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                  <thead className="bg-slate-50 text-xs font-medium uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Commitment</th>
                      <th className="px-4 py-3">Owner</th>
                      <th className="px-4 py-3">Deadline</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Source</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {commitments.map((item) => (
                      <tr
                        key={item.id}
                        onClick={() => void openDetail(item.id)}
                        className="cursor-pointer hover:bg-slate-50"
                      >
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{item.description}</div>
                          {item.warnings.length > 0 && (
                            <div className="mt-0.5 text-xs text-amber-700">
                              {item.warnings.length} flag(s): {item.warnings[0].message}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {item.responsible_party ?? <span className="italic text-slate-400">Unassigned</span>}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {item.deadline ? (
                            <span>{formatDate(item.deadline)}</span>
                          ) : item.deadline_text ? (
                            <span className="text-amber-700">“{item.deadline_text}” (unconfirmed)</span>
                          ) : (
                            <span className="text-slate-400">None</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge status={item.status} />
                        </td>
                        <td className="px-4 py-3 text-xs uppercase text-slate-500">
                          {item.source_type}
                          {item.organization_id === "DEMO_DATA" ? " · DEMO" : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* DETAIL */}
        {view === "detail" && selectedDetail && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <button
                  type="button"
                  onClick={() => setView("commitments")}
                  className="mb-1 text-xs font-medium text-slate-500 hover:text-slate-900"
                >
                  ← Back to Commitments
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-xl font-semibold text-slate-900">{selectedDetail.description}</h1>
                  <StatusBadge status={selectedDetail.status} />
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  ID: {selectedDetail.id.slice(0, 8)} · Source: {selectedDetail.source_type}
                  {selectedDetail.organization_id === "DEMO_DATA" ? " · Synthetic DEMO DATA" : ""}
                </p>
              </div>
            </div>

            {selectedDetail.warnings.length > 0 && (
              <div className="space-y-2">
                {selectedDetail.warnings.map((w, idx) => (
                  <div
                    key={idx}
                    className={`rounded-md border px-3 py-2 text-xs ${
                      w.severity === "high"
                        ? "border-red-200 bg-red-50 text-red-800"
                        : w.severity === "warning"
                        ? "border-amber-200 bg-amber-50 text-amber-900"
                        : "border-slate-200 bg-slate-100 text-slate-700"
                    }`}
                  >
                    <strong>{w.message}</strong> — <span className="opacity-80">Evidence: {w.evidence}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <div className="space-y-5 lg:col-span-2">
                {/* Core metadata + inline owner/deadline confirmation */}
                <section className="rounded-lg border border-slate-200 bg-white p-4">
                  <h2 className="text-sm font-semibold text-slate-900">Commitment Details</h2>
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-500">Responsible party</label>
                      <input
                        type="text"
                        value={editOwner}
                        onChange={(e) => setEditOwner(e.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-500">
                        Confirmed deadline ({selectedDetail.deadline_text ? `phrase: "${selectedDetail.deadline_text}"` : "no phrase"})
                      </label>
                      <input
                        type="datetime-local"
                        value={editDeadlineIso}
                        onChange={(e) => setEditDeadlineIso(e.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <p className="text-xs font-medium text-slate-500">Beneficiary</p>
                      <p className="mt-1 text-sm text-slate-800">{selectedDetail.beneficiary ?? "Not specified"}</p>
                    </div>
                    <div>
                      <p className="text-xs font-medium text-slate-500">Expected evidence</p>
                      <p className="mt-1 text-sm text-slate-800">{selectedDetail.expected_evidence ?? "Not specified"}</p>
                    </div>
                  </div>
                  <div className="mt-3 flex justify-end">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveDetails()}
                      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                    >
                      Save Owner / Deadline
                    </button>
                  </div>
                </section>

                {/* Source transcript */}
                {selectedDetail.source_transcript && (
                  <section className="rounded-lg border border-slate-200 bg-white p-4">
                    <h2 className="text-sm font-semibold text-slate-900">Source Transcript</h2>
                    <p className="mt-2 whitespace-pre-wrap rounded bg-slate-50 p-3 text-sm text-slate-800">
                      {selectedDetail.source_transcript}
                    </p>
                  </section>
                )}

                {/* Dependencies */}
                {(selectedDetail.dependency_details.length > 0 || selectedDetail.dependent_items.length > 0) && (
                  <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                    <h2 className="text-sm font-semibold text-slate-900">Dependencies</h2>
                    {selectedDetail.dependency_details.length > 0 && (
                      <div>
                        <p className="text-xs font-medium text-slate-500">Depends on:</p>
                        <ul className="mt-1 space-y-1">
                          {selectedDetail.dependency_details.map((d) => (
                            <li key={d.id}>
                              <button
                                type="button"
                                onClick={() => void openDetail(d.id)}
                                className="flex w-full items-center justify-between rounded border border-slate-200 px-3 py-2 text-left text-xs hover:bg-slate-50"
                              >
                                <span className="font-medium text-slate-800">{d.description}</span>
                                <StatusBadge status={d.status} />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {selectedDetail.dependent_items.length > 0 && (
                      <div>
                        <p className="text-xs font-medium text-slate-500">Blocks:</p>
                        <ul className="mt-1 space-y-1">
                          {selectedDetail.dependent_items.map((d) => (
                            <li key={d.id}>
                              <button
                                type="button"
                                onClick={() => void openDetail(d.id)}
                                className="flex w-full items-center justify-between rounded border border-slate-200 px-3 py-2 text-left text-xs hover:bg-slate-50"
                              >
                                <span className="font-medium text-slate-800">{d.description}</span>
                                <StatusBadge status={d.status} />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </section>
                )}

                {/* Event history */}
                <section className="rounded-lg border border-slate-200 bg-white p-4">
                  <h2 className="text-sm font-semibold text-slate-900">Immutable Event History</h2>
                  <ol className="mt-3 space-y-3 border-l-2 border-slate-200 pl-4">
                    {selectedDetail.events.map((ev) => (
                      <li key={ev.id} className="text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900">{ev.event_type.replace("_", " ")}</span>
                          {ev.previous_status && ev.new_status && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                              {ev.previous_status} → {ev.new_status}
                            </span>
                          )}
                          <span className="text-slate-400">{formatDate(ev.created_at)}</span>
                        </div>
                        {ev.notes && <p className="mt-0.5 text-slate-700">{ev.notes}</p>}
                        {ev.evidence && (
                          <p className="mt-0.5 font-medium text-emerald-700">Evidence: {ev.evidence}</p>
                        )}
                      </li>
                    ))}
                  </ol>
                </section>
              </div>

              <div className="space-y-5">
                {/* Follow-up draft */}
                <section className="rounded-lg border border-slate-200 bg-white p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-slate-900">Follow-up Draft</h2>
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-600">
                      Draft Only
                    </span>
                  </div>
                  <p className="mt-2 text-xs font-medium text-slate-700">{selectedDetail.follow_up_draft.subject}</p>
                  <p className="mt-1.5 rounded bg-slate-50 p-2.5 text-xs text-slate-800">
                    {selectedDetail.follow_up_draft.message}
                  </p>
                  {selectedDetail.follow_up_draft.escalation_suggestion && (
                    <p className="mt-2 text-[11px] text-amber-800">
                      Escalation: {selectedDetail.follow_up_draft.escalation_suggestion}
                    </p>
                  )}
                  <p className="mt-2 text-[11px] text-slate-400">{selectedDetail.follow_up_draft.channel_note}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(selectedDetail.follow_up_draft.message);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1800);
                      }}
                      className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                    >
                      {copied ? "Copied!" : "Copy Draft"}
                    </button>
                    <button
                      type="button"
                      disabled={ttsBusy}
                      onClick={() => void handleSpeak(selectedDetail.follow_up_draft.message)}
                      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {ttsBusy ? "Speaking…" : "Speak (Bulbul)"}
                    </button>
                  </div>
                </section>

                {/* Record event / response */}
                <form onSubmit={handleRecordEvent} className="space-y-2.5 rounded-lg border border-slate-200 bg-white p-4">
                  <h2 className="text-sm font-semibold text-slate-900">Record Update / Response</h2>
                  <select
                    value={eventType}
                    onChange={(e) => setEventType(e.target.value as "note" | "evidence_recorded" | "reported_completed")}
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
                  >
                    <option value="reported_completed">Reported as completed (unverified)</option>
                    <option value="evidence_recorded">Log evidence</option>
                    <option value="note">Supplier response / note</option>
                  </select>
                  <textarea
                    rows={2}
                    required
                    value={eventNotes}
                    onChange={(e) => setEventNotes(e.target.value)}
                    placeholder="What did the party report?"
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    value={eventEvidence}
                    onChange={(e) => setEventEvidence(e.target.value)}
                    placeholder="Optional evidence ref (e.g. Challan #)"
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                  >
                    Log Event
                  </button>
                </form>

                {/* Explicit verification */}
                <form onSubmit={handleVerify} className="space-y-2.5 rounded-lg border border-emerald-200 bg-emerald-50/40 p-4">
                  <h2 className="text-sm font-semibold text-slate-900">Verify Outcome</h2>
                  <select
                    value={verifyOutcome}
                    onChange={(e) => setVerifyOutcome(e.target.value as "verified_completed" | "partially_fulfilled" | "disputed" | "missed")}
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="verified_completed">Verified Completed (evidence required)</option>
                    <option value="partially_fulfilled">Partially Fulfilled (flags dispute)</option>
                    <option value="disputed">Disputed</option>
                    <option value="missed">Missed</option>
                  </select>
                  <input
                    type="text"
                    value={verifyEvidence}
                    onChange={(e) => setVerifyEvidence(e.target.value)}
                    placeholder="Evidence ref (GRN #, UTR, photo, email ID)"
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <textarea
                    rows={2}
                    value={verifyNotes}
                    onChange={(e) => setVerifyNotes(e.target.value)}
                    placeholder="Verification notes (optional)"
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800"
                  >
                    Record Verification
                  </button>
                </form>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
