#!/usr/bin/env node
/*
 * store-join.mjs — the two URL joinings a demo has, proven without a browser.
 *
 * THE PROBLEM THIS GUARDS. A match's demo arrives as an index plus one parquet file per family, and the two sources that
 * serve it do not write the family paths the same way:
 *
 *   the companion (and a picked file set)   "<base>/match/<id>/demo.json"      artifact "/match/<id>/demo/5.parquet"
 *   the public archive                      "<base>/matches/<id>/demo.json"   artifact "demo/5.parquet"
 *
 * The companion's paths are absolute on the helper; the archive's are relative to the match's own folder. Joining the
 * wrong pair does not throw — it produces a plausible URL on the wrong host, or a 404 that reads like a missing family,
 * or worst of all a picture assembled from another match's document. So the join is one function pair in js/page.js
 * (`demoIndexUrl`, `demoArtifactUrl`) that refuses the other source's shape, and this file takes those two functions
 * OUT of page.js by brace matching — the same slice `tests/*.test.js` uses — and asserts four joinings and two refusals
 * against them. It is not a mock: it is the shipped code, evaluated.
 *
 * WHAT IS ASSERTED
 *   1. helper  + helper  index      -> <base>/match/<id>/demo.json
 *   2. helper  + helper  artifact   -> <base>/match/<id>/demo/5.parquet      (absolute path kept, base prefixed)
 *   3. archive + archive index      -> <base>/matches/<id>/demo.json
 *   4. archive + archive artifact   -> <base>/matches/<id>/demo/5.parquet    (relative path joined to the match folder)
 *   5. a store index asked for the helper's ABSOLUTE path is a miss ("")
 *   6. a helper index asked for the archive's RELATIVE path is a miss ("")
 *   plus the anchors that keep the assumptions honest: the archive base is the documented one, and neither reader in
 *   page.js still builds "<LOCAL_BASE> + f.artifact" by hand.
 *
 * RUN:  node tools/store-join.mjs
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

const code = ["demoIndexUrl", "demoArtifactUrl"].map((n) => sliceFunction(source, n)).join("\n");
const join = new Function(code + "\nreturn { demoIndexUrl: demoIndexUrl, demoArtifactUrl: demoArtifactUrl };")();

/* The real bases, and they are read out of page.js where they can be — the archive's URL is a constant there. */
const STORE_BASE = (/var STORE_BASE = "([^"]+)";/.exec(source) || [])[1] || "";
const HELPER_BASE = (/var LOCAL_BASE = "([^"]+)";/.exec(source) || [])[1] || "";

const ID = "154432237";
const helper = { mode: "helper", base: HELPER_BASE, id: ID };
const store = { mode: "store", base: STORE_BASE, id: ID };

/* The archive's own document, as it is published (`matches/154432237/demo.json`, read 2026-12-16): families name their
   bytes RELATIVE to that folder. Two of its thirteen are enough to prove the join; the ids are the real ones. */
const STORE_FAMILIES = [
  { id: "creeps", s: 30, artifact: "demo/0.parquet" },
  { id: "minions", s: 0, artifact: "demo/5.parquet" }
];
/* The companion's document for the same match: the same families, named ABSOLUTE on the helper. */
const HELPER_FAMILIES = [
  { id: "creeps", s: 30, artifact: "/match/" + ID + "/demo/0.parquet" },
  { id: "minions", s: 0, artifact: "/match/" + ID + "/demo/5.parquet" }
];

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

/* ---- the anchors: if these move, the assertions below are testing the wrong bases ---- */
ok("js/page.js declares the documented archive base",
  STORE_BASE === "https://raw.githubusercontent.com/Greamos/2d-poststats-archive/main");
ok("js/page.js still declares the companion base on loopback:47615", HELPER_BASE === "http://127.0.0.1:47615");
ok("no reader still builds a family path by hand (<LOCAL_BASE> + f.artifact)",
  !/LOCAL_BASE\s*\+\s*f\.artifact/.test(source) && !/LOCAL_BASE\s*\+\s*\(?\w+\.artifact/.test(source));

/* ---- 1 and 3: the index each source is asked for ---- */
is("helper index URL", join.demoIndexUrl(helper, ID), HELPER_BASE + "/match/" + ID + "/demo.json");
is("archive index URL", join.demoIndexUrl(store, ID), STORE_BASE + "/matches/" + ID + "/demo.json");
is("an index URL with no base is a miss", join.demoIndexUrl({ mode: "store", base: "" }, ID), "");

/* ---- 2 and 4: the artifact each manifest's own path names ---- */
is("helper artifact URL (absolute path, base prefixed)",
  join.demoArtifactUrl(helper, ID, HELPER_FAMILIES[0].artifact),
  HELPER_BASE + "/match/" + ID + "/demo/0.parquet");
is("archive artifact URL (relative path, joined to the match folder)",
  join.demoArtifactUrl(store, ID, STORE_FAMILIES[0].artifact),
  STORE_BASE + "/matches/" + ID + "/demo/0.parquet");
for (const f of STORE_FAMILIES) {
  is("archive family " + f.id + " resolves under its own match folder",
    join.demoArtifactUrl(store, ID, f.artifact), STORE_BASE + "/matches/" + ID + "/" + f.artifact);
}
for (const f of HELPER_FAMILIES) {
  is("helper family " + f.id + " resolves on the helper",
    join.demoArtifactUrl(helper, ID, f.artifact), HELPER_BASE + f.artifact);
}

/* ---- 5 and 6: the refusals that make a wrong base a miss instead of a wrong picture ---- */
for (const f of HELPER_FAMILIES) {
  is("archive index + helper path for " + f.id + " is a miss, not a URL",
    join.demoArtifactUrl(store, ID, f.artifact), "");
}
for (const f of STORE_FAMILIES) {
  is("helper index + archive path for " + f.id + " is a miss, not a URL",
    join.demoArtifactUrl(helper, ID, f.artifact), "");
}
is("an artifact path that is empty is a miss", join.demoArtifactUrl(store, ID, ""), "");
is("a source with no base is a miss", join.demoArtifactUrl({ mode: "store", base: "" }, ID, "demo/0.parquet"), "");
is("undefined artifacts do not become 'undefined' URLs", join.demoArtifactUrl(helper, ID, undefined), "");

/* ---- the shapes themselves: no doubled slash after the scheme, no backslash, and the extension the reader expects ---- */
const noDoubleSlash = (url) => url.replace(/^[a-z]+:\/\//, "").indexOf("//") < 0;
for (const [label, url] of [
  ["archive", join.demoArtifactUrl(store, ID, "demo/12.parquet")],
  ["helper", join.demoArtifactUrl(helper, ID, "/match/" + ID + "/demo/12.parquet")],
  ["archive index", join.demoIndexUrl(store, ID)],
  ["helper index", join.demoIndexUrl(helper, ID)]
]) {
  ok(label + " URL has no doubled slash after the scheme", noDoubleSlash(url));
  ok(label + " URL has no backslash", url.indexOf("\\") < 0);
  ok(label + " URL ends in .json or .parquet", /\.(json|parquet)$/.test(url));
}

/* ---- report ---- */
if (failures.length) {
  console.error("store-join: " + failures.length + " of " + checks + " assertions FAILED\n");
  for (const f of failures) console.error("  \u2717 " + f);
  process.exit(1);
}
console.log("store-join: " + checks + " assertions passed");
console.log("  helper  " + join.demoIndexUrl(helper, ID));
console.log("          " + join.demoArtifactUrl(helper, ID, HELPER_FAMILIES[0].artifact));
console.log("  archive " + join.demoIndexUrl(store, ID));
console.log("          " + join.demoArtifactUrl(store, ID, STORE_FAMILIES[0].artifact));
console.log("  crossed: archive+helper path and helper+archive path both refused");

/* ====================================================================================================================
 * THE LIVE CHECK — `node tools/store-join.mjs --live`, and it is opt-in because it needs the network.
 *
 * The assertions above prove the joins; they cannot prove that demoIndex() asks the sources in the order the owner
 * asked for, nor that the URL it builds for the archive is a document that exists. So this takes the REAL storeIndex()
 * and demoIndex() out of js/page.js — with the constants, the STORE/DEMO_SRC/SOURCE objects and a real fetch injected —
 * and runs them against the real archive, with a dead loopback address standing in for a companion that did not answer.
 *
 * What it proves, in the order the page does it:
 *   a. the companion's miss falls through to the archive rather than stopping (mode "store", not an error);
 *   b. the archive's index is read, holds the match, and its count is the index's own number;
 *   c. the manifest that comes back is THAT match's (the `mid` guard), from the base the index named;
 *   d. the first family's bytes, resolved by demoArtifactUrl, are a real parquet file at the real URL;
 *   e. an id the archive does not hold is a miss whose sentence names the archive and its count.
 * Nothing is written anywhere, and no companion is contacted: LOCAL_BASE points at a closed port.
 * ================================================================================================================== */
const LIVE = process.argv.includes("--live");
if (LIVE) {
  const parts = ["demoIndexUrl", "demoArtifactUrl", "storeHas", "storeIndex", "demoIndex"].map((n) => sliceFunction(source, n));
  const DEAD = "http://127.0.0.1:1";               // nothing listens here: the companion "did not answer"
  const constants = {
    LOCAL_BASE: DEAD,
    STORE_BASE,
    STORE_INDEX_MS: 12000,
    STORE_DOC_MS: 20000,
    LOCAL_TIMEOUT_MS: 2000,
    STORE: { asked: false, ok: false, why: "not asked", count: 0, bytes: 0, ids: null, index: null, pending: null },
    DEMO_SRC: { mode: "", id: "", why: "not asked" },
    SOURCE: { local: 0, api: 0, browser: 0, bundled: 0, store: 0 },
  };
  const fetchIn = (url, opts, ms) => {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), ms);
    return fetch(url, Object.assign({}, opts, { signal: c.signal })).finally(() => clearTimeout(t));
  };
  /* demoIndex() asks through localAnswer() — the seam a picked file set answers out of memory. There is no picked file
     set in this process, so the seam is the plain request here; that keeps the assertion about the ARCHIVE branch honest
     (the companion is a closed port either way). */
  const localAnswer = (url, opts, ms) => fetchIn(url, opts, ms);
  const api = new Function(
    "LOCAL_BASE", "STORE_BASE", "STORE_INDEX_MS", "STORE_DOC_MS", "LOCAL_TIMEOUT_MS",
    "STORE", "DEMO_SRC", "SOURCE", "fetchIn", "localAnswer", "matchId", "filesHave", "storeSay",
    parts.join("\n") + "\nreturn { demoIndexUrl: demoIndexUrl, demoArtifactUrl: demoArtifactUrl, " +
      "storeHas: storeHas, storeIndex: storeIndex, demoIndex: demoIndex };"
  )(
    constants.LOCAL_BASE, constants.STORE_BASE, constants.STORE_INDEX_MS, constants.STORE_DOC_MS,
    constants.LOCAL_TIMEOUT_MS, constants.STORE, constants.DEMO_SRC, constants.SOURCE,
    fetchIn, localAnswer,
    (raw) => (/^\d{6,20}$/.test(String(raw === undefined || raw === null ? "" : raw).trim()) ? String(raw).trim() : ""),
    () => false,
    () => {}
  );

  const HELD = "150000001";                        // in the archive, and the shortest of its parquet sets
  const check = async () => {
    await api.storeIndex();
    ok("the live archive's index is readable", api.storeHas(HELD));
    ok("the live archive's index reports the matches it lists", constants.STORE.count > 0);
    console.log("  live: the archive holds " + constants.STORE.count + " matches (" +
      Math.round(constants.STORE.bytes / 1048576) + " MB of parquet)");

    const src = await api.demoIndex(HELD);
    is("a companion miss falls through to the archive", src.mode, "store");
    is("the archive's manifest is this match's", String(src.man.mid), HELD);
    is("the source carries the base that answered", src.base, STORE_BASE);

    const fam = (src.man.families || [])[0];
    ok("the manifest names a family to read", !!(fam && fam.artifact));
    const url = api.demoArtifactUrl(src, src.id, fam.artifact);
    ok("the relative artifact resolves under the archive's match folder",
      url === STORE_BASE + "/matches/" + HELD + "/" + fam.artifact);
    const bytes = await fetch(url);
    is("and that URL is a real artifact", bytes.status, 200);
    ok("with bytes in it", Number(bytes.headers.get("content-length") || 0) > 1000);

    let miss = null;
    try { await api.demoIndex("111111111"); } catch (e) { miss = String((e && e.message) || e); }
    ok("an id the archive does not hold is a miss", miss !== null);
    ok("and the miss names the archive's own count", /does not hold this match/.test(miss || ""));
  };

  check().then(() => {
    if (failures.length) {
      console.error("store-join --live: " + failures.length + " FAILED");
      for (const f of failures) console.error("  \u2717 " + f);
      process.exit(1);
    }
    console.log("store-join --live: the archive branch works against the real store");
  }, (e) => {
    console.error("store-join --live: threw " + ((e && e.message) || e));
    process.exit(1);
  });
}

