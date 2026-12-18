"use strict";
/*
 * stages_families.test.js — the four dm4 families: requested only when their switch is on, and drawn where the map's own
 * geometry says they are.
 *
 * THE GROUND TRUTH, from the box: dm4 appends four families AFTER the thirteen (ids 13-16, so no existing id moved)
 *
 *   urn                t, idx, slot, team, held_s, x, y          the CARRIER's path while he holds the Golden Idol
 *   rift               rift, t, announce_t, capture_t, expire_t, team, lane, x, y, z   three a match, with a window
 *   breakables         t, idx, kind, team, hp, x, y              placement and kind ONLY (hp 1, team 2, no break time)
 *   sinnersSacrifice   t, idx, kind, team, hp, x, y              health 500 -> 400 -> ... -> 0, then re-arming
 *
 * and the fixtures are the real dm4 parse of match 154432237 (`/tmp/dm4-fixture/154432237`, 17 parquet + demo.json, q
 * dm4). THE ALIGNMENT PROOF, from rift's own bytes: rift 1 carries x = -8723.394, y = 1075.188 in the ARTIFACT frame,
 * and 1075.188 is the frame's y shift exactly, so after `demoToWorld` the world point is (-7648, 0) — the neutral-width
 * rifts sit on the y = 0 axis at world x = +-7 648, which is where the map's own geometry puts them. Through the page's
 * projection that is plot (144.3, 500) and (855.6, 500): symmetric about the centre line, inside the map, and on the same
 * axis the map asset publishes ziplines and objectives on. Nothing is nudged.
 *
 * WHAT THIS FILE ASSERTS:
 *   1. the four ids are in DEMO_DRAW, DEMO_LOCAL, DEMO_S and DEMO_WORLD_FAMS, and NOT in DEMO_FAMILIES (so a provider
 *      job can never ask for them);
 *   2. `demoWanted` drops all four while the `stages` switch is off — the one switch, default off, and the same rule
 *      `minions` already followed, so a match stays at seven requests;
 *   3. rift 1 projects to (144.3, 500) and rifts 2/3 to (855.6, 500), from the real numbers;
 *   4. the shrines descend 500 -> 0 and the painter reads the LATEST row at or before the clock (re-arming included);
 *   5. breakables draws placement only: no destroyed state, one dot per prop index, and nothing before its `t`;
 *   6. a rift with no position draws nothing, and a closed window draws nothing;
 *   7. the urn is a trail with a head and a hold time.
 *
 * HOW: verbatim slices of `js/page.js` over a stub document, plus the fixture when it is on disk (it is tmpfs: a missing
 * fixture SKIPs the decode assertions and the embedded numbers still run).
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/stages_families.test.js
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const SOURCE = fs.readFileSync(path.join(REPO_ROOT, "js", "page.js"), "utf8");
const CSS = fs.readFileSync(path.join(REPO_ROOT, "replay.css"), "utf8");
const HTML = fs.readFileSync(path.join(REPO_ROOT, "replay.html"), "utf8");
const FIXTURE = process.argv[2] || "/tmp/dm4-fixture/154432237";

function slice(from, to, what) {
  const a = SOURCE.indexOf(from);
  const b = SOURCE.indexOf(to, a + 1);
  assert.ok(a > 0, `${what} left js/page.js — re-read this test`);
  assert.ok(b > a, `${what}'s end anchor left js/page.js — re-read this test`);
  return SOURCE.slice(a, b);
}

/* the tables, the gate, the frame and the painter — exactly the page's own text */
const TABLES = slice("  var DEMO_DRAW = [", "  /* THE ONE FAMILY THE PROVIDER DOES NOT HAVE", "the family tables");
const GATE = slice("  function demoWanted(fams){", "  /* THE RECORD'S OWN FILES", "the fetch gate");
const KEYFAM_SRC = slice("  var DEMO_KEY_FAM = {", "  function renderDemoMenu(){", "the switch table and the family key");
const PAINT = slice("  var RIFT_STATE = {", "  /* ---------------- minions: individual bodies", "the stage painter");
const WORLD = slice("  var DEMO_WORLD_FAMS = [", "  /* world = artifact - shift, per axis", "the frame list");
/* plotX/plotY/thousands live in js/core.js and are stubbed below, from that file's own two lines. */

for (const name of ["demoWanted", "demoFamilyKey", "riftState", "demoLatestByIdx", "paintDemoStages"])
  assert.match(SOURCE, new RegExp("function " + name + "\\("), `${name} left the page`);

/* ── the stub DOM: appendChild collects, createElementNS makes a plain node ─────────────────────────────── */
function makeEl(tag) {
  const el = { tag: tag, kids: [], attrs: {}, textContent: "", _html: "",
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k]; },
    appendChild(n) { this.kids.push(n); return n; } };
  // a real element drops its children when innerHTML is assigned, and the painter clears the layer that way
  Object.defineProperty(el, "innerHTML", {
    get() { return el._html; },
    set(v) { el._html = String(v); if (v === "") el.kids.length = 0; }
  });
  return el;
}
function harness(o) {
  const host = makeEl("g");
  const doc = {
    getElementById: (id) => (id === "gDemStages" ? host : null),
    createElementNS: (ns, tag) => makeEl(tag)
  };
  const factory = new Function("document", "STATE", [
    "var clockT = STATE.clock, DEMO = STATE.demo, DEMO_WANT = STATE.want, DEMO_KEY_FAM = STATE.keyfam;",
    "var DEMO_GATED = STATE.gated;",
    "var FLIP = false, EACH_TRAIL = false;",
    "function esc(s){ return String(s === undefined || s === null ? '' : s)",
    "  .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;'); }",
    "function fmt(t){ var m = Math.floor(t/60), s = Math.floor(t%60);",
    "  return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s; }",
    "function svgEl(tag, attrs){ var n = document.createElementNS('http://www.w3.org/2000/svg', tag);",
    "  for (var k in attrs) n.setAttribute(k, attrs[k]); return n; }",
    "function zipColour(team, alpha){ var rgb = team === 0 ? '232,146,12' : team === 1 ? '77,127,224' : '255,239,215';",
    "  return 'rgba(' + rgb + ',' + alpha + ')'; }",
    "function demoFade(tSec){ var age = clockT - tSec; if (age < 0) return 0; return Math.max(0.12, 1 - age/600); }",
    "function plotX(x){ return ((x + 10752) / 21504) * 1000; }",
    "function plotY(y){ return ((10752 - y) / 21504) * 1000; }",
    "function setClock(t){ clockT = t; }",
    WORLD, TABLES, KEYFAM_SRC, GATE, PAINT,
    "return { paintDemoStages: paintDemoStages, demoWanted: demoWanted, demoFamilyKey: demoFamilyKey,",
    "  riftState: riftState, demoLatestByIdx: demoLatestByIdx, setClock: setClock,",
    "  KEY: function(){ return DEMO_KEY_FAM; } };"
  ].join("\n"));
  const api = factory(doc, Object.assign({ clock: 0, keyfam: {}, gated: {} }, o));
  api.host = host;
  return api;
}

/* every number below is from the real fixture */
const RIFT_ROWS = [
  { rift: 1, t: 732, announce_t: 652, capture_t: 753, expire_t: null, team: 1, lane: 1, x: -8723.394, y: 1075.1879999999983, z: 420 },
  { rift: 2, t: 1218, announce_t: 1137, capture_t: 1238, expire_t: null, team: 0, lane: 6, x: 6572.606, y: 1075.1879999999983, z: 420 },
  { rift: 3, t: 1534, announce_t: 1454, capture_t: 1552, expire_t: null, team: 1, lane: 6, x: 6572.606, y: 1075.1879999999983, z: 420 }
];
const KEYFAM = { creeps: ["creeps", "creepCells"], boss: ["creepsBoss"], neutral: ["neutrals"], hp: ["objectives"],
  minions: ["minions"], ziplines: ["ziplines"], fow: ["fow"],
  stages: ["urn", "rift", "breakables", "sinnersSacrifice"] };
const WANT_OFF = { creeps: false, boss: false, neutral: false, hp: false, minions: false, ziplines: true, fow: false, stages: false };
const GATED = { minions: true, urn: true, rift: true, breakables: true, sinnersSacrifice: true };

test("the four ids are in every list that enumerates families, and in no submission plan", () => {
  for (const id of ["urn", "rift", "breakables", "sinnersSacrifice"]) {
    assert.match(TABLES, new RegExp('"' + id + '"'), id + " is in DEMO_DRAW / DEMO_LOCAL / DEMO_S");
    assert.match(WORLD, new RegExp('"' + id + '"'), id + " is in DEMO_WORLD_FAMS (the frame)");
  }
  assert.match(SOURCE, /var DEMO_LOCAL = \{[^}]*urn: true, rift: true, breakables: true, sinnersSacrifice: true/,
    "and DEMO_LOCAL, so they are read from the box and never submitted");
  assert.match(SOURCE, /var DEMO_S = \{[^}]*urn: 1, rift: 1, breakables: 1, sinnersSacrifice: 1/,
    "with the per-second width the box publishes");
  // the provider plan is the one list they must NOT be in: a job cannot be asked for a table that does not exist
  const fams = slice("  var DEMO_FAMILIES = [", "  ];", "the provider plan");
  for (const id of ["urn", "rift", "breakables", "sinnersSacrifice"])
    assert.ok(!new RegExp('id: "' + id + '"').test(fams), id + " is not in DEMO_FAMILIES");
});

test("one switch, default off, and with it off the four are never requested", () => {
  // the markup: exactly one row, and it is the four together
  assert.equal((HTML.match(/data-demo="stages"/g) || []).length, 1, "one switch in the Display menu");
  assert.match(HTML, /<span class="lb">Idol, rifts, shrines<\/span>/);
  assert.match(HTML, /<g id="gDemStages"><\/g>/, "and one group to draw them into");
  assert.equal(Object.keys(KEYFAM).filter((k) => KEYFAM[k].indexOf("rift") >= 0).length, 1, "the four share one key");
  // default off
  assert.match(SOURCE, /var DEMO_WANT = \{[^}]*stages: false/, "DEMO_WANT.stages is false");
  assert.match(SOURCE, /var DEMO_ON = \{[^}]*stages: false/, "and DEMO_ON carries the key");

  const h = harness({ clock: 0, demo: { ok: true, id: "154432237", rows: {} }, want: WANT_OFF, keyfam: KEYFAM, gated: GATED });
  const man = ["creeps", "creepCells", "creepsBoss", "neutrals", "objectives", "minions", "ziplines", "fow",
    "urn", "rift", "breakables", "sinnersSacrifice"].map((id) => ({ id: id, s: 1, artifact: "x" }));
  const asked = h.demoWanted(man).map((f) => f.id);
  assert.deepEqual(asked.slice().sort(),
    ["creepCells", "creeps", "creepsBoss", "fow", "neutrals", "objectives", "ziplines"],
    "seven families: the six the page has always fetched plus ziplines, and none of the four");
  for (const id of ["urn", "rift", "breakables", "sinnersSacrifice"])
    assert.ok(asked.indexOf(id) < 0, id + " is not on the wire with the switch off");

  // and on: exactly the four appear
  const on = harness({ clock: 0, demo: { ok: true, id: "154432237", rows: {} },
    want: Object.assign({}, WANT_OFF, { stages: true }), keyfam: KEYFAM, gated: GATED });
  const askedOn = on.demoWanted(man).map((f) => f.id);
  for (const id of ["urn", "rift", "breakables", "sinnersSacrifice"])
    assert.ok(askedOn.indexOf(id) >= 0, id + " is fetched when the switch is on");
  assert.equal(askedOn.length, asked.length + 4, "four more requests, and no others");
});

test("ALIGNMENT: rift 1's own bytes project to the map's own geometry", () => {
  // the artifact frame -> world, exactly as demoToWorld does it (x - SHIFT[0], y - SHIFT[1] with SHIFT = [-1075.394, 1075.188])
  const SHIFT = [-1075.394, 1075.188];
  const world = (r) => [r.x - SHIFT[0], r.y - SHIFT[1]];
  const plot = (r) => [((world(r)[0] + 10752) / 21504) * 1000, ((10752 - world(r)[1]) / 21504) * 1000];

  const w1 = world(RIFT_ROWS[0]);
  assert.ok(Math.abs(w1[0] - (-7648)) < 0.01, "rift 1 is at world x = " + w1[0].toFixed(3) + ", i.e. -7 648");
  assert.ok(Math.abs(w1[1] - 0) < 1e-9, "and world y = 0: the 1 075.188 in the row is the frame's own shift");
  const p1 = plot(RIFT_ROWS[0]);
  assert.ok(Math.abs(p1[0] - 144.3452) < 0.01, "plot x = " + p1[0].toFixed(4));
  assert.ok(Math.abs(p1[1] - 500) < 1e-9, "plot y = 500: the map's centre line");

  const w2 = world(RIFT_ROWS[1]);
  assert.ok(Math.abs(w2[0] - 7648) < 0.01, "rifts 2 and 3 are at world x = +7 648");
  const p2 = plot(RIFT_ROWS[1]);
  assert.ok(Math.abs(p2[0] - 855.6547) < 0.01, "plot x = " + p2[0].toFixed(4));
  assert.ok(Math.abs(p2[1] - 500) < 1e-9);
  // symmetric about the map's centre, which is what +-7 648 on y = 0 must look like
  assert.ok(Math.abs((p1[0] + p2[0]) / 2 - 500) < 1e-9, "the two x's average to the plot's centre");
  // and inside the map the art draws, not outside it
  for (const p of [p1, p2]) assert.ok(p[0] > 0 && p[0] < 1000 && p[1] > 0 && p[1] < 1000);
});

test("the shrines descend 500 -> 0, re-arm, and the painter reads the latest row at or before the clock", () => {
  // real sequences from the fixture (idx 3391 re-arms twice; 3528 has a different decrement)
  const rows = [
    { t: 480, idx: 3391, kind: 855199377, team: 2, hp: 500, x: 1676.6, y: -812.8 },
    { t: 540, idx: 3391, kind: 855199377, team: 2, hp: 400, x: 1676.6, y: -812.8 },
    { t: 600, idx: 3391, kind: 855199377, team: 2, hp: 300, x: 1676.6, y: -812.8 },
    { t: 660, idx: 3391, kind: 855199377, team: 2, hp: 200, x: 1676.6, y: -812.8 },
    { t: 720, idx: 3391, kind: 855199377, team: 2, hp: 100, x: 1676.6, y: -812.8 },
    { t: 780, idx: 3391, kind: 855199377, team: 2, hp: 0, x: 1676.6, y: -812.8 },
    { t: 840, idx: 3391, kind: 855199377, team: 2, hp: 500, x: 1676.6, y: -812.8 }
  ];
  const h = harness({ clock: 0, demo: { ok: true, id: "1", rows: { sinnersSacrifice: rows } }, want: WANT_OFF, keyfam: KEYFAM, gated: GATED });
  const at = (t) => h.demoLatestByIdx(rows, t, "idx");
  assert.equal(at(480)["3391"].hp, 500);
  assert.equal(at(719)["3391"].hp, 200, "between two rows, the last one said is the truth");
  assert.equal(at(780)["3391"].hp, 0, "and 0 is a real reading: the shrine is down");
  assert.equal(at(900)["3391"].hp, 500, "after re-arming it is back");

  // the painter draws nothing at 0 and something at 200, in the fixture's own positions
  h.setClock(780);
  h.paintDemoStages(true);
  assert.equal(h.host.kids.filter((n) => n.tag === "path").length, 0, "a shrine at 0 health is gone, not dimmed");
  h.setClock(719);
  h.paintDemoStages(true);
  const diamonds = h.host.kids.filter((n) => n.tag === "path");
  assert.equal(diamonds.length, 1, "one diamond for the one shrine");
  // plotX(1676.6) = 578.0, plotY(-812.8) = 537.8, and the diamond's top vertex is cy - side (side = 4 + 5 * 200/500 = 6)
  assert.match(diamonds[0].attrs.d, /^M578\.0 531\.8L584 537\.8L578\.0 543\.8L572 537\.8Z$/,
    "at the shrine's own position, through the map's own projection: " + diamonds[0].attrs.d);
});

test("a rift is announced, then captured for the beat that says so, then gone — and an unplaced rift draws nothing", () => {
  const h = harness({ clock: 0, demo: { ok: true, id: "1", rows: { rift: RIFT_ROWS } }, want: WANT_OFF, keyfam: KEYFAM, gated: GATED });
  assert.equal(h.riftState(RIFT_ROWS[0], 600), "pending", "before the announce time nothing is out at all");
  assert.equal(h.riftState(RIFT_ROWS[0], 700), "announced", "announced at 652, captured at 753");
  /* THE CAPTURED DIAMOND IS A BEAT, NOT THE REST OF THE MATCH. `RIFT_CAPTURED_S` is 8 s, so the window closes at
     capture + 8 = 761 and this rift is gone by 800 — the clock this test used to assert "captured" at, which is 47 s
     past a capture nobody is still watching. The rule is asserted from both sides of the seam so a change to the
     constant has to be a deliberate one. */
  assert.equal(h.riftState(RIFT_ROWS[0], 755), "captured", "just after the capture at 753");
  assert.equal(h.riftState(RIFT_ROWS[0], 760), "captured", "still inside the beat at capture + 7");
  assert.equal(h.riftState(RIFT_ROWS[0], 761), "gone", "and out of it at capture + 8");
  assert.equal(h.riftState(RIFT_ROWS[0], 800), "gone");
  assert.equal(h.riftState(Object.assign({}, RIFT_ROWS[0], { expire_t: 700 }), 700), "gone",
    "an expiry in the record closes the window even before the beat is over");

  // captured: a halo, the filled diamond, and the dot that carries the title
  h.setClock(755);
  h.paintDemoStages(true);
  assert.equal(h.host.kids.filter((n) => n.tag === "path").length, 1, "one captured rift, drawn as a diamond");
  assert.equal(h.host.kids.filter((n) => n.tag === "circle").length, 2, "its halo and its title carrier, nothing else");

  // announced: the same halo and title, and a dashed ring where the diamond was
  h.setClock(700);
  h.paintDemoStages(true);
  assert.equal(h.host.kids.filter((n) => n.tag === "path").length, 0, "no diamond: nobody has captured it yet");
  assert.equal(h.host.kids.filter((n) => n.tag === "circle").length, 3,
    "one halo, one dashed ring and the invisible title carrier — the other two rifts are still pending");

  // the window closes: a captured rift past its beat is not drawn at all
  h.setClock(800);
  h.paintDemoStages(true);
  assert.equal(h.host.kids.length, 0, "gone means not drawn, not drawn faintly");

  // a rift with no position is absent rather than at (0,0)
  const unplaced = [{ rift: 9, t: 100, announce_t: 90, capture_t: 120, expire_t: null, team: 0, lane: 2, x: 0, y: 0 }];
  const h2 = harness({ clock: 400, demo: { ok: true, id: "1", rows: { rift: unplaced } }, want: WANT_OFF, keyfam: KEYFAM, gated: GATED });
  h2.paintDemoStages(true);
  assert.equal(h2.host.kids.length, 0, "no position, no marker");
});

test("breakables draw placement only, once per prop, and never a destroyed state", () => {
  // real rows: hp 1 and team 2 on every one, and 365 repeated indices in the fixture's 1 045 rows
  const rows = [
    { t: 0, idx: 1182, kind: 1755924652, team: 2, hp: 1, x: 1629.606, y: -924.812 },
    { t: 0, idx: 1182, kind: 1755924652, team: 2, hp: 1, x: 1629.606, y: -924.812 },   // the same prop, again
    { t: 180, idx: 192, kind: 1467120186, team: 2, hp: 1, x: -923.394, y: -2326.3745 }
  ];
  const h = harness({ clock: 100, demo: { ok: true, id: "1", rows: { breakables: rows } }, want: WANT_OFF, keyfam: KEYFAM, gated: GATED });
  h.paintDemoStages(true);
  const dots = h.host.kids.filter((n) => n.tag === "circle");
  assert.equal(dots.length, 1, "one dot for the one prop placed so far, not two for its two rows");
  const title = (dots[0].kids[0] || {}).textContent || "";
  assert.match(title, /Breakable kind 1755924652/);
  assert.match(title, /the record carries no break time/);
  assert.ok(!/destroy|broken|destroyed/i.test(title), "and no destroyed state is invented");

  // at t = 200 both props are on the map
  h.setClock(200);
  h.paintDemoStages(true);
  assert.equal(h.host.kids.filter((n) => n.tag === "circle").length, 2);
});

test("the urn is a trail with a head and a hold time", () => {
  // real carrier rows for slot 9 (t 661-665, held_s climbing by one a second)
  const rows = [
    { t: 661, idx: 3611, slot: 9, team: 1, held_s: 0.65625, x: -7679.86275, y: 1186.9379999999983 },
    { t: 662, idx: 3611, slot: 9, team: 1, held_s: 1.65625, x: -7623.019, y: 1022.3129999999983 },
    { t: 663, idx: 3611, slot: 9, team: 1, held_s: 2.65625, x: -7509.8315, y: 679.3442499999983 },
    { t: 664, idx: 3611, slot: 9, team: 1, held_s: 3.65625, x: -7260.019, y: 463.2504999999983 }
  ];
  const h = harness({ clock: 664, demo: { ok: true, id: "1", rows: { urn: rows } }, want: WANT_OFF, keyfam: KEYFAM, gated: GATED });
  h.paintDemoStages(true);
  const trail = h.host.kids.filter((n) => n.tag === "path")[0];
  assert.ok(trail, "a trail");
  assert.equal((trail.attrs.d.match(/L/g) || []).length, 3, "four samples, three segments");
  assert.match(trail.attrs.d, /^M/, "starting at the first sample");
  /* THE IDOL IS A RING, A DISC AND A TITLE, in that order: the cream ring says a marker is here, the coloured disc says
     whose it is, and the sentence lives on the invisible dot `stageDot` appends — a title, not visible text, which is
     the same rule the rifts and the breakables follow ("a badge reads as its name; the number lives in the title"). So
     the head is the circle that HAS a child, not the first circle in the host. */
  const head = h.host.kids.filter((n) => n.tag === "circle" && (n.kids || []).length)[0];
  assert.ok(head, "and a head that carries its own title");
  const title = (head.kids[0] || {}).textContent || "";
  assert.match(title, /Golden Idol carried by slot 9 \u00b7 held 3\.7 s/);
  assert.match(title, /now$/, "carried, not last carried: the newest row is this second");
});

test("the switch off draws nothing at all, whatever the rows say", () => {
  const h = harness({ clock: 800, demo: { ok: true, id: "1", rows: { rift: RIFT_ROWS, urn: [{ t: 1, idx: 1, slot: 1, team: 0, held_s: 1, x: 0, y: 0 }] } },
    want: WANT_OFF, keyfam: KEYFAM, gated: GATED });
  h.paintDemoStages(false);
  assert.equal(h.host.kids.length, 0, "off is off");
  // and a record with no families at all is the same nothing
  const h2 = harness({ clock: 800, demo: { ok: false, id: "", rows: null }, want: WANT_OFF, keyfam: KEYFAM, gated: GATED });
  h2.paintDemoStages(true);
  assert.equal(h2.host.kids.length, 0);
});

test("the real fixture decodes to the numbers this file asserts (skipped when /tmp is gone)", (t) => {
  const man = path.join(FIXTURE, "demo.json");
  if (!fs.existsSync(man)) {
    t.skip("no dm4 fixture on disk: /tmp is tmpfs, rebuild with companion localdemo");
    return;
  }
  const doc = JSON.parse(fs.readFileSync(man, "utf8"));
  assert.equal(doc.q, "dm4");
  assert.equal(doc.families.length, 17, "13 + the four appended");
  const ids = doc.families.map((f) => f.id);
  assert.deepEqual(ids.slice(13), ["urn", "rift", "breakables", "sinnersSacrifice"], "appended, so no id moved");

  // decode rift with the page's own reader
  const a = SOURCE.indexOf("function thrift(bytes, start) {");
  const b = SOURCE.indexOf("function readColumn(bytes, meta, leaf) {");
  const last = SOURCE.indexOf("\n  }\n", b) + 4;
  const dec = new Function(SOURCE.slice(a, last) + "\nreturn parquetRows;")();
  const riftFam = doc.families.filter((f) => f.id === "rift")[0];
  const rows = dec(new Uint8Array(fs.readFileSync(path.join(FIXTURE, riftFam.artifact.split("/").pop()))));
  assert.equal(rows.length, 3, "three rifts a match");
  const xs = rows.map((r) => r.x).sort((p, q) => p - q);
  assert.ok(Math.abs(xs[0] - (-8723.394)) < 0.001 && Math.abs(xs[2] - 6572.606) < 0.001,
    "the artifact-frame x's are -8723.394 and 6572.606");
  const ys = rows.map((r) => r.y);
  for (const y of ys) assert.ok(Math.abs(y - 1075.188) < 0.001, "every rift is on y = 1075.188 in the artifact frame");

  // and the shrines descend, from the same bytes
  const shrFam = doc.families.filter((f) => f.id === "sinnersSacrifice")[0];
  const shr = dec(new Uint8Array(fs.readFileSync(path.join(FIXTURE, shrFam.artifact.split("/").pop()))));
  const byIdx = {};
  shr.forEach((r) => { (byIdx[r.idx] = byIdx[r.idx] || []).push(r.hp); });
  const seq = Object.keys(byIdx).map((k) => byIdx[k]);
  assert.ok(seq.some((s) => s.join(",").indexOf("500,400,300,200,100,1") === 0), "500 -> 400 -> 300 -> 200 -> 100 -> 1");
  assert.ok(seq.some((s) => s.indexOf(0) >= 0), "and at least one reaches 0");
  assert.ok(seq.some((s) => s.join(",").split(",").filter((h) => h === "500").length > 1), "and some re-arm");
});

/* ── task 2: the SOULS header, and the cell that could overprint its neighbour ─────────────────────────────── */

test("no header label shares its opening word with its neighbour, and each carries its full name", () => {
  const cols = slice("  var SB_COLS = [", "  var SB = {", "the scoreboard columns");
  const labels = Array.from(cols.matchAll(/l: "([^"]+)"/g), (m) => m[1]);
  assert.equal(labels.length, 10, "ten value columns (the death seeker is a literal <th> beside them)");
  assert.deepEqual(labels,
    ["player", "lv", "k / d / a", "souls", "per min", "last hits", "denies", "dmg", "heal", "taken"],
    "the width column is `per min`, not a second label starting with the word souls");
  for (let i = 0; i < labels.length - 1; i++) {
    const a = labels[i].split(" ")[0], b = labels[i + 1].split(" ")[0];
    assert.notEqual(a, b, `\"${labels[i]}\" and \"${labels[i + 1]}\" must not both open with \"${a}\"`);
  }
  // every column names itself and its sort, so a short label never costs the meaning
  assert.equal((cols.match(/t: "([^"]+)"/g) || []).length, 10, "a title for every column");
  assert.match(SOURCE, /title="' \+ esc\(hint\) \+ '">' \+ c\.l/, "and the head cell is built with it");
  assert.match(SOURCE, /data-sk="' \+ c\.k/, "the sort key is still on the cell");
  assert.match(SOURCE, /click to sort by this column/, "the hint says what a click does");
  // and the click path still reads data-sk, so the affordance is unchanged
  assert.match(SOURCE, /t\.closest\("\.sbt thead th\[data-sk\]"\)/);
});

test("a head cell clips inside its own box, and the sticky head cannot paint over its neighbour", () => {
  const head = CSS.slice(CSS.indexOf(".sbt{width:100%"), CSS.indexOf(".sbt td{"));
  assert.match(head, /border-collapse:separate;border-spacing:0/,
    "a collapsed table shares a sticky cell's background with its neighbour");
  assert.match(head, /overflow:hidden;text-overflow:ellipsis/, "a long label is cut in its own cell");
  assert.match(head, /max-width:14ch/, "and bounded, so one head cannot take the row");
  assert.match(head, /white-space:nowrap/, "still one line");
  assert.match(head, /position:sticky/, "and still sticky");
});
