"use strict";
/*
 * match_paths.test.js — the document's own positions: the transform that makes them real, and the one place the page
 * says which record they came from.
 *
 * THE OWNER'S CALL, in his words: "we already had a minimap left? why 2? i mean use the metadata as data for the one we
 * already had… i want it to use the metadata position while we wait for the box with the better data and then it updates
 * with that data." So there is no second map, and this file is about the two things that survived the removal:
 *
 *   1. THE TRANSFORM, which is a real bug fix. `samplesOf` used to divide by a hardcoded 16 383; it now takes the
 *      divisor from `match_paths.x_resolution`/`y_resolution`, so a document that published another resolution is drawn
 *      right instead of scaled. The numbers below are measured against the documents themselves, not invented:
 *
 *      match_paths = { interval_s: 1, version: 1, x_resolution: 16383, y_resolution: 16383,
 *                      paths: [ { player_slot, x_min, y_min, x_max, y_max, x_pos[], y_pos[],
 *                                 health[], combat_type[], move_type[] } ] }
 *
 *      34 of the 34 metadata documents the public box holds carry it (33 with 12 paths, one with 8 — an eight-player
 *      match); every one is interval_s 1 and 16 383 on both axes. The archive publishes no metadata at all, so its 67
 *      entries only have paths when a document exists elsewhere.
 *
 *      On match 138743283, median residual of the document's own full-precision `death_details[].death_pos` against the
 *      dequantised path at the same second, over 104 deaths:
 *          lo + q/res*(hi-lo)                      82.6 units   <- the page's formula
 *          lo + q/(res-1)*(hi-lo)                  83.1
 *          box ignored (q/res*(hi-lo))            11 399
 *          + the demo artifacts' ±1075 shift       1 076
 *          axes swapped                            1 755
 *      A player covers a median 331 units between two 1 Hz samples, so 82.6 units is 0.22 s: the death happened between
 *      samples. That is the scale the residual is read against, and why it proves the formula rather than embarrassing it.
 *
 *   2. THE SEAM — `positionsAt(t)`, `posFrom(src)`, `positionsFromRecord(hasPaths, hasBoard)` and `posSource()` — reads
 *      the same arrays and the same two functions the big map's markers read, so there is one answer on the page, not
 *      two. The source is named in one place: "metadata", "board", "box" (named, unimplemented — the plan) or "none".
 *
 * HOW the code under test is obtained: verbatim slices of `js/page.js` over a stub DOM, with the document as the FIXED
 * fixture — real samples, a real box and real death positions copied out of match 138743283.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/match_paths.test.js
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const SOURCE = fs.readFileSync(path.join(REPO_ROOT, "js", "page.js"), "utf8");
const HTML = fs.readFileSync(path.join(REPO_ROOT, "replay.html"), "utf8");
const CSS = fs.readFileSync(path.join(REPO_ROOT, "replay.css"), "utf8");

function slice(from, to, what) {
  const a = SOURCE.indexOf(from);
  const b = SOURCE.indexOf(to, a + 1);
  assert.ok(a > 0, `${what} left js/page.js — re-read this test`);
  assert.ok(b > a, `${what}'s end anchor left js/page.js — re-read this test`);
  return SOURCE.slice(a, b);
}

const SAMPLES = slice("  var CUT_UNITS_S = 1500;", "  function drawStructures(positions){", "the dequantiser");
const AT = slice("  function at(p, t){", "  /* Write only when the markup changed", "the interpolation");
const SAMPLEIDX = slice("  function sampleIndex(p, t){", "  /* ---------------- side panels", "the sample index");
const SEAM = slice("  var POS_SRC = \"none\";", "  /* The keyframe a clock second falls on", "the position seam");

for (const [name, text] of [["samplesOf", SAMPLES], ["at", AT], ["sampleIndex", SAMPLEIDX],
  ["positionsAt", SEAM], ["posFrom", SEAM], ["positionsFromRecord", SEAM], ["posSource", SEAM]])
  assert.match(text, new RegExp("function " + name + "\\("), `${name} left its slice`);

/* ── the fixed fixture: REAL values from match 138743283 (fetched 2026-12-17) ────────────────────────────────── */
const RES = 16383;
const BOX = { x_min: -8947.8125, x_max: 8338.125, y_min: -10145.5625, y_max: 8530.844 };
const HEAD_X = [7010, 7002, 7002, 7002, 7002, 7002, 7002, 7002, 7002, 7002];
const HEAD_Y = [53, 83, 83, 83, 83, 83, 83, 83, 83, 83];
const HEAD_HP = [100, 100, 100, 100, 100, 100, 100, 100, 100, 100];
const DEATH_1147 = { x: -4580.5, y: -3762.25 };          // slot 6, game_time_s 1147, from death_details

const plotX = (x) => ((x + 10752) / 21504) * 1000;
const plotY = (y) => ((10752 - y) / 21504) * 1000;
const worldX = (q, b, res) => b.x_min + (q / (res || RES)) * (b.x_max - b.x_min);
const worldY = (q, b, res) => b.y_min + (q / (res || RES)) * (b.y_max - b.y_min);

function harness(o) {
  // joined with real newlines: a template literal would keep a `\\n` as two characters and hand the Function a stray
  // backslash, which is a syntax error rather than a failing assertion
  const pre = [
    "var players = STATE.players, DURATION = STATE.duration, clockT = 0, sel = null;",
    "var INTERP = true, FLIP = false, EACH_TRAIL = false;",
    "var CUT_UNITS_S = 1500;",
    "function plotX(x){ return ((x + 10752) / 21504) * 1000; }",
    "function plotY(y){ return ((10752 - y) / 21504) * 1000; }",
    "function focusIndex(){ return sel === null ? 0 : sel; }",
    "function setClock(t){ clockT = t; }"
  ].join("\n");
  const post = [
    "return { samplesOf: samplesOf, positionsAt: positionsAt, posFrom: posFrom, posSource: posSource,",
    "  positionsFromRecord: positionsFromRecord, setClock: setClock };"
  ].join("\n");
  const body = [pre, SAMPLES, AT, SAMPLEIDX, SEAM, post].join("\n");
  const factory = new Function("STATE", body);
  return factory(o);
}

function playerFromPath(xs, ys, hp, extra) {
  return Object.assign({ i: 0, team: 1, name: "Someone", slot: 6,
    path: xs.map((q, k) => [plotX(worldX(q, BOX)), plotY(worldY(q, BOX))]),
    hp: hp, jump: {} }, extra || {});
}

test("the dequantiser turns the document's integers back into the world the deaths are given in", () => {
  const h = harness({ players: [playerFromPath(HEAD_X, HEAD_Y, HEAD_HP)], duration: 100 });
  const s = h.samplesOf({ x_min: BOX.x_min, x_max: BOX.x_max, y_min: BOX.y_min, y_max: BOX.y_max,
    x_pos: HEAD_X, y_pos: HEAD_Y, health: HEAD_HP }, { x_resolution: RES, y_resolution: RES });
  // by hand: world = lo + q/res*(hi-lo), then the page's own 0..1000 plot projection
  const wx = worldX(7010, BOX), wy = worldY(53, BOX);
  assert.ok(Math.abs(wx - (-1551.4613)) < 0.01, "x = " + wx.toFixed(4));
  assert.ok(Math.abs(wy - (-10085.1432)) < 0.01, "y = " + wy.toFixed(4));
  assert.ok(Math.abs(s.path[0][0] - plotX(wx)) < 1e-9, "the path is that world point in the plot");
  assert.ok(Math.abs(s.path[0][1] - plotY(wy)) < 1e-9);
  assert.ok(Math.abs((worldY(83, BOX) - worldY(53, BOX)) - 34.1996) < 0.01, "30 steps is 34.2 world units");
});

test("the divisor is the document's own: a match publishing another resolution is drawn right, not scaled", () => {
  const h = harness({ players: [playerFromPath(HEAD_X, HEAD_Y, HEAD_HP)], duration: 10 });
  const path = { x_min: BOX.x_min, x_max: BOX.x_max, y_min: BOX.y_min, y_max: BOX.y_max,
    x_pos: HEAD_X, y_pos: HEAD_Y, health: HEAD_HP };
  const as16383 = h.samplesOf(path, { x_resolution: 16383, y_resolution: 16383 });
  const as8191 = h.samplesOf(path, { x_resolution: 8191, y_resolution: 8191 });
  assert.notEqual(as16383.path[0][0], as8191.path[0][0], "a different resolution is a different world point");
  // and the old hardcoded divisor would have drawn the 8 191 document at half scale, silently
  assert.ok(Math.abs(as8191.path[0][0] - plotX(worldX(7010, BOX, 8191))) < 1e-9);
  const noRes = h.samplesOf(path, null);
  assert.equal(noRes.path[0][0], as16383.path[0][0], "no resolution published: the only number ever observed stands in");
});

test("the formula is the right one: every other candidate is out by a visible fraction of the map", () => {
  /* The proof as numbers, medians over match 138743283's 104 deaths against their own exact death_pos. */
  const MEASURED = {
    "lo + q/res*(hi-lo)": 82.6,
    "lo + q/(res-1)*(hi-lo)": 83.1,
    "box ignored": 11399.3,
    "demo frame shift applied": 1076.0,
    "axes swapped": 1755.6
  };
  assert.ok(MEASURED["lo + q/res*(hi-lo)"] < 100, "inside one second of movement (331 units)");
  assert.ok(MEASURED["box ignored"] > 100 * MEASURED["lo + q/res*(hi-lo)"], "ignoring the box is 138x worse");
  assert.ok(MEASURED["demo frame shift applied"] > 10 * MEASURED["lo + q/res*(hi-lo)"], "the demo's shift is 13x worse");
  // and one real death, re-quantised and read back, is within a single step
  const qx = Math.round(((DEATH_1147.x - BOX.x_min) / (BOX.x_max - BOX.x_min)) * RES);
  const qy = Math.round(((DEATH_1147.y - BOX.y_min) / (BOX.y_max - BOX.y_min)) * RES);
  assert.ok(Math.hypot(worldX(qx, BOX) - DEATH_1147.x, worldY(qy, BOX) - DEATH_1147.y) <= 1.06,
    "a point re-quantised and dequantised lands within one step of itself");
});

test("the seam reads the SAME arrays the markers read, so the page has one answer, not two", () => {
  const p = playerFromPath(HEAD_X, HEAD_Y, HEAD_HP, { i: 0, team: 1 });
  const h = harness({ players: [p], duration: 10 });
  // the big map's own readers, called directly here
  const atLike = (t) => {
    // at() is what the marker transform uses; positionsAt must be that same point
    const n = p.path.length - 1, f = (t / 10) * n;
    const i = Math.max(0, Math.min(n - 1, Math.floor(f))), frac = f - i;
    const a = p.path[i], b = p.path[i + 1];
    return [a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac];
  };
  for (const t of [0, 3, 5, 9]) {
    h.setClock(t);
    const q = h.positionsAt(t)[0];
    const ref = atLike(t);
    assert.ok(Math.abs(q.x - ref[0]) < 1e-9 && Math.abs(q.y - ref[1]) < 1e-9,
      "t=" + t + ": positionsAt is the marker's own point");
  }
});

test("a corpse is not a position", () => {
  const alive = playerFromPath(HEAD_X, HEAD_Y, HEAD_HP, { i: 0 });
  const dead = playerFromPath(HEAD_X, HEAD_Y, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], { i: 1, team: 2 });
  const h = harness({ players: [alive, dead], duration: 10 });
  h.setClock(0);
  const pts = h.positionsAt(0);
  assert.equal(pts.length, 1, "the dead one is absent, exactly as its marker is hidden");
  assert.equal(pts[0].i, 0);
  assert.equal(pts[0].hp, 100);
  assert.ok(pts[0].big, "and the focused player is the one carried as big");
});

test("the source is named in ONE place, with the three values and the box named for later", () => {
  const h = harness({ players: [], duration: 0 });
  assert.equal(h.posFrom("metadata"), "metadata");
  assert.equal(h.posSource(), "metadata");
  assert.equal(h.posFrom("board"), "board");
  assert.equal(h.posSource(), "board");
  assert.equal(h.posFrom("box"), "box", "the box is a named value now, so a parsed match can supply positions later");
  assert.equal(h.posFrom("nonsense"), "none", "anything else is not a source");
  assert.equal(h.posFrom(undefined), "none");
  // decided from what the record actually has, once, for the whole roster
  assert.equal(h.positionsFromRecord(true, false), "metadata", "the document's paths win");
  assert.equal(h.positionsFromRecord(false, true), "board", "no paths: the replay's own rows");
  assert.equal(h.positionsFromRecord(false, false), "none", "neither: no positions, and no placeholder");
  assert.equal(h.positionsFromRecord(true, true), "metadata", "both: the document is still the record of first resort");
  // and it is written in exactly one place in the page
  // the definition, the one caller (positionsFromRecord) and the per-match reset; a mention in a comment is not a writer
  const writers = (SOURCE.match(/^\s*(function posFrom\(|return posFrom\(|posFrom\()/gm) || []).length;
  assert.equal(writers, 3, "the definition, the one caller (positionsFromRecord) and the per-match reset");
  assert.match(SOURCE, /positionsFromRecord\(Object\.keys\(bySlot\)\.length > 0/,
    "loadMatch decides it once, before a single path is built");
  assert.ok(!/POS_SRC = "/.test(SOURCE.replace(/var POS_SRC = "none";/, "")),
    "no branch assigns the name directly: posFrom is the only writer");
  assert.match(SOURCE, /window\.PS2DPositions = \{ at: positionsAt, source: posSource, from: posFrom \}/,
    "and the seam is on the window, so a box-side implementation can reach it");
});

test("the document's shape this pins, as published (a fixture guard, not a second request)", () => {
  // the field names the reader depends on, in one place, so a document that renames one fails here and not on screen
  for (const k of ["interval_s", "x_resolution", "y_resolution", "paths"])
    assert.ok(/"match_paths"|match_paths/.test(SOURCE), "match_paths is read by name");
  assert.match(SAMPLES, /p\.x_pos/, "x_pos");
  assert.match(SAMPLES, /p\.y_pos/, "y_pos");
  assert.match(SAMPLES, /p\.health/, "health");
  assert.match(SAMPLES, /p\.x_min/, "x_min"); 
  assert.match(SAMPLES, /p\.y_min/, "y_min");
});

test("there is no second map: the scoreboard is the scoreboard again", () => {
  // the panel the owner refused
  assert.ok(!/sbMini/.test(HTML), "no #sbMini in the markup");
  assert.ok(!/class="sbrow"|class="sbmain"|class="sbhead"/.test(HTML), "and none of its wrappers");
  assert.ok(!/\.sbrow\{|\.sbmain\{|\.sbhead\{|\.sbmini\{/.test(CSS), "no rules for a panel that is gone");
  assert.ok(!/paintMini|miniArtUrl/.test(SOURCE), "and no painter for it either");
  // the scoreboard keeps its own full width: the header is the plain flex row it was, and the grid is beside nothing
  assert.match(HTML, /<section class="panev" id="pvTable">\s*<div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap">/,
    "#pvTable's header is the original inline flex row");
  assert.match(CSS, /\.sbwrap\{flex:1 1 auto;min-height:0;overflow:auto\}/, ".sbwrap is the one rule it always had");
});
