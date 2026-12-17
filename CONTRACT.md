# The page contract — what any design may rely on

Written 2026-12-16 for a second front-end (Sage's) to be built against the same data. **The data is shared; the view is
forked.** Everything here was read out of the artifacts and the code on this date, not copied from a plan.

A companion (`companion/`, Rust) or the public box (`https://2d-poststats.fly.dev`) answers five calls. A page that
uses only these five can draw anything the replay holds, and will keep working when either side is upgraded.

---

## 1. The five calls

```
GET  /health                        what is up: ok, version, stamp, quota, cache
GET  /seen?m=<id>                   the trigger. 204 cached | 204 fetching | 429 + retry_after
POST /salt                          a salt the reader fetched, handed to the helper. 204 stored | kept | 400
GET  /match/<id>/status             state, waits, pulls — for a waiting card
GET  /match/<id>/metadata.json      the provider document (1.0-1.8 MB)
GET  /match/<id>/demo.json          the replay's manifest: families + players (~2 KB)
GET  /match/<id>/demo/<n>.parquet   one family's rows (~2.2 MB for all thirteen)
GET  /match/<id>/demo.bin           the same thirteen in ONE body, when demo.json names it (see §3a)
```

`demo.bin` is new and optional: a box that publishes it names it from `demo.json`, and a box (or an archive, or a
provider) that does not is read exactly as before. **One request instead of thirteen is the whole of it** — the bytes
are the family files, concatenated, not a second encoding.

### `POST /salt` — why a page owes the helper this one call

`GET /v1/matches/{id}/salts` at the provider is free out of their database (100 req/s) and costs **2 an hour per
address** when they have to ask Steam for a match they do not hold (20 with a key, 300 globally; measured against
`openapi.json` 2026-12-17). A helper is one address for every reader, so a freshly-played match there spends the whole
population's window; the page runs on each reader's own machine, so the same request costs only them.

```
POST /salt   {"match_id": 155644601, "cluster_id": 431,
              "metadata_salt": 186877390, "replay_salt": 595226836}
  ->  204  x-poststats: stored      the store now holds it; the helper needs no provider request for this match
  ->  204  x-poststats: kept        we already hold a salt with a replay, and this one has none
  ->  400                            cluster_id, match_id or both salts missing
```

Both `cluster_id` and a salt are required, because a salt that cannot form a URL is a 404 the helper would go and ask
for. The route writes the salt store and nothing else — no store path, no queue, no parse — which is what lets it be
mounted on the public router. Call it **before** `/seen`: `/seen` is what decides whether the helper can fetch, and
with the salt already in place it takes the free path. Measured 2026-12-17 on a public-router box: the handover
answers `204 stored`, the log reads `salt handed over by the page (cluster 431, replay yes)`, and the document then
arrives `1120036 B from local-cache` with no provider request.

Measured from the outside, 2026-12-16:

```
$ curl -s https://2d-poststats.fly.dev/health
{"cache":{"bytes":34797078,"matches":12,"root":"this box"},"name":"2D-POSTSTATS","ok":true,
 "quota":{"limit":null,"remaining":null,"until":0},"stamp":"dm3","version":"0.1.0"}

$ curl -si "https://2d-poststats.fly.dev/seen?m=154432237" | head -4
HTTP/2 204
x-poststats: cached
access-control-expose-headers: x-poststats
```

`/health` on the public box says **`"root":"this box"`** — its store path is nobody's business. `stamp` is the contract
version (see §5).

### The public archive — a third source, no key, nothing to install

A read-only mirror of what a companion parses, published as plain files and read straight from the browser:

```
base  https://raw.githubusercontent.com/Greamos/2d-poststats-archive/main
      <base>/index.json                    {"matches":[{"id","stamp","families","bytes"}],"failed":[…]}   1.8 KB
      <base>/matches/<id>/demo.json        the manifest §3 describes, with one difference (below)
      <base>/matches/<id>/demo/<n>.parquet one family's rows
```

Two things a reader must not guess:

- **`artifact` is RELATIVE here** — `"demo/5.parquet"`, resolved against `<base>/matches/<id>/`. The companion writes the
  same key as an ABSOLUTE path on itself — `"/match/<id>/demo/5.parquet"`. Joining one shape to the other base is a
  miss, never a picture, which is why a page should refuse the other source's shape rather than concatenate.
- **It is asked only after the companion did not answer**, and before the provider. The order to keep is: this browser's
  shelves → the companion → the archive → api.deadlock-api.com.

`raw.githubusercontent.com` answers `access-control-allow-origin: *` and `cache-control: max-age=300`, so there is no
key, no CORS preflight and no proxy. Measured 2026-12-16: 18 matches, 39 MB of parquet.

## 2. The waiting rule, which a page must implement

`/seen` is the only thing that starts work, and its answers mean different things:

| answer | what the page should do |
|---|---|
| `204` + `x-poststats: cached` | the box already has this match — read `demo.json` immediately |
| `204` + `x-poststats: fetching` | a 217–410 MB download and a 5 s parse are in flight: **16 s to 110 s measured**. Show a waiting card, re-read at 30, 60, 90 s |
| `429` + `retry_after: N` | the box's own budget (30 starts an hour, 10 s apart, global). Say when, do not retry in a loop |
| `404` | nothing at this route (a write route the public router does not mount) |

`x-poststats` is only readable cross-origin because the box sends `access-control-expose-headers`; a page that ignores
the header can still work, it just cannot tell "cached" from "fetching" and will draw a thin match as if it were final.

## 3. `demo.json`

```json
{"mid": 154432237, "q": "dm3", "v": 1, "cell": 512, "radius": 10752,
 "off": <artifact frame offset>, "shift": [-1075.394, 1075.188],
 "players": [{"slot": 0, "account": 123456, "name": "Someone"}],
 "families": [{"id": "minions", "s": 1, "bytes": 894937, "est": 68085, "artifact": "/match/154432237/demo/5.parquet"}],
 "bin": {"artifact": "/match/154432237/demo.bin", "b": "db1"}}
```

`artifact` is a path on the helper; prefix it with whichever base answered. `s` is the family's bucket width in seconds —
**the same number the rows are grouped by**, so a page can name its own buckets without guessing.

`bin` is **optional and additive**: present when the box published the one-body form (§3a), absent on every archive
entry written before it existed and on any store without it. A reader that does not know `bin` ignores it and reads the
per-family files, which are still in the folder and still complete — so the field can never make an older reader worse.

## 3a. `demo.bin` — the thirteen in one body

```
[0 .. 4]        u32, BIG-endian: the header's own length in bytes
[4 .. 4+hlen]   the header, UTF-8 JSON
[4+hlen ..]     the family payloads, concatenated in the header's `families` order
```

The header is this document — `v`, `q`, `mid`, `cell`, `off`, `radius`, `shift`, `families`, `players` — with `bin`
removed, `"b": "db1"` added, and every family given `off` (bytes from the first payload byte) and `len`. `bytes` keeps
its old meaning, so this document and §3's agree about what a family weighs.

Four rules, and they are the contract:

1. **Prefer it only when this document names it.** No `bin`, or a `bin.b` other than `db1` → the per-family files,
   unchanged. That is the state of every archive entry today, and it has to keep working forever.
2. **Refuse a whole file rather than half-read it.** A header whose own `b` is not `db1` is not this format; a reader
   that knows only `db1` stops and falls back.
3. **A body that does not hold up is a MISS, not a decode.** A missing family file is a 404, so a body short by one
   family has offsets that still point somewhere: a family with no `off`/`len`, a slice that runs past the end, a header
   prefix longer than the body, a header that will not parse → per-family files.
4. **Slice by `off`/`len` and decode what comes out as if it had been downloaded.** No re-framing, no re-encoding: a
   sliced family is byte for byte the file `/match/<id>/demo/<n>.parquet` would have served.

`q` stays `dm3`: no family's bytes changed, so bumping the query stamp would invalidate every cached parse for a
difference of zero. The version that moves is the container's (`b`), and it moves only if the layout does.

## 4. The thirteen families, with their columns

Read out of match `154432237`'s own artifacts on 2026-12-16 (13 files, 118 289 rows, 2 170 785 B, parsed in 5 259 ms):

| family | `s` | rows | columns |
|---|---|---|---|
| `creeps` | 30 | 199 | `b, team, n, x, y` |
| `creepsBoss` | 30 | 56 | `b, team, n, x, y` |
| `neutrals` | 60 | 1 444 | `b, camp, n, x, y` |
| `objectives` | 10 | 838 | `b, team, kind, n, x, y` |
| `creepCells` | 30 | 3 745 | `b, team, cx, cy, n, x, y` |
| `minions` | 1 | 68 085 | `t, idx, team, x, y` |
| `board` | 1 | 23 928 | `t, slot, account, team, hero, lane, level, hp, hp_max, regen, respawn, alive, gold, net, ap, kills, deaths, assists, streak, last_hits, denies, npc_kills, hero_dmg, obj_dmg, hero_heal, self_heal, x, y` |
| `items` | — | 248 | `t, slot, account, item, sell, quickbuy` |
| `fow` | 1 | 9 752 | `t, team, hero, x, y, vis` |
| `deaths` | event | 85 | `t, victim, killer, a1, a2, a3, a4, a5, assists, headshot` |
| `result` | event | 2 | `t, team, score, win` |
| `ziplines` | change | 3 985 | `t, node, team, lane, x, y` |
| `heroDamage` | 5 | 5 922 | `t, slot, src, kind, dealt, taken, n` |

Two shapes of row, and they are not interchangeable: a **bucket** row (`b` = bucket index) is an aggregate for that
bucket; a **time** row (`t` = seconds into the match) is an observation. `ziplines` and `items` are **changes**, not
series — a row means "this became true at `t`", so a reader holds the last row per node/slot at or before the playhead.

### The four appended at `dm4`

`dm4` adds four families **after** the thirteen, as ids 13-16, so no existing id moved and a page that knows only the
thirteen reads the same document and ignores the rest. Measured on the real parse of match 154432237 (17 artifacts, the
box's own output):

| family | `s` | rows | columns | what the columns can and cannot say |
|---|---|---|---|---|
| `urn` | 1 | 180 | `t, idx, slot, team, held_s, x, y` | the **carrier's** path while he holds the Golden Idol: `held_s` is how long the hold has run, x/y move with him. It is not the pedestal, and there is no pickup row. |
| `rift` | 1 | 3 | `rift, t, announce_t, capture_t, expire_t, team, lane, x, y, z` | three a match, each with a lane and a window. A rift with no position is **absent**, not at (0,0). `expire_t` was `null` on all three of the measured match. |
| `breakables` | 1 | 1 045 | `t, idx, kind, team, hp, x, y` | **placement and kind only.** `hp` is 1 and `team` is 2 on every row, and a broken prop stops being sent — so the break time is NOT observable and no destroyed state may be drawn. A prop can be sent more than once (365 repeated indices of 1 045 measured); the placement is the earliest row. |
| `sinnersSacrifice` | 1 | 126 | `t, idx, kind, team, hp, x, y` | the shrines, health descending 500 → 400 → 300 → 200 → 100 → 1 → 0 and then re-arming for a new cycle. The reading is the latest row at or before the clock; a shrine at 0 is gone. |

`kind` in the last two is a **numeric class id** (556541985, 1467120186, …), not a name: nothing in the document names it,
so a page prints the id rather than inventing a word. All four are in the artifact frame (§6), so they are converted with
the same `world = row - shift` as ziplines and creeps — drawn without that conversion they sit 1 075 units off the map.

**These thirteen come from one body or thirteen files, and a reader must not care which.** When the document names a
`bin` (§3a) the same bytes arrive in one request: 3 242 100 B in one round trip against 3 240 430 B in thirteen for the
archived 44-minute match — measured, and the difference is framing and one header. The columns above describe the rows
either way. A reader that only knows the per-family files is not behind; a reader that only knows `demo.bin` is, because
every entry published before it existed has no `bin`.

## 5. The stamp, and what adding a family costs

`stamp` (`dm4` today) is part of the path: `matches/<id>/dm4/`. It exists so a reader can never decode one grammar's
rows with another's. **A new family means a new stamp**, which means:

- every match re-parses (2.2 MB kept per match, ~5 s of CPU each);
- the box must be redeployed with the new binary before strangers see the family;
- a page should compare `demo.json`'s `q` (or `/health`'s `stamp`) against what it needs and say *"this layer needs a
  newer helper"* rather than drawing an empty layer.

So: a design that uses only the thirteen above works on the box today. A design that needs a fourteenth works against a
local companion immediately, and for strangers only after a deploy.

**APPENDING IS NOT MOVING.** `dm3` → `dm4` added four families at the end of the list, ids 13-16: the thirteen before
them kept their ids, their `s` and their columns, so a reader compiled against `dm3`'s list still finds every family it
knows in a `dm4` document. A page should read `demo.json`'s `families` and take what it recognises — which is what makes
one deploy safe for old and new readers at once. What a bump *does* change is the cache key: `matches/<id>/dm4/`, so a
`dm3` artifact set on disk is a miss rather than a mixed set.

**A container is not a family, and it has its own stamp.** `demo.bin` carries `b: "db1"`; a layout change there bumps
`b` and nothing else, and because a reader that does not know a stamp falls back to the per-family files, that bump can
never turn into a half-read. Publish order, for a box that wants both: write the family files first, then `demo.json`
carrying both `families` and `bin`, because a reader may ask for the container the instant the document names it. The
archive can lag indefinitely — a `demo.json` without `bin` is a first-class state, not a missing half.

## 6. Coordinates — the one trap

Coordinates are not one frame:

- twelve families (`board, minions, creeps, creepsBoss, neutrals, objectives, ziplines, fow`, and the four appended at
  `dm4`: `urn, rift, breakables, sinnersSacrifice`) are written in a frame that is shifted from the map asset's, and must
  be converted once at decode:
  `world = row - shift`, with `shift = [-1075.394, 1075.188]` from `demo.json`;
- the map asset's **`objective_positions` is in the artifact frame**, while `neutral_camps` and `zipline_paths` match the
  converted rows (measured: within 40, 165 world units). The page therefore converts the objective table by
  `+50.01 / +50.00` plot units and nothing else.

A design that skips this draws trails off the map by a constant and looks "almost right", which is the worst kind of
wrong. The check that proves the conversion, from the `dm4` parse of 154432237: `rift` 1 carries `x = -8723.394` and
`y = 1075.188`, the latter being the shift's own y, so the world point is `(-7648, 0)` — the neutral-width rifts sit on the
map's axis at `x = +-7648`, which projects to plot `(144.3, 500)` and `(855.7, 500)`.

## 7. Ceilings and costs a page must respect

| thing | value | why |
|---|---|---|
| rows per provider family | 8 000 (`DEMO_MAX_ROWS`) | a family over it is a decode that lost its identity column |
| rows for a replay-only family | 250 000 | `minions` is one row per body per second: 68 085 for a 33 min match |
| one parquet decode | 72–162 ms for the big two | decode **one artifact per turn**, smallest first, or the panel freezes for 269 ms |
| provider allowance | 3 requests an hour per address, 300 with a key | never fetch a document the helper already has |
| box starts | 30 an hour, 10 s apart | one start is a download and a parse |

## 8. Discovering more

`--raw` and `--raw=all` are modes of the published CLI, `github.com/Greamos/deadlock-replay-to-data` (v0.4.0), not of the
server. A full dump of one match lives at `/mnt/data/raw-dumps-all/154432237` — 65 678 734 rows, 187 classes,
18 678 `(class, field)` pairs, 0 unnamed. The census file alone is enough to design from:

```bash
python3 -c 'import json;d=json.load(open("/mnt/data/raw-dumps-all/154432237/raw/field_names.json"));
print(d["rows"], len(d["classes"]));print(list(d["classes"])[:10])'
```

Things already visible in it that the thirteen families do not expose: per-ability cooldowns and charges (595 fields,
`m_flCooldownEnd`, `m_flChargeRechargeStart`), status modifiers (1 477, `m_pModifierProp`), stamina (190,
`m_ResourceStamina`), team gold at the rules level (319, `m_nAmberGold` / `m_nSapphireGold`), camp next-spawn times
(807, `m_vecNeutralCampNextSpawnTimes`), reload state (96, `m_bInReload`, `m_flAmmoFrac`).

A feature proposal is: the question, the fields that answer it, a family id and schema, and the `s` it buckets by.

---

## 9. What is deliberately not promised

- **Anything about trends over time.** Medical-style series exist only where `t` says so.
- **Names from the document.** The document carries account ids; names come from the replay's own `userinfo` table
  (`demo.json.players`), so a match with no replay has hero names and nothing else.
- **A winner without a replay.** `result` is a family; the document publishes `team_score: []`.
- **Uptime.** One shared-cpu-1x machine, 512 MB. A parse peaks at 347 MiB.
