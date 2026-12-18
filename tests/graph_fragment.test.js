"use strict";
/*
 * graph_fragment.test.js — the seventeen series the pak streams behind the board are read, and the band is drawn from
 * the one that can draw it.
 *
 * THE FAULT THIS FILE IS ABOUT, in one sentence: the pak has been sending `#gs=<key>:<payload>` per graph type since pak
 * v188 and `js/page.js` had no code that read the key at all, so seventeen messages a match arrived and every one was
 * ignored — silently, because an unrecognised fragment is not an error.
 *
 * WHAT THIS FILE ASSERTS:
 *   1. a payload is decoded field for field, INCLUDING the encoder's own worked example, copied verbatim from the
 *      comment above `graphPayload()` in `mods/2d-poststats/…/2d_poststats.js` — the page and the pak agree on the
 *      bytes or this test fails;
 *   2. a value is an integer and a scale, so "2.33s" comes out as 2.33 and a scaled series is not off by 100;
 *   3. a payload cut short, a payload whose length field lies, a payload under another series' name, and a row with the
 *      wrong number of values are each refused WHOLE — a curve with a hole in it reads as data;
 *   4. `soulsCollected` draws the band when the record has no per-second series, as the first minus the second row;
 *   5. it does NOT draw it over a replay: a record with `stats[]` outranks forty hovers;
 *   6. a hole in either team's row voids the band instead of drawing a lead through it;
 *   7. `#g=` and `#gs=` can share one fragment — the reader keeps them apart, which a split on `&` alone did not.
 *
 * HOW the code under test is obtained: two slices of `js/page.js` evaluated with `new Function`, never a copy — the
 * graphs block (`var GRAPHS` … the `which match?` comment that follows it) and the query/fragment reader (`var HASH`).
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/graph_fragment.test.js
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const SOURCE = fs.readFileSync(path.join(REPO_ROOT, "js", "page.js"), "utf8");

function slice(from, to, what) {
  const a = SOURCE.indexOf(from);
  const b = SOURCE.indexOf(to, a + 1);
  assert.ok(a > 0, `${what} left js/page.js — re-read this test`);
  assert.ok(b > a, `${what} end anchor left js/page.js — re-read this test`);
  return SOURCE.slice(a, b);
}

const GRAPH = slice("  var GRAPHS = { id: \"\", by: {}, count: 0, at: 0 };",
  "/* ---------------- which match? ----------------", "the graphs block");
const HASHER = slice("  var HASH = (function(){", "/* ---------------- the game's own scoreboard", "the query reader");

/* ---------------- a payload, built the way the pak builds it ----------------
   Fourteen fields in order: version, key, engineId, label, kind, unit, scale, names, colours, keys, times, series,
   total, len. Rows on `!`, a row's fields on `.`, the dictionaries 1-based, and `len` counting itself in three passes
   because its own digits are part of the number it reports. A test payload built any other way would be testing the
   reader against a shape the pak never sends. */
function payload(opts) {
  const o = opts || {};
  const names = [], colours = [], nameAt = {}, colourAt = {}, keys = [], lists = [];
  for (const r of o.rows || []) {
    if (r.name && !nameAt[r.name]) { names.push(r.name); nameAt[r.name] = names.length; }
    if (r.colour && !colourAt[r.colour]) { colours.push(r.colour); colourAt[r.colour] = colours.length; }
    keys.push([(r.name ? nameAt[r.name] : 0), r.slot === undefined ? -1 : r.slot, r.hero || 0,
      (r.colour ? colourAt[r.colour] : 0)].join("."));
    lists.push((r.values || []).map((v) => (v === null || v === undefined ? "" : String(v))).join("."));
  }
  const fields = [
    o.v === undefined ? "2" : o.v, o.key || "soulsCollected", o.engineId === undefined ? -1 : o.engineId,
    o.label === undefined ? "" : encodeURIComponent(o.label), o.kind || "pair",
    o.unit === undefined ? "souls" : o.unit, o.scale === undefined ? 0 : o.scale,
    names.map((n) => encodeURIComponent(n).replace(/~/g, "%7E").replace(/!/g, "%21").replace(/\./g, "%2E")).join("!"),
    colours.join("!"), keys.join("!"), (o.times || []).join("."), lists.join("!"), (o.total || []).join("."),
  ];
  if (o.omit) return fields.slice(0, o.omit).join("~");
  const body = fields.join("~");
  let len = "";
  for (let pass = 0; pass < 3; pass++) {
    const next = String(body.length + 1 + len.length);
    if (next === len) break;
    len = next;
  }
  return body + "~" + (o.len === undefined ? len : o.len);
}

/* THE ENCODER'S OWN EXAMPLE, VERBATIM from the comment above `graphPayload()` — the owner's Souls by Source tooltip at
   32:39, ten named rows and a total, printed by the shipped encoder. If this page and that encoder ever disagree about
   a field, this string is where it shows. */
const WORKED = "2~soulsBySource~4~Souls%20by%20Source~named~souls~0~Troopers!Team%20Catch-Up!Objectives!" +
  "Trophy%20Collector!Kill%20Assists!Breakable%20Pickups!Enemy%20Kills!Urn!Haunts!Denies~~1.-1.0.0!2.-1.0.0!3.-1.0.0!" +
  "4.-1.0.0!5.-1.0.0!6.-1.0.0!7.-1.0.0!8.-1.0.0!9.-1.0.0!10.-1.0.0~1959~13050!3906!2689!2315!2063!1222!927!375!357!" +
  "111~27015~327";

const MATCH_ID = "155644601";

function harness(opts) {
  const o = opts || {};
  const asks = [], notes = [], paints = { timeline: 0, plot: 0, band: 0 };
  const asked = {};
  const cls = { noseries: true };
  const els = {
    tl: { classList: { remove: (c) => { if (c === "noseries") cls.noseries = false; },
      contains: (c) => (c === "noseries" ? cls.noseries : false) } },
    tlNote: { textContent: "", title: "" },
  };
  const state = {
    location: { hash: o.hash || "" },
    document: { getElementById: (id) => els[id] || null },
    HASH: o.HASH || {},
    MATCH: o.MATCH || { id: o.match || "", loaded: false },
    CURRENT: o.CURRENT || "",
    GAME: o.GAME || null,
    MI: o.MI || null,
    players: o.players || [],
    COL_T: o.COL_T || [],
    SERIES: o.SERIES || { w1: [], w2: [], lead: [], k1: [], k2: [], d1: [], d2: [] },
    DURATION: o.DURATION === undefined ? 2700 : o.DURATION,
  };
  const factory = new Function(
    "location", "document", "HASH", "MATCH", "CURRENT", "GAME", "MI", "players", "COL_T", "SERIES", "COLUMNS",
    "DURATION", "askPak", "noteLine", "buildTimeline", "fitPlot", "paintTimeline", "Date",
    GRAPH +
    "\nreturn { deliverGraph: deliverGraph, graphInHash: graphInHash, graphSeries: graphSeries," +
    " graphMatch: graphMatch, landGraphBand: landGraphBand, askGraphsOnce: askGraphsOnce," +
    " graphs: function(){ return GRAPHS; }, setGraphs: function(g){ GRAPHS = g; }," +
    " bandMissing: bandMissing, graphColumnAt: graphColumnAt };"
  );
  const api = factory(
    state.location, state.document, state.HASH, state.MATCH, state.CURRENT, state.GAME, state.MI, state.players,
    state.COL_T, state.SERIES, 40, state.DURATION,
    /* `askPak` is one-shot per kind and id in the page itself (`ASKED`), so the stub is too: a request that could
       repeat is a request that could loop, and that is the property worth testing. */
    (kind, id) => { if (asked[kind + ":" + id]) return; asked[kind + ":" + id] = 1; asks.push(kind + ":" + id); },
    (text) => notes.push(text),
    () => { paints.timeline++; }, () => { paints.plot++; }, () => { paints.band++; },
    Date
  );
  return { api, state, asks, notes, paints, els, cls, location: state.location };
}

/* A souls-collected pair: two rows, the two teams, forty columns, which is what the band pass publishes. */
function collected(souls) {
  const times = [], team0 = [], team1 = [];
  for (let c = 0; c < souls.length; c++) {
    times.push(60 + c * 60);
    team0.push(souls[c][0]);
    team1.push(souls[c][1]);
  }
  return payload({ key: "soulsCollected", label: "Souls Collected", kind: "pair", unit: "souls", scale: 0,
    times: times, total: souls[souls.length - 1],
    rows: [{ slot: 0, hero: 0, values: team0 }, { slot: 1, hero: 0, values: team1 }] });
}

/* ---------------- the reader ---------------- */

test("the encoder's own worked example decodes field for field", () => {
  const h = harness({ match: MATCH_ID, hash: "#gs=soulsBySource:" + WORKED });
  assert.equal(h.api.graphInHash(), "soulsBySource:" + WORKED, "the key is `gs=`, and `g=` is not mistaken for it");
  assert.equal(h.api.deliverGraph(), true);
  const g = h.api.graphs();
  assert.equal(g.id, MATCH_ID, "attributed to the match this document names");
  const s = g.by.soulsBySource;
  assert.equal(s.v, "2");
  assert.equal(s.engineId, 4, "`type_4` in the dropdown");
  assert.equal(s.label, "Souls by Source", "the label is escaped once on the way in");
  assert.equal(s.kind, "named");
  assert.equal(s.unit, "souls");
  assert.equal(s.scale, 0);
  assert.deepEqual(s.times, [1959], "the tooltip's own clock, in seconds");
  assert.equal(s.rows.length, 10, "ten named rows");
  assert.deepEqual(s.rows[0], { name: "Troopers", slot: -1, hero: 0, colour: "", values: [13050] },
    "a category row names nobody: slot -1 is honestly unknown, not guessed");
  assert.deepEqual(s.rows[9], { name: "Denies", slot: -1, hero: 0, colour: "", values: [111] });
  assert.deepEqual(s.total, [27015], "the tooltip's own total");
  assert.equal(s.chars, WORKED.length);
});

test("a value is an integer and a scale, so a scaled series is not off by a hundred", () => {
  const raw = payload({ key: "healing", unit: "s", scale: 2, times: [10, 20], totals: [], total: [467],
    rows: [{ name: "Lifesteal", values: [233, 467] }] });
  const s = harness({}).api.graphSeries(raw);
  assert.equal(s.scale, 2);
  assert.deepEqual(s.rows[0].values, [2.33, 4.67], "\"2.33s\" travels as 233 at scale 2 and comes back as 2.33");
});

test("a player row carries the colour it was drawn with and the slot when the client knows it", () => {
  const raw = payload({ key: "damageToPlayers", kind: "players", unit: "damage", times: [300],
    rows: [{ slot: 3, hero: 12, colour: "C22E2E", values: [9000] }] });
  const s = harness({}).api.graphSeries(raw);
  assert.deepEqual(s.rows[0], { name: "", slot: 3, hero: 12, colour: "C22E2E", values: [9000] });
  assert.deepEqual(s.colours, ["C22E2E"], "one swatch, in the dictionary the row keys index");
});

test("a payload cut short is refused whole, not drawn in part", () => {
  const h = harness({ match: MATCH_ID, hash: "#gs=soulsBySource:" + WORKED.slice(0, WORKED.length - 12) });
  assert.equal(h.api.deliverGraph(), false, "the length field is the check, and it failed");
  assert.deepEqual(h.api.graphs().by, {});
  assert.match(h.notes[0], /refused/, "and it is said out loud in the page's own channel");
});

test("a length field that lies about the payload is refused", () => {
  const lie = payload({ key: "kills", times: [10], rows: [{ name: "a", values: [1] }], len: 999 });
  assert.equal(harness({}).api.graphSeries(lie), null);
});

test("a payload under another series' name is refused", () => {
  const h = harness({ match: MATCH_ID, hash: "#gs=soulsCollected:" + payload({ key: "soulsBySource", times: [10],
    rows: [{ name: "Troopers", values: [5] }] }) });
  assert.equal(h.api.deliverGraph(), false);
  assert.match(h.notes[0], /calls itself soulsBySource/);
});

test("a row with the wrong number of values is refused", () => {
  const raw = payload({ key: "kills", times: [10, 20], rows: [{ name: "a", values: [1] }] });
  assert.equal(harness({}).api.graphSeries(raw), null, "one value per column, or this is not this series");
});

test("no value is not zero", () => {
  const raw = payload({ key: "kills", times: [10, 20],
    rows: [{ name: "a", values: [1, null] }, { name: "b", values: [2, 3] }] });
  const s = harness({}).api.graphSeries(raw);
  assert.deepEqual(s.rows[0].values, [1, null], "a player on zero is left out of the tooltip, and that is not a 0");
});

test("a version this page does not know decodes nothing", () => {
  const raw = payload({ v: "9", key: "kills", times: [10], rows: [{ name: "a", values: [1] }] });
  assert.equal(harness({}).api.graphSeries(raw), null);
});

test("a fragment that carries no series does nothing at all", () => {
  const h = harness({ match: MATCH_ID, hash: "#v=board" });
  assert.equal(h.api.graphInHash(), "");
  assert.equal(h.api.deliverGraph(), false);
  assert.deepEqual(h.api.graphs().by, {});
  assert.equal(h.paints.band, 0);
});

/* ---------------- the band ---------------- */

test("soulsCollected draws the band when the record has no per-second series", () => {
  const souls = [];
  for (let c = 0; c < 40; c++) souls.push([1000 + c * 100, 900 + c * 90]);
  const COL_T = [];
  for (let c = 0; c < 40; c++) COL_T.push((c / 39) * 2400);
  const h = harness({ match: MATCH_ID, hash: "#gs=soulsCollected:" + collected(souls), COL_T: COL_T, DURATION: 2400 });
  assert.equal(h.api.deliverGraph(), true);
  const lead = h.state.SERIES.lead;
  assert.equal(lead.length, 40, "forty columns, as the band is");
  assert.equal(lead[0], 100, "the lead is the first team's souls minus the second's");
  assert.equal(lead[39], Math.round((1000 + 39 * 100) - (900 + 39 * 90)));
  assert.equal(h.cls.noseries, false, "`band needs the replay` comes off: there is a band now");
  assert.equal(h.els.tlNote.textContent, "band from the game's own graph");
  assert.equal(h.paints.timeline, 1, "and it is rebuilt once, not on a timer");
  assert.match(h.notes[h.notes.length - 1], /band from the graph: 40 columns/);
});

test("a replay outranks forty hovers", () => {
  const souls = [];
  for (let c = 0; c < 40; c++) souls.push([c, 0]);
  const withStats = [{ slot: 0, stats: [{ time_stamp_s: 0, net_worth: 0 }] }];
  const h = harness({ match: MATCH_ID, hash: "#gs=soulsCollected:" + collected(souls), players: withStats,
    DURATION: 2400 });
  assert.equal(h.api.deliverGraph(), true, "the series is still stored: it is data, it is just not the answer");
  assert.deepEqual(h.state.SERIES.lead, [], "and the band the replay fills is left alone");
  assert.equal(h.cls.noseries, true);
  assert.equal(h.paints.timeline, 0);
});

test("a hole in one team's row voids the band instead of drawing a lead through it", () => {
  const souls = [];
  for (let c = 0; c < 40; c++) souls.push([c * 10, c * 9]);
  const raw = payload({ key: "soulsCollected", kind: "pair", times: souls.map((_, i) => 60 + i * 60),
    rows: [{ slot: 0, values: souls.map((s) => s[0]) },
      { slot: 1, values: souls.map((s, i) => (i === 5 ? null : s[1])) }] });
  const h = harness({ match: MATCH_ID, hash: "#gs=soulsCollected:" + raw, DURATION: 2400 });
  assert.equal(h.api.deliverGraph(), true);
  assert.deepEqual(h.state.SERIES.lead, [], "a curve with a gap in it looks like data and is not");
  assert.equal(h.paints.timeline, 0);
});

test("a stored series belongs to its own match and never paints another", () => {
  const souls = [];
  for (let c = 0; c < 40; c++) souls.push([c, 0]);
  const h = harness({ match: MATCH_ID, hash: "#gs=soulsCollected:" + collected(souls), DURATION: 2400 });
  assert.equal(h.api.deliverGraph(), true);
  assert.equal(h.api.graphs().id, MATCH_ID, "attributed to the match this document names");
  assert.equal(h.paints.timeline, 1, "and landed on it");
  /* THE NEXT MATCH. The store is per match, so the series from the last one can never be the answer for this one. */
  h.state.MATCH.id = "153326583";
  h.state.SERIES = { w1: [], w2: [], lead: [], k1: [], k2: [], d1: [], d2: [] };
  assert.equal(h.api.landGraphBand(), false);
  assert.deepEqual(h.state.SERIES.lead, []);
  assert.equal(h.paints.timeline, 1, "nothing repainted for a match the series is not about");
});

test("the ask is one per match, and only while the band is missing", () => {
  const h = harness({ match: MATCH_ID });
  h.api.askGraphsOnce(MATCH_ID);
  h.api.askGraphsOnce(MATCH_ID);
  assert.deepEqual(h.asks, ["GRAPHS:" + MATCH_ID], "one request, whatever the page does next");

  const landed = harness({ match: MATCH_ID });
  landed.api.setGraphs({ id: MATCH_ID, by: { soulsCollected: {} }, count: 1, at: 0 });
  landed.api.askGraphsOnce(MATCH_ID);
  assert.deepEqual(landed.asks, [], "already landed: there is nothing to ask for");
});

/* ---------------- the fragment the two keys share ---------------- */

test("`#g=` and `#gs=` in one fragment are two keys, not one", () => {
  const raw = payload({ key: "soulsCollected", kind: "pair", times: [60], rows: [{ slot: 0, values: [1] }] });
  const hash = "#g=3%7E155644601%7E2051%7E0%7E48%7E66%7E1766000000000%7E%7E%7E%7E%7E44#gs=soulsCollected:" + raw;
  const factory = new Function("location", HASHER + "\nreturn HASH;");
  const HASH = factory({ search: "?v=188&m=" + MATCH_ID, hash });
  assert.equal(HASH.g, "3~155644601~2051~0~48~66~1766000000000~~~~~44",
    "the board's payload ends at the `#`, so it still parses under its own version");
  assert.equal(HASH.gs, "soulsCollected:" + raw, "and the series keeps its own key");
  assert.equal(HASH.m, MATCH_ID);
});
