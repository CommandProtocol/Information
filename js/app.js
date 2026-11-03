(() => {
  "use strict";

  const state = { manifest: null, articles: [], activeId: null, query: "", section: "all" };
  const $ = (selector) => document.querySelector(selector);
  const categoryTree = $("#category-tree");
  const articleView = $("#article-view");
  const toc = $("#table-of-contents");

  const escapeHTML = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));

  async function fetchText(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`Không thể tải ${path} (${response.status})`);
    return response.text();
  }

  async function initialize() {
    try {
      state.manifest = JSON.parse(await fetchText("data/lore-index.json"));

      // Sửa lại đoạn flatMap này để quét được cả bài viết nằm trong subcategories
      state.articles = state.manifest.categories.flatMap(category => {
        let directArticles = (category.articles || []).map(article => ({
          ...article,
          categoryId: category.id,
          categoryName: category.name
        }));

        let subArticles = (category.subcategories || []).flatMap(sub =>
          (sub.articles || []).map(article => ({
            ...article,
            categoryId: category.id,
            categoryName: category.name
          }))
        );

        return [...directArticles, ...subArticles];
      });

      $("#article-count").textContent = `${state.articles.length} RECORDS`;
      $("#welcome-count").textContent = String(state.articles.length).padStart(2, "0");
      renderTree();
      const requested = location.hash.match(/article=([^&]+)/)?.[1];
      if (requested && state.articles.some(item => item.id === decodeURIComponent(requested))) {
        await openArticle(decodeURIComponent(requested));
      }
    } catch (error) {
      categoryTree.innerHTML = `<div class="article-error">ARCHIVE LOAD FAILURE<br>${escapeHTML(error.message)}<br><br>Hãy chạy website qua localhost, không mở index.html trực tiếp.</div>`;
    }
  }

  function filteredArticles() {
    return state.articles.filter(article => {
      const sectionMatch = state.section === "all" || article.categoryId === state.section;
      const haystack = `${article.title} ${article.categoryName} ${(article.tags || []).join(" ")}`.toLowerCase();
      return sectionMatch && haystack.includes(state.query.toLowerCase());
    });
  }

  function renderTree() {
    const visible = filteredArticles();
    if (!visible.length) {
      categoryTree.innerHTML = `<p class="tree-empty">NO MATCHING RECORDS</p>`;
      return;
    }
    const categories = state.manifest.categories.filter(category =>
      visible.some(article => article.categoryId === category.id)
    );
    categoryTree.innerHTML = categories.map(category => {
      const items = visible.filter(article => article.categoryId === category.id);
      return `<section class="tree-category">
        <div class="tree-category-title">${escapeHTML(category.name)}</div>
        ${items.map(article => `<button class="tree-article ${article.id === state.activeId ? "active" : ""}" type="button" data-article="${escapeHTML(article.id)}">${escapeHTML(article.title)}</button>`).join("")}
      </section>`;
    }).join("");
  }

  function slugify(text) {
    return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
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
      const resolved = new URL(raw, `http://local/${state.articles.find(a => a.id === state.activeId).file}`);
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

  async function openArticle(id) {
    const article = state.articles.find(item => item.id === id);
    if (!article) return;
    state.activeId = id;
    renderTree();
    const category = state.manifest.categories.find(item => item.id === article.categoryId);
    $("#breadcrumb").innerHTML = `<span>DATABASE</span><b>/</b><span>${escapeHTML(category?.name || "RECORD")}</span><b>/</b><span>${escapeHTML(article.title.toUpperCase())}</span>`;
    articleView.innerHTML = `<p class="dbx-state"><span class="dbx-spinner"></span>Retrieving record...</p>`;
    $("#article-navigation").classList.remove("hidden");
    try {
      const markdown = await fetchText(article.file);
      if (!window.marked) throw new Error("Markdown renderer chưa tải được. Kiểm tra kết nối internet hoặc CDN.");
      const rendered = window.marked.parse(markdown, { gfm: true, breaks: false });
      articleView.innerHTML = `<article class="article-document"><p class="article-kicker">${escapeHTML(article.classification || "DATABASE RECORD")} // ${escapeHTML(article.categoryName)}</p>${rendered}</article>`;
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
    const button = event.target.closest("[data-article]");
    if (button) openArticle(button.dataset.article);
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
