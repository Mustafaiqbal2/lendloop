"use client";

import Link from "next/link";
import { SignInButton } from "@clerk/nextjs";
import { Authenticated, AuthLoading, Unauthenticated, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { CATEGORY_LABELS } from "@/lib/format";

export default function PublicPage() {
  const tools = useQuery(api.tools.listPublic);

  return (
    <main className="mx-auto w-full max-w-4xl px-5 py-12 sm:py-20">
      <header className="flex items-center justify-between">
        <span className="text-lg font-semibold tracking-tight">
          Lend<span className="text-accent">Loop</span>
        </span>
        <Authenticated>
          <Link href="/board" className="btn">
            Open your board →
          </Link>
        </Authenticated>
      </header>

      <section className="mt-14 max-w-2xl">
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
          Borrow what you need.
          <br />
          <span className="text-accent">Lend what you don&apos;t.</span>
        </h1>
        <p className="mt-4 text-base text-muted">
          A shared shelf for the neighborhood. List the drill you use twice a year, borrow a tent for the weekend, and get
          reminders so everything finds its way home.
        </p>
        <div className="mt-6">
          <Unauthenticated>
            <SignInButton mode="modal" forceRedirectUrl="/board" signUpForceRedirectUrl="/board">
              <button className="btn btn-primary px-4 py-2 text-base">Sign in to lend or borrow</button>
            </SignInButton>
          </Unauthenticated>
          <Authenticated>
            <Link href="/board" className="btn btn-primary px-4 py-2 text-base">
              Go to the board
            </Link>
          </Authenticated>
          <AuthLoading>
            <span className="text-sm text-muted">Loading…</span>
          </AuthLoading>
        </div>
      </section>

      <section className="mt-14">
        <div className="flex items-baseline justify-between border-b border-line pb-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Available now</h2>
          {tools && <span className="text-sm text-muted">{tools.length} tools</span>}
        </div>
        {tools === undefined ? (
          <p className="py-8 text-sm text-muted">Loading tools…</p>
        ) : tools.length === 0 ? (
          <p className="py-8 text-sm text-muted">Nothing listed yet. Be the first to lend something.</p>
        ) : (
          <ul className="grid gap-3 py-4 sm:grid-cols-2">
            {tools.map((t) => (
              <li key={t.id} className="card flex items-center justify-between px-4 py-3">
                <span className="font-medium">{t.name}</span>
                <span className="chip bg-accent-soft text-accent">{CATEGORY_LABELS[t.category]}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted">Owners and details are visible to signed-in neighbors only.</p>
      </section>
    </main>
  );
}
