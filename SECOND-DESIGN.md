# Building a second design for the post-game replay map

For a second front-end (yours) built beside the existing one. **The data is shared; the view is forked.** You publish
your design on your own GitHub Pages URL, the game can be switched between our page and yours, and nothing you do can
break ours.

Read **[CONTRACT.md](CONTRACT.md)** after this. It is the data half: the five calls, all thirteen families with their
columns, the waiting rule, and the coordinate trap. Everything below is the setup half.

---

## 1. What you are building

A static page (HTML + CSS + JS, no build step, no server of your own) that draws a Deadlock match from the replay
instead of from the provider's thin document. It gets its data from one of three places, in this order of preference:

| source | what it is | when to use it |
|---|---|---|
| a **local companion** on `127.0.0.1:47615` | the Rust helper, parses a replay in ~5 s into thirteen families | while you develop, and for your own matches in full |
| a **published match folder** on your Pages site | `demo.json` + thirteen `.parquet` = ~2.2 MB, no server | for a demo/screenshot build anyone can open |
| the **public box** `https://2d-poststats.fly.dev` | one shared machine, 30 starts an hour | for any match you did not parse yourself |

A design that probes loopback first and the box second works in all three cases with one code path.

## 2. Get real data on your machine first

Two things, both public:

**The CLI** — [github.com/Greamos/deadlock-replay-to-data](https://github.com/Greamos/deadlock-replay-to-data) (MIT,
release `v0.4.0`, `localdemo.exe`, 3 473 408 B):

```bat
:: a .dem the game already wrote lives in  <Deadlock>\game\citadel\replays\*.dem
localdemo.exe 154432237.dem out
::   -> out/154432237/   demo.json, 0..12.parquet, names, index   (the thirteen families)
localdemo.exe 154432237.dem out --raw
::   -> adds out/154432237/raw/  every observation + the event streams, chunked
localdemo.exe 154432237.dem out --raw=all
::   -> adds the unfiltered second pass: 187 classes, 18 678 (class, field) pairs, ~291 MB, 127 s
```

That is your corpus: the families to draw, and the census to design from.

**The companion (the HTTP helper)** — ask the owner for the binary for your platform; it is a single file, no install:

```bash
poststats-local                     # binds 127.0.0.1:47615, store in ~/.local/share/poststats-local
POSTSTATS_LOCAL_REPLAYS=1 poststats-local    # also fetch replays when no local copy exists
curl -s 127.0.0.1:47615/health
curl -s "127.0.0.1:47615/seen?m=154432237"   # start a parse; 204 cached | 204 fetching | 429 retry_after
curl -s 127.0.0.1:47615/match/154432237/demo.json | head -c 300
```

Useful while developing: `POSTSTATS_LOCAL_PORT=47699` to run a second one, `POSTSTATS_LOCAL_DIR=/tmp/store` for a
scratch store, `POSTSTATS_API_BASE=http://127.0.0.1:9/v1` to make the provider unreachable on purpose.

## 3. Your GitHub Pages setup, step by step

Pages serves **static files from a branch**, nothing else — no server, no rewrites, no headers of your own. That is why
all data comes from the API at runtime.

1. **Fork** `Greamos/deadlock-postgame-map` on GitHub (it is public, so the fork is public by default and Pages is free).
2. **Turn Pages on** for the fork: *Settings → Pages → Build and deployment → Source: Deploy from a branch →
   Branch: `main`, folder: `/ (root)` → Save*. A minute later your page is at:

   ```
   https://<your-user>.github.io/deadlock-postgame-map/replay.html
   ```

   Check it without a browser: `curl -sI https://<your-user>.github.io/deadlock-postgame-map/replay.html | head -3`

3. **Give your design its own entry file** rather than overwriting ours, e.g. `design/<name>/index.html` — then both
   live at the same origin and the game can load either URL. (`https://<you>.github.io/deadlock-postgame-map/design/x/`)

4. **Mind the cache, it will bite you.** Pages sends `cache-control: max-age=600` for both the document and every
   script, and the game's CEF honours it — a change you pushed can be invisible for ten minutes. Two rules, both
   already used by our page:

   - bump a query on the document when you want the game to see a new build: `…/index.html?v=7`;
   - bump the query on each script you change: `<script src="js/app.js?v=7">`.

   Same URL + new bytes = the old bytes for up to ten minutes. This has cost us an evening; do not learn it twice.

5. **Limits that matter:** ~1 GB site, 100 GB/month bandwidth, 10 builds an hour. A match folder is 2.2 MB, so a Pages
   site holds ~480 matches — fine for a demo, not for a store. Put real stores on the box or on R2.

6. **Calling a helper from an https page:** `https://your-site` → `http://127.0.0.1:47615` is allowed in the game's CEF
   (loopback is treated as trustworthy), and it works today on our page. In a *desktop* browser Firefox asks for
   "access other apps and services" the first time — grant it, or you will chase a bug that is a permission prompt. The
   public box is plain https with CORS open and `access-control-expose-headers: x-poststats`, so reading
   `x-poststats` on a `204` is fine from your origin.

## 4. What your page has to get right

These are the four things that break designs, in the order they break them:

1. **Two shapes of row.** `b` = a bucket index (an aggregate for that slice of time, width `s` in `demo.json`); `t` =
   seconds into the match (an observation). `ziplines` and `items` are **changes**: hold the last row per node/slot at or
   before the playhead. Mixing them gives a chart that looks plausible and is wrong.
2. **Coordinates.** Eight families are written in a frame shifted from the map asset's: `world = row − shift`, with
   `shift = [-1075.394, 1075.188]` from `demo.json`. `objective_positions` in the map asset is in the *un*shifted frame.
   Skip this and every trail sits off the map by a constant. CONTRACT.md §6 has the measured tolerances.
3. **The waiting rule.** `204 cached` → draw now. `204 fetching` → a 217–410 MB download and a parse, measured **16 s to
   110 s**: show a waiting card and re-read at 30/60/90 s. `429` → say when, do not loop.
4. **Ceilings.** Provider families over 8 000 rows, or replay-only families over 250 000, are a decode that lost its
   identity column — refuse them rather than drawing nonsense.

Performance, measured on our page so you do not have to rediscover it: a full scene repaint is ~1.1 ms, the page holds
53–60 fps, and decoding all thirteen artifacts in one go is **269 ms of frozen panel** (`board` 162 ms, `minions` 72 ms).
Decode one artifact per turn, smallest first.

## 5. Working together

- **Branch in our repo, live URL from your fork.** Open a PR against `Greamos/deadlock-postgame-map` `main`; keep your
  fork's Pages on so you can point the game at your URL while the PR is open.
- **One commit per logical change**, message says what is now true and why. Run `node --test tests/*.test.js` before
  pushing: 21 pass, 32 skip without fixtures on 2026-12-16 — a red line there is a red line here.
- **Do not touch**: the pak's URL constants, `VERSION`, the `ps2d:`/`ps2d-docs` storage keys, or `DEMO_FAMILIES` (a
  test pins it against the companion's SQL).
- **If you need a fourteenth family**, that is a *contract stamp* change (`dm3` → `dm4`): every match re-parses, and the
  box has to be redeployed before strangers see it. Propose it as: the question, the fields that answer it (grep
  `raw/field_names.json`), a family id, its columns, and the `s` it buckets by. Do not bump it yourself.

## 6. Debugging without devtools

The game's panel has no console. The only channel out is the document title, and the host logs anything that starts with
a known prefix:

```js
document.title = "2DPS-ERROR: my thing = " + value;   // arrives in game/citadel/console.log as a [2DPS] line
```

Then: `grep 2DPS game/citadel/console.log | tail -40`. Two probes are already in the page and worth copying: the
**storage probe** (`localStorage`/IndexedDB counters that survive a restart) and the **frame probe**
(`paints / paintms / minionpaints / dots / frames` every five seconds). Between them they have caught two real bugs here,
including a page that ran at 60 fps and painted nothing.

Server-side, `curl 127.0.0.1:47615/health` and `/match/<id>/status` answer the two questions you will have: is my helper
up, and is it still working on that match.

## 7. Getting your design into the game

The mod builds the panel's URL from a constant today; the owner is switching that to a setting (`design = mine | yours`)
so the same install can load either page, and both point at loopback first, then the box. Nothing on your side needs to
change for that: keep one entry HTML per design and tell him the URL plus which query you bump for a new build.

## 8. What not to do

- Do not fork the **data** layer. Two stores is two truths; the box is the shared one.
- Do not scrape the provider per pageview. Three requests an hour per address without a key; that budget is why the
  replay path exists at all.
- Do not put match documents in `localStorage` (5 MB, one document is 1.4 MB — it fails silently on the third match). The
  page has an IndexedDB shelf for exactly this; copy the pattern in `js/page.js` (`IDB_NAME`, `cacheRemember`, `idbRead`).
- Do not promise a winner, a score, or player names for a match with **no replay**: `result` is a family, the document
  publishes `team_score: []`, and names come from the replay's own `userinfo` table.
- Do not assume uptime. One shared-cpu-1x machine, 512 MB, a parse peaks at 347 MiB.

## 9. Before you ask for review

```bash
node --check js/your-app.js
node --test tests/*.test.js                 # 21 pass today
curl -s 127.0.0.1:47615/health              # your helper answers
curl -sI https://<you>.github.io/<repo>/<design>/index.html | head -3   # Pages is serving YOUR build
```

…and a sentence in the PR for each of: what you looked at on screen, what the log said, and what you could not verify.
A claim of "works" without one of those three is how this project got its first week of chasing ghosts.
