#!/usr/bin/env node
/**
 * build-index.js — quét thư mục content/ và sinh data/lore-index.json
 *
 *   node build-index.js            chạy 1 lần
 *   node build-index.js --watch    tự sinh lại mỗi khi content/ thay đổi (Node 20+ trên Linux)
 *
 * Quy ước thư mục:
 *   content/<category>/<bai>.md                    -> bài thường
 *   content/<category>/<bai>/<con>.md              -> bài con của <bai>.md
 *   content/<category>/<bai>/<con>/<chau>.md       -> bài con của <con>.md (lồng sâu tùy ý)
 *   content/<category>/<thu-muc>/index.md          -> bài cha nếu không có <thu-muc>.md
 *   content/<category>/_category.json              -> (tuỳ chọn) { "name": "...", "description": "..." }
 *
 * Frontmatter (tuỳ chọn) ở đầu file .md:
 *   ---
 *   title: Cyberpsychosis
 *   tags: [Medical, Neural Conflict]
 *   classification: MEDICAL FILE
 *   order: 2
 *   ---
 *
 * File/thư mục bắt đầu bằng "_" bị bỏ qua (trừ _category.json). README.md và index.md không tính là bài riêng.
 */
"use strict";

const fs = require("fs");
const path = require("path");

// Tự tìm thư mục gốc (nơi có content/), nên đặt script ở gốc hay trong js/ đều chạy được
function findRoot() {
  for (let d = __dirname; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, "content"))) return d;
    if (path.dirname(d) === d) return process.cwd();
  }
}
const ROOT = findRoot();
const CONTENT_DIR = path.join(ROOT, "content");
const OUT_FILE = path.join(ROOT, "data", "lore-index.json");

let warnings = [];
const warn = (message) => warnings.push(message);

const toPosix = (p) => p.split(path.sep).join("/");
const stripQuotes = (s) => s.replace(/^(["'])(.*)\1$/, "$2");
const prettify = (slug) => slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const slugify = (text) =>
  text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

function parseFrontmatter(text) {
  const match = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { meta: {}, body: text };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^\[.*\]$/.test(value)) {
      value = value.slice(1, -1).split(",").map((s) => stripQuotes(s.trim())).filter(Boolean);
    } else {
      value = stripQuotes(value);
    }
    meta[kv[1]] = value;
  }
  return { meta, body: text.slice(match[0].length) };
}

function toTags(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim()) return value.split(",").map((s) => s.trim()).filter(Boolean);
  return undefined;
}

/** Đọc manifest cũ để giữ lại tags/classification/tên category/thứ tự đã khai báo tay. */
function readPrevious() {
  const prev = { categories: new Map(), articles: new Map() };
  if (!fs.existsSync(OUT_FILE)) return prev;
  try {
    const manifest = JSON.parse(fs.readFileSync(OUT_FILE, "utf8"));
    let pos = 0;
    const walk = (list) => list.forEach((a) => {
      prev.articles.set(a.id, { ...a, pos: pos++ });
      walk(a.children || []);
    });
    (manifest.categories || []).forEach((category, index) => {
      prev.categories.set(category.id, { ...category, pos: index });
      walk(category.articles || []);
      (category.subcategories || []).forEach((sub) => walk(sub.articles || []));
    });
  } catch (error) {
    warn(`Không đọc được manifest cũ: ${error.message}`);
  }
  return prev;
}

function buildArticle(absFile, id, prev) {
  const { meta, body } = parseFrontmatter(fs.readFileSync(absFile, "utf8"));
  const h1 = body.match(/^#\s+(.+?)\s*#*\s*$/m);
  const old = prev.articles.get(id) || {};
  const article = {
    id,
    title: meta.title || (h1 && h1[1].trim()) || prettify(path.basename(absFile, ".md")),
    file: toPosix(path.relative(ROOT, absFile)),
    tags: toTags(meta.tags) || old.tags || [],
    classification: meta.classification || old.classification || "DATABASE RECORD"
  };
  let order = 5000;
  if (meta.order !== undefined && !Number.isNaN(Number(meta.order))) order = Number(meta.order);
  else if (old.pos !== undefined) order = 1000 + old.pos;
  return { article, order };
}

// Thư mục chỉ chứa ảnh/tài nguyên (không có .md ở bất kỳ cấp nào) sẽ bị bỏ qua
function hasMarkdown(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).some((e) =>
    e.isFile() ? /\.md$/i.test(e.name)
      : !e.name.startsWith("_") && !e.name.startsWith(".") && hasMarkdown(path.join(dir, e.name)));
}

function scanItems(dir, idPrefix, prev) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const isMd = (e) => e.isFile() && /\.md$/i.test(e.name) && !e.name.startsWith("_") && !/^(readme|index)\.md$/i.test(e.name);
  const isFolder = (e) => e.isDirectory() && !e.name.startsWith("_") && !e.name.startsWith(".") && hasMarkdown(path.join(dir, e.name));
  const files = entries.filter(isMd);
  const dirs = entries.filter(isFolder);
  const usedDirs = new Set();
  const items = [];

  const add = (absFile, slug, childDir) => {
    const id = idPrefix + slug;
    const item = buildArticle(absFile, id, prev);
    if (childDir) {
      const kids = scanDir(childDir, id + "-", prev);
      if (kids.length) item.article.children = kids;
    }
    items.push(item);
  };

  for (const file of files) {
    const base = file.name.replace(/\.md$/i, "");
    const childDir = dirs.find((d) => d.name === base);
    if (childDir) usedDirs.add(childDir.name);
    add(path.join(dir, file.name), slugify(base) || base, childDir && path.join(dir, childDir.name));
  }

  for (const folder of dirs) {
    if (usedDirs.has(folder.name)) continue;
    const full = path.join(dir, folder.name);
    const index = ["index.md", "_index.md"].map((n) => path.join(full, n)).find((p) => fs.existsSync(p));
    if (index) {
      add(index, slugify(folder.name) || folder.name, full);
    } else {
      warn(`Thư mục "${toPosix(path.relative(ROOT, full))}" không có ${folder.name}.md hoặc index.md cạnh nó -> bài bên trong được đưa lên cùng cấp.`);
      items.push(...scanItems(full, idPrefix + (slugify(folder.name) || folder.name) + "-", prev));
    }
  }
  return items;
}

function scanDir(dir, idPrefix, prev) {
  return scanItems(dir, idPrefix, prev)
    .sort((a, b) => a.order - b.order || a.article.title.localeCompare(b.article.title, "vi"))
    .map((item) => item.article);
}

function generate() {
  warnings = [];
  if (!fs.existsSync(CONTENT_DIR)) throw new Error(`Không thấy thư mục ${CONTENT_DIR}`);

  const prev = readPrevious();
  const folderNames = fs.readdirSync(CONTENT_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("_") && !e.name.startsWith("."))
    .map((e) => e.name);

  const ids = [...new Set([...prev.categories.keys(), ...folderNames.sort()])];
  const categories = ids.map((id) => {
    const old = prev.categories.get(id) || {};
    const dir = path.join(CONTENT_DIR, id);
    let meta = {};
    const metaFile = path.join(dir, "_category.json");
    if (fs.existsSync(metaFile)) {
      try { meta = JSON.parse(fs.readFileSync(metaFile, "utf8")); }
      catch (error) { warn(`_category.json của "${id}" bị lỗi: ${error.message}`); }
    }
    return {
      pos: old.pos !== undefined ? old.pos : 1e6,
      category: {
        id,
        name: meta.name || old.name || prettify(id),
        description: meta.description || old.description || "",
        articles: fs.existsSync(dir) ? scanDir(dir, "", prev) : []
      }
    };
  }).sort((a, b) => a.pos - b.pos).map((x) => x.category);

  // kiểm tra trùng id
  const seen = new Set();
  let total = 0, children = 0;
  const walk = (list, depth) => list.forEach((a) => {
    total++; if (depth) children++;
    if (seen.has(a.id)) warn(`Trùng id "${a.id}" (${a.file}) - hãy đổi tên file.`);
    seen.add(a.id);
    walk(a.children || [], depth + 1);
  });
  categories.forEach((c) => walk(c.articles, 0));

  return { categories, total, children };
}

function build() {
  const { categories, total, children } = generate();
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify({ categories }, null, 2) + "\n", "utf8");
  console.log(`✔ ${toPosix(path.relative(ROOT, OUT_FILE))}: ${categories.length} categories, ${total} bài (${children} bài con)`);
  warnings.forEach((w) => console.warn("  ⚠ " + w));
}

let watching = false;

function run() {
  try { build(); } catch (error) { console.error("✘ " + error.message); if (!watching) process.exit(1); }
}

if (require.main === module) {
  watching = process.argv.includes("--watch");
  run();
  if (watching) {
    let timer;
    fs.watch(CONTENT_DIR, { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(run, 300);
    });
    console.log("Đang theo dõi content/ ... (Ctrl+C để dừng)");
  }
}

module.exports = { generate, getWarnings: () => warnings };
