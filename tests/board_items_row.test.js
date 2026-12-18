"use strict";
/*
 * board_items_row.test.js — the build strip and the dmg/heal/taken block, on the scoreboard row's SECOND line.
 *
 * THE COMPLAINT, in the owner's words: "the dmg heal taken can be a small 3 column section maybe with a logo of the game
 * thing", plus the build icons in the rows rather than only in the Player tab. The rows layout hid both on purpose
 * (replay.css: `.bteam .rows .pc{grid-template-rows:auto auto}` and `.kit,.mode{display:none}`) because the two labelled
 * rows were a third and fourth line and six players a team cannot hold four lines — so the whole risk of this change is
 * that it adds height back.
 *
 * WHAT THIS FILE ASSERTS:
 *   1. in the items view the row carries `.it`, and the strip AND the three-column block are children of `.line2` —
 *      the one line the row already had (no third row, nothing outside it);
 *   2. the three columns are three `.tk` spans, each with an inline `<svg class="ic">` from the page's own `ICONS` map
 *      and a `<b>` figure, in the order dealt / healed / taken;
 *   3. the figures are compact (`12k`, not `12 345`) and read `—` where the record has none;
 *   4. TRUNCATION: the strip keeps the newest KIT_ROW_MAX purchases and drops the oldest first;
 *   5. the other two row modes and the Player tab are untouched: `.nums` is still the words `sampleBits` returns, and
 *      `kitHtml` still draws the two labelled rows the dossier uses;
 *   6. the stylesheet still states the two-line contract, the strip's own sizing inside `.it`, and no `wrap`.
 *
 * HOW the code under test is obtained: verbatim slices of `js/page.js` (the real `cardHtml`, `kitStrip`, `trioHtml`,
 * `kil`, `kitHtml`) with the *readers* stubbed — `sampleAt`, `kdaAt`, `worthAt`, `levelAt`, `cardTitle`, `marksOf`,
 * `modeHtml`. RISK: layout is not computed here. A row that overflows in a real engine would pass this file; what it
 * pins is the STRUCTURE that makes the overflow impossible (one flex line, a fixed height, a shrinkable strip and
 * non-shrinkable columns) and the stylesheet lines that state it.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/board_items_row.test.js
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const SOURCE = fs.readFileSync(path.join(REPO_ROOT, "js", "page.js"), "utf8");
const CSS = fs.readFileSync(path.join(REPO_ROOT, "replay.css"), "utf8");

function slice(from, to, what) {
  const a = SOURCE.indexOf(from);
  const b = SOURCE.indexOf(to, a + 1);
  assert.ok(a > 0, `${what} left js/page.js — re-read this test`);
  assert.ok(b > a, `${what}'s end anchor left js/page.js — re-read this test`);
  return SOURCE.slice(a, b);
}

const ICONS = slice("  var ICONS = {", "  /* ---------------- geometry ----------------", "the inline glyph set");
const KIT = slice("  function iconFailed(url){", "  /* The row is drawn even when it is empty", "the item rows");
const KIND = slice("  function kitKind(it){", "  /* The card's own sentence about where its numbers come from.",
  "the build/ability split");
const FILL = slice("  function kitStrip(p, t){", "  /* THREE NUMBERS, THREE GLYPHS", "the strip");
const TRIO = slice("  var TRIO = [", "  /* Rebuilding fourteen item images", "the three columns");
const CARD = slice("  function cardHtml(p){", "  function renderResult(host){", "the board card");
/* THE `you` CHIP: cardHtml calls youBadge(p.account) now, so the slice needs the real one — a stub would pass a
   test of nothing. The identity it compares against is the page's own (`?you=`, then storage), stubbed empty
   here, which is the state most readers are in. */
const BADGE = slice("  function youBadge(account){", "  function steamChip(account, cls){", "the you chip");
const BITS = slice("  function sampleBits(s, p){", "  function levelAt(p, t){", "the second line's words");

const STUBS = `
  var BVIEW = "items", clockT = 0, DURATION = 1000, players = [];
  var LOCAL = { ok: false }, ART_LOCAL = true, API = "https://x/v1", CACHE_PREFIX = "2dps:";
  var YOU_ID = "";
  var ITEM_ICON = {}, ITEM_NAME = {}, ITEM_BY_ID = {}, ITEM_ID_OF = {}, ITEM_BY_STEM = {};
  var ICON_TABLE = null, iconsAsked = null;
  function esc(s){ return String(s === undefined || s === null ? "" : s)
    .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
  // the real one puts a space between thousands, which is what the words on the other two modes read like
  function thousands(n){
    var v = String(Math.round(Math.abs(Number(n) || 0))), out = "", c = 0;
    for (var i = v.length - 1; i >= 0; i--){ out = v.charAt(i) + out; if (++c % 3 === 0 && i > 0) out = " " + out; }
    return (Number(n) < 0 ? "\u2212" : "") + out;
  }
  var Image = function(){ this.src = ""; };
  function fmt(t){ return "00:00"; }
  function kdaText(k){ return k.k + " / " + k.d + " / " + (k.a === null ? "\u2014" : k.a); }
  function imgSrc(u){ return String(u || ""); }
  function itemLocal(){ return LOCAL_PATH; }
  function sampleAt(){ return SAMPLE; }
  function kdaAt(){ return { k: 3, d: 1, a: 4 }; }
  function worthAt(){ return 12345; }
  function levelAt(){ return 7; }
  function nameOf(p){ return p.name; }
  function ringColour(){ return ""; }
  function cardTitle(){ return "the card"; }
  function marksOf(){ return MARKS; }
  function modeHint(){ return ""; }
  function modeHtml(){ return ""; }
  function finalOnly(p){ return !!p.final; }
  function ensureItems(){} function ensureAccolades(){}
  function panesDirty(){} function paintEvents(){} function renderActiveView(){} function renderDossier(){}
  function buildSig(){ return ""; }
`;

function harness(opts) {
  const o = opts || {};
  const factory = new Function(
    "SAMPLE", "MARKS", "LOCAL_PATH",
    STUBS + ICONS + "\n" + KIND + "\n" + KIT + "\n" + BITS + "\n" + FILL + "\n" + TRIO + "\n" + BADGE + "\n" + CARD +
    "\nreturn { cardHtml: cardHtml, kitStrip: kitStrip, kitFill: kitFill, kitHtml: kitHtml, trioHtml: trioHtml," +
    " kil: kil, trioNums: trioNums, ICONS: ICONS, TRIO: TRIO, KIT_ROW_MAX: KIT_ROW_MAX," +
    " setView: function(v){ BVIEW = v; }, setClock: function(t){ clockT = t; }," +
    " setItems: function(t){ ITEM_BY_ID = t; } };"
  );
  const api = factory(o.sample || null, o.marks === undefined ? "" : o.marks,
    o.localPath === undefined ? "assets/item_icons/1.webp" : o.localPath);
  api.setItems(o.byId || {});
  return api;
}

/* twelve purchases of one player, in the order the record gives them: oldest first */
const MANY = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => ({ item_id: 100 + n, game_time_s: n * 60, sold_time_s: 0 }));
const byIdOf = (list) => {
  const o = {};
  list.forEach((it) => { o[it.item_id] = { name: "Item " + it.item_id, icon: "", type: "upgrade", tint: "#CE90FF" }; });
  return o;
};

const A_SAMPLE = {
  time_stamp_s: 600, player_damage: 12345, player_healing: 9012, player_damage_taken: 33000,
  kills: 3, deaths: 1, assists: 4, level: 7, net_worth: 12345
};

test("the items view draws the strip and the three columns inside the row's ONE second line", () => {
  const h = harness({ sample: A_SAMPLE, byId: byIdOf(MANY), marks: '<span class="mk">MVP 2</span>' });
  h.setClock(900);
  const html = h.cardHtml({ i: 0, name: "Someone", team: 1, slot: 0, items: MANY });
  assert.match(html, /^<button class="pc it"/, "the row carries .it, which is what the stylesheet keys on");
  const line2 = /<span class="line2">([\s\S]*?)<\/span><\/button>/.exec(html);
  assert.ok(line2, "there is a second line");
  assert.match(line2[1], /<span class="kit">/, "the build strip is INSIDE it, not in a third row");
  assert.match(line2[1], /<span class="nums d3"/, "and so is the three-column block");
  assert.match(line2[1], /<span class="mk">MVP 2<\/span>/, "the award chips keep their place on the same line");
  // nothing else may claim a grid row: the card has exactly the children the two-line grid expects
  const outside = html.replace(/<span class="line2">[\s\S]*?<\/span><\/button>/, "");
  assert.ok(!/class="kit"/.test(outside), "no kit element outside the line — that is what made a third row");
});

test("three columns, three of the page's own glyphs, in the order dealt / healed / taken", () => {
  const h = harness({ sample: A_SAMPLE, byId: byIdOf(MANY) });
  h.setClock(900);
  const html = h.cardHtml({ i: 0, name: "Someone", team: 1, slot: 0, items: MANY });
  // split on the cell opener: the cells nest their own spans, so a lazy regex over the block stops early
  const cells = html.split('<span class="tk"').slice(1);
  assert.equal(cells.length, 3, "exactly three columns");
  assert.equal((html.match(/<svg class="ic"/g) || []).length, 3, "each carries an inline glyph, not an image");
  assert.match(cells[0], /^ title="hero damage dealt/, "dealt first");
  assert.match(cells[1], /^ title="healing done/, "healed second");
  assert.match(cells[2], /^ title="damage taken/, "taken third");
  for (const cell of cells) assert.ok(!/<img/.test(cell), "a glyph is inline svg, never a fetched image");
  // and the glyphs are the page's own: the weapon square, the vitality diamond, the target
  assert.equal(h.TRIO[0].glyph, "weapon");
  assert.equal(h.TRIO[1].glyph, "vitality");
  assert.equal(h.TRIO[2].glyph, "kill");
  for (const g of ["weapon", "vitality", "kill"]) assert.ok(h.ICONS[g], `${g} is one of the inline ICONS`);
  assert.match(cells[0], /<b>12k<\/b>/, "12 345 reads 12k at 8px");
  assert.match(cells[1], /<b>9k<\/b>/);
  assert.match(cells[2], /<b>33k<\/b>/);
});

test("a figure the record does not carry is a dash, not a zero", () => {
  const h = harness({ sample: { time_stamp_s: 600, player_damage: 500 }, byId: byIdOf(MANY) });
  assert.equal(h.kil(null), "\u2014");
  assert.equal(h.kil(0), "0", "a real zero stays a zero");
  assert.equal(h.kil(999), "999");
  assert.equal(h.kil(1000), "1k");
  assert.equal(h.kil(12345), "12k");
  assert.equal(h.kil(123456), "123k");
  const html = h.trioHtml({ time_stamp_s: 600, player_damage: 500 }, null);
  assert.equal((html.match(/<b>\u2014<\/b>/g) || []).length, 2, "healing and taken are dashes");
});

test("the strip keeps the newest purchases and drops the oldest first", () => {
  const h = harness({ sample: A_SAMPLE, byId: byIdOf(MANY) });
  h.setClock(10000);
  const strip = h.kitStrip({ items: MANY }, 10000);
  const icons = (strip.match(/class="it/g) || []).length;
  assert.equal(icons, h.KIT_ROW_MAX, `twelve purchases, ${h.KIT_ROW_MAX} slots`);
  const titles = Array.from(strip.matchAll(/title="Item (\d+) \u00b7/g), (m) => Number(m[1]));
  assert.ok(titles.length === h.KIT_ROW_MAX, "every slot names its item");
  assert.equal(titles[titles.length - 1], 112, "the last purchase is drawn");
  assert.ok(!titles.includes(101), "the first is the one that left");
  // a sold item is still dimmed, exactly as the Player tab dims it
  const sold = h.kitStrip({ items: [{ item_id: 201, game_time_s: 60, sold_time_s: 120 }] }, 200);
  assert.match(sold, /class="it sold"/);
});

test("the other two modes and the Player tab are exactly as they were", () => {
  const h = harness({ sample: A_SAMPLE, byId: byIdOf(MANY), marks: "" });
  for (const view of ["farm", "dmg"]) {
    h.setView(view);
    h.setClock(900);
    const html = h.cardHtml({ i: 0, name: "Someone", team: 1, slot: 0, items: MANY });
    assert.match(html, /^<button class="pc"/, `${view}: no .it class`);
    assert.match(html, /<span class="nums">12 345 dmg \u00b7 9 012 heal \u00b7 33 000 taken<\/span>/,
      `${view}: .nums is still the words sampleBits returns`);
    assert.match(html, /<span class="kit"><\/span>/, `${view}: no strip on the row`);
  }
  // the dossier's two labelled rows are still what kitHtml draws
  h.setView("items");
  const rows = h.kitHtml({ items: MANY }, 10000);
  assert.match(rows, /class="krow b"><b>build<\/b>/);
  assert.match(rows, /class="krow ab"><b>abilities<\/b>/);
  assert.match(h.kitFill({ items: MANY }, 10000), /^<img class="it"/, "and the board's rows get the strip");
});

test("the stylesheet still states the two-line contract, and nothing may wrap", () => {
  /* THREE TRACKS, TWO OF THEM THE NAME BLOCK. The row still draws two LINES of information — but the name block is
     itself two lines (hero name, account), so it owns two tracks and the strip sits on the third: that is what stopped
     the item chips painting over the account name ("the images of the items do cut out the names"). The gap between the
     two lines is the 2px row gap; the contract this test exists for (nothing wraps, nothing pushes the next player
     down) is unchanged. */
  /* three tracks became two when the block axis turned out not to be mirrored: a `span 2` over two `auto` tracks was
     shared out differently in the two halves, so the name block and the figures ended up stacked in opposite orders.
     Row 1 is now the name block (auto = its own 30px), row 2 is the strip's line, and nothing spans but the portrait.
     The pin moves with the row; what it still pins is the same thing it always pinned — a row is exactly two lines and
     nothing on them wraps. */
  assert.match(CSS, /\.bteam \.rows \.pc\{grid-template-rows:auto auto;overflow:hidden;row-gap:2px;padding-block:2px\}/,
    "the name block owns two tracks and the strip the third");
  assert.match(CSS, /\.bteam \.rows \.pc \.kit,\.bteam \.rows \.pc \.mode\{display:none\}/,
    "the labelled rows stay hidden in every OTHER mode");
  const items = CSS.slice(CSS.indexOf(".bteam .rows .pc.it .line2"), CSS.indexOf(".bteam .rows .pc.it .marks"));
  assert.ok(items.length > 200, "the items-view rules are there");
  /* THE STRIP IS A FIXED 130px WINDOW AT THE SEAM, packed newest-first, not a flex row that grows: the owner's
     "the images on the right and left section dont line up" was two halves whose strips grew by different amounts. */
  assert.match(items, /display:flex;flex:0 1 var\(--strip\);flex-direction:row-reverse/,
    "the strip is a ROW inside the line, filling its own window");
  assert.match(items, /justify-content:flex-end/, "packed against the seam, so the overflow clips the oldest");
  assert.match(items, /flex:0 0 auto/, "the three columns never shrink");
  assert.ok(!/flex-wrap:wrap/.test(items), "nothing on this line wraps");
  /* 22px since the art went to 20px chips: a line shorter than its chips clips them ("it still cuts off the images"). */
  assert.match(items, /height:22px/, "the line's height is fixed, so a build cannot push the next player down");
  assert.match(items, /mask-size:contain/, "a provider mask is sized, not tiled");
});
