/* Shared helpers for Wagwell Pages Functions */

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

export const ok = (data, headers) => json({ ok: true, ...data }, 200, headers);
export const fail = (msg, status = 400) => json({ ok: false, error: msg }, status);

export function methodGuard(request, allowed) {
  if (!allowed.includes(request.method)) {
    return json({ ok: false, error: 'Method not allowed' }, 405, { allow: allowed.join(', ') });
  }
  return null;
}

export async function readJson(request, maxBytes = 8000) {
  const text = await request.text();
  if (text.length > maxBytes) throw new Error('payload too large');
  try { return JSON.parse(text); } catch { throw new Error('invalid json'); }
}

export const isEmail = (s) => typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,80}$/.test(s) && s.length <= 200;
export const clampInt = (n, min, max, dflt) => {
  const v = Number.parseInt(n, 10);
  if (!Number.isFinite(v)) return dflt;
  return Math.max(min, Math.min(max, v));
};

/* Constant-time-ish string comparison (both are non-secret-length-bound) */
export async function safeEqual(a, b) {
  const ea = new TextEncoder().encode(String(a || ''));
  const eb = new TextEncoder().encode(String(b || ''));
  if (ea.length !== eb.length) return false;
  const ka = await crypto.subtle.importKey('raw', ea, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const kb = await crypto.subtle.importKey('raw', eb, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sa = await crypto.subtle.sign('HMAC', ka, new TextEncoder().encode('wagwell'));
  const sb = await crypto.subtle.sign('HMAC', kb, new TextEncoder().encode('wagwell'));
  const va = new Uint8Array(sa), vb = new Uint8Array(sb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

/* Rudimentary per-isolate rate limiter.
   Not bulletproof across isolates — pair it with Cloudflare WAF rules for production. */
const buckets = new Map();
export function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || now > b.reset) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  if (b.count >= limit) return false;
  b.count += 1;
  if (buckets.size > 5000) buckets.clear();
  return true;
}

export function clientKey(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
}

export function money(cents) { return (cents / 100).toFixed(2); }
