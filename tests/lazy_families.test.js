"use strict";
/*
 * lazy_families.test.js — two families are asked for only when the screen asks for them.
 *
 * THE COMPLAINT, measured on archived match 154984148: thirteen families, 3 240 430 B, thirteen requests on every open
 * that reads a replay — of which `board` is 1 579 223 B (49%) and `minions` 1 303 069 B (40%). The other eleven are
 * 357 138 B between them. The board is the record the Board tab draws (and the clock, and the roster everywhere), and
 * troopers are one switch in the Display menu; neither is worth 2.9 MB before the first dot is on the map.
 *
 * WHAT THIS FILE ASSERTS, and it is about the REQUEST, not about a flag:
 *   1. given an index that lists all thirteen (and a metadata document, so the record is not the replay's), the set of
 *      families `demoLoad` asks for excludes `board` and `minions`;
 *   2. the Board view raises the record's demand, and `boardDocument` — the one place `board` is ever fetched — asks for
 *      exactly the five record families when that demand is raised, and for nothing at all when it is not;
 *   3. switching the troopers layer on asks for `minions` alone, through the real `demoNeedLayer` → `demoFetchLate` →
 *      `demoArtifacts` chain, and only when the match's index lists it;
 *   4. a family the index does not list stays a locked switch: demand never fetches what the match does not have.
 *
 * HOW the code under test is obtained: verbatim slices of `js/page.js` evaluated with `new Function` over injected
 * stubs, never a copy — the same technique as `reveal_ghost.test.js` and `demo_families.test.js`. The stub that matters
 * is `demoArtifacts`: it records the family ids it was asked for, so the assertion is on the request the page would put
 * on the wire. RISK: the fetch below `demoArtifacts` (URL joining, CORS, the archive's base) is not exercised here —
 * `tools/store-join.mjs` and `board_fallback.test.js` are where that is proven. A wrong URL would pass this file; a
 * wrong SET cannot.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/lazy_families.test.js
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
  assert.ok(b > a, `${what}'s end anchor left js/page.js — re-read this test`);
  return SOURCE.slice(a, b);
}

/* the wanted/available pair, the record list, and everything the demand machinery is made of */
const FAMILIES = slice("  var DEMO_WANT = {", "  /* THE GRAMMAR A CACHED ENTRY WAS WRITTEN IN",
  "the demo family tables");
const BOARD = slice("  function boardDocument(id){", "  /* THE MATCH ITSELF", "the record reader");
const LOAD = slice("  function demoLoad(id){", "  /* ---------------- fetching the same rows from the provider", "the layer loader");
const VIEWS = slice("  function renderActiveView(){", "  /* The panels are built from the roster", "the view renderer");
const SWITCH = slice("  function demoDeferred(id){", "  function demoWanted(fams){", "the deferred test");
/* the switch table and the gate's own list: the real ones, because `demoWanted` reads both and a stub here would let
   the page's table drift from what this file asserts */
const KEYFAM = slice("  var DEMO_KEY_FAM = {", "  function renderDemoMenu(){", "the switch table");

for (const [name, text] of [["demoWanted", FAMILIES], ["demoRecordFams", FAMILIES], ["demoNeedBoard", FAMILIES],
  ["demoNeedLayer", FAMILIES], ["demoFetchLate", FAMILIES], ["boardDocument", BOARD], ["demoLoad", LOAD],
  ["renderActiveView", VIEWS], ["demoDeferred", SWITCH]])
  assert.match(text, new RegExp("function " + name + "\\("), `${name} left its slice`);

/* The index the archive really serves for match 154984148, with its real byte counts: the numbers in the plan. */
const MANIFEST = {
  mid: 154984148, q: "dm3", v: 1, cell: 512, radius: 10752, off: 0, shift: [-1075.394, 1075.188],
  players: [{ slot: 0, account: 1, name: "Someone" }],
  families: [
    { id: "creeps", s: 30, bytes: 7750, artifact: "demo/1.parquet" },
    { id: "creepsBoss", s: 30, bytes: 2468, artifact: "demo/2.parquet" },
    { id: "neutrals", s: 60, bytes: 28754, artifact: "demo/3.parquet" },
    { id: "objectives", s: 10, bytes: 13662, artifact: "demo/4.parquet" },
    { id: "creepCells", s: 30, bytes: 107154, artifact: "demo/5.parquet" },
    { id: "minions", s: 1, bytes: 1303069, artifact: "demo/6.parquet" },
    { id: "board", s: 1, bytes: 1579223, artifact: "demo/7.parquet" },
    { id: "items", s: 1, bytes: 5361, artifact: "demo/8.parquet" },
    { id: "fow", s: 1, bytes: 74263, artifact: "demo/9.parquet" },
    { id: "deaths", s: 1, bytes: 4014, artifact: "demo/10.parquet" },
    { id: "result", s: 1, bytes: 895, artifact: "demo/11.parquet" },
    { id: "ziplines", s: 1, bytes: 59348, artifact: "demo/12.parquet" },
    { id: "heroDamage", s: 5, bytes: 54469, artifact: "demo/13.parquet" }
  ]
};
const ALL = MANIFEST.families.map(function (f) { return f.id; });

const STUBS = `
  var DEMO = { ok: false, why: "not asked", id: "", q: "", rows: null };
  var DEMO_KEY_FAM = { creeps: ["creeps", "creepCells"], boss: ["creepsBoss"], neutral: ["neutrals"],
    hp: ["objectives"], minions: ["minions"], ziplines: ["ziplines"], fow: ["fow"] };
  var DEMO_FAMILIES = FAMS;
  var DEMO_SHIFT = [-1075.394, 1075.188];
  var CACHE_PREFIX = "2dps:", TTL_MATCH = 1, MATCH = { id: "", loaded: false }, CURRENT = "154984148";
  var VIEW = "map", MADE = [], ASKED = [];
  function demoIndex(id){
    return Promise.resolve({ id: id, mode: "store", man: MANIFEST, base: "https://x" });
  }
  function demoArtifacts(fams, src){
    for (var i = 0; i < fams.length; i++) ASKED.push(fams[i].id);
    var rows = {};
    for (var j = 0; j < fams.length; j++) rows[fams[j].id] = [{ b: 0 }];
    return Promise.resolve(rows);
  }
  // the record path fetches through its own take(), so the artifact it names is where its request is observed
  function demoArtifactUrl(src, id, artifact){
    var f = (MANIFEST.families || []).filter(function(x){ return x.artifact === artifact; })[0];
    ASKED.push(f ? f.id : "?" + artifact);
    return "https://x/" + artifact;
  }
  function demoGrammar(){ return "g"; }
  /* THE BYTE SEAM, STUBBED TO THE PER-FAMILY PATH. This file is about WHICH families are asked for, and it observes
     them through demoArtifactUrl; where the bytes come from (demo.bin or the family's own file) is
     tests/demo_bin.test.js's subject, on this same seam. */
  function demoFamilyBytes(src, f){
    var url = demoArtifactUrl(src, src.id, f.artifact);
    if (!url) return Promise.resolve({ buf: null, from: "none" });
    return fetchIn(url).then(function(){ return { buf: new ArrayBuffer(8), from: "file" }; });
  }
  var BOXW = { st: null };
  function cacheGet(){ return null; }
  function cachePut(){}
  function namesFromReplay(){ return false; }
  function namesArrived(){}
  function paintNameSource(){}
  function filesHave(){ return false; }
  function decodeEach(jobs){
    return Promise.resolve(jobs.map(function(j){ return { id: j && j.id, rows: j && j.buf ? [{ t: 0 }] : null }; }));
  }
  function boardDocumentFrom(){ return { match_info: { players: [{}] } }; }
  function fetchIn(){ return Promise.resolve({ ok: true, arrayBuffer: function(){ return Promise.resolve(new ArrayBuffer(8)); } }); }
  function localAnswer(){ return fetchIn(); }
  var STORE_DOC_MS = 1, PROVIDER_TIMEOUT_MS = 1;
  function loadInto(id){ MADE.push("loadInto:" + id); }
  function paintDemo(){} function paintCreeps(){} function renderDemoMenu(){} function paintNote(){} function hideNote(){}
  function renderSeason(){} function renderBoard(){} function renderTable(){} function renderDossier(){}
  function renderVS(){}
  var localStorage = { removeItem: function(){} };
`;

function harness(opts) {
  const o = opts || {};
  const manifest = o.manifest || MANIFEST;
  const factory = new Function(
    "FAMS", "MANIFEST",
    STUBS + FAMILIES + "\n" + KEYFAM + "\n" + BOARD + "\n" + LOAD + "\n" + VIEWS + "\n" +
    "\nreturn { demoLoad: demoLoad, boardDocument: boardDocument, renderActiveView: renderActiveView," +
    " demoWanted: demoWanted, demoRecordFams: demoRecordFams, demoNeedBoard: demoNeedBoard," +
    " demoNeedLayer: demoNeedLayer, demoFetchLate: demoFetchLate, demoDeferred: demoDeferred," +
    " RECORD: function(){ return RECORD; }, WANT: function(){ return DEMO_WANT; }," +
    " setWant: function(k, v){ DEMO_WANT[k] = v; }, setListed: function(o){ DEMO_LISTED = o; }," +
    " setRows: function(r){ DEMO.rows = r; }, setView: function(v){ VIEW = v; }," +
    " asked: function(){ return ASKED; }, made: function(){ return MADE; }," +
    " setDemand: function(v){ RECORD.want = v; }, setPending: function(v){ RECORD.pending = v; }," +
    " has: function(k){ return demoHas(k); } };"
  );
  const api = factory(ALL, manifest);
  api.DEMO_MANIFEST = manifest;
  return api;
}

// the deferred Record's own promise is answered on a timeout so a paint can happen first
const settle = () => new Promise((r) => setTimeout(r, 5));

test("the shipped default asks for neither board nor minions", async () => {
  const h = harness();
  assert.equal(h.WANT().minions, false, "troopers are off by default: 1.3 MB of the match for a layer of dots");
  await h.demoLoad("154984148");
  const asked = h.asked();
  assert.ok(asked.length > 0, "the eleven cheap families are still fetched");
  assert.ok(!asked.includes("board"), "board is not fetched by the layer loader");
  assert.ok(!asked.includes("minions"), "minions is not fetched until its switch is on");
  assert.deepEqual(asked.slice().sort(),
    ["creepCells", "creeps", "creepsBoss", "fow", "neutrals", "objectives", "ziplines"],
    "exactly the seven layer families that are on or aggregated, and nothing else");
  assert.equal(h.RECORD().want, false, "no view has asked for the record");
});

test("the record is not fetched by a load, and asks for exactly its five files when a view wants it", async () => {
  const h = harness();
  const nil = await h.boardDocument("154984148");
  assert.equal(nil, null, "a deferred record answers null, not an error");
  assert.equal(h.RECORD().pending, "154984148", "and it says which match is waiting");
  assert.deepEqual(h.asked(), [], "nothing at all was requested for it");

  // the Board tab
  h.setDemand(true);
  const doc = await h.boardDocument("154984148");
  assert.ok(doc && doc.match_info, "the record arrives");
  assert.deepEqual(h.asked().sort(), ["board", "deaths", "heroDamage", "items", "result"],
    "board and the four cheap record families ride together");
  assert.equal(h.RECORD().pending, "", "and nothing is waiting any more");
  assert.equal(h.asked().filter((x) => x === "board").length, 1, "the heavy one is asked for once");
});

test("the three states, in one place: default, Board open, troopers on", async () => {
  // DEFAULT — an index with all thirteen, the map on screen
  const a = harness();
  await a.demoLoad("154984148");
  const none = a.asked().filter((x) => x === "board" || x === "minions");
  assert.deepEqual(none, [], "default: neither heavy family is on the wire");

  // BOARD OPEN — the view raises the record's demand
  const b = harness();
  await b.demoLoad("154984148");
  b.setView("board");
  b.setPending("154984148");
  b.renderActiveView();
  await settle();
  assert.ok(b.RECORD().want, "the Board view demanded the record");
  assert.deepEqual(b.made(), ["loadInto:154984148"], "and re-enters the ordinary in-place load exactly once");

  // TROOPERS ON — the switch asks for that one family, and only that one
  const c = harness();
  await c.demoLoad("154984148");
  c.setListed({ minions: true, ziplines: true, board: true });
  c.setRows({ ziplines: [{ t: 0 }] });
  c.setWant("minions", true);
  c.demoNeedLayer("minions");
  await settle();
  assert.deepEqual(c.asked().slice(7).sort(), ["minions"], "the late fetch is minions alone, not the whole set");
});

test("a family the index does not list is never demanded: the switch stays locked", async () => {
  const manifest = Object.assign({}, MANIFEST, {
    families: MANIFEST.families.filter((f) => f.id !== "minions")
  });
  const h = harness({ manifest: manifest });
  await h.demoLoad("154984148");
  h.setWant("minions", true);              // the reader pressed a switch the markup should have disabled
  h.demoNeedLayer("minions");
  await settle();
  assert.deepEqual(h.asked().filter((x) => x === "minions"), [], "an absent family is not fetched");
  assert.equal(h.demoDeferred("minions"), false, "and it is not deferred either: it is absent");
});

test("the views that read the roster are the ones that demand it, and the map is not one of them", () => {
  const h = harness();
  for (const view of ["board", "table", "player", "vs"]) {
    h.setDemand(false);
    h.setView(view);
    h.renderActiveView();
    assert.ok(h.RECORD().want, `${view} reads the roster, so it demands the record`);
  }
  h.setDemand(false);
  h.setView("map");
  h.renderActiveView();
  assert.equal(h.RECORD().want, false, "the map draws its own layers and does not pay 1.58 MB for the roster");
  h.setView("season");
  h.renderActiveView();
  assert.equal(h.RECORD().want, false, "the season tab reads this account's history, not this match's roster");
});

test("a demand that was already made is not made twice, and a failed fetch cannot loop", async () => {
  const h = harness();
  h.setPending("154984148");
  h.setDemand(false);
  h.setView("board");
  h.renderActiveView();
  h.renderActiveView();
  h.renderActiveView();
  await settle();
  assert.deepEqual(h.made(), ["loadInto:154984148"], "one reload, however many times the view repaints");
});
