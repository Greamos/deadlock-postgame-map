"use strict";
/*
 * deliver_board.test.js — the board the pak could not put in the URL arrives into the page that is already open.
 *
 * THE COMPLAINT, in the owner's words: "the text still cut away and i saw this all empty.. so like the cross didnt
 * happen?" (2026-12-17). `2DPS:WANT:BOARD` used to be answered by reopening the panel, and an open is a document: the
 * page holding the board was destroyed, the new one began from nothing, and the crossfade — whose whole mechanism is a
 * ghost layer inside one document — could never run. So the board is delivered as a URL FRAGMENT now (`#g=<payload>`, a
 * same-document navigation, proven in this game by QOLLOCK's storage bridge and HPv2's store), the page reads it on
 * `hashchange`, and the paint that follows is the ordinary in-place one.
 *
 * WHAT THIS FILE ASSERTS:
 *   1. a v3 payload in the fragment is decoded by the SAME reader the query uses, and lands in GAME;
 *   2. it is delivered ONCE per document per match, so no fragment can turn into a loop;
 *   3. a payload damaged on the way (a length field that does not match) is refused whole, and nothing is painted;
 *   4. an OLDER read does not replace a fresher board the page already holds — but the same board it has already
 *      DRAWN may be delivered again, which is the whole case (a board is spent once it is on screen);
 *   5. the load is the in-place one (`loadInto`), with the reader's clock carried across in RESUME;
 *   6. a fragment that carries no board (`#v=board`) does nothing at all.
 *
 * HOW the code under test is obtained: two slices of `js/page.js` evaluated with `new Function`, never a copy — the
 * reader (`gameBoard`, from `function gameBoard(raw){` to the `var GAME = gameBoard(HASH.g);` line that follows it) and
 * the delivery (`var DELIVER` … `deliverBoard`'s closing brace). Everything between them is the reveal, which has its
 * own test file.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/deliver_board.test.js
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

const READER = slice("  function gameBoard(raw){", "  var GAME = gameBoard(HASH.g);", "the board reader") +
  "  var GAME = gameBoard(HASH.g);\n";
const DELIVERY = slice("  var DELIVER = { id: \"\" };", "/* ---------------- which match? ----------------", "the delivery");

/* ---------------- the payload, built the way the pak builds it ----------------
   The twelve fields in order: version, match_id, duration_s, winning_team, score0, score1, at, rows, band, sources,
   sourcesHead, len. Rows on `!`, a row's fields on `.`, the head's names on `.`, and `len` counting itself — three
   passes, because its own digits are part of the number it reports. A test payload that got that wrong would be testing
   the reader against a shape the pak never sends. */
function payload(opts) {
  const o = opts || {};
  const rows = (o.rows || []).map((r) => [
    r.slot, r.account || 0, r.hero || 0, r.net_worth || 0, r.kills || 0, r.deaths || 0, r.assists || 0,
    r.player_damage || 0, 0, 0, r.mvp_rank || 0, r.name ? encodeURIComponent(r.name) : "",
  ].join("."));
  const fields = [
    "3", o.id || 155644601, o.duration_s || 2051, o.winning_team === undefined ? 0 : o.winning_team,
    o.score0 === undefined ? 48 : o.score0, o.score1 === undefined ? 66 : o.score1, o.at || 1766000000000,
    rows.join("!"), (o.band || []).join("."), o.sources || "", o.head || "",
  ];
  const body = fields.join("~");
  let len = "";
  for (let pass = 0; pass < 3; pass++) {
    const next = String(body.length + 1 + len.length);
    if (next === len) break;
    len = next;
  }
  return body + "~" + len;
}

const TWELVE = Array.from({ length: 12 }, (_, i) => ({
  slot: i, account: 417558716 + i, hero: 1 + i, net_worth: 20000 + i, kills: i, deaths: 12 - i, assists: 3,
  name: "player " + i,
}));

function harness(opts) {
  const o = opts || {};
  const notes = [];
  const loads = [];
  const state = {
    location: { hash: o.hash || "" },
    document: { title: "", getElementById: () => null },
    HASH: o.HASH || {},
    RESUME: o.RESUME || null,
    CURRENT: o.CURRENT || "",
    clockT: o.clockT || 0,
    playing: !!o.playing,
    loadInto: (id) => loads.push(String(id)),
  };
  const factory = new Function(
    "location", "document", "HASH", "RESUME", "CURRENT", "clockT", "playing", "loadInto", "revealGhostClear",
    READER + DELIVERY +
      "\nreturn { deliverBoard: deliverBoard, boardInHash: boardInHash, game: function(){ return GAME; }," +
      " setGame: function(g){ GAME = g; }, resume: function(){ return RESUME; } };"
  );
  const api = factory(
    state.location, state.document, state.HASH, state.RESUME, state.CURRENT, state.clockT, state.playing,
    state.loadInto,
    () => {}
  );
  return { api, state, notes, loads, document: state.document, location: state.location };
}

test("a v3 payload in the fragment is read by the same reader the query uses", () => {
  const raw = payload({ rows: TWELVE, band: [0, -1, 2], head: "Troopers.Kill Assists" });
  const h = harness({ hash: "#g=" + encodeURIComponent(raw) });
  assert.equal(h.api.boardInHash(), encodeURIComponent(raw), "the fragment's own key is `g=`, as the query's is");

  assert.equal(h.api.deliverBoard(), true, "the board is taken");
  const game = h.api.game();
  assert.equal(game.id, "155644601");
  assert.equal(game.spent, false, "unspent: it has not been drawn, which is what gameHave asks");
  assert.equal(game.doc.match_info.players.length, 12, "twelve rows, both teams");
  assert.deepEqual(game.band, [0, -1, 2], "the band travelled beside the document, not inside it");
  assert.equal(game.v, "3");
  assert.deepEqual(h.loads, ["155644601"], "and it is painted by the one in-place path");
  assert.match(h.document.title, /^2DPS:NOTE board over the fragment, \d+ chars, 3 band columns/,
    "one line in the page's own telemetry channel");
});

test("a delivery happens once per match, so a fragment cannot become a loop", () => {
  const raw = payload({ rows: TWELVE });
  const h = harness({ hash: "#g=" + encodeURIComponent(raw) });
  assert.equal(h.api.deliverBoard(), true);
  assert.equal(h.api.deliverBoard(), false, "the same fragment asking twice is the same board");
  assert.deepEqual(h.loads, ["155644601"], "one paint");
});

test("a payload damaged on the way is refused whole, not drawn in part", () => {
  const raw = payload({ rows: TWELVE });
  const h = harness({ hash: "#g=" + encodeURIComponent(raw.slice(0, raw.length - 2)) });
  assert.equal(h.api.deliverBoard(), false, "the length field is the check, and it failed");
  assert.equal(h.api.game(), null, "no half a match");
  assert.deepEqual(h.loads, []);
});

test("an older read does not replace a fresher board the page is holding", () => {
  const older = payload({ rows: TWELVE, at: 1766000000000 });
  const h = harness({ hash: "#g=" + encodeURIComponent(older) });
  h.api.setGame(Object.assign(h.api.game() || {}, { id: "155644601" }));
  const fresh = { id: "155644601", at: 1766000009000, doc: {}, spent: false };
  h.api.setGame(fresh);
  assert.equal(h.api.deliverBoard(), false, "the fragment is the older stamp");
  assert.equal(h.api.game(), fresh, "and the page keeps the one it has");
});

test("the board the page has already drawn may be delivered again", () => {
  const raw = payload({ rows: TWELVE });
  const spent = { id: "155644601", at: 1766000000000, doc: {}, spent: true };
  const h = harness({ hash: "#g=" + encodeURIComponent(raw) });
  h.api.setGame(spent);
  assert.equal(h.api.deliverBoard(), true, "spent means drawn: this is the case the delivery exists for");
  assert.equal(h.api.game().spent, false, "and the new one is unspent, so the paint will take it");
});

test("the reader's place is carried across, and only for the match on screen", () => {
  const raw = payload({ rows: TWELVE });
  const here = harness({ hash: "#g=" + encodeURIComponent(raw), CURRENT: "155644601", clockT: 640, playing: true });
  assert.equal(here.api.deliverBoard(), true);
  assert.deepEqual(here.api.resume(), { id: "155644601", t: 640, playing: true }, "clock, tab and playback kept");

  const elsewhere = harness({ hash: "#g=" + encodeURIComponent(raw), CURRENT: "153326583" });
  assert.equal(elsewhere.api.deliverBoard(), true);
  assert.equal(elsewhere.api.resume(), null, "a board for a match nobody is watching does not claim a playhead");
});

test("a fragment that carries no board does nothing at all", () => {
  const h = harness({ hash: "#v=board" });
  assert.equal(h.api.boardInHash(), "", "no `g=`, no payload");
  assert.equal(h.api.deliverBoard(), false);
  assert.equal(h.api.game(), null);
  assert.deepEqual(h.loads, []);
});
