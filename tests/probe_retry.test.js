"use strict";
/*
 * probe_retry.test.js — the boot-time companion probe, proved rather than compiled.
 *
 * THE BUG. `probeLocal()` memoised ONE `/health`. A miss pinned `LOCAL.ok` to false for the rest of the session, so
 * `localUrl()` answered "" for every document and the match fell through to the provider — which, rate-limited or
 * 404, is a match that never draws until the reader reloads the page. A reload fixed it every time, so the companion
 * was healthy and the probe was not.
 *
 * WHAT THIS FILE ASSERTS, in the order the reader cares:
 *   1. a missed probe does NOT hold the provider path: `probeLocal()` still resolves, with the first attempt's
 *      answer, before any retry has been scheduled to fire;
 *   2. the retries then do their job — the companion that answers on the second try flips `LOCAL` to healthy and the
 *      match is re-read once, which is what the manual reload did;
 *   3. a companion that never answers is exactly four attempts and the honest wording, no more and no less.
 *
 * HOW the code under test is obtained: the same way `board_family.test.js` obtains the parquet decoder — a
 * brace-balanced slice of the four functions out of `js/page.js`, evaluated with `new Function` over injected stubs,
 * never a copy of them. The flight is contiguous in the file and captures nothing from the surrounding IIFE except
 * the names injected below, so the slice IS the page's code. If the functions are renamed, split or gain a helper
 * that is not injected here, this file fails loudly (the anchor assertion) instead of quietly testing a stale copy.
 *
 * RUN:  cd deadlock-postgame-map && node --test tests/probe_retry.test.js
 * No fixtures, no network, no DOM: the stubs are nine values and the clock is the real one (the longest case waits
 * out the full 1.75 s budget, which is the point).
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const PAGE_JS = path.join(REPO_ROOT, "js", "page.js");
const SOURCE = fs.readFileSync(PAGE_JS, "utf8");

/* One function, from its `function name(` line to its matching close brace. Braces inside strings the flight uses
   (`{ mode: "cors" }`) are counted, but they are balanced, so the balance still lands on the real end. Anything that
   would break that — a brace inside a regex or a template literal — is not in this flight, and the anchor check below
   is what notices if that changes. */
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

/* `probeAt` joined the flight on 2026-12-16: the probe now asks two addresses (`probeOnce` asks the public box when
   loopback does not answer), so the once-one-function probe became a body plus a caller. The slice list moves with it,
   which is the failure this file was built to produce rather than test a stale copy. */
const FLIGHT = ["probeAt", "probeOnce", "retryProbe", "companionArrived", "probeLocal"];
const CODE = FLIGHT.map((n) => sliceFunction(SOURCE, n)).join("\n");
// the module-level constant the flight closes over and that lives outside the slice
assert.ok(/var LOCAL_PROBE_WAITS = \[250, 500, 1000\];/.test(SOURCE), "the retry waits changed: re-read this test");

/* One instance of the flight over fresh stubs. `health` decides each attempt: "down" rejects the way a browser
   refusing a loopback connection does, "up" answers a healthy body, and a list answers attempt by attempt. */
function harness(sequence) {
  const state = {
    calls: 0,
    pings: 0,
    loads: [],
    bases: [],
    LOCAL: { ok: false, why: "not asked", root: "", until: 0, home: true },
  };
  // which base each attempt was made against, in order: the whole point of the second source
  const PUBLIC = "https://poststats.example";
  const fetchIn = (url) => {
    state.bases.push(String(url).replace(/\/health$/, ""));
    const n = state.calls++;
    const steps = sequence === "public" ? ["down", "up"] : sequence === "both-down" ? "down" : sequence;
    const step = Array.isArray(steps) ? steps[Math.min(n, steps.length - 1)] : steps;
    if (step === "up") {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ ok: true, cache: { root: "~/.local/share/poststats-local" } }),
      });
    }
    // a refused connection: the browser fails at once, it does not wait for the timeout
    return Promise.reject(new Error("connection refused"));
  };
  const factory = new Function(
    "LOCAL", "LOCAL_BASE", "PUBLIC_BASE", "LOCAL_TIMEOUT_MS", "LOCAL_PROBE_WAITS", "fetchIn", "pingLocal",
    "HASH", "MATCH", "filesHave", "loadInto",
    "var localProbe = null;\n" + CODE + "\nreturn { probeLocal: probeLocal, companionArrived: companionArrived };"
  );
  const api = factory(
    state.LOCAL,
    "http://127.0.0.1:47615",
    sequence === "public" || sequence === "both-down" ? PUBLIC : "",
    2000,
    [250, 500, 1000],
    fetchIn,
    () => { state.pings++; },
    { m: "154432237" },
    { loaded: false, from: "" },
    () => false,
    (id) => { state.loads.push(id); }
  );
  return { api, state };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("a missed probe does not hold the provider path", async () => {
  const h = harness(["down", "up"]);
  const at = Date.now();
  const up = await h.api.probeLocal();
  const took = Date.now() - at;

  assert.equal(up, false, "the first attempt's answer is the one the provider path gets");
  assert.equal(h.state.LOCAL.ok, false);
  assert.equal(h.state.LOCAL.why, "not running", "the honest wording is unchanged");
  assert.equal(h.state.calls, 1, "exactly one /health was spent before the answer");
  assert.ok(took < 200, `probeLocal resolved in ${took} ms: the retries must not be in its path`);
  assert.deepEqual(h.state.loads, [], "nothing is re-read before a probe has succeeded");
});

test("a companion that answers on the second try recovers the session", async () => {
  const h = harness(["down", "up"]);
  await h.api.probeLocal();
  assert.equal(h.state.LOCAL.ok, false, "still down at the moment the first answer was given");

  // the first retry is scheduled at 250 ms
  await wait(400);

  assert.equal(h.state.calls, 2, "one retry was made");
  assert.equal(h.state.LOCAL.ok, true, "the companion is now known to be up");
  assert.equal(h.state.LOCAL.why, "running");
  assert.equal(h.state.LOCAL.root, "~/.local/share/poststats-local", "the root came from the retry's answer");
  assert.equal(h.state.pings, 1, "and the helper was told about the match, as a first-try success would");
  assert.deepEqual(h.state.loads, ["154432237"], "the match is read again once — the manual reload, without the reload");
});

test("a companion that never answers is four attempts, and the honest wording", async () => {
  const h = harness("down");
  const up = await h.api.probeLocal();
  assert.equal(up, false);

  // 250 + 500 + 1000, plus room for the attempts themselves
  await wait(2200);

  assert.equal(h.state.calls, 4, "one attempt plus three retries: bounded, and no further");
  assert.equal(h.state.LOCAL.ok, false);
  assert.equal(h.state.LOCAL.why, "not running", "absence is still reported as absence, not as a page still trying");
  assert.deepEqual(h.state.loads, [], "a machine with no companion never re-reads anything");
  assert.equal(h.state.pings, 0);
});

test("a healthy first probe spends one request and schedules no retry", async () => {
  const h = harness("up");
  assert.equal(await h.api.probeLocal(), true);
  assert.equal(h.state.calls, 1);
  await wait(1200);
  assert.equal(h.state.calls, 1, "nothing was spent on retries that a healthy companion made pointless");
});

/* THE SECOND ADDRESS. A reader who has installed nothing is the common case for a mod somebody downloaded from
   GameBanana, and the page owes them the replay layers as much as it owes the owner a fast one. So: loopback is asked
   first and, when it does not answer, the public box is asked before the page gives up and draws the provider's view.
   Two requests, not four-and-a-half, and `LOCAL_BASE` moves to the box that answered so every later read follows. */
test("with no loopback companion, the public box is asked once and answers the session", async () => {
  const h = harness("public");
  const up = await h.api.probeLocal();
  assert.equal(up, true, "the public box's answer is the probe's answer");
  assert.equal(h.state.calls, 2, "one refused loopback attempt, one public one");
  assert.deepEqual(h.state.bases, ["http://127.0.0.1:47615", "https://poststats.example"],
    "loopback first, the public box second, in that order");
  assert.equal(h.state.LOCAL.ok, true);
  assert.equal(h.state.LOCAL.home, false, "the header must not claim this machine answered");
  assert.equal(h.state.pings, 1, "the public box is told about the match, so it parses it for the next reader");
  // the caller reads the match itself after a probe that resolved `true`, exactly as a first-try loopback success
  // works: `companionArrived` is the retry path's repair, not the first attempt's.
  assert.deepEqual(h.state.loads, [], "a probe that answered on its own does not re-read anything");
});

test("both addresses down is four attempts each, and the honest wording", async () => {
  const h = harness("both-down");
  const up = await h.api.probeLocal();
  assert.equal(up, false);
  await wait(2200);
  assert.equal(h.state.calls, 8, "four attempts, each asking both addresses");
  assert.equal(h.state.LOCAL.ok, false);
  assert.equal(h.state.LOCAL.why, "not running");
});
