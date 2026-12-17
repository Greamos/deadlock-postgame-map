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
 *      because a physical value does not turn round with the direction and is exactly how the halves drifted before.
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
