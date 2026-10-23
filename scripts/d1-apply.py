#!/usr/bin/env python3
"""
把 db/schema.sql 逐条执行到远端 D1（不需要 wrangler，不需要登录，跨平台可用）。

用法：
    CLOUDFLARE_API_TOKEN=你的token python3 scripts/d1-apply.py
可选覆盖：
    ACCOUNT_ID=...  DB_ID=...  SQL_FILE=db/schema.sql

前置：令牌需要 Account · D1 · Edit 权限。
"""
import json
import os
import sys
import urllib.error
import urllib.request

ACCOUNT_ID = os.environ.get("ACCOUNT_ID", "039300f61a0cf1de27ce31d1d5895f33")
DB_ID = os.environ.get("DB_ID", "19d2ca5d-9264-4d3e-aa8b-9cf3d3c8d63b")
SQL_FILE = os.environ.get("SQL_FILE", "db/schema.sql")
TOKEN = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()

API = "https://api.cloudflare.com/client/v4/accounts/{a}/d1/database/{d}/query"


def split_statements(text):
    """按分号切分，丢掉纯注释行与空语句。"""
    cleaned = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("--"):
            continue
        cleaned.append(line)
    body = "\n".join(cleaned)
    out = []
    for chunk in body.split(";"):
        stmt = chunk.strip()
        if stmt:
            out.append(stmt)
    return out


def call(sql):
    payload = json.dumps({"sql": sql}).encode("utf-8")
    req = urllib.request.Request(
        API.format(a=ACCOUNT_ID, d=DB_ID),
        data=payload,
        headers={
            "Authorization": "Bearer " + TOKEN,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    if not TOKEN:
        print("缺少 CLOUDFLARE_API_TOKEN 环境变量")
        return 2
    if not os.path.exists(SQL_FILE):
        print("找不到 SQL 文件:", SQL_FILE)
        return 2

    with open(SQL_FILE, encoding="utf-8") as f:
        stmts = split_statements(f.read())

    print("共 %d 条语句，目标库 %s" % (len(stmts), DB_ID))
    ok = 0
    for i, stmt in enumerate(stmts, 1):
        head = " ".join(stmt.split())[:70]
        try:
            data = call(stmt)
        except urllib.error.HTTPError as e:
            print("[%02d] HTTP %s  %s" % (i, e.code, head))
            print("     ", e.read().decode("utf-8", "replace")[:400])
            return 1
        except Exception as e:  # noqa: BLE001
            print("[%02d] 请求失败 %s -> %s" % (i, type(e).__name__, e))
            return 1

        if data.get("success"):
            ok += 1
            print("[%02d] ok   %s" % (i, head))
        else:
            errs = data.get("errors") or []
            print("[%02d] 失败 %s" % (i, head))
            for err in errs:
                print("      code=%s %s" % (err.get("code"), err.get("message")))
            return 1

    print("\n完成：%d/%d 条语句执行成功。" % (ok, len(stmts)))
    print("验证：SELECT name FROM sqlite_master WHERE type='table';")
    return 0


if __name__ == "__main__":
    sys.exit(main())
