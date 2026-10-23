-- Paw & Trail D1 schema
-- 执行：npx wrangler d1 execute pawtrail-db --file=./db/schema.sql --remote
-- 本地：npx wrangler d1 execute pawtrail-db --local --file=./db/schema.sql

DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS subscribers;
DROP TABLE IF EXISTS coupons;
DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS abandoned_carts;

CREATE TABLE products (
  slug             TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  subtitle         TEXT,
  category         TEXT NOT NULL,
  price_cents      INTEGER NOT NULL,
  compare_at_cents INTEGER NOT NULL DEFAULT 0,
  image            TEXT,
  gallery          TEXT,
  options          TEXT,
  bullets          TEXT,
  description      TEXT,
  specs            TEXT,
  faq              TEXT,
  rating           REAL    NOT NULL DEFAULT 0,
  reviews          INTEGER NOT NULL DEFAULT 0,
  stock            INTEGER NOT NULL DEFAULT 0,
  weight_oz        INTEGER NOT NULL DEFAULT 0,
  supplier_sku     TEXT,
  badge            TEXT,
  featured         INTEGER NOT NULL DEFAULT 0,
  active           INTEGER NOT NULL DEFAULT 1,
  updated_at       TEXT DEFAULT (datetime('now'))
);

CREATE TABLE orders (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number     TEXT UNIQUE NOT NULL,
  session_id       TEXT,
  payment_intent   TEXT,
  email            TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'paid',
  subtotal_cents   INTEGER NOT NULL DEFAULT 0,
  shipping_cents   INTEGER NOT NULL DEFAULT 0,
  discount_cents   INTEGER NOT NULL DEFAULT 0,
  total_cents      INTEGER NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL DEFAULT 'USD',
  coupon           TEXT,
  ship_name        TEXT,
  ship_line1       TEXT,
  ship_line2       TEXT,
  ship_city        TEXT,
  ship_state       TEXT,
  ship_zip         TEXT,
  ship_country     TEXT,
  phone            TEXT,
  carrier          TEXT,
  tracking_number  TEXT,
  tracking_url     TEXT,
  warehouse_status TEXT NOT NULL DEFAULT 'pending',
  notes            TEXT,
  created_at       TEXT DEFAULT (datetime('now')),
  updated_at       TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status  ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_session ON orders(session_id);

CREATE TABLE order_items (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id         INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  slug             TEXT NOT NULL,
  title            TEXT NOT NULL,
  variant          TEXT,
  qty              INTEGER NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  line_total_cents INTEGER NOT NULL,
  supplier_sku     TEXT
);
CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id);

CREATE TABLE subscribers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT UNIQUE NOT NULL,
  source     TEXT NOT NULL DEFAULT 'footer',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE coupons (
  code               TEXT PRIMARY KEY,
  kind               TEXT NOT NULL DEFAULT 'percent',
  value              INTEGER NOT NULL,
  min_subtotal_cents INTEGER NOT NULL DEFAULT 0,
  max_uses           INTEGER NOT NULL DEFAULT 0,
  used_count         INTEGER NOT NULL DEFAULT 0,
  expires_at         TEXT,
  active             INTEGER NOT NULL DEFAULT 1
);
INSERT OR IGNORE INTO coupons (code, kind, value, min_subtotal_cents) VALUES
  ('PAWTRAIL10', 'percent', 10, 0),
  ('FIRSTWALK', 'fixed',   500, 1999);

CREATE TABLE events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  type       TEXT NOT NULL,
  payload    TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE abandoned_carts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT,
  payload    TEXT,
  recovered  INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
