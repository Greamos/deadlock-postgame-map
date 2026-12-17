"use strict";
/*
 * demo_bin.test.js — one body instead of thirteen, and the four rules that keep it from becoming a half-read.
 *
 * THE BOX'S OTHER HALF. A box that publishes `/match/<id>/demo.bin` names it from `demo.json` as
 * `"bin": {"artifact": "/match/<id>/demo.bin", "b": "db1"}`, and the file is
 *
 *     [0..4] u32 BIG-endian header length | the header, UTF-8 JSON | the payloads, concatenated in families order
 *
 * with the header being the match's own demo.json, `bin` REMOVED, `"b": "db1"` ADDED, and every family given `off` and
 * `len` (bytes from the first payload byte). For the archived 44-minute match that is 3 242 100 B in one round trip
 * against 3 240 430 B in thirteen.
 *
 * WHAT THIS FILE ASSERTS, one test per rule:
 *   1. a `demo.json` with no `bin` (every archive entry today, every picked file set) reads the per-family files exactly
 *      as before — and makes no attempt at the container at all;
 *   2. a `bin.b` this build does not know is never fetched, and a body whose own header stamp disagrees is refused WHOLE;
 *   3. a body short by one family (its file is a 404, so fewer payloads were streamed) is a miss, not a half-read, and
 *      the per-family route answers instead; likewise a header prefix longer than the body, a family with no off/len,
 *      a family that runs past the end, and a header that is not JSON;
 *   4. the bytes a family is handed are the bytes that family's own file would have served — including a payload whose
 *      content is `}}}{{"q":9}`, which is the case the 4-byte prefix exists for: nothing here scans for the end of JSON;
 *   5. both readers of demo bytes (the layers and the record) share ONE container request per match, not two.
 *
 * HOW the code under test is obtained: verbatim slices of `js/page.js` (demoBinNamed/demoBinOpen/demoBinSplit/
 * demoBinFamily/demoFamilyBytes plus demoArtifactUrl) over a stub seam that records every URL it is asked for. The
 * body is assembled here by a mirror of the publisher's own `assemble` (demobin.rs), which is the point: the reader is
 * tested against the format, not against itself.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/demo_bin.test.js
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

const URLJOIN = slice("  function demoArtifactUrl(src, id, art){", "  /* THE COMPANION FIRST", "the artifact join");
const BIN = slice("  var BIN_STAMP = \"db1\";", "  function demoArtifacts(fams, src){", "the container");

for (const name of ["demoBinNamed", "demoBinOpen", "demoBinSplit", "demoBinFamily", "demoFamilyBytes"])
  assert.match(BIN, new RegExp("function " + name + "\\("), `${name} left its slice`);

/* ── the publisher's side, mirrored from companion/src/demobin.rs::assemble ─────────────────────────────── */

function assemble(doc, payloads) {
  const head = JSON.parse(JSON.stringify(doc));
  delete head.bin;
  head.b = "db1";
  let at = 0;
  head.families.forEach((f, i) => {
    f.off = at;
    f.len = payloads[i].length;
    at += payloads[i].length;
  });
  const json = Buffer.from(JSON.stringify(head), "utf8");
  const total = 4 + json.length + payloads.reduce((n, p) => n + p.length, 0);
  const body = new Uint8Array(total);
  const view = new DataView(body.buffer);
  view.setUint32(0, json.length, false);          // big-endian, the only endianness this format has
  body.set(json, 4);
  let p = 4 + json.length;
  for (const payload of payloads) { body.set(payload, p); p += payload.length; }
  return body;
}

/* the document a box publishes for a match, its families and a `bin` that names the container */
function docOf(ids, bin, store) {
  // the companion names ABSOLUTE paths on itself; the archive names them RELATIVE to the match folder. Both shapes are
  // the contract (see demoArtifactUrl), so the fixtures state which one they are.
  const at = store ? (p) => p : (p) => "/match/154984148/" + p;
  const d = {
    mid: 154984148, q: "dm3", v: 1, cell: 512, radius: 10752, off: 0, shift: [-1075.394, 1075.188],
    players: [{ slot: 0, account: 66052729, name: "M\u00fcller\u2603" }],
    families: ids.map((id, i) => ({ id: id, s: 30, bytes: 10 + i, est: 43,
      artifact: at("demo/" + i + ".parquet") }))
  };
  if (bin) d.bin = { artifact: at(bin.artifact), b: bin.b };
  return d;
}
const BIN_OK = { artifact: "demo.bin", b: "db1" };

/* ── the seam: every URL the page asks for is recorded, and bodies are served from a map ────────────────── */

function harness(o) {
  const asked = [];
  const bodies = o.bodies || {};
  const doc = o.doc;
  const factory = new Function(
    "DOC", "BODIES", "ASKED", "STORE_MODE", "console",
    `
    var BIN_STAMP = "db1";
    var BIN_CACHE = {};
    var STORE_DOC_MS = 1, PROVIDER_TIMEOUT_MS = 1;
    var window = { console: console };
    function demoArtifactUrl(src, id, art){
      var p = String(art === undefined || art === null ? "" : art);
      if (!src || !src.base || !p) return "";
      if (src.mode === "store") return p.charAt(0) === "/" ? "" : src.base + "/matches/" + id + "/" + p;
      return p.charAt(0) === "/" ? src.base + p : "";
    }
    function serve(url){
      ASKED.push(url);
      var b = BODIES[url];
      if (!b) return Promise.resolve({ ok: false, status: 404, arrayBuffer: function(){ return Promise.resolve(new ArrayBuffer(0)); } });
      if (b === "HTTP500") return Promise.resolve({ ok: false, status: 500, arrayBuffer: function(){ return Promise.resolve(new ArrayBuffer(0)); } });
      return Promise.resolve({ ok: true, status: 200, arrayBuffer: function(){ return Promise.resolve(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); } });
    }
    function fetchIn(url){ return serve(url); }
    function localAnswer(url){ return serve(url); }
    ` + BIN + `
    return { demoBinNamed: demoBinNamed, demoBinOpen: demoBinOpen, demoBinSplit: demoBinSplit,
      demoBinFamily: demoBinFamily, demoFamilyBytes: demoFamilyBytes, asked: ASKED };
    `
  );
  const api = factory(doc, bodies, asked, !!o.store, { log: (t) => asked.push("log:" + t) });
  const src = { mode: o.store ? "store" : "helper", base: o.base, id: String(doc.mid), man: doc };
  return { api, src, asked };
}

const IDS13 = ["creeps", "creepCells", "creepsBoss", "neutrals", "objectives", "minions", "ziplines", "board",
  "items", "fow", "deaths", "result", "heroDamage"];
const payload = (i) => new Uint8Array([0x50, 0x41, 0x52, 0x31, i]);     // "PAR1" + the family's index
const payloads13 = IDS13.map((_, i) => payload(i));

test("rule 1: a document with no bin is the per-family path, and the container is never asked for", async () => {
  const doc = docOf(IDS13, null);
  const bodies = {};
  IDS13.forEach((id, i) => { bodies["http://127.0.0.1:1/match/154984148/demo/" + i + ".parquet"] = payloads13[i]; });
  const h = harness({ doc: doc, bodies: bodies, base: "http://127.0.0.1:1" });
  assert.equal(h.api.demoBinNamed(h.src), false, "no bin named, no container offered");
  for (const f of doc.families) {
    const got = await h.api.demoFamilyBytes(h.src, f);
    assert.equal(got.from, "file");
    assert.deepEqual(Array.from(new Uint8Array(got.buf)), Array.from(payloads13[IDS13.indexOf(f.id)]));
  }
  assert.ok(!h.asked.some((u) => /demo\.bin/.test(u)), "not one request for a container");
  assert.equal(h.asked.filter((u) => !u.startsWith("log:")).length, 13, "thirteen families, thirteen files");
});

test("rule 1/2: a bin stamp this build does not know is never fetched", async () => {
  const doc = docOf(IDS13, { artifact: "demo.bin", b: "db2" });
  const bodies = { "http://127.0.0.1:1/match/154984148/demo/0.parquet": payloads13[0] };
  const h = harness({ doc: doc, bodies: bodies, base: "http://127.0.0.1:1" });
  assert.equal(h.api.demoBinNamed(h.src), false, "db2 is a future layout, not a thing to guess at");
  const got = await h.api.demoFamilyBytes(h.src, doc.families[0]);
  assert.equal(got.from, "file", "the family's own file answers, exactly as before");
  assert.ok(!h.asked.some((u) => /demo\.bin/.test(u)), "the container was not even requested");
});

test("rule 2: a body whose own header stamp disagrees is refused whole", () => {
  const doc = docOf(IDS13, BIN_OK);
  const body = assemble(doc, payloads13);
  // flip the container's own stamp, the one thing a reader must not tolerate
  const text = Buffer.from(body.subarray(4, 4 + new DataView(body.buffer).getUint32(0, false))).toString("utf8");
  const worse = text.replace('"b":"db1"', '"b":"db2"');
  assert.ok(worse !== text, "the assembled header carries its stamp");
  const json = Buffer.from(worse, "utf8");
  const out = new Uint8Array(4 + json.length + payloads13.reduce((n, p) => n + p.length, 0));
  new DataView(out.buffer).setUint32(0, json.length, false);
  out.set(json, 4);
  out.set(payloads13.reduce((acc, p) => { const c = new Uint8Array(acc.length + p.length); c.set(acc); c.set(p, acc.length); return c; }, new Uint8Array(0)), 4 + json.length);
  const open = h_split(out);
  assert.equal(open.ok, false);
  assert.match(open.why, /stamp is db2, not db1/);
});

/* the page's own split, without needing a harness for a pure function */
const SPLIT = (function () {
  const f = new Function(BIN + "\nreturn demoBinSplit;");
  return f();
})();
function h_split(bytes) { return SPLIT(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); }

test("rule 4: the prefix is a length, so a payload full of braces cannot end the header", () => {
  const tricky = Buffer.from('}}}{{"q":9,"b":"db1","families":[]}', "utf8");
  const doc = docOf(["board", "minions"], BIN_OK);
  const body = assemble(doc, [new Uint8Array(tricky), new Uint8Array([0x01, 0x02])]);
  const open = h_split(body);
  assert.equal(open.ok, true, open.why);
  assert.equal(open.head.mid, 154984148, "the header is the document, braces in the payload and all");
  assert.equal(open.head.families.length, 2);
  const first = open.body.subarray(open.slices.board.from, open.slices.board.to);
  assert.equal(Buffer.from(first).toString("utf8"), '}}}{{"q":9,"b":"db1","families":[]}',
    "the payload came back byte for byte, braces included");
});

test("rule 3: a body short by one family is a miss, and the per-family route answers", async () => {
  const doc = docOf(["board", "minions"], BIN_OK);
  const full = assemble(doc, [payload(0), payload(1)]);
  const short = full.subarray(0, full.length - payload(1).length);   // the last family's file was a 404
  const bodies = {
    "http://127.0.0.1:1/match/154984148/demo.bin": short,
    "http://127.0.0.1:1/match/154984148/demo/0.parquet": payload(0),
    "http://127.0.0.1:1/match/154984148/demo/1.parquet": payload(1)
  };
  const h = harness({ doc: doc, bodies: bodies, base: "http://127.0.0.1:1" });
  const got = await h.api.demoFamilyBytes(h.src, doc.families[1]);
  assert.equal(got.from, "file", "the offsets lie about a body that is one payload long");
  assert.deepEqual(Array.from(new Uint8Array(got.buf)), Array.from(payload(1)));
  assert.ok(h.asked.some((u) => /demo\.bin/.test(u)), "the container was tried first");
  assert.ok(h.asked.some((u) => /demo\/1\.parquet/.test(u)), "and the family's own file was read after it");
  assert.match(h.asked.join("\n"), /log:demo\.bin refused \(family minions runs to \d+ and the body is \d+\)/,
    "and the page says which rule bit, in the channel the panel logs");
});

test("rule 3: every dishonest header is refused rather than half-read", () => {
  const doc = docOf(["board", "minions"], BIN_OK);
  const good = assemble(doc, [payload(0), payload(1)]);

  // a prefix that claims more header than the body holds
  const longHead = new Uint8Array(good);
  new DataView(longHead.buffer).setUint32(0, 999999, false);
  assert.match(h_split(longHead).why, /the header says 999999 bytes and the body carries/);

  // a header that is not JSON
  const notJson = new Uint8Array(good);
  notJson[4] = 0x7b; notJson[5] = 0x00;      // "{" then a NUL
  assert.match(h_split(notJson).why, /not JSON/);

  // a family that runs past the end: exactly what a body short by one payload looks like
  const open = h_split(good);
  assert.equal(open.ok, true);
  const past = new Uint8Array(good);
  const headLen = new DataView(past.buffer).getUint32(0, false);
  const headText = Buffer.from(past.subarray(4, 4 + headLen)).toString("utf8").replace('"len":5}', '"len":5000}');
  const head2 = Buffer.from(headText, "utf8");
  const rebuilt = new Uint8Array(4 + head2.length + 10);
  new DataView(rebuilt.buffer).setUint32(0, head2.length, false);
  rebuilt.set(head2, 4);
  rebuilt.set(good.subarray(4 + headLen), 4 + head2.length);
  assert.match(h_split(rebuilt).why, /runs to \d+ and the body is \d+/);

  // a family with no off/len at all
  const noOff = Buffer.from(Buffer.from(past.subarray(4, 4 + headLen)).toString("utf8")
    .replace(',"off":0,"len":5', ""), "utf8");
  const rebuilt2 = new Uint8Array(4 + noOff.length + 10);
  new DataView(rebuilt2.buffer).setUint32(0, noOff.length, false);
  rebuilt2.set(noOff, 4);
  rebuilt2.set(good.subarray(4 + headLen), 4 + noOff.length);
  assert.match(h_split(rebuilt2).why, /no usable off\/len/);

  // three bytes is not a prefix
  assert.match(h_split(new Uint8Array([0, 0, 1])).why, /shorter than the prefix/);
});

test("rule 5: one container request serves the layers and the record together", async () => {
  const doc = docOf(IDS13, BIN_OK);
  const body = assemble(doc, payloads13);
  const h = harness({ doc: doc, bodies: { "http://127.0.0.1:1/match/154984148/demo.bin": body },
    base: "http://127.0.0.1:1" });
  // the record reader asks for its five, the layer reader for its eight, both through the same seam
  const record = doc.families.filter((f) => ["board", "items", "deaths", "result", "heroDamage"].indexOf(f.id) >= 0);
  const layers = doc.families.filter((f) => record.indexOf(f) < 0);
  const got = await Promise.all(record.concat(layers).map((f) => h.api.demoFamilyBytes(h.src, f)));
  assert.equal(got.filter((g) => g.from === "bin").length, 13, "every one of the thirteen came out of the container");
  assert.equal(h.asked.filter((u) => !u.startsWith("log:") && /demo\.bin/.test(u)).length, 1,
    "ONE request, not two and not thirteen");
  assert.equal(h.asked.filter((u) => /\.parquet/.test(u)).length, 0, "and no per-family file");
  got.forEach((g, i) => {
    const f = record.concat(layers)[i];
    assert.deepEqual(Array.from(new Uint8Array(g.buf)), Array.from(payloads13[IDS13.indexOf(f.id)]),
      f.id + " is the bytes its own file would have held");
  });
});

test("a 404 on the container is a fallback, and a UTF-8 player name in the header reads", async () => {
  const doc = docOf(IDS13, BIN_OK);
  const bodies = { "http://127.0.0.1:1/match/154984148/demo/0.parquet": payloads13[0] };
  const h = harness({ doc: doc, bodies: bodies, base: "http://127.0.0.1:1" });
  const got = await h.api.demoFamilyBytes(h.src, doc.families[0]);
  assert.equal(got.from, "file", "no container on the box: the family file answers");
  assert.match(h.asked.join("\n"), /log:demo\.bin refused \(demo\.bin HTTP 404\)/);

  // and the header's own bytes are decoded as UTF-8, so an accented name does not fail the parse
  const body = assemble(docOf(IDS13, BIN_OK), payloads13);
  const open = h_split(body);
  assert.equal(open.ok, true, open.why);
  assert.equal(open.head.players[0].name, "M\u00fcller\u2603");
});

test("the archive (store mode) joins the container path the same way", async () => {
  const doc = docOf(IDS13, { artifact: "demo.bin", b: "db1" }, true);
  const body = assemble(doc, payloads13);
  const h = harness({ doc: doc, bodies: { "https://raw.example/main/matches/154984148/demo.bin": body },
    base: "https://raw.example/main", store: true });
  const got = await h.api.demoFamilyBytes(h.src, doc.families[3]);
  assert.equal(got.from, "bin");
  assert.deepEqual(Array.from(new Uint8Array(got.buf)), Array.from(payloads13[3]));
});
