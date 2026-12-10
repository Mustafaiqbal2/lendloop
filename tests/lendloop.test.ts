/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { sign, verify } from "../convex/lib/signing";

const modules = import.meta.glob("../convex/**/*.ts");
const CALLBACK_SECRET = "test-callback-secret";
const WEBHOOK_SECRET = "test-webhook-secret";

const ALICE = { subject: "alice", issuer: "https://clerk.test", name: "Alice Admin", email: "alice@example.com" };
const BOB = { subject: "bob", issuer: "https://clerk.test", name: "Bob Lender", email: "bob@example.com" };
const CARA = { subject: "cara", issuer: "https://clerk.test", name: "Cara Borrower", email: "cara@example.com" };

function day(delta: number) {
  return new Date(Date.now() + delta * 86_400_000).toISOString().slice(0, 10);
}

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity(ALICE);
  const bob = t.withIdentity(BOB);
  const cara = t.withIdentity(CARA);
  await alice.mutation(api.users.store, {});
  await bob.mutation(api.users.store, {});
  await cara.mutation(api.users.store, {});
  const drill = await bob.mutation(api.tools.create, {
    name: "Cordless drill",
    category: "power_tools",
    condition: "good",
    description: "Two batteries",
  });
  return { t, alice, bob, cara, drill };
}

beforeEach(() => {
  vi.useFakeTimers();
  process.env.ADMIN_EMAILS = "alice@example.com";
  process.env.N8N_CALLBACK_SECRET = CALLBACK_SECRET;
  process.env.N8N_WEBHOOK_SECRET = WEBHOOK_SECRET;
  delete process.env.N8N_REQUEST_WEBHOOK_URL;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("roles and ownership are enforced in Convex", () => {
  test("only the owner can edit; owner or admin can remove; others get FORBIDDEN", async () => {
    const { alice, cara, drill } = await setup();
    const edit = { toolId: drill, name: "Hacked", category: "garden" as const, condition: "fair" as const, description: "" };
    await expect(cara.mutation(api.tools.update, edit)).rejects.toThrow(/own listings/);
    await expect(alice.mutation(api.tools.update, edit)).rejects.toThrow(/own listings/); // admins moderate, they don't rewrite
    await expect(cara.mutation(api.tools.remove, { toolId: drill })).rejects.toThrow(/own listings/);
    await alice.mutation(api.tools.remove, { toolId: drill });
    expect(await cara.query(api.tools.list, {})).toHaveLength(0);
  });

  test("admin-only functions reject regular users and anonymous callers", async () => {
    const { t, alice, bob, cara } = await setup();
    await expect(cara.query(api.admin.users, {})).rejects.toThrow(/Admins only/);
    await expect(cara.query(api.loans.all, {})).rejects.toThrow(/Admins only/);
    const bobId = (await bob.query(api.users.me, {}))!._id;
    await expect(cara.mutation(api.admin.setTrustedLender, { userId: bobId, trusted: true })).rejects.toThrow(/Admins only/);
    await expect(t.query(api.tools.list, {})).rejects.toThrow(/Sign in/);

    await alice.mutation(api.admin.setTrustedLender, { userId: bobId, trusted: true });
    expect((await bob.query(api.users.me, {}))!.trustedLender).toBe(true);
  });

  test("the public list shows only name + category of tools that are free now", async () => {
    const { t, bob, cara, drill } = await setup();
    const pub = await t.query(api.tools.listPublic, {});
    expect(pub).toEqual([{ id: drill, name: "Cordless drill", category: "power_tools" }]);

    const loanId = await cara.mutation(api.loans.request, { toolId: drill, startDate: day(0), endDate: day(2) });
    await bob.mutation(api.loans.decide, { loanId, decision: "approve" });
    expect(await t.query(api.tools.listPublic, {})).toEqual([]);
  });
});

describe("borrowing rules", () => {
  test("can't borrow your own tool, and dates are validated", async () => {
    const { bob, cara, drill } = await setup();
    await expect(bob.mutation(api.loans.request, { toolId: drill, startDate: day(1), endDate: day(2) })).rejects.toThrow(/own tool/);
    await expect(cara.mutation(api.loans.request, { toolId: drill, startDate: day(-1), endDate: day(2) })).rejects.toThrow(/past/);
    await expect(cara.mutation(api.loans.request, { toolId: drill, startDate: day(3), endDate: day(2) })).rejects.toThrow(/on or after/);
    await expect(cara.mutation(api.loans.request, { toolId: drill, startDate: day(1), endDate: day(40) })).rejects.toThrow(/at most/);
    await expect(cara.mutation(api.loans.request, { toolId: drill, startDate: "2026-02-30", endDate: day(2) })).rejects.toThrow(/valid/);
  });

  test("only the lender decides; approving declines clashing requests; only the lender marks returned", async () => {
    const { t, bob, cara, drill } = await setup();
    const dan = t.withIdentity({ subject: "dan", issuer: "https://clerk.test", name: "Dan", email: "dan@example.com" });
    await dan.mutation(api.users.store, {});

    const caraLoan = await cara.mutation(api.loans.request, { toolId: drill, startDate: day(1), endDate: day(3) });
    const danLoan = await dan.mutation(api.loans.request, { toolId: drill, startDate: day(2), endDate: day(4) });

    await expect(cara.mutation(api.loans.decide, { loanId: caraLoan, decision: "approve" })).rejects.toThrow(/owner/);
    await bob.mutation(api.loans.decide, { loanId: caraLoan, decision: "approve" });

    const danView = await dan.query(api.loans.myRequests, {});
    expect(danView.find((l) => l._id === danLoan)!.status).toBe("declined");
    await expect(dan.mutation(api.loans.request, { toolId: drill, startDate: day(2), endDate: day(2) })).rejects.toThrow(/already lent/);

    await expect(cara.mutation(api.loans.markReturned, { loanId: caraLoan })).rejects.toThrow(/Only the lender/);
    await bob.mutation(api.loans.markReturned, { loanId: caraLoan });
    expect((await cara.query(api.loans.myRequests, {}))[0].status).toBe("returned");
  });
});

describe("Convex -> n8n notifications", () => {
  test("a request is delivered signed, with only the fields n8n needs", async () => {
    const { t, cara, drill } = await setup();
    process.env.N8N_REQUEST_WEBHOOK_URL = "https://n8n.test/webhook/lendloop-loan-events";
    const calls: { headers: Headers; body: string }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      calls.push({ headers: new Headers(init.headers), body: String(init.body) });
      return new Response("ok", { status: 200 });
    });

    await cara.mutation(api.loans.request, { toolId: drill, startDate: day(1), endDate: day(2) });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(calls).toHaveLength(1);
    const { headers, body } = calls[0];
    const check = await verify(WEBHOOK_SECRET, body, headers.get("X-LendLoop-Timestamp"), headers.get("X-LendLoop-Signature"));
    expect(check.ok).toBe(true);

    const payload = JSON.parse(body);
    expect(payload.type).toBe("loan.requested");
    expect(payload.recipient).toEqual({ name: "Bob Lender", email: "bob@example.com" });
    expect(payload.otherParty).toEqual({ firstName: "Cara" });
    expect(body).not.toContain("cara@example.com"); // the lender doesn't get the borrower's email
    expect(body).not.toContain("tokenIdentifier");
  });

  test("failed deliveries retry with backoff, then stay visible as failed", async () => {
    const { t, alice, cara, drill } = await setup();
    process.env.N8N_REQUEST_WEBHOOK_URL = "https://n8n.test/webhook/lendloop-loan-events";
    let attempts = 0;
    vi.stubGlobal("fetch", async () => {
      attempts++;
      return new Response("down", { status: 503 });
    });

    await cara.mutation(api.loans.request, { toolId: drill, startDate: day(1), endDate: day(2) });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(attempts).toBe(5);
    const health = await alice.query(api.admin.automationHealth, {});
    expect(health.deliveries).toHaveLength(1);
    expect(health.deliveries[0]).toMatchObject({ status: "failed", attempts: 5, lastError: "n8n responded 503" });
  });
});

describe("n8n -> Convex HTTP endpoints", () => {
  async function signedFetch(t: ReturnType<typeof convexTest>, path: string, init: { method: string; body?: string }, secret = CALLBACK_SECRET, ts?: number) {
    const signed = init.body ?? path;
    const { timestamp, signature } = await sign(secret, signed, ts);
    return t.fetch(path, {
      method: init.method,
      body: init.body,
      headers: { "X-LendLoop-Timestamp": timestamp, "X-LendLoop-Signature": signature, "Content-Type": "application/json" },
    });
  }

  test("unsigned, wrongly signed or stale requests are rejected", async () => {
    const { t } = await setup();
    expect((await t.fetch("/n8n/overdue-loans", { method: "GET" })).status).toBe(401);
    expect((await signedFetch(t, "/n8n/overdue-loans", { method: "GET" }, "wrong-secret")).status).toBe(401);
    const stale = Math.floor(Date.now() / 1000) - 3600;
    expect((await signedFetch(t, "/n8n/overdue-loans", { method: "GET" }, CALLBACK_SECRET, stale)).status).toBe(401);
  });

  test("overdue loans are listed, and reminder write-backs are idempotent", async () => {
    const { t, bob, cara, drill } = await setup();
    const loanId = await cara.mutation(api.loans.request, { toolId: drill, startDate: day(0), endDate: day(1) });
    await bob.mutation(api.loans.decide, { loanId, decision: "approve" });
    vi.setSystemTime(Date.now() + 4 * 86_400_000); // three days late

    const res = await signedFetch(t, "/n8n/overdue-loans", { method: "GET" });
    expect(res.status).toBe(200);
    const { loans } = await res.json();
    expect(loans).toHaveLength(1);
    expect(loans[0]).toMatchObject({ loanId, toolName: "Cordless drill", daysOverdue: 3, borrower: { name: "Cara Borrower", email: "cara@example.com" } });

    const writeBack = JSON.stringify({ idempotencyKey: loans[0].reminderKey, loanId, kind: "overdue_reminder", status: "sent" });
    const first = await (await signedFetch(t, "/n8n/automation-events", { method: "POST", body: writeBack })).json();
    const retry = await (await signedFetch(t, "/n8n/automation-events", { method: "POST", body: writeBack })).json();
    expect(first).toMatchObject({ ok: true, duplicate: false });
    expect(retry).toMatchObject({ ok: true, duplicate: true });

    const events = await t.run((ctx) => ctx.db.query("automationEvents").collect());
    expect(events).toHaveLength(1);

    // Already reminded today, so a re-run of the workflow doesn't remind again.
    const again = await (await signedFetch(t, "/n8n/overdue-loans", { method: "GET" })).json();
    expect(again.loans).toHaveLength(0);

    // ...and the borrower sees it on the loan.
    const mine = await cara.query(api.loans.myRequests, {});
    expect(mine[0].activity.events[0]).toMatchObject({ kind: "overdue_reminder", status: "sent", label: "Overdue reminder sent to Cara Borrower" });
  });

  test("write-backs are validated", async () => {
    const { t } = await setup();
    const bad = JSON.stringify({ idempotencyKey: "short", kind: "overdue_reminder", status: "sent" });
    expect((await signedFetch(t, "/n8n/automation-events", { method: "POST", body: bad })).status).toBe(400);
    const unknownLoan = JSON.stringify({ idempotencyKey: "overdue:nope:2026-01-01", loanId: "nope", kind: "overdue_reminder", status: "sent" });
    expect((await signedFetch(t, "/n8n/automation-events", { method: "POST", body: unknownLoan })).status).toBe(422);
  });
});
