"use strict";
/*
 * board_symmetry.test.js — the board's two halves are ONE row, read from the seam outward.
 *
 * WHY THIS FILE EXISTS. The left and right halves of the board have drifted apart three times, every time the same
 * way: each half was written out by hand, so a cell added to one of them, an alignment changed on one of them, or a
 * gutter carried as a `margin-left` instead of a `gap` moved one half and not the other. The owner's report of the
 * third one, verbatim: "it is the right art, it just didnt look good and symmetrical".
 *
 * THE RULE THE STYLESHEET NOW FOLLOWS, and the only rule this file checks:
 *
 *     strip  ·  K/D/A  ·  souls  ·  name  ·  portrait        (right half, left to right)
 *     portrait  ·  name  ·  souls  ·  K/D/A  ·  strip        (left half, left to right)
 *     (outer)                              (seam) (seam)                             (outer)
 *
 * — that is, the left half is the right half reflected about the seam. It is produced by ONE `direction:rtl` on the
 * left half's row, never by a second assignment of the same cells, because a second assignment is a second thing to
 * get wrong. So the checks below are not "do the two halves look the same": they are
 *
 *   1. there is exactly ONE declaration of the row's tracks, and no `.bteam.t1` rule declares geometry at all;
 *   2. the tracks are written in the order the design reads — K/D/A, souls, name, portrait — so the figures and the
 *      strip are on the seam side and the portrait owns the last (outer) track, in both halves by construction;
 *   3. the mirror itself is present, and it is a `direction` and nothing else;
 *   4. the strip is a window of ONE width, pinned to the seam by `justify-content:flex-start` on the line, and its six
 *      chips and their gutters add up to exactly that width (so the ceiling can never clip a chip in one half only);
 *   5. nothing on the row is aligned with a physical `left`/`right` or spaced with a physical `margin-left`/`-right`,
 *      because a physical value does not turn round with the direction and is exactly how the halves drifted before;
 *   6. the row's own stack of three tracks is intact — the name block owns two of them and the strip the third — so no
 *      line can be printed through another. That one is not about the mirror, it is about the same bug class: a row
 *      that is only as tall as one of its two lines has to put the other one somewhere, and it chose the account name.
 *
 * WHAT THIS FILE DOES NOT DO: it does not lay anything out. It reads replay.css as text. A rule can satisfy every
 * assertion here and still be ugly; what it cannot do any more is be true of one half and false of the other.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/board_symmetry.test.js
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const RAW = fs.readFileSync(path.join(REPO_ROOT, "replay.css"), "utf8");
const HTML = fs.readFileSync(path.join(REPO_ROOT, "replay.html"), "utf8");

/* Comments are prose, not declarations: a `margin-left` quoted inside a comment must not fail check 5. */
const CSS = RAW.replace(/\/\*[\s\S]*?\*\//g, "");

/* Every rule, flattened out of its at-rule wrappers, with the selector list untouched. `@media` bodies are walked, so a
   media query that moves one half and not the other is caught too — the 1400px block below is the one that exists. */
const RULES = [];
(function scan(from, to) {
  let i = from, selAt = from;
  while (i < to) {
    if (CSS[i] === "{") {
      const sel = CSS.slice(selAt, i).trim();
      let depth = 1, j = i + 1;
      while (j < to && depth > 0) {
        if (CSS[j] === "{") depth++;
        else if (CSS[j] === "}") depth--;
        j++;
      }
      const body = CSS.slice(i + 1, j - 1);
      if (sel.startsWith("@")) scan(i + 1, j - 1);
      else RULES.push({ sel, body });
      i = j;
      selAt = j;
    } else i++;
  }
})(0, CSS.length);

/* The declarations of one body, last-one-wins, as a plain object. */
function decls(body) {
  const out = {};
  for (const part of body.split(";")) {
    const at = part.indexOf(":");
    if (at < 0) continue;
    const prop = part.slice(0, at).trim().toLowerCase();
    if (prop) out[prop] = part.slice(at + 1).trim();
  }
  return out;
}

/* Every rule whose selector list contains `sel` EXACTLY (`.a,.b` is two selectors), anywhere in the file. */
function rulesFor(sel) {
  const found = [];
  for (const r of RULES) {
    if (r.sel.split(",").map((s) => s.trim()).includes(sel)) found.push(decls(r.body));
  }
  return found;
}

/* The one value a selector declares for a property, or undefined. Two different values for one property on one
   selector is itself a bug (which one wins depends on source order), so it is reported as such. */
function value(sel, prop) {
  const all = rulesFor(sel).map((d) => d[prop]).filter((v) => v !== undefined);
  if (all.length > 1) {
    const distinct = [...new Set(all)];
    assert.equal(distinct.length, 1, `${sel} declares ${prop} ${all.length} times: ${all.join(" | ")}`);
  }
  return all[all.length - 1];
}

/* ── 1. ONE declaration of the row's tracks, and the left half declares no geometry ─────────────────────────────── */

const ROW = ".bteam .pc";
const MIRROR = ".bteam.t1 .pc";

test("the row's tracks are declared once, and the left half is that grid turned round", () => {
  const templates = RULES.filter((r) => "grid-template-columns" in decls(r.body))
    .filter((r) => /\.bteam(\.t1|\.t2)?\s+\.pc$/.test(r.sel.split(",")[0].trim()));
  assert.equal(templates.length, 1, "exactly one .bteam row grid — a second one is a second thing to keep in sync");
  assert.equal(templates[0].sel.trim(), ROW, "and it is the base row, not a per-team override");

  /* THE MIRROR IS THE DIRECTION AND NOTHING ELSE. This is the whole anti-drift rule: if a geometry property ever has to
     be written for `.bteam.t1` as well, the two halves are being maintained separately again. */
  const GEOMETRY = /^(grid-|flex-|align-|justify-|margin|padding|gap|row-gap|column-gap|width|height|min-|max-|inset|top|right|bottom|left|order|float|text-align|direction)/;
  const t1 = RULES.filter((r) => /\.bteam\.t1\s+\.pc\b/.test(r.sel));
  assert.ok(t1.length >= 1, "the left half's row exists");
  for (const rule of t1) {
    for (const prop of Object.keys(decls(rule.body))) {
      if (!GEOMETRY.test(prop)) continue;                      // a colour or a background may differ per team
      assert.equal(prop, "direction",
        `${rule.sel} declares \`${prop}\`: the left half may only be its own direction. Everything else belongs to the one row.`);
    }
  }
});

/* ── 2. The tracks are written in the order the row reads: figures, figure, name, portrait ──────────────────────── */

test("the tracks run from the seam outward: K/D/A, souls, name, portrait", () => {
  const tracks = value(ROW, "grid-template-columns");
  assert.equal(tracks, "var(--kda) var(--net) minmax(var(--who),1fr) var(--pcol)",
    "the four tracks, seam first: the portrait's track is LAST, so it is pinned to the outer edge");

  /* and the cells land in those tracks in that order — the same four declarations serve both halves */
  assert.equal(value(".bteam .pc .kda", "grid-column"), "1", "K/D/A is the seam-most cell of the row");
  assert.equal(value(".bteam .pc .net", "grid-column"), "2", "souls sits between K/D/A and the name");
  assert.equal(value(".bteam .pc .who", "grid-column"), "3", "the name");
  assert.equal(value(".bteam .pc .face", "grid-column"), "4", "the portrait owns the outer track");

  /* the strip's line is the three seam-side tracks and never the portrait's */
  for (const cell of [".bteam .pc .line2", ".bteam .pc .kit", ".bteam .pc .mode"]) {
    assert.equal(value(cell, "grid-column"), "1 / 4",
      `${cell} spans the seam-side tracks and stops at the portrait`);
  }
});

/* ── 3. The mirror itself ──────────────────────────────────────────────────────────────────────────────────────── */

test("the left half is one `direction:rtl`, and the header is the same trick", () => {
  assert.equal(value(MIRROR, "direction"), "rtl",
    "`direction` reverses the grid's inline axis, the flex rows on it and every `start`/`end` with them");
  assert.equal(value(".bteam.t1 .hd", "direction"), "rtl", "the team header turns round the same way");
  assert.equal(value(ROW, "direction"), undefined, "the base row declares no direction: it IS the right half");

  /* the header's count is placed with the same logical margin in both halves, so it needs no per-team rule */
  assert.equal(value(".bteam .hd .v", "margin-inline-start"), "auto",
    "the count sits at the outer end of the header through the logical side, not through `margin-left`");
  assert.equal(rulesFor(".bteam.t1 .hd .v").length, 0,
    "and the left half needs no rule of its own to put it there");
});

/* ── 4. The strip: one width, pinned to the seam, and its chips add up to it ───────────────────────────────────── */

test("the strip is a 130px window at the seam, and six 20px chips on a 2px gutter fill it exactly", () => {
  const ceiling = value(".bteam", "--strip");
  assert.equal(ceiling, "130px", "the owner's ceiling");

  const kit = decls(RULES.find((r) => r.sel === ".bteam .rows .pc.it .kit").body);
  assert.equal(kit["flex"], "0 1 var(--strip)",
    "fixed at the ceiling and allowed to shrink, never to grow: every row's strip box is the same width, which is " +
    "what keeps the figures and the awards on one vertical line down the column");
  assert.equal(kit["justify-content"], "flex-end",
    "the chips pack against the main-end — with `row-reverse` that is the seam side in the right half and, through " +
    "`direction`, the seam side in the left half too");
  assert.equal(kit["flex-direction"], "row-reverse",
    "so the NEWEST chip is the one against the seam and a long build sheds its oldest purchases off the outer end");

  const chip = decls(RULES.find((r) => r.sel === ".bteam .rows .pc.it .kit .it,.bteam .rows .pc.it .kit .ph").body);
  assert.equal(chip["width"], "20px", "the owner's chip");
  assert.equal(chip["flex"], "0 0 20px", "and it may not stretch: a stretched chip is a different pitch per row");
  assert.equal(chip["margin"], "0", "no per-chip margin: the gutter is the strip's `gap`, which turns round with it");

  const gap = parseFloat(kit["gap"]);
  assert.equal(gap, 2, "the owner's gutter");
  assert.equal(6 * 20 + 5 * gap, parseFloat(ceiling),
    "six chips and their five gutters are EXACTLY the ceiling, so the sixth chip is never half-cut — the arithmetic " +
    "the old `margin-left: 2px` broke (six margins is 132, not 130)");

  /* the line the strip sits on, and the line's own packing side */
  assert.equal(value(".bteam .rows .pc.it .line2", "height"), "22px", "the owner's line");
  assert.equal(value(".bteam .rows .pc.it .line2", "justify-content"), "flex-start",
    "the line's blocks start at the seam, so the strip is the seam-most thing on it");
  assert.equal(rulesFor(".bteam.t1 .pc .kit").length, 0, "the strip needs no per-team rule");
  assert.equal(rulesFor(".bteam.t1 .pc .line2").length, 0, "and neither does the line");
});

/* ── 5. Nothing on the row is aligned or spaced physically ─────────────────────────────────────────────────────── */

test("the row aligns and spaces with logical sides only, so every value turns round with the direction", () => {
  const PHYSICAL = /(^|;)\s*(margin|padding)-(left|right)\s*:|(^|;)\s*text-align\s*:\s*(left|right)\b|(^|;)\s*(float|order)\s*:/;
  const ROW_SEL = /\.bteam[^{]*\.pc|\.pc(\.it)?\s|^\.pc$|\.pc\s+\./;
  for (const rule of RULES) {
    if (!ROW_SEL.test(rule.sel)) continue;
    const hit = rule.body.match(PHYSICAL);
    assert.equal(hit, null,
      hit ? `${rule.sel} uses a physical side (${hit[0].trim()}). A physical value is true of one half and false of ` +
        "the other, which is how these two halves drifted the first three times." : "");
  }
  /* and the alignment that IS there is the reading-direction one */
  assert.equal(value(".bteam .pc", "text-align"), "start", "the row's text starts at the seam in both halves");
  assert.equal(value(".bteam .pc .net", "text-align"), "start", "so does the souls figure");
  assert.equal(value(".bteam .pc .kda", "text-align"), "start", "and K/D/A");
  assert.equal(value(".bteam .rows .pc.it .marks", "margin-inline-start"), "0",
    "the awards are spaced by the line's `gap`, not by a side-specific margin");
});

/* ── 6. The row's stack: three tracks, and no line may print through another ───────────────────────────────────── */

test("the name block owns the first row and the strip the second", () => {
  /* THIS TEST IS HERE BECAUSE THE ROW GAINED A TRACK, and it asserts the new shape rather than the old one: the owner's
     screenshot showed item chips painted across the account line under each hero name, which is what a two-line name
     block does when it is given one row and the strip is given the next. Both halves share this stack — it is declared
     once — so it belongs in this file, next to the mirror it has to stay true for. */
  /* TWO TRACKS, NO SPANS. It was three, with the name block spanning the first two — and a `span 2` over two `auto`
     tracks is sized by distribution, which the two halves did not resolve identically: the name and the figures ended up
     in opposite vertical orders. One line per track, and the vertical order is the declarations themselves. */
  assert.equal(value(".bteam .rows .pc", "grid-template-rows"), "auto auto",
    "two tracks: the name block's line and the strip's line");
  assert.equal(value(".bteam .pc .who", "grid-row"), "1",
    "the name over the account is one block in row 1 — the strip can only start below it");
  assert.equal(value(".bteam .pc .net", "grid-row"), "1", "the souls figure shares that row and is centred in it");
  assert.equal(value(".bteam .pc .kda", "grid-row"), "1", "and K/D/A beside it on the same line");
  assert.equal(value(".bteam .pc .line2", "grid-row"), "2", "the strip's line is the second row");
  assert.equal(value(".bteam .pc .kit", "grid-row"), "2", "the row's other build line, in the views that draw it");
  assert.equal(value(".bteam .pc .face", "grid-row"), "1 / span 2", "the portrait spans both tracks");

  assert.equal(value(".bteam .rows .pc", "row-gap"), "2px", "the gap between the name block and the strip");

  /* AND THE ROW IS NEVER SHORTER THAN THAT STACK. `minmax(0,1fr)` let the panel squeeze a row to ~40px, and 40px of
     box for 56px of stack is the bug itself. The floor is the sum, written out, so shrinking any part of the stack
     without the floor fails here. */
  /* the name block is 13px of hero name + 3px of air + 14px of account, and the air is part of the floor: the two
     lines used to sit 1px apart, which is the owner's "the username is too close to the text underneath" */
  const NAME_BLOCK = 13 + 3 + 14;
  /* the three numbers the block is made of, asserted so the floor above cannot quietly become arithmetic about a block
     that no longer exists: the hero name's line box, the air under it, and the account line's fixed height */
  assert.equal(value(".pc .who b", "line-height"), "13px", "the hero name's line box");
  assert.equal(value(".pc .who", "gap"), "3px", "the air between the two lines of the name block");
  assert.equal(value(".pc .who .acct", "height"), "14px", "the account line's fixed height");
  const floor = parseFloat(value(".bteam", "--row-min"));
  assert.equal(floor, NAME_BLOCK + 2 + 22 + 4,
    "a row's floor is its own stack: " + NAME_BLOCK + "px of name block, the 2px gap, the 22px strip line, 2+2 of padding");
  assert.equal(value(".bteam .rows", "grid-auto-rows"), "minmax(var(--row-min),1fr)",
    "the floor, and `1fr` above it so six rows still open up and fill a taller panel");
  assert.equal(value(".bteam .rows", "scrollbar-gutter"), "stable",
    "and the gutter is reserved in BOTH halves, so a scrollbar can never make one half narrower than the other");
});

/* ── 7. The mirror mirrors BOXES, never digits ────────────────────────────────────────────────────────────────── */

test("every text-bearing cell in the left half is isolated LTR, so its digits read", () => {
  /* `direction:rtl` on the left half is what makes the halves mirror, and it is also what makes the bidi algorithm
     reorder the thousands groups inside an LTR run: `2 142` paints as `214 2`, `2 061` as `061 2` — the owner's "the
     left money is backwards? last number is the first". The fix is per cell: `unicode-bidi:isolate` marks the run as a
     self-contained unit and `direction:ltr` lays it out the way numbers read everywhere. The box still mirrors, because
     it is the parent's direction that places it.
     THIS IS THE ASSERTION THAT KEEPS IT. The first round of the fix covered six cells and missed the ones that carry
     figures inside the trio and the award chips, so the list below is exhaustive on purpose: a new text cell in the row
     that is not isolated here fails this test, and it should. */
  const LEAVES = [".kda", ".net", ".nums", ".tk b", ".mk", ".mtx", ".mnum", ".who b", ".who i", ".acct"];
  for (const leaf of LEAVES) {
    const sel = ".bteam.t1 .pc " + leaf;
    assert.equal(value(sel, "unicode-bidi"), "isolate", `${sel} must isolate its own run`);
    assert.equal(value(sel, "direction"), "ltr", `${sel} must read left to right`);
  }
  /* and the mirror itself is untouched by any of it: the ROW is still the thing that turns round */
  assert.equal(value(".bteam.t1 .pc", "direction"), "rtl", "the box still mirrors");
  /* the two figure cells are placed by `justify-self:start` rather than by `text-align`, so being `direction:ltr`
     cannot drag them off the seam in the mirrored half */
  for (const cell of [".bteam .pc .kda", ".bteam .pc .net"]) {
    assert.equal(value(cell, "justify-self"), "start", `${cell} hugs the inline start as a box, not as text`);
  }
});

/* ── 8. The block axis is not part of the mirror ──────────────────────────────────────────────────────────────── */

test("both halves stack the same way down the row", () => {
  /* THE PROPERTY THAT JUST PROVED ITSELF UNASSERTED. The inline axis mirrors — that is the direction — but the BLOCK
     axis must not: the same thing on top, the same thing underneath, in both halves. It broke because the row used
     `span 2` over two `auto` tracks, and a spanning item's size is *distributed*, which is engine work the two halves
     can resolve differently. So the assertion is that every cell names its own row, that the tracks are written out,
     and that no per-team rule touches a row at all. */
  assert.equal(value(".bteam .rows .pc", "grid-template-rows"), "auto auto",
    "two explicit tracks, so neither half has a distribution to get wrong");
  const ROWS = { ".bteam .pc .who": "1", ".bteam .pc .net": "1", ".bteam .pc .kda": "1",
    ".bteam .pc .line2": "2", ".bteam .pc .kit": "2", ".bteam .pc .mode": "2", ".bteam .pc .face": "1 / span 2" };
  for (const [sel, row] of Object.entries(ROWS)) {
    assert.equal(value(sel, "grid-row"), row, `${sel} is on grid row ${row}`);
  }
  /* and the alignment inside those tracks is declared, not inherited, so "centred against the name block" is the same
     statement on both sides */
  assert.equal(value(".bteam .pc .net", "align-self"), "center", "the souls figure centres in the name block's row");
  assert.equal(value(".bteam .pc .kda", "align-self"), "center", "so does K/D/A");
  assert.equal(value(".bteam .pc .who", "align-self"), "start", "and the name block starts at the top of it");
  /* NOTHING PER-TEAM MAY TOUCH THE BLOCK AXIS: a `grid-row`, a track list or an `align-self` under `.t1`/`.t2` is the
     only way these two stacks could ever diverge again. */
  const BLOCK = /^(grid-row|grid-template-rows|grid-auto-rows|align-self)$/;
  for (const team of [".bteam.t1", ".bteam.t2"]) {
    for (const cell of [".pc", ".pc .who", ".pc .net", ".pc .kda", ".pc .line2", ".rows .pc"]) {
      for (const rule of rulesFor(team + " " + cell)) {
        for (const prop of Object.keys(rule)) {
          assert.ok(!BLOCK.test(prop), `${team} ${cell} declares \`${prop}\`: the block axis belongs to the one row`);
        }
      }
    }
  }
});

/* ── 9. The band cannot be a stretched box again ─────────────────────────────────────────────────────────────── */

test("the result band holds its height, and the tab bar is not paying for it", () => {
  /* The band held ~100px of empty sheet behind one line of text because it had no height of its own and its contents
     were stretched to the column: "why so much blank space?". `flex:0 0 auto` pins it to its content and
     `align-items:center` centres that content, so the band is its own height and every other px goes to a player row.
     A height, a `min-height`, or a `stretch` coming back here is the same bug and fails this. */
  /* THE OWNER PINNED IT, so the pin is what this asserts. Two attempts at the parent (a floor, then `flex:0 0 auto`)
     did nothing, because the growth was inside the band: its blocks were `align-items:stretch` children of a bar with no
     height of its own. `height` + `min-height` + `overflow:hidden` + `align-items:center` is what finally held it at one
     line, and this test is why it stays there. */
  assert.equal(value(".rb", "flex"), "0 0 auto", "the band never grows into the column");
  /* THE PIN MOVED 28px -> 31px in the clipping fix: the live screen at zoom 1.28 showed the tally's lower half
     sliced by the bottom border — the 28px pin had been computed from font metrics and had forgotten the .mid's
     own vertical padding. Every line box is now an explicit px line-height and the height is their measured sum
     (clock 15 + gap 1 + tally 10 + .mid padding 2 = 28px content, + 1px slack, + 2px borders = 31px). The pin
     moved with the measurement, not to make a failure pass — a height above 31px is still the stretched-box bug
     and fails, and a height below it clips the tally again. */
  assert.equal(value(".rb", "height"), "31px", "the measured two-line middle (explicit line boxes + padding + borders) fits without clipping");
  assert.equal(value(".rb", "min-height"), "31px", "and the same floor, so no content can open it up again");
  assert.equal(value(".rb", "align-items"), "center", "content centred in the band, never stretched");
  assert.equal(value(".rb", "overflow"), "hidden", "with the clip as the last resort");
  /* the tab bar on the board is thinner than the shared one, and it is the board's alone */
  assert.equal(value(".wrap[data-view=\"board\"] .top", "height"), "20px", "the board's tab bar");
  assert.equal(value(".top", "height"), "28px", "the shared bar, squeezed from 34px in the same redesign");
});

/* ── 10. The board has ONE control row, and it is the tab bar ─────────────────────────────────────────────────── */

test("the rows/items control exists once, and the board has no second control row", () => {
  /* The owner's red box was a whole empty strip across the top of the board: `ROWS` and the `ITEMS` dropdown on a row of
     their own, above the result band, with nothing to their right — and after the control moved into the tab bar there
     were two copies of it. The row is now DELETED FROM THE MARKUP, not hidden, because a hidden row is a row that comes
     back the moment some later rule wants it. These four assertions are what make a second copy a failing test rather
     than something to notice in a screenshot. */
  const wrappers = HTML.split('id="bMenuWrap"').length - 1;
  const buttons = HTML.split('id="bMenuBtn"').length - 1;
  assert.equal(wrappers, 1, "exactly one ROWS/ITEMS control in the page — a second copy is what the owner circled");
  assert.equal(buttons, 1, "and exactly one button for it");
  /* it lives in the tab bar, not in a row of its own under it */
  const header = HTML.slice(HTML.indexOf('<header class="top">'), HTML.indexOf("</header>"));
  assert.ok(header.includes('id="bMenuWrap"'), "the control is inside the tab bar");
  /* and the strip it used to sit on does not exist at all — not `display:none`, not with its rules left behind */
  assert.ok(!/class="bview"/.test(HTML), "no `.bview` row in the markup");
  assert.equal(rulesFor(".bview").length, 0, "and no `.bview` rule in the stylesheet waiting for it");
  assert.ok(!/\.bview\b/.test(CSS), "nothing at all in the stylesheet addresses `.bview` any more");
});

/* ── 11. The tab bar is one control, not eight boxes ────────────────────────────────────────────────────────── */

test("the five views are one segmented control with a single frame", () => {
  /* "The button redesign is not done?" — eight bordered boxes shrunk to 8px are still eight bordered boxes, and the eye
     reads frames before labels. One frame around the group, no borders on the buttons, a hairline between neighbours.
     This test does not want the frames back: it wants the group to keep ONE border and the buttons to keep none. */
  const group = ".wrap[data-view=\"board\"] .top .views";
  assert.match(value(group, "border") || "", /1px solid/, "the group owns the one frame");
  assert.equal(value(group, "gap"), "0", "and the buttons touch, so the hairlines read as separators");
  const btn = ".wrap[data-view=\"board\"] .top .views button";
  assert.equal(value(btn, "border"), "0", "a button draws no box of its own");
  assert.match(value(btn, "border-right") || "", /1px/, "only the hairline between neighbours");
  assert.equal(value(btn, "border-radius"), "0", "and the frame's corners are the frame's");
  assert.ok(value(".wrap[data-view=\"board\"] .top .bmenuBtn", "border").includes("0"),
    "the ROWS/ITEMS menu gives up its filled chip for the same hairline");
  assert.ok(value(".wrap[data-view=\"board\"] .top .btn", "border").includes("0"),
    "and so does CLOSE — `.btn` is only unboxed inside `.top`, the timeline keeps its buttons");
});

/* ── 12. The result band: three tracks, two sides mirrored, nothing that can push a block out ─────────────────── */

test("the band has three blocks, the sides mirror each other, and nothing in it can shove one out", () => {
  /* THE RIGHT TEAM BLOCK DISAPPEARED, and this is the shape of that bug: the band was a `flex` row with
     `justify-content:space-between` and three content-sized children. With no free space left, `space-between` packs from
     the start, so the third child began where the middle one ended and was clipped by the band's own `overflow:hidden` —
     leaving the middle block's right hairline at ~70% of the bar and empty sheet after it.
     A grid cannot do that: each block owns a track. `minmax(0,1fr)` for a side means the track can be narrower than the
     content (and the side clips its own overflow) but the middle can never grow into it, and a side can never be pushed
     past the band's edge. */
  assert.equal(value(".rb", "display"), "grid", "three tracks, one per block");
  assert.equal(value(".rb", "grid-template-columns"), "minmax(0,1fr) auto minmax(0,1fr)",
    "side · clock · side: the sides take the slack, the middle is its own content");
  assert.equal(value(".rb", "height"), "31px", "and the band still holds its measured height (pin moved 28 -> 31 in the clipping fix)");
  assert.equal(value(".rb", "align-items"), "center", "with its content centred in it");

  /* THE SIDES ARE MIRRORS: same box, same gutter, same vertical centring; `row` and `row-reverse` between them. */
  assert.equal(value(".rb .side", "flex-direction"), "row", "the left side reads outward from the seam");
  assert.equal(value(".rb .side.r", "flex-direction"), "row-reverse", "and the right side reads outward from the seam");
  assert.equal(value(".rb .side.t1", "justify-self"), "start", "the left block hugs its own outer end");
  assert.equal(value(".rb .side.r", "justify-self"), "end", "and the right block hugs the other");
  assert.equal(value(".rb .side", "align-items"), value(".rb .side.r", "align-items"),
    "one vertical alignment for both sides — a per-side `align-items` is how the halves drift apart");
  assert.equal(value(".rb .side", "padding"), "0 8px", "one horizontal padding, declared once (tightened from 0 10px)");
  assert.equal(value(".rb .side.r", "padding"), undefined,
    "and the mirrored side inherits it — a per-side padding is the same drift in the inline axis");

  /* NOTHING IN THE BAND MAY WRAP OR RESERVE WIDTH: `nowrap` is what keeps a block one line, and a `min-width` other than
     0 is a block that can refuse to shrink and shove its neighbour out. Those two declarations are the bug in
     miniature, so they are what this test forbids. */
  for (const rule of RULES) {
    if (!/^\.rb(\s|\.|$|:)/.test(rule.sel) && !rule.sel.split(",").some((x) => /^\.rb(\s|\.|$|:)/.test(x.trim()))) continue;
    const d = decls(rule.body);
    if (d["white-space"] !== undefined) {
      assert.equal(d["white-space"], "nowrap", `${rule.sel} sets white-space:${d["white-space"]} — the band is one line`);
    }
    if (d["min-width"] !== undefined) {
      assert.equal(d["min-width"], "0", `${rule.sel} sets min-width:${d["min-width"]} — a block that reserves width can push another out`);
    }
    /* and nothing in the band may GROW. With three tracks the middle cannot take a side's width, but a `flex-grow` here
       is the shape of the bug that made the right block vanish once already. */
    if (d["flex"] !== undefined) {
      assert.match(d["flex"], /^0/, `${rule.sel} sets flex:${d["flex"]} — nothing in the band may grow`);
    }
  }
});
