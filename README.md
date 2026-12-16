<img src="img/hero.png" alt="2D-POSTSTATS — the post-game map, board and career view for Deadlock" width="100%">

# 2D-POSTSTATS

[![last commit](https://img.shields.io/github/last-commit/Greamos/deadlock-postgame-map?color=8d9488)](https://github.com/Greamos/deadlock-postgame-map/commits/main)
![platforms](https://img.shields.io/badge/runs%20on-Windows%20%7C%20Linux-8d9488)
![not affiliated](https://img.shields.io/badge/not%20affiliated%20with-Valve-8d9488)

A second screen for the game's own post-game page: a 2D map of the match, the scoreboard rebuilt as a proper
stats board, and a career view that reads a player's real history. One small pak and one hosted page: no game
files patched, and **nothing else to download or run**. The pak is the whole install.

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

## Two boards, one panel

The post-game screen carries two buttons:

- **2D POSTSTATS** (bottom right) opens the page described above.
- **SAGE'S TRACKER** (bottom left) opens a second, independently built board for the same match.

They are swappable designs written against the same contract (`CONTRACT.md`), so the same match can be compared
two ways without installing anything twice. One panel, one document at a time: pressing the other button while
a board is up replaces it, and the close button on either returns the native page.

## Install

### Download

[`dmm/files/2dpoststats.zip`](dmm/files/2dpoststats.zip) — 36 KB: the pak plus a `README.txt` with the same steps.
Or just the pak: [`dmm/files/2dpoststats.vpk`](dmm/files/2dpoststats.vpk) — 94 836 B, pak version 175.

1. Copy `2D-POSTSTATS_v175.vpk` into `<Deadlock>/game/citadel/addons/`, renamed to **`pak01_dir.vpk`**.
2. Relaunch. Paks are read at startup.
3. Finish a match, or open one from the Career tab, and press **2D POSTSTATS** on the post-game screen.

**The pak number is the whole trick.** Only one pak can own the post-game page and the **lowest number wins**, so a
spectator HUD or a hand-made `pak01` will take that page from us — silently, with no error, and this mod will look
broken while doing nothing wrong. If the button never appears, another mod won the slot: rename this one to a lower
free number (`pak01` → `pak02` → …). In the mod's own project, `python3 tools/pak_slot.py --status` prints every pak
that ships that page, lowest first, and `--set N` moves this mod with backups.

**Running QOLLOCK?** You already have this. QOLLOCK has shipped this page inside its own pak since 2026-12-12, and
both buttons since its 2026-12-16 merge, so installing this pak on top replaces QOLLOCK's post-game page with the
plain one and gains nothing.

### Deadlock Mod Manager

When this mod is in the manager's Mods Store, that is the one-click route. It is not listed yet; the download above is
what works today.

The repo also publishes a manager *source* at [`dmm/dmm-source.json`](dmm/dmm-source.json), with every pak pinned by
size and SHA-256. **No released manager build can read that format yet** (2.3.0 is current), so its one-click links in
[`dmm/links.json`](dmm/links.json) do nothing for now. It is kept valid for the day one can.

## Nothing else to install

There is no second download, no tray app, and no companion to start. The page is served over https from this
repository, and the layers that only a replay can produce — trooper positions, fog of war, zipline ownership, per-hit
damage, casts, and the players' own names — are parsed for you by a small box this project hosts, running the same
software the owner runs on their own PC. A match you have never opened fills in on its own: a few seconds for a short
match, up to about two minutes for a long one, with a card that says so while it works, and the page opens it when it
is ready.

That is why the map has troopers on a machine that has installed nothing but the pak. The box parses a handful of
matches at a time and runs on a free tier with a hard budget, so a busy moment means your match waits its turn rather
than failing, and nobody can make it fill itself on a whim.

## Where the numbers come from

The page reads [`api.deadlock-api.com`](https://deadlock-api.com) — a community project that ingests matches from
Valve. Two things worth knowing, because they explain the occasional "try again in a few minutes" card:

- A match the API has already ingested is served almost for free. A match that finished in the **last few minutes**
  costs a scarce allowance: about **2 requests an hour per address**, and a much larger one with a free API key (ask
  in the [deadlock-api Discord](https://discord.gg/pqWQfTPQJu)). Everything else — analytics, history, the item and
  hero tables — is generously budgeted and cached.
- The hosted box keeps each match it has parsed, so a match it already has costs nothing to reopen, and a replay it
  can reach does not spend that allowance at all.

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
| `js/page.js` | the page (one IIFE); loaded behind `?v` so a re-open costs the 64 KB document, not this |
| `replay.css` | the stylesheet; four base64 fonts dominate it |
| `assets/` | the map, hero and item tables, pruned to the fields the page reads, so it draws with no network |
| `CONTRACT.md` | the five calls and thirteen families a page must answer to be a design here — how the second board joined, and how a third would |
| `SECOND-DESIGN.md` | what another front-end needs to start from, written for the author of the other board |
| `dmm/` | the mod-manager source: descriptor, catalog, listing, the pak, and `links.json` |

The page's own source, and the pak's, live in the mod repositories; this repo is the deployed copy, the pak download
and the manager source.

## Credits

Match data: [deadlock-api.com](https://deadlock-api.com) (community, MIT, not affiliated with Valve). Map and item
art: the game's own assets. The second board is [Sage's tracker](https://absolutesage.github.io/deadlock-postgame-map/design/tracker/).
Deadlock is a trademark of Valve Corporation; this is an unofficial fan project.
