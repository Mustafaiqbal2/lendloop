# LendLoop

**Borrow what you need. Lend what you don't.** A neighborhood tool-lending board: list the drill you use twice a year, ask to borrow a tent for the weekend, and get notifications and overdue reminders from n8n.

Stack: Next.js 16 (App Router) · Clerk · Convex · n8n · TypeScript.

| Public page | Signed in: all tools |
| --- | --- |
| ![Public page](docs/screenshots/public.png) | ![All tools with availability and trusted-lender badges](docs/screenshots/board.jpg) |
| **Lender: incoming request, with n8n activity** | **Admin: automation health, neighbors, trusted lenders** |
| ![Incoming request with notification activity](docs/screenshots/incoming-requests.jpg) | ![Admin panel](docs/screenshots/admin.jpg) |

## What's in here

| Requirement | Where |
| --- | --- |
| Public page: tagline, available tools (name + category only), "Sign in to lend or borrow" | `src/app/page.tsx`, `convex/tools.ts` → `listPublic` |
| List / edit / delete your tools; request a date range; approve / decline; mark returned | `convex/tools.ts`, `convex/loans.ts`, `src/components/*` |
| All tools with availability + category filter; My listings / My requests / Incoming requests | `src/app/board/page.tsx` |
| Roles: admin removes any listing, sees all loans, marks Trusted Lender; users act only on their own tools/requests | `convex/lib/auth.ts`, checks inside every mutation and query |
| n8n workflow 1: request notifications (Convex → signed webhook → n8n) | `convex/notifications.ts`, `n8n/workflows/01-loan-event-notifications.json` |
| n8n workflow 2: daily overdue reminders (n8n → signed Convex HTTP endpoint → write-back) | `convex/http.ts`, `convex/automation.ts`, `n8n/workflows/02-overdue-reminders.json` |
| Error workflow, retries, idempotent write-backs | `n8n/workflows/03-error-handler.json`, `convex/automation.ts` → `recordEvent` |
| Bonus: automation activity on each loan ("Overdue reminder sent to Priya · 2 days ago", "Cara notified: approved") | `convex/loans.ts` → `activityFor`, `src/components/LoanList.tsx` |
| Tests (RBAC, signatures, idempotency, retries) | `tests/lendloop.test.ts` (`npm test`) |

## Run it locally

Prerequisites:
- Node 20+.
- Docker, for n8n.
- A free Clerk account. Optional: see step 2.

```bash
npm install
```

**1. Convex.** Start the backend and keep it running. It creates a deployment, writes `NEXT_PUBLIC_CONVEX_URL` / `NEXT_PUBLIC_CONVEX_SITE_URL` to `.env.local`, and pushes the functions.

```bash
npx convex dev
```

**2. Clerk.** Either create an app in the Clerk dashboard and put its keys in `.env.local`, or get temporary development keys with no account:

```bash
npx clerk@latest init --framework next --accountless
```

Then, in the Clerk dashboard, add a **JWT template named `convex`**:
- Dashboard path: **Configure → JWT templates → New → Convex**.
- Claims: `aud: "convex"`, `name`, `email`.

Copy your **Frontend API URL**.

**3. Convex environment.** These are server-side values that the browser never sees.

```bash
npx convex env set CLERK_JWT_ISSUER_DOMAIN https://<your-app>.clerk.accounts.dev
npx convex env set ADMIN_EMAILS you@example.com              # gets the admin role on sign-in
npx convex env set N8N_REQUEST_WEBHOOK_URL http://localhost:5678/webhook/lendloop-loan-events
npx convex env set N8N_WEBHOOK_SECRET <random hex>          # Convex -> n8n
npx convex env set N8N_CALLBACK_SECRET <random hex>         # n8n -> Convex
```

Generate secrets with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

**4. n8n.**

```bash
cp .env.n8n.example .env.n8n.local   # same two secrets as above + CONVEX_SITE_URL
                                     # (local Convex from Docker: http://host.docker.internal:3211)
docker compose up -d
docker compose exec n8n n8n import:workflow --separate --input=/workflows
```

Then:
1. Open http://localhost:5678 and create the local owner account.
2. Activate the three **LendLoop -** workflows. The error handler is linked from the other two in their settings.

**5. App.**

```bash
npx convex run seed:demo   # optional: 2 neighbors, 5 tools, 1 overdue loan, 1 pending request
npm run dev                # http://localhost:3000
```

To try both sides of a loan, sign up twice: use a normal window and a private one.

**Tests:** `npm test` (10 tests, Vitest + `convex-test`, running the real Convex functions) and `npm run typecheck`.

## Verified end to end

On top of the unit tests, the full loop was run locally against Convex and n8n 2.50.9. `docker-compose.yml` pins that version.

- **Webhook signatures.** Unsigned and wrongly signed calls to the n8n webhook get `401`. Unsigned calls to Convex's `/n8n/*` endpoints get `401` too.
- **One loan, end to end.** I listed a tool, then requested, approved and returned it. Each step produced one outbox row, delivered on the first attempt. n8n wrote back three notifications, and the loan shows "Bob Lender notified: new request", "Cara Borrower notified: approved" and "Cara Borrower notified: returned".
- **Overdue reminders.**
  - Running the overdue workflow reminded the seeded late borrower and wrote the status back.
  - Running it again the same day found nothing to send, and there was still exactly one reminder event.
- **Error workflow.** A validly signed event of an unknown type failed the workflow. The error workflow then posted a `workflow_error` event, which appears under **Admin → Automation health** with the failing node and message (screenshot above).

![Admin: all loans with their automation activity](docs/screenshots/admin-loans-activity.jpg)

## Environment variables

| Name | Where | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_CONVEX_SITE_URL`, `CONVEX_DEPLOYMENT` | `.env.local` | Written by `npx convex dev` |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | `.env.local` | Clerk keys (the secret key stays server-side in Next) |
| `CLERK_JWT_ISSUER_DOMAIN` | Convex env | Which Clerk instance's JWTs Convex accepts |
| `ADMIN_EMAILS` | Convex env | Admin allowlist. Roles are never set from the client |
| `N8N_REQUEST_WEBHOOK_URL` | Convex env | n8n webhook for loan events |
| `N8N_WEBHOOK_SECRET` | Convex env | HMAC key Convex uses to sign webhooks to n8n |
| `N8N_CALLBACK_SECRET` | Convex env | HMAC key Convex uses to verify calls from n8n |
| `LENDLOOP_WEBHOOK_SECRET`, `LENDLOOP_CALLBACK_SECRET`, `CONVEX_SITE_URL` | `.env.n8n.local` → n8n container env | The same two secrets on the n8n side, read in workflows as `$env.*` |

All `.env*` files except the two `*.example` files are git-ignored.

## Architecture

```
 Browser (Next.js + Clerk UI)
   │  Clerk session → "convex" JWT on every Convex call
   ▼
 Convex ── queries/mutations: auth + RBAC checked inside every function
   │  mutation writes the loan change + an outbox row + schedules delivery (one transaction)
   │
   ├─► notifications.deliver (action) ── HMAC-signed POST ──► n8n "Loan event notifications"
   │      retries 30s/1m/2m/4m, then "failed"            verify signature + freshness → 202
   │      (visible in Admin → Automation health)           compose → send (mock email) → signed write-back
   │                                                                                        │
   ◄────────────────────── POST /n8n/automation-events (signed, idempotent) ◄──────────────┘
   │
   ◄── GET /n8n/overdue-loans (signed) ◄── n8n "Daily overdue reminders" (09:00 UTC daily)
   │                                         split per loan → remind → signed write-back
   │
   ◄── POST /n8n/automation-events ◄── n8n "Error handler" (errorWorkflow of both workflows)
```

**Data model** (`convex/schema.ts`):
- `users`: Clerk token identifier, name, email, `role`, `trustedLender`.
- `tools`: owner, name, category, condition, description.
- `loans`: tool, a snapshot of the tool name, lender, borrower, date range, and status `pending → approved | declined | cancelled → returned`.
- `outbox`: one row per Convex→n8n event, with delivery status and attempts.
- `automationEvents`: what n8n reported back, unique by `idempotencyKey`.

Availability comes only from approved loans:
- A tool is **on loan** if an approved loan has started.
- It is **reserved** if one is upcoming.
- Otherwise it is **available**.

Pending requests never block anyone. Approving one auto-declines the pending requests it clashes with, and those borrowers are notified.

## Roles and access control

Everything is enforced in Convex functions. The UI only hides what you can't do.

- **Identity comes from the verified JWT** (`ctx.auth.getUserIdentity()`), never from function arguments. `requireUser` / `requireAdmin` in `convex/lib/auth.ts` run first in every non-public function.
- **Admin is an allowlist** (`ADMIN_EMAILS`), applied server-side when the user row is synced. A client can't promote itself.
- **Users:**
  - Only the owner edits a listing.
  - The owner or an admin removes it. An owner can't delete a tool that's out on loan; an admin can, as moderation, which cancels open requests and notifies the borrowers.
  - Only the lender approves, declines or marks a loan returned. Admins can also mark returned.
  - Only the borrower cancels their own pending request.
  - You can't borrow your own tool or double-book approved dates.
- **Admins:** remove any listing, see every loan, toggle Trusted Lender, and see integration health, with a retry button for failed notifications.
- **The public query** returns only `{ name, category }` for tools that are free right now.

## Integration design (n8n)

**Signing, in both directions.**
- Headers: `X-LendLoop-Timestamp` (unix seconds) and `X-LendLoop-Signature: v1=hex(HMAC-SHA256(secret, "<timestamp>.<raw body>"))`. For the GET endpoint, the signed body is the request path.
- Receivers recompute the HMAC over the **raw** bytes and compare in constant time. They reject anything more than 5 minutes old, which closes the replay window.
- Each direction has its own secret, so a leaked n8n-side key can't forge Convex's webhooks, and the reverse.

**Delivery (Convex → n8n): transactional outbox.**
- A mutation that changes a loan inserts an `outbox` row and schedules `notifications.deliver` in the same transaction. A status change can't happen without its notification being queued.
- Delivery retries with exponential backoff, five attempts in total. Then it's marked `failed` and shows up in **Admin → Automation health**, with a Retry button.
- n8n acknowledges with `202` as soon as the signature checks out, then does the work.

**Write-backs (n8n → Convex) are idempotent.**
- Every write-back carries an `idempotencyKey`: `notify:<eventId>` for notifications, `overdue:<loanId>:<day>` for reminders, `error:<workflowId>:<executionId>` for errors.
- `recordEvent` stores each key once. Retries and re-runs return `{ duplicate: true }`.
- A later `sent` may upgrade an earlier `failed` for the same key, never the reverse.
- The overdue endpoint skips loans already reminded today. Re-running the daily workflow doesn't send a second reminder.

**Failure handling.**
- HTTP and send nodes retry 3× with 2 s between tries.
- A failed send doesn't stop the batch. It's written back as `failed` for that loan.
- Anything that still errors fires the **Error handler** workflow. It logs the failure and posts a `workflow_error` event to Convex, so failed runs show in the admin view instead of failing silently.

**Notifications are mocked.** Spec-allowed: the "Send … (mock email)" Code nodes log the message. Swapping in Send Email, Slack or Discord changes only that node.

## Security and data-minimization decisions

- **Secrets:** they live only in Convex env and n8n's container env. Workflows reference them as `{{ $env.LENDLOOP_… }}`, so the exported JSON contains no secret. `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` is set explicitly for that reason.
- **Webhook payload to n8n:**
  - It carries the recipient's name and email (needed to notify them), the other party's **first name only**, the tool name, dates and status.
  - It does not carry user IDs, token identifiers, descriptions, or the other party's email. A test asserts the lender's payload never contains the borrower's email.
- **Overdue endpoint:** it returns the borrower's name and email, the tool name and the end date. The lender isn't needed for a reminder, so they aren't included.
- **Public page:** tool name and category only, no owner, condition or dates.
- **Logs:** the mock sender logs a masked address. n8n execution data is pruned after 14 days, because it contains recipient emails.
- **Input validation:** server-side text length limits, strict date checks (real calendar dates, no past start, at most 30 days), and payload size and shape checks on HTTP endpoints. Errors are `ConvexError`s with user-safe messages.
- **Demo seeding:** `seed:demo` is an `internalMutation`, so it can't be called from the browser.

## Tests

`tests/lendloop.test.ts` runs the real Convex functions in `convex-test`. It covers:
- Owner-only edits.
- Owner or admin removal.
- Admin-only functions rejecting regular and anonymous users.
- Public-list minimization.
- Borrowing rules: own tool, invalid dates, lender-only decisions, auto-declining clashes, lender-only returns.
- Signed webhook delivery with a minimal payload.
- Retry-then-fail.
- Rejection of unsigned, wrongly signed and stale requests.
- The overdue endpoint and idempotent write-backs.

## Production

See [PRODUCTION.md](./PRODUCTION.md).

## How this was built

This was built with an AI coding agent (Claude Code), which Fluence's brief allows. The design calls are documented above, and so are the tests that check them:
- outbox plus scheduled delivery
- per-direction HMAC secrets
- day-scoped reminder keys
- allowlisted admins
