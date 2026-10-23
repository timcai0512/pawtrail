#!/usr/bin/env node
/**
 * Wagwell static site generator.
 * Reads data/products.json + src/templates/* -> writes public/*
 * Also emits: db/seed.sql, functions/lib/catalog.js, public/sitemap.xml
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TPL = path.join(ROOT, 'src/templates');
const SRC_ASSETS = path.join(ROOT, 'src/assets');
const OUT = path.join(ROOT, 'public');
const IMG = path.join(OUT, 'assets/img');

const SITE_URL = (process.env.SITE_URL || 'https://pawtrail.pages.dev').replace(/\/$/, '');
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/products.json'), 'utf8'));
const products = data.products;
const store = data.store;

/* ------------------------------------------------------------------ utils */
const mkdir = (d) => fs.mkdirSync(d, { recursive: true });
const esc = (s = '') => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const money = (c) => '$' + (c / 100).toFixed(2);
const slugOf = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/* ------------------------------------------------ real imagery drop-in ---
   把供应商给的真实产品图放进 src/assets/img/ 就会自动顶掉占位 SVG：
       <slug>.webp   → 主图        （如 no-pull-tactical-harness.webp）
       <slug>-2.webp → 图 2
       <slug>-3.webp → 图 3
       hero.webp     → 首屏大图
       og-default.jpg→ 社交分享图（1200×630）
   支持 .webp .jpg .jpeg .png .avif。没有真图的槽位仍然生成占位 SVG。      */
const REAL_IMG_DIR = path.join(SRC_ASSETS, 'img');
const REAL_EXT = ['.webp', '.avif', '.jpg', '.jpeg', '.png'];

function findReal(name) {
  if (!fs.existsSync(REAL_IMG_DIR)) return null;
  for (const ext of REAL_EXT) {
    const file = path.join(REAL_IMG_DIR, name + ext);
    if (fs.existsSync(file)) return { file, url: `/assets/img/${name}${ext}` };
  }
  return null;
}

function copyRealImages() {
  if (!fs.existsSync(REAL_IMG_DIR)) return 0;
  let n = 0;
  for (const f of fs.readdirSync(REAL_IMG_DIR)) {
    if (!REAL_EXT.includes(path.extname(f).toLowerCase())) continue;
    fs.copyFileSync(path.join(REAL_IMG_DIR, f), path.join(IMG, f));
    n++;
  }
  return n;
}

/* ------------------------------------------------- product image generator */
const PALETTE = { walking: '#D96C2E', enrichment: '#2E7D5B', grooming: '#3F6EA8' };

function art(category, accent, seed) {
  const s = seed % 3;
  if (category === 'walking') {
    return `
    <rect x="120" y="150" width="460" height="52" rx="26" fill="${accent}" opacity="0.9"/>
    <rect x="120" y="150" width="460" height="52" rx="26" fill="#000" opacity="0.06"/>
    <rect x="150" y="150" width="400" height="52" rx="26" transform="rotate(24 350 330)" fill="${accent}" opacity="0.55"/>
    <circle cx="350" cy="${s === 0 ? 420 : 450}" r="58" fill="none" stroke="${accent}" stroke-width="14"/>
    <circle cx="350" cy="330" r="16" fill="#fff" opacity="0.55"/>`;
  }
  if (category === 'enrichment') {
    const dots = Array.from({ length: 9 }, (_, i) => {
      const cx = 200 + (i % 3) * 150, cy = 250 + Math.floor(i / 3) * 130;
      return `<circle cx="${cx}" cy="${cy}" r="${s === 1 ? 34 : 22}" fill="${accent}" opacity="${0.35 + (i % 3) * 0.2}"/>`;
    }).join('');
    return `
    <rect x="120" y="150" width="460" height="400" rx="40" fill="${accent}" opacity="0.12"/>
    ${dots}
    <circle cx="350" cy="350" r="120" fill="none" stroke="${accent}" stroke-width="10" opacity="0.6"/>`;
  }
  const toes = [[250, 220], [350, 190], [450, 220], [300, 320], [400, 320]];
  const paw = toes.map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="34" ry="44" fill="${accent}" opacity="0.75"/>`).join('');
  return `
    <ellipse cx="350" cy="420" rx="130" ry="100" fill="${accent}" opacity="0.7"/>
    ${paw}`;
}

function productSvg(p, i) {
  const accent = PALETTE[p.category] || '#888';
  const bgs = ['#FDF4E9', '#F4F2EC', '#F0F3F6'];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 700" width="700" height="700" role="img" aria-label="${esc(p.title)}">
  <rect width="700" height="700" fill="${bgs[i % 3]}"/>
  ${art(p.category, accent, i)}
  <text x="350" y="640" text-anchor="middle" font-family="system-ui, sans-serif" font-size="22" fill="#6B6357">${esc(p.title)}</text>
</svg>`;
}

function heroSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 700" width="1200" height="700">
  <rect width="1200" height="700" fill="#FDF4E9"/>
  <circle cx="930" cy="230" r="150" fill="#D96C2E" opacity="0.16"/>
  <circle cx="700" cy="470" r="230" fill="#2E7D5B" opacity="0.10"/>
  <rect x="120" y="170" width="420" height="56" rx="28" fill="#D96C2E" opacity="0.85"/>
  <rect x="150" y="170" width="360" height="56" rx="28" transform="rotate(22 330 330)" fill="#2E7D5B" opacity="0.55"/>
  <circle cx="600" cy="330" r="62" fill="none" stroke="#D96C2E" stroke-width="16"/>
  <ellipse cx="320" cy="560" rx="120" ry="90" fill="#3F6EA8" opacity="0.35"/>
  <text x="120" y="620" font-family="system-ui, sans-serif" font-size="26" fill="#6B6357">Lifestyle photo — replace with real imagery</text>
</svg>`;
}

mkdir(IMG);
/* 清掉上一轮的旧商品页（沙箱里 fs.rmSync 会走回收站而失败，故带逐文件兜底） */
function removeDir(dir) {
  if (!fs.existsSync(dir)) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch (e) { /* fall through */ }
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) removeDir(p); else fs.unlinkSync(p);
  }
  try { fs.rmdirSync(dir); } catch (e) { /* ignore */ }
}
try { removeDir(path.join(OUT, 'product')); } catch (e) { /* 环境禁止删除时跳过 */ }
fs.writeFileSync(path.join(IMG, 'favicon.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><rect width="32" height="32" rx="7" fill="#1F2421"/><circle cx="9.5" cy="9" r="3.6" fill="#D96C2E"/><circle cx="22.5" cy="9" r="3.6" fill="#D96C2E"/><circle cx="6.5" cy="20" r="3.1" fill="#D96C2E"/><circle cx="16" cy="22" r="4.4" fill="#D96C2E"/><circle cx="25.5" cy="20" r="3.1" fill="#D96C2E"/></svg>`);

const HERO_URL = (findReal('hero') || { url: '/assets/img/hero.svg' }).url;
const OG_URL = (findReal('og-default') || { url: '/assets/img/og-default.svg' }).url;

products.forEach((p) => {
  ['', '-2', '-3'].forEach((suffix, i) => {
    const svg = path.join(IMG, `${p.slug}${suffix}.svg`);
    if (findReal(p.slug + suffix)) {
      fs.rmSync(svg, { force: true });          // 有真图就清掉上一轮的占位图
      return;
    }
    fs.writeFileSync(svg, productSvg(p, i));
  });
});
if (!findReal('hero')) fs.writeFileSync(path.join(IMG, 'hero.svg'), heroSvg());
if (!findReal('og-default')) {
  fs.writeFileSync(path.join(IMG, 'og-default.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630"><rect width="1200" height="630" fill="#1F2421"/><circle cx="600" cy="315" r="200" fill="#D96C2E" opacity="0.14"/><text x="600" y="290" text-anchor="middle" font-family="system-ui, sans-serif" font-size="86" fill="#FFF8F1">Paw &amp; Trail</text><text x="600" y="360" text-anchor="middle" font-family="system-ui, sans-serif" font-size="34" fill="#D9CFBF">Outdoor gear for adventurous dogs.</text></svg>`);
}
copyRealImages();

/* --------------------------------------------------------------- catalog  */
const imgUrl = (name) => (findReal(name) || { url: `/assets/img/${name}.svg` }).url;
/* 尺码等选项值 → SKU 主图。命名约定：<slug>-sku-<小写值>.<ext>，如 dog-muzzle-sku-xl.jpg */
const variantImagesOf = (p) => {
  const map = {};
  (p.options || []).forEach((o) => {
    o.values.forEach((v) => {
      const key = String(v).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const real = findReal(`${p.slug}-sku-${key}`);
      if (real) map[v] = real.url;
    });
  });
  return map;
};
/* 前 3 张保证有图（真图或占位 SVG），-4 起只在有真实图片时追加 */
const galleryOf = (p) => {
  const slots = ['', '-2', '-3'];
  for (let i = 4; i <= 8; i++) if (findReal(p.slug + '-' + i)) slots.push('-' + i);
  return slots.map((s) => imgUrl(p.slug + s));
};
/* 详情长图：命名 <slug>-screen-01、-02 …，按序号自动收集 */
const screensOf = (p) => {
  if (!fs.existsSync(REAL_IMG_DIR)) return [];
  const prefix = `${p.slug}-screen-`;
  return fs.readdirSync(REAL_IMG_DIR)
    .filter((f) => f.startsWith(prefix) && REAL_EXT.includes(path.extname(f).toLowerCase()))
    .sort()
    .map((f) => `/assets/img/${f}`);
};
const publicProduct = (p) => ({
  slug: p.slug, title: p.title, subtitle: p.subtitle, category: p.category,
  price: p.price, compareAt: p.compareAt, badge: p.badge || '',
  image: imgUrl(p.slug), gallery: galleryOf(p),
  variantImages: variantImagesOf(p),
  screens: screensOf(p), screenCaptions: p.screenCaptions || [],
  optionMeta: p.optionMeta || {},
  options: p.options || [], bullets: p.bullets || [], description: p.description,
  specs: p.specs || {}, faq: p.faq || [], rating: p.rating, reviews: p.reviews,
  stock: p.stock, weightOz: p.weightOz, supplierSku: p.supplierSku,
});

fs.writeFileSync(
  path.join(ROOT, 'functions/lib/catalog.js'),
  `// AUTO-GENERATED by scripts/build.cjs — do not edit by hand.\n` +
  `export const STORE = ${JSON.stringify(store, null, 2)};\n\n` +
  `export const CATEGORIES = ${JSON.stringify(data.categories, null, 2)};\n\n` +
  `export const PRODUCTS = ${JSON.stringify(products.map(publicProduct), null, 2)};\n\n` +
  `export const bySlug = (s) => PRODUCTS.find((p) => p.slug === s) || null;\n`
);

/* ------------------------------------------------------------- seed.sql   */
const sq = (v) => "'" + String(v == null ? '' : v).replace(/'/g, "''") + "'";
const seedSql = [
  '-- AUTO-GENERATED by scripts/build.cjs',
  'DELETE FROM products;',
  ...products.map((p) => {
    const q = publicProduct(p);
    return `INSERT INTO products (slug,title,subtitle,category,price_cents,compare_at_cents,image,gallery,options,bullets,description,specs,faq,rating,reviews,stock,weight_oz,supplier_sku,badge,featured,active) VALUES (` +
      [
        sq(p.slug), sq(p.title), sq(p.subtitle), sq(p.category), p.price, p.compareAt || 0,
        sq(q.image), sq(JSON.stringify(q.gallery)), sq(JSON.stringify(q.options || [])),
        sq(JSON.stringify(q.bullets || [])), sq(p.description), sq(JSON.stringify(q.specs || {})),
        sq(JSON.stringify(q.faq || [])), p.rating, p.reviews, p.stock, p.weightOz,
        sq(p.supplierSku), sq(p.badge || ''),
        ['no-pull-tactical-harness', 'treat-dispensing-puzzle-ball', 'deshedding-grooming-glove', 'weekend-walk-kit'].includes(p.slug) ? 1 : 0,
        1,
      ].join(',') + ');';
  }),
].join('\n') + '\n';
fs.writeFileSync(path.join(ROOT, 'db/seed.sql'), seedSql);

/* ---------------------------------------------------------------- templates */
const header = fs.readFileSync(path.join(TPL, 'partials/header.html'), 'utf8');
const footer = fs.readFileSync(path.join(TPL, 'partials/footer.html'), 'utf8');

function cardHtml(p) {
  const save = p.compareAt > p.price ? Math.round((1 - p.price / p.compareAt) * 100) : 0;
  return `<a class="card" href="/product/${p.slug}/" data-cat="${p.category}" data-price="${p.price}" data-rating="${p.rating}">
      <div class="card-media">
        <img src="${p.image}" alt="${esc(p.title)}" width="700" height="700" loading="lazy" decoding="async">
        ${p.badge ? `<span class="card-badge">${esc(p.badge)}</span>` : ''}
        ${save ? `<span class="card-save">-${save}%</span>` : ''}
      </div>
      <div class="card-body">
        <p class="card-cat">${esc((data.categories.find((c) => c.id === p.category) || {}).name || '')}</p>
        <h3 class="card-title">${esc(p.title)}</h3>
        <p class="card-sub">${esc(p.subtitle)}</p>
        <p class="card-price">${money(p.price)}${p.compareAt > p.price ? ` <s>${money(p.compareAt)}</s>` : ''}</p>
        ${p.rating > 0 ? `<p class="card-rating" aria-label="Rated ${p.rating} out of 5">${'★'.repeat(Math.round(p.rating))}${'☆'.repeat(5 - Math.round(p.rating))} <span>${p.rating} (${p.reviews})</span></p>` : ''}
      </div>
    </a>`;
}

/* ------------------------------------------------ 运费：唯一来源是 wrangler.toml */
const tomlText = fs.existsSync(path.join(ROOT, 'wrangler.toml'))
  ? fs.readFileSync(path.join(ROOT, 'wrangler.toml'), 'utf8') : '';
const tomlVar = (k, dflt) => {
  const m = tomlText.match(new RegExp('^' + k + '\\s*=\\s*"(\\d+)"', 'm'));
  return m ? Number(m[1]) : dflt;
};
const FREE_SHIPPING_CENTS = tomlVar('FREE_SHIPPING_THRESHOLD_CENTS', 1999);
const FLAT_SHIPPING_CENTS = tomlVar('FLAT_SHIPPING_CENTS', 595);

function render(name, tokens = {}) {
  let html = fs.readFileSync(path.join(TPL, name), 'utf8');
  html = html.replace(/\{\{HEADER\}\}/g, header).replace(/\{\{FOOTER\}\}/g, footer);
  html = html.replace(/\{\{YEAR\}\}/g, String(new Date().getFullYear()));
  html = html.replace(/\{\{SITE_URL\}\}/g, SITE_URL);
  html = html.replace(/\{\{HERO_IMG\}\}/g, HERO_URL).replace(/\{\{OG_IMG\}\}/g, OG_URL);
  /* 法律主体信息：在 data/products.json 的 legal 块里改一次，全站生效 */
  const legal = data.legal || {};
  html = html.replace(/\{\{LEGAL_ENTITY\}\}/g, legal.entityName || '[LEGAL ENTITY NAME]');
  html = html.replace(/\{\{STATE_INC\}\}/g, legal.stateOfIncorporation || '[STATE OF INCORPORATION]');
  html = html.replace(/\{\{GOVERNING_STATE\}\}/g, legal.governingState || '[YOUR STATE]');
  html = html.replace(/\{\{LEGAL_ADDRESS\}\}/g, legal.registeredAddress || store.address);
  /* 运费文案：改 wrangler.toml 即可全站生效 */
  html = html.replace(/\{\{FREE_SHIP\}\}/g, money(FREE_SHIPPING_CENTS));
  html = html.replace(/\{\{SHIP_FLAT\}\}/g, money(FLAT_SHIPPING_CENTS));
  for (const [k, v] of Object.entries(tokens)) {
    html = html.split('{{' + k + '}}').join(v);
  }
  return html;
}

function write(rel, html) {
  const file = path.join(OUT, rel);
  mkdir(path.dirname(file));
  fs.writeFileSync(file, html);
}

/* ------------------------------------------------------------------ pages */
// Home
const featured = products.slice(0, 4).map(publicProduct).filter(Boolean);
write('index.html', render('index.html', {
  FEATURED: featured.map(cardHtml).join('\n'),
  CATEGORIES: data.categories.map((c) => `
      <a class="cat-card cat-${c.id}" href="/shop/?cat=${c.id}">
        <h3>${esc(c.name)}</h3>
        <p>${esc(c.blurb)}</p>
        <span class="cat-link">Shop ${esc(c.name)} →</span>
      </a>`).join('\n'),
  JSONLD: `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Store', name: store.name,
    description: store.description, url: SITE_URL + '/',
    email: store.email, address: { '@type': 'PostalAddress', streetAddress: store.address },
    makesOffer: featured.map((p) => ({ '@type': 'Offer', name: p.title, price: (p.price / 100).toFixed(2), priceCurrency: 'USD', availability: 'https://schema.org/InStock' })),
  })}</script>`,
}));

// Shop
write('shop.html', render('shop.html', {
  GRID: products.map(publicProduct).map(cardHtml).join('\n'),
  FILTERS: data.categories.map((c) => `<button class="chip" type="button" data-filter="${c.id}">${esc(c.name)}</button>`).join(''),
}));

// Product pages
for (const raw of products) {
  const p = publicProduct(raw);
  const cat = data.categories.find((c) => c.id === p.category) || {};
  const related = products.filter((x) => x.category === p.category && x.slug !== p.slug).slice(0, 3).map(publicProduct);

  const gallery = p.gallery.map((src, i) => `
        <button class="thumb${i === 0 ? ' is-active' : ''}" type="button" data-full="${src}" aria-label="View image ${i + 1}">
          <img src="${src}" alt="${esc(p.title)} view ${i + 1}" width="700" height="700" loading="${i === 0 ? 'eager' : 'lazy'}">
        </button>`).join('');

  /* 有 SKU 图的选项渲染成带图卡片（其余仍用文字胶囊） */
  const options = (p.options || []).map((o) => {
    const meta = (p.optionMeta || {})[o.name] || {};
    const withImages = o.values.filter((v) => p.variantImages[v]);
    if (withImages.length === o.values.length && o.values.length > 1) {
      return `
        <fieldset class="opt">
          <legend>${esc(o.name)} <span class="opt-hint">${o.values.length} options · ${money(p.price)} each</span></legend>
          <div class="opt-cards">
            ${o.values.map((v, i) => `
            <label class="opt-card">
              <input type="radio" name="opt-${slugOf(o.name)}" value="${esc(v)}"${i === 0 ? ' checked' : ''}>
              <img src="${esc(p.variantImages[v])}" alt="${esc(o.name)} ${esc(v)}" loading="lazy" width="200" height="200">
              <span class="opt-card-name">${esc(v)}</span>
              <span class="opt-card-meta">${esc(meta[v] || '')}</span>
            </label>`).join('')}
          </div>
        </fieldset>`;
    }
    return `
        <fieldset class="opt">
          <legend>${esc(o.name)}</legend>
          <div class="opt-row">
            ${o.values.map((v, i) => `
            <label class="opt-pill">
              <input type="radio" name="opt-${slugOf(o.name)}" value="${esc(v)}"${i === 0 ? ' checked' : ''}>
              <span>${esc(v)}</span>
            </label>`).join('')}
          </div>
        </fieldset>`;
  }).join('');

  /* 详情长图区（竖版 9:16，懒加载） */
  const screens = (p.screens || []).map((src, i) => `
        <figure class="screen">
          <img src="${src}" alt="${esc((p.screenCaptions || [])[i] || p.title + ' detail ' + (i + 1))}" loading="lazy" width="1080" height="1920">
          ${(p.screenCaptions || [])[i] ? `<figcaption>${esc(p.screenCaptions[i])}</figcaption>` : ''}
        </figure>`).join('');
  /* 无关联商品时不渲染「Pairs well with」整段 */
  const relatedSection = related.length ? `
  <section class="section section-tint">
    <div class="wrap">
      <div class="section-head">
        <h2 class="section-title">Pairs well with</h2>
        <a class="link-arrow" href="/shop/">Shop all →</a>
      </div>
      <div class="product-grid">${related.map(cardHtml).join('\n')}</div>
    </div>
  </section>` : '';
  const screenSection = p.screens && p.screens.length ? `
  <section class="section">
    <div class="wrap">
      <div class="section-head">
        <h2 class="section-title">Everything you need to know</h2>
        <p class="section-sub">Sizing, materials, how to wear it — in pictures.</p>
      </div>
      <div class="screen-stack">${screens}
      </div>
    </div>
  </section>` : '';

  const bullets = p.bullets.map((b) => `<li>${esc(b)}</li>`).join('\n        ');
  const specs = Object.entries(p.specs).map(([k, v]) => `<div class="spec-row"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('\n        ');
  const faq = p.faq.map((f) => `
        <details class="faq-item">
          <summary>${esc(f.q)}<span class="faq-plus" aria-hidden="true"></span></summary>
          <div class="faq-body"><p>${esc(f.a)}</p></div>
        </details>`).join('');
  const desc = p.description.split('\n\n').map((t) => `<p>${esc(t)}</p>`).join('\n        ');

  const jsonld = {
    '@context': 'https://schema.org', '@type': 'Product', name: p.title,
    description: p.subtitle, sku: p.supplierSku, brand: { '@type': 'Brand', name: store.name },
    image: p.gallery.map((g) => SITE_URL + g),
    offers: {
      '@type': 'Offer', url: SITE_URL + `/product/${p.slug}/`, priceCurrency: 'USD',
      price: (p.price / 100).toFixed(2),
      availability: p.stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      seller: { '@type': 'Organization', name: store.name },
    },
    ...(p.reviews > 0 ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: p.rating, reviewCount: p.reviews } } : {}),
  };

  write(`product/${p.slug}/index.html`, render('product.html', {
    P_TITLE: esc(p.title), P_SUBTITLE: esc(p.subtitle), P_CAT: esc(cat.name || ''),
    P_CAT_ID: p.category, P_SLUG: p.slug,
    P_PRICE: money(p.price),
    P_PRICE_ATTR: (p.price / 100).toFixed(2),
    P_COMPARE: p.compareAt > p.price ? `<s class="compare">${money(p.compareAt)}</s>` : '',
    P_SAVE: p.compareAt > p.price ? `<span class="pill pill-save">Save ${money(p.compareAt - p.price)}</span>` : '',
    P_BADGE: p.badge ? `<span class="pill pill-badge">${esc(p.badge)}</span>` : '',
    P_IMAGE: p.image, P_GALLERY: gallery,
    P_SCREEN_SECTION: screenSection,
    P_VARIANT_JSON: JSON.stringify(p.variantImages || {}).replace(/</g, '\\u003c'),
    P_OPTIONS: options, P_BULLETS: bullets, P_DESC: desc, P_SPECS: specs, P_FAQ: faq,
    P_RATING: String(p.rating), P_REVIEWS: String(p.reviews),
    P_STARS: '★'.repeat(Math.round(p.rating)) + '☆'.repeat(5 - Math.round(p.rating)),
    P_RATING_BLOCK: p.rating > 0
      ? `<p class="pdp-rating"><span class="stars" aria-hidden="true">${'★'.repeat(Math.round(p.rating))}${'☆'.repeat(5 - Math.round(p.rating))}</span> <span>${p.rating} · ${p.reviews} reviews</span></p>`
      : '',
    P_RATING_ATTR: String(p.rating),
    P_STOCK: p.stock > 50 ? 'In stock — ships in 1 business day'
      : p.stock > 0 ? `Low stock — only ${p.stock} left` : 'Sold out',
    P_META_DESC: esc(`${p.title} — ${p.subtitle}. Ships from our US warehouse in 3–5 days. 30-day returns.`),
    P_RELATED_SECTION: relatedSection,
    P_JSONLD: `<script type="application/ld+json">${JSON.stringify(jsonld)}</script>`,
  }));
}

// Static pages
['cart.html', 'success.html', 'about.html', 'shipping.html', 'returns.html',
  'privacy.html', 'terms.html', 'contact.html', 'admin.html', '404.html'].forEach((f) => {
  if (fs.existsSync(path.join(TPL, f))) write(f, render(f, {}));
});

/* -------------------------------------------------------- misc root files */
const urls = ['/', '/shop/', '/about/', '/shipping/', '/returns/', '/privacy/', '/terms/', '/contact/']
  .concat(products.map((p) => `/product/${p.slug}/`));
fs.writeFileSync(path.join(OUT, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  urls.map((u) => `  <url><loc>${SITE_URL}${u}</loc><changefreq>weekly</changefreq><priority>${u === '/' ? '1.0' : u.startsWith('/product/') ? '0.8' : '0.5'}</priority></url>`).join('\n') +
  `\n</urlset>\n`);

fs.writeFileSync(path.join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /api/\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);

fs.writeFileSync(path.join(OUT, '_headers'), `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self' https://api.stripe.com; form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'; base-uri 'self'
  Strict-Transport-Security: max-age=31536000; includeSubDomains

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/*.html
  Cache-Control: public, max-age=0, must-revalidate
`);

fs.writeFileSync(path.join(OUT, '_redirects'), `# 之后买了独立域名，在 Cloudflare 控制台里做 301 重定向即可
/old-product  /shop/  301
`);

/* ------------------------------------------------------------ copy assets */
function copyDir(from, to) {
  mkdir(to);
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name), dst = path.join(to, e.name);
    if (e.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}
copyDir(path.join(SRC_ASSETS, 'css'), path.join(OUT, 'assets/css'));
copyDir(path.join(SRC_ASSETS, 'js'), path.join(OUT, 'assets/js'));

/* 把运费门槛写进前端购物车（服务端仍会重算，前端只是为了显示） */
const cartJs = path.join(OUT, 'assets/js/cart.js');
if (fs.existsSync(cartJs)) {
  fs.writeFileSync(cartJs, fs.readFileSync(cartJs, 'utf8').replace(
    /var FREE = \d+, FLAT = \d+;/,
    `var FREE = ${FREE_SHIPPING_CENTS}, FLAT = ${FLAT_SHIPPING_CENTS};`));
}

console.log(`✓ built ${products.length} products → public/  (site: ${SITE_URL})`);
