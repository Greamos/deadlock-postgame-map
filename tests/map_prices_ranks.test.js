"use strict";
/*
 * map_prices_ranks.test.js — a camp's price, a badge's name, the ladder counted locally, and one honest percentile.
 *
 * THREE OF THE FOUR COMPLAINTS THIS PINS, in the owner's terms:
 *   · "what a camp is worth" — nothing on the map priced the 51 camp slots /v1/assets/map publishes. Now the dots carry
 *     a price from a vendored slice of /v1/assets/npc-units, on hover and as a one-line key, and the DEFAULT map gains
 *     no text at all (the camps layer is off unless asked for).
 *   · "stop printing 33" — badge 33 read as a number in four places. It reads "Acolyte III" now, with the number kept
 *     in the title, and the tier table comes from a vendored /v1/assets/ranks so the provider is never asked for
 *     twelve names. The ladder underneath is counted from the match-history rows the Season tab already fetches.
 *   · "one honest percentile" — the account-scoped analytics call computes its percentiles over the player's own
 *     matches, so on its own it says "you are better than yourself". Two cached calls against the population's median
 *     are what the line under the stat is allowed to say.
 *
 * HOW the code under test is obtained: verbatim slices of `js/page.js` over a stub document, plus the vendored JSON
 * files themselves. RISK: no layout and no network. A sentence that renders in the wrong place passes; a wrong number
 * cannot (the assertions are on the sentence), and a request the page is not supposed to make cannot either — every
 * fetch here is a recorder that fails the test if it is called when it should not be.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/map_prices_ranks.test.js
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const SOURCE = fs.readFileSync(path.join(REPO_ROOT, "js", "page.js"), "utf8");
const NPCS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "assets", "npc_units.json"), "utf8"));
const RANKS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "assets", "ranks.json"), "utf8"));

function slice(from, to, what) {
  const a = SOURCE.indexOf(from);
  const b = SOURCE.indexOf(to, a + 1);
  assert.ok(a > 0, `${what} left js/page.js — re-read this test`);
  assert.ok(b > a, `${what}'s end anchor left js/page.js — re-read this test`);
  return SOURCE.slice(a, b);
}

const CAMPS = slice("  var NPC_UNITS = null, npcAsked = null;", "  /* The item table, on first use.", "the camp prices");
const CAMP_PAINT = slice("  function drawCamps(camps){", "  /* WHICH MATCH THIS DOCUMENT IS", "the camp dots");
const RANKF = slice("  var SUBRANK = {", "  /* a small line in the page's own ink", "the rank labels");
const LADDER = slice("  function ladderTiers(){", "  /* ---------------- the match list", "the ladder");
const MEDIAN = slice("  var MEDIAN = { mine: null", "  /* ---------------- the ladder", "the percentile line");

for (const [name, text] of [["campPrice", CAMPS], ["campWords", CAMPS], ["drawCamps", CAMP_PAINT], ["rankLabel", RANKF],
  ["rankRange", RANKF], ["badgeTitle", RANKF], ["ladderTiers", LADDER], ["careerPaintLadder", LADDER],
  ["ensureMedians", MEDIAN], ["medianPaint", MEDIAN]])
  assert.match(text, new RegExp("function " + name + "\\("), `${name} left its slice`);

/* ---------------- a stub document: hosts, one class hook, and a recorder for every fetch ---------------- */
function host() {
  return {
    innerHTML: "", textContent: "", title: "", kids: [], classList: {
      has: new Set(),
      contains(c) { return this.has.has(c); },
      add(c) { this.has.add(c); },
      remove(c) { this.has.delete(c); },
      toggle(c, on) { if (on === undefined ? !this.has.has(c) : on) this.has.add(c); else this.has.delete(c); }
    },
    appendChild(n) { this.kids.push(n); return n; }
  };
}

function harness(opts) {
  const o = opts || {};
  const hosts = { gCamps: host(), sxLadder: host(), sxLadderCap: host(), sxMedian: host(), legendCamps: host() };
  const layers = { camps: !!o.campsOn };
  const doc = {
    getElementById: (id) => hosts[id] || null,
    querySelector: (sel) => (sel === '.sw[data-layer="camps"]'
      ? { classList: { contains: (c) => c === "on" && layers.camps } } : null),
    createElementNS: (ns, tag) => ({ tag: tag, kids: [], textContent: "", attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; }, appendChild(n) { this.kids.push(n); return n; } })
  };
  const fetched = [];
  const pre = `
    var NPC_UNITS = null, npcAsked = null;
    var CAMP_TIER = { weak: "weak", medium: "medium", strong: "strong" };
    var VENDORED = { npc: "assets/npc_units.json?v=1" };
    var gCamps = document.getElementById("gCamps");
    var ASSET = { neutral_camps: CAMPS_ARG };
    var RANK_NAME = {};
    var CAREER = { rank: RANKED_DOC, hist: HIST_ROWS };
    var CACHE_PREFIX = "ps2d:", SOURCE = { api: 0 };
    var API = "https://api.deadlock-api.com/v1";
    function esc(s){ return String(s === undefined || s === null ? "" : s)
      .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
    function thousands(n){ var v = String(Math.round(Math.abs(Number(n) || 0))), out = "", c = 0;
      for (var i = v.length - 1; i >= 0; i--){ out = v.charAt(i) + out; if (++c % 3 === 0 && i > 0) out = " " + out; }
      return (Number(n) < 0 ? "\\u2212" : "") + out; }
    function fetchIn(url){ ASKED.push(url); return Promise.resolve({ ok: true, json: function(){ return NPC_UNITS_DOC; } }); }
    function cacheGet(k){ return CACHE[k] || null; }
    function cachePut(k, v){ CACHE[k] = v; }
    function svgEl(tag, attrs){
      var n = document.createElementNS("http://www.w3.org/2000/svg", tag);
      for (var k in attrs) n.setAttribute(k, attrs[k]);
      return n;
    }
    function sxRankRows(){ return HIST_ROWS.filter(function(r){ return Number(r.ranked_display_badge) > 0; })
      .sort(function(a, b){ return a.start_time - b.start_time; }); }
    function heroNameOf(id){ return "hero " + id; }
    function careerJSON(url){ ASKED.push(url);
      if (!ALL) return Promise.reject(new Error("refused"));
      return Promise.resolve(url.indexOf("account_ids") >= 0 ? MINE : ALL); }
    function providerKey(){ return null; }
    function ensureRanks(){} function renderActiveView(){} function paintAll(){}
  `;
  const post = `
    NPC_UNITS = NPC_UNITS_DOC;
    RANK_DOC.tiers.forEach(function(t){ RANK_NAME[String(t.tier)] = t.name; });
    return { campPrice: campPrice, campWords: campWords, drawCamps: drawCamps, paintCampKey: paintCampKey,
      rankLabel: rankLabel, rankRange: rankRange, badgeTitle: badgeTitle,
      ladderTiers: ladderTiers, careerPaintLadder: careerPaintLadder,
      ensureMedians: ensureMedians, medianPaint: medianPaint, medianUrl: medianUrl, medianFmt: medianFmt,
      fetched: function(){ return ASKED.slice(); } };
  `;
  const body = (pre + "\n" + CAMPS + "\n" + CAMP_PAINT + "\n" + RANKF + "\n" + LADDER + "\n" + MEDIAN + "\n" + post)
    .replace(/CAMPS_ARG/g, JSON.stringify(o.camps || []))
    .replace(/ASKED/g, "ASKED_ARR");
  const askedArr = [];
  const factory = new Function(
    "document", "NPC_UNITS_DOC", "RANK_DOC", "HIST_ROWS", "MINE", "ALL", "CACHE", "RANKED_DOC", "ASKED_ARR", body
  );
  const api = factory(doc, NPCS, RANKS, o.hist || [], o.mine === undefined ? null : o.mine,
    o.all === undefined ? null : o.all, o.cache || {}, o.rank || null, askedArr);
  api.hosts = hosts;
  api.layers = layers;
  return api;
}

/* the archive's own index for one rank document, measured live on 417558716 on 2026-12-17 */
const MEASURED_RANK = {
  badge: 33, rank: 3, subrank: 3,
  last_match: {
    match_id: 155762424, start_time: 1797483253,
    player_rank_initial_display_rank: 33, player_rank_initial_flat_progress: 15000,
    player_rank_final_flat_progress: 15350, player_rank_desired_progress_change: 350,
    player_rank_initial_calibration_games: 0, player_rank_initial_demotion_protection_games: 1,
    player_rank_consumed_demotion_protection: false, player_rank_initial_win_streak: 1, rank_interval: 2
  }
};

const CAMPS_51 = [{ kind: "strong", left_relative: 0.1, top_relative: 0.1 },
  { kind: "medium", left_relative: 0.2, top_relative: 0.2 },
  { kind: "weak", left_relative: 0.3, top_relative: 0.3 },
  { kind: "vault", left_relative: 0.4, top_relative: 0.4 }];

test("the vendored camp table is the route's own subset, and a vault is not priced", () => {
  assert.equal(NPCS.v, 1);
  assert.equal(NPCS.units.length, 48, "48 of the route's 97 units carry gold_reward");
  assert.equal(NPCS.tiers.weak.gold_reward, 43);
  assert.equal(NPCS.tiers.medium.gold_reward, 85);
  assert.equal(NPCS.tiers.strong.gold_reward, 189);
  assert.equal(NPCS.tiers.weak.name, "Gutter Ghoul I");
  assert.ok(!NPCS.tiers.vault, "no vault tier is invented");
  const h = harness({ camps: CAMPS_51 });
  assert.equal(h.campPrice("strong").gold_reward, 189);
  assert.equal(h.campPrice("vault"), null, "a vault camp has no published price");
  assert.equal(h.campPrice("nonsense"), null);
  assert.equal(h.campWords("medium"), "Gutter Ghoul II camp \u00b7 85 gold \u00b7 354 HP");
  assert.equal(h.campWords("vault"), "");
});

test("every camp dot carries its price as a title, and the map gains no visible text", () => {
  const h = harness({ camps: CAMPS_51 });
  h.drawCamps(CAMPS_51);
  const dots = h.hosts.gCamps.kids;
  assert.equal(dots.length, 4, "one dot per camp");
  for (const d of dots) assert.equal(d.tag, "circle", "still circles, not labels");
  const titles = dots.map((d) => (d.kids[0] || {}).textContent || "");
  assert.equal(titles[0], "Gutter Ghoul III camp \u00b7 189 gold \u00b7 1 246 HP");
  assert.equal(titles[1], "Gutter Ghoul II camp \u00b7 85 gold \u00b7 354 HP");
  assert.equal(titles[2], "Gutter Ghoul I camp \u00b7 43 gold \u00b7 142 HP");
  assert.equal(titles[3], "", "the vault keeps no title at all rather than a wrong price");
  assert.ok(dots[3].kids.length === 0, "and no empty <title> either");
});

test("banner: the key appears only with the camps layer on, and says the three tiers", () => {
  const off = harness({ camps: CAMPS_51, campsOn: false });
  off.paintCampKey();
  assert.equal(off.hosts.legendCamps.textContent, "", "no key with the layer off");
  assert.ok(off.hosts.legendCamps.classList.contains("off"));

  const on = harness({ camps: CAMPS_51, campsOn: true });
  on.paintCampKey();
  assert.equal(on.hosts.legendCamps.textContent, "Camps 43 \u00b7 85 \u00b7 189 g");
  assert.ok(!on.hosts.legendCamps.classList.contains("off"));
  assert.match(on.hosts.legendCamps.title, /Gutter Ghoul I camp \u00b7 43 gold \u00b7 142 HP/);
  assert.match(on.hosts.legendCamps.title, /vault camp is not priced/);
});

test("a badge reads as its name; the number lives in the title", () => {
  assert.equal(RANKS.tiers.length, 12);
  const h = harness({});
  assert.equal(h.rankLabel(33), "Acolyte III");
  assert.equal(h.rankLabel(31), "Acolyte I");
  assert.equal(h.rankLabel(8), "Obscurus");
  assert.equal(h.rankLabel(0), "unranked");
  assert.equal(h.rankLabel(115), "Eternus", "Eternus has no honest subrank");
  assert.equal(h.rankLabel(999), "rank 999", "an unknown badge still reads, and says it is a number");
  const t = h.badgeTitle(33, "the rank this account held at that match");
  assert.match(t, /badge is 33/);
  assert.match(t, /tier 3, subrank 3/);
  assert.match(t, /Acolyte III/);
  assert.match(h.badgeTitle(0), /no badge in this record/);
});

test("a bracket reads as a range of names, not two query parameters", () => {
  const h = harness({});
  assert.equal(h.rankRange(31, 36), "Acolyte I\u2013VI", "31..36 is Acolyte I to VI");
  assert.equal(h.rankRange(33, 33), "Acolyte III");
  assert.equal(h.rankRange(0, 0), "everyone");
  assert.equal(h.rankRange(26, 31), "Seeker VI \u2013 Acolyte I", "across a tier boundary, both ends are named");
});

test("the ladder is counted from the rows in hand: the climb, the tally, and the last step", () => {
  const hist = [
    { start_time: 100, ranked_display_badge: 21, ranked_delta: 40, player_match_outcome: 1, match_mode: 4 },
    { start_time: 200, ranked_display_badge: 26, ranked_delta: -20, player_match_outcome: 2, match_mode: 4 },
    { start_time: 300, ranked_display_badge: 31, ranked_delta: 60, player_match_outcome: 1, match_mode: 4 },
    { start_time: 400, ranked_display_badge: 33, ranked_delta: 350, player_match_outcome: 1, match_mode: 4 },
    { start_time: 500, ranked_display_badge: 0, ranked_delta: 0, player_match_outcome: 1, match_mode: 2 }
  ];
  const h = harness({ hist: hist, rank: MEASURED_RANK });
  const tiers = h.ladderTiers();
  assert.equal(tiers.length, 2, "two tiers were played: Seeker (21, 26) and Acolyte (31, 33)");
  assert.deepEqual(tiers.map((t) => t.tier), [3, 2], "newest tier first");
  assert.equal(tiers[0].n, 2, "31 and 33");
  assert.equal(tiers[0].won, 2);
  assert.equal(tiers[0].moved, 410, "+60 and +350");
  assert.equal(tiers[1].n, 2, "21 and 26");
  assert.equal(tiers[1].moved, 20, "+40 and -20");

  h.careerPaintLadder();
  const html = h.hosts.sxLadder.innerHTML;
  assert.match(html, /<b>Acolyte III<\/b> now/);
  assert.match(html, /430 points gained/, "40 - 20 + 60 + 350");
  assert.match(html, /4 ranked/);
  assert.match(html, /from Seeker I/, "the climb's first ranked badge");
  assert.match(html, /last ranked step/);
  assert.match(html, /15 000 \u2192 15 350 \(\+350 of 350 asked\)/, "the measured last_match block");
  assert.match(html, /Acolyte<\/span><span class="ttk">2 \u00b7 2 won \u00b7 \+410/);
  assert.match(html, /Seeker<\/span><span class="ttk">2 \u00b7 1 won \u00b7 \+20/);
  assert.ok(!/progress-bar|width:/.test(html), "no tier bar is invented: the route publishes no ceiling");
  assert.equal(h.fetched().length, 0, "and not one request was made for it");
});

test("one honest percentile: mine against the population, or nothing at all", async () => {
  const mine = { healing: { avg: 11303 }, player_damage: { avg: 42023 }, net_worth: { avg: 38817 },
    accuracy: { avg: 0.578 } };
  const all = { healing: { percentile50: 7904 }, player_damage: { percentile50: 30720 },
    net_worth: { percentile50: 40960 }, accuracy: { percentile50: 0.5195 } };
  const h = harness({ mine: mine, all: all });
  await h.ensureMedians("417558716");
  await new Promise((r) => setTimeout(r, 5));
  const html = h.hosts.sxMedian.innerHTML;
  assert.match(html, /above the median in healing \u00b7 <b>11 303<\/b> vs 7 904/);
  assert.match(html, /above the median in player damage \u00b7 <b>42 023<\/b> vs 30 720/);
  assert.match(html, /below the median in net worth \u00b7 <b>38 817<\/b> vs 40 960/, "and it says below when it is below");
  assert.match(html, /above the median in accuracy \u00b7 <b>58%<\/b> vs 52%/, "accuracy is a fraction, shown as a percentage");
  const urls = h.fetched();
  assert.equal(urls.length, 2, "exactly two requests: the population and this account");
  assert.match(urls[0], /\/analytics\/player-stats\/metrics\?min_matches=0$/);
  assert.match(urls[1], /account_ids=417558716&min_matches=0$/, "the min_matches=0 trap is honoured");
});

test("a refused call shows nothing rather than a guess, and an hour's cache is reused", async () => {
  const refused = harness({ mine: { healing: { avg: 1 } }, all: null });
  await refused.ensureMedians("417558716");
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(refused.hosts.sxMedian.innerHTML, "", "no line at all");

  const cached = { "ps2d:median:all": { healing: { percentile50: 7904 } }, "ps2d:median:9": { healing: { avg: 9000 } } };
  const warm = harness({ cache: cached });
  await warm.ensureMedians("9");
  assert.equal(warm.fetched().length, 0, "both halves were in the cache: no request at all");
  assert.match(warm.hosts.sxMedian.innerHTML, /above the median in healing \u00b7 <b>9 000<\/b> vs 7 904/);
});

test("the art diagnostic counts the homes the icons actually have now", () => {
  const diag = SOURCE.slice(SOURCE.indexOf("function slots(sel){"), SOURCE.indexOf("var SOURCE = { local: 0"));
  assert.match(diag, /\.pc\.it \.line2 \.kit/, "the row's strip");
  assert.match(diag, /\.dkit/, "the dossier's big build");
  assert.ok(!/\.bk /.test(diag), "and nothing still points at the row markup that no longer exists");
  assert.match(diag, /img\.it/, "the page's own coloured files");
  assert.match(diag, /i\.it/, "the provider's masks");
  assert.match(diag, /\.ph/, "the boxes with neither");
});
