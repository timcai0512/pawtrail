#!/usr/bin/env python3
"""
Wagwell 本地预览服务器（零第三方依赖，只用 Python 标准库）

为什么要单独写它：
  `wrangler pages dev` 在部分受限沙箱里跑不起来（Node 内置 undici 在首次
  Request/Response 调用时会分配一大块 WASM 内存，遇到 ulimit -v 限制直接 OOM）。
  这个脚本用 Python 复刻了 functions/api/[[route]].js 的同一套 /api 契约，
  让你在没连 Cloudflare、没配 Stripe 的情况下，也能把
  首页 → 商品页 → 加购 → 购物车 → 结算 → 成功页 → 后台 整条链路点通。

用法：
    python3 scripts/preview.py               # http://127.0.0.1:8788
    PORT=9000 python3 scripts/preview.py
    ADMIN_TOKEN=xxx python3 scripts/preview.py

注意：这只是本地预览 / 自建小站用的便利脚本。
    生产环境跑在 Cloudflare Pages + Pages Functions + D1，
    那套代码在 functions/ 目录里，两边接口保持一致。
"""

import json
import os
import re
import sqlite3
import sys
import threading
import urllib.parse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(ROOT, "public")
DB_DIR = os.path.join(ROOT, "db")
PORT = int(os.environ.get("PORT", "8788"))
ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN", "dev-admin-token")

FREE_SHIPPING_CENTS = int(os.environ.get("FREE_SHIPPING_THRESHOLD_CENTS", "1999"))
FLAT_SHIPPING_CENTS = int(os.environ.get("FLAT_SHIPPING_CENTS", "595"))
MAX_ITEMS, MAX_QTY = 12, 10

MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".xml": "application/xml; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
}

SLUG_RE = re.compile(r"^[a-z0-9-]{1,64}$")
EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,80}$")
ORDER_RE = re.compile(r"^PT-\d{4}-\d{4}$")


# ----------------------------------------------------------------- catalog
def load_catalog():
    with open(os.path.join(ROOT, "data", "products.json"), encoding="utf-8") as f:
        return json.load(f)


CATALOG = load_catalog()
PRODUCTS = CATALOG.get("products", [])
BY_SLUG = {p["slug"]: p for p in PRODUCTS}


def public_product(p):
    return {
        "slug": p["slug"], "title": p["title"], "subtitle": p.get("subtitle", ""),
        "category": p.get("category", ""), "price": p["price"],
        "compareAt": p.get("compareAt", 0), "image": p.get("image", ""),
        "gallery": p.get("gallery", []), "options": p.get("options", []),
        "bullets": p.get("bullets", []), "description": p.get("description", ""),
        "specs": p.get("specs", {}), "faq": p.get("faq", []),
        "rating": p.get("rating", 0), "reviews": p.get("reviews", 0),
        "stock": p.get("stock", 0), "weightOz": p.get("weightOz", 0),
        "supplierSku": p.get("supplierSku", ""), "badge": p.get("badge", ""),
    }


# ---------------------------------------------------------------- database
def build_db():
    db = sqlite3.connect(":memory:", check_same_thread=False)
    db.row_factory = sqlite3.Row
    with open(os.path.join(DB_DIR, "schema.sql"), encoding="utf-8") as f:
        db.executescript(f.read())
    seed = os.path.join(DB_DIR, "seed.sql")
    if os.path.exists(seed):
        with open(seed, encoding="utf-8") as f:
            try:
                db.executescript(f.read())
            except sqlite3.Error as e:  # seed 由构建脚本生成，缺失不致命
                print(f"[preview] seed 跳过: {e}", file=sys.stderr)
    db.commit()
    return db


DB = build_db()
LOCK = threading.Lock()


def now_str():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def clamp_int(n, lo, hi, dflt):
    try:
        v = int(n)
    except (TypeError, ValueError):
        return dflt
    return max(lo, min(hi, v))


def shipping_for(subtotal):
    return 0 if subtotal >= FREE_SHIPPING_CENTS or subtotal == 0 else FLAT_SHIPPING_CENTS


def order_number():
    d = datetime.now(timezone.utc)
    import random
    return "PT-%s%s-%04d" % (str(d.year)[-2:], f"{d.month:02d}", random.randint(1000, 9999))


def row_to_order(row, with_items=True):
    o = dict(row)
    o["items"] = []
    if with_items:
        items = DB.execute("SELECT * FROM order_items WHERE order_id = ?", (o["id"],)).fetchall()
        o["items"] = [dict(i) for i in items]
    return o


def public_order(o):
    return {
        "id": o["id"], "order_number": o["order_number"], "email": o["email"],
        "status": o["status"], "total_cents": o["total_cents"],
        "subtotal_cents": o["subtotal_cents"], "shipping_cents": o["shipping_cents"],
        "discount_cents": o["discount_cents"], "created_at": o["created_at"],
        "carrier": o["carrier"], "tracking_number": o["tracking_number"],
        "tracking_url": o["tracking_url"],
        "items": [{"title": i["title"], "qty": i["qty"], "variant": i["variant"], "slug": i["slug"]}
                  for i in (o.get("items") or [])],
    }


def guess_carrier(t):
    if re.match(r"^1Z", t, re.I):
        return "UPS"
    if re.match(r"^\d{12,22}$", t):
        return "FedEx"
    if re.match(r"^9\d{15,25}$", t):
        return "USPS"
    return ""


def tracking_url(carrier, t):
    if not t:
        return ""
    if carrier == "UPS":
        return f"https://www.ups.com/track?tracknum={urllib.parse.quote(t)}"
    if carrier == "FedEx":
        return f"https://www.fedex.com/fedextrack/?trknbr={urllib.parse.quote(t)}"
    if carrier == "USPS":
        return f"https://tools.usps.com/go/TrackConfirmAction?qtc_tLabels1={urllib.parse.quote(t)}"
    return ""


def coupon_for(code, subtotal):
    row = DB.execute(
        "SELECT * FROM coupons WHERE code = ? COLLATE NOCASE AND active = 1", (code,)
    ).fetchone()
    if not row:
        return None, "That code is not valid."
    if subtotal < row["min_subtotal_cents"]:
        return None, f"Spend ${row['min_subtotal_cents'] / 100:.0f}+ to use that code."
    if row["expires_at"] and row["expires_at"] < now_str():
        return None, "That code has expired."
    if row["max_uses"] and row["used_count"] >= row["max_uses"]:
        return None, "That code has been fully used."
    discount = (round(subtotal * row["value"] / 100) if row["kind"] == "percent"
                else min(subtotal, row["value"]))
    label = f"{row['value']}% off" if row["kind"] == "percent" else f"${row['value'] / 100:.0f} off"
    return {"code": row["code"], "discountCents": discount, "label": label, "row": row}, None


# ------------------------------------------------------------------- routes
def api(parts, query, method, headers, body):
    seg = [p for p in parts if p]
    route = (seg[0] if seg else "").lower()
    sub = (seg[1] if len(seg) > 1 else "").lower()

    if route == "health":
        return {"stripe": "demo", "database": "sqlite(preview)",
                "freeShippingCents": FREE_SHIPPING_CENTS}

    if route == "products" and method == "GET":
        if sub:
            p = BY_SLUG.get(sub)
            if not p:
                return {"__status": 404, "error": "Product not found"}
            return {"product": public_product(p)}
        return {"products": [public_product(p) for p in PRODUCTS]}

    if route == "checkout" and method == "POST":
        raw = json.loads(body or "{}")
        raw_items = raw.get("items") or []
        if not raw_items:
            return {"__status": 400, "error": "Your cart is empty."}

        items, subtotal = [], 0
        for ri in raw_items[:MAX_ITEMS]:
            slug = str(ri.get("slug", ""))
            p = BY_SLUG.get(slug)
            if not p:
                return {"__status": 400, "error": f'We no longer sell "{slug}". Please refresh your cart.'}
            qty = clamp_int(ri.get("qty"), 1, MAX_QTY, 1)
            if p.get("stock", 0) > 0 and qty > p["stock"]:
                return {"__status": 400, "error": f"Only {p['stock']} left of {p['title']}."}
            items.append({
                "slug": slug, "title": p["title"], "qty": qty,
                "variant": str(ri.get("variant", ""))[:120],
                "unit_price_cents": p["price"],
                "line_total_cents": p["price"] * qty,
                "supplier_sku": p.get("supplierSku", ""),
            })
            subtotal += p["price"] * qty

        code = str(raw.get("coupon", "")).strip()[:32]
        discount, coupon_row = 0, None
        if code:
            coupon, err = coupon_for(code, subtotal)
            if err:
                return {"__status": 400, "error": err}
            discount, coupon_row = coupon["discountCents"], coupon["row"]

        total = max(0, subtotal - discount) + shipping_for(subtotal - discount)
        number = order_number()

        with LOCK:
            cur = DB.execute("""
                INSERT INTO orders (order_number, session_id, email, status, subtotal_cents,
                  shipping_cents, discount_cents, total_cents, currency, coupon, notes,
                  created_at, updated_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, (number, "demo_" + number, "demo@pawtrail.local", "paid", subtotal,
                  total - max(0, subtotal - discount), discount, total, "USD", code,
                  "DEMO MODE — no payment was taken", now_str(), now_str()))
            oid = cur.lastrowid
            for it in items:
                DB.execute("""
                    INSERT INTO order_items (order_id, slug, title, variant, qty,
                      unit_price_cents, line_total_cents, supplier_sku)
                    VALUES (?,?,?,?,?,?,?,?)
                """, (oid, it["slug"], it["title"], it["variant"], it["qty"],
                      it["unit_price_cents"], it["line_total_cents"], it["supplier_sku"]))
                DB.execute("UPDATE products SET stock = MAX(0, stock - ?) WHERE slug = ?",
                           (it["qty"], it["slug"]))
            if coupon_row is not None:
                DB.execute("UPDATE coupons SET used_count = used_count + 1 WHERE code = ?",
                           (coupon_row["code"],))
            DB.commit()

        return {"demo": True, "order": number,
                "url": f"/success/?order={number}&session_id=demo_{number}"}

    if route == "coupon" and method == "POST":
        raw = json.loads(body or "{}")
        code = str(raw.get("code", "")).strip()[:32]
        subtotal = clamp_int(raw.get("subtotal"), 0, 100_000_000, 0)
        coupon, err = coupon_for(code, subtotal)
        if err:
            return {"__status": 400, "error": err}
        coupon.pop("row")
        return coupon

    if route == "cart" and method == "POST":
        raw = json.loads(body or "{}")
        email = str(raw.get("email", "")).strip().lower()
        if not EMAIL_RE.match(email):
            return {"__status": 400, "error": "Please enter a valid email address."}
        items = (raw.get("items") or [])[:MAX_ITEMS]
        with LOCK:
            DB.execute("INSERT INTO abandoned_carts (email, payload) VALUES (?, ?)",
                       (email, json.dumps({"items": items}, ensure_ascii=False)[:4000]))
            DB.commit()
        return {"saved": True}

    if route == "subscribe" and method == "POST":
        raw = json.loads(body or "{}")
        email = str(raw.get("email", "")).strip().lower()
        if not EMAIL_RE.match(email):
            return {"__status": 400, "error": "Please enter a valid email address."}
        with LOCK:
            DB.execute("INSERT OR IGNORE INTO subscribers (email, source) VALUES (?, ?)",
                       (email, str(raw.get("source", "footer"))[:40]))
            DB.commit()
        return {"email": email}

    if route == "order" and method == "GET":
        sid = query.get("session_id", [""])[0]
        if not sid or len(sid) > 200:
            return {"__status": 400, "error": "Missing session"}
        row = DB.execute("SELECT * FROM orders WHERE session_id = ?", (sid,)).fetchone()
        if not row:
            return {"__status": 404, "error": "Order not found yet"}
        return {"order": public_order(row_to_order(row))}

    if route == "order" and sub == "lookup" and method == "POST":
        raw = json.loads(body or "{}")
        email = str(raw.get("email", "")).strip().lower()
        number = str(raw.get("order", "")).strip().upper()
        if not EMAIL_RE.match(email):
            return {"__status": 400, "error": "Please enter a valid email address."}
        if not ORDER_RE.match(number):
            return {"__status": 400, "error": "Order numbers look like PT-2510-4821."}
        row = DB.execute(
            "SELECT * FROM orders WHERE order_number = ? AND email = ? COLLATE NOCASE",
            (number, email)).fetchone()
        if not row:
            return {"__status": 404, "error": "No order matches that number and email."}
        return {"order": public_order(row_to_order(row))}

    if route == "admin":
        token = headers.get("x-admin-token", "")
        if not ADMIN_TOKEN:
            return {"__status": 503, "error": "ADMIN_TOKEN is not configured on this deployment."}
        if token != ADMIN_TOKEN:
            return {"__status": 401, "error": "Unauthorized"}

        if sub == "orders" and method == "GET":
            rows = DB.execute("SELECT * FROM orders ORDER BY id DESC LIMIT 200").fetchall()
            orders = [row_to_order(r) for r in rows]
            paid = [o for o in orders if o["status"] in ("paid", "fulfilled", "shipped")]
            revenue = sum(o["total_cents"] for o in paid)
            return {
                "orders": orders,
                "summary": {
                    "orders": len(orders), "revenue_cents": revenue,
                    "aov_cents": round(revenue / len(paid)) if paid else 0,
                    "to_pack": len([o for o in orders if o["status"] == "paid"]),
                },
            }

        if sub == "carts" and method == "GET":
            rows = DB.execute(
                "SELECT * FROM abandoned_carts WHERE recovered = 0 ORDER BY id DESC LIMIT 100"
            ).fetchall()
            carts = []
            for c in rows:
                try:
                    payload = json.loads(c["payload"] or "{}")
                except ValueError:
                    payload = {}
                carts.append({"id": c["id"], "email": c["email"],
                              "created_at": c["created_at"], "items": payload.get("items", [])})
            return {"carts": carts}

        if sub == "order" and method == "POST":
            raw = json.loads(body or "{}")
            oid = clamp_int(raw.get("id"), 1, 10 ** 9, 0)
            if not oid:
                return {"__status": 400, "error": "Missing order id"}
            row = DB.execute("SELECT * FROM orders WHERE id = ?", (oid,)).fetchone()
            if not row:
                return {"__status": 404, "error": "Order not found"}
            if raw.get("pick"):
                o = row_to_order(row)
                lines = "\n".join(
                    f"{i['qty']}× {i['supplier_sku'] or i['slug']} — {i['title']}"
                    + (f" [{i['variant']}]" if i["variant"] else "")
                    for i in o["items"])
                addr = " ".join(str(o.get(k) or "") for k in
                                ("ship_name", "ship_line1", "ship_line2", "ship_city", "ship_state", "ship_zip"))
                return {"picking": f"{lines}\nShip to: {addr}".strip()}

            sets, vals = [], []
            for k in ("status", "tracking_number", "carrier", "tracking_url", "notes", "email"):
                if k in raw and raw[k] is not None:
                    sets.append(f"{k} = ?")
                    vals.append(str(raw[k])[:1000])
            if "tracking" in raw and raw["tracking"] is not None:
                t = str(raw["tracking"]).strip()[:80]
                carrier = guess_carrier(t)
                sets += ["tracking_number = ?", "carrier = ?", "tracking_url = ?", "status = ?"]
                vals += [t, carrier, tracking_url(carrier, t), "fulfilled" if t else row["status"]]
            if not sets:
                return {"__status": 400, "error": "Nothing to update"}
            sets.append("updated_at = ?")
            vals += [now_str(), oid]
            with LOCK:
                DB.execute(f"UPDATE orders SET {', '.join(sets)} WHERE id = ?", vals)
                DB.commit()
            return {"order": dict(DB.execute("SELECT * FROM orders WHERE id = ?", (oid,)).fetchone())}

        return {"__status": 404, "error": "Unknown admin route"}

    return {"__status": 404, "error": "Not found"}


# ------------------------------------------------------------------ handler
class Handler(BaseHTTPRequestHandler):
    server_version = "WagwellPreview/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _send(self, status, payload, ctype):
        if isinstance(payload, str):
            payload = payload.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    def _json(self, status, obj):
        self._send(status, json.dumps(obj, ensure_ascii=False), "application/json; charset=utf-8")

    def _static(self, pathname):
        p = urllib.parse.unquote(pathname)
        # Cloudflare Pages 的 "pretty URL" 行为：/shop、/shop/、/shop.html 都指向同一个文件
        cands = [p + "index.html", p.rstrip("/") + ".html"] if p.endswith("/") \
            else [p, p + ".html", p.rstrip("/") + "/index.html"]
        for rel in cands:
            full = os.path.normpath(os.path.join(PUBLIC, rel.lstrip("/")))
            if not full.startswith(PUBLIC):
                continue
            if os.path.isfile(full):
                return full
        return None

    # -- GET / HEAD -----------------------------------------------------
    def do_GET(self):
        self.do_HEAD(body=True)

    def do_HEAD(self, body=False):
        url = urllib.parse.urlparse(self.path)
        if url.path.startswith("/api/"):
            if body:
                try:
                    result = api(url.path.split("/")[2:], urllib.parse.parse_qs(url.query),
                                 "GET", self.headers, None)
                    status = result.pop("__status", 200)
                    self._json(status, {"ok": status < 400, **result} if "error" in result
                               else {"ok": True, **result})
                except Exception as e:  # noqa: BLE001
                    self._json(500, {"ok": False, "error": str(e)})
            else:
                self._send(200, b"", "application/json")
            return

        f = self._static(url.path)
        if not f:
            fallback = os.path.join(PUBLIC, "404.html")
            if os.path.isfile(fallback):
                with open(fallback, "rb") as fh:
                    self._send(404, fh.read(), "text/html; charset=utf-8")
            else:
                self._send(404, b"Not found", "text/plain; charset=utf-8")
            return

        ext = os.path.splitext(f)[1]
        with open(f, "rb") as fh:
            self._send(200, fh.read(), MIME.get(ext, "application/octet-stream"))

    # -- POST -----------------------------------------------------------
    def do_POST(self):
        url = urllib.parse.urlparse(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length).decode("utf-8") if length else ""
        if not url.path.startswith("/api/"):
            self._json(404, {"ok": False, "error": "Not found"})
            return
        try:
            result = api(url.path.split("/")[2:], urllib.parse.parse_qs(url.query),
                         "POST", self.headers, raw)
            status = result.pop("__status", 200)
            if "error" in result:
                self._json(status, {"ok": False, **result})
            else:
                self._json(status, {"ok": True, **result})
        except Exception as e:  # noqa: BLE001
            self._json(500, {"ok": False, "error": str(e)})


def main():
    os.chdir(ROOT)
    print(f"Wagwell preview → http://127.0.0.1:{PORT}")
    print(f"  catalog : {len(PRODUCTS)} products from data/products.json")
    print(f"  db      : in-memory sqlite (db/schema.sql + db/seed.sql)")
    print(f"  stripe  : DEMO MODE — checkout records the order without payment")
    print(f"  admin   : /admin/  token = {ADMIN_TOKEN}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
