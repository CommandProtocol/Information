(() => {
  "use strict";

  const state = {
    manifest: null,
    articles: [],          // danh sách phẳng, theo thứ tự cha -> con
    byId: new Map(),
    expanded: new Set(),   // id các bài đang mở danh sách con trong sidebar
    activeId: null,
    query: "",
    section: "all"
  };
  const $ = (selector) => document.querySelector(selector);
  const categoryTree = $("#category-tree");
  const articleView = $("#article-view");
  const toc = $("#table-of-contents");

  const escapeHTML = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));

  async function fetchText(path) {
    // no-cache: luôn hỏi lại server, nên sửa file .md / manifest xong chỉ cần F5
    const response = await fetch(path, { cache: "no-cache" });
    if (!response.ok) throw new Error(`Không thể tải ${path} (${response.status})`);
    return response.text();
  }

  const stripQuotes = (value) => value.replace(/^(["'])(.*)\1$/, "$2");
  const prettify = (slug) => slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());

  function parseFrontmatter(text) {
    const match = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    if (!match) return { meta: {}, body: text };
    const meta = {};
    for (const line of match[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
      if (!kv) continue;
      let value = kv[2].trim();
      value = /^\[.*\]$/.test(value)
        ? value.slice(1, -1).split(",").map((item) => stripQuotes(item.trim())).filter(Boolean)
        : stripQuotes(value);
      meta[kv[1]] = value;
    }
    return { meta, body: text.slice(match[0].length) };
  }
  const stripFrontmatter = (text) => parseFrontmatter(text).body;

  // Biến manifest (có children lồng nhau) thành danh sách phẳng.
  // Vẫn đọc được manifest kiểu cũ có "subcategories".
  function flattenManifest(manifest) {
    const list = [];
    const walk = (nodes, category, parent, depth) => {
      nodes.forEach(node => {
        const article = {
          ...node,
          categoryId: category.id,
          categoryName: category.name,
          parentId: parent ? parent.id : null,
          depth,
          childIds: (node.children || []).map(child => child.id)
        };
        delete article.children;
        list.push(article);
        walk(node.children || [], category, article, depth + 1);
      });
    };
    manifest.categories.forEach(category => {
      const roots = [
        ...(category.articles || []),
        ...(category.subcategories || []).flatMap(sub => sub.articles || [])
      ];
      walk(roots, category, null, 0);
    });
    return list;
  }


  // ---------------------------------------------------------------------------
  // TỰ QUÉT content/ qua trang "Index of /content/" của server (python http.server,
  // Live Server, http-server...). Không cần chạy script. Nếu server không có
  // directory listing thì tự rơi về data/lore-index.json.
  // ---------------------------------------------------------------------------
  async function listDir(dirPath) {
    const response = await fetch(dirPath, { cache: "no-cache" });
    if (!response.ok) throw new Error(`${dirPath} (${response.status})`);
    const doc = new DOMParser().parseFromString(await response.text(), "text/html");
    const base = new URL(dirPath, location.href);
    const files = [];
    const dirs = [];
    doc.querySelectorAll("a[href]").forEach((anchor) => {
      let url;
      try { url = new URL(anchor.getAttribute("href"), base); } catch { return; }
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
      const rest = decodeURIComponent(url.pathname.slice(base.pathname.length));
      if (!rest || rest === "/") return;
      if (rest.endsWith("/")) { if (!rest.slice(0, -1).includes("/")) dirs.push(rest.slice(0, -1)); }
      else if (!rest.includes("/")) files.push(rest);
    });
    return { files, dirs };
  }

  async function buildArticle(filePath, id, previous) {
    let text = "";
    try { text = await fetchText(filePath); }
    catch (error) { console.warn("Không đọc được", filePath, error.message); }
    const { meta, body } = parseFrontmatter(text);
    const h1 = body.match(/^#\s+(.+?)\s*#*\s*$/m);
    const old = previous.get(id) || {};
    const tags = Array.isArray(meta.tags) ? meta.tags
      : (typeof meta.tags === "string" && meta.tags ? meta.tags.split(",").map((t) => t.trim()).filter(Boolean) : null);
    let order = 5000;
    if (meta.order !== undefined && !Number.isNaN(Number(meta.order))) order = Number(meta.order);
    else if (old.pos !== undefined) order = 1000 + old.pos;
    const baseName = filePath.split("/").pop().replace(/\.md$/i, "");
    return {
      order,
      article: {
        id,
        title: meta.title || h1?.[1].trim() || prettify(baseName),
        file: filePath,
        tags: tags || old.tags || [],
        classification: meta.classification || old.classification || "DATABASE RECORD"
      }
    };
  }

  async function scanItems(dirPath, idPrefix, previous) {
    const { files, dirs } = await listDir(dirPath);
    const mdFiles = files.filter((n) => /\.md$/i.test(n) && !n.startsWith("_") && !/^(readme|index)\.md$/i.test(n));
    const folders = dirs.filter((n) => !n.startsWith("_") && !n.startsWith("."));
    const used = new Set();
    const jobs = [];

    const withChildren = async (filePath, id, childDir) => {
      const item = await buildArticle(filePath, id, previous);
      if (childDir) {
        const kids = await scanDir(childDir, id + "-", previous);
        if (kids.length) item.article.children = kids;
      }
      return [item];
    };

    mdFiles.forEach((name) => {
      const base = name.replace(/\.md$/i, "");
      const hasFolder = folders.includes(base);
      if (hasFolder) used.add(base);
      jobs.push(withChildren(`${dirPath}${name}`, idPrefix + (slugify(base) || base), hasFolder ? `${dirPath}${base}/` : null));
    });

    folders.filter((n) => !used.has(n)).forEach((folder) => {
      const full = `${dirPath}${folder}/`;
      const slug = slugify(folder) || folder;
      jobs.push((async () => {
        const listing = await listDir(full);
        const indexName = ["index.md", "_index.md"].find((n) => listing.files.includes(n));
        if (indexName) return withChildren(`${full}${indexName}`, idPrefix + slug, full);
        return scanItems(full, `${idPrefix}${slug}-`, previous); // không có bài cha -> đưa lên cùng cấp
      })());
    });

    return (await Promise.all(jobs)).flat();
  }

  async function scanDir(dirPath, idPrefix, previous) {
    return (await scanItems(dirPath, idPrefix, previous))
      .sort((a, b) => a.order - b.order || a.article.title.localeCompare(b.article.title, "vi"))
      .map((item) => item.article);
  }

  // Trả về manifest dựng từ thư mục, hoặc null nếu server không cho liệt kê thư mục.
  async function scanContent(oldManifest) {
    let root;
    try { root = await listDir("content/"); } catch { return null; }
    const folderNames = root.dirs.filter((n) => !n.startsWith("_") && !n.startsWith(".")).sort();
    if (!folderNames.length) return null;

    const oldCategories = new Map((oldManifest?.categories || []).map((c, i) => [c.id, { ...c, pos: i }]));
    const previous = new Map(oldManifest ? flattenManifest(oldManifest).map((a, i) => [a.id, { ...a, pos: i }]) : []);

    const ids = [...new Set([...oldCategories.keys(), ...folderNames])];
    const categories = await Promise.all(ids.map(async (id) => {
      const old = oldCategories.get(id) || {};
      const dir = `content/${id}/`;
      let meta = {};
      let articles = [];
      if (folderNames.includes(id)) {
        const listing = await listDir(dir);
        if (listing.files.includes("_category.json")) {
          try { meta = JSON.parse(await fetchText(`${dir}_category.json`)); } catch { /* bỏ qua */ }
        }
        articles = await scanDir(dir, "", previous);
      }
      return {
        pos: old.pos ?? 1e6,
        category: { id, name: meta.name || old.name || prettify(id), description: meta.description || old.description || "", articles }
      };
    }));
    return { categories: categories.sort((a, b) => a.pos - b.pos).map((x) => x.category) };
  }

  async function initialize() {
    try {
      let fileManifest = null;
      try { fileManifest = JSON.parse(await fetchText("data/lore-index.json")); } catch { /* không bắt buộc nếu server có directory listing */ }
      let scanned = null;
      try { scanned = fileManifest?.live ? null : await scanContent(fileManifest); }
      catch (error) { console.warn("Auto-scan lỗi, dùng manifest:", error); }
      if (!scanned && !fileManifest?.live) console.info("Server không có directory listing -> dùng data/lore-index.json (chạy build-index.js để cập nhật).");
      state.manifest = scanned || fileManifest;
      const badge = document.querySelector(".sidebar-footer span:last-child");
      if (badge) badge.textContent = scanned ? "AUTO-SCAN // LIVE" : fileManifest?.live ? "SERVER // LIVE" : "MANIFEST // STATIC";
      if (!state.manifest) throw new Error("Không quét được content/ và cũng không đọc được data/lore-index.json.");
      state.articles = flattenManifest(state.manifest);
      state.byId = new Map(state.articles.map(article => [article.id, article]));

      $("#article-count").textContent = `${state.articles.length} RECORDS`;
      $("#welcome-count").textContent = String(state.articles.length).padStart(2, "0");
      renderTree();
      const requested = location.hash.match(/article=([^&]+)/)?.[1];
      if (requested && state.byId.has(decodeURIComponent(requested))) {
        await openArticle(decodeURIComponent(requested));
      }
    } catch (error) {
      categoryTree.innerHTML = `<div class="article-error">ARCHIVE LOAD FAILURE<br>${escapeHTML(error.message)}<br><br>Hãy chạy website qua localhost, không mở index.html trực tiếp.</div>`;
    }
  }

  // Các bài hiển thị: khớp section + search. Khi search, kéo theo cả bài cha để giữ được cây.
  function visibleIds() {
    const query = state.query.toLowerCase();
    const matches = state.articles.filter(article => {
      if (state.section !== "all" && article.categoryId !== state.section) return false;
      if (!query) return true;
      return `${article.title} ${article.categoryName} ${(article.tags || []).join(" ")}`.toLowerCase().includes(query);
    });
    const ids = new Set(matches.map(article => article.id));
    if (query) {
      matches.forEach(article => {
        let parentId = article.parentId;
        while (parentId) {
          ids.add(parentId);
          parentId = state.byId.get(parentId)?.parentId;
        }
      });
    }
    return ids;
  }

  function renderTree() {
    const visible = visibleIds();
    if (!visible.size) {
      categoryTree.innerHTML = `<p class="tree-empty">NO MATCHING RECORDS</p>`;
      return;
    }

    const renderNode = (article) => {
      const kids = article.childIds.map(id => state.byId.get(id)).filter(kid => kid && visible.has(kid.id));
      const open = kids.length > 0 && (state.query !== "" || state.expanded.has(article.id));
      const caret = kids.length
        ? `<span class="tree-caret" data-toggle="${escapeHTML(article.id)}" aria-label="Toggle sub-records">${open ? "▾" : "▸"}</span>`
        : "";
      const count = kids.length ? `<span class="tree-count">${kids.length}</span>` : "";
      return `<div class="tree-node">
        <button class="tree-article ${article.id === state.activeId ? "active" : ""} ${kids.length ? "has-children" : ""}" type="button" data-article="${escapeHTML(article.id)}">${caret}<span class="tree-title">${escapeHTML(article.title)}</span>${count}</button>
        ${open ? `<div class="tree-children">${kids.map(renderNode).join("")}</div>` : ""}
      </div>`;
    };

    const categories = state.manifest.categories.filter(category =>
      state.articles.some(article => article.categoryId === category.id && visible.has(article.id))
    );
    categoryTree.innerHTML = categories.map(category => {
      const roots = state.articles.filter(article =>
        article.categoryId === category.id && !article.parentId && visible.has(article.id)
      );
      return `<section class="tree-category">
        <div class="tree-category-title">${escapeHTML(category.name)}</div>
        ${roots.map(renderNode).join("")}
      </section>`;
    }).join("");
  }

  function slugify(text) {
    return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }

  function buildTOC() {
    const headings = [...articleView.querySelectorAll("h2, h3")];
    if (!headings.length) {
      toc.innerHTML = `<p class="toc-empty">Không có heading trong hồ sơ này.</p>`;
      return;
    }
    headings.forEach((heading, index) => {
      heading.id = heading.id || `${slugify(heading.textContent)}-${index}`;
    });
    toc.innerHTML = headings.map(heading =>
      `<a class="toc-link ${heading.tagName === "H3" ? "level-3" : ""}" href="#${heading.id}">${escapeHTML(heading.textContent)}</a>`
    ).join("");
    toc.querySelectorAll("a").forEach(link => link.addEventListener("click", event => {
      event.preventDefault();
      document.getElementById(decodeURIComponent(link.hash.slice(1)))?.scrollIntoView({ behavior: "smooth", block: "start" });
      toc.querySelectorAll("a").forEach(item => item.classList.toggle("active", item === link));
    }));
  }

  function resolveMarkdownLinks() {
    const byPath = new Map(state.articles.map(article => [article.file.replace(/\\/g, "/"), article.id]));
    articleView.querySelectorAll('a[href$=".md"]').forEach(link => {
      const raw = link.getAttribute("href");
      const resolved = new URL(raw, `http://local/${state.byId.get(state.activeId).file}`);
      const relativePath = decodeURIComponent(resolved.pathname.replace(/^\/+/, ""));
      const id = byPath.get(relativePath);
      if (id) {
        link.href = `#article=${encodeURIComponent(id)}`;
        link.addEventListener("click", event => {
          event.preventDefault();
          openArticle(id);
        });
      }
    });
  }

  function subRecordsHTML(article) {
    const kids = article.childIds.map(id => state.byId.get(id)).filter(Boolean);
    if (!kids.length) return "";
    const cards = kids.map(child => `<button class="sub-record" type="button" data-article="${escapeHTML(child.id)}">
      <strong>${escapeHTML(child.title)}</strong>
      <span>${escapeHTML(child.classification || "DATABASE RECORD")}${child.childIds.length ? ` // ${child.childIds.length} SUB-RECORDS` : ""}</span>
    </button>`).join("");
    return `<section class="sub-records"><p class="sub-records-title">SUB-RECORDS // ${String(kids.length).padStart(2, "0")}</p><div class="sub-record-list">${cards}</div></section>`;
  }

  async function openArticle(id) {
    const article = state.byId.get(id);
    if (!article) return;
    state.activeId = id;

    // mở bài này và toàn bộ bài cha của nó trong sidebar
    state.expanded.add(id);
    const ancestors = [];
    let parentId = article.parentId;
    while (parentId) {
      state.expanded.add(parentId);
      const parent = state.byId.get(parentId);
      ancestors.unshift(parent);
      parentId = parent?.parentId;
    }
    renderTree();

    const category = state.manifest.categories.find(item => item.id === article.categoryId);
    $("#breadcrumb").innerHTML = [
      "DATABASE",
      category?.name || "RECORD",
      ...ancestors.map(item => item.title),
      article.title
    ].map(label => `<span>${escapeHTML(label.toUpperCase())}</span>`).join("<b>/</b>");

    articleView.innerHTML = `<p class="dbx-state"><span class="dbx-spinner"></span>Retrieving record...</p>`;
    $("#article-navigation").classList.remove("hidden");
    try {
      const markdown = stripFrontmatter(await fetchText(article.file));
      if (!window.marked) throw new Error("Markdown renderer chưa tải được. Kiểm tra kết nối internet hoặc CDN.");
      const rendered = window.marked.parse(markdown, { gfm: true, breaks: false });
      articleView.innerHTML = `<article class="article-document"><p class="article-kicker">${escapeHTML(article.classification || "DATABASE RECORD")} // ${escapeHTML(article.categoryName)}</p>${rendered}${subRecordsHTML(article)}</article>`;
      resolveMarkdownLinks();
      buildTOC();
      const ordered = state.articles;
      const index = ordered.findIndex(item => item.id === id);
      $("#article-position").textContent = `RECORD ${String(index + 1).padStart(2, "0")} / ${String(ordered.length).padStart(2, "0")}`;
      $("#previous-article").disabled = index <= 0;
      $("#next-article").disabled = index >= ordered.length - 1;
      $("#previous-article").dataset.target = ordered[index - 1]?.id || "";
      $("#next-article").dataset.target = ordered[index + 1]?.id || "";
      history.replaceState(null, "", `#article=${encodeURIComponent(id)}`);
      articleView.scrollIntoView({ block: "start" });
    } catch (error) {
      articleView.innerHTML = `<div class="article-error"><strong>RECORD RETRIEVAL FAILURE</strong><p>${escapeHTML(error.message)}</p></div>`;
      toc.innerHTML = `<p class="toc-empty">Unable to build contents.</p>`;
    }
  }

  categoryTree.addEventListener("click", event => {
    const toggle = event.target.closest("[data-toggle]");
    if (toggle) {
      event.stopPropagation();
      const id = toggle.dataset.toggle;
      if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id);
      renderTree();
      return;
    }
    const button = event.target.closest("[data-article]");
    if (button) openArticle(button.dataset.article);
  });

  // thẻ bài con ở cuối bài viết
  articleView.addEventListener("click", event => {
    const card = event.target.closest(".sub-record[data-article]");
    if (card) openArticle(card.dataset.article);
  });

  $("#search-input").addEventListener("input", event => {
    state.query = event.target.value.trim();
    renderTree();
  });

  document.querySelectorAll(".nav-link[data-section]").forEach(button => {
    button.addEventListener("click", () => {
      state.section = button.dataset.section;
      document.querySelectorAll(".nav-link").forEach(item => item.classList.toggle("active", item === button));
      renderTree();
    });
  });

  $("#back-to-index").addEventListener("click", () => {
    state.activeId = null;
    history.replaceState(null, "", location.pathname);
    renderTree();
    articleView.innerHTML = `<div class="codex-welcome"><div class="welcome-mark">C</div><p class="eyebrow">TACTICAL INTELLIGENCE // KNOWLEDGE ARCHIVE</p><h2>SELECT DATABASE RECORD</h2><p>Chọn một hồ sơ từ Archive Index để truy cập dữ liệu chiến dịch.</p><div class="welcome-stats"><div><strong>${String(state.articles.length).padStart(2, "0")}</strong><span>AVAILABLE RECORDS</span></div><div><strong>LOCAL</strong><span>STORAGE MODE</span></div><div><strong>MD</strong><span>CONTENT FORMAT</span></div></div></div>`;
    toc.innerHTML = `<p class="toc-empty">Mục lục sẽ xuất hiện khi mở hồ sơ.</p>`;
    $("#article-navigation").classList.add("hidden");
    $("#breadcrumb").innerHTML = `<span>DATABASE</span><b>/</b><span>ALL RECORDS</span>`;
  });

  $("#previous-article").addEventListener("click", event => {
    if (event.currentTarget.dataset.target) openArticle(event.currentTarget.dataset.target);
  });
  $("#next-article").addEventListener("click", event => {
    if (event.currentTarget.dataset.target) openArticle(event.currentTarget.dataset.target);
  });
  $("#copy-link").addEventListener("click", async () => {
    if (!state.activeId) return;
    try {
      await navigator.clipboard.writeText(location.href);
      $("#copy-link").textContent = "COPIED";
      setTimeout(() => $("#copy-link").textContent = "COPY LINK", 1100);
    } catch {
      $("#copy-link").textContent = "COPY FAILED";
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
      event.preventDefault(); $("#search-input").focus();
    }
    if (event.key === "Escape") $("#search-input").blur();
  });

  initialize();
})();
