import type { CommitmentStatus } from "../api";

const STYLES: Record<CommitmentStatus, { label: string; cls: string }> = {
  promised: {
    label: "Promised",
    cls: "bg-slate-100 text-slate-700 border-slate-200",
  },
  reported_completed: {
    label: "Reported Done",
    cls: "bg-amber-50 text-amber-800 border-amber-200",
  },
  verified_completed: {
    label: "Verified",
    cls: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  overdue: {
    label: "Overdue",
    cls: "bg-red-50 text-red-700 border-red-200",
  },
  disputed: {
    label: "Disputed",
    cls: "bg-orange-50 text-orange-800 border-orange-200",
  },
  cancelled: {
    label: "Cancelled",
    cls: "bg-slate-100 text-slate-500 border-slate-200 line-through",
  },
};

export function StatusBadge({ status }: { status: CommitmentStatus }) {
  const cfg = STYLES[status] ?? STYLES.promised;
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium ${cfg.cls}`}
    >
      {cfg.label}
    </span>
  );
}
