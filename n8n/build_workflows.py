"""Generates the n8n workflow JSON in n8n/workflows/.

Kept as a script so the three workflows stay consistent (same signing scheme,
same retry settings). Secrets are referenced as $env.* expressions only; no
secret value ever appears in the exported JSON.
"""
import json, uuid, pathlib

OUT = pathlib.Path(__file__).parent / "workflows"
ERROR_WF_ID = "lendloopErrors01"
RETRY = {"retryOnFail": True, "maxTries": 3, "waitBetweenTries": 2000}

def node(name, type_, version, pos, params, **extra):
    n = {"parameters": params, "id": str(uuid.uuid5(uuid.NAMESPACE_URL, f"lendloop/{name}")), "name": name,
         "type": type_, "typeVersion": version, "position": pos}
    n.update(extra)
    return n

def code(name, pos, js, mode="runOnceForAllItems", **extra):
    p = {"jsCode": js.strip()}
    if mode != "runOnceForAllItems":
        p["mode"] = mode
    return node(name, "n8n-nodes-base.code", 2, pos, p, **extra)

def hmac(name, pos, value_expr, secret_env, prop="hmac"):
    return node(name, "n8n-nodes-base.crypto", 1, pos, {
        "action": "hmac", "type": "SHA256", "value": value_expr, "dataPropertyName": prop,
        "secret": "={{ $env." + secret_env + " }}", "encoding": "hex"})

def write_back(name, pos):
    return node(name, "n8n-nodes-base.httpRequest", 4.2, pos, {
        "method": "POST",
        "url": "={{ $env.CONVEX_SITE_URL }}/n8n/automation-events",
        "sendHeaders": True,
        "headerParameters": {"parameters": [
            {"name": "X-LendLoop-Timestamp", "value": "={{ $json.timestamp }}"},
            {"name": "X-LendLoop-Signature", "value": "=v1={{ $json.hmac }}"}]},
        "sendBody": True, "contentType": "raw", "rawContentType": "application/json",
        "body": "={{ $json.body }}",
        "options": {"timeout": 10000}}, **RETRY)

def connect(*chain):
    c = {}
    for a, b in zip(chain, chain[1:]):
        c.setdefault(a, {"main": [[]]})["main"][0].append({"node": b, "type": "main", "index": 0})
    return c

def merge(*conns):
    out = {}
    for c in conns:
        for k, v in c.items():
            if k in out:
                for i, branch in enumerate(v["main"]):
                    while len(out[k]["main"]) <= i: out[k]["main"].append([])
                    out[k]["main"][i].extend(branch)
            else:
                out[k] = json.loads(json.dumps(v))
    return out

def workflow(id_, name, nodes, connections, error_wf=True):
    settings = {"executionOrder": "v1", "saveDataErrorExecution": "all", "saveDataSuccessExecution": "all"}
    if error_wf:
        settings["errorWorkflow"] = ERROR_WF_ID
    return {"id": id_, "name": name, "nodes": nodes, "connections": connections, "settings": settings,
            "active": False, "pinData": {}, "meta": {"templateCredsSetupCompleted": True}, "tags": []}

BUILD_WRITE_BACK = r"""
// Build the signed write-back for Convex. Same idempotencyKey on every retry,
// so Convex stores the event once no matter how often this runs.
const now = Math.floor(Date.now() / 1000);
return $input.all().map((item) => {
  const body = JSON.stringify({
    idempotencyKey: item.json.idempotencyKey,
    loanId: item.json.loanId,
    kind: item.json.kind,
    status: item.json.error ? 'failed' : 'sent',
    detail: item.json.error ? String(item.json.error).slice(0, 300) : `${item.json.channel} to ${item.json.toMasked}`,
    occurredAt: new Date().toISOString(),
  });
  return { json: { body, timestamp: String(now), toSign: `${now}.${body}` } };
});
"""

SEND_MOCK = r"""
// Mock delivery channel: logs the message instead of sending real email.
// Swap this node for Send Email / Slack / Discord; nothing else changes.
// Errors are routed on (onError: continueRegularOutput) and written back as 'failed'.
return $input.all().map((item) => {
  const m = item.json;
  if (!m.to || !m.to.includes('@')) throw new Error(`No valid recipient for loan ${m.loanId}`);
  console.log(`[LendLoop mock ${m.channel}] to=${m.to} subject="${m.subject}"`);
  const [user, domain] = m.to.split('@');
  return { json: { ...m, toMasked: `${user.slice(0, 2)}***@${domain}`, sentAt: new Date().toISOString() } };
});
"""

# ---------- Workflow 1: request notifications (Convex -> n8n webhook) ----------
w1_nodes = [
    node("Loan event webhook", "n8n-nodes-base.webhook", 2, [0, 300], {
        "httpMethod": "POST", "path": "lendloop-loan-events", "responseMode": "responseNode",
        "options": {"rawBody": True}}, webhookId=str(uuid.uuid5(uuid.NAMESPACE_URL, "lendloop/webhook/loan-events"))),
    code("Read raw body", [220, 300], r"""
// The signature covers the exact bytes Convex sent, so verify against the raw
// body, not a re-serialized copy of the parsed JSON.
const out = [];
const items = $input.all();
for (let i = 0; i < items.length; i++) {
  const buf = await this.helpers.getBinaryDataBuffer(i, 'data');
  const raw = buf.toString('utf8');
  const h = items[i].json.headers || {};
  out.push({ json: {
    raw,
    timestamp: h['x-lendloop-timestamp'] || '',
    signature: h['x-lendloop-signature'] || '',
    toSign: `${h['x-lendloop-timestamp'] || ''}.${raw}`,
  } });
}
return out;
"""),
    hmac("HMAC (webhook secret)", [440, 300], "={{ $json.toSign }}", "LENDLOOP_WEBHOOK_SECRET", prop="expected"),
    code("Check signature + freshness", [660, 300], r"""
// Constant-time compare, and reject anything older than 5 minutes (replay window).
const TOLERANCE = 300;
return $input.all().map((item) => {
  const { signature, expected, timestamp, raw } = item.json;
  const want = `v1=${expected}`;
  const got = String(signature);
  let diff = want.length === got.length ? 0 : 1;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ (got.charCodeAt(i) || 0);
  const fresh = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) <= TOLERANCE;
  const valid = diff === 0 && fresh;
  return { json: { valid, reason: valid ? null : (fresh ? 'bad signature' : 'stale or missing timestamp'), payload: valid ? JSON.parse(raw) : null } };
});
"""),
    node("Signature valid?", "n8n-nodes-base.if", 2, [880, 300], {
        "conditions": {"options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict"},
                       "conditions": [{"id": "valid", "leftValue": "={{ $json.valid }}", "rightValue": True,
                                       "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
                       "combinator": "and"}, "options": {}}),
    node("Reject (401)", "n8n-nodes-base.respondToWebhook", 1.1, [1100, 420], {
        "respondWith": "json", "responseBody": "={{ { error: $json.reason } }}", "options": {"responseCode": 401}}),
    node("Acknowledge (202)", "n8n-nodes-base.respondToWebhook", 1.1, [1100, 200], {
        "respondWith": "json", "responseBody": "={{ { received: $json.payload.eventId } }}", "options": {"responseCode": 202}}),
    code("Compose notification", [1320, 200], r"""
// Uses only what the message needs: recipient name + email, the other party's
// first name, tool name and dates.
const TEXT = {
  'loan.requested': (p) => [`${p.otherParty.firstName} wants to borrow your ${p.loan.toolName}`, `${p.otherParty.firstName} asked to borrow your ${p.loan.toolName} from ${p.loan.startDate} to ${p.loan.endDate}. Approve or decline it in LendLoop.`],
  'loan.approved': (p) => [`Approved: ${p.loan.toolName}`, `${p.otherParty.firstName} approved your request for the ${p.loan.toolName} (${p.loan.startDate} to ${p.loan.endDate}).`],
  'loan.declined': (p) => [`Request declined: ${p.loan.toolName}`, `Your request for the ${p.loan.toolName} (${p.loan.startDate} to ${p.loan.endDate}) was declined.`],
  'loan.cancelled': (p) => [`Request cancelled: ${p.loan.toolName}`, `The request for the ${p.loan.toolName} (${p.loan.startDate} to ${p.loan.endDate}) was cancelled.`],
  'loan.returned': (p) => [`Returned: ${p.loan.toolName}`, `${p.otherParty.firstName} marked the ${p.loan.toolName} as returned. Thanks for borrowing responsibly.`],
};
return $input.all().map((item) => {
  const p = item.json.payload;
  const compose = TEXT[p.type];
  if (!compose) throw new Error(`Unknown event type ${p.type}`);
  const [subject, text] = compose(p);
  return { json: {
    channel: 'mock-email', to: p.recipient.email, subject, text: `Hi ${p.recipient.name.split(' ')[0]},\n\n${text}`,
    loanId: p.loan.id, kind: 'request_notification', idempotencyKey: `notify:${p.eventId}`,
  } };
});
"""),
    code("Send notification (mock email)", [1540, 200], SEND_MOCK, onError="continueRegularOutput", **RETRY),
    code("Build write-back", [1760, 200], BUILD_WRITE_BACK),
    hmac("HMAC (callback secret)", [1980, 200], "={{ $json.toSign }}", "LENDLOOP_CALLBACK_SECRET"),
    write_back("Report to Convex", [2200, 200]),
]
w1_conn = merge(
    connect("Loan event webhook", "Read raw body", "HMAC (webhook secret)", "Check signature + freshness", "Signature valid?"),
    {"Signature valid?": {"main": [[{"node": "Acknowledge (202)", "type": "main", "index": 0}],
                                   [{"node": "Reject (401)", "type": "main", "index": 0}]]}},
    connect("Acknowledge (202)", "Compose notification", "Send notification (mock email)", "Build write-back",
            "HMAC (callback secret)", "Report to Convex"),
)

# ---------- Workflow 2: daily overdue reminders (n8n -> Convex) ----------
w2_nodes = [
    node("Every day at 09:00", "n8n-nodes-base.scheduleTrigger", 1.2, [0, 200], {
        "rule": {"interval": [{"field": "days", "triggerAtHour": 9}]}}),
    node("Run now (manual)", "n8n-nodes-base.manualTrigger", 1, [0, 400], {}),
    code("Sign request", [220, 300], r"""
// GET has no body, so the signed string is `${timestamp}.${path}`.
const path = '/n8n/overdue-loans';
const timestamp = String(Math.floor(Date.now() / 1000));
return [{ json: { path, timestamp, toSign: `${timestamp}.${path}` } }];
"""),
    hmac("HMAC (callback secret) ", [440, 300], "={{ $json.toSign }}", "LENDLOOP_CALLBACK_SECRET"),
    node("Fetch overdue loans", "n8n-nodes-base.httpRequest", 4.2, [660, 300], {
        "method": "GET", "url": "={{ $env.CONVEX_SITE_URL }}{{ $json.path }}",
        "sendHeaders": True,
        "headerParameters": {"parameters": [
            {"name": "X-LendLoop-Timestamp", "value": "={{ $json.timestamp }}"},
            {"name": "X-LendLoop-Signature", "value": "=v1={{ $json.hmac }}"}]},
        "options": {"timeout": 10000}}, **RETRY),
    node("One item per loan", "n8n-nodes-base.splitOut", 1, [880, 300], {"fieldToSplitOut": "loans", "options": {}}),
    code("Compose reminder", [1100, 300], r"""
// Only the borrower's name + email, the tool and how late it is.
return $input.all().map((item) => {
  const l = item.json;
  const days = l.daysOverdue === 1 ? '1 day' : `${l.daysOverdue} days`;
  return { json: {
    channel: 'mock-email', to: l.borrower.email,
    subject: `Reminder: please return the ${l.toolName}`,
    text: `Hi ${l.borrower.name.split(' ')[0]},\n\nThe ${l.toolName} was due back on ${l.endDate} (${days} ago). Please return it or message the lender to arrange a new date.`,
    loanId: l.loanId, kind: 'overdue_reminder', idempotencyKey: l.reminderKey,
  } };
});
"""),
    code("Send reminder (mock email)", [1320, 300], SEND_MOCK, onError="continueRegularOutput", **RETRY),
    code("Build write-back ", [1540, 300], BUILD_WRITE_BACK),
    hmac("HMAC (callback secret)  ", [1760, 300], "={{ $json.toSign }}", "LENDLOOP_CALLBACK_SECRET"),
    write_back("Write reminder status to Convex", [1980, 300]),
]
w2_conn = merge(
    connect("Every day at 09:00", "Sign request"),
    connect("Run now (manual)", "Sign request", "HMAC (callback secret) ", "Fetch overdue loans", "One item per loan",
            "Compose reminder", "Send reminder (mock email)", "Build write-back ", "HMAC (callback secret)  ",
            "Write reminder status to Convex"),
)

# ---------- Workflow 3: error handler ----------
w3_nodes = [
    node("On workflow error", "n8n-nodes-base.errorTrigger", 1, [0, 300], {}),
    code("Describe failure", [220, 300], r"""
// Make failed runs visible in the app's admin view, not just in n8n's log.
const e = $input.first().json;
const execId = e.execution?.id ?? `trigger-${Date.now()}`;
const workflowId = e.workflow?.id ?? 'unknown';
const detail = `${e.workflow?.name ?? 'workflow'} failed at "${e.execution?.lastNodeExecuted ?? e.trigger?.error?.node?.name ?? '?'}": ${e.execution?.error?.message ?? e.trigger?.error?.message ?? 'unknown error'}`;
console.error(`[LendLoop] ${detail}`);
const body = JSON.stringify({ idempotencyKey: `error:${workflowId}:${execId}`, kind: 'workflow_error', status: 'failed', detail: detail.slice(0, 450), occurredAt: new Date().toISOString() });
const timestamp = String(Math.floor(Date.now() / 1000));
return [{ json: { body, timestamp, toSign: `${timestamp}.${body}` } }];
"""),
    hmac("HMAC (callback secret)", [440, 300], "={{ $json.toSign }}", "LENDLOOP_CALLBACK_SECRET"),
    write_back("Report error to Convex", [660, 300]),
]
w3_conn = connect("On workflow error", "Describe failure", "HMAC (callback secret)", "Report error to Convex")

OUT.mkdir(exist_ok=True)
for fname, wf in [
    ("01-loan-event-notifications.json", workflow("lendloopNotify01", "LendLoop - Loan event notifications", w1_nodes, w1_conn)),
    ("02-overdue-reminders.json", workflow("lendloopOverdue1", "LendLoop - Daily overdue reminders", w2_nodes, w2_conn)),
    ("03-error-handler.json", workflow(ERROR_WF_ID, "LendLoop - Error handler", w3_nodes, w3_conn, error_wf=False)),
]:
    (OUT / fname).write_text(json.dumps(wf, indent=2) + "\n", encoding="utf-8")
    print("wrote", fname)
