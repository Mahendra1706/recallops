import { useCallback, useEffect, useState } from "react";
import {
  api,
  formatDate,
  formatShortDate,
  playBase64Wav,
  quickDateOptions,
  todayLocalDate,
  toDateInputValue,
  type Commitment,
  type CommitmentDetail,
  type ConversationExtractionResponse,
  type DashboardSummary,
  type ExtractedCommitment,
  type HealthStatus,
  type SampleConversation,
} from "./api";
import { StatusBadge } from "./components/StatusBadge";
import {
  IconAlert,
  IconArrowLeft,
  IconBrand,
  IconCalendar,
  IconCheck,
  IconCheckSquare,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconHome,
  IconList,
  IconMessage,
  IconMic,
  IconPlusCircle,
  IconSearch,
  IconShieldCheck,
  IconSparkle,
  IconTrash,
  IconUser,
  IconVolume,
  IconX,
} from "./components/Icons";

type View = "overview" | "capture" | "review" | "commitments" | "detail";

interface EditableCandidate extends ExtractedCommitment {
  localId: string;
}

const SAMPLE_LABELS: Record<string, { label: string; hint: string }> = {
  "primary-two-promises": { label: "Delivery + Receipt", hint: "2 promises" },
  "hinglish-supplier": { label: "Hinglish Voice Note", hint: "Sharma Traders" },
  "no-promise-fyi": { label: "Casual Chat (FYI)", hint: "0 promises" },
  "ambiguous-owner-deadline": { label: "Unclear Owner/Date", hint: "Checks uncertainty" },
};

const STATUS_FILTERS: Array<{ id: string; label: string }> = [
  { id: "all", label: "All" },
  { id: "overdue", label: "Overdue" },
  { id: "needs_clarification", label: "Needs Details" },
  { id: "promised", label: "Pending" },
  { id: "reported_completed", label: "Waiting Proof" },
  { id: "verified_completed", label: "Verified" },
  { id: "disputed", label: "Disputed" },
];

function missingLabel(fields: string[]): string {
  if (fields.includes("owner") && fields.includes("due date")) return "Needs owner & date";
  if (fields.includes("due date")) return "Needs date";
  if (fields.includes("owner")) return "Needs owner";
  return "Needs details";
}

function ownerInitials(name: string | null): string {
  if (!name || !name.trim()) return "?";
  const words = name.replace(/\(demo\)/i, "").trim().split(/\s+/);
  return (words[0]?.[0] ?? "") + (words[1]?.[0] ?? "");
}

function dateDisplay(deadline: string | null, deadlineText: string | null): { text: string; unconfirmed: boolean } {
  if (deadline) return { text: formatShortDate(deadline), unconfirmed: false };
  if (deadlineText) return { text: deadlineText, unconfirmed: true };
  return { text: "No date", unconfirmed: true };
}

export default function App() {
  const [view, setView] = useState<View>("overview");
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [samples, setSamples] = useState<SampleConversation[]>([]);
  const [commitments, setCommitments] = useState<Commitment[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<CommitmentDetail | null>(null);

  // Capture state — default reference date is TODAY (local) so user gets real dates out of the box
  const [captureMode, setCaptureMode] = useState<"text" | "audio">("text");
  const [senderName, setSenderName] = useState("");
  const [transcript, setTranscript] = useState("");
  const [referenceDate, setReferenceDate] = useState<string>(() => todayLocalDate());
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [sttMode, setSttMode] = useState("codemix");
  const [sttLang, setSttLang] = useState("auto");

  // Review state — clean progressive disclosure (source/questions/extra fields collapsed by default)
  const [extractionResp, setExtractionResp] = useState<ConversationExtractionResponse | null>(null);
  const [candidates, setCandidates] = useState<EditableCandidate[]>([]);
  const [showSource, setShowSource] = useState(false);
  const [showQuestions, setShowQuestions] = useState(false);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});

  // Filter state
  const [searchQ, setSearchQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");

  // Detail state
  const [actionTab, setActionTab] = useState<"update" | "verify">("verify");
  const [eventType, setEventType] = useState<"note" | "evidence_recorded" | "reported_completed">("reported_completed");
  const [eventNotes, setEventNotes] = useState("");
  const [eventEvidence, setEventEvidence] = useState("");
  const [verifyOutcome, setVerifyOutcome] = useState<"verified_completed" | "partially_fulfilled" | "disputed" | "missed">("verified_completed");
  const [verifyEvidence, setVerifyEvidence] = useState("");
  const [verifyNotes, setVerifyNotes] = useState("");
  const [editDeadlineDate, setEditDeadlineDate] = useState("");
  const [editOwner, setEditOwner] = useState("");
  const [showDetailSource, setShowDetailSource] = useState(false);

  // Feedback
  const [busy, setBusy] = useState(false);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [detailsSaved, setDetailsSaved] = useState(false);
  const [verifyInlineErr, setVerifyInlineErr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const flash = (msg: string) => {
    setNotice(msg);
    setError(null);
    window.setTimeout(() => {
      setNotice((curr) => (curr === msg ? null : curr));
    }, 4500);
  };

  const loadOverview = useCallback(async () => {
    try {
      const [h, d, s] = await Promise.all([api.health(), api.dashboard(), api.samples()]);
      setHealth(h);
      setDashboard(d);
      setSamples(s.samples);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not connect to the backend.");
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
      setError(err instanceof Error ? err.message : "Could not load your promises.");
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
      setEditDeadlineDate(toDateInputValue(detail.deadline));
      setEditOwner(detail.responsible_party ?? "");
      setVerifyEvidence("");
      setVerifyNotes("");
      setVerifyInlineErr(null);
      setDetailsSaved(false);
      setEventNotes("");
      setEventEvidence("");
      setShowDetailSource(false);
      setActionTab(detail.status === "reported_completed" ? "verify" : "update");
      setView("detail");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open this promise.");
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
      // Send clean YYYY-MM-DD when set (defaults to today)
      const refValue = referenceDate.trim() || undefined;
      let resp: ConversationExtractionResponse;
      if (captureMode === "audio") {
        if (!audioFile) throw new Error("Please select an audio recording first (up to 30 seconds).");
        resp = await api.extractAudio(audioFile, sttMode, sttLang, refValue, senderName);
      } else {
        if (!transcript.trim()) throw new Error("Please paste a call note or WhatsApp message first.");
        resp = await api.extractText(transcript, refValue, senderName);
      }
      setExtractionResp(resp);
      setCandidates(
        resp.extraction.commitments.map((c, idx) => ({
          ...c,
          localId: `${Date.now()}-${idx}`,
        }))
      );
      setShowSource(false);
      setShowQuestions(false);
      setExpandedCards({});
      setView("review");
      if (resp.extraction.commitments.length === 0) {
        flash("No clear promises found in this message.");
      } else {
        flash(`Found ${resp.extraction.commitments.length} promise(s). Quick-check and tap Save.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read this message. Please try again.");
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

  const toggleCardExpand = (localId: string) => {
    setExpandedCards((prev) => ({ ...prev, [localId]: !prev[localId] }));
  };

  const addBlankCandidate = () => {
    const newId = `${Date.now()}-new`;
    setCandidates((prev) => [
      ...prev,
      {
        localId: newId,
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
    setExpandedCards((prev) => ({ ...prev, [newId]: true }));
  };

  const handleConfirmSave = async () => {
    const valid = candidates.filter((c) => c.description.trim().length > 0);
    if (valid.length === 0) {
      setError("Please add a short title for at least one promise before saving.");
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
      setSenderName("");
      setTranscript("");
      setAudioFile(null);
      setReferenceDate(todayLocalDate());
      await Promise.all([loadOverview(), loadCommitments()]);
      flash(`Saved ${saved.length} promise(s) to your register.`);
      setView("commitments");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save promises.");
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
      setError(err instanceof Error ? err.message : "Could not load sample data.");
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
      flash(`Cleared ${res.deleted} demo items.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear demo data.");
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
      flash("Playing voice summary…");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not play audio.");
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
      flash("Update saved. Remember to verify with proof when complete.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save update.");
    } finally {
      setBusy(false);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDetail) return;
    setVerifyInlineErr(null);
    if (verifyOutcome === "verified_completed" && !verifyEvidence.trim()) {
      const msg = "Please enter a proof reference (bill, receipt, or UTR #) to mark as Verified.";
      setVerifyInlineErr(msg);
      setError(msg);
      return;
    }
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
      setVerifyInlineErr(null);
      void loadOverview();
      flash(
        verifyOutcome === "verified_completed"
          ? "Marked as Verified Complete!"
          : `Saved outcome: ${verifyOutcome.replace("_", " ")}.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not save verification.";
      setVerifyInlineErr(msg);
      setError(msg);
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
        deadline_iso: editDeadlineDate || undefined,
        clear_deadline: !editDeadlineDate && Boolean(selectedDetail.deadline),
      });
      setSelectedDetail(updated);
      setDetailsSaved(true);
      window.setTimeout(() => setDetailsSaved(false), 2500);
      void loadOverview();
      flash("Saved owner & due date.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update details.");
    } finally {
      setBusy(false);
    }
  };

  const hasReview = Boolean(extractionResp) || candidates.length > 0;
  const briefingText = dashboard
    ? `Namaste. You have ${dashboard.open_count} open promises. ${dashboard.overdue_count} overdue, ${dashboard.awaiting_verification_count} waiting for proof, and ${dashboard.verified_completed_count} verified done.`
    : "";

  const go = (next: View) => {
    setError(null);
    setView(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const primaryNav: Array<{ id: View; label: string; shortLabel: string; icon: React.ReactNode; badge?: number }> = [
    { id: "overview", label: "Home", shortLabel: "Home", icon: <IconHome className="h-[18px] w-[18px]" /> },
    { id: "capture", label: "Add Note", shortLabel: "Add", icon: <IconPlusCircle className="h-[18px] w-[18px]" /> },
    ...(hasReview
      ? [
          {
            id: "review" as View,
            label: "Review",
            shortLabel: "Review",
            icon: <IconCheckSquare className="h-[18px] w-[18px]" />,
            badge: candidates.length,
          },
        ]
      : []),
    { id: "commitments", label: "Promises", shortLabel: "List", icon: <IconList className="h-[18px] w-[18px]" /> },
  ];

  const isActive = (id: View) => view === id || (view === "detail" && id === "commitments");

  return (
    <div className="min-h-screen bg-[#F6F7F9] pb-24 text-slate-900 md:pb-12">
      {/* Top Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <button type="button" onClick={() => go("overview")} className="flex items-center gap-2.5 text-left">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-700 text-white shadow-sm">
              <IconBrand className="h-5 w-5" />
            </span>
            <span className="leading-tight">
              <span className="block text-[15px] font-bold tracking-tight text-slate-900">RecallOps</span>
              <span className="hidden text-[11px] font-medium text-slate-500 sm:block">Business Promise Register</span>
            </span>
          </button>

          {/* Desktop nav pills */}
          <nav className="hidden items-center gap-1 rounded-xl bg-slate-100/90 p-1 md:flex" aria-label="Main navigation">
            {primaryNav.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => go(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-medium transition ${
                  isActive(item.id)
                    ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/70"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {item.label}
                {typeof item.badge === "number" && (
                  <span className="rounded-full bg-teal-700 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
                    {item.badge}
                  </span>
                )}
              </button>
            ))}
          </nav>

          {/* Keep header right clean — empty spacer balances brand on desktop */}
          <div className="hidden w-9 md:block" aria-hidden="true" />
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-5xl px-4 py-5 sm:px-6 sm:py-7">

        {/* ==================== HOME / OVERVIEW ==================== */}
        {view === "overview" && (
          <div className="space-y-5">
            {/* Hero Action Banner */}
            <section className="rounded-3xl bg-gradient-to-br from-slate-900 via-slate-800 to-teal-900 p-5 text-white shadow-sm sm:p-7">
              <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
                <div className="max-w-lg">
                  <p className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-[11px] font-medium text-teal-100 ring-1 ring-white/15">
                    <IconSparkle className="h-3.5 w-3.5" />
                    English · Hindi · Hinglish
                  </p>
                  <h1 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">
                    Never forget a promise.
                  </h1>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-300">
                    Paste a WhatsApp message or upload a voice note. RecallOps tracks deadlines, reminds you to follow up, and checks proof before closing.
                  </p>
                </div>
                <div className="flex flex-col gap-2 sm:shrink-0">
                  <button
                    type="button"
                    onClick={() => go("capture")}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-white px-5 py-3 text-sm font-semibold text-slate-900 shadow-sm transition hover:bg-teal-50"
                  >
                    <IconPlusCircle className="h-4 w-4 text-teal-700" />
                    Add Call or Voice Note
                  </button>
                  <div className="flex items-center justify-center gap-3 text-xs text-slate-300">
                    {dashboard && dashboard.total > 0 && health?.sarvam_configured && (
                      <button
                        type="button"
                        disabled={ttsBusy}
                        onClick={() => void handleSpeak(briefingText)}
                        className="inline-flex items-center gap-1 font-medium text-teal-200 hover:text-white disabled:opacity-50"
                      >
                        <IconVolume className="h-3.5 w-3.5" />
                        {ttsBusy ? "Loading…" : "Listen summary"}
                      </button>
                    )}
                    {!dashboard?.demo_data_present ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSeedDemo()}
                        className="underline decoration-slate-400 underline-offset-2 hover:text-white disabled:opacity-50"
                      >
                        Try sample data
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleClearDemo()}
                        className="text-amber-300 underline underline-offset-2 hover:text-amber-200 disabled:opacity-50"
                      >
                        Clear sample data
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {dashboard?.demo_data_present && (
              <div className="flex items-center justify-between gap-2 rounded-2xl border border-amber-200/80 bg-amber-50/80 px-4 py-2.5 text-xs text-amber-900">
                <span>Showing <strong>sample data</strong> alongside your real entries for easy testing.</span>
                <button type="button" onClick={() => void handleClearDemo()} className="shrink-0 font-semibold underline">
                  Remove
                </button>
              </div>
            )}

            {/* 4 Clean Summary Tiles */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <button
                type="button"
                onClick={() => {
                  setStatusFilter("overdue");
                  go("commitments");
                }}
                className="rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-rose-200 hover:shadow-sm"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-500">Overdue</span>
                  <span className="h-2.5 w-2.5 rounded-full bg-rose-500" />
                </div>
                <p className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
                  {dashboard?.overdue_count ?? 0}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">Need follow-up</p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setStatusFilter("promised");
                  go("commitments");
                }}
                className="rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-teal-200 hover:shadow-sm"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-500">Due Soon</span>
                  <span className="h-2.5 w-2.5 rounded-full bg-teal-600" />
                </div>
                <p className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
                  {dashboard?.due_soon_count ?? 0}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">Next 48 hours</p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setStatusFilter("reported_completed");
                  go("commitments");
                }}
                className="rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-amber-200 hover:shadow-sm"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-500">Waiting Proof</span>
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
                </div>
                <p className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
                  {dashboard?.awaiting_verification_count ?? 0}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">Check bill / receipt #</p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setStatusFilter("verified_completed");
                  go("commitments");
                }}
                className="rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-emerald-200 hover:shadow-sm"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-500">Verified Done</span>
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
                </div>
                <p className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
                  {dashboard?.verified_completed_count ?? 0}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">Closed with proof</p>
              </button>
            </div>

            {/* Unconfirmed promise guard banner — never let undated/unowned items hide */}
            {dashboard && dashboard.needs_clarification_count > 0 && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter("needs_clarification");
                  go("commitments");
                }}
                className="flex w-full items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-left text-xs text-amber-900 transition hover:bg-amber-100/70"
              >
                <span className="flex items-center gap-2">
                  <IconAlert className="h-4 w-4 shrink-0 text-amber-600" />
                  <span>
                    <strong>
                      {dashboard.needs_clarification_count}{" "}
                      {dashboard.needs_clarification_count === 1 ? "promise is" : "promises are"} missing a date or owner.
                    </strong>{" "}
                    Confirm so they don't slip.
                  </span>
                </span>
                <span className="shrink-0 font-semibold text-amber-900 underline underline-offset-2">
                  Review
                </span>
              </button>
            )}

            {/* Needs Attention List */}
            <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3.5 sm:px-5">
                <h2 className="text-sm font-semibold text-slate-900">Needs Your Attention</h2>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("all");
                    go("commitments");
                  }}
                  className="inline-flex items-center gap-0.5 text-xs font-semibold text-teal-700 hover:text-teal-900"
                >
                  See all
                  <IconChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
              {!dashboard || dashboard.attention_items.length === 0 ? (
                <div className="px-5 py-10 text-center">
                  <p className="text-sm font-medium text-slate-700">
                    {dashboard?.total === 0 ? "Your register is empty" : "All caught up!"}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {dashboard?.total === 0
                      ? "Tap 'Add Call or Voice Note' above to extract your first promise."
                      : "No overdue or waiting-proof items right now."}
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {dashboard.attention_items.map((item) => {
                    const dl = dateDisplay(item.deadline, item.deadline_text);
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => void openDetail(item.id)}
                          className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-slate-50/80 sm:px-5"
                        >
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold uppercase text-slate-600">
                            {ownerInitials(item.responsible_party)}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-slate-900">{item.description}</p>
                            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500">
                              <span className="truncate">{item.responsible_party?.replace(/\(demo\)/i, "").trim() || "Owner needed"}</span>
                              <span>·</span>
                              <span className={item.is_overdue ? "font-medium text-rose-600" : dl.unconfirmed ? "text-amber-700" : ""}>
                                {dl.text}
                              </span>
                              {item.needs_clarification && (
                                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                                  {missingLabel(item.missing_fields)}
                                </span>
                              )}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <StatusBadge status={item.status} />
                            <IconChevronRight className="hidden h-4 w-4 text-slate-300 sm:block" />
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        )}

        {/* ==================== ADD NOTE / CAPTURE ==================== */}
        {view === "capture" && (
          <div className="mx-auto max-w-2xl space-y-5">
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">Add a Call or Message</h1>
              <p className="mt-1 text-sm text-slate-500">
                Works with English, Hindi, or Hinglish. You will check everything before saving.
              </p>
            </div>

            {/* Clean segmented switcher */}
            <div className="grid grid-cols-2 gap-1 rounded-2xl bg-slate-200/70 p-1">
              <button
                type="button"
                onClick={() => setCaptureMode("text")}
                className={`inline-flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold transition ${
                  captureMode === "text" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <IconMessage className="h-4 w-4" />
                Paste Text
              </button>
              <button
                type="button"
                onClick={() => setCaptureMode("audio")}
                className={`inline-flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold transition ${
                  captureMode === "audio" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <IconMic className="h-4 w-4" />
                Voice Note
              </button>
            </div>

            <form
              onSubmit={handleExtract}
              className="space-y-5 rounded-3xl border border-slate-200/80 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:p-6"
            >
              {/* Separate Sender field BEFORE pasting text or uploading voice note */}
              <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4">
                <label htmlFor="sender-name" className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white text-teal-700 ring-1 ring-slate-200/80">
                    <IconUser className="h-4 w-4" />
                  </span>
                  Who sent this note or voice note?
                </label>
                <input
                  id="sender-name"
                  type="text"
                  value={senderName}
                  onChange={(e) => setSenderName(e.target.value)}
                  placeholder="e.g. Sharma Traders, Rajesh (Supplier), Accounts Team"
                  className="mt-2.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15"
                />
                <p className="mt-1.5 text-[11px] text-slate-500">
                  Optional, but helps automatically assign promises made by “I” or “we”.
                </p>
              </div>

              {captureMode === "text" ? (
                <>
                  <div>
                    <label htmlFor="transcript" className="block text-sm font-semibold text-slate-800">
                      What did they say?
                    </label>
                    <textarea
                      id="transcript"
                      rows={4}
                      value={transcript}
                      onChange={(e) => setTranscript(e.target.value)}
                      placeholder="Example: Monday subah 500 units godown pahunch jayenge. Dispatch receipt kal bhej dunga."
                      className="mt-2 w-full rounded-2xl border border-slate-200 bg-slate-50/60 px-4 py-3 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/15"
                    />
                  </div>

                  {/* Clean horizontal sample chips */}
                  <div>
                    <p className="text-xs font-medium text-slate-500">Or try a quick example:</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {samples.map((s) => {
                        const meta = SAMPLE_LABELS[s.id] ?? { label: s.title, hint: s.tag };
                        return (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => setTranscript(s.transcript)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-teal-400 hover:bg-teal-50/50 hover:text-teal-900"
                          >
                            <span>{meta.label}</span>
                            <span className="text-[10px] text-slate-400">· {meta.hint}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : (
                <div className="space-y-4">
                  <label
                    htmlFor="audio-file"
                    className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-8 text-center transition ${
                      audioFile
                        ? "border-teal-400 bg-teal-50/40"
                        : "border-slate-300 bg-slate-50/60 hover:border-teal-400 hover:bg-teal-50/20"
                    }`}
                  >
                    <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-teal-700 shadow-sm ring-1 ring-slate-200">
                      <IconMic className="h-5 w-5" />
                    </span>
                    <span className="mt-3 text-sm font-semibold text-slate-800">
                      {audioFile ? audioFile.name : "Tap to choose voice note"}
                    </span>
                    <span className="mt-1 text-xs text-slate-500">
                      {audioFile
                        ? `${Math.max(1, Math.round(audioFile.size / 1024))} KB · Tap to change`
                        : "WhatsApp audio, MP3, WAV, M4A · up to 30 seconds"}
                    </span>
                    <input
                      id="audio-file"
                      type="file"
                      accept="audio/*"
                      onChange={(e) => setAudioFile(e.target.files?.[0] ?? null)}
                      className="sr-only"
                    />
                  </label>
                  {audioFile && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setAudioFile(null)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 hover:underline"
                      >
                        <IconX className="h-3.5 w-3.5" />
                        Remove audio
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="stt-lang" className="block text-xs font-medium text-slate-600">
                        Language
                      </label>
                      <select
                        id="stt-lang"
                        value={sttLang}
                        onChange={(e) => setSttLang(e.target.value)}
                        className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:border-teal-600 focus:outline-none"
                      >
                        <option value="auto">Auto detect</option>
                        <option value="hi-IN">Hindi</option>
                        <option value="en-IN">English (India)</option>
                        <option value="mr-IN">Marathi</option>
                        <option value="ta-IN">Tamil</option>
                        <option value="te-IN">Telugu</option>
                        <option value="bn-IN">Bengali</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="stt-mode" className="block text-xs font-medium text-slate-600">
                        Style
                      </label>
                      <select
                        id="stt-mode"
                        value={sttMode}
                        onChange={(e) => setSttMode(e.target.value)}
                        className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:border-teal-600 focus:outline-none"
                      >
                        <option value="codemix">Hinglish (Mixed)</option>
                        <option value="transcribe">Original script</option>
                        <option value="translate">Translate to English</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {/* Message Date — defaults to TODAY, editable in one tap */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-slate-50/70 px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white text-slate-600 ring-1 ring-slate-200/80">
                    <IconCalendar className="h-4 w-4" />
                  </span>
                  <div>
                    <label htmlFor="ref-date" className="block text-xs font-semibold text-slate-800">
                      Message date
                    </label>
                    <p className="text-[11px] text-slate-500">
                      Helps calculate “tomorrow” or “Monday”
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    id="ref-date"
                    type="date"
                    value={referenceDate}
                    onChange={(e) => setReferenceDate(e.target.value)}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 focus:border-teal-600 focus:outline-none"
                  />
                  {referenceDate ? (
                    <button
                      type="button"
                      onClick={() => setReferenceDate("")}
                      className="text-xs font-medium text-slate-500 hover:text-slate-800"
                      title="Leave blank if you want relative dates kept unconfirmed"
                    >
                      Clear
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setReferenceDate(todayLocalDate())}
                      className="text-xs font-semibold text-teal-700 hover:underline"
                    >
                      Today
                    </button>
                  )}
                </div>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="flex w-full items-center justify-center gap-2 rounded-2xl bg-teal-700 px-5 py-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-800 disabled:opacity-60"
              >
                {busy ? (
                  <>
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                    {captureMode === "audio" ? "Listening & reading…" : "Finding promises…"}
                  </>
                ) : (
                  <>
                    <IconSparkle className="h-4 w-4" />
                    Find Promises
                  </>
                )}
              </button>
            </form>
          </div>
        )}

        {/* ==================== REVIEW (Clean & Mobile-First!) ==================== */}
        {view === "review" && (
          <div className="mx-auto max-w-2xl space-y-4 pb-20">
            {/* Compact Header */}
            <div className="flex items-start justify-between gap-3">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-slate-900">
                  {candidates.length === 0
                    ? "No Promises Found"
                    : `${candidates.length} ${candidates.length === 1 ? "Promise" : "Promises"} Found`}
                </h1>
                <p className="mt-0.5 text-xs text-slate-500">
                  Check the names and dates below, then tap Save.
                </p>
              </div>
              <button
                type="button"
                onClick={addBlankCandidate}
                className="shrink-0 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-300"
              >
                + Add row
              </button>
            </div>

            {/* Collapsible Context Pills (collapsed by default so mobile stays ultra clean!) */}
            {extractionResp && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSource((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                      showSource
                        ? "border-slate-800 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <IconMessage className="h-3.5 w-3.5" />
                    Original message
                    <IconChevronDown className={`h-3.5 w-3.5 transition ${showSource ? "rotate-180" : ""}`} />
                  </button>

                  {extractionResp.extraction.clarification_questions.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowQuestions((v) => !v)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                        showQuestions
                          ? "border-amber-600 bg-amber-600 text-white"
                          : "border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100"
                      }`}
                    >
                      <IconAlert className="h-3.5 w-3.5" />
                      {extractionResp.extraction.clarification_questions.length} to check
                      <IconChevronDown className={`h-3.5 w-3.5 transition ${showQuestions ? "rotate-180" : ""}`} />
                    </button>
                  )}
                </div>

                {showSource && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-xs leading-relaxed text-slate-700">
                    <p className="whitespace-pre-wrap">{extractionResp.source_transcript}</p>
                    {extractionResp.detected_language && (
                      <p className="mt-2 text-[11px] text-slate-400">
                        Detected language: {extractionResp.detected_language}
                      </p>
                    )}
                  </div>
                )}

                {showQuestions && (
                  <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
                    <ul className="list-disc space-y-1 pl-4">
                      {extractionResp.extraction.clarification_questions.map((q, i) => (
                        <li key={i}>{q}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* Clean Scannable Promise Cards */}
            {candidates.length === 0 ? (
              <div className="rounded-3xl border border-slate-200/80 bg-white p-8 text-center">
                <p className="text-sm font-medium text-slate-700">Nothing to save from this message.</p>
                <p className="mt-1 text-xs text-slate-500">Try another message or add a promise manually.</p>
                <button
                  type="button"
                  onClick={() => go("capture")}
                  className="mt-4 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white"
                >
                  Add another message
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                {candidates.map((c, idx) => {
                  const isOpen = Boolean(expandedCards[c.localId]);
                  const needsCheck = !c.responsible_party || (!c.deadline_iso && c.deadline_text) || c.confidence < 0.75;
                  return (
                    <div
                      key={c.localId}
                      className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
                    >
                      <div className="p-4">
                        {/* Title row */}
                        <div className="flex items-start gap-2.5">
                          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal-50 text-xs font-bold text-teal-800">
                            {idx + 1}
                          </span>
                          <input
                            type="text"
                            value={c.description}
                            aria-label="Promise description"
                            placeholder="What was promised?"
                            onChange={(e) => updateCandidate(c.localId, { description: e.target.value })}
                            className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1 py-0.5 text-[15px] font-semibold text-slate-900 placeholder:text-slate-400 hover:border-slate-200 focus:border-teal-600 focus:bg-white focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => removeCandidate(c.localId)}
                            aria-label="Remove promise"
                            className="shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
                          >
                            <IconTrash className="h-4 w-4" />
                          </button>
                        </div>

                        {/* Only the 2 essential fields visible up front: WHO + WHEN */}
                        <div className="mt-3 grid grid-cols-1 gap-2.5 pl-8 sm:grid-cols-2">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500">Who promised?</label>
                            <input
                              type="text"
                              value={c.responsible_party ?? ""}
                              placeholder="Add name / supplier"
                              onChange={(e) => updateCandidate(c.localId, { responsible_party: e.target.value || null })}
                              className={`mt-1 w-full rounded-xl border px-3 py-2 text-sm focus:border-teal-600 focus:outline-none ${
                                !c.responsible_party
                                  ? "border-amber-300 bg-amber-50/40 placeholder:text-amber-700/70"
                                  : "border-slate-200 bg-slate-50/50"
                              }`}
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500">
                              Target date{" "}
                              {c.deadline_text && (
                                <span className="font-normal text-slate-400">(“{c.deadline_text}”)</span>
                              )}
                            </label>
                            <input
                              type="date"
                              value={toDateInputValue(c.deadline_iso)}
                              onChange={(e) =>
                                updateCandidate(c.localId, {
                                  deadline_iso: e.target.value || null,
                                })
                              }
                              className={`mt-1 w-full rounded-xl border px-3 py-2 text-sm focus:border-teal-600 focus:outline-none ${
                                !c.deadline_iso
                                  ? "border-amber-300 bg-amber-50/40"
                                  : "border-slate-200 bg-slate-50/50"
                              }`}
                            />
                            {c.deadline_iso && c.deadline_text && (
                              <p className="mt-1 text-[10px] font-medium text-teal-700">
                                Target set from “{c.deadline_text}”
                              </p>
                            )}
                            {!c.deadline_iso && (
                              <p className="mt-1 text-[10px] font-medium text-amber-700">
                                Unclear — pick a date or leave for Needs Details
                              </p>
                            )}
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {quickDateOptions().map((opt) => (
                                <button
                                  key={opt.label}
                                  type="button"
                                  onClick={() => updateCandidate(c.localId, { deadline_iso: opt.value })}
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium transition ${
                                    toDateInputValue(c.deadline_iso) === opt.value
                                      ? "bg-teal-700 text-white"
                                      : "bg-slate-100 text-slate-600 hover:bg-teal-50 hover:text-teal-800"
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        {/* Subtle footer strip */}
                        <div className="mt-3 flex items-center justify-between pl-8 text-xs">
                          <span className={`inline-flex items-center gap-1.5 font-medium ${needsCheck ? "text-amber-700" : "text-emerald-700"}`}>
                            <span className={`h-1.5 w-1.5 rounded-full ${needsCheck ? "bg-amber-500" : "bg-emerald-500"}`} />
                            {needsCheck ? "Please check" : "Looks good"}
                            {c.explicitness === "inferred" ? " · Implied" : ""}
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleCardExpand(c.localId)}
                            className="inline-flex items-center gap-1 font-medium text-slate-500 hover:text-slate-900"
                          >
                            {isOpen ? "Less" : "More details"}
                            <IconChevronDown className={`h-3.5 w-3.5 transition ${isOpen ? "rotate-180" : ""}`} />
                          </button>
                        </div>
                      </div>

                      {/* Progressive disclosure extra fields */}
                      {isOpen && (
                        <div className="grid grid-cols-1 gap-3 border-t border-slate-100 bg-slate-50/70 px-4 py-3.5 pl-12 sm:grid-cols-2">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500">For whom / Location</label>
                            <input
                              type="text"
                              value={c.beneficiary ?? ""}
                              placeholder="Optional (e.g. Warehouse)"
                              onChange={(e) => updateCandidate(c.localId, { beneficiary: e.target.value || null })}
                              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm focus:border-teal-600 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500">Proof to collect</label>
                            <input
                              type="text"
                              value={c.expected_evidence ?? ""}
                              placeholder="e.g. Bill #, GRN #, UTR #"
                              onChange={(e) => updateCandidate(c.localId, { expected_evidence: e.target.value || null })}
                              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm focus:border-teal-600 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500">Original time phrase</label>
                            <input
                              type="text"
                              value={c.deadline_text ?? ""}
                              placeholder="e.g. Monday morning"
                              onChange={(e) => updateCandidate(c.localId, { deadline_text: e.target.value || null })}
                              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm focus:border-teal-600 focus:outline-none"
                            />
                          </div>
                          <div className="flex flex-col justify-end text-[11px] text-slate-500">
                            <span>AI certainty: <strong>{Math.round(c.confidence * 100)}%</strong></span>
                            {c.dependencies.length > 0 && (
                              <span className="mt-0.5 truncate">Linked to: {c.dependencies.join(", ")}</span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Sticky Bottom Save Bar (easy thumb tap on mobile!) */}
            {candidates.length > 0 && (
              <div className="fixed bottom-16 left-0 right-0 z-20 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur-md md:bottom-0">
                <div className="mx-auto max-w-2xl">
                  {candidates.some((c) => !c.deadline_iso || !c.responsible_party) && (
                    <p className="mb-2 text-center text-[11px] text-amber-800">
                      Missing date/owner will stay flagged under <strong>Needs Details</strong> — never guessed.
                    </p>
                  )}
                  <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => go("capture")}
                    className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmSave()}
                    className="flex-1 rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-800 disabled:opacity-50 sm:flex-none sm:px-7"
                  >
                    {busy ? "Saving…" : `Save ${candidates.length} ${candidates.length === 1 ? "Promise" : "Promises"}`}
                  </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================== PROMISES LIST ==================== */}
        {view === "commitments" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">All Promises</h1>
              <button
                type="button"
                onClick={() => go("capture")}
                className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-teal-800"
              >
                <IconPlusCircle className="h-4 w-4" />
                Add Note
              </button>
            </div>

            {/* Search + Horizontal Status Pills */}
            <div className="space-y-2.5">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <IconSearch className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    placeholder="Search promise or supplier name…"
                    className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <select
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  aria-label="Filter by source"
                  className="hidden rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 sm:block"
                >
                  <option value="all">All types</option>
                  <option value="text">Text</option>
                  <option value="audio">Voice</option>
                  <option value="manual">Manual</option>
                </select>
              </div>

              <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
                {STATUS_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setStatusFilter(f.id)}
                    className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                      statusFilter === f.id
                        ? "bg-slate-900 text-white"
                        : "bg-white text-slate-600 ring-1 ring-inset ring-slate-200 hover:text-slate-900"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {commitments.length === 0 ? (
              <div className="rounded-2xl border border-slate-200/80 bg-white p-10 text-center">
                <p className="text-sm font-medium text-slate-700">No matching promises</p>
                <p className="mt-1 text-xs text-slate-500">Try clearing filters or add a new call note.</p>
                {(searchQ || statusFilter !== "all" || sourceFilter !== "all") && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQ("");
                      setStatusFilter("all");
                      setSourceFilter("all");
                    }}
                    className="mt-3 rounded-full border border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Mobile stacked cards */}
                <div className="space-y-2.5 md:hidden">
                  {commitments.map((item) => {
                    const dl = dateDisplay(item.deadline, item.deadline_text);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => void openDetail(item.id)}
                        className="block w-full rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-[0_1px_2px_rgba(15,23,42,0.04)] active:bg-slate-50"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <p className="text-sm font-semibold text-slate-900">{item.description}</p>
                          <StatusBadge status={item.status} />
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                          <span>{item.responsible_party?.replace(/\(demo\)/i, "").trim() || "No owner"}</span>
                          <span>·</span>
                          <span className={item.is_overdue ? "font-semibold text-rose-600" : dl.unconfirmed ? "text-amber-700" : ""}>
                            {dl.text}
                          </span>
                          {item.needs_clarification && (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                              {missingLabel(item.missing_fields)}
                            </span>
                          )}
                          {item.organization_id === "DEMO_DATA" && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">Sample</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Desktop clean table */}
                <div className="hidden overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] md:block">
                  <table className="min-w-full divide-y divide-slate-100 text-left text-sm">
                    <thead className="bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-5 py-3.5">Promise</th>
                        <th className="px-4 py-3.5">Who</th>
                        <th className="px-4 py-3.5">Due</th>
                        <th className="px-5 py-3.5 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {commitments.map((item) => {
                        const dl = dateDisplay(item.deadline, item.deadline_text);
                        return (
                          <tr
                            key={item.id}
                            onClick={() => void openDetail(item.id)}
                            className="cursor-pointer transition hover:bg-slate-50/80"
                          >
                            <td className="px-5 py-4">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-slate-900">{item.description}</span>
                                {item.needs_clarification && (
                                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                                    {missingLabel(item.missing_fields)}
                                  </span>
                                )}
                                {item.organization_id === "DEMO_DATA" && (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">Sample</span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-4 text-slate-600">
                              {item.responsible_party?.replace(/\(demo\)/i, "").trim() || (
                                <span className="italic text-slate-400">Needs owner</span>
                              )}
                            </td>
                            <td className="px-4 py-4 text-xs">
                              <span className={item.is_overdue ? "font-semibold text-rose-600" : dl.unconfirmed ? "text-amber-700" : "text-slate-600"}>
                                {dl.text}
                              </span>
                            </td>
                            <td className="px-5 py-4 text-right">
                              <StatusBadge status={item.status} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {/* ==================== DETAIL ==================== */}
        {view === "detail" && selectedDetail && (
          <div className="mx-auto max-w-3xl space-y-4">
            <button
              type="button"
              onClick={() => go("commitments")}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900"
            >
              <IconArrowLeft className="h-3.5 w-3.5" />
              Back to list
            </button>

            {/* Hero card */}
            <section className="rounded-3xl border border-slate-200/80 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <StatusBadge status={selectedDetail.status} />
                  <h1 className="pt-1 text-xl font-bold tracking-tight text-slate-900">{selectedDetail.description}</h1>
                  {selectedDetail.expected_evidence && (
                    <p className="text-xs text-slate-500">
                      Proof to collect: <strong className="text-slate-700">{selectedDetail.expected_evidence}</strong>
                    </p>
                  )}
                </div>
              </div>

              {/* Compact owner & due date editor */}
              <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500">Who promised?</label>
                    <input
                      type="text"
                      value={editOwner}
                      onChange={(e) => setEditOwner(e.target.value)}
                      placeholder="Supplier / Person"
                      className={`mt-1 w-full rounded-xl border px-3 py-2 text-sm focus:border-teal-600 focus:bg-white focus:outline-none ${
                        !editOwner.trim() ? "border-amber-300 bg-amber-50/40" : "border-slate-200 bg-slate-50/60"
                      }`}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500">
                      Target date {selectedDetail.deadline_text ? `("${selectedDetail.deadline_text}")` : ""}
                    </label>
                    <input
                      type="date"
                      value={editDeadlineDate}
                      onChange={(e) => setEditDeadlineDate(e.target.value)}
                      className={`mt-1 w-full rounded-xl border px-3 py-2 text-sm focus:border-teal-600 focus:bg-white focus:outline-none ${
                        !editDeadlineDate ? "border-amber-300 bg-amber-50/40" : "border-slate-200 bg-slate-50/60"
                      }`}
                    />
                  </div>
                  <div className="flex items-end">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveDetails()}
                      className={`inline-flex w-full items-center justify-center gap-1.5 rounded-xl border px-4 py-2 text-sm font-semibold transition disabled:opacity-60 ${
                        detailsSaved
                          ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                          : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                      }`}
                    >
                      {detailsSaved ? (
                        <>
                          <IconCheck className="h-4 w-4" />
                          Saved
                        </>
                      ) : busy ? (
                        "Saving…"
                      ) : (
                        "Save changes"
                      )}
                    </button>
                  </div>
                </div>
                {selectedDetail.status !== "verified_completed" && selectedDetail.status !== "cancelled" && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-500">Quick date:</span>
                    {quickDateOptions().map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => setEditDeadlineDate(opt.value)}
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                          editDeadlineDate === opt.value
                            ? "bg-teal-700 text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-teal-50 hover:text-teal-800"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {selectedDetail.warnings.length > 0 && (
                <div className="mt-4 space-y-1.5">
                  {selectedDetail.warnings.slice(0, 2).map((w, idx) => (
                    <div
                      key={idx}
                      className={`flex items-start gap-2 rounded-xl px-3 py-2 text-xs ${
                        w.severity === "high"
                          ? "bg-rose-50 text-rose-800"
                          : w.severity === "warning"
                          ? "bg-amber-50 text-amber-900"
                          : "bg-slate-100 text-slate-700"
                      }`}
                    >
                      <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span><strong>{w.message}</strong></span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* WhatsApp-ready Follow-up Draft */}
            <section className="rounded-3xl border border-slate-200/80 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">Reminder Message</h2>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                  Draft · Copy to send
                </span>
              </div>
              <p className="mt-2.5 rounded-2xl bg-slate-50 p-3.5 text-sm leading-relaxed text-slate-800">
                {selectedDetail.follow_up_draft.message}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(selectedDetail.follow_up_draft.message)
                      .then(() => {
                        setCopied(true);
                        flash("Copied reminder message.");
                        setTimeout(() => setCopied(false), 2000);
                      })
                      .catch(() => {
                        setError("Could not copy automatically. Please select and copy the text.");
                      });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  <IconCopy className="h-3.5 w-3.5" />
                  {copied ? "Copied!" : "Copy for WhatsApp"}
                </button>
                <button
                  type="button"
                  disabled={ttsBusy}
                  onClick={() => void handleSpeak(selectedDetail.follow_up_draft.message)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <IconVolume className="h-3.5 w-3.5" />
                  {ttsBusy ? "Playing…" : "Hear voice"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError(null);
                    try {
                      await api.addEvent(selectedDetail.id, {
                        event_type: "follow_up_drafted",
                        notes: selectedDetail.needs_clarification
                          ? `Sent reminder asking to confirm ${selectedDetail.missing_fields.join(" & ")}.`
                          : "Sent follow-up reminder message.",
                      });
                      const updated = await api.getCommitment(selectedDetail.id);
                      setSelectedDetail(updated);
                      flash("Logged reminder in Activity Log.");
                    } catch (err) {
                      setError(err instanceof Error ? err.message : "Could not log reminder.");
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <IconCheck className="h-3.5 w-3.5" />
                  Mark reminder sent
                </button>
              </div>
            </section>

            {/* Tabbed Update / Verify Action Card */}
            <section className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div className="grid grid-cols-2 border-b border-slate-100 bg-slate-50/60 p-1">
                <button
                  type="button"
                  onClick={() => setActionTab("verify")}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-2xl py-2.5 text-xs font-semibold transition ${
                    actionTab === "verify" ? "bg-white text-emerald-800 shadow-sm" : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  <IconShieldCheck className="h-4 w-4" />
                  Verify with Proof
                </button>
                <button
                  type="button"
                  onClick={() => setActionTab("update")}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-2xl py-2.5 text-xs font-semibold transition ${
                    actionTab === "update" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  <IconMessage className="h-4 w-4" />
                  Log Update
                </button>
              </div>

              {actionTab === "verify" ? (
                <form onSubmit={handleVerify} className="space-y-3 p-5">
                  {selectedDetail.status === "verified_completed" && (
                    <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
                      <IconCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" />
                      <span>
                        <strong>Verified complete</strong>
                        {selectedDetail.completed_at ? ` on ${formatDate(selectedDetail.completed_at)}` : ""}.
                        {(() => {
                          const latestProof = [...selectedDetail.events].reverse().find((ev) => ev.evidence)?.evidence;
                          return latestProof ? ` Proof logged: ${latestProof}` : "";
                        })()}
                      </span>
                    </div>
                  )}
                  <select
                    value={verifyOutcome}
                    onChange={(e) => {
                      setVerifyOutcome(
                        e.target.value as "verified_completed" | "partially_fulfilled" | "disputed" | "missed"
                      );
                      setVerifyInlineErr(null);
                    }}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2.5 text-sm font-medium"
                  >
                    <option value="verified_completed">Done & Verified (requires proof ref #)</option>
                    <option value="partially_fulfilled">Partially Delivered (shortage / issue)</option>
                    <option value="disputed">Disputed</option>
                    <option value="missed">Missed Deadline</option>
                  </select>
                  <div>
                    <input
                      type="text"
                      value={verifyEvidence}
                      onChange={(e) => {
                        setVerifyEvidence(e.target.value);
                        if (verifyInlineErr) setVerifyInlineErr(null);
                      }}
                      placeholder="Proof reference (e.g. Bill #402, GRN #88, UTR #)"
                      className={`w-full rounded-xl border px-3 py-2.5 text-sm focus:border-teal-600 focus:outline-none ${
                        verifyInlineErr ? "border-rose-400 bg-rose-50/40" : "border-slate-200"
                      }`}
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      Logs your proof reference number (no file upload needed).
                    </p>
                  </div>
                  <input
                    type="text"
                    value={verifyNotes}
                    onChange={(e) => setVerifyNotes(e.target.value)}
                    placeholder="Short note (optional)"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                  {verifyInlineErr && (
                    <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                      {verifyInlineErr}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={busy}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-teal-700 py-2.5 text-sm font-semibold text-white transition hover:bg-teal-800 disabled:opacity-60"
                  >
                    {busy ? (
                      <>
                        <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                        Saving…
                      </>
                    ) : (
                      "Save Verification"
                    )}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleRecordEvent} className="space-y-3 p-5">
                  <select
                    value={eventType}
                    onChange={(e) => setEventType(e.target.value as "note" | "evidence_recorded" | "reported_completed")}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2.5 text-sm font-medium"
                  >
                    <option value="reported_completed">They said it’s done (proof pending)</option>
                    <option value="note">Supplier reply / call note</option>
                    <option value="evidence_recorded">Add proof reference</option>
                  </select>
                  <input
                    type="text"
                    required
                    value={eventNotes}
                    onChange={(e) => setEventNotes(e.target.value)}
                    placeholder="What happened? (e.g. Truck left at 10 AM)"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={eventEvidence}
                    onChange={(e) => setEventEvidence(e.target.value)}
                    placeholder="Challan / receipt # (optional)"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
                  >
                    {busy ? (
                      <>
                        <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                        Saving…
                      </>
                    ) : (
                      "Save Update"
                    )}
                  </button>
                </form>
              )}
            </section>

            {/* Linked Promises (only shown if present) */}
            {(selectedDetail.dependency_details.length > 0 || selectedDetail.dependent_items.length > 0) && (
              <section className="rounded-2xl border border-slate-200/80 bg-white p-4 space-y-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Linked Promises</h2>
                {[...selectedDetail.dependency_details, ...selectedDetail.dependent_items].map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => void openDetail(d.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-left text-xs hover:bg-slate-100"
                  >
                    <span className="truncate font-medium text-slate-800">{d.description}</span>
                    <StatusBadge status={d.status} />
                  </button>
                ))}
              </section>
            )}

            {/* Collapsible Original Message */}
            {selectedDetail.source_transcript && (
              <section className="rounded-2xl border border-slate-200/80 bg-white">
                <button
                  type="button"
                  onClick={() => setShowDetailSource((v) => !v)}
                  className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-slate-700"
                >
                  <span>Original message</span>
                  <IconChevronDown className={`h-4 w-4 text-slate-400 transition ${showDetailSource ? "rotate-180" : ""}`} />
                </button>
                {showDetailSource && (
                  <p className="border-t border-slate-100 px-4 py-3 text-xs leading-relaxed text-slate-600">
                    {selectedDetail.source_transcript}
                  </p>
                )}
              </section>
            )}

            {/* Activity Log */}
            <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Activity Log</h2>
              <ol className="mt-3 space-y-3 border-l-2 border-slate-100 pl-4">
                {selectedDetail.events.map((ev) => (
                  <li key={ev.id} className="text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold capitalize text-slate-800">
                        {ev.event_type.replace(/_/g, " ")}
                      </span>
                      <span className="text-slate-400">{formatDate(ev.created_at)}</span>
                    </div>
                    {ev.notes && <p className="mt-0.5 text-slate-600">{ev.notes}</p>}
                    {ev.evidence && (
                      <p className="mt-0.5 font-medium text-emerald-700">Proof: {ev.evidence}</p>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}
      </main>

      {/* Floating Toast Notification — always visible regardless of scroll position */}
      {(error || notice) && (
        <div
          className={`fixed left-4 right-4 z-50 md:bottom-6 md:left-auto md:right-6 md:w-full md:max-w-sm ${
            view === "review" && candidates.length > 0 ? "bottom-36" : "bottom-20"
          }`}
        >
          {error ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-white px-4 py-3 text-sm text-rose-800 shadow-lg ring-1 ring-rose-100"
            >
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-600">
                <IconAlert className="h-3.5 w-3.5" />
              </span>
              <span className="flex-1 font-medium leading-snug">{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                aria-label="Dismiss error"
                className="shrink-0 rounded-lg p-0.5 text-rose-400 hover:bg-rose-50 hover:text-rose-700"
              >
                <IconX className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div
              role="status"
              className="flex items-center gap-2.5 rounded-2xl border border-teal-200 bg-slate-900 px-4 py-3 text-sm text-white shadow-lg"
            >
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-teal-500 text-white">
                <IconCheck className="h-3.5 w-3.5" />
              </span>
              <span className="flex-1 font-medium leading-snug">{notice}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Dismiss notification"
                className="shrink-0 rounded-lg p-0.5 text-slate-400 hover:text-white"
              >
                <IconX className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur-md md:hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="grid grid-flow-col auto-cols-fr">
          {primaryNav.map((item) => {
            const active = isActive(item.id);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => go(item.id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 py-2.5 text-[11px] font-medium transition ${
                  active ? "text-teal-700" : "text-slate-500"
                }`}
              >
                <span className="relative">
                  {item.icon}
                  {typeof item.badge === "number" && (
                    <span className="absolute -right-2 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-teal-700 px-1 text-[9px] font-bold text-white">
                      {item.badge}
                    </span>
                  )}
                </span>
                <span>{item.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
