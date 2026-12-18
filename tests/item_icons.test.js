"use strict";
/*
 * item_icons.test.js — an item slot draws a picture, and the picture is the one the game ships.
 *
 * THE COMPLAINT, in the owner's words: "items icons they dont render" and "use the items they use ingame, not the old
 * ones without color". What the build row drew was NOT an <img>: it was an `<i>` whose only picture came from a CSS
 * mask pointed at the provider's bucket, coloured by an inline background. A mask has no element to fail on — a 404, a
 * refused image, or a renderer that does not apply it all paint *nothing*, silently, and the page's own error reporter
 * (`document.addEventListener("error", …)` for IMGs) cannot see it. That is the empty box.
 *
 * WHAT CHANGED, and what this file pins:
 *   1. `assets/item_icons.json` (written from the game install, one file per item id, the game's own mask painted in the
 *      slot's colour) is read into ICON_TABLE, and an id in that table is drawn as a real `<img>` — same origin, an
 *      intrinsic size, and an `onerror` the page can actually see;
 *   2. an id that is not in the table keeps the old CSS mask, unchanged, pointed at the provider's url;
 *   3. an id in the table whose file did not arrive is a lettered box, never a blank one;
 *   4. an id nothing knows is a bare placeholder — the one case that is legitimately empty;
 *   5. sold items and ability upgrades go through the same three branches, dimmed by the same class;
 *   6. ITEM_ICON answers to an id as well as to a class_name, because a match names items by number.
 *
 * HOW the code under test is obtained: slices of `js/page.js` evaluated with `new Function`, never a copy — the same
 * way `reveal_ghost.test.js` obtains the reveal.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/item_icons.test.js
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

const ABSORB = slice("  var ICON_TABLE = null, iconsAsked = null;", "  var itemsAsked2 = false;",
  "the item tables and the page's own icons");
const KITS = slice("  function iconFailed(url){", "  /* The row is drawn even when it is empty", "the item rows");
const KIND = slice("  function kitKind(it){", "  /* The card's own sentence about where its numbers come from.",
  "the build/ability split");

const IMGSRC = slice("  function imgSrc(u){", "  /* AN IMAGE THAT STILL FAILS", "the art helper");
const CODE = ABSORB + "\n" + IMGSRC + "\n" + KIND + "\n" + KITS + "\n";

const STUBS = `
  var CACHE_PREFIX = "2dps:", API = "https://api.deadlock-api.com/v1";
  var itemsAsked = null, ITEM_ICON = {}, ITEM_NAME = {}, ITEM_BY_ID = {}, ITEM_ID_OF = {}, ITEM_BY_STEM = {};
  var LOCAL = { ok: false }, ART_LOCAL = true, LOCAL_BASE = "http://127.0.0.1:47615", VIEW = "board", BVIEW = "items", clockT = 0, players = [];
  var DURATION = 0;
  function esc(s){ return String(s === undefined || s === null ? "" : s)
    .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
  function fmt(t){ var m = Math.floor(t/60), s = Math.floor(t % 60);
    return (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s; }
  function panesDirty(){} function paintEvents(){} function renderActiveView(){} function renderDossier(){}
  function buildSig(){ return ""; } function getJSON(){ return Promise.resolve(null); }
  var VENDORED = { icons: "assets/item_icons.json?v=1" };
  function fetchIn(){ return Promise.resolve({ ok: false }); }
`;

function harness(opts) {
  const o = opts || {};
  const factory = new Function(
    "location", "Image", "document", "window", "localStorage",
    STUBS + CODE +
    "\nreturn { absorbItems: absorbItems, kitIcons: kitIcons, ITEM_ICON: function(){ return ITEM_ICON; }," +
    " ITEM_BY_ID: function(){ return ITEM_BY_ID; }, setIcons: function(t){ ICON_TABLE = t; }," +
    " iconFailed: iconFailed, fail: function(u){ ICON_FAILED[u] = true; } };"
  );
  class DeadImage { set src(_v) { /* the probe never settles: what a slow file looks like */ } }
  const api = factory({ search: "" }, DeadImage, { querySelectorAll: () => [] }, {},
    { removeItem() {} });
  if (o.icons) api.setIcons(o.icons);
  return api;
}

/* The item table the provider really serves, three rows of it: an item, an ability and a weapon, all with the mask url
   the page has always used. */
const TABLE = [
  { id: 111, class_name: "upgrade_magic_burst", name: "Mystic Burst", type: "upgrade",
    image_webp: "https://x/images/upgrades/mods_tech/magic_burst.webp",
    image: "https://x/images/upgrades/mods_tech/magic_burst.png" },
  { id: 222, class_name: "ability_wraith_lift", name: "Lift", type: "ability",
    image_webp: "https://x/images/abilities/wraith_lift.webp", image: "https://x/images/abilities/wraith_lift.png" },
  { id: 333, class_name: "upgrade_no_art", name: "No Art", type: "upgrade", image: "", image_webp: "" }
];

const purchase = (id, extra) => Object.assign({ item_id: id, game_time_s: 100, sold_time_s: 0, upgrade_id: 0 }, extra || {});

test("an id in the page's own manifest is a real <img>, same origin, with a title to read", () => {
  const h = harness({ icons: { 111: "assets/item_icons/111.webp" } });
  h.absorbItems(TABLE);
  const html = h.kitIcons({ items: [purchase(111)] }, 1000, "b");
  assert.match(html, /^<img class="it" src="assets\/item_icons\/111\.webp" alt="" title="Mystic Burst/,
    "a real image element, not a mask");
  assert.ok(!/mask-image/.test(html), "and no mask on it at all");
});

test("an id the manifest does not have keeps the provider's mask, unchanged", () => {
  const h = harness({ icons: { 111: "assets/item_icons/111.webp" } });
  h.absorbItems(TABLE);
  const html = h.kitIcons({ items: [purchase(222)] }, 1000, "ab");
  assert.match(html, /^<i class="it" title="Lift/);
  assert.match(html, /-webkit-mask-image:url\(https:\/\/x\/images\/abilities\/wraith_lift\.png\)/);
  assert.match(html, /mask-image:url\(https:\/\/x\/images\/abilities\/wraith_lift\.png\)/);
  assert.match(html, /background:#FFEFD7/, "an ability is painted in the ability's own colour");
});

test("an id in the manifest whose file did not arrive is a letter, never a blank box", () => {
  const h = harness({ icons: { 111: "assets/item_icons/111.webp" } });
  h.absorbItems(TABLE);
  h.fail("assets/item_icons/111.webp");
  const html = h.kitIcons({ items: [purchase(111)] }, 1000, "b");
  assert.match(html, /^<span class="ph" title="Mystic Burst/);
  assert.match(html, />M</, "the item's first letter stands in for the picture");
});

test("an id nothing knows is the one legitimately empty slot", () => {
  const h = harness({ icons: {} });
  h.absorbItems(TABLE);
  const html = h.kitIcons({ items: [purchase(999)] }, 1000, "b");
  assert.equal(html, '<span class="ph" title="item 999 \u00b7 bought 01:40"></span>');
});

test("sold items and ability upgrades take the same path, dimmed by the same class", () => {
  const h = harness({ icons: { 111: "assets/item_icons/111.webp", 222: "assets/item_icons/222.webp" } });
  h.absorbItems(TABLE);
  const sold = h.kitIcons({ items: [purchase(111, { sold_time_s: 400 })] }, 1000, "b");
  assert.match(sold, /^<img class="it sold"/, "still an image, and the stylesheet dims it");
  assert.match(sold, /sold 06:40/, "the title says when it left");
  const ab = h.kitIcons({ items: [purchase(222)] }, 1000, "ab");
  assert.match(ab, /^<img class="it" src="assets\/item_icons\/222\.webp"/, "an ability upgrade gets its own art");
  assert.equal(h.kitIcons({ items: [purchase(222)] }, 10, "ab"), "", "and not before it was bought");
});

test("ITEM_ICON answers to an item id as well as to a class_name", () => {
  const h = harness({ icons: {} });
  h.absorbItems(TABLE);
  const icons = h.ITEM_ICON();
  assert.equal(icons["upgrade_magic_burst"], "https://x/images/upgrades/mods_tech/magic_burst.webp",
    "the damage matrix's key, which the souls chips read");
  assert.equal(icons["111"], "https://x/images/upgrades/mods_tech/magic_burst.webp",
    "and the number a build and an ability_stats row use");
  const byId = h.ITEM_BY_ID();
  assert.equal(byId[111].name, "Mystic Burst");
  assert.equal(byId[111].tint, "#CE90FF", "the tech slot's colour, read from the icon's own path");
  assert.equal(byId[222].tint, "#FFEFD7", "and the ability colour where the path says nothing");
});

test("the manifest the page ships is a table of files that exist, and says what it could not cover", () => {
  const man = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "assets", "item_icons.json"), "utf8"));
  /* VERSION 2, which added the fields under `icons`: where the art came from (`paint`, `src`) and the ids the game's
     own sets could not settle (`uncovered`). The page reads `icons` and nothing else, so a newer version is not a fault
     in itself — but an entry pointing at a file that is not there is, and every entry is checked now rather than the
     first twenty: 287 files is a directory listing, not a cost. */
  assert.equal(man.v, 2);
  assert.equal(man.size, 64, "every file is the game's mask squashed to 64px");
  const ids = Object.keys(man.icons);
  assert.ok(ids.length > 100, `the game install should yield more than a hundred icons, got ${ids.length}`);
  for (const id of ids) {
    assert.match(id, /^\d+$/, "keyed by item id");
    assert.equal(man.icons[id], `assets/item_icons/${id}.webp`);
    const p = path.join(REPO_ROOT, man.icons[id]);
    assert.ok(fs.existsSync(p), `${man.icons[id]} is in the manifest and not on disk`);
    assert.ok(fs.statSync(p).size > 200, `${man.icons[id]} is a real picture`);
  }
  /* THE HONEST OTHER HALF. An id in `uncovered` is one this build could not re-derive — an ambiguous basename join, or
     the game's ability masks, which do not correlate with the stored icons under any geometry tried — so the gap is
     recorded rather than dropped. OVERLAP WITH `icons` IS CORRECT, not a contradiction: the writer refuses to guess
     ("a missing icon is a blank space, a wrong icon is a lie") and keeps the icon an earlier run produced, so an id can
     be uncovered today and still have its file. What must hold is that every reason is a reason, and that an uncovered
     id which is in the table still has the icon it is keeping. */
  const strays = Object.keys(man.uncovered || {});
  assert.ok(strays.length > 100, `the strays are recorded, not dropped, got ${strays.length}`);
  for (const id of strays) {
    assert.match(String(man.uncovered[id]), /\S/, `${id} says nothing about why it is uncovered`);
    if (man.icons[id]) {
      const kept = path.join(REPO_ROOT, man.icons[id]);
      assert.ok(fs.existsSync(kept), `${id} is uncovered and in the table, so the icon it keeps must be on disk`);
    }
  }
  assert.equal(Object.keys(man.tint).length, 5, "the five shop slots' colours");
  for (const slot of ["abilities", "mods_armor", "mods_tech", "mods_utility", "mods_weapon"]) {
    assert.match(man.tint[slot], /^#[0-9A-F]{6}$/i, slot + " is a colour");
  }
  assert.match(man.paint, /ALPHA/, "the file says where the shape lives");
  assert.match(man.src, /vpk/, "and where it came from");
});
