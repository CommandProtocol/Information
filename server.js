#!/usr/bin/env node
/**
 * server.js — server cục bộ cho Campaign Codex.
 *   node server.js           (mặc định http://localhost:5500, đổi bằng biến môi trường PORT)
 *
 * Mỗi lần trình duyệt xin /data/lore-index.json, server quét lại content/ ngay lúc đó
 * nên thêm/sửa/xóa file .md rồi F5 là thấy. Không cần chạy build-index.js.
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { generate, getWarnings } = require("./js/build-index.js");

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 5500;
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".woff": "font/woff", ".woff2": "font/woff2"
};

const send = (res, status, body, type = "text/plain; charset=utf-8") => {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
};

let lastWarnings = "";

const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname); }
  catch { return send(res, 400, "Bad request"); }

  if (pathname === "/data/lore-index.json") {
    try {
      const { categories } = generate();
      const text = getWarnings().join("\n");
      if (text !== lastWarnings) { lastWarnings = text; if (text) console.warn(text.replace(/^/gm, "  ⚠ ")); }
      return send(res, 200, JSON.stringify({ live: true, categories }), MIME[".json"]);
    } catch (error) {
      console.error("✘ " + error.message);
      return send(res, 500, error.message);
    }
  }

  if (pathname.endsWith("/")) pathname += "index.html";
  const file = path.join(ROOT, pathname);
  const rel = path.relative(ROOT, file);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return send(res, 403, "Forbidden");

  fs.stat(file, (error, stat) => {
    if (error || !stat.isFile()) return send(res, 404, "Not found");
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-store"
    });
    fs.createReadStream(file).pipe(res);
  });
});

server.on("error", (error) => {
  console.error(error.code === "EADDRINUSE"
    ? `✘ Cổng ${PORT} đang bị dùng (có thể server cũ vẫn đang chạy). Tắt nó hoặc chạy: set PORT=5501 && node server.js`
    : "✘ " + error.message);
  process.exit(1);
});

server.listen(PORT, () => console.log(`Campaign Codex đang chạy: http://localhost:${PORT}`));
