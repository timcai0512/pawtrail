#!/usr/bin/env node
/**
 * Local preview that behaves like Cloudflare Pages:
 *   - serves public/ statically (pretty URLs, /product/<slug>/ -> index.html)
 *   - mounts functions/api/[[route]].js at /api/*
 *   - exposes a D1-compatible binding backed by node:sqlite
 *
 * Use this when `wrangler pages dev` cannot run in your sandbox (Node's built-in
 * undici allocates a large WASM memory on first Request/Response use, which fails
 * when ulimit -v is capped). We install tiny Request/Response/Headers shims so the
 * real Functions code can be exercised unchanged.
 *
 * This file is a development convenience only. Production runs on real
 * Cloudflare Pages + D1, where the platform provides these globals.
 *
 *   node --experimental-sqlite scripts/dev-server.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 8788);
const DB_PATH = process.env.LOCAL_DB || ':memory:';

/* ------------------------------------------- minimal fetch-global shims -- */
class MiniHeaders {
  constructor(init) {
    this.map = new Map();
    const add = (k, v) => this.map.set(String(k).toLowerCase(), String(v));
    if (init instanceof MiniHeaders) for (const [k, v] of init.map) add(k, v);
    else if (Array.isArray(init)) for (const [k, v] of init) add(k, v);
    else if (init && typeof init === 'object') for (const [k, v] of Object.entries(init)) add(k, v);
  }
  get(k) { const v = this.map.get(String(k).toLowerCase()); return v === undefined ? null : v; }
  set(k, v) { this.map.set(String(k).toLowerCase(), String(v)); }
  has(k) { return this.map.has(String(k).toLowerCase()); }
  entries() { return this.map.entries(); }
  [Symbol.iterator]() { return this.map.entries(); }
}

class MiniResponse {
  constructor(body, init = {}) {
    this._body = body == null ? '' : String(body);
    this.status = init.status || 200;
    this.headers = new MiniHeaders(init.headers);
    if (!this.headers.get('content-type')) this.headers.set('content-type', 'text/plain; charset=utf-8');
  }
  async text() { return this._body; }
  async json() { return JSON.parse(this._body); }
  async arrayBuffer() { return new TextEncoder().encode(this._body).buffer; }
}

class MiniRequest {
  constructor(input, init = {}) {
    this.url = String(input);
    this.method = (init.method || 'GET').toUpperCase();
    this.headers = new MiniHeaders(init.headers);
    this._body = init.body == null ? '' : Buffer.from(init.body).toString('utf8');
  }
  async text() { return this._body; }
  async json() { return JSON.parse(this._body); }
}

globalThis.Headers = MiniHeaders;
globalThis.Response = MiniResponse;
globalThis.Request = MiniRequest;

/* ---------------------------------------------------------------- D1 shim */
function makeD1() {
  const db = new DatabaseSync(DB_PATH);
  db.exec(fs.readFileSync(path.join(ROOT, 'db/schema.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(ROOT, 'db/seed.sql'), 'utf8'));

  const norm = (v) => (v === undefined ? null : v);
  const run = (sql, args) => {
    const s = db.prepare(sql);
    const r = args.length ? s.run(...args.map(norm)) : s.run();
    return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
  };

  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() { return { results: db.prepare(sql).all(...args.map(norm)), success: true }; },
            async first() { return db.prepare(sql).get(...args.map(norm)) ?? null; },
            async run() { return run(sql, args); },
          };
        },
        async all() { return { results: db.prepare(sql).all(), success: true }; },
        async first() { return db.prepare(sql).get() ?? null; },
        async run() { return run(sql, []); },
      };
    },
  };
}

/* ------------------------------------------------------------------- env */
const env = {
  DB: makeD1(),
  SITE_URL: process.env.SITE_URL || `http://localhost:${PORT}`,
  STORE_NAME: 'Wagwell',
  SUPPORT_EMAIL: 'support@wagwell.com',
  CURRENCY: 'USD',
  FREE_SHIPPING_THRESHOLD_CENTS: 4900,
  FLAT_SHIPPING_CENTS: 595,
  DEMO_MODE: process.env.DEMO_MODE || 'false',
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY || '',
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET || '',
  ADMIN_TOKEN: process.env.ADMIN_TOKEN || 'dev-admin-token',
  RESEND_API_KEY: '',
};

const { onRequest } = await import(pathToFileURL(path.join(ROOT, 'functions/api/[[route]].js')).href);

/* ---------------------------------------------------------------- static */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function resolveFile(pathname) {
  let p = decodeURIComponent(pathname);
  if (p.endsWith('/')) p += 'index.html';
  const full = path.normalize(path.join(PUBLIC, p));
  if (!full.startsWith(PUBLIC)) return null;
  if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  if (fs.existsSync(full + '.html')) return full + '.html';
  if (fs.existsSync(path.join(full, 'index.html'))) return path.join(full, 'index.html');
  return null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname.startsWith('/api/')) {
    const headers = new MiniHeaders();
    for (const [k, v] of Object.entries(req.headers)) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : '';
    const request = new MiniRequest(url.toString(), {
      method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? null : body,
    });
    try {
      const response = await onRequest({ request, env, params: {}, waitUntil: () => {}, next: () => {} });
      const out = {};
      for (const [k, v] of response.headers) out[k] = v;
      res.writeHead(response.status, out);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      console.error(e);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: String(e && e.message) }));
    }
    return;
  }

  const file = resolveFile(url.pathname);
  if (!file) {
    const fallback = path.join(PUBLIC, '404.html');
    if (fs.existsSync(fallback)) {
      res.writeHead(404, { 'content-type': MIME['.html'] });
      res.end(fs.readFileSync(fallback));
    } else { res.writeHead(404); res.end('Not found'); }
    return;
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(file)] || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  res.end(fs.readFileSync(file));
});

server.listen(PORT, () => {
  console.log(`Wagwell dev server → http://localhost:${PORT}`);
  console.log(`  D1: ${DB_PATH} (rebuilt from db/schema.sql + db/seed.sql on each start)`);
  console.log(`  Stripe: ${env.STRIPE_SECRET_KEY ? 'configured' : 'DEMO MODE — orders recorded without payment'}`);
  console.log(`  Admin token: ${env.ADMIN_TOKEN}`);
});
