"use strict";
/*
 * replay_names.test.js — the page's rule for a name the replay gave, proved against the page's own code.
 *
 * THE RULE, in the owner's words: a name from the replay wins over the provider for a match that has one, and the
 * provider stays the fallback for a match with no local record. The companion publishes the replay's `userinfo` table
 * in the demo index as `players: [{slot, account, name}]`, so this is about precedence and about not lying in the
 * header — not about decoding anything.
 *
 * WHAT IS ASSERTED:
 *   1. a manifest with `players` seeds the page's name store, keyed by account id, and the avatar store's name too;
 *   2. A PROVIDER NAME ALREADY IN THE STORE IS REPLACED — a replay name is the one the player was using in this match;
 *   3. a manifest with no `players` (every index written before this change, and every provider job) changes nothing
 *      and seeds nobody, which is what keeps the provider path working for a match with no local record;
 *   4. an empty name or account 0 is the companion saying "nobody", and is skipped rather than published;
 *   5. the header sentence exists only when a replay name is on screen, and it names the `userinfo` table — the header
 *      must not let the provider take credit for a name the file gave.
 *
 * HOW the code is obtained: a brace-balanced slice of `namesFromReplay` and `nameSourceNote` out of `js/page.js`,
 * evaluated over injected stores — the same technique `board_family.test.js` uses for the parquet decoder, and for the
 * same reason: a copy would drift. Renaming either function fails loudly here.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/replay_names.test.js
 * A real index is read from the fixture directory when it is there and skipped when it is not.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const PAGE_JS = path.join(REPO_ROOT, "js", "page.js");
const SOURCE = fs.readFileSync(PAGE_JS, "utf8");

function sliceFunction(src, name) {
  const at = src.indexOf("\n  function " + name + "(");
  assert.ok(at > 0, `js/page.js no longer has \`function ${name}(\` — this slice is stale`);
  const open = src.indexOf("{", src.indexOf(")", at));
  assert.ok(open > at, `no body brace for ${name}`);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return src.slice(at + 1, i + 1);
    }
  }
  throw new Error(`unbalanced body for ${name}`);
}

/* One instance of the two functions over fresh stores, exactly as the page holds them: an account-keyed name map, an
   account-keyed avatar map, and the provenance map that decides what the header may claim. */
function harness() {
  const store = { NAMES: {}, AV: {}, NAME_SRC: {}, saved: 0 };
  const factory = new Function(
    "NAMES", "AV", "NAME_SRC", "NAMES_STORE", "cachePut",
    "var NAMES_REPLAY = 0;\n" +
      sliceFunction(SOURCE, "namesFromReplay") + "\n" +
      sliceFunction(SOURCE, "nameSourceNote") + "\n" +
      "return { namesFromReplay: namesFromReplay, nameSourceNote: nameSourceNote, count: function(){ return NAMES_REPLAY; } };"
  );
  const api = factory(
    store.NAMES,
    store.AV,
    store.NAME_SRC,
    "ps2d:names",
    () => { store.saved++; }
  );
  return { api, store };
}

// The shape the companion writes. Structural, and no real player's name appears in this file.
const MANIFEST = {
  v: 2,
  q: "dm3",
  mid: 154432237,
  players: [
    { slot: 1, account: 1093494922, name: "name one" },
    { slot: 2, account: 1150366218, name: "name two" },
    { slot: 3, account: 417558716, name: "a name with spaces" },
  ],
};

test("a manifest's players seed the page's two name stores", () => {
  const h = harness();
  assert.equal(h.api.namesFromReplay(MANIFEST), 3);
  assert.equal(h.store.NAMES["1093494922"], "name one");
  assert.equal(h.store.AV["417558716"].name, "a name with spaces");
  assert.equal(h.store.NAME_SRC["1150366218"], "replay", "provenance is remembered for the header");
  // NOTHING IS WRITTEN TO localStorage: a replay name arrives again with the same match's index on every load, and a
  // second copy in this browser's storage would be a copy that can go stale with no provenance attached to it.
  assert.equal(h.store.saved, 0, "a replay name is not persisted");
  assert.equal(h.api.count(), 3);
});

test("a replay name replaces a provider name for the same account", () => {
  const h = harness();
  h.store.NAMES["1093494922"] = "provider spelling";
  h.store.AV["1093494922"] = { name: "provider spelling", at: 1 };
  h.api.namesFromReplay(MANIFEST);
  assert.equal(h.store.NAMES["1093494922"], "name one", "the file's name is the one the player was using");
  assert.equal(h.store.AV["1093494922"].name, "name one");
  assert.equal(h.store.AV["1093494922"].at, 1, "the avatar's own TTL is not stamped by a name");
});

test("an index with no players leaves the provider as the fallback", () => {
  const h = harness();
  h.store.NAMES["1093494922"] = "provider spelling";
  const seeded = h.api.namesFromReplay({ v: 2, q: "dm3", mid: 154432237, families: [] });
  assert.equal(seeded, 0, "nothing was published");
  assert.equal(h.store.NAMES["1093494922"], "provider spelling", "and nothing was overwritten");
  assert.equal(h.api.nameSourceNote(), "", "a name the provider gave is not claimed by the header");
});

test("an empty name or account 0 is nobody, and is skipped", () => {
  const h = harness();
  const seeded = h.api.namesFromReplay({
    players: [
      { slot: 1, account: 0, name: "zero account" },
      { slot: 2, account: 123, name: "" },
      { slot: 3, account: 456, name: "kept" },
    ],
  });
  assert.equal(seeded, 1);
  assert.deepEqual(Object.keys(h.store.NAMES), ["456"], "only the row that named somebody");
  assert.equal(h.store.NAMES["456"], "kept");
});

test("the header claims the replay, not the provider, once the replay named them", () => {
  const h = harness();
  assert.equal(h.api.nameSourceNote(), "");
  h.api.namesFromReplay(MANIFEST);
  const note = h.api.nameSourceNote();
  assert.match(note, /`userinfo` string table/, "the sentence names the table the names came from");
  assert.match(note, /not `\/players\/steam`/, "and says what did not answer");
});

test("the real index on disk is read the same way, when the fixture is there", (t) => {
  const dirs = [process.env.BOARD_FIXTURE_DIR, "/tmp/hz-verify/154432237", "/tmp/names-out/154432237"].filter(Boolean);
  const found = dirs.map((d) => path.join(d, "demo.json")).find((p) => fs.existsSync(p));
  if (!found) return t.skip("no demo.json fixture on disk (set BOARD_FIXTURE_DIR)");
  const doc = JSON.parse(fs.readFileSync(found, "utf8"));
  const h = harness();
  const seeded = h.api.namesFromReplay(doc);
  if (Array.isArray(doc.players) && doc.players.length) {
    assert.equal(seeded, doc.players.length, `${found}: every listed player is seeded`);
    assert.equal(Object.keys(h.store.NAME_SRC).length, doc.players.length);
  } else {
    assert.equal(seeded, 0, `${found}: an index without players seeds nobody, and is still read`);
  }
});
