"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { CATEGORY_LABELS, errorMessage, timeAgo } from "@/lib/format";
import { LoanItem } from "./LoanList";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">{title}</h2>
      {children}
    </section>
  );
}

export function AdminPanel() {
  const loans = useQuery(api.loans.all);
  const users = useQuery(api.admin.users);
  const tools = useQuery(api.tools.list, {});
  const health = useQuery(api.admin.automationHealth);
  const setTrusted = useMutation(api.admin.setTrustedLender);
  const removeTool = useMutation(api.tools.remove);
  const retry = useMutation(api.admin.retryDelivery);
  const [confirm, setConfirm] = useState<Id<"tools"> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const guard = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div>
      {error && <p className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-danger">{error}</p>}

      <Section title="Automation health">
        {!health ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : health.deliveries.length === 0 && health.workflowErrors.length === 0 ? (
          <p className="text-sm text-muted">All notifications delivered. No workflow errors reported.</p>
        ) : (
          <ul className="grid gap-2">
            {health.deliveries.map((d) => (
              <li key={d._id} className="card flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
                <span>
                  <span className="font-medium">{d.type}</span> · {d.status} after {d.attempts} attempt{d.attempts === 1 ? "" : "s"}
                  {d.lastError && <span className="text-muted"> · {d.lastError}</span>}
                </span>
                {d.status !== "pending" && (
                  <button className="btn" onClick={() => guard(() => retry({ outboxId: d._id }))}>
                    Retry
                  </button>
                )}
              </li>
            ))}
            {health.workflowErrors.map((e) => (
              <li key={e._id} className="card px-4 py-2 text-sm text-danger">
                n8n workflow error {timeAgo(e.occurredAt)}: {e.detail}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Neighbors">
        {!users ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : (
          <ul className="grid gap-2">
            {users.map((u) => (
              <li key={u._id} className="card flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
                <span>
                  <span className="font-medium">{u.name}</span> <span className="text-muted">{u.email}</span>
                  {u.role === "admin" && <span className="chip ml-2 bg-ink text-white">Admin</span>}
                  <span className="text-muted"> · {u.listings} listing{u.listings === 1 ? "" : "s"}</span>
                </span>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={u.trustedLender}
                    onChange={(e) => guard(() => setTrusted({ userId: u._id, trusted: e.target.checked }))}
                  />
                  Trusted lender
                </label>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="All listings">
        {!tools ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : (
          <ul className="grid gap-2">
            {tools.map((t) => (
              <li key={t._id} className="card flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
                <span>
                  <span className="font-medium">{t.name}</span>{" "}
                  <span className="text-muted">
                    {CATEGORY_LABELS[t.category]} · {t.ownerName}
                  </span>
                </span>
                {confirm === t._id ? (
                  <span className="flex gap-2">
                    <button className="btn btn-danger" onClick={() => guard(() => removeTool({ toolId: t._id }))}>
                      Remove listing
                    </button>
                    <button className="btn" onClick={() => setConfirm(null)}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <button className="btn btn-danger" onClick={() => setConfirm(t._id)}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="All loans">
        {!loans ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : loans.length === 0 ? (
          <p className="text-sm text-muted">No loans yet.</p>
        ) : (
          <ul className="grid gap-3">
            {loans.map((l) => (
              <LoanItem key={l._id} loan={l} mode="admin" />
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
