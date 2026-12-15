"use strict";
/*
 * board_family.test.js — proves a REAL parquet artifact decodes through the page's OWN decoder.
 *
 * The artifact: the "board" family of match 154432237 (6.parquet, 23 928 rows, 12 players, t = 1..1994),
 * produced by a real replay export. The decoder: `parquetRows` inside js/page.js — the page's own reader,
 * not a re-implementation and not a third-party parquet library.
 *
 * ── HOW the page's decoder is obtained, and WHY this way ──────────────────────────────────────────────
 * Two options were available:
 *   (a) extract the flight of functions the decoder depends on with a careful text slice, or
 *   (b) run the whole IIFE in node:vm behind a stub DOM.
 * (a) was chosen. Reasons, so the choice is auditable rather than arbitrary:
 *   - js/page.js is a single ~521 KB IIFE that, at load, wires the DOM, canvases, layout, network
 *     fetch, timers and a Panorama CEF bridge. To reach line ~944 under node:vm the stub would have to
 *     fake all of that. A stub that thin and that large is a fake surface with its own bugs, and when it
 *     throws you cannot tell "the stub was too thin" from "the decoder is broken" — the failure becomes
 *     ambiguous, which is precisely what a proof must not be.
 *   - The decoder flight is *contiguous* and *self-contained*: eight functions that capture nothing from
 *     the enclosing IIFE scope. It touches only its own siblings, DataView/Uint8Array/Math/String/Error.
 *     So a byte-exact slice is equivalent to running the page's copy, and far smaller to audit.
 *   - The slice is taken by anchor + brace balancing, never by hard-coded line numbers, and the exact
 *     function names are asserted below. If the flight is renamed, split, moved, or a ninth helper is
 *     added and not included here, this file fails loudly instead of quietly decoding with a stale copy.
 *   - The page itself says this group is "lifted verbatim" and must not drift; this test is what makes
 *     that claim checkable. Nothing here writes parquet, and nothing here modifies the page.
 * The slice is evaluated in this realm with `new Function` (not a fresh vm context) so the Uint8Array /
 * DataView prototypes are the same ones the assertions use — no cross-realm wrapper surprises.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/board_family.test.js
 * No package.json is required (there is none in this repo, and none was added): .js is CommonJS here,
 * which is what gives us __dirname for fixture resolution.
 *
 * FIXTURES: /tmp does not survive a reboot, so absent fixtures SKIP with a message instead of failing.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const PAGE_JS = path.join(REPO_ROOT, "js", "page.js");
const MATCH_ID = "154432237";

/* ── the flight we lift from js/page.js ───────────────────────────────────────────────────────────────
   Anchors are source text, not line numbers. `thrift` is the start of the flight; `readColumn` is the
   last function in it (the flight is thrift, hybrid, snappy, plain, utf8, parquetRows, byteString,
   readColumn — they are not in dependency order in the file, parquetRows sits in the middle).        */
const FLIGHT_START = "function thrift(bytes, start) {";
const FLIGHT_LAST = "function readColumn(bytes, meta, leaf) {";
/* Sorted, so deepStrictEqual compares a canonical form. These exact eight names are asserted. */
const FLIGHT_NAMES = [
  "byteString",
  "hybrid",
  "parquetRows",
  "plain",
  "readColumn",
  "snappy",
  "thrift",
  "utf8",
];

/* Column contract for 6.parquet, in file order. */
const COLUMNS = [
  "t", "slot", "account", "team", "hero", "lane", "level", "hp", "hp_max", "regen",
  "respawn", "alive", "gold", "net", "ap", "kills", "deaths", "assists", "streak",
  "last_hits", "denies", "npc_kills", "hero_dmg", "obj_dmg", "hero_heal", "self_heal", "x", "y",
];

const EXPECTED_ROWS = 23928;
const EXPECTED_SECONDS = 1994; // t = 1..1994
const EXPECTED_PLAYERS = 12;
const EXPECTED_KILLS_BY_TEAM = { 0: 51, 1: 34 };

/* Artifact column  ->  metadata.json players[] field. The names differ on purpose in two places:
   the artifact says `hero`/`net`, the document says `hero_id`/`net_worth`. `slot` is player_slot.   */
const PLAYER_FIELDS = [
  ["slot", "player_slot"],
  ["team", "team"],
  ["hero", "hero_id"],
  ["kills", "kills"],
  ["deaths", "deaths"],
  ["assists", "assists"],
  ["level", "level"],
  ["net", "net_worth"],
  ["last_hits", "last_hits"],
  ["denies", "denies"],
];

/* ── fixture resolution, rooted at __dirname ──────────────────────────────────────────────────────── */

function candidateDirs() {
  const list = [
    process.env.BOARD_FIXTURE_DIR,
    path.join(__dirname, "fixtures", "board", MATCH_ID),
    path.join(REPO_ROOT, "fixtures", "board", MATCH_ID),
    path.join(REPO_ROOT, "tests", "fixtures", MATCH_ID),
    path.join("/tmp", "boardout", MATCH_ID),
  ].filter(Boolean);
  const seen = new Set();
  return list.filter((d) => (seen.has(d) ? false : (seen.add(d), true)));
}

function findArtifact() {
  const tried = [];
  for (const dir of candidateDirs()) {
    const parquet = path.join(dir, "6.parquet");
    const demo = path.join(dir, "demo.json");
    tried.push(dir);
    if (fs.existsSync(parquet) && fs.existsSync(demo)) {
      return { dir, parquet, demo, tried };
    }
  }
  return { parquet: null, demo: null, dir: null, tried };
}

function findMetadata(dir) {
  const candidates = [
    process.env.BOARD_METADATA,
    dir ? path.join(dir, "metadata.json") : null,
    path.join(os.homedir(), ".local", "share", "poststats-local", "matches", MATCH_ID, "metadata.json"),
  ].filter(Boolean);
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return null;
}

const ARTIFACT = findArtifact();
const SKIP_FIXTURE = ARTIFACT.parquet
  ? false
  : `board artifact absent (looked for 6.parquet + demo.json in: ${ARTIFACT.tried.join(", ") || "nothing"}). ` +
    "/tmp does not survive a reboot: re-export match " + MATCH_ID + " or set BOARD_FIXTURE_DIR to run this suite.";

/* ── the extraction itself ────────────────────────────────────────────────────────────────────────── */

/* Walk from `from` to the matching close brace, skipping strings and comments, so that brace counting
   cannot be fooled by a brace inside a literal or a comment. The flight has no regex literals; a `/`
   only matters here when it opens a `//` or a block comment. */
function closeBraceOf(text, from, what) {
  let i = from;
  let depth = 0;
  let opened = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      if (nl === -1) break;
      i = nl;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) break;
      i = end + 2;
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
    if (ch === "{") {
      depth += 1;
      opened = true;
    } else if (ch === "}") {
      depth -= 1;
      if (opened && depth === 0) return i + 1;
    }
    i += 1;
  }
  throw new Error(
    `board_family.test.js: could not find the closing brace of ${what} in js/page.js — ` +
      "the parquet flight changed shape; re-anchor FLIGHT_START/FLIGHT_LAST and FLIGHT_NAMES."
  );
}

function lineOf(text, offset) {
  return text.slice(0, offset).split("\n").length;
}

function extractFlight() {
  assert.ok(fs.existsSync(PAGE_JS), `js/page.js is missing at ${PAGE_JS}`);
  const source = fs.readFileSync(PAGE_JS, "utf8");

  const anchor = source.indexOf(FLIGHT_START);
  assert.notEqual(
    anchor,
    -1,
    `the page's parquet decoder has moved or been renamed: could not find \`${FLIGHT_START}\` in js/page.js. ` +
      "This test lifts that flight verbatim; re-anchor it rather than deleting the assertion."
  );

  /* Begin at the start of that line, including its indentation, so the first function is matched by the
     same `^ {2}function ` shape as the rest of the flight (and so the slice reads as real source). */
  const start = source.lastIndexOf("\n", anchor) + 1;

  const last = source.indexOf(FLIGHT_LAST, start);
  assert.notEqual(
    last,
    -1,
    `found \`${FLIGHT_START}\` but not the flight's last function \`${FLIGHT_LAST}\` after it. ` +
      "The decoder group was split or renamed; update FLIGHT_LAST and FLIGHT_NAMES."
  );

  const end = closeBraceOf(source, last, `\`${FLIGHT_LAST}\``);
  const slice = source.slice(start, end);

  /* Exactly the eight top-level `  function name(` declarations in the slice, in file order. Nested
     helpers (varint, zigzag, value, struct) are indented deeper and therefore not matched. */
  const found = Array.from(slice.matchAll(/^ {2}function ([A-Za-z_$][\w$]*)\s*\(/gm), (m) => m[1]);

  assert.deepStrictEqual(
    found.slice().sort(),
    FLIGHT_NAMES,
    "the flight of functions sliced out of js/page.js is not the one this test expects.\n" +
      `  found : ${JSON.stringify(found)}\n` +
      `  wanted: ${JSON.stringify(FLIGHT_NAMES)}\n` +
      "If the page legitimately gained/renamed a helper, extend FLIGHT_NAMES (and the slice anchors) on purpose."
  );

  for (const name of FLIGHT_NAMES) {
    const occurrences = found.filter((n) => n === name).length;
    assert.equal(occurrences, 1, `extracted helper ${name} appears ${occurrences} times; the slice is ambiguous`);
  }

  assert.match(
    slice,
    /^ {2}function parquetRows\(bytes\) \{$/m,
    "the extracted slice no longer declares `function parquetRows(bytes)` as a top-level function — " +
      "the entry point this whole suite calls is gone."
  );

  return {
    slice,
    startLine: lineOf(source, start),
    endLine: lineOf(source, end - 1),
    bytes: slice.length,
  };
}

let decoderCache = null;

/* Evaluate the slice in this realm and hand back only the eight functions. If the flight were not
   self-contained (i.e. it captured something from the enclosing IIFE), the missing binding would surface
   as a ReferenceError the moment parquetRows runs — the decode assertions below would fail loudly. */
function decoder() {
  if (decoderCache) return decoderCache;
  const flight = extractFlight();

  const factory = new Function(
    `${flight.slice}\nreturn { ${FLIGHT_NAMES.join(", ")} };\n//# sourceURL=js/page.js?slice=${flight.startLine}-${flight.endLine}`
  );
  const mod = factory();

  assert.deepStrictEqual(
    Object.keys(mod).sort(),
    FLIGHT_NAMES,
    "the evaluated flight did not export exactly the expected function set"
  );
  for (const name of FLIGHT_NAMES) {
    assert.equal(typeof mod[name], "function", `extracted ${name} is ${typeof mod[name]}, not a function`);
  }

  decoderCache = { ...mod, at: { startLine: flight.startLine, endLine: flight.endLine, bytes: flight.bytes } };
  return decoderCache;
}

let rowsCache = null;

function boardRows() {
  if (rowsCache) return rowsCache;
  const dec = decoder();
  const buf = fs.readFileSync(ARTIFACT.parquet);
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.length); // zero-copy; the decoder honours byteOffset
  rowsCache = dec.parquetRows(bytes);
  return rowsCache;
}

/* ── 1. the extraction is the page's own decoder, and it cannot rot silently ──────────────────────── */

test("the flight lifted from js/page.js is exactly the eight parquet functions", (t) => {
  const flight = extractFlight();
  const dec = decoder();
  t.diagnostic(
    `js/page.js lines ${flight.startLine}-${flight.endLine} (${flight.bytes} bytes) -> ${FLIGHT_NAMES.join(", ")}`
  );
  assert.deepStrictEqual(Object.keys(dec).filter((k) => k !== "at").sort(), FLIGHT_NAMES);
  assert.equal(typeof dec.parquetRows, "function", "parquetRows must be callable");
});

test("the lifted decoder is a real validator: it rejects bytes that are not parquet", () => {
  const dec = decoder();
  assert.throws(() => dec.parquetRows(new Uint8Array(16)), /not parquet/);
  assert.throws(() => dec.parquetRows(new Uint8Array(0)), /not parquet/);
});

/* ── 2. the artifact decodes: shape, columns, seconds, accounts, kills, coordinates ───────────────── */

test("6.parquet decodes to 23 928 rows", { skip: SKIP_FIXTURE }, () => {
  const rows = boardRows();
  assert.equal(rows.length, EXPECTED_ROWS);
  assert.equal(rows.length, EXPECTED_PLAYERS * EXPECTED_SECONDS);
});

test("the columns are exactly the declared 28, in that order", { skip: SKIP_FIXTURE }, () => {
  const rows = boardRows();
  assert.deepStrictEqual(Object.keys(rows[0]), COLUMNS);

  /* Not just row 0: every row must carry the same keys, in the same order. */
  for (let r = 1; r < rows.length; r += 1) {
    const keys = Object.keys(rows[r]);
    if (keys.length !== COLUMNS.length || keys.some((k, i) => k !== COLUMNS[i])) {
      assert.deepStrictEqual(keys, COLUMNS, `row ${r} (t=${rows[r].t}) has a different column set/order`);
    }
  }
});

test("every account appears in every second: 12 accounts x 1 994 seconds", { skip: SKIP_FIXTURE }, () => {
  const rows = boardRows();
  const perSecond = new Map();
  for (const row of rows) {
    let set = perSecond.get(row.t);
    if (!set) perSecond.set(row.t, (set = new Set()));
    set.add(row.account);
  }

  assert.equal(perSecond.size, EXPECTED_SECONDS, "distinct t values");
  for (let sec = 1; sec <= EXPECTED_SECONDS; sec += 1) {
    const set = perSecond.get(sec);
    assert.ok(set, `no rows at all for t=${sec}`);
    assert.equal(set.size, EXPECTED_PLAYERS, `t=${sec} has ${set.size} accounts, expected ${EXPECTED_PLAYERS}`);
  }

  const accounts = new Set(rows.map((r) => r.account));
  assert.equal(accounts.size, EXPECTED_PLAYERS, `artifact holds ${accounts.size} distinct accounts`);

  /* One pass: every (t, account) pair must occur exactly once — so no player is duplicated in a second
     and none is missing. */
  const pairCount = new Map();
  for (const row of rows) {
    const key = `${row.t}|${row.account}`;
    pairCount.set(key, (pairCount.get(key) || 0) + 1);
  }
  const duplicated = [];
  for (const [key, count] of pairCount) {
    if (count !== 1 && duplicated.length < 10) duplicated.push(`${key} appears ${count} times`);
  }
  assert.deepStrictEqual(duplicated, [], `duplicated (t, account) cells:\n  ${duplicated.join("\n  ")}`);
  assert.equal(pairCount.size, EXPECTED_PLAYERS * EXPECTED_SECONDS, "distinct (t, account) cells");
});

test("kills per team, summed over each player's last row, are 51 (team 0) and 34 (team 1)", { skip: SKIP_FIXTURE }, () => {
  const rows = boardRows();

  /* "last row" = the player's row at the greatest t, chosen explicitly rather than by file order. */
  const lastByAccount = new Map();
  for (const row of rows) {
    const prev = lastByAccount.get(row.account);
    if (!prev || row.t > prev.t) lastByAccount.set(row.account, row);
  }
  assert.equal(lastByAccount.size, EXPECTED_PLAYERS, "players contributing a kill total");

  const kills = { 0: 0, 1: 0 };
  const breakdown = [];
  for (const row of lastByAccount.values()) {
    assert.ok(row.team === 0 || row.team === 1, `account ${row.account} has team ${row.team}, expected 0 or 1`);
    kills[row.team] += row.kills;
    breakdown.push(`slot ${row.slot} team ${row.team} t=${row.t} kills ${row.kills}`);
  }

  assert.deepStrictEqual(
    kills,
    { 0: EXPECTED_KILLS_BY_TEAM[0], 1: EXPECTED_KILLS_BY_TEAM[1] },
    `kills per team disagree with the expected 51/34\n  ${breakdown.join("\n  ")}`
  );
});

test("x and y are numbers or null", { skip: SKIP_FIXTURE }, (t) => {
  const rows = boardRows();
  const bad = [];
  let nullX = 0;
  let nullY = 0;

  for (const row of rows) {
    for (const key of ["x", "y"]) {
      const v = row[key];
      if (v === null) {
        if (key === "x") nullX += 1;
        else nullY += 1;
        continue;
      }
      if (typeof v !== "number" || !Number.isFinite(v)) {
        if (bad.length < 10) bad.push(`t=${row.t} slot=${row.slot} ${key}=${String(v)} (${typeof v})`);
      }
    }
  }

  t.diagnostic(`nulls observed: x=${nullX}, y=${nullY} of ${rows.length} rows each`);
  assert.deepStrictEqual(bad, [], `x/y must be finite numbers or null:\n  ${bad.join("\n  ")}`);
});

/* ── 3. the same match, two independent documents, must agree ────────────────────────────────────── */

const METADATA = findMetadata(ARTIFACT.dir);
const SKIP_METADATA = SKIP_FIXTURE
  ? SKIP_FIXTURE
  : METADATA
    ? false
    : `metadata document absent (looked in ${ARTIFACT.dir} and ` +
      `~/.local/share/poststats-local/matches/${MATCH_ID}/metadata.json)`;

test("the artifact's row at t == duration_s matches the metadata document for all 12 players", { skip: SKIP_METADATA }, (t) => {
  const rows = boardRows();
  const doc = JSON.parse(fs.readFileSync(METADATA, "utf8"));
  const info = doc.match_info;
  const duration = info.duration_s;

  assert.equal(info.match_id, Number(MATCH_ID), "the metadata document is for a different match");
  assert.equal(info.players.length, EXPECTED_PLAYERS, "the metadata document does not list 12 players");

  const atDuration = new Map();
  for (const row of rows) {
    if (row.t === duration) atDuration.set(row.slot, row);
  }
  assert.equal(
    atDuration.size,
    EXPECTED_PLAYERS,
    `expected one board row per slot at t=${duration}, found ${atDuration.size}`
  );

  const documented = new Map();
  for (const player of info.players) {
    assert.ok(!documented.has(player.account_id), `duplicate account_id ${player.account_id} in the document`);
    documented.set(player.account_id, player);
  }
  assert.equal(documented.size, EXPECTED_PLAYERS, "distinct account_ids in the document");

  const diffs = [];
  for (const player of info.players) {
    const who = `player account_id=${player.account_id} slot=${player.player_slot}`;
    const row = atDuration.get(player.player_slot);
    if (!row) {
      diffs.push(`${who}: no artifact row at t=${duration} on slot ${player.player_slot}`);
      continue;
    }
    if (row.account !== player.account_id) {
      diffs.push(`${who}: account artifact=${row.account} document=${player.account_id}`);
    }
    for (const [column, field] of PLAYER_FIELDS) {
      const got = row[column];
      const want = player[field];
      if (got !== want) {
        diffs.push(
          `${who}: ${column} (document field ${field}) artifact=${JSON.stringify(got)} document=${JSON.stringify(want)}`
        );
      }
    }
  }

  t.diagnostic(`compared t=${duration} for ${info.players.length} players over ${PLAYER_FIELDS.length} fields each`);
  assert.deepStrictEqual(
    diffs,
    [],
    `board rows at t=${duration} (duration_s) disagree with ${METADATA}:\n  ${diffs.join("\n  ")}`
  );
});

/* ── 4. sanity on the index that names this family ───────────────────────────────────────────────── */

test("demo.json really indexes this file as the 'board' family", { skip: SKIP_FIXTURE }, () => {
  const demo = JSON.parse(fs.readFileSync(ARTIFACT.demo, "utf8"));
  assert.equal(demo.mid, Number(MATCH_ID), "demo.json is for a different match");
  assert.ok(Array.isArray(demo.families), "demo.json has no families[]");

  const board = demo.families.filter((f) => f.id === "board");
  assert.equal(board.length, 1, `demo.json lists ${board.length} families with id "board", expected exactly 1`);
  assert.ok(
    board[0].artifact.endsWith(`/${path.basename(ARTIFACT.parquet)}`),
    `the "board" family points at ${board[0].artifact}, not at ${path.basename(ARTIFACT.parquet)}`
  );

  const onDisk = fs.statSync(ARTIFACT.parquet).size;
  assert.equal(onDisk, board[0].bytes, `the "board" family declares ${board[0].bytes} bytes but the file is ${onDisk}`);
});
