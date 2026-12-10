"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import { errorMessage, formatDate, timeAgo } from "@/lib/format";

export type LoanRow = FunctionReturnType<typeof api.loans.myRequests>[number];

const STATUS_STYLES: Record<string, string> = {
  pending: "bg-amber-50 text-warn",
  approved: "bg-accent-soft text-accent",
  declined: "bg-stone-100 text-muted",
  cancelled: "bg-stone-100 text-muted",
  returned: "bg-stone-100 text-ink",
};

/** The bonus requirement: recent automation activity on each loan. */
export function Activity({ activity }: { activity: LoanRow["activity"] }) {
  if (!activity.events.length && !activity.undelivered && !activity.retrying) return null;
  return (
    <ul className="mt-2 space-y-0.5 text-xs text-muted">
      {activity.events.slice(0, 3).map((e, i) => (
        <li key={i} className={e.status === "failed" ? "text-danger" : undefined}>
          {e.label} · {timeAgo(e.occurredAt)}
        </li>
      ))}
      {activity.retrying > 0 && <li className="text-warn">Notification delivery retrying…</li>}
      {activity.undelivered > 0 && <li className="text-danger">Notification could not be delivered (admin notified)</li>}
    </ul>
  );
}

export function LoanItem({ loan, mode }: { loan: LoanRow; mode: "borrower" | "lender" | "admin" }) {
  const decide = useMutation(api.loans.decide);
  const cancel = useMutation(api.loans.cancel);
  const markReturned = useMutation(api.loans.markReturned);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const who =
    mode === "borrower"
      ? `from ${loan.lenderName}`
      : mode === "lender"
        ? `requested by ${loan.borrowerName}`
        : `${loan.borrowerName} borrowing from ${loan.lenderName}`;

  return (
    <li className="card flex flex-wrap items-start justify-between gap-3 p-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-medium">{loan.toolName}</h3>
          <span className={`chip ${STATUS_STYLES[loan.status]}`}>{loan.status}</span>
          {loan.overdue && <span className="chip bg-red-50 text-danger">overdue</span>}
        </div>
        <p className="mt-0.5 text-sm text-muted">
          {formatDate(loan.startDate)} – {formatDate(loan.endDate)} · {who}
          {mode === "borrower" && loan.lenderTrusted && <span className="chip ml-1.5 bg-accent-soft text-accent">Trusted lender</span>}
        </p>
        <Activity activity={loan.activity} />
        {error && <p className="mt-1 text-sm text-danger">{error}</p>}
      </div>
      <div className="flex gap-2">
        {mode === "lender" && loan.status === "pending" && (
          <>
            <button className="btn btn-primary" disabled={busy} onClick={() => run(() => decide({ loanId: loan._id, decision: "approve" }))}>
              Approve
            </button>
            <button className="btn" disabled={busy} onClick={() => run(() => decide({ loanId: loan._id, decision: "decline" }))}>
              Decline
            </button>
          </>
        )}
        {(mode === "lender" || mode === "admin") && loan.status === "approved" && (
          <button className="btn" disabled={busy} onClick={() => run(() => markReturned({ loanId: loan._id }))}>
            Mark returned
          </button>
        )}
        {mode === "borrower" && loan.status === "pending" && (
          <button className="btn" disabled={busy} onClick={() => run(() => cancel({ loanId: loan._id }))}>
            Cancel request
          </button>
        )}
      </div>
    </li>
  );
}

export function LoanList({ mode }: { mode: "borrower" | "lender" }) {
  const loans = useQuery(mode === "borrower" ? api.loans.myRequests : api.loans.incoming);
  if (loans === undefined) return <p className="text-sm text-muted">Loading…</p>;
  if (loans.length === 0)
    return (
      <p className="text-sm text-muted">
        {mode === "borrower" ? "You haven't asked to borrow anything yet." : "No one has asked to borrow your tools yet."}
      </p>
    );
  return (
    <ul className="grid gap-3">
      {loans.map((l) => (
        <LoanItem key={l._id} loan={l} mode={mode} />
      ))}
    </ul>
  );
}
