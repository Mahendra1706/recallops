import type { CommitmentStatus } from "../api";

const STYLES: Record<CommitmentStatus, { label: string; cls: string; dot: string }> = {
  promised: {
    label: "Pending",
    cls: "bg-slate-100 text-slate-700 ring-slate-200",
    dot: "bg-slate-400",
  },
  reported_completed: {
    label: "Waiting Proof",
    cls: "bg-amber-50 text-amber-800 ring-amber-200",
    dot: "bg-amber-500",
  },
  verified_completed: {
    label: "Verified",
    cls: "bg-emerald-50 text-emerald-800 ring-emerald-200",
    dot: "bg-emerald-500",
  },
  overdue: {
    label: "Overdue",
    cls: "bg-rose-50 text-rose-700 ring-rose-200",
    dot: "bg-rose-500",
  },
  disputed: {
    label: "Disputed",
    cls: "bg-orange-50 text-orange-800 ring-orange-200",
    dot: "bg-orange-500",
  },
  cancelled: {
    label: "Cancelled",
    cls: "bg-slate-100 text-slate-500 ring-slate-200 line-through",
    dot: "bg-slate-300",
  },
};

export function StatusBadge({ status }: { status: CommitmentStatus }) {
  const cfg = STYLES[status] ?? STYLES.promised;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${cfg.cls}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} aria-hidden="true" />
      {cfg.label}
    </span>
  );
}
