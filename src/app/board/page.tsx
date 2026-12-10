"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { UserButton } from "@clerk/nextjs";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { AllTools } from "@/components/AllTools";
import { MyListings } from "@/components/MyListings";
import { LoanList } from "@/components/LoanList";
import { AdminPanel } from "@/components/AdminPanel";

const TABS = [
  { id: "tools", label: "All tools" },
  { id: "listings", label: "My listings" },
  { id: "requests", label: "My requests" },
  { id: "incoming", label: "Incoming requests" },
  { id: "admin", label: "Admin" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** Make sure the Convex user row exists (and its role is fresh) once Clerk has signed us in. */
function useStoreUser() {
  const { isAuthenticated } = useConvexAuth();
  const store = useMutation(api.users.store);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!isAuthenticated) return;
    store()
      .then(() => setReady(true))
      .catch(() => setReady(false));
  }, [isAuthenticated, store]);
  return ready;
}

export default function BoardPage() {
  const ready = useStoreUser();
  const me = useQuery(api.users.me, ready ? {} : "skip");
  const incoming = useQuery(api.loans.incoming, ready ? {} : "skip");
  const [tab, setTab] = useState<Tab>("tools");
  const pendingIncoming = incoming?.filter((l) => l.status === "pending").length ?? 0;

  return (
    <div className="mx-auto w-full max-w-5xl px-5 py-6">
      <header className="flex items-center justify-between">
        <Link href="/" className="text-lg font-semibold tracking-tight">
          Lend<span className="text-accent">Loop</span>
        </Link>
        <div className="flex items-center gap-3">
          {me && (
            <span className="hidden text-sm text-muted sm:inline">
              {me.name}
              {me.role === "admin" && <span className="chip ml-2 bg-ink text-white">Admin</span>}
              {me.trustedLender && <span className="chip ml-2 bg-accent-soft text-accent">Trusted lender</span>}
            </span>
          )}
          <UserButton />
        </div>
      </header>

      <nav className="mt-6 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line [scrollbar-width:none]" aria-label="Board sections">
        {TABS.filter((t) => t.id !== "admin" || me?.role === "admin").map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${
              tab === t.id ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink"
            }`}
          >
            {t.label}
            {t.id === "incoming" && pendingIncoming > 0 && (
              <span className="chip ml-1.5 bg-accent text-white">{pendingIncoming}</span>
            )}
          </button>
        ))}
      </nav>

      <main className="py-6">
        {!ready || !me ? (
          <p className="text-sm text-muted">Signing you in…</p>
        ) : tab === "tools" ? (
          <AllTools />
        ) : tab === "listings" ? (
          <MyListings />
        ) : tab === "requests" ? (
          <LoanList mode="borrower" />
        ) : tab === "incoming" ? (
          <LoanList mode="lender" />
        ) : (
          <AdminPanel />
        )}
      </main>
    </div>
  );
}
