<img src="img/hero.png" alt="2D-POSTSTATS — the post-game map, board and career view for Deadlock" width="100%">

# 2D-POSTSTATS

[![helper release](https://img.shields.io/github/v/release/Greamos/deadlock-postgame-map?label=helper&sort=semver&color=c8a04a)](https://github.com/Greamos/deadlock-postgame-map/releases)
[![last commit](https://img.shields.io/github/last-commit/Greamos/deadlock-postgame-map?color=8d9488)](https://github.com/Greamos/deadlock-postgame-map/commits/main)
![platforms](https://img.shields.io/badge/runs%20on-Windows%20%7C%20Linux-8d9488)
![not affiliated](https://img.shields.io/badge/not%20affiliated%20with-Valve-8d9488)

A second screen for the game's own post-game page: a 2D map of the match, the scoreboard rebuilt as a proper
stats board, and a career view that reads a player's real history. One small pak, one hosted page, no game files
patched.

![The map: both teams' routes, the kill feed, the timeline](img/map.png)

## What you get

| view | what it shows |
|---|---|
| **Map** | both teams' routes as they moved, drawn from the match's own replay, over the game's minimap art. Kill and death markers with hero portraits, objectives at the moment they fell, neutral camps, tunnels, and a timeline band showing which team led by how much |
| **Board** | the scoreboard, restyled: 12 players, exact souls, damage, healing, taken, items with purchase times, ability upgrades, MVPs, and one menu for what each row means and how it is ordered |
| **Table** | the numbers without the art, both teams side by side, sortable at any moment of the match |
| **Player** | one player's dossier: their lane, their items over time, their damage by type, their souls by source |
| **VS** | any two players, or team against team, on identical bars with the leader starred |
| **Career** | rank history as a line through the points, results, teammates, "faced most", your own bracket's metrics beside the top 1%, patch drift, and where your time actually goes |

![The board: twelve players, exact numbers, one menu for the rows](img/board.png)

![The table: every number, ordered how you like, at any moment of the match](img/table.png)

## Install

### Download

[`dmm/files/2dpoststats.zip`](dmm/files/2dpoststats.zip) — 17 KB: the pak plus a `README.txt` with the same steps.
Or just the pak on its own: [`dmm/files/2dpoststats.vpk`](dmm/files/2dpoststats.vpk).

1. Copy `2D-POSTSTATS_v156.vpk` into `<Deadlock>/game/citadel/addons/`, renamed to **`pak01_dir.vpk`**.
2. Relaunch. Paks are read at startup.
3. Open a match from the Career tab, or finish one, and press the map button on the post-game screen.

**The pak number is the whole trick.** Only one pak can own the post-game page and the **lowest number wins**, so a
spectator HUD or a hand-made `pak01` will take that page from us — silently, with no error, and this mod will look
broken while doing nothing wrong. Running QOLLOCK? Its page and ours are the same Valve file: ours at a lower number
means this page and no QOLLOCK board; a higher number means QOLLOCK's board and no map button.

If the button never appears, another mod won the slot. Rename this one to a lower free number (`pak01` → `pak02` →
…), and check with `python3 tools/pak_slot.py --status` in the project if you have a shell — it prints every pak that
ships that page, lowest first, and `--set N` moves this mod with backups.

### Deadlock Mod Manager

When this mod is in the manager's Mods Store, that is the one-click route. It is not listed yet; the download above is
what works today.

The repo also publishes a manager *source* at [`dmm/dmm-source.json`](dmm/dmm-source.json), with every pak pinned by
size and SHA-256. **No released manager build can read that format yet** (2.3.0 is current), so its one-click links in
[`dmm/links.json`](dmm/links.json) do nothing for now. It is kept valid for the day one can.

### The optional helper

[Releases](https://github.com/Greamos/deadlock-postgame-map/releases) carry a small loopback helper for Windows and
Linux. **You do not need it.** It makes the mod faster and cheaper:

| without | with |
|---|---|
| opening a match is one request to the API | a match you have opened once opens in ~2 ms with no request |
| the demo layers wait for a provider job | a replay on your disk parses locally in 2.6 s |
| a match the API has not ingested costs the fresh-match allowance | read from Steam's cache or Valve's CDN, no provider at all |
| the map needs the network | the map draws from disk |

It binds `127.0.0.1:47615` only, has no telemetry, and never uploads a match. Run `poststats-local --check` and it
prints what it found — the store, the port, Steam, the game, the replays folder, the salt ledger, the provider —
then a verdict.

## Where the numbers come from

The page reads [`api.deadlock-api.com`](https://deadlock-api.com) — a community project that ingests matches from
Valve. Two things worth knowing, because they explain the occasional "try again in a few minutes" card:

- A match the API has already ingested is served almost for free. A match that finished in the **last few minutes**
  costs a scarce allowance: **2 per hour per IP**, or 20 with a free API key (ask in the
  [deadlock-api Discord](https://discord.gg/pqWQfTPQJu)). Everything else — analytics, history, the item and hero
  tables — is generously budgeted and cached.
- If you run the helper, none of that matters for your own matches: it keeps each document on your disk and reads
  Valve's replay directly, which spends nothing.

Every count on the page says **recorded** rather than pretending to be complete: the API holds what observers
collected, and an account that is not friends with one of its bots only has partial history.

## Honest limits

- Replays live on Valve's CDN for about **30 days**. A match older than that cannot be drawn from a replay; the
  board and the table still work, because they only need the metadata document.
- The map needs positions. Until they arrive the page says so and shows the board instead of an empty stage.
- Damage is shown where the data has it; the API rejects one damage query shape and the page then omits that tab
  rather than drawing a wrong one.
- Windows and Linux run the same pak. The page is served over https because the game's panel has accepted nothing
  else since its 2026-10 update.

## For the curious

| | |
|---|---|
| `replay.html` | the document: markup, a fault reporter, and three script tags |
| `js/core.js` | the projection and small helpers |
| `js/page.js` | the page (one IIFE); loaded behind `?v` so a re-open costs the 51 KB document, not this |
| `replay.css` | the stylesheet; four base64 fonts dominate it |
| `assets/` | the map, hero and item tables, pruned to the fields the page reads, so it draws with no network |
| `dmm/` | the mod-manager source: descriptor, catalog, listing, the pak, and `links.json` |

The page's own source, and the pak's, live in the mod repositories; this repo is the deployed copy plus the release.

## Credits

Match data: [deadlock-api.com](https://deadlock-api.com) (community, MIT, not affiliated with Valve). Map and item
art: the game's own assets. Deadlock is a trademark of Valve Corporation; this is an unofficial fan project.
