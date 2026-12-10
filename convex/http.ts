// HTTP endpoints called by n8n. Every request must carry a valid HMAC
// signature (N8N_CALLBACK_SECRET) with a fresh timestamp; anything else gets
// 401 before any data is read.

import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verify } from "./lib/signing";

const http = httpRouter();

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function authorize(request: Request, signedBody: string) {
  return verify(
    process.env.N8N_CALLBACK_SECRET,
    signedBody,
    request.headers.get(TIMESTAMP_HEADER),
    request.headers.get(SIGNATURE_HEADER),
  );
}

/** GET requests have no body, so the signed string is the request path. */
http.route({
  path: "/n8n/overdue-loans",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authorize(request, new URL(request.url).pathname);
    if (!auth.ok) return json(401, { error: auth.reason });
    return json(200, await ctx.runQuery(internal.automation.overdueLoans, {}));
  }),
});

const KINDS = new Set(["request_notification", "overdue_reminder", "workflow_error"]);
const STATUSES = new Set(["sent", "failed"]);

http.route({
  path: "/n8n/automation-events",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const raw = await request.text();
    if (raw.length > 10_000) return json(413, { error: "payload too large" });
    const auth = await authorize(request, raw);
    if (!auth.ok) return json(401, { error: auth.reason });

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw);
    } catch {
      return json(400, { error: "invalid JSON" });
    }
    const { idempotencyKey, loanId, kind, status, detail, occurredAt } = body;
    if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 200) {
      return json(400, { error: "idempotencyKey must be a string of 8-200 characters" });
    }
    if (typeof kind !== "string" || !KINDS.has(kind)) return json(400, { error: "invalid kind" });
    if (typeof status !== "string" || !STATUSES.has(status)) return json(400, { error: "invalid status" });

    const result = await ctx.runMutation(internal.automation.recordEvent, {
      idempotencyKey,
      kind: kind as "request_notification" | "overdue_reminder" | "workflow_error",
      status: status as "sent" | "failed",
      loanId: typeof loanId === "string" ? loanId : undefined,
      detail: typeof detail === "string" ? detail : undefined,
      occurredAt: typeof occurredAt === "string" ? Date.parse(occurredAt) || undefined : undefined,
    });
    return json(result.ok ? 200 : 422, result);
  }),
});

export default http;
