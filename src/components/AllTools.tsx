"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { CATEGORIES, CATEGORY_LABELS, CONDITION_LABELS, type Category, errorMessage, formatDate, todayIso } from "@/lib/format";

function Availability({ a }: { a: { status: "available" | "on_loan" | "reserved"; until?: string; from?: string } }) {
  if (a.status === "available") return <span className="chip bg-accent-soft text-accent">Available</span>;
  if (a.status === "on_loan") {
    return a.until! < todayIso() ? (
      <span className="chip bg-red-50 text-danger">Overdue, was due {formatDate(a.until!)}</span>
    ) : (
      <span className="chip bg-amber-50 text-warn">On loan until {formatDate(a.until!)}</span>
    );
  }
  return <span className="chip bg-stone-100 text-muted">Reserved from {formatDate(a.from!)}</span>;
}

function RequestForm({ toolId, onDone }: { toolId: Id<"tools">; onDone: (sent: boolean) => void }) {
  const request = useMutation(api.loans.request);
  const [start, setStart] = useState(todayIso());
  const [end, setEnd] = useState(todayIso());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="mt-3 grid grid-cols-2 gap-2 border-t border-line pt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          await request({ toolId, startDate: start, endDate: end });
          onDone(true);
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        <span className="label">From</span>
        <input type="date" className="input" value={start} min={todayIso()} onChange={(e) => setStart(e.target.value)} required />
      </label>
      <label>
        <span className="label">Until</span>
        <input type="date" className="input" value={end} min={start} onChange={(e) => setEnd(e.target.value)} required />
      </label>
      <div className="col-span-2 flex gap-2">
        <button className="btn btn-primary" disabled={busy}>
          {busy ? "Sending…" : "Send request"}
        </button>
        <button type="button" className="btn" onClick={() => onDone(false)}>
          Cancel
        </button>
      </div>
      {error && <p className="col-span-2 text-sm text-danger">{error}</p>}
    </form>
  );
}

export function AllTools() {
  const [category, setCategory] = useState<Category | undefined>();
  const tools = useQuery(api.tools.list, { category });
  const [requesting, setRequesting] = useState<Id<"tools"> | null>(null);
  const [sent, setSent] = useState<Id<"tools"> | null>(null);

  return (
    <div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by category">
        <button className={`chip border ${!category ? "border-ink bg-ink text-white" : "border-line bg-white"}`} onClick={() => setCategory(undefined)}>
          All
        </button>
        {CATEGORIES.map((c) => (
          <button
            key={c}
            className={`chip border ${category === c ? "border-ink bg-ink text-white" : "border-line bg-white"}`}
            onClick={() => setCategory(c)}
          >
            {CATEGORY_LABELS[c]}
          </button>
        ))}
      </div>

      {tools === undefined ? (
        <p className="py-8 text-sm text-muted">Loading…</p>
      ) : tools.length === 0 ? (
        <p className="py-8 text-sm text-muted">No tools in this category yet.</p>
      ) : (
        <ul className="mt-4 grid gap-3 md:grid-cols-2">
          {tools.map((t) => (
            <li key={t._id} className="card p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-medium">{t.name}</h3>
                  <p className="mt-0.5 text-xs text-muted">
                    {CATEGORY_LABELS[t.category]} · {CONDITION_LABELS[t.condition]} · lent by {t.isMine ? "you" : t.ownerName}
                    {t.ownerTrusted && <span className="chip ml-1.5 bg-accent-soft text-accent">Trusted lender</span>}
                  </p>
                </div>
                <Availability a={t.availability} />
              </div>
              {t.description && <p className="mt-2 text-sm text-ink/80">{t.description}</p>}
              {!t.isMine && requesting !== t._id && (
                <div className="mt-3">
                  {t.iHaveOpenRequest || sent === t._id ? (
                    <span className="text-xs text-muted">You have a request in for this tool (see My requests).</span>
                  ) : (
                    <button className="btn" onClick={() => setRequesting(t._id)}>
                      Request to borrow
                    </button>
                  )}
                </div>
              )}
              {requesting === t._id && (
                <RequestForm
                  toolId={t._id}
                  onDone={(ok) => {
                    setRequesting(null);
                    if (ok) setSent(t._id);
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
