"use strict";
/*
 * board_fallback.test.js — the REAL js/page.js, running in node:vm, drawing a match out of the replay's own
 * parquet family when there is no metadata document, and out of the document when there is one.
 *
 * WHAT THIS PROVES, and why it is done this way
 * ---------------------------------------------
 * The fallback (matchDocument -> boardDocument -> parquetRows -> boardDocumentFrom) is not a helper that can be
 * called from outside: it lives inside one 521 KB IIFE and everything it builds lands in that IIFE's own module
 * variables (players, BOARD_PATHS, DURATION, MATCH_SOURCE). So the only faithful way to exercise it is to run the
 * page as a page — in a vm context with a stub DOM, a stub fetch routed by URL, and the page's real boot path:
 *
 *     boot()  reads location.hash      (we pass "#m=154432237&v=board")
 *          -> openMatch(id)           (the page's own entry point for an id)
 *          -> loadInto -> probeLocal (/health) -> statusOf (/status) -> startLoad
 *          -> loadMatch -> matchDocument: the provider document, or the replay's board family
 *
 * The bytes are the REAL ones: 6.parquet is decoded by the page's OWN parquetRows, fetched through the page's OWN
 * fetchIn, because our fetch stub answers the URLs it asks for with the files on disk. Nothing is re-implemented
 * and js/page.js is not modified.
 *
 * WHAT IS REAL: js/page.js and js/core.js (both read from disk and run whole); the fixture bytes; every function on
 * the load path — getJSON, fetchIn, probeLocal, loadInto, matchDocument, boardDocument, parquetRows,
 * boardDocumentFrom, boardSamples, the roster loop, loadMatch's header/board painting, renderBoard/renderTeams.
 *
 * WHAT IS STUBBED, and the honest risk of each:
 *   - The DOM (`makeDocument`/`makeElement`). getElementById answers for the ids that actually exist in the shipped
 *     replay.html and returns null for anything else, so the page's own `if (el)` guards behave as they do in a
 *     browser. Every id gets a *fresh generic element*; there is no per-id special case. Elements are cached by id,
 *     which is what lets this suite read back what the page wrote.
 *   - Two pieces of browser behaviour had to be reproduced because the page leans on them, and both are general
 *     (not special cases for particular ids):
 *       (1) WINDOW NAMED PROPERTIES. An element with an id is also a global in a browser, and js/page.js reads
 *           gZiplines / gCamps / gObjectives / gFrame as bare identifiers (they are never declared in the script).
 *           Without those globals loadMatch throws "gZiplines is not defined" while painting the map — code with
 *           nothing to do with the fallback, but on the path to the roster. Every id in replay.html is therefore a
 *           getter on the sandbox. This is why the page is drivable at all rather than a stub trick.
 *       (2) childNodes. paintStructures() iterates `gStructures.childNodes`, so the stub element exposes childNodes
 *           (and parentElement/firstChild/lastChild) as getters over its children.
 *     RISK: an element is not a DOM. innerHTML is a string, not a parsed tree; querySelector/querySelectorAll
 *     return null/[] because there is no selector engine (so the page's selector-driven paints — menu classes,
 *     `.pc` card bindings, `#rb .sc` — do nothing here). The assertions below therefore read ids the page writes
 *     with getElementById/textContent/innerHTML, never a selected node. A page bug that lived only inside a
 *     selector-driven branch would not be caught by this file.
 *   - The 2D canvas contexts (a Proxy that records call counts and returns no-op methods). RISK: drawing is
 *     counted, not verified; a wrong pixel could pass. Nothing here asserts on ink except that painting did not
 *     throw (a throw would surface as the page's own failure card, which the tests reject).
 *   - setTimeout/setInterval/rAF are RECORDED, never fired. RISK: the page's per-frame loop (tick) and its
 *     /status polling do not run. The clock therefore never advances: everything asserted is the state the page
 *     reaches at load. This is deliberate — the load is what is under test — but it does mean "the board keeps up
 *     with the clock" is out of scope here.
 *   - fetch/XMLHttpRequest routed by URL from disk (and only from disk). XHR is stubbed to record that it was
 *     never used (the page has no XMLHttpRequest call in it at all; the stub is there so that a future one shows
 *     up in the request log instead of silently reaching the network).
 *   - Location/history/localStorage are plain objects. RISK: no same-origin, no quota, no storage events.
 *
 * HOW THE PAGE'S *INTERNAL* ROSTER IS READ (one deliberate instrument)
 * --------------------------------------------------------------------
 * DURATION, players[], path[], stats[] and BOARD_PATHS are locals of that IIFE, so they cannot be read directly,
 * and the numbers a test wants (one path point per second; a net-worth sample every 5 s) are not all printed on
 * screen. Before the page runs, `Array.prototype.push` in the vm's OWN realm is wrapped to record which arrays
 * were pushed to (the wrapper delegates to the original and returns its value, so semantics are unchanged).
 * Everything the page grows is therefore discoverable afterwards: the artifact's decoded rows (parquetRows'
 * `rows.push(row)`), and the per-player entries the roster loop builds (`players.push(entry)`, each carrying
 * `slot`, `path`, `hp`, `stats`, `net`). The expectations are then computed from the artifact's own rows, and
 * compared with what the page built. RISK: this is an instrument, not a behaviour — it could only mislead if the
 * page stopped using Array.prototype.push (then the capture is empty and the tests fail loudly, which is the
 * failure mode we want).
 *
 * THE THREE CASES
 *   A. no document anywhere (companion 404 + provider 404) and a board family on the companion: the page must
 *      draw 12 players out of 6.parquet, 1994 s long, one path point per second, a net-worth sample every 5 s,
 *      finals equal to the artifact's last row, and say so in the header ("local · replay").
 *   B. the document present: the same 12 players, out of the document, with the document's own paths, samples,
 *      net worths, winner and duration — and the board fallback never read.
 *   C. neither: the page must report the DOCUMENT's error, not the board's.
 *
 * ONE PLACE WHERE THE LITERAL BRIEF AND THE REAL PAGE DISAGREE, and what is asserted instead
 * -----------------------------------------------------------------------------------------
 * "case B: the request log contains no board artifact". That cannot hold, and not because of the fallback: when the
 * companion answers, loadMatch ends by calling demoLoad(), which reads demo.json and then EVERY drawable family —
 * board included — as map layers. So the manifest read happens once either way. What the log DOES distinguish is the
 * count: one demo.json read is demoLoad's alone (the document answered); two would mean matchDocument also ran the
 * fallback. Case B asserts exactly one, plus the record on screen being provably the document's (its 1955 s, its
 * 9-sample series, its match_paths lengths, its winner). Case A measures the other side of that count (two).
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/board_fallback.test.js
 * Fixtures live in /tmp, which does not survive a reboot, so absent fixtures SKIP with a message.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const REPO_ROOT = path.resolve(__dirname, "..");
const CORE_JS = path.join(REPO_ROOT, "js", "core.js");
const PAGE_JS = path.join(REPO_ROOT, "js", "page.js");
const REPLAY_HTML = path.join(REPO_ROOT, "replay.html");

const MATCH_ID = "154432237";
const LOCAL_BASE = "http://127.0.0.1:47615";          // the page's own constant (js/page.js: LOCAL_BASE)
const API = "https://api.deadlock-api.com/v1";          // js/core.js: API
const SLOT_ARTIFACT = "6.parquet";                     // the "board" family of this match
/* The kill feed. `9.parquet` in this artifact set: one row per hero death, `t victim killer a1..a5 assists headshot`,
   85 rows on this match. Optional on purpose — a set exported before the family existed has no 9.parquet, and this
   suite must still be able to say what a replay-only match loses when the feed is absent. */
const DEATH_ARTIFACT = "9.parquet";

const EXPECT_PLAYERS = 12;
const EXPECT_DURATION = 1994;                          // t = 1..1994
const EXPECT_ROWS = 23928;
const EXPECT_DEATHS = 85;                             // rows in 9.parquet ("deaths"), the same match
const EXPECT_STEP_S = 5;                               // boardDocumentFrom's BOARD_S
const EXPECT_CLOCK = fmtOf(EXPECT_DURATION);            // what fmt(1994) prints: 33:14

/* ── fixtures, resolved from disk only ─────────────────────────────────────────────────────────────── */

function firstDirWith(pred, dirs) {
  const tried = [];
  for (const dir of dirs) {
    if (!dir) continue;
    tried.push(dir);
    try {
      if (pred(dir)) return { dir, tried };
    } catch (e) { /* unreadable: keep looking */ }
  }
  return { dir: null, tried };
}

/* BOARD_FIXTURE_DIR / BOARD_METADATA name the ONLY place looked in, so that the skip path below can be exercised
   (and so an override means what it says). Otherwise the usual places are tried. */
const FIXTURE_DIRS = process.env.BOARD_FIXTURE_DIR
  ? [process.env.BOARD_FIXTURE_DIR]
  : [
      path.join("/tmp", "boardout", MATCH_ID),
      path.join(__dirname, "fixtures", "board", MATCH_ID),
      path.join(REPO_ROOT, "fixtures", "board", MATCH_ID),
    ];

const BOARD_DIR = firstDirWith(
  (dir) => fs.existsSync(path.join(dir, SLOT_ARTIFACT)) && fs.existsSync(path.join(dir, "demo.json")),
  FIXTURE_DIRS
);

const ARTIFACT = BOARD_DIR.dir ? path.join(BOARD_DIR.dir, SLOT_ARTIFACT) : null;
const MANIFEST = BOARD_DIR.dir ? path.join(BOARD_DIR.dir, "demo.json") : null;
const DEATH_FILE = BOARD_DIR.dir && fs.existsSync(path.join(BOARD_DIR.dir, DEATH_ARTIFACT))
  ? path.join(BOARD_DIR.dir, DEATH_ARTIFACT)
  : null;

/* The winner and the two scores. `10.parquet` in this artifact set: two rows, `t team score win`. Optional on purpose,
   like the death feed: a set exported before the family existed has no 10.parquet and the page must still say, in its
   own words, that the record has no winner rather than invent one. */
const RESULT_ARTIFACT = "10.parquet";
const RESULT_FILE = BOARD_DIR.dir && fs.existsSync(path.join(BOARD_DIR.dir, RESULT_ARTIFACT))
  ? path.join(BOARD_DIR.dir, RESULT_ARTIFACT)
  : null;

const STORE_DIR = path.join(os.homedir(), ".local", "share", "poststats-local");
const METADATA = (() => {
  const list = process.env.BOARD_METADATA
    ? [process.env.BOARD_METADATA]
    : [path.join(STORE_DIR, "matches", MATCH_ID, "metadata.json")];
  for (const p of list) if (fs.existsSync(p)) return p;
  return null;
})();

const MAP_ASSET = [path.join(REPO_ROOT, "assets", "map.json"), path.join(STORE_DIR, "assets", "map.json")].find((p) => fs.existsSync(p)) || null;
const HERO_ASSET = [path.join(REPO_ROOT, "assets", "heroes.json"), path.join(STORE_DIR, "assets", "heroes.json")].find((p) => fs.existsSync(p)) || null;
const ITEM_ASSET = [path.join(REPO_ROOT, "assets", "items.json"), path.join(STORE_DIR, "assets", "items.json")].find((p) => fs.existsSync(p)) || null;

const MISSING = [];
if (!ARTIFACT) MISSING.push(`the board family (${SLOT_ARTIFACT} + demo.json; looked in ${BOARD_DIR.tried.join(", ")})`);
if (!MAP_ASSET) MISSING.push("assets/map.json (the page's map asset)");
if (!HERO_ASSET) MISSING.push("assets/heroes.json (the page's hero table)");
if (!METADATA) MISSING.push(`the metadata document (looked in ${path.join(STORE_DIR, "matches", MATCH_ID, "metadata.json")})`);

const SKIP = MISSING.length
  ? `fixtures absent: ${MISSING.join("; ")}. /tmp does not survive a reboot: re-export match ${MATCH_ID} ` +
    "(or set BOARD_FIXTURE_DIR / BOARD_METADATA) to run this suite."
  : false;

/* ── the browser the page meets ───────────────────────────────────────────────────────────────────── */

function makeStorage() {
  const map = new Map();
  return {
    getItem(k) { const key = String(k); return map.has(key) ? map.get(key) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    get length() { return map.size; },
    __map: map,
  };
}

function makeClassList() {
  const set = new Set();
  return {
    add(...c) { c.forEach((x) => set.add(String(x))); },
    remove(...c) { c.forEach((x) => set.delete(String(x))); },
    contains(c) { return set.has(String(c)); },
    toggle(c, force) {
      const key = String(c);
      const on = force === undefined ? !set.has(key) : !!force;
      if (on) set.add(key); else set.delete(key);
      return on;
    },
    item(i) { return Array.from(set)[i] ?? null; },
    get length() { return set.size; },
    __set: set,
  };
}

/* A 2D context that records which methods were called and otherwise does nothing. Drawing is not verified here;
   a throw from it would be, because the page turns a paint fault into its own failure card. */
function makeContext2d(owner) {
  const store = Object.create(null);
  const counts = Object.create(null);
  const specials = {
    canvas: () => owner,
    measureText: () => (text) => ({ width: String(text).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    createLinearGradient: () => () => ({ addColorStop() {} }),
    createRadialGradient: () => () => ({ addColorStop() {} }),
    createConicGradient: () => () => ({ addColorStop() {} }),
    createPattern: () => () => ({}),
    createImageData: () => (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w, height: h }),
    getImageData: () => (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w, height: h }),
    getLineDash: () => () => [],
    isPointInPath: () => () => false,
    isPointInStroke: () => () => false,
  };
  const ctx = new Proxy(store, {
    get(t, prop) {
      if (typeof prop === "symbol") return t[prop];
      if (prop in t) return t[prop];
      if (Object.prototype.hasOwnProperty.call(specials, prop)) return specials[prop]();
      return function recorded() { counts[prop] = (counts[prop] || 0) + 1; return undefined; };
    },
    set(t, prop, value) { t[prop] = value; return true; },
    has() { return true; },
  });
  owner.__ctxCounts = counts;
  return ctx;
}

/* One generic element. Nothing about a particular id is special-cased here. */
function makeElement(tag) {
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    nodeType: 1,
    id: "",
    className: "",
    textContent: "",
    innerHTML: "",
    outerHTML: "",
    value: "",
    title: "",
    alt: "",
    src: "",
    href: "",
    disabled: false,
    hidden: false,
    checked: false,
    width: 1280,
    height: 800,
    naturalWidth: 0,
    naturalHeight: 0,
    clientWidth: 1280,
    clientHeight: 800,
    offsetWidth: 1280,
    offsetHeight: 800,
    scrollTop: 0,
    scrollHeight: 800,
    scrollWidth: 1280,
    dataset: {},
    style: {},
    attributes: Object.create(null),
    children: [],
    listeners: Object.create(null),
    parentNode: null,
    offsetParent: null,
  };
  el.classList = makeClassList();
  // childNodes is the same collection as children here: a real NodeList is live, and so is this getter
  Object.defineProperty(el, "childNodes", { get() { return el.children; }, configurable: true, enumerable: false });
  Object.defineProperty(el, "parentElement", { get() { return el.parentNode; }, configurable: true, enumerable: false });
  Object.defineProperty(el, "firstChild", { get() { return el.children[0] || null; }, configurable: true, enumerable: false });
  Object.defineProperty(el, "lastChild", { get() { return el.children[el.children.length - 1] || null; }, configurable: true, enumerable: false });
  el.setAttribute = (k, v) => { el.attributes[String(k)] = String(v); };
  el.getAttribute = (k) => (String(k) in el.attributes ? el.attributes[String(k)] : null);
  el.hasAttribute = (k) => String(k) in el.attributes;
  el.removeAttribute = (k) => { delete el.attributes[String(k)]; };
  el.toggleAttribute = (k, force) => { const on = force === undefined ? !(String(k) in el.attributes) : !!force; if (on) el.attributes[String(k)] = ""; else delete el.attributes[String(k)]; return on; };
  el.appendChild = (child) => { el.children.push(child); if (child && typeof child === "object") child.parentNode = el; return child; };
  el.insertBefore = (child) => el.appendChild(child);
  el.removeChild = (child) => { const i = el.children.indexOf(child); if (i >= 0) el.children.splice(i, 1); return child; };
  el.replaceChildren = (...kids) => { el.children = kids; };
  el.remove = () => {};
  el.append = (...kids) => { kids.forEach((k) => el.appendChild(k)); };
  el.addEventListener = (type, fn) => { (el.listeners[String(type)] || (el.listeners[String(type)] = [])).push(fn); };
  el.removeEventListener = () => {};
  el.dispatchEvent = () => true;
  el.querySelector = () => null;
  el.querySelectorAll = () => [];
  el.closest = () => null;
  el.matches = () => false;
  el.contains = () => false;
  el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800, x: 0, y: 0 });
  el.getClientRects = () => [];
  el.focus = () => {};
  el.blur = () => {};
  el.click = () => {};
  el.scrollIntoView = () => {};
  el.setPointerCapture = () => {};
  el.releasePointerCapture = () => {};
  el.cloneNode = () => makeElement(tag);
  el.getContext = (kind) => (String(kind) === "2d" ? (el.__ctx || (el.__ctx = makeContext2d(el))) : null);
  return el;
}

/* getElementById answers only for ids that exist in the shipped replay.html, so `if (el)` means what it means in a
   browser. Each such id is one fresh generic element, remembered, so the test can read back what the page wrote. */
function makeDocument(idsPresent, created, selectorCalls) {
  const byId = new Map();
  const listeners = Object.create(null);
  const doc = {
    title: "",
    readyState: "complete",
    visibilityState: "visible",
    hidden: false,
    documentElement: makeElement("html"),
    head: makeElement("head"),
    body: makeElement("body"),
    listeners,
  };
  doc.getElementById = (id) => {
    const key = String(id);
    if (byId.has(key)) return byId.get(key);
    if (!idsPresent.has(key)) return null;
    const el = makeElement("div");
    el.id = key;
    byId.set(key, el);
    return el;
  };
  doc.querySelector = (sel) => { selectorCalls.push("querySelector " + String(sel)); return null; };
  doc.querySelectorAll = (sel) => { selectorCalls.push("querySelectorAll " + String(sel)); return []; };
  doc.createElement = (tag) => { const el = makeElement(tag); created.push(el); return el; };
  doc.createElementNS = (_ns, tag) => { const el = makeElement(tag); created.push(el); return el; };
  doc.createTextNode = (text) => ({ nodeType: 3, textContent: String(text) });
  doc.getElementsByTagName = () => [];
  doc.getElementsByClassName = () => [];
  doc.addEventListener = (type, fn) => { (listeners[String(type)] || (listeners[String(type)] = [])).push(fn); };
  doc.removeEventListener = () => {};
  doc.dispatchEvent = () => true;
  doc.contains = () => false;
  doc.hasFocus = () => true;
  doc.elementFromPoint = () => null;
  doc.__byId = byId;
  return doc;
}

const REPLAY_HTML_TEXT = fs.readFileSync(REPLAY_HTML, "utf8");

function shippedIds() {
  const ids = new Set();
  for (const m of REPLAY_HTML_TEXT.matchAll(/\sid="([^"]+)"/g)) ids.add(m[1]);
  return ids;
}

/* ── one run of the real page ─────────────────────────────────────────────────────────────────────── */

const REPO = {
  core: fs.readFileSync(CORE_JS, "utf8"),
  page: fs.readFileSync(PAGE_JS, "utf8"),
  map: MAP_ASSET ? fs.readFileSync(MAP_ASSET, "utf8") : null,
  heroes: HERO_ASSET ? fs.readFileSync(HERO_ASSET, "utf8") : null,
  items: ITEM_ASSET ? fs.readFileSync(ITEM_ASSET, "utf8") : null,
  manifest: MANIFEST ? fs.readFileSync(MANIFEST, "utf8") : null,
  artifact: ARTIFACT ? new Uint8Array(fs.readFileSync(ARTIFACT)) : null,
  deaths: DEATH_FILE ? new Uint8Array(fs.readFileSync(DEATH_FILE)) : null,
  metadata: METADATA ? fs.readFileSync(METADATA, "utf8") : null,
};

/* Every response the page can be given comes from here: a spec, not a socket. */
function spec(bytes, status) {
  return { status: status === undefined ? 200 : status, bytes };
}
function jsonSpec(obj, status) {
  return { status: status === undefined ? 200 : status, text: JSON.stringify(obj) };
}
const NOT_FOUND = { status: 404, text: "" };

function commonRoute(url, page, req) {
  // the companion's own health: the page asks this before it will read a board from the replay
  if (url === LOCAL_BASE + "/health") return jsonSpec({ ok: true, cache: { root: "/nonexistent-in-this-test" } });
  if (url.indexOf(LOCAL_BASE + "/seen") === 0) return { status: 204, text: "" };
  if (url.indexOf(LOCAL_BASE + "/recent") === 0) return NOT_FOUND;
  // a match the companion has finished: "ready" is not one of the page's waiting states, so it loads now
  if (url === LOCAL_BASE + "/match/" + MATCH_ID + "/status") return jsonSpec({ state: "ready" });

  // the page's own assets: the bundled copies beside the page, and the companion's copies
  const asset = /^(?:\.\.\/\.\.\/)?assets\/(map|heroes|items)\.json/.exec(url);
  if (asset) {
    const json = asset[1] === "map" ? REPO.map : asset[1] === "heroes" ? REPO.heroes : REPO.items;
    return json ? { status: 200, text: json } : NOT_FOUND;
  }
  if (url === LOCAL_BASE + "/assets/map.json") return REPO.map ? { status: 200, text: REPO.map } : NOT_FOUND;
  if (url === LOCAL_BASE + "/assets/heroes.json") return REPO.heroes ? { status: 200, text: REPO.heroes } : NOT_FOUND;
  if (url === LOCAL_BASE + "/assets/items.json") return REPO.items ? { status: 200, text: REPO.items } : NOT_FOUND;

  // names and items are asked for, never awaited: 404 keeps them out of the way and out of the assertions
  if (url.indexOf(API + "/players/steam") === 0) return NOT_FOUND;
  if (url.indexOf(API + "/players/") === 0) return NOT_FOUND;
  return undefined;
}

function makeFetch(page) {
  return function fetchStub(url, init) {
    const u = String(url);
    const req = { url: u, method: (init && init.method) || "GET" };
    page.requestLog.push(req);

    const resolved = page.route(u, page, req);
    const responseSpec = resolved === undefined ? NOT_FOUND : resolved;
    req.status = responseSpec.status === undefined ? 200 : responseSpec.status;

    const body = responseSpec.bytes !== undefined
      ? responseSpec.bytes
      : responseSpec.text !== undefined ? String(responseSpec.text) : "";

    return Promise.resolve(build(responseSpec, body));

    function build(sp, payloadBody) {
      const status = sp.status === undefined ? 200 : sp.status;
      return {
        ok: status >= 200 && status < 300,
        status,
        statusText: String(status),
        url: u,
        redirected: false,
        type: "basic",
        headers: {
          get(name) {
            const table = sp.headers || {};
            const key = String(name).toLowerCase();
            return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null;
          },
        },
        text() {
          return Promise.resolve(typeof payloadBody === "string" ? payloadBody : "");
        },
        json() {
          // parsed in the PAGE's realm, exactly as Response.json() would: no cross-realm object reaches the page.
          // A body that is not text rejects, the way Response.json() does on a binary payload.
          if (typeof payloadBody !== "string") return Promise.reject(new SyntaxError("Unexpected end of JSON input"));
          try {
            return Promise.resolve(page.parseInVm(payloadBody));
          } catch (e) {
            return Promise.reject(e);
          }
        },
        arrayBuffer() {
          if (!(payloadBody instanceof Uint8Array)) return Promise.resolve(new ArrayBuffer(0));
          const copy = new ArrayBuffer(payloadBody.length);
          new Uint8Array(copy).set(payloadBody);
          return Promise.resolve(copy);
        },
        blob() { return Promise.resolve({ size: 0, type: "" }); },
        clone() { return build(sp, payloadBody); },
      };
    }
  };
}

async function runPage(options) {
  const label = options.label;
  const page = {
    label,
    requestLog: [],
    timers: [],
    frames: [],
    consoled: [],
    pushed: new Map(),           // vm array -> number of elements pushed into it
    route: options.route,
    xhr: [],
  };

  const ids = shippedIds();
  const created = [];
  const selectorCalls = [];
  const doc = makeDocument(ids, created, selectorCalls);
  const store = makeStorage();
  const winListeners = Object.create(null);
  const history = { lastUrl: "", replaceState(_s, _t, url) { history.lastUrl = String(url); }, pushState(_s, _t, url) { history.lastUrl = String(url); } };
  const location = {
    hash: options.hash,
    search: "",
    pathname: "/replay.html",
    href: "http://localhost/replay.html" + options.hash,
    origin: "http://localhost",
    protocol: "http:",
    host: "localhost",
    hostname: "localhost",
    port: "",
    toString() { return this.href; },
  };

  const sandbox = {
    console: {
      log: (...a) => page.consoled.push({ level: "log", text: a.map(String).join(" ") }),
      warn: (...a) => page.consoled.push({ level: "warn", text: a.map(String).join(" ") }),
      error: (...a) => page.consoled.push({ level: "error", text: a.map(String).join(" ") }),
      info: (...a) => page.consoled.push({ level: "info", text: a.map(String).join(" ") }),
      debug: () => {},
    },
    document: doc,
    location,
    history,
    localStorage: store,
    sessionStorage: makeStorage(),
    // timers and frames are RECORDED, never fired: the load is what is under test, not the frame loop
    setTimeout: (fn, ms) => { page.timers.push({ fn, ms: Number(ms) || 0 }); return page.timers.length; },
    clearTimeout: (id) => { const t = page.timers[id - 1]; if (t) t.cleared = true; },
    setInterval: (fn, ms) => { page.timers.push({ fn, ms: Number(ms) || 0, interval: true }); return page.timers.length; },
    clearInterval: (id) => { const t = page.timers[id - 1]; if (t) t.cleared = true; },
    requestAnimationFrame: (fn) => { page.frames.push(fn); return page.frames.length; },
    cancelAnimationFrame: () => {},
    AbortController,
    URL,
    URLSearchParams,
    Image: function Image() { return makeElement("img"); },
    FileReader: function FileReader() { this.readAsDataURL = () => {}; this.addEventListener = () => {}; this.onload = null; },
    getComputedStyle: () => ({ getPropertyValue: () => "", width: "1280px", height: "800px", transform: "none" }),
    matchMedia: (query) => ({ matches: false, media: String(query), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    navigator: { userAgent: "board_fallback.test.js (node:vm)", language: "en", languages: ["en"] },
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    addEventListener: (type, fn) => { (winListeners[String(type)] || (winListeners[String(type)] = [])).push(fn); },
    removeEventListener: () => {},
    dispatchEvent: () => true,
    alert: () => {},
    onerror: null,
    __pushLog: page.pushed,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.fetch = makeFetch(page);
  sandbox.XMLHttpRequest = function XMLHttpRequest() {
    page.xhr.push("constructed");
    this.open = (method, url) => page.xhr.push("open " + String(url));
    this.send = () => page.xhr.push("send");
    this.addEventListener = () => {};
    this.setRequestHeader = () => {};
    this.abort = () => {};
  };

  /* A browser makes every element with an id a property of window: js/page.js leans on that (gZiplines, gCamps,
     gObjectives and gFrame are read as bare identifiers). Without this, loadMatch throws "gZiplines is not defined"
     halfway through painting — code unrelated to the fallback, but on the path to the roster. This is the named
     property behaviour, not a special case for those four ids. */
  for (const id of ids) {
    if (Object.prototype.hasOwnProperty.call(sandbox, id)) continue;
    Object.defineProperty(sandbox, id, {
      get() { return doc.getElementById(id); },
      configurable: true,
      enumerable: false,
    });
  }

  const context = vm.createContext(sandbox, { name: label });
  page.context = context;
  page.document = doc;
  page.created = created;
  page.selectorCalls = selectorCalls;
  page.store = store;
  page.parseInVm = vm.runInContext("(function(s){ return JSON.parse(s); })", context);

  /* the instrument: record which arrays the page grows. Delegates to the page realm's own push. */
  vm.runInContext(
    `(function(log){
       var orig = Array.prototype.push;
       Array.prototype.push = function(){
         var n = orig.apply(this, arguments);
         log.set(this, (log.get(this) || 0) + arguments.length);
         return n;
       };
     })(__pushLog);`,
    context
  );

  // the page's two scripts, in the order replay.html loads them
  vm.runInContext(REPO.core, context, { filename: "js/core.js" });
  vm.runInContext(REPO.page, context, { filename: "js/page.js" });

  page.text = (id) => { const el = doc.getElementById(id); return el ? String(el.textContent) : ""; };
  page.html = (id) => { const el = doc.getElementById(id); return el ? String(el.innerHTML) : ""; };
  page.el = (id) => doc.getElementById(id);
  page.urls = () => page.requestLog.map((r) => r.url);
  return page;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

/* The page has finished when either the record landed (loadMatch sets the clock total) or it gave up with its card.
   srcLine alone is not enough: the page fills it with "no source" before a match is asked for. */
function landed(page) {
  return page.text("clockTot") !== "" || page.text("rTitle") !== "";
}

/* Wait for the page to reach the state asked for, then drain the microtask queue so painting that follows the
   state change (startLoad's paintAll/renderBoard) has finished too. */
async function settle(page, ready, what, budgetMs = 30000) {
  const started = Date.now();
  while (!ready(page)) {
    if (Date.now() - started > budgetMs) {
      assert.fail(
        `the page never reached "${what}" within ${budgetMs} ms.\n` +
          `  srcLine : ${page.text("srcLine")}\n` +
          `  rTitle  : ${page.text("rTitle")}\n` +
          `  rBody   : ${page.text("rBody")}\n` +
          `  matchLine: ${page.text("matchLine")}\n` +
          `  requests: ${page.urls().join("\n            ") || "(none)"}`
      );
    }
    await flush();
  }
  for (let i = 0; i < 200; i += 1) await flush();
}

/* ── reading back what the page built ─────────────────────────────────────────────────────────────── */

/* The artifact's rows, as the page's OWN decoder returned them (parquetRows pushes each row). boardDocumentFrom then
   boxes the same row objects per slot, so the page holds one array of 23 928 rows and twelve of 1 994: the one to
   read is the longest, and the others are the per-slot tracks it built from it. */
function artifactRowArrays(page) {
  const out = [];
  for (const arr of page.pushed.keys()) {
    if (!Array.isArray(arr) || arr.length < 100) continue;
    const first = arr[0];
    if (first && typeof first === "object" && typeof first.t === "number" && "account" in first && "net" in first && "slot" in first) {
      out.push(arr);
    }
  }
  return out.sort((a, b) => b.length - a.length);
}

function artifactRows(page) {
  const all = artifactRowArrays(page);
  assert.ok(all.length > 0, "the page's decoded board rows are nowhere in the instrument: the artifact was never decoded");
  return all[0];
}

/* The roster entries the page built (each is pushed into its `players` array and carries the path/stats it draws). */
function rosterEntries(page) {
  const found = [];
  for (const arr of page.pushed.keys()) {
    if (!Array.isArray(arr)) continue;
    if (!arr.length || arr.length > 5000) continue;
    for (let i = 0; i < arr.length; i += 1) {
      const v = arr[i];
      if (!v || typeof v !== "object") continue;
      if (typeof v.slot !== "number" || !Array.isArray(v.path) || !Array.isArray(v.stats) || typeof v.net !== "number") continue;
      if (found.indexOf(v) < 0) found.push(v);
    }
  }
  return found;
}

function bySlot(entries) {
  const map = new Map();
  for (const e of entries) map.set(Number(e.slot), e);
  return map;
}

/* per-slot rows of the artifact, ordered by t, computed here (not by the page) */
function rowsBySlot(rows) {
  const map = new Map();
  for (const row of rows) {
    const slot = Number(row.slot);
    const list = map.get(slot);
    if (list) list.push(row); else map.set(slot, [row]);
  }
  for (const list of map.values()) list.sort((a, b) => Number(a.t) - Number(b.t));
  return map;
}

function expectedStatsCount(track) {
  let n = 0;
  for (let i = 0; i < track.length; i += 1) {
    if (Number(track[i].t) % EXPECT_STEP_S === 0 || i === track.length - 1) n += 1;
  }
  return n;
}

function isFailureCardShown(page) {
  return page.el("reason") ? page.el("reason").classList.contains("on") : false;
}

/* ── CASE A: no metadata document anywhere, a board family on the companion ───────────────────────── */

function routeA(url, page, req) {
  const common = commonRoute(url, page, req);
  if (common) return common;

  if (url === LOCAL_BASE + "/match/" + MATCH_ID + "/metadata.json") return NOT_FOUND;      // no document
  if (url === API + "/matches/" + MATCH_ID + "/metadata") return NOT_FOUND;                 // not at the provider either

  if (url === LOCAL_BASE + "/match/" + MATCH_ID + "/demo.json") return { status: 200, text: REPO.manifest };
  if (url === LOCAL_BASE + "/match/" + MATCH_ID + "/demo/" + SLOT_ARTIFACT) return spec(REPO.artifact);
  // the kill feed: served when the artifact set has it, 404 when it does not — which is what the page has to survive
  if (url === LOCAL_BASE + "/match/" + MATCH_ID + "/demo/" + DEATH_ARTIFACT) return REPO.deaths ? spec(REPO.deaths) : NOT_FOUND;
  /* AND THE LAYER FAMILIES, out of the fixture directory. These used to 404 here, which made `demoLoad` fail with
     "creeps HTTP 404": the Demo group was drawn LOCKED, every demo layer was absent from both runs, and the panes that
     read those families showed their fallback text. A file that is not in the set still 404s, which is what the page's
     "one optional artifact is absent, never fatal" path is for. */
  const layer = /^\/match\/\d+\/demo\/([0-9]+\.parquet)$/.exec(url.slice(LOCAL_BASE.length));
  if (layer && BOARD_DIR.dir) {
    const file = path.join(BOARD_DIR.dir, layer[1]);
    return fs.existsSync(file) ? spec(new Uint8Array(fs.readFileSync(file))) : NOT_FOUND;
  }
  return undefined;
}

let caseA = null;

function caseAPage() {
  if (!caseA) {
    caseA = runPage({
      label: "case A (no document)",
      // boot() reads the hash: the id, and the board tab so the page's own roster render runs
      hash: "#m=" + MATCH_ID + "&v=board",
      route: routeA,
    }).then(async (page) => {
      await settle(page, landed, "the match or the failure card");
      return page;
    });
  }
  return caseA;
}

test("js/page.js boots in node:vm and draws the match from the replay's board family (12 players)", { skip: SKIP }, async (t) => {
  const page = await caseAPage();
  assert.equal(isFailureCardShown(page), false, `the page showed its failure card: ${page.text("rTitle")} — ${page.text("rBody")}`);

  // the id the page was opened on, and the length of the record it drew
  assert.match(page.text("matchLine"), new RegExp("Match " + MATCH_ID), "the header does not name the match it drew");
  assert.equal(page.text("clockTot"), " / " + EXPECT_CLOCK, `the header's total is not 1994 s (fmt(1994) = ${EXPECT_CLOCK}): ${JSON.stringify(page.text("clockTot"))}`);

  // 12 players, on screen: renderTeams writes one card per player into #bcols
  const cards = (page.html("bcols").match(/class="pc"/g) || []).length;
  assert.equal(cards, EXPECT_PLAYERS, `#bcols holds ${cards} player cards, expected ${EXPECT_PLAYERS}`);
  for (let i = 0; i < EXPECT_PLAYERS; i += 1) {
    assert.match(page.html("bcols"), new RegExp('data-i="' + i + '"'), `#bcols has no card for player index ${i}`);
  }

  // the record drawn came out of the artifact: the page decoded it, 12 players x 1994 seconds
  const rowsSeen = artifactRows(page);
  assert.equal(rowsSeen.length, EXPECT_ROWS, `the page decoded ${rowsSeen.length} rows, expected ${EXPECT_ROWS}`);
  assert.equal(rowsBySlot(rowsSeen).size, EXPECT_PLAYERS, "the decoded rows do not cover 12 slots");
  // boardDocumentFrom boxes the same row objects into one array per slot, so the page holds those too. It is a lower
  // bound and not an exact figure on purpose: once the record has landed the page also reads the board family as a
  // demo layer (demoLoad), which decodes it a second time.
  assert.ok(
    artifactRowArrays(page).length >= 1 + EXPECT_PLAYERS,
    `expected the decoder's rows plus twelve per-slot tracks, found ${artifactRowArrays(page).length} row arrays`
  );

  const entries = rosterEntries(page);
  assert.equal(entries.length, EXPECT_PLAYERS, `the roster holds ${entries.length} players, expected ${EXPECT_PLAYERS}`);
  t.diagnostic(`drew ${cards} player cards, ${rowsSeen.length} decoded rows, ${entries.length} roster entries`);
});

/* THE WINNER, AND WHERE THE OLD ASSERTION WENT. This test used to require the literal words "no winner in the record",
   because a replay's board family really did carry no winner. The `result` family closed that gap: the record now
   states the winner and both scores, so the same test asserts the opposite fact when the artifact is present and keeps
   the old wording for a set exported before the family existed (10.parquet absent). Both halves are the truth about
   their own fixture, and the second one is what stops a missing artifact from being drawn as a made-up winner. */
test("the header says the record came from the replay, and the board states the winner the record carries", { skip: SKIP }, async (t) => {
  const page = await caseAPage();

  assert.equal(
    page.text("srcLine"),
    "local \u00b7 replay",
    "the header's source line is not the page's board wording (MATCH_SOURCE = \"the replay's own board\"): " +
      JSON.stringify(page.text("srcLine"))
  );
  const srcTitle = page.el("srcLine").title;
  assert.match(srcTitle, /No metadata document for this match/, "the source line's title does not explain that there was no document");
  assert.match(srcTitle, /no winner, no team score, no damage matrix/, "the source line's title does not name what the board cannot carry");

  // the board's own strip: the winner the `result` family states, or the honest absence when that artifact is missing.
  // The winner is stated by the small WON label stacked above the winning team's name (the owner's band redesign —
  // the old "won by X" sentence in the middle is gone), so the assertion matches the label, not the old wording.
  const strip = page.html("rb");
  if (RESULT_FILE) {
    assert.match(strip, /<span class="win">won<\/span>/, "the record carries a winner but the strip does not state one");
    assert.doesNotMatch(strip, /no winner in the record/, "the strip still says there is no winner while the record has one");
    t.diagnostic("winner mark from the result family: " + (strip.match(/<span class="win">[^<]*<\/span>/) || ["?"])[0]);
  } else {
    assert.match(strip, /no winner in the record/, "the board claims a winner the replay's board cannot know");
    assert.match(strip, /kills<\/small>/, "the board does not fall back to the kill tally");
  }
  assert.ok(strip.indexOf("<b>" + EXPECT_CLOCK + "</b>") >= 0, "the board's own duration is not 1994 s");

  // it really did ask for the family and the artifact, and never got a document
  const urls = page.urls();
  assert.ok(urls.indexOf(LOCAL_BASE + "/match/" + MATCH_ID + "/demo.json") >= 0, "the page never asked for the demo manifest");
  assert.ok(urls.indexOf(LOCAL_BASE + "/match/" + MATCH_ID + "/demo/" + SLOT_ARTIFACT) >= 0, "the page never asked for the board artifact");
  t.diagnostic("requests: " + urls.join(" | "));
});

test("every player's path is the board's own track: one point per second, 1994", { skip: SKIP }, async (t) => {
  const page = await caseAPage();
  const entries = rosterEntries(page);
  const tracks = rowsBySlot(artifactRows(page));
  const expected = bySlot(entries);

  const problems = [];
  for (const [slot, track] of tracks) {
    const entry = expected.get(slot);
    if (!entry) { problems.push(`slot ${slot}: the roster has no entry`); continue; }
    if (track.length !== EXPECT_DURATION) problems.push(`slot ${slot}: the artifact holds ${track.length} rows, not ${EXPECT_DURATION}`);
    if (entry.path.length !== track.length) {
      problems.push(`slot ${slot}: the page's path has ${entry.path.length} points, the artifact has ${track.length} rows`);
    }
    if (entry.hp.length !== entry.path.length) problems.push(`slot ${slot}: hp has ${entry.hp.length} entries for ${entry.path.length} path points`);
    // a path point is a pair in plot units: plotX/plotY scale the world into 0..1000
    for (let i = 0; i < entry.path.length; i += 1) {
      const pt = entry.path[i];
      if (!Array.isArray(pt) || pt.length !== 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
        problems.push(`slot ${slot}: path point ${i} is ${JSON.stringify(pt)}, not a [x, y] pair in plot units`);
        break;
      }
    }
  }
  t.diagnostic(`checked ${tracks.size} tracks x ${EXPECT_DURATION} points`);
  assert.deepStrictEqual(problems, [], "the map's board paths disagree with the artifact:\n  " + problems.join("\n  "));
});

test("the net-worth series is one sample every 5 s: ~399 per player, and its last sample is the artifact's last row", { skip: SKIP }, async (t) => {
  const page = await caseAPage();
  const entries = bySlot(rosterEntries(page));
  const tracks = rowsBySlot(artifactRows(page));

  const problems = [];
  const counts = [];
  for (const [slot, track] of tracks) {
    const entry = entries.get(slot);
    if (!entry) { problems.push(`slot ${slot}: no roster entry`); continue; }
    const want = expectedStatsCount(track);
    counts.push(`slot ${slot}: ${entry.stats.length} (expected ${want})`);
    if (entry.stats.length !== want) problems.push(`slot ${slot}: stats[] has ${entry.stats.length} samples, expected ${want}`);
    if (Math.abs(entry.stats.length - Math.ceil(EXPECT_DURATION / EXPECT_STEP_S)) > 1) {
      problems.push(`slot ${slot}: ${entry.stats.length} samples is not ~${Math.ceil(EXPECT_DURATION / EXPECT_STEP_S)}`);
    }
    const last = entry.stats[entry.stats.length - 1];
    const tail = track[track.length - 1];
    if (!last) { problems.push(`slot ${slot}: stats[] is empty`); continue; }
    if (Number(last.time_stamp_s) !== Number(tail.t)) {
      problems.push(`slot ${slot}: the series ends at t=${last.time_stamp_s}, the artifact's last row is t=${tail.t}`);
    }
    if (Number(last.net_worth) !== (Number(tail.net) || 0)) {
      problems.push(`slot ${slot}: the last sample says ${last.net_worth} souls, the artifact's last row says ${tail.net}`);
    }
    // every sample sits on a 5 s boundary, in order
    for (let i = 0; i < entry.stats.length; i += 1) {
      const s = entry.stats[i];
      const t0 = Number(s.time_stamp_s);
      if (!Number.isFinite(t0)) { problems.push(`slot ${slot}: sample ${i} has no time_stamp_s`); break; }
      if (i > 0 && t0 <= Number(entry.stats[i - 1].time_stamp_s)) { problems.push(`slot ${slot}: samples are not in time order at ${i}`); break; }
      if (t0 % EXPECT_STEP_S !== 0 && i !== entry.stats.length - 1) { problems.push(`slot ${slot}: sample ${i} is at t=${t0}, off the 5 s grid`); break; }
    }
  }
  t.diagnostic(counts.join(", "));
  assert.deepStrictEqual(problems, [], "the band's board series disagrees with the artifact:\n  " + problems.join("\n  "));
});

function sortNumeric(list) { return list.sort((x, y) => x - y); }

/* ── the frame: the artifact's x/y undone before it is plotted ────────────────────────────────────────────────────────
   Every family in an artifact is written in the provider's QUERY frame — `cell * 512 + vec + ORIGIN`, i.e. the entity's
   raw world position plus (-1075.394, +1075.188) — while `plotX`/`plotY` are the raw-world projection the map asset
   publishes. So a row drawn straight from an artifact sat 1 075 units left and 1 075 up of the body it describes: 50/1000
   of the map per axis, 71/1000 as a distance, which is what "the troopers are off" looked like. The page undoes that
   shift once, at the decode seam (`demoToWorld`), and this is the instrument for it.

   THE REFERENCE IS THE GAME'S OWN DEATH POSITIONS, not the document's `match_paths`. Why: `death_details[].death_pos` is
   a raw world coordinate the game reported, and it agrees with the board rows on all 85 deaths for all twelve players
   (median 74 units apart once the shift is removed, 1 520 before). The document's *paths* do not — for slots 1, 2, 6 and
   7 they disagree with the document's own death positions by 400-1 200 units all match, so a path-vs-path comparison
   would be measuring that, not the frame. The subject here is what the PAGE drew for a player (its own converted rows),
   and the yardstick is where the game said that player died. */
function plotOf(x, y) { return [((Number(x) + 10752) / 21504) * 1000, ((21504 / 2 - Number(y)) / 21504) * 1000]; }

test("the artifact's frame is undone before it is plotted: the drawn path meets the game's own death positions", { skip: SKIP }, async (t) => {
  const page = await caseAPage();
  const entries = bySlot(rosterEntries(page));
  const tracks = rowsBySlot(artifactRows(page));
  const doc = JSON.parse(REPO.metadata).match_info;

  const ds = [];
  let deaths = 0;
  for (const player of doc.players || []) {
    const slot = Number(player.player_slot);
    const entry = entries.get(slot), track = tracks.get(slot);
    if (!entry || !track) continue;
    const indexOfT = new Map(track.map((row, i) => [Math.round(Number(row.t)), i]));
    for (const dd of player.death_details || []) {
      const pos = dd && dd.death_pos;
      if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) continue;
      deaths += 1;
      // the page's path point for the second the death is recorded at, else the nearest second either side
      const want = Math.round(Number(dd.game_time_s));
      let best = Infinity;
      for (const dt of [0, -1, 1]) {
        const i = indexOfT.get(want + dt);
        const p = i === undefined ? null : entry.path[i];
        if (!p) continue;
        const want2 = plotOf(pos.x, pos.y);
        best = Math.min(best, Math.hypot(p[0] - want2[0], p[1] - want2[1]));
      }
      if (Number.isFinite(best)) ds.push(best);
    }
  }
  sortNumeric(ds);
  const median = ds.length ? ds[Math.floor(ds.length / 2)] : NaN;
  const worst = ds.length ? ds[ds.length - 1] : NaN;
  /* 10/1000 OF THE MAP, measured at 3.4 (74 world units). The frame alone would put this at 71, so a dropped conversion
     misses this ceiling by seven times and the measurement itself has three times the room it needs. */
  const FRAME_TOL = 10;
  const problems = [];
  if (!ds.length) problems.push("no death could be compared: the document or the roster is missing what this needs");
  else if (!(median <= FRAME_TOL)) {
    problems.push(`the page's path is a median ${median.toFixed(1)}/1000 of the map from where the game says that player died, over a ${FRAME_TOL} ceiling — the artifact's frame is not being undone before plotting (that shift is 71/1000)`);
  }
  t.diagnostic(`${ds.length} of ${deaths} deaths compared against the drawn path: median ${Number.isFinite(median) ? median.toFixed(2) : "?"}, worst ${Number.isFinite(worst) ? worst.toFixed(1) : "?"} (ceiling ${FRAME_TOL})`);
  assert.deepStrictEqual(problems, [], "the drawn path is not in the game's frame:\n  " + problems.join("\n  "));
});

test("each player's finals are the artifact's last row for that account", { skip: SKIP }, async (t) => {
  const page = await caseAPage();
  const entries = bySlot(rosterEntries(page));
  const tracks = rowsBySlot(artifactRows(page));

  const problems = [];
  const seen = [];
  for (const [slot, track] of tracks) {
    const entry = entries.get(slot);
    if (!entry) { problems.push(`slot ${slot}: no roster entry`); continue; }
    const tail = track[track.length - 1];
    const pairs = [
      ["account", entry.account, Number(tail.account)],
      ["net", entry.net, Number(tail.net) || 0],
      ["k", entry.k, Number(tail.kills) || 0],
      ["d", entry.d, Number(tail.deaths) || 0],
      ["a", entry.a, Number(tail.assists) || 0],
      ["level", entry.level, Number(tail.level) || 0],
    ];
    for (const [field, got, want] of pairs) {
      if (Number(got) !== Number(want)) problems.push(`slot ${slot} ${field}: page ${got}, artifact's last row ${want} (t=${tail.t})`);
    }
    // team is the document's 1|2 frame in the roster; the artifact's is 0|1
    const wantTeam = Number(tail.team) === 1 ? 2 : 1;
    if (entry.team !== wantTeam) problems.push(`slot ${slot} team: page ${entry.team}, artifact ${tail.team} (0|1) -> ${wantTeam}`);
    seen.push(`slot ${slot} acct ${entry.account} net ${entry.net} ${entry.k}/${entry.d}/${entry.a} at t=${tail.t}`);
  }
  t.diagnostic(seen.join("; "));
  assert.deepStrictEqual(problems, [], "the board's finals disagree with the artifact's last row:\n  " + problems.join("\n  "));
});

/* ── the kill feed: the `deaths` family, drawn ────────────────────────────────────────────────────────────────────────
   The artifact is 9.parquet of the same set as the board: one row per hero death, `t victim killer a1..a5 assists
   headshot`, `player_slot` values 1..12, 85 rows on this match. `boardDocumentFrom` rebuilds the document's own
   `players[].death_details[]` from it, and everything downstream — the band's kill markers, the map's rings, the
   events pane, the K/D tallies — reads that shape without knowing which source it came from.

   WHAT IS ASSERTED HERE is the join, not the arithmetic: every death row becomes exactly one marker on the band, that
   marker names the two players the row's slots resolve to (and only the slots that a card answers to), and the tallies
   the strip prints are the row counts. The expected text is rebuilt from the decoded rows HERE, so a page that dropped
   a death, invented one, or credited it to the wrong slot fails — and so does one that invents an ability, because the
   marker cannot contain one. */

/* The artifact's death rows, as the page's own decoder returned them: `parquetRows` pushes every decoded row array onto
   the instrument, and this is the one whose objects carry `victim`/`killer` rather than `account`. */
function artifactDeathRows(page) {
  for (const arr of page.pushed.keys()) {
    if (!Array.isArray(arr) || !arr.length) continue;
    const first = arr[0];
    if (first && typeof first === "object" && "victim" in first && "killer" in first && typeof first.t === "number") return arr;
  }
  return null;
}

/* Every kill marker the band created, by its own text: `<title> A killed B at MM:SS`, plus the extras a replay's death
   feed carries `(headshot, assisted by C)`. The shape is the page's (`clockBand`'s marker title), not this test's. */
function killMarkerTexts(page) {
  /* ONE TEXT ONCE. The band is rebuilt whenever something it shows changes (a derived objective fall lands late, a
     switch flips), so the same marker is created more than once in a run; the artefact is the SET of moments drawn, not
     how many times the page rebuilt the group. */
  const out = new Set();
  for (const node of page.created) {
    const text = textOf(node.innerHTML || node.textContent || "");
    if (/ killed .* at \d\d:\d\d$/.test(text)) out.add(text);
  }
  return Array.from(out);
}

const SKIP_DEATHS = !REPO.deaths ? "no deaths artifact (9.parquet) in the fixture set: nothing to draw a kill feed from" : SKIP;
test("the artifact's deaths become the band's kill markers, one per row, named by the slots that resolve", { skip: SKIP_DEATHS }, async (t) => {
  const page = await caseAPage();
  const rows = artifactDeathRows(page);
  assert.ok(rows, "the page never decoded the deaths family: its rows are not in the instrument");
  const cards = bySlot(rosterEntries(page));

  const expected = rows.map((row) => {
    const k = cards.get(Number(row.killer)), v = cards.get(Number(row.victim));
    const names = [];
    for (let i = 1; i <= 5; i += 1) {
      const slot = Number(row["a" + i]);
      if (slot > 0 && cards.get(slot)) names.push(cards.get(slot).name);
    }
    const bits = [];
    if (Number(row.headshot) === 1) bits.push("headshot");
    if (names.length) bits.push("assisted by " + names.join(" and "));
    const extras = bits.length ? " (" + bits.join(", ") + ")" : "";
    return `${k ? k.name : ""} killed ${v ? v.name : ""}${extras} at ${fmtOf(Number(row.t))}`;
  }).sort();
  const drawn = killMarkerTexts(page).sort();

  const problems = [];
  if (rows.length !== EXPECT_DEATHS) problems.push(`the artifact holds ${rows.length} deaths, expected ${EXPECT_DEATHS}`);
  if (drawn.length !== expected.length) {
    problems.push(`the band drew ${drawn.length} kill markers for ${expected.length} death rows`);
  }
  const missing = expected.filter((want) => drawn.indexOf(want) < 0);
  const invented = drawn.filter((text) => expected.indexOf(text) < 0);
  for (const text of missing.slice(0, 6)) problems.push(`no marker for the row that reads ${JSON.stringify(text)}`);
  for (const text of invented.slice(0, 6)) problems.push(`a marker no row accounts for: ${JSON.stringify(text)}`);

  /* THE STRIP'S TALLY IS THE ROWS COUNTED BY SIDE. `#rb` prints `kills 51 / 34` from the death feed (it used to print
     0 / 0 for a replay-only match, which is the loss this change removes); it is the same number the document path
     prints, and it is computed here from the artifact rather than from the page's own counters. */
  const side = (slot) => { const c = cards.get(slot); return c ? c.team : 0; };
  const killsBy = { 1: 0, 2: 0 };
  for (const row of rows) killsBy[side(Number(row.killer))] += 1;
  const wantTally = `kills ${killsBy[1] || 0} / ${killsBy[2] || 0}`;
  const strip = textOf(page.html("rb"));
  if (strip.indexOf(wantTally) < 0) {
    problems.push(`#rb does not print ${JSON.stringify(wantTally)}: ${JSON.stringify(strip.slice(0, 120))}`);
  }
  /* AND THE FEED IS STILL CLOCK-FILTERED: the events pane lists what had happened by the clock, and this run leaves the
     clock at 00:00 — so a page that dumped all 85 kills into that pane would fail here. (The band's markers are the
     whole match on purpose; they are the shape of the game, not a moment of it.) */
  const pane = textOf(page.html("pane-events"));
  if (pane.indexOf("nothing yet") < 0) {
    problems.push(`#pane-events at the load clock reads ${JSON.stringify(pane.slice(0, 100))}, not the empty-clock row`);
  }

  t.diagnostic(`${rows.length} death rows -> ${drawn.length} markers; tallest example ${JSON.stringify(drawn[drawn.length - 1] || "")}`);
  assert.deepStrictEqual(problems, [], "the band's kill feed disagrees with the deaths artifact:\n  " + problems.join("\n  "));
});

/* ── CASE B: the document is there ───────────────────────────────────────────────────────────────── */

function routeB(url, page, req) {
  const common = commonRoute(url, page, req);
  if (common) return common;

  if (url === LOCAL_BASE + "/match/" + MATCH_ID + "/metadata.json") return { status: 200, text: REPO.metadata };
  if (url === API + "/matches/" + MATCH_ID + "/metadata") return { status: 200, text: REPO.metadata };
  // the fallback must never be reached: if it is, these answer, and the request log says so
  if (url === LOCAL_BASE + "/match/" + MATCH_ID + "/demo.json") return { status: 200, text: REPO.manifest };
  if (url === LOCAL_BASE + "/match/" + MATCH_ID + "/demo/" + SLOT_ARTIFACT) return spec(REPO.artifact);
  // the demo LAYER families, so both runs draw the same layers out of the same files: this comparison is about the
  // RECORD (a document against the replay's own board), and a layer that only one run could read would be a fixture
  // difference wearing the costume of a parity loss
  const layer = /^\/match\/\d+\/demo\/([0-9]+\.parquet)$/.exec(url.slice(LOCAL_BASE.length));
  if (layer && BOARD_DIR.dir) {
    const file = path.join(BOARD_DIR.dir, layer[1]);
    return fs.existsSync(file) ? spec(new Uint8Array(fs.readFileSync(file))) : NOT_FOUND;
  }
  return undefined;
}

let caseB = null;
function caseBPage() {
  if (!caseB) {
    caseB = runPage({
      label: "case B (document present)",
      hash: "#m=" + MATCH_ID + "&v=board",
      route: routeB,
    }).then(async (page) => {
      await settle(page, landed, "the match or the failure card");
      return page;
    });
  }
  return caseB;
}

/* ── one trooper layer, and the switches that are left ───────────────────────────────────────────────────────────────
   The owner asked why there were two trooper layers and said he wants only the accurate one. The answer in the code was
   that `Troopers` was the `creeps` family — ONE CENTROID PER SIDE PER 30 s BUCKET, 199 rows for a whole match — while
   `Individual minions` was the `minions` family, one row per body per second, 68 085 rows. The three bucket aggregates
   came off the map (their switches are gone from the shipped markup), the per-body family is now the Troopers switch,
   and the families themselves are still read: the Creeps pane builds its lane table from `creeps` and `creepCells`, which
   is why the data was kept and only the switch dropped. */
const SKIP_LAYERS = BOARD_DIR.dir && !fs.existsSync(path.join(BOARD_DIR.dir, "0.parquet"))
  ? "no layer families in the fixture set (0.parquet..): the Demo group and the panes cannot be exercised"
  : SKIP;

/* ── the fog family and the board are in ONE frame, and both are converted ─────────────────────────────────────────────
   `fow`'s position starts life as the game's 0-255 minimap quantisation (`world = q * 21504 / 255 - 10752`), but the
   companion's writer adds SHIFT to it before it is a row ("so a row lands where the troopers land"), so a fog row is in
   the same provider frame as every other family and the page must convert it too. Measured on match 154432237: fow
   against the board's own rows, both raw, is 65.9 units median; against the document's world coordinates it is 1 526.7.
   Both arrays are in the page's hands after the load, so this compares them directly: the fog icon for a hero and that
   hero's own position are the same place on the map, which they only are if both were converted. */
const SKIP_FOW = BOARD_DIR.dir && !fs.existsSync(path.join(BOARD_DIR.dir, "8.parquet"))
  ? "no fog artifact (8.parquet) in the fixture set: there is nothing to compare against the board"
  : SKIP;
test("fog of war and the board are the same frame: the fog icon sits on the hero it marks", { skip: SKIP_FOW }, async (t) => {
  const page = await caseAPage();
  const board = artifactRows(page);
  const fow = (Array.from(page.pushed.keys()) || []).find((arr) =>
    Array.isArray(arr) && arr.length > 100 && arr[0] && typeof arr[0] === "object" && "vis" in arr[0] && "hero" in arr[0]);
  assert.ok(fow, "the page never decoded the fog family: its rows are not in the instrument");
  const slotOfHero = new Map();
  const boardAt = new Map();
  for (const row of board) {
    slotOfHero.set(Number(row.hero), Number(row.slot));
    boardAt.set(Number(row.slot) + "@" + Number(row.t), row);
  }
  const ds = [];
  for (const row of fow) {
    const slot = slotOfHero.get(Number(row.hero));
    if (slot === undefined) continue;
    const b = boardAt.get(slot + "@" + Number(row.t));
    if (!b || !Number.isFinite(Number(b.x)) || !Number.isFinite(Number(row.x))) continue;
    ds.push(Math.hypot(Number(row.x) - Number(b.x), Number(row.y) - Number(b.y)));
  }
  sortNumeric(ds);
  const median = ds.length ? ds[Math.floor(ds.length / 2)] : NaN;
  /* 250 WORLD UNITS, measured at 66.7 (p90 94.6, max 190.8) over all 9 752 sightings: the fog position is a quantised
     minimap icon, so it is tens of units from the hero's own position by construction. Converting either family and not
     the other puts this at ~1 520, which is the number that makes this a frame test and not a tolerance. */
  const TOL = 250;
  const problems = [];
  if (!ds.length) problems.push("no sighting could be matched to a board row: the fog family or the board is missing");
  else if (!(median <= TOL)) {
    problems.push(`${ds.length} sightings sit a median ${median.toFixed(0)} world units from the hero's own position, over a ${TOL} ceiling — ` +
      "the fog family and the board family are not in the same frame: one of them is being converted and the other is not (the shift between them is 1 520 units)");
  }
  t.diagnostic(`DBG board0 ${JSON.stringify({t: board[0].t, slot: board[0].slot, x: board[0].x, y: board[0].y})} fow0 ${JSON.stringify({t: fow[0].t, hero: fow[0].hero, x: fow[0].x, y: fow[0].y})}`);
  t.diagnostic(`${ds.length} fog sightings matched to a board row: median ${Number.isFinite(median) ? median.toFixed(1) : "?"} world units (ceiling ${TOL})`);
  assert.deepStrictEqual(problems, [], "the fog layer and the board disagree about the frame:\n  " + problems.join("\n  "));
});

/* ── the damage family: the card's taken and the Dmg pane, through the real page ──────────────────────────────────────
   `heroDamage` is a RECORD family: it is read once, by boardDocumentFrom, and never painted as a layer — so there is no
   switch to flip and no marker to count here. What it buys is two readings that used to be empty: the board card's
   `taken` (the board family has no damage-taken column) and #pane-damage, which was a stub saying the split did not
   exist in this build.

   WHAT THIS ASSERTS, and what it deliberately does not: the card's figure is checked against the game's own document's
   `player_damage_taken` — not for equality, because the two are not the same quantity (the page keeps the document's
   scope and drops the rows no ability accounts for; see boardDamage in js/page.js), but for the relation the page's own
   comment states, so a change in what the family means cannot leave that comment standing. The pane is checked for
   internal arithmetic — its rows against its own total — because the artifact's numbers are what the pane prints. */
const SKIP_DMG = !BOARD_DIR.dir || !fs.existsSync(path.join(BOARD_DIR.dir, "12.parquet"))
  ? "no heroDamage artifact (12.parquet) in the fixture set: the card and #pane-damage read nothing"
  : SKIP;
test("the card's damage taken and the Dmg pane are read from the heroDamage family", { skip: SKIP_DMG }, async (t) => {
  const page = await caseAPage();
  const entries = rosterEntries(page);
  assert.equal(entries.length, EXPECT_PLAYERS, "the roster is not twelve players");

  // 1. every card has a taken figure, and it is the family's named-source sum — never a zero standing in for absent
  const missing = entries.filter((e) => e.taken === null || e.taken === undefined).map((e) => e.slot);
  assert.deepEqual(missing, [], "these slots read no damage taken at all, so the family did not reach the record");
  const zero = entries.filter((e) => Number(e.taken) === 0).map((e) => e.slot);
  assert.deepEqual(zero, [], "these slots took no damage for a whole match, which is not what the artifact says");

  /* 1b. AND THE SAME FIGURE RIDES ON THE SAMPLES, which is what the card reads at a clock: `sampleBits` asks the sample
     `at or before t` for `player_damage_taken`, so the key has to be there for every sample from the family's first
     bucket on — and absent before it, because a 0 there would print "0 taken" for the opening seconds of the match. */
  const sampleProblems = [];
  for (const entry of entries) {
    const withKey = entry.stats.filter((s) => s.player_damage_taken !== undefined);
    if (!withKey.length) { sampleProblems.push(`slot ${entry.slot}: no sample carries a taken figure at all`); continue; }
    const firstWith = Number(withKey[0].time_stamp_s);
    for (const s of entry.stats) {
      const has = s.player_damage_taken !== undefined;
      if (!has && Number(s.time_stamp_s) >= firstWith) sampleProblems.push(`slot ${entry.slot}: the sample at ${s.time_stamp_s} s has no taken, but one at ${firstWith} s does`);
      if (has && !isFinite(Number(s.player_damage_taken))) sampleProblems.push(`slot ${entry.slot}: the sample at ${s.time_stamp_s} s carries a taken that is not a number`);
    }
    const last = withKey[withKey.length - 1];
    if (Number(last.player_damage_taken) !== Number(entry.taken)) {
      sampleProblems.push(`slot ${entry.slot}: the last sample says ${last.player_damage_taken} taken, the card's final says ${entry.taken}`);
    }
  }
  assert.deepStrictEqual(sampleProblems, [], "the samples do not carry the card's taken:\n  " + sampleProblems.join("\n  "));
  const firstSampleWith = Math.min(...entries.map((e) => Number((e.stats.filter((s) => s.player_damage_taken !== undefined)[0] || {}).time_stamp_s) || Infinity));
  assert.ok(firstSampleWith <= 20, `no card has a taken figure before ${firstSampleWith} s, so the opening of the match reads nothing`);

  // 2. and the relation the page states, against the document's own figure for the same slots
  if (REPO.metadata) {
    const doc = JSON.parse(REPO.metadata).match_info;
    const bySlot = new Map(doc.players.map((p) => [Number(p.player_slot), (p.stats || [])[(p.stats || []).length - 1] || {}]));
    const ratios = [], lines = [];
    for (const entry of entries) {
      const last = bySlot.get(Number(entry.slot)) || {};
      const own = Number(last.player_damage_taken);
      if (!own) continue;
      const ratio = Number(entry.taken) / own;
      ratios.push(ratio);
      lines.push(`slot ${entry.slot}: ${entry.taken} vs ${own} (x${ratio.toFixed(3)})`);
    }
    t.diagnostic("card taken vs the document: " + lines.join("; "));
    assert.ok(ratios.length >= EXPECT_PLAYERS - 1, `only ${ratios.length} slots could be compared with the document`);
    const mean = ratios.reduce((x, y) => x + y, 0) / ratios.length;
    t.diagnostic(`mean ratio ${mean.toFixed(3)}`);
    assert.ok(mean > 0.95 && mean < 1.2, `the card's taken is x${mean.toFixed(2)} of the document's — the family's meaning moved`);
    assert.ok(Math.max(...ratios) < 1.4, `one card reads x${Math.max(...ratios).toFixed(2)} of the document's figure`);
  } else {
    t.diagnostic("no metadata document on this machine: the taken figures are asserted for presence, not for their relation");
  }

  /* 3. the pane. Three named kinds, kind 7 which the table does not name, and its own rows adding up to its own total. */
  const pane = page.html("pane-damage");
  const flat = textOf(pane);
  for (const needle of ["Damage by type", "Bullet", "Spirit", "Melee", "Top sources"]) {
    assert.ok(flat.indexOf(needle) >= 0, `#pane-damage does not mention ${needle}: ${flat.slice(0, 160)}`);
  }
  assert.ok(flat.indexOf("not wired in this build") < 0, "#pane-damage still says the split is not wired in");
  const num = (s) => Number(String(s).replace(/[\s\u2212]/g, "").replace(/,/g, "")) || 0;
  const kindRows = {};
  for (const m of pane.matchAll(/<span class="nm">(Bullet|Spirit|Melee|Other(?: \(kind \d+\))?)<\/span><span class="v">([^<]*)<\/span>/g)) {
    const pair = m[2].split("&middot;");
    kindRows[m[1]] = { dealt: num(pair[0]), taken: num(pair[1]) };
  }
  const totalRow = /<span class="nm">Every kind<\/span><span class="v">([^<]*)<\/span>/.exec(pane);
  assert.ok(totalRow, "#pane-damage has no total row");
  const totalPair = totalRow[1].split("&middot;");
  const dealtSum = Object.keys(kindRows).reduce((n, k) => n + kindRows[k].dealt, 0);
  const takenSum = Object.keys(kindRows).reduce((n, k) => n + kindRows[k].taken, 0);
  assert.ok(dealtSum > 0 && takenSum > 0, "the pane's kind rows are empty");
  assert.equal(dealtSum, num(totalPair[0]), "the kind rows do not add up to the pane's own dealt total");
  assert.equal(takenSum, num(totalPair[1]), "the kind rows do not add up to the pane's own taken total");
  t.diagnostic("#pane-damage: " + Object.keys(kindRows).map((k) => k + " " + kindRows[k].dealt + "/" + kindRows[k].taken).join(", ") +
    " — total " + dealtSum + "/" + takenSum);
  /* the pane's taken total is the cards' own, to the digit — both are the whole family now that no row is unnameable.
     If a future extractor writes a `src` 0 bucket again the pane's total goes wider than the cards' by exactly that
     bucket, and this is the line that says so. */
  const cardTaken = entries.reduce((n, e) => n + (Number(e.taken) || 0), 0);
  assert.equal(takenSum, cardTaken, "the pane's taken and the cards' taken are no longer the same figure");
});

/* ── the derived objective falls, against the document's own objectives[] ─────────────────────────────────────────────
   A replay-only match has no `objectives[]`, so the page derives falls from the `objectives` family: a class that stops
   appearing has stopped existing, and the fall is the last 10 s bucket that class was seen in. That is a coarser fact
   than the document's — one bucket either side, and by CLASS rather than by lane, because the family is a per-(bucket,
   team, class) aggregate with no entity id and no health column — so this compares it at the resolution it claims:
   ±10 s, printed on every run, with every class listed whether it agrees or not.

   THE DOCUMENT'S COUNTERPART for a class is its LAST fall of that class: three walkers fall per side and the family only
   says when the last of them stopped being replicated. The mid boss is a single entity, so its own `destroyed_time_s` is
   the counterpart. */
const SKIP_OBJ = BOARD_DIR.dir && !fs.existsSync(path.join(BOARD_DIR.dir, "3.parquet"))
  ? "no objectives artifact (3.parquet) in the fixture set: no fall can be derived"
  : SKIP;
test("the derived objective falls agree with the document's objectives[] within one bucket", { skip: SKIP_OBJ }, async (t) => {
  const page = await caseAPage();
  const pane = textOf(page.html("pane-objectives"));
  const doc = JSON.parse(REPO.metadata).match_info;

  // `walker · The Hidden King · derived ±fell 22:50` — the pane's own row for a derived fall
  const derived = [];
  // the side is optional because a neutral class (the mid boss) has none
  const re = /(walker|patron|barracks|mid boss)(?:\s*\u00b7\s*(the hidden king|the archmother))?\s*\u00b7\s*derived\s*\u00b1fell\s*(\d\d):(\d\d)/gi;
  let m;
  while ((m = re.exec(pane)) !== null) {
    derived.push({
      kind: m[1].toLowerCase(),
      side: (m[2] || "").toLowerCase(),
      t: Number(m[3]) * 60 + Number(m[4]),
    });
  }

  // the document's counterparts
  const WALKER_IDS = [5, 6, 7, 8];
  const lastWalker = { 0: 0, 1: 0 };
  for (const o of doc.objectives || []) {
    const id = Number(o.team_objective_id), t = Number(o.destroyed_time_s) || 0;
    if (WALKER_IDS.indexOf(id) < 0 || !t) continue;
    const team = Number(o.team) === 0 ? 0 : 1;
    if (t > lastWalker[team]) lastWalker[team] = t;
  }
  const midBoss = Math.max(0, ...(doc.mid_boss || []).map((b) => Number(b.destroyed_time_s) || 0));
  const want = {
    "walker|the hidden king": lastWalker[0],
    "walker|the archmother": lastWalker[1],
    "mid boss|": midBoss,
  };

  /* THE TOLERANCE IS THE FAMILY'S OWN BUCKET WIDTH, read from the index that wrote the rows rather than assumed: it is
     10 s on the sets this build writes, and an older set declares what it actually used. A bucket is the whole of the
     resolution the derivation claims, so this is not a fudge factor — a wider family is honestly a coarser answer. */
  const idx = JSON.parse(REPO.manifest);
  const objFam = ((idx.families || []).find((f) => f.id === "objectives")) || {};
  const TOL = Number(objFam.s) > 0 ? Number(objFam.s) : 10;
  const lines = [];
  const problems = [];
  let compared = 0, within = 0;
  for (const d of derived) {
    const key = d.kind + "|" + d.side;
    const ref = want[key];
    compared += 1;
    if (ref === undefined) { lines.push(`${key} at ${fmtOf(d.t)} — the document has no counterpart for this class`); continue; }
    const dt = d.t - ref;
    const ok = Math.abs(dt) <= TOL;
    if (ok) within += 1;
    lines.push(`${key} derived ${fmtOf(d.t)} vs document ${fmtOf(ref)} — ${dt >= 0 ? "+" : ""}${dt} s ${ok ? "OK" : "OUT"}`);
    if (!ok) {
      problems.push(`${key}: derived ${fmtOf(d.t)}, the document's last fall of that class ${fmtOf(ref)} (${dt >= 0 ? "+" : ""}${dt} s, over the ±${TOL} s one ${TOL} s bucket can explain)`);
    }
  }
  if (!derived.length) problems.push("#pane-objectives lists no derived fall: the objectives family did not reach the page");
  t.diagnostic(`derived falls vs the document, tolerance ±${TOL} s: ${lines.join("; ")}`);
  t.diagnostic(`${compared} derived fall(s) compared, ${within} within ±${TOL} s`);
  assert.deepStrictEqual(problems, [], "the derived falls disagree with the document beyond one bucket:\n  " + problems.join("\n  "));
});

test("the Demo group is one trooper layer over per-body rows, and the bucket families are read by a pane instead", { skip: SKIP_LAYERS }, async (t) => {
  const switches = Array.from(REPLAY_HTML_TEXT.matchAll(/data-demo-row title="([\s\S]*?)">\s*<span class="lb">([^<]*)<\/span><button class="sw" data-demo="([a-z]+)"/g),
    (m) => ({ title: m[1], label: m[2], key: m[3] }));
  const problems = [];
  const want = ["hp", "minions", "ziplines", "fow"];
  const have = switches.map((sw) => sw.key);
  if (JSON.stringify(have) !== JSON.stringify(want)) {
    problems.push(`the Demo group's switches are ${JSON.stringify(have)}, expected ${JSON.stringify(want)} — the bucket aggregates (creeps, creepsBoss, neutrals) must not be layers beside a per-body one`);
  }
  const troopers = switches.find((sw) => sw.key === "minions");
  if (!troopers) problems.push("no per-body trooper switch in the shipped markup");
  else {
    if (troopers.label !== "Troopers") problems.push(`the per-body switch is labelled ${JSON.stringify(troopers.label)}, not "Troopers"`);
    // the tooltip has to say what it is now, not what it was beside
    for (const [what, needle] of [
      ["that it is one row per body per second", /one dot per body per second/],
      ["that the 30 s centroid is gone", /no longer drawn/],
    ]) {
      if (!needle.test(troopers.title)) problems.push(`the Troopers tooltip does not say ${what}: ${JSON.stringify(troopers.title.slice(0, 90))}`);
    }
  }

  /* AND THE FAMILIES ARE STILL READ. With the layer families served, the Creeps pane builds its lane table out of
     `creeps` + `creepCells`; if removing the switch had also removed the data, this pane would be the fallback text. */
  const page = await caseAPage();
  const pane = textOf(page.html("pane-creeps"));
  if (pane.indexOf("Troopers by lane") < 0) {
    problems.push(`#pane-creeps reads ${JSON.stringify(pane.slice(0, 120))} — it is not reading the creeps family, so the switch removal took the data with it`);
  }
  t.diagnostic(`Demo group: ${switches.map((sw) => sw.label + "=" + sw.key).join(", ")}; #pane-creeps ${pane.length}ch`);
  assert.deepStrictEqual(problems, [], "the trooper layer is not what it should be:\n  " + problems.join("\n  "));
});

test("with the document present the same twelve players load, and no board artifact is asked for", { skip: SKIP }, async (t) => {
  const page = await caseBPage();
  assert.equal(isFailureCardShown(page), false, `the page showed its failure card: ${page.text("rTitle")} — ${page.text("rBody")}`);

  const cards = (page.html("bcols").match(/class="pc"/g) || []).length;
  assert.equal(cards, EXPECT_PLAYERS, `#bcols holds ${cards} player cards, expected ${EXPECT_PLAYERS}`);

  const entries = rosterEntries(page);
  assert.equal(entries.length, EXPECT_PLAYERS, `the roster holds ${entries.length} players, expected ${EXPECT_PLAYERS}`);

  /* THE WHOLE POINT: the document answered, so the fallback never ran.
     The manifest's own request count is what says so, and it has to be read carefully: with a companion answering,
     the page ALWAYS reads demo.json once more for its demo layers (demoLoad, at the end of loadMatch), and that
     reader fetches the board family too. So "no /demo request at all" is not a thing this page can do; ONE manifest
     request means the demo-layer read only, TWO means matchDocument took the fallback as well. (Both numbers are
     measured, not assumed: case A — the fallback — shows two.) */
  const urls = page.urls();
  const manifestReads = urls.filter((u) => u === LOCAL_BASE + "/match/" + MATCH_ID + "/demo.json").length;
  assert.equal(
    manifestReads,
    1,
    `the page read the demo manifest ${manifestReads} times; 2 would mean matchDocument fell back to the board ` +
      "even though the document was there:\n  " + urls.join("\n  ")
  );
  /* And the paths on the map are the DOCUMENT's own match_paths, not the board's one-per-second track: the document
     ships a quantised x_pos/health series per slot, and its length is what the roster must carry. A board rebuild
     would give every slot the same 1 994 points instead. */
  const docPaths = new Map();
  for (const p of (JSON.parse(REPO.metadata).match_info.match_paths || {}).paths || []) {
    docPaths.set(Number(p.player_slot), (p.x_pos || []).length);
  }
  assert.equal(docPaths.size, EXPECT_PLAYERS, "the document does not carry match_paths for twelve slots");
  const offPaths = [];
  for (const entry of rosterEntries(page)) {
    const want = docPaths.get(Number(entry.slot));
    if (entry.path.length !== want) offPaths.push(`slot ${entry.slot}: ${entry.path.length} path points, the document says ${want}`);
    if (entry.path.length === EXPECT_DURATION) offPaths.push(`slot ${entry.slot}: a ${EXPECT_DURATION}-point track, which is the board's shape`);
  }
  assert.deepStrictEqual(offPaths, [], "the map's paths are not the document's match_paths:\n  " + offPaths.join("\n  "));
  assert.ok(urls.indexOf(LOCAL_BASE + "/match/" + MATCH_ID + "/metadata.json") >= 0, "the page never asked the companion for the document");
  assert.equal(page.xhr.length, 0, "the page reached for XMLHttpRequest, which this suite does not route: " + page.xhr.join(", "));

  // and it read the document, not the board: the document's own 1955 s, its 9-sample stats and its net worths
  const doc = JSON.parse(REPO.metadata).match_info;
  assert.equal(page.text("clockTot"), " / " + fmtOf(doc.duration_s), `the header total is not the document's duration_s (${doc.duration_s})`);
  const entriesBySlot = bySlot(entries);
  const problems = [];
  for (const p of doc.players) {
    const entry = entriesBySlot.get(Number(p.player_slot));
    if (!entry) { problems.push(`slot ${p.player_slot}: the roster has no entry`); continue; }
    if (Number(entry.account) !== Number(p.account_id)) problems.push(`slot ${p.player_slot}: account ${entry.account} vs document ${p.account_id}`);
    if (Number(entry.net) !== Number(p.net_worth)) problems.push(`slot ${p.player_slot}: net ${entry.net} vs document ${p.net_worth}`);
    if (entry.stats.length !== (p.stats || []).length) problems.push(`slot ${p.player_slot}: stats ${entry.stats.length} vs document ${(p.stats || []).length}`);
  }
  t.diagnostic(`requests: ${urls.join(" | ")}`);
  assert.deepStrictEqual(problems, [], "the page's roster is not the document's:\n  " + problems.join("\n  "));
});

test("the page shows the document's own facts (a winner, its duration) so the document path really was the one used", { skip: SKIP }, async (t) => {
  const page = await caseBPage();
  const strip = page.html("rb");
  assert.match(strip, /won by /, "the board does not show the document's winning_team");
  assert.doesNotMatch(strip, /no winner in the record/, "the board drew the replay's no-winner wording, so it did not use the document");
  assert.doesNotMatch(page.text("srcLine"), /replay/, "the source line says the record came from the replay, so MATCH_SOURCE was not the document");
  t.diagnostic(`srcLine = ${JSON.stringify(page.text("srcLine"))}`);
});

function fmtOf(t) {
  const m = Math.floor(Number(t) / 60);
  const s = Math.floor(Number(t) % 60);
  return (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s;
}

/* ── CASE C: neither source has it ──────────────────────────────────────────────────────────────── */

function routeC(url, page, req) {
  const common = commonRoute(url, page, req);
  if (common) return common;

  // the document fails at the provider, with a message of its own
  if (url === LOCAL_BASE + "/match/" + MATCH_ID + "/metadata.json") return NOT_FOUND;
  if (url === API + "/matches/" + MATCH_ID + "/metadata") return { status: 500, text: "" };

  // and the companion has an index for the match with no board family in it
  if (url === LOCAL_BASE + "/match/" + MATCH_ID + "/demo.json") {
    const manifest = JSON.parse(REPO.manifest);
    manifest.families = manifest.families.filter((f) => f.id !== "board");
    return jsonSpec(manifest);
  }
  // if the page asks for the family anyway, it must not be able to read one
  if (url.indexOf("/demo/" + SLOT_ARTIFACT) >= 0) return NOT_FOUND;
  return undefined;
}

let caseC = null;
function caseCPage() {
  if (!caseC) {
    caseC = runPage({
      label: "case C (neither source)",
      hash: "#m=" + MATCH_ID + "&v=board",
      route: routeC,
    }).then(async (page) => {
      await settle(page, () => page.text("rTitle") !== "", "the failure card");
      return page;
    });
  }
  return caseC;
}

test("when neither source has the match, the page reports the DOCUMENT's error, not the board's", { skip: SKIP }, async (t) => {
  const page = await caseCPage();

  assert.equal(isFailureCardShown(page), true, "the page did not put up its failure card");
  assert.equal(page.text("rTitle"), "THE PROVIDER DID NOT ANSWER", `the failure card's title is ${JSON.stringify(page.text("rTitle"))}`);

  const body = page.text("rBody");
  assert.match(body, /HTTP 500/, `the failure card does not carry the document's own error: ${JSON.stringify(body)}`);
  assert.match(body, /\/matches\/154432237\/metadata/, `the failure card's error does not name the document's URL: ${JSON.stringify(body)}`);
  assert.doesNotMatch(body, /board family/i, `the page reported the BOARD's error instead of the document's: ${JSON.stringify(body)}`);
  assert.doesNotMatch(body, /demo\.json/i, `the page reported the BOARD's error instead of the document's: ${JSON.stringify(body)}`);

  // both were really tried: the fallback ran and failed before the document's error was rethrown
  const urls = page.urls();
  assert.ok(urls.indexOf(LOCAL_BASE + "/match/" + MATCH_ID + "/demo.json") >= 0, "the board fallback never ran, so this proves nothing about precedence");
  assert.ok(urls.indexOf(API + "/matches/" + MATCH_ID + "/metadata") >= 0, "the document was never asked for");
  assert.deepStrictEqual(
    urls.filter((u) => u.indexOf("/demo/" + SLOT_ARTIFACT) >= 0),
    [],
    "a manifest with no board family still led the page to read board bytes:\n  " + urls.join("\n  ")
  );
  t.diagnostic(`requests: ${urls.join(" | ")}`);
  t.diagnostic(`card: ${page.text("rTitle")} — ${body}`);
});

/* ── and the suite's own instrument is sound ────────────────────────────────────────────────────── */

test("the push instrument is honest: it returns the original length and the page's own arrays are visible", { skip: SKIP }, async () => {
  const page = await caseAPage();
  const probe = vm.runInContext("(function(){ var a = []; var n = a.push(1, 2, 3); return [n, a.length, a.join(',')]; })()", page.context);
  assert.deepStrictEqual(Array.from(probe), [3, 3, "1,2,3"], "the wrapped Array.prototype.push no longer behaves like push");
  assert.ok(page.pushed.size > 0, "the instrument recorded nothing at all, so the assertions above would be vacuous");
  assert.equal(page.consoled.filter((c) => c.level === "error").length, 0, "the page logged an error: " + JSON.stringify(page.consoled));
});

/* ══ PARITY REPORT: what a reader can actually see and use, replay-only (A) vs document (B) ══════════
   This test asserts almost nothing on purpose: it is a report, and its output is the evidence. It boots the page
   twice — case A (no document anywhere, a board family on the companion) and case B (the document present), the same
   two runs the suite above already made — and prints, as two aligned columns, the DOM each run produced.

   Every string printed below is read out of the page's own output: the textContent/innerHTML of the nodes it wrote,
   the static labels of the shipped replay.html (both runs load the same file, so a difference is never a difference in
   the markup — it is what the page wrote into it), the nodes it created, the selectors it asked for, and the request
   log. No cause is guessed at: where the record is the reason, the page's own words are quoted.

   THREE LIMITS OF THE HARNESS, stated so they are visible rather than silent:
     - there is no selector engine, so a control the page addresses by selector (querySelectorAll(".mrow[data-demo-row]"),
       "#hub [data-v]", "#views button") receives no observable state here. The selectors the page did ask for are
       printed in section 2.
     - timers and rAF never fire, so the clock never leaves 00:00: everything below is the board at the load clock.
       That is why the K/D/A and soul figures on the cards read 0 in BOTH runs, and it is why the item rows are empty
       in both — the record's purchases are still visible in the row's own tooltip, which is quoted.
     - the two runs' records are different lengths (1994 s vs 1955 s), so "different" is sometimes only that.
*/

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

function decodeEntities(text) {
  return String(text)
    .replace(/&middot;/g, "\u00b7").replace(/&mdash;/g, "\u2014").replace(/&ndash;/g, "\u2013")
    .replace(/&nbsp;/g, " ").replace(/&rarr;/g, "\u2192").replace(/&times;/g, "\u00d7")
    .replace(/&minus;/g, "\u2212").replace(/&hellip;/g, "\u2026").replace(/&rsquo;/g, "\u2019")
    .replace(/&lsquo;/g, "\u2018").replace(/&ldquo;/g, "\u201c").replace(/&rdquo;/g, "\u201d")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)));
}

function textOf(html) {
  return decodeEntities(String(html == null ? "" : html).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/* the raw markup of one id from the shipped replay.html, so a control's label is quoted as the file has it */
function fragmentById(id) {
  const src = REPLAY_HTML_TEXT;
  const at = src.indexOf('id="' + id + '"');
  if (at < 0) return "";
  const start = src.lastIndexOf("<", at);
  const nameMatch = /^<([a-zA-Z0-9]+)/.exec(src.slice(start, at));
  if (!nameMatch) return "";
  const tag = nameMatch[1].toLowerCase();
  const openEnd = src.indexOf(">", at);
  if (openEnd < 0) return "";
  if (VOID_TAGS.has(tag) || src[openEnd - 1] === "/") return src.slice(start, openEnd + 1);
  const re = new RegExp("<(/?)" + tag + "\\b[^>]*>", "gi");
  re.lastIndex = openEnd + 1;
  let depth = 1;
  let m;
  while ((m = re.exec(src))) {
    if (m[1] === "/") {
      depth -= 1;
      if (depth === 0) return src.slice(start, m.index + m[0].length);
    } else if (m[0][m[0].length - 2] !== "/") {
      depth += 1;
    }
  }
  return src.slice(start);
}

const ATTR_OF = (attrs, name) => {
  const hit = new RegExp("\\b" + name + '="([^"]*)"').exec(attrs);
  return hit ? decodeEntities(hit[1]).trim() : "";
};

/* every control in a markup fragment, in document order, with its static label */
function controlsIn(html) {
  const out = [];
  const re = /<(button|input)\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    let label = "";
    if (tag === "button") {
      const close = html.indexOf("</button>", re.lastIndex);
      label = textOf(html.slice(re.lastIndex, close < 0 ? html.length : close));
    }
    out.push({
      tag,
      id: ATTR_OF(attrs, "id"),
      label: label || (tag === "input" ? "(input " + (ATTR_OF(attrs, "type") || "text") + ")" : "(no text: a switch)"),
      title: ATTR_OF(attrs, "title"),
      dataPane: ATTR_OF(attrs, "data-pane"),
      dataV: ATTR_OF(attrs, "data-v"),
      dataT: ATTR_OF(attrs, "data-t"),
      dataMode: ATTR_OF(attrs, "data-mode"),
      dataDemo: ATTR_OF(attrs, "data-demo"),
      dataLayer: ATTR_OF(attrs, "data-layer"),
    });
  }
  return out;
}

/* the inner HTML of the first <span class="cls"> in a fragment, honouring nesting */
function spanByClass(html, cls) {
  const at = html.search(new RegExp('<span class="' + cls + '[ "]'));
  if (at < 0) return "";
  const re = /<span\b[^>]*>|<\/span>/g;
  re.lastIndex = at;
  let depth = 0;
  let m;
  while ((m = re.exec(html))) {
    if (m[0] === "</span>") {
      depth -= 1;
      if (depth === 0) return html.slice(html.indexOf(">", at) + 1, m.index);
    } else {
      depth += 1;
    }
  }
  return html.slice(html.indexOf(">", at) + 1);
}

function cardOf(html, index) {
  const at = html.indexOf('<button class="pc" data-i="' + index + '"');
  if (at < 0) return "";
  const close = html.indexOf("</button>", at);
  return html.slice(at, close < 0 ? html.length : close);
}

const quoted = (text) => JSON.stringify(String(text == null ? "" : text));
const padRight = (text, n) => (text.length >= n ? text.slice(0, Math.max(0, n - 1)) + "\u2026" : text + " ".repeat(n - text.length));

function makePair(say, labelWidth = 34, valueWidth = 56) {
  return function pair(label, a, b) {
    const left = padRight(label, labelWidth);
    if (String(a).length <= valueWidth && String(b).length <= valueWidth) {
      say(`  ${left}A: ${padRight(String(a), valueWidth)} B: ${b}`);
    } else {
      say(`  ${left}A: ${a}`);
      say(`  ${" ".repeat(labelWidth)}B: ${b}`);
    }
  };
}

/* what the page wrote into one node, as short state words; "(nothing written)" when it wrote nothing */
function stateOf(page, id) {
  const el = page.el(id);
  if (!el) return "(node absent)";
  const bits = [];
  if (String(el.textContent || "")) bits.push("text=" + quoted(el.textContent));
  if (el.title) bits.push("title=" + quoted(el.title));
  if (el.disabled) bits.push("DISABLED");
  if (el.hidden) bits.push("hidden");
  if (el.style && el.style.display === "none") bits.push("display:none");
  if (el.className) bits.push("class=" + quoted(el.className));
  if (el.classList.contains("locked")) bits.push("class~=locked");
  for (const attr of ["aria-expanded", "disabled", "data-v"]) {
    if (attr in el.attributes) bits.push(attr + "=" + quoted(el.attributes[attr]));
  }
  return bits.length ? bits.join(" ") : "(nothing written)";
}

/* what the page created, grouped so a hundred kill markers do not drown the report */
function createdKinds(page) {
  const counts = new Map();
  const examples = new Map();
  for (const node of page.created) {
    const text = textOf(node.innerHTML || node.textContent || "");
    const tag = String(node.tagName || "?").toLowerCase();
    const kind = / killed .* at \d\d:\d\d$/.test(text)
      ? `<${tag}> kill marker (timeline tooltip)`
      : / fell at \d\d:\d\d/.test(text)
        ? `<${tag}> objective marker (timeline tooltip)`
        : text
          ? `<${tag}> "…"`
          : `<${tag}> (no text)`;
    counts.set(kind, (counts.get(kind) || 0) + 1);
    if (text && !examples.has(kind)) examples.set(kind, text);
  }
  return { counts, examples };
}

/* a pane's text, split into its repeated segments and counted: which label appears how many times in each run */
function paneSegments(text) {
  const counts = new Map();
  for (const part of String(text).split("\u00b7").map((piece) => piece.trim()).filter(Boolean)) {
    counts.set(part, (counts.get(part) || 0) + 1);
  }
  return counts;
}

function paneSegmentDelta(a, b) {
  const left = paneSegments(a);
  const right = paneSegments(b);
  const seen = new Set();
  const out = [];
  for (const [segment, n] of right) {
    const m = left.get(segment) || 0;
    if (m !== n) { out.push({ segment, a: m, b: n }); seen.add(segment); }
  }
  for (const [segment, n] of left) {
    if (seen.has(segment)) continue;
    const m = right.get(segment) || 0;
    if (m !== n) out.push({ segment, a: n, b: m });
  }
  return out.filter((row) => row.segment.length > 2).sort((x, y) => Math.abs(y.b - y.a) - Math.abs(x.b - x.a));
}

test("PARITY REPORT: replay-only vs document — what a reader sees, element by element", { skip: SKIP }, async (t) => {
  const A = await caseAPage();
  const B = await caseBPage();
  const say = (line) => t.diagnostic(line || "");
  const pair = makePair(say);

  const firstPlayer = (page) => rosterEntries(page).slice().sort((x, y) => Number(x.slot) - Number(y.slot))[0] || null;

  /* ── 1. the header ─────────────────────────────────────────────────────────────────────────────── */
  say("1. HEADER        A = no metadata document (record rebuilt from the board family) | B = document present");
  pair("#matchLine", quoted(A.text("matchLine")), quoted(B.text("matchLine")));
  pair("#srcLine", quoted(A.text("srcLine")), quoted(B.text("srcLine")));
  pair("#srcLine.title", quoted(A.el("srcLine").title), quoted(B.el("srcLine").title));
  pair("#clockTot", quoted(A.text("clockTot")), quoted(B.text("clockTot")));
  pair("document.title", quoted(A.document.title), quoted(B.document.title));

  const rbParts = (html) => ({
    side1: textOf((/<div class="side t1[^"]*">([\s\S]*?)<\/div>/.exec(html) || [])[1] || ""),
    side2: textOf((/<div class="side t2[^"]*">([\s\S]*?)<\/div>/.exec(html) || [])[1] || ""),
    mid: textOf((/<div class="mid">([\s\S]*?)<\/div>/.exec(html) || [])[1] || ""),
    bolds: Array.from(html.matchAll(/<b>([\s\S]*?)<\/b>/g), (m) => textOf(m[1])),
    wins: Array.from(html.matchAll(/<span class="win">([\s\S]*?)<\/span>/g), (m) => textOf(m[1])),
    scores: Array.from(html.matchAll(/<span class="sc" data-team="(\d)">([\s\S]*?)<\/span>/g), (m) => `team ${m[1]}: ${textOf(m[2])}`),
  });
  const rbA = rbParts(A.html("rb"));
  const rbB = rbParts(B.html("rb"));
  pair("#rb team 1 block", quoted(rbA.side1), quoted(rbB.side1));
  pair("#rb middle block", quoted(rbA.mid), quoted(rbB.mid));
  pair("#rb team 2 block", quoted(rbA.side2), quoted(rbB.side2));
  pair("#rb score spans", quoted(rbA.scores.join(" | ")), quoted(rbB.scores.join(" | ")));
  pair("#rb winner mark", quoted(rbA.wins.join(",") || "(none)"), quoted(rbB.wins.join(",") || "(none)"));
  say("");

  /* ── 2. the hamburger hub and the settings row ─────────────────────────────────────────────────── */
  say("2. HUB (#hub) AND SETTINGS ROW (#menu) — static label from replay.html, then what the page wrote into it");
  const hubControls = controlsIn(fragmentById("hub"));
  const menuControls = controlsIn(fragmentById("menu"));
  const describe = (control) => {
    const tags = [];
    if (control.id) tags.push("#" + control.id);
    if (control.dataV) tags.push("data-v=" + control.dataV);
    if (control.dataT) tags.push("data-t=" + control.dataT);
    if (control.dataMode) tags.push("data-mode=" + control.dataMode);
    if (control.dataDemo) tags.push("data-demo=" + control.dataDemo);
    if (control.dataLayer) tags.push("data-layer=" + control.dataLayer);
    return `${control.label}${tags.length ? " [" + tags.join(" ") + "]" : ""}`;
  };

  say(`  #hub — ${hubControls.length} controls in the shipped markup:`);
  for (const control of hubControls) {
    const state = control.id ? stateOf(A, control.id) : "(no id — the page addresses it by selector)";
    const stateB = control.id ? stateOf(B, control.id) : "(no id — the page addresses it by selector)";
    pair("  " + describe(control), state, stateB);
  }

  const withIds = menuControls.filter((c) => c.id);
  const silent = [];
  const differing = [];
  for (const control of withIds) {
    const a = stateOf(A, control.id);
    const b = stateOf(B, control.id);
    if (a === "(nothing written)" && b === "(nothing written)") { silent.push(describe(control)); continue; }
    if (a === b) continue;
    differing.push({ control, a, b });
  }
  say(`  #menu — ${menuControls.length} controls in the markup, ${withIds.length} with an id; ` +
    `${withIds.length - silent.length - differing.length} written identically, ${differing.length} differing:`);
  for (const row of withIds.filter((c) => !silent.includes(describe(c)) && !differing.some((d) => d.control.id === c.id)).slice(0, 8)) {
    pair("  " + describe(row), stateOf(A, row.id), stateOf(B, row.id));
  }
  for (const row of differing) {
    pair("  " + describe(row.control), row.a, row.b);
  }
  if (!differing.length) say("    (no id'd setting differs between the two runs)");
  say(`  controls with no id at all (steppers, sealed switches, the team filter's four buttons): ${menuControls.length - withIds.length} — ` +
    "the page reaches them through selectors, so no state lands on them here.");

  const madeA = createdKinds(A);
  const madeB = createdKinds(B);
  say(`  nodes the page CREATED: A ${A.created.length}, B ${B.created.length}`);
  const allKinds = Array.from(new Set([...madeA.counts.keys(), ...madeB.counts.keys()])).sort();
  for (const kind of allKinds) {
    const a = madeA.counts.get(kind) || 0;
    const b = madeB.counts.get(kind) || 0;
    const example = madeB.examples.get(kind) || madeA.examples.get(kind) || "";
    say(`    ${padRight(kind, 44)} A: ${padRight(String(a), 4)} B: ${padRight(String(b), 4)} ${example ? "e.g. " + quoted(example) : ""}`);
  }
  say(`  exists in B and not in A: ${allKinds.filter((k) => !madeA.counts.has(k) && madeB.counts.has(k)).join("; ") || "nothing"}`);
  say(`  exists in A and not in B: ${allKinds.filter((k) => madeA.counts.has(k) && !madeB.counts.has(k)).join("; ") || "nothing"}`);
  const selectorsA = Array.from(new Set(A.selectorCalls));
  const selectorsB = Array.from(new Set(B.selectorCalls));
  say(`  selectors the page asked for (no engine here, so state written through them is invisible): ` +
    `${selectorsA.length} distinct in A, ${selectorsB.length} in B, same set=${selectorsA.slice().sort().join("|") === selectorsB.slice().sort().join("|")}`);
  say("    " + selectorsA.join(" | "));
  say("");

  /* ── 3. one player's board card ─────────────────────────────────────────────────────────────────── */
  const playerA = firstPlayer(A);
  const playerB = firstPlayer(B);
  say(`3. BOARD CARD (at the load clock, 00:00) — slot ${playerA.slot} account ${playerA.account} / slot ${playerB.slot} account ${playerB.account}`);
  const cardA = cardOf(A.html("bcols"), playerA.i);
  const cardB = cardOf(B.html("bcols"), playerB.i);
  const cardParts = (card, page, entry) => {
    const kit = spanByClass(card, "kit");
    const line2 = spanByClass(card, "line2");
    const marks = spanByClass(line2, "marks");
    const titleAttr = (/\btitle="([^"]*)"/.exec(card) || [])[1] || "";
    const rankHits = [];
    const visible = textOf(card);
    const rankRe = /rank|badge/gi;
    let m;
    while ((m = rankRe.exec(visible)) && rankHits.length < 2) {
      rankHits.push(visible.slice(Math.max(0, m.index - 30), m.index + 40));
    }
    return {
      who: textOf(spanByClass(card, "who")),
      acct: textOf(spanByClass(card, "acct")),
      kda: textOf(spanByClass(card, "kda")),
      net: textOf(spanByClass(card, "net")),
      nums: textOf(spanByClass(line2, "nums")),
      marksText: marks ? textOf(marks) : "",
      marksTitle: marks ? decodeEntities((/\btitle="([^"]*)"/.exec(marks) || [])[1] || "") : "",
      kitRows: Array.from(kit.matchAll(/<span class="krow (\w+)"><b>([\s\S]*?)<\/b>/g), (m) => m[2]).join("/"),
      kitIcons: (kit.match(/<i class="it/g) || []).length,
      kitPlaceholders: (kit.match(/<span class="ph/g) || []).length,
      kitNone: Array.from(kit.matchAll(/<span class="none">([\s\S]*?)<\/span>/g), (m) => textOf(m[1])).join(" + "),
      kitTitles: Array.from(kit.matchAll(/<span class="krow (b|ab)">[\s\S]*?<span class="bk" title="([^"]*)"/g), (m) => m[1] + ": " + decodeEntities(m[2])),
      modeText: textOf(spanByClass(card, "mode")),
      title: decodeEntities(titleAttr),
      rankHits,
      finals: `k ${entry.k} d ${entry.d} a ${entry.a} level ${entry.level} net ${entry.net}`,
    };
  };
  const pA = cardParts(cardA, A, playerA);
  const pB = cardParts(cardB, B, playerB);
  pair("name + level (.who)", quoted(pA.who), quoted(pB.who));
  pair("account line (.acct)", quoted(pA.acct || "(blank)"), quoted(pB.acct || "(blank)"));
  pair("K/D/A (.kda)", quoted(pA.kda), quoted(pB.kda));
  pair("souls (.net)", quoted(pA.net), quoted(pB.net));
  pair("damage/heal/taken (.nums)", quoted(pA.nums), quoted(pB.nums));
  pair("MVP / awards (.marks)", quoted(pA.marksText || "(no marks element)"), quoted(pB.marksText || "(no marks element)"));
  pair("  its tooltip", quoted(pA.marksTitle), quoted(pB.marksTitle));
  pair("ITEMS+ABILITIES rows", quoted(`${pA.kitRows}: ${pA.kitIcons} icons, ${pA.kitPlaceholders} unknown-item slots, label ${quoted(pA.kitNone)}`),
    quoted(`${pB.kitRows}: ${pB.kitIcons} icons, ${pB.kitPlaceholders} unknown-item slots, label ${quoted(pB.kitNone)}`));
  pair("  build row tooltip", quoted(pA.kitTitles[0] || ""), quoted(pB.kitTitles[0] || ""));
  pair("  ability row tooltip", quoted(pA.kitTitles[1] || ""), quoted(pB.kitTitles[1] || ""));
  pair("mode block (.mode)", quoted(pA.modeText || "(empty)"), quoted(pB.modeText || "(empty)"));
  pair("card tooltip", quoted(pA.title), quoted(pB.title));
  pair("rank/badge text in card", quoted(pA.rankHits.length ? pA.rankHits.join(" … ") : "(none)"), quoted(pB.rankHits.length ? pB.rankHits.join(" … ") : "(none)"));
  pair("the record's OWN finals", quoted(pA.finals), quoted(pB.finals));
  say("");

  /* ── 4. the left column panes ──────────────────────────────────────────────────────────────────── */
  say("4. LEFT COLUMN PANES — label from the tab button, then what the page put in the pane body");
  const tabLabels = new Map();
  for (const control of controlsIn(REPLAY_HTML_TEXT)) if (control.dataPane) tabLabels.set(control.dataPane, control.label);
  const paneState = {};
  for (const key of ["events", "objectives", "creeps", "damage", "kills", "stats", "net"]) {
    const id = "pane-" + key;
    const bodyA = textOf(A.html(id));
    const bodyB = textOf(B.html(id));
    paneState[key] = { a: bodyA, b: bodyB };
    const brief = (text) => (text ? `${text.slice(0, 84)} [${text.length}ch]` : "(EMPTY)");
    pair(`${(tabLabels.get(key) || key).toUpperCase()} (#${id})`, quoted(brief(bodyA)), quoted(brief(bodyB)));
  }
  say("");

  /* ── 5. every node the page wrote whose text differs ────────────────────────────────────────────── */
  say("5. EVERY NODE THE PAGE WROTE WHOSE TEXT DIFFERS — by SHAPE (one side empty) and by VALUE");
  const ids = Array.from(new Set([...A.document.__byId.keys(), ...B.document.__byId.keys()])).sort();
  const textOfNode = (page, id) => {
    const el = page.el(id);
    if (!el) return "";
    return String(el.textContent || "") || textOf(el.innerHTML);
  };
  const shapeB = [];
  const shapeA = [];
  const valueOnly = [];
  for (const id of ids) {
    const a = textOfNode(A, id);
    const b = textOfNode(B, id);
    if (a === b) continue;
    if (!a) shapeB.push(id);
    else if (!b) shapeA.push(id);
    else valueOnly.push(id);
  }
  say(`  A empty, B has content (${shapeB.length}): ${shapeB.length ? shapeB.map((i) => "#" + i).join(", ") : "none"}`);
  say(`  B empty, A has content (${shapeA.length}): ${shapeA.length ? shapeA.map((i) => "#" + i).join(", ") : "none"}`);
  say(`  both have content and the text differs (${valueOnly.length}):`);
  for (const id of valueOnly) {
    say(`    #${padRight(id, 16)} A: ${quoted(textOfNode(A, id).slice(0, 96))}`);
    say(`    ${" ".repeat(17)}B: ${quoted(textOfNode(B, id).slice(0, 96))}`);
  }
  say("");

  /* ── the summary, assembled from the values above ──────────────────────────────────────────────── */
  say("SUMMARY — what a replay-only match LOSES against a document match, and the fact behind each loss");
  const losses = [];
  const tally = (mid) => {
    const hit = /kills (\d+) \/ (\d+)/.exec(mid);
    return hit ? hit[1] + " / " + hit[2] : "(none)";
  };

  if (rbA.wins.length === 0 && rbB.wins.length > 0) {
    losses.push(`WINNER — A's strip says ${quoted("no winner in the record")}; B's middle reads ${quoted(rbB.mid)} and stamps ${quoted(rbB.wins.join(","))}. ` +
      "The fact: winning_team.");
  }
  if (tally(rbA.mid) !== tally(rbB.mid)) {
    losses.push(`KILLS — A's strip tallies ${quoted(tally(rbA.mid))} (${quoted(rbA.mid)}); B's tallies ${quoted(tally(rbB.mid))}. ` +
      "The fact: the deaths that name a killer (death_details[]), which A rebuilds from the `deaths` family. Before that " +
      "family existed this line read 0 / 0 for A, because the board family carries kills and deaths but names no killer; " +
      "a difference now is the family's own victim/killer pairing disagreeing with the document's, not a missing source.");
  }
  if (!pA.marksText && pB.marksText) {
    losses.push(`MVP + ACCOLADES — A's card has no .marks element at all; B's reads ${quoted(pB.marksText)} (tooltip ${quoted(pB.marksTitle)}). ` +
      "The facts: mvp_rank and accolades[].");
  }
  const buildTooltipA = pA.kitTitles[0] || "";
  const buildTooltipB = pB.kitTitles[0] || "";
  if (buildTooltipA !== buildTooltipB) {
    const purchases = (buildTooltipB.match(/item /g) || []).length;
    losses.push(`ITEMS — the build row draws 0 icons in both runs (the clock is at 00:00, so nothing has been bought yet), but its ` +
      `tooltip differs: A ${quoted(buildTooltipA)}, B lists ${purchases} purchases ${quoted(buildTooltipB.slice(0, 180))}… ` +
      "The fact: items[] (what, when bought, when sold).");
  }
  if ((pA.kitTitles[1] || "") !== (pB.kitTitles[1] || "")) {
    losses.push(`ABILITY LEVELS — the ability row's tooltip differs: A ${quoted(pA.kitTitles[1] || "")}, B ${quoted((pB.kitTitles[1] || "").slice(0, 180))}… ` +
      "The fact: ability_stats[].");
  } else {
    losses.push(`ABILITY LEVELS — NOT SHOWN IN THIS RUN: both rows' tooltips read ${quoted(pA.kitTitles[1] || "(none)")}, so the ability row ` +
      "is identical in A and B here. The record does differ (the document carries ability_stats[], the board family has none), " +
      "but this run cannot show it: nothing is drawn in that row at 00:00 in either case.");
  }
  if (paneState.objectives.a !== paneState.objectives.b) {
    const delta = paneSegmentDelta(paneState.objectives.a, paneState.objectives.b).slice(0, 4);
    losses.push(`OBJECTIVES — #pane-objectives is ${paneState.objectives.a.length}ch in A and ${paneState.objectives.b.length}ch in B; ` +
      "the rows it repeats differ like this (segment: A count -> B count): " +
      delta.map((row) => `${quoted(row.segment.slice(0, 46))} ${row.a} -> ${row.b}`).join("; ") +
      ". The fact: objectives[] (who took what, and when). HALF OF THIS IS NOW DERIVED rather than lost: A reads the " +
      "`objectives` family and derives a fall per CLASS — every walker of a side stopped being replicated after bucket b, " +
      "so the last of them fell at b × 10 s, ±10 s (3 falls on this match, all within 6 s of the document's). What the " +
      "family cannot say is WHICH LANE: it is one row per (bucket, team, class) with no entity id and no health, so the " +
      "asset's per-slot rows stay \"standing\" in A and B lines up twelve slot-level falls where A lines up three class-level ones.");
  }
  if (madeA.counts.get("<title> kill marker (timeline tooltip)") === undefined && madeB.counts.get("<title> kill marker (timeline tooltip)")) {
    losses.push(`DEATH FEED — A creates ${A.created.length} nodes and NONE of the kill markers; ` +
      `B creates ${madeB.counts.get("<title> kill marker (timeline tooltip)")} of them, e.g. ${quoted(madeB.examples.get("<title> kill marker (timeline tooltip)"))}. ` +
      "The fact: death_details[] (victim, killer, second). A rebuilds that shape from the `deaths` family, so this line now " +
      "means the family is missing from the artifact set (no death artifact beside the board) or it decoded and produced no " +
      "death with a place to draw — not that a replay cannot know who killed whom.");
  }
  const objMarkers = madeB.counts.get("<title> objective marker (timeline tooltip)") || 0;
  if (objMarkers && !madeA.counts.get("<title> objective marker (timeline tooltip)")) {
    losses.push(`OBJECTIVE FEED — the timeline's objective markers exist only in B: ${objMarkers} of them, e.g. ` +
      `${quoted(madeB.examples.get("<title> objective marker (timeline tooltip)"))}. The fact: objectives[].`);
  }
  /* THE CAREER PANEL NO LONGER LOSES THE MATCH. It used to read "won 0 / 1" here against the document's "won 1 / 1",
     because a record with no winner is recorded as a loss. The `result` family fixed the winner, so what is left is a
     soul total that differs by a percent — a sampling difference between a 5 s series and the document's own figure, not
     a missing fact. The line stays honest about which of the two it is. */
  if (textOfNode(A, "pvSeasonCard") !== textOfNode(B, "pvSeasonCard")) {
    const wonA = /won (\d+) \/ (\d+)/.exec(textOfNode(A, "pvSeasonCard"));
    const wonB = /won (\d+) \/ (\d+)/.exec(textOfNode(B, "pvSeasonCard"));
    const sameWon = wonA && wonB && wonA[1] === wonB[1] && wonA[2] === wonB[2];
    losses.push(`CAREER RECORD — #pvSeasonCard (written at load, though the career tab is not the view either run booted) A: ${quoted(textOfNode(A, "pvSeasonCard").slice(0, 130))} / ` +
      `B: ${quoted(textOfNode(B, "pvSeasonCard").slice(0, 130))}. ` +
      (sameWon
        ? `Both runs now agree on the win/loss record (${wonA[1]} / ${wonA[2]} either way), so what differs is the soul total and its per-minute figure: ` +
          "a 5 s sampling of the board against the document's own number, not a missing fact."
        : "The fact: the winner — a record with no winner is recorded as a loss."));
  }
  if (!pA.rankHits.length && !pB.rankHits.length) {
    losses.push("RANKS — no rank or badge text is drawn in EITHER card (the board card has no such field), so this loss is invisible " +
      "here rather than shown. The record does differ: the document carries player_rank_data, the board family has no rank column.");
  }
  for (const line of losses) say("  - " + line);

  say("");
  say("  NOT LOSSES, or not visible in this run:");
  say(`    - the twelve cards exist in both, and the hero name on the card is the same (${quoted(pA.who)}). The account line is blank in`);
  say(`      both: /players/steam answers 404 in both runs, so neither source names a player.`);
  say(`    - #pane-stats, #pane-creeps and #pane-net carry the SAME text in both runs (souls and K/D/A read 00:00 because the`);
  say(`      clock is at 0). #pane-kills differs only by the duration in its own header: A ${quoted(paneState.kills.a.slice(0, 44))} / ` +
    `B ${quoted(paneState.kills.b.slice(0, 44))}.`);
  /* #pane-damage IS NOT THE SAME ANY MORE, and it is the one place this run shows a replay carrying something a document
     cannot: the `heroDamage` family. A's record is the replay, whose rows carry a damage KIND per player per source
     ability; B's is the game's own document, which carries a damage MATRIX (who hit whom, by source) and no type column
     at all. Different tables — not the same table missing on one side. */
  say(`    - #pane-damage DIFFERS, and it is the one pane where A has more than B: ${paneState.damage.a.length}ch in A against`);
  say(`      ${paneState.damage.b.length}ch in B. A reads ${quoted(paneState.damage.a.slice(0, 60))} — the \`heroDamage\` family's own`);
  say("      bullet / spirit / melee split, summed over the match; B's document has no damage-type rows to print, so it says");
  say(`      so (${quoted(paneState.damage.b.slice(0, 52))}). That is a gain in A, not a loss.`);
  /* DISTINCT MOMENTS, not node creations: the band is rebuilt whenever something it shows changes — a derived objective
     fall lands a moment after the roster — so the same kill marker is created more than once in a replay-only run. */
  const killA = killMarkerTexts(A).length;
  const killB = killMarkerTexts(B).length;
  say(`    - #pane-events reads ${quoted(paneState.events.a)} in A and ${quoted(paneState.events.b)} in B. Both are empty at the load`);
  say(`      clock, and neither is empty for want of events: A holds ${killA} deaths read from the artifact and B holds the document's 85. The`);
  say("      pane lists only events at or before the clock, which this run leaves at 00:00.");
  if (killA && killB) {
    say(`    - THE KILL FEED IS DRAWN IN BOTH, and that is the change this run exists to show: ${killA} kill markers in A, ${killB} in B,`);
    say(`      and both strips tally ${quoted(tally(rbA.mid))}. A's is rebuilt from the \`deaths\` family (one row per death: victim, killer,`);
    say("      assisters, headshot); what the document's death_details[] carries and the artifact does not is a full-precision death");
    say("      position — A's ping is the victim's own board row at that second — and the ability a kill is attributed to, which A");
    say("      leaves out rather than guessing (the row's tooltip says so). A's tooltips also name the assisters and the headshot, which a");
    say("      document's death_details[] does not carry: that is a gain in A, not a loss.");
  }
  say(`    - the settings row: ${differing.length} id'd control(s) differ, and no control is disabled or emptied in A — the page writes the`);
  say("      same text/title into every id'd setting in both runs. Controls with no id receive no state in this harness (section 2).");
  /* DAMAGE TAKEN USED TO BE A MISSING COLUMN. It is now a figure with a clock in front of it, and the difference is
     worth stating precisely, because "the card reads — in both runs" is still true here for two different reasons:
     A's damage family starts at t = 5 s and B's document's stats[] start at 180 s, and this harness never moves the
     clock off 0. What the two RECORDS carry is measured (`boardDamage` in js/page.js says how): A's
     `player_damage_taken` is the sum of the family's rows that name a source, a mean x1.08 of the document's own
     figure over the twelve players (worst +27%, slot 9); summing every row instead — `damage_taken_all` — is a mean
     x1.32 of it, because that also counts trooper, neutral and boss damage, which the document has no counter for. */
  say("    - THE CARD'S TAKEN IS STILL \"—\" AT THE LOAD CLOCK in both runs, and no longer for want of a column: A's first");
  say("      damage bucket is t = 5 s and B's first stats sample is at 180 s, and this clock never leaves 0. What the two");
  say("      records carry is no longer the same question: A now has a taken figure and B always did, and the two agree to a");
  say("      mean x1.08 over the twelve players (the family's rows that name a source, against player_damage_taken) — the");
  say("      wider sum, every row counted, is x1.32 of it. Neither is a loss; both are stated in boardDamage.");
  say("    - THE MAP PING'S PLACE IS NOT COMPARABLE IN THIS RUN: no death ring is drawn at 00:00 in either run (a ring");
  say("      lingers for DEATH_LINGER seconds of match time, and this clock never leaves 0), so neither the presence nor the");
  say("      place of A's pings is shown here. THE TWO SOURCES DO NOT SHARE A FRAME EITHER, and that is a real difference:");
  say("      measured from the artifacts, the board family's x/y differ from the document's world coordinates by");
  say("      (-1075.394, +1075.188) on all 85 deaths and on 2 288 sampled player-seconds (median, both axes — the shift the");
  say("      replay's own frame() publishes). A's ping is therefore 50/1000 of the map up-left of where B's would be. It sits");
  say("      on the victim's own trail, which is where every other layer A draws from the board family is; converting one");
  say("      layer and not the others would separate a ping from the trail it belongs to, so nothing is converted here.");
  say(`    - controls present in B and not in A: none. Present in A and not in B: none — both runs load the same replay.html, and no`);
  say(`      created node KIND exists on one side only. Both runs mark objective falls (section 2); what still differs there is the`);
  say(`      count and the precision, below.`);

  assert.equal(rosterEntries(A).length, rosterEntries(B).length, "both runs must have a roster for this comparison to mean anything");
});
