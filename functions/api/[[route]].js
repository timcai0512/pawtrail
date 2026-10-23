/**
 * Wagwell API — single router mounted at /api/*
 * Pages Functions: functions/api/[[route]].js
 */

import { json, ok, fail, readJson, isEmail, clampInt, safeEqual, rateLimit, clientKey } from '../lib/http.js';
import {
  listProducts, getProduct, shippingFor, orderNumber, createOrder, findOrderBySession,
  findOrderForCustomer, listOrders, updateOrder, getCoupon, subscribe, FREE_SHIPPING_CENTS,
} from '../lib/store.js';
import { stripeEnabled, createCheckoutSession, verifyWebhook, sendOrderEmail } from '../lib/stripe.js';

const MAX_ITEMS = 12;
const MAX_QTY = 10;

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const seg = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const route = (seg[0] || '').toLowerCase();
  const sub = (seg[1] || '').toLowerCase();
  const ip = clientKey(request);

  try {
    /* ---------------------------------------------------------- catalog */
    if (route === 'products' && request.method === 'GET') {
      if (sub) {
        const p = await getProduct(env, sub);
        return p ? ok({ product: p }) : fail('Product not found', 404);
      }
      return ok({ products: await listProducts(env) });
    }

    /* --------------------------------------------------------- checkout */
    if (route === 'checkout' && request.method === 'POST') {
      if (!rateLimit('ck:' + ip, 12, 10 * 60 * 1000)) return fail('Too many attempts. Wait a few minutes.', 429);

      const body = await readJson(request);
      const rawItems = Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : [];
      if (!rawItems.length) return fail('Your cart is empty.');

      /* Prices are always recomputed server-side — never trust the client. */
      const items = [];
      for (const ri of rawItems) {
        const slug = String(ri.slug || '');
        const product = await getProduct(env, slug);
        if (!product) return fail(`We no longer sell "${slug}". Please refresh your cart.`);
        const qty = clampInt(ri.qty, 1, MAX_QTY, 1);
        if (product.stock > 0 && qty > product.stock) return fail(`Only ${product.stock} left of ${product.title}.`);
        items.push({
          slug, title: product.title, qty,
          variant: String(ri.variant || '').slice(0, 120),
          unit_price_cents: product.price,
          line_total_cents: product.price * qty,
          supplier_sku: product.supplierSku,
        });
      }

      const subtotal = items.reduce((s, i) => s + i.line_total_cents, 0);
      let discount = 0, couponRow = null;
      const code = String(body.coupon || '').trim().slice(0, 32);
      if (code) {
        couponRow = await getCoupon(env, code);
        if (!couponRow) return fail('That discount code is not valid.');
        if (subtotal < couponRow.min_subtotal_cents) {
          return fail(`That code needs a $${(couponRow.min_subtotal_cents / 100).toFixed(0)} subtotal.`);
        }
        if (couponRow.expires_at && new Date(couponRow.expires_at) < new Date()) return fail('That code has expired.');
        if (couponRow.max_uses && couponRow.used_count >= couponRow.max_uses) return fail('That code has been fully used.');
        discount = couponRow.kind === 'percent'
          ? Math.round(subtotal * couponRow.value / 100)
          : Math.min(subtotal, couponRow.value);
      }

      const shipping = shippingFor(subtotal - discount, env);
      const total = Math.max(0, subtotal - discount) + shipping;
      const number = orderNumber();
      const siteUrl = (env.SITE_URL || 'https://pawtrail.pages.dev').replace(/\/$/, '');

      /* No Stripe key yet? Run in demo mode: the order is recorded and we
         skip straight to the confirmation page. */
      if (!stripeEnabled(env)) {
        const order = await createOrder(env, {
          order_number: number, email: 'demo@pawtrail.local', status: 'paid',
          session_id: 'demo_' + number,
          subtotal_cents: subtotal, shipping_cents: shipping, discount_cents: discount,
          total_cents: total, coupon: code || '', items,
          notes: 'DEMO MODE — no payment was taken',
        });
        return ok({
          demo: true, order: order.order_number,
          url: `${siteUrl}/success/?order=${order.order_number}&session_id=demo_${number}`,
        });
      }

      /* Draft the order first so the webhook can fill in customer details. */
      const draft = await createOrder(env, {
        order_number: number, email: '', status: 'pending',
        subtotal_cents: subtotal, shipping_cents: shipping, discount_cents: discount,
        total_cents: total, coupon: code || '', items,
      });

      const priced = applyDiscount(items, discount);
      const session = await createCheckoutSession(env, {
        items: priced,
        orderNumber: number,
        shippingCents: shipping,
        discountCents: discount,
        siteUrl,
        draftId: draft.id ?? '',
        cartSignature: items.map((i) => `${i.slug}:${i.qty}`).join('|').slice(0, 400),
      });

      return ok({ url: session.url, sessionId: session.id, order: number });
    }

    /* -------------------------------------------------- stripe webhook */
    if (route === 'stripe' && sub === 'webhook' && request.method === 'POST') {
      const raw = await request.text();
      const event = await verifyWebhook(env, raw, request.headers.get('stripe-signature'));
      if (!event) return fail('Invalid signature', 400);

      if (event.type === 'checkout.session.completed') {
        const s = event.data.object;
        const meta = s.metadata || {};
        const draftId = Number(meta.draft_id);
        const details = s.customer_details || {};
        const addr = (s.shipping_details && s.shipping_details.address) || details.address || {};
        const email = details.email || s.customer_email || '';

        if (draftId && env.DB) {
          await env.DB.prepare(`
            UPDATE orders SET email = ?, status = 'paid', session_id = ?, payment_intent = ?,
              ship_name = ?, ship_line1 = ?, ship_line2 = ?, ship_city = ?, ship_state = ?,
              ship_zip = ?, ship_country = ?, phone = ?, total_cents = ?, updated_at = ?
            WHERE id = ? AND status = 'pending'
          `).bind(
            email, s.id, s.payment_intent || '', s.shipping_details?.name || details.name || '',
            addr.line1 || '', addr.line2 || '', addr.city || '', addr.state || '',
            addr.postal_code || '', addr.country || '', details.phone || '',
            s.amount_total ?? null, new Date().toISOString().slice(0, 19).replace('T', ' '), draftId
          ).run();

          if (env.DB && meta.coupon) {
            await env.DB.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE code = ?')
              .bind(meta.coupon).run();
          }

          const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(draftId).first();
          if (order) await sendOrderEmail(env, order);
        }

        await logEvent(env, 'checkout.session.completed', { id: s.id, order: meta.order_number });
      }

      if (event.type === 'charge.refunded' && env.DB) {
        const pi = event.data.object.payment_intent;
        await env.DB.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE payment_intent = ?')
          .bind('refunded', new Date().toISOString().slice(0, 19).replace('T', ' '), pi).run();
      }

      return ok({ received: true });
    }

    /* ------------------------------------------------------- subscribe */
    if (route === 'subscribe' && request.method === 'POST') {
      if (!rateLimit('sb:' + ip, 6, 10 * 60 * 1000)) return fail('Slow down a moment.', 429);
      const body = await readJson(request, 2000);
      const email = String(body.email || '').trim().toLowerCase();
      if (!isEmail(email)) return fail('Please enter a valid email address.');
      await subscribe(env, email, String(body.source || 'footer').slice(0, 40));
      return ok({ email });
    }

    /* ------------------------------------------- save cart (abandonment) */
    if (route === 'cart' && request.method === 'POST') {
      if (!rateLimit('ct:' + ip, 20, 10 * 60 * 1000)) return fail('Slow down a moment.', 429);
      const body = await readJson(request, 8000);
      const email = String(body.email || '').trim().toLowerCase();
      if (!isEmail(email)) return fail('Please enter a valid email address.');
      const items = Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : [];
      if (env.DB) {
        await env.DB.prepare('INSERT INTO abandoned_carts (email, payload) VALUES (?, ?)')
          .bind(email, JSON.stringify({ items, ts: Date.now() }).slice(0, 4000)).run();
      }
      return ok({ saved: true });
    }

    /* ---------------------------------------------------------- coupon */
    if (route === 'coupon' && request.method === 'POST') {
      const body = await readJson(request, 2000);
      const code = String(body.code || '').trim().slice(0, 32);
      const subtotal = clampInt(body.subtotal, 0, 100000000, 0);
      const row = await getCoupon(env, code);
      if (!row) return fail('That code is not valid.');
      if (subtotal < row.min_subtotal_cents) return fail(`Spend $${(row.min_subtotal_cents / 100).toFixed(0)}+ to use that code.`);
      if (row.expires_at && new Date(row.expires_at) < new Date()) return fail('That code has expired.');
      if (row.max_uses && row.used_count >= row.max_uses) return fail('That code has been fully used.');
      const discount = row.kind === 'percent' ? Math.round(subtotal * row.value / 100) : Math.min(subtotal, row.value);
      return ok({
        code: row.code, discountCents: discount,
        label: row.kind === 'percent' ? `${row.value}% off` : `$${(row.value / 100).toFixed(0)} off`,
      });
    }

    /* --------------------------------------------------- order lookups */
    if (route === 'order' && request.method === 'GET') {
      const sid = url.searchParams.get('session_id') || '';
      if (!sid || sid.length > 200) return fail('Missing session', 400);
      const order = await findOrderBySession(env, sid);
      return order ? ok({ order: publicOrder(order) }) : fail('Order not found yet', 404);
    }

    if (route === 'order' && sub === 'lookup' && request.method === 'POST') {
      if (!rateLimit('lk:' + ip, 15, 10 * 60 * 1000)) return fail('Too many lookups. Wait a few minutes.', 429);
      const body = await readJson(request, 2000);
      const email = String(body.email || '').trim().toLowerCase();
      const number = String(body.order || '').trim().toUpperCase();
      if (!isEmail(email)) return fail('Please enter a valid email address.');
      if (!/^PT-\d{4}-\d{4}$/.test(number)) return fail('Order numbers look like PT-2510-4821.');
      const order = await findOrderForCustomer(env, email, number);
      return order ? ok({ order: publicOrder(order) }) : fail('No order matches that number and email.');
    }

    /* ----------------------------------------------------------- admin */
    if (route === 'admin') {
      const token = request.headers.get('x-admin-token') || '';
      if (!env.ADMIN_TOKEN) return fail('ADMIN_TOKEN is not configured on this deployment.', 503);
      if (!(await safeEqual(token, env.ADMIN_TOKEN))) return fail('Unauthorized', 401);

      if (sub === 'orders' && request.method === 'GET') {
        const orders = await listOrders(env);
        const paid = orders.filter((o) => o.status === 'paid' || o.status === 'fulfilled' || o.status === 'shipped');
        const revenue = paid.reduce((s, o) => s + o.total_cents, 0);
        return ok({
          orders,
          summary: {
            orders: orders.length,
            revenue_cents: revenue,
            aov_cents: paid.length ? Math.round(revenue / paid.length) : 0,
            to_pack: orders.filter((o) => o.status === 'paid').length,
          },
        });
      }

      if (sub === 'carts' && request.method === 'GET') {
        if (!env.DB) return ok({ carts: [] });
        const res = await env.DB.prepare(
          'SELECT * FROM abandoned_carts WHERE recovered = 0 ORDER BY id DESC LIMIT 100'
        ).all();
        return ok({
          carts: (res.results || []).map((c) => {
            let payload = {};
            try { payload = JSON.parse(c.payload || '{}'); } catch { payload = {}; }
            return { id: c.id, email: c.email, created_at: c.created_at, items: payload.items || [] };
          }),
        });
      }

      if (sub === 'order' && request.method === 'POST') {
        const body = await readJson(request);
        const id = clampInt(body.id, 1, 1e9, 0);
        if (!id) return fail('Missing order id');

        if (body.pick) {
          const order = (await listOrders(env)).find((o) => o.id === id);
          if (!order) return fail('Order not found', 404);
          return ok({
            picking: (order.items || []).map((i) => `${i.qty}× ${i.supplier_sku || i.slug} — ${i.title}${i.variant ? ' [' + i.variant + ']' : ''}`).join('\n')
              + `\nShip to: ${order.ship_name} ${order.ship_line1} ${order.ship_line2} ${order.ship_city}, ${order.ship_state} ${order.ship_zip}`,
          });
        }

        const patch = {};
        if (body.status && ['paid', 'fulfilled', 'shipped', 'refunded', 'cancelled'].includes(body.status)) patch.status = body.status;
        if (body.tracking !== undefined) {
          const t = String(body.tracking).trim().slice(0, 80);
          patch.tracking_number = t;
          patch.status = t ? 'fulfilled' : (patch.status || 'paid');
          patch.carrier = guessCarrier(t);
          patch.tracking_url = trackingUrl(patch.carrier, t);
        }
        if (body.notes !== undefined) patch.notes = String(body.notes).slice(0, 1000);
        const row = await updateOrder(env, id, patch);
        return row ? ok({ order: row }) : fail('Order not found', 404);
      }

      return fail('Unknown admin route', 404);
    }

    /* --------------------------------------------------------- health */
    if (route === 'health') {
      return ok({
        stripe: stripeEnabled(env) ? 'live' : 'demo',
        database: env.DB ? 'd1' : 'catalog-fallback',
        freeShippingCents: Number(env.FREE_SHIPPING_THRESHOLD_CENTS || FREE_SHIPPING_CENTS),
      });
    }

    return fail('Not found', 404);
  } catch (err) {
    return json({ ok: false, error: err && err.message ? err.message : 'Unexpected error' }, 500);
  }
}

/* -------------------------------------------------------------- helpers */

function applyDiscount(items, discountCents) {
  if (!discountCents) return items;
  const sub = items.reduce((s, i) => s + i.line_total_cents, 0);
  if (!sub) return items;
  let remaining = discountCents;
  return items.map((it, idx) => {
    const share = idx === items.length - 1
      ? Math.min(remaining, it.line_total_cents)
      : Math.min(remaining, Math.round((it.line_total_cents / sub) * discountCents));
    remaining -= share;
    const unit = Math.max(0, Math.round((it.line_total_cents - share) / it.qty));
    return { ...it, unit_price_cents: unit };
  });
}

function publicOrder(o) {
  return {
    id: o.id, order_number: o.order_number, email: o.email, status: o.status,
    total_cents: o.total_cents, subtotal_cents: o.subtotal_cents,
    shipping_cents: o.shipping_cents, discount_cents: o.discount_cents,
    created_at: o.created_at, carrier: o.carrier, tracking_number: o.tracking_number,
    tracking_url: o.tracking_url,
    items: (o.items || []).map((i) => ({ title: i.title, qty: i.qty, variant: i.variant, slug: i.slug })),
  };
}

function guessCarrier(t) {
  if (/^1Z/i.test(t)) return 'UPS';
  if (/^\d{12,22}$/.test(t)) return 'FedEx';
  if (/^9\d{15,25}$/.test(t)) return 'USPS';
  return '';
}

function trackingUrl(carrier, t) {
  if (!t) return '';
  if (carrier === 'UPS') return `https://www.ups.com/track?tracknum=${encodeURIComponent(t)}`;
  if (carrier === 'FedEx') return `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(t)}`;
  if (carrier === 'USPS') return `https://tools.usps.com/go/TrackConfirmAction?qtc_tLabels1=${encodeURIComponent(t)}`;
  return '';
}

async function logEvent(env, type, payload) {
  if (!env.DB) return;
  try {
    await env.DB.prepare('INSERT INTO events (type, payload) VALUES (?, ?)')
      .bind(type, JSON.stringify(payload).slice(0, 2000)).run();
  } catch (e) { /* never fail the webhook on logging */ }
}
