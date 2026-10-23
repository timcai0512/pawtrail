/* Data access. Uses D1 when bound, falls back to the generated catalog
   so the site works before you wire up the database. */

import { PRODUCTS, bySlug, STORE, CATEGORIES } from './catalog.js';

export const FREE_SHIPPING_CENTS = 1999;
export const FLAT_SHIPPING_CENTS = 595;

export function shippingFor(subtotal, env) {
  const free = Number(env?.FREE_SHIPPING_THRESHOLD_CENTS || FREE_SHIPPING_CENTS);
  const flat = Number(env?.FLAT_SHIPPING_CENTS || FLAT_SHIPPING_CENTS);
  return subtotal >= free || subtotal === 0 ? 0 : flat;
}

function parse(v, fallback) {
  if (v == null || v === '') return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
}

function rowToProduct(r) {
  return {
    slug: r.slug, title: r.title, subtitle: r.subtitle || '', category: r.category,
    price: r.price_cents, compareAt: r.compare_at_cents || 0,
    image: r.image || `/assets/img/${r.slug}.svg`,
    gallery: parse(r.gallery, [`/assets/img/${r.slug}.svg`]),
    options: parse(r.options, []), bullets: parse(r.bullets, []),
    description: r.description || '', specs: parse(r.specs, {}), faq: parse(r.faq, []),
    rating: r.rating || 0, reviews: r.reviews || 0, stock: r.stock || 0,
    weightOz: r.weight_oz || 0, supplierSku: r.supplier_sku || '', badge: r.badge || '',
  };
}

export async function listProducts(env) {
  if (env.DB) {
    try {
      const res = await env.DB.prepare(
        'SELECT * FROM products WHERE active = 1 ORDER BY featured DESC, price_cents ASC'
      ).all();
      if (res.results && res.results.length) return res.results.map(rowToProduct);
    } catch (e) { /* fall through to catalog */ }
  }
  return PRODUCTS;
}

export async function getProduct(env, slug) {
  if (!/^[a-z0-9-]{1,64}$/.test(String(slug || ''))) return null;
  if (env.DB) {
    try {
      const r = await env.DB.prepare('SELECT * FROM products WHERE slug = ? AND active = 1').bind(slug).first();
      if (r) return rowToProduct(r);
    } catch (e) { /* fall through */ }
  }
  return bySlug(slug);
}

/* ---- order numbering ---- */
export function orderNumber() {
  const d = new Date();
  const yy = String(d.getUTCFullYear()).slice(-2);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const rnd = String(Math.floor(Math.random() * 9000) + 1000);
  return `WW-${yy}${mm}-${rnd}`;
}

export async function createOrder(env, data) {
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const record = {
    id: null, order_number: data.order_number, session_id: data.session_id || null,
    payment_intent: data.payment_intent || null, email: data.email || '',
    status: data.status || 'paid',
    subtotal_cents: data.subtotal_cents, shipping_cents: data.shipping_cents,
    discount_cents: data.discount_cents || 0, total_cents: data.total_cents,
    currency: 'USD', coupon: data.coupon || '',
    ship_name: data.ship_name || '', ship_line1: data.ship_line1 || '', ship_line2: data.ship_line2 || '',
    ship_city: data.ship_city || '', ship_state: data.ship_state || '', ship_zip: data.ship_zip || '',
    ship_country: data.ship_country || '', phone: data.phone || '',
    carrier: data.carrier || '', tracking_number: data.tracking_number || '', tracking_url: data.tracking_url || '',
    warehouse_status: 'pending', notes: data.notes || '',
    created_at: now, updated_at: now, items: data.items || [],
  };

  if (!env.DB) return record;

  const res = await env.DB.prepare(`
    INSERT INTO orders (order_number, session_id, payment_intent, email, status,
      subtotal_cents, shipping_cents, discount_cents, total_cents, currency, coupon,
      ship_name, ship_line1, ship_line2, ship_city, ship_state, ship_zip, ship_country, phone,
      warehouse_status, notes, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    record.order_number, record.session_id, record.payment_intent, record.email, record.status,
    record.subtotal_cents, record.shipping_cents, record.discount_cents, record.total_cents,
    record.currency, record.coupon, record.ship_name, record.ship_line1, record.ship_line2,
    record.ship_city, record.ship_state, record.ship_zip, record.ship_country, record.phone,
    record.warehouse_status, record.notes, record.created_at, record.updated_at
  ).run();

  const id = res.meta?.last_row_id ?? res.results?.[0]?.id ?? null;
  record.id = id;

  for (const it of record.items) {
    await env.DB.prepare(`
      INSERT INTO order_items (order_id, slug, title, variant, qty, unit_price_cents, line_total_cents, supplier_sku)
      VALUES (?,?,?,?,?,?,?,?)
    `).bind(id, it.slug, it.title, it.variant || '', it.qty, it.unit_price_cents, it.line_total_cents, it.supplier_sku || '').run();

    await env.DB.prepare('UPDATE products SET stock = MAX(0, stock - ?) WHERE slug = ?')
      .bind(it.qty, it.slug).run();
  }
  return record;
}

export async function findOrderBySession(env, sessionId) {
  if (!env.DB) return null;
  const o = await env.DB.prepare('SELECT * FROM orders WHERE session_id = ?').bind(sessionId).first();
  if (!o) return null;
  const items = await env.DB.prepare('SELECT * FROM order_items WHERE order_id = ?').bind(o.id).all();
  return { ...o, items: items.results || [] };
}

export async function findOrderForCustomer(env, email, number) {
  if (!env.DB) return null;
  const o = await env.DB.prepare(
    'SELECT * FROM orders WHERE order_number = ? AND email = ? COLLATE NOCASE'
  ).bind(number, email).first();
  if (!o) return null;
  const items = await env.DB.prepare('SELECT * FROM order_items WHERE order_id = ?').bind(o.id).all();
  return { ...o, items: items.results || [] };
}

export async function listOrders(env, limit = 200) {
  if (!env.DB) return [];
  const res = await env.DB.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT ?').bind(limit).all();
  const out = [];
  for (const o of res.results || []) {
    const items = await env.DB.prepare('SELECT * FROM order_items WHERE order_id = ?').bind(o.id).all();
    out.push({ ...o, items: items.results || [] });
  }
  return out;
}

export async function updateOrder(env, id, patch) {
  if (!env.DB) return null;
  const sets = [], vals = [];
  const allowed = ['status', 'tracking_number', 'carrier', 'tracking_url', 'warehouse_status', 'notes', 'email'];
  for (const k of allowed) {
    if (patch[k] !== undefined) { sets.push(`${k} = ?`); vals.push(patch[k]); }
  }
  if (!sets.length) return null;
  sets.push('updated_at = ?');
  vals.push(new Date().toISOString().slice(0, 19).replace('T', ' '));
  vals.push(id);
  await env.DB.prepare(`UPDATE orders SET ${sets.join(', ')} WHERE id = ?`).bind(...vals).run();
  return env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
}

export async function getCoupon(env, code) {
  if (!env.DB || !code) return null;
  return env.DB.prepare(
    'SELECT * FROM coupons WHERE code = ? COLLATE NOCASE AND active = 1'
  ).bind(code).first();
}

export async function subscribe(env, email, source) {
  if (!env.DB) return true;
  await env.DB.prepare('INSERT OR IGNORE INTO subscribers (email, source) VALUES (?, ?)')
    .bind(email, source || 'footer').run();
  return true;
}

export { STORE, CATEGORIES };
