"use strict";
/*
 * prepared.test.js — the sentence a cold match deserves, and the one re-read that follows it.
 *
 * THE PROBLEM. A reader with the pak and nothing installed opens a match the public helper has never parsed. The
 * helper is told about it, starts a 200-400 MB download, and the page draws the provider's view without the trooper
 * layer, the fog, the ziplines or the names. The page said "the companion had no demo for this match", which was true
 * of a helper that had never heard of it and false of one that was working on it — and the reader concluded the mod
 * was broken.
 *
 * WHAT IS LIFTED, verbatim by anchor, exactly as `probe_retry.test.js` lifts the probe: `readHeader` (the one place a
 * cross-origin header is read without letting a browser's refusal throw), and `watchPrepared` (one bounded re-read).
 * `PREPARED_WAIT_MS` and `PREPARED` are injected, because they live outside the slice and the test must shrink the
 * 45 s wait to something a suite can sit through.
 *
 * WHAT IS ASSERTED:
 *   1. `readHeader` answers the header, and answers "" — never throws — when the browser withholds it;
 *   2. a `fetching` match schedules exactly one re-read, and that re-read calls `loadInto` for the same match;
 *   3. a re-read that arrives after the reader moved to another match does nothing;
 *   4. a re-read that arrives after the helper stopped fetching does nothing (no request loop, no surprise reload);
 *   5. pressing twice for the same match does not stack timers.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/prepared.test.js
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const SOURCE = fs.readFileSync(path.join(REPO_ROOT, "js", "page.js"), "utf8");

/* The same brace-balanced slice `probe_retry.test.js` uses: from `function name(` to the matching close brace. */
function sliceFunction(src, name) {
  const at = src.indexOf("\n  function " + name + "(");
  assert.ok(at > 0, `js/page.js no longer has a top-level \`function ${name}(\` — the slice is stale`);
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

const FLIGHT = ["readHeader", "watchPrepared"];
const CODE = FLIGHT.map((n) => sliceFunction(SOURCE, n)).join("\n");
assert.ok(/var PREPARED_WAIT_MS = 45000;/.test(SOURCE), "the wait changed: re-read this test");

/* One instance of the flight over fresh stubs. `wait` is the re-read delay: short enough to await. */
function harness({ hash = "154432237", files = false, wait = 30 } = {}) {
  const state = { loads: [], HASH: { m: hash }, LOCAL: { ok: true, state: "fetching" } };
  const factory = new Function(
    "PREPARED", "PREPARED_WAIT_MS", "HASH", "filesHave", "loadInto", "LOCAL",
    CODE + "\nreturn { readHeader: readHeader, watchPrepared: watchPrepared };"
  );
  const api = factory(
    { id: "", timer: 0 },
    wait,
    state.HASH,
    () => files,
    (id) => { state.loads.push(id); },
    state.LOCAL
  );
  return { api, state };
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test("readHeader answers the header, and never throws when the browser withholds it", () => {
  const { api } = harness();
  assert.equal(api.readHeader({ headers: { get: () => "fetching" } }, "x-poststats"), "fetching");
  assert.equal(api.readHeader({ headers: { get: () => null } }, "x-poststats"), "");
  assert.equal(api.readHeader(null, "x-poststats"), "");
  // a Headers implementation that refuses cross-origin access throws from `get`, which must read as "unknown"
  assert.equal(api.readHeader({ headers: { get: () => { throw new Error("refused"); } } }, "x-poststats"), "");
});

test("a match being prepared is re-read once, for that match", async () => {
  const h = harness();
  h.api.watchPrepared("154432237");
  assert.deepEqual(h.state.loads, [], "nothing happens before the wait is up");
  await tick(120);
  assert.deepEqual(h.state.loads, ["154432237"], "one re-read, after the wait");
});

test("a reader who moved to another match is not dragged back", async () => {
  const h = harness();
  h.api.watchPrepared("154432237");
  h.state.HASH.m = "150000001";
  await tick(120);
  assert.deepEqual(h.state.loads, [], "the panel is showing a different match; the timer must not reload it");
});

test("a helper that stopped fetching does not cause a reload", async () => {
  const h = harness();
  h.api.watchPrepared("154432237");
  h.state.LOCAL.state = "";
  await tick(120);
  assert.deepEqual(h.state.loads, [], "`fetching` was the reason to wait; without it there is nothing to wait for");
});

test("pressing twice for the same match does not stack timers", async () => {
  const h = harness();
  h.api.watchPrepared("154432237");
  h.api.watchPrepared("154432237");
  await tick(120);
  assert.deepEqual(h.state.loads, ["154432237"], "one re-read, not two");
});

test("a picked file set needs no re-read at all", async () => {
  const h = harness({ files: true });
  h.api.watchPrepared("154432237");
  await tick(120);
  assert.deepEqual(h.state.loads, [], "the rows are already in this tab's memory");
});
