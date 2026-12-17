<div align="center">
  <img src="img/hero.png" alt="2D-POSTSTATS — the post-game map, board and career view for Deadlock" width="960" />
  <h1>2D-POSTSTATS</h1>
  <p>
    A 2D map, a rebuilt scoreboard and a career view for Deadlock's post-game screen.
    One pak, one hosted page, and nothing in the game's own files patched.
  </p>
  <p>
    <a href="https://greamos.github.io/deadlock-postgame-map/dmm/files/2dpoststats.zip"><img src="https://img.shields.io/badge/Download-238636?logo=github&amp;logoColor=white" alt="Download the pak" /></a>
    <a href="https://greamos.github.io/deadlock-postgame-map/replay.html"><img src="https://img.shields.io/badge/The%20page-087EA4" alt="The page the mod opens" /></a>
    <img src="https://img.shields.io/badge/runs%20on-Windows%20%7C%20Linux-8d9488" alt="Windows and Linux" />
    <img src="https://img.shields.io/badge/not%20affiliated%20with-Valve-8d9488" alt="Not affiliated with Valve" />
  </p>
</div>

## Features

- **The map:** both teams' routes as they moved, drawn from the match's own replay over the game's minimap art.
  Kill and death markers carry hero portraits, objectives are marked at the moment they fell, and a timeline band
  shows which team led by how much.
- **The board:** the scoreboard rebuilt — twelve players, exact souls, damage, healing, taken, items with purchase
  times, ability upgrades, MVPs, and one menu for what each row means and how it is ordered.
- **The table:** every number without the art, both teams side by side, sortable at any moment of the match.
- **The player:** one player's dossier — their lane, their items over time, their damage by type, their souls by
  source.
- **The versus sheet:** any two players, or team against team, on identical bars with the leader starred.
- **The career:** rank history as a line through the points, results, teammates, "faced most", your own bracket's
  metrics beside the top 1%, patch drift, and where your time actually goes.

## Screenshots

![The map: both teams' routes, the kill feed, the timeline](img/map.png)

![The board: twelve players, exact numbers, one menu for the rows](img/board.png)

![The table: every number, ordered how you like, at any moment of the match](img/table.png)

## Install

### Download

[`dmm/files/2dpoststats.zip`](dmm/files/2dpoststats.zip) — 36 KB: the pak plus a `README.txt` with these same steps.
Or just the pak: [`dmm/files/2dpoststats.vpk`](dmm/files/2dpoststats.vpk) — 94 836 B, pak version 175.

1. Copy `2D-POSTSTATS_v175.vpk` into `<Deadlock>/game/citadel/addons/`, renamed to **`pak01_dir.vpk`**.
2. Relaunch. Paks are read at startup.
3. Finish a match, or open one from the Career tab, and press **2D POSTSTATS** on the post-game screen.

**The pak number is the whole trick.** Only one pak can own the post-game page and the **lowest number wins**, so a
spectator HUD or a hand-made `pak01` will take that page from us — silently, with no error, and this mod will look
broken while doing nothing wrong. If the button never appears, another mod won the slot: rename this one to a lower
free number (`pak01` → `pak02` → …). In the mod's own project, `python3 tools/pak_slot.py --status` prints every pak
that ships that page, lowest first, and `--set N` moves this mod with backups.

## What the page reads

The page is served over https from this repository and reads [`api.deadlock-api.com`](https://deadlock-api.com), a
community project that ingests matches from Valve. Two things explain the occasional "try again in a few minutes"
card:

- A match the API already has is served almost for free. A match that finished in the **last few minutes** costs a
  scarce allowance: about **2 requests an hour per address**, and a much larger one with a free API key (ask in the
  [deadlock-api Discord](https://discord.gg/pqWQfTPQJu)). Everything else — analytics, history, the item and hero
  tables — is generously budgeted and cached.
- The layers a replay alone can produce — troopers, ziplines, fog, per-hit damage — are parsed on a box this project
  hosts, which keeps each match once parsed. Reopening one costs nothing, and a replay it can reach spends none of
  that allowance.

Every count on the page says **recorded** rather than pretending to be complete: the API holds what observers
collected, and an account that is not friends with one of its bots only has partial history.

## Limits

- Valve keeps replays for about **30 days**. An older match cannot be drawn from a replay; the board and the table
  still work, because they only need the metadata document.
- The map needs positions. Until they arrive the page says so and shows the board instead of an empty stage.
- Damage is shown where the data has it; the API rejects one damage query shape and the page then omits that tab
  rather than drawing a wrong one.
- The box that parses replays takes a handful of matches at a time, so a busy moment means your match waits its turn
  rather than failing.
- Windows and Linux run the same pak. The page is served over https because the game's panel has accepted nothing
  else since its 2026-10 update.
- Valve moves the native UI this page sits inside. A broken screen right after a game update is usually that, and
  usually wants a new build rather than a reinstall.

## Report a problem

Open an [issue](https://github.com/Greamos/deadlock-postgame-map/issues) with the match id if you have it, what you
expected and what the page drew instead, the mod version (it is the `?v=` in the page's URL), and a screenshot when
the problem is visual. Say which other post-game page mods you run — a lost pak slot looks like a broken mod and is
not one.

## For the curious

| | |
|---|---|
| `replay.html` | the document: markup, a fault reporter, and three script tags |
| `js/core.js` | the projection and small helpers |
| `js/page.js` | the page (one IIFE); loaded behind `?v` so a re-open costs the 64 KB document, not this |
| `replay.css` | the stylesheet; four base64 fonts dominate it |
| `assets/` | the map, hero and item tables, pruned to the fields the page reads, so it draws with no network — and `item_icons/`, one coloured icon per item id cut from the game install (`assets/item_icons.json` is the manifest and says where from) |
| `CONTRACT.md` | the five calls and thirteen families a page must answer to be a design here, and how another view joins |
| `tools/store-join.mjs` | the two URL joinings a match's demo has (companion absolute, public archive relative), proven by `node tools/store-join.mjs`; `--live` runs the real archive branch against the real store |
| `tools/tile-match.mjs` | the tile text a press leaves behind (`&t=hero\|duration\|souls\|date\|result`) turned into an id — parsing, gates, scoring and ties, proven by `node tools/tile-match.mjs`; `--live <account>` runs the whole path against that account's real history (one provider request) |
| `SECOND-DESIGN.md` | what another front-end needs to start from |
| `dmm/` | the download itself: descriptor, catalog, listing, the pak, and `links.json` |

The page's own source, and the pak's, live in the mod repositories; this repo is the deployed copy and the download.

## Credits

| | |
|---|---|
| match data | [deadlock-api.com](https://deadlock-api.com) — community, not affiliated with Valve |
| map, hero and item art | the game's own assets |

Deadlock is a trademark of Valve Corporation. This is an unofficial fan project, not affiliated with Valve.

## License

Original work in this repository — the page's markup, styles, scripts, tests, tools, the pruned tables under
`assets/`, and the DMM descriptor — is Copyright (c) 2026 Greamos, licensed under the
[PolyForm Strict License 1.0.0](LICENSE). Read it, run it, learn from it. Publishing a copy, shipping a modified
version, or using it commercially needs written permission from the copyright holder: this page is not a template to
re-serve, and a fork of it is not a licence to run your own.

That license stops at our own work. The four fonts embedded in `replay.css` are Valve's, the hero portraits and the
logo are Valve's art, the screenshots show the game's own UI, and the pak in `dmm/files/` carries overrides of Valve's
Panorama pages. [NOTICE](NOTICE) draws each boundary.
