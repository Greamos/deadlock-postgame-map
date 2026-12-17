"use strict";
/*
 * sheet_content_gate.test.js — the loading sheet lifts on the page, not on a counter.
 *
 * THE COMPLAINT, in the owner's words: "sometimes the containers with the board etc is empty? while we have the loading
 * thing to hide that?" The versus sheet's lift was decided by `veilWarmDone()` — four booleans about fetches — and the
 * wheel's by `openingLand()` resolving, which is a fact about the clock. Neither asked the DOM, so a sheet could go up
 * (or come down) over a board with no rows, a scoreline with nothing in it, twelve missing markers or a map plate with no
 * image, and the reader met the empty panes the sheet existed to hide.
 *
 * WHAT THIS FILE ASSERTS (all of it against the page's own code, sliced — never a copy):
 *   1. `contentMissing()` names the containers that are present but not drawn, and only the ones the CURRENT view shows
 *      (the board's rows while the map is up would hold every sheet for something the reader cannot see);
 *   2. a page that has said something — the failure card, the waiting card, the picker, or a record still being read —
 *      is an ANSWER and never holds the sheet;
 *   3. `contentReadyFrame()` does not lift on the frame the last container fills: it waits one more frame, because that
 *      is the frame that paints it;
 *   4. a page that never fills does not hold the sheet for ever: the ceiling fires with the missing list in hand, and the
 *      panel's log says so;
 *   5. the wind-down's duration is DERIVED from the strip's own width, so the strip leaves the spin at the spin's speed
 *      (the "speeds up in the middle" the owner saw), and the floor still applies to a strip too narrow to earn it.
 *
 * HOW the code under test is obtained: the same way `reveal_ghost.test.js` and `probe_retry.test.js` obtain theirs — a
 * slice of `js/page.js` through `new Function` over injected stubs. The gate is contiguous (from `var CONTENT_WAIT_MS` to
 * `function openingHide`), and the roll's constants are contiguous too (from `var SPIN_PX_S` to `function stripWidth`).
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/sheet_content_gate.test.js
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const SOURCE = fs.readFileSync(path.join(REPO_ROOT, "js", "page.js"), "utf8");

/* ---------------- the gate, sliced out of the page ---------------- */
const GATE_FROM = "  var CONTENT_WAIT_MS = 1500;";
const GATE_TO = "  function openingHide(){";
const ga = SOURCE.indexOf(GATE_FROM);
const gb = SOURCE.indexOf(GATE_TO);
assert.ok(ga > 0 && gb > ga, "the content gate is no longer one contiguous run in js/page.js — re-read this test");
const GATE = SOURCE.slice(ga, gb);
for (const fn of ["function cardUp(", "function contentMissing(", "function contentReadyFrame(", "function noteLine("]) {
  assert.ok(GATE.includes(fn), fn + " left the gate slice — re-read this test");
}

/* ---------------- the roll's constants, sliced out of the page ---------------- */
const ROLL_FROM = "  var SPIN_PX_S = 560, WIND_MS = 2400;";
const ROLL_TO = "  function stripWidth(track, slots){";
const ra = SOURCE.indexOf(ROLL_FROM);
const rb = SOURCE.indexOf(ROLL_TO);
assert.ok(ra > 0 && rb > ra, "the roll's constants are no longer contiguous in js/page.js — re-read this test");
const ROLL = SOURCE.slice(ra, rb);
assert.ok(/function windMsFor\(/.test(ROLL), "windMsFor left the roll slice");

/* ---------------- the stubs ----------------
   An element is a box, its class list, its children and one attribute. The gate asks five things of the page, so the stub
   answers five things: `.pc` cards on the board, child counts, text, `classList.contains`, and `artBase`'s href. */
function el(opts) {
  opts = opts || {};
  const classes = new Set(opts.cls || []);
  return {
    id: opts.id || "",
    children: new Array(opts.children || 0).fill(0),
    textContent: opts.text || "",
    classList: {
      contains(c) { return classes.has(c); },
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
    },
    _pc: opts.pc || 0,
    querySelectorAll(sel) { return sel === ".pc" ? new Array(this._pc).fill(0) : []; },
    _href: opts.href === undefined ? null : opts.href,
    getAttribute(k) { return k === "href" ? this._href : null; },
  };
}

function world(state) {
  const els = {
    matchLine: el({ id: "matchLine", text: state.matchLine }),
    rb: el({ id: "rb", children: state.rb }),
    bcols: el({ id: "bcols", pc: state.pc }),
    markers: el({ id: "markers", children: state.markers }),
    strips: el({ id: "strips", children: state.strips }),
    artBase: el({ id: "artBase", href: state.art }),
    reason: el({ id: "reason", cls: state.card ? ["on"] : [] }),
    waitcard: el({ id: "waitcard", cls: [] }),
    picker: el({ id: "picker", cls: [] }),
  };
  const doc = {
    title: "",
    titles: [],
    getElementById(id) { return els[id] || null; },
  };
  let queue = [];
  const timers = [];
  const clock = { now: 0 };
  const frames = { n: 0 };
  const raf = (fn) => { queue.push(fn); return queue.length; };
  const setTimer = (fn, ms) => { timers.push({ fn, due: clock.now + (ms || 0) }); return timers.length; };
  const DateStub = { now: () => clock.now };
  const vars = { VIEW: state.view, MATCH: { loaded: !!state.loaded, id: "1" }, players: new Array(state.players || 0).fill({}),
    DURATION: state.duration === undefined ? 1980 : state.duration, ART_SET: !!state.artSet,
    recordPending: () => !!state.pending };
  const factory = new Function("document", "requestAnimationFrame", "setTimeout", "Date",
    "VIEW", "MATCH", "players", "DURATION", "ART_SET", "recordPending",
    GATE + "\nreturn { contentMissing: contentMissing, contentReadyFrame: contentReadyFrame," +
      " CONTENT_WAIT_MS: CONTENT_WAIT_MS, cardUp: cardUp, noteLine: noteLine };");
  const api = factory(doc, raf, setTimer, DateStub, vars.VIEW, vars.MATCH, vars.players, vars.DURATION,
    vars.ART_SET, vars.recordPending);
  /* one frame: every queued callback runs, then the clock moves on — the order a browser paints in */
  function frame(ms) {
    const run = queue; queue = [];
    frames.n++;
    clock.now += ms === undefined ? 16 : ms;
    for (const fn of run) fn(clock.now);
    // timers due at the new time fire as well, in the same turn
    for (let i = timers.length - 1; i >= 0; i--) if (timers[i].due <= clock.now) { const t = timers.splice(i, 1)[0]; t.fn(); }
  }
  const api2 = { api, doc, els, frame, frames, clock, state,
    fill() { Object.assign(state, state.full); api2.apply(); },
    apply() {
      els.matchLine.textContent = state.matchLine;
      els.rb.children = new Array(state.rb).fill(0);
      els.bcols._pc = state.pc;
      els.markers.children = new Array(state.markers).fill(0);
      els.strips.children = new Array(state.strips).fill(0);
      els.artBase._href = state.art;
      els.reason.classList[state.card ? "add" : "remove"]("on");
    } };
  return api2;
}

/* THE TWO STATES THAT MATTER, both measured on the real page at the moment its sheet lifted: nothing drawn (a load that
   had not reached the board yet) and everything drawn (the ordinary open). */
const EMPTY_MAP = { view: "map", loaded: true, matchLine: "Match 76543210 \u00b7 33 min", players: 12, rb: 0, pc: 0,
  markers: 0, strips: 0, art: null, artSet: true };
const DRAWN_MAP = { view: "map", loaded: true, matchLine: "Match 76543210 \u00b7 33 min", players: 12, rb: 3, pc: 12,
  markers: 12, strips: 40, art: "img/map.webp", artSet: true };

test("the gate names what is missing, and only what the view shows", () => {
  const map = world({ ...EMPTY_MAP });
  assert.deepEqual(map.api.contentMissing(), ["#markers", "#strips", "#artBase"],
    "an empty map view must name the markers, the band and the plate");
  assert.deepEqual(world({ ...DRAWN_MAP }).api.contentMissing(), [], "a drawn map view must hold nothing back");

  const board = world({ ...EMPTY_MAP, view: "board" });
  assert.deepEqual(board.api.contentMissing(), ["#rb", "#bcols"],
    "an empty board must name the scoreline and the rows");
  const boardDrawn = world({ ...DRAWN_MAP, view: "board" });
  assert.deepEqual(boardDrawn.api.contentMissing(), [], "a drawn board must hold nothing back");

  /* THE BOARD'S ROWS ARE NOT THE MAP'S BUSINESS. Asking for them while the map is up would hold every sheet for a pane
     that has not been rendered on purpose. */
  const mapWithBoardEmpty = world({ ...DRAWN_MAP, view: "map", pc: 0, rb: 0 });
  assert.deepEqual(mapWithBoardEmpty.api.contentMissing(), [],
    "the map view must not wait on the board view's rows");

  /* AND A PLATE THE RECORD DOES NOT OWN IS NOT MISSING: a record whose map asset has no image never holds the sheet. */
  const noArt = world({ ...EMPTY_MAP, artSet: false });
  assert.ok(!noArt.api.contentMissing().includes("#artBase"), "a record with no map art must not wait for map art");
});

test("a page that has said something is an answer, not an empty container", () => {
  assert.deepEqual(world({ ...EMPTY_MAP, card: true }).api.contentMissing(), [],
    "the failure card is content: the sheet may lift over it");
  assert.deepEqual(world({ ...EMPTY_MAP, pending: true }).api.contentMissing(), [],
    "a record still being read is the board saying so");
  assert.deepEqual(world({ ...EMPTY_MAP, loaded: false }).api.contentMissing(), ["record"],
    "a record that has not been drawn at all is still missing — and is named as the record, not as ten containers");
});

test("the sheet waits one frame past the last container filling, then lifts", () => {
  const empty = world({ ...EMPTY_MAP });
  const done = [];
  empty.api.contentReadyFrame((miss) => done.push(miss));
  empty.frame(); empty.frame(); empty.frame();
  assert.equal(done.length, 0, "nothing may lift while the markers, the band and the plate are empty");

  /* READY ALREADY: the lift is still a FRAME away, never synchronous — the container that filled on the last painted
     frame is only known to be painted because a frame has run since. */
  const filled = world({ ...EMPTY_MAP, full: { markers: 12, strips: 40, art: "img/map.webp" } });
  const done2 = [];
  filled.fill();                      // the containers fill in one turn, as a paint does
  filled.api.contentReadyFrame((miss) => done2.push(miss));
  assert.equal(done2.length, 0, "the gate must never call back in the turn that asked it");
  filled.frame();                     // frame 1: the drawn page is now one frame old
  assert.equal(done2.length, 1, "the sheet lifts on the frame after the last container filled");
  assert.deepEqual(done2[0], [], "and it lifts with nothing missing");

  /* FILLED LATE: one frame to see it, one more because that frame is what painted it. */
  const late = world({ ...EMPTY_MAP, full: { markers: 12, strips: 40, art: "img/map.webp" } });
  const done3 = [];
  late.api.contentReadyFrame((miss) => done3.push(miss));
  late.frame();                       // the gate sees an empty page
  late.fill();                        // and now it is drawn
  late.frame();                       // the gate sees it drawn for the first time — not yet painted
  assert.equal(done3.length, 0, "the frame that drew it is the frame that has to be painted, so the lift waits for the next one");
  late.frame();
  assert.equal(done3.length, 1, "the next frame is the one that lifts");
});

test("the lift is retried until the DOM fills, and never hangs on it", () => {
  const w = world({ ...EMPTY_MAP, full: { markers: 12, strips: 40, art: "img/map.webp" } });
  const done = [];
  w.api.contentReadyFrame((miss) => done.push(miss));
  for (let i = 0; i < 10; i++) w.frame();          // 160 ms of an empty page: still held
  assert.equal(done.length, 0, "ten frames of an empty page must not lift the sheet");
  w.fill();                                        // the record's containers fill
  w.frame(); w.frame(); w.frame();
  assert.equal(done.length, 1, "the sheet lifts once the DOM behind it is drawn");

  /* THE CEILING. A page that never fills must not leave a cover on screen: the lift happens with the list in hand, and
     the panel's log says which containers it gave up on. */
  const stuck = world({ ...EMPTY_MAP });
  const done2 = [];
  stuck.api.contentReadyFrame((miss) => done2.push(miss));
  for (let i = 0; i < 200 && !done2.length; i++) stuck.frame();     // ~3.2 s of frames
  assert.equal(done2.length, 1, "the ceiling must always fire, or a cover stays on a page for ever");
  assert.deepEqual(done2[0], ["#markers", "#strips", "#artBase"], "and it hands back what was still empty");
  assert.match(stuck.doc.title, /^2DPS:NOTE sheet lifted at the ceiling, still empty: #markers,#strips,#artBase$/,
    "the panel's log carries the reason: " + JSON.stringify(stuck.doc.title));
  assert.ok(stuck.clock.now >= stuck.api.CONTENT_WAIT_MS, "the ceiling is the gate's own budget ("
    + stuck.api.CONTENT_WAIT_MS + " ms), not a hoped-for frame");
});

test("a document that never paints a frame still lifts the sheet", () => {
  /* CEF stops compositing when the game is loading: a cover that waits on a frame that never comes never lifts. The
     timer beside the frame loop is what covers that case, so it is tested with no frames at all. */
  const w = world({ ...EMPTY_MAP, full: { markers: 12, strips: 40, art: "img/map.webp" } });
  const done = [];
  w.api.contentReadyFrame((miss) => done.push(miss));
  w.clock.now += w.api.CONTENT_WAIT_MS + 40;
  // the ceiling timer is the only thing that can run
  for (let i = 0; i < 4 && !done.length; i++) w.frame(0);
  assert.equal(done.length, 1, "no frames at all must still end with the sheet lifted");
});

test("the wind-down leaves at the speed the spin was doing", () => {
  const factory = new Function(ROLL + "\nreturn { windMsFor: windMsFor, SPIN_PX_S: SPIN_PX_S, WIND_MS: WIND_MS };");
  const api = factory();
  /* the widest panel: six cards at 168 px and a 10 px gap is 1068 px of travel per loop */
  const w = 1068;
  const ms = api.windMsFor(w);
  assert.equal(ms, 5721, "the duration is 3d/v, in milliseconds");
  /* v(0) of a cubic ease-out covering d in T is exactly 3d/T — that identity is the whole fix */
  const joinPxS = 3 * w / (ms / 1000);
  assert.ok(Math.abs(joinPxS - api.SPIN_PX_S) < 1, "the join must be the spin's own " + api.SPIN_PX_S + " px/s, got "
    + joinPxS.toFixed(1));
  /* and the floor still holds for a strip too narrow to earn a longer wind-down */
  assert.equal(api.windMsFor(0), api.WIND_MS, "a strip with no width keeps the documented floor");
  assert.equal(api.windMsFor(200), api.WIND_MS, "3 * 200 / 560 = 1.07 s is under the floor, so the floor applies");
  /* a quartic ease over the SAME fixed 2400 ms is what the page shipped, and it left at 4d/T: */
  const shipped = 4 * w / (2400 / 1000);
  assert.ok(shipped > api.SPIN_PX_S * 3, "the shipped wind left at " + Math.round(shipped) + " px/s against a "
    + api.SPIN_PX_S + " px/s spin — that is the acceleration this test exists to prevent");
});

test("both sheets lift through the gate, and the CSS holds the page behind them", () => {
  /* THE WHEEL: its lift is the gate, not `openingLand`'s promise alone. */
  const wheel = SOURCE.slice(SOURCE.indexOf("      var sawOpening = OPEN.on || OPEN.skipped || UPGRADE;"),
    SOURCE.indexOf("      fetchNames();                  // never awaited"));
  assert.match(wheel, /contentReadyFrame\(function\(\)\{\s*openingHide\(\);/, "the wheel must lift through the gate");
  /* THE VERSUS SHEET: the tick's lift condition carries the same two facts. */
  assert.match(SOURCE, /if \(!contentMissing\(\)\.length\) CONTENT_PAINT\.frames\+\+;/,
    "the tick must count frames of a drawn page");
  assert.match(SOURCE, /VEIL_EASE && veilWarmDone\(\) && CONTENT_PAINT\.frames >= 1 &&/,
    "and the versus sheet must require one of them");
  assert.match(SOURCE, /if \(contentMissing\(\)\.length \|\| CONTENT_PAINT\.frames < 1\) return;/,
    "veilMaybeOpen must not open the sheet over an undrawn page either");
  /* THE PAGE BEHIND THE SHEET IS HELD, not crossfaded: `out` is added only after the sheet is hidden. */
  const hide = SOURCE.slice(SOURCE.indexOf("  function openingHide(){"), SOURCE.indexOf("  function openingStart(id){"));
  assert.match(hide, /if \(wasUp\) holdPage\(\);/, "the hide must hold the page before it starts fading");
  assert.match(hide, /host\.hidden = true;[\s\S]*if \(wasUp\) releasePage\(\);/,
    "and the page may only rise once the sheet is hidden");
  const css = fs.readFileSync(path.join(REPO_ROOT, "replay.css"), "utf8");
  assert.match(css, /body\.opening-reveal \.wrap\{opacity:0\}/, "the hold itself: the page at zero");
  assert.match(css, /body\.opening-reveal\.out \.wrap\{opacity:1;transition:opacity \.34s ease\}/,
    "and its release, short, once the sheet is gone");
  /* ONE BAND ABOVE EVERY TRANSIENT LAYER: the reveal's ghosts (80), the tooltip (99), the career window (120), the
     drawer (60) all used to paint over a loader at 40. */
  const z = Number((/#opening\{position:fixed;inset:0;z-index:(\d+);/.exec(css) || [])[1]);
  assert.ok(z >= 9000 - 10 && z < 9000, "the opening must sit in the loader band, under the versus veil (9000), got " + z);
  for (const layer of [/\.tip\{position:fixed;z-index:(\d+);/, /\.xwin\{position:fixed;inset:0;z-index:(\d+);/,
    /\.drawer\{position:fixed;inset:0;z-index:(\d+);/]) {
    const m = layer.exec(css);
    assert.ok(m && Number(m[1]) < z, "a transient layer must stay under the loader: " + layer);
  }
  assert.match(SOURCE, /z-index:8995/, "the art report stays under the sheets too");
});
