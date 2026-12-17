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
/* AND IT MUST REACH EVERY VIEW THAT SHOWS A VALUE, and must never touch the opening or the cards. The first version
   held the panes and the timeline only, because the Board tab does not use `.num`/`.nm`; a virtual screen then showed
   five ghosts and not one of them a number, while the twelve rows a reader is reading cut away. These are the units
   each view is made of — lose one and that view goes back to cutting away silently. */
const SELECTOR = CODE.match(/var REVEAL_SEL = "[^"]*"/)[0];
assert.ok(SELECTOR, "the reveal's subject list left the slice — re-read this test");
assert.ok(!/#opening|\.vs-|\.osheet/.test(SELECTOR), "the reveal selector reached the opening");
for (const unit of ["#bcols .net", "#bcols .kda", "#bcols .nums", "#rb .sc", "#sbWrap td[data-k]", "#matchLine", "#clock"])
  assert.ok(SELECTOR.includes(unit), `the reveal no longer holds ${unit}`);
/* A WHOLE CARD IS THE WRONG UNIT, and the screen said so: the ghost pinned exactly on the card (L330 W582 against
   L330 W582) and put its text a few hundred pixels off inside it, because a clone keeps class names and not
   `grid-template-columns`. A ghost is a picture of a value, so it is a value-sized node. */
assert.ok(!/#bcols \.pc/.test(SELECTOR), "the reveal is cloning whole cards again — their insides re-flow");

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
  const classes = new Set();
  const doc = {
    body: opts.noBody ? null : body,
    documentElement: {
      clientWidth: 1200, clientHeight: 800,
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      appendChild: (el) => { doc.head = el; return el; },
    },
    head: null,
    list: [],
    createElement: (tag) => new El(tag),
    getElementById: (id) => (doc.head && doc.head.id === id ? doc.head : null),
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
      " revealNodes: revealNodes, revealGhostClear: revealGhostClear, revealLayer: revealLayer," +
      " setWash: function(v){ SWAP_WASH = v; }, getWash: function(){ return SWAP_WASH; } };"
  );
  let images = 0;
  class DeadImage {
    constructor() { images += 1; }
    set src(_v) { /* never loads: the mask falls back to left-of-centre */ }
  }
  const api = factory(
    doc,
    (el) => ({ getPropertyValue: (k) => el.look[k] || "" }),
    DeadImage,
    {},
    { log: (t) => lines.push(String(t)) },
    () => {}
  );
  api.REVEAL.FADE_MS = 600;              // a 300 ms half: three observations inside one reveal
  /* THE WASH IS OFF BY DEFAULT NOW (`SWAP_WASH` false: the owner asked for a plain fade), so the tests that are about
     the wash turn it back on — that is the same one-edit switch the page exposes, and keeping them is what proves the
     old behaviour is still reachable. `{ wash: false }` is the shipped default. */
  api.setWash(opts.wash === false ? false : true);
  return { api, doc, body, left, right, hidden, lines, images: () => images };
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

test("old out, the swap, then new in: one legible value at every instant", async () => {
  const h = harness();
  h.api.revealSnapshot();
  const ghosts = h.api.GHOST.layer.kids.slice();

  // THE PAINT: the values are replaced while the ghosts stand there, and the answers are held out of sight
  h.left.textContent = "2345";
  h.right.textContent = "net worth";

  const played = h.api.revealPlay();
  assert.equal(played, 2, "both ghosts are taken away");
  /* THE HOLD IS A RULE, NOT AN INLINE STYLE. Writing opacity on each node meant a repaint between the paint and the
     fade-in (a name arriving repaints the cards) created fresh nodes with no inline style, and they flashed up
     mid-wash. The rule on <html> survives the rebuild; the inline write is beat three's business, and doing it here is
     what made a "held" node interpolate down from 1 instead of starting at 0. */
  assert.equal(h.doc.documentElement.classList.contains("ps2d-wash"), true, "the wash class is on");
  assert.match(h.doc.head.textContent, /html\.ps2d-wash \.wrap #bcols \.net[,{]/,
    "and the rule it enables is the reveal's own subject list, scoped to .wrap so it cannot hide the ghosts");
  assert.equal(h.left.style.opacity, "", "nothing is written inline at the paint");

  await wait(60);
  assert.equal(ghosts[0].style.opacity, "0", "the first wave is on its way out");
  assert.equal(ghosts[1].style.opacity, "1", "the second wave has not started");

  await wait(1050);                      // past the out phase and the held beat (back = 600 + 300 + 160)
  assert.equal(ghosts[1].style.opacity, "0", "the last ghost has gone");
  assert.equal(h.doc.documentElement.classList.contains("ps2d-wash"), false, "and the held rule comes off with it");
  assert.equal(h.left.style.opacity, "1", "the answer comes back in its wave");
  assert.equal(h.right.style.opacity, "0", "the second wave waits its turn");

  await wait(800);
  assert.equal(h.right.style.opacity, "1", "and the second answer follows");

  assert.match(h.lines.join("\n"), /reveal: 2 ghosts out, 1 then 1 at \+600ms, 3 values held 1060ms and back in 1\/2/,
    "one line, in the page's channel, saying what the wash did");
});

test("when the wash is over the layer goes and nothing keeps a stale style", async () => {
  const h = harness();
  h.api.revealSnapshot();
  h.api.revealPlay();
  assert.ok(h.body.kids.length === 1, "the layer is up while the wash runs");

  await wait(2200);     // back + FADE_MS + half + grace, with room
  assert.equal(h.api.GHOST.layer, null, "the layer is gone");
  assert.equal(h.body.kids.length, 0, "and removed from the document, not merely forgotten");
  assert.equal(h.left.style.opacity, "", "the answer is back on the stylesheet's opacity");
  assert.equal(h.left.style.transition, "", "and on the stylesheet's transition");
  assert.equal(h.right.style.opacity, "");
  assert.equal(h.right.style.transition, "");
  assert.equal(h.left.getAttribute("style"), null, "no empty style attribute left behind");
});

test("nothing to take away: the answers fade in, they do not blink out", async () => {
  const h = harness();
  h.left.rect = { left: 0, top: 0, width: 0, height: 0 };
  h.right.rect = { left: 0, top: 0, width: 0, height: 0 };
  assert.equal(h.api.revealSnapshot().ghosts, 0, "nothing measurable, nothing held");
  assert.equal(h.api.GHOST.live, false);
  assert.equal(h.api.GHOST.layer, null, "no empty layer is left in the document");

  const played = h.api.revealPlay();
  assert.equal(played, 3, "the reveal still plays, on the new text");
  assert.match(h.lines.join("\n"), /reveal: 0 ghosts/, "and says so");
  assert.equal(h.left.style.opacity, "0", "held, so the fade has somewhere to come from");
  // a node with no box is a node with no idea where it is, so the split puts all of them in the second wave: they come
  // up after HOLD_MS + FADE_MS, which is why the observation waits for the delay rather than the next tick
  await wait(900);
  assert.equal(h.left.style.opacity, "1", "the value is up rather than having blinked out and back");
  assert.equal(h.right.style.opacity, "1", "both of them, in the wave the split gave them");
});

test("the shipped default is one crossfade: everything out, then everything in, and no mark", async () => {
  /* `SWAP_WASH` is false in js/page.js: the owner's "the heightmap removed … so it's a normal fade". This is that
     default, and it is the one case the wash tests above do not cover. */
  const h = harness({ wash: false });
  assert.equal(h.api.getWash(), false, "the file ships with the wash off");
  const out = h.api.revealSnapshot();
  assert.deepEqual(out.wave, [2, 0], "the mask does not split anything: both nodes are one wave");
  assert.equal(h.images(), 0, "and the mark is never even fetched");

  const ghosts = h.api.GHOST.layer.kids.slice();
  h.left.textContent = "2345";
  h.right.textContent = "net worth";
  assert.equal(h.api.revealPlay(), 2, "both ghosts are taken away in the same beat");

  assert.equal(h.doc.documentElement.classList.contains("ps2d-wash"), false, "no held rule is armed");
  assert.equal(h.doc.head, null, "and no stylesheet is written");
  await wait(40);
  assert.equal(ghosts[0].style.opacity, "0", "the first ghost is going");
  assert.equal(ghosts[1].style.opacity, "0", "and so is the second: one beat, not two");

  await wait(600);
  assert.equal(h.left.style.opacity, "1", "the first value is back");
  assert.equal(h.right.style.opacity, "1", "and the second is back with it, not after it");
  assert.match(h.lines.join("\n"), /reveal: plain crossfade, 2 ghosts out, 3 values in, one beat each/,
    "the page says which swap it played");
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
