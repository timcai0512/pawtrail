# Paw & Trail — 面向美国市场的宠物（狗用品）独立站

一套可直接上线的 DTC 独立站源码。**全部跑在 Cloudflare 免费额度上**：Pages 托管 + Pages Functions（边缘 API）+ D1 数据库 + Stripe 收款，零月租、零服务器。

- 品类：**狗用品** —— 牵引（Walk & Train）／益智玩具（Play & Enrichment）／清洁护理（Clean & Groom）
- 市场：美国（英语站、USD、US 仓发货口径）
- 履约：美国海外仓，预留了仓库对接与追踪号回填流程

### 免费资源清单（月租 ¥0）

| 用途 | 用谁 | 免费额度 |
|---|---|---|
| 托管 | Cloudflare Pages | 无限带宽 / 无限请求 / 全球 CDN / 自动 HTTPS |
| 后端 API | Pages Functions | 10 万请求/天 |
| 数据库 | Cloudflare D1 | 5GB 存储，读 500 万次/天 |
| 域名（临时） | `*.pages.dev` | ¥0，出单后建议买 .com（≈$10/年） |
| 域名邮箱 | Cloudflare Email Routing | ¥0，转到 Gmail |
| 统计 | Cloudflare Web Analytics | ¥0，无 cookie，不用弹隐私窗 |
| 收款 | Stripe | ¥0 月租，仅成交抽 2.9% + $0.30 |

---

## 1. 十分钟本地跑起来

```bash
cd pawtrail
npm install                 # 只装 wrangler，前端零依赖
npm run build               # 生成 public/（含 SEO 友好的静态商品页）
python3 scripts/preview.py  # http://127.0.0.1:8788
```

`preview.py` 是零第三方依赖的本地预览服务器（只用 Python 标准库）：静态站 + `/api/*` 全都有，
订单落在内存 SQLite 里，后台口令 `dev-admin-token`。加购 → 结算 → 成功页可以直接点通。
**没有配置 Stripe 时自动进入演示模式**：结算不跳真实支付，直接落一张订单。

想跑 Cloudflare 官方的那套（Pages Functions + D1 真实绑定）：

```bash
npm run db:local            # 初始化本地 D1
npm run dev                 # wrangler pages dev，http://localhost:8788
```

> 在某些受限容器/沙箱里 `npm run dev` 会报 `RangeError: WebAssembly.instantiate(): Out of memory`
> —— 那是 Node 内置 undici 分配 WASM 内存被 `ulimit -v` 卡住，和本项目的代码无关。
> 换 `python3 scripts/preview.py` 即可；**生产环境跑 Cloudflare Pages 不受影响**。

验证接口：

```bash
curl localhost:8788/api/health
curl localhost:8788/api/products
```

## 2. 目录结构

```
pawtrail/
├─ data/products.json         ← 商品唯一数据源（改这里就行）
├─ db/schema.sql              ← D1 表结构
├─ db/seed.sql                ← 构建脚本自动生成，别手改
├─ scripts/build.cjs           ← 静态站生成器 + D1 seed + sitemap
├─ src/templates/             ← 页面模板（{{TOKEN}} 占位）
├─ src/assets/                ← CSS / JS 源码
├─ functions/
│  ├─ api/[[route]].js        ← 全部 /api/* 路由（单一入口）
│  └─ lib/                    ← http / store(D1) / stripe 三个模块
├─ public/                    ← 构建产物（部署这个目录）
├─ scripts/
│  ├─ build.cjs               ← 静态站生成器
│  └─ preview.py              ← 零依赖本地预览服务器（静态站 + /api）
└─ docs/                      ← 上线、选品、流量、合规四份手册
```

**改商品**：编辑 `data/products.json` → `npm run build` → 重新部署。商品页、列表页、sitemap、D1 种子数据会一起更新。

### 换上你自己的产品图（不需要改任何代码）

当前只上架 1 个商品（`dog-muzzle`，4 个尺码统一 $10.99），用的是你的实拍素材。以后换图：把图片按下面的命名丢进
`src/assets/img/`，`npm run build` 后自动生效，**不用改模板、不用改 JSON**：

```
src/assets/img/
├─ dog-muzzle.jpg             ← 主图（文件名 = 商品 slug）
├─ dog-muzzle-2.jpg ~ -8.jpg  ← 展示图（商品页图集）
├─ dog-muzzle-sku-s.jpg       ← 尺码图 S（同理 -m / -l / -xl）
├─ dog-muzzle-screen-01.jpg   ← 详情长图第 1 屏（最多 -11）
├─ logo.jpg                   ← 站点 logo
└─ og-default.png             ← 社交分享图（1200×630）
```

- 支持 `.webp` `.avif` `.jpg` `.jpeg` `.png`；没有真图的槽位会保留构建脚本生成的占位图
- 主图建议 **正方形 1:1、短边 ≥ 1200px**（列表页和搜索缩略图都吃这张）
- 新增商品 → 在 `data/products.json` 里加一条，主图按 `<slug>.jpg` 命名即可

## 3. API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/products` | 商品列表 |
| GET | `/api/products/:slug` | 单个商品 |
| POST | `/api/checkout` | 校验购物车 → 建单 → 返回 Stripe 托管收银台 URL |
| POST | `/api/stripe/webhook` | Stripe 回调：验签 → 落单 → 扣库存 → 发邮件 |
| POST | `/api/subscribe` | 邮件订阅（写 D1） |
| POST | `/api/cart` | 存弃单（写 `abandoned_carts`，供找回用） |
| POST | `/api/coupon` | 优惠码校验 |
| GET | `/api/order?session_id=` | 成功页取订单摘要 |
| POST | `/api/order/lookup` | 订单号 + 邮箱查物流 |
| GET | `/api/admin/orders` | 后台订单（需 `x-admin-token`） |
| GET | `/api/admin/carts` | 后台弃单列表（需 `x-admin-token`） |
| POST | `/api/admin/order` | 改状态 / 回填追踪号 / 生成拣货单 |
| GET | `/api/health` | 看当前是 live 还是 demo 模式 |

## 4. 后台

访问 `/admin/`，输入 `ADMIN_TOKEN`（在 `.dev.vars` 或 Cloudflare Secrets 里配）。
可以做：看订单、按状态筛、导出给仓库的 CSV、回填追踪号（自动识别 UPS/FedEx/USPS 并生成查询链接）、生成拣货单。

## 5. 安全设计（不是事后补的）

- **价格只在服务端算**。前端传过来的 price 一律丢弃，只认 slug + 数量，防止改价攻击。
- **Stripe Webhook 验签**：HMAC-SHA256 比对 + 5 分钟重放窗口，不验签不落单。
- **Admin 口令常量时间比较**，不配置 token 时后台直接 503。
- **输入校验**：slug 白名单正则、数量 1–10、邮箱正则、payload 大小上限。
- **限流**：结算 / 订阅 / 订单查询分桶限流（per-isolate，生产建议再叠 Cloudflare WAF 规则）。
- **CSP / HSTS / nosniff / 帧保护**：写在 `public/_headers`（构建自动生成）。
- **卡号不落库**：只存 Stripe 返回的 payment_intent id 和卡后四位。

## 6. 下一步

按顺序读 `docs/`：

1. `docs/01-上线部署手册.md` —— 域名、托管、Stripe、验收清单
2. `docs/02-选品与供应链.md` —— 选品逻辑、扩品路线与美国海外仓对接
3. `docs/03-流量与转化运营.md` —— 从 0 到 100 单的引流与转化打法
4. `docs/04-合规与风险.md` —— 美国宠物用品的红线与话术边界
