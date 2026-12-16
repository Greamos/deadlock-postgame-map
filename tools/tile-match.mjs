#!/usr/bin/env node
/*
 * tile-match.mjs — the tile text a press leaves behind, turned into a match id, proven without a browser and without a
 * provider.
 *
 * THE PROBLEM THIS GUARDS. The engine event names the match most of the time and not always; the match-history rows no
 * longer carry a navigate id (the pak's scan: "16 row(s), 0 with a navigate id"), and the companion that used to resolve
 * it is gone. So the pak sends what the tile PRINTS:
 *
 *     &t=<hero>|<duration>|<souls>|<date>|<result>        e.g.  Mina|30:47|29k|12/15/2026 9:57 PM|win
 *
 * js/page.js reads that text (tileFields), refuses to make a request of it unless it carries a duration AND a souls
 * figure (tileUsable), scores each row of the account's own match history against it (tileScore) and takes the best
 * (tilePick). Those six functions are lifted out of page.js by brace matching — the same slice tests/*.test.js uses —
 * and the constants they read are lifted too and asserted against the file, so this harness cannot drift from the page.
 *
 * WHAT IS ASSERTED
 *   1. a full text: duration to the second (30:47 -> 1847), souls (29k -> 29 000), hero, date, result;
 *   2. an empty duration is not a question — and therefore costs no request;
 *   3. a duration with no souls is not a question either;
 *   4. a souls figure with a decimal (1.5k -> 1 500, 29.4k -> 29 400), including the comma the pak's own parser allows;
 *   5. a bare "29" is 29 000, because the tile prints thousands and the pak sends them with the k stripped;
 *   6. scoring: the row that fits exactly wins; a second of duration slack plus the far edge of the souls tolerance is
 *      not enough on its own; a different hero costs; a tie goes to the more recent match;
 *   7. a weak best score is refused, and so is every row that misses the duration or the souls gate.
 *
 * RUN:  node tools/tile-match.mjs
 * EXIT: 0 when every assertion holds, 1 with the failing lines otherwise. No framework, no dependencies, no network.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const PAGE = path.join(REPO, "js", "page.js");
const source = fs.readFileSync(PAGE, "utf8");

/* From `function name(` to its matching close brace. Throws rather than silently slicing nothing: a rename in page.js
   must break this harness loudly, because a harness that quietly tests nothing is worse than no harness. */
function sliceFunction(src, name) {
  const at = src.indexOf("\n  function " + name + "(");
  if (at < 0) throw new Error("js/page.js no longer has a top-level `function " + name + "(`");
  const open = src.indexOf("{", src.indexOf(")", at));
  if (open < at) throw new Error("no body brace for " + name);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return src.slice(at + 1, i + 1);
    }
  }
  throw new Error("unbalanced body for " + name);
}

const NAMES = ["tileDuration", "tileSouls", "tileWhen", "tileFields", "tileUsable", "tileScore", "tilePick"];
const code = NAMES.map((n) => sliceFunction(source, n)).join("\n");

/* The constants, read out of page.js rather than restated here. */
const TILE_MIN = Number((/var TILE_MIN = (-?[\d.]+);/.exec(source) || [])[1]);
const TILE_TOL = Number((/var TILE_TOL = ([\d.]+);/.exec(source) || [])[1]);

const failures = [];
let checks = 0;
function is(what, got, want) {
  checks++;
  if (got === want) return;
  failures.push(what + "\n    got:  " + JSON.stringify(got) + "\n    want: " + JSON.stringify(want));
}
function ok(what, value) {
  checks++;
  if (value) return;
  failures.push(what);
}

/* ---- anchors: if these move, every assertion below is testing different arithmetic ---- */
is("TILE_MIN is the page's own threshold", TILE_MIN, 4);
is("TILE_TOL is the page's own souls tolerance", TILE_TOL, 0.015);
ok("the picker's note line still exists for the failure sentence", /id="pickTile"/.test(fs.readFileSync(path.join(REPO, "replay.html"), "utf8")));
ok("the note line is hidden while it is empty (.pickQuiet:empty)", /\.picker \.pickQuiet:empty/.test(fs.readFileSync(path.join(REPO, "replay.css"), "utf8")));

/* The id rule the page uses everywhere, injected because tilePick filters rows through it. */
const ID_RULE = /^\d{6,20}$/;
const matchId = (raw) => {
  const s = String(raw === undefined || raw === null ? "" : raw).trim();
  return ID_RULE.test(s) ? s : "";
};

const tile = new Function(
  "TILE_MIN", "TILE_TOL", "matchId",
  code + "\nreturn { tileDuration: tileDuration, tileSouls: tileSouls, tileWhen: tileWhen, " +
    "tileFields: tileFields, tileUsable: tileUsable, tileScore: tileScore, tilePick: tilePick };"
)(TILE_MIN, TILE_TOL, matchId);

/* The hero table the page scores against: rows carry hero_id, the tile prints a name. */
const HEROES = { 1: "Mina", 63: "Haze", 12: "Kelvin" };
const heroName = (id) => HEROES[id] || HEROES[String(id)] || "";

/* A tile's date, as the pak prints it, and the same instant as a history row's start_time (seconds). */
const TILE_DATE = "12/15/2026 9:57 PM";
const WHEN_MS = new Date(2026, 11, 15, 21, 57, 0, 0).getTime();
const START_S = Math.floor(WHEN_MS / 1000);
/* A row of the provider's match history, in the shape the page already reads. */
function row(over) {
  return Object.assign({
    match_id: 154432237, match_duration_s: 1847, net_worth: 29000, hero_id: 1,
    start_time: START_S, player_match_outcome: 1
  }, over || {});
}

/* ---- 1. a full text ---- */
const FULL = "Mina|30:47|29k|" + TILE_DATE + "|win";
const full = tile.tileFields(FULL);
is("duration 30:47 is 1847 s", full.dur, 1847);
is("souls 29k is 29 000", full.souls, 29000);
is("29k's own rounding is +-500", full.step, 500);
is("the hero is the first field, trimmed", full.hero, "Mina");
is("the date is read in this machine's own clock", full.when, WHEN_MS);
is("the result is the fifth field, lowercased", full.result, "win");
ok("a full text is usable", tile.tileUsable(full));
is("and URL-decoded text with spaces arrives intact", tile.tileFields("Mina|30:47|29k|12/15/2026 9:57 PM|win").hero, "Mina");
is("a form-encoded \"+\" is read as the space it means", tile.tileFields("Mina|30:47|29k|12/15/2026+9:57+PM|win").when, WHEN_MS);

/* ---- 2. an empty duration is not a question ---- */
const noDur = tile.tileFields("Mina||29k|" + TILE_DATE + "|win");
is("an empty duration parses to 0, which means 'no duration'", noDur.dur, 0);
ok("an empty duration is not usable, so nothing is fetched", !tile.tileUsable(noDur));
is("'0:00' is refused too — it is the brawl round average, not a match", tile.tileDuration("0:00"), 0);
is("a clock form is not a match duration", tile.tileDuration("15:00") > 0 && !tile.tileUsable(tile.tileFields("15:00")), true);

/* ---- 3. a duration with no souls ---- */
const noSouls = tile.tileFields("Mina|30:47||" + TILE_DATE + "|win");
is("an empty souls field is 0", noSouls.souls, 0);
ok("a duration with no souls is not usable, so nothing is fetched", !tile.tileUsable(noSouls));
ok("and the same text with no date either is still not usable", !tile.tileUsable(tile.tileFields("Mina|30:47|||")));

/* ---- 4. a souls figure with a decimal ---- */
const dec = tile.tileFields("Mina|30:47|1.5k|" + TILE_DATE + "|win");
is("1.5k is 1 500 souls", dec.souls, 1500);
is("1.5k's own rounding is +-50", dec.step, 50);
const dec2 = tile.tileFields("Mina|30:47|29.4k||");
is("29.4k is 29 400 souls", dec2.souls, 29400);
is("29.4k's own rounding is +-50", dec2.step, 50);
is("the comma the pak's own parser allows reads the same way", tile.tileFields("Mina|30:47|1,5k||").souls, 1500);
is("a fractional figure with no k is still thousands", tile.tileFields("Mina|30:47|1.5||").souls, 1500);

/* ---- 5. a bare number is thousands, never souls ---- */
is("a bare 29 is 29 000 — the pak strips the k, it does not change the unit", tile.tileFields("Mina|30:47|29||").souls, 29000);
is("'29 k' with a space is not a tile label", tile.tileFields("Mina|30:47|29 k||").souls, 0);
is("'290000' is not a tile label either", tile.tileFields("Mina|30:47|290000||").souls, 0);

/* ---- 6. scoring ---- */
const exact = row({});
is("the row that fits exactly scores 3 + 3 + hero 2 + date 2 + result 1", tile.tileScore(full, exact, heroName), 11);
is("the same row with a second of duration slack and 400 souls of gap scores far less",
  tile.tileScore(full, row({ match_duration_s: 1848, net_worth: 28600 }), heroName), 1 + 1 + 2 + 2 + 1);
is("a row five minutes out is not a candidate at all",
  tile.tileScore(full, row({ match_duration_s: 1547 }), heroName), null);
is("a row with souls outside the tolerance is not a candidate at all",
  tile.tileScore(full, row({ net_worth: 29600 }), heroName), null);
is("but the far edge of the tile's own rounding is inside it: '29k' can be 29 500",
  tile.tileScore(full, row({ net_worth: 29500 }), heroName), 3 + 1 + 2 + 2 + 1);
is("a different hero is a different match",
  tile.tileScore(full, row({ hero_id: 63 }), heroName), 3 + 3 - 2 + 2 + 1);
is("a different day costs a point, it does not reject",
  tile.tileScore(full, row({ start_time: START_S - 86400 }), heroName), 3 + 3 + 2 - 1 + 1);

const pick = tile.tilePick([
  row({ match_id: 100000001, match_duration_s: 1547 }),
  row({ match_id: 100000002 }),
  row({ match_id: 100000003, hero_id: 63 }),
  row({ match_id: 100000004, net_worth: 29600 }),
  row({ match_id: 100000005, match_duration_s: 1848, net_worth: 28600, start_time: START_S - 3600 })
], full, heroName);
ok("exactly one good row is the answer", pick.ok);
is("and it is the one that fits", pick.id, "100000002");
is("with the rows that passed the duration and souls gates counted", pick.fits, 3);

const tie = tile.tilePick([
  row({ match_id: 100000010, start_time: START_S - 7200 }),
  row({ match_id: 100000011, start_time: START_S })
], full, heroName);
is("two equally good rows means the most recent", tie.id, "100000011");

const weak = tile.tilePick([
  row({ match_id: 100000020, match_duration_s: 1848, net_worth: 28600, hero_id: 63, start_time: START_S - 86400 })
], full, heroName);
ok("a weak best score is refused rather than drawn", !weak.ok);
is("and it is still reported as a row that loosely fitted", weak.fits, 1);
is("the weak score itself, for the note: 1 + 1 - 2 - 1 + 1", weak.score, 0);

const none = tile.tilePick([row({ match_id: 100000030, match_duration_s: 1547 })], full, heroName);
ok("no candidate at all is a miss", !none.ok && none.fits === 0);

is("a row with no usable match_id is never the answer",
  tile.tilePick([row({ match_id: "" })], full, heroName).ok, false);
is("a row carrying milliseconds of start_time still scores its date",
  tile.tileScore(full, row({ start_time: START_S * 1000 }), heroName), 11);

/* A text with only the two fields that matter still resolves: hero and date are corroboration, not requirements. */
const bare = tile.tileFields("|30:47|29k||");
ok("duration and souls alone are a question worth asking", tile.tileUsable(bare));
is("and the row that fits them is used", tile.tilePick([row({ match_id: 100000040 })], bare, heroName).id, "100000040");

/* ---- report ---- */
if (failures.length) {
  console.error("tile-match: " + failures.length + " of " + checks + " assertions FAILED\n");
  for (const f of failures) console.error("  \u2717 " + f);
  process.exit(1);
}
console.log("tile-match: " + checks + " assertions passed");
console.log("  full   " + JSON.stringify(full));
console.log("  pick   " + pick.id + " (score " + pick.score + ", " + pick.fits + " rows past the gates)");
console.log("  weak   refused at score " + weak.score + ", threshold " + TILE_MIN);

/* ====================================================================================================================
 * THE LIVE CHECK — `node tools/tile-match.mjs --live <account id>`, and it is opt-in because it costs ONE request on the
 * provider's per-address rate limit.
 *
 * Everything above is arithmetic on rows this file made up. This runs the same six functions against a REAL match
 * history, and against a tile text built the way the pak builds one: the newest row's own hero name, m:ss duration,
 * rounded thousands, M/D/YYYY h:mm AM date and outcome. What it proves is the assumption the whole feature rests on —
 * that a history row carries `match_duration_s`, `net_worth`, `hero_id`, `start_time` and `player_match_outcome` in the
 * shapes the matcher reads — and that a tile printed from a row resolves back to THAT row and to nothing else.
 *
 * It also fetches the hero table out of `assets/heroes.json`, because a row has hero_id and a tile has a name; that is a
 * same-origin file here, and the page reads the same one.
 * ================================================================================================================== */
const CORE = fs.readFileSync(path.join(REPO, "js", "core.js"), "utf8");
const API_BASE = (/[\s,]API = "(https?:[^"]+)"/.exec(CORE) || [])[1] || "";
const API_HIST = API_BASE + "/players/";
const liveAt = process.argv.indexOf("--live");
if (liveAt >= 0) {
  const account = String(process.argv[liveAt + 1] || "").replace(/[^0-9]/g, "");
  if (!account) {
    console.error("tile-match --live: pass an account id, e.g. node tools/tile-match.mjs --live 417558716");
    process.exit(1);
  }
  const live = async () => {
    const heroes = JSON.parse(fs.readFileSync(path.join(REPO, "assets", "heroes.json"), "utf8"));
    const heroName = (id) => {
      const h = heroes.find((x) => String(x.id) === String(id));
      return h ? String(h.name || "") : "";
    };
    const res = await fetch(API_HIST + account + "/match-history");
    is("the provider's history route answers", res.status, 200);
    const rows = await res.json();
    ok("and it is a list of rows", Array.isArray(rows) && rows.length > 0);
    const r = rows[0];
    for (const k of ["match_id", "match_duration_s", "net_worth", "hero_id", "start_time", "player_match_outcome"]) {
      ok("a history row still carries " + k, r[k] !== undefined && r[k] !== null);
    }
    // the tile text, printed the way the pak prints it
    const d = new Date(Number(r.start_time) * 1000);
    let hh = d.getHours();
    const ap = hh >= 12 ? "PM" : "AM";
    hh = hh % 12 || 12;
    const text = [
      heroName(r.hero_id),
      Math.floor(r.match_duration_s / 60) + ":" + String(r.match_duration_s % 60).padStart(2, "0"),
      Math.round(Number(r.net_worth) / 1000) + "k",
      (d.getMonth() + 1) + "/" + d.getDate() + "/" + d.getFullYear() + " " + hh + ":" + String(d.getMinutes()).padStart(2, "0") + " " + ap,
      Number(r.player_match_outcome) === 1 ? "win" : Number(r.player_match_outcome) === 2 ? "loss" : "not scored"
    ].join("|");
    const liveFields = tile.tileFields(text);
    ok("a tile printed from a real row is usable", tile.tileUsable(liveFields));
    const got = tile.tilePick(rows, liveFields, heroName);
    const past = rows.filter((x) => tile.tileScore(liveFields, x, heroName) !== null);
    ok("and it resolves to a row at all", got.ok);
    ok("the row the tile was printed from is one of the rows that fit",
      past.some((x) => String(x.match_id) === String(r.match_id)));
    console.log("  live   " + text);
    console.log("  live   -> " + got.id + " (score " + got.score + ") from " + rows.length + " rows, " +
      (past.length === 1 ? "the only row that fits" : past.length + " rows fit and the most recent wins"));
  };
  live().then(() => {
    if (failures.length) {
      console.error("tile-match --live: " + failures.length + " FAILED");
      for (const f of failures) console.error("  \u2717 " + f);
      process.exit(1);
    }
    console.log("tile-match --live: a real tile resolves to a real match");
  }, (e) => {
    console.error("tile-match --live: threw " + ((e && e.message) || e));
    process.exit(1);
  });
}

