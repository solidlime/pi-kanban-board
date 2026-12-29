// web/src/api.ts
var ApiError = class extends Error {
  code;
  status;
  constructor(code, message, status) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
};
var netError = (e) => new ApiError("NETWORK", `\u30B5\u30FC\u30D0\u306B\u63A5\u7D9A\u3067\u304D\u307E\u305B\u3093 (${e instanceof Error ? e.message : String(e)})`, 0);
async function req(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      // token lives in an HttpOnly cookie: never drop it
      headers: body === void 0 ? {} : { "content-type": "application/json" },
      body: body === void 0 ? void 0 : JSON.stringify(body)
    });
  } catch (e) {
    throw netError(e);
  }
  return parse(res);
}
async function postBlob(path, body) {
  let res;
  try {
    res = await fetch(path, { method: "POST", credentials: "same-origin", body });
  } catch (e) {
    throw netError(e);
  }
  return parse(res);
}
async function parse(res) {
  const text = await res.text();
  let env = null;
  try {
    env = text ? JSON.parse(text) : null;
  } catch {
    env = null;
  }
  if (env && env.ok === false) {
    throw new ApiError(env.error?.code ?? "INTERNAL", env.error?.message ?? `HTTP ${res.status}`, res.status);
  }
  if (!res.ok) {
    throw new ApiError(res.status === 401 ? "UNAUTHORIZED" : "HTTP", env?.error?.message ?? `HTTP ${res.status} ${res.statusText}`, res.status);
  }
  if (env === null) {
    throw new ApiError("BAD_RESPONSE", `JSON \u3067\u306F\u306A\u3044\u5FDC\u7B54 (${res.status})`, res.status);
  }
  return env.ok === true ? env.data : env;
}
var p = encodeURIComponent;
var getMeta = () => req("GET", "/api/meta");
var getProjects = () => req("GET", "/api/projects");
var getBoard = (project) => req("GET", `/api/board?project=${p(project)}`);
var createProject = (body) => req("POST", "/api/projects", body);
var deleteProject = (project) => req("DELETE", `/api/projects/${p(project)}`);
var createCard = (body) => req("POST", "/api/cards", body);
var cardPath = (project, id) => `/api/cards/${p(project)}/${p(String(id))}`;
var moveCard = (project, id, body) => req("POST", `${cardPath(project, id)}/move`, body);
var patchCard = (project, id, body) => req("PATCH", cardPath(project, id), body);
var getSessions = (project) => req("GET", `/api/sessions?project=${p(project)}`);
var deleteCard = (project, id, body) => req("DELETE", cardPath(project, id), body);
var getTimeline = (project, limit = 200) => req("GET", `/api/timeline?project=${p(project)}&limit=${p(String(limit))}&order=desc&exclude=loop.tick`);
var getDeliverables = (project) => req("GET", `/api/deliverables?project=${p(project)}`);
var createDeliverable = (body) => req("POST", "/api/deliverables", body);
var updateDeliverable = (project, id, patch) => req("PATCH", `/api/deliverables/${p(project)}/${p(String(id))}`, patch);
var deleteDeliverable = (project, id) => req("DELETE", `/api/deliverables/${p(project)}/${p(String(id))}`);
var addDependency = (body) => req("POST", "/api/dependencies", body);
var removeDependency = (project, fromCard, toCard, type = "blocks") => req(
  "DELETE",
  `/api/dependencies?project=${p(project)}&from=${p(String(fromCard))}&to=${p(String(toCard))}&type=${p(type)}`
);
var patchColumn = (project, columnId, body) => req("PATCH", `/api/columns/${p(project)}/${p(columnId)}`, body);
var attachQuery = (project, target) => {
  const base = `/api/attachments?project=${p(project)}`;
  if (!target) return base;
  return "cardId" in target ? `${base}&cardId=${p(String(target.cardId))}` : `${base}&deliverableId=${p(String(target.deliverableId))}`;
};
var getAttachments = (project, target) => req("GET", attachQuery(project, target));
var attachmentSrc = (project, id) => `/api/attachments/${p(project)}/${p(String(id))}`;
var attachmentViewSrc = (project, id) => `${attachmentSrc(project, id)}/view`;
var uploadAttachment = (project, target, name, file) => postBlob(`${attachQuery(project, target)}&name=${p(name)}`, file);
var deleteAttachment = (project, id) => req("DELETE", `/api/attachments/${p(project)}/${p(String(id))}`);
var deliverableFileSrc = (project, id) => `/api/deliverables/${p(project)}/${p(String(id))}/file`;
var cardRefFileSrc = (project, id) => `/api/cards/${p(project)}/${p(String(id))}/ref-file`;
var deliverableViewSrc = (project, id) => `/api/deliverables/${p(project)}/${p(String(id))}/view`;
var searchBoard = (project, q, limit = 20) => req(
  "GET",
  project ? `/api/search?project=${p(project)}&q=${p(q)}&limit=${p(String(limit))}` : `/api/search?q=${p(q)}&limit=${p(String(limit))}`
  // no project = every board (A1)
);
var getLocks = (project) => req("GET", `/api/locks?project=${p(project)}`);
var getNotifications = (project) => req(
  "GET",
  project ? `/api/notifications?project=${p(project)}` : "/api/notifications"
);
var getGraph = (project) => req("GET", `/api/graph?project=${p(project)}`);
var getOverview = () => req("GET", "/api/overview");
var getLoop = (project) => req("GET", `/api/loop?project=${p(project)}`);
var startLoop = (project) => req("POST", "/api/loop/start", { project });
var stopLoop = (project, reason) => req("POST", "/api/loop/stop", reason === void 0 ? { project } : { project, reason });
var tickLoop = (project) => req("POST", "/api/loop/tick", { project });
function openEvents(project, onEvent, onGiveUp) {
  const es = new EventSource("/api/events/stream?project=" + p(project));
  let failures = 0;
  const healthy = () => {
    failures = 0;
  };
  es.onopen = healthy;
  es.addEventListener("card_changed", (ev) => {
    healthy();
    try {
      onEvent(JSON.parse(ev.data));
    } catch {
    }
  });
  es.onerror = () => {
    if (++failures < 2) return;
    es.close();
    onGiveUp();
  };
  return { close: () => es.close() };
}

// web/src/store.ts
var STALE_DAYS_DEFAULT = 7;
var DAY_MS = 864e5;
function cardKey(projectId, id) {
  return `${projectId}#${id}`;
}
function keyOf(card) {
  return cardKey(card.projectId, card.id);
}
function parseKey(key) {
  const i = key.lastIndexOf("#");
  return { projectId: key.slice(0, i), id: Number(key.slice(i + 1)) };
}
var DELIV_SORT_COLS = ["title", "card", "col", "verdict", "comment", "updated"];
function currentView(s) {
  if (s.overview) return "overview";
  if (s.graph) return "graph";
  if (s.gantt) return "gantt";
  if (s.deliv) return "deliv";
  return "board";
}
function createStore() {
  return {
    projectId: null,
    projectName: null,
    projects: [],
    columns: {},
    columnOrder: [],
    cards: {},
    dependencies: [],
    deliverables: [],
    timeline: [],
    focus: false,
    pane: "none",
    overview: false,
    overviewRows: [],
    graph: false,
    graphLayout: null,
    doneOpen: false,
    staleDays: STALE_DAYS_DEFAULT,
    delSort: "new",
    delCol: "",
    delColDir: "asc",
    gantt: false,
    ganttScale: "week",
    deliv: false,
    delivFilter: "",
    delivVerdict: "all",
    delivQuery: "",
    delivArchiveOnly: false,
    delivMode: "table",
    delivThumbSize: 180,
    q: "",
    hits: null,
    searchAll: false,
    qFocus: false,
    notifications: [],
    attachments: [],
    locks: [],
    loop: null,
    generation: null,
    buildHash: null,
    version: null,
    loaded: false,
    loading: false,
    error: null,
    pending: /* @__PURE__ */ new Set(),
    selection: /* @__PURE__ */ new Set(),
    vanishing: /* @__PURE__ */ new Set()
  };
}
function setMeta(s, meta) {
  s.buildHash = meta.buildHash ?? s.buildHash;
  s.version = meta.version ?? s.version;
}
function setProjects(s, projects) {
  s.projects = projects;
}
function resetBoard(s, projectId) {
  s.projectId = projectId;
  s.projectName = projectId ? s.projects.find((x) => x.slug === projectId)?.name ?? null : null;
  s.columns = {};
  s.columnOrder = [];
  s.cards = {};
  s.dependencies = [];
  s.deliverables = [];
  s.timeline = [];
  s.hits = null;
  s.notifications = [];
  s.attachments = [];
  s.locks = [];
  s.loop = null;
  s.graphLayout = null;
  s.graph = false;
  s.gantt = false;
  s.deliv = false;
  s.pane = "none";
  s.qFocus = false;
  s.generation = null;
  s.loaded = false;
  s.error = null;
  s.pending = /* @__PURE__ */ new Set();
  s.selection = /* @__PURE__ */ new Set();
}
function applySnapshot(s, projectId, snap) {
  if (!snap || !snap.project) return false;
  const got = snap.project.slug ?? snap.project.projectId;
  if (got !== projectId) return false;
  s.projectId = projectId;
  s.projectName = snap.project.name ?? null;
  s.generation = snap.generation ?? null;
  s.columns = {};
  for (const c of snap.columns ?? []) s.columns[c.id] = c;
  s.columnOrder = [...snap.columns ?? []].sort((a, b) => a.ord - b.ord || a.id.localeCompare(b.id)).map((c) => c.id);
  s.cards = {};
  for (const c of snap.cards ?? []) {
    if (!s.vanishing.has(keyOf(c))) s.cards[keyOf(c)] = c;
  }
  s.dependencies = (snap.dependencies ?? []).filter((d) => s.cards[cardKey(d.projectId, d.fromCard)] && s.cards[cardKey(d.projectId, d.toCard)]);
  s.loaded = true;
  return true;
}
function upsertCard(s, card) {
  if (!card || card.projectId !== s.projectId) return false;
  if (s.vanishing.has(keyOf(card))) return false;
  s.cards[keyOf(card)] = card;
  return true;
}
function vanishCard(s, key) {
  s.vanishing.add(key);
  delete s.cards[key];
  s.selection.delete(key);
  s.dependencies = s.dependencies.filter((d) => cardKey(d.projectId, d.fromCard) !== key && cardKey(d.projectId, d.toCard) !== key);
}
function revealCard(s, key) {
  s.vanishing.delete(key);
}
function applyLocalMove(s, key, columnId) {
  const card = s.cards[key];
  if (card) s.cards[key] = { ...card, columnId };
}
function cardsInColumn(s, columnId) {
  const out = [];
  for (const c of Object.values(s.cards)) {
    if (c.columnId === columnId && c.projectId === s.projectId) out.push(c);
  }
  return out.sort((a, b) => b.priority - a.priority || a.id - b.id);
}
var VERDICTS = [
  { label: "pass", text: "\u901A\u904E" },
  { label: "retake", text: "\u8981\u4FEE\u6B63" },
  { label: "final", text: "\u78BA\u5B9A" },
  { label: "spin", text: "\u5225\u30AB\u30FC\u30C9" },
  { label: "abort", text: "\u4E2D\u6B62" }
];
var verdictIn = (values) => VERDICTS.find((v) => values.includes(v.label))?.label ?? null;
var verdictOf = (card) => verdictIn(card.labels ?? []);
var deliverableVerdictOf = (d) => verdictIn([String(d.meta?.verdict ?? "")]);
function needsComment(v) {
  return v === "retake" || v === "abort";
}
function isArchivedDeliverable(d) {
  return d.meta?.archived === true;
}
function archiveShown(archived, archiveOnly) {
  return archived === archiveOnly;
}
function verdictShown(v, pick2) {
  return pick2 === "all" || Boolean(v) === (pick2 === "judged");
}
function reviewCards(s) {
  const q = s.delivFilter.trim().toLowerCase();
  const dir = s.delSort === "old" ? 1 : -1;
  const hasDeliv = new Set(s.deliverables.map((d) => d.cardId).filter((id) => id != null));
  return Object.values(s.cards).filter((c) => q ? (c.labels ?? []).some((l) => l.toLowerCase().includes(q)) : (c.labels ?? []).some((l) => l.toLowerCase().startsWith("review:")) || hasDeliv.has(c.id)).filter((c) => verdictShown(verdictOf(c), s.delivVerdict)).filter((c) => s.delivVerdict !== "unjudged" || hasDeliv.has(c.id)).sort((a, b) => (a.id - b.id) * dir);
}
var plainTitle = (s) => String(s ?? "").replace(/<[^>]*>/g, "").replace(/\*\*|__|[*_`]/g, "").trim();
var textOrder = (a, b, dir) => {
  if (!a || !b) return a === b ? 0 : a ? -1 : 1;
  return a.localeCompare(b, "ja", { numeric: true }) * dir;
};
var verdictRank = (v) => VERDICTS.findIndex((x) => x.label === v);
function sortReviewRows(rows, col, dir) {
  if (!col) return [...rows];
  const sign = dir === "desc" ? -1 : 1;
  const cmp = (a, b) => {
    switch (col) {
      case "title":
        return textOrder(plainTitle(a.title), plainTitle(b.title), sign);
      case "card":
        return textOrder(a.cardTitle, b.cardTitle, sign);
      case "col": {
        const am = a.colIndex < 0, bm = b.colIndex < 0;
        if (am || bm) return am === bm ? 0 : am ? 1 : -1;
        return (a.colIndex - b.colIndex) * sign;
      }
      case "verdict": {
        if (a.verdict === null || b.verdict === null) return a.verdict === b.verdict ? 0 : a.verdict === null ? 1 : -1;
        return (verdictRank(a.verdict) - verdictRank(b.verdict)) * sign;
      }
      case "comment":
        return textOrder(a.comment, b.comment, sign);
      case "updated": {
        if (a.updatedAt && b.updatedAt) {
          const byTs = a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0;
          return byTs * sign;
        }
        if (a.updatedAt || b.updatedAt) return a.updatedAt ? -1 : 1;
        return (a.updatedId - b.updatedId) * sign;
      }
      default:
        return 0;
    }
  };
  return rows.map((row, i) => ({ row, i })).sort((a, b) => cmp(a.row, b.row) || a.i - b.i).map((x) => x.row);
}
function delivMatches(d, cardTitle, q) {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const id = String(d.id);
  if (needle === `#${id}`) return true;
  const base = d.ref.split(/[\\/]/).pop() ?? d.ref;
  const comment = typeof d.meta?.userComment === "string" ? d.meta.userComment : "";
  const v = deliverableVerdictOf(d);
  const verdict = v === null ? "" : `${v} ${VERDICTS.find((x) => x.label === v)?.text ?? ""}`;
  const hay = [id, d.title, d.ref, base, d.kind, cardTitle ?? "", comment, verdict];
  return hay.some((x) => x.toLowerCase().includes(needle));
}
function clampDelivW(w) {
  return Number.isFinite(w) ? Math.min(520, Math.max(140, Math.round(w))) : 224;
}
function clampDelivThumb(n) {
  return Number.isFinite(n) ? Math.min(1200, Math.max(120, Math.round(n))) : 180;
}
function clampDelivH(h) {
  const max = Math.round((globalThis.innerHeight || 900) * 0.7);
  return Number.isFinite(h) ? Math.min(max, Math.max(120, Math.round(h))) : void 0;
}
var DONE_PREVIEW = 2;
function isClosed(card) {
  return card.closedAt !== null && card.closedAt !== void 0;
}
function isDoneColumn(s, columnId) {
  return s.columns[columnId]?.kind === "done";
}
function isStalled(s, card, days, now = Date.now()) {
  if (days <= 0 || s.columns[card.columnId]?.kind !== "doing") return false;
  const at = Date.parse(card.movedAt);
  return Number.isFinite(at) && now - at >= days * DAY_MS;
}
function daysSinceMoved(card, now = Date.now()) {
  const at = Date.parse(card.movedAt);
  return Number.isFinite(at) ? Math.floor((now - at) / DAY_MS) : 0;
}
function staleDays(card, now = Date.now()) {
  const at = Date.parse(card.movedAt || card.createdAt);
  if (!Number.isFinite(at)) return 0;
  const age = now - at;
  return age >= 2 * 24 * 3600 * 1e3 ? Math.floor(age / DAY_MS) : 0;
}
function openBlockers(s, cardId) {
  const out = [];
  for (const d of s.dependencies) {
    if (d.type !== "blocks" || d.toCard !== cardId) continue;
    const from = s.cards[cardKey(d.projectId, d.fromCard)];
    if (from && isClosed(from)) continue;
    if (from) out.push(from);
  }
  return out.sort((a, b) => a.id - b.id);
}
function blocksCards(s, cardId) {
  const out = [];
  for (const d of s.dependencies) {
    if (d.type !== "blocks" || d.fromCard !== cardId) continue;
    const to = s.cards[cardKey(d.projectId, d.toCard)];
    if (to) out.push(to);
  }
  return out.sort((a, b) => a.id - b.id);
}
function edgesOf(s, cardId) {
  return s.dependencies.filter((d) => d.fromCard === cardId || d.toCard === cardId);
}
function isBlocked(s, card) {
  if (card.blockedReason) return true;
  return openBlockers(s, card.id).length > 0;
}
function isReady(s, card) {
  if (isClosed(card)) return false;
  if (isDoneColumn(s, card.columnId)) return false;
  return !isBlocked(s, card);
}
function lastActorOf(card) {
  const actor = card.lastActor;
  return actor === void 0 || actor === null || actor === "" ? null : actor;
}
var dueRank = (c) => c.due ?? "9999-12-31";
function readyCards(s) {
  return Object.values(s.cards).filter((c) => c.projectId === s.projectId && isReady(s, c)).sort((a, b) => b.priority - a.priority || dueRank(a).localeCompare(dueRank(b)) || a.id - b.id);
}
function acceptanceProgress(body) {
  let fenced = false;
  let total = 0;
  let done = 0;
  for (const line of String(body ?? "").split(/\r?\n/)) {
    if (/^\s{0,3}(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const m = /^\s{0,3}[-*]\s+\[([ xX])\]\s+(\S.*?)\s*$/.exec(line);
    if (!m) continue;
    total += 1;
    if (m[1].toLowerCase() === "x") done += 1;
  }
  return { total, done };
}
function atText(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p2 = (n) => String(n).padStart(2, "0");
  return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
function cardMatches(card, q) {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  if (needle === `#${card.id}`) return true;
  const v = verdictOf(card);
  const verdict = v === null ? "" : `${v} ${VERDICTS.find((x) => x.label === v)?.text ?? ""}`;
  const hay = [
    String(card.id),
    card.title,
    card.body ?? "",
    card.owner ?? "",
    ...card.labels ?? [],
    card.sessionId ?? "",
    card.commit ?? "",
    verdict
  ].join("\n").toLowerCase();
  return hay.includes(needle);
}

// web/src/viewer.ts
var IMAGE = /\.(png|jpe?g|gif|webp)$/i;
var VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/i;
var DOC = /\.(md|markdown|txt|csv|json|log|ya?ml)$/i;
function kindOf(name, mime) {
  const m = (mime ?? "").split(";")[0]?.trim() ?? "";
  if (m.startsWith("image/") || IMAGE.test(name)) return "image";
  if (m.startsWith("video/") || VIDEO.test(name)) return "video";
  if (m === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  if (m === "text/html" || /\.html?$/i.test(name)) return "html";
  if (m.startsWith("text/") || m === "application/json" || DOC.test(name)) return "markdown";
  return "other";
}
function posterCandidates(dur) {
  if (!Number.isFinite(dur) || dur <= 0) return [];
  const raw = [dur * 0.1, 0.3, dur * 0.5, Math.min(dur * 0.9, dur - 0.05)];
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const t of raw) {
    if (!Number.isFinite(t) || t < 0) continue;
    const r = Math.round(t * 1e6) / 1e6;
    if (!seen.has(r)) {
      seen.add(r);
      out.push(r);
    }
  }
  return out.sort((a, b) => a - b);
}
function meanLuma(data) {
  const n = Math.floor(data.length / 4);
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n * 4; i += 4) sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
  return sum / n;
}
function openHref(item) {
  const kind = kindOf(item.name, item.mime);
  return kind === "markdown" || kind === "html" || kind === "pdf" ? item.viewSrc : item.fileSrc;
}
function deliverableItems(list) {
  return list.map((d) => ({
    title: d.title,
    name: d.ref.split(/[\\/]/).pop() || d.ref,
    fileSrc: deliverableFileSrc(d.projectId, d.id),
    viewSrc: deliverableViewSrc(d.projectId, d.id)
  }));
}
function attachmentItems(projectId, list) {
  return list.map((a) => ({
    title: a.name,
    name: a.name,
    mime: a.mime,
    fileSrc: attachmentSrc(projectId, a.id),
    viewSrc: attachmentViewSrc(projectId, a.id)
  }));
}
function el(tag, cls) {
  const n = document.createElement(tag);
  n.className = cls;
  return n;
}
function mediaBox(item, autoplay = true) {
  const kind = kindOf(item.name, item.mime);
  if (kind === "image") {
    const img = el("img", "v-img");
    img.src = item.fileSrc;
    img.alt = item.title;
    return img;
  }
  if (kind === "video") {
    const vid = el("video", "v-media");
    vid.controls = true;
    vid.autoplay = autoplay;
    vid.src = item.fileSrc;
    return vid;
  }
  if (kind === "other") {
    const box = el("div", "v-other");
    const name = el("div", "v-other-name");
    name.textContent = item.name;
    const meta = el("div", "v-other-meta");
    meta.textContent = "\u30D7\u30EC\u30D3\u30E5\u30FC\u3067\u304D\u306A\u3044\u5F62\u5F0F\uFF08" + (item.mime ?? kind) + "\uFF09";
    box.append(name, meta);
    const acts = el("div", "v-other-acts");
    const open = el("a", "v-other-open");
    open.href = openHref(item);
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.textContent = "\u5225\u30BF\u30D6\u3067\u958B\u304F";
    const dl = el("a", "v-other-dl");
    dl.href = item.fileSrc;
    dl.download = item.name;
    dl.textContent = "\u30C0\u30A6\u30F3\u30ED\u30FC\u30C9";
    acts.append(open, dl);
    box.append(acts);
    return box;
  }
  const fr = el("iframe", "v-frame");
  fr.src = item.viewSrc;
  if (kind === "html") fr.setAttribute("sandbox", "allow-scripts allow-forms allow-popups");
  if (kind === "markdown") fr.setAttribute("sandbox", "");
  return fr;
}
function stopMedia(root2) {
  for (const m of root2.querySelectorAll("video,audio")) {
    m.pause();
    m.removeAttribute("src");
    m.load();
  }
}
function mountViewer(root2) {
  const dlg = el("dialog", "viewer");
  dlg.tabIndex = -1;
  const head = el("div", "v-h");
  const cap = el("span", "v-cap");
  const count = el("span", "v-count");
  const closeBtn = el("button", "ic");
  closeBtn.type = "button";
  closeBtn.textContent = "\xD7";
  closeBtn.title = "\u9589\u3058\u308B";
  const openLink = el("a", "ic v-open");
  openLink.textContent = "\u2197";
  openLink.target = "_blank";
  openLink.rel = "noopener noreferrer";
  openLink.title = "\u65B0\u3057\u3044\u30BF\u30D6\u3067\u958B\u304F";
  openLink.setAttribute("aria-label", "\u65B0\u3057\u3044\u30BF\u30D6\u3067\u958B\u304F");
  const prevBtn = el("button", "ic");
  prevBtn.type = "button";
  prevBtn.textContent = "\u2039";
  prevBtn.title = "\u524D\u306E\u6210\u679C\u7269";
  prevBtn.setAttribute("aria-label", "\u524D\u306E\u6210\u679C\u7269");
  const nextBtn = el("button", "ic");
  nextBtn.type = "button";
  nextBtn.textContent = "\u203A";
  nextBtn.title = "\u6B21\u306E\u6210\u679C\u7269";
  nextBtn.setAttribute("aria-label", "\u6B21\u306E\u6210\u679C\u7269");
  head.append(cap, prevBtn, count, nextBtn, openLink, closeBtn);
  const body = el("div", "v-body");
  dlg.append(head, body);
  root2.append(dlg);
  let list = [];
  let at = 0;
  function show(i) {
    if (!list.length) return;
    at = (i + list.length) % list.length;
    const item = list[at];
    stopMedia(body);
    body.replaceChildren(mediaBox(item));
    dlg.classList.toggle("compact", kindOf(item.name, item.mime) === "other");
    cap.textContent = item.title;
    cap.title = item.title;
    count.textContent = list.length > 1 ? `${at + 1} / ${list.length}` : "";
    count.hidden = prevBtn.hidden = nextBtn.hidden = list.length <= 1;
    openLink.href = openHref(item);
  }
  function reset() {
    stopMedia(body);
    list = [];
    body.replaceChildren();
    cap.textContent = "";
    count.textContent = "";
    openLink.removeAttribute("href");
  }
  function close() {
    reset();
    if (dlg.open) dlg.close();
  }
  function open(items, index) {
    if (!items.length) return;
    list = items;
    for (const d of document.querySelectorAll("dialog[open]")) if (d !== dlg) stopMedia(d);
    show(index);
    if (!dlg.open) dlg.showModal();
    dlg.focus();
  }
  prevBtn.addEventListener("click", () => show(at - 1));
  nextBtn.addEventListener("click", () => show(at + 1));
  closeBtn.addEventListener("click", close);
  dlg.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    close();
  });
  dlg.addEventListener("close", reset);
  dlg.addEventListener("click", (ev) => {
    if (ev.target === dlg) close();
  });
  dlg.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      show(at - 1);
      return;
    }
    if (ev.key === "ArrowRight") {
      ev.preventDefault();
      show(at + 1);
      return;
    }
    ev.stopPropagation();
  });
  return { open, close };
}
var shared = null;
function sharedViewer() {
  if (shared === null) shared = mountViewer(document.body);
  return shared;
}

// web/src/gantt.ts
var DAY = 864e5;
var WEEK = 7 * DAY;
function ts(value) {
  if (!value) return null;
  const t = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value);
  return Number.isFinite(t) ? t : null;
}
function dayStart(t) {
  const d = new Date(t);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}
function weekStart(t) {
  const d = dayStart(t);
  return d - (new Date(d).getUTCDay() + 6) % 7 * DAY;
}
function monthStart(t) {
  const d = new Date(dayStart(t));
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}
function ganttRows(cards, now) {
  const out = [];
  for (const card of cards) {
    const created = ts(card.createdAt);
    const moved = ts(card.movedAt);
    const due = ts(card.due);
    const closedAt = ts(card.closedAt);
    const start = Math.min(created ?? moved ?? now, moved ?? created ?? now);
    const end = closedAt ?? due ?? now;
    out.push({
      card,
      start,
      end: Math.max(start, end),
      due,
      moved,
      closed: closedAt !== null,
      openEnded: closedAt === null && due === null
    });
  }
  return out.sort((a, b) => a.start - b.start || a.card.id - b.card.id);
}
var M = (t) => {
  const d = new Date(t);
  return d.getUTCMonth() + 1 + "/" + d.getUTCDate();
};
var YM = (t) => {
  const d = new Date(t);
  return d.getUTCFullYear() + "/" + (d.getUTCMonth() + 1);
};
function ganttAxis(scale, now) {
  const today = dayStart(now);
  const from = scale === "week" ? weekStart(today) : weekStart(today - 14 * DAY);
  const to = from + (scale === "week" ? WEEK : 30 * DAY);
  const ticks = [];
  if (scale === "week") {
    for (let t = from; t < to; t += DAY) ticks.push({ at: t, label: M(t), major: new Date(t).getUTCDay() === 1 });
  } else {
    for (let t = from; t < to; t += WEEK) {
      const start = monthStart(t) === t;
      ticks.push({ at: t, label: start ? YM(t) : M(t), major: start || t === from });
    }
  }
  return { from, to, ticks };
}
function el2(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== void 0) n.textContent = text;
  return n;
}
var pct = (t, axis) => axis.to === axis.from ? 0 : Math.min(100, Math.max(0, (t - axis.from) / (axis.to - axis.from) * 100));
function todayMark(axis, now) {
  const line = el2("span", "g-today");
  line.style.left = `${pct(now, axis)}%`;
  line.title = "\u4ECA\u65E5";
  return line;
}
function renderGantt(host, cards, o) {
  const rows = ganttRows(cards, o.now);
  const axis = ganttAxis(o.scale, o.now);
  const today = Math.floor(o.now / DAY);
  const sig = [
    o.projectId,
    o.scale,
    axis.from,
    axis.to,
    today,
    ...rows.map((r) => `${r.card.id}:${r.start}:${r.end}:${r.card.title}:${r.card.columnId}`)
  ].join("|");
  if (host.dataset.sig === sig) return;
  host.dataset.sig = sig;
  host.textContent = "";
  const head = el2("div", "ov-h");
  head.append(el2("h2", void 0, "\u6642\u9593"), el2("span", "ov-n", `${rows.length} \u4EF6`));
  const seg = el2("div", "gseg");
  for (const scale of ["week", "month"]) {
    const b = el2("button", `toggle${o.scale === scale ? " on" : ""}`, scale === "week" ? "\u9031" : "\u6708");
    b.type = "button";
    b.setAttribute("aria-pressed", String(o.scale === scale));
    b.title = scale === "week" ? "\u65E5\u523B\u307F\u30674\u9031\u524D\u5F8C" : "\u9031\u523B\u307F\u3067\u6570\u304B\u6708";
    b.addEventListener("click", () => o.onScale(scale));
    seg.append(b);
  }
  head.append(seg);
  host.append(head);
  host.append(el2("div", "ov-n", "\u8AAD\u307F\u53D6\u308A\u5C02\u7528\uFF08due\u30FB\u79FB\u52D5\u30FB\u5B8C\u4E86\u304B\u3089\u5C0E\u51FA\u3002\u30C9\u30E9\u30C3\u30B0\u3057\u3066\u3082\u4FDD\u5B58\u3057\u306A\u3044\uFF09"));
  if (!rows.length) {
    host.append(el2("div", "empty", "\u30AB\u30FC\u30C9\u304C\u7121\u3044"));
    return;
  }
  const axisRow = el2("div", "gantt-row axis");
  axisRow.append(el2("div", "g-label"));
  const axisTrack = el2("div", "g-track");
  for (const t of axis.ticks) {
    const tick = el2("span", `g-tick${t.major ? " major" : ""}`, t.label);
    tick.style.left = `${pct(t.at, axis)}%`;
    axisTrack.append(tick);
  }
  axisTrack.append(todayMark(axis, o.now));
  axisRow.append(axisTrack);
  host.append(axisRow);
  const body = el2("div", "gantt-rows");
  for (const r of rows) {
    const row = el2("div", "gantt-row");
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    const range = `${M(r.start)} \u2192 ${r.due === null ? "\u671F\u9650\u306A\u3057" : M(r.end)}`;
    row.setAttribute("aria-label", `#${r.card.id} ${r.card.title} ${range}`);
    const label = el2("div", "g-label");
    label.append(el2("span", "cid", `#${r.card.id}`), el2("span", void 0, r.card.title));
    const track = el2("div", "g-track");
    const bar = el2("div", "g-bar");
    bar.hidden = r.due === null;
    if (r.due === null) track.append(el2("span", "g-none", "\u671F\u9650\u306A\u3057"));
    const left = pct(r.start, axis);
    bar.style.left = `${left}%`;
    bar.style.width = `${Math.max(0, pct(r.end, axis) - left)}%`;
    bar.classList.toggle("closed", r.closed);
    bar.classList.toggle("late", !r.closed && r.due !== null && r.due < o.now);
    bar.classList.toggle("open", r.openEnded);
    const col = o.columns[r.card.columnId]?.name ?? r.card.columnId;
    bar.title = `#${r.card.id} ${r.card.title}
${col} \xB7 ${range}${r.card.due ? ` \xB7 due ${r.card.due}` : ""}`;
    track.append(bar);
    if (r.due !== null && r.due >= axis.from && r.due <= axis.to) {
      const mark = el2("span", "g-due");
      mark.style.left = `${pct(r.due, axis)}%`;
      mark.title = `due ${r.card.due}`;
      track.append(mark);
    }
    track.append(todayMark(axis, o.now));
    row.append(label, track);
    row.addEventListener("click", () => o.onOpen(r.card));
    row.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        o.onOpen(r.card);
      }
    });
    body.append(row);
  }
  host.append(body);
  host.append(el2("div", "ov-n", "\u9752=\u9032\u884C\u4E2D / \u7DD1=\u5B8C\u4E86 / \u8D64=\u671F\u9650\u8D85\u904E\u3002\u9EC4\u306E\u7E26\u7DDA\u304C due\u3001\u7070\u306E\u7E26\u7DDA\u304C\u4ECA\u65E5\u3002\u671F\u9650\u306E\u7121\u3044\u30AB\u30FC\u30C9\u306F\u68D2\u3092\u63CF\u304B\u306A\u3044"));
}

// web/src/render.ts
var RV_COLS = [
  { col: "title", label: "\u6210\u679C\u7269" },
  { col: "card", label: "\u5BFE\u8C61" },
  { col: "col", label: "\u5DE5\u7A0B" },
  { col: "verdict", label: "\u5224\u5B9A" },
  { col: "comment", label: "\u30B3\u30E1\u30F3\u30C8" },
  { col: "updated", label: "\u66F4\u65B0" }
];
function el3(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== void 0) n.textContent = text;
  return n;
}
function iconBtn(cls, glyph, cap) {
  const b = el3("button", cls ? `${cls} icap` : "icap");
  b.append(el3("span", "bi", glyph), el3("span", "bl", cap));
  return b;
}
function keyedDiff(container, items) {
  const keep = new Set(items);
  for (const node of Array.from(container.children)) if (!keep.has(node)) node.remove();
  let ref = container.firstChild;
  for (const item of items) {
    if (item === ref) {
      ref = ref.nextSibling;
      continue;
    }
    container.insertBefore(item, ref);
  }
}
var toastTimer;
function showToast(view2, message, undo, urgent = false) {
  if (!undo && !urgent && !view2.toast.hidden && !view2.toastUndo.hidden) return;
  view2.toastMsg.textContent = message;
  view2.toastUndo.hidden = !undo;
  view2.toastUndo.onclick = undo ? () => {
    view2.toast.hidden = true;
    undo();
  } : null;
  view2.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    view2.toast.hidden = true;
  }, undo ? 5500 : 5e3);
}
var menuEl = null;
var menuUnlisten = null;
function cardMenu() {
  if (!menuEl) {
    menuEl = el3("div", "ctxmenu");
    menuEl.hidden = true;
    document.body.append(menuEl);
  }
  return menuEl;
}
function closeCardMenu() {
  if (!menuEl || menuEl.hidden) return;
  menuEl.hidden = true;
  menuUnlisten?.();
  menuUnlisten = null;
}
function openCardMenu(view2, s, key, x, y) {
  closeCardMenu();
  const card = s.cards[key];
  if (!card) return;
  const h = view2.h;
  const n = card.priority;
  const picked = s.selection.has(key);
  const entries = [
    { label: "\u7DE8\u96C6\u2026", run: () => h.onEdit(key) },
    { label: "\u8A73\u7D30\u3092\u958B\u304F", run: () => h.onOpen(key) },
    ...s.columnOrder.filter((id) => id !== card.columnId && s.columns[id]).map((id) => ({ label: `\u300C${s.columns[id].name}\u300D\u3078\u79FB\u52D5`, run: () => h.onMove(key, id) })),
    { label: `\u512A\u5148\u5EA6 +1\uFF08\u4ECA ${n}\uFF09`, run: () => h.onSetPriority(key, n + 1), disabled: n >= 99 },
    { label: `\u512A\u5148\u5EA6 \u22121\uFF08\u4ECA ${n}\uFF09`, run: () => h.onSetPriority(key, n - 1), disabled: n <= -99 },
    { sep: true },
    picked ? { label: "\u9078\u629E\u304B\u3089\u5916\u3059", run: () => h.onSelect([...s.selection].filter((k) => k !== key)) } : { label: "\u9078\u629E\u306B\u8FFD\u52A0", run: () => h.onSelect([...s.selection, key]) },
    { label: "\u524A\u9664", run: () => h.onDelete(key), danger: true }
  ];
  const m = cardMenu();
  m.textContent = "";
  let first = null;
  for (const e of entries) {
    if ("sep" in e) {
      m.append(el3("div", "sep"));
      continue;
    }
    const b = el3("button", e.danger ? "danger" : void 0, e.label);
    b.type = "button";
    b.disabled = Boolean(e.disabled);
    if (!e.disabled) {
      b.addEventListener("click", () => {
        closeCardMenu();
        e.run();
      });
      first = first ?? b;
    }
    m.append(b);
  }
  m.hidden = false;
  const r = m.getBoundingClientRect(), pad = 4;
  m.style.left = `${Math.max(pad, x + r.width > window.innerWidth - pad ? x - r.width : x)}px`;
  m.style.top = `${Math.max(pad, y + r.height > window.innerHeight - pad ? y - r.height : y)}px`;
  first?.focus();
  const onDoc = (ev) => {
    if (ev instanceof KeyboardEvent) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeCardMenu();
      }
      return;
    }
    if (m.contains(ev.target)) return;
    closeCardMenu();
  };
  document.addEventListener("pointerdown", onDoc, true);
  document.addEventListener("keydown", onDoc, true);
  document.addEventListener("scroll", onDoc, true);
  menuUnlisten = () => {
    document.removeEventListener("pointerdown", onDoc, true);
    document.removeEventListener("keydown", onDoc, true);
    document.removeEventListener("scroll", onDoc, true);
  };
}
function wireMarquee(board, h) {
  let drag = null;
  const detach = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("blur", cancel);
  };
  const stop = () => {
    if (drag?.rect) drag.rect.remove();
    for (const n of board.querySelectorAll(".mq-on")) n.classList.remove("mq-on");
    document.body.classList.remove("mq-on");
    drag = null;
    detach();
  };
  const move = (ev) => {
    if (!drag || drag.id !== ev.pointerId) return;
    if (!drag.rect) {
      if (Math.abs(ev.clientX - drag.x) < 4 && Math.abs(ev.clientY - drag.y) < 4) return;
      drag.rect = el3("div", "mq");
      document.body.append(drag.rect);
      document.body.classList.add("mq-on");
    }
    const x1 = Math.min(drag.x, ev.clientX), y1 = Math.min(drag.y, ev.clientY);
    const x2 = Math.max(drag.x, ev.clientX), y2 = Math.max(drag.y, ev.clientY);
    const css = drag.rect.style;
    css.left = `${x1}px`;
    css.top = `${y1}px`;
    css.width = `${x2 - x1}px`;
    css.height = `${y2 - y1}px`;
    drag.hits = [];
    for (const node of board.querySelectorAll(".card[data-key]")) {
      const b = node.getBoundingClientRect();
      const on = b.left < x2 && b.right > x1 && b.top < y2 && b.bottom > y1;
      node.classList.toggle("mq-on", on);
      if (on) drag.hits.push(node.dataset.key);
    }
  };
  const end = (ev) => {
    if (!drag || drag.id !== ev.pointerId) return;
    const picked = drag.rect ? drag.hits : null;
    stop();
    if (picked) h.onSelect(picked);
  };
  const cancel = () => {
    if (drag) stop();
  };
  board.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || ev.pointerType === "touch") return;
    const t = ev.target;
    if (t.closest(".card, button, input, textarea, select, a, .col-h, .addrow")) return;
    drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, rect: null, hits: [] };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
  });
}
function mount(root2, h) {
  const top = el3("div", "top");
  const brand = el3("div", "brand", "Kanban v2");
  const pick2 = el3("label", "pick");
  const select = el3("select");
  select.setAttribute("aria-label", "project");
  select.addEventListener("change", () => h.onProject(select.value));
  const delProject = el3("button", "ic danger", "\xD7");
  delProject.type = "button";
  delProject.title = "\u3053\u306E\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3092\u524A\u9664";
  delProject.addEventListener("click", () => {
    if (select.value) h.onDeleteProject(select.value);
  });
  pick2.append(el3("span", "lbl", "project"), select, delProject);
  const newForm = el3("form", "newproj");
  const newName = el3("input");
  newName.placeholder = "new project name";
  newName.setAttribute("aria-label", "new project name");
  const newBtn = iconBtn("", "\uFF0B", "\u4F5C\u6210");
  newBtn.type = "submit";
  newBtn.title = "\u65B0\u3057\u3044\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3092\u4F5C\u6210";
  newBtn.setAttribute("aria-label", "\u4F5C\u6210");
  newForm.append(newName, newBtn);
  newForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const name = newName.value.trim();
    if (!name) return;
    void h.onCreateProject(name).then((ok) => {
      if (ok) newName.value = "";
    });
  });
  const focusBtn = iconBtn("toggle", "\u25CE", "\u30D5\u30A9\u30FC\u30AB\u30B9");
  focusBtn.type = "button";
  focusBtn.title = "\u30D5\u30A9\u30FC\u30AB\u30B9: \u3044\u307E\u7740\u624B\u3067\u304D\u308B\u30AB\u30FC\u30C9\u3060\u3051\u3092\u8868\u793A";
  focusBtn.setAttribute("aria-label", "\u30D5\u30A9\u30FC\u30AB\u30B9");
  focusBtn.addEventListener("click", () => h.onToggleFocus());
  const staleWrap = el3("label", "stale-set");
  staleWrap.title = "DOING \u306E\u30AB\u30FC\u30C9\u304C\u52D5\u304B\u306A\u3044\u307E\u307E\u4F55\u65E5\u3067\u300C\u505C\u6EDE\u300D\u3068\u3059\u308B\u304B\uFF080 \u3067\u7121\u52B9\uFF09";
  const stale = el3("input", "stale-days");
  stale.type = "number";
  stale.min = "0";
  stale.max = "365";
  stale.step = "1";
  stale.setAttribute("aria-label", "\u505C\u6EDE\u3068\u307F\u306A\u3059\u65E5\u6570");
  stale.addEventListener("change", () => h.onStaleDays(stale.valueAsNumber));
  staleWrap.append(el3("span", "lbl", "\u505C\u6EDE"), stale, el3("span", "unit", "\u65E5"));
  const searchWrap = el3("div", "search");
  const q = el3("input", "q");
  q.type = "search";
  q.placeholder = "\u691C\u7D22\u2026";
  q.setAttribute("aria-label", "\u30AB\u30FC\u30C9\u30FB\u6210\u679C\u7269\u3092\u691C\u7D22");
  q.addEventListener("input", () => h.onSearch(q.value));
  const qres = el3("div", "qres");
  qres.hidden = true;
  qres.setAttribute("role", "listbox");
  const moveHit = (delta) => {
    const rows = [...qres.querySelectorAll(".q-hit")];
    if (!rows.length) return;
    const at = rows.findIndex((r) => r.classList.contains("on"));
    const next = Math.max(0, Math.min(rows.length - 1, at + delta));
    rows.forEach((r, i) => r.classList.toggle("on", i === next));
    rows[next].scrollIntoView({ block: "nearest" });
  };
  q.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      h.onCloseSearch();
      q.blur();
      return;
    }
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      moveHit(ev.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (ev.key !== "Enter") return;
    const on = qres.querySelector(".q-hit.on");
    if (!on) return;
    ev.preventDefault();
    on.click();
  });
  const searchAllBtn = iconBtn("toggle searchall", "\u2605", "\u5168\u677F");
  searchAllBtn.type = "button";
  searchAllBtn.title = "\u5168\u677F: \u5168\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3092\u307E\u3068\u3081\u3066\u691C\u7D22";
  searchAllBtn.setAttribute("aria-label", "\u5168\u677F");
  searchAllBtn.addEventListener("click", () => h.onToggleSearchAll());
  searchWrap.append(q, searchAllBtn, qres);
  const boardBtn = iconBtn("toggle", "\u25A6", "\u677F");
  boardBtn.type = "button";
  boardBtn.title = "\u677F: \u30AB\u30FC\u30C9\u306E\u30DC\u30FC\u30C9\uFF08TODO / DOING / DONE\uFF09";
  boardBtn.setAttribute("aria-label", "\u677F");
  boardBtn.addEventListener("click", () => h.onToggleBoard());
  const overviewBtn = iconBtn("toggle", "\u229E", "\u5168\u4F53");
  overviewBtn.type = "button";
  overviewBtn.title = "\u5168\u4F53: \u5168\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3092\u4E00\u753B\u9762\u3067\uFF08\u7DCF\u5408\u7BA1\u7406\uFF09";
  overviewBtn.setAttribute("aria-label", "\u5168\u4F53");
  overviewBtn.addEventListener("click", () => h.onToggleOverview());
  const graphBtn = iconBtn("toggle", "\u2318", "\u4F9D\u5B58");
  graphBtn.type = "button";
  graphBtn.title = "\u4F9D\u5B58\u30DE\u30C3\u30D7: \u4F9D\u5B58\u95A2\u4FC2\u3092\u30EC\u30A4\u30E4\u3067\u8868\u793A";
  graphBtn.setAttribute("aria-label", "\u4F9D\u5B58\u30DE\u30C3\u30D7");
  graphBtn.addEventListener("click", () => h.onToggleGraph());
  const ganttBtn = iconBtn("toggle", "\u25A4", "\u6642\u9593");
  ganttBtn.type = "button";
  ganttBtn.title = "\u6642\u9593: due\u30FB\u79FB\u52D5\u30FB\u5B8C\u4E86\u304B\u3089\u6642\u9593\u306E\u68D2\u3092\u51FA\u3059\uFF08\u8AAD\u307F\u53D6\u308A\u5C02\u7528\uFF09";
  ganttBtn.setAttribute("aria-label", "\u6642\u9593");
  ganttBtn.addEventListener("click", () => h.onToggleGantt());
  const delivBtn = iconBtn("toggle", "\u25A3", "\u6210\u679C\u7269");
  delivBtn.type = "button";
  delivBtn.title = "\u6210\u679C\u7269: \u6210\u679C\u7269\u306E\u5E2F\u3068 Review Board\uFF08\u6210\u679C\u7269\u30FB\u5224\u5B9A\u30FB\u30B3\u30E1\u30F3\u30C8\u30FB\u30A4\u30D9\u30F3\u30C8\uFF09";
  delivBtn.setAttribute("aria-label", "\u6210\u679C\u7269");
  delivBtn.addEventListener("click", () => h.onToggleDeliv());
  const notifBadge = el3("span", "nb");
  const sideBtn = el3("button", "toggle sidebtn icap");
  sideBtn.type = "button";
  sideBtn.title = "\u901A\u77E5\u3068\u30A4\u30D9\u30F3\u30C8";
  sideBtn.setAttribute("aria-label", "\u901A\u77E5\u3068\u30A4\u30D9\u30F3\u30C8");
  const bell = svgEl("svg", "sb-bell");
  bell.setAttribute("viewBox", "0 0 16 16");
  bell.setAttribute("width", "15");
  bell.setAttribute("height", "15");
  bell.setAttribute("fill", "none");
  bell.setAttribute("stroke", "currentColor");
  bell.setAttribute("stroke-width", "1.3");
  bell.setAttribute("stroke-linecap", "round");
  bell.setAttribute("stroke-linejoin", "round");
  bell.setAttribute("aria-hidden", "true");
  const bellBody = svgEl("path");
  bellBody.setAttribute("d", "M3 11.5h10l-1.3-1.8V6.5a4.7 4.7 0 0 0-9.4 0v3.2z");
  const bellClap = svgEl("path");
  bellClap.setAttribute("d", "M6.4 13.2a1.8 1.8 0 0 0 3.2 0");
  bell.append(bellBody, bellClap);
  const bellWrap = el3("span", "bi");
  bellWrap.append(bell, notifBadge);
  sideBtn.append(bellWrap, el3("span", "bl", "\u901A\u77E5"));
  sideBtn.addEventListener("click", () => h.onToggleSide());
  const status = el3("div", "status");
  const spin = el3("span", "spin", "\u2026");
  spin.hidden = true;
  const themeBtn = iconBtn("toggle theme", "\u25D0", "\u30C6\u30FC\u30DE");
  const densityBtn = iconBtn("toggle density", "\u2261", "\u5BC6\u5EA6");
  themeBtn.type = "button";
  themeBtn.setAttribute("aria-label", "\u30C6\u30FC\u30DE\u5207\u66FF");
  densityBtn.type = "button";
  densityBtn.setAttribute("aria-label", "\u5BC6\u5EA6\u5207\u66FF");
  const applyTheme = (light) => {
    document.documentElement.setAttribute("data-theme", light ? "light" : "dark");
    themeBtn.title = light ? "\u30C6\u30FC\u30DE: \u660E \u2192 \u6697\uFF08\u30AF\u30EA\u30C3\u30AF\u3067\u5207\u66FF\u30FB\u8A18\u61B6\u3059\u308B\uFF09" : "\u30C6\u30FC\u30DE: \u6697 \u2192 \u660E\uFF08\u30AF\u30EA\u30C3\u30AF\u3067\u5207\u66FF\u30FB\u8A18\u61B6\u3059\u308B\uFF09";
  };
  const applyDensity = (compact) => {
    document.documentElement.setAttribute("data-density", compact ? "compact" : "normal");
    densityBtn.title = compact ? "\u5BC6\u5EA6: \u30B3\u30F3\u30D1\u30AF\u30C8 \u2192 \u6A19\u6E96\uFF08\u30AF\u30EA\u30C3\u30AF\u3067\u5207\u66FF\u30FB\u8A18\u61B6\u3059\u308B\uFF09" : "\u5BC6\u5EA6: \u6A19\u6E96 \u2192 \u30B3\u30F3\u30D1\u30AF\u30C8\uFF08\u30AF\u30EA\u30C3\u30AF\u3067\u5207\u66FF\u30FB\u8A18\u61B6\u3059\u308B\uFF09";
  };
  themeBtn.addEventListener("click", () => {
    const light = document.documentElement.getAttribute("data-theme") !== "light";
    applyTheme(light);
    try {
      localStorage.setItem("kb-theme", light ? "light" : "dark");
    } catch {
    }
  });
  densityBtn.addEventListener("click", () => {
    const compact = document.documentElement.getAttribute("data-density") !== "compact";
    applyDensity(compact);
    try {
      localStorage.setItem("kb-density", compact ? "compact" : "normal");
    } catch {
    }
  });
  try {
    applyTheme(localStorage.getItem("kb-theme") === "light");
    applyDensity(localStorage.getItem("kb-density") === "compact");
  } catch {
    applyTheme(false);
    applyDensity(false);
  }
  const sep = () => el3("span", "sep");
  const tools = el3("div", "tools");
  tools.append(
    newForm,
    focusBtn,
    staleWrap,
    sep(),
    boardBtn,
    graphBtn,
    ganttBtn,
    delivBtn
  );
  const foot = el3("div", "foot");
  foot.append(status);
  top.append(brand, pick2, searchWrap, overviewBtn, el3("div", "grow"), spin, sideBtn, themeBtn, densityBtn, tools);
  const errBar = el3("div", "err");
  errBar.hidden = true;
  const loopBar = el3("section", "loop");
  loopBar.hidden = true;
  const loopStatus = el3("span", "loop-st");
  const loopText = el3("span", "loop-txt");
  const loopNext = el3("button", "link next");
  loopNext.type = "button";
  loopNext.hidden = true;
  const loopStart = el3("button", void 0, "\u958B\u59CB");
  loopStart.type = "button";
  const loopStop = el3("button", void 0, "\u505C\u6B62");
  loopStop.type = "button";
  const loopTick = el3("button", "primary", "\u6B21\u3092\u5F15\u304F");
  loopTick.type = "button";
  loopStart.addEventListener("click", () => h.onLoop("start"));
  loopStop.addEventListener("click", () => h.onLoop("stop"));
  loopTick.addEventListener("click", () => h.onLoop("tick"));
  loopNext.addEventListener("click", () => {
    const id = Number(loopNext.dataset.id ?? "");
    if (Number.isFinite(id) && id > 0) h.onOpenCard(id);
  });
  loopBar.append(loopStatus, loopText, loopNext, el3("div", "grow"), loopStart, loopStop, loopTick);
  const parkPanels = () => {
    root2.style.setProperty("--top-h", `${top.offsetHeight}px`);
    root2.style.setProperty("--loop-h", `${loopBar.hidden ? 0 : loopBar.offsetHeight}px`);
  };
  parkPanels();
  const chromeObserver = new ResizeObserver(parkPanels);
  chromeObserver.observe(top);
  chromeObserver.observe(loopBar);
  const locksBar = el3("section", "locks");
  locksBar.hidden = true;
  locksBar.setAttribute("role", "status");
  const locksText = el3("span", "loop-txt");
  locksBar.append(el3("span", "lock-ic", "\u{1F512}"), locksText);
  const empty = el3("div", "empty");
  empty.hidden = true;
  empty.setAttribute("role", "status");
  const board = el3("div", "board");
  wireMarquee(board, h);
  const selbar = el3("div", "selbar");
  selbar.hidden = true;
  selbar.setAttribute("role", "status");
  const focus = el3("section", "focus");
  focus.hidden = true;
  const focusHead = el3("div", "focus-h");
  const focusTitle = el3("h2", void 0, "\u3044\u307E\u3084\u308B");
  const focusCount = el3("span", "focus-n");
  focusHead.append(focusTitle, focusCount);
  const focusList = el3("div", "focus-list");
  const focusEmpty = el3("div", "focus-empty", "\u7740\u624B\u3067\u304D\u308B\u30AB\u30FC\u30C9\u306F\u306A\u3044\uFF08\u5168\u90E8\u30D6\u30ED\u30C3\u30AF\u4E2D\u304B\u5B8C\u4E86\uFF09");
  focusEmpty.hidden = true;
  focus.append(focusHead, focusList, focusEmpty);
  const deliv = el3("section", "deliv");
  deliv.hidden = true;
  const review = el3("div", "rv");
  const rvSide = el3("section", "rv-side");
  const rvSideHead = el3("div", "rv-h");
  const delivCount = el3("span", "rv-n");
  rvSideHead.append(el3("h2", void 0, "\u30AB\u30FC\u30C9"), delivCount);
  const delivFilter = el3("input", "rv-filter");
  delivFilter.type = "search";
  delivFilter.placeholder = "\u30E9\u30D9\u30EB\u3067\u7D5E\u308B\uFF08\u4F8B: review\uFF09";
  delivFilter.setAttribute("aria-label", "\u30E9\u30D9\u30EB\u3067\u7D5E\u308B");
  delivFilter.addEventListener("input", () => h.onDelivFilter(delivFilter.value));
  const delivCards = el3("div", "rv-cards");
  rvSide.append(rvSideHead, delivFilter, delivCards);
  const rvBar = el3("div", "rv-bar");
  const delivQuery = el3("input", "rv-q");
  delivQuery.type = "search";
  delivQuery.placeholder = "\u6210\u679C\u7269\u30FB\u30AB\u30FC\u30C9\u3092\u691C\u7D22\u2026";
  delivQuery.setAttribute("aria-label", "\u6210\u679C\u7269\u30FB\u30AB\u30FC\u30C9\u3092\u691C\u7D22");
  delivQuery.addEventListener("input", () => h.onDelivQuery(delivQuery.value));
  const delivSort = el3("button", "rv-seg del-sort");
  delivSort.type = "button";
  delivSort.addEventListener("click", () => h.onDelSort(rvSort === "old" ? "new" : "old"));
  const modeTable = el3("button", "rv-seg", "\u8A73\u7D30");
  modeTable.type = "button";
  modeTable.title = "\u8868\u3067\u8868\u793A";
  modeTable.addEventListener("click", () => h.onDelivMode("table"));
  const modeThumb = el3("button", "rv-seg", "\u30B5\u30E0\u30CD");
  modeThumb.type = "button";
  modeThumb.title = "\u30B5\u30E0\u30CD\u30A4\u30EB\u3067\u8868\u793A";
  modeThumb.addEventListener("click", () => h.onDelivMode("thumb"));
  const modeGroup = el3("div", "rv-mode");
  modeGroup.append(modeTable, modeThumb);
  const rvVerdictSeg = {
    all: el3("button", "rv-seg", "\u3059\u3079\u3066"),
    judged: el3("button", "rv-seg", "\u5224\u5B9A\u6E08"),
    unjudged: el3("button", "rv-seg", "\u672A\u5224\u5B9A")
  };
  for (const [v, b] of Object.entries(rvVerdictSeg)) {
    b.type = "button";
    b.title = v === "all" ? "\u5224\u5B9A\u306E\u6709\u7121\u3067\u7D5E\u3089\u306A\u3044" : (b.textContent ?? "") + "\u306E\u30AB\u30FC\u30C9\u3060\u3051";
    b.addEventListener("click", () => h.onDelivVerdict(v));
  }
  const rvVerdict = el3("div", "rv-mode");
  rvVerdict.append(...Object.values(rvVerdictSeg));
  const delivArchive = el3("button", "rv-seg del-archive", "\u30A2\u30FC\u30AB\u30A4\u30D6\u3060\u3051");
  delivArchive.type = "button";
  delivArchive.title = "\u30A2\u30FC\u30AB\u30A4\u30D6\u6E08\u307F\u3060\u3051\u3092\u8868\u793A\uFF08\u30AA\u30D5\u306F\u4E00\u89A7\u304B\u3089\u9664\u5916\uFF09";
  delivArchive.addEventListener("click", () => h.onToggleDelivArchive());
  const delivThumb = el3("input", "rv-tw");
  delivThumb.type = "range";
  delivThumb.min = "120";
  delivThumb.max = "1200";
  delivThumb.step = "10";
  delivThumb.value = "180";
  delivThumb.setAttribute("aria-label", "\u30B5\u30E0\u30CD\u30A4\u30EB\u306E\u5927\u304D\u3055");
  delivThumb.title = "\u30B5\u30E0\u30CD\u30A4\u30EB\u306E\u5927\u304D\u3055\uFF08120\u301C1200px\uFF09";
  const delivThumbVal = el3("span", "rv-tw-v", delivThumb.valueAsNumber + "px");
  const delivThumbWrap = el3("div", "rv-tw-wrap");
  delivThumbWrap.append(delivThumb, delivThumbVal);
  delivThumb.addEventListener("input", () => {
    delivThumbs.style.setProperty("--rv-tw", delivThumb.valueAsNumber + "px");
    delivThumbVal.textContent = delivThumb.valueAsNumber + "px";
    h.onDelivThumbSize(delivThumb.valueAsNumber);
  });
  rvBar.append(delivQuery, el3("div", "grow"), delivSort, rvVerdict, delivArchive, modeGroup, delivThumbWrap);
  const delivTable = el3("table", "rv-table");
  const rvThead = el3("thead");
  const rvHrow = el3("tr");
  const delivHeads = {};
  for (const { col, label } of RV_COLS) {
    const th = el3("th");
    th.setAttribute("aria-sort", "none");
    const btn = el3("button", "rv-thbtn");
    btn.type = "button";
    const arrow = el3("span", "rv-arrow");
    btn.append(label, arrow);
    btn.addEventListener("click", () => h.onDelCol(col));
    th.append(btn);
    rvHrow.append(th);
    delivHeads[col] = { th, arrow };
  }
  rvThead.append(rvHrow);
  const delivBody = el3("tbody");
  delivTable.append(rvThead, delivBody);
  const delivThumbs = el3("div", "rv-thumbs");
  delivThumbs.hidden = true;
  delivThumbs.style.setProperty("--rv-tw", delivThumb.valueAsNumber + "px");
  const rvMain = el3("section", "rv-main");
  rvMain.append(rvBar, delivTable, delivThumbs);
  review.append(rvMain, rvSide);
  deliv.append(review);
  document.addEventListener("pointerdown", (ev) => {
    const target = ev.target;
    if (qres.hidden || !target || searchWrap.contains(target)) return;
    h.onCloseSearch();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !qres.hidden) {
      ev.preventDefault();
      h.onCloseSearch();
    }
  });
  const toast = el3("div", "toast");
  const toastMsg = el3("span", "toast-msg");
  const toastUndo = el3("button", "toast-undo", "\u53D6\u308A\u6D88\u3059");
  toastUndo.hidden = true;
  toast.append(toastMsg, toastUndo);
  toast.hidden = true;
  const overview = el3("section", "ov");
  overview.hidden = true;
  const graph = el3("section", "graph");
  graph.hidden = true;
  const gantt = el3("section", "gantt");
  gantt.hidden = true;
  const side = el3("aside", "panel pane side");
  side.hidden = true;
  const sideHead = el3("div", "panel-h");
  const sideTabs = el3("div", "side-tabs");
  const sideTabNotif = el3("button", "side-tab on", "\u901A\u77E5");
  sideTabNotif.type = "button";
  sideTabNotif.addEventListener("click", () => h.onSideTab("notifications"));
  const sideTabEvents = el3("button", "side-tab", "\u30A4\u30D9\u30F3\u30C8");
  sideTabEvents.type = "button";
  sideTabEvents.addEventListener("click", () => h.onSideTab("events"));
  sideTabs.append(sideTabNotif, sideTabEvents);
  const sideClose = el3("button", "ic", "\xD7");
  sideClose.type = "button";
  sideClose.title = "\u9589\u3058\u308B";
  sideClose.addEventListener("click", () => h.onToggleSide());
  sideHead.append(sideTabs, sideClose);
  const sideNotif = el3("div", "panel-body");
  const sideEvents = el3("div", "panel-body");
  const evBody = el3("div", "rv-ev");
  sideEvents.append(evBody);
  side.append(sideHead, sideNotif, sideEvents);
  root2.append(
    top,
    errBar,
    loopBar,
    locksBar,
    empty,
    board,
    overview,
    graph,
    gantt,
    focus,
    side,
    deliv,
    toast,
    foot
  );
  return {
    root: root2,
    top,
    h,
    select,
    newName,
    status,
    spin,
    errBar,
    empty,
    board,
    selbar,
    focus,
    focusCount,
    focusList,
    focusEmpty,
    focusBtn,
    stale,
    toast,
    toastMsg,
    toastUndo,
    deliv,
    delivBtn,
    delivFilter,
    delivQuery,
    delivSort,
    delivVerdictSeg: rvVerdictSeg,
    delivArchiveBtn: delivArchive,
    delivMode: { table: modeTable, thumb: modeThumb },
    delivThumbs,
    delivThumb,
    delivThumbWrap,
    delivThumbVal,
    delivCount,
    delivCards,
    delivTable,
    delivBody,
    delivHeads,
    delivSig: "",
    q,
    qres,
    searchAllBtn,
    sideBtn,
    notifBadge,
    overviewBtn,
    graphBtn,
    ganttBtn,
    boardBtn,
    loopBar,
    loopStatus,
    loopText,
    loopNext,
    loopStart,
    loopStop,
    loopTick,
    overview,
    overviewSig: "",
    graph,
    graphSig: "",
    gantt,
    locks: locksBar,
    locksText,
    locksSig: "",
    side,
    sideNotif,
    sideEvents,
    sideTabNotif,
    sideTabEvents,
    evBody,
    evSig: "",
    paneSig: { notif: "" },
    cols: /* @__PURE__ */ new Map(),
    cards: /* @__PURE__ */ new Map(),
    focusRows: /* @__PURE__ */ new Map(),
    projectSig: "",
    focusSig: ""
  };
}
function makeColumn(id, h) {
  const section = el3("section", "col");
  section.dataset.col = id;
  const head = el3("div", "col-h");
  const name = el3("h2", "col-name");
  const count = el3("span", "col-count");
  const editBtn = el3("button", "ic", "\u2699");
  editBtn.type = "button";
  editBtn.title = "\u5217\u540D\u3068 WIP \u4E0A\u9650\u3092\u7DE8\u96C6";
  head.append(name, count, editBtn);
  const editEl = el3("form", "col-edit");
  editEl.hidden = true;
  const editName = el3("input", "ce-name");
  editName.placeholder = "\u5217\u540D";
  editName.setAttribute("aria-label", "column name");
  const editWip = el3("input", "ce-wip");
  editWip.type = "number";
  editWip.min = "0";
  editWip.step = "1";
  editWip.placeholder = "WIP\u4E0A\u9650\uFF08\u7A7A=\u7121\u5236\u9650\uFF09";
  editWip.setAttribute("aria-label", "wip limit");
  const editSave = el3("button", "primary", "\u4FDD\u5B58");
  editSave.type = "submit";
  const editCancel = el3("button", "ghost", "\xD7");
  editCancel.type = "button";
  const editNote = el3("div", "ce-err");
  editNote.hidden = true;
  editEl.append(editName, editWip, editSave, editCancel, editNote);
  editBtn.addEventListener("click", () => {
    editEl.hidden = !editEl.hidden;
    editNote.hidden = true;
    if (editEl.hidden) return;
    editName.value = name.textContent ?? "";
    editWip.value = section.dataset.wip ?? "";
    editName.focus();
  });
  editCancel.addEventListener("click", () => {
    editEl.hidden = true;
    editNote.hidden = true;
  });
  editEl.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const patch = { wipLimit: null };
    const nm = editName.value.trim();
    if (nm) patch.name = nm;
    const wip = editWip.value.trim();
    if (wip !== "") {
      const n = Number(wip);
      if (!Number.isFinite(n) || n < 0) {
        editNote.textContent = "WIP \u4E0A\u9650\u306F 0 \u4EE5\u4E0A\u306E\u6570\u5024\u3067\u5165\u529B\u3059\u308B\uFF08\u7A7A=\u7121\u5236\u9650\uFF09";
        editNote.hidden = false;
        return;
      }
      patch.wipLimit = Math.trunc(n);
    }
    void h.onEditColumn(id, patch).then((err) => {
      if (err) {
        editNote.textContent = err;
        editNote.hidden = false;
        return;
      }
      editNote.hidden = true;
      editEl.hidden = true;
    });
  });
  const list = el3("div", "cards");
  const more = el3("button", "col-more");
  more.type = "button";
  more.hidden = true;
  more.addEventListener("click", () => h.onToggleDone());
  const add = el3("form", "addrow");
  const input = el3("input");
  input.placeholder = "#proj !2 due:2026-12-01 \u30BF\u30B9\u30AF";
  input.setAttribute("aria-label", "add card");
  const btn = el3("button", void 0, "\u8FFD\u52A0");
  btn.type = "submit";
  add.append(input, btn);
  add.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const title = input.value.trim();
    if (!title) return;
    void h.onAddCard(id, title).then((ok) => {
      if (ok) input.value = "";
    });
  });
  const clearDrop = () => section.classList.remove("drop");
  section.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
    section.classList.add("drop");
  });
  section.addEventListener("dragleave", (ev) => {
    if (!section.contains(ev.relatedTarget)) clearDrop();
  });
  section.addEventListener("drop", (ev) => {
    ev.preventDefault();
    clearDrop();
    const key = ev.dataTransfer?.getData("text/plain");
    if (key) h.onMove(key, id);
  });
  section.append(head, editEl, list, more, add);
  return { el: section, name, count, list, more, editEl, editName, editWip, editNote };
}
function fillMoves(moves, card, s, key, h) {
  moves.textContent = "";
  for (const id of s.columnOrder) {
    const col = s.columns[id];
    if (!col || id === card.columnId) continue;
    const b = el3("button", "mv", `\u2192 ${col.name}`);
    b.type = "button";
    b.dataset.col = id;
    moves.append(b);
  }
  moves.hidden = moves.childElementCount === 0;
  moves.onclick = (ev) => {
    const b = ev.target.closest("button[data-col]");
    if (b) h.onMove(key, b.dataset.col);
  };
}
function makeCardNode(key, h) {
  const node = el3("div", "card");
  node.dataset.key = key;
  node.draggable = true;
  node.addEventListener("dragstart", (ev) => {
    node.classList.add("dragging");
    ev.dataTransfer?.setData("text/plain", key);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
  });
  node.addEventListener("dragend", () => node.classList.remove("dragging"));
  const head = el3("div", "card-h");
  const prio = el3("span", "prio");
  const cid = el3("span", "cid");
  const due = el3("span", "due");
  const open = el3("button", "ic", "\u2922");
  open.type = "button";
  open.title = "\u8A73\u7D30\u30FB\u4F9D\u5B58\u30FB\u5C65\u6B74";
  const edit = el3("button", "ic", "\u270E");
  edit.type = "button";
  edit.title = "\u30BF\u30A4\u30C8\u30EB\u3092\u7DE8\u96C6";
  const del = el3("button", "ic", "\xD7");
  del.type = "button";
  del.title = "\u524A\u9664";
  open.addEventListener("click", () => h.onOpen(node.dataset.key));
  edit.addEventListener("click", () => h.onEdit(node.dataset.key));
  del.addEventListener("click", () => h.onDelete(node.dataset.key));
  head.append(prio, cid, due, open, edit, del);
  const title = el3("div", "title");
  const meta = el3("div", "meta");
  const body = el3("div", "body");
  const deps = el3("div", "deps");
  const moves = el3("div", "moves");
  node.addEventListener("dblclick", (ev) => {
    if (ev.target.closest("button, input, select, textarea")) return;
    h.onOpen(node.dataset.key);
  });
  node.append(head, title, meta, body, deps, moves);
  return node;
}
function emptyText(s) {
  if (!s.projectId) {
    return s.error ? "\u30B5\u30FC\u30D0\u304B\u3089\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u4E00\u89A7\u3092\u53D6\u5F97\u3067\u304D\u307E\u305B\u3093\u3002\u4E0A\u90E8\u306E\u30A8\u30E9\u30FC\u3092\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044\u3002" : "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u304C\u3042\u308A\u307E\u305B\u3093\u3002\u53F3\u4E0A\u306E\u6B04\u3067\u4F5C\u6210\u3057\u3066\u304F\u3060\u3055\u3044\u3002";
  }
  if (s.error) return "\u30DC\u30FC\u30C9\u3092\u8868\u793A\u3067\u304D\u307E\u305B\u3093\u3002";
  return "\u30DC\u30FC\u30C9\u3092\u8AAD\u307F\u8FBC\u307F\u4E2D\u2026";
}
function cardSig(card) {
  return [
    card.title,
    card.body ?? "",
    card.priority,
    card.version,
    card.columnId,
    card.blockedReason ?? "",
    card.owner ?? "",
    card.due ?? "",
    card.closedAt ?? "",
    lastActorOf(card) ?? ""
  ].join("");
}
function depsSig(s, card) {
  return [
    ...openBlockers(s, card.id).map((c) => `b${c.id}`),
    ...blocksCards(s, card.id).map((c) => `o${c.id}`)
  ].join(",");
}
function updateCard(node, card, s, h) {
  const blockers = openBlockers(s, card.id);
  const blocked = isBlocked(s, card);
  const progress = acceptanceProgress(card.body);
  if (node.dataset.sig !== cardSig(card)) {
    node.dataset.sig = cardSig(card);
    const q = (c) => node.querySelector(c);
    q(".title").textContent = card.title;
    const body = q(".body");
    body.textContent = card.body ?? "";
    body.hidden = !card.body;
    const prio = q(".prio");
    prio.textContent = `p${card.priority}`;
    prio.hidden = card.priority === 0;
    prio.classList.toggle("hot", card.priority > 0);
    const cid = q(".cid");
    cid.textContent = `#${card.id}`;
    const due = q(".due");
    const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    due.textContent = card.due ? card.due : "";
    due.hidden = !card.due;
    due.classList.toggle("overdue", Boolean(card.due && card.due < today && !isClosed(card)));
    const meta = q(".meta");
    meta.textContent = "";
    if (card.owner) meta.append(el3("span", "chip owner", `@${card.owner}`));
    const actor = lastActorOf(card);
    if (actor) {
      const chip = el3("span", "chip actor", `\u21BB ${actor}`);
      chip.title = `\u6700\u7D42\u66F4\u65B0\u8005: ${actor}`;
      meta.append(chip);
    }
    if (progress.total > 0) {
      const chip = el3("span", "chip acc", `\u2611 ${progress.done}/${progress.total}`);
      chip.classList.toggle("acc-done", progress.done === progress.total);
      meta.append(chip);
    }
    if (card.blockedReason) meta.append(el3("span", "chip blocked-chip", `\u26D4 ${card.blockedReason}`));
    node.classList.toggle("blocked", blocked);
    node.classList.toggle("closed", isClosed(card) || isDoneColumn(s, card.columnId));
    const hints = [
      card.blockedReason ? `blocked: ${card.blockedReason}` : null,
      blockers.length ? `blocked by: ${blockers.map((c) => `#${c.id} ${c.title}`).join(" / ")}` : null,
      ...progress.total ? [`acceptance: ${progress.done}/${progress.total}`] : []
    ].filter(Boolean);
    if (hints.length) node.title = hints.join("\n");
    else node.removeAttribute("title");
  }
  if (node.dataset.depsig !== depsSig(s, card)) {
    node.dataset.depsig = depsSig(s, card);
    const deps = node.querySelector(".deps");
    deps.textContent = "";
    for (const b of blockers) {
      const chip = el3("span", "chip dep", `\u26D4 #${b.id}`);
      chip.title = b.title;
      deps.append(chip);
    }
    for (const o of blocksCards(s, card.id)) {
      const chip = el3("span", "chip dep-out", `\u2192 #${o.id}`);
      chip.title = o.title;
      deps.append(chip);
    }
    deps.hidden = deps.childElementCount === 0;
  }
  const colsig = `${s.projectId}|${s.columnOrder.join(",")}|${card.columnId}`;
  if (node.dataset.colsig !== colsig) {
    node.dataset.colsig = colsig;
    fillMoves(node.querySelector(".moves"), card, s, node.dataset.key, h);
  }
  const stalled = isStalled(s, card, s.staleDays);
  node.classList.toggle("stale", stalled);
  const metaEl = node.querySelector(".meta");
  let staleChip = metaEl?.querySelector(".chip.stale-chip");
  if (stalled) {
    if (!staleChip && metaEl) staleChip = metaEl.appendChild(el3("span", "chip warn stale-chip"));
    if (staleChip) staleChip.textContent = `${daysSinceMoved(card)}\u65E5\u505C\u6EDE`;
  } else if (staleChip) staleChip.remove();
  if (metaEl) metaEl.hidden = metaEl.childElementCount === 0;
  node.classList.toggle("pending", s.pending.has(node.dataset.key));
}
function bodyExcerpt(body) {
  const line = (body ?? "").trim().split("\n", 1)[0] ?? "";
  return line.length > 120 ? line.slice(0, 120) + "\u2026" : line;
}
function focusRow(key, h) {
  const row = el3("div", "focus-row");
  row.dataset.key = key;
  const head = el3("div", "fr-h");
  const prio = el3("span", "prio");
  const cid = el3("span", "cid");
  const open = el3("button", "ic", "\u2922");
  open.type = "button";
  open.title = "\u8A73\u7D30";
  open.addEventListener("click", () => h.onOpen(row.dataset.key));
  head.append(prio, cid, el3("div", "grow"), open);
  const title = el3("div", "title");
  const meta = el3("div", "meta");
  const body = el3("div", "body");
  const moves = el3("div", "moves");
  row.append(head, title, meta, body, moves);
  return row;
}
var rvPicked = null;
var rvRows = /* @__PURE__ */ new Map();
var rvSort = "new";
function delivShowsCard(s, card, q) {
  const linked = previewFor(card, s.deliverables);
  const newest = linked.reduce((a, d) => !a || d.id > a.id ? d : a, null);
  if (!archiveShown(newest ? isArchivedDeliverable(newest) : false, s.delivArchiveOnly)) return false;
  if (!q) return true;
  if (cardMatches(card, q)) return true;
  if (s.attachments.some((a) => (a.cardId === card.id || linked.some((d) => a.deliverableId === d.id)) && a.name.toLowerCase().includes(q))) return true;
  return linked.some((d) => delivMatches(d, card.title, q));
}
function cardTitleOf(s, d) {
  return d.cardId ? s.cards[cardKey(d.projectId, d.cardId)]?.title ?? null : null;
}
function noReviewCards(s, filter) {
  if (s.delivQuery.trim()) return "\u691C\u7D22\u8A9E\u306B\u5408\u3046\u6210\u679C\u7269\u304C\u7121\u3044" + (s.delivVerdict === "all" ? "" : "\uFF08\u5224\u5B9A\u30D5\u30A3\u30EB\u30BF: " + (s.delivVerdict === "judged" ? "\u5224\u5B9A\u6E08" : "\u672A\u5224\u5B9A") + "\uFF09");
  if (s.delivArchiveOnly) return "\u30A2\u30FC\u30AB\u30A4\u30D6\u6E08\u307F\u306E\u6210\u679C\u7269\u304C\u7121\u3044" + (s.delivVerdict === "all" ? "" : "\uFF08\u5224\u5B9A\u30D5\u30A3\u30EB\u30BF: " + (s.delivVerdict === "judged" ? "\u5224\u5B9A\u6E08" : "\u672A\u5224\u5B9A") + "\uFF09");
  if (s.delivVerdict !== "all") return "\u5224\u5B9A\u30D5\u30A3\u30EB\u30BF\uFF08" + (s.delivVerdict === "judged" ? "\u5224\u5B9A\u6E08" : "\u672A\u5224\u5B9A") + "\uFF09\u306B\u5408\u3046\u30AB\u30FC\u30C9\u304C\u7121\u3044";
  return filter ? "\u4E00\u81F4\u3059\u308B\u30AB\u30FC\u30C9\u304C\u7121\u3044" : "\u6210\u679C\u7269\u304B review: \u30E9\u30D9\u30EB\u306E\u30AB\u30FC\u30C9\u304C\u7121\u3044\u3002\u6210\u679C\u7269\u3092\u7D10\u4ED8\u3051\u308B\u304B review:<\u540D\u524D> \u3092\u4ED8\u3051\u308B\u3068\u4E26\u3076";
}
function labelValue(card, prefix) {
  const hit = (card.labels ?? []).find((l) => l.startsWith(prefix));
  const value = hit ? hit.slice(prefix.length) : "";
  return value || null;
}
function renderReview(view2, s) {
  const filter = s.delivFilter.trim().toLowerCase();
  const q = s.delivQuery.trim().toLowerCase();
  const cards = reviewCards(s).filter((c) => delivShowsCard(s, c, q));
  const key = cheapKeyOf(s, cards);
  if (view2.delivSig === key) {
    syncReview(view2, s, cards);
    return;
  }
  const ae = document.activeElement;
  if (ae instanceof HTMLInputElement && ae.classList.contains("rv-body") && view2.deliv.contains(ae) && ae.value !== (ae.dataset.saved ?? "")) return;
  view2.delivSig = key;
  if (document.activeElement !== view2.delivFilter) view2.delivFilter.value = s.delivFilter;
  if (document.activeElement !== view2.delivQuery) view2.delivQuery.value = s.delivQuery;
  rvSort = s.delSort;
  view2.delivSort.textContent = s.delSort === "old" ? "\u65E7\u2192\u65B0" : "\u65B0\u2192\u65E7";
  view2.delivSort.title = s.delSort === "old" ? "\u53E4\u3044\u9806\uFF08\u30AF\u30EA\u30C3\u30AF\u3067\u65B0\u3057\u3044\u9806\uFF09" : "\u65B0\u3057\u3044\u9806\uFF08\u30AF\u30EA\u30C3\u30AF\u3067\u53E4\u3044\u9806\uFF09";
  view2.delivSort.setAttribute("aria-pressed", String(s.delSort === "old"));
  for (const { col } of RV_COLS) {
    const head = view2.delivHeads[col];
    const on = s.delCol === col;
    const dir = s.delColDir === "desc" ? "descending" : "ascending";
    head.th.setAttribute("aria-sort", on ? dir : "none");
    head.arrow.textContent = on ? s.delColDir === "desc" ? "\u25BC" : "\u25B2" : "";
  }
  const thumbs = s.delivMode === "thumb";
  const markMode = (b, on) => {
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  };
  markMode(view2.delivMode.table, !thumbs);
  markMode(view2.delivMode.thumb, thumbs);
  for (const v of ["all", "judged", "unjudged"]) markMode(view2.delivVerdictSeg[v], s.delivVerdict === v);
  markMode(view2.delivArchiveBtn, s.delivArchiveOnly);
  view2.delivTable.hidden = thumbs;
  view2.delivThumbs.hidden = !thumbs;
  view2.delivThumbWrap.hidden = !thumbs;
  view2.delivThumbVal.textContent = view2.delivThumb.valueAsNumber + "px";
  renderReviewCards(view2, s, cards, filter);
  if (thumbs) renderReviewThumbs(view2, s, cards, filter);
  else renderReviewTable(view2, s, cards, filter);
}
function cheapKeyOf(s, cards) {
  const withQuery = s.delivQuery.trim() !== "";
  const withVerdict = s.delivVerdict !== "all" || withQuery;
  const archived = s.deliverables.filter((d) => isArchivedDeliverable(d)).map((d) => d.id).sort((a, b) => a - b);
  return JSON.stringify([
    s.projectId,
    s.delivFilter,
    s.delSort,
    s.delivVerdict,
    s.delivMode,
    s.delivQuery,
    s.delCol,
    s.delColDir,
    s.delivArchiveOnly,
    archived,
    cards.map((c) => [
      c.id,
      c.title,
      c.columnId,
      c.ref ?? "",
      (c.labels ?? []).filter((l) => !VERDICTS.some((v) => v.label === l)),
      withVerdict ? verdictOf(c) : "",
      withQuery ? s.attachments.filter((a) => a.cardId === c.id).map((a) => a.name).join("") : ""
    ]),
    s.deliverables.map((d) => [
      d.id,
      d.cardId ?? "",
      d.kind,
      d.ref,
      d.title,
      withVerdict ? String(d.meta?.verdict ?? "") : "",
      withQuery ? [
        typeof d.meta?.userComment === "string" ? d.meta.userComment : "",
        ...s.attachments.filter((a) => a.deliverableId === d.id || d.cardId != null && a.cardId === d.cardId).map((a) => a.name)
      ].join("") : ""
    ])
  ]);
}
function paintComment(host, value) {
  const input = host.querySelector(".rv-body");
  if (!input || input === document.activeElement || input.value === value) return;
  input.value = value;
  input.dataset.saved = value;
}
function syncReview(view2, s, cards) {
  paintCount(view2, s, cards, s.delivFilter.trim().toLowerCase());
  const byKey = new Map(cards.map((c) => [cardKey(c.projectId, c.id), c]));
  const byId = new Map(s.deliverables.map((d) => [String(d.id), d]));
  for (const host of view2.deliv.querySelectorAll("[data-key], [data-did]")) {
    const card = host.dataset.key ? byKey.get(host.dataset.key) : void 0;
    const d = card ? newestLinked(s, card) : byId.get(host.dataset.did ?? "");
    if (!card && !d) continue;
    const v = card ? verdictOf(card) : deliverableVerdictOf(d);
    const dot = host.querySelector(".rv-dot");
    if (dot) paintDot(dot, v);
    syncSegs(host.querySelector(".rv-verdict"), v);
    paintComment(host, card && !d ? card.body ?? "" : String(d?.meta?.userComment ?? ""));
    const ver = host.querySelector(".rv-v");
    if (ver && card) ver.textContent = "v" + card.version;
  }
  if (dvdEl?.open) {
    const d = byId.get(dvdEl.dataset.did ?? "");
    const card = d?.cardId ? Object.values(s.cards).find((c) => c.id === d.cardId) : void 0;
    if (d) {
      const v = card ? verdictOf(card) : deliverableVerdictOf(d);
      const row = dvdEl.querySelector(".dvd-vd");
      if (row) {
        row.textContent = VERDICTS.find((x) => x.label === v)?.text ?? "\u672A\u5224\u5B9A";
        row.className = "dvd-row dvd-vd" + (v ? " " + v : "");
      }
      paintComment(dvdEl, String(d.meta?.userComment ?? ""));
    }
  }
}
function paintCount(view2, s, cards, filter) {
  const tally = { pass: 0, retake: 0, final: 0, spin: 0, abort: 0 };
  for (const c of cards) {
    const v = verdictOf(c);
    if (v) tally[v] += 1;
  }
  const scope = s.delivVerdict === "all" ? filter ? "" : "review: \u30E9\u30D9\u30EB" : s.delivVerdict === "judged" ? "\u5224\u5B9A\u6E08" : "\u672A\u5224\u5B9A";
  view2.delivCount.textContent = (scope ? scope + " " : "") + cards.length + " \u4EF6" + (s.delivVerdict === "all" ? " \xB7 \u901A\u904E " + tally.pass + " / \u8981\u4FEE\u6B63 " + tally.retake + " / \u78BA\u5B9A " + tally.final + " / \u5225\u30AB\u30FC\u30C9 " + tally.spin + " / \u4E2D\u6B62 " + tally.abort : "");
}
function renderReviewCards(view2, s, cards, filter) {
  paintCount(view2, s, cards, filter);
  view2.delivCards.textContent = "";
  if (!cards.length) {
    view2.delivCards.append(el3("div", "rv-empty", noReviewCards(s, filter)));
    return;
  }
  for (const card of cards) {
    const key = cardKey(card.projectId, card.id);
    const verdict = verdictOf(card);
    const row = el3("button", "rv-card" + (rvPicked === key ? " picked" : ""));
    row.type = "button";
    row.dataset.key = key;
    const dot = el3("span", "rv-dot");
    paintDot(dot, verdict);
    row.append(
      dot,
      el3("span", "rv-card-t", card.title),
      el3("span", "cid", "#" + card.id)
    );
    row.title = "\u4E2D\u592E\u306E\u884C\u3078\u30B9\u30AF\u30ED\u30FC\u30EB";
    row.addEventListener("click", () => {
      rvPicked = key;
      for (const n of view2.delivCards.querySelectorAll(".rv-card")) n.classList.toggle("picked", n === row);
      for (const cell of rvRows.values()) cell.classList.toggle("picked", cell.dataset.key === key);
      rvRows.get(key)?.scrollIntoView({ block: "center" });
    });
    view2.delivCards.append(row);
  }
}
function cardSortRow(s, card) {
  const linked = previewFor(card, s.deliverables);
  trimArchived(s, linked);
  const rep = linked.reduce((a, d) => !a || d.id > a.id ? d : a, null);
  return {
    title: rep?.title ?? card.title,
    cardTitle: card.title,
    col: s.columns[card.columnId]?.name ?? card.columnId,
    colIndex: s.columnOrder.indexOf(card.columnId),
    verdict: verdictOf(card),
    comment: rep ? String(rep.meta?.userComment ?? "") : card.body ?? "",
    updatedAt: rep ? rep.updatedAt ?? "" : card.updatedAt ?? "",
    updatedId: rep?.id ?? card.id
  };
}
function orphanSortRow(g) {
  const d = g.newest;
  return {
    title: d.title,
    cardTitle: "",
    col: "",
    colIndex: -1,
    verdict: deliverableVerdictOf(d),
    comment: String(d.meta?.userComment ?? ""),
    updatedAt: d.updatedAt ?? "",
    updatedId: d.id
  };
}
function renderReviewTable(view2, s, cards, filter) {
  view2.delivBody.textContent = "";
  rvRows = /* @__PURE__ */ new Map();
  const groups = orphanGroups(s);
  if (!cards.length && !groups.length) {
    const tr = el3("tr");
    const td = el3("td", "rv-empty-cell", noReviewCards(s, filter));
    td.colSpan = 6;
    tr.append(td);
    view2.delivBody.append(tr);
    return;
  }
  const rows = [
    ...cards.map((card) => ({ ...cardSortRow(s, card), card })),
    ...groups.map((group) => ({ ...orphanSortRow(group), group }))
  ];
  for (const row of sortReviewRows(rows, s.delCol, s.delColDir)) {
    if (row.card) {
      const card = row.card;
      const key = cardKey(card.projectId, card.id);
      const tr = el3("tr", "rv-row" + (rvPicked === key ? " picked" : ""));
      tr.dataset.key = key;
      const cm = bodyInput(view2, card, key, newestLinked(s, card));
      tr.append(
        delivCell(s, card),
        whatCell(view2, s, card),
        stageCell(s, card),
        verdictCell(view2, card, key, cm),
        bodyCell(view2, card, key, cm),
        updatedCell(card)
      );
      rvRows.set(key, tr);
      view2.delivBody.append(tr);
    } else if (row.group) {
      view2.delivBody.append(orphanRow(view2, s, row.group));
    }
  }
}
function renderReviewThumbs(view2, s, cards, filter) {
  view2.delivThumbs.textContent = "";
  rvRows = /* @__PURE__ */ new Map();
  if (!cards.length) {
    view2.delivThumbs.append(el3("div", "rv-empty", noReviewCards(s, filter)));
  }
  for (const card of cards) {
    const key = cardKey(card.projectId, card.id);
    const cell = el3("div", "rv-tc" + (rvPicked === key ? " picked" : ""));
    cell.dataset.key = key;
    const linked = previewFor(card, s.deliverables);
    trimArchived(s, linked);
    if (linked.length) cell.append(thumbButton(linked[0], linked, 0));
    else cell.append(cardRefThumb(card) ?? el3("div", "rv-dim", "\u6210\u679C\u7269\u306A\u3057"));
    if (archivedLinked(linked)) {
      cell.classList.add("archived");
      cell.append(archivedChip());
    }
    const title = titleButton(view2, card.title, s, linked[0]);
    const name = refRow(linked[0]?.ref || card.ref || "");
    const meta = el3("div", "rv-tmeta");
    meta.append(el3("span", "chip cid", "#" + card.id));
    if (linked[0]) meta.append(el3("span", "chip cid dcid", "\u6210\u679C\u7269#" + linked[0].id));
    const run = labelValue(card, "run:");
    if (run) meta.append(el3("span", "chip run", run));
    meta.append(el3("span", "chip", labelValue(card, "stage:") ?? s.columns[card.columnId]?.name ?? card.columnId));
    const segs = el3("div", "rv-verdict");
    const cm = bodyInput(view2, card, key, linked[0]);
    segs.append(...verdictSegs(verdictOf(card), verdictGate(view2, cm, (v) => view2.h.onVerdict(key, v))));
    cell.append(title, ...name ? [name] : [], meta, segs, cm);
    rvRows.set(key, cell);
    view2.delivThumbs.append(cell);
  }
  for (const g of orphanGroups(s)) {
    const d = g.newest;
    const cell = el3("div", "rv-tc orphan" + (isArchivedDeliverable(d) ? " archived" : ""));
    cell.dataset.did = String(d.id);
    if (isArchivedDeliverable(d)) cell.append(archivedChip());
    const title = titleButton(view2, d.title, s, d);
    const name = refRow(d.ref);
    const segs = el3("div", "rv-verdict");
    const cm = delivCommentInput(view2, d);
    segs.append(...verdictSegs(deliverableVerdictOf(d), verdictGate(view2, cm, (v) => view2.h.onDeliverableVerdict(d.id, v))));
    const badge = versBadge(g);
    const meta = el3("div", "rv-tmeta");
    meta.append(el3("span", "chip cid dcid", "\u6210\u679C\u7269#" + d.id));
    cell.append(title, ...name ? [name] : [], thumbButton(d, g.all, g.all.length - 1), ...badge ? [badge] : [], meta, segs, attachSelect(view2, s, g.all), cm);
    view2.delivThumbs.append(cell);
  }
}
function orphanDeliverables(s) {
  const used = /* @__PURE__ */ new Set();
  for (const c of Object.values(s.cards)) for (const d of previewFor(c, s.deliverables)) used.add(d.id);
  const dir = s.delSort === "old" ? 1 : -1;
  const orphans = [];
  for (const d of [...s.deliverables].sort((a, b) => (a.id - b.id) * dir)) {
    if (used.has(d.id)) continue;
    orphans.push(d);
  }
  return orphans;
}
function groupKey(d) {
  const base = refName(d.ref) || d.title;
  const flat = base.replace(/\.[^.]+$/, "").replace(/[(（].*$/, "").toLowerCase().replace(/\s+/g, " ").trim();
  let key = flat;
  for (let prev = ""; prev !== key; ) {
    prev = key;
    key = key.replace(/(?:^|[_\-.\s])(?:version|ver|v|r)\d+$/, "").trim();
  }
  return key || flat || base;
}
function orphanGroups(s) {
  const byKey = /* @__PURE__ */ new Map();
  for (const d of orphanDeliverables(s)) {
    const k = groupKey(d);
    const hit = byKey.get(k);
    if (hit) hit.push(d);
    else byKey.set(k, [d]);
  }
  const dir = s.delSort === "old" ? 1 : -1;
  const groups = [];
  for (const all of byKey.values()) {
    all.sort((a, b) => a.id - b.id);
    groups.push({ newest: all[all.length - 1], all });
  }
  const q = s.delivQuery.trim().toLowerCase();
  return groups.filter((g) => verdictShown(deliverableVerdictOf(g.newest), s.delivVerdict)).filter((g) => archiveShown(isArchivedDeliverable(g.newest), s.delivArchiveOnly)).filter((g) => !q || g.all.some((d) => delivMatches(d, cardTitleOf(s, d), q) || s.attachments.some((a) => a.deliverableId === d.id && a.name.toLowerCase().includes(q)))).sort((a, b) => (a.newest.id - b.newest.id) * dir);
}
function versBadge(g) {
  return g.all.length > 1 ? el3("span", "chip rv-vers", "\u6700\u65B0 \xB7 \u5168" + g.all.length + "\u4EF6") : null;
}
function titleButton(view2, text, s, d) {
  if (!d) {
    const div = el3("div", "rv-title", text);
    div.title = text;
    return div;
  }
  const open = el3("button", "rv-title rv-topen", text);
  open.type = "button";
  open.title = text;
  open.addEventListener("click", () => showDeliverableDialog(view2, s, d));
  return open;
}
function orphanRow(view2, s, g) {
  const d = g.newest;
  const tr = el3("tr", "rv-row rv-orphan");
  tr.dataset.did = String(d.id);
  const deliv = el3("td", "rv-deliv");
  deliv.append(thumbButton(d, g.all, g.all.length - 1, true));
  const what = el3("td", "rv-what");
  what.append(titleButton(view2, d.title, s, d));
  if (isArchivedDeliverable(d)) what.append(archivedChip());
  const name = refRow(d.ref);
  if (name) what.append(name);
  what.append(el3("span", "chip cid", "#" + d.id));
  const badge = versBadge(g);
  if (badge) what.append(badge);
  what.append(archiveButton(view2, d), deleteButton(view2, d));
  const stage = el3("td", "rv-stage");
  stage.append(el3("span", "chip", "\u672A\u7D10\u4ED8\u3051"), attachSelect(view2, s, g.all));
  const verdict = el3("td", "rv-verdict");
  const cmInput = delivCommentInput(view2, d);
  verdict.append(...verdictSegs(deliverableVerdictOf(d), verdictGate(view2, cmInput, (v) => view2.h.onDeliverableVerdict(d.id, v))));
  const cm = el3("td");
  cm.append(cmInput);
  cm.classList.add("rv-cm");
  const upd = el3("td", "rv-upd");
  upd.append(el3("span", "cid", "#" + d.id));
  tr.append(deliv, what, stage, verdict, cm, upd);
  return tr;
}
function refName(ref) {
  return (ref ?? "").trim().split(/[\\/]/).filter(Boolean).pop() ?? "";
}
function refRow(ref) {
  const name = refName(ref);
  if (!name) return null;
  const row = el3("div", "rv-fname", name);
  row.title = name;
  return row;
}
function attachSelect(view2, s, targets) {
  const sel = el3("select", "rv-attach");
  sel.setAttribute("aria-label", "\u30AB\u30FC\u30C9\u306B\u7D10\u4ED8\u3051");
  const ph = el3("option", void 0, "\u30AB\u30FC\u30C9\u306B\u7D10\u4ED8\u3051\u2026");
  ph.value = "";
  sel.append(ph);
  for (const c of Object.values(s.cards).sort((a, b) => a.id - b.id)) {
    const o = el3("option", void 0, "#" + c.id + " " + c.title);
    o.value = String(c.id);
    sel.append(o);
  }
  sel.addEventListener("change", () => {
    const id = Number(sel.value);
    if (sel.value && Number.isFinite(id)) view2.h.onAttachDeliverable(targets.map((t) => t.id), id);
  });
  return sel;
}
function previewFor(card, deliverables) {
  const linked = deliverables.filter((d) => d.cardId === card.id).sort((a, b) => b.id - a.id);
  if (linked.length) return linked;
  const v = (labelValue(card, "run:") ?? card.title).toLowerCase();
  const hit = v ? deliverables.find((d) => d.ref.toLowerCase().includes(v) || d.title.toLowerCase().includes(v)) : void 0;
  return hit ? [hit] : [];
}
function trimArchived(s, list) {
  for (let i = list.length - 1; i >= 0; i--) {
    if (!archiveShown(isArchivedDeliverable(list[i]), s.delivArchiveOnly)) list.splice(i, 1);
  }
  return list;
}
function newestLinked(s, card) {
  const linked = previewFor(card, s.deliverables);
  trimArchived(s, linked);
  return linked[0];
}
function cardRefThumb(card) {
  const ref = (card.ref ?? "").trim();
  if (!ref) return null;
  const src = cardRefFileSrc(card.projectId, card.id);
  const open = el3("button", "rv-thumb");
  open.type = "button";
  open.title = card.title;
  const kind = kindOf(ref);
  const video = kind === "video";
  if (kind === "image") {
    const img = el3("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.src = src;
    img.alt = card.title;
    open.append(img);
  } else if (video) {
    open.append(videoThumb(src));
    open.title = card.title + "\uFF08\u30C0\u30D6\u30EB\u30AF\u30EA\u30C3\u30AF\u3067\u62E1\u5927\uFF09";
  } else if (kind === "html" || kind === "pdf") {
    embedThumb(open, src, kind === "html");
  } else {
    open.append(el3("span", "chip kind", "ref"));
  }
  const name = ref.split(/[\\/]/).pop() || ref;
  open.addEventListener(
    video ? "dblclick" : "click",
    () => theViewer().open([{ title: card.title, name, fileSrc: src, viewSrc: src }], 0)
  );
  return open;
}
var VLOAD_EVENTS = ["pointerenter", "focusin", "click"];
var POSTERS = /* @__PURE__ */ new Map();
var posterImg = (url) => {
  const img = el3("img", "rv-poster");
  img.src = url;
  img.alt = "";
  return img;
};
function frameLuma(vid) {
  try {
    const c = document.createElement("canvas");
    c.width = 32;
    c.height = 18;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(vid, 0, 0, c.width, c.height);
    return meanLuma(ctx.getImageData(0, 0, c.width, c.height).data);
  } catch {
    return null;
  }
}
function shootPoster(vid, src) {
  try {
    const w = Math.min(320, vid.videoWidth);
    if (!w) return;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = Math.round(vid.videoHeight * (w / vid.videoWidth));
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, c.width, c.height);
    const url = c.toDataURL("image/jpeg", 0.7);
    POSTERS.set(src, url);
    vid.replaceWith(posterImg(url));
  } catch {
  }
}
function playPoster(wrap, src) {
  const still = wrap.querySelector(".rv-poster");
  const url = POSTERS.get(src);
  if (!still || !url) return;
  const vid = el3("video");
  vid.src = src;
  vid.controls = true;
  vid.autoplay = true;
  vid.playsInline = true;
  vid.addEventListener("click", (e) => e.stopPropagation());
  still.replaceWith(vid);
  void vid.play().catch(() => {
  });
}
function videoThumb(src, inline = true) {
  const wrap = el3("span", "rv-vwrap");
  wrap.dataset.src = src;
  const cached = POSTERS.get(src);
  if (cached) {
    wrap.append(posterImg(cached));
  } else {
    const vid = el3("video");
    vid.playsInline = true;
    vid.preload = "none";
    vid.dataset.src = src;
    wrap.append(vid, el3("span", "rv-vplay"));
    const load = () => {
      const url = vid.dataset.src;
      if (!url) return;
      vid.src = url;
      if (inline) vid.controls = true;
      vid.preload = "auto";
      vid.load();
      wrap.querySelector(".rv-vplay")?.remove();
      for (const ev of VLOAD_EVENTS) wrap.removeEventListener(ev, load);
      if (inline) vid.addEventListener("click", (e) => e.stopPropagation());
      vid.addEventListener("loadeddata", () => {
        const times = posterCandidates(vid.duration);
        if (!times.length) {
          shootPoster(vid, url);
          return;
        }
        let i = 0;
        const tryNext = () => {
          if (i >= times.length) return;
          const t = times[i++];
          const last = i === times.length;
          vid.addEventListener("seeked", () => {
            const luma = frameLuma(vid);
            if (luma === null || luma > 14 || last) {
              shootPoster(vid, url);
              return;
            }
            tryNext();
          }, { once: true });
          vid.currentTime = t;
        };
        tryNext();
      }, { once: true });
    };
    for (const ev of VLOAD_EVENTS) wrap.addEventListener(ev, load);
  }
  if (inline) wrap.addEventListener("click", () => playPoster(wrap, src));
  return wrap;
}
function embedThumb(host, src, sandbox) {
  const fr = el3("iframe", "rv-emb");
  fr.dataset.src = src;
  fr.loading = "lazy";
  fr.tabIndex = -1;
  if (sandbox) fr.setAttribute("sandbox", "");
  const load = () => {
    const url = fr.dataset.src;
    if (!url) return;
    fr.src = url;
    for (const ev of VLOAD_EVENTS) host.removeEventListener(ev, load);
  };
  for (const ev of VLOAD_EVENTS) host.addEventListener(ev, load);
  host.append(fr);
}
function thumbButton(d, list, index, oneClick = false) {
  const open = el3("button", "rv-thumb");
  open.type = "button";
  open.title = d.title;
  const src = deliverableFileSrc(d.projectId, d.id);
  const kind = kindOf(d.ref);
  const video = kind === "video";
  if (oneClick && video) open.classList.add("rv-vq");
  if (kind === "image") {
    const img = el3("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.src = src;
    img.alt = d.title;
    open.append(img);
  } else if (video) {
    open.append(videoThumb(src, !oneClick));
    open.title = d.title + (oneClick ? "\uFF08\u30AF\u30EA\u30C3\u30AF\u3067\u62E1\u5927\uFF09" : "\uFF08\u30C0\u30D6\u30EB\u30AF\u30EA\u30C3\u30AF\u3067\u62E1\u5927\uFF09");
  } else if (kind === "markdown") {
    embedThumb(open, deliverableViewSrc(d.projectId, d.id), true);
  } else if (kind === "html") {
    embedThumb(open, src, true);
  } else if (kind === "pdf") {
    embedThumb(open, src, false);
  } else {
    open.append(el3("span", "chip kind", d.kind));
  }
  open.addEventListener(
    oneClick ? "click" : video ? "dblclick" : "click",
    () => theViewer().open(deliverableItems(list), index),
    oneClick
  );
  return open;
}
function delivCell(s, card) {
  const td = el3("td", "rv-deliv");
  const linked = previewFor(card, s.deliverables);
  trimArchived(s, linked);
  if (!linked.length) {
    td.append(cardRefThumb(card) ?? el3("span", "rv-dim", "\u6210\u679C\u7269\u306A\u3057"));
    return td;
  }
  for (const [i, d] of linked.entries()) td.append(thumbButton(d, linked, i, true));
  return td;
}
function whatCell(view2, s, card) {
  const td = el3("td", "rv-what");
  const linked = previewFor(card, s.deliverables);
  trimArchived(s, linked);
  td.append(titleButton(view2, card.title, s, linked[0]));
  if (archivedLinked(linked)) td.append(archivedChip());
  const run = labelValue(card, "run:");
  if (run) td.append(el3("span", "chip run", run));
  return td;
}
function stageCell(s, card) {
  const td = el3("td", "rv-stage");
  td.append(el3("span", "chip", labelValue(card, "stage:") ?? s.columns[card.columnId]?.name ?? card.columnId));
  return td;
}
function paintSeg(b, v, on) {
  b.classList.toggle("on", on);
  for (const l of VERDICTS) b.classList.toggle(l.label, on && l.label === v.label);
  b.setAttribute("aria-pressed", String(on));
  b.title = on ? "\u3082\u3046\u4E00\u5EA6\u62BC\u3059\u3068\u5224\u5B9A\u3092\u5916\u3059" : v.text + " \u306B\u3059\u308B";
}
function verdictSegs(active, pick2) {
  return VERDICTS.map((v) => {
    const b = el3("button", "rv-seg", v.text);
    b.type = "button";
    paintSeg(b, v, active === v.label);
    b.addEventListener("click", () => pick2(b.classList.contains("on") ? null : v.label));
    return b;
  });
}
function verdictGate(view2, input, pick2) {
  return (v) => {
    if (needsComment(v) && !input.value.trim()) {
      input.focus();
      input.classList.add("need-cm");
      showToast(view2, (VERDICTS.find((x) => x.label === v)?.text ?? "") + "\u306F\u30B3\u30E1\u30F3\u30C8\u3092\u66F8\u3044\u3066\u304B\u3089");
      return;
    }
    pick2(v);
  };
}
function archivedChip() {
  return el3("span", "rv-archchip", "\u30A2\u30FC\u30AB\u30A4\u30D6\u6E08\u307F");
}
function archivedLinked(list) {
  if (!list.length) return false;
  return isArchivedDeliverable(list.reduce((a, b) => b.id > a.id ? b : a));
}
function archiveButton(view2, d) {
  const on = isArchivedDeliverable(d);
  const b = el3("button", "rv-arch" + (on ? " on" : ""), on ? "\u623B\u3059" : "\u30A2\u30FC\u30AB\u30A4\u30D6");
  b.type = "button";
  b.title = on ? "\u30A2\u30FC\u30AB\u30A4\u30D6\u304B\u3089\u623B\u3059" : "\u4E00\u89A7\u304B\u3089\u30A2\u30FC\u30AB\u30A4\u30D6\u3059\u308B";
  b.addEventListener("click", (ev) => {
    ev.stopPropagation();
    view2.h.onDeliverableArchive(d.id, !on);
  });
  return b;
}
function deleteButton(view2, d, close) {
  const b = el3("button", "rv-arch rv-delr", "\u524A\u9664");
  b.type = "button";
  b.title = "\u6210\u679C\u7269\u3092\u524A\u9664\u3059\u308B";
  b.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!window.confirm(`\u6210\u679C\u7269 #${d.id} \u3092\u524A\u9664\u3059\u308B\uFF1F`)) return;
    close?.();
    view2.h.onDeleteDeliverable(d.projectId, d.id);
  });
  return b;
}
function syncSegs(host, active) {
  if (!host) return;
  const segs = host.querySelectorAll(".rv-seg");
  VERDICTS.forEach((v, i) => {
    const b = segs[i];
    if (b) paintSeg(b, v, active === v.label);
  });
}
function paintDot(dot, v) {
  for (const l of VERDICTS) dot.classList.remove(l.label);
  dot.classList.toggle("none", !v);
  if (v) dot.classList.add(v);
}
function verdictCell(view2, card, key, cm) {
  const td = el3("td", "rv-verdict");
  td.append(...verdictSegs(verdictOf(card), verdictGate(view2, cm, (v) => view2.h.onVerdict(key, v))));
  return td;
}
function commentInput(value, label, save) {
  const input = el3("input", "rv-body");
  input.value = value;
  input.placeholder = "\u30B3\u30E1\u30F3\u30C8\uFF08Enter \u304B\u6B04\u5916\u30AF\u30EA\u30C3\u30AF\u3067\u4FDD\u5B58\uFF09";
  input.setAttribute("aria-label", label);
  input.dataset.saved = value;
  const commit = () => {
    if (input.value === input.dataset.saved) return;
    input.dataset.saved = input.value;
    save(input.value);
  };
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      commit();
    }
  });
  input.addEventListener("blur", commit);
  input.addEventListener("input", () => input.classList.remove("need-cm"));
  return input;
}
function bodyInput(view2, card, key, d) {
  if (d) return delivCommentInput(view2, d);
  return commentInput(card.body ?? "", "#" + card.id + " \u306E\u30B3\u30E1\u30F3\u30C8", (text) => view2.h.onComment(key, text));
}
function delivCommentInput(view2, d) {
  return commentInput(
    String(d.meta?.userComment ?? ""),
    "\u6210\u679C\u7269#" + d.id + " \u306E\u30B3\u30E1\u30F3\u30C8",
    (text) => view2.h.onDeliverableComment(d.id, text)
  );
}
function bodyCell(view2, card, key, cm) {
  const td = el3("td", "rv-cm");
  td.append(cm);
  return td;
}
function updatedCell(card) {
  const td = el3("td", "rv-upd");
  td.append(el3("span", "cid", "#" + card.id), el3("span", "rv-v", "v" + card.version));
  return td;
}
function eventRow(e) {
  const pl = e.payload ?? {};
  const fields = pl.patches ?? pl.changed ?? [];
  const row = el3("div", "rv-ev-row");
  row.append(el3("span", "rv-ev-k", e.kind));
  if (e.entityId.includes("#")) {
    row.append(el3("span", "cid", "#" + e.entityId.slice(e.entityId.lastIndexOf("#") + 1)));
  }
  if (typeof pl.version === "number") row.append(el3("span", "rv-v", "v" + pl.version));
  if (fields.length) row.append(el3("span", "rv-ev-f", fields.join(" ")));
  if (e.actor) row.append(el3("span", "rv-ev-a", e.actor));
  row.append(el3("span", "rv-ev-at", atText(e.at)));
  return row;
}
function renderEvents(view2, s) {
  if (s.pane !== "events") return;
  const events2 = s.timeline.filter((e) => e.kind !== "loop.tick").sort((a, b) => a.at === b.at ? (b.seq ?? 0) - (a.seq ?? 0) : a.at < b.at ? 1 : -1).slice(0, 100);
  const sig = "#" + events2.map((e) => [e.seq ?? 0, e.kind, e.at].join(":")).join("|");
  if (view2.evSig === sig) return;
  view2.evSig = sig;
  view2.evBody.textContent = "";
  if (!events2.length) {
    view2.evBody.append(el3("div", "rv-empty", "\u30A4\u30D9\u30F3\u30C8\u306A\u3057"));
    return;
  }
  for (const e of events2) view2.evBody.append(eventRow(e));
}
function versionsOf(s, d) {
  const same = d.cardId != null ? s.deliverables.filter((o) => o.cardId === d.cardId) : s.deliverables.filter((o) => groupKey(o) === groupKey(d));
  return same.sort((a, b) => b.id - a.id);
}
function deliverableEventsOf(s, id) {
  return s.timeline.filter((e) => e.entityType === "deliverable" && e.entityId.slice(e.entityId.lastIndexOf("#") + 1) === String(id)).sort((a, b) => a.at === b.at ? (a.seq ?? 0) - (b.seq ?? 0) : a.at < b.at ? -1 : 1);
}
function dvdSection(label, ...nodes) {
  const sec = el3("div", "dvd-sec");
  sec.append(el3("div", "dvd-lab", label));
  for (const n of nodes) if (n) sec.append(n);
  return sec;
}
function deliverableDialog() {
  const dl = el3("dialog", "dvd");
  dl.append(el3("div", "dvd-body"));
  dl.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    dl.close();
  });
  dl.addEventListener("click", (ev) => {
    if (ev.target === dl) dl.close();
  });
  dl.addEventListener("close", () => stopMedia(dl));
  document.body.append(dl);
  return dl;
}
var dvdEl = null;
var deliverableDlg = () => dvdEl ??= deliverableDialog();
var DVD_CTRL_BAND = 48;
function dvdPreview(d) {
  const pv = el3("div", "dvd-prev");
  pv.title = "\u62BC\u3059\u3068\u30D3\u30E5\u30FC\u30A2\u3067\u62E1\u5927";
  if (kindOf(d.ref) === "other") {
    pv.classList.add("no");
    pv.append(el3("span", void 0, "\u30D7\u30EC\u30D3\u30E5\u30FC\u306A\u3057\uFF08\u62BC\u3059\u3068\u30D3\u30E5\u30FC\u30A2\u3067\u958B\u304F\uFF09"));
  } else {
    pv.append(mediaBox(deliverableItems([d])[0], false));
  }
  const open = () => theViewer().open(deliverableItems([d]), 0);
  pv.tabIndex = 0;
  pv.setAttribute("role", "button");
  pv.setAttribute("aria-label", "\u30D3\u30E5\u30FC\u30A2\u3067\u62E1\u5927");
  pv.addEventListener("click", (ev) => {
    if (ev.target instanceof HTMLVideoElement && ev.clientY > ev.target.getBoundingClientRect().bottom - DVD_CTRL_BAND) return;
    open();
  });
  pv.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      open();
    }
  });
  return pv;
}
function showDeliverableDialog(view2, s, d) {
  const dl = deliverableDlg();
  dl.dataset.did = String(d.id);
  const box = dl.querySelector(".dvd-body");
  stopMedia(box);
  box.textContent = "";
  const close = el3("button", "dvd-x", "\xD7");
  close.type = "button";
  close.setAttribute("aria-label", "\u9589\u3058\u308B");
  close.addEventListener("click", () => dl.close());
  const head = el3("div", "dvd-h");
  head.append(el3("h2", "dvd-t", d.title), close);
  box.append(head);
  const chips = el3("div", "dvd-chips");
  chips.append(el3("span", "chip kind", d.kind), el3("span", "chip cid dcid", "\u6210\u679C\u7269#" + d.id));
  if (isArchivedDeliverable(d)) chips.append(archivedChip());
  box.append(dvdSection(
    "\u30D5\u30A1\u30A4\u30EB",
    refRow(d.ref) ?? el3("div", "dvd-file", d.ref),
    chips,
    el3("div", "dvd-at", "\u8FFD\u52A0 " + atText(d.createdAt))
  ));
  box.append(dvdPreview(d));
  const card = d.cardId ? Object.values(s.cards).find((c) => c.id === d.cardId) ?? null : null;
  box.append(dvdSection(
    "\u7D10\u4ED8\u3051\u5148",
    el3("div", "dvd-row", card ? "#" + card.id + " " + card.title : "\u672A\u7D10\u4ED8\u3051")
  ));
  const vers = versionsOf(s, d);
  const vbox = el3("div", "dvd-vers");
  vers.forEach((o, i) => {
    const row = el3("button", "dvd-row dvd-ver" + (o.id === d.id ? " on" : ""), "#" + o.id + " " + (refName(o.ref) || o.title));
    row.type = "button";
    row.title = atText(o.createdAt);
    row.append(el3("span", "dvd-at", atText(o.createdAt)));
    if (i === 0) row.append(el3("span", "chip rv-vers", "\u6700\u65B0"));
    const agent = String(o.meta?.comment ?? "").trim();
    if (agent) row.append(el3("span", "dvd-vcm dvd-acm", "\u30A8\u30FC\u30B8\u30A7\u30F3\u30C8: " + agent));
    const user = String(o.meta?.userComment ?? "").trim();
    if (user) row.append(el3("span", "dvd-vcm dvd-ucm", "\u30E6\u30FC\u30B6\u30FC: " + user));
    row.addEventListener("click", () => {
      if (o.id !== d.id) showDeliverableDialog(view2, s, o);
    });
    vbox.append(row);
  });
  box.append(dvdSection("\u7248 \xB7 \u5168" + vers.length + "\u4EF6", vbox));
  const evs = deliverableEventsOf(s, d.id);
  const evbox = el3("div", "rv-ev dvd-ev");
  if (evs.length) for (const e of evs) evbox.append(eventRow(e));
  else evbox.append(el3("div", "rv-empty", "\u5C65\u6B74\u306A\u3057"));
  box.append(dvdSection("\u5C65\u6B74", evbox));
  const vd = card ? verdictOf(card) : deliverableVerdictOf(d);
  box.append(dvdSection(
    "\u5224\u5B9A",
    el3("div", "dvd-row dvd-vd" + (vd ? " " + vd : ""), VERDICTS.find((v) => v.label === vd)?.text ?? "\u672A\u5224\u5B9A")
  ));
  const archive = archiveButton(view2, d);
  archive.addEventListener("click", () => dl.close());
  const acts = el3("div", "dvd-acts");
  acts.append(archive, deleteButton(view2, d, () => dl.close()));
  box.append(dvdSection("\u30A2\u30FC\u30AB\u30A4\u30D6", acts));
  box.append(dvdSection("\u30B3\u30E1\u30F3\u30C8", delivCommentInput(view2, d)));
  if (!dl.open) dl.showModal();
  box.scrollTop = 0;
}
function renderFocus(view2, s) {
  view2.focus.hidden = !s.focus || !s.projectId;
  if (!view2.focus.hidden) {
    const ready = readyCards(s);
    const sig = [s.projectId, ...ready.map((c) => `${c.id}:${c.version}:${c.title}:${c.priority}:${c.owner ?? ""}:${c.due ?? ""}`)].join("|");
    view2.focusCount.textContent = String(ready.length);
    if (view2.focusSig !== sig) {
      view2.focusSig = sig;
      const els = [];
      for (const card of ready) {
        const key = cardKey(card.projectId, card.id);
        let row = view2.focusRows.get(key);
        if (!row) {
          row = focusRow(key, view2.h);
          view2.focusRows.set(key, row);
        }
        const prioEl = row.querySelector(".prio");
        prioEl.textContent = "p" + card.priority;
        prioEl.hidden = card.priority === 0;
        row.querySelector(".cid").textContent = `#${card.id}`;
        row.querySelector(".title").textContent = card.title;
        const meta = row.querySelector(".meta");
        meta.textContent = "";
        meta.append(el3("span", "chip", s.columns[card.columnId]?.name ?? card.columnId));
        for (const label of card.labels ?? []) meta.append(el3("span", "chip", label));
        if (card.owner) meta.append(el3("span", "chip owner", `@${card.owner}`));
        if (card.due) meta.append(el3("span", "chip", `due ${card.due}`));
        const progress = acceptanceProgress(card.body);
        if (progress.total) meta.append(el3("span", "chip acc", `\u2611 ${progress.done}/${progress.total}`));
        const bodyEl = row.querySelector(".body");
        bodyEl.textContent = bodyExcerpt(card.body);
        bodyEl.hidden = bodyEl.textContent === "";
        fillMoves(row.querySelector(".moves"), card, s, key, view2.h);
        row.classList.toggle("pending", s.pending.has(key));
        els.push(row);
      }
      keyedDiff(view2.focusList, els);
    }
    view2.focusEmpty.hidden = ready.length > 0;
  }
  const staleRows = [];
  const live = new Set(s.focus && s.projectId ? readyCards(s).map((c) => cardKey(c.projectId, c.id)) : []);
  for (const key of view2.focusRows.keys()) if (!live.has(key)) staleRows.push(key);
  for (const key of staleRows) {
    view2.focusRows.get(key)?.remove();
    view2.focusRows.delete(key);
  }
}
var theViewer = sharedViewer;
function renderSearch(view2, s) {
  const hits = s.hits;
  view2.qres.hidden = hits === null;
  if (hits === null) return;
  const sig = `${s.searchAll}|${hits.map((h) => `${h.projectId}:${h.type}:${h.id}:${h.title}`).join("")}`;
  if (view2.qres.dataset.sig === sig) return;
  view2.qres.dataset.sig = sig;
  view2.qres.textContent = "";
  if (!hits.length) {
    view2.qres.append(el3("div", "p-empty", "\u8A72\u5F53\u306A\u3057"));
    return;
  }
  for (const hit of hits) {
    const row = el3(hit.type === "card" ? "button" : "div", "q-hit");
    row.setAttribute("role", "option");
    if (row instanceof HTMLButtonElement) {
      row.type = "button";
      row.addEventListener("click", () => view2.h.onOpenHit(hit));
    }
    const top = el3("div", "q-h");
    top.append(el3("span", "q-type", hit.type === "card" ? "\u30AB\u30FC\u30C9" : "\u6210\u679C\u7269"), el3("span", "cid", `#${hit.id}`));
    if (s.searchAll) {
      const name = s.projects.find((x) => x.slug === hit.projectId)?.name ?? hit.projectId;
      const onBoard = hit.projectId === s.projectId;
      top.append(el3("span", onBoard ? "chip" : "chip other-board", name));
    }
    if (hit.columnId && hit.projectId === s.projectId) {
      top.append(el3("span", "chip", s.columns[hit.columnId]?.name ?? hit.columnId));
    }
    const title = el3("div", "q-title", hit.title);
    row.append(top, title);
    if (hit.snippet && hit.snippet !== hit.title) row.append(el3("div", "q-snip", hit.snippet));
    view2.qres.append(row);
  }
  view2.qres.append(el3("div", "q-hint", "\u2191\u2193 \u79FB\u52D5 \xB7 Enter \u958B\u304F \xB7 Esc \u9589\u3058\u308B"));
}
var LEVEL_LABEL = { danger: "\u5371\u967A", warn: "\u8B66\u544A", info: "\u60C5\u5831" };
var LEVELS = ["danger", "warn", "info"];
function renderNotifBadges(view2, s) {
  const counts = { danger: 0, warn: 0, info: 0 };
  for (const n of s.notifications) counts[n.level] += 1;
  const total = s.notifications.length;
  const worst = LEVELS.find((level) => counts[level] > 0);
  view2.notifBadge.className = `nb${worst ? ` ${worst}` : ""}`;
  view2.notifBadge.textContent = total ? String(total) : "";
  view2.notifBadge.hidden = total === 0;
  const label = `\u901A\u77E5 ${total} \u4EF6\uFF08\u5371\u967A ${counts.danger} / \u8B66\u544A ${counts.warn} / \u60C5\u5831 ${counts.info}\uFF09`;
  view2.sideBtn.title = total ? label : "\u901A\u77E5\u306F\u306A\u3044";
  view2.sideBtn.setAttribute("aria-label", label);
}
function loopBarText(loop, now = Date.now()) {
  const bits = [`tick ${loop.ticks}`];
  if (loop.nextTickAt) {
    const left = Math.ceil((Date.parse(loop.nextTickAt) - now) / 1e3);
    bits.push(left > 0 ? `\u6B21 ${left}s` : "\u307E\u3082\u306A\u304F");
  }
  if (loop.haltReason) bits.push(`\u7406\u7531: ${loop.haltReason}`);
  return bits.join(" \xB7 ");
}
function renderLoop(view2, s) {
  const loop = s.loop;
  view2.loopBar.hidden = !s.projectId || !loop;
  if (!s.projectId || !loop) return;
  view2.loopStatus.textContent = loop.status === "running" ? "\u7A3C\u50CD\u4E2D" : loop.status === "halted" ? "\u505C\u6B62" : "\u5F85\u6A5F";
  view2.loopStatus.className = `loop-st ${loop.status}`;
  view2.loopText.dataset.nextTickAt = loop.nextTickAt ?? "";
  view2.loopText.textContent = loopBarText(loop);
  view2.loopText.title = loop.haltReason ?? "";
  view2.loopNext.hidden = loop.nextCardId === null;
  if (loop.nextCardId !== null) {
    view2.loopNext.dataset.id = String(loop.nextCardId);
    view2.loopNext.textContent = `\u6B21: #${loop.nextCardId}`;
  }
  view2.loopStart.disabled = loop.status === "running";
  view2.loopStop.disabled = loop.status !== "running";
  view2.loopTick.disabled = loop.status !== "running";
}
function renderNotifications(view2, s) {
  if (view2.sideNotif.hidden) {
    view2.paneSig.notif = "";
    return;
  }
  const sig = [
    s.projectId,
    ...s.notifications.map((n) => `${n.level}:${n.kind}:${n.cardId ?? ""}:${n.title}:${n.detail}`)
  ].join("");
  if (view2.paneSig.notif === sig) return;
  view2.paneSig.notif = sig;
  const body = view2.sideNotif;
  body.textContent = "";
  if (!s.notifications.length) {
    body.append(el3("div", "p-empty", "\u901A\u77E5\u306F\u306A\u3044"));
    return;
  }
  for (const level of LEVELS) {
    const group = s.notifications.filter((n) => n.level === level);
    if (!group.length) continue;
    const sec = el3("section", "p-sec");
    sec.append(el3("h3", `p-h lv-${level}`, `${LEVEL_LABEL[level]} (${group.length})`));
    const list = el3("div", "p-list");
    for (const n of group) {
      const row = el3("div", "p-row");
      const main = el3("div", "p-main");
      const title = el3("div", "p-title", n.title);
      title.title = n.title;
      main.append(title);
      const sub = el3("div", "p-sub");
      sub.append(el3("span", "chip kind", n.kind));
      if (n.cardId != null) sub.append(el3("span", "cid", `#${n.cardId}`));
      if (n.detail) sub.append(el3("span", "p-note", n.detail));
      main.append(sub);
      row.append(main);
      if (n.cardId != null) {
        row.classList.add("clickable");
        row.addEventListener("click", () => view2.h.onOpenCard(n.cardId));
      }
      list.append(row);
    }
    sec.append(list);
    body.append(sec);
  }
}
function renderOverview(view2, s) {
  view2.overview.hidden = !s.overview;
  if (!s.overview) {
    view2.overviewSig = "";
    return;
  }
  const sig = s.overviewRows.map((r) => `${r.projectId}:${r.loop}:${r.counts.total}:${r.counts.blocked}:${r.counts.wipOver}:${r.columns.map((c) => `${c.id}=${c.count}/${c.wipLimit ?? "-"}${c.wipOver ? "!" : ""}`).join(",")}:${(r.doingCards ?? []).map((c) => `${c.id}:${c.movedAt}:${c.createdAt}:${c.title}`).join(",")}`).join("|");
  if (view2.overviewSig === sig) return;
  view2.overviewSig = sig;
  view2.overview.textContent = "";
  const head = el3("div", "ov-h");
  head.append(el3("h2", void 0, "\u7DCF\u5408\u7BA1\u7406"), el3("span", "ov-n", `${s.overviewRows.length} \u30D7\u30ED\u30B8\u30A7\u30AF\u30C8`));
  view2.overview.append(head);
  if (!s.overviewRows.length) {
    view2.overview.append(el3("div", "empty", "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u304C\u7121\u3044"));
    return;
  }
  const rows = el3("div", "ov-rows");
  for (const row of s.overviewRows) {
    const slug = s.projects.find((p2) => p2.projectId === row.projectId)?.slug ?? row.projectId;
    const b = el3("button", "ov-row");
    b.type = "button";
    b.title = `${row.name} \u306E\u30DC\u30FC\u30C9\u3092\u958B\u304F`;
    const lead = el3("div", "ov-lead");
    lead.append(el3("div", "ov-name", row.name));
    const now = Date.now();
    const stale = (row.doingCards ?? []).map((c) => ({ c, days: staleDays(c, now) })).filter((x) => x.days >= 2);
    if (stale.length) {
      const box = el3("div", "ov-stales");
      for (const { c, days } of stale) {
        const chip = el3("span", "chip warn ov-stale", `\u505C\u6EDE ${days}d`);
        chip.title = `#${c.id} ${c.title} \u304C${days}\u65E5\u52D5\u3044\u3066\u3044\u306A\u3044`;
        box.append(chip);
      }
      lead.append(box);
    }
    b.append(lead);
    if (row.loop !== "idle") {
      const live = el3("span", "ov-loop", row.loop === "running" ? "\u81EA\u8D70\u4E2D" : "\u505C\u6B62");
      live.classList.add(row.loop === "running" ? "on" : "halt");
      b.append(live);
    }
    const cols = el3("div", "ov-cols");
    for (const c of row.columns) {
      const chip = el3("span", "ov-col");
      chip.append(el3("span", "ov-col-n", c.name));
      chip.append(el3("span", "ov-col-c", String(c.count)));
      chip.title = c.wipLimit !== null ? `\u30BB\u30C3\u30B7\u30E7\u30F3\u3054\u3068\u306B\u6700\u5927 ${c.wipLimit} \u4EF6` : "";
      if (c.wipOver) chip.classList.add("over");
      if (c.kind === "done") chip.classList.add("done");
      cols.append(chip);
    }
    b.append(cols);
    const counts = el3("div", "ov-counts");
    const stats = [
      { label: "\u5168\u4F53", value: row.counts.total, hot: false },
      { label: "\u672A\u5B8C\u4E86", value: row.counts.open, hot: false },
      { label: "\u7740\u624B\u53EF", value: row.counts.ready, hot: false },
      { label: "\u30D6\u30ED\u30C3\u30AF", value: row.counts.blocked, hot: row.counts.blocked > 0 },
      { label: "\u671F\u9650\u5207\u308C", value: row.counts.overdue, hot: row.counts.overdue > 0 },
      { label: "WIP\u8D85", value: row.counts.wipOver, hot: row.counts.wipOver > 0 }
    ];
    for (const st of stats) {
      const cell = el3("span", "ov-c");
      cell.append(el3("span", "ov-c-n", st.label), el3("span", "ov-c-v", String(st.value)));
      if (st.hot) cell.classList.add("hot");
      counts.append(cell);
    }
    b.append(counts);
    b.addEventListener("click", () => view2.h.onProject(slug));
    rows.append(b);
  }
  view2.overview.append(rows);
}
var SVG_NS = "http://www.w3.org/2000/svg";
function svgEl(tag, cls) {
  const node = document.createElementNS(SVG_NS, tag);
  if (cls) node.setAttribute("class", cls);
  return node;
}
function wrapNodeTitle(title) {
  if (title.length <= 13) return [title];
  const rest = title.slice(13);
  return [title.slice(0, 13), rest.length > 12 ? rest.slice(0, 12) + "\u2026" : rest];
}
function renderGraph(view2, s) {
  const on = s.graph && !s.overview && Boolean(s.projectId);
  view2.graph.hidden = !on;
  if (!on) {
    view2.graphSig = "";
    return;
  }
  const layout = s.graphLayout;
  const sig = layout ? `${s.projectId}|${layout.layers}|${layout.nodes.map((n) => `${n.id}:${n.layer}:${n.closed}:${n.blocked}`).join(",")}|${layout.edges.map((e) => `${e.from}>${e.to}`).join(",")}` : `none:${s.projectId}`;
  if (view2.graphSig === sig) return;
  view2.graphSig = sig;
  view2.graph.textContent = "";
  const head = el3("div", "ov-h");
  head.append(el3("h2", void 0, "\u4F9D\u5B58\u30DE\u30C3\u30D7"), el3("span", "ov-n", layout ? `${layout.nodes.length} \u30CE\u30FC\u30C9 / ${layout.edges.length} \u4F9D\u5B58` : ""));
  view2.graph.append(head);
  if (!layout) {
    view2.graph.append(el3("div", "empty", "\u8AAD\u307F\u8FBC\u307F\u4E2D\u2026"));
    return;
  }
  if (!layout.nodes.length) {
    view2.graph.append(el3("div", "empty", "\u30AB\u30FC\u30C9\u304C\u7121\u3044"));
    return;
  }
  const NW = 190, NH = 34, GX = 70, GY = 46, PAD = 18;
  const byLayer = /* @__PURE__ */ new Map();
  for (const n of layout.nodes) {
    const list = byLayer.get(n.layer) ?? [];
    list.push(n);
    byLayer.set(n.layer, list);
  }
  const layers = Math.max(1, layout.layers, ...[...byLayer.keys()].map((k) => k + 1));
  const deepest = Math.max(...[...byLayer.values()].map((v) => v.length));
  const pos = /* @__PURE__ */ new Map();
  for (const [layer, list] of byLayer) {
    list.sort((a, b) => a.id - b.id);
    list.forEach((n, i) => pos.set(n.id, { x: PAD + layer * (NW + GX), y: PAD + i * (NH + GY) }));
  }
  const width = PAD * 2 + layers * NW + (layers - 1) * GX;
  const height = PAD * 2 + deepest * NH + Math.max(0, deepest - 1) * GY;
  const svg = svgEl("svg", "gsvg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "\u4F9D\u5B58\u30DE\u30C3\u30D7\u3002\u30CE\u30FC\u30C9\u3092\u62BC\u3059\u3068\u30AB\u30FC\u30C9\u304C\u958B\u304F");
  const defs = svgEl("defs");
  const marker = svgEl("marker");
  marker.setAttribute("id", "garrow");
  marker.setAttribute("viewBox", "0 0 10 10");
  marker.setAttribute("refX", "9");
  marker.setAttribute("refY", "5");
  marker.setAttribute("markerWidth", "7");
  marker.setAttribute("markerHeight", "7");
  marker.setAttribute("orient", "auto");
  const tip = svgEl("path");
  tip.setAttribute("d", "M 0 0 L 10 5 L 0 10 z");
  tip.setAttribute("class", "garrow");
  marker.append(tip);
  defs.append(marker);
  svg.append(defs);
  for (const e of layout.edges) {
    const from = pos.get(e.from);
    const to = pos.get(e.to);
    if (!from || !to) continue;
    const x1 = from.x + NW, y1 = from.y + NH / 2;
    const x2 = to.x, y2 = to.y + NH / 2;
    const path = svgEl("path", "gedge");
    const bend = Math.max(24, (x2 - x1) / 2);
    path.setAttribute("d", `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`);
    path.setAttribute("marker-end", "url(#garrow)");
    const title = svgEl("title");
    title.textContent = `#${e.from} \u2192 #${e.to}`;
    path.append(title);
    svg.append(path);
  }
  for (const n of layout.nodes) {
    const p2 = pos.get(n.id);
    if (!p2) continue;
    const g = svgEl("g", "gnode");
    if (n.closed) g.classList.add("closed");
    if (n.blocked) g.classList.add("blocked");
    g.setAttribute("tabindex", "0");
    g.setAttribute("role", "button");
    const rect = svgEl("rect");
    rect.setAttribute("x", String(p2.x));
    rect.setAttribute("y", String(p2.y));
    rect.setAttribute("width", String(NW));
    rect.setAttribute("height", String(NH));
    rect.setAttribute("rx", "8");
    const idText = svgEl("text");
    idText.setAttribute("x", String(p2.x + 10));
    idText.setAttribute("y", String(p2.y + NH / 2 + 4));
    idText.setAttribute("class", "gid");
    idText.textContent = `#${n.id}`;
    const lines = wrapNodeTitle(n.title);
    const titleEls = [];
    for (const [i, line] of lines.entries()) {
      const t = svgEl("text");
      t.setAttribute("x", String(p2.x + 48));
      t.setAttribute("y", String(p2.y + NH / 2 + (lines.length > 1 ? i === 0 ? -1 : 11 : 4)));
      t.setAttribute("class", "gtitle");
      t.textContent = line;
      titleEls.push(t);
    }
    const tip2 = svgEl("title");
    tip2.textContent = `#${n.id} ${n.title}`;
    g.append(rect, idText, ...titleEls, tip2);
    g.addEventListener("click", () => view2.h.onOpenCard(n.id));
    g.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        view2.h.onOpenCard(n.id);
      }
    });
    svg.append(g);
  }
  const scroll = el3("div", "gscroll");
  scroll.append(svg);
  view2.graph.append(scroll);
  view2.graph.append(el3("div", "ov-n", "\u77E2\u5370\u306E\u5148\uFF1D\u30D6\u30ED\u30C3\u30AF\u3055\u308C\u308B\u30AB\u30FC\u30C9\uFF08\u624B\u524D\u304C\u7D42\u308F\u308C\u3070\u7740\u624B\u53EF\uFF09\u3002\u7DDA\u306F\u30D6\u30ED\u30C3\u30AF\u4F9D\u5B58\u3060\u3051\u3067\u3001\u95A2\u9023\u306F\u63CF\u304B\u306A\u3044\u3002\u9589\u3058\u305F\u30AB\u30FC\u30C9\u306F\u6DE1\u304F\u3001\u30D6\u30ED\u30C3\u30AF\u4E2D\u306F\u67A0\u7DDA\u4ED8\u304D"));
}
function renderLocks(view2, s) {
  const locks = s.projectId ? s.locks : [];
  view2.locks.hidden = locks.length === 0;
  if (!locks.length) {
    view2.locksSig = "";
    return;
  }
  const sig = locks.map((l) => `${l.resource}:${l.owner}:${l.expiresAt}`).join("");
  if (view2.locksSig === sig) return;
  view2.locksSig = sig;
  view2.locksText.textContent = locks.map((l) => `\u677F${s.projectName ? `\u300C${s.projectName}\u300D` : ""}\u3092 ${l.owner} \u304C\u4FDD\u6301${l.expiresAt ? `\uFF08\u301C${atText(l.expiresAt)}\uFF09` : ""}`).join(" \xB7 ");
}
function renderSelectionBar(view2, s) {
  const bar = view2.selbar;
  if (!bar.isConnected) view2.board.parentNode?.insertBefore(bar, view2.board);
  const keys = [...s.selection].filter((k) => s.cards[k]);
  const off = keys.length === 0 || !s.projectId || view2.board.hidden || s.focus || s.overview || s.graph || s.gantt || s.deliv || s.pane !== "none";
  bar.hidden = off;
  bar.textContent = "";
  if (off) return;
  const h = view2.h;
  bar.append(el3("span", "n", `${keys.length} \u4EF6\u9078\u629E`));
  for (const id of s.columnOrder) {
    const col = s.columns[id];
    const move = keys.filter((k) => s.cards[k].columnId !== id);
    const b = el3("button", void 0, `\u2192 ${col.name}`);
    b.type = "button";
    b.disabled = move.length === 0;
    b.addEventListener("click", () => {
      for (const k of move) h.onMove(k, id);
      h.onSelect([]);
    });
    bar.append(b);
  }
  const del = el3("button", "danger", "\u524A\u9664");
  del.type = "button";
  del.addEventListener("click", () => h.onDeleteMany(keys));
  const clear = el3("button", void 0, "\u89E3\u9664");
  clear.type = "button";
  clear.addEventListener("click", () => h.onSelect([]));
  bar.append(del, clear);
}
function renderView(view2, s) {
  if (document.activeElement !== view2.stale) view2.stale.value = String(s.staleDays);
  const projectSig = `${s.projects.map((p2) => `${p2.slug}:${p2.name}`).join("|")}#${s.projectId ?? ""}`;
  if (view2.projectSig !== projectSig) {
    view2.projectSig = projectSig;
    view2.select.textContent = "";
    if (!s.projects.length) {
      const o = el3("option", void 0, "(\u306A\u3057)");
      o.value = "";
      view2.select.append(o);
    }
    for (const p2 of s.projects) {
      const o = el3("option", void 0, p2.name || p2.slug);
      o.value = p2.slug;
      view2.select.append(o);
    }
    view2.select.value = s.projectId ?? "";
  }
  view2.focusBtn.classList.toggle("on", s.focus);
  view2.focusBtn.setAttribute("aria-pressed", String(s.focus));
  const delivOn = s.deliv && !s.overview && !s.graph && !s.gantt && Boolean(s.projectId);
  view2.deliv.hidden = !delivOn;
  if (delivOn) renderReview(view2, s);
  else view2.delivSig = "";
  view2.status.textContent = [
    `build ${s.buildHash ?? "\u2013"}`,
    s.version ? `v${s.version}` : null,
    `project ${s.projectId ?? "\u2013"}`,
    s.generation ? `gen ${s.generation.slice(0, 12)}` : null,
    s.loading ? "\u2026" : null
  ].filter(Boolean).join(" \xB7 ");
  view2.spin.hidden = !s.loading;
  view2.errBar.hidden = !s.error;
  if (s.error) view2.errBar.textContent = s.error;
  const colEls = [];
  for (const id of s.columnOrder) {
    let cv = view2.cols.get(id);
    if (!cv) {
      cv = makeColumn(id, view2.h);
      view2.cols.set(id, cv);
    }
    const col = s.columns[id];
    cv.name.textContent = col.name;
    cv.el.dataset.wip = col.wipLimit === null ? "" : String(col.wipLimit);
    const n = cardsInColumn(s, id).length;
    const buckets = /* @__PURE__ */ new Map();
    for (const c of cardsInColumn(s, id)) {
      const key = c.sessionId ?? "";
      buckets.set(key, (buckets.get(key) ?? 0) + 1);
    }
    const maxBucket = n === 0 ? 0 : Math.max(...buckets.values());
    cv.count.textContent = String(n);
    const over = col.wipLimit !== null && maxBucket > col.wipLimit;
    cv.el.classList.toggle("over-wip", over);
    cv.count.title = col.wipLimit !== null ? `\u30BB\u30C3\u30B7\u30E7\u30F3\u3054\u3068\u306B\u6700\u5927 ${col.wipLimit} \u4EF6${over ? " (\u8D85\u904E)" : ""}` : "";
    colEls.push(cv.el);
  }
  const staleCols = [];
  for (const id of view2.cols.keys()) if (!s.columnOrder.includes(id)) staleCols.push(id);
  for (const id of staleCols) {
    view2.cols.get(id)?.el.remove();
    view2.cols.delete(id);
  }
  keyedDiff(view2.board, colEls);
  for (const id of s.columnOrder) {
    const cv = view2.cols.get(id);
    if (!cv) continue;
    const els = [];
    const visible = cardsInColumn(s, id).filter((card) => !(s.qFocus && s.q.trim() && !cardMatches(card, s.q)));
    const foldable = isDoneColumn(s, id);
    const shown = foldable && !s.doneOpen ? visible.slice(0, DONE_PREVIEW) : visible;
    for (const card of shown) {
      const key = cardKey(card.projectId, card.id);
      let node = view2.cards.get(key);
      if (!node) {
        node = makeCardNode(key, view2.h);
        view2.cards.set(key, node);
      }
      updateCard(node, card, s, view2.h);
      node.classList.toggle("msel", s.selection.has(key));
      node.oncontextmenu = (ev) => {
        ev.preventDefault();
        openCardMenu(view2, s, key, ev.clientX, ev.clientY);
      };
      els.push(node);
    }
    keyedDiff(cv.list, els);
    cv.more.hidden = !foldable || visible.length <= DONE_PREVIEW;
    cv.more.textContent = s.doneOpen ? "\u7573\u3080" : `\u6B8B\u308A ${visible.length - DONE_PREVIEW} \u4EF6\u3092\u8868\u793A`;
    cv.more.setAttribute("aria-pressed", String(s.doneOpen));
  }
  const isEmpty = !s.projectId || s.columnOrder.length === 0;
  view2.empty.hidden = !isEmpty;
  if (isEmpty) {
    view2.empty.textContent = emptyText(s);
    view2.board.hidden = true;
    view2.focus.hidden = true;
  } else {
    view2.board.hidden = s.focus || delivOn;
  }
  renderNotifBadges(view2, s);
  renderLoop(view2, s);
  renderLocks(view2, s);
  renderSearch(view2, s);
  renderOverview(view2, s);
  renderGraph(view2, s);
  const ganttOn = s.gantt && !s.overview && !s.graph && Boolean(s.projectId);
  view2.gantt.hidden = !ganttOn;
  if (ganttOn) {
    renderGantt(view2.gantt, Object.values(s.cards), {
      projectId: s.projectId,
      scale: s.ganttScale,
      now: Date.now(),
      columns: s.columns,
      onScale: (scale) => view2.h.onGanttScale(scale),
      onOpen: (card) => view2.h.onOpen(cardKey(card.projectId, card.id))
    });
  }
  view2.side.hidden = s.pane === "none" || !s.projectId;
  view2.sideNotif.hidden = s.pane !== "notifications";
  view2.sideEvents.hidden = s.pane !== "events";
  renderEvents(view2, s);
  renderNotifications(view2, s);
  renderFocus(view2, s);
  if (s.focus || s.graph || s.overview || s.gantt || s.deliv) view2.board.hidden = true;
  if (s.graph || s.overview || s.gantt || s.deliv) view2.focus.hidden = true;
  renderSelectionBar(view2, s);
  const toggle = (b, on) => {
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  };
  toggle(view2.overviewBtn, s.overview);
  toggle(view2.boardBtn, !s.overview && !s.graph && !s.gantt && !s.deliv && !s.focus);
  toggle(view2.graphBtn, s.graph && !s.overview);
  toggle(view2.ganttBtn, s.gantt && !s.overview && !s.graph);
  toggle(view2.delivBtn, delivOn);
  toggle(view2.searchAllBtn, s.searchAll);
  toggle(view2.sideBtn, s.pane !== "none");
  toggle(view2.sideTabNotif, s.pane === "notifications");
  toggle(view2.sideTabEvents, s.pane === "events");
  if (view2.q.value !== s.q) view2.q.value = s.q;
}

// web/src/keys.ts
function isTyping(target) {
  const n = target;
  if (!n || typeof n.tagName !== "string") return false;
  const tag = n.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || n.isContentEditable === true;
}
function stepKey(keys, selected, delta) {
  if (!keys.length) return null;
  const cursor = selected.at(-1);
  const at = cursor === void 0 ? -1 : keys.indexOf(cursor);
  return keys[Math.max(0, Math.min(keys.length - 1, at + delta))] ?? null;
}
function rowKeys() {
  const out = [];
  for (const n of document.querySelectorAll(".card[data-key], .focus-row[data-key]")) {
    if (!n.closest("[hidden]")) out.push(n.dataset.key);
  }
  return out;
}
function pick(actions, key) {
  actions.onSelect([key]);
  document.querySelector(`.card[data-key="${key}"], .focus-row[data-key="${key}"]`)?.scrollIntoView({ block: "nearest" });
}
function installKeys(actions) {
  document.addEventListener("keydown", (ev) => {
    if (ev.repeat) return;
    if (ev.defaultPrevented) return;
    const typing = isTyping(ev.target);
    if (ev.key === "Escape") {
      if (typing) {
        ev.target.blur();
        return;
      }
      if (document.querySelector("dialog[open]")) return;
      if (!actions.selected().length) return;
      ev.preventDefault();
      actions.onSelect([]);
      return;
    }
    if (typing) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key >= "1" && ev.key <= "9") {
      const sel = document.querySelector(".pick select");
      const opt = sel?.options[Number(ev.key) - 1];
      if (!sel || !opt || !opt.value) return;
      ev.preventDefault();
      sel.value = opt.value;
      sel.dispatchEvent(new Event("change"));
      return;
    }
    switch (ev.key) {
      case "j":
      case "k": {
        const next = stepKey(rowKeys(), actions.selected(), ev.key === "j" ? 1 : -1);
        if (!next) return;
        ev.preventDefault();
        pick(actions, next);
        return;
      }
      case "Enter": {
        const key = actions.selected().at(-1);
        if (key === void 0) return;
        ev.preventDefault();
        actions.onOpen(key);
        return;
      }
      case "d": {
        const key = actions.doingFirst();
        if (!key) return;
        ev.preventDefault();
        pick(actions, key);
        return;
      }
      case "/": {
        const q = document.querySelector("input.q");
        if (!q) return;
        ev.preventDefault();
        q.focus();
        return;
      }
      case "c": {
        const input = document.querySelector('.board .col[data-col="todo"] .addrow input') ?? document.querySelector(".board .col .addrow input");
        if (!input) return;
        ev.preventDefault();
        input.focus();
        return;
      }
      default:
        return;
    }
  });
}

// web/src/detail.ts
var ATTACH_ACCEPT = "image/*,application/pdf,video/*,audio/*,.md,.txt,.csv,.json,.log,.yaml,.yml,.zip";
function el4(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== void 0) n.textContent = text;
  return n;
}
function field(label, input) {
  const wrap = el4("label", "f");
  wrap.append(el4("span", "f-l", label), input);
  return wrap;
}
function metaRow(label, value) {
  const wrap = el4("div", "f");
  wrap.append(el4("span", "f-l", label), value);
  return wrap;
}
function dateText(iso) {
  if (!iso) return "\u306A\u3057";
  return iso.slice(0, 16).replace("T", " ");
}
var SESSION_LIST_ID = "kb-session-names";
function sessionLabelOf(s) {
  return `${s.name}\uFF08id:${s.id.slice(0, 8)}\uFF09`;
}
function sessionLabel(card, list) {
  const id = card?.sessionId ?? null;
  if (!id) return "";
  const hit = list.find((s) => s.id === id);
  return hit ? sessionLabelOf(hit) : id.slice(0, 8);
}
function sessionIdOfInput(value, card, list, unknown) {
  const wanted = value.trim();
  if (wanted === "") return null;
  const prefix = card?.sessionId?.slice(0, 8) ?? null;
  if (wanted === sessionLabel(card, list) || prefix !== null && wanted === prefix) return card?.sessionId ?? null;
  const hit = list.find((s) => sessionLabelOf(s) === wanted) ?? list.find((s) => s.name === wanted);
  if (hit) return hit.id;
  unknown();
  return null;
}
function mountDetail(root2, h) {
  let key = null;
  let snapshot = null;
  let picker = 0;
  let sessions = [];
  const dlg = el4("dialog", "detail");
  const head = el4("div", "d-h");
  const heading = el4("h2", "d-title");
  const actorLine = el4("div", "d-actor");
  actorLine.hidden = true;
  const closeBtn = el4("button", "ic", "\xD7");
  closeBtn.type = "button";
  closeBtn.title = "\u9589\u3058\u308B";
  head.append(heading, actorLine, closeBtn);
  const title = el4("input", "f-title");
  title.placeholder = "\u30BF\u30A4\u30C8\u30EB";
  title.required = true;
  const prio = el4("input", "f-prio");
  prio.type = "number";
  prio.step = "1";
  prio.min = "-99";
  prio.max = "99";
  const prioBox = el4("div", "f-box");
  prioBox.append(prio, el4("span", "f-hint", "\u5927\u304D\u3044\u307B\u3069\u524D\u30010=\u901A\u5E38"));
  const owner = el4("input", "f-owner");
  owner.placeholder = "\u672A\u5272\u5F53";
  const due = el4("input", "f-due");
  due.type = "text";
  due.placeholder = "YYYY-MM-DD";
  due.inputMode = "numeric";
  due.pattern = "[0-9]{4}-[0-9]{2}-[0-9]{2}";
  const duePick = el4("input", "f-due-pick");
  duePick.type = "date";
  duePick.tabIndex = -1;
  duePick.setAttribute("aria-label", "\u30AB\u30EC\u30F3\u30C0\u30FC\u304B\u3089\u671F\u9650\u3092\u9078\u3076");
  const dueBtn = el4("button", "ic", "\u{1F4C5}");
  dueBtn.type = "button";
  dueBtn.title = "\u30AB\u30EC\u30F3\u30C0\u30FC\u304B\u3089\u9078\u3076";
  const dueBox = el4("div", "f-due-box");
  dueBox.append(due, dueBtn, duePick);
  dueBtn.addEventListener("click", () => {
    duePick.value = due.value.trim().length === 10 ? due.value.trim() : "";
    try {
      duePick.showPicker();
    } catch {
    }
  });
  duePick.addEventListener("change", () => {
    if (duePick.value) due.value = duePick.value;
  });
  const blocked = el4("input", "f-blocked");
  blocked.placeholder = "\u7406\u7531\u304C\u3042\u308C\u3070\u5165\u529B\uFF08\u7A7A\u3067\u89E3\u9664\uFF09";
  const body = el4("textarea", "f-body");
  body.rows = 7;
  body.placeholder = "\u30E1\u30E2\u30FB\u53D7\u3051\u5165\u308C\u6761\u4EF6\uFF08- [ ] \u9805\u76EE\uFF09";
  const handover = el4("textarea", "f-body");
  handover.rows = 4;
  handover.placeholder = "\u6B21\u306E\u30BB\u30C3\u30B7\u30E7\u30F3\u3078\u306E\u5F15\u304D\u7D99\u304E\u2026";
  handover.dataset.saved = "";
  const commitHandover = () => {
    if (!key || handover.value === handover.dataset.saved) return;
    handover.dataset.saved = handover.value;
    h.onSaveHandover(key, handover.value);
  };
  handover.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      commitHandover();
    }
  });
  handover.addEventListener("blur", commitHandover);
  const accHint = el4("div", "acc-hint");
  const sessionPick = el4("input", "f-session");
  sessionPick.placeholder = "\u7A7A\u306A\u3089\u65B0\u898F\u30BB\u30C3\u30B7\u30E7\u30F3";
  sessionPick.setAttribute("list", SESSION_LIST_ID);
  const sessionOpts = el4("datalist");
  sessionOpts.id = SESSION_LIST_ID;
  const metaSession = el4("span");
  const metaUpdated = el4("span");
  const metaMoved = el4("span");
  const metaCommit = el4("span");
  const grid = el4("div", "d-grid");
  grid.append(
    field("\u30BF\u30A4\u30C8\u30EB", title),
    field("\u512A\u5148\u5EA6", prioBox),
    field("\u62C5\u5F53", owner),
    field("\u671F\u9650", dueBox),
    field("\u30D6\u30ED\u30C3\u30AF\u7406\u7531", blocked),
    field("\u30BB\u30C3\u30B7\u30E7\u30F3", sessionPick),
    field("\u672C\u6587", body),
    field("\u5F15\u304D\u7D99\u304E\u30E1\u30E2", handover),
    metaRow("\u30BB\u30C3\u30B7\u30E7\u30F3", metaSession),
    metaRow("\u66F4\u65B0", metaUpdated),
    metaRow("\u79FB\u52D5", metaMoved),
    metaRow("commit", metaCommit)
  );
  grid.append(accHint, sessionOpts);
  const depSec = el4("section", "d-sec");
  depSec.append(el4("h3", void 0, "\u4F9D\u5B58\u95A2\u4FC2"));
  const depList = el4("div", "d-deps");
  const depForm = el4("form", "d-depadd");
  const depTarget = el4("select");
  depTarget.setAttribute("aria-label", "dependency target");
  const depType = el4("select");
  for (const [v, t] of [["blocks", "\u30D6\u30ED\u30C3\u30AF\u3059\u308B"], ["relates", "\u95A2\u9023"]]) {
    const o = el4("option", void 0, t);
    o.value = v;
    depType.append(o);
  }
  const depAdd = el4("button", void 0, "\u8FFD\u52A0");
  depAdd.type = "submit";
  depForm.append(el4("span", "f-l", "\u5BFE\u8C61"), depTarget, depType, depAdd);
  depForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (!key) return;
    const to = Number(depTarget.value);
    if (!Number.isFinite(to) || to <= 0) return;
    void h.onAddDep(key, to, depType.value).then((ok) => {
      if (ok) h.notify("\u4F9D\u5B58\u3092\u8FFD\u52A0\u3057\u305F");
    });
  });
  depSec.append(depList, depForm);
  const dvSec = el4("section", "d-sec");
  dvSec.append(el4("h3", void 0, "\u6210\u679C\u7269"));
  const dvList = el4("div", "d-dvs");
  const dvForm = el4("form", "d-dvadd");
  const dvTitle = el4("input");
  dvTitle.placeholder = "\u3053\u306E\u30AB\u30FC\u30C9\u306B\u7D10\u3065\u304F\u6210\u679C\u7269";
  dvTitle.setAttribute("aria-label", "add deliverable for card");
  const dvAdd = el4("button", void 0, "\u8FFD\u52A0");
  dvAdd.type = "submit";
  dvForm.append(dvTitle, dvAdd);
  dvForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (!key) return;
    const t = dvTitle.value.trim();
    if (!t) return;
    const id = parseKey(key).id;
    void h.onAddDeliverable(t, id).then((ok) => {
      if (ok) dvTitle.value = "";
    });
  });
  dvSec.append(dvList, dvForm);
  const tlSec = el4("section", "d-sec");
  tlSec.append(el4("h3", void 0, "\u3053\u306E\u30AB\u30FC\u30C9\u306E\u5C65\u6B74"));
  const tlList = el4("div", "d-tl");
  const atSec = el4("section", "d-sec");
  atSec.append(el4("h3", void 0, "\u6DFB\u4ED8\u30D5\u30A1\u30A4\u30EB"));
  const atList = el4("div", "d-atts");
  const atPick = el4("input", "d-file");
  atPick.type = "file";
  atPick.accept = ATTACH_ACCEPT;
  atPick.setAttribute("aria-label", "\u30D5\u30A1\u30A4\u30EB\u3092\u6DFB\u4ED8");
  atPick.addEventListener("change", () => {
    const file = atPick.files?.[0];
    if (!file || !key) return;
    const k = key;
    void h.onUploadAttachment(k, file).then((ok) => {
      atPick.value = "";
      if (ok) h.notify("\u30D5\u30A1\u30A4\u30EB\u3092\u6DFB\u4ED8\u3057\u305F");
    });
  });
  const evBtn = el4("button", "ghost ev-btn", "\u8A3C\u8DE1\u3092\u6DFB\u4ED8");
  evBtn.type = "button";
  const evPick = el4("input", "d-file ev-file");
  evPick.type = "file";
  evPick.accept = ATTACH_ACCEPT;
  evPick.hidden = true;
  evPick.setAttribute("aria-label", "\u8A3C\u8DE1\u3092\u6DFB\u4ED8");
  evBtn.addEventListener("click", () => evPick.click());
  evPick.addEventListener("change", () => {
    const file = evPick.files?.[0];
    if (!file || !key) return;
    const k = key;
    evBtn.disabled = true;
    evBtn.textContent = "\u30A2\u30C3\u30D7\u30ED\u30FC\u30C9\u4E2D\u2026";
    void h.onUploadEvidence(k, file).then((ok) => {
      if (ok) h.notify("\u8A3C\u8DE1\u3092\u6DFB\u4ED8\u3057\u305F");
    }).finally(() => {
      evBtn.disabled = false;
      evBtn.textContent = "\u8A3C\u8DE1\u3092\u6DFB\u4ED8";
      evPick.value = "";
    });
  });
  atSec.append(atList, atPick, evBtn, evPick);
  const foot = el4("div", "d-foot");
  const moveSel = el4("select");
  moveSel.setAttribute("aria-label", "move to column");
  const delBtn = el4("button", "danger", "\u524A\u9664");
  delBtn.type = "button";
  const cancelBtn = el4("button", "ghost", "\u9589\u3058\u308B");
  cancelBtn.type = "button";
  const saveBtn = el4("button", "primary", "\u4FDD\u5B58");
  saveBtn.type = "button";
  foot.append(el4("div", "grow"), moveSel, delBtn, cancelBtn, saveBtn);
  dlg.append(head, grid, depSec, dvSec, atSec, tlSec, foot);
  root2.append(dlg);
  const viewer = sharedViewer();
  const openStrip = (projectId, list) => {
    const images = list.filter((a) => a.mime.startsWith("image/"));
    const items = attachmentItems(projectId, images);
    return (a) => viewer.open(items, images.findIndex((x) => x.id === a.id));
  };
  const close = () => {
    key = null;
    snapshot = null;
    picker++;
    if (dlg.open) dlg.close();
  };
  closeBtn.addEventListener("click", close);
  cancelBtn.addEventListener("click", close);
  dlg.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    close();
  });
  saveBtn.addEventListener("click", () => {
    if (!key) return;
    const t = title.value.trim();
    if (!t) {
      h.notify("\u30BF\u30A4\u30C8\u30EB\u306F\u7A7A\u306B\u3067\u304D\u306A\u3044");
      title.focus();
      return;
    }
    const p2 = Number(prio.value);
    const patch = {
      title: t,
      priority: Number.isFinite(p2) ? Math.trunc(p2) : 0,
      owner: owner.value.trim() || null,
      due: due.value.trim() || null,
      blockedReason: blocked.value.trim() || null,
      sessionId: sessionIdOfInput(
        sessionPick.value,
        currentCard(key),
        sessions,
        () => h.notify("\u305D\u306E\u540D\u524D\u306E\u30BB\u30C3\u30B7\u30E7\u30F3\u306F\u7121\u3044\u3002\u65B0\u898F\u30BB\u30C3\u30B7\u30E7\u30F3\u3068\u3057\u3066\u8D77\u52D5\u3059\u308B")
      ),
      body: body.value,
      handover: handover.value
    };
    void h.onSave(key, patch).then((ok) => {
      if (ok) {
        h.notify("\u4FDD\u5B58\u3057\u305F");
        close();
      }
    });
  });
  delBtn.addEventListener("click", () => {
    const k = key;
    if (!k) return;
    if (!window.confirm("\u3053\u306E\u30AB\u30FC\u30C9\u3092\u524A\u9664\u3059\u308B\uFF1F")) return;
    h.onDelete(k);
    close();
  });
  moveSel.addEventListener("change", () => {
    if (!key || !moveSel.value) return;
    h.onMove(key, moveSel.value);
    moveSel.value = "";
  });
  const open = (k) => {
    const parsed = parseKey(k);
    const card = currentCard(k);
    if (!card) {
      h.notify(`\u30AB\u30FC\u30C9 #${parsed.id} \u304C\u898B\u3064\u304B\u3089\u306A\u3044`);
      return;
    }
    key = k;
    snapshot = card;
    heading.textContent = `#${card.id} ${card.title}`;
    title.value = card.title;
    prio.value = String(card.priority);
    owner.value = card.owner ?? "";
    due.value = card.due ?? "";
    blocked.value = card.blockedReason ?? "";
    body.value = card.body ?? "";
    handover.value = card.handover ?? "";
    handover.dataset.saved = handover.value;
    sessions = [];
    sessionOpts.replaceChildren();
    sessionPick.value = card.sessionId?.slice(0, 8) ?? "";
    const openedAs = k;
    const req2 = ++picker;
    void h.onSessions(parsed.projectId).then((list) => {
      if (req2 !== picker) return;
      sessions = list;
      sessionOpts.replaceChildren(...list.map((s) => {
        const o = el4("option");
        o.value = sessionLabelOf(s);
        return o;
      }));
      const c = currentCard(openedAs);
      if (sessionPick.value === (c?.sessionId?.slice(0, 8) ?? "")) sessionPick.value = sessionLabel(c, list);
    }).catch(() => {
      if (req2 === picker) h.notify("\u30BB\u30C3\u30B7\u30E7\u30F3\u4E00\u89A7\u3092\u53D6\u308C\u306A\u304B\u3063\u305F\u3002id \u306E 8 \u6841\u3067\u5165\u529B\u3067\u304D\u308B");
    });
    if (store2) paint(store2, card);
    if (!dlg.open) dlg.showModal();
    title.focus();
  };
  let store2 = null;
  function currentCard(k) {
    return store2?.cards[k] ?? snapshot;
  }
  function renderDeps(s, card) {
    const edges = edgesOf(s, card.id);
    depList.textContent = "";
    if (!edges.length) depList.append(el4("div", "d-empty", "\u4F9D\u5B58\u306A\u3057"));
    for (const e of edges) {
      const outgoing = e.fromCard === card.id;
      const otherId = outgoing ? e.toCard : e.fromCard;
      const other = s.cards[cardKey(s.projectId, otherId)];
      const row = el4("div", "d-dep");
      let label = "\u95A2\u9023";
      if (e.type === "blocks") label = outgoing ? "\u30D6\u30ED\u30C3\u30AF\u3059\u308B" : "\u30D6\u30ED\u30C3\u30AF\u3055\u308C\u3066\u3044\u308B";
      row.append(el4("span", `chip kind${e.type === "relates" ? " rel" : ""}`, label));
      const name = el4("span", "d-dep-name", other ? `#${other.id} ${other.title}` : `#${otherId}\uFF08\u4E0D\u5728\uFF09`);
      name.title = name.textContent;
      row.append(name);
      if (e.type === "blocks" && !outgoing && other && !isClosed(other)) row.append(el4("span", "chip warn", "\u672A\u5B8C\u4E86"));
      const rm = el4("button", "ic", "\xD7");
      rm.type = "button";
      rm.title = "\u4F9D\u5B58\u3092\u89E3\u9664";
      rm.addEventListener("click", () => {
        void h.onRemoveDep(e.projectId, e.fromCard, e.toCard, e.type).then((ok) => {
          if (ok) h.notify("\u4F9D\u5B58\u3092\u89E3\u9664\u3057\u305F");
        });
      });
      row.append(rm);
      depList.append(row);
    }
  }
  function renderDepsPicker(s, card) {
    const prev = depTarget.value;
    depTarget.textContent = "";
    for (const id of s.columnOrder) {
      for (const c of Object.values(s.cards)) {
        if (c.columnId !== id || c.projectId !== s.projectId || c.id === card.id) continue;
        const o = el4("option", void 0, `#${c.id} ${c.title}`);
        o.value = String(c.id);
        depTarget.append(o);
      }
    }
    if (prev && depTarget.querySelector(`option[value="${prev}"]`)) depTarget.value = prev;
  }
  const docLabel = (mime) => {
    if (mime === "application/pdf") return "PDF";
    if (mime.startsWith("video/")) return "\u52D5\u753B";
    if (mime.startsWith("audio/")) return "\u97F3\u58F0";
    if (mime.includes("zip")) return "ZIP";
    return "\u6587\u66F8";
  };
  function thumb(a, projectId, onRemove, onOpen) {
    const wrap = el4("span", "thumb-w");
    if (a.mime.startsWith("image/")) {
      const img = el4("img", "thumb");
      img.src = attachmentSrc(projectId, a.id);
      img.alt = a.name;
      img.title = a.name;
      if (onOpen) img.addEventListener("click", onOpen);
      wrap.append(img);
    } else {
      const link = el4("a", "thumb doc");
      link.href = attachmentViewSrc(projectId, a.id);
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = docLabel(a.mime);
      link.title = `${a.name}\uFF08${Math.max(1, Math.round(a.size / 1024))} KB\uFF09`;
      wrap.append(link);
    }
    if (onRemove) {
      const rm = el4("button", "ic thumb-x", "\xD7");
      rm.type = "button";
      rm.title = `${a.name} \u3092\u5916\u3059`;
      rm.addEventListener("click", () => {
        wrap.classList.add("gone");
        void onRemove().then((ok) => {
          if (!ok) wrap.classList.remove("gone");
        });
      });
      wrap.append(rm);
    }
    return wrap;
  }
  const sigs = { att: "", dv: "", tl: "" };
  function renderAttachments(s, card) {
    const mine = s.attachments.filter((a) => a.cardId === card.id);
    const sig = `${card.id}|${mine.map((a) => `${a.id}:${a.name}`).join(",")}`;
    if (sigs.att === sig) return;
    sigs.att = sig;
    atList.textContent = "";
    if (!mine.length) atList.append(el4("div", "d-empty", "\u6DFB\u4ED8\u306A\u3057"));
    const openAtt = openStrip(card.projectId, mine);
    for (const a of mine) {
      atList.append(thumb(a, card.projectId, () => h.onDeleteAttachment(card.projectId, a.id).then((ok) => {
        if (ok) h.notify("\u6DFB\u4ED8\u3092\u5916\u3057\u305F");
        return ok;
      }), () => openAtt(a)));
    }
  }
  function renderDeliverables(s, card) {
    const mine = s.deliverables.filter((d) => d.cardId === card.id);
    const sig = `${card.id}|${mine.map((d) => `${d.id}:${d.title}:${d.ref ?? ""}`).join(",")}|${s.attachments.filter((a) => a.deliverableId !== null).map((a) => `${a.id}:${a.deliverableId}`).join(",")}`;
    if (sigs.dv === sig) return;
    sigs.dv = sig;
    dvList.textContent = "";
    if (!mine.length) dvList.append(el4("div", "d-empty", "\u7D10\u3065\u304F\u6210\u679C\u7269\u306A\u3057"));
    const viewable = mine.filter((d) => d.ref);
    const items = deliverableItems(viewable);
    for (const d of mine) {
      const row = el4("div", "d-dv");
      const t = el4("span", "d-dv-title", d.title);
      t.title = d.title;
      row.append(el4("span", "chip kind", d.kind), t);
      if (d.ref) {
        const btn = el4("button", "chip v-open", d.ref.split(/[\\/]/).pop() || d.ref);
        btn.type = "button";
        btn.title = d.ref;
        btn.addEventListener("click", () => viewer.open(items, viewable.indexOf(d)));
        row.append(btn);
      }
      const rm = el4("button", "ic", "\xD7");
      rm.type = "button";
      rm.title = "\u6210\u679C\u7269\u3092\u524A\u9664";
      rm.addEventListener("click", () => {
        void h.onDeleteDeliverable(d.projectId, d.id);
      });
      row.append(rm);
      dvList.append(row);
      const atts = s.attachments.filter((a) => a.deliverableId === d.id);
      const strip = el4("div", "d-dv-atts");
      const openAtt = openStrip(d.projectId, atts);
      for (const a of atts) {
        strip.append(thumb(a, d.projectId, () => h.onDeleteAttachment(d.projectId, a.id).then((ok) => {
          if (ok) h.notify("\u6DFB\u4ED8\u3092\u5916\u3057\u305F");
          return ok;
        }), () => openAtt(a)));
      }
      const pick2 = el4("input", "d-file sm");
      pick2.type = "file";
      pick2.accept = ATTACH_ACCEPT;
      pick2.setAttribute("aria-label", `${d.title} \u306B\u30D5\u30A1\u30A4\u30EB\u3092\u6DFB\u4ED8`);
      pick2.addEventListener("change", () => {
        const f = pick2.files?.[0];
        if (!f) return;
        void h.onUploadDeliverableAttachment(d.id, f).then((ok) => {
          pick2.value = "";
          if (ok) h.notify("\u30D5\u30A1\u30A4\u30EB\u3092\u6DFB\u4ED8\u3057\u305F");
        });
      });
      strip.append(pick2);
      dvList.append(strip);
    }
  }
  function renderTimeline(s, card) {
    const mine = s.timeline.filter((e) => e.entityType === "card" && e.entityId === keyOf(card));
    const shown = mine.slice(-10);
    const sig = shown.map((e) => `${e.at}:${e.kind}:${e.actor ?? ""}`).join(",");
    if (sigs.tl === sig) return;
    sigs.tl = sig;
    tlList.textContent = "";
    if (!mine.length) tlList.append(el4("div", "d-empty", "\u5C65\u6B74\u306A\u3057"));
    for (const e of shown.slice().reverse()) {
      const row = el4("div", "d-tl-row");
      row.append(el4("span", "tl-at", atText(e.at)), el4("span", "tl-kind", e.kind));
      if (e.actor) row.append(el4("span", "tl-actor", e.actor));
      tlList.append(row);
    }
  }
  return {
    get openKey() {
      return key;
    },
    open,
    close,
    render(s, projects) {
      store2 = s;
      if (!key) return;
      const card = s.cards[key];
      if (!card) {
        close();
        return;
      }
      if (snapshot && snapshot.version !== card.version) {
        const dirty = title.value !== snapshot.title || body.value !== (snapshot.body ?? "") || handover.value !== (snapshot.handover ?? "") || prio.value !== String(snapshot.priority) || owner.value !== (snapshot.owner ?? "") || due.value !== (snapshot.due ?? "") || blocked.value !== (snapshot.blockedReason ?? "") || sessionPick.value !== sessionLabel(snapshot, sessions);
        if (!dirty) {
          title.value = card.title;
          prio.value = String(card.priority);
          owner.value = card.owner ?? "";
          due.value = card.due ?? "";
          blocked.value = card.blockedReason ?? "";
          body.value = card.body ?? "";
          handover.value = card.handover ?? "";
          handover.dataset.saved = handover.value;
          sessionPick.value = sessionLabel(card, sessions);
        }
        snapshot = card;
        heading.textContent = `#${card.id} ${card.title}`;
      }
      paint(s, card);
      void projects;
    }
  };
  function paint(s, card) {
    const actor = lastActorOf(card);
    actorLine.hidden = actor === null;
    actorLine.textContent = actor === null ? "" : `\u6700\u7D42\u66F4\u65B0\u8005: ${actor}`;
    const sid = card.sessionId ?? null;
    metaSession.textContent = sid ? sid.slice(0, 8) + "\u2026" : "\u306A\u3057";
    metaSession.title = sid ?? "";
    metaUpdated.textContent = dateText(card.updatedAt);
    metaMoved.textContent = dateText(card.movedAt);
    const commit = card.commit ?? null;
    metaCommit.textContent = commit ? commit.slice(0, 7) : "\u306A\u3057";
    metaCommit.title = commit ?? "";
    const progress = acceptanceProgress(body.value);
    accHint.textContent = progress.total ? `\u53D7\u3051\u5165\u308C\u6761\u4EF6: ${progress.done}/${progress.total}${progress.done === progress.total ? " \u2713" : ""}` : "\u53D7\u3051\u5165\u308C\u6761\u4EF6: \u306A\u3057\uFF08- [ ] \u3067\u8FFD\u52A0\u3067\u304D\u308B\uFF09";
    renderDeps(s, card);
    renderDepsPicker(s, card);
    renderDeliverables(s, card);
    renderAttachments(s, card);
    renderTimeline(s, card);
    const prev = moveSel.value;
    moveSel.textContent = "";
    const ph = el4("option", void 0, "\u2192 \u79FB\u52D5\u5148");
    ph.value = "";
    moveSel.append(ph);
    for (const id of s.columnOrder) {
      if (id === card.columnId) continue;
      const o = el4("option", void 0, s.columns[id]?.name ?? id);
      o.value = id;
      moveSel.append(o);
    }
    moveSel.value = prev && moveSel.querySelector(`option[value="${prev}"]`) ? prev : "";
  }
}

// web/src/app.ts
var PROJECT_KEY = "kb.v2.project";
var UI_KEY = "kb.v2.ui";
var DELIV_MODE_KEY = "kb-deliv-mode";
var DELIV_THUMB_KEY = "kb-deliv-thumb-size";
var POLL_MS = 5e3;
var store = createStore();
var savedUi = readSavedUi();
store.doneOpen = savedUi.doneOpen;
store.staleDays = savedUi.staleDays;
store.delSort = savedUi.delSort;
store.delCol = savedUi.delCol;
store.delColDir = savedUi.delColDir;
store.delivFilter = savedUi.delivFilter;
store.delivQuery = savedUi.delivQuery;
store.delivVerdict = savedUi.delivVerdict;
store.delivArchiveOnly = savedUi.delivArchiveOnly;
store.pane = savedUi.pane;
store.delivMode = readDelivMode();
store.delivThumbSize = readDelivThumbSize();
var root = document.getElementById("app");
if (!root) throw new Error("#app not found");
root.textContent = "";
document.documentElement.style.setProperty("--deliv-w", savedUi.delivW + "px");
if (savedUi.delivH !== void 0) document.documentElement.style.setProperty("--deliv-h", savedUi.delivH + "px");
function describe(e) {
  if (e instanceof ApiError) {
    const code = e.status ? `${e.code} ${e.status}` : e.code;
    return `${e.message} [${code}]`;
  }
  return e instanceof Error ? e.message : String(e);
}
function readSavedProject() {
  try {
    return localStorage.getItem(PROJECT_KEY);
  } catch {
    return null;
  }
}
function saveProject(slug) {
  try {
    if (slug) localStorage.setItem(PROJECT_KEY, slug);
    else localStorage.removeItem(PROJECT_KEY);
  } catch {
  }
}
function readSavedUi() {
  const none = { view: "board", doneOpen: false, staleDays: STALE_DAYS_DEFAULT, delSort: "new", delCol: "", delColDir: "asc", delivW: clampDelivW(NaN), delivH: clampDelivH(NaN), delivFilter: "", delivVerdict: "all", delivQuery: "", delivArchiveOnly: false, pane: "none" };
  try {
    const raw = JSON.parse(localStorage.getItem(UI_KEY) ?? "{}");
    if (!raw || typeof raw !== "object") return none;
    const o = raw;
    return {
      doneOpen: o.doneOpen === true,
      staleDays: typeof o.staleDays === "number" ? clampStale(o.staleDays) : STALE_DAYS_DEFAULT,
      // An unknown or missing value means the default, not the last of whatever was written.
      delSort: o.delSort === "old" ? "old" : "new",
      // 未知の列・欠落は列ソートなし（id 順）へ。
      delCol: typeof o.delCol === "string" && DELIV_SORT_COLS.includes(o.delCol) ? o.delCol : "",
      delColDir: o.delColDir === "desc" ? "desc" : "asc",
      // 非数も範囲外も clampDelivW が既定と 140..520 に落とす（Number 化が境界のデコード）。
      delivW: clampDelivW(Number(o.delivW)),
      // 非数は未設定のまま（undefined）: 0 や NaN を高さにすると帯が潰れる。
      delivH: clampDelivH(Number(o.delivH)),
      // 絞込は空白だけでも意味がある（空 = 全件を並べない）。文字列以外は既定へ。
      delivFilter: typeof o.delivFilter === "string" ? o.delivFilter : "",
      // 未知の値は「すべて」へ: 判定フィルタで全件が消えた画面から始めない。
      delivVerdict: o.delivVerdict === "judged" || o.delivVerdict === "unjudged" ? o.delivVerdict : "all",
      // 検索語は文字列だけ受ける: 壊れた値で全件が消えた画面から始めない。
      delivQuery: typeof o.delivQuery === "string" ? o.delivQuery : "",
      // 既定はオフ（通常表示）: 壊れた値・欠落でアーカイブだけの画面から始めない。
      delivArchiveOnly: o.delivArchiveOnly === true,
      // 既定は閉じている。旧保存の eventsOpen===true はイベントタブとして読む。
      pane: o.pane === "notifications" || o.pane === "events" ? o.pane : o.eventsOpen === true ? "events" : "none",
      // 未知値・欠落・非文字列は板へ: 壊れた値で存在しない面を開こうとしない。
      view: o.view === "deliv" || o.view === "overview" || o.view === "graph" || o.view === "gantt" ? o.view : "board"
    };
  } catch {
    return none;
  }
}
function saveUi(s) {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify({
      doneOpen: s.doneOpen,
      staleDays: s.staleDays,
      delSort: s.delSort,
      // 幅の真実は CSS 変数: 控えを別に持つと必ず片方だけ古くなる。
      delivW: clampDelivW(parseFloat(document.documentElement.style.getPropertyValue("--deliv-w") ?? "")),
      // 高さも同じ: 控えを別に持つと必ず片方だけ古くなる。未設定は undefined で JSON から落ちる。
      delivH: clampDelivH(parseFloat(document.documentElement.style.getPropertyValue("--deliv-h") ?? "")),
      delivFilter: s.delivFilter,
      delivVerdict: s.delivVerdict,
      delivQuery: s.delivQuery,
      delivArchiveOnly: s.delivArchiveOnly,
      pane: s.pane,
      delCol: s.delCol,
      delColDir: s.delColDir,
      view: currentView(s)
    }));
  } catch {
  }
}
function readDelivMode() {
  try {
    return localStorage.getItem(DELIV_MODE_KEY) === "thumb" ? "thumb" : "table";
  } catch {
    return "table";
  }
}
function saveDelivMode(mode) {
  try {
    localStorage.setItem(DELIV_MODE_KEY, mode);
  } catch {
  }
}
function readDelivThumbSize() {
  try {
    return clampDelivThumb(parseFloat(localStorage.getItem(DELIV_THUMB_KEY) ?? ""));
  } catch {
    return clampDelivThumb(NaN);
  }
}
function saveDelivThumbSize(px) {
  try {
    localStorage.setItem(DELIV_THUMB_KEY, String(px));
  } catch {
  }
}
function clampStale(days) {
  return Number.isFinite(days) ? Math.min(365, Math.max(0, Math.round(days))) : STALE_DAYS_DEFAULT;
}
var boardSeq = 0;
var UNDO_MS = 6e3;
var pendingDeletes = /* @__PURE__ */ new Map();
function scheduleDelete(key, card, delay) {
  const prev = pendingDeletes.get(key);
  if (prev) clearTimeout(prev.timer);
  vanishCard(store, key);
  pendingDeletes.set(key, { card, timer: setTimeout(() => void commitDelete(key), delay) });
}
var boardReload;
function loadBoardSoon() {
  if (boardReload) clearTimeout(boardReload);
  boardReload = setTimeout(() => {
    boardReload = void 0;
    void loadBoard(true);
  }, 50);
}
function undoDelete(key) {
  const entry = pendingDeletes.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingDeletes.delete(key);
  revealCard(store, key);
  if (!upsertCard(store, entry.card)) {
    const name = store.projects.find((p2) => p2.slug === entry.card.projectId)?.name ?? entry.card.projectId;
    showToast(view, `#${entry.card.id} \u306F\u300C${name}\u300D\u306B\u5207\u308A\u66FF\u308F\u3063\u3066\u3044\u305F\u306E\u3067\u623B\u305B\u306A\u304B\u3063\u305F`);
    return;
  }
  showToast(view, `#${entry.card.id} \u306E\u524A\u9664\u3092\u53D6\u308A\u6D88\u3057\u305F`);
  render();
  void loadBoard();
}
async function commitDelete(key) {
  const entry = pendingDeletes.get(key);
  if (!entry) return;
  pendingDeletes.delete(key);
  try {
    await deleteCard(entry.card.projectId, entry.card.id, { version: entry.card.version });
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) {
      revealCard(store, key);
      upsertCard(store, entry.card);
      render();
      showToast(view, `#${entry.card.id} \u3092\u524A\u9664\u3067\u304D\u306A\u304B\u3063\u305F: ${describe(e)}`, void 0, true);
    }
  } finally {
    revealCard(store, key);
  }
  loadBoardSoon();
}
async function loadMeta() {
  try {
    setMeta(store, await getMeta());
  } catch (e) {
    store.error = `meta: ${describe(e)}`;
  }
  render();
}
async function loadBoard(quiet = false) {
  const project = store.projectId;
  if (!project) return;
  const seq = ++boardSeq;
  if (!quiet) {
    store.loading = true;
    render();
  }
  try {
    const [snap, del, tl] = await Promise.all([
      getBoard(project),
      getDeliverables(project).catch(() => null),
      getTimeline(project).catch(() => null)
    ]);
    if (seq !== boardSeq || store.projectId !== project) return;
    if (!applySnapshot(store, project, snap)) {
      store.error = `\u30DC\u30FC\u30C9\u306E\u5FDC\u7B54\u304C\u5225\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3067\u3057\u305F (${snap?.project?.slug ?? "?"})`;
      return;
    }
    if (del) store.deliverables = del.deliverables;
    if (tl) store.timeline = tl.events;
    await loadExtras(project, seq);
    store.error = null;
    if (store.graph) await loadGraph();
    if (store.overview) await loadOverview();
  } catch (e) {
    if (seq !== boardSeq) return;
    store.error = describe(e);
  } finally {
    if (seq === boardSeq) {
      if (!quiet) store.loading = false;
      render();
    }
  }
}
var extrasSeq = 0;
async function loadExtras(project, boardToken) {
  const seq = ++extrasSeq;
  const [att, nt, lp, lk] = await Promise.allSettled([
    getAttachments(project),
    getNotifications(project),
    getLoop(project),
    getLocks(project)
  ]);
  if (seq !== extrasSeq || boardToken !== boardSeq || store.projectId !== project) return;
  const failed = [];
  if (att.status === "fulfilled") store.attachments = att.value.attachments;
  else failed.push(att.reason);
  if (nt.status === "fulfilled") store.notifications = nt.value.notifications;
  else failed.push(nt.reason);
  if (lp.status === "fulfilled") store.loop = lp.value.loop;
  else failed.push(lp.reason);
  store.locks = lk.status === "fulfilled" ? lk.value.locks ?? [] : [];
  if (failed.length) {
    const message = describe(failed[0]);
    store.error = message;
    showToast(view, message);
  }
}
async function selectProject(slug) {
  if (store.projectId === slug) return;
  boardSeq++;
  resetBoard(store, slug);
  saveProject(slug);
  saveUi(store);
  render();
  syncEvents();
  if (slug) await loadBoard();
}
async function loadProjects() {
  try {
    const { projects } = await getProjects();
    setProjects(store, projects);
    const wanted = store.projectId ?? readSavedProject();
    const pick2 = projects.find((x) => x.slug === wanted)?.slug ?? projects[0]?.slug ?? null;
    if (store.projectId === pick2) render();
    else await selectProject(pick2);
  } catch (e) {
    store.error = `projects: ${describe(e)}`;
    render();
  }
}
async function withPending(key, task) {
  store.pending.add(key);
  render();
  try {
    await task();
    store.error = null;
    return true;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    await loadBoard();
    return false;
  } finally {
    store.pending.delete(key);
    render();
  }
}
function cardOf(key) {
  const card = store.cards[key];
  if (!card) return null;
  const { projectId, id } = parseKey(key);
  if (projectId !== store.projectId || card.projectId !== store.projectId) return null;
  return { card, projectId, id };
}
async function doAddCard(columnId, title) {
  const project = store.projectId;
  if (!project) {
    showToast(view, "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3092\u9078\u3093\u3067\u304F\u3060\u3055\u3044");
    return false;
  }
  try {
    const { card } = await createCard({ project, title, columnId });
    if (card.projectId !== project) {
      setProjects(store, (await getProjects()).projects);
      await selectProject(card.projectId);
      showToast(view, `#${card.id} \u3092 ${card.projectId} \u306B\u8FFD\u52A0`);
      return true;
    }
    if (upsertCard(store, card)) {
      store.error = null;
      render();
    } else await loadBoard();
    return true;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    render();
    return false;
  }
}
async function doMove(key, columnId) {
  const cur = cardOf(key);
  if (!cur) {
    showToast(view, "\u5225\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306E\u30AB\u30FC\u30C9\u3067\u3059\u3002\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u307E\u3059\u3002");
    await loadBoard();
    return;
  }
  const { card, projectId, id } = cur;
  applyLocalMove(store, key, columnId);
  await withPending(key, async () => {
    const { card: saved } = await moveCard(projectId, id, { columnId, version: card.version });
    upsertCard(store, saved);
  });
}
async function doEdit(key) {
  const cur = cardOf(key);
  if (!cur) {
    showToast(view, "\u5225\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306E\u30AB\u30FC\u30C9\u3067\u3059\u3002\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u307E\u3059\u3002");
    await loadBoard();
    return;
  }
  const { card, projectId, id } = cur;
  const next = window.prompt("\u30BF\u30A4\u30C8\u30EB", card.title);
  if (next === null) return;
  const title = next.trim();
  if (!title || title === card.title) return;
  await withPending(key, async () => {
    const { card: saved } = await patchCard(projectId, id, { title, version: card.version });
    upsertCard(store, saved);
  });
}
async function doDelete(key) {
  const cur = cardOf(key);
  if (!cur) {
    showToast(view, "\u5225\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306E\u30AB\u30FC\u30C9\u3067\u3059\u3002\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u307E\u3059\u3002");
    await loadBoard();
    return;
  }
  const { card, id } = cur;
  if (!window.confirm(`\u30AB\u30FC\u30C9 #${id}\u300C${card.title}\u300D\u3092\u524A\u9664\u3059\u308B\uFF1F`)) return;
  scheduleDelete(key, card, UNDO_MS);
  render();
  showToast(view, `\u30AB\u30FC\u30C9 #${id}\u300C${card.title}\u300D\u3092\u524A\u9664`, () => undoDelete(key));
}
async function doDeleteMany(keys) {
  const live = [];
  for (const key of keys) {
    const cur = cardOf(key);
    if (cur) live.push({ key, card: cur.card });
  }
  if (live.length === 0) {
    showToast(view, "\u5225\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306E\u30AB\u30FC\u30C9\u3067\u3059\u3002\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u307E\u3059\u3002");
    await loadBoard();
    return;
  }
  if (!window.confirm(`\u30AB\u30FC\u30C9 ${live.length} \u4EF6\u3092\u524A\u9664\u3059\u308B\uFF1F`)) return;
  for (const { key, card } of live) scheduleDelete(key, card, 0);
  store.selection = /* @__PURE__ */ new Set();
  render();
  showToast(view, `${live.length} \u4EF6\u306E\u30AB\u30FC\u30C9\u3092\u524A\u9664`);
}
async function doSave(key, patch) {
  const cur = cardOf(key);
  if (!cur) {
    showToast(view, "\u5225\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306E\u30AB\u30FC\u30C9\u3067\u3059\u3002\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u307E\u3059\u3002");
    await loadBoard();
    return false;
  }
  const { card, projectId, id } = cur;
  let ok = false;
  await withPending(key, async () => {
    const { card: saved } = await patchCard(projectId, id, { ...patch, version: card.version });
    upsertCard(store, saved);
    ok = true;
  });
  if (ok) await loadBoard();
  return ok;
}
var VERDICT_LABELS = VERDICTS.map((v) => v.label);
var cardChain = /* @__PURE__ */ new Map();
function afterCardSave(key, task) {
  const prev = cardChain.get(key) ?? Promise.resolve();
  const next = prev.catch(() => void 0).then(task);
  cardChain.set(key, next);
  void next.finally(() => {
    if (cardChain.get(key) === next) cardChain.delete(key);
  });
  return next;
}
function doVerdict(key, label) {
  void afterCardSave(key, async () => {
    const cur = cardOf(key);
    if (!cur) {
      await loadBoard();
      return;
    }
    const labels = (cur.card.labels ?? []).filter((l) => !VERDICT_LABELS.includes(l));
    if (label) labels.push(label);
    await doSave(key, { labels });
  });
}
function doComment(key, body) {
  void afterCardSave(key, async () => {
    const cur = cardOf(key);
    if (!cur) {
      await loadBoard();
      return;
    }
    if ((cur.card.body ?? "") === body) return;
    cur.card.body = body;
    await doSave(key, { body });
  });
}
async function doAddDep(key, toCard, type) {
  const cur = cardOf(key);
  if (!cur) {
    showToast(view, "\u5225\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306E\u30AB\u30FC\u30C9\u3067\u3059\u3002\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u307E\u3059\u3002");
    await loadBoard();
    return false;
  }
  const { projectId, id } = cur;
  if (!store.cards[`${projectId}#${toCard}`]) {
    showToast(view, "\u5BFE\u8C61\u30AB\u30FC\u30C9\u304C\u540C\u3058\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306B\u898B\u3064\u304B\u308A\u307E\u305B\u3093");
    await loadBoard();
    return false;
  }
  try {
    await addDependency({ project: projectId, fromCard: id, toCard, type });
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}
async function doRemoveDep(projectId, from, to, type) {
  if (projectId !== store.projectId) {
    await loadBoard();
    return false;
  }
  try {
    await removeDependency(projectId, from, to, type);
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}
async function doAttachDeliverable(deliverableIds, cardId) {
  const project = store.projectId;
  if (!project) return;
  try {
    await Promise.all(deliverableIds.map((id) => updateDeliverable(project, id, { cardId })));
    store.error = null;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  await loadBoard();
}
async function doDeliverableVerdict(deliverableId, verdict) {
  const project = store.projectId;
  const d = store.deliverables.find((x) => x.id === deliverableId);
  if (!project || !d) return;
  try {
    await updateDeliverable(project, deliverableId, { meta: { ...d.meta ?? {}, verdict } });
    store.error = null;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  await loadBoard();
}
async function doDeliverableComment(deliverableId, comment) {
  const project = store.projectId;
  const d = store.deliverables.find((x) => x.id === deliverableId);
  if (!project || !d) return;
  if (String(d.meta?.userComment ?? "") === comment) return;
  const meta = { ...d.meta ?? {}, userComment: comment };
  d.meta = meta;
  try {
    await updateDeliverable(project, deliverableId, { meta });
    store.error = null;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  await loadBoard();
}
async function doDeliverableArchive(deliverableId, archived) {
  const project = store.projectId;
  const d = store.deliverables.find((x) => x.id === deliverableId);
  if (!project || !d) return;
  try {
    await updateDeliverable(project, deliverableId, { meta: { ...d.meta ?? {}, archived } });
    store.error = null;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  await loadBoard();
}
async function doAddDeliverable(title, cardId) {
  const project = store.projectId;
  if (!project) {
    showToast(view, "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3092\u9078\u3093\u3067\u304F\u3060\u3055\u3044");
    return false;
  }
  if (cardId === null || !store.cards[`${project}#${cardId}`]) {
    showToast(view, "\u5BFE\u8C61\u30AB\u30FC\u30C9\u304C\u540C\u3058\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306B\u898B\u3064\u304B\u308A\u307E\u305B\u3093");
    return false;
  }
  try {
    await createDeliverable({ project, title, cardId });
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}
async function doDeleteDeliverable(projectId, id) {
  if (projectId !== store.projectId) {
    await loadBoard();
    return false;
  }
  try {
    await deleteDeliverable(projectId, id);
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}
async function doCreateProject(name) {
  try {
    const { project } = await createProject({ name });
    const { projects } = await getProjects();
    setProjects(store, projects);
    const slug = project.slug ?? project.projectId;
    await selectProject(slug);
    return true;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    render();
    return false;
  }
}
async function doDeleteProject(slug) {
  const p2 = store.projects.find((x) => x.slug === slug);
  const name = p2?.name || slug;
  const cards = store.projectId === slug ? Object.keys(store.cards).length : null;
  const deliv = store.projectId === slug ? store.deliverables.length : null;
  const stuff = [
    cards === null ? null : `\u30AB\u30FC\u30C9 ${cards} \u679A`,
    deliv === null ? null : `\u6210\u679C\u7269 ${deliv} \u4EF6`
  ].filter(Boolean).join("\u30FB");
  const typed = window.prompt(
    `\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u300C${name}\u300D(${slug}) \u3092\u524A\u9664\u3059\u308B\u3002${stuff ? `${stuff}\u3082\u4E00\u7DD2\u306B\u6D88\u3048\u308B\u3002` : ""}
\u5143\u306B\u623B\u305B\u306A\u3044\u3002\u7D9A\u3051\u308B\u306B\u306F slug \u3092\u5165\u529B\u3057\u3066\u3002`
  );
  if (typed === null) return false;
  if (typed.trim() !== slug) {
    showToast(view, "slug \u304C\u4E00\u81F4\u3057\u306A\u3044\u306E\u3067\u524A\u9664\u3057\u306A\u304B\u3063\u305F");
    return false;
  }
  try {
    await deleteProject(slug);
    showToast(view, `\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u300C${name}\u300D\u3092\u524A\u9664\u3057\u305F`);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) {
      store.error = describe(e);
      showToast(view, describe(e));
      render();
      return false;
    }
    showToast(view, `\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u300C${name}\u300D\u306F\u65E2\u306B\u7121\u304B\u3063\u305F`);
  }
  setProjects(store, store.projects.filter((x) => x.slug !== slug));
  try {
    const { projects } = await getProjects();
    setProjects(store, projects);
    if (projects.some((x) => x.slug === store.projectId)) render();
    else await selectProject(projects[0]?.slug ?? null);
  } catch (e) {
    if (!store.projects.some((x) => x.slug === store.projectId)) await selectProject(null);
    store.error = `projects: ${describe(e)}`;
    render();
  }
  return true;
}
var searchSeq = 0;
var searchTimer;
async function runSearch(q) {
  const all = store.searchAll;
  const board = store.projectId;
  if (!all && !board) return;
  const seq = ++searchSeq;
  try {
    const { hits } = await searchBoard(all ? null : board, q, all ? 50 : 20);
    if (seq !== searchSeq || store.searchAll !== all || store.projectId !== board || store.q !== q) return;
    store.hits = hits;
  } catch (e) {
    if (seq !== searchSeq) return;
    store.hits = null;
    store.error = describe(e);
    showToast(view, describe(e));
  }
  render();
}
function onSearchInput(q) {
  store.q = q;
  if (searchTimer) clearTimeout(searchTimer);
  if (!q.trim()) {
    store.hits = null;
    searchSeq++;
    render();
    return;
  }
  searchTimer = setTimeout(() => {
    void runSearch(q);
  }, 200);
}
function onCloseSearch() {
  searchSeq++;
  store.hits = null;
  render();
}
function openCardId(projectId, id) {
  const key = projectId ? cardKey(projectId, id) : null;
  if (!key || !store.cards[key]) {
    showToast(view, `\u30AB\u30FC\u30C9 #${id} \u306F\u3053\u306E\u30DC\u30FC\u30C9\u306B\u7121\u3044`);
    return;
  }
  detail.open(key);
}
async function openHit(hit) {
  if (hit.projectId !== store.projectId) await selectProject(hit.projectId);
  store.hits = null;
  render();
  if (hit.type === "card") openCardId(hit.projectId, hit.id);
}
function onToggleSearchAll() {
  store.searchAll = !store.searchAll;
  if (store.q.trim()) void runSearch(store.q);
  else render();
}
async function loadOverview() {
  try {
    store.overviewRows = (await getOverview()).projects;
    store.error = null;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  render();
}
async function loadGraph() {
  const project = store.projectId;
  if (!project) return;
  try {
    const layout = await getGraph(project);
    if (store.projectId !== project) return;
    store.graphLayout = layout;
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
  }
  render();
}
var lastSideTab = "notifications";
function openPane(pane) {
  store.pane = store.pane === pane ? "none" : pane;
  if (store.pane !== "none") lastSideTab = store.pane;
  saveUi(store);
  render();
}
async function doEditColumn(columnId, patch) {
  const project = store.projectId;
  if (!project) {
    showToast(view, "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3092\u9078\u3093\u3067\u304F\u3060\u3055\u3044");
    return "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u672A\u9078\u629E";
  }
  try {
    const { column } = await patchColumn(project, columnId, patch);
    if (store.projectId === project) {
      store.columns[column.id] = column;
      store.error = null;
      render();
    }
    return null;
  } catch (e) {
    const message = describe(e);
    store.error = message;
    showToast(view, message);
    render();
    return message;
  }
}
async function doLoop(action) {
  const project = store.projectId;
  if (!project) return;
  let loop;
  let next = null;
  try {
    if (action === "start") loop = (await startLoop(project)).loop;
    else if (action === "stop") loop = (await stopLoop(project)).loop;
    else {
      const res = await tickLoop(project);
      loop = res.loop;
      next = res.nextCard;
    }
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    render();
    return;
  }
  if (store.projectId !== project) return;
  store.loop = { ...loop, nextTickAt: null };
  store.error = null;
  if (next) upsertCard(store, next);
  if (action === "tick") showToast(view, next ? `\u6B21\u306F #${next.id} ${next.title}` : loop.haltReason ?? "ready \u306A\u30AB\u30FC\u30C9\u304C\u7121\u3057");
  render();
  if (action === "tick") await loadBoard();
}
async function doUpload(key, file) {
  const cur = cardOf(key);
  if (!cur) {
    showToast(view, "\u5225\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306E\u30AB\u30FC\u30C9\u3067\u3059\u3002\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u307E\u3059\u3002");
    await loadBoard();
    return false;
  }
  try {
    await uploadAttachment(cur.projectId, { cardId: cur.id }, file.name, file);
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}
async function doUploadEvidence(key, file) {
  const cur = cardOf(key);
  if (!cur) {
    showToast(view, "\u5225\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306E\u30AB\u30FC\u30C9\u3067\u3059\u3002\u518D\u8AAD\u307F\u8FBC\u307F\u3057\u307E\u3059\u3002");
    await loadBoard();
    return false;
  }
  try {
    const { attachment } = await uploadAttachment(cur.projectId, { cardId: cur.id }, file.name, file);
    await createDeliverable({ project: cur.projectId, title: file.name, ref: attachment.src, cardId: cur.id });
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}
async function doUploadDeliverable(deliverableId, file) {
  const project = store.projectId;
  if (!project) {
    showToast(view, "\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u3092\u9078\u3093\u3067\u304F\u3060\u3055\u3044");
    return false;
  }
  try {
    await uploadAttachment(project, { deliverableId }, file.name, file);
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}
async function doDeleteAttachment(projectId, id) {
  if (projectId !== store.projectId) {
    await loadBoard();
    return false;
  }
  try {
    await deleteAttachment(projectId, id);
  } catch (e) {
    store.error = describe(e);
    showToast(view, describe(e));
    return false;
  }
  await loadBoard();
  return true;
}
var events = null;
var eventsProject = null;
function syncEvents() {
  const want = (store.deliv || store.pane === "events") && store.projectId ? store.projectId : null;
  if (events && eventsProject === want) return;
  events?.close();
  events = null;
  eventsProject = want;
  if (!want) return;
  events = openEvents(
    want,
    () => {
      if (store.projectId === want) loadBoardSoon();
    },
    () => {
      events = null;
      eventsProject = null;
      showToast(view, "\u30EA\u30A2\u30EB\u30BF\u30A4\u30E0\u63A5\u7D9A\u304C\u5207\u308C\u305F\u306E\u3067\u30DD\u30FC\u30EA\u30F3\u30B0\u8868\u793A\u306B\u5207\u308A\u66FF\u3048\u307E\u3059");
    }
  );
}
var view = mount(root, {
  onProject: (slug) => {
    store.overview = false;
    void selectProject(slug || null);
    saveUi(store);
  },
  onCreateProject: doCreateProject,
  onDeleteProject: (slug) => {
    void doDeleteProject(slug);
  },
  onAddCard: doAddCard,
  onMove: (key, columnId) => {
    void doMove(key, columnId);
  },
  onEdit: (key) => {
    void doEdit(key);
  },
  onDelete: (key) => {
    void doDelete(key);
  },
  onSelect: (keys) => {
    store.selection = new Set(keys);
    render();
  },
  onDeleteMany: (keys) => {
    void doDeleteMany(keys);
  },
  onSetPriority: (key, priority) => {
    void doSave(key, { priority });
  },
  onOpen: (key) => detail.open(key),
  // #61: 焦点の面は全面。開いているペインが右端を覆ったままにしない。
  onToggleFocus: () => {
    store.focus = !store.focus;
    if (store.focus) store.pane = "none";
    render();
  },
  onToggleDone: () => {
    store.doneOpen = !store.doneOpen;
    saveUi(store);
    render();
  },
  onStaleDays: (days) => {
    store.staleDays = clampStale(days);
    saveUi(store);
    render();
  },
  onDelSort: (sort) => {
    store.delSort = sort;
    store.delCol = "";
    saveUi(store);
    render();
  },
  onDelCol: (col) => {
    if (store.delCol === col) store.delColDir = store.delColDir === "asc" ? "desc" : "asc";
    else {
      store.delCol = col;
      store.delColDir = "asc";
    }
    saveUi(store);
    render();
  },
  // ドラッグを離した時とキーで動かした時だけ呼ばれる（pointermove では呼ばない）。
  onDelivWidth: () => saveUi(store),
  onDelivHeight: () => saveUi(store),
  onDeleteDeliverable: (projectId, id) => {
    void doDeleteDeliverable(projectId, id);
  },
  onSearch: (q) => onSearchInput(q),
  onCloseSearch,
  onOpenCard: (id) => openCardId(store.projectId, id),
  onOpenHit: (hit) => {
    void openHit(hit);
  },
  onToggleSearchAll,
  onToggleGantt: () => {
    store.gantt = !store.gantt;
    if (store.gantt) {
      store.overview = false;
      store.graph = false;
      store.pane = "none";
    }
    saveUi(store);
    render();
  },
  onGanttScale: (scale) => {
    store.ganttScale = scale;
    render();
  },
  onTogglePane: (pane) => openPane(pane),
  onToggleOverview: () => {
    store.overview = !store.overview;
    if (store.overview) {
      store.pane = "none";
      store.gantt = false;
    }
    saveUi(store);
    if (store.overview) void loadOverview();
    else render();
  },
  onToggleGraph: () => {
    store.graph = !store.graph;
    if (store.graph) {
      store.overview = false;
      store.gantt = false;
      store.pane = "none";
    }
    saveUi(store);
    render();
    if (store.graph) void loadGraph();
  },
  onEditColumn: (columnId, patch) => doEditColumn(columnId, patch),
  onLoop: (action) => {
    void doLoop(action);
  },
  onSideTab: (tab) => {
    store.pane = tab;
    lastSideTab = tab;
    saveUi(store);
    syncEvents();
    render();
  },
  onToggleSide: () => {
    store.pane = store.pane !== "none" ? "none" : lastSideTab;
    saveUi(store);
    syncEvents();
    render();
  },
  onToggleBoard: () => {
    store.overview = false;
    store.graph = false;
    store.gantt = false;
    store.deliv = false;
    store.focus = false;
    saveUi(store);
    syncEvents();
    render();
  },
  onToggleDeliv: () => {
    store.deliv = !store.deliv;
    if (store.deliv) {
      store.overview = false;
      store.graph = false;
      store.gantt = false;
      store.pane = "none";
    }
    saveUi(store);
    syncEvents();
    render();
    if (store.deliv) void loadBoard();
  },
  onDelivFilter: (text) => {
    store.delivFilter = text;
    saveUi(store);
    render();
  },
  onDelivQuery: (text) => {
    store.delivQuery = text;
    saveUi(store);
    render();
  },
  onDelivVerdict: (v) => {
    store.delivVerdict = v;
    if (v === "all") store.delivArchiveOnly = false;
    saveUi(store);
    render();
  },
  onToggleDelivArchive: () => {
    store.delivArchiveOnly = !store.delivArchiveOnly;
    saveUi(store);
    render();
  },
  onDelivMode: (mode) => {
    store.delivMode = mode;
    saveDelivMode(mode);
    render();
  },
  onDelivThumbSize: (n) => {
    store.delivThumbSize = clampDelivThumb(n);
    saveDelivThumbSize(store.delivThumbSize);
    view.delivThumbs.style.setProperty("--rv-tw", store.delivThumbSize + "px");
  },
  onVerdict: (key, label) => doVerdict(key, label),
  onComment: doComment,
  onAttachDeliverable: (deliverableIds, cardId) => {
    void doAttachDeliverable(deliverableIds, cardId);
  },
  onDeliverableVerdict: (deliverableId, verdict) => {
    void doDeliverableVerdict(deliverableId, verdict);
  },
  onDeliverableComment: (deliverableId, comment) => {
    void doDeliverableComment(deliverableId, comment);
  },
  onDeliverableArchive: (deliverableId, archived) => {
    void doDeliverableArchive(deliverableId, archived);
  },
  onToggleFocusQuery: (on) => {
    store.qFocus = on;
    render();
  }
});
var detail = mountDetail(root, {
  onSave: doSave,
  onSaveHandover: (key, handover) => {
    void afterCardSave(key, async () => {
      const cur = cardOf(key);
      if (!cur) {
        await loadBoard();
        return;
      }
      if ((cur.card.handover ?? "") === handover) return;
      await doSave(key, { handover });
    });
  },
  onAddDep: doAddDep,
  onRemoveDep: (projectId, from, to, type) => doRemoveDep(projectId, from, to, type),
  onAddDeliverable: doAddDeliverable,
  onDeleteDeliverable: doDeleteDeliverable,
  onMove: (key, columnId) => {
    void doMove(key, columnId);
  },
  onDelete: (key) => {
    void doDelete(key);
  },
  onUploadAttachment: (key, file) => doUpload(key, file),
  onUploadEvidence: (key, file) => doUploadEvidence(key, file),
  onDeleteAttachment: (projectId, id) => doDeleteAttachment(projectId, id),
  onUploadDeliverableAttachment: (deliverableId, file) => doUploadDeliverable(deliverableId, file),
  onSessions: (projectId) => getSessions(projectId).then((r) => r.sessions),
  notify: (message) => showToast(view, message)
});
installKeys({
  selected: () => [...store.selection],
  onSelect: (keys) => {
    store.selection = new Set(keys);
    render();
  },
  onOpen: (key) => detail.open(key),
  doingFirst: () => {
    const id = store.columnOrder.find((c) => store.columns[c]?.kind === "doing");
    const card = id === void 0 ? void 0 : cardsInColumn(store, id)[0];
    return card ? cardKey(card.projectId, card.id) : null;
  }
});
view.delivThumb.value = String(store.delivThumbSize);
view.delivThumbs.style.setProperty("--rv-tw", store.delivThumbSize + "px");
var SCROLLERS = ".rv-main,.rv-cards,.rv-ev,.board,.cards";
var renderPending = false;
function holdRender() {
  const active = document.activeElement;
  if (active instanceof HTMLInputElement && active.classList.contains("rv-body")) return true;
  return document.querySelector("dialog[open]") !== null;
}
function flushRender() {
  if (!renderPending || holdRender()) return;
  render();
}
function render() {
  renderPending = false;
  if (holdRender()) {
    renderPending = true;
    return;
  }
  const keep = [...document.querySelectorAll(SCROLLERS)];
  const tops = keep.map((n) => n.scrollTop);
  const y = window.scrollY;
  renderView(view, store);
  detail.render(store, store.projects);
  keep.forEach((n, i) => {
    if (n.scrollTop !== tops[i]) n.scrollTop = tops[i];
  });
  if (window.scrollY !== y) window.scrollTo(window.scrollX, y);
}
document.addEventListener("focusout", (ev) => {
  if (ev.target instanceof HTMLElement && ev.target.classList.contains("rv-body")) setTimeout(flushRender, 0);
});
document.addEventListener("close", () => setTimeout(flushRender, 0), true);
async function boot() {
  render();
  await Promise.allSettled([loadMeta(), loadProjects()]);
  if (store.projectId) {
    switch (savedUi.view) {
      case "deliv":
        store.deliv = true;
        syncEvents();
        render();
        void loadBoard();
        break;
      case "overview":
        store.overview = true;
        store.pane = "none";
        render();
        void loadOverview();
        break;
      case "graph":
        store.graph = true;
        store.pane = "none";
        render();
        void loadGraph();
        break;
      case "gantt":
        store.gantt = true;
        store.pane = "none";
        render();
        break;
      default:
        break;
    }
  }
  saveUi(store);
}
void boot();
setInterval(() => {
  if (!document.hidden) void loadBoard(true);
}, POLL_MS);
setInterval(() => {
  if (document.hidden || !store.loop) return;
  view.loopText.textContent = loopBarText(store.loop);
}, 1e3);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  void loadBoard(true);
});
window.addEventListener("focus", () => {
  void loadBoard(true);
});
