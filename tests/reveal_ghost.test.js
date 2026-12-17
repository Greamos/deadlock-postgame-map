"use strict";
/*
 * reveal_ghost.test.js — the swap as a crossfade, with the old values held still first.
 *
 * THE COMPLAINT, in the owner's words: "the old data fades away and while its gone its replaced … than when we have it
 * changed it shows the fade back and new data". The reveal that existed ran its two waves on the NEW nodes, because by
 * the time it ran the paint had already replaced the values: the page faded its own new answer out and back in, and the
 * number that had been there was gone with nothing for the eye to follow. So the values are now SNAPSHOTTED before the
 * paint (`revealSnapshot`), the waves run on those ghosts, and the matching new nodes come up underneath them.
 *
 * WHAT THIS FILE ASSERTS:
 *   1. the snapshot clones every measured node into ONE layer, at the box it occupied, showing the text it held, and
 *      takes no pointer events;
 *   2. the two-wave split is still the mask's: the node left of centre goes in the first wave, the one right of centre
 *      follows — and it is decided on the OLD boxes;
 *   3. the paint replaces the real text and the waves then run on the ghosts, with the new nodes faded in at the same
 *      offsets (a crossfade, not a fade on the answer);
 *   4. when the last ghost is gone the layer is removed and every real node the reveal touched has its inline opacity
 *      and transition cleared — nothing is left with a stale style;
 *   5. a snapshot that cannot be taken (no measurable boxes, no body) leaves the old behaviour intact and throws
 *      nothing;
 *   6. one line is logged, prefixed "reveal:", with the ghost count and the split.
 *
 * HOW the code under test is obtained: the same way `probe_retry.test.js` obtains the probe — a slice of `js/page.js`
 * evaluated with `new Function` over injected stubs, never a copy. The reveal is contiguous in the file (from
 * `var REVEAL = {` to the `window.PS2DReveal` assignment), so the anchor below is the whole flight. The DOM is a stub
 * of five methods; `Image` never loads, which pins the mask to its documented fallback split (left of centre first)
 * instead of leaving the waves to chance.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/reveal_ghost.test.js
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const SOURCE = fs.readFileSync(path.join(REPO_ROOT, "js", "page.js"), "utf8");

const FROM = "  var REVEAL = {";
const TO = "  try { window.PS2DReveal = revealPlay; }";
const a = SOURCE.indexOf(FROM);
const b = SOURCE.indexOf(TO);
assert.ok(a > 0 && b > a, "the reveal is no longer one contiguous run in js/page.js — re-read this test");
const CODE = SOURCE.slice(a, b);
assert.ok(/function revealSnapshot\(/.test(CODE), "revealSnapshot left the slice");
assert.ok(/function revealGhostClear\(/.test(CODE), "revealGhostClear left the slice");
/* the reveal must never animate the opening or the cards, whatever else changes */
assert.ok(!/#opening|\.vs-|\.osheet/.test(CODE.match(/var sel = "[^"]*"/)[0]), "the reveal selector reached the opening");

/* ---------------- the stub DOM ----------------
   Five methods and a rectangle: enough for a clone, a box, a layer and a style. Every element's computed look is the
   same three properties, because what the reveal copies is not the point — that it copies and pins is. */
function makeStyle() {
  const set = Object.create(null);
  const api = {
    set,
    setProperty(k, v) { set[String(k)] = String(v); },
    getPropertyValue(k) { return set[String(k)] || ""; },
  };
  for (const k of ["opacity", "transition"]) {
    Object.defineProperty(api, k, {
      get() { return set[k] === undefined ? "" : set[k]; },
      set(v) { set[k] = String(v); },
    });
  }
  // `cssText` is a declaration list, not one value: the layer is styled in one string, so read it back as properties
  Object.defineProperty(api, "cssText", {
    get() { return Object.keys(set).map((k) => `${k}:${set[k]}`).join(";"); },
    set(v) {
      String(v).split(";").forEach((pair) => {
        const i = pair.indexOf(":");
        if (i > 0) set[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
      });
    },
  });
  return api;
}

class El {
  constructor(tag, cls, text, box) {
    this.tagName = String(tag).toUpperCase();
    this.className = cls || "";
    this.textContent = text || "";
    this.style = makeStyle();
    this.attrs = Object.create(null);
    this.kids = [];
    this.parentNode = null;
    this.rect = box || { left: 0, top: 0, width: 0, height: 0 };
    this.look = { "font-family": "mono", "font-size": "11px", color: "#fff" };
  }
  getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { this.kids.push(c); c.parentNode = this; return c; }
  removeChild(c) { this.kids = this.kids.filter((k) => k !== c); c.parentNode = null; return c; }
  contains(n) { return n === this || this.kids.some((k) => k.contains(n)); }
  getBoundingClientRect() { return this.rect; }
  cloneNode() {
    const c = new El(this.tagName, this.className, this.textContent, this.rect);
    c.attrs = Object.assign(Object.create(null), this.attrs);
    this.kids.forEach((k) => c.appendChild(k.cloneNode(true)));
    return c;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => n.kids.forEach((k) => { if (matches(k, sel)) out.push(k); walk(k); });
    walk(this);
    return out;
  }
}
function matches(el, sel) {
  if (sel === "*") return true;
  if (sel === "[id]") return el.getAttribute("id") !== null;
  return false;
}

function harness(opts = {}) {
  const lines = [];
  const body = new El("body");
  const doc = {
    body: opts.noBody ? null : body,
    documentElement: { clientWidth: 1200, clientHeight: 800 },
    list: [],
    createElement: (tag) => new El(tag),
    querySelectorAll() { return this.list; },
  };
  // OLD values, laid out on the page: one left of centre, one right of centre, one with no box at all
  const left = new El("span", "num", "1234", { left: 100, top: 200, width: 60, height: 14 });
  const right = new El("span", "nm", "souls", { left: 900, top: 200, width: 80, height: 14 });
  const hidden = new El("span", "num", "0", { left: 0, top: 0, width: 0, height: 0 });
  doc.list = opts.noDom ? [] : [left, right, hidden];

  const factory = new Function(
    "document", "getComputedStyle", "Image", "window", "console", "artLog",
    CODE + "\nreturn { REVEAL: REVEAL, GHOST: GHOST, revealSnapshot: revealSnapshot, revealPlay: revealPlay," +
      " revealNodes: revealNodes, revealGhostClear: revealGhostClear, revealLayer: revealLayer };"
  );
  class DeadImage { set src(_v) { /* never loads: the mask falls back to left-of-centre */ } }
  const api = factory(
    doc,
    (el) => ({ getPropertyValue: (k) => el.look[k] || "" }),
    DeadImage,
    {},
    { log: (t) => lines.push(String(t)) },
    () => {}
  );
  api.REVEAL.FADE_MS = 600;              // a 300 ms half: three observations inside one reveal
  return { api, doc, body, left, right, hidden, lines };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("the snapshot holds the OLD text at the OLD box, in one layer, out of the pointer's way", () => {
  const h = harness();
  const out = h.api.revealSnapshot();

  assert.equal(out.ghosts, 2, "the two nodes with a box are held; the zero-size one is not");
  assert.deepEqual(out.wave, [1, 1], "left of centre goes first, right of centre follows");

  const layer = h.api.GHOST.layer;
  assert.ok(layer, "the layer exists");
  assert.equal(layer.parentNode, h.body, "and it is in the document, once");
  assert.equal(layer.style.getPropertyValue("pointer-events"), "none", "a picture, not a thing to click");
  assert.equal(h.body.kids.length, 1, "one layer, reused");

  const g = layer.kids[0];
  assert.equal(g.textContent, "1234", "the ghost says what the page said before the paint");
  assert.equal(g.style.getPropertyValue("left"), "100px", "pinned to the box it occupied");
  assert.equal(g.style.getPropertyValue("top"), "200px");
  assert.equal(g.style.getPropertyValue("width"), "60px");
  assert.equal(g.style.getPropertyValue("font-size"), "11px", "and it looks like the node it stands for");
  assert.equal(g.getAttribute("id"), null, "ids are stripped: a second #clock is not a second clock");
  assert.equal(g.style.getPropertyValue("transition"), "none", "no transition until the waves run");
});

test("the split is decided on the OLD boxes, and the ghosts are not mistaken for real nodes", () => {
  const h = harness();
  // somewhere the ghosts' own positions would land them on the other side of the mark if the split moved
  h.left.rect = { left: 900, top: 200, width: 60, height: 14 };
  h.right.rect = { left: 100, top: 200, width: 80, height: 14 };
  const out = h.api.revealSnapshot();
  assert.deepEqual(out.wave, [1, 1]);
  assert.equal(h.api.GHOST.wave[0][0].textContent, "souls", "the node measured left of centre is the first wave");

  // `.tlNum` is an unqualified selector: a ghost clone would otherwise come back as its own subject
  h.doc.list = h.doc.list.concat(h.api.GHOST.layer.kids);
  assert.equal(h.api.revealNodes().length, 3, "three real nodes, no ghosts");
});

test("old out, new in: two waves, one window each, on the ghosts and the answers together", async () => {
  const h = harness();
  h.api.revealSnapshot();
  const ghosts = h.api.GHOST.layer.kids.slice();

  // THE PAINT: the values are replaced while the ghosts stand there
  h.left.textContent = "2345";
  h.right.textContent = "net worth";

  const played = h.api.revealPlay();
  assert.equal(played, 2, "both ghosts are played");

  // both answers are hidden at the paint and come up inside their wave
  assert.equal(h.left.style.opacity, "0", "the new value starts where the ghost is standing");
  assert.equal(h.right.style.opacity, "0");
  assert.equal(h.left.style.transition, "opacity 300ms ease", "over one fade window, not the whole reveal");

  // the first wave's ghosts begin leaving at once, the second wave's at +FADE_MS
  await wait(60);
  assert.equal(ghosts[0].style.opacity, "0", "the ghost over the first wave is already leaving");
  assert.equal(ghosts[1].style.opacity, "1", "the second wave has not started");

  await wait(250);
  assert.equal(h.left.style.opacity, "1", "the first answer is back up in its wave");
  assert.equal(h.right.style.opacity, "0", "the second answer waits for its own wave");

  await wait(400);
  assert.equal(h.right.style.opacity, "1", "the second answer arrives after the first");
  assert.equal(ghosts[1].style.opacity, "0", "and its ghost has gone");

  // 1/2 on the way in: the node with no box lands in the second wave, which is where the old split always put it
  assert.match(h.lines.join("\n"), /reveal: 2 ghosts, 1 first, 1 after 600ms, 1\/2 new in their place/,
    "one line, in the page's channel");
});

test("when the ghosts are done the layer goes and nothing keeps a stale style", async () => {
  const h = harness();
  h.api.revealSnapshot();
  h.api.revealPlay();
  assert.ok(h.body.kids.length === 1, "the layer is up while the waves run");

  await wait(1150);     // FADE_MS + half + grace, with room
  assert.equal(h.api.GHOST.layer, null, "the layer is gone");
  assert.equal(h.body.kids.length, 0, "and removed from the document, not merely forgotten");
  assert.equal(h.left.style.opacity, "", "the answer is back on the stylesheet's opacity");
  assert.equal(h.left.style.transition, "", "and on the stylesheet's transition");
  assert.equal(h.right.style.opacity, "");
  assert.equal(h.right.style.transition, "");
  assert.equal(h.left.getAttribute("style"), null, "no empty style attribute left behind");
});

test("no boxes to hold still: the old behaviour stands, and nothing throws", async () => {
  const h = harness();
  h.left.rect = { left: 0, top: 0, width: 0, height: 0 };
  h.right.rect = { left: 0, top: 0, width: 0, height: 0 };
  assert.equal(h.api.revealSnapshot().ghosts, 0, "nothing measurable, nothing held");
  assert.equal(h.api.GHOST.live, false);
  assert.equal(h.api.GHOST.layer, null, "no empty layer is left in the document");

  const played = h.api.revealPlay();
  assert.equal(played, 3, "the reveal still plays, on the new text, as it did before");
  assert.match(h.lines.join("\n"), /reveal: 0 ghosts/, "and says so");
  assert.equal(h.left.style.transition, "opacity 300ms ease", "the old fade is armed on the same window");
  // a node with no box is a node with no idea where it is, so the old split put it in the second wave — its fade
  // starts at +FADE_MS, which is why the observation waits for the delay rather than the next tick
  await wait(650);
  assert.equal(h.left.style.opacity, "0", "the fade out and back in is the fallback it always was");
  assert.equal(h.right.style.opacity, "0");
});

test("a page with no body or no document is not a crash", () => {
  const noBody = harness({ noBody: true });
  assert.deepEqual(noBody.api.revealSnapshot(), { ghosts: 0, wave: [0, 0] }, "no body: nothing is held still");
  assert.equal(noBody.api.revealPlay(), 3, "and the paint that happened is still revealed the way it always was");

  const noDom = harness({ noDom: true });
  assert.equal(noDom.api.revealSnapshot().ghosts, 0);
  assert.equal(noDom.api.revealPlay(), 0);
  assert.equal(noDom.body.kids.length, 0);

  // and the destructive path is safe with nothing to destroy
  assert.doesNotThrow(() => noDom.api.revealGhostClear());
  assert.doesNotThrow(() => noDom.api.revealGhostClear());
});
