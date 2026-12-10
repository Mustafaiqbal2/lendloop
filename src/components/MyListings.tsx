"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  CONDITIONS,
  CONDITION_LABELS,
  type Category,
  type Condition,
  errorMessage,
  formatDate,
  todayIso,
} from "@/lib/format";

type Draft = { name: string; category: Category; condition: Condition; description: string };
const EMPTY: Draft = { name: "", category: "power_tools", condition: "good", description: "" };

function ListingForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: Draft;
  submitLabel: string;
  onSubmit: (d: Draft) => Promise<void>;
  onCancel?: () => void;
}) {
  const [d, setD] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          await onSubmit(d);
          if (!onCancel) setD(EMPTY);
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="sm:col-span-2">
        <span className="label">Name</span>
        <input className="input" value={d.name} maxLength={80} required placeholder="e.g. Cordless drill (18V)" onChange={(e) => setD({ ...d, name: e.target.value })} />
      </label>
      <label>
        <span className="label">Category</span>
        <select className="input" value={d.category} onChange={(e) => setD({ ...d, category: e.target.value as Category })}>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="label">Condition</span>
        <select className="input" value={d.condition} onChange={(e) => setD({ ...d, condition: e.target.value as Condition })}>
          {CONDITIONS.map((c) => (
            <option key={c} value={c}>
              {CONDITION_LABELS[c]}
            </option>
          ))}
        </select>
      </label>
      <label className="sm:col-span-2">
        <span className="label">Short description</span>
        <textarea
          className="input min-h-20"
          value={d.description}
          maxLength={500}
          placeholder="Anything a borrower should know: batteries included, pick-up times…"
          onChange={(e) => setD({ ...d, description: e.target.value })}
        />
      </label>
      {error && <p className="text-sm text-danger sm:col-span-2">{error}</p>}
      <div className="flex gap-2 sm:col-span-2">
        <button className="btn btn-primary" disabled={busy}>
          {busy ? "Saving…" : submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function ListingRow({ tool }: { tool: Doc<"tools"> & { pendingRequests: number; availability: { status: string; until?: string } } }) {
  const update = useMutation(api.tools.update);
  const remove = useMutation(api.tools.remove);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (editing) {
    return (
      <li className="card p-4">
        <ListingForm
          initial={{ name: tool.name, category: tool.category, condition: tool.condition, description: tool.description }}
          submitLabel="Save changes"
          onSubmit={async (d) => {
            await update({ toolId: tool._id as Id<"tools">, ...d });
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      </li>
    );
  }
  return (
    <li className="card flex flex-wrap items-center justify-between gap-3 p-4">
      <div>
        <h3 className="font-medium">{tool.name}</h3>
        <p className="text-xs text-muted">
          {CATEGORY_LABELS[tool.category]} · {CONDITION_LABELS[tool.condition]}
          {tool.availability.status === "on_loan" &&
            (tool.availability.until! < todayIso()
              ? ` · overdue, was due ${formatDate(tool.availability.until!)}`
              : ` · on loan until ${formatDate(tool.availability.until!)}`)}
          {tool.pendingRequests > 0 && ` · ${tool.pendingRequests} pending request${tool.pendingRequests > 1 ? "s" : ""}`}
        </p>
        {error && <p className="mt-1 text-sm text-danger">{error}</p>}
      </div>
      <div className="flex gap-2">
        <button className="btn" onClick={() => setEditing(true)}>
          Edit
        </button>
        {confirming ? (
          <>
            <button
              className="btn btn-danger"
              onClick={async () => {
                try {
                  await remove({ toolId: tool._id });
                } catch (err) {
                  setError(errorMessage(err));
                  setConfirming(false);
                }
              }}
            >
              Confirm delete
            </button>
            <button className="btn" onClick={() => setConfirming(false)}>
              Keep
            </button>
          </>
        ) : (
          <button className="btn btn-danger" onClick={() => setConfirming(true)}>
            Delete
          </button>
        )}
      </div>
    </li>
  );
}

export function MyListings() {
  const tools = useQuery(api.tools.mine);
  const create = useMutation(api.tools.create);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_1.2fr]">
      <section className="card h-fit p-5">
        <h2 className="mb-4 font-semibold">List a tool</h2>
        <ListingForm
          initial={EMPTY}
          submitLabel="Add listing"
          onSubmit={async (d) => {
            await create(d);
          }}
        />
      </section>
      <section>
        <h2 className="mb-3 font-semibold">Your listings</h2>
        {tools === undefined ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : tools.length === 0 ? (
          <p className="text-sm text-muted">You haven&apos;t listed anything yet.</p>
        ) : (
          <ul className="grid gap-3">
            {tools.map((t) => (
              <ListingRow key={t._id} tool={t} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
