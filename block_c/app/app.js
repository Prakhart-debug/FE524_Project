// Margin: front end for the Block C assistant. Plain JavaScript, no libraries.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const FIELDS = [
  ["authors", "Authors"], ["research_objective", "Objective"], ["methodology", "Method"],
  ["datasets", "Datasets"], ["evaluation_metrics", "Metrics"], ["key_results", "Key results"],
  ["limitations", "Limitations"],
];
const TOOL_TEXT = {
  list_papers: "List the papers",
  get_paper_info: "Read one paper's fields",
  compare_papers: "Build a comparison table",
  search_papers: "Search the full text",
};
const state = { papers: [], selected: new Set(), turns: [], busy: false, stop: null, fields: new Set(["methodology", "datasets", "evaluation_metrics"]) };

function debounce(fn, ms) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}
const paperTitle = (id) => (state.papers.find((p) => p.paper_id === id) || {}).title || id;
const show = (value) => (Array.isArray(value) ? value.join("; ") : value);

/* ---------- markdown, with citations turned into buttons ---------- */
function inline(text) {
  let s = esc(text);
  s = s.replace(/\[([^\[\]]*\d{4}\.\d{5}[^\[\]]*)\]/g, (whole, inner) =>
    inner.split(";").map((part) => {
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
function cells(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}
function markdown(text) {
  const lines = text.split("\n");
  let html = "";
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") { i++; continue; }
    if (line.trim().startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(lines[i++]);
      const body = rows.filter((r, n) => !(n === 1 && /^[\s|:-]+$/.test(r)));
      html += '<div class="scroll"><table><thead><tr>' + cells(body[0]).map((c) => `<th>${inline(c)}</th>`).join("") + "</tr></thead><tbody>";
      html += body.slice(1).map((r) => "<tr>" + cells(r).map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>").join("");
      html += "</tbody></table></div>";
      continue;
    }
    const heading = line.match(/^#{1,4}\s+(.*)/);
    if (heading) { html += `<h3>${inline(heading[1])}</h3>`; i++; continue; }
    const bullet = /^\s*[-*]\s+/;
    const number = /^\s*\d+[.)]\s+/;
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

/* ---------- library ---------- */
function renderLibrary() {
  const q = $("paper-filter").value.trim().toLowerCase();
  const list = state.papers.filter((p) => !q || [p.title, p.paper_id, show(p.authors), show(p.datasets)].join(" ").toLowerCase().includes(q));
  $("paper-list").innerHTML = list.length === 0
    ? '<li><span></span><span class="none">No paper matches. Try an author or a dataset name.</span></li>'
    : list.map((p) => `
      <li data-id="${p.paper_id}">
        <input type="checkbox" aria-label="Select ${esc(p.title)}" ${state.selected.has(p.paper_id) ? "checked" : ""}>
        <div><button type="button" class="paper-title">${esc(p.title)}</button><span class="paper-id">${p.paper_id}</span></div>
      </li>`).join("");
  const n = state.selected.size;
  $("selected-count").textContent = n === 0 ? "No papers selected" : n === 1 ? "1 paper selected" : n + " papers selected";
  $("clear-selected").hidden = n === 0;
  $("scope").hidden = n === 0;
  $("scope").textContent = n === 0 ? "" : "Your question will be limited to the " + (n === 1 ? "selected paper" : n + " selected papers") + ".";
  renderCompare();
}
$("paper-filter").addEventListener("input", debounce(renderLibrary, 150));
$("paper-list").addEventListener("click", (event) => {
  const item = event.target.closest("li[data-id]");
  if (!item) return;
  const id = item.dataset.id;
  if (event.target.matches("input")) {
    if (event.target.checked) state.selected.add(id); else state.selected.delete(id);
    renderLibrary();
  } else if (event.target.matches(".paper-title")) {
    showPaper(id);
  }
});
$("clear-selected").addEventListener("click", () => { state.selected.clear(); renderLibrary(); });

/* ---------- side panel ---------- */
function sideTab(name) {
  document.querySelectorAll(".side-tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.side === name));
  ["trace", "source", "paper"].forEach((n) => { $("side-" + n).hidden = n !== name; });
}
document.querySelector(".side-tabs").addEventListener("click", (event) => {
  if (event.target.dataset.side) sideTab(event.target.dataset.side);
});

function showPaper(id) {
  const p = state.papers.find((x) => x.paper_id === id);
  if (!p) return;
  $("side-paper").innerHTML = `<h2>${esc(p.title)}</h2><p class="sub">${p.paper_id}, fields extracted by the model in Block A</p>
    <dl class="fields">${FIELDS.map(([key, label]) => `<dt>${label}</dt><dd>${esc(show(p[key])) || "None listed"}</dd>`).join("")}</dl>
    <div class="actions"><button type="button" data-pdf="${p.paper_id}">Open the PDF</button></div>`;
  document.querySelectorAll("#paper-list li").forEach((li) => li.classList.toggle("is-open", li.dataset.id === id));
  if (document.querySelector(".bench").dataset.view !== "ask") setView("ask");
  sideTab("paper");
}
$("side-paper").addEventListener("click", (event) => {
  if (event.target.dataset.pdf) window.open("/pdf/" + event.target.dataset.pdf + ".pdf", "_blank", "noopener");
});

async function showSource(paperId, page, turn) {
  sideTab("source");
  const box = $("side-source");
  const head = `<h2>${esc(paperTitle(paperId))}</h2><p class="sub">${paperId}${page ? ", page " + page : ""}</p>`;
  if (!page) {
    const p = state.papers.find((x) => x.paper_id === paperId);
    box.innerHTML = head + '<p class="hint">This citation points to the paper as a whole. These are its extracted fields.</p>' +
      (p ? `<dl class="fields">${FIELDS.map(([key, label]) => `<dt>${label}</dt><dd>${esc(show(p[key])) || "None listed"}</dd>`).join("")}</dl>` : "");
    return;
  }
  let passages = [];
  if (turn) turn.calls.forEach((c) => (c.passages || []).forEach((x) => { if (x.paper_id === paperId && x.page === Number(page)) passages.push(x); }));
  const fromSearch = passages.length > 0;
  box.innerHTML = head + '<div class="wait-line"></div><div class="wait-line"></div><div class="wait-line"></div>';
  if (!fromSearch) {
    try {
      const reply = await fetch(`/api/passages?paper_id=${paperId}&page=${page}`);
      passages = (await reply.json()).passages.slice(0, 3);
    } catch (error) { passages = []; }
  }
  box.innerHTML = head +
    `<p class="hint">${fromSearch ? "Passages the search returned from this page:" : "Text from this page:"}</p>` +
    (passages.length ? passages.map((x) => `<blockquote class="passage">${esc(x.text.replace(/\uFFFD/g, ""))}</blockquote>`).join("") : '<p class="hint">No text was found for this page.</p>') +
    `<div class="actions"><button type="button" data-open="/pdf/${paperId}.pdf#page=${page}">Open the PDF in a new tab</button></div>
     <iframe class="pdf" title="PDF of ${esc(paperTitle(paperId))}, page ${page}" src="/pdf/${paperId}.pdf#page=${page}" loading="lazy"></iframe>`;
}
$("side-source").addEventListener("click", (event) => {
  if (event.target.dataset.open) window.open(event.target.dataset.open, "_blank", "noopener");
});

function renderTrace(turn) {
  if (!turn || turn.calls.length === 0) {
    $("side-trace").innerHTML = turn ? '<p class="hint">Waiting for the model to choose a tool.</p>' : $("side-trace").innerHTML;
    return;
  }
  $("side-trace").innerHTML = `<h2>${turn.calls.length} tool ${turn.calls.length === 1 ? "call" : "calls"}</h2>
    <p class="sub">For: ${esc(turn.shown.length > 70 ? turn.shown.slice(0, 70) + "..." : turn.shown)}</p>
    <ol class="calls">${turn.calls.map((c) => {
      const args = Object.entries(c.args);
      let back = "";
      if (c.done) {
        back = c.passages.length
          ? `<div class="call-back">Returned ${c.passages.length} passages: ${c.passages.map((x) => `<button type="button" class="cite" data-paper="${x.paper_id}" data-page="${x.page}" title="${esc(paperTitle(x.paper_id))}">${x.paper_id} p.${x.page}</button>`).join(" ")}</div>`
          : `<div class="call-back"><details><summary>Returned ${c.chars.toLocaleString()} characters</summary><pre>${esc(c.preview)}${c.chars > c.preview.length ? "\n..." : ""}</pre></details></div>`;
      }
      return `<li class="call ${c.done ? "" : "is-running"}">
        <span class="call-name">${c.name}</span><span class="call-time">${c.done ? c.ms + " ms" : "running"}</span>
        <div class="call-back">${TOOL_TEXT[c.name] || ""}</div>
        ${args.length ? `<dl>${args.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(show(v))}</dd>`).join("")}</dl>` : ""}
        ${back}</li>`;
    }).join("")}</ol>`;
}
$("side-trace").addEventListener("click", (event) => {
  const cite = event.target.closest(".cite");
  if (cite) showSource(cite.dataset.paper, cite.dataset.page, state.turns[state.turns.length - 1]);
});

/* ---------- asking ---------- */
function turnHtml(turn) {
  const waiting = '<div class="wait-line"></div><div class="wait-line"></div><div class="wait-line"></div>';
  const secs = turn.seconds ? `Answered in ${turn.seconds} s with ${turn.calls.length} tool ${turn.calls.length === 1 ? "call" : "calls"}.` : "";
  let html = `<p class="turn-q">${esc(turn.shown)}</p><div class="answers">
    <div class="answer"><p class="answer-kind"><i></i>With tools</p>
      <div class="prose ${turn.done ? "" : "is-writing"}">${turn.error ? `<p class="error">${esc(turn.error)}</p>` : turn.answer ? markdown(turn.answer) : waiting}</div>
      ${turn.done ? `<p class="answer-foot">${secs}<button type="button" data-trace="${turn.n}">Show its tool calls</button></p>` : ""}
    </div>`;
  if (turn.baseline !== null) {
    html += `<div class="answer is-baseline"><p class="answer-kind"><i></i>Without tools or paper text</p>
      <div class="prose ${turn.baselineDone ? "" : "is-writing"}">${turn.baseline ? markdown(turn.baseline) : waiting}</div>
      ${turn.baselineDone ? '<p class="answer-foot">The model answered from memory. Nothing here is checked against the papers.</p>' : ""}</div>`;
  }
  return html + "</div>";
}
function paint(turn) {
  if (turn.frame) return;
  turn.frame = requestAnimationFrame(() => {
    turn.frame = null;
    const thread = $("thread");
    const nearEnd = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120;
    turn.el.innerHTML = turnHtml(turn);
    if (nearEnd) thread.scrollTop = thread.scrollHeight;
  });
}

async function ask(query) {
  query = query.trim();
  if (!query || state.busy) return;                       // never send the same question twice
  state.busy = true;
  $("empty").hidden = true;
  $("ask-button").textContent = "Stop";
  let sent = query;
  if (state.selected.size) sent = `Only use these papers: ${[...state.selected].join(", ")}.\n${query}`;
  const turn = { n: state.turns.length, shown: query, answer: "", baseline: $("with-baseline").checked ? "" : null, calls: [], done: false, baselineDone: false, started: performance.now() };
  const history = state.turns.filter((t) => t.done && !t.error).slice(-4).flatMap((t) => [{ role: "user", content: t.sent }, { role: "assistant", content: t.answer }]);
  turn.sent = sent;
  state.turns.push(turn);
  turn.el = document.createElement("article");
  turn.el.className = "turn" + (turn.baseline !== null ? " wide" : "");
  $("thread").appendChild(turn.el);
  turn.el.innerHTML = turnHtml(turn);                     // the question shows before the server answers
  $("thread").scrollTop = $("thread").scrollHeight;
  $("question").value = "";
  sideTab("trace");
  renderTrace(turn);

  const control = new AbortController();
  state.stop = () => control.abort();
  try {
    const reply = await fetch("/api/ask", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: control.signal,
      body: JSON.stringify({ query: sent, history, baseline: turn.baseline !== null }),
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
        const data = JSON.parse((block.match(/^data: (.*)$/m) || [, "{}"])[1]);
        if (name === "delta") turn.answer += data.text;
        else if (name === "round") turn.answer = "";       // text written before a tool call is not the answer
        else if (name === "tool_call") { turn.calls.push({ ...data, done: false, passages: [] }); renderTrace(turn); }
        else if (name === "tool_result") { Object.assign(turn.calls.find((c) => c.id === data.id), data, { done: true }); renderTrace(turn); }
        else if (name === "assistant_done") { turn.done = true; turn.seconds = ((performance.now() - turn.started) / 1000).toFixed(1); }
        else if (name === "baseline_delta") turn.baseline += data.text;
        else if (name === "baseline_done") turn.baselineDone = true;
        else if (name === "error") turn.error = "The assistant could not finish: " + data.message;
        else if (name === "baseline_error") turn.baseline = "The comparison answer failed: " + data.message;
        paint(turn);
      }
    }
  } catch (error) {
    turn.error = error.name === "AbortError" ? "Stopped. Ask again when you are ready." : "Could not reach the assistant. Check that c4_app.py is still running, then ask again.";
  }
  turn.done = true;
  turn.baselineDone = true;
  if (!turn.seconds) turn.seconds = ((performance.now() - turn.started) / 1000).toFixed(1);
  paint(turn);
  state.busy = false;
  state.stop = null;
  $("ask-button").textContent = "Ask";
  $("question").focus();
}
$("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  if (state.busy) { if (state.stop) state.stop(); return; }
  ask($("question").value);
});
$("question").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); $("composer").requestSubmit(); }
});
$("starters").addEventListener("click", (event) => { if (event.target.matches("button")) ask(event.target.textContent); });
$("thread").addEventListener("click", (event) => {
  const cite = event.target.closest(".cite");
  const article = event.target.closest(".turn");
  const turn = article ? state.turns.find((t) => t.el === article) : null;
  if (cite) {
    document.querySelectorAll(".cite.is-on").forEach((c) => c.classList.remove("is-on"));
    cite.classList.add("is-on");
    showSource(cite.dataset.paper, cite.dataset.page, turn);
  } else if (event.target.dataset.trace !== undefined) {
    renderTrace(turn);
    sideTab("trace");
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { event.preventDefault(); setView("ask"); $("question").focus(); }
});

/* ---------- compare ---------- */
function renderCompare() {
  $("field-picks").innerHTML = FIELDS.map(([key, label]) =>
    `<label class="check"><input type="checkbox" data-field="${key}" ${state.fields.has(key) ? "checked" : ""}><span>${label}</span></label>`).join("");
  const picked = state.papers.filter((p) => state.selected.has(p.paper_id));
  const fields = FIELDS.filter(([key]) => state.fields.has(key));
  const ready = picked.length >= 2 && fields.length >= 1;
  $("explain-compare").disabled = !ready;
  $("export-compare").disabled = !ready;
  if (!ready) {
    $("compare-table").innerHTML = `<p class="hint">${picked.length < 2 ? "Tick at least two papers in the list on the left to start a comparison." : "Choose at least one field to compare."}</p>`;
    return;
  }
  $("compare-table").innerHTML = `<table><thead><tr><th>Paper</th>${fields.map(([, label]) => `<th>${label}</th>`).join("")}</tr></thead><tbody>
    ${picked.map((p) => `<tr><th scope="row">${esc(p.title)}<span class="paper-id">${p.paper_id}</span></th>${fields.map(([key]) => `<td>${esc(show(p[key])) || "None listed"}</td>`).join("")}</tr>`).join("")}
    </tbody></table>`;
}
$("field-picks").addEventListener("change", (event) => {
  const key = event.target.dataset.field;
  if (event.target.checked) state.fields.add(key); else state.fields.delete(key);
  renderCompare();
});
$("explain-compare").addEventListener("click", () => {
  const labels = FIELDS.filter(([key]) => state.fields.has(key)).map(([key]) => key.replace(/_/g, " ")).join(", ");
  setView("ask");
  ask(`Compare the selected papers on ${labels}. Show a table, then say in a few sentences what they share and where they differ.`);
});
$("export-compare").addEventListener("click", () => {
  const fields = FIELDS.filter(([key]) => state.fields.has(key));
  const quote = (v) => '"' + String(v).replace(/"/g, '""') + '"';
  const rows = [["paper_id", "title", ...fields.map(([key]) => key)].join(",")];
  state.papers.filter((p) => state.selected.has(p.paper_id)).forEach((p) => rows.push([p.paper_id, p.title, ...fields.map(([key]) => show(p[key]))].map(quote).join(",")));
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([rows.join("\n")], { type: "text/csv" }));
  link.download = "paper_comparison.csv";
  link.click();
  URL.revokeObjectURL(link.href);
});

/* ---------- results ---------- */
const TYPE_TEXT = { all: "All questions", extractive: "Extractive", free_form: "Free form", yes_no: "Yes or no", unanswerable: "Unanswerable" };
const results = { page: 1, loaded: false };
function renderChart(summary) {
  if (summary.length === 0) {
    $("results-chart").innerHTML = '<div class="chart"><p class="hint">No results yet. Run <code>python c3_baseline.py</code>, then reload this page.</p></div>';
    return;
  }
  const all = summary.find((r) => r.answer_type === "all");
  $("results-chart").innerHTML = `<div class="chart" role="img" aria-label="Mean token F1 by answer type, with tools against without">
    <div class="legend"><span><i style="background:var(--pen)"></i>With tools</span><span><i style="background:var(--rust)"></i>Without tools</span></div>
    ${summary.map((r) => `<div class="chart-row">
      <div class="chart-label">${TYPE_TEXT[r.answer_type] || r.answer_type}<small>${r.n_questions} questions</small></div>
      <div class="track">
        <div class="bar-line" title="With tools: mean F1 ${r.assistant_mean_f1} over ${r.n_questions} questions"><div class="bar" data-w="${r.assistant_mean_f1 * 85}" style="width:0;background:var(--pen)"></div><span>${Number(r.assistant_mean_f1).toFixed(2)}</span></div>
        <div class="bar-line" title="Without tools: mean F1 ${r.baseline_mean_f1} over ${r.n_questions} questions"><div class="bar" data-w="${r.baseline_mean_f1 * 85}" style="width:0;background:var(--rust)"></div><span>${Number(r.baseline_mean_f1).toFixed(2)}</span></div>
      </div></div>`).join("")}
    <p class="chart-note">Mean token F1, 0 to 1, taking the best match among the QASPER annotators.${all && all.assistant_cites_right_paper ? ` The assistant cited the right paper in ${Math.round(all.assistant_cites_right_paper * 100)}% of its answers.` : ""}</p>
  </div>`;
  requestAnimationFrame(() => requestAnimationFrame(() => document.querySelectorAll("#results-chart .bar").forEach((b) => { b.style.width = b.dataset.w + "%"; })));
}
async function loadResults() {
  $("results-table").innerHTML = '<p class="hint">Loading the questions.</p>';
  const params = new URLSearchParams({ q: $("results-filter").value.trim(), type: $("results-type").value, page: results.page });
  let data;
  try {
    data = await (await fetch("/api/results?" + params)).json();
  } catch (error) {
    $("results-table").innerHTML = '<p class="hint">Could not load the results. Check that c4_app.py is running.</p>';
    return;
  }
  if (!results.loaded) { renderChart(data.summary); results.loaded = true; }
  if (data.total === 0) {
    $("results-table").innerHTML = '<p class="hint">No question matches these filters.</p>';
    $("results-pager").innerHTML = "";
    return;
  }
  $("results-table").innerHTML = `<table><thead><tr><th class="tight">Paper</th><th>Question</th><th class="tight">Type</th><th class="num tight">With tools</th><th class="num tight">Without</th></tr></thead><tbody>
    ${data.rows.map((r, n) => `<tr class="clickable" data-row="${n}" tabindex="0"><td class="tight">${r.paper_id}</td><td>${esc(r.question)}</td><td class="tight">${TYPE_TEXT[r.answer_type] || r.answer_type}</td><td class="num tight">${Number(r.assistant_f1).toFixed(2)}</td><td class="num tight">${Number(r.baseline_f1).toFixed(2)}</td></tr>
      <tr class="row-detail" hidden><td colspan="5"><dl>
        <dt>Reference answers</dt><dd>${esc(r.gold_answers)}</dd>
        <dt>With tools</dt><dd>${inline(r.assistant_answer)}</dd>
        <dt>Tools called</dt><dd>${esc(r.tools_called) || "None"}</dd>
        <dt>Without tools</dt><dd>${esc(r.baseline_answer)}</dd></dl></td></tr>`).join("")}
    </tbody></table>`;
  $("results-pager").innerHTML = `<button type="button" data-step="-1" ${results.page <= 1 ? "disabled" : ""}>Previous</button>
    <span>Page ${results.page} of ${data.pages}, ${data.total} questions</span>
    <button type="button" data-step="1" ${results.page >= data.pages ? "disabled" : ""}>Next</button>`;
}
const reloadResults = debounce(() => { results.page = 1; loadResults(); }, 250);
$("results-filter").addEventListener("input", reloadResults);
$("results-type").addEventListener("change", reloadResults);
$("results-pager").addEventListener("click", (event) => {
  if (event.target.dataset.step) { results.page += Number(event.target.dataset.step); loadResults(); }
});
function toggleRow(event) {
  if (event.target.closest(".cite")) return;
  const row = event.target.closest("tr.clickable");
  if (row && (event.type === "click" || event.key === "Enter")) row.nextElementSibling.hidden = !row.nextElementSibling.hidden;
}
$("results-table").addEventListener("click", toggleRow);
$("results-table").addEventListener("keydown", toggleRow);

/* ---------- views and start ---------- */
function setView(name) {
  document.querySelector(".bench").dataset.view = name;
  document.querySelectorAll(".views button").forEach((b) => { if (b.dataset.view === name) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
  ["home", "ask", "compare", "results"].forEach((n) => { $("view-" + n).hidden = n !== name; });
  if (name === "results" && !results.loaded) loadResults();
}
document.querySelector(".views").addEventListener("click", (event) => { if (event.target.dataset.view) setView(event.target.dataset.view); });

fetch("/api/papers").then((reply) => reply.json()).then((data) => {
  state.papers = data.papers;
  $("corpus-stat").textContent = `${data.papers.length} papers, ${data.n_chunks} searchable passages`;
  renderLibrary();
}).catch(() => {
  $("paper-list").innerHTML = '<li><span></span><span class="none">Could not load the papers. Start c4_app.py and reload.</span></li>';
});

/* ---------- overview: animated example, figures, block panels ---------- */
document.getElementById("view-home").addEventListener("click", (event) => { if (event.target.dataset.go) setView(event.target.dataset.go); });
if (location.protocol === "file:") $("file-notice").hidden = false;

const DEMO = {
  q: "How does FacTweet represent a Twitter account?",
  calls: [["list_papers", "15 papers"], ["get_paper_info", "paper_id: 1910.06592"], ["search_papers", "5 passages, pages 2 to 4"]],
  a: ['As a <strong>chronologically ordered sequence of tweet chunks</strong>, not one flat profile. <button type="button" class="cite" tabindex="-1">1910.06592 p.2</button>',
      'Each chunk passes through an LSTM with attention, and the account gets the majority label. <button type="button" class="cite" tabindex="-1">1910.06592 p.3</button>'],
};
const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const callHtml = ([name, back], done) => `<li class="call ${done ? "" : "is-running"}"><span class="call-name">${name}</span><span class="call-time">${done ? back : "running"}</span></li>`;
async function playDemo() {
  if (still) {
    $("demo-q").textContent = DEMO.q;
    $("demo-calls").innerHTML = DEMO.calls.map((c) => callHtml(c, true)).join("");
    $("demo-a").innerHTML = DEMO.a.map((p) => `<p>${p}</p>`).join("");
    return;
  }
  for (;;) {
    $("demo-q").textContent = ""; $("demo-calls").innerHTML = ""; $("demo-a").innerHTML = "";
    for (const ch of DEMO.q) { $("demo-q").textContent += ch; await pause(38); }
    await pause(500);
    for (const c of DEMO.calls) {
      $("demo-calls").insertAdjacentHTML("beforeend", callHtml(c, false));
      await pause(900);
      $("demo-calls").lastElementChild.outerHTML = callHtml(c, true).replace('class="call "', 'class="call" style="animation:none"');
      await pause(250);
    }
    for (const p of DEMO.a) { $("demo-a").insertAdjacentHTML("beforeend", `<p>${p}</p>`); await pause(1500); }
    await pause(5000);
  }
}
playDemo();

function countUp() {
  if (still) return;
  document.querySelectorAll("#figures dt").forEach((el) => {
    const end = Number(el.dataset.count), decimals = Number(el.dataset.decimals || 0), start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / 1100);
      el.textContent = (end * (1 - Math.pow(1 - t, 3))).toFixed(decimals);
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
countUp();

function smallTable(rows) {
  const keys = Object.keys(rows[0]);
  return `<table><thead><tr>${keys.map((k) => `<th>${esc(k.replace(/_/g, " "))}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${keys.map((k) => `<td>${esc(r[k])}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}
fetch("/api/project").then((reply) => reply.json()).then((data) => {
  $("block-a").innerHTML = data.block_a.length ? smallTable(data.block_a) + '<p class="pending">Extraction scores against the hand-checked gold set.</p>' : '<p class="pending">No Block A scores found (results_summary.csv).</p>';
  for (const [letter, id] of [["B", "block-b"], ["D", "block-d"]]) {
    const files = data.files.filter((f) => f.block === letter);
    $(id).innerHTML = files.length
      ? files.map((f) => `<p class="pending">${esc(f.name)}</p>${smallTable(f.rows)}`).join("")
      : `<p class="pending">Results appear here when a results_${letter}_*.csv file is added to the project folder.</p>`;
  }
}).catch(() => {
  ["block-a", "block-b", "block-d"].forEach((id) => { $(id).innerHTML = '<p class="pending">Start c4_app.py to load the numbers.</p>'; });
});
