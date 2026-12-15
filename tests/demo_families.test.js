"use strict";
/*
 * demo_families.test.js — the two families this page gained after the painters were already written: `ziplines`
 * (11.parquet) and `heroDamage` (12.parquet). Both are exercised here WITHOUT a browser, by lifting the page's own
 * functions out of js/page.js by anchor and running them on the real artifact rows — the same technique
 * board_family.test.js uses for the parquet decoder, and for the same reason: the alternative is re-implementing the
 * thing under test, which would prove nothing about the page.
 *
 * WHAT IS LIFTED (verbatim source, by anchor, never by line number):
 *   · the eight-function parquet flight (thrift … readColumn), so the rows below are the page's own decode;
 *   · `demoToWorld`, `zipSorted`, `zipCut`, `ziplineState`, `ziplineLaneGroups`, `ziplineLanes`, `zipWord`, `zipColour`,
 *     `paintDemoZiplines`, `drawZipPiece`, `drawZipNodes` — the whole ownership layer;
 *   · `DMG_KIND`, `dmgKindWord`, `dmgKindRank`, `boardDamage`, `damageAt` — the whole damage record.
 *
 * WHAT IS STUBBED, and the honest risk of each:
 *   · `document.getElementById("gDemZips")` returns one recording host, and `svgEl` returns a plain object carrying
 *     its attributes and children (the page's real one makes an SVG node). RISK: drawing is COUNTED — how many
 *     polylines, how long each is, what colour, what its title says — never rasterised. A wrong pixel would pass; a
 *     wrong number of segments, a wrong owner colour or a segment drawn across an owner change would not.
 *   · `DEMO`, `DEMO_SHIFT`, `clockT`, `DEMO_MAX_LOCAL_ROWS` are declared in the lifted scope exactly as the page
 *     declares them. RISK: a page that stopped reading `DEMO.rows.ziplines` would be invisible to the lifted painter —
 *     which is why the last test in this file reads the page's own source and the shipped markup, and why
 *     board_fallback.test.js asserts the same thing end to end through the real page.
 *
 * THE MEASUREMENTS THIS FILE PINS, on match 154432237 (13 artifacts, 121 288 rows):
 *   ziplines   3 985 change rows → 334 nodes over 3 lanes (119 / 93 / 122), teams 0/1/2, t 0 … 1980.
 *   heroDamage 5 922 rows over 78 source ids, kinds 1/2/3/7, t 15 … 1 965, both figures per-bucket increments, and
 *              `dealt` == `taken` == 340 282 because the extractor counts a hero hit once from each side.
 *
 * RUN: cd deadlock-postgame-map && BOARD_FIXTURE_DIR=/tmp/dmg/154432237 node --test tests/demo_families.test.js
 * The fixture lives in /tmp, which does not survive a reboot, so an absent artifact SKIPs with a message.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const PAGE_JS = path.join(REPO_ROOT, "js", "page.js");
const REPLAY_HTML = path.join(REPO_ROOT, "replay.html");
const MAP_ASSET = path.join(REPO_ROOT, "assets", "map.json");
const ITEM_ASSET = path.join(REPO_ROOT, "assets", "items.json");
const MATCH_ID = "154432237";
const ZIP_ARTIFACT = "11.parquet";
const DMG_ARTIFACT = "12.parquet";
const EXPECT_ZIP_ROWS = 3985;
const EXPECT_ZIP_NODES = 334;
const EXPECT_DMG_ROWS = 5922;
const EXPECT_DMG_SOURCES = 78;
const EXPECT_DMG_TOTAL = 340282;

/* ── the fixture, resolved from disk only ─────────────────────────────────────────────────────────── */

function candidateDirs() {
  return [
    process.env.BOARD_FIXTURE_DIR,
    path.join("/tmp", "boardout", MATCH_ID),
    path.join(os.homedir(), ".local", "share", "poststats-local", "matches", MATCH_ID, "dm3"),
  ].filter(Boolean);
}

function findFixture(name) {
  const tried = [];
  for (const dir of candidateDirs()) {
    tried.push(dir);
    const file = path.join(dir, name);
    if (fs.existsSync(file)) return { file, dir, tried };
  }
  return { file: null, dir: null, tried };
}

const ZIP = findFixture(ZIP_ARTIFACT);
const DMG = findFixture(DMG_ARTIFACT);
const MANIFEST = fs.existsSync(path.join("/tmp/dmg", MATCH_ID, "demo.json"))
  ? path.join("/tmp/dmg", MATCH_ID, "demo.json")
  : findFixture("demo.json").file;
const METADATA = [
  process.env.BOARD_METADATA,
  path.join(os.homedir(), ".local", "share", "poststats-local", "matches", MATCH_ID, "metadata.json"),
].filter(Boolean).find((p) => fs.existsSync(p)) || null;

const SKIP_ZIP = ZIP.file ? false : `no ${ZIP_ARTIFACT} (looked in: ${ZIP.tried.join(", ")})`;
const SKIP_DMG = DMG.file ? false : `no ${DMG_ARTIFACT} (looked in: ${DMG.tried.join(", ")})`;
const SKIP_DOC = METADATA ? false : "the game's own metadata document for this match is not on this machine";

/* ── lifting the page's own code, by anchor ──────────────────────────────────────────────────────── */

const PAGE = fs.readFileSync(PAGE_JS, "utf8");

/* Walk from `from` to the matching close brace, skipping strings and comments, so a brace in a literal or a comment
   cannot end the slice early. Same helper as board_family.test.js, and the page's lifted functions have no regex
   literal that would fool it. */
function closeBraceOf(text, from) {
  let i = from;
  let depth = 0;
  let opened = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      i = nl === -1 ? text.length : nl;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === "\\") i += 1;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === "{") { depth += 1; opened = true; }
    else if (ch === "}") { depth -= 1; if (opened && depth === 0) return i + 1; }
    i += 1;
  }
  throw new Error("unbalanced braces in the slice starting at " + from);
}

/* The source of one top-level `  function name(` in js/page.js, from its `function` keyword to its closing brace. */
function liftFunction(name) {
  const anchor = "\n  function " + name + "(";
  const at = PAGE.indexOf(anchor);
  assert.ok(at > 0, `js/page.js no longer declares a top-level function ${name}() — re-anchor this test rather than deleting it`);
  const start = at + 1;
  return PAGE.slice(start, closeBraceOf(PAGE, PAGE.indexOf("{", start)));
}

/* A contiguous run of declarations, from the text `first` to the closing brace of the last function in it. */
function liftRun(first, lastFunction) {
  const at = PAGE.indexOf(first);
  assert.ok(at > 0, `js/page.js no longer contains ${JSON.stringify(first.slice(0, 40))} — re-anchor this test`);
  const lastAt = PAGE.indexOf("\n  function " + lastFunction + "(", at);
  assert.ok(lastAt > at, `js/page.js no longer declares ${lastFunction}() after that anchor`);
  return PAGE.slice(at, closeBraceOf(PAGE, PAGE.indexOf("{", lastAt)));
}

/* The eight-function parquet flight, the same anchors board_family.test.js pins. */
function liftDecoder() {
  const start = PAGE.indexOf("function thrift(bytes, start) {");
  assert.ok(start > 0, "the parquet decoder's first function is no longer where this test expects it");
  const endOfThrift = closeBraceOf(PAGE, PAGE.indexOf("{", start));
  const last = PAGE.indexOf("function readColumn(bytes, meta, leaf) {", endOfThrift);
  assert.ok(last > endOfThrift, "readColumn is no longer the last function of the decoder flight");
  const slice = PAGE.slice(start, closeBraceOf(PAGE, PAGE.indexOf("{", last)));
  /* 0-2 leading spaces: the slice starts AT the `f` of the flight's first function, so that one has no indentation in
     the text even though the page indents it by two. Nested functions are indented deeper and are correctly left out. */
  const names = Array.from(slice.matchAll(/^ {0,2}function ([A-Za-z_$][\w$]*)\s*\(/gm), (m) => m[1]);
  assert.deepEqual(
    names.slice().sort(),
    ["byteString", "hybrid", "parquetRows", "plain", "readColumn", "snappy", "thrift", "utf8"],
    "the flight sliced out of js/page.js is not the decoder this test was written against"
  );
  return new Function(`${slice}\nreturn { ${names.join(", ")} };`)();
}

const decode = liftDecoder();

function rowsOf(file) {
  return decode.parquetRows(new Uint8Array(fs.readFileSync(file)));
}

/* ── the world frame, and the shift the page applies once at load ────────────────────────────────── */

/* demo.json publishes the frame the companion writes its rows in; the page reads it (demoManifestFams) and falls back
   to the same measured pair. The test reads the manifest rather than assuming, so a set written in another frame is
   reported as such instead of quietly shifting every expectation. */
function manifestShift() {
  const raw = MANIFEST ? JSON.parse(fs.readFileSync(MANIFEST, "utf8")) : null;
  const sh = raw && raw.shift;
  return sh && isFinite(Number(sh[0])) && isFinite(Number(sh[1])) ? [Number(sh[0]), Number(sh[1])] : [-1075.394, 1075.188];
}

/* ── 1. ZIP OWNERSHIP ────────────────────────────────────────────────────────────────────────────── */

/* The painter, its helpers and its own module state, all lifted, in one wrapper. Only the DOM host, `svgEl` and the
   constants are supplied here; everything that decides what is drawn is the page's own code. */
function zipPainter(rows) {
  const body = [
    liftRun("  var zipSortedCache", "paintDemoZiplines"),
    liftRun("  function drawZipPiece(", "drawZipNodes"),
    "\n  " + liftFunction("demoToWorld"),
    "",
  ].join("\n");
  const prelude = `
    var DEMO_SHIFT = __SHIFT__;
    var DEMO_WORLD_FAMS = ["board","minions","creeps","creepsBoss","neutrals","objectives","ziplines","fow"];
    var DEMO = { ok: true, id: "__ID__", q: "dm3", rows: { ziplines: __ROWS__ } };
    var clockT = 0;
    var MAP_RADIUS = 10752, MAP_SPAN = 21504;
    function plotX(x){ return ((x + MAP_RADIUS) / MAP_SPAN) * 1000; }
    function plotY(y){ return ((MAP_RADIUS - y) / MAP_SPAN) * 1000; }
    function fmt(t){ var m = Math.floor(t / 60), s = Math.floor(t % 60); return (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s; }
    function svgEl(tag, attrs){
      var el = { tag: tag, attributes: attrs || {}, children: [], textContent: "" };
      el.appendChild = function(c){ el.children.push(c); };
      return el;
    }
    var HOST = { children: [], set innerHTML(v){ if (v === "") this.children = []; }, get innerHTML(){ return ""; } , appendChild: function(c){ HOST.children.push(c); } };
    var document = { getElementById: function(id){ return id === "gDemZips" ? HOST : null; } };
    __BODY__
    /* what the page does at load: demoArtifacts runs every position family through demoToWorld exactly once */
    demoToWorld("ziplines", DEMO.rows.ziplines);
    return {
      paint: paintDemoZiplines,
      setClock: function(t){ clockT = t; },
      state: function(){ return ziplineState(zipSorted(), zipCut(zipSorted(), clockT)); },
      lanes: function(){ return ziplineLanes(ziplineState(zipSorted(), zipCut(zipSorted(), clockT))); },
      runs: function(){ return zipSorted(); },
      host: function(){ return HOST; }
    };
  `;
  const code = prelude
    .replace("__SHIFT__", JSON.stringify(manifestShift()))
    .replace("__ID__", MATCH_ID)
    .replace("__ROWS__", "ROWS")
    .replace("__BODY__", body);
  const build = new Function("ROWS", code);
  return build(rows);
}

function zipRows() {
  // the raw decode, unconverted: the painter's wrapper does the conversion, as the page's load does
  return rowsOf(ZIP.file);
}

function drawn(host) {
  const paths = host.children.filter((c) => c.tag === "path");
  const dots = host.children.filter((c) => c.tag === "circle");
  return { paths, dots };
}

test("the zipline artifact is the shape the painter reads: 3 985 changes over 334 nodes and 3 lanes", { skip: SKIP_ZIP }, () => {
  const rows = zipRows();
  assert.equal(rows.length, EXPECT_ZIP_ROWS, "the family's row count moved");
  assert.deepEqual(Object.keys(rows[0]).sort(), ["lane", "node", "t", "team", "x", "y"], "the columns moved");

  const nodes = new Set();
  const lanes = new Map();
  const teams = new Set();
  for (const r of rows) {
    nodes.add(r.node);
    teams.add(r.team);
    if (!lanes.has(r.lane)) lanes.set(r.lane, new Set());
    lanes.get(r.lane).add(r.node);
  }
  assert.equal(nodes.size, EXPECT_ZIP_NODES, "a node count that moved means the extractor changed its identity column");
  assert.deepEqual([...lanes.keys()].sort((a, b) => a - b), [1, 4, 6], "the lane ids are not 1/4/6");
  assert.deepEqual([...teams].sort(), [0, 1, 2], "the team column is not 0/1/2");
  assert.equal([...lanes.values()].reduce((n, s) => n + s.size, 0), EXPECT_ZIP_NODES,
    "a node appears on more than one lane, which the per-node latest-row rule would then have to arbitrate");
  // a change log, not a series: every node has its first row and the rest are flips
  assert.equal(rows.filter((r) => Number(r.t) === 0).length, EXPECT_ZIP_NODES,
    "not every node is observed at t = 0, so the layer is not full at the load clock");
});

test("the converted zipline nodes sit on the map asset's own cables, and the raw ones are one shift away", { skip: SKIP_ZIP }, () => {
  const rows = zipRows();
  const shift = manifestShift();
  const map = JSON.parse(fs.readFileSync(MAP_ASSET, "utf8"));
  const paths = map.zipline_paths.map((p) => ({
    color: p.color,
    pts: p.P0_points.map((q) => [p.origin[0] + q[0], p.origin[1] + q[1]]),
  }));
  assert.equal(paths.length, 3, "the map asset no longer publishes three zipline paths");
  const seg = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
    let t = len ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  };
  const nearest = (p) => {
    let best = Infinity;
    for (const q of paths) for (let k = 0; k + 1 < q.pts.length; k += 1) best = Math.min(best, seg(p, q.pts[k], q.pts[k + 1]));
    return best;
  };
  const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
  const world = [], raw = [];
  for (const r of rows) {
    world.push(nearest([Number(r.x) - shift[0], Number(r.y) - shift[1]]));
    raw.push(nearest([Number(r.x), Number(r.y)]));
  }
  // MEASURED: median 0.5-3.4 units on the three lanes, worst 123. The bound is the one the page's comment states.
  assert.ok(median(world) < 5, `a converted node is a median ${median(world).toFixed(1)} units off its lane's cable`);
  assert.ok(Math.max(...world) < 200, `one converted node is ${Math.max(...world).toFixed(0)} units off every cable`);
  // and the frame the family is WRITTEN in is one shift away, which is why demoToWorld lists it
  assert.ok(median(raw) > 1000, `a raw node is only a median ${median(raw).toFixed(0)} units off — the family's frame changed`);
});

test("with the switch on, the layer draws 334 markers and 12 owner runs at the load clock, and 6 at the end", { skip: SKIP_ZIP }, () => {
  const page = zipPainter(zipRows());

  page.setClock(0);
  page.paint(true);
  const at0 = drawn(page.host());
  assert.equal(at0.dots.length, EXPECT_ZIP_NODES, "not every node is drawn at the load clock");
  assert.equal(at0.paths.length, 12, "the owner runs at t = 0 changed");
  // a marker says which node, which lane, whose — a node with no title is a dot nobody can identify
  const title = at0.dots[0].children[0];
  assert.match(title.textContent, /^zipline node \d+ · lane [1-6] · (owned by (Hidden King|Archmother)|neutral) since \d\d:\d\d$/);
  for (const path of at0.paths) {
    assert.match(path.attributes.stroke, /^rgba\((232,146,12|77,127,224|255,239,215),0\.72\)$/, "a run is not drawn in an owner colour");
    assert.match(path.attributes.d, /^M-?[\d.]+ -?[\d.]+(L-?[\d.]+ -?[\d.]+)+$/, "a run is not a polyline");
  }

  // a repaint at the same clock draws nothing new: the layer's own signature is what keeps the frame loop cheap
  page.host().children.length = 0;
  page.paint(true);
  assert.equal(page.host().children.length, 0, "the painter redraws on a clock that has not moved");

  page.setClock(1994);
  page.paint(true);
  const end = drawn(page.host());
  const runs = page.lanes();
  assert.equal(runs.length, 6, `the end-of-match runs are ${runs.length}, not the measured 6`);
  /* A RUN IS NOT ALWAYS ONE POLYLINE: the painter breaks a run where two of its nodes are further apart than the strand
     rule allows, so 6 runs come out as 9 pieces on this match. The count of pieces is therefore >= the count of runs,
     and every piece is one lane in one colour — which is what the assertions below check rather than a magic 9. */
  assert.ok(end.paths.length >= runs.length, `${end.paths.length} pieces cannot hold ${runs.length} runs`);
  assert.equal(end.dots.length, EXPECT_ZIP_NODES, "the markers moved at the end of the match");
  const owners = runs.map((r) => r.team).sort();
  assert.deepEqual(owners, [0, 0, 0, 1, 1, 1], "one lane settled to one owner per half, so 3 amber and 3 sapphire and no neutral run");
  // NO SEGMENT CROSSES AN OWNER CHANGE: every run is one team, and a lane's consecutive runs differ
  const byLane = new Map();
  for (const r of runs) {
    if (!byLane.has(r.lane)) byLane.set(r.lane, []);
    byLane.get(r.lane).push(r);
  }
  for (const [lane, list] of byLane) {
    for (let i = 1; i < list.length; i += 1) {
      assert.notEqual(list[i].team, list[i - 1].team, `lane ${lane} draws two adjacent runs for the same owner, which should be one run`);
    }
    for (const r of list) {
      for (const p of r.pts) assert.equal(p.team, r.team, "a run contains a node its own colour does not belong to");
    }
  }
  /* AND THE STRAND RULE, read off the DRAWN line rather than off the run: a run may hold two nodes a thousand units
     apart — the painter's job is to not join them — so the check is on the polyline's own segments. The plot is 1000
     units across 21 504 world units, so the painter's 500-unit rule is 23.3 plot units. */
  const PLOT_OF_WORLD = 1000 / 21504;
  for (const path of end.paths) {
    const pts = path.attributes.d.slice(1).split("L").map((pair) => pair.trim().split(/\s+/).map(Number));
    assert.ok(pts.length > 1, "a polyline with one point is not a line");
    for (let i = 1; i < pts.length; i += 1) {
      const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) / PLOT_OF_WORLD;
      assert.ok(d <= 501, `a drawn segment joins two nodes ${d.toFixed(0)} world units apart — a cable the record does not contain`);
    }
  }
  const longest = Math.max(...end.paths.map((p) => (p.attributes.d.match(/L/g) || []).length + 1));
  assert.ok(longest > 50, `the longest drawn piece is ${longest} nodes, so the lanes are being shredded into segments`);
});

test("the switch, the painter and the payload are wired to each other in the shipped page", () => {
  const html = fs.readFileSync(REPLAY_HTML, "utf8");
  const problems = [];
  if (!/id="gDemZips"/.test(html)) problems.push("replay.html has no #gDemZips group for the layer to draw into");
  if (!/class="sw" data-demo="ziplines"/.test(html)) problems.push("replay.html has no ziplines switch");
  if (!/id="legendZips"/.test(html)) problems.push("replay.html has no legend key for the layer");
  // the family must be drawable, local and NOT a record: a record is never painted as a layer
  for (const [what, needle] of [
    ["DEMO_DRAW", /var DEMO_DRAW = \[[^\]]*"ziplines"/],
    ["DEMO_LOCAL", /var DEMO_LOCAL = \{[^}]*ziplines: true/],
    ["DEMO_WORLD_FAMS", /var DEMO_WORLD_FAMS = \[[^\]]*"ziplines"/],
  ]) {
    if (!needle.test(PAGE)) problems.push(`js/page.js no longer lists ziplines in ${what}`);
  }
  if (/var DEMO_RECORD = \{[^}]*ziplines: true/.test(PAGE)) {
    problems.push("ziplines is listed as a RECORD family, which would stop the layer pass from ever reading it");
  }
  if (!/if \(DEMO_ON\.ziplines\) paintDemoZiplines\(true\)/.test(PAGE)) {
    problems.push("the frame loop no longer repaints the zipline layer as the clock moves");
  }
  assert.deepEqual(problems, [], problems.join("\n  "));
});

/* ── 2. HERO DAMAGE ──────────────────────────────────────────────────────────────────────────────── */

function damageRecord(rows) {
  const body = liftRun("  var DMG_KIND", "damageAt");
  const prelude = `
    var DEMO_MAX_LOCAL_ROWS = 250000;
    __BODY__
    return { boardDamage: boardDamage, damageAt: damageAt, kinds: dmgKindWord, rank: dmgKindRank };
  `;
  return new Function(prelude.replace("__BODY__", body))();
}

const DMG_API = damageRecord();

function dmgRows() {
  return rowsOf(DMG.file);
}

test("the damage artifact is the shape boardDamage reads: 5 922 rows, 78 sources, both figures per bucket", { skip: SKIP_DMG }, () => {
  const rows = dmgRows();
  assert.equal(rows.length, EXPECT_DMG_ROWS, "the family's row count moved");
  assert.deepEqual(Object.keys(rows[0]).sort(), ["dealt", "kind", "n", "slot", "src", "t", "taken"], "the columns moved");
  assert.equal(new Set(rows.map((r) => r.src)).size, EXPECT_DMG_SOURCES, "the source id count moved");
  assert.deepEqual([...new Set(rows.map((r) => r.kind))].sort((a, b) => a - b), [1, 2, 3, 7], "the kind enum moved");
  assert.equal(new Set(rows.map((r) => r.slot)).size, 12, "the family does not cover twelve slots");
  // BOTH FIGURES ARE INCREMENTS, NOT TOTALS: one (slot, src, kind) series goes up and down again
  const one = rows.filter((r) => r.slot === 6 && r.src === 602440127 && r.kind === 1).sort((a, b) => a.t - b.t);
  assert.ok(one.length > 20, "the series this test walks is gone");
  const falls = one.filter((r, i) => i > 0 && Number(r.dealt) < Number(one[i - 1].dealt)).length;
  assert.ok(falls > 3, `that series never falls (${falls} falls), so the figures may have become cumulative — every sum below assumes increments`);

  /* THE ROW CEILING. `heroDamage` is LOCAL, so it gets the 250 000-row ceiling; it is also a RECORD family, so
     demoArtifacts' 20 000-row ceiling never applies to it. 5 922 is 2.4% of the larger of the two. */
  const localCeiling = 250000;
  assert.ok(rows.length < localCeiling, `${rows.length} rows is over the local family ceiling`);
  assert.ok(rows.length < 0.1 * localCeiling, "the family is no longer comfortably under its ceiling");
});

test("boardDamage sums the family per player, per kind and per source, and every figure balances", { skip: SKIP_DMG }, () => {
  const rows = dmgRows();
  const agg = DMG_API.boardDamage(rows);
  assert.deepEqual(Object.keys(agg).map(Number).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

  // the totals are the rows, added up — recomputed here independently of the page's own scan
  const sum = (list, key) => list.reduce((n, r) => n + (Number(r[key]) || 0), 0);
  for (const slot of [1, 6, 12]) {
    const mine = rows.filter((r) => Number(r.slot) === slot);
    const theirs = agg[slot];
    assert.equal(theirs.all.dealt, sum(mine, "dealt"), `slot ${slot}: dealt total`);
    assert.equal(theirs.all.taken, sum(mine, "taken"), `slot ${slot}: taken total`);
    // the named/unfiltered split is `src > 0`, and both halves must add up to the whole
    const named = mine.filter((r) => Number(r.src) > 0);
    assert.equal(theirs.named.dealt, sum(named, "dealt"), `slot ${slot}: named dealt`);
    assert.equal(theirs.named.taken, sum(named, "taken"), `slot ${slot}: named taken`);
    assert.equal(theirs.named.taken + sum(mine.filter((r) => Number(r.src) === 0), "taken"), theirs.all.taken,
      `slot ${slot}: the unnamed rows are not the difference between the two scopes`);
    // per kind and per source are the same rows again, cut the other way
    assert.equal(theirs.kindList.reduce((n, k) => n + k.dealt, 0), theirs.all.dealt, `slot ${slot}: the kind rows do not add up`);
    assert.equal(theirs.sourceList.reduce((n, s) => n + s.dealt, 0), theirs.all.dealt, `slot ${slot}: the source rows do not add up`);
  }

  // kinds come out in the page's own order, with the third namable one before the ones without a name
  const kinds = agg[1].kindList.map((k) => k.kind);
  assert.deepEqual(kinds.slice(0, 3), [1, 2, 3], "bullet, spirit and melee are not the first three kinds");
  assert.ok(kinds.length >= 4, "the unnamed kinds were dropped instead of carried as their own rows");
  assert.equal(DMG_API.kinds(1), "bullet");
  assert.equal(DMG_API.kinds(2), "spirit");
  assert.equal(DMG_API.kinds(3), "melee");
  assert.equal(DMG_API.kinds(0), "other", "a kind the table cannot name must not be given a name");

  /* NO UNNAMED BUCKET, which is the fix this test was re-pinned for. The family used to write a `src` 0 row for damage
     no ability accounted for — 1 156 rows, 16% of everything taken. It does not any more: all 78 source ids name one, so
     the `src > 0` scope and the whole are the same figure, and the page keeps both only as a shape. */
  for (const slot of Object.keys(agg)) {
    assert.equal(agg[slot].sources[0], undefined, `slot ${slot}: the unnamed bucket is back`);
    assert.deepEqual(agg[slot].named, agg[slot].all, `slot ${slot}: named and all are no longer the same figure`);
  }
  /* AND THE TWO FIGURES BALANCE. Every damage event is one attacker's `dealt` and one victim's `taken`, so the match
     totals have to be the same number. When they were not, they read 877 918 dealt against 340 282 taken, and the
     excess was the extractor counting each hero hit twice — which is what this assertion exists to catch coming back. */
  const dealtAll = Object.keys(agg).reduce((n, k) => n + agg[k].all.dealt, 0);
  const takenAll = Object.keys(agg).reduce((n, k) => n + agg[k].all.taken, 0);
  assert.equal(dealtAll, EXPECT_DMG_TOTAL, "the match total dealt is not the measured 340 282");
  assert.equal(takenAll, EXPECT_DMG_TOTAL, "the match total taken is not the measured 340 282");
  assert.equal(dealtAll, takenAll, `dealt ${dealtAll} and taken ${takenAll} must be the same number`);
});

test("damageAt answers at the clock, and has nothing to say before the family's first bucket", { skip: SKIP_DMG }, () => {
  const rows = dmgRows();
  const agg = DMG_API.boardDamage(rows);
  const one = agg[1];
  const firstT = one.cum[0].t;
  assert.equal(DMG_API.damageAt(one, 0), null, "a figure is drawn before the first bucket, which would be a zero the record never said");
  assert.equal(DMG_API.damageAt(one, firstT - 1), null, `a figure is drawn one second before the first bucket at ${firstT} s`);
  const first = DMG_API.damageAt(one, firstT);
  assert.ok(first && first.t === firstT, "the first bucket is not the first answer");
  for (const c of one.cum) { assert.equal(c.t % 5, 0, `a bucket boundary at ${c.t} s is not on the family's 5 s grid`); break; }
  // monotone, and equal to the whole at the end of the match
  let prev = null;
  for (const t of [firstT, 60, 300, 900, 1500, 1994]) {
    const at = DMG_API.damageAt(one, t);
    assert.ok(at, `no figures at ${t}`);
    if (prev) assert.ok(at.dealtAll >= prev.dealtAll && at.takenAll >= prev.takenAll, "the running totals go backwards");
    prev = at;
  }
  assert.equal(prev.dealtAll, one.all.dealt, "the running total at the end is not the match total");
  assert.equal(prev.takenAll, one.all.taken);
  // the 5 s grid: the answer at 1994 is the bucket at 1985, not a row that does not exist
  assert.equal(DMG_API.damageAt(one, 1994).t, one.cum[one.cum.length - 1].t, "the figure past the last bucket is not the last bucket");
});

test("the family's sums land where the game's own document says they do", { skip: SKIP_DMG || SKIP_DOC }, (t) => {
  const rows = dmgRows();
  const agg = DMG_API.boardDamage(rows);
  const doc = JSON.parse(fs.readFileSync(METADATA, "utf8")).match_info;
  const bySlot = new Map(doc.players.map((p) => [Number(p.player_slot), p]));
  assert.equal(bySlot.size, 12, "the document does not carry twelve players");
  const takenRatios = [], dealtRatios = [], lines = [];
  for (const slot of Object.keys(agg).map(Number).sort((a, b) => a - b)) {
    const p = bySlot.get(slot);
    const last = (p.stats || [])[p.stats.length - 1] || {};
    // BOTH comparisons are hero-to-hero now, because the family is: `player_damage` and `player_damage_taken`. The
    // document's creep / neutral / boss counters have no counterpart in this family and are deliberately not summed in.
    const takenRatio = agg[slot].all.taken / Number(last.player_damage_taken);
    const dealtRatio = agg[slot].all.dealt / Number(last.player_damage);
    takenRatios.push(takenRatio);
    dealtRatios.push(dealtRatio);
    lines.push(`slot ${slot}: taken ${agg[slot].all.taken} vs ${last.player_damage_taken} (x${takenRatio.toFixed(3)}), ` +
      `dealt ${agg[slot].all.dealt} vs player_damage ${last.player_damage} (x${dealtRatio.toFixed(3)})`);
  }
  t.diagnostic(lines.join("; "));
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  /* THE CLAIM js/page.js MAKES, and the bounds it was measured at on this match: both figures land at a mean of x1.05
     over the twelve players, dealt worst +17% (slot 3) and taken worst +25% (slot 9), against a document total of
     322 912 for each. The family sees damage the document does not count — 340 282 — and the +5.4% is the size of that
     difference. A drift past these bounds means the extractor changed what its two figures mean, and the page's comment
     is then a lie this test refuses to let it tell. */
  t.diagnostic(`mean ratio taken ${mean(takenRatios).toFixed(3)}, dealt ${mean(dealtRatios).toFixed(3)}`);
  assert.ok(mean(takenRatios) > 1.0 && mean(takenRatios) < 1.15, `taken is x${mean(takenRatios).toFixed(2)} of the document's, not ~x1.05`);
  assert.ok(Math.max(...takenRatios) < 1.35, `one player's taken is x${Math.max(...takenRatios).toFixed(2)} of the document's`);
  assert.ok(Math.min(...takenRatios) > 0.95, `one player's taken is x${Math.min(...takenRatios).toFixed(2)} of the document's`);
  assert.ok(mean(dealtRatios) > 1.0 && mean(dealtRatios) < 1.15, `dealt is x${mean(dealtRatios).toFixed(2)} of the document's player_damage, not ~x1.05`);
  assert.ok(Math.max(...dealtRatios) < 1.25, `one player's dealt is x${Math.max(...dealtRatios).toFixed(2)} of the document's`);
  assert.ok(Math.min(...dealtRatios) > 0.95, `one player's dealt is x${Math.min(...dealtRatios).toFixed(2)} of the document's`);
  /* AND THE FAMILY SUMS TO THE SAME NUMBER BOTH WAYS, which is the whole point of the fix: the two figures are one
     quantity read from two ends, so an unmatched-pair bug shows up here as a gap rather than as a plausible total. */
  const named = Object.keys(agg).reduce((n, k) => n + agg[k].named.taken, 0);
  const all = Object.keys(agg).reduce((n, k) => n + agg[k].all.taken, 0);
  const dealt = Object.keys(agg).reduce((n, k) => n + agg[k].all.dealt, 0);
  assert.equal(all, named, "summing every row is no longer the same as summing the named ones");
  assert.equal(dealt, all, `dealt ${dealt} and taken ${all} no longer balance`);
});

test("every source id resolves through the shipped item table, and every kind agrees with it", { skip: SKIP_DMG }, (t) => {
  const rows = dmgRows();
  const items = JSON.parse(fs.readFileSync(ITEM_ASSET, "utf8"));
  assert.ok(Array.isArray(items), "the shipped item table is no longer a list");
  const byId = new Map(items.map((it) => [Number(it.id), it]));
  const srcs = [...new Set(rows.map((r) => Number(r.src)))];
  const resolved = srcs.filter((s) => byId.has(s));
  t.diagnostic(`${resolved.length} of ${srcs.length} source ids resolve through assets/items.json (${srcs.length - resolved.length} do not)`);
  /* NO `src` 0. The unnamed bucket left with the fix: a row it once held was damage from something the family could
     not name, and the corrected family names all 78 of this match's sources. If a future extractor writes a 0 again,
     this line is where it is noticed — the page still renders such a row, last and labelled, but the count of names
     would drop and that is a fact, not a taste. */
  assert.ok(!srcs.includes(0), "an unnamed (src 0) bucket is back in the family");
  assert.equal(resolved.length, srcs.length, `${srcs.length - resolved.length} source ids resolve to nothing`);
  /* AND THE KIND COLUMN AGREES WITH THE TABLE, which is the only reason this page is allowed to call kind 1 bullet:
     the weapons carry 1, the abilities 2, and the entry the table calls "Melee" carries 3. */
  const kindOf = new Map();
  for (const r of rows) {
    const it = byId.get(Number(r.src));
    if (!it) continue;
    if (!kindOf.has(it.type)) kindOf.set(it.type, new Set());
    kindOf.get(it.type).add(Number(r.kind));
  }
  const weapons = [...(kindOf.get("weapon") || [])];
  assert.deepEqual(weapons.sort((a, b) => a - b), [1], "the table's weapons no longer carry kind 1, so bullet is no longer the name for it");
  const melee = items.filter((it) => it.name === "Melee").map((it) => Number(it.id));
  assert.ok(melee.length > 0, 'the item table has no entry called "Melee" any more');
  const meleeKinds = new Set(rows.filter((r) => melee.includes(Number(r.src))).map((r) => Number(r.kind)));
  assert.deepEqual([...meleeKinds], [3], "the melee ability no longer carries kind 3");
  t.diagnostic(`kind census by table type: ${[...kindOf.entries()].map(([k, v]) => k + "=" + [...v].sort().join("/")).join(", ")}`);
});
