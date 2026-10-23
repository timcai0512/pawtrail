/* Stripe helpers — plain REST calls, no SDK needed in Workers */

export const STRIPE_API = 'https://api.stripe.com/v1';

export function stripeEnabled(env) {
  const key = env.STRIPE_SECRET_KEY || '';
  return /^sk_(live|test)_/.test(key) && String(env.DEMO_MODE) !== 'true';
}

/* POST form-encoded to Stripe */
export async function stripePost(env, path, params) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    body.set(k, String(v));
  }
  const res = await fetch(STRIPE_API + path, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + env.STRIPE_SECRET_KEY,
      'content-type': 'application/x-www-form-urlencoded',
      'idempotency-key': params['idempotency-key'] || crypto.randomUUID(),
    },
    body: body.toString(),
  });
  const data = await res.json();
  if (!res.ok) {
    const msg = data?.error?.message || `Stripe error ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

/* Build a hosted Checkout Session. Prices come from the server-side catalog. */
export async function createCheckoutSession(env, {
  items, orderNumber, shippingCents, discountCents, siteUrl, draftId, cartSignature,
}) {
  const params = {
    mode: 'payment',
    success_url: `${siteUrl}/success/?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl}/cart/`,
    billing_address_collection: 'auto',
    'shipping_address_collection[allowed_countries][0]': 'US',
    'metadata[order_number]': orderNumber,
    'metadata[draft_id]': draftId ?? '',
    'metadata[cart]': cartSignature || '',
    'payment_intent_data[metadata][order_number]': orderNumber,
  };

  items.forEach((it, i) => {
    const p = `line_items[${i}]`;
    params[`${p}[quantity]`] = it.qty;
    params[`${p}[price_data][currency]`] = 'usd';
    params[`${p}[price_data][unit_amount]`] = it.unit_price_cents;
    params[`${p}[price_data][product_data][name]`] = it.title;
    if (it.variant) params[`${p}[price_data][product_data][description]`] = it.variant.slice(0, 200);
  });

  let idx = items.length;
  if (shippingCents > 0) {
    params[`line_items[${idx}][quantity]`] = 1;
    params[`line_items[${idx}][price_data][currency]`] = 'usd';
    params[`line_items[${idx}][price_data][unit_amount]`] = shippingCents;
    params[`line_items[${idx}][price_data][product_data][name]`] = 'Shipping';
    idx += 1;
  }
  if (discountCents > 0) {
    /* Stripe has no negative line item; fold the discount into metadata and
       apply it as a coupon if you create matching coupon objects in Stripe. */
    params['metadata[discount_cents]'] = discountCents;
  }

  const session = await stripePost(env, '/checkout/sessions', params);
  return session;
}

/* Verify the Stripe-Signature header (t=...,v1=...) */
export async function verifyWebhook(env, rawBody, header) {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !header) return null;
  const parts = header.split(',').map((s) => s.trim());
  const ts = (parts.find((p) => p.startsWith('t=')) || '').slice(2);
  const sig = (parts.find((p) => p.startsWith('v1=')) || '').slice(3);
  if (!ts || !sig) return null;

  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`));
  const hex = Array.from(new Uint8Array(mac)).map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff !== 0) return null;

  /* Replay window: 5 minutes */
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return null;

  try { return JSON.parse(rawBody); } catch { return null; }
}

export async function sendOrderEmail(env, order) {
  /* Optional: wire up Resend (3000 free emails/month) or Cloudflare Email Routing. */
  const key = env.RESEND_API_KEY;
  if (!key) return false;
  const lines = (order.items || [])
    .map((i) => `<li>${i.qty} × ${escapeHtml(i.title)}${i.variant ? ' (' + escapeHtml(i.variant) + ')' : ''}</li>`)
    .join('');
  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: `${env.STORE_NAME || 'Paw & Trail'} <orders@${(env.SITE_URL || 'pawtrail.com').replace(/^https?:\/\//, '')}>`,
        to: [order.email],
        subject: `Order ${order.order_number} confirmed`,
        html: `<h2>Thanks — order ${escapeHtml(order.order_number)} is confirmed.</h2>
               <p>Total: $${(order.total_cents / 100).toFixed(2)}</p><ul>${lines}</ul>
               <p>We'll email tracking as soon as it ships.</p>`,
      }),
    });
    return true;
  } catch { return false; }
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
