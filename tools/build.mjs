/* Сборка сайта FH Parts для продакшена (SEO).
 *
 *   cd tools && npm install        (один раз)
 *   node tools/build.mjs           (результат в папке dist/)
 *
 * Что делает:
 *  - копирует сайт в dist/;
 *  - для каждого товара создаёт страницу /zapchasti/<id>/, для каждой модели — /zapchasti/model/<slug>/.
 *    Страницы собираются тем же кодом js/product.js и js/catalog.js в виртуальном браузере (jsdom),
 *    поэтому выглядят как раньше, но текст уже есть в HTML и виден поисковикам;
 *  - добавляет canonical, Open Graph (превью в WhatsApp/Telegram) и разметку Schema.org;
 *  - создаёт sitemap.xml и robots.txt;
 *  - делает WebP-копии фото (img/x.jpg.webp), nginx отдаёт их браузерам, которые поддерживают WebP.
 *
 * Товары, модели и категории берутся из data/products.js — отдельно ничего править не нужно.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import sharp from "sharp";

const SITE = "https://fhparts.online";
const STORE = {
  name: "FH Parts",
  phone: "+77072435059",
  street: "ул. Соболева, 118",
  city: "Алматы",
  country: "KZ",
  addressText: "Казахстан, г. Алматы, ул. Соболева, 118"
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outArg = process.argv.indexOf("--out");
const OUT = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : path.join(ROOT, "dist");
const COPY = ["css", "data", "img", "js", "video", "index.html", "product.html"];

/* ---------- данные каталога ---------- */
const W = {};
new Function("window", fs.readFileSync(path.join(ROOT, "data/products.js"), "utf8"))(W);
const { PRODUCTS, MODELS, CATEGORIES } = W;
if (!PRODUCTS || !PRODUCTS.length) throw new Error("data/products.js: товары не найдены");

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const abs = (p) => SITE + "/" + String(p).replace(/^\/+/, "").replace(/\?.*$/, "");
const productPath = (p) => "/zapchasti/" + encodeURIComponent(p.id) + "/";
const modelPath = (m) => "/zapchasti/model/" + slug(m) + "/";
const catName = (id) => (CATEGORIES.find((c) => c.id === id) || {}).name || "";
const sku = (p) => "FH-" + String(PRODUCTS.indexOf(p) + 1).padStart(3, "0");
const jsonSafe = (o) => JSON.stringify(o).replace(/</g, "\\u003c");
const today = new Date().toISOString().slice(0, 10);

const ids = new Set();
for (const p of PRODUCTS) {
  if (!/^[a-z0-9-]+$/.test(p.id)) throw new Error("Недопустимый id товара: " + p.id);
  if (ids.has(p.id)) throw new Error("Повторяется id товара: " + p.id);
  ids.add(p.id);
}

/* ---------- копирование ---------- */
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const f of COPY) {
  const src = path.join(ROOT, f);
  if (fs.existsSync(src)) fs.cpSync(src, path.join(OUT, f), { recursive: true });
}

/* ---------- рендер страницы через jsdom ---------- */
function render(template, { url, page, title, description, image, ogType, jsonld, tweak }) {
  const html = fs.readFileSync(path.join(ROOT, template), "utf8");
  const dom = new JSDOM(html, { url: SITE + url, runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  const doc = window.document;
  window.FH_BUILD = true;
  window.FH_PAGE = page || {};

  const scripts = [...doc.querySelectorAll("script[src]")];
  for (const s of scripts) {
    const src = s.getAttribute("src").replace(/\?.*$/, "");
    if (/^(https?:)?\/\//.test(src)) continue;
    window.eval(fs.readFileSync(path.join(ROOT, src), "utf8"));
  }
  doc.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
  if (tweak) tweak(doc);

  const head = doc.head;
  const add = (tag, attrs) => {
    const el = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    head.appendChild(el);
    return el;
  };

  // <base> сразу после charset: относительные пути (css/, img/, js/) работают на вложенных страницах
  const base = doc.createElement("base");
  base.setAttribute("href", "/");
  head.insertBefore(base, head.querySelector('meta[charset]').nextSibling);

  if (title) doc.title = title;
  const desc = head.querySelector('meta[name="description"]');
  if (description) desc.setAttribute("content", description);
  const finalDesc = desc ? desc.getAttribute("content") : "";

  add("link", { rel: "canonical", href: SITE + url });
  add("meta", { property: "og:type", content: ogType || "website" });
  add("meta", { property: "og:site_name", content: STORE.name });
  add("meta", { property: "og:locale", content: "ru_RU" });
  add("meta", { property: "og:title", content: doc.title });
  add("meta", { property: "og:description", content: finalDesc });
  add("meta", { property: "og:url", content: SITE + url });
  add("meta", { property: "og:image", content: abs(image || "img/logo.png") });
  add("meta", { name: "twitter:card", content: "summary_large_image" });
  for (const block of [].concat(jsonld || [])) {
    const s = doc.createElement("script");
    s.setAttribute("type", "application/ld+json");
    s.textContent = jsonSafe(block);
    head.appendChild(s);
  }

  // флаги для js/*.js на клиенте — до первого скрипта страницы
  const flag = doc.createElement("script");
  flag.textContent = "window.FH_BUILD=true;window.FH_PAGE=" + jsonSafe(page || {}) + ";";
  scripts[0].parentNode.insertBefore(flag, scripts[0]);

  const out = dom.serialize();
  window.close();
  return out;
}

function write(urlPath, html) {
  const file = path.join(OUT, urlPath, urlPath.endsWith("/") ? "index.html" : "");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
}

/* ---------- Schema.org ---------- */
const storeLd = {
  "@context": "https://schema.org",
  "@type": "AutoPartsStore",
  "@id": SITE + "/#store",
  name: STORE.name,
  description: "Авторазбор и контрактные б/у запчасти Toyota и Lexus из Дубая: Land Cruiser, Prado, Lexus LX и GX. Склад в Алматы, доставка по Казахстану и в Россию.",
  url: SITE + "/",
  logo: abs("img/logo.png"),
  image: abs("img/logo.png"),
  telephone: STORE.phone,
  address: { "@type": "PostalAddress", streetAddress: STORE.street, addressLocality: STORE.city, addressCountry: STORE.country },
  openingHoursSpecification: [{
    "@type": "OpeningHoursSpecification",
    dayOfWeek: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
    opens: "00:00", closes: "23:59"
  }],
  areaServed: [{ "@type": "Country", name: "Казахстан" }, { "@type": "Country", name: "Россия" }],
  sameAs: ["https://wa.me/77072435059"]
};
const crumbs = (items) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: items.map(([name, url], i) => ({ "@type": "ListItem", position: i + 1, name, item: SITE + url }))
});

/* Название сайта в выдаче Google («FH Parts» вместо домена) — только на главной */
const websiteLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  "@id": SITE + "/#website",
  name: STORE.name,
  alternateName: ["FHParts", "FH Parts Алматы", "fhparts.online"],
  url: SITE + "/",
  inLanguage: "ru",
  publisher: { "@id": SITE + "/#store" }
};

/* ---------- главная ---------- */
write("/", render("index.html", { url: "/", jsonld: [websiteLd, storeLd] }));

/* ---------- страницы товаров ---------- */
for (const p of PRODUCTS) {
  const url = productPath(p);
  write(url, render("product.html", {
    url,
    page: { id: p.id },
    image: p.images[0],
    ogType: "product",
    jsonld: [
      {
        "@context": "https://schema.org",
        "@type": "Product",
        name: p.title,
        description: p.description,
        sku: sku(p),
        category: catName(p.category),
        image: p.images.map(abs),
        url: SITE + url,
        ...(p.models && p.models.length ? { isAccessoryOrSparePartFor: p.models.map((m) => ({ "@type": "Car", name: m })) } : {}),
        seller: { "@id": SITE + "/#store" }
      },
      crumbs([["Главная", "/"], [catName(p.category), "/?cat=" + p.category], [p.title, url]])
    ]
  }));
}

/* ---------- страницы моделей ---------- */
const modelPages = [];
for (const m of MODELS) {
  const list = PRODUCTS.filter((p) => (p.models || []).includes(m));
  if (!list.length) continue;
  const url = modelPath(m);
  modelPages.push(url);
  const examples = list.slice(0, 4).map((p) => p.title.split(/ (?:Land Cruiser|Lexus|Prado|Toyota)/)[0].toLowerCase()).join(", ");
  write(url, render("index.html", {
    url,
    page: { model: m },
    title: "Запчасти " + m + " в Алматы — контрактные б/у из Дубая | FH Parts",
    description: "Контрактные запчасти " + m + " в наличии: " + list.length + " поз. (" + examples + " и др.). Склад в Алматы, ул. Соболева, 118. Доставка по Казахстану и в Россию. WhatsApp +7 707 243 50 59, круглосуточно.",
    image: list[0].images[0],
    jsonld: [storeLd, crumbs([["Главная", "/"], ["Запчасти " + m, url]])],
    tweak(doc) {
      const h1 = doc.querySelector(".hero h1");
      if (h1) {
        h1.textContent = "Контрактные запчасти для ";
        const em = doc.createElement("em");
        em.textContent = m;
        h1.appendChild(em);
      }
    }
  }));
}

/* ---------- sitemap.xml и robots.txt ---------- */
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const urlTag = (loc, prio, images = []) =>
  "  <url>\n    <loc>" + esc(SITE + loc) + "</loc>\n    <lastmod>" + today + "</lastmod>\n    <priority>" + prio + "</priority>\n" +
  images.map((i) => "    <image:image><image:loc>" + esc(abs(i)) + "</image:loc></image:image>\n").join("") +
  "  </url>\n";
fs.writeFileSync(path.join(OUT, "sitemap.xml"),
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n' +
  urlTag("/", "1.0") +
  modelPages.map((u) => urlTag(u, "0.8")).join("") +
  PRODUCTS.map((p) => urlTag(productPath(p), "0.6", p.images)).join("") +
  "</urlset>\n");
fs.writeFileSync(path.join(OUT, "robots.txt"), "User-agent: *\nAllow: /\n\nSitemap: " + SITE + "/sitemap.xml\n");

/* ---------- WebP ---------- */
let webp = 0, before = 0, after = 0;
for (const f of fs.readdirSync(path.join(OUT, "img"))) {
  if (!/\.(jpe?g|png)$/i.test(f)) continue;
  const src = path.join(OUT, "img", f);
  const buf = await sharp(src).rotate()
    .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 78 }).toBuffer();
  const size = fs.statSync(src).size;
  before += size;
  if (buf.length < size) { fs.writeFileSync(src + ".webp", buf); webp++; after += buf.length; } else { after += size; }
}

console.log(`Готово: ${OUT}`);
console.log(`  страниц товаров: ${PRODUCTS.length}, страниц моделей: ${modelPages.length}`);
console.log(`  WebP: ${webp} фото, ${(before / 1048576).toFixed(1)} МБ → ${(after / 1048576).toFixed(1)} МБ`);
