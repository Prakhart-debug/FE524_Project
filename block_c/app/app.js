// Margin: front end for the research paper assistant. Plain JavaScript, no libraries, no build step.
(() => {
  "use strict";

  /* ---------- small helpers ---------- */
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const icon = (name) => `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const show = (value) => (Array.isArray(value) ? value.join("; ") : value || "");
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  function debounce(fn, ms) {
    let timer;
    return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
  }
  async function getJSON(url) {
    const reply = await fetch(url);
    if (!reply.ok) throw new Error("status " + reply.status);
    return reply.json();
  }

  const FIELDS = [
    ["authors", "Authors"], ["research_objective", "Objective"], ["methodology", "Method"],
    ["datasets", "Datasets"], ["evaluation_metrics", "Metrics"], ["key_results", "Key results"],
    ["limitations", "Limitations"],
  ];
  const TOOLS = {
    list_papers: ["List the papers", "list"],
    get_paper_info: ["Read one paper's fields", "file"],
    compare_papers: ["Build a comparison table", "compare"],
    search_papers: ["Search the full text", "search"],
  };
  const TYPE_TEXT = { all: "All questions", extractive: "Extractive", free_form: "Free form", yes_no: "Yes or no", unanswerable: "Unanswerable" };
  const ROUTES = ["home", "ask", "library", "compare", "results"];
  const TITLES = { home: "Margin", ask: "Ask, Margin", library: "Library, Margin", compare: "Compare, Margin", results: "Results, Margin" };

  const state = {
    papers: [], nChunks: 0, loaded: false, failed: false,
    selected: new Set(),
    fields: new Set(["methodology", "datasets", "evaluation_metrics"]),
    turns: [], busy: false, stop: null,
    route: null, layout: "grid",
    res: null, resPage: 1, resType: "", resRows: [], perPaper: {},
  };
  const paper = (id) => state.papers.find((p) => p.paper_id === id);
  const paperTitle = (id) => (paper(id) || {}).title || id;

  /* ---------- markdown, with citations turned into buttons ---------- */
  function inline(text) {
    let s = esc(text);
    s = s.replace(/\[([^\[\]]*\d{4}\.\d{5}[^\[\]]*)\]/g, (whole, inner) =>
      inner.split(/[;,](?=[^;,]*\d{4}\.\d{5})/).map((part) => {
        const id = part.match(/\d{4}\.\d{5}/);
        if (!id) return "";
        const page = part.match(/pp?\.\s*(\d+)/);
        const label = id[0] + (page ? " p." + page[1] : "");
        return `<button type="button" class="cite" data-paper="${id[0]}" data-page="${page ? page[1] : ""}" title="${esc(paperTitle(id[0]))}">${label}</button>`;
      }).join(""));
    s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, "$1<em>$2</em>");
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    return s;
  }
  const cells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  // The interface never shows em dashes, so model output is tidied the same way before display.
  const tidy = (text) => String(text || "").replace(/\|\s*\u2014\s*(?=\|)/g, "| none ").replace(/\s*\u2014\s*/g, ", ");
  function markdown(text) {
    const lines = tidy(text).split("\n");
    const bullet = /^\s*[-*]\s+/, number = /^\s*\d+[.)]\s+/;
    let html = "", i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trim() === "") { i++; continue; }
      if (line.trim().startsWith("|")) {
        const rows = [];
        while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(lines[i++]);
        const body = rows.filter((r, n) => !(n === 1 && /^[\s|:-]+$/.test(r)));
        html += '<div class="scroll-x"><table><thead><tr>' + cells(body[0]).map((c) => `<th>${inline(c)}</th>`).join("") + "</tr></thead><tbody>";
        html += body.slice(1).map((r) => "<tr>" + cells(r).map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>").join("");
        html += "</tbody></table></div>";
        continue;
      }
      const heading = line.match(/^#{1,4}\s+(.*)/);
      if (heading) { html += `<h3>${inline(heading[1])}</h3>`; i++; continue; }
      if (bullet.test(line) || number.test(line)) {
        const kind = bullet.test(line) ? bullet : number;
        const tag = kind === bullet ? "ul" : "ol";
        html += `<${tag}>`;
        while (i < lines.length && kind.test(lines[i])) html += `<li>${inline(lines[i++].replace(kind, ""))}</li>`;
        html += `</${tag}>`;
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() !== "" && !lines[i].trim().startsWith("|") && !/^#{1,4}\s/.test(lines[i]) && !bullet.test(lines[i]) && !number.test(lines[i])) para.push(lines[i++]);
      html += `<p>${inline(para.join(" "))}</p>`;
    }
    return html;
  }

  /* ---------- toast ---------- */
  let toastTimer;
  function toast(text) {
    const el = $("toast");
    el.textContent = text; el.hidden = false;
    el.style.animation = "none"; void el.offsetWidth; el.style.animation = "";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
  }

  /* ---------- routing, with animated page changes ---------- */
  function movePill() {
    const link = document.querySelector('.nav a[aria-current="page"]');
    const pill = $("nav-pill");
    if (!link) return;
    pill.style.width = link.offsetWidth + "px";
    pill.style.height = link.offsetHeight + "px";
    pill.style.transform = `translate(${link.offsetLeft}px, ${link.offsetTop}px)`;
  }
  const onEnter = {};
  function showRoute(name) {
    if (name === state.route) return;
    const first = state.route === null;
    document.documentElement.dataset.dir = ROUTES.indexOf(name) >= ROUTES.indexOf(state.route || "home") ? "fwd" : "back";
    const swap = () => {
      state.route = name;
      document.body.dataset.route = name;
      ROUTES.forEach((r) => { $("page-" + r).hidden = r !== name; });
      document.querySelectorAll(".nav a").forEach((a) => { if (a.dataset.route === name) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
      document.title = TITLES[name];
      movePill();
      if (onEnter[name]) onEnter[name]();
      if (name === "ask" && state.turns.length) window.scrollTo(0, document.documentElement.scrollHeight);
      else window.scrollTo(0, 0);
    };
    if (!first && !still && document.startViewTransition) {
      document.startViewTransition(swap);
    } else {
      swap();
      if (!first && !still) {
        const page = $("page-" + name);
        page.classList.remove("enter"); void page.offsetWidth; page.classList.add("enter");
      }
    }
  }
  function readRoute() {
    const name = location.hash.replace(/^#\/?/, "").split(/[?/]/)[0] || "home";
    showRoute(ROUTES.includes(name) ? name : "home");
  }
  function go(name) {
    if (location.hash === "#/" + name) showRoute(name); else location.hash = "#/" + name;
  }
  window.addEventListener("hashchange", readRoute);
  window.addEventListener("resize", debounce(movePill, 120));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(movePill);

  /* ---------- theme ---------- */
  function paintTheme() {
    const dark = document.documentElement.dataset.theme === "dark";
    $("theme-icon").setAttribute("href", dark ? "#i-sun" : "#i-moon");
    $("theme").setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
    backdrop.recolor();
  }
  $("theme").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    const apply = () => { document.documentElement.dataset.theme = next; paintTheme(); };
    try { localStorage.setItem("margin-theme2", next); } catch (error) { /* lasts for this visit only */ }
    apply();
  });

  /* ---------- interactive backdrop: a page of text that the pointer highlights ---------- */
  const backdrop = (() => {
    const canvas = $("backdrop"), ctx = canvas.getContext("2d");
    let w = 0, h = 0, words = [], colors = {}, running = false, lastHit = 0, px = -999, py = -999, moved = false;
    function recolor() {
      const css = getComputedStyle(document.documentElement);
      colors = { word: css.getPropertyValue("--bd-word").trim(), mark: css.getPropertyValue("--bd-mark").trim(), hit: css.getPropertyValue("--bd-hit").trim() };
      draw(true);
    }
    function build() {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = w * ratio; canvas.height = h * ratio; ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      words = [];
      let seed = 7;
      const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      const rowGap = w < 700 ? 20 : 22;
      let lineInPara = 0, paraLen = 5 + Math.floor(rand() * 6);
      for (let y = 18; y < h; y += rowGap) {
        if (lineInPara >= paraLen) { lineInPara = 0; paraLen = 4 + Math.floor(rand() * 7); continue; }
        const last = lineInPara === paraLen - 1;
        const end = last ? w * (0.25 + rand() * 0.5) : w - 14;
        let x = lineInPara === 0 ? 46 : 18;
        while (x < end) {
          const len = 12 + rand() * 46;
          if (x + len > w - 10) break;
          words.push({ x, y, len, heat: 0, hit: 0 });
          x += len + 9;
        }
        lineInPara++;
      }
      draw(true);
    }
    function draw(force) {
      let active = false;
      ctx.clearRect(0, 0, w, h);
      ctx.lineCap = "round";
      ctx.lineWidth = 3; ctx.strokeStyle = colors.word; ctx.globalAlpha = 1;
      ctx.beginPath();
      for (const o of words) { ctx.moveTo(o.x, o.y); ctx.lineTo(o.x + o.len, o.y); }
      ctx.stroke();
      ctx.lineCap = "butt";
      for (const o of words) {
        if (o.heat > 0.02) {
          active = true;
          ctx.globalAlpha = o.heat; ctx.strokeStyle = colors.mark; ctx.lineWidth = 11;
          ctx.beginPath(); ctx.moveTo(o.x - 3, o.y); ctx.lineTo(o.x + o.len + 3, o.y); ctx.stroke();
          o.heat *= 0.955;
        }
        if (o.hit > 0.02) {
          active = true;
          ctx.globalAlpha = o.hit; ctx.strokeStyle = colors.hit; ctx.lineWidth = 3; ctx.lineCap = "round";
          ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(o.x + o.len, o.y); ctx.stroke();
          ctx.lineCap = "butt";
          o.hit *= 0.985;
        }
      }
      ctx.globalAlpha = 1;
      return active || force === true;
    }
    function frame(now) {
      if (moved) {
        moved = false;
        for (const o of words) {
          if (Math.abs(o.y - py) > 16) continue;
          if (px > o.x - 34 && px < o.x + o.len + 34) o.heat = Math.max(o.heat, 0.85);
        }
      }
      if (now - lastHit > 1700 && words.length && !document.hidden) {
        lastHit = now;
        const start = Math.floor(Math.random() * words.length);
        for (let k = 0; k < 3 && start + k < words.length; k++) if (words[start + k].y === words[start].y) words[start + k].hit = 1;
      }
      draw();
      if (!document.hidden) requestAnimationFrame(frame); else running = false;
    }
    function start() { if (!running && !still) { running = true; requestAnimationFrame(frame); } }
    window.addEventListener("pointermove", (event) => { px = event.clientX; py = event.clientY; moved = true; }, { passive: true });
    window.addEventListener("resize", debounce(build, 200));
    document.addEventListener("visibilitychange", start);
    return { recolor, build, start };
  })();

  /* ---------- drawer ---------- */
  let drawerReturn = null, drawerTimer;
  function openDrawer({ kind, title, sub, body }) {
    const drawer = $("drawer"), scrim = $("scrim");
    clearTimeout(drawerTimer);
    if (drawer.hidden) drawerReturn = document.activeElement;
    $("drawer-kind").textContent = kind || "";
    $("drawer-title").textContent = title || "";
    $("drawer-sub").textContent = sub || "";
    $("drawer-sub").hidden = !sub;
    $("drawer-body").innerHTML = body || "";
    $("drawer-body").scrollTop = 0;
    drawer.hidden = false; scrim.hidden = false;
    void drawer.offsetWidth;
    drawer.classList.add("is-open"); scrim.classList.add("is-open");
    $("drawer-close").focus({ preventScroll: true });
  }
  function closeDrawer() {
    const drawer = $("drawer"), scrim = $("scrim");
    if (drawer.hidden) return false;
    drawer.classList.remove("is-open"); scrim.classList.remove("is-open");
    document.querySelectorAll(".cite.is-on, .sq.is-on").forEach((c) => c.classList.remove("is-on"));
    drawerTimer = setTimeout(() => { drawer.hidden = true; scrim.hidden = true; $("drawer-body").innerHTML = ""; }, still ? 0 : 420);
    if (drawerReturn && document.contains(drawerReturn)) drawerReturn.focus({ preventScroll: true });
    return true;
  }
  $("drawer-close").addEventListener("click", closeDrawer);
  $("scrim").addEventListener("click", closeDrawer);

  const skLines = '<div class="sk sk-line"></div><div class="sk sk-line"></div><div class="sk sk-line"></div>';
  const clean = (text) => String(text).replace(/\uFFFD/g, "");
  function fieldsHtml(p) {
    return `<dl class="fields">${FIELDS.map(([key, label]) => {
      const value = p[key];
      let dd;
      if (Array.isArray(value) && key !== "authors") dd = value.length ? `<div class="tags">${value.map((v) => `<span class="tag wrap">${esc(v)}</span>`).join("")}</div>` : "None listed";
      else dd = esc(show(value).replace(/; /g, ", ")) || "None listed";
      return `<div><dt>${label}</dt><dd>${dd}</dd></div>`;
    }).join("")}</dl>`;
  }

  async function openSource(paperId, page, turn) {
    const title = paperTitle(paperId);
    if (!page) {
      const p = paper(paperId);
      openDrawer({
        kind: "Source", title, sub: paperId + ", cited as a whole paper",
        body: `<p>This citation points to the paper, not to one page. These are the fields extracted from it.</p>${p ? fieldsHtml(p) : ""}
          <div class="actions"><a class="btn" href="/pdf/${paperId}.pdf" target="_blank" rel="noopener">${icon("ext")}Open the PDF</a></div>`,
      });
      return;
    }
    let passages = [];
    if (turn) turn.calls.forEach((c) => (c.passages || []).forEach((x) => { if (x.paper_id === paperId && x.page === Number(page) && !passages.some((y) => y.text === x.text)) passages.push(x); }));
    const fromSearch = passages.length > 0;
    const pdfUrl = `/pdf/${paperId}.pdf#page=${page}`;
    const frame = `<h3>Page ${page} of the PDF</h3><iframe class="pdf" title="PDF of ${esc(title)}, page ${page}" src="${pdfUrl}&view=FitH&navpanes=0" loading="lazy"></iframe>`;
    const actions = `<div class="actions"><a class="btn" href="${pdfUrl}" target="_blank" rel="noopener">${icon("ext")}Open the PDF in a new tab</a></div>`;
    const build = (list, note) => `<h3 style="margin-top:0">${note}</h3><div id="passages">${list.map((x) => `<blockquote class="passage">${esc(clean(x.text))}</blockquote>`).join("")}</div>${actions}${frame}`;
    openDrawer({ kind: "Source", title, sub: `${paperId}, page ${page}`, body: fromSearch ? build(passages, "Passages the search returned from this page") : skLines });
    if (fromSearch) return;
    const key = paperId + page;
    $("drawer").dataset.key = key;
    try {
      const data = await getJSON(`/api/passages?paper_id=${encodeURIComponent(paperId)}&page=${encodeURIComponent(page)}`);
      if ($("drawer").dataset.key !== key || $("drawer").hidden) return;
      passages = data.passages.slice(0, 3);
      $("drawer-body").innerHTML = passages.length
        ? build(passages, "Text from this page")
        : `<p>No indexed text was found for page ${page}. The PDF below opens at that page so you can check it yourself.</p>${actions}${frame}`;
    } catch (error) {
      if ($("drawer").dataset.key !== key) return;
      $("drawer-body").innerHTML = `<div class="notice"><strong>The passage could not be loaded.</strong>Check that c4_app.py is still running, then select the citation again.</div>${actions}`;
    }
  }

  function openPaper(id) {
    const p = paper(id);
    if (!p) return;
    const on = state.selected.has(id);
    const stats = state.perPaper[id];
    const perf = stats ? `<h3>On this paper's ${plural(stats.n, "test question")}</h3>
      <div class="duel"><div class="${stats.a >= stats.b ? "win" : ""}"><b>${stats.a.toFixed(2)}</b><span><i class="sw sw-a"></i>Mean F1 with tools</span></div>
      <div class="${stats.b > stats.a ? "win" : ""}"><b>${stats.b.toFixed(2)}</b><span><i class="sw sw-b"></i>Model alone</span></div></div>` : "";
    openDrawer({
      kind: "Paper", title: p.title, sub: `${p.paper_id}, fields extracted by the model in Block A`,
      body: `<div class="actions">
          <a class="btn btn-primary" href="/pdf/${p.paper_id}.pdf" target="_blank" rel="noopener">${icon("ext")}Open the PDF</a>
          <button type="button" class="btn" data-toggle="${p.paper_id}">${on ? icon("check") + "Selected" : icon("plus") + "Select"}</button>
          <button type="button" class="btn" data-ask-paper="${p.paper_id}">${icon("ask")}Ask about it</button>
        </div>${fieldsHtml(p)}${perf}`,
    });
  }

  function toolsLine(text) {
    const names = String(text || "").split(/[|;,\s]+/).filter(Boolean);
    if (!names.length) return "";
    const counts = {};
    names.forEach((n) => { counts[n] = (counts[n] || 0) + 1; });
    return ", after calling " + Object.entries(counts).map(([n, c]) => esc(n) + (c > 1 ? ` ${c} times` : "")).join(", ");
  }
  function openQuestion(r) {
    const a = Number(r.assistant_f1), b = Number(r.baseline_f1);
    const gold = [...new Set(String(r.gold_answers || "").split(" | ").map((g) => g.trim()).filter(Boolean))];
    openDrawer({
      kind: `${TYPE_TEXT[r.answer_type] || r.answer_type} question`, title: r.question, sub: `${r.paper_id}, ${paperTitle(r.paper_id)}`,
      body: `<div class="duel"><div class="${a >= b && a > 0 ? "win" : ""}"><b>${a.toFixed(2)}</b><span><i class="sw sw-a"></i>F1 with tools</span></div>
          <div class="${b > a ? "win" : ""}"><b>${b.toFixed(2)}</b><span><i class="sw sw-b"></i>F1, model alone</span></div></div>
        <h3>With tools${toolsLine(r.tools_called)}</h3>
        <div class="answer-box"><div class="prose">${markdown(r.assistant_answer) || "<p>No answer was recorded.</p>"}</div></div>
        <h3>Model alone, no tools</h3>
        <div class="answer-box"><div class="prose">${markdown(r.baseline_answer) || "<p>No answer was recorded.</p>"}</div></div>
        <h3>Reference ${gold.length === 1 ? "answer" : "answers"} from QASPER</h3>
        <ul class="gold">${gold.map((g) => `<li>${esc(g)}</li>`).join("") || "<li>None listed</li>"}</ul>
        <div class="actions"><button type="button" class="btn" data-reask="${esc(r.question)}" data-reask-paper="${r.paper_id}">${icon("ask")}Ask this question live</button></div>`,
    });
  }

  $("drawer-body").addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-toggle]");
    const askPaper = event.target.closest("[data-ask-paper]");
    const reask = event.target.closest("[data-reask]");
    if (toggle) { toggleSelected(toggle.dataset.toggle); openPaper(toggle.dataset.toggle); }
    if (askPaper) { state.selected = new Set([askPaper.dataset.askPaper]); selectionChanged(); closeDrawer(); go("ask"); setTimeout(() => $("question").focus(), 450); }
    if (reask) { state.selected = new Set([reask.dataset.reaskPaper]); selectionChanged(); closeDrawer(); go("ask"); ask(reask.dataset.reask); }
  });

  // any citation chip, anywhere on the page
  document.addEventListener("click", (event) => {
    const cite = event.target.closest(".cite");
    if (!cite) return;
    const article = cite.closest(".turn");
    const turn = article ? state.turns.find((t) => t.el === article) : cite.closest("#rail") ? railTurn() : null;
    document.querySelectorAll(".cite.is-on").forEach((c) => c.classList.remove("is-on"));
    cite.classList.add("is-on");
    openSource(cite.dataset.paper, cite.dataset.page, turn);
  });

  /* ---------- selection, shared by Library, Compare and Ask ---------- */
  function toggleSelected(id, on) {
    const want = on === undefined ? !state.selected.has(id) : on;
    if (want) state.selected.add(id); else state.selected.delete(id);
    selectionChanged();
  }
  function selectionChanged() {
    const n = state.selected.size;
    $("nav-selected").hidden = n === 0; $("nav-selected").textContent = n;
    $("scope-label").textContent = n === 0 ? `All ${state.papers.length || 15} papers` : n === 1 ? "1 paper only" : `${n} papers only`;
    $("scope-btn").classList.toggle("is-on", n > 0);
    $("selbar").hidden = n === 0; $("selbar-count").textContent = plural(n, "paper") + " selected";
    document.querySelectorAll(".paper").forEach((el) => {
      const on = state.selected.has(el.dataset.id);
      el.classList.toggle("is-selected", on);
      el.querySelector("input").checked = on;
    });
    document.querySelectorAll(".checklist input").forEach((input) => { input.checked = state.selected.has(input.value); });
    renderRail();
    renderCompare();
  }
  function checklistHtml() {
    return state.papers.map((p) => `<li><label><input class="vh" type="checkbox" value="${p.paper_id}" ${state.selected.has(p.paper_id) ? "checked" : ""}>
      <span class="box">${icon("check")}</span><b>${esc(p.title)}</b><small>${p.paper_id}</small></label></li>`).join("");
  }
  document.addEventListener("change", (event) => {
    if (event.target.matches(".checklist input, .pick input")) toggleSelected(event.target.value, event.target.checked);
  });

  /* ---------- library ---------- */
  function authorLine(p) {
    const a = Array.isArray(p.authors) ? p.authors : [p.authors];
    return a.length <= 3 ? a.join(", ") : `${a.slice(0, 2).join(", ")} and ${a.length - 2} more`;
  }
  function renderLibrary() {
    const box = $("papers");
    if (state.failed) {
      box.innerHTML = `<div class="empty"><div class="empty-art">${icon("library")}</div><h3>The library did not load</h3><p>The page could not reach the server. Start c4_app.py in the project folder, then reload this page.</p><button type="button" class="btn" onclick="location.reload()">Reload</button></div>`;
      return;
    }
    if (!state.loaded) return;
    const q = $("lib-search").value.trim().toLowerCase();
    const list = state.papers.filter((p) => !q || [p.title, p.paper_id, show(p.authors), show(p.datasets), p.methodology, show(p.evaluation_metrics)].join(" ").toLowerCase().includes(q));
    $("lib-sub").textContent = q ? `${plural(list.length, "paper")} of ${state.papers.length} match "${$("lib-search").value.trim()}".` : `${state.papers.length} papers from the QASPER dataset, each with 8 extracted fields.`;
    if (list.length === 0) {
      box.innerHTML = `<div class="empty"><div class="empty-art">${icon("search")}</div><h3>No paper matches that search</h3><p>Try an author's last name, a dataset such as OLID, or a method such as BERT.</p><button type="button" class="btn" id="lib-reset">Show all papers</button></div>`;
      return;
    }
    box.innerHTML = list.map((p) => {
      const on = state.selected.has(p.paper_id);
      const data = (p.datasets || []).slice(0, 1);
      const metrics = (p.evaluation_metrics || []).slice(0, 2);
      const stats = state.perPaper[p.paper_id];
      const nd = (p.datasets || []).length, nm = (p.evaluation_metrics || []).length;
      return `<article class="paper ${on ? "is-selected" : ""}" data-id="${p.paper_id}">
        <label class="pick" title="Select for Ask and Compare"><input class="vh" type="checkbox" value="${p.paper_id}" aria-label="Select ${esc(p.title)}" ${on ? "checked" : ""}><span class="box">${icon("check")}</span></label>
        <button type="button" class="paper-open"><h3>${esc(p.title)}</h3></button>
        <p class="paper-authors">${esc(authorLine(p))}</p>
        <p class="paper-obj">${esc(p.research_objective)}</p>
        <div class="tags">${data.map((d) => `<span class="tag">${esc(d)}</span>`).join("")}${metrics.map((d) => `<span class="tag is-m">${esc(d)}</span>`).join("")}</div>
        ${stats ? `<div class="paper-viz"><div class="pv-bars" role="img" aria-label="Mean F1 ${stats.a.toFixed(2)} with tools, ${stats.b.toFixed(2)} for the model alone"><i style="--w:${(stats.a * 100).toFixed(1)}%"></i><i class="b" style="--w:${(stats.b * 100).toFixed(1)}%"></i></div>
          <dl><div><dt>${stats.a.toFixed(2)}</dt><dd>F1 with tools</dd></div><div><dt>${stats.b.toFixed(2)}</dt><dd>model alone</dd></div><div><dt>${stats.n}</dt><dd>questions</dd></div></dl></div>` : ""}
        <div class="paper-foot"><span>arXiv ${p.paper_id}</span><span>${plural(nd, "dataset")}, ${plural(nm, "metric")}</span></div>
      </article>`;
    }).join("");
  }
  $("lib-search").addEventListener("input", debounce(renderLibrary, 150));
  $("papers").addEventListener("click", (event) => {
    if (event.target.closest("#lib-reset")) { $("lib-search").value = ""; renderLibrary(); return; }
    const open = event.target.closest(".paper-open");
    if (open) openPaper(open.closest(".paper").dataset.id);
  });
  document.querySelector(".toolbar .seg").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-layout]");
    if (!button) return;
    state.layout = button.dataset.layout;
    document.querySelectorAll(".toolbar .seg button").forEach((b) => b.setAttribute("aria-pressed", b === button));
    const apply = () => { $("papers").dataset.layout = state.layout; };
    if (!still && document.startViewTransition) document.startViewTransition(apply); else apply();
  });
  $("selbar-clear").addEventListener("click", () => { state.selected.clear(); selectionChanged(); });
  $("add-papers").addEventListener("click", () => $("add-dialog").showModal());
  document.querySelectorAll("dialog").forEach((d) => d.addEventListener("click", (event) => { if (event.target === d) d.close(); }));

  /* ---------- compare ---------- */
  function renderCompare() {
    if (!state.loaded) return;
    const picked = state.papers.filter((p) => state.selected.has(p.paper_id));
    const fields = FIELDS.filter(([key]) => state.fields.has(key));
    $("cmp-count").textContent = `${picked.length} of ${state.papers.length}`;
    $("cmp-fields").innerHTML = FIELDS.map(([key, label]) => `<button type="button" class="chip-btn ${state.fields.has(key) ? "is-on" : ""}" data-field="${key}" aria-pressed="${state.fields.has(key)}">${state.fields.has(key) ? icon("check") : icon("plus")}${label}</button>`).join("");
    const ready = picked.length >= 2 && fields.length >= 1;
    $("cmp-explain").disabled = !ready; $("cmp-csv").disabled = !ready;
    renderOverlap(picked);
    if (!ready) {
      $("cmp-table").innerHTML = picked.length < 2
        ? `<div class="empty"><div class="empty-art">${icon("compare")}</div><h3>${picked.length === 0 ? "Pick at least two papers" : "Pick one more paper"}</h3><p>Tick papers in the list to line them up field by field. Your picks carry over from the Library.</p><button type="button" class="btn" id="cmp-quick">Start with the three hate speech papers</button></div>`
        : `<div class="empty"><div class="empty-art">${icon("scope")}</div><h3>Choose at least one field</h3><p>Turn on a field above, such as Method or Datasets, to fill the table.</p></div>`;
      return;
    }
    const cell = (p, key) => {
      const v = p[key];
      if (Array.isArray(v) && key !== "authors") return v.length ? `<ul class="cell-list">${v.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "None listed";
      return esc(show(v).replace(/; /g, ", ")) || "None listed";
    };
    $("cmp-table").innerHTML = `<div class="data-wrap"><table class="data-table cmp-table"><thead><tr><th>Paper</th>${fields.map(([, label]) => `<th>${label}</th>`).join("")}</tr></thead><tbody>
      ${picked.map((p) => `<tr><th scope="row">${esc(p.title)}<small>${p.paper_id}</small></th>${fields.map(([key]) => `<td>${cell(p, key)}</td>`).join("")}</tr>`).join("")}
      </tbody></table></div>`;
  }
  $("cmp-fields").addEventListener("click", (event) => {
    const button = event.target.closest("[data-field]");
    if (!button) return;
    const key = button.dataset.field;
    if (state.fields.has(key)) state.fields.delete(key); else state.fields.add(key);
    renderCompare();
  });
  $("cmp-table").addEventListener("click", (event) => {
    if (event.target.closest("#cmp-quick")) { ["1902.09666", "1909.13104", "1910.12574"].forEach((id) => state.selected.add(id)); selectionChanged(); }
  });
  $("cmp-explain").addEventListener("click", () => {
    const labels = FIELDS.filter(([key]) => state.fields.has(key)).map(([key]) => key.replace(/_/g, " ")).join(", ");
    go("ask");
    ask(`Compare the selected papers on ${labels}. Show a table, then say in a few sentences what they share and where they differ.`);
  });
  $("cmp-csv").addEventListener("click", () => {
    const fields = FIELDS.filter(([key]) => state.fields.has(key));
    const quote = (v) => '"' + String(v).replace(/"/g, '""') + '"';
    const rows = [["paper_id", "title", ...fields.map(([key]) => key)].join(",")];
    state.papers.filter((p) => state.selected.has(p.paper_id)).forEach((p) => rows.push([p.paper_id, p.title, ...fields.map(([key]) => show(p[key]))].map(quote).join(",")));
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([rows.join("\n")], { type: "text/csv" }));
    link.download = "paper_comparison.csv";
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    toast("Downloaded paper_comparison.csv");
  });

  /* ---------- ask ---------- */
  function growBox() {
    const box = $("question");
    box.style.height = "auto";
    box.style.height = Math.min(box.scrollHeight, 180) + "px";
  }
  $("question").addEventListener("input", growBox);

  function stepHtml(call) {
    const [text, ic] = TOOLS[call.name] || [call.name, "think"];
    const args = Object.entries(call.args || {});
    return `<li class="step is-running" data-id="${esc(call.id)}">
      <span class="step-node">${icon(ic)}</span>
      <div><div class="step-head"><strong>${esc(text)}</strong><code>${esc(call.name)}</code><span class="step-time">running</span></div>
      ${args.length ? `<div class="step-args" title="${esc(args.map(([k, v]) => k + ": " + show(v)).join("\n"))}">${args.map(([k, v]) => `<span>${esc(k.replace(/_/g, " "))}:</span> ${esc(show(v).replace(/; /g, ", "))}`).join(" &nbsp; ")}</div>` : ""}
      <div class="step-back"></div></div></li>`;
  }
  function stepDone(turn, call) {
    const el = turn.el.querySelector(`.step[data-id="${CSS.escape(call.id)}"]`);
    if (!el) return;
    el.classList.remove("is-running");
    el.querySelector(".step-time").textContent = call.ms + " ms";
    const pages = [];
    (call.passages || []).forEach((x) => { if (!pages.some((y) => y.paper_id === x.paper_id && y.page === x.page)) pages.push(x); });
    el.querySelector(".step-back").innerHTML = call.passages && call.passages.length
      ? `<span>${plural(call.passages.length, "passage")} from</span>${pages.map((x) => `<button type="button" class="cite" data-paper="${x.paper_id}" data-page="${x.page}" title="${esc(paperTitle(x.paper_id))}">${x.paper_id} p.${x.page}</button>`).join("")}`
      : `<details><summary>Returned ${Number(call.chars || 0).toLocaleString("en-US")} characters</summary><pre>${esc(call.preview || "")}${call.chars > (call.preview || "").length ? "\n..." : ""}</pre></details>`;
  }
  function stepsSummary(turn) {
    const n = turn.calls.length;
    const label = turn.el.querySelector(".steps-label");
    if (!turn.done) label.textContent = n === 0 ? "Choosing a tool" : `Working, ${plural(n, "tool call")} so far`;
    else label.textContent = n === 0 ? "Answered without calling a tool" : `${plural(n, "tool call")} in ${turn.seconds} s`;
  }
  function paint(turn) {
    if (turn.frame) return;
    turn.frame = requestAnimationFrame(() => {
      turn.frame = null;
      const nearEnd = document.documentElement.scrollHeight - window.scrollY - window.innerHeight < 160;
      const prose = turn.el.querySelector(".answer:not(.is-base) .prose");
      prose.classList.toggle("is-writing", !turn.done && !!turn.answer);
      if (turn.error) prose.innerHTML = (turn.answer ? markdown(turn.answer) : "") + `<p class="error">${esc(turn.error)}</p>`;
      else if (turn.answer) prose.innerHTML = markdown(turn.answer);
      else if (turn.done) prose.innerHTML = "<p>The assistant finished without writing an answer. Ask again, or rephrase the question.</p>";
      else if (!prose.querySelector(".thinking")) prose.innerHTML = thinkHtml(thinkLabel(turn));
      else prose.querySelector(".think-label").textContent = thinkLabel(turn);
      if (turn.baseline !== null) {
        const base = turn.el.querySelector(".answer.is-base .prose");
        base.classList.toggle("is-writing", !turn.baselineDone && !!turn.baseline);
        if (turn.baseline) base.innerHTML = markdown(turn.baseline);
        else if (turn.baselineDone) base.innerHTML = "<p>No answer came back.</p>";
        turn.el.querySelector(".answer.is-base .answer-note").hidden = !turn.baselineDone;
      }
      stepsSummary(turn);
      if (railTurn() === turn) renderRail();
      if (turn.done && !turn.finished) finishTurn(turn);
      if (nearEnd && state.route === "ask") window.scrollTo(0, document.documentElement.scrollHeight);
    });
  }
  function finishTurn(turn) {
    turn.finished = true;
    const think = turn.el.querySelector(".step.is-think");
    if (think) think.remove();
    turn.el.querySelectorAll(".step.is-running").forEach((el) => { el.classList.remove("is-running"); el.querySelector(".step-time").textContent = "stopped"; });
    if (turn.calls.length === 0) turn.el.querySelector(".steps").open = false;
    const seen = [], cites = [];
    turn.el.querySelectorAll(".answer:not(.is-base) .cite").forEach((c) => {
      const key = c.dataset.paper + "|" + c.dataset.page;
      if (!seen.includes(key)) { seen.push(key); cites.push([c.dataset.paper, c.dataset.page]); }
    });
    if (cites.length) {
      turn.el.querySelector(".cited").innerHTML = `<h3>${plural(cites.length, "source")} cited</h3><div class="cited-list">${cites.slice(0, 8).map(([id, page]) =>
        `<button type="button" class="source cite-card" data-paper="${id}" data-page="${page}"><b>${id}${page ? ", page " + page : ""}</b><span>${esc(paperTitle(id))}</span></button>`).join("")}</div>`;
    }
    turn.el.querySelector(".turn-foot").innerHTML = `<span>${turn.stopped ? "Stopped after" : "Answered in"} ${turn.seconds} s</span>
      ${turn.answer ? `<button type="button" class="chip-btn" data-copy>${icon("copy")}Copy answer</button>` : ""}`;
  }

  async function ask(query) {
    query = String(query || "").trim();
    if (!query || state.busy) return;                         // never send the same question twice
    state.busy = true;
    $("ask-empty").hidden = true;
    $("new-chat").hidden = false;
    $("send").classList.add("is-busy"); $("send").setAttribute("aria-label", "Stop");
    $("send-icon").setAttribute("href", "#i-stop");
    const scoped = [...state.selected];
    const sent = scoped.length ? `Only use these papers: ${scoped.join(", ")}.\n${query}` : query;
    const withBase = $("with-baseline").checked;
    const turn = { shown: query, sent, answer: "", baseline: withBase ? "" : null, calls: [], done: false, baselineDone: false, started: performance.now() };
    const history = state.turns.filter((t) => t.done && !t.error && !t.stopped && t.answer).slice(-4)
      .flatMap((t) => [{ role: "user", content: t.sent }, { role: "assistant", content: t.answer }]);
    state.turns.push(turn);
    state.railTurn = null;
    if (withBase) $("page-ask").classList.add("has-base");

    turn.el = document.createElement("article");
    turn.el.className = "turn";
    turn.el.innerHTML = `<h2 class="turn-q">${esc(query)}</h2>
      ${scoped.length ? `<p class="turn-scope">${icon("scope")}Limited to ${scoped.length === 1 ? esc(paperTitle(scoped[0])) : plural(scoped.length, "selected paper")}</p>` : ""}
      <details class="steps" open><summary>${icon("chev")}<span class="steps-label">Choosing a tool</span></summary>
        <ol class="steps-list"><li class="step is-running is-think"><span class="step-node">${icon("think")}</span><div><div class="step-head"><strong>Reading the question</strong></div></div></li></ol></details>
      <div class="answers ${withBase ? "two" : ""}">
        <section class="answer" aria-label="Answer with tools"><p class="answer-kind"><i></i>With tools</p><div class="prose">${thinkHtml("Reading the question")}</div></section>
        ${withBase ? `<section class="answer is-base" aria-label="Answer from the model alone"><p class="answer-kind"><i></i>Model alone, no tools</p><div class="prose">${thinkHtml("Answering from memory")}</div>
          <p class="answer-note" hidden>Written from the model's memory. Nothing here was checked against the papers.</p></section>` : ""}
      </div>
      <div class="cited"></div><div class="turn-foot"></div>`;
    $("thread").appendChild(turn.el);
    $("question").value = ""; growBox();
    requestAnimationFrame(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: still ? "auto" : "smooth" }));

    const list = turn.el.querySelector(".steps-list");
    const control = new AbortController();
    state.stop = () => { turn.stopped = true; control.abort(); };
    try {
      const reply = await fetch("/api/ask", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: control.signal,
        body: JSON.stringify({ query: sent, history, baseline: withBase }),
      });
      if (!reply.ok) throw new Error("The server answered with status " + reply.status + ".");
      const reader = reply.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop();
        for (const block of blocks) {
          const name = (block.match(/^event: (.*)$/m) || [])[1];
          let data = {};
          try { data = JSON.parse((block.match(/^data: (.*)$/m) || [, "{}"])[1]); } catch (error) { continue; }
          if (name === "delta") turn.answer += data.text;
          else if (name === "round") turn.answer = "";         // text written before a tool call is not the answer
          else if (name === "tool_call") {
            const call = { ...data, done: false, passages: [] };
            turn.calls.push(call);
            const think = list.querySelector(".is-think");
            if (think) think.remove();
            list.insertAdjacentHTML("beforeend", stepHtml(call));
          } else if (name === "tool_result") {
            const call = turn.calls.find((c) => c.id === data.id);
            if (call) { Object.assign(call, data, { done: true }); stepDone(turn, call); }
          } else if (name === "assistant_done") { turn.done = true; turn.seconds = ((performance.now() - turn.started) / 1000).toFixed(1); }
          else if (name === "baseline_delta") turn.baseline += data.text;
          else if (name === "baseline_done") turn.baselineDone = true;
          else if (name === "error") turn.error = "The assistant could not finish: " + data.message;
          else if (name === "baseline_error") turn.baseline = "The comparison answer failed: " + data.message;
          paint(turn);
        }
      }
    } catch (error) {
      if (error.name === "AbortError" || turn.stopped) { turn.stopped = true; if (!turn.answer) turn.error = "Stopped before an answer was written. Ask again when you are ready."; }
      else turn.error = "The assistant could not be reached. Check that c4_app.py is still running, then ask again.";
    }
    turn.done = true; turn.baselineDone = true;
    if (!turn.seconds || turn.stopped) turn.seconds = ((performance.now() - turn.started) / 1000).toFixed(1);
    paint(turn);
    state.busy = false; state.stop = null;
    $("send").classList.remove("is-busy"); $("send").setAttribute("aria-label", "Ask");
    $("send-icon").setAttribute("href", "#i-up");
    if (state.route === "ask" && window.matchMedia("(min-width: 861px)").matches) $("question").focus({ preventScroll: true });
  }
  $("composer").addEventListener("submit", (event) => {
    event.preventDefault();
    if (state.busy) { if (state.stop) state.stop(); return; }
    ask($("question").value);
  });
  $("question").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!state.busy) $("composer").requestSubmit(); }
  });
  $("starters").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button) ask(button.textContent);
  });
  $("thread").addEventListener("click", (event) => {
    const card = event.target.closest(".cite-card");
    const copy = event.target.closest("[data-copy]");
    const article = event.target.closest(".turn");
    const turn = article ? state.turns.find((t) => t.el === article) : null;
    if (card) openSource(card.dataset.paper, card.dataset.page, turn);
    if (turn && event.target.closest(".turn-q") && railTurn() !== turn) { state.railTurn = turn; renderRail(); }
    if (copy && turn) {
      const done = () => toast("Answer copied");
      if (navigator.clipboard) navigator.clipboard.writeText(tidy(turn.answer)).then(done, () => toast("Copy was blocked by the browser"));
      else toast("Copy is not available in this browser");
    }
  });
  $("new-chat").addEventListener("click", () => {
    if (state.busy && state.stop) state.stop();
    state.turns = [];
    document.querySelectorAll("#thread .turn").forEach((el) => el.remove());
    $("ask-empty").hidden = false; $("new-chat").hidden = true;
    state.railTurn = null; renderRail();
    $("page-ask").classList.remove("has-base");
    window.scrollTo(0, 0);
    $("question").focus();
  });
  $("scope-btn").addEventListener("click", () => { $("scope-papers").innerHTML = checklistHtml(); $("scope-dialog").showModal(); });
  $("scope-clear").addEventListener("click", () => { state.selected.clear(); selectionChanged(); });
  onEnter.ask = () => { growBox(); if (window.matchMedia("(min-width: 861px)").matches) setTimeout(() => $("question").focus({ preventScroll: true }), still ? 0 : 480); };

  /* ---------- home ---------- */
  $("home-ask").addEventListener("submit", (event) => {
    event.preventDefault();
    const q = $("home-q").value.trim();
    $("home-q").value = "";
    go("ask");
    if (q) ask(q);
  });
  $("examples").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-q]");
    if (button) { go("ask"); ask(button.dataset.q); }
  });
  function countUp(el, end, decimals) {
    if (still || !isFinite(end)) { el.textContent = end.toFixed(decimals); return; }
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / 1100);
      el.textContent = (end * (1 - Math.pow(1 - t, 4))).toFixed(decimals);
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  function smallTable(rows) {
    if (!rows || !rows.length) return '<p>The file has no rows yet.</p>';
    const keys = Object.keys(rows[0]).slice(0, 5);
    return `<div class="scroll-x"><table class="mini-table"><thead><tr>${keys.map((k) => `<th>${esc(k.replace(/_/g, " "))}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${keys.map((k) => `<td>${esc(r[k])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }
  function renderProject(data) {
    const scoreRow = (s) => {
      const text = String(s.score);
      const frac = text.match(/(\d+)\/(\d+)/);
      const last = text.match(/(\d*\.?\d+)\s*$/);
      const num = frac ? Number(frac[1]) / Number(frac[2]) : last ? parseFloat(last[1]) : NaN;
      const value = frac ? `${frac[1]} of ${frac[2]} exact` : isFinite(num) ? "F1 " + num.toFixed(2) : text;
      return `<div class="score"><span>${esc(String(s.field).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()))}</span><b>${esc(value)}</b>${isFinite(num) ? `<i style="--w:${Math.round(num * 100)}%"></i>` : ""}</div>`;
    };
    $("block-a").classList.toggle("is-pending", !data.block_a.length);
    $("block-a").innerHTML = data.block_a.length ? data.block_a.map(scoreRow).join("") : "No Block A scores yet. Run step3_score.py to write results_summary.csv.";
    for (const [letter, id, what] of [["B", "block-b", "retrieval scores"], ["D", "block-d", "evaluation scores"]]) {
      const files = data.files.filter((f) => f.block === letter);
      $(id).classList.toggle("is-pending", !files.length);
      $(id).innerHTML = files.length
        ? files.map((f) => `<p style="margin-bottom:6px;color:var(--ink-2)">${esc(f.name)}</p>${smallTable(f.rows)}`).join("")
        : `No ${what} in the project folder yet. Add a results_${letter}_*.csv file and its first rows show up here.`;
    }
  }
  function renderBlockC() {
    const all = state.res && state.res.summary.find((r) => r.answer_type === "all");
    $("block-c").classList.toggle("is-pending", !all);
    $("block-c").innerHTML = all
      ? `<div class="score"><span>With tools</span><b>F1 ${Number(all.assistant_mean_f1).toFixed(2)}</b><i style="--w:${all.assistant_mean_f1 * 100}%"></i></div>
         <div class="score"><span>Model alone</span><b>F1 ${Number(all.baseline_mean_f1).toFixed(2)}</b><i style="--w:${all.baseline_mean_f1 * 100}%"></i></div>
         <div class="stage-links"><a class="btn" href="#/ask">Ask a question</a><a class="btn" href="#/results">See every question</a></div>`
      : `No comparison results yet. Run c3_baseline.py to write them.<div class="stage-links"><a class="btn" href="#/ask">Ask a question</a></div>`;
  }

  /* ---------- results ---------- */
  function renderVerdict() {
    const { summary, grid } = state.res;
    const all = summary.find((r) => r.answer_type === "all");
    if (!all) {
      $("kpis").innerHTML = `<div class="empty panel" style="grid-column:1/-1"><h3>No results yet</h3><p>Run c3_baseline.py in the project folder, then reload this page.</p></div>`;
      $("chart").innerHTML = ""; $("strip").innerHTML = ""; $("donut").innerHTML = ""; $("perpaper").innerHTML = "";
      return;
    }
    const wins = grid.filter((g) => Number(g[2]) > Number(g[3])).length;
    const losses = grid.filter((g) => Number(g[2]) < Number(g[3])).length;
    const ties = grid.length - wins - losses;
    const A = Number(all.assistant_mean_f1), B = Number(all.baseline_mean_f1);
    const ids = Object.keys(state.perPaper);
    const types = summary.filter((r) => r.answer_type !== "all").map((r) => ({ name: TYPE_TEXT[r.answer_type] || r.answer_type, n: Number(r.n_questions), gain: Number(r.assistant_mean_f1) - Number(r.baseline_mean_f1), a: Number(r.assistant_mean_f1), b: Number(r.baseline_mean_f1) }));
    const best = types.slice().sort((x, y) => y.gain - x.gain)[0];
    const worst = types.slice().sort((x, y) => x.gain - y.gain)[0];
    const spark = (key) => ids.map((id, i) => `${(i / Math.max(1, ids.length - 1) * 300).toFixed(1)},${(41 - state.perPaper[id][key] * 38).toFixed(1)}`).join(" ");
    const cite = Number(all.assistant_cites_right_paper || 0);
    const signed = (v) => (v >= 0 ? "+" : "-") + Math.abs(v).toFixed(2);
    $("kpis").innerHTML = `
      <article class="kpi panel"><p class="kpi-label">Mean F1 with tools</p><p class="kpi-num"><span data-count="${A}" data-dec="2">${A.toFixed(2)}</span><em class="delta up">${signed(A - B)}</em></p>
        <p class="kpi-sub">against ${B.toFixed(2)} for the model alone, over ${all.n_questions} questions</p>
        <svg class="spark" viewBox="0 0 300 44" preserveAspectRatio="none" role="img" aria-label="Mean F1 for each of the ${ids.length} papers"><polyline class="b" pathLength="1" points="${spark("b")}"/><polyline pathLength="1" points="${spark("a")}"/></svg><p class="kpi-foot">F1 across the ${ids.length} papers, in library order</p></article>
      <article class="kpi panel"><p class="kpi-label">Questions won by the tools</p><p class="kpi-num"><span data-count="${wins}">${wins}</span><small>of ${grid.length}</small></p>
        <p class="kpi-sub">The model alone won ${losses}. ${ties} tied.</p>
        <div class="stack" role="img" aria-label="${wins} won, ${ties} tied, ${losses} lost"><i class="w" style="flex:${wins}"></i><i class="t" style="flex:${ties}"></i><i class="l" style="flex:${losses}"></i></div><p class="kpi-foot">won, tied, lost</p></article>
      <article class="kpi panel"><p class="kpi-label">Right paper cited</p><p class="kpi-num"><span data-count="${Math.round(cite * 100)}">${Math.round(cite * 100)}</span><small>%</small></p>
        <p class="kpi-sub">of the assistant's answers point to the paper the question was about</p>
        <div class="meter" role="img" aria-label="${Math.round(cite * 100)} percent"><i style="--w:${cite * 100}%"></i></div><p class="kpi-foot">the model alone cites nothing</p></article>
      <article class="kpi panel"><p class="kpi-label">Biggest gain</p><p class="kpi-num"><span>${signed(best.gain)}</span></p>
        <p class="kpi-sub">on ${best.name.toLowerCase()} questions, ${best.a.toFixed(2)} against ${best.b.toFixed(2)}</p>
        <div class="gains">${types.map((t) => `<span title="${t.name}: ${signed(t.gain)}"><i class="${t.gain < 0 ? "neg" : ""}" style="--h:${Math.round(Math.abs(t.gain) / Math.max(...types.map((x) => Math.abs(x.gain))) * 100)}%"></i><small>${t.name}</small></span>`).join("")}</div>
        <p class="kpi-foot">${worst.gain < 0 ? `the model alone leads on ${worst.name.toLowerCase()}, ${signed(worst.gain)}` : "the tools lead on every answer type"}</p></article>`;
    const C = 2 * Math.PI * 42;
    let off = 0;
    const arc = (count, cls) => { const len = count / grid.length * C; const s = `<circle class="${cls}" r="42" cx="60" cy="60" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}"/>`; off += len; return s; };
    $("donut").innerHTML = `<div class="donut-wrap"><svg viewBox="0 0 120 120" class="donut" role="img" aria-label="${wins} questions won with tools, ${losses} by the model alone, ${ties} tied"><circle class="track" r="42" cx="60" cy="60"/>${arc(wins, "w")}${arc(ties, "t")}${arc(losses, "l")}</svg>
      <div class="donut-mid"><b><span data-count="${Math.round(wins / grid.length * 100)}">${Math.round(wins / grid.length * 100)}</span>%</b><span>won with tools</span></div></div>
      <ul class="donut-legend"><li><i class="sw sw-a"></i><span>Tools scored higher</span><b>${wins}</b></li><li><i class="sw sw-t"></i><span>Tied</span><b>${ties}</b></li><li><i class="sw sw-l"></i><span>Model alone scored higher</span><b>${losses}</b></li></ul>`;
    $("perpaper").innerHTML = ids.map((id, n) => { const s = state.perPaper[id]; return `<button type="button" class="pp" data-open-paper="${id}" style="--n:${n}" title="${esc(paperTitle(id))}: ${s.a.toFixed(2)} with tools, ${s.b.toFixed(2)} alone, ${s.n} questions" aria-label="${esc(paperTitle(id))}: ${s.a.toFixed(2)} with tools, ${s.b.toFixed(2)} for the model alone"><span class="pp-bars"><i style="--h:${(s.a * 100).toFixed(1)}%"></i><i class="b" style="--h:${(s.b * 100).toFixed(1)}%"></i></span><b>${s.a.toFixed(2)}</b><small>${id}</small></button>`; }).join("");
    $("chart").innerHTML = summary.map((r) => `<div class="chart-row">
        <div class="chart-label">${TYPE_TEXT[r.answer_type] || esc(r.answer_type)}<small>${r.n_questions} questions</small></div>
        <div class="bars" role="img" aria-label="${TYPE_TEXT[r.answer_type] || esc(r.answer_type)}: ${Number(r.assistant_mean_f1).toFixed(2)} with tools, ${Number(r.baseline_mean_f1).toFixed(2)} for the model alone">
          <div class="bar-line"><div class="bar" data-w="${r.assistant_mean_f1 * 92}"></div><span>${Number(r.assistant_mean_f1).toFixed(2)}</span></div>
          <div class="bar-line"><div class="bar is-b" data-w="${r.baseline_mean_f1 * 92}"></div><span>${Number(r.baseline_mean_f1).toFixed(2)}</span></div>
        </div></div>`).join("");
    $("strip-legend").innerHTML = `<span><i class="sw sw-a"></i>Tools scored higher, ${wins}</span><span><i class="sw sw-l"></i>Model alone scored higher, ${losses}</span><span><i class="sw sw-t"></i>Tied, ${ties}</span>`;
    const groups = [];
    grid.forEach((g, n) => { let group = groups.find((x) => x.id === g[0]); if (!group) groups.push(group = { id: g[0], items: [] }); group.items.push([g, n]); });
    const kind = (g) => (Number(g[2]) > Number(g[3]) ? "w" : Number(g[2]) < Number(g[3]) ? "l" : "t");
    $("strip").innerHTML = groups.map((group) => `<div class="strip-group" title="${esc(paperTitle(group.id))}"><small>${group.id}</small><div class="strip-row">${group.items.map(([g, n]) =>
      `<button type="button" class="sq ${kind(g)}" style="--n:${n}" data-n="${n}" title="${esc(g[1])} (with tools ${Number(g[2]).toFixed(2)}, alone ${Number(g[3]).toFixed(2)})" aria-label="${esc(g[1])}. With tools ${Number(g[2]).toFixed(2)}, model alone ${Number(g[3]).toFixed(2)}"></button>`).join("")}</div></div>`).join("");
  }
  function growBars() {
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelectorAll("#chart .bar").forEach((b) => { b.style.width = b.dataset.w + "%"; })));
  }
  async function loadTable() {
    const box = $("res-table");
    if (!box.innerHTML) box.innerHTML = `<div style="padding:20px">${skLines}${skLines}</div>`;
    const params = new URLSearchParams({ q: $("res-search").value.trim(), type: state.resType, page: state.resPage });
    const stamp = params.toString();
    state.resStamp = stamp;
    let data;
    try { data = await getJSON("/api/results?" + params); }
    catch (error) {
      box.innerHTML = `<div class="empty"><h3>The questions did not load</h3><p>Check that c4_app.py is still running, then change a filter to try again.</p></div>`;
      $("res-pager").innerHTML = "";
      return;
    }
    if (state.resStamp !== stamp) return;                     // a newer request is on its way
    state.resRows = data.rows;
    if (data.total === 0) {
      box.innerHTML = `<div class="empty"><div class="empty-art">${icon("search")}</div><h3>No question matches</h3><p>Try fewer words, a paper id such as 1910.06592, or switch the answer type back to All.</p><button type="button" class="btn" id="res-reset">Clear the filters</button></div>`;
      $("res-pager").innerHTML = "";
      return;
    }
    box.innerHTML = `<div class="scroll-x"><table class="data-table res-table"><thead><tr><th>Question</th><th class="tight">Paper</th><th class="tight">Type</th><th style="text-align:right">With tools</th><th style="text-align:right">Alone</th></tr></thead><tbody>
      ${data.rows.map((r, n) => {
        const a = Number(r.assistant_f1), b = Number(r.baseline_f1);
        return `<tr data-row="${n}" tabindex="0"><td class="q">${esc(r.question)}<small>${r.paper_id}, ${TYPE_TEXT[r.answer_type] || esc(r.answer_type)}</small></td><td class="tight">${r.paper_id}</td><td class="tight">${TYPE_TEXT[r.answer_type] || esc(r.answer_type)}</td>
          <td class="score-cell ${a > b ? "win" : ""}">${a.toFixed(2)}</td><td class="score-cell ${b > a ? "win" : ""}">${b.toFixed(2)}</td></tr>`;
      }).join("")}</tbody></table></div>`;
    $("res-pager").innerHTML = `<button type="button" class="btn" data-step="-1" ${state.resPage <= 1 ? "disabled" : ""}>Previous</button>
      <span>Page ${state.resPage} of ${data.pages}, ${plural(data.total, "question")}</span>
      <button type="button" class="btn" data-step="1" ${state.resPage >= data.pages ? "disabled" : ""}>Next</button>`;
  }
  const reloadTable = debounce(() => { state.resPage = 1; loadTable(); }, 250);
  $("res-search").addEventListener("input", reloadTable);
  $("res-type").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-type]");
    if (!button) return;
    state.resType = button.dataset.type;
    document.querySelectorAll("#res-type button").forEach((b) => b.setAttribute("aria-pressed", b === button));
    state.resPage = 1; loadTable();
  });
  $("res-pager").addEventListener("click", (event) => {
    const button = event.target.closest("[data-step]");
    if (button) { state.resPage += Number(button.dataset.step); loadTable(); }
  });
  function rowOpen(event) {
    if (event.target.closest("#res-reset")) { $("res-search").value = ""; state.resType = ""; document.querySelectorAll("#res-type button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.type === "")); state.resPage = 1; loadTable(); return; }
    const row = event.target.closest("tr[data-row]");
    if (row && (event.type === "click" || event.key === "Enter")) openQuestion(state.resRows[Number(row.dataset.row)]);
  }
  $("res-table").addEventListener("click", rowOpen);
  $("res-table").addEventListener("keydown", rowOpen);
  $("strip").addEventListener("click", async (event) => {
    const sq = event.target.closest(".sq");
    if (!sq) return;
    const g = state.res.grid[Number(sq.dataset.n)];
    document.querySelectorAll(".sq.is-on").forEach((el) => el.classList.remove("is-on"));
    openDrawer({ kind: "Question", title: g[1], sub: `${g[0]}, ${paperTitle(g[0])}`, body: skLines });
    sq.classList.add("is-on");
    try {
      const data = await getJSON("/api/results?" + new URLSearchParams({ q: g[1], page: 1 }));
      const row = data.rows.find((r) => r.paper_id === g[0] && r.question === g[1]) || data.rows.find((r) => r.question === g[1]);
      if (!row) throw new Error("missing");
      openQuestion(row);
      sq.classList.add("is-on");
    } catch (error) {
      $("drawer-body").innerHTML = `<div class="notice"><strong>This question's answers could not be loaded.</strong>Check that c4_app.py is still running, then select the square again.</div>`;
    }
  });
  $("perpaper").addEventListener("click", (event) => {
    const open = event.target.closest("[data-open-paper]");
    if (open) openPaper(open.dataset.openPaper);
  });
  let tableLoaded = false;
  onEnter.results = () => {
    document.querySelectorAll("#chart .bar").forEach((b) => { b.style.width = "0"; });
    growBars();
    runCounts($("page-results"));
    if (!tableLoaded) { tableLoaded = true; loadTable(); }
  };

  /* ---------- scroll reveals ---------- */
  if (!still && "IntersectionObserver" in window) {
    document.documentElement.classList.add("js-io");
    const io = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -12% 0px" });
    const watch = () => document.querySelectorAll(".reveal:not(.in)").forEach((el) => io.observe(el));
    watch();
    window.addEventListener("hashchange", () => setTimeout(watch, 60));
  }
  function runCounts(root) {
    root.querySelectorAll("[data-count]").forEach((el) => countUp(el, Number(el.dataset.count), Number(el.dataset.dec || 0)));
  }

  /* ---------- home centrepiece: the papers orbit, one passage at a time becomes an answer ---------- */
  const stage = (() => {
    const el = $("stage"), ring = $("ring3d"), note = $("stage-note");
    const R = 262;
    let sheets = [], angle = 12, raf = 0, last = 0, tx = 0, ty = 0, px = 0, py = 0, samples = [], si = -1, phase = "drift", target = 0, phaseAt = 0, visible = true, timers = [];
    function build() {
      const n = state.papers.length;
      if (!n) return;
      const lines = [92, 78, 88, 0, 84, 95, 60];
      ring.innerHTML = state.papers.map((p, i) => `<div class="sheet3d" data-id="${p.paper_id}" style="transform:rotateY(${(i * 360 / n).toFixed(2)}deg) translateZ(${R}px)"><div class="sheet3d-in"><b>${p.paper_id}</b><p>${esc(p.title)}</p>${lines.map((w) => (w ? `<i style="width:${w}%"></i>` : '<i class="hl"></i>')).join("")}</div></div>`).join("");
      sheets = [...ring.children];
      place();
      start();
    }
    function place() {
      const n = sheets.length, yaw = angle + px * 14;
      ring.style.transform = `rotateX(${(-13 + py * 7).toFixed(2)}deg) rotateY(${yaw.toFixed(2)}deg)`;
      for (let i = 0; i < n; i++) {
        const z = Math.cos((yaw + i * 360 / n) * Math.PI / 180);
        sheets[i].style.opacity = (0.14 + 0.86 * Math.pow((z + 1) / 2, 1.7)).toFixed(3);
      }
    }
    function later(fn, ms) { timers.push(setTimeout(fn, ms)); }
    function hit(i) {
      const sheet = sheets[i], sample = samples[si];
      sheet.classList.add("is-hit");
      later(() => {
        const from = sheet.querySelector(".hl").getBoundingClientRect(), to = note.getBoundingClientRect();
        if (!from.width || state.route !== "home") return;
        const token = document.createElement("i");
        token.className = "fly";
        token.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${Math.max(4, from.height)}px`;
        document.body.appendChild(token);
        const dx = to.left + 40 - from.left, dy = to.top + 30 - from.top;
        token.animate([
          { transform: "translate(0,0) scale(1)", opacity: 1 },
          { transform: `translate(${dx * 0.45}px, ${dy * 0.45 - 46}px) scale(1.5)`, opacity: 1, offset: 0.5 },
          { transform: `translate(${dx}px, ${dy}px) scale(.5)`, opacity: 0 },
        ], { duration: 860, easing: "cubic-bezier(.5,0,.2,1)" }).onfinish = () => token.remove();
      }, 620);
      later(() => {
        $("note-kind").textContent = "Answered from " + sample.paper_id;
        $("note-q").textContent = sample.question;
        $("note-a").innerHTML = inline(tidy(sample.assistant_answer));
        note.classList.remove("swap"); void note.offsetWidth; note.classList.add("swap");
      }, 1380);
      later(() => sheet.classList.remove("is-hit"), 3300);
    }
    function frame(now) {
      if (state.route !== "home" || document.hidden || !visible) { raf = 0; return; }
      const dt = Math.min(0.05, (now - (last || now)) / 1000);
      last = now;
      px += (tx - px) * 0.06; py += (ty - py) * 0.06;
      const n = sheets.length;
      if (phase === "drift") {
        angle += 8 * dt;
        if (samples.length && now - phaseAt > 3000) {
          si = (si + 1) % samples.length;
          target = state.papers.findIndex((p) => p.paper_id === samples[si].paper_id);
          phase = target < 0 ? "drift" : "seek"; phaseAt = now;
        }
      } else if (phase === "seek") {
        let diff = (((-target * 360 / n - angle) % 360) + 360) % 360;
        if (diff > 180) diff -= 360;
        angle += diff * Math.min(1, dt * 3.4) + Math.sign(diff) * 4 * dt;
        if (Math.abs(diff) < 0.8) { phase = "hold"; phaseAt = now; hit(target); }
      } else {
        angle += 1.5 * dt;
        if (now - phaseAt > 3600) { phase = "drift"; phaseAt = now; }
      }
      place();
      raf = requestAnimationFrame(frame);
    }
    function start() {
      if (still || raf || !sheets.length) return;
      last = 0; phaseAt = performance.now();
      raf = requestAnimationFrame(frame);
    }
    function setSamples(rows) {
      const seen = new Set();
      samples = rows.filter((r) => Number(r.assistant_f1) >= 0.5 && /\d{4}\.\d{5}\s*,?\s*pp?\.\s*\d+/.test(r.assistant_answer) && r.assistant_answer.length < 190 && r.assistant_answer.length > 30 && !seen.has(r.paper_id) && seen.add(r.paper_id)).slice(0, 7);
    }
    window.addEventListener("pointermove", (event) => { tx = (event.clientX / window.innerWidth - 0.5) * 2; ty = (event.clientY / window.innerHeight - 0.5) * 2; }, { passive: true });
    document.addEventListener("visibilitychange", start);
    if ("IntersectionObserver" in window) new IntersectionObserver((entries) => { visible = entries[0].isIntersecting; if (visible) start(); }).observe(el);
    return { build, start, setSamples };
  })();
  onEnter.home = () => stage.start();

  /* ---------- home: live previews of the four tools, built from the real library ---------- */
  function fillDemos() {
    const ps = state.papers;
    if (!ps.length) return;
    const clip = (text, n) => { text = show(text); return text.length > n ? text.slice(0, n - 1).trimEnd() + "..." : text; };
    $("demo-list").innerHTML = `<ol>${ps.slice(0, 5).map((p, i) => `<li style="--i:${i}"><b>${p.paper_id}</b><span>${esc(p.title)}</span></li>`).join("")}</ol><em>${ps.length} papers</em>`;
    const one = paper("1910.06592") || ps[0];
    $("demo-info").innerHTML = `<strong>${esc(clip(one.title, 44))}</strong><dl>${[["Method", clip(one.methodology, 64)], ["Datasets", clip((one.datasets || [])[0] || "None listed", 40)], ["Metrics", clip((one.evaluation_metrics || []).slice(0, 3).join(", ") || "None listed", 40)]].map(([k, v], i) => `<div style="--i:${i}"><dt>${k}</dt><dd><span>${esc(v)}</span></dd></div>`).join("")}</dl>`;
    const a = paper("1902.09666") || ps[0], b = paper("1910.12574") || ps[1];
    const first = (p, key) => esc(clip((p[key] || [])[0] || "None listed", 30));
    $("demo-cmp").innerHTML = `<div class="cmp-grid"><span></span><b style="--i:0">${a.paper_id}</b><b style="--i:1">${b.paper_id}</b>
      <span>Dataset</span><i style="--i:2">${first(a, "datasets")}</i><i style="--i:3">${first(b, "datasets")}</i>
      <span>Metric</span><i style="--i:4">${first(a, "evaluation_metrics")}</i><i style="--i:5">${first(b, "evaluation_metrics")}</i></div>`;
    $("demo-search").innerHTML = `<div class="q">${icon("search")}<span>how is an account represented</span></div><div class="lines"><i style="width:94%"></i><i style="width:82%"></i><i class="hl" style="width:90%"></i><i style="width:70%"></i><i style="width:86%"></i><b class="scan"></b></div><span class="cite" style="--i:0">${one.paper_id} p.2</span>`;
  }

  /* ---------- ask: insight rail ---------- */
  const DOING = { list_papers: "Listing the papers", get_paper_info: "Reading a paper's fields", compare_papers: "Building a comparison", search_papers: "Searching the full text" };
  const thinkHtml = (label) => `<div class="thinking"><div class="think-orb"><i></i><i></i><i></i></div><span class="think-label">${esc(label)}</span><div class="think-lines"><i></i><i></i><i></i></div></div>`;
  function thinkLabel(turn) {
    const running = turn.calls.filter((c) => !c.done).pop();
    if (running) return DOING[running.name] || "Calling a tool";
    return turn.calls.length ? "Writing the answer" : "Reading the question";
  }
  function citesOf(text) {
    const out = [];
    String(text || "").replace(/\[([^\[\]]*\d{4}\.\d{5}[^\[\]]*)\]/g, (whole, inner) => {
      inner.split(/[;,](?=[^;,]*\d{4}\.\d{5})/).forEach((part) => {
        const id = part.match(/\d{4}\.\d{5}/), page = part.match(/pp?\.\s*(\d+)/);
        if (id && !out.some((o) => o[0] === id[0] && o[1] === (page ? page[1] : ""))) out.push([id[0], page ? page[1] : ""]);
      });
      return whole;
    });
    return out;
  }
  const railTurn = () => (state.railTurn && state.turns.includes(state.railTurn) ? state.railTurn : state.turns[state.turns.length - 1]);
  let railRev = "";
  function renderRail() {
    const rail = $("rail"), turn = railTurn();
    if (!turn) {
      railRev = "idle" + state.selected.size + state.papers.length;
      if (rail.dataset.rev === railRev) return;
      rail.dataset.rev = railRev;
      const n = state.selected.size;
      rail.innerHTML = `<section class="rail-card"><p class="rail-live"><i></i>Standing by</p><h2>Insight</h2><p>Ask a question and this panel follows the assistant live: every tool call, the passages it read, and the sources it cited.</p></section>
        <section class="rail-card"><h3>Tools it can call</h3><ul class="rail-tools">${Object.entries(TOOLS).map(([name, [text, ic]]) => `<li>${icon(ic)}<div><b>${text}</b><code>${name}</code></div></li>`).join("")}</ul></section>
        <section class="rail-card"><h3>In scope</h3><div class="rail-stats"><div><b>${n || state.papers.length || 15}</b><span>${n ? "selected " : ""}${n === 1 ? "paper" : "papers"}</span></div><div><b>${state.nChunks || 911}</b><span>passages indexed</span></div></div></section>`;
      return;
    }
    const cites = citesOf(turn.answer);
    const passages = turn.calls.reduce((sum, c) => sum + (c.passages ? c.passages.length : 0), 0);
    const secs = turn.done ? turn.seconds : ((performance.now() - turn.started) / 1000).toFixed(1);
    const rev = [state.turns.indexOf(turn), turn.calls.length, turn.calls.filter((c) => c.done).length, turn.done, cites.length].join("|");
    if (rail.dataset.rev !== rev) {
      rail.dataset.rev = rev;
      const per = {};
      turn.calls.forEach((c) => (c.passages || []).forEach((x) => { per[x.paper_id] = (per[x.paper_id] || 0) + 1; }));
      const ranked = Object.entries(per).sort((x, y) => y[1] - x[1]).slice(0, 6);
      const top = ranked.length ? ranked[0][1] : 1;
      rail.innerHTML = `<section class="rail-card"><p class="rail-live ${turn.done ? "" : "is-on"}"><i></i>${turn.done ? (turn.stopped ? "Stopped" : "Finished") : "Working"}</p>
          <h2>${esc(turn.shown.length > 80 ? turn.shown.slice(0, 80) + "..." : turn.shown)}</h2>
          <div class="rail-stats"><div><b id="rail-secs">${secs}</b><span>seconds</span></div><div><b>${turn.calls.length}</b><span>tool ${turn.calls.length === 1 ? "call" : "calls"}</span></div><div><b>${passages}</b><span>passages read</span></div><div><b>${cites.length}</b><span>${cites.length === 1 ? "citation" : "citations"}</span></div></div></section>
        <section class="rail-card"><h3>Tool calls</h3>${turn.calls.length ? `<ol class="rail-steps">${turn.calls.map((c, i) => {
          const [text, ic] = TOOLS[c.name] || [c.name, "think"];
          return `<li class="${c.done ? "" : "is-running"} ${i === turn.calls.length - 1 && !c.done ? "is-new" : ""}"><span class="step-node">${icon(ic)}</span><div><b>${esc(text)}</b><small>${c.done ? (c.passages && c.passages.length ? plural(c.passages.length, "passage") : Number(c.chars || 0).toLocaleString("en-US") + " characters") + ", " + c.ms + " ms" : "running"}</small></div></li>`;
        }).join("")}</ol>` : `<p class="rail-none">${turn.done ? "No tool was called for this answer." : "Choosing a tool."}</p>`}</section>
        <section class="rail-card"><h3>Passages read, by paper</h3>${ranked.length ? `<ul class="rail-bars">${ranked.map(([id, count]) => `<li><button type="button" data-open-paper="${id}"><span>${esc(paperTitle(id))}</span><b>${count}</b><i style="--w:${Math.round(count / top * 100)}%"></i></button></li>`).join("")}</ul>` : `<p class="rail-none">${turn.done ? "This answer did not search the full text." : "Nothing retrieved yet."}</p>`}</section>
        <section class="rail-card"><h3>Sources cited</h3>${cites.length ? `<div class="rail-cites">${cites.slice(0, 10).map(([id, page]) => `<button type="button" class="cite" data-paper="${id}" data-page="${page}" title="${esc(paperTitle(id))}">${id}${page ? " p." + page : ""}</button>`).join("")}</div>` : `<p class="rail-none">${turn.done ? "The answer has no citations." : "Citations appear as the answer is written."}</p>`}</section>`;
    } else if (!turn.done && $("rail-secs")) $("rail-secs").textContent = secs;
  }
  $("rail").addEventListener("click", (event) => {
    const open = event.target.closest("[data-open-paper]");
    if (open) openPaper(open.dataset.openPaper);
  });
  setInterval(() => { if (state.busy && state.route === "ask") renderRail(); }, 250);

  /* ---------- compare: which metrics and datasets the picked papers share ---------- */
  const normTerm = (s) => String(s).toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[-_]/g, " ").replace(/\bscores?\b|\bmeasure\b/g, " ").replace(/[^a-z0-9@ ]/g, " ").replace(/\s+/g, " ").trim();
  function renderOverlap(picked) {
    const box = $("cmp-overlap");
    box.hidden = picked.length < 2;
    if (picked.length < 2) return;
    let sharedTotal = 0;
    const blocks = [["evaluation_metrics", "Metrics"], ["datasets", "Datasets"]].map(([key, label]) => {
      const terms = new Map();
      picked.forEach((p, col) => (p[key] || []).forEach((raw) => {
        const k = normTerm(raw);
        if (!k) return;
        if (!terms.has(k)) terms.set(k, { label: String(raw).replace(/\s*\([^)]*\)/g, ""), cols: new Set() });
        terms.get(k).cols.add(col);
      }));
      const rows = [...terms.values()].sort((x, y) => y.cols.size - x.cols.size || x.label.localeCompare(y.label));
      const shared = rows.filter((r) => r.cols.size > 1).length;
      sharedTotal += shared;
      const shown = rows.slice(0, Math.max(shared, 6));
      return `<div class="ov-block"><div class="ov-head"><h3>${label}</h3><span>${shared ? `${shared} shared` : "none shared"}, ${rows.length - shared} used by one paper</span></div>
        <div class="ov-grid" style="--cols:${picked.length}"><span></span>${picked.map((p, i) => `<b title="${esc(p.title)}">${i + 1}</b>`).join("")}
        ${shown.map((r, n) => `<span class="${r.cols.size > 1 ? "is-shared" : ""}" style="--n:${n}">${esc(r.label.length > 40 ? r.label.slice(0, 39) + "..." : r.label)}</span>${picked.map((p, i) => `<i class="${r.cols.has(i) ? "on" : ""} ${r.cols.size > 1 && r.cols.has(i) ? "sh" : ""}" style="--n:${n}"></i>`).join("")}`).join("")}</div>
        ${rows.length > shown.length ? `<p class="ov-more">and ${rows.length - shown.length} more used by one paper each</p>` : ""}</div>`;
    });
    box.innerHTML = `<div class="panel-head"><h2>Shared ground</h2><div class="ov-legend">${picked.map((p, i) => `<span><b>${i + 1}</b>${esc(p.title.length > 34 ? p.title.slice(0, 33) + "..." : p.title)}</span>`).join("")}</div></div>
      <p class="panel-sub">${sharedTotal ? `${plural(sharedTotal, "metric or dataset name")} appear${sharedTotal === 1 ? "s" : ""} in more than one of these papers.` : "No metric or dataset name appears in more than one of these papers."} Names are matched as the papers wrote them, so near synonyms count as different.</p>
      <div class="ov-blocks">${blocks.join("")}</div>`;
  }

  /* ---------- keyboard ---------- */
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { if (!document.querySelector("dialog[open]")) closeDrawer(); return; }
    if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      closeDrawer();
      if (state.route === "home") $("home-q").focus();
      else { go("ask"); setTimeout(() => $("question").focus(), 60); }
    }
  });

  /* ---------- start ---------- */
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  backdrop.build(); backdrop.recolor(); backdrop.start();
  paintTheme();
  readRoute();
  renderRail();
  requestAnimationFrame(movePill);

  const papersReady = getJSON("/api/papers").then((data) => {
    state.papers = data.papers; state.nChunks = data.n_chunks; state.loaded = true;
    $("status").classList.add("is-ok");
    $("status-text").textContent = `${data.papers.length} papers, ${data.n_chunks} passages ready`;
    $("n-papers").dataset.to = data.papers.length; $("n-passages").dataset.to = data.n_chunks;
    $("cmp-papers").innerHTML = checklistHtml();
    selectionChanged(); renderLibrary(); renderRail();
    stage.build(); fillDemos();
  }).catch(() => {
    state.failed = true;
    $("status").classList.add("is-down");
    $("status-text").textContent = location.protocol === "file:" ? "Open through c4_app.py, not as a file" : "Server not reachable";
    renderLibrary();
    $("cmp-table").innerHTML = `<div class="empty"><h3>The papers did not load</h3><p>Start c4_app.py in the project folder, then reload this page.</p></div>`;
  });

  const resultsReady = getJSON("/api/results?page=1").then((data) => {
    state.res = data;
    const sums = {};
    data.grid.forEach(([id, , a, b]) => { const s = sums[id] || (sums[id] = { n: 0, a: 0, b: 0 }); s.n++; s.a += Number(a); s.b += Number(b); });
    Object.values(sums).forEach((s) => { s.a /= s.n; s.b /= s.n; });
    state.perPaper = sums;
    const all = data.summary.find((r) => r.answer_type === "all");
    if (all) {
      $("n-questions").dataset.to = all.n_questions;
      $("n-f1a").dataset.to = all.assistant_mean_f1;
      $("n-f1b").textContent = Number(all.baseline_mean_f1).toFixed(2);
      $("duo-a").style.setProperty("--w", all.assistant_mean_f1 * 100 + "%");
      $("duo-b").style.setProperty("--w", all.baseline_mean_f1 * 100 + "%");
    }
    renderVerdict(); renderBlockC();
    if (state.route === "results") { growBars(); runCounts($("page-results")); }
    const pages = [3, 5, 8, 10].filter((n) => n <= (data.pages || 0));
    Promise.all(pages.map((n) => getJSON("/api/results?page=" + n).catch(() => ({ rows: [] })))).then((more) => stage.setSamples(data.rows.concat(...more.map((m) => m.rows))));
  }).catch(() => {
    state.res = { summary: [], grid: [], rows: [] };
    renderBlockC();
    $("kpis").innerHTML = `<div class="empty panel" style="grid-column:1/-1"><h3>The results did not load</h3><p>Check that c4_app.py is running, then reload this page.</p></div>`;
    $("chart").innerHTML = ""; $("strip").innerHTML = ""; $("donut").innerHTML = ""; $("perpaper").innerHTML = "";
  });

  getJSON("/api/project").then(renderProject).catch(() => {
    ["block-a", "block-b", "block-d"].forEach((id) => { $(id).classList.add("is-pending"); $(id).textContent = "Start c4_app.py to load these numbers."; });
  });

  Promise.allSettled([papersReady, resultsReady]).then(() => {
    renderLibrary();                                          // adds the per-paper question counts
    countUp($("n-papers"), Number($("n-papers").dataset.to), 0);
    countUp($("n-questions"), Number($("n-questions").dataset.to), 0);
    countUp($("n-passages"), Number($("n-passages").dataset.to), 0);
    countUp($("n-f1a"), Number($("n-f1a").dataset.to), 2);
  });
})();
