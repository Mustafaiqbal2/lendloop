// HMAC-SHA256 request signing shared by both directions of the n8n integration.
//
//   X-LendLoop-Timestamp: unix seconds
//   X-LendLoop-Signature: v1=<hex hmac(secret, `${timestamp}.${body}`)>
//
// The timestamp is inside the signed string, so a captured request can't be
// replayed later than the tolerance window. Uses Web Crypto (works in the
// Convex default runtime, n8n's Node runtime and the browser).

export const SIGNATURE_HEADER = "X-LendLoop-Signature";
export const TIMESTAMP_HEADER = "X-LendLoop-Timestamp";
export const TOLERANCE_SECONDS = 300;

const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sign(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)) {
  const signature = `v1=${await hmacHex(secret, `${timestamp}.${body}`)}`;
  return { timestamp: String(timestamp), signature };
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export async function verify(
  secret: string | undefined,
  body: string,
  timestamp: string | null,
  signature: string | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<VerifyResult> {
  if (!secret) return { ok: false, reason: "server secret not configured" };
  if (!timestamp || !signature) return { ok: false, reason: "missing signature headers" };
  const ts = Number(timestamp);
  if (!Number.isInteger(ts) || Math.abs(nowSeconds - ts) > TOLERANCE_SECONDS) {
    return { ok: false, reason: "timestamp outside tolerance" };
  }
  const expected = `v1=${await hmacHex(secret, `${timestamp}.${body}`)}`;
  return timingSafeEqual(expected, signature) ? { ok: true } : { ok: false, reason: "bad signature" };
}
