(function(){
  "use strict";

  /* ---------------- DEBUG MODE (?debug=swap | ?debug=opening) ----------------
     A testing mode for the data swap and the opening wheel, asked for by the owner: test fast, repeatedly, and
     with ZERO network spend — no box /seen starts, no provider salt lookups, no archive fetches. When the param
     is ABSENT, nothing in this block runs and production behavior is unchanged.
     The whole mode hangs off one choke point: window.fetch, stubbed immediately below, before anything can ask.
     Same-origin requests (the page's own files and the debug fixtures) still load from the static server; the
     provider's asset tables are answered from the copies bundled beside this page (assets/*.json); every box,
     provider-match and archive request is answered locally or refused. Data comes from debug/fixtures/boards.js,
     loaded only in debug mode. */
  var DEBUG = (function(){
    try { var m = /[?&]debug=([a-z]+)/.exec(String(location.search || "")); return m ? m[1] : ""; }
    catch (e) { return ""; }
  })();
  /* THROTTLED (pak 98c3c0b): the pak appends &throttled=1 when the game shows Valve's match-details retry card.
     The page then shows the honest note instead of a black/waiting panel — see showThrottleNote and CAUSE below. */
  var THROTTLED = (function(){
    try { return /[?&]throttled=1\b/.test(String(location.search || "")); } catch (e) { return false; }
  })();
  function dbgLog(msg){
    if (!DEBUG) return;
    try { console.log("DEBUG " + msg); } catch (e) { /* no console */ }
    /* in debug mode the title KEEPS the last phase (no restore), so a screen grab catches the state in the tab */
    try { document.title = "DEBUG " + msg; } catch (e) { /* no title */ }
  }
  if (DEBUG) {
    var _debugFetch = window.fetch ? window.fetch.bind(window) : null;
    window.fetch = function(url, opts){
      var u = String(url || "");
      try {
        /* same-origin requests (this page's files, the debug fixtures) still load from the static server */
        if (!_debugFetch) return Promise.reject(new Error("no fetch"));
        if (u.indexOf("http") !== 0 || u.indexOf(location.origin) === 0) return _debugFetch(url, opts);
        /* the provider's asset tables come from the copies bundled beside this page */
        if (u.indexOf("/assets/heroes") >= 0) return _debugFetch("assets/heroes.json");
        if (u.indexOf("/assets/items") >= 0) return _debugFetch("assets/items.json");
        if (u.indexOf("/assets/map") >= 0) return _debugFetch("assets/map.json");
        /* the box: never started, never asked. /seen answers `cached` so no wait starts; /status says ready */
        if (u.indexOf("/seen") >= 0) return Promise.resolve(new Response(null, { status: 204,
          headers: { "x-poststats": "cached", "access-control-expose-headers": "x-poststats, x-poststats-token" } }));
        if (u.indexOf("/status") >= 0) return Promise.resolve(new Response(JSON.stringify({ state: "ready", quota: { open: true } }),
          { status: 200, headers: { "content-type": "application/json", "access-control-expose-headers": "x-poststats" } }));
        if (u.indexOf("metadata.json") >= 0) return Promise.resolve(new Response("{}",
          { status: 200, headers: { "content-type": "application/json" } }));
        /* provider match data and the public archive: refused — the fixture document is the only record */
        dbgLog("fetch blocked (zero network): " + u.slice(0, 90));
        return Promise.resolve(new Response("debug mode: no network", { status: 404 }));
      } catch (e) {
        return Promise.resolve(new Response("debug mode", { status: 404 }));
      }
    };
  }

  /* NOTHING MAY FAIL SILENTLY. A script-level error used to leave a page that looked half-built: the header's own
     defaults, an empty map, no card saying why. This puts the fault in the header instead, in the page's own voice,
     and keeps the rest of the document readable - a reader can then reload, and we can see what broke. */
  window.addEventListener("error", function(e){
    var el = document.getElementById("matchLine");
    if (!el) return;
    el.textContent = "page error: " + ((e && (e.message || e.error)) || "unknown");
    el.title = (e && e.filename ? e.filename + ":" + e.lineno : "") + "\n" + ((e && e.error && e.error.stack) || "");
  });

  /* ONE delegated click for both views, on the document, and it looks its targets up AT CLICK TIME.
     That is deliberate: a listener bound straight onto `#views button` only exists if the statement that binds it is
     reached, and one uncaught error earlier in this block — or a page served from a half-written save, which is what a
     header with these buttons and no script at all looks like — leaves a button that hovers (`:hover` is CSS) but never
     moves `.on` (that needs this code). Delegation has nothing to attach to but the document, and nothing to miss. */
  document.addEventListener("click", function(ev){
    var t = ev.target;
    if (!t || !t.closest) return;
    // the header's five, and the Career row that now lives behind the hamburger: one selector, one handler, so a view
    // cannot be reachable by a button that does nothing
    var viewBtn = t.closest("#views button, #hub [data-v]");
    if (viewBtn){
      if (viewBtn.closest("#hub")) hubOpen(false);
      setView(viewBtn.getAttribute("data-v"));
      return;
    }
    var card = t.closest("#bcols .pc");
    if (!card) return;
    var i = Number(card.getAttribute("data-i"));
    if (!isFinite(i)) return;
    sel = i;
    setView("map");
  });

  var DURATION = 2700, COLUMNS = 40, HEAT_COLS = 20;
  var clockT = 0, playing = true, speed = 1, heatOn = false, teamFilter = 0, sel = null;
  // the two players a VS panel compares. Indices into players[], like sel, so a match switch resets all three
  // together and nothing keeps pointing into the last match's roster.
  var VS = { a: null, b: null };
  /* TEAM vs TEAM, on the same rows. Every number is computed by vsNum either way, so a team total is literally the six
     players added up rather than a second implementation that could disagree with the first. Souls per minute adds up
     too: six players' souls per minute is the team's. A stat one player does not have at this second (a -1) is left out
     of the sum instead of dragging it down. */
  var VSMODE_KEY = CACHE_PREFIX + "vsmode";
  var VSMODE = (function(){
    var v = "";
    try { v = localStorage.getItem(VSMODE_KEY) || ""; } catch (e) { v = ""; }
    return v === "team" ? "team" : "player";
  })();
  function vsSideVal(side, k, t){
    var pair = vsPair(), p = side === "a" ? pair.a : pair.b;
    if (VSMODE !== "team") return vsNum(p, k, t);
    var team = p ? p.team : (side === "a" ? 1 : 2), sum = 0, any = false;
    players.forEach(function(q){
      if (!q || q.team !== team) return;
      var v = vsNum(q, k, t);
      if (v < 0) return;
      any = true;
      sum += v;
    });
    return any ? sum : -1;
  }
  function paintVsMode(){
    var btn = document.getElementById("vsModeBtn"), menu = document.getElementById("vsModeMenu");
    if (btn) btn.textContent = VSMODE === "team" ? "team vs team" : "two players";
    if (menu) Array.prototype.forEach.call(menu.querySelectorAll("button"), function(b){
      b.classList.toggle("on", b.getAttribute("data-vm") === VSMODE);
    });
    var note = document.getElementById("vsNote");
    if (note) note.textContent = VSMODE === "team"
      ? "each side is its team added up \u00b7 the same rows, computed by the same code"
      : "pick one on each side \u00b7 the timeline under this panel draws the gap between them";
  }
  (function(){
    var btn = document.getElementById("vsModeBtn"), menu = document.getElementById("vsModeMenu");
    if (!btn || !menu) return;
    btn.addEventListener("click", function(){
      var open = menu.classList.toggle("on");
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    });
    menu.addEventListener("click", function(ev){
      var b = ev.target;
      while (b && b !== menu && b.tagName !== "BUTTON") b = b.parentNode;
      if (!b || b === menu) return;
      VSMODE = b.getAttribute("data-vm") === "team" ? "team" : "player";
      try { localStorage.setItem(VSMODE_KEY, VSMODE); } catch (e) { /* no store */ }
      menu.classList.remove("on");
      paintVsMode();
      renderVS();
    });
    document.addEventListener("click", function(ev){
      if (!menu.classList.contains("on")) return;
      var wrap = document.getElementById("vsModeWrap");
      if (wrap && wrap.contains(ev.target)) return;
      menu.classList.remove("on");
    });
    paintVsMode();
  })();
  /* WHO "YOU" IS. Named by account id, which is what the record carries per match (slot 5, 7, 9 or 11 on this
     account depending on the game). It arrives in the hash once - from the pak, or from a link, or from the Settings
     row - and is then kept in this browser so every panel can open on you without being told again. -1 means
     nobody was named, and then nothing claims to be "you". */
  /* The seed is this machine's account id, and it is here because an account id is not a secret - it is carried in
     every public match record, which is the only place the page can learn it from. A value stored in this browser wins
     over the seed, and Settings can clear both: with nothing set, no player is marked as "you" and nothing pretends. */
  var YOU_SEED = "417558716";
  var YOU_ID = (function(){
    try { var v = localStorage.getItem("ps2d:you"); if (v) return String(v); } catch (e) { /* no store */ }
    return YOU_SEED;
  })();
  var YOU = null;
  var hoverCol = -1, last = 0;

  /* presentation numbers the menu exposes */
  var TRAIL_LEN = 30, TRAIL_STEP = 1, TRAIL_W = 2.4, DEATH_LINGER = 30;
  /* Two sizes the map used to hard-code: the radius of a trooper dot, and a multiplier on the player marker. */
  var MINION_R = 1.9, MARK_SCALE = 1;
  /* Between two samples or on them. On, the marker glides and a trooper dot slides to its next sighting; off, both
     sit on the sample the record actually carries and step once a second. Off is the honest picture of a 1 Hz feed,
     on is the readable one, and a reader should be able to say which they are looking at. */
  var INTERP = true;
  var NUM_VALUES = { TRAIL_LEN:30, TRAIL_STEP:1, TRAIL_W:2.4, DEATH_LINGER:30, MINION_R:1.9, MARK_SCALE:1 };
  /* ---------------- the map settings, which used to reset on every launch ----------------
     The panel is recreated from nothing each time it opens, so anything the reader changed was gone by the next match:
     the four layer switches, the heat layer, the art mode and the four trail numbers. Calibration already survived in
     `ps2d:cal`, so this is one more key rather than a new idea: read once at boot, written after any click in the
     settings menu (one delegated handler, so a row added later is persisted without remembering to wire it). */
  var UIX_KEY = CACHE_PREFIX + "ui";
  var UIX = (function(){
    try { return JSON.parse(localStorage.getItem(UIX_KEY) || "null"); } catch (e) { return null; }
  })();
  function uixSnapshot(){
    var layers = {};
    Array.prototype.forEach.call(document.querySelectorAll(".sw[data-layer]"), function(sw){
      layers[sw.dataset.layer] = sw.classList.contains("on");
    });
    return { heat: !!heatOn, layers: layers, art: artMode || "", ease: !!VEIL_EASE,
             nums: { TRAIL_LEN: TRAIL_LEN, TRAIL_STEP: TRAIL_STEP, TRAIL_W: TRAIL_W, DEATH_LINGER: DEATH_LINGER,
                     MINION_R: MINION_R, MARK_SCALE: MARK_SCALE } };
  }
  function uixSave(){
    try { localStorage.setItem(UIX_KEY, JSON.stringify(uixSnapshot())); } catch (e) { /* no store */ }
  }
  function uixApply(){
    var u = UIX;
    if (!u) return;
    if (u.nums){
      Object.keys(u.nums).forEach(function(k){
        var v = Number(u.nums[k]);
        if (!isFinite(v) || !NUM_SPEC[k]) return;
        NUM_VALUES[k] = v;
        NUM_SPEC[k].apply(v);
        var out = document.querySelector('.step[data-num="' + k + '"] b');
        if (out) out.textContent = NUM_SPEC[k].fmt(v);
      });
    }
    if (u.art) setArtMode(u.art);
    if (u.ease !== undefined){
      VEIL_EASE = u.ease !== false;
      var swVeil = document.getElementById("swVeil");
      if (swVeil) swVeil.classList.toggle("on", VEIL_EASE);
    }
    if (u.layers){
      Array.prototype.forEach.call(document.querySelectorAll(".sw[data-layer]"), function(sw){
        var want = !!u.layers[sw.dataset.layer];
        sw.classList.toggle("on", want);
        var g = document.getElementById(LAYERS[sw.dataset.layer]);
        if (g) g.style.display = want ? "" : "none";
      });
      paintCampKey();                           // the camps layer may have been on last time
      if (u.layers.season) seasonEnsure();      // it was on last time, so build it again
    }
    if (typeof u.heat === "boolean"){
      heatOn = u.heat;
      var mh = document.getElementById("menuHeat");
      if (mh) mh.classList.toggle("on", heatOn);
      heatSig = "";
      paintHeat();
    }
  }
  var NUM_SPEC = {
    TRAIL_LEN:    { min:30, max:900, step:1,   fmt:function(v){ return v + " s"; },          apply:function(v){ TRAIL_LEN = v; } },
    TRAIL_STEP:   { min:1,  max:60,  step:1,   fmt:function(v){ return v + " s"; },          apply:function(v){ TRAIL_STEP = v; } },
    TRAIL_W:      { min:1,  max:5,   step:0.2, fmt:function(v){ return v.toFixed(1) + " px"; }, apply:function(v){ TRAIL_W = v; } },
    DEATH_LINGER: { min:5,  max:60,  step:1,   fmt:function(v){ return v + " s"; },          apply:function(v){ DEATH_LINGER = v; } },
    /* The trooper dot's radius. The group is cached per game second, so a size change has to drop that cache or the
       next repaint of the same second would return early and keep the old circles. */
    MINION_R:     { min:0.8, max:5,  step:0.2, fmt:function(v){ return v.toFixed(1) + " px"; }, apply:function(v){ MINION_R = v; minionSig = ""; paintDemo(); } },
    /* A multiplier on the player marker, big one included: the ring, the nose, the health badge and the portrait are
       all sized from --mark / --mark-big in the sheet, so one variable moves the whole marker rather than a piece. */
    MARK_SCALE:   { min:0.6, max:2,  step:0.1, fmt:function(v){ return "\u00d7" + v.toFixed(1); }, apply:function(v){ MARK_SCALE = v;
                     document.documentElement.style.setProperty("--mark-scale", String(v)); } }
  };

  /* ---------------- the real data: api.deadlock-api.com ----------------
     Nothing below invents a number. The two endpoints answer with `access-control-allow-origin: *`, so the
     page fetches them itself: no proxy, no base64, no title-channel chunking.

     THE PROJECTION is the one proved against 911 published pairs in docs/FINDINGS.md §8: world ±10752 maps
     onto the map image edge to edge, world Y is flipped against image rows. This page draws in a 0..1000
     plot, so plotX/plotY are that projection scaled by 1000 — and no code here measures a box to work out
     where the map is. `/v1/assets/map` also publishes `left_relative`/`top_relative` for objectives, camps
     and entities, which is the same u,v; those are used directly where they exist.

     DEAD SAMPLES ARE NOT PLACES. `match_paths` parks a dead player at its own quantisation box corner, so a
     carrier-forward replaces them (the marker hides itself while health is 0) and deaths come from
     `death_details[].death_pos`, which is full precision. */
  var players = [], deaths = [], EVENTS = [], OBJECTIVES = [], HERO_NAME = {}, HERO_ICON = {}, HERO_CARD = {};
  /* SQUARE ART, FOR SQUARE CARDS. `HERO_ICON` is the minimap icon — 50x50 — and it was what a 112px card in the
     opening wheel was drawing: a 2.2x upscale of the smallest hero art Valve ships, which is why the owner called the
     wheel's faces low quality. `HERO_SQ` is a 280x280 square cut from the official 280x380 card, shipped beside this
     page in `img/heroes/<id>_sq.webp` (tools/hero_squares.py in the mod repository cuts them, once); `HERO_MED` is the
     assets API's own `icon_image_small`, 128x128, and is what a miss falls back to before the minimap icon. Keyed by
     hero id, because the codenames in the URLs cannot be derived from a name — Infernus is `inferno`. */
  var HERO_SQ = {}, HERO_MED = {}, FACE_FB = {}, HERO_ID = {};   // FACE_FB: square url -> the 128px square to fall back to
  // /v1/assets/items, keyed by the class_name the damage matrix uses: the damage sources that resolve to a real
  // item or ability (125 of the 165 names in a real match do) get their own icon; the generic ones do not.
  // ALSO KEYED BY ITEM ID, because a match's builds and its damage rows name items by NUMBER and never by class_name:
  // one table, two keys, so the damage rows' chips and a purchase slot read the same art.
  // AND KEYED BY IMAGE-NAME STEM (ITEM_BY_STEM): a v4 board row may name an item by its art's name instead of a
  // number, because the scoreboard's item icons expose no numeric id on current clients. absorbItems fills it from
  // the same provider list, keyed by class_name and by the image file's basename; the entry it resolves to carries
  // the numeric id, which is what finds the same-origin art.
  var ITEM_ICON = {}, ITEM_NAME = {}, ITEM_BY_ID = {}, ITEM_ID_OF = {}, ITEM_BY_STEM = {}, DMG = null, MID_BOSS = [];
  /* THE ART BESIDE THE PAGE, BY ITEM ID. `assets/item_icons.json` is a manifest written once from the game install
     (`assets/item_icons/<item_id>.webp`, the game's own mask painted in the slot's colour), and this is the table the
     page reads it into: an id in here has a coloured, same-origin file and is drawn as an <img>; an id that is not
     falls back to the provider's url, which is a greyscale mask and is drawn as a CSS mask. Same-origin matters: the
     art is then one fetch the page already knows how to make, with no second origin and no mask that can fail
     silently. */
  var ICON_TABLE = null, iconsAsked = null;
  /* THE COLOURED ART, WHEN IT IS THERE, COMES FIRST. `assets/item_art.json` is the same shape as the icon manifest
     above but holds the game's own artwork — 200x200, thousands of colours — where `item_icons.json` holds the white
     masks those icons were painted from. The owner's words, 2026-12-17: "the images should not have a tint ... just use
     the files that the game uses". So this table wins when it exists and the mask table is the fallback, which is why
     nothing had to be deleted to adopt it: a page whose art table is missing behaves exactly as it did before. */
  var ART_TABLE = null, artAsked = null;
  function itemLocal(id){
    if (id === undefined || id === null) return "";
    if (ART_TABLE && ART_TABLE[String(id)]) return ART_TABLE[String(id)];
    if (!ICON_TABLE) return "";
    var url = ICON_TABLE[String(id)];
    return url || "";
  }
  /* One request, beside the page, once. It is not an API url, so it does not go through getJSON: that path exists to
     answer provider urls from three shelves, and this file has exactly one home. A miss leaves ICON_TABLE null, which
     is the state the page was in before the file existed — every slot falls back — and it never retries. */
  function ensureItemIcons(){
    if (iconsAsked) return iconsAsked;
    iconsAsked = Promise.resolve().then(function(){
      return fetchIn(VENDORED.icons, {}, 6000, "the page's own item-icon manifest");
    }).then(function(r){ return r.ok ? r.json() : null; }).then(function(man){
      var icons = man && man.icons;
      if (icons && typeof icons === "object"){
        ICON_TABLE = icons;
        panesDirty();
        paintEvents();
        renderActiveView();          // every panel that draws an item, exactly as the item table repaints them
        return true;
      }
      return false;
    }).catch(function(){ return false; });
    /* AND THE COLOURED SET BEHIND IT. A separate request rather than a second key in one file, because the art is
       allowed to land later than the masks and a page must never wait on the better table to draw with the worse one. */
    iconsAsked.then(function(){ ensureItemArt(); });
    return iconsAsked;
  }
  function ensureItemArt(){
    if (artAsked) return artAsked;
    artAsked = fetchIn("assets/item_art.json?v=" + ASSET_V, {}, 6000, "the page's own item art")
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(man){
        var icons = man && man.icons;
        if (!icons || typeof icons !== "object") return false;
        ART_TABLE = icons;
        panesDirty();
        paintEvents();
        renderActiveView();
        return true;
      })
      .catch(function(){ return false; });
    return artAsked;
  }

  /* ---------------- what a neutral camp is worth ----------------
     /v1/assets/map publishes 51 camp slots with a `kind` (vault 11, strong 11, medium 25, weak 4) and a position, and
     nothing anywhere on this page says what one is worth. /v1/assets/npc-units does: 97 units, 48 with `gold_reward`,
     and the tier is named in `neutral_type` (measured 2026-12-17: NEUTRAL_NPC_WEAK "Gutter Ghoul I" 142 HP / 43 gold,
     NORMAL 354 / 85, STRONG 1 246 / 189, NEUTRAL_SINNERS_SACRIFICE 500 / 155).
     THE TIER IS THE JOIN, AND ONLY THE TIER. Fifteen units carry each of the three types — the same camp in three
     creature families (trooper, drain creature, rooftop pigeon) prices identically — so a camp is priced by its kind
     and never by a name this page would have to invent. `vault` is NOT mapped: no unit carries a vault type and
     `neutral_base` (89 gold, no type, no name) is not evidence, so a vault camp shows no price rather than a wrong one.
     Same shape as the item-icon manifest: one same-origin file, fetched once, no retry, and a miss leaves the page
     exactly as it was — circles, no price. */
  var NPC_UNITS = null, npcAsked = null;
  var CAMP_TIER = { weak: "weak", medium: "medium", strong: "strong" };
  function campPrice(kind){
    if (!NPC_UNITS || !NPC_UNITS.tiers) return null;
    var t = CAMP_TIER[kind];
    return t && NPC_UNITS.tiers[t] ? NPC_UNITS.tiers[t] : null;
  }
  function ensureNpcUnits(){
    if (npcAsked) return npcAsked;
    npcAsked = Promise.resolve().then(function(){
      return fetchIn(VENDORED.npc, {}, 6000, "the page's own camp prices");
    }).then(function(r){ return r.ok ? r.json() : null; }).then(function(doc){
      if (doc && doc.tiers && typeof doc.tiers === "object"){
        NPC_UNITS = doc;
        if (ASSET && ASSET.neutral_camps) drawCamps(ASSET.neutral_camps);   // the titles can be filled in now
        paintCampKey();
        return true;
      }
      return false;
    }).catch(function(){ return false; });
    return npcAsked;
  }
  /* WHAT A CAMP IS WORTH, IN WORDS. One sentence per tier, used for the circle's own <title> (which is also its
     accessible name) and for the key under the map — so hover, screen reader and legend cannot say different things. */
  function campWords(kind){
    var p = campPrice(kind);
    if (!p) return "";
    return p.name + " camp \u00b7 " + p.gold_reward + " gold \u00b7 " + thousands(p.max_health) + " HP";
  }
  /* THE KEY IS ONE LINE AND ONLY WHILE THE CAMPS LAYER IS ON, because the default map is not the place to price 51
     dots. It says the three tiers in the order the map's own kinds run, and its title spells them out. */
  function paintCampKey(){
    var el = document.getElementById("legendCamps");
    if (!el) return;
    /* ONE LINE, AND ONLY WHILE THE CAMPS LAYER IS ON: the prices are a property of the layer being drawn, and printed
       under a map with the layer off they would be a legend for nothing. The switch below calls this on every toggle. */
    var layer = document.querySelector('.sw[data-layer="camps"]');
    var kinds = ["weak", "medium", "strong"], bits = [], words = [];
    for (var i = 0; i < kinds.length; i++){
      var p = campPrice(kinds[i]);
      if (!p) continue;
      bits.push(p.gold_reward);
      words.push(campWords(kinds[i]));
    }
    if (!bits.length || !(layer && layer.classList.contains("on"))){
      el.classList.add("off");            // the same idiom the trooper and zip keys use: a legend entry that is not drawn
      el.textContent = "";
      el.title = "";
      return;
    }
    el.classList.remove("off");
    el.textContent = "Camps " + bits.join(" \u00b7 ") + " g";
    el.title = "What a neutral camp is worth, from /v1/assets/npc-units: " + words.join("; ") +
      ". A camp's tier comes from the map asset's own kind, and a vault camp is not priced because that route " +
      "publishes no vault unit.";
  }

  /* The item table, on first use. A kill row that resolves to a real ability needs it; nothing else does. It is one
     request through the same cached path as the other assets (so the local companion serves it too, and it is held for
     24 h), it is asked for once per page, and until it lands every kill row keeps the coarse type glyph it would fall
     back to anyway. When it arrives the rows are repainted in place: no placeholder, no spinner, no layout shift. */
  var itemsAsked = null;
  /* The provider's item art is a GREYSCALE MASK, not a picture: every icon in /v1/assets/items is an 8-bit
     luminance+alpha PNG (128 px, LA), and the game itself paints it in the colour of the item's shop category. So an
     <img> of it is a white silhouette on nothing, which is what a build row has been showing. The fix is the game's
     own: the mask becomes a CSS mask over a background of the slot's colour. The category is in the icon's own path
     (upgrades/mods_weapon, mods_armor, mods_tech, mods_utility), which is the only place it survives — the table
     publishes no slot field. */
  var TINT_SLOT = { mods_weapon: "#E58A00", mods_armor: "#69E799", mods_tech: "#CE90FF", mods_utility: "#AEAA94" };
  function iconTint(url, type){
    var m = /\/images\/upgrades\/(mods_[a-z]+)\//.exec(String(url || ""));
    if (m && TINT_SLOT[m[1]]) return TINT_SLOT[m[1]];
    return type === "ability" ? "#FFEFD7" : "rgba(255,239,215,.72)";
  }
  function absorbItems(items){
    ITEM_ICON = {}; ITEM_NAME = {}; ITEM_BY_ID = {}; ITEM_ID_OF = {}; ITEM_BY_STEM = {};
    /* TWO SHAPES, AND A STALE COPY IS THE LIKELY ONE. The table is a list today; a copy cached before that was an object
       keyed by id, and forEach on an object throws — which is silent, because ensureItems catches, and then every build
       row draws invisible placeholders and looks broken. Accept both, and if neither yields anything, drop the cache so
       the next load asks again instead of serving the same nothing for a day. */
    var list = items;
    if (list && !Array.isArray(list) && typeof list === "object"){
      list = Object.keys(list).map(function(k){
        var v = list[k];
        if (v && typeof v === "object"){ return v; }
        return null;
      }).filter(function(v){ return !!v; });
    }
    (Array.isArray(list) ? list : []).forEach(function(it){
      if (!it) return;
      if (it.class_name && it.image_webp) ITEM_ICON[it.class_name] = imgSrc(it.image_webp);
      if (it.class_name && it.name) ITEM_NAME[it.class_name] = it.name;
      // and the other way round: a damage source carries only a class_name, and the coloured art is keyed by the number
      if (it.class_name && it.id !== undefined && it.id !== null) ITEM_ID_OF[it.class_name] = it.id;
      // a match's builds and its ability_stats name items by NUMBER, not by class_name: this is the only way to put a
      // name or an icon on one
      if (it.id !== undefined && it.id !== null){
        // the same url under the number as under the class name, so one lookup answers both ways round
        if (it.image_webp) ITEM_ICON[String(it.id)] = imgSrc(it.image_webp);
        // the type comes along because a card splits its purchases: an "ability" is an ability upgrade bought at a
        // time, an "upgrade" (and a "weapon", if a patch ever puts one in a build) is an item in the build
        var icon = imgSrc(it.image || it.image_webp || "");
        ITEM_BY_ID[it.id] = { id: it.id, name: it.name || "", icon: icon, type: it.type || "",
          tint: iconTint(icon, it.type || "") };
      }
      /* THE IMAGE-NAME STEM, for v4 board rows that name an item by its art instead of a numeric id. The same-origin
         manifests key by numeric id only (checked: every key in assets/item_art.json and assets/item_icons.json is
         digits, every file <id>.webp), so a stem cannot resolve through them directly — it resolves here, through
         the provider's own list, to the item's entry and its numeric id, and that id then finds the same-origin art
         via itemLocal. Both the class name and the image file's basename (extension stripped) are keys, because a
         capture may carry either; keys are lowercased here and at lookup. Several list rows can share one image
         (many abilities point at weapon_damage), so the last row wins a key — the art is the same either way. A list
         row with no id still gets an entry, so its name and mask art resolve even when no number exists. */
      var stemEntry = (it.id !== undefined && it.id !== null) ? ITEM_BY_ID[it.id] : null;
      if (!stemEntry && (it.class_name || it.image_webp || it.image)){
        var icon0 = imgSrc(it.image || it.image_webp || "");
        stemEntry = { id: null, name: it.name || it.class_name || "", icon: icon0, type: it.type || "",
          tint: iconTint(icon0, it.type || "") };
      }
      if (stemEntry){
        if (it.class_name) ITEM_BY_STEM[String(it.class_name).toLowerCase()] = stemEntry;
        var sm = /\/([^\/.?]+)\.(?:webp|png|jpe?g|svg)(?:[?#].*)?$/i.exec(String(it.image_webp || it.image || ""));
        if (sm) ITEM_BY_STEM[sm[1].toLowerCase()] = stemEntry;
      }
    });
    if (!Object.keys(ITEM_BY_ID).length){
      try { localStorage.removeItem(CACHE_PREFIX + API + "/assets/items"); } catch (e) { /* no store */ }
      if (!itemsAsked2){ itemsAsked2 = true; setTimeout(function(){ itemsAsked = false; ensureItems(); }, 1200); }
    }
  }
  var itemsAsked2 = false;
  function ensureItems(){
    // the two tables are asked for together and repaint themselves: the names and the fallback art come from the
    // provider, the coloured art comes from beside the page, and either can land first
    ensureItemIcons();
    if (itemsAsked) return itemsAsked;
    // One macrotask later, so the frame that first asked is drawn with the glyphs it already had and the request never
    // stands between the reader and the map. The order is what matters: three documents for a cold open, then this.
    itemsAsked = new Promise(function(resolve){ setTimeout(resolve, 0); }).then(function(){
      return getJSON(API + "/assets/items", TTL_ASSET);
    }).then(function(list){
      absorbItems(list);
      panesDirty();                        // the icons land after the first paint, so no pane may skip this frame
      paintEvents();                       // the rows that wanted an icon upgrade here, in place
      /* EVERY PANEL THAT DRAWS AN ITEM, not just the board. The dossier, the scoreboard and VS were drawn before this
         table landed and kept their placeholders for ever, which is what "the build items dont work" looked like on the
         Player tab: twenty-two empty squares and no icon in sight. */
      renderActiveView();
      return true;
    }).catch(function(){ return false; });
    return itemsAsked;
  }
  // objectives the map asset has no position for: listed, never placed
  var OBJ_OFFMAP = [], OBJ_BY_KEY = {}, STRUCT_KEYS = { 1: [], 2: [] };
  // per-column series, filled in loadMatch from worthAt and the death list
  var COL_T = [], SERIES = { w1:[], w2:[], lead:[], k1:[], k2:[], d1:[], d2:[] };
  var MATCH = { id:"", loaded:false, why:"" }, ASSET = null, MI = null;
  /* WHERE THE MATCH CAME FROM: the companion's metadata document, or the replay's own scoreboard when there is no
     document. Said out loud in the header, because a match drawn from a replay carries no winner, no team score and no
     damage matrix — a reader who is not told reads those absences as faults. */
  var MATCH_SOURCE = "";


  // THE PROVIDER IS NOT FREE. deadlock-api rate-limits per IP, and a page that refetches 1.3 MB of metadata plus a
  // 1.2 MB hero table every time it is opened spends that budget on nothing. Assets barely change (a hero icon, the
  // map art) and a match's metadata never does, so both are cached in localStorage with a TTL. A cache miss, a quota
  // error or a corrupt entry falls through to the network: the cache can cost a request, never a picture.
  var CACHE_PREFIX = "ps2d:";
  function cacheGet(key, ttlMs){
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return null;
      var hit = JSON.parse(raw);
      if (!hit || typeof hit.t !== "number" || !hit.d) return null;
      if (Date.now() - hit.t > ttlMs) return null;
      return hit.d;
    } catch (e) { return null; }
  }
  function cachePut(key, data){
    try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), d: data })); } catch (e) { /* quota: no cache */ }
  }

  /* ---------------- the second shelf ----------------
     ONE MATCH'S DOCUMENT DOES NOT FIT IN THE FIRST ONE. `localStorage` is about 5 MB and a match's record is 1.4 MB
     as JSON, so `cachePut` above holds two or three matches and then every write throws into the catch it was
     written with: the cache goes quiet, no error reaches anyone, and the next open fetches the same document again.
     The panel's CEF also has IndexedDB — measured in game, `storage probe … idb=yes` — and its budget is the disk
     rather than a fixed 5 MB, so a document too big for the first shelf is kept here under the same key.

     The contract above is unchanged and it is the whole design: a miss, an error, or a panel with no IndexedDB falls
     through to the network, and the cache can cost a request but never a picture. The 250 ms ceiling is the safety
     argument — a slow or wedged database answers "no" instead of holding a paint. A document lives on exactly one
     shelf, chosen by its size, so there is never a second copy to argue about which one answered. */
  var IDB_NAME = "ps2d-docs", IDB_STORE = "kv";
  var IDB_INDEX = "ps2d:index";         // which documents this shelf holds, newest first
  var IDB_KEEP = 24;                    // matches kept here; the oldest is dropped past this
  var IDB_MIN_CHARS = 200000;           // smaller than this and the first shelf is enough
  var IDB_WAIT_MS = 250;
  var idbHandle = null;                 // Promise<IDBDatabase|false>, resolved once per document

  function idbOpen(){
    if (idbHandle) return idbHandle;
    idbHandle = new Promise(function(resolve){
      var done = false;
      function no(){ if (!done){ done = true; resolve(false); } }
      try {
        if (!window.indexedDB){ no(); return; }
        var req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = function(){ try { req.result.createObjectStore(IDB_STORE); } catch (e) { /* already there */ } };
        req.onsuccess = function(){ if (!done){ done = true; resolve(req.result); } };
        req.onerror = no;
        req.onblocked = no;
        setTimeout(no, IDB_WAIT_MS);
      } catch (e) { no(); }
    });
    return idbHandle;
  }

  // One document, or null: never rejects, never waits longer than IDB_WAIT_MS.
  function idbRead(key, ttlMs){
    var patience = new Promise(function(resolve){ setTimeout(function(){ resolve(null); }, IDB_WAIT_MS); });
    var real = idbOpen().then(function(db){
      if (!db) return null;
      return new Promise(function(resolve){
        try {
          var got = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(key);
          got.onsuccess = function(){
            var hit = got.result;
            if (!hit || typeof hit.t !== "number" || typeof hit.x !== "string"){ resolve(null); return; }
            if (Date.now() - hit.t > ttlMs){ resolve(null); return; }
            try { var doc = JSON.parse(hit.x); resolve(doc && doc.d ? doc.d : null); }
            catch (e) { resolve(null); }       // a half-written record is a miss, not a fault
          };
          got.onerror = function(){ resolve(null); };
        } catch (e) { resolve(null); }
      });
    });
    return Promise.race([real, patience]);
  }

  // Store one document and keep the index honest. Fire and forget: a write is never worth a frame.
  function idbWrite(key, text){
    idbOpen().then(function(db){
      if (!db) return;
      try {
        var store = db.transaction(IDB_STORE, "readwrite").objectStore(IDB_STORE);
        store.put({ t: Date.now(), x: text }, key);
        var held = store.get(IDB_INDEX);
        held.onsuccess = function(){
          var list = Array.isArray(held.result) ? held.result : [], next = [];
          for (var i = 0; i < list.length; i++) if (list[i] && list[i].k !== key) next.push(list[i]);
          next.unshift({ k: key, t: Date.now(), b: text.length });
          // Oldest first: the index is newest-first, so everything past IDB_KEEP goes.
          for (var j = IDB_KEEP; j < next.length; j++){ try { store["delete"](next[j].k); } catch (e) { /* gone */ } }
          store.put(next.slice(0, IDB_KEEP), IDB_INDEX);
        };
      } catch (e) { /* no shelf: the network is the cache */ }
    });
  }

  // Take one document off the second shelf, for the case where it has shrunk back under the first one's weight.
  function idbDrop(key){
    idbOpen().then(function(db){
      if (!db) return;
      try {
        var store = db.transaction(IDB_STORE, "readwrite").objectStore(IDB_STORE);
        store["delete"](key);
        var held = store.get(IDB_INDEX);
        held.onsuccess = function(){
          var list = Array.isArray(held.result) ? held.result : [], next = [];
          for (var i = 0; i < list.length; i++) if (list[i] && list[i].k !== key) next.push(list[i]);
          store.put(next, IDB_INDEX);
        };
      } catch (e) { /* no shelf */ }
    });
  }

  /* Where a document is written, decided once by its size: the shelf that fits it, and no copy on the other. */
  function cacheRemember(key, data){
    var text;
    try { text = JSON.stringify({ t: Date.now(), d: data }); } catch (e) { return; }
    if (text.length < IDB_MIN_CHARS){
      try { localStorage.setItem(key, text); } catch (e) { /* quota: no cache */ }
      idbDrop(key);
      return;
    }
    try { localStorage.removeItem(key); } catch (e) { /* no store */ }
    idbWrite(key, text);
  }
  /* ---------------- who these people are ----------------
     The match record carries no player name, only an `account_id`: a hero name is all the record has to call somebody.
     The local companion resolves ids in ONE batched call (/players?ids=…), caches them for a week and answers an
     unknown id in `missing` rather than inventing one. What this page learns is persisted under its own key with the
     same 7-day TTL, merged rather than replaced, so a browser without the companion keeps the names it has seen.
     NO PROVIDER CALL IS MADE FOR A NAME, ever: spending a three-an-hour window on cosmetics before the map has drawn
     is the wrong trade, so with no companion this asks nobody and the second line simply does not appear. */
  var NAMES_STORE = CACHE_PREFIX + "names", NAMES_TTL = 7 * 24 * 3600 * 1000;
  var NAMES = (function(){
    var stored = cacheGet(NAMES_STORE, NAMES_TTL), out = {};
    if (stored && typeof stored === "object"){
      for (var k in stored){
        if (!Object.prototype.hasOwnProperty.call(stored, k)) continue;
        if (typeof stored[k] === "string" && stored[k]) out[k] = stored[k];
      }
    }
    return out;
  })();
  function nameOf(p){
    var k = (p && p.account !== undefined && p.account !== null) ? String(p.account) : "";
    return k && Object.prototype.hasOwnProperty.call(NAMES, k) ? NAMES[k] : "";
  }
  /* hero first, the player's own name after it: the hero is what the game calls a player during a match, so it stays
     the label and the account name only joins the line that has room for it. */
  function whoTitle(p){
    if (!p) return "?";
    var n = nameOf(p);
    return p.hero + (n ? " \u00b7 " + n : "");
  }
  /* ---------------- the replay's own names ----------------
     THE PROVIDER WAS NEVER NEEDED FOR THIS ONE. The replay's `userinfo` string table decodes as `CMsgPlayerInfo` — a
     `personaname` and a SteamID per player — and the companion already reads it for the `items` family, so the twelve
     names are in the file the page has just parsed. The companion publishes them in the demo index beside `cell`/`off`
     (`players: [{slot, account, name}]`), which is why this reads them here and not out of an artifact.

     WHY A REPLAY NAME WINS. It is the name the player was wearing in this match; the provider's is whatever it indexed
     some time later, and a lookup that failed or answered 404 is why a blank line used to be the whole roster. So a
     replay name is written over whatever the store held, and `NAME_SRC` remembers which accounts came from the file so
     the header does not credit the provider for a name the replay gave. The provider stays the fallback for a match
     with no local record — that is the `if (!NAMES[steamKey])` in the document path, untouched.

     NOT PERSISTED, deliberately: the names re-arrive with the match's index on every load (a few hundred bytes on
     loopback, or the picked files), so there is no second copy to go stale in this browser's storage. */
  var NAME_SRC = {}, NAMES_REPLAY = 0;
  function namesFromReplay(man){
    var list = (man && man.players) ? man.players : [], used = 0;
    for (var i = 0; i < list.length; i++){
      var p = list[i];
      if (!p) continue;
      var k = (p.account === undefined || p.account === null) ? "" : String(p.account);
      var nm = (typeof p.name === "string") ? p.name : "";
      // an empty name and account 0 are the companion saying "nobody", not a player called nothing
      if (!k || k === "0" || !nm) continue;
      if (NAMES[k] !== nm){ NAMES[k] = nm; used++; }
      NAME_SRC[k] = "replay";
      // both stores: `nameOf()` reads NAMES, the avatar chips read AV.name — seeding one leaves the other blank
      var rec = AV[k] || {};
      if (rec.name !== nm){ rec.name = nm; AV[k] = rec; }
    }
    if (used) NAMES_REPLAY += used;
    return used;
  }
  /* The sentence the header owes when the names did not come from the provider. Empty when they did. */
  function nameSourceNote(){
    if (!NAMES_REPLAY) return "";
    return " The account names are the replay's own `userinfo` string table — the names the players were using in " +
      "this match — not `/players/steam` and not a captured document.";
  }
  /* Appended, and only once: the header is written before the index lands on some paths and after it on others, so
     this is called from both places rather than being reordered. */
  function paintNameSource(){
    var src = document.getElementById("srcLine"), note = nameSourceNote();
    if (!src || !note) return;
    var title = String(src.title || "");
    if (title.indexOf("`userinfo` string table") >= 0) return;
    src.title = title + note;
  }

  function fetchNames(){
    // SCREENSHOT BUILD ONLY: names of the other eleven players are their data, not mine, and a store listing is
    // not the place to publish them. Everything else is the shipped page, byte for byte.
    return Promise.resolve(false);
    if (!LOCAL.ok || !players.length) return Promise.resolve(false);
    var ids = [], seen = {};
    players.forEach(function(p){
      var a = p.account;
      if (a === undefined || a === null || a === "") return;
      var k = String(a);
      if (seen[k]) return;
      seen[k] = 1;
      if (NAMES[k]) return;                     // already known here: do not spend the call on it
      ids.push(encodeURIComponent(k));
    });
    if (!ids.length) return Promise.resolve(false);        // nothing to ask: not even a request
    return fetchIn(LOCAL_BASE + "/players?ids=" + ids.join(","), { mode: "cors", cache: "no-store" }, 8000,
      "the local companion").then(function(r){
      return r.ok ? r.json() : null;
    }).then(function(doc){
      var names = doc && doc.names, added = 0, k, v;
      if (names && typeof names === "object"){
        for (k in names){
          if (!Object.prototype.hasOwnProperty.call(names, k)) continue;
          v = names[k];
          if (typeof v !== "string") continue;  // missing / null / a number is not a name
          v = v.trim();
          if (!v) continue;                    // an empty answer stays an absent line, never a blank one
          if (NAMES[k] !== v){ NAMES[k] = v; added++; }
        }
      }
      if (added){
        cachePut(NAMES_STORE, NAMES);          // merged, so a name once learned is kept
        namesArrived();
      }
      return added > 0;
    }).catch(function(){ return false; });      // a name is decoration: its absence changes nothing on screen
  }
  /* Late names repaint only what shows them; nothing is rebuilt that does not carry one. */
  function namesArrived(){
    if (!players.length) return;
    panesDirty();                          // a name is drawn by the feed, the net pane and the stats pane
    buildMarkers();
    paintMarkers();
    paintStats();
    paintEvents();
    if (VIEW === "board") renderBoard();
  }

  /* ---------------- the local companion ----------------
     A helper on loopback that archives the provider's answers for each match, so a match you have opened once opens
     with no network at all, and a match the provider has not ingested yet can still draw if the helper got it first.
     It is entirely optional: every path below falls through to api.deadlock-api.com, which stays the only source
     this page requires. The probe is one request with an immediate answer — a refused connection on 127.0.0.1
     fails at once, it does not wait for a timeout — and it never blocks a render. */
  var LOCAL_BASE = "http://127.0.0.1:47615";
  /* THE PUBLIC HELPER, for every reader who is not the person running one on their own PC. Same contract, same routes,
     a different address: a match anyone opens is parsed on that box, so a reader with the pak and nothing installed
     still gets the trooper layer, the fog, the ziplines, the kill feed and the names. Empty string = no public source,
     which is exactly what this page did before it existed. Set it to the deployed helper's origin, no trailing slash
     (`docs/PUBLIC_HELPER.md` in DeadLockMods is where that box comes from). */
  var PUBLIC_BASES = ["https://2d-poststats.fly.dev", "https://2d-poststats-2.fly.dev"];
  /* Round-robin between the two public boxes so each reader's requests spread across both IPs,
     doubling the provider quota (2/hour per IP -> 4/hour total). localStorage remembers which box
     was used last; this load picks the other one. Falls back to random if storage is unavailable.
     If the preferred box is down, probeOnce() below fails over to the other automatically. */
  var PUBLIC_BASE = (function(){
    try {
      var last = localStorage.getItem("ps2d_box") || "0";
      var next = last === "0" ? "1" : "0";
      localStorage.setItem("ps2d_box", next);
      return PUBLIC_BASES[parseInt(next, 10)];
    } catch (e) {
      return PUBLIC_BASES[Math.floor(Math.random() * PUBLIC_BASES.length)];
    }
  })();
  // `home` says whether the base in use is the loopback one, because the header's sentence differs: "on this machine"
  // and "on the box that parses for everyone" are different claims and only one of them is true at a time.
  // `state` is what `/seen` said about this match: `fetching`, `cached` or `waiting`, read from the helper's own
  // `x-poststats` header. That is the only way to tell "no demo exists" from "its replay is downloading right now",
  // and the two deserve different sentences.
  var LOCAL = { ok: false, why: "not asked", root: "", until: 0, home: true, state: "" };

  /* ---------------- art goes through the helper ----------------
     Measured in the game's own CEF on 2026-12-14: every number, name and row this page draws arrives from the local
     helper over 127.0.0.1 and renders; every hero portrait, item icon and ability glyph is an <img> pointing at the
     provider's asset bucket on the open internet, and not one of them draws — the boxes are empty. The page's own
     document loads from github.io, so the surface itself is fine; what fails is art fetched from a second origin.
     One helper route fixes it: /img?u= answers with the same bytes over the same loopback, cached on disk, so a second
     open of a match costs nothing at all. When the helper is not running the URL is left alone, because a browser
     with an internet connection draws it perfectly well and this must not break that. */
  /* `?nolocal=1` turns the helper off for ART ONLY, which is how the two origins are compared in the same renderer.
     It exists because a mask-image that fails paints a solid block instead of nothing, so "no picture" and "no mask"
     look identical on screen: one URL flag is what tells them apart without guessing. */
  var ART_LOCAL = !/[?&]nolocal=1/.test(String(location.search || ""));
  /* A PLACE TO READ THE ART REPORT, because document.title is the page's own channel for the match id and anything
     written there is overwritten the moment a match lands. Shown only with `?art=1`, fixed over the header, and never
     part of the product: it exists so one screenshot answers a question that would otherwise be three guesses. */
  var ART_DEBUG = /[?&]art=1/.test(String(location.search || ""));
  var ART_LINES = [];
  function artLog(text){
    /* SILENT UNLESS ASKED. This diagnostic exists to be read with `&art=1`; the title channel it reports
       through is a shared one — the host logs every title a page sets — and reporting on every ordinary load
       buried the log in fourteen "art:" lines per open. The answer it was built for is recorded (a portrait
       loads through the helper at 184x184 and the same URL direct from Steam's CDN at 184x184, so the bytes
       arrive and paint), so it now speaks only when the flag asks it to. */
    if (!ART_DEBUG) return;
    ART_LINES.push(String(text));
    if (ART_LINES.length > 14) ART_LINES.shift();
    {
      var box = document.getElementById("artLog");
      if (!box){
        box = document.createElement("pre");
        box.id = "artLog";
        box.style.cssText = "position:fixed;right:8px;top:44px;z-index:8995;max-width:640px;margin:0;padding:8px 10px;" +
          "background:rgba(6,8,5,.94);color:#E8920C;font:10px/1.45 monospace;white-space:pre-wrap;border:1px solid #2a2f24";
        document.body.appendChild(box);
      }
      box.textContent = ART_LINES.join("\n");
    }
    try { document.title = "2DPS-ERROR: " + text; } catch (e) { /* no document */ }
  }
  function imgSrc(u){
    var s = String(u || "");
    if (!s || s.indexOf("http") !== 0) return s;
    if (!LOCAL.ok || !ART_LOCAL) return s;
    return LOCAL_BASE + "/img?u=" + encodeURIComponent(s);
  }

  /* AN IMAGE THAT STILL FAILS SAYS SO IN THE LOG. The panel cannot open a devtools console, so a broken <img> used to
     be a silent empty box. The helper's page-to-game channel is document.title, so one error handler names the URL
     that failed and the game's log keeps it. Nothing is retried and nothing is drawn differently. */
  try {
    document.addEventListener("error", function(e){
      var t = e && e.target;
      if (!t || String(t.tagName || "").toUpperCase() !== "IMG") return;
      var src = String(t.currentSrc || t.src || "");
      try { document.title = "2DPS-ERROR: image failed: " + src.slice(0, 180); } catch (x) { /* no document */ }
    }, true);
  } catch (e) { /* no document */ }

  /* ONE-SHOT ART DIAGNOSTIC, because the panel is the only renderer that matters and it has no console.
     Measured on the owner's screen twice (19:11 and 21:18): every figure, row and curve draws, every portrait and item
     icon does not, while the helper serves all thirteen images with no failure reported. Those two facts together say
     the bytes arrive and something between them and the pixel does not happen — an element that is never created, an
     image that decodes to nothing in this CEF, or a box with no size. It reports one line about the element and one
     about a fresh load of the same URL, 4 s and 5.5 s after a match is up, through the title channel the game logs.
     Deleted once the answer is known. */
  setTimeout(function(){
    var note = artLog;
    var all = document.querySelectorAll("img"), portraits = document.querySelectorAll(".av img");
    var first = portraits.length ? portraits[0] : null;
    if (!first){
      note("art: no .av img on the page at all (" + all.length + " <img> elements, " +
        document.querySelectorAll(".av").length + " .av boxes)");
      return;
    }
    var src = String(first.currentSrc || first.src || "");
    note("art: element src " + src.slice(0, 140));
    setTimeout(function(){
      var cs = null;
      try { cs = getComputedStyle(first); } catch (e) { cs = null; }
      note("art: element complete=" + first.complete + " natural=" + first.naturalWidth + "x" + first.naturalHeight +
        (cs ? " css=" + cs.width + "x" + cs.height + " opacity=" + cs.opacity + " display=" + cs.display : ""));
      // THREE PROBES, because three different faults look identical on screen and only one of them is the page's:
      //   loopback  — the helper's own URL, which is what the page asks for
      //   remote    — the same bytes straight from the provider's bucket, which is what a browser would use
      //   data      — the same bytes inline, which no origin or content-type rule can refuse
      // An image that decodes is `ok <w>x<h>`; one that does not is `FAILED`, and the pair says which rule is biting.
      function probe(label, url){
        try {
          var im = new Image();
          im.onload = function(){ note("art: " + label + " ok " + im.naturalWidth + "x" + im.naturalHeight); };
          im.onerror = function(){ note("art: " + label + " FAILED " + String(url).slice(0, 90)); };
          im.src = url;
        } catch (e) { note("art: " + label + " threw " + e); }
      }
      probe("loopback", src);
      var prefix = LOCAL_BASE + "/img?u=";
      var remote = src.indexOf(prefix) === 0 ? decodeURIComponent(src.slice(prefix.length)) : "";
      if (remote) probe("remote", remote);
      else note("art: the portrait is not going through the helper at all");
      if (remote) fetch(src, { mode: "cors", cache: "no-store" }).then(function(r){ return r.blob(); })
        .then(function(b){
          var fr = new FileReader();
          fr.onload = function(){ probe("data", String(fr.result)); };
          fr.onerror = function(){ note("art: data could not be read"); };
          fr.readAsDataURL(b);
        }).catch(function(e){ note("art: helper fetch failed " + e); });
    }, 1500);
  }, 4000);

  /* And the same question for the item slots: how many the two tables resolved, how many slots drew the page's own
     coloured file, how many fell back to the provider's mask, and how many are a bare placeholder. Three numbers, in
     that order, because "the icons do not render" has three different causes and only the split says which one.
     WHERE THE SLOTS ARE NOW. The build used to live in `.bk` under its own labelled row on the card; since the row
     change it lives in the scoreboard row's second line (`.pc.it .line2 .kit`) and the Player tab still has its own
     `.dkit`. The counters were left pointing at `.bk`, which existed nowhere, so `?art=1` reported 0/0/0 over a map
     full of icons — a diagnostic that says "nothing drawn" about every page is worse than no diagnostic. So both
     homes are counted, and the two that matter separately: the row is what the owner looks at, the card is the big
     view. `ph` counts the lettered box too (`kitPh` is a `.ph`), which is the case "the table knows this item and the
     file did not arrive" — the third number is "neither art nor a name", so it is counted on its own. */
  setTimeout(function(){
    var note = artLog;
    function slots(sel){
      var host = document.querySelectorAll(sel);
      var img = 0, mask = 0, none = 0, letter = 0;
      for (var i = 0; i < host.length; i++){
        img += host[i].querySelectorAll("img.it").length;
        mask += host[i].querySelectorAll("i.it").length;
        var ph = host[i].querySelectorAll(".ph");
        for (var j = 0; j < ph.length; j++){ if (ph[j].getAttribute("style")) letter++; else none++; }
      }
      return img + "/" + mask + "/" + none + (letter ? " (+" + letter + " lettered)" : "");
    }
    function slotsAll(){
      return "row " + slots(".pc.it .line2 .kit") + " \u00b7 card " + slots(".dkit");
    }
    try {
      note("items: before keys=" + Object.keys(ITEM_BY_ID).length + " asked=" + (itemsAsked ? "yes" : "no") +
        " local=" + (ICON_TABLE ? Object.keys(ICON_TABLE).length : "none") + " img/mask/ph=" + slotsAll());
    } catch (e) { return; }
    // THE LOAD ITSELF, REPORTED. If it resolves true and the table is still empty, absorbItems is the bug; if it
    // resolves false, the request is; and if the slots do not change, the repaint is.
    // WHAT THE PAGE ACTUALLY RECEIVES, asked fresh (ttl 0 defeats the store), because "ok" only means the promise
    // resolved — an object, a string or a stale copy all resolve too, and only the shape says which.
    getJSON(API + "/assets/items", 0).then(function(list){
      var shape = Array.isArray(list) ? "array[" + list.length + "]" : typeof list;
      var head = (Array.isArray(list) && list[0]) ? Object.keys(list[0]).slice(0, 7).join(",") : "-";
      var id0 = (Array.isArray(list) && list[0]) ? String(list[0].id) : "-";
      note("items: shape=" + shape + " keys0=" + head + " id0=" + id0 + " table=" + Object.keys(ITEM_BY_ID).length);
      absorbItems(list);
      note("items: after absorb table=" + Object.keys(ITEM_BY_ID).length + " local=" +
        (ICON_TABLE ? Object.keys(ICON_TABLE).length : "none") + " img/mask/ph=" + slotsAll());
    }).catch(function(e){ note("items: fetch threw " + e); });
  }, 8000);
  var SOURCE = { local: 0, api: 0, browser: 0, bundled: 0, store: 0 };
  /* The three documents this page can read without asking anybody, written beside it by tools/vendor-assets.mjs: the
     map whole, heroes and items as projections of the fields the page reads. Same origin, so no CORS, no preflight and
     no quota — and they are the third step of: local files first, then the provider. */
  // THE THREE TABLES CARRY THE SAME BUST AS THE SCRIPTS, because Pages serves every file with a ten-minute
  // max-age: a table refreshed on the origin is invisible to a panel that fetched it a minute ago, which is how a
  // published fix looked exactly like the bug it fixed. Moving this number with the scripts is what makes a
  // release a release.
  var ASSET_V = "196";   // 196: the item icon table went from 141 to 287 — the game's own masks, filled in
  var VENDORED = { map: "assets/map.json?v=" + ASSET_V, heroes: "assets/heroes.json?v=" + ASSET_V,
                   items: "assets/items.json?v=" + ASSET_V, icons: "assets/item_icons.json?v=" + ASSET_V,
                   npc: "assets/npc_units.json?v=" + ASSET_V,
                   /* THE RANK TIERS COME FROM THE SAME PLACE, so `getJSON(API + "/assets/ranks")` — which bundledPath
                      answers before it ever probes the companion — reads a file beside the page and the provider is
                      never asked for a document of twelve names. */
                   ranks: "assets/ranks.json?v=" + ASSET_V };
  function bundledPath(url){
    if (url.indexOf(API + "/assets/") !== 0) return "";
    return VENDORED[url.slice((API + "/assets/").length)] || "";
  }

  /* THE KEY IS THE READER'S. It is stored in this browser under its own key, sent as X-API-KEY to api.deadlock-api.com
     and to nothing else — never to the companion, never in a URL, never logged — and when it is empty nothing changes. */
  var KEY_STORE = CACHE_PREFIX + "key";
  function apiKey(){
    try { return String(localStorage.getItem(KEY_STORE) || ""); } catch (e) { return ""; }
  }
  function providerKey(url){
    var key = apiKey();
    return key && url.indexOf(API) === 0 ? { "X-API-KEY": key } : null;
  }
  // for the two demo-query calls, which are provider URLs by construction
  function withKey(headers){
    var out = {}, k;
    for (k in (headers || {})) if (Object.prototype.hasOwnProperty.call(headers, k)) out[k] = headers[k];
    var key = apiKey();
    if (key) out["X-API-KEY"] = key;
    return out;
  }
  var localProbe = null;
  /* ONE MISS WAS THE ANSWER FOR THE WHOLE SESSION, AND THAT WAS THE BUG. `localProbe` memoised a single /health, so a
     probe that missed once pinned `LOCAL.ok` to false: the header said NO SOURCE, `localUrl()` answered "" for every
     document, and the match fell through to the provider — which, rate-limited or 404, is a match that never draws. A
     reload re-probed and it worked instantly: the companion was healthy the whole time, so the miss was this page's.
     Two ordinary reasons for that miss: the helper is a per-user logon task that may still be starting, and the browser
     refuses loopback connections while a page is still loading.
     SO: THE FIRST ATTEMPT ANSWERS AS FAST AS IT ALWAYS DID, and a miss schedules three more at 250, 500 and 1000 ms.
     THE COST OF THAT, measured against a machine with NO companion at all: three extra fetch attempts and 1.75 s of
     timers, all of it AFTER this promise has already resolved `false`. Nothing awaits the retries — `loadMatch`,
     `getJSON` and the picker take the same provider path in the same time they took before — so the provider path
     cannot get slower because of this, and a page with nothing on loopback just makes three requests that are refused
     at once (a refused connection does not wait for the timeout).
     BOUNDED AND SILENT: four attempts, growing wait, no console output, and a failure still leaves the honest wording
     (`not running` / `answered, but not healthy`) that the header prints — a companion that is genuinely absent is
     reported as absent, not as a page still trying. */
  var LOCAL_PROBE_WAITS = [250, 500, 1000];
  /* ONE PROBE, TWO ADDRESSES. `probeAt` is the old `probeOnce` with the base as an argument; what changed is who it is
     asked about first. The loopback helper wins when it answers — it is the fastest thing there is, it needs no
     network, and it is the only source that can name a match the provider has never ingested — and when it does not,
     the public box is asked the same question. That box is where a reader who installed nothing gets the replay layers
     from, and a miss on both leaves the page on the provider path in exactly the time it took before. */
  function probeAt(base){
    return fetchIn(base + "/health", { mode: "cors", cache: "no-store" }, LOCAL_TIMEOUT_MS,
      LOCAL.home ? "the local companion" : "the public companion").then(function(r){
      return r.ok ? r.json() : null;
    }).then(function(h){
      LOCAL.ok = !!(h && h.ok);
      LOCAL.root = (h && h.cache && h.cache.root) || "";
      // The base that answered is the base every later read uses, in one assignment: `localUrl`, `probeLocal`,
      // `pingLocal`, `demoLoad` and `boardDocument` all build their URLs from this variable at call time.
      if (LOCAL.ok) LOCAL_BASE = base;
      LOCAL.why = LOCAL.ok ? "running" : "answered, but not healthy";
      // the helper's own gate, if it has one: seconds or milliseconds, and absent until it learns to report it
      LOCAL.until = 0;
      var gate = h && h.quota;
      if (gate && gate.until !== undefined && isFinite(+gate.until)){
        var until = +gate.until;
        if (until > 1e12) until = until / 1000;
        if (until * 1000 > Date.now()) LOCAL.until = Math.round(until);
      }
      if (LOCAL.ok) pingLocal();
      return LOCAL.ok;
    }).catch(function(){
      LOCAL.ok = false;
      LOCAL.why = "not running";
      return false;
    });
  }
  function probeOnce(){
    var home = LOCAL_BASE;
    LOCAL.home = true;
    return probeAt(home).then(function(ok){
      if (ok) return ok;
      LOCAL.home = false;
      if (!PUBLIC_BASE || PUBLIC_BASE === home) return ok;
      // Try the preferred public box first; if it is down, fail over to the other one.
      return probeAt(PUBLIC_BASE).then(function(ok2){
        if (ok2) return ok2;
        var other = null;
        for (var i = 0; i < PUBLIC_BASES.length; i++) {
          if (PUBLIC_BASES[i] !== PUBLIC_BASE && PUBLIC_BASES[i] !== home) { other = PUBLIC_BASES[i]; break; }
        }
        if (other) { PUBLIC_BASE = other; return probeAt(other); }
        return false;
      });
    });
  }
  /* The honest last word is the last attempt's, so the wording above is left exactly as it was. */
  function retryProbe(n){
    if (n > LOCAL_PROBE_WAITS.length) return;
    setTimeout(function(){
      probeOnce().then(function(ok){
        if (ok){ companionArrived(); return; }
        retryProbe(n + 1);
      });
    }, LOCAL_PROBE_WAITS[n - 1]);
  }
  /* A companion that answers on the second or third try is a companion this page has a record for, and the match on
     screen was drawn without one — so it is drawn again, which is exactly what the manual reload did. A match already
     drawn from the companion is left alone: a late probe cannot improve it, and reloading it would throw away the
     panel the reader is looking at. A picked file set needs no helper either. */
  function companionArrived(){
    var id = String(HASH.m || "").trim();
    if (!id || filesHave(id)) return;
    if (MATCH && MATCH.loaded && MATCH.from === "the companion's document") return;
    loadInto(id);
  }
  function probeLocal(){
    if (localProbe) return localProbe;
    localProbe = probeOnce().then(function(ok){
      if (!ok) retryProbe(1);
      return ok;
    });
    return localProbe;
  }
  // Ask the helper to start fetching the match we are about to draw. Fire and forget: if it already has it, the answer
  // is 204 and nothing happens; if it does not, the next open of this match is instant.
  /* A REFUSAL NAMES ITS OWN WAIT, and this returns so one caller can honour it. The box answers a spent window with a
     JSON body (`{"error":"budget","retry_after":7}`) and exposes only `x-poststats` cross-origin, so `Retry-After` is
     invisible here and the body is the only carrier of the number. Measured 2026-12-16: the box refused at 23:05:39
     asking for 7 s and had opened by 23:05:46; the wake loop below gave up at 6 s, so nothing tried again until a
     human pressed two and a half minutes later. */
  var WAKE_MAX_WAIT_S = 15;
  /* THE SALT IS THE READER'S TO SPEND, AND THIS IS WHERE IT GOES.
     `GET /v1/matches/{id}/salts` is free out of the provider's database (100 req/s) and costs **2 an hour per
     address** when they have to ask Steam for a match they do not hold (20 with a key). The helper is one address for
     every reader, so a freshly-played match there spends the window for everybody; this page runs on the reader's own
     machine, so the same request costs only them. The answer goes to the helper, which writes it to its salt store —
     `POST /salt` does nothing else, no queue and no store path — and then fetches the replay with no provider request.
     A refusal here changes nothing: `/seen` still asks the provider exactly as it did before. */
  function saltHandover(id){
    var url = LOCAL_BASE + "/salts?m=" + id;
    /* THE BOX SAYS WHETHER IT ALREADY HOLDS ONE, AND ASKING IT COSTS THE READER NOTHING. `/match/{id}/status` carries
       `salt: {held, metadata, replay}` for exactly this — its own comment says "so a page need not spend its own
       provider window asking for one this box holds" — and this page asked the provider anyway. Measured on the live
       box 2026-12-17: match 155839699 was handed over three times in an hour, 144979884 twice, and 155897435 twice
       inside one second, each one a request from a window of two an hour that belongs to the reader and not to us.
       One GET of `/status` is same-origin, quoteless and tiny; a salt already on the box's disk cannot be improved by
       sending it again. A box too old to answer the field, or a refusal, changes nothing: the provider is asked as
       before. */
    return fetchIn(LOCAL_BASE + "/match/" + encodeURIComponent(id) + "/status",
                   { mode: "cors", cache: "no-store" }, LOCAL_TIMEOUT_MS, "the local companion")
      .then(function(r){ return r.ok ? r.json() : null; })
      .catch(function(){ return null; })
      .then(function(st){
        if (st && st.salt && st.salt.held) return true;      // already there: nothing to spend, nothing to send
        return fetchIn(url, { mode: "cors" }, PROVIDER_TIMEOUT_MS, "api.deadlock-api.com", providerKey(url))
          .then(function(r){
            /* CAUSE (b): the READER's own provider window answered 429 — only this page can see it, because the
               salts request is spent from the reader's address, not the box's. Remember the match so the waiting
               plate can say the page cannot hand over a salt itself. A refusal still changes nothing else. */
            if (r.status === 429) CAUSE.salt429 = String(id);
            return r.ok ? r.json() : null;
          })
          .then(function(s){
            if (!s || !s.match_id || !s.cluster_id) return false;
            return fetch(LOCAL_BASE + "/salt", {
              method: "POST", mode: "cors", cache: "no-store",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ match_id: s.match_id, cluster_id: s.cluster_id,
                                     metadata_salt: s.metadata_salt, replay_salt: s.replay_salt })
            }).then(function(){ return true; }).catch(function(){ return false; });
          });
      })
      .catch(function(){ return false; });
  }
  function pingLocal(){
    var id = String(HASH.m || "").trim();
    if (!LOCAL.ok || !id) return Promise.resolve("");
    LOCAL.wait = 0;
    // The salt first: `/seen` is what decides whether the helper can fetch, and with a salt already in place it takes
    // the free path instead of spending the shared window on a match the provider would have to ask Steam for.
    return saltHandover(id).then(function(){
      return fetch(LOCAL_BASE + "/seen?m=" + encodeURIComponent(id), { mode: "cors", cache: "no-store" });
    }).then(function(r){
      LOCAL.state = readHeader(r, "x-poststats");
      /* CANCEL ON CLOSE (the box contract): a `waiting` answer now carries an `x-poststats-token` header — the hold
         this page is holding on the box's parse queue. Store the token from the MOST RECENT waiting answer, keyed by
         match id, and discard it on any other answer (fetching/cached/no-demo/budget): the hold is gone the moment
         the box says it is not waiting any more. pagehide sends it back to /cancel (see cancelHeld below). */
      var tokId = String(HASH.m || "").trim();
      var token = readHeader(r, "x-poststats-token");
      if (LOCAL.state === "waiting" && /^[0-9a-f]{32}$/i.test(token)) CANCEL.tok[tokId] = token;
      else delete CANCEL.tok[tokId];
      if (LOCAL.state === "fetching") watchPrepared(id);
      if (r.status !== 429) return LOCAL.state;
      /* CAUSE (c): the box refused on its own parse budget. LOCAL.wait already carries its retry_after; remember
         which match was refused so the waiting plate can say why. */
      CAUSE.budgetId = id;
      /* CAPPED, because a spent provider window says 3599 s and a load must not sit on that: the plate prints the
         countdown and `watchBox` takes over anything longer than one poll. */
      return r.text().then(function(text){
        var body = null;
        try { body = JSON.parse(text); } catch (e) { body = null; }
        LOCAL.wait = body && isFinite(+body.retry_after)
          ? Math.max(1, Math.min(WAKE_MAX_WAIT_S, +body.retry_after)) : 0;
        return "budget";
      });
    }).catch(function(){ return ""; });
  }
  /* A header a cross-origin answer may not expose: the helper sets `access-control-expose-headers` for this one, and
     a browser that still refuses it leaves the state empty instead of throwing in a promise chain. */
  function readHeader(response, name){
    try {
      return (response && response.headers && response.headers.get(name)) || "";
    } catch (e) {
      return "";
    }
  }
  /* ---------------- the box contract: cancel-on-close, and the four honest causes ----------------
     CANCEL.tok holds the parse-queue token of the match this page is currently waiting on (set in pingLocal from
     the most recent `waiting` /seen answer, discarded on any other answer). CAUSE records what the page itself
     can detect about why a match cannot be shown, so the waiting plate can say it instead of waiting silently:
       absent   – match ids whose /status says salt.replay_absent (no replay exists anywhere; no retry fixes it)
       salt429  – the match id whose own provider salts request answered 429 (the READER's window is spent)
       budgetId – the match id whose /seen answered 429 error:budget (the box's parse budget refused)
       starts   – the box's proactive parse-budget numbers {per_client_hour, client_used, per_hour, used} */
  var CANCEL = { tok: {} };
  var CAUSE = { absent: {}, salt429: "", budgetId: "", starts: null, throttled: false, throttleWait: 0, noId: false };
  /* SEND THE CANCEL on pagehide. The route wants a JSON content type, so the body is a Blob typed
     application/json — a plain string body would arrive as text/plain and be refused. The token is discarded as
     it is sent: the route is idempotent (204 not-held), and a stale token must never be re-sent on the next close.
     Responses: 204 cancelled (removed + refunded), 204 not-held (safe to send freely), 403 stale token — the next
     /seen re-press hands out the current one, which pingLocal stores again. */
  function cancelHeld(id){
    var token = CANCEL.tok[id];
    if (!token) return;
    delete CANCEL.tok[id];
    try {
      var body = new Blob([JSON.stringify({ match_id: String(id), token: token })], { type: "application/json" });
      navigator.sendBeacon(LOCAL_BASE + "/cancel", body);
    } catch (e) { /* no beacon here: the box's own hold timeout reclaims the queue slot */ }
  }
  window.addEventListener("pagehide", function(){
    var id = String(HASH.m || CURRENT || "").trim();
    if (id) cancelHeld(id);
  });
  /* THREE BOUNDED RE-READS for a match the helper is still preparing. A cold match is not one number: measured on the
     public box, a short one was ready 16 s after the first byte and a 45-minute one took 110 s (250 MB down, 69 s of
     parsing). One re-read at 45 s therefore missed both ends. So: three attempts at 30, 60 and 90 seconds, then the
     note stands and the reader reloads. Each attempt re-reads the match, which re-runs the trigger, so `fetching` is
     refreshed rather than trusted; the schedule stops when the reader moved on, when the rows are already in memory,
     when the helper stopped fetching, or when the last attempt is spent. One timer at a time, per match. */
  var PREPARED = { id: "", timer: 0, attempt: 0 };
  // The waits are a named constant so the test can shrink them; nothing else reads it.
  var PREPARED_WAIT_MS = [30000, 60000, 90000];
  function watchPrepared(id){
    if (PREPARED.id === id && PREPARED.timer) return;   // already watching this match
    if (PREPARED.timer) clearTimeout(PREPARED.timer);
    PREPARED.id = id;
    PREPARED.attempt = 0;
    armPrepared();
  }
  function armPrepared(){
    var id = PREPARED.id;
    var wait = PREPARED_WAIT_MS[Math.min(PREPARED.attempt, PREPARED_WAIT_MS.length - 1)];
    PREPARED.timer = setTimeout(function(){
      PREPARED.timer = 0;
      if (String(HASH.m || "").trim() !== id || filesHave(id) || LOCAL.state !== "fetching") return;
      if (DEMO.ok) return;
      PREPARED.attempt++;
      loadInto(id);   // the same re-read `companionArrived` does, for the same reason: a source turned up
      if (PREPARED.attempt < PREPARED_WAIT_MS.length) armPrepared();
    }, wait);
  }
  // The provider's path -> the helper's path, or "" when the helper does not serve that document. Same document, same
  // shape: the cache key stays the API url, so a match cached from either source reads back identically.
  function localUrl(url){
    if (!LOCAL.ok || url.indexOf(API + "/") !== 0) return "";
    var rest = url.slice(API.length);
    var m = /^\/matches\/(\d+)\/metadata$/.exec(rest);
    if (m) return LOCAL_BASE + "/match/" + m[1] + "/metadata.json";
    var a = /^\/assets\/(map|heroes|items)$/.exec(rest);
    if (a) return LOCAL_BASE + "/assets/" + a[1] + ".json";
    return "";
  }

  /* ---------------- a match read from files the reader picked ----------------
     THE GAP THIS CLOSES. The companion is packaged as a standalone Windows exe (companion/share: replay in, data out)
     that parses one .dem and writes ten loose files: demo.json and 0.parquet … 8.parquet. MEASURED on match 154432237
     that is 2,053,193 B out of a 309 MiB replay, written offline by a program that talks to nothing. A reader who runs
     it has the whole record on disk and can see none of it: this page reads those artifacts over HTTP from a helper on
     loopback and from nowhere else, and a page served over https cannot fetch a file:// path.

     SO THIS IS A SOURCE, NOT A SECOND LOADER. It answers exactly the two paths the helper answers for a demo —
     /match/<id>/demo.json and /match/<id>/demo/<n>.parquet — out of this tab's memory, and the three readers that ask
     for those paths (demoLoad, demoArtifacts, boardDocument) ask through localAnswer(), the one place that decides
     whether a path is answered by a picked file or by the network. Nothing about decoding changes: the same
     demoManifestFams() reads the index, parquetRows() reads the same bytes, boardDocumentFrom() builds the same record.

     TEN FILES, NOT A ZIP. A zip decoder would be a few hundred lines of new code in a page with no build step, no
     dependencies and one file of JavaScript, and it would make the load all-or-nothing: a folder missing one artifact
     would fail as an opaque "bad zip". The browser's own file reader needs no new format knowledge, costs one more
     click than a zip, and lets a bad set be reported by the NAME of the file that is wrong.

     WHAT IS DELIBERATELY NOT HERE:
       · NOTHING IS STORED. The artifacts are about 2 MB of binary, and localStorage is a 5 MB budget shared with the
         map, the hero table and every match this page has opened; the files live in this tab's memory and a reload
         forgets them. The reader still has the folder.
       · NO METADATA DOCUMENT. The exe writes none, so a file-backed match is drawn from the replay's own board family
         — the path that already exists for a match with no document — and the header says so in those words.
       · NO HELPER TRAFFIC. With files for this match not one request goes to 127.0.0.1, so which source answered is
         never in doubt, and the helper is untouched for every other match. */
  var FILES = { ok: false, mid: "", why: "no files", man: null, buf: {}, n: 0, bytes: 0 };
  function filesHave(id){ return !!FILES.ok && String(id) === FILES.mid; }
  function filesForget(){
    FILES = { ok: false, mid: "", why: "no files", man: null, buf: {}, n: 0, bytes: 0 };
  }
  /* One Response-shaped answer out of memory: the four members these two readers use, so `if (!r.ok) throw new
     Error(… + " HTTP " + r.status)` reads the same whether a loopback route or a picked file answered. */
  function memJSON(doc){ return { ok: true, status: 200, json: function(){ return Promise.resolve(doc); } }; }
  function memBytes(buf){ return { ok: true, status: 200, arrayBuffer: function(){ return Promise.resolve(buf); } }; }
  function filesAnswer(path){
    if (!FILES.ok) return null;
    var m = /^\/match\/(\d+)\/demo\.json$/.exec(path);
    if (m) return (m[1] === FILES.mid && FILES.man) ? memJSON(FILES.man) : null;
    m = /^\/match\/(\d+)\/demo\/([0-9]+\.parquet)$/.exec(path);
    if (m && m[1] === FILES.mid && FILES.buf[m[2]]) return memBytes(FILES.buf[m[2]]);
    return null;
  }
  /* THE ONE SEAM. Every reader that wants a document from the helper comes through here, so which source answered is
     decided in one place and cannot drift: a picked file answers when it has that path, and everything else is the
     loopback request it always was — same timeout, same error text, same fallthrough. */
  function localAnswer(url, opts, ms, what){
    var path = url.indexOf(LOCAL_BASE) === 0 ? url.slice(LOCAL_BASE.length) : "";
    var mem = path ? filesAnswer(path) : null;
    if (mem) return Promise.resolve(mem);
    return fetchIn(url, opts, ms, what);
  }
  // the last segment of whatever path the browser hands over, lowercased: "154432237/6.parquet" -> "6.parquet"
  function fileBaseName(f){
    var p = String((f && (f.webkitRelativePath || f.name)) || "");
    var cut = p.lastIndexOf("/");
    return (cut < 0 ? p : p.slice(cut + 1)).toLowerCase();
  }
  /* A pick or a drop, read into memory. STRICT ABOUT THE SET, because a file source has no fallback: the index names
     the artifacts the match is made of, so a missing one is reported by name instead of being drawn as a family that
     quietly never appears. A file that is neither demo.json nor N.parquet (the .dem itself, a screenshot) is ignored. */
  function filesTake(list){
    var all = [], i;
    for (i = 0; i < (list ? list.length : 0); i++) if (list[i]) all.push(list[i]);
    var man = null, pars = [], seen = {}, zips = 0;
    for (i = 0; i < all.length; i++){
      var name = fileBaseName(all[i]);
      if (/\.zip$/.test(name)){ zips++; continue; }
      if (name === "demo.json"){
        if (man) return Promise.reject(new Error("two demo.json files in what you picked"));
        man = all[i];
        continue;
      }
      if (!/^[0-9]+\.parquet$/.test(name) || seen[name]) continue;
      seen[name] = 1;
      pars.push(all[i]);
    }
    // a zip is the one thing this source does not read: say so instead of "no demo.json", which would send the reader
    // looking for a file they have, inside an archive
    if (zips && !man)
      return Promise.reject(new Error("a .zip cannot be read here \u2014 unzip it and pick the folder inside"));
    if (!man) return Promise.reject(new Error("no demo.json in what you picked"));
    if (!pars.length) return Promise.reject(new Error("demo.json and no parquet artifact beside it"));
    return man.text().then(function(text){
      var doc = null;
      try { doc = JSON.parse(text); } catch (e) { throw new Error("demo.json did not parse (" + e.message + ")"); }
      var mid = String((doc && doc.mid) || "").replace(/[^0-9]/g, "");
      if (!/^[0-9]{6,20}$/.test(mid)) throw new Error("demo.json names no match id");
      return Promise.all(pars.map(function(f){
        return f.arrayBuffer().then(function(b){ return { name: fileBaseName(f), buf: b }; });
      })).then(function(got){
        var buf = {}, bytes = 0, miss = [], fams = (doc && doc.families) || [], j;
        got.forEach(function(g){ buf[g.name] = g.buf; bytes += g.buf.byteLength; });
        for (j = 0; j < fams.length; j++){
          var art = (fams[j] && fams[j].artifact) ? fileBaseName({ name: String(fams[j].artifact) }) : "";
          if (art && !buf[art]) miss.push(art);
        }
        if (miss.length) throw new Error("missing " + miss.join(", ") + " — the index lists " + fams.length + " families");
        filesForget();
        FILES.ok = true; FILES.why = "files"; FILES.mid = mid; FILES.man = doc;
        FILES.buf = buf; FILES.n = got.length; FILES.bytes = bytes;
        return FILES;
      });
    });
  }
  /* A DROPPED FOLDER IS THE NORMAL CASE — the exe writes the ten files into <match id>/ — and DataTransfer.files hands
     a folder over as one entry that cannot be read as a file, so the dropped tree is walked. readEntries returns at
     most 100 entries per call and an empty list when the directory is done. What comes out is a flat file list, so the
     rest of the path is exactly the multi-select one. */
  function dropEntry(entry, out, done){
    if (!entry){ done(); return; }
    if (entry.isFile){
      entry.file(function(f){ out.push(f); done(); }, function(){ done(); });
      return;
    }
    if (!entry.isDirectory){ done(); return; }
    var reader = entry.createReader(), pending = 0, ended = false;
    function finish(){ if (ended && !pending) done(); }
    function batch(){
      reader.readEntries(function(list){
        if (!list || !list.length){ ended = true; finish(); return; }
        pending += list.length;
        for (var i = 0; i < list.length; i++){
          dropEntry(list[i], out, function(){ pending--; finish(); });
        }
        batch();
      }, function(){ ended = true; finish(); });
    }
    batch();
  }
  function dropFiles(dt){
    var items = (dt && dt.items) || [], entries = [], i;
    for (i = 0; i < items.length; i++){
      var en = (items[i] && items[i].webkitGetAsEntry) ? items[i].webkitGetAsEntry() : null;
      if (en) entries.push(en);
    }
    // a browser with no entry API: the plain file list is what was dropped anyway
    if (!entries.length) return Promise.resolve(dt && dt.files ? dt.files : []);
    var out = [];
    return new Promise(function(resolve){
      var left = entries.length;
      if (!left){ resolve(out); return; }
      entries.forEach(function(en){
        dropEntry(en, out, function(){ if (--left === 0) resolve(out); });
      });
    });
  }

  /* ---------------- the plan a provider-side job is submitted with ----------------
     Lifted verbatim from the sibling page's demo route (index.html): its constants, its family table, the SQL builders
     and demoRequest. The page does not invent a query — a second copy of a plan that drifted from the one that has been
     read back against a real job would submit a shape nobody has ever decoded. This is only ever used when a reader
     presses "fetch from provider"; with the companion there is nothing to ask. */
  var DEMO_STAMP = "dm3";        // bump with the query set, the frame constants or the payload shape: it is the cache key's schema
  var DEMO_FORMAT = "parquet";
  var CELL = 512;                // measured: 512 * m_cellX + m_vecX is a map coordinate, not the raw float
  var DEMO_ORIGIN = [-33843.394, -31692.812]; // measured: the translation from that grid into /v1/assets/map's frame
  var DEMO_RADIUS = 10752;       // /v1/assets/map radius: left = 0.5 + x/21504, top = 0.5 - y/21504
  var DEMO_CELL_COARSE = 2048;   // the creep cell: 21,504 / 2048 = 10.5 cells across the map, so a lane is a run of cells
  var DEMO_CAMP_CELL = 256;      // a neutral camp's square: 21,504 / 256 = 84 squares across the map, finer than the gap between camps
  var DEMO_MAX_ARTIFACT = 2 * 1024 * 1024;  // a runaway artifact is refused, not decoded into the panel
  // Per family, a ceiling. MEASURED, not guessed: a real dm3 job for a 44-minute match returns 5,066 rows for
  // creepCells (100,639 bytes) and 1,964 for neutrals, so 4,000 would have refused the one family this page most wants
  // and quietly fallen back to the single centroid. 8,000 leaves room for a longer match and still does the ceiling's
  // real job: a query that lost its GROUP BY returns six figures, not six thousand, and fails here rather than painting
  // a title. Decoding 5,066 rows costs well under a frame.
  //
  // RAISED to 20,000 for one family: fog of war is a 1 Hz sample now, 9 752 rows measured on the 1,994 s match that
  // every figure in this file comes from — a number 8,000 would have silently DROPPED (`demoArtifacts` returns early on
  // an over-ceiling family, so the layer vanishes rather than thinning). 20,000 is 2.05x that measurement, which at the
  // measured 4.89 rows per match-second covers a 68-minute match, and it is still four orders below the failure this
  // guard exists for (the same family read per tick is 15,872 rows a second, 31.6 M a match).
  var DEMO_MAX_ROWS = 20000;
  // And a second ceiling, for the one family that is a sample and not an aggregate. Measured on a real artifact:
  // 68,085 rows for 1,994 s, about one row per body per second, with a busy second holding 129 bodies. 250,000 rows is
  // then the same kind of guard the 8,000 is — a file that lost its identity column comes back as one row per tick and
  // is refused here instead of being decoded into the frame — and not a limit a real match reaches.
  var DEMO_MAX_LOCAL_ROWS = 250000;
  var DEMO_TTL_MS = 30 * 24 * 3600 * 1000;  // rows are cached: a second open of the match costs no job
  var DEMO_MISS_TTL_MS = 3600 * 1000;       // a match with no demo is not asked about again for an hour
  var DEMO_WAIT_S = 20;          // what the client should wait before asking again while queued/running
  var DEMO_MAX_WAIT_S = 600;
  var DEMO_RESUBMITS = 2;        // a rejected plan names its query; drop that family and try again, at most twice

  // One query per family, `s` seconds per bucket, so the SQL and the client agree on floor(tick / 64 / s).
  //
  // `groups` names the group columns that sit between the bucket and the count, in payload order. One descriptor
  // describes both ends: the SQL aliases exactly these, and familyRows() reads the row as
  // [bucket, ...groups, count, (x, y)]. The grammar the view codes against is written out over demoPayload().
  //
  // `coords` says whether the family carries a position at all. The positional families average
  // cell * 512 + vec server-side; damage and kills carry none by design, and the flag is what guarantees it: a
  // coordinate that should not exist is not dropped at the last layer, it is never read.
  //
  // `cell` is set on the one family that also groups by a coarse cell of that width: its cx and cy sit between the
  // side and the count, which is why they are named in `groups` too — the descriptor the SQL is built from is the
  // descriptor familyRows() decodes with.
  //
  // `est` is the row count measured on the match above — or, where the payload grammar changed after that recording,
  // the ceiling the reshape can produce. damage and creepCells are the two that moved: damage now carries a side as
  // well as a kind, so 2 sides x 3 kinds x 30 buckets = 180 rows instead of the 118 (bucket, citadel_type) rows that
  // were measured; creepCells is a grid whose row count nobody has counted yet.
  var DEMO_FAMILIES = [
    { id: "creeps", s: 30, table: "CNPC_Trooper", groups: ["team"], coords: true, est: 43 },
    { id: "creepsBoss", s: 30, table: "CNPC_TrooperBoss", groups: ["team"], coords: true, est: 22 },
    // A neutral camp's group column is a camp id derived from where the camp stands, not the game's camp index: this
    // table does not carry one (measured: camp was 0 for all 43 rows of match 153386736, so every row was the same
    // camp). The id is x-only and one DEMO_CAMP_CELL wide, so a camp whose troopers straddle a band edge would appear
    // twice in a bucket; camps do not move, and the row count of a real job is what settles it. The table exists in
    // every schema this route has seen and is empty when the patch does not use it: 0 rows is the answer, not a failure.
    { id: "neutrals", s: 60, table: "CNPC_TrooperNeutral", groups: ["camp"], coords: true, est: 0 },
    // Four tables with the selfsame columns, one query: kind 0 walker, 1 guardian, 2 shrine, 3 boss.
    { id: "objectives", s: 10, groups: ["team", "kind"], coords: true, est: 32, parts: [
      { kind: 0, table: "CNPC_Boss_Tier2" },
      { kind: 1, table: "CNPC_Boss_Tier3" },
      { kind: 2, table: "CNPC_BarrackBoss" },
      { kind: 3, table: "CNPC_MidBoss" }
    ] },
    { id: "players", s: 5, table: "CCitadelPlayerPawn", groups: ["team"], coords: true, est: 184 },
    // Counts only, and the two families that carry no position at all: DamageEvent.origin and
    // BossKilledEvent.entity_position are not in the map frame, so a coordinate from them would be a marker in the
    // wrong place. `event` is the column the side comes from; `kinds` is the one table that maps a raw enum into the
    // payload's three damage kinds, and it is measured, not assumed: citadel_type holds 0, 1, 2, 3 and 7 over the 449 s
    // of the recorded match, where 1 (2,610 events) and 2 (2,256) are the two large buckets, 3 is small (458) and 0 is
    // a flat 10 events in every 15 s bucket. So 1 -> bullet, 2 -> spirit, 3 -> melee; 0 and 7 are not one of the three
    // and are filtered out. UNVERIFIED: which raw value means which kind — this table is the one place to correct it.
    { id: "damage", s: 15, table: "DamageEvent", groups: ["team", "dtype"], coords: false, est: 180,
      event: "attacker_team_number", kinds: { column: "citadel_type", map: { 1: 0, 2: 1, 3: 2 } } },
    { id: "kills", s: 15, table: "HeroKilledEvent", groups: ["team"], coords: false, est: 12, event: "victim_team_number" },
    // The same troopers the creeps family averages, kept instead of collapsed: one row per (bucket, side, coarse cell),
    // so the cruder family's single front still exists for a cache written before this one and the cells are there for
    // the lanes. A lane is derived from cells by the geometry the page already builds from the map asset, not by a band
    // in SQL: this map's lanes run diagonally, so a vertical band would put one lane's troopers in another's front.
    // est is a ceiling and not a count (a real job has not been read back): 30 buckets x 2 sides x the cells a match
    // touches, against the page's 4,000-row limit per family.
    { id: "creepCells", s: 30, table: "CNPC_Trooper", groups: ["team", "cx", "cy"], coords: true, est: 1500, cell: DEMO_CELL_COARSE }
  ];
  // A submission travels as ids, and a job's artifacts come back in that same order: the two helpers are how the row
  // reader learns which grammar an artifact at index 3 was written with.
  function familyIds(families) {
    var out = [];
    for (var i = 0; i < families.length; i++) out.push(families[i].id);
    return out;
  }
  function familyById(id) {
    for (var i = 0; i < DEMO_FAMILIES.length; i++) if (DEMO_FAMILIES[i].id === id) return DEMO_FAMILIES[i];
    return null;
  }

  // The one place the tick bucket is defined. Integer division in the SQL truncates and these ticks are never
  // negative, so truncate and floor are the same number: the offline test checks the two agree on the fixtures.
  function bucketSeconds(tick, seconds) {
    return Math.floor(tick / 64 / seconds);
  }
  // Every group expression is a BIGINT, and the cast is not decoration: a column is UInt64 and the 0 stands in for a
  // null, so coalescing the two widens to DECIMAL - which Parquet writes as a fixed-length byte array, a type this
  // page's decoder refuses on purpose.
  function bigint(column) {
    return "CAST(coalesce(\"" + column + "\", 0) AS BIGINT)";
  }
  // WHICH SIDE A TEAM NUMBER IS. Deadlock's replicated m_iTeamNum is 2 for one side and 3 for the other: the recorded
  // creeps rows are teams 0, 2 and 3, where 0 is a trooper whose team was not replicated yet. The payload's domain is
  // 0|1 for the two sides and 2 for neutral or unknown, so the mapping happens here, once, in the SQL — a payload that
  // mixed the two scales would paint one team's creeps in the neutral colour. Anything that is not one of the two side
  // ids becomes 2, which is also what a patch that renumbers the sides will show: a map with no sides, never a map with
  // two wrong ones. NOT VERIFIED against a second match; see the doc's "what still needs a live run".
  function teamSql(column) {
    var raw = bigint(column);
    return "CASE WHEN " + raw + " IN (2, 3) THEN " + raw + " - 2 ELSE 2 END";
  }
  // A raw enum column folded through one table of {raw value: payload value}. A value the table does not name maps to
  // -1 and kindFilterSql drops that row, rather than folding it into a neighbour: a patch that renumbers the enum
  // then loses the rows it cannot classify instead of recolouring them.
  function mappedSql(column, map) {
    var cases = [];
    for (var key in map) if (Object.prototype.hasOwnProperty.call(map, key)) cases.push(" WHEN " + key + " THEN " + map[key]);
    return "CASE " + bigint(column) + cases.join("") + " ELSE -1 END";
  }
  function kindFilterSql(column, map) {
    var keys = [];
    for (var key in map) if (Object.prototype.hasOwnProperty.call(map, key)) keys.push(key);
    return bigint(column) + " IN (" + keys.join(", ") + ")";
  }
  function signedSql(value) {
    return (value < 0 ? " - " : " + ") + Math.abs(value);
  }
  function bucketSql(seconds) {
    return "floor(tick / 64 / " + seconds + ")";
  }
  // Positions go through cell * CELL + vec before they are averaged: averaging the cell and the sub-cell offset
  // separately would be wrong for any bucket an entity crossed a cell boundary in. The origin is applied here, in
  // the one place the frame is defined, so what travels is already the coordinate /v1/assets/map draws with.
  function positionSql(axis) {
    var column = axis === 0 ? "CBodyComponent__m_cellX" : "CBodyComponent__m_cellY";
    var vec = axis === 0 ? "CBodyComponent__m_vecX" : "CBodyComponent__m_vecY";
    return "avg(\"" + column + "\" * " + CELL + " + \"" + vec + "\")" + signedSql(DEMO_ORIGIN[axis]);
  }
  // The same position before anything is averaged, because a GROUP BY cannot hold an aggregate: a cell column has to be
  // computed per row. The arithmetic is positionSql's, origin included and applied inside instead of outside — avg() is
  // linear, so the two forms are the same number for the same rows.
  function rowPositionSql(axis) {
    var column = axis === 0 ? "CBodyComponent__m_cellX" : "CBodyComponent__m_cellY";
    var vec = axis === 0 ? "CBodyComponent__m_vecX" : "CBodyComponent__m_vecY";
    return "\"" + column + "\" * " + CELL + " + \"" + vec + "\"" + signedSql(DEMO_ORIGIN[axis]);
  }
  // A position folded to a square `span` units wide, in the frame's own units, so the id of a place is a property of
  // where it is and not of how the rows arrived: the same cell on every run, and two runs are diffable.
  function gridSql(span, axis) {
    return "CAST(round((" + rowPositionSql(axis) + ") / " + span + ") AS BIGINT)";
  }
  // One entity table, thinned to [b, ...groups, n, x, y].
  function entitySql(family, part) {
    var bucket = bucketSql(family.s);
    var side = teamSql("m_iTeamNum");
    // The coarse-cell family: the cell is in the SELECT and in the GROUP BY both times, because it is an expression of
    // the row and not a constant — dropping either one collapses every cell back into one centroid per side, which is
    // the family this one exists to replace.
    if (family.cell) {
      var cx = gridSql(family.cell, 0);
      var cy = gridSql(family.cell, 1);
      return "SELECT " + bucket + " AS b, " + side + " AS team, " + cx + " AS cx, " + cy + " AS cy, count(*) AS n, "
        + positionSql(0) + " AS x, " + positionSql(1) + " AS y FROM " + family.table
        + " GROUP BY " + bucket + ", " + side + ", " + cx + ", " + cy;
    }
    // A neutral camp has no side: its group column is the camp's own square, derived from the row's position because the
    // table carries no camp index. Being an expression, it has to be grouped by as well — a camp that held one id in the
    // SELECT and another in the GROUP BY would be one row per camp per bucket and a second row per bucket that is the
    // camp's own average. It is a derived position key, and not the game's camp numbering.
    var neutral = family.groups[0] === "camp";
    var select = neutral ? gridSql(DEMO_CAMP_CELL, 0) + " AS camp" : side + " AS team";
    // The bucket comes first in every branch, union branches included: a UNION takes its column order from the first
    // branch, so one inconsistent branch would reorder the family's rows and break ORDER BY.
    var extra = part ? ", " + part.kind + " AS kind" : "";
    var group = neutral ? bucket + ", " + gridSql(DEMO_CAMP_CELL, 0) : bucket + ", " + side;
    return "SELECT " + bucket + " AS b, " + select + extra + ", count(*) AS n, "
      + positionSql(0) + " AS x, " + positionSql(1) + " AS y FROM " + (part ? part.table : family.table)
      + " GROUP BY " + group;
  }
  // A count-only family: [b, ...groups, n], and no x or y column at all — the payload has no coordinate to misplace.
  // DamageEvent.origin is not in the map frame; neither is BossKilledEvent.entity_position.
  function eventSql(family) {
    var bucket = bucketSql(family.s);
    var side = teamSql(family.event);
    var kinds = family.kinds || null;
    var kindColumn = kinds ? ", " + mappedSql(kinds.column, kinds.map) + " AS dtype" : "";
    var kindGroup = kinds ? ", " + mappedSql(kinds.column, kinds.map) : "";
    var kindFilter = kinds ? " AND " + kindFilterSql(kinds.column, kinds.map) : "";
    // `side < 2` is the same expression that decides what a side is: a row whose team is neither side (0 or 1) has no
    // side to be counted under, so it is dropped here rather than given one. This is the one family pair whose payload
    // domain is 0|1 only, and the filter is what keeps it exact.
    return "SELECT " + bucket + " AS b, " + side + " AS team" + kindColumn + ", count(*) AS n FROM " + family.table
      + " WHERE " + side + " < 2" + kindFilter
      + " GROUP BY " + bucket + ", " + side + kindGroup
      + " ORDER BY " + orderList(family);
  }
  // One ORDER BY term per column the family groups by, plus the bucket: a family with two group columns and one with
  // three would otherwise both end at "1, 2", the artifact's tail would be in hash order, and two runs of the same
  // match would not be comparable files.
  function orderList(family) {
    var terms = [];
    for (var i = 1; i <= family.groups.length + 1; i++) terms.push(i);
    return terms.join(", ");
  }
  // The query for one family, as a string the API can plan. Objectives are four tables with the selfsame columns, so
  // they are one query rather than four: same parse, one artifact, one family in the payload.
  function querySql(family) {
    if (family.event) return eventSql(family);
    if (!family.parts) return entitySql(family, null) + " ORDER BY " + orderList(family);
    var branches = [];
    for (var p = 0; p < family.parts.length; p++) branches.push(entitySql(family, family.parts[p]));
    return "SELECT * FROM (" + branches.join(" UNION ALL ") + ") t ORDER BY " + orderList(family);
  }
  function demoQueries(families) {
    var list = families || DEMO_FAMILIES;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      out.push({ id: list[i].id, s: list[i].s, est: list[i].est, sql: querySql(list[i]) });
    }
    return out;
  }
  function demoRequest(matchId, families) {
    var queries = demoQueries(families);
    var sql = [];
    for (var i = 0; i < queries.length; i++) sql.push(queries[i].sql);
    return { match_id: +matchId, format: DEMO_FORMAT, queries: sql };
  }

  /* ---------------- reading the companion's parquet artifacts ----------------
     Lifted verbatim from the sibling page (index.html, the thrift/hybrid/snappy/plain/utf8/byteString/readColumn/
     parquetRows group): it is the only decoder in this project that has been run against real artifacts, and a second
     copy that drifts would decode the same file two different ways. Nothing in this page writes parquet; this only
     reads what the companion already archived, and anything it does not understand throws rather than returning a
     half-decoded row that would draw as a plausible-looking map. */
  function thrift(bytes, start) {
    var at = start || 0;
    function varint() {
      var x = 0, scale = 1, c;
      do { c = bytes[at++]; x += (c & 127) * scale; scale *= 128; } while (c & 128);
      return x;
    }
    function zigzag() { var u = varint(); return (u % 2) ? -(u + 1) / 2 : u / 2; }
    function value(type) {
      switch (type) {
        case 1: return true;
        case 2: return false;
        case 3: return bytes[at++];
        case 4: case 5: case 6: return zigzag();
        case 7: { var d = new DataView(bytes.buffer, bytes.byteOffset + at); var v = d.getFloat64(0, true); at += 8; return v; }
        case 8: { var n = varint(); var b = bytes.subarray(at, at + n); at += n; return b; }
        case 9: case 10: {
          var h = bytes[at++], count = h >> 4, et = h & 15, list = [];
          if (count === 15) count = varint();
          for (var i = 0; i < count; i++) list.push(value(et));
          return list;
        }
        case 11: { // map: not written by parquet-rs for these files, but cheap to survive
          var size = varint(), map = {};
          if (!size) return map;
          var kv = bytes[at++], kt = kv >> 4, vt = kv & 15;
          for (var m = 0; m < size; m++) { var key = value(kt); map[key] = value(vt); }
          return map;
        }
        case 12: return struct();
        default: throw new Error("thrift " + type);
      }
    }
    function struct() {
      var out = {}, last = 0;
      for (;;) {
        var h = bytes[at++];
        if (h === 0) return out;
        var delta = h >> 4, type = h & 15;
        var id = delta === 0 ? zigzag() : last + delta;
        last = id;
        out[id] = value(type);
      }
    }
    return { struct: struct, pos: function () { return at; } };
  }
  // RLE / bit-packed hybrid: definition levels and dictionary indices, both written this way.
  function hybrid(bytes, width, count) {
    var out = [], at = 0, nbytes = Math.ceil(width / 8);
    while (out.length < count && at < bytes.length) {
      var header = 0, scale = 1, c;
      do { c = bytes[at++]; header += (c & 127) * scale; scale *= 128; } while (c & 128);
      if (header & 1) {
        var groups = header >> 1, start = at;
        for (var i = 0; i < groups * 8; i++) {
          var v = 0;
          for (var k = 0; k < width; k++) {
            var bit = i * width + k;
            v |= ((bytes[start + (bit >> 3)] >> (bit & 7)) & 1) << k;
          }
          out.push(v);
        }
        at = start + groups * width;
      } else {
        var run = header >> 1, rv = 0;
        for (var r = 0; r < nbytes; r++) rv |= bytes[at + r] << (8 * r);
        at += nbytes;
        for (var q = 0; q < run; q++) out.push(rv);
      }
    }
    return out.slice(0, count);
  }
  function snappy(bytes) {
    var at = 0, len = 0, scale = 1, c;
    do { c = bytes[at++]; len += (c & 127) * scale; scale *= 128; } while (c & 128);
    var out = new Uint8Array(len), o = 0;
    while (at < bytes.length) {
      var tag = bytes[at++], kind = tag & 3, n, off, i;
      if (kind === 0) {
        n = tag >> 2;
        if (n >= 60) { var nb = n - 59; n = 0; for (i = 0; i < nb; i++) n |= bytes[at + i] << (8 * i); at += nb; }
        n += 1;
        out.set(bytes.subarray(at, at + n), o); at += n; o += n;
      } else {
        if (kind === 1) { n = 4 + ((tag >> 2) & 7); off = ((tag >> 5) << 8) | bytes[at++]; }
        else if (kind === 2) { n = (tag >> 2) + 1; off = bytes[at] | (bytes[at + 1] << 8); at += 2; }
        else { n = (tag >> 2) + 1; off = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24); at += 4; }
        for (i = 0; i < n; i++) out[o + i] = out[o - off + i];
        o += n;
      }
    }
    return out;
  }
  function plain(bytes, type, count) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var out = [], at = 0;
    for (var i = 0; i < count; i++) {
      if (type === 5) { out.push(view.getFloat64(at, true)); at += 8; }
      else if (type === 4) { out.push(view.getFloat32(at, true)); at += 4; }
      else if (type === 1) { out.push(view.getInt32(at, true)); at += 4; }
      else if (type === 2) { // int64 as two halves: no BigInt in a Panorama CEF build we control, and these are counts
        var lo = view.getUint32(at, true), hi = view.getInt32(at + 4, true);
        out.push(hi * 4294967296 + lo); at += 8;
      } else if (type === 6) { // a family label, in the pages the writer did not dictionary-encode
        var len = view.getUint32(at, true);
        out.push(utf8(bytes.subarray(at + 4, at + 4 + len)));
        at += 4 + len;
      } else throw new Error("plain " + type);
    }
    return out;
  }
  function utf8(bytes) {
    var text = "";
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      if (b < 0x80) text += String.fromCharCode(b);
      else if (b > 0xbf) {
        var n = b < 0xe0 ? 1 : b < 0xf0 ? 2 : 3;
        var cp = b & (0x3f >> n);
        while (n-- && i + 1 < bytes.length) cp = (cp << 6) | (bytes[++i] & 0x3f);
        text += String.fromCharCode(cp);
      }
    }
    return text;
  }
  // One flat parquet file -> [{column: value}]. Anything this does not understand throws: a half-decoded artifact
  // must not become a plausible-looking map.
  function parquetRows(bytes) {
    if (bytes.length < 12 || bytes[0] !== 0x50 || bytes[1] !== 0x41 || bytes[2] !== 0x52 || bytes[3] !== 0x31) throw new Error("not parquet");
    var tail = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 8);
    var meta = thrift(bytes, bytes.length - 8 - tail.getUint32(0, true)).struct();
    var leaves = [];
    for (var s = 1; s < meta[2].length; s++) {
      var element = meta[2][s];
      leaves.push({ name: byteString(element[4]), type: element[1], optional: element[3] === 1 });
    }
    var rows = [];
    for (var g = 0; g < meta[4].length; g++) {
      var group = meta[4][g], columns = [];
      for (var c = 0; c < group[1].length; c++) columns.push(readColumn(bytes, group[1][c][3], leaves[c]));
      for (var r = 0; r < group[3]; r++) {
        var row = {};
        for (var k = 0; k < leaves.length; k++) row[leaves[k].name] = columns[k][r];
        rows.push(row);
      }
    }
    return rows;
  }
  function byteString(raw) {
    if (!raw) return "";
    var text = "";
    for (var i = 0; i < raw.length; i++) text += String.fromCharCode(raw[i]);
    return text;
  }
  function readColumn(bytes, meta, leaf) {
    var out = [], dict = null, maxDef = leaf.optional ? 1 : 0;
    var at = meta[11] !== undefined ? meta[11] : meta[9];
    var codec = meta[4];
    for (var guard = 0; out.length < meta[5] && guard < 1024; guard++) {
      var head = thrift(bytes, at), page = head.struct(), body = head.pos();
      var payload = bytes.subarray(body, body + page[3]);
      at = body + page[3];
      if (codec === 1) payload = snappy(payload);
      else if (codec !== 0) throw new Error("codec " + codec);
      if (page[1] === 2) { dict = plain(payload, meta[1], page[7][1]); continue; }
      if (page[1] !== 0) throw new Error("page " + page[1]);
      var header = page[5], at2 = 0, defs = null;
      if (maxDef > 0) {
        var len = payload[0] | (payload[1] << 8) | (payload[2] << 16) | (payload[3] << 24);
        at2 = 4 + len;
        defs = hybrid(payload.subarray(4, at2), 1, header[1]);
      }
      var values;
      if (header[2] === 0) values = plain(payload.subarray(at2), meta[1], header[1]);
      else if (header[2] === 8 || header[2] === 2) {
        if (!dict) throw new Error("no dictionary");
        var idx = hybrid(payload.subarray(at2 + 1), payload[at2], header[1]);
        values = [];
        for (var v = 0; v < header[1]; v++) values.push(dict[idx[v]]);
      } else throw new Error("encoding " + header[2]);
      var next = 0;
      for (var n = 0; n < header[1]; n++) out.push(!defs || defs[n] === maxDef ? values[next++] : null);
    }
    return out.slice(0, meta[5]);
  }

  /* ---------------- a request that cannot hang ----------------
     A 429 produces a rejection and a card; a request that simply never answers produces nothing at all, which is the one
     failure mode that looks like a broken mod: no map, no reason, a header reading its defaults. So every request this
     page makes for a document has a deadline and an AbortController. The controller is created per call, so a Retry is a
     fresh request rather than a reused, already-aborted one. */
  var PROVIDER_TIMEOUT_MS = 15000, LOCAL_TIMEOUT_MS = 2000;
  function timeoutError(ms, what){
    var e = new Error("No answer within " + Math.round(ms / 1000) + " seconds" +
      (what ? " from " + what : "") + ". A throttled request can hang rather than fail, and Retry asks again.");
    e.timedOut = true;
    return e;
  }
  /* ---------------- what a 429 actually said ----------------
     The provider's own numbers: the anonymous allowance is error.quota.limit per error.quota.period seconds from one
     address, with requests/remaining and next_request_in alongside. A body that is not JSON, or is JSON without those
     fields, yields null and the card keeps the sentence it always had — nothing here throws, and nothing prints a number
     it did not read. `Retry-After` wins when it is present, and nothing claims more than one quota window. */
  function quotaFrom(text, retryHeader){
    var out = { limit: 0, period: 0, remaining: null, wait: 0 };
    var body = null;
    try { body = JSON.parse(String(text || "")); } catch (e) { body = null; }
    if (!body || typeof body !== "object") body = null;
    var quota = (body && body.error && body.error.quota) || null;
    if (quota){
      if (isFinite(+quota.limit) && +quota.limit > 0) out.limit = Math.round(+quota.limit);
      if (isFinite(+quota.period) && +quota.period > 0) out.period = Math.round(+quota.period);
    }
    // The measured body keeps them beside the quota, inside `error`: {"status":429,"error":{"type":"IP",
    // "quota":{"limit":3,"period":3600},"requests":3,"remaining":0,"next_request_in":3566}}. Some answers put them at the
    // root instead, so both are read and the error object wins where it speaks.
    var inner = (body && body.error) || {};
    var remaining = inner.remaining !== undefined ? inner.remaining : (body ? body.remaining : undefined);
    if (remaining !== undefined && remaining !== null && isFinite(+remaining)) out.remaining = Math.round(+remaining);
    var next = inner.next_request_in !== undefined ? inner.next_request_in : (body ? body.next_request_in : undefined);
    if (isFinite(+next) && +next > 0) out.wait = Math.round(+next);
    var told = parseInt(retryHeader, 10);
    if (told > 0) out.wait = told;
    if (out.period && out.wait > out.period) out.wait = out.period;   // never claim more than one window
    if (!out.limit && !out.period && !out.wait && out.remaining === null) return null;
    return out;
  }
  /* One sentence about the helper's own gate, when it reports one. Absent is the normal case and prints nothing. */
  function companionGate(){
    if (!LOCAL.until) return "";
    var left = Math.round(LOCAL.until - Date.now() / 1000);
    if (!(left > 0)) return "";
    return "The local companion is holding its own requests for about " + waitWord(left) + ".";
  }

  /* What a companion /match/<id>/status says about waiting. It is the source that knows when it last asked the provider,
     so its number is preferred to one inferred from the provider's own body. Nothing is returned unless it was read. */
  function statusWait(st){
    if (!st) return 0;
    var gate = st.quota || null, wait = 0, i;
    var v = [st.retry_after, st.next_request_in, st.wait_s, gate && gate.retry_after, gate && gate.next_request_in];
    for (i = 0; i < v.length; i++) if (isFinite(+v[i]) && +v[i] > 0){ wait = Math.round(+v[i]); break; }
    /* The companion's own schedule for the next pull. Epoch seconds or milliseconds, and later than the quota answer
       wins: whichever is further away is when something can actually happen. */
    if (st.next_pull_at !== undefined && st.next_pull_at !== null && isFinite(+st.next_pull_at)){
      var at = +st.next_pull_at;
      if (at > 1e12) at = at / 1000;
      var pull = Math.round(at - Date.now() / 1000);
      if (pull > wait) wait = pull;
    }
    if (gate && gate.until !== undefined && isFinite(+gate.until)){
      var until = +gate.until;
      if (until > 1e12) until = until / 1000;
      var left = Math.round(until - Date.now() / 1000);
      if (left > wait) wait = left;
    }
    return wait > 0 ? wait : 0;
  }

  function periodWord(seconds){
    var s = Number(seconds) || 0;
    if (s === 60) return "a minute";
    if (s === 3600) return "an hour";
    if (s > 0 && s % 3600 === 0) return (s / 3600) + " hours";
    if (s > 0 && s % 60 === 0) return (s / 60) + " minutes";
    return s + " seconds";
  }
  function waitWord(seconds){
    var s = Math.max(0, Number(seconds) || 0);
    if (s >= 3600){
      var h = Math.round(s / 3600);
      return h + (h === 1 ? " hour" : " hours");
    }
    if (s >= 60){
      var m = Math.round(s / 60);
      return m + (m === 1 ? " minute" : " minutes");
    }
    return (s === 1 ? "1 second" : s + " seconds");
  }
  // The rate-limited card's body, from the numbers when there are any and from the old sentence when there are not.
  function rateLimitedBody(err, source){
    var q = (err && err.quota) || null;
    if (!q){
      return "api.deadlock-api.com rate-limits per address, and this one has been asked for a lot of matches in a short " +
        "time. Wait a minute, then Retry.";
    }
    var out;
    if (q.limit && q.period){
      out = "api.deadlock-api.com allows " + q.limit + (q.limit === 1 ? " request" : " requests") + " " +
        periodWord(q.period) + " from this address";
      if (q.remaining === 0) out += " and none are left";
      else if (q.remaining > 0) out += " and " + q.remaining + " are left";
      out += ";";
    } else {
      out = "api.deadlock-api.com has nothing left for this address;";
    }
    out += q.wait ? " try again in about " + waitWord(q.wait) + "." : " wait a minute, then Retry.";
    if (source === "companion") out += " That is the companion's own count, which is the one that knows when it last asked.";
    out += " A match the local companion already has needs none of this.";
    return out;
  }

  function fetchIn(url, opts, ms, what, headers){
    var o = {}, k;
    for (k in (opts || {})) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
    if (headers){
      o.headers = {};
      for (k in headers) if (Object.prototype.hasOwnProperty.call(headers, k)) o.headers[k] = headers[k];
      if (opts && opts.headers) for (k in opts.headers) if (Object.prototype.hasOwnProperty.call(opts.headers, k)) o.headers[k] = opts.headers[k];
    }
    // one controller per request: the timer aborts THIS request, and a Retry builds a fresh one
    var controller = (typeof AbortController !== "undefined") ? new AbortController() : null;
    if (controller) o.signal = controller.signal;
    return new Promise(function(resolve, reject){
      var done = false, timer = 0;
      function settle(fn, value){
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        fn(value);
      }
      timer = setTimeout(function(){
        if (controller){ try { controller.abort(); } catch (e) { /* already settled */ } }
        settle(reject, timeoutError(ms, what));
      }, ms);
      // both callbacks, so the abort lands here and never becomes an unhandled rejection of its own
      fetch(url, o).then(function(r){ settle(resolve, r); }, function(e){ settle(reject, e); });
    });
  }

  function getJSON(url, ttlMs){
    var key = CACHE_PREFIX + url;
    if (!ttlMs) return beyondShelves(key, url, ttlMs);
    var cached = cacheGet(key, ttlMs);
    // A hit is served from this browser's own store; saying "api" for it would be a lie.
    if (cached) { SOURCE.browser++; return Promise.resolve(cached); }
    /* THE SECOND SHELF IS ASKED BEFORE ANYONE IS, and a hit there means no request at all — not to the companion,
       not to the provider, not to the copy beside the page. This is the one place a match stops costing anything the
       second time it is opened. */
    return idbRead(key, ttlMs).then(function(kept){
      if (kept) { SOURCE.browser++; return kept; }
      return beyondShelves(key, url, ttlMs);
    });
  }
  /* Everything a cache miss does, in the order the owner fixed: the copy beside the page, the companion, then the
     public archive, then the provider. Kept as its own function so the two shelves above are the only new thing in
     this path.

     THE ARCHIVE HAS NO STEP IN THIS FUNCTION, and that is not an omission. beyondShelves answers the provider's own
     URLs — a match's metadata document and the three asset tables — and the public archive publishes neither: it holds
     demo indexes and their parquet artifacts, which this page reads through demoIndex() below, where the store sits
     exactly here in the order: after the companion has failed, before the provider is asked. A step here that could
     only ever answer "" would be a step a reader has to prove is dead; the order lives in the one place that has the
     documents to honour it. */
  function beyondShelves(key, url, ttlMs){
    /* THE COPY BESIDE THE PAGE COMES FIRST for the three asset tables: same origin, no preflight, 377 KB pruned
       instead of the companion's 7.8 MB verbatim (tools/vendor-assets.mjs exists for exactly this). The companion is
       then the fallback and the refresher, which is the order getJSON had backwards. A match document is never
       bundled, so that path is unchanged. */
    var shippedFirst = bundledPath(url);
    if (shippedFirst){
      return fetchIn(shippedFirst, {}, LOCAL_TIMEOUT_MS, "this page's own assets").then(function(r){
        return r.ok ? r.json() : null;
      }).catch(function(){ return null; }).then(function(fromPage){
        if (fromPage){ SOURCE.bundled++; return fromPage; }
        return localThenProvider();
      });
    }
    return localThenProvider();

    function localThenProvider(){
    return probeLocal().then(function(){
      var local = localUrl(url);
      if (!local) return null;
      // A miss here is normal (a half-filled cache, or a match the helper has not finished): the archive or the
      // provider answers next.
      return fetchIn(local, { mode: "cors", cache: "no-store" }, PROVIDER_TIMEOUT_MS, "the local companion").then(function(r){
        return r.ok ? r.json() : null;
      }).catch(function(){ return null; });
    }).then(function(fromLocal){
      if (fromLocal) { SOURCE.local++; if (ttlMs) cacheRemember(key, fromLocal); return fromLocal; }
      // Third: the copy that ships with the page (the asset tables only — a match document is never bundled).
      // Deliberately not cached — it is same-origin and free, so keeping a second copy in localStorage would only
      // blur which one answered.
      var shipped = bundledPath(url);
      if (shipped){
        return fetchIn(shipped, {}, LOCAL_TIMEOUT_MS, "this page's own assets").then(function(r){
          return r.ok ? r.json() : null;
        }).catch(function(){ return null; }).then(function(fromPage){
          if (fromPage){ SOURCE.bundled++; return fromPage; }
          return askProvider();
        });
      }
      return askProvider();

      function askProvider(){
      return fetchIn(url, { mode: "cors" }, PROVIDER_TIMEOUT_MS, "api.deadlock-api.com", providerKey(url)).then(function(r){
        if (!r.ok){
          // a 429 body says how much allowance is left and when it comes back: carry it on the error, and let the card
          // decide whether it is allowed to print it
          var told = r.headers && r.headers.get ? r.headers.get("retry-after") : null;
          return r.text().then(function(text){
            var e = new Error(url.replace(API, "") + " -> HTTP " + r.status);
            e.status = r.status;
            e.quota = r.status === 429 ? quotaFrom(text, told) : null;
            throw e;
          }, function(){
            var e2 = new Error(url.replace(API, "") + " -> HTTP " + r.status);
            e2.status = r.status;
            throw e2;
          });
        }
        return r.json().then(function(data){ SOURCE.api++; if (ttlMs) cacheRemember(key, data); return data; });
      });
      }
    });
    }
  }
  var TTL_ASSET = 24 * 3600 * 1000;   // the map art and the hero table: once a day is enough
  var TTL_MATCH = 6 * 3600 * 1000;    // a played match's metadata never changes
  /* WHETHER THIS RECORD OWNS A MAP IMAGE AT ALL. The loading sheet is not allowed to lift over an empty map plate, and it
     is not allowed to wait for one that is never coming either: `setArt` flips this the first time a record actually
     hands over a url, so a match whose map asset has no image behind it never holds the sheet. */
  var ART_SET = false;
  function setArt(id, url, opacity){
    var el = document.getElementById(id);
    if (!el) return;
    if (url){ el.setAttribute("href", url); ART_SET = true; }
    el.setAttribute("opacity", String(opacity));
  }
  /* ---------------- net worth: the only per-time economy in the record ----------------
     `players[].stats` is a ~3-minute series of { time_stamp_s, net_worth }. Anything between two samples is an
     interpolation and the last sample is held after it, because the record stops there. A player with no rows
     has no worth at all: worthAt returns null, and every caller says so rather than printing a number. This is
     the one helper the Net pane and the band's team totals both read. */
  function worthRows(p){
    if (p._w) return p._w;
    var out = [], rows = p.stats || [];
    for (var i = 0; i < rows.length; i++){
      var r = rows[i];
      if (!r) continue;
      var t = Number(r.time_stamp_s), w = Number(r.net_worth);
      if (!isFinite(t) || !isFinite(w)) continue;
      out.push([t, w]);
    }
    out.sort(function(a, b){ return a[0] - b[0]; });
    if (out.length && out[0][0] > 0) out.unshift([0, 0]);   // souls start at zero, so interpolate from there
    p._w = out;
    return out;
  }
  function worthAt(p, t){
    // No series: the document's own final souls figure, interpolated from nothing. See finalOnly().
    if (finalOnly(p)) return p.net;
    var w = worthRows(p);
    if (!w.length) return null;
    if (t <= w[0][0]) return w[0][1];
    for (var i = 1; i < w.length; i++){
      var a = w[i - 1], b = w[i];
      if (t <= b[0]){
        var span = b[0] - a[0];
        return span > 0 ? a[1] + (b[1] - a[1]) * ((t - a[0]) / span) : b[1];
      }
    }
    return w[w.length - 1][1];
  }

  /* A player's samples: 1 Hz, per-player box, dead samples carried forward from the last living one, and a
     respawn teleport marked so nothing interpolates across it. A death→respawn jump is a straight line over
     the whole map at 1 Hz: CUT_UNITS_S is the speed above which a step is a teleport, not movement. */
  var CUT_UNITS_S = 1500;
  function samplesOf(p, res){
    var xs = p.x_pos || [], ys = p.y_pos || [], hp = p.health || [];
    var x0 = p.x_min, x1 = p.x_max, y0 = p.y_min, y1 = p.y_max;
    /* THE DIVISOR IS THE DOCUMENT'S OWN. Every one of the 34 documents the box holds publishes 16 383 on both axes, so
       this is the same number the page used to hardcode — but a match that published another resolution would have been
       drawn wrong by exactly (16383/res), with nothing on screen to say so. `match_paths.x_resolution` is the contract;
       the fallback is the only number ever observed. */
    var rx = Number(res && res.x_resolution) || 16383, ry = Number(res && res.y_resolution) || 16383;
    var pts = [], hpOut = [], jump = [], k, last = null, prevWorld = null;
    for (k = 0; k < xs.length; k++){
      var live = hp.length ? (hp[k] || 0) > 0 : true;
      var wx = x0 + (xs[k] / rx) * (x1 - x0);
      var wy = y0 + (ys[k] / ry) * (y1 - y0);
      var px = plotX(wx), py = plotY(wy);
      if (live){
        if (prevWorld && Math.hypot(wx - prevWorld[0], wy - prevWorld[1]) > CUT_UNITS_S) jump[k] = true;
        prevWorld = [wx, wy];
        last = [px, py];
      }
      pts.push(last ? [last[0], last[1]] : [px, py]);
      hpOut.push(hp.length ? (hp[k] || 0) : 100);
    }
    // leading dead samples have no live predecessor: borrow the first live one rather than draw a corner
    for (k = 0; k < pts.length; k++){
      if (hp.length && (hp[k] || 0) > 0) break;
      if (last) pts[k] = [last[0], last[1]];
    }
    return { path: pts, hp: hpOut, jump: jump };
  }
  function drawStructures(positions){
    gStructures.innerHTML = "";
    Object.keys(positions || {}).forEach(function(name){
      var at2 = positions[name];
      if (!at2 || at2.left_relative === undefined) return;
      var team = name.indexOf("team0_") === 0 ? "1" : name.indexOf("team1_") === 0 ? "2" : "";
      if (!team) return;
      var x = at2.left_relative * 1000, y = at2.top_relative * 1000;
      var core = name.indexOf("_core") > 0, titan = name.indexOf("_titan") > 0;
      var side = core ? 22 : titan ? 18 : 13;
      // One group per structure, carrying the asset's own name, so paintStructures can read the fall state off
      // OBJ_BY_KEY without re-deriving the geometry. The cross and the title live in the same group.
      var g = svgEl("g", { "data-key": name, opacity: "1" });
      g.appendChild(svgEl("rect", { x: x - side / 2, y: y - side / 2, width: side, height: side,
        transform: "rotate(45 " + x + " " + y + ")", fill: team === "1" ? "rgba(232,146,12,.85)" : "rgba(77,127,224,.85)",
        stroke: "rgba(6,8,5,.85)", "stroke-width": "1.5" }));
      var c = Math.round(side * 0.6);
      var cr = svgEl("g", { "data-role": "fell", display: "none" });
      cr.appendChild(svgEl("path", { fill: "none", stroke: "#FFED79", "stroke-width": "1.6", "stroke-linecap": "round",
        d: "M" + (x - c) + " " + (y - c) + "L" + (x + c) + " " + (y + c) +
           "M" + (x + c) + " " + (y - c) + "L" + (x - c) + " " + (y + c) }));
      g.appendChild(cr);
      g.appendChild(svgEl("title", {}));
      gStructures.appendChild(g);
    });
  }

  /* A structure reads as fallen from the second the record says it fell: dimmed to .25 with a cross over it, and
     the destruction clock in its title. Live ones are left exactly as drawStructures drew them. */
  var structSig = "";
  function paintStructures(){
    var guys = gStructures.childNodes, i;
    var sig = "";
    for (i = 0; i < guys.length; i++){
      var key = guys[i].getAttribute ? guys[i].getAttribute("data-key") : "";
      if (!key) continue;
      var s = OBJ_BY_KEY[key];
      if (s && s.t <= clockT) sig += key + ",";
    }
    if (sig === structSig) return;
    structSig = sig;
    for (i = 0; i < guys.length; i++){
      var g = guys[i], nm = g.getAttribute ? g.getAttribute("data-key") : "";
      if (!nm) continue;
      var o = OBJ_BY_KEY[nm], fallen = !!(o && o.t <= clockT);
      g.setAttribute("opacity", fallen ? "0.25" : "1");
      var cross = g.querySelector('[data-role="fell"]');
      if (cross) cross.setAttribute("display", fallen ? "" : "none");
      var ttl = g.querySelector("title");
      if (ttl) ttl.textContent = (o ? o.label : nm) + " \u00b7 " + (fallen ? "fell " + fmt(o.t) : "standing");
    }
  }
  function drawZiplines(paths){
    gZiplines.innerHTML = "";
    (paths || []).forEach(function(zip){
      var origin = zip.origin || [0, 0, 0];
      ["P0_points", "P1_points"].forEach(function(key){
        var pts = zip[key];
        if (!pts || pts.length < 2) return;
        var d = pts.map(function(p, i){
          return (i ? "L" : "M") + plotX(origin[0] + p[0]).toFixed(1) + " " + plotY(origin[1] + p[1]).toFixed(1);
        }).join(" ");
        gZiplines.appendChild(svgEl("path", { d: d, fill: "none", stroke: "rgba(255,239,215,.20)",
          "stroke-width": "2", "stroke-dasharray": "6 6" }));
      });
    });
  }
  function drawCamps(camps){
    gCamps.innerHTML = "";
    (camps || []).forEach(function(camp){
      if (camp.left_relative === undefined) return;
      var vault = camp.kind === "vault";
      var dot = svgEl("circle", { cx: camp.left_relative * 1000, cy: camp.top_relative * 1000,
        r: vault ? 6 : 4, fill: "rgba(174,170,148,.45)" });
      /* WHAT THIS DOT IS WORTH, on the dot itself and nowhere else: an SVG <title> is the browser's own tooltip AND the
         element's accessible name, so hover and a screen reader get the same sentence and the default map gains no
         text. A camp whose tier carries no price (a vault) keeps the title it always had — its kind — rather than a
         number nobody published. */
      var words = campWords(camp.kind);
      if (words){
        var t = document.createElementNS("http://www.w3.org/2000/svg", "title");
        t.textContent = words;
        dot.appendChild(t);
      }
      gCamps.appendChild(dot);
    });
    paintCampKey();
  }

  /* WHICH MATCH THIS DOCUMENT IS, said where the game's panel can hear it.
     A CEF panel hands the host script exactly one channel back: the document's title. It carries the CLOSE protocol
     and the fault report above, and now the match id — so the pak can compare what it asked for with what it got.
     A stale document is then a detected fault that reopens, instead of a map that quietly draws the last game. */
  function tellMatch(id){
    try { document.title = "2DPS:MATCH " + String(id); } catch (e) { /* no document */ }
  }

  /* ---------------- the record with no document: the replay's own scoreboard ----------------
     A match fetched from its replay has a `board` family and no metadata document. That family is one row per player per
     second, read off the game's own `CCitadelPlayerController`: health, max health, regen, respawn timer, alive, level,
     hero, gold, net worth, AP, K/D/A, kill streak, last hits, denies, NPC kills, hero and objective damage, both healing
     figures, the lane, and the hero pawn's position in the map frame. So a match is renderable from the replay alone,
     which is the point of the whole replay route: no document, no quota, no provider.

     What this builds is the DOCUMENT'S OWN SHAPE — `match_info.players[]` with `player_slot`, `team`, `hero_id`, the
     finals and a `stats[]` series — because every reader below already speaks it and a second shape would be a second
     implementation that could disagree. What it does not invent: the winner, the team score, the damage matrix, the
     objectives, accolades, ranks and names are facts this family does not carry, and the page already draws an absent
     figure as absent, the kills it can count as a tally, and no winner as no winner. */
  var BOARD_PATHS = null;   // slot -> that player's rows, for the path the map draws; built once per match
  var BOARD_S = 5;          // the `stats[]` series' step: the band is 40 columns, so 5 s is already finer than it

  /* A player's path from the board's own rows. The same rules `samplesOf` applies to `match_paths`, on the exact world
     coordinates instead of a quantisation box: a dead second carries the last living position forward (the marker
     hides itself while health is 0), and a step faster than CUT_UNITS_S is a respawn teleport, marked and never
     interpolated across. One sample per second is the contract the clock's index arithmetic needs, so a track that has
     a second it cannot place at all is not drawn rather than drawn wrong. */
  function boardSamples(rows){
    var pts = [], hp = [], jump = [], held = null, prev = null, first = null;
    for (var k = 0; k < rows.length; k++){
      var r = rows[k], h = Number(r.hp) || 0;
      var wx = Number(r.x), wy = Number(r.y);
      var at = (r.x === null || r.x === undefined || !isFinite(wx) || !isFinite(wy)) ? null : [plotX(wx), plotY(wy)];
      var live = at && h > 0 && Number(r.alive) !== 0;
      if (live){
        if (prev && Math.hypot(wx - prev[0], wy - prev[1]) > CUT_UNITS_S) jump[k] = true;
        prev = [wx, wy];
        held = at;
        if (!first) first = at;
      }
      pts.push(held || at);
      hp.push(h);
    }
    // a leading stretch with no place of its own borrows the first one that has it, exactly as samplesOf borrows the
    // first live sample: one coordinate per second is what the trail and the marker index by.
    for (var j = 0; j < pts.length; j++) if (!pts[j]) pts[j] = first;
    for (j = 0; j < pts.length; j++) if (!pts[j]) return { path: [], hp: [], jump: [] };
    return { path: pts, hp: hp, jump: jump };
  }

  /* ---------------- the damage family: who hit whom with what, and of which kind ----------------
     One row per (5 s bucket, player, source ability, citadel damage kind) — `t slot src kind dealt taken n`. MEASURED on
     match 154432237 after the extractor stopped counting a hero hit twice: 5 922 rows, 78 distinct `src`, and both
     figures are INCREMENTS over their bucket, not totals — one (player, source, kind) series walks 4, 4, 247, 41, 108 …
     — so every figure below is a SUM, and a figure "at a clock" is the sum of the buckets at or before it.

     WHAT THE TWO FIGURES ARE: **hero to hero only**, in both directions. That is the document's scope too, which is why
     the two can be compared at all:
       · `dealt` sums to 340 282 over the match and `taken` sums to 340 282 — the same number, because every damage event
         is one attacker's dealt and one victim's taken, and a family that makes those differ is a family that counted
         something twice. Against the game's own post-game document, `player_damage` (`dealt`) and `player_damage_taken`
         (`taken`) both land at a mean of x1.05 over the twelve players: dealt worst +17% (slot 3), taken worst +25%
         (slot 9). The document's total for each is 322 912, so the excess is +5.4% — the family sees damage the
         document does not count, and counting it once is the difference between +5% and +172%.
       · Neither figure is troopers, neutrals, bosses or structures. Those were in this family before the fix and are
         not any more; the document's `creep_damage` / `neutral_damage` / `boss_damage` counters have no counterpart
         here, and nothing below claims to reproduce them.
       · There is no unnamed bucket. All 78 source ids resolve through /v1/assets/items, so `named` (the `src > 0`
         scope) and `all` are the same number on this match. Both are kept — a family whose extractor could not name a
         source would put the difference in `src` 0, and a reader should not have to re-learn that when it happens.
       · `kind` is the game's own damage enum, and the shipped item table agrees with it: every one of the 13 `weapon`
         entries that appears carries kind 1, the 41 `ability` entries carry 2, and the entry the table literally calls
         "Melee" carries 3 — so 1/2/3 are named bullet/spirit/melee below. Only kind 7 appears beyond those three: the
         pair the abilities Bloodletting and Killing Blow report with `dealt` equal to `taken`, kept as "other" because
         nothing in the table names it. Kinds 0 and 4 were the unnamed-bucket's own and left with it. */
  var DMG_KIND = { 1: "bullet", 2: "spirit", 3: "melee" };
  function dmgKindWord(kind){ return DMG_KIND[kind] || "other"; }
  // the kind's own order: the three named kinds first, then whatever the family wrote that the table cannot name
  function dmgKindRank(kind){ return DMG_KIND[kind] ? kind : 99 + (isFinite(kind) ? kind : 0); }
  function boardDamage(rows){
    var out = {};
    if (!rows || !rows.length) return out;
    // A family that lost its identity columns decodes as one row per tick; 250 000 rows of it is not a damage report and
    // is refused as a whole, the same ceiling the board rows and the death rows get, rather than half-attached.
    if (rows.length > DEMO_MAX_LOCAL_ROWS) return out;
    for (var i = 0; i < rows.length; i++){
      var r = rows[i], slot = Number(r.slot), t = Number(r.t);
      if (!isFinite(slot) || !isFinite(t)) continue;
      var agg = out[slot] || (out[slot] = { rows: [], kinds: {}, sources: {}, all: { dealt: 0, taken: 0 },
        named: { dealt: 0, taken: 0 } });
      var kind = Number(r.kind), src = Number(r.src);
      var dealt = Number(r.dealt) || 0, taken = Number(r.taken) || 0, hits = Number(r.n) || 0;
      agg.rows.push({ t: t, kind: kind, src: src, dealt: dealt, taken: taken, n: hits });
      var k = agg.kinds[kind] || (agg.kinds[kind] = { kind: kind, dealt: 0, taken: 0, n: 0 });
      k.dealt += dealt; k.taken += taken; k.n += hits;
      var s = agg.sources[src] || (agg.sources[src] = { src: src, dealt: 0, taken: 0, n: 0 });
      s.dealt += dealt; s.taken += taken; s.n += hits;
      agg.all.dealt += dealt; agg.all.taken += taken;
      if (src > 0){ agg.named.dealt += dealt; agg.named.taken += taken; }
    }
    Object.keys(out).forEach(function(key){
      var agg = out[key];
      agg.rows.sort(function(a, b){ return a.t - b.t; });
      agg.kindList = Object.keys(agg.kinds).map(function(x){ return agg.kinds[x]; })
        .sort(function(a, b){ return dmgKindRank(a.kind) - dmgKindRank(b.kind); });
      // sources by what they dealt, and the ones that cannot be named (src 0) last whatever their size: a row of
      // "unknown source 68 456 taken" is a fact about the family, not a competitor for the top of a list
      agg.sourceList = Object.keys(agg.sources).map(function(x){ return agg.sources[x]; })
        .sort(function(a, b){ return (a.src > 0 ? 0 : 1) - (b.src > 0 ? 0 : 1) || b.dealt - a.dealt; });
      /* The cumulative step per row boundary, so "the figures at this clock" is a binary search and one read rather than
         a re-sum of the family at every one of the ~399 samples the board asks for. */
      var cum = [], d = 0, tk = 0, dn = 0, tn = 0;
      for (var j = 0; j < agg.rows.length; j++){
        var row = agg.rows[j];
        d += row.dealt; tk += row.taken;
        if (row.src > 0){ dn += row.dealt; tn += row.taken; }
        cum.push({ t: row.t, dealtAll: d, takenAll: tk, dealtNamed: dn, takenNamed: tn });
      }
      agg.cum = cum;
    });
    return out;
  }
  /* The family's running figures for one player at a clock: the last bucket boundary at or before it, or nothing when
     the first bucket is still ahead (this family starts at t = 5, so 0:00 is honestly empty rather than zero). */
  function damageAt(agg, t){
    if (!agg || !agg.cum || !agg.cum.length) return null;
    var lo = 0, hi = agg.cum.length;
    while (lo < hi){ var mid = (lo + hi) >> 1; if (agg.cum[mid].t <= t) lo = mid + 1; else hi = mid; }
    return lo ? agg.cum[lo - 1] : null;
  }

  function boardDocumentFrom(rows, itemRows, deathRows, id, resultRows, damageRows){
    if (!rows || !rows.length) throw new Error("the board family is empty");
    // the record path does not go through demoArtifacts, so the board family's frame is undone here as well; the paths
    // and the death positions below are the two things that would otherwise be drawn from the provider's frame
    rows = demoToWorld("board", rows);
    if (rows.length > DEMO_MAX_LOCAL_ROWS) throw new Error(rows.length + " board rows is over the family ceiling");
    var box = {}, slots = [];
    rows.forEach(function(r){
      var slot = Number(r.slot), t = Number(r.t);
      if (!isFinite(slot) || !isFinite(t)) return;
      if (!box[slot]) { box[slot] = []; slots.push(slot); }
      box[slot].push(r);
    });
    slots.sort(function(a, b){ return a - b; });
    var builds = boardBuilds(itemRows);
    // the damage family is read once, per player, before the tracks: its figures ride on the samples below as well as
    // on the finals, and a second scan for every one of the 399 steps would be the same rows added up 399 times
    var dmg = boardDamage(damageRows);
    var last = 0, players = [], paths = {};
    slots.forEach(function(slot){
      var track = box[slot].sort(function(a, b){ return Number(a.t) - Number(b.t); });
      var head = track[0], tail = track[track.length - 1];
      last = Math.max(last, Number(tail.t) || 0);
      /* The series the band interpolates. Every BOARD_S seconds and the last row, so the band's final column is the
         record's final figure rather than a value held from before the last step. `stats[]` is the only per-time
         economy the rest of this page knows how to read, and it is now 5 s instead of the document's ~180 s.

         Every counter in it is CUMULATIVE, which is what the document's own `stats[]` rows carry and what `sampleAt`
         is asked for at a clock. The counters are here, and not only in the finals, because several readers ask a
         sample what a player had at a second — and a replay's board is a better answer to that than the death feed
         it does not have. */
      var stats = [];
      var dz = dmg[slot] || null;
      for (var i = 0; i < track.length; i++){
        var at = track[i];
        if (Number(at.t) % BOARD_S === 0 || i === track.length - 1){
          var smp = {
            time_stamp_s: Number(at.t),
            net_worth: Number(at.net) || 0,
            kills: Number(at.kills) || 0,
            deaths: Number(at.deaths) || 0,
            assists: Number(at.assists) || 0,
            level: Number(at.level) || 0,
            denies: Number(at.denies) || 0,
            creep_kills: Number(at.last_hits) || 0,
            player_damage: Number(at.hero_dmg) || 0,
            player_healing: Number(at.hero_heal) || 0,
            boss_damage: Number(at.obj_dmg) || 0
          };
          /* THE DAMAGE FAMILY'S RUNNING FIGURES, on the sample the rest of the page reads at a clock. The keys are added
             only when the family answered: `sampleBits` tests `isFinite(+s.player_damage_taken)`, and `+null` is 0, so a
             key that is present but null would print "0 taken" instead of nothing. The first bucket is t = 5, so the
             clock at 0:00 reads "—" for damage, healing and taken alike, which is what the other two already did. */
          var dat = damageAt(dz, Number(at.t));
          if (dat){
            smp.player_damage_taken = dat.takenNamed;
            smp.damage_taken_all = dat.takenAll;
            smp.damage_dealt_all = dat.dealtAll;
          }
          stats.push(smp);
        }
      }
      players.push({
        account_id: Number(head.account) || 0,
        player_slot: slot,
        // the family's team is already 0|1, the document's own frame: 0 is The Hidden King, 1 The Archmother
        team: Number(head.team) === 1 ? 1 : 0,
        hero_id: Number(head.hero) || 0,
        assigned_lane: Number(tail.lane),
        level: Number(tail.level) || 0,
        kills: Number(tail.kills) || 0,
        deaths: Number(tail.deaths) || 0,
        assists: Number(tail.assists) || 0,
        net_worth: Number(tail.net) || 0,
        last_hits: Number(tail.last_hits) || 0,
        denies: Number(tail.denies) || 0,
        // the finals the record carries, in the field names the roster below already reads
        player_damage: fig(Number(tail.hero_dmg)),
        /* THE ONE FIGURE THE BOARD FAMILY DOES NOT CARRY. `player_damage` above is the board's own `hero_dmg`, and it is
           the document's `player_damage` to the unit (measured: 32 220 / 33 063 / 23 065 on slots 1, 4 and 3 against the
           document's own last sample, all three equal). Damage TAKEN has no board column, so it comes from the damage
           family here — restricted to the rows that name a source, which is the document's own scope, and NOT from the
           unrestricted sum (see boardDamage above for both numbers and why). A set with no damage family keeps the
           `null` this field has always had, and every reader already draws that as absent. */
        player_damage_taken: dz ? fig(dz.named.taken) : null,
        player_healing: fig(Number(tail.hero_heal)),
        // the family's own totals, unfiltered and unjudged: what this slot did to anything, and what came back at it,
        // every source included. `damage_taken_all - player_damage_taken` is therefore the damage no ability of a player
        // accounts for, and the pane prints it as its own row rather than hiding it inside a total.
        damage_dealt_all: dz ? fig(dz.all.dealt) : null,
        damage_taken_all: dz ? fig(dz.all.taken) : null,
        damage_by_kind: dz ? dz.kindList : null,
        damage_by_source: dz ? dz.sourceList : null,
        // the build, in the document's own field names: what, when bought, when sold
        items: builds[slot] || [],
        stats: stats
      });
      paths[slot] = track;
    });
    BOARD_PATHS = paths;
    /* THE KILL FEED. Every track is in hand by now, so the deaths go on last: a death's place is its victim's own row
       in its own track, which is the only coordinate a `deaths` row can borrow without inventing one. */
    boardDeaths(players, paths, deathRows);
    /* WHO WON, AND BY HOW MUCH. The `result` family is two rows, one per side: that side's score and a win flag. The
       document publishes the same two facts as `winning_team` and `team_score`, so they go into the same fields and
       every reader below — the strip's winner stamp, the career panel's won/lost, the band's two sides — is unchanged.
       The score is the game's own `CCItadelTeam.m_iScore`; the game's document carries `team_score: []` for this mode,
       so nothing external can corroborate it and `result_check` prints that rather than pretending otherwise.
       A set exported before the family existed has no rows and gets `winning_team: null`, which is what the header
       already words as "no winner in the record" — never a guess. */
    var win = null, score = [];
    (resultRows || []).forEach(function(r){
      var team = Number(r.team);
      if (team !== 0 && team !== 1) return;
      score[team] = Number(r.score);
      if (Number(r.win) === 1) win = team;
    });
    var mi = { match_id: Number(id), duration_s: last, players: players, winning_team: win, from_board: true };
    if (score.length === 2 && isFinite(score[0]) && isFinite(score[1])) mi.team_score = score;
    return { match_info: mi };
  }

  /* THE DEATHS FAMILY, IN THE DOCUMENT'S OWN SHAPE. One row per hero death — `t victim killer a1..a5 assists headshot`,
     `player_slot` values 1..12 — rebuilt into `players[].death_details[]` so that every reader below it (the band's kill
     markers, the map's death rings and pings, the events pane, the strips' K/D tally, the winner's tally) draws a
     replay-only match exactly as it draws a document one. Nothing downstream of this function knows which source it is
     reading, which is the point: the shape is the interface.

     WHAT IS REBUILT, AND WHAT IS LEFT OUT RATHER THAN GUESSED AT:
       - `game_time_s` is the row's own second and `killer_player_slot` its killer, both already in the document's
         numbering (measured: 122 comparisons / 0 failures against the game's own post-game document on 154432237);
       - `death_pos` is the victim's own board position at that second and `killer_pos` the killer's, so the ping lands
         on the same trail the map already draws. It is a 1 Hz sample of where the player was, NOT the document's
         full-precision death position: a hero that moves inside the second moves, and this cannot see it. Omitting it
         instead would drop the ping entirely — the importer below discards a death with no place — so the sample is
         used and named here rather than the ping being lost;
       - `time_to_kill_s` and `death_duration_s` are NOT emitted: neither message in the artifact carries them, and a
         zero would read as "0.0 s from first hit to death" on every row;
       - THE ABILITY A KILL IS ATTRIBUTED TO IS NOT EMITTED. A document path has no ability field either: the events
         pane infers a damage source from the damage matrix (`killSource`), and a replay-only match has no damage
         matrix. So the row says the weapon is unknown (see `rowTitle`), which is the truth, instead of naming one.
       - `assister_player_slots` and `headshot` are extras the artifact DOES carry and a document's `death_details[]`
         does not. They are emitted only when the row has them (a document entry therefore never gains the keys), and
         they reach the row's tooltip; nothing else is drawn from them.

     THE FRAME, WHICH IS NOT CONVERTED HERE. The `board`/`deaths` coordinates are in the provider's grid frame — the
     replay's own `frame()` publishes the shift, and measured against the document on 154432237 the two differ by
     (-1075.394, +1075.188) world units on all 85 deaths and on 2 288 sampled player-seconds (median, both axes). Every
     layer this page draws from the board family (trails, markers, these pings) is in that one frame, so the ping lands
     where the trail it belongs to is; converting here alone would put the ping 1 500 units off its own victim's trail,
     and converting every layer is its own change with its own verification. Recorded rather than fixed in one layer. */
  function boardDeaths(players, paths, deathRows){
    var bySlot = {};
    players.forEach(function(p){ bySlot[p.player_slot] = p; });
    if (!deathRows || !deathRows.length) return;
    // A family that lost its identity column decodes as one row per tick; 250 000 rows of it is not a kill feed and is
    // refused as a whole, the same ceiling the board rows get, rather than half-attached to the roster.
    if (deathRows.length > DEMO_MAX_LOCAL_ROWS) return;
    deathRows.forEach(function(r){
      var victim = Number(r.victim), t = Number(r.t), killer = Number(r.killer);
      var card = bySlot[victim];
      if (!card || !isFinite(t)) return;
      var vpos = boardPosAt(paths[victim], t);
      if (!vpos) return;                       // this player is nowhere in the artifact, so there is no place to draw
      var entry = { game_time_s: t, killer_player_slot: killer, death_pos: { x: vpos[0], y: vpos[1] } };
      var kpos = boardPosAt(paths[killer], t);
      if (kpos) entry.killer_pos = { x: kpos[0], y: kpos[1] };
      var assists = [];
      for (var i = 1; i <= 5; i += 1){
        var a = Number(r["a" + i]);
        if (a > 0 && bySlot[a]) assists.push(a);   // a slot no card answers to is not an assister this page can name
      }
      if (assists.length) entry.assister_player_slots = assists;
      if (Number(r.headshot) === 1) entry.headshot = true;
      (card.death_details || (card.death_details = [])).push(entry);
    });
    players.forEach(function(p){
      if (p.death_details) p.death_details.sort(function(a, b){ return a.game_time_s - b.game_time_s; });
    });
  }

  /* A player's position at a second, as [x, y] in the artifact's own frame, or null when that player has no position
     anywhere in it. The row for that second, else the last row at or before it, else the first row that has one — the
     same rule `boardSamples` uses for a trail ("a leading stretch with no place of its own borrows the first one that
     has it"), so a ping cannot land somewhere the victim's own trail never went. */
  function boardPosAt(track, t){
    if (!track || !track.length) return null;
    var ok = function(r){ return r.x !== null && r.x !== undefined && r.y !== null && r.y !== undefined &&
      isFinite(Number(r.x)) && isFinite(Number(r.y)); };
    var pick = null, k;
    for (k = 0; k < track.length; k++){
      if (Number(track[k].t) > t) break;
      if (ok(track[k])) pick = track[k];
    }
    if (!pick) for (k = 0; k < track.length && !pick; k += 1) if (ok(track[k])) pick = track[k];
    return pick ? [Number(pick.x), Number(pick.y)] : null;
  }

  /* A BUILD, FROM THE ITEM FAMILY. One row per purchase and sale the replay's two messages report, in the document's own
     field names (`item_id`, `game_time_s`, `sold_time_s`) so every reader below draws it as it always has. A sale pairs
     with the most recent unsold purchase of the same item for the same player, which is what the document means by
     `sold_time_s` on the bought row; a sale with nothing to pair with is kept as a purchase at the sale's second,
     because an owned-then-gone item is still part of the build. There is no price and no upgrade tree: the messages do
     not carry them, and a zero would be a figure the record never said. */
  function boardBuilds(rows){
    var bySlot = {};
    (rows || []).forEach(function(r){
      var slot = Number(r.slot), t = Number(r.t), item = Number(r.item);
      if (!isFinite(slot) || !isFinite(t) || !item) return;
      var list = bySlot[slot] || (bySlot[slot] = []);
      if (Number(r.sell) === 0) list.push({ item_id: item, game_time_s: t, sold_time_s: 0, upgrade_id: 0 });
      else {
        for (var i = list.length - 1; i >= 0; i--){
          if (list[i].item_id === item && !list[i].sold_time_s){ list[i].sold_time_s = t; t = -1; break; }
        }
        if (t >= 0) list.push({ item_id: item, game_time_s: t, sold_time_s: 0, upgrade_id: 0 });
      }
    });
    Object.keys(bySlot).forEach(function(k){
      bySlot[k].sort(function(a, b){ return a.game_time_s - b.game_time_s; });
    });
    return bySlot;
  }

  /* The record from the replay, when the document is not there. Cheap to ask and cheap to refuse: a source that has no
     board family, or a match it has not parsed, rejects here and the document's own failure is what gets reported.
     The same two paths are answered by a picked file set and by the public archive, which is why this asks the seam
     (and the archive) rather than the network directly. */
  function boardDocument(id){
    /* THE RECORD CAN WAIT FOR A VIEW. This function is the one place the `board` family is ever fetched (1 579 223 B,
       49% of an archived match), and it is only reached when the record has to be built from the replay — no metadata
       document, no game board. `RECORD.want` is raised by the four views that read `players` (see demoNeedBoard), so a
       reader who only wants the map never pays for the roster; the moment one of those views is shown, `loadInto` runs
       again with the demand raised and the record arrives through the same path it always did. Nothing is fetched here
       before that: not the board, and not the four cheap families either, because a record with no roster is not half a
       record, it is nothing. */
    if (!RECORD.want){
      RECORD.pending = String(id);
      return Promise.resolve(null);
    }
    RECORD.pending = "";
    /* THREE SOURCES HOLD A REPLAY — the companion, a picked file set, and the public archive — so whether there is a
       board to read is no longer a question about the companion's health. demoIndex() asks them in that order and its
       miss names the ones that did not answer, which is a better sentence than this guard ever had. */
    return demoIndex(id).then(function(src){
      var man = src.man;
      // the replay names this document carries, before its rows: the roster is drawn from them below
      if (namesFromReplay(man)) namesArrived();
      var fams = demoManifestFams(man), board = null, items = null, deaths = null, result = null, damage = null;
      for (var i = 0; i < fams.length; i++){
        if (fams[i].id === "board") board = fams[i];
        if (fams[i].id === "items") items = fams[i];
        if (fams[i].id === "deaths") deaths = fams[i];
        if (fams[i].id === "result") result = fams[i];
        if (fams[i].id === "heroDamage") damage = fams[i];
      }
      if (!board) throw new Error("the replay's index lists no board family for this match");
      /* THE SAME SEAM THE LAYERS USE (demoFamilyBytes): the container when the match names one, the family's own file
         otherwise — so the record and the layers cannot disagree about where a byte came from. */
      var take = function(f, optional){
        if (!f) return Promise.resolve(null);
        return demoFamilyBytes(src, f).then(function(got){
          // a path of the other source's shape is a miss, not a fetch — demoFamilyBytes says so with no bytes at all
          if (got.buf === null || got.buf === undefined)
            throw new Error(f.id + " names a path the source that answered cannot serve");
          return { id: f.id, buf: got.buf, optional: optional !== false };
        });
      };
      // The board is the record and its absence is fatal; the build, the deaths, the result and the damage are optional
      // parts of it, because a match whose item stream, death feed, result row or damage family is missing is still a
      // match. One missing artifact must not cost the roster.
      // THE LIST IS `demoRecordFams`, not five literals: that is the one declaration of which record families ride
      // together and of the fact that `board` is the one behind the gate, so the page and its test read the same rule.
      var want = demoRecordFams(fams);
      var jobs = want.map(function(f){
        var read = take(f, f.id !== "board");
        return f.id === "board" ? read : read.catch(function(){ return null; });
      });
      return Promise.all(jobs).then(function(held){
        // A family that did not arrive is a job with no bytes, which decodeEach answers with `rows: null`.
        return decodeEach(held.map(function(h){ return h || { id: "", buf: null, optional: true }; }));
      }).then(function(parts){
        var byId = {};
        parts.forEach(function(part){ if (part && part.id) byId[part.id] = part.rows; });
        return boardDocumentFrom(byId.board || null, byId.items || null, byId.deaths || null, id,
          byId.result || null, byId.heroDamage || null);
      });
    });
  }

  /* THE MATCH ITSELF, from the document when there is one and from the replay's board when there is not. The document's
     own failure is what the page reports if both are missing: the board is a fallback, not a second truth, and a
     reader deserves the reason the primary source gave.
     A FILE SET GOES STRAIGHT TO THE BOARD. Ten files from the exe carry no metadata document, and asking the provider
     for one would spend a slot of a three-an-hour budget on a document the files already answer — so the fallback here
     is not a fallback, it is the record. */
  function matchDocument(id){
    /* THE GAME'S OWN BOARD, when the pak read one off the post-game screen. It is the freshest record that can exist
       for a match played a minute ago, it costs nothing, and it is drawn on the first frame; the helper is asked
       behind it by `watchBox`, and a complete record replaces this one without the reader doing anything. Set on the
       first pass only (`GAME.spent`), or the second pass would answer from the same stale board forever. */
    if (gameHave(id)){
      MATCH_SOURCE = "the game's own scoreboard";
      /* ITEMS FROM THE PROVIDER ON THE FIRST PAINT (2026-12-18): the game's own board carries no item identities on
         this client — the capture probe found the ItemsContainer full of filled CitadelModIcons but no id attribute
         and no readable image stem — so its document's players have empty items and the first paint draws no icons.
         The provider metadata carries the builds (browser opens prove it); fetch it alongside and fill only the
         players whose items are empty, matched by slot. Same request a browser open already spends, so the hourly
         allowance is unchanged. The game board still stands if the provider does not answer. */
      return getJSON(API + "/matches/" + id + "/metadata", TTL_MATCH).then(function(pdoc){
        try {
          var gp = (GAME.doc && GAME.doc.match_info && GAME.doc.match_info.players) || [];
          var pp = (pdoc && pdoc.match_info && pdoc.match_info.players) || [];
          gp.forEach(function(g){
            if (g.items && g.items.length) return;
            for (var i = 0; i < pp.length; i++){
              if (Number(pp[i].player_slot) === Number(g.player_slot) && pp[i].items && pp[i].items.length){ g.items = pp[i].items; break; }
            }
          });
        } catch (e) { /* provider shape moved: the game board still stands */ }
        return GAME.doc;
      }, function(){ return GAME.doc; });
    }
    /* A DEFERRED RECORD IS AN EMPTY DOCUMENT, NOT A FAILURE. `boardDocument` answers null when nobody has asked for
       the record yet, and the page draws what it can: the map, its own asset tables and the layer families that were
       fetched. `players` is then empty and `DURATION` 0, which every reader in this page already handles — the strip
       says no match is loaded, and `renderBoard` says the record is being read instead (see recordPending). The moment
       a view that needs the roster is shown, demoNeedBoard() raises the demand and the ordinary load replaces this. */
    var emptyDoc = { match_info: { players: [] } };
    if (filesHave(id)){
      return boardDocument(id).then(function(doc){
        MATCH_SOURCE = "the replay's own board";
        return doc || emptyDoc;
      });
    }
    return getJSON(API + "/matches/" + id + "/metadata", TTL_MATCH).then(function(doc){
      MATCH_SOURCE = "the companion's document";
      return doc;
    }, function(err){
      return boardDocument(id).then(function(doc){
        if (doc){ MATCH_SOURCE = "the replay's own board"; return doc; }
        /* A BOARD ALREADY DRAWN IS NOT REPLACED BY NOTHING. This is the upgrade load — the box said the record
           was there, `loadInto` reset the page for it, and neither the provider nor the box answered with one.
           `GAME.spent` keeps this board from answering the FIRST pass (a stale board must not stand in front of
           a record that exists), but on this last resort there is no fresher record to stand in front of, and
           answering from the board the fragment delivered keeps the header, the roster and the duration on
           screen instead of replacing them with an empty document. The box is still watched, so the real
           record replaces the board the moment it lands. */
        if (GAME && String(GAME.id) === String(id) && GAME.doc && GAME.doc.match_info){
          MATCH_SOURCE = "the game's own scoreboard";
          return GAME.doc;
        }
        MATCH_SOURCE = "the replay's own board";
        return emptyDoc;
      }, function(){ throw err; });
    });
  }

  /* ONE SENTENCE, TWO RECORDS. A replay-only match used to say "the kills are the board's own tally", which was true
     when the board's per-player `kills` column was all there was. The `deaths` family is now read when the artifact set
     has it, and then who killed whom is the record's own pairing rather than a count, so the sentence has to say which
     of the two answered — a reader who is told the wrong one cannot tell a missing feed from an empty match. */
  function killFeedNote(){
    return deaths.length
      ? "Who killed whom is read from the replay's own deaths family — one row per death, naming the killer, the " +
        "assisters and the headshot, with the second it happened at — so the kill feed is the record's own pairing; " +
        "the ability a kill came from is the one thing it leaves out, because the death message carries no weapon."
      : "The kills are the board's own tally.";
  }
  /* The one load. Everything the page draws comes out of these three answers. */
  function loadMatch(id){
    var jobs = [matchDocument(id), getJSON(API + "/assets/map", TTL_ASSET)];
    jobs.push(getJSON(API + "/assets/heroes", TTL_ASSET).catch(function(){ return []; }));
    // NOT the item table. This address gets THREE requests an hour from the provider, and /v1/assets/items — 782 entries
    // that only the kill feed's icons read — was the fourth. It is asked for on first use instead (ensureItems below),
    // so a cold open is metadata + map + heroes and fits the allowance exactly.
    return Promise.all(jobs).then(function(res){
      var info = (res[0] && res[0].match_info) || {}, assets = res[1] || {}, heroes = res[2] || [];
      heroes.forEach(function(h){
        if (!h || !h.id) return;
        noteHero(h);
        HERO_NAME[h.id] = h.name;
        // the game's own minimap hero icon; the small portrait is the fallback
        var im = h.images || {};
        HERO_ICON[h.id] = imgSrc(im.minimap_image_webp || im.minimap_image || im.icon_image_small_webp || im.icon_image_small || "");
        /* THE PAINTED CARD, which is what the versus veil draws. The asset publishes it beside the two icons this page
           has always read; a pruned bundled copy carries only the icons, and then the veil falls back to them. */
        HERO_CARD[h.name] = imgSrc(im.icon_hero_card_webp || im.icon_hero_card ||
                                   im.top_bar_vertical_image_webp || im.top_bar_vertical_image || "");
        noteSquare(h);
      });
      DURATION = Number(info.duration_s) || 0;
      MATCH = { id: String(id), loaded: true, why: "", from: MATCH_SOURCE };
      tellMatch(id);
      /* THE ONE FEED THAT MATTERS: a match this page has actually drawn is a match it may have to offer back later,
         when the game will not name the next one, the companion is not running and the provider is out of budget.
         Written once, first sighting only — see the SEEN store below. */
      seenTouch(id);
      /* A restored view is set BEFORE the match arrives (setView runs at boot, the record lands later), so whatever
         panel was open has to be built once the players exist. Without this, reloading on the Table, Player or VS tab
         came back to an empty panel over a loaded match: the map had all twelve portraits and the panel said "two
         players are needed". */
      renderActiveView();
      MI = info;

      // Art. mid_tunnels and rat_tunnels are two more full renders of the same city, so they start at 0: they are
      // a mode set from the Display menu, never a stack over the base map.
      setArt("artBase", assets.images && assets.images.mid, 1);
      setArt("artTunnels", assets.images && assets.images.mid_tunnels, 0);
      setArt("artRats", assets.images && assets.images.rat_tunnels, 0);
      setArtMode(artMode);
      ASSET = assetToWorld(assets);
      var line = document.getElementById("matchLine");
      // an auto-opened match keeps saying where its id came from, even once the duration is known: the reader never
      // asked for this match, so the header owes them the reason it is on screen at all
      // A MATCH WHOSE RECORD IS ON REQUEST HAS NO LENGTH YET, and "· 0 min" is a figure the record never said. It says
      // what it is waiting for instead, which is also the sentence that tells a reader the Board tab is the way in.
      if (line) line.textContent = recordPending()
        ? "Match " + id + " \u00b7 record on request \u00b7 open the board to read it"
        : "Match " + id + " \u00b7 " + Math.round(DURATION / 60) + " min" + (autoWord(id) ? " \u00b7 " + autoWord(id) : "");
      var src = document.getElementById("srcLine");
      if (src){
        var reads = SOURCE.local + SOURCE.api + SOURCE.browser + SOURCE.bundled + SOURCE.store;
        // Every source that answered, named, in the order the sources are tried: the copy bundled with the page is not
        // "api", this browser's cache is not "api", and the public archive is neither of them.
        src.textContent = SOURCE.local ? "local" : SOURCE.store ? "archive" : SOURCE.bundled ? "bundled"
          : SOURCE.api ? "api" : reads ? "browser cache" : "api";
        var parts = [];
        if (SOURCE.local) parts.push(SOURCE.local + " from " + (LOCAL.home ? "the local companion" : "the public companion") + " at " + LOCAL_BASE);
        if (SOURCE.store) parts.push(SOURCE.store + " from the public archive at " + STORE_BASE);
        if (SOURCE.bundled) parts.push(SOURCE.bundled + " from the copy shipped beside this page (assets/)");
        if (SOURCE.browser) parts.push(SOURCE.browser + " from this browser's cache");
        if (SOURCE.api) parts.push(SOURCE.api + " from api.deadlock-api.com");
        src.title = "This map was assembled from " + reads + " document" + (reads === 1 ? "" : "s") + ": " +
          (parts.join(", ") || "nothing") + "." +
          (SOURCE.local ? "" : " No local companion answered on " + LOCAL_BASE + " (" + LOCAL.why + ").") +
          // AND WHEN THE REPLAY NAMED THEM, the header says so rather than letting the list above imply the provider
          // did. The index can land after this line (it is a separate read), so the same sentence is appended by
          // `paintNameSource` too — once, guarded by its own text.
          nameSourceNote();
        /* AND WHEN THERE WAS NO DOCUMENT AT ALL, the header says so. A record read from the replay's own board has no
           winner, no team score, no damage matrix and no accolades, and those absences are the record's, not this
           build's — a reader who is not told reads them as faults. WHICH SOURCE, exactly: a picked file set is named
           as files, because "local · replay" already means the companion and a reader who dropped ten files deserves
           to be told which of the two answered. */
        if (MATCH_SOURCE === "the replay's own board" && filesHave(id)){
          src.textContent = "files \u00b7 replay";
          src.title = "This match was read from the files you picked, not from a helper: demo.json and " + FILES.n +
            " parquet artifacts, " + Math.round(FILES.bytes / 1024) + " KB, held in this tab's memory. Not one request " +
            "for this match went to " + LOCAL_BASE + ". The roster, the scoreboard, the band and the map are the " +
            "replay's own board family — one row per player per second, taken from the game's " +
            "CCitadelPlayerController — and the map and hero tables came from " +
            (parts.join(", ") || "the copy shipped beside this page") + ". A replay's scoreboard carries no winner, no " +
            "team score, no damage matrix, no objectives and no accolades: those are absent because the record does " +
            "not have them. " + killFeedNote() + nameSourceNote() + " Reloading forgets the files; the folder is " +
            "still on disk.";
        } else if (MATCH_SOURCE === "the replay's own board"){
          /* A REPLAY CAN NOW COME FROM THREE PLACES, and "local · replay" used to mean the companion. The archive is
             named as the archive: a reader with nothing installed who opens a stored match would otherwise be told the
             local companion had answered, which is not merely vague but false.
             AND WHEN THE RECORD IS STILL ON REQUEST, the line says that instead of "replay": the sentence below
             describes a board that has NOT been read yet, and a reader who is told where the numbers came from while
             there are no numbers is being told about a document that is not on the page. */
          var boardStore = DEMO_SRC.mode === "store" && DEMO_SRC.id === String(id);
          var late = recordPending();
          src.textContent = late ? (boardStore ? "archive \u00b7 on request" : "replay \u00b7 on request")
            : boardStore ? "archive \u00b7 replay" : "local \u00b7 replay";
          src.title = late
            ? "This match has no metadata document, so its roster, scoreboard, band and map are read from the replay's " +
              "own board family \u2014 1 579 223 B of the match, one row per player per second. It is not downloaded " +
              "until something on screen needs it: open the Board tab (or the Table, a Player card, or versus) and it " +
              "is read then, in place, without a reload. The map's own layers are already drawn."
            : "No metadata document for this match: the roster, the scoreboard, the band and the map are read " +
            "from the replay's own board family — one row per player per second, taken from the game's " +
            "CCitadelPlayerController — " +
            (boardStore ? "served by the public archive at " + STORE_BASE + ", which holds " + STORE.count + " match" +
              (STORE.count === 1 ? "" : "es") : "so nothing here was asked of api.deadlock-api.com") +
            ". A replay's scoreboard carries no winner, no team score, no damage matrix, no objectives and no accolades: " +
            "those are absent because the record does not have them. " + killFeedNote() + nameSourceNote();
        } else if (MATCH_SOURCE === "the game's own scoreboard"){
          /* THE SCREEN, NOT A DOCUMENT. Every figure here was read off the game's own post-game scoreboard by the pak
             and handed over in this URL, so the sentence has to say two things a reader cannot see: that this is the
             game's own reading rather than a parse, and that a fuller record is on its way behind it. */
          src.textContent = "game · board";
          src.title = "Twelve rows read off the game's own post-game scoreboard by the pak (2d_native.js) and carried " +
            "in this page's URL" + (GAME && GAME.at ? ", " + agoWord(GAME.at) : "") + ". No provider was asked for " +
            "this, and no replay was parsed for it: the board, the table, the player tab and the versus tab are the " +
            "screen's own numbers, which is why the map says it needs positions. The box is asked behind this page and " +
            "a complete record — positions, paths, troopers, fog, the band — replaces this one the moment it exists.";
        }
      }
      var tot = document.getElementById("clockTot");
      if (tot) tot.textContent = " / " + fmt(DURATION);
      // the design's SCHEMATIC objectives (MID / URN / REJUV) are placeholders; the real slots are drawn from
      // the map asset, so the placeholder group is emptied rather than left under the real art
      var fakeObj = document.getElementById("gObjectives");
      if (fakeObj) fakeObj.innerHTML = "";
      drawStructures(assets.objective_positions);
      drawZiplines(assets.zipline_paths);
      drawCamps(assets.neutral_camps);
      /* THE PRICES ARE A FILE BESIDE THE PAGE, NOT A PROVIDER CALL: asked for here, once, and the circles are redrawn
         with their titles when it lands (ensureNpcUnits). Until then the camps are exactly the circles they were. */
      ensureNpcUnits();
      buildLanes(assets.objective_positions);
      buildObjectives(info, assets.objective_positions);
      MID_BOSS = (info.mid_boss || []).slice();
      DMG = buildDamageIndex(info.damage_matrix);

      /* WHOSE SIDE IS THE BOTTOM. The two cores sit at opposite ends of the map, so the turn is decided by the record
         and not by taste: the local player's own core goes to the bottom edge. Nothing in the payload says which
         player is local, so the pak names him (#you=<slot>); with no such name the manual switch rules. */
      if (HASH.you !== undefined){
        YOU_ID = String(HASH.you);
        try { localStorage.setItem("ps2d:you", YOU_ID); } catch (e) { /* no store: the hash still works */ }
      }
      if (YOU_ID){
        var mineRaw = YOU_ID, me = null;
        (info.players || []).forEach(function(q){
          if (String(q.account_id) === String(mineRaw)) me = q;           // an account id, which is what we know
        });
        if (!me) (info.players || []).forEach(function(q){
          if (String(q.player_slot) === String(mineRaw)) me = q;          // a bare slot, for a quick look
        });
        YOU = me ? players.length : null;   // provisional: the roster is built below
        if (me){
          var myTeam = Number(me.team) === 0 ? 1 : 2;
          if ((myTeam === 2) !== FLIP){ FLIP = myTeam === 2; applyFlip(); }
          var sw = document.getElementById("swFlip");
          if (sw) sw.title = "turned by the record: you are " + (teamLabel(myTeam)) + ", so your core is on the " +
            "bottom edge. The switch still turns it by hand.";
        }
      }
      var roster = (info.players || []).slice().sort(function(a, b){ return (a.player_slot || 0) - (b.player_slot || 0); });
      var bySlot = {};
      ((info.match_paths && info.match_paths.paths) || []).forEach(function(p){ bySlot[p.player_slot] = p; });
      /* WHICH RECORD ANSWERS FOR POSITIONS, said once, before a single path is built — the one place the name is set. */
      positionsFromRecord(Object.keys(bySlot).length > 0, !!(BOARD_PATHS && Object.keys(BOARD_PATHS).length));
      players = []; deaths = []; EVENTS = [];
      roster.forEach(function(p, i){
        var path = bySlot[p.player_slot];
        var hero = HERO_NAME[p.hero_id] || ("HERO " + p.hero_id);
        var entry = { i: i, slot: p.player_slot, team: Number(p.team) === 0 ? 1 : 2, hero: hero,
          icon: HERO_ICON[p.hero_id] || "", name: hero, account: p.account_id, k: Number(p.kills) || 0, d: Number(p.deaths) || 0,
          a: Number(p.assists) || 0, net: Number(p.net_worth) || 0, level: Number(p.level) || 0,
          path: [], hp: [], stats: p.stats || [],
          /* THE RECORD'S OWN FINALS. A document rebuilt from the game's post-game screen carries these and no
             `stats[]` series, so without them there is nothing truthful to draw. `null` when the document does not
             carry one: absent stays absent, and a zero here would be a figure the record never said. */
          dmg: fig(p.player_damage), taken: fig(p.player_damage_taken), heal: fig(p.player_healing),
          /* THE DAMAGE FAMILY'S OWN TOTALS, as the record rebuilt them: every source, unfiltered, plus the per-kind and
             per-source lists the Dmg pane prints. `null` on a document, which carries a damage matrix instead and no
             damage-by-type rows at all — the pane reads the difference and says which one it has. */
          dealtAll: fig(p.damage_dealt_all), takenAll: fig(p.damage_taken_all),
          damageKinds: p.damage_by_kind || null, damageSources: p.damage_by_source || null,
          // the board's own fields, straight off the record; absent stays absent
          items: p.items || [], abilities: p.ability_stats || [], accolades: p.accolades || [],
          mvp: p.mvp_rank || 0,
          // a ranked match carries the badge and the points it moved; an unranked one carries nothing
          rank: p.player_rank_data || null };
        if (path){
          var s = samplesOf(path, info.match_paths);
          entry.path = s.path; entry.hp = s.hp; entry.jump = s.jump;
        }
        /* NO `match_paths`, SO THE PATH COMES FROM THE BOARD'S OWN ROWS. One case only: a match whose record is the
           replay, where the position of every player in every second is in the artifact already. The figure the map
           colours a trail by is the same health the same row carries, so `hp` lines up with the path index by
           construction, which is what `sampleIndex` assumes. */
        else if (BOARD_PATHS && BOARD_PATHS[p.player_slot]){
          var b = boardSamples(BOARD_PATHS[p.player_slot]);
          entry.path = b.path; entry.hp = b.hp; entry.jump = b.jump;
        }
        /* THE SCOREBOARD NAMES ITS OWN PLAYERS. A document captured from the game carries `personaname`, so a match
           read locally gets its names without asking /players/steam — which is the last per-match thing the provider
           was needed for.

           Both stores, because they are not the same store: `nameOf()` reads `NAMES` (the persisted name cache) and
           the avatar chips read `AV`, so seeding only `AV` left every visible name blank — which is what happened
           the first time this was written. `at` on `AV` is deliberately left alone: it is the avatar's TTL, and
           stamping it would stop `ensureAvatars` fetching the picture for a week. */
        if (p.personaname && p.account_id){
          var steamKey = String(p.account_id), nm = String(p.personaname);
          if (!NAMES[steamKey]) NAMES[steamKey] = nm;
          var rec = AV[steamKey] || {};
          if (!rec.name){ rec.name = nm; AV[steamKey] = rec; }
        }
        players.push(entry);
        (p.death_details || []).forEach(function(dd){
          var pos = dd.death_pos;
          if (!pos || !isFinite(pos.x) || !isFinite(pos.y)) return;
          // `death_details` carries no ability, but time_to_kill_s is exact, so it is worth keeping
          // death_pos and killer_pos are both full precision in death_details; neither is interpolated
          var kp = dd.killer_pos;
          var hasK = !!(kp && isFinite(kp.x) && isFinite(kp.y));
          deaths.push({ t: Number(dd.game_time_s) || 0, u: uOf(pos.x), v: vOf(pos.y), team: entry.team,
            slot: entry.slot, killer: dd.killer_player_slot, ttk: Number(dd.time_to_kill_s) || 0,
            ku: hasK ? uOf(kp.x) : null, kv: hasK ? vOf(kp.y) : null,
            /* THE REPLAY'S OWN EXTRAS, AND ONLY ITS. A record rebuilt from the deaths family carries the assisters and
               the headshot flag; a document's `death_details[]` carries neither, so these stay empty/absent and the
               tooltips below are unchanged for every document match. */
            assists: dd.assister_player_slots || [], headshot: !!dd.headshot });
        });
      });
      deaths.sort(function(a, b){ return a.t - b.t; });
      YOU = null;
      if (YOU_ID){
        players.forEach(function(q){ if (String(q.account) === String(YOU_ID)) YOU = q.i; });
      }
      if (YOU !== null){
        // the local player is who every panel opens on, and nothing has to be clicked first
        var whom = document.getElementById("dockWho");
        if (whom && !whom.textContent) whom.textContent = players[YOU].name;
      }
      // the Settings row was written before the roster existed, so it must be re-read once there is one
      if (typeof youEcho === "function") youEcho();

      // Kills: a death's killer names the player who got it, so this is the record's own pairing.
      var byPlayerSlot = {};
      players.forEach(function(p){ byPlayerSlot[p.slot] = p; });
      deaths.forEach(function(d){
        var k = byPlayerSlot[d.killer], v = byPlayerSlot[d.slot];
        d.kTeam = k ? k.team : 0;
        d.kName = k ? k.name : "";
        d.vName = v ? v.name : "";
        // the assisters a replay-only record carries, named here so a tooltip never has to look a slot up
        d.aNames = (d.assists || []).map(function(slot){
          var a = byPlayerSlot[slot];
          return a ? a.name : "";
        }).filter(Boolean);
      });
      var killEvents = deaths.map(function(d){
        var victim = byPlayerSlot[d.slot], killer = byPlayerSlot[d.killer];
        if (!killer) return null;
        return { t: d.t, team: killer.team, kind: "kill", who: killer, whom: victim, ttk: d.ttk, src: killSource(d),
          u: d.u, v: d.v, ku: d.ku, kv: d.kv, assists: d.aNames, headshot: d.headshot,
          text: "<b>" + killer.name + "</b> killed " + (victim ? victim.name : "a player") };
      }).filter(Boolean);
      // objective falls are events too: sorted with the kills, on their owner's colour
      var objEvents = OBJECTIVES.map(function(o){
        return { t: o.t, team: o.owner, kind: "objective", who: null, whom: null, obj: o,
          text: "<b>" + o.label + "</b> fell" };
      });
      EVENTS = killEvents.concat(objEvents).sort(function(a, b){ return a.t - b.t; });

      // The timeline's columns. Net worth is the only per-time economy the metadata carries, so the lead
      // line is team worth; the kills/deaths columns come from the deaths above.
      // only the series this build reads: assists, per-player and objective damage have no per-time source in
      // either endpoint, and the rows that used to print them as dashes are gone with them
      COL_T = []; (["w1","w2","lead","k1","k2","d1","d2"]).forEach(function(k){ SERIES[k] = []; });
      /* IS THERE A SECOND-BY-SECOND SOURCE AT ALL. A provider document carries `stats[]` per player; a replay carries
         the board family; a board read off the game's own post-game screen carries NEITHER — twelve final rows and
         nothing per second. `worthAt` answers a final-only player with his final figure, so the lead line would be
         that number drawn forty times: a flat band claiming the lead never changed. Where there is no series the
         graph is hidden and the head says which record would fill it, which is the same rule the empty map follows. */
      var hasSeries = !!(MI && MI.timeline && MI.timeline.length);
      for (var s0 = 0; !hasSeries && s0 < players.length; s0++){
        if (players[s0] && players[s0].stats && players[s0].stats.length) hasSeries = true;
      }
      var tlEl = document.getElementById("tl"), tlNote = document.getElementById("tlNote");
      if (tlEl) tlEl.classList.toggle("noseries", !hasSeries);
      if (tlNote){
        tlNote.textContent = hasSeries ? "" : "band needs the replay";
        tlNote.title = hasSeries ? "" : "This record carries twelve final rows and no per-second series, so the lead " +
          "band has nothing true to draw. The block totals and the portraits are the record's own numbers; the band " +
          "arrives with the replay's board family.";
      }
      for (var c = 0; c < COLUMNS; c++){
        var t = (c / (COLUMNS - 1)) * DURATION;
        COL_T.push(t);
        var w1 = 0, w2 = 0;
        players.forEach(function(p){
          var w = worthAt(p, t);        // null when the record has no stats rows for this player
          if (w === null) return;
          if (p.team === 1) w1 += w; else w2 += w;
        });
        SERIES.w1.push(w1); SERIES.w2.push(w2);
        SERIES.lead.push(Math.round(w1 - w2));
        var k1 = 0, k2 = 0, d1 = 0, d2 = 0;
        deaths.forEach(function(d){
          if (d.t > t) return;
          var kt = byPlayerSlot[d.killer] ? byPlayerSlot[d.killer].team : 0;
          if (kt === 1) k1++; else if (kt === 2) k2++;
          if (d.team === 1) d1++; else d2++;
        });
        SERIES.k1.push(k1); SERIES.k2.push(k2); SERIES.d1.push(d1); SERIES.d2.push(d2);
      }

      /* THE DEMO LAYERS ARE ASKED FOR ON EVERY MATCH NOW, and the guard that used to decide is gone with the reason it
         existed. It skipped this read when no companion answered and no files were picked, which was right when the
         companion was the only source that could serve a demo and wrong the moment the archive existed: it would have
         made the archive unreachable on exactly the machine it was added for. The cost of asking unconditionally is one
         refused loopback request (no bytes, no quota) and the archive's one index read per page, which the menu's own
         count asks for anyway. Whichever source answers, the menu and the Creeps pane are told, because a group that is
         disabled for a reason has to be able to say the reason. */
      demoLoad(id).then(function(){
        demoClusters = null; demoSig = "";
        renderDemoMenu(); paintDemo(); paintCreeps();
        /* THE OBJECTIVE FALLS, from the family, when the record had none. Only on this path: a document carries
           `objectives[]` and its own rows are exact to the second, so a match with a document keeps them and this
           never runs (`objectiveFallsFromDemo` also refuses to add a second set). The two readers that show them are
           the objectives pane and the band's markers, and neither is repainted by `paintDemo`. */
        if (!(info.objectives && info.objectives.length) && objectiveFallsFromDemo()){
          buildBandMarks(); paintObjectives();
        }
      });
      return MATCH;
    });
  }

  function colIndexFor(t){ return Math.max(0, Math.min(COLUMNS - 1, Math.round((t / DURATION) * (COLUMNS - 1)))); }

  /* A team is named by the game's own strings, not by its colour and not by its index: the metadata's team 0
     is The Hidden King and team 1 The Archmother (citadel_main_english.txt). One name, everywhere — and now the
     map legend says it too, so the legend and the header cannot disagree. */
  var TEAM_LABEL = ["The Hidden King", "The Archmother"];
  var teamLabel = function(team){ return TEAM_LABEL[team === 2 ? 1 : 0]; };

  function tc(s){ return s ? s.charAt(0) + s.slice(1).toLowerCase() : s; }
  /* A menu status line: the first sentence in the row, the whole of it in the tooltip. One place decides that, so
     the Demo, Assets, Key and Calibrate notes cannot drift back into prose in the markup. */
  function menuStat(el, text){
    if (!el) return;
    var t = String(text === undefined || text === null ? "" : text).replace(/\s+/g, " ").trim();
    var cut = t.indexOf(". ");
    var short = cut > 0 ? t.slice(0, cut) : t;
    if (short.length > 72) short = short.slice(0, 69).replace(/[,;:\s]+$/, "") + "\u2026";
    el.textContent = short;
    el.title = t;
  }
  function laneName(suffix){
    for (var i = 0; i < LANES.length; i++) if (LANES[i].id === suffix) return LANES[i].name;
    return "";
  }

  /* ---------------- the public archive: a store of parsed matches with no key ----------------
     A second helper exists that nobody has to run: a GitHub-hosted mirror of what the companion writes, served by
     raw.githubusercontent.com with `access-control-allow-origin: *` and a five-minute max-age. No key, no quota, no
     CORS preflight, nothing to install — so a reader with no companion and no files is not a reader without a replay.

     THREE DOCUMENTS, ONE LAYOUT:

       <store>/index.json                    {matches: [{id, stamp, families, bytes}], failed: [...]}
       <store>/matches/<id>/demo.json        the same manifest the companion serves: families, players, q, shift
       <store>/matches/<id>/demo/N.parquet   one family's rows

     THE ONE THING THAT IS NOT THE SAME AS THE COMPANION, and the reason demoIndex() returns a base and not a URL: the
     companion (and a picked file set) names each family's bytes with an ABSOLUTE path on itself —
     "/match/<id>/demo/5.parquet", which is joined to whichever base answered. The archive names them RELATIVE to the
     match's own folder — "demo/5.parquet" — because that is what a folder of files can say. Joining a relative path to
     a helper, or an absolute one to the store, does not fail loudly: it lands on some other host's 404 at best, and at
     worst on a document that is not this match's. So the join refuses the other source's shape and answers "" (a
     miss), and the source object — mode plus base — is carried from the index that answered to every artifact read.

     WHERE IT SITS IN THE ORDER, which is the owner's call and not this page's: this browser's shelves first, then the
     companion, then the archive, then the provider. The archive is asked for a match's demo index ONLY when the
     companion did not answer (see demoIndex), and the provider is only ever asked on a press (btnDemoFetch). */
  var STORE_BASE = "https://raw.githubusercontent.com/Greamos/2d-poststats-archive/main";
  // raw.githubusercontent is not loopback: a cold first byte takes a second or two, and an artifact is ~1 MB
  var STORE_INDEX_MS = 12000, STORE_DOC_MS = 20000;
  /* `ids` is the index as a lookup, `count` is what the control reports, and `pending` is the one in-flight read — the
     index is fetched once per page, for the count as much as for the lookups, so no second question is ever asked. */
  var STORE = { asked: false, ok: false, why: "not asked", count: 0, bytes: 0, ids: null, index: null, pending: null };
  // which base answered the last demo index: the header and the menu say it in words, and the report says it for real
  var DEMO_SRC = { mode: "", id: "", why: "not asked" };

  function storeIndex(){
    if (STORE.pending) return STORE.pending;
    if (STORE.asked) return Promise.resolve(STORE.index);
    STORE.asked = true;
    STORE.pending = fetchIn(STORE_BASE + "/index.json", { mode: "cors" }, STORE_INDEX_MS, "the public archive")
      .then(function(r){ if (!r.ok) throw new Error("index.json HTTP " + r.status); return r.json(); })
      .then(function(doc){
        var list = (doc && doc.matches) || [], ids = {}, bytes = 0;
        for (var i = 0; i < list.length; i++){
          var one = list[i];
          if (!one || matchId(one.id) === "") continue;
          ids[matchId(one.id)] = one;
          bytes += Number(one.bytes) || 0;
        }
        STORE.ok = true; STORE.why = "running"; STORE.index = doc; STORE.ids = ids;
        STORE.count = list.length; STORE.bytes = bytes;
        storeSay();
        return doc;
      })
      .catch(function(e){
        // a store that cannot be read is a source that is not there, said once, and never retried in a loop
        STORE.ok = false; STORE.why = String((e && e.message) || e); STORE.ids = null; STORE.index = null;
        STORE.count = 0;
        storeSay();
        return null;
      })
      .then(function(doc){ STORE.pending = null; return doc; });
    return STORE.pending;
  }
  function storeHas(id){
    return !!(STORE.ids && STORE.ids[matchId(id)]);
  }
  /* THE INDEX URL FOR EACH SOURCE, and the artifact URL beside it, are the two joins this page is allowed to make.
     Both are pure — mode, base and the path a manifest wrote — which is what lets tools/store-join.mjs lift them out of
     this file and prove the pair on both sides without a browser. `src` is {mode, base}: mode "helper" for the
     companion and for a picked file set (whose manifests carry absolute helper paths), "store" for the archive.
     NOTHING HERE CONCATENATES AND HOPES: the other source's shape is a miss, never a URL. */
  function demoIndexUrl(src, id){
    if (!src || !src.base || !id) return "";
    if (src.mode === "store") return src.base + "/matches/" + id + "/demo.json";
    return src.base + "/match/" + id + "/demo.json";
  }
  function demoArtifactUrl(src, id, art){
    var p = String(art === undefined || art === null ? "" : art);
    if (!src || !src.base || !p) return "";
    if (src.mode === "store") return p.charAt(0) === "/" ? "" : src.base + "/matches/" + id + "/" + p;
    return p.charAt(0) === "/" ? src.base + p : "";
  }
  /* THE COMPANION FIRST, THE ARCHIVE ONLY IF IT DID NOT ANSWER. This is the whole of the source order for a demo, in
     one function, because three readers want it (demoLoad, boardDocument, and the id the header names): the companion
     is this machine's own parse and it also carries the trigger, the status and the quota; the archive is the public
     fallback and is asked only after a companion miss. A miss on both is one sentence naming both, because a reader who
     is told only "the companion had nothing" will go looking for the wrong fault — and a store that does not hold a
     match is the ordinary case, not an error. */
  function demoIndex(id){
    var helper = { mode: "helper", base: LOCAL_BASE };
    /* THROUGH THE SEAM, not straight at the network: a picked file set answers this path out of this tab's memory, and
       that has to keep working when no companion is running at all — which is exactly the machine the files exist for. */
    return localAnswer(demoIndexUrl(helper, id), { mode: "cors", cache: "no-store" }, LOCAL_TIMEOUT_MS, "the local companion")
      .then(function(r){ if (!r.ok) throw new Error("demo.json HTTP " + r.status); return r.json(); })
      .then(function(man){
        DEMO_SRC = { mode: "helper", id: String(id), why: filesHave(id) ? "files" : "companion" };
        return { mode: "helper", base: LOCAL_BASE, id: String(id), man: man };
      })
      .catch(function(localErr){
        var localWhy = String((localErr && localErr.message) || localErr);
        /* ONE SENTENCE NAMING BOTH SOURCES. "demo.json HTTP 404" is the shape of a fault; what a reader needs to know
           is which of the two did not have the match, and a store that does not hold it is the ordinary case, not an
           error. */
        function miss(extra){
          return new Error("the companion did not answer (" + localWhy + ") and " +
            (STORE.ok ? "the public archive does not hold this match (" + STORE.count + " there)" : "no archive answered (" + STORE.why + ")") +
            (extra ? " " + extra : ""));
        }
        return storeIndex().then(function(){
          // NO SECOND QUESTION when the index says no: the index is the store's own answer to "do you hold this one"
          if (!storeHas(id)) throw miss("");
          var src = { mode: "store", base: STORE_BASE };
          return fetchIn(demoIndexUrl(src, id), { mode: "cors" }, STORE_DOC_MS, "the public archive")
            .then(function(res){
              if (!res.ok) throw miss("Its index lists it, but demo.json answered HTTP " + res.status + ".");
              return res.json();
            })
            .then(function(man){
              /* THE DOCUMENT SAYS WHICH MATCH IT IS, so a folder served under the wrong id is refused rather than drawn:
                 a manifest whose `mid` is another match is a miss, and the layers stay off. */
              if (man && man.mid !== undefined && String(man.mid) !== String(id))
                throw miss("The archive's index for " + id + " names match " + man.mid + ".");
              SOURCE.store++;
              DEMO_SRC = { mode: "store", id: String(id), why: "archive" };
              return { mode: "store", base: STORE_BASE, id: String(id), man: man };
            }, function(e){ throw miss("The archive's demo.json could not be fetched: " + ((e && e.message) || e)); });
        });
      });
  }
  /* The archive's own count, for the menu: "the public archive holds 18 matches (39 MB of parquet)" once the index is in
     hand, and the reason it could not be read when it could not. Nothing here is a guess and nothing is fetched twice. */
  function storeSay(extra){
    var note = document.getElementById("storeNote");
    if (!note) return;
    var text = extra || "";
    if (!text){
      if (STORE.pending) text = "Reading the public archive's index\u2026";
      else if (STORE.ok) text = "The public archive holds " + STORE.count + " match" + (STORE.count === 1 ? "" : "es") +
        (STORE.bytes ? " (" + Math.round(STORE.bytes / 1048576) + " MB of parquet)" : "") +
        ": paste an id and press open, and this page draws it with nothing installed.";
      else text = "No public archive answered (" + STORE.why + "), so only the companion, files and the provider remain.";
    }
    menuStat(note, text);
  }

  /* ---------------- the demo layers: what the provider cannot answer ----------------
     Trooper positions, lane-boss squads, neutral camps, structure health, individual minions and zipline ownership exist
     in the match's own demo file and nowhere else — api.deadlock-api.com has no route for any of them. Three things
     hold that file: the local companion (for a match it has seen), a picked file set, and the public archive above.
     With none of them the rows are not there — DEMO stays {ok:false} and every painter below returns immediately, so a
     machine with no source draws exactly what it drew before. */
  var DEMO = { ok: false, why: "not asked", id: "", q: "", rows: null };
  /* WHAT THE READER WANTS, AND WHAT THE RECORD CAN GIVE. These used to be one map, and the lock loop in
     renderDemoMenu() forced a switch off when its family had not arrived — right in itself (a control over nothing is a
     lie) but it destroyed the preference with it: the trooper switch came back OFF after the family landed, and only a
     reload could put it right. So the default lives here, availability is computed by demoApplyOn(), and DEMO_ON is
     only ever the intersection of the two.
     ZIPLINES DEFAULT ON, because a replay record that has them and draws neither reads as a page that failed. A layer
     whose family is absent is off and locked, which is a different sentence.
     MINIONS DEFAULTS OFF, and this is a byte decision rather than a taste one: the family is one row per body per
     second — 1 303 069 B of a 3 240 430 B archived match, 40% of every open, for a layer that draws small dots. It is
     not downloaded until this switch is on; `demoNeedLayer()` is what turns the intent into a request, and the layer
     turns on by itself when the rows land (demoApplyOn reads this map, which is why the intent survives the wait). */
  var DEMO_WANT = { creeps: false, boss: false, neutral: false, hp: false, minions: false, ziplines: true, fow: false,
    stages: false };
  var DEMO_ON = { creeps: false, boss: false, neutral: false, hp: false, minions: false, ziplines: false, fow: false,
    stages: false };
  /* Did the family behind this switch actually arrive. Not the same question as "did a helper answer": the local-only
     `minions` family can be missing from an index, and a switch over nothing would be a control that does nothing
     rather than one that says it cannot. */
  function demoHas(key){
    var fams = (typeof DEMO_KEY_FAM !== "undefined" && DEMO_KEY_FAM[key]) || [];
    if (!fams.length) return !!DEMO.ok;
    for (var j = 0; j < fams.length; j++)
      if (DEMO.rows && DEMO.rows[fams[j]] && DEMO.rows[fams[j]].length) return true;
    return false;
  }
  function demoApplyOn(){
    Object.keys(DEMO_ON).forEach(function(k){ DEMO_ON[k] = !!DEMO_WANT[k] && demoHas(k); });
  }
  /* IS ANYTHING THE READER ASKED FOR STILL MISSING. The note under the title is driven by THIS, not by a state word:
     a match whose document arrived while its demo is still on the box has a board and no troopers, and that is a
     sentence about this page's data rather than about the helper's pipeline. */
  /* WANTED AND NOT HERE, for every switch there is — not only the two that default on. Before the four dm4 families this
     named `minions` and `ziplines` by hand, which was the same answer while those were the only two a reader could want
     and no answer at all for a switch that defaults off. */
  function demoMissing(){
    var keys = Object.keys(DEMO_KEY_FAM);
    for (var i = 0; i < keys.length; i++){
      if (DEMO_WANT[keys[i]] && !demoHas(keys[i])) return true;
    }
    return false;
  }
  // the bucket width each family is written with (`minions` is a 1 Hz sample, not a bucket), and the families this
  // page knows how to draw: an artifact whose id is not in this list is ignored, never guessed at.
  //
  // These are the FALLBACK widths, for a match with no companion (the provider path, where `DEMO_FAMILIES` below is the
  // plan) — a companion's own index overrides them, because the index describes the rows actually on disk; see
  // demoManifestFams. `fow` is the one local family with no provider counterpart, so 1 is simply its only width now.
  /* `heroDamage` is the damage family, and its width is the one number here that is the EXTRACTOR'S, not the page's:
     5 s buckets, one row per (bucket, player, source ability, citadel damage kind) — `t slot src kind dealt taken n`,
     8 921 rows on match 154432237, which is 22% of the board family and well under either ceiling. It is a RECORD
     family (see DEMO_RECORD): the card's damage figures and the Dmg pane read it, and no layer is painted from it. */
  /* The four new families are per-second in the box's own index (`s: 1`, measured in the dm4 fixture), and the index
     always wins over this table (demoManifestFams); 1 here is the same number the box publishes, for a cache written
     without the index. */
  var DEMO_S = { creeps: 30, creepCells: 30, creepsBoss: 30, neutrals: 60, objectives: 10, minions: 1, board: 1, items: 1, fow: 1, deaths: 1, result: 1, heroDamage: 5,
    urn: 1, rift: 1, breakables: 1, sinnersSacrifice: 1 };
  /* FOUR MORE, APPENDED AND NEVER INSERTED: the box's dm4 parse adds `urn`, `rift`, `breakables` and `sinnersSacrifice`
     as ids 13-16, after the thirteen this page has always drawn, so no existing id moved and an older index still reads
     the same. Nothing else in this page enumerates families: DEMO_LOCAL (where bytes may come from), DEMO_WORLD_FAMS (the
     frame) and DEMO_KEY_FAM (the one switch) are the other three, and all four are updated together. */
  var DEMO_DRAW = ["creeps", "creepCells", "creepsBoss", "neutrals", "objectives", "minions", "ziplines", "board", "items", "fow", "deaths", "result", "heroDamage",
    "urn", "rift", "breakables", "sinnersSacrifice"];
  /* THE ONE FAMILY THE PROVIDER DOES NOT HAVE, and the reason this list is not the same list as a job's.
     `minions` is one row per body per second — 68,085 rows over 1,994 s of a real match, against 5,066 for the whole
     creepCells family — so it is not an aggregate `/matches/demo/query` returns and it is not something to ask that
     route for. It is LOCAL: read from the companion's index when that index lists it, never added to a submission,
     never counted in "one job for N families", never looked for among a job's result urls, and never written to the
     browser cache (see demoCacheRows). Everything below that builds a provider request asks demoProviderIds(), not
     DEMO_DRAW, so growing DEMO_DRAW can never make the page ask api.deadlock-api.com for a family it does not have. */
  /* THE BOX'S OWN FOUR ARE LOCAL, like every other family here: read from the box's index when it lists them, never put
     in a provider submission (the provider route has no table for them, and `demoProviderIds` builds a job out of
     DEMO_FAMILIES, which they are deliberately not in). */
  var DEMO_LOCAL = { minions: true, ziplines: true, board: true, items: true, deaths: true, result: true, heroDamage: true,
    urn: true, rift: true, breakables: true, sinnersSacrifice: true };
  /* THE FAMILIES THAT ARE A RECORD, NOT A LAYER. `board`, `items`, `deaths`, `result` and `heroDamage` are read by the
     record path — the match's roster, scoreboard, band, paths, builds, kill feed and damage — and are never painted as
     a layer of their own, so the layer pass must not spend a megabyte fetching them again on every open. One list, kept
     beside the one above so the two cannot drift far apart. */
  var DEMO_RECORD = { board: true, items: true, deaths: true, result: true, heroDamage: true };
  /* ---------------- the two frames, and the one place they are reconciled ----------------
     EVERY x/y THE DEMO FAMILIES CARRY IS IN THE PROVIDER'S QUERY FRAME, NOT IN WORLD COORDINATES. The SQL builds
     `cell * 512 + vec + ORIGIN`, and `cell * 512 + vec` is the entity's raw world position plus 32768 (boon's
     `world_position` subtracts it), so a row's pair is `world + (ORIGIN + 32768)`. The companion declares that pair as
     `localdemo::frame()` and its own unit test pins it to (-1075.394, +1075.188); the provider's own aggregates are in
     the same frame because the page's SQL adds the same ORIGIN to the same grid.

     The page draws with plotX/plotY, which is the RAW-WORLD projection the map asset publishes (world ±10752 edge to
     edge). So every layer read straight from an artifact sat 1075.394 units left and 1075.188 units up of the body it
     describes — 50/1000 of the map, which is 51 px on the 1024 px art. That is what "the troopers, the lane bosses and
     the camps are all off" was; the structures looked right because they come from the asset's own table.

     MEASURED, on match 154432237, against the game's own post-game document: board-minus-document is (-1075.45, +1075.21)
     median over 2 288 sampled player-seconds and (-1077.55, +1059.50) on a death's position, i.e. exactly this pair on
     both axes and both sources.

     The conversion is done ONCE, here, on the rows themselves, and not in the painters: a painter that had to remember
     the frame would be a second opinion, and the panes that read the same rows would not have it. */
  var DEMO_SHIFT = [-1075.394, 1075.188];
  /* THE ASSET'S OWN TABLE IS IN THE ARTIFACT FRAME, AND THIS IS WHERE IT IS CONVERTED — once, at load, for the one
     table that needs it. Measured on match 154432237: `objective_positions` matches the artifact rows AS THEY ARE
     WRITTEN to within 40 world units, while `neutral_camps` and `zipline_paths` match the CONVERTED rows to 165 and
     63 — so one JSON publishes three tables in two frames, and no single nudge could ever be right for all of them.
     This is exactly what the +54/+50 that used to be baked onto the structures was approximating: the shift in plot
     units is 1075.394 / 21.504 = 50.01 and 1075.188 / 21.504 = 50.00. So the bake is gone, structures are converted
     here, and camps and cables are left alone because they were already world. */
  function assetToWorld(assets){
    if (!assets || !assets.objective_positions) return assets;
    // u = (x + 10752) / 21504 and v = (10752 - y) / 21504, and world = artifact - shift, so du = -shift.x / 21504 and
    // dv = +shift.y / 21504
    var du = -DEMO_SHIFT[0] / 21504, dv = DEMO_SHIFT[1] / 21504;
    Object.keys(assets.objective_positions).forEach(function(k){
      var at = assets.objective_positions[k];
      if (!at || at.left_relative === undefined || at.top_relative === undefined) return;
      at.left_relative += du;
      at.top_relative += dv;
    });
    return assets;
  }
  /* Which families carry a POSITION from the entity streams — m_cellX/m_vecX on a trooper, a boss, a camp, a structure,
     a hero pawn, a zipline node, an individual minion — plus `fow`, whose position is the game's own 0-255 minimap
     quantisation. THAT FORMULA IS WORLD (`q * 21504 / 255 - 10752`) BUT THE WRITER DOES NOT STOP THERE: `localdemo`'s fow
     arm adds `SHIFT` to it, in its own words "so a row lands where the troopers land" — so the fog rows in an artifact
     are in the same frame as everything else, and leaving them out of this list would put the one family that is
     *supposed* to be world exactly 1 520 units from the heroes it marks. Measured on match 154432237: fow against the
     board's own rows (both raw) is 65.9 units median — the same frame; fow against the document's `match_paths` (world)
     is 1 526.7 — one shift away. `items` and `deaths` carry no position at all. `creepCells` is the one position family
     left alone: its `cx`/`cy` are integer cell indices in the artifact's frame, and it is the key of its own grouping —
     shifting x/y while leaving the cells would make the two disagree inside one row. With the Troopers switch gone (see
     replay.html) its only reader is the Troopers pane's lane table, which is the one thing on this page still
     attributed in the artifact frame. */
  /* THE FRAME, ONCE, FOR EVERY FAMILY THAT CARRIES ONE. The four dm4 families are written in the same artifact frame as
     ziplines and creeps (world + SHIFT), so they are converted HERE and nowhere else — proof from the real rows of match
     154432237: rift 1 carries x = -8723.394, y = 1075.188, and 1075.188 is SHIFT[1] exactly, so the world point is
     (-7648, 0), which is where the map's own geometry says the neutral-width rifts sit. A dot drawn without this list
     would be 1075.394 units right and 1075.188 units down of the map it is drawn on. */
  var DEMO_WORLD_FAMS = ["board", "minions", "creeps", "creepsBoss", "neutrals", "objectives", "ziplines", "fow",
    "urn", "rift", "breakables", "sinnersSacrifice"];
  /* world = artifact - shift, per axis. In place: these row objects are the page's own decode product and nothing else
     holds them — `parquetRows` builds a fresh object per row and every reader below reads the same object. */
  function demoToWorld(id, rows){
    if (!rows || !rows.length || DEMO_WORLD_FAMS.indexOf(id) < 0) return rows;
    for (var i = 0; i < rows.length; i++){
      var r = rows[i];
      if (!r) continue;
      if (r.x !== null && r.x !== undefined && isFinite(Number(r.x))) r.x = Number(r.x) - DEMO_SHIFT[0];
      if (r.y !== null && r.y !== undefined && isFinite(Number(r.y))) r.y = Number(r.y) - DEMO_SHIFT[1];
    }
    return rows;
  }
  function demoWorldRows(rows){
    Object.keys(rows || {}).forEach(function(id){ demoToWorld(id, rows[id]); });
    return rows;
  }
  var demoSig = "", demoClusters = null, demoClustersId = "";
  // What a provider job may carry: the descriptors in DEMO_FAMILIES this page draws, minus anything local-only.
  function demoProviderIds(){
    var out = [];
    for (var i = 0; i < DEMO_FAMILIES.length; i++){
      var id = DEMO_FAMILIES[i].id;
      if (DEMO_DRAW.indexOf(id) >= 0 && !DEMO_LOCAL[id]) out.push(id);
    }
    return out;
  }

  /* ---------------- what is on screen decides what is downloaded ----------------
     TWO FAMILIES ARE BIG ENOUGH TO WAIT FOR THE SCREEN. Measured on archived match 154984148: `board` 1 579 223 B
     (49% of the match) and `minions` 1 303 069 B (40%), against 357 138 B for the other eleven together. Both used to
     be fetched on every open that read a replay, whatever the reader was looking at: thirteen requests and 3 240 430 B
     before the first dot was drawn.

     WHAT DEMAND IS, AND WHAT IT IS NOT. `DEMO_WANT`/`DEMO_ON` above are the *layer switches*: DEMO_WANT is what the
     reader asked for and DEMO_ON is WANT ∩ arrived. They gate PAINTING and always did — nothing in this page has ever
     decided a request from them, and `DEMO_RECORD` (a static list) is what kept the five record families out of
     `demoLoad`. Demand is the third thing, and it is new: it is the set of families a visible view needs RIGHT NOW, and
     it is read in exactly two places — `demoWanted()` for the layers and `demoRecordFams()` for the record.

     THE BOARD IS DEMANDED BY A VIEW, NOT BY A LOAD. `board` is the only printable source of the roster's per-second
     positions, the item builds and the clock when there is no metadata document (`boardDocument` is only ever reached
     on that path), so `RECORD.want` is raised by the four views that read `players` — Board, Table, Player, versus —
     through `demoNeedBoard()`. The map view is deliberately not one of them: it draws its own layers and its markers
     arrive with the record the first time a record view is opened. That is the trade the deferral is: the board is
     1.58 MB of a 3.24 MB match, and the reader who only wants the map never pays for it. `demoNeedBoard()` is one call;
     adding it to the map view is one line if that trade ever reads wrong.

     A DEFERRED FAMILY IS NOT AN ABSENT ONE. `DEMO_LISTED` is what the index advertises and `demoDeferred()` is the
     difference between "this match has no minions" (a locked switch, as before) and "nobody has asked for it yet" (a
     switch that fetches). The second is why the lock loop had to learn about it: a control that cannot be pressed is
     how a lazy layer becomes a missing one. */
  var RECORD = { want: false, pending: "", asked: "" };   // pending: the match whose record waits for a view
  var DEMO_LISTED = {};                            // family id -> true, for the index that answered this match
  var DEMO_LATE = { pending: null };               // the one late fetch in flight, if any
  /* A SWITCH KEY IS NOT A FAMILY ID, and `DEMO_LISTED` is keyed by the id. Every switch but one has a key identical to
     its only family (`minions`, `ziplines`), so the equality held by accident until the one switch that covers four
     families (`stages` = urn + rift + breakables + sinnersSacrifice) asked a question about "stages" that no index can
     answer: not listed, therefore not deferred, therefore `disabled` — a control nobody could ever press, and the four
     layers unreachable behind it. So the key is resolved to its families here, where every caller already passes a key. */
  function demoDeferred(id){
    var fams = DEMO_KEY_FAM[id] || [id];
    for (var i = 0; i < fams.length; i++) if (DEMO_LISTED[fams[i]]) return !demoHas(id);
    return false;
  }
  /* THE LAYER SET, AS ASKED FOR. One rule: a family that is off the screen is not on the wire. Only `minions` is
     deferred among the layers; every other one is fetched as it always was, so the map a reader lands on is the map
     they had. */
  function demoWanted(fams){
    var out = [];
    for (var i = 0; i < (fams || []).length; i++){
      var id = fams[i].id;
      if (DEMO_GATED[id] && !DEMO_WANT[demoFamilyKey(id)]) continue;   // off the screen, off the wire
      out.push(fams[i]);
    }
    return out;
  }
  /* THE RECORD'S OWN FILES, IN ONE LIST, so the gate is one line and the test is one call. `board` is the heavy one;
     the other four are 94 KB between them and ride with it, because a record with no items, deaths, result or damage is
     half a record and they are never worth a second round trip. */
  function demoRecordFams(fams){
    var out = [];
    for (var i = 0; i < (fams || []).length; i++){
      if (!DEMO_RECORD[fams[i].id]) continue;
      if (fams[i].id === "board" && !RECORD.want) continue;
      out.push(fams[i]);
    }
    return out;
  }
  /* A VIEW THAT READS THE RECORD, SAYING SO. Idempotent, and it costs nothing when the record is already on screen:
     `RECORD.pending` is only ever set on the path where the record would have to be downloaded, so a match whose
     document carries the roster never fetches anything for this. */
  function demoNeedBoard(){
    RECORD.want = true;                     // survives resetForMatch, which is what makes the reload below fetch
    var id = RECORD.pending;
    if (!id || RECORD.asked === id) return; // the record is in hand, already asked for, or there is none to read
    if (String(CURRENT || "") !== String(id)) return;
    RECORD.asked = id;                      // once per match: a failed fetch must not turn into a loop
    RECORD.pending = "";
    /* ONE TURN LATER, because this is called from inside the paint that showed the empty state — and because the
       ordinary load is allowed to finish the frame it is in before another one starts. `loadInto` is the in-place load
       (the same one a board delivered over the URL fragment uses): it snapshots the values on screen, fetches with the
       demand raised, paints, and dissolves the ghosts. */
    setTimeout(function(){ loadInto(id); }, 0);
  }
  /* A SWITCH, SAYING SO. The intent is already in DEMO_WANT; this is the fetch it now implies. `demoRepaintLate` is what
     turns the layer on when the rows land, so nothing here draws anything. Generic over the family because `minions` is
     the only deferred layer today and the next one should not need a second function. */
  function demoNeedLayer(id){
    if (!id || !DEMO_WANT[id] || demoHas(id) || !demoDeferred(id)) return;
    demoFetchLate([id]);
  }
  /* ONE FAMILY, LATER. The index is read again (it is a few hundred bytes and it is what says which base owns the
     bytes), only the asked-for families are fetched, and they are merged into the rows already drawn — so a late
     `minions` costs exactly its own size and nothing else. */
  function demoFetchLate(ids){
    var id = DEMO.id || CURRENT || "";
    if (!id || !ids || !ids.length) return Promise.resolve(false);
    if (DEMO_LATE.pending) return DEMO_LATE.pending;         // one at a time, whatever it was for
    DEMO_LATE.pending = demoIndex(id).then(function(src){
      /* THE SAME KEY-TO-FAMILY RESOLUTION AS `demoDeferred`: `ids` arrives as switch keys, and a manifest's families are
         matched by id, so `["stages"]` matched nothing and the switch fetched nothing. */
      var wantIds = [];
      for (var wi = 0; wi < ids.length; wi++){
        var wf = DEMO_KEY_FAM[ids[wi]] || [ids[wi]];
        for (var wj = 0; wj < wf.length; wj++) wantIds.push(wf[wj]);
      }
      var want = demoWanted(demoManifestFams(src.man)).filter(function(f){ return wantIds.indexOf(f.id) >= 0; });
      if (!want.length) return false;
      return demoArtifacts(want, src).then(function(rows){
        DEMO.rows = DEMO.rows || {};
        Object.keys(rows).forEach(function(k){ DEMO.rows[k] = rows[k]; });
        DEMO.ok = true;                                      // rows arrived: the group is no longer empty
        return true;
      });
    }).then(function(ok){
      DEMO_LATE.pending = null;
      if (!ok) return false;
      demoRepaintLate();
      return true;
    }, function(){
      DEMO_LATE.pending = null;                              // a miss leaves the switch off and the page as it was
      return false;
    });
    return DEMO_LATE.pending;
  }
  /* THE SAME THREE CALLS THE SWITCHES THEMSELVES MAKE, which is what "a layer that arrives late turns on without a
     reload" means here: nothing is reset, the clock stays where the reader left it, the tab stays, and the family that
     was merely late is on because it was wanted all along. */
  function demoRepaintLate(){
    demoApplyOn();
    paintDemo(); paintCreeps(); renderDemoMenu();
    paintNote(CURRENT, BOXW.st);
    if (!demoMissing()) hideNote();
  }

  /* The manifest carries `q`, the contract stamp, and every family the helper archived. Two things follow from that:
     a cache entry is only valid for the stamp that wrote it (ps2d:demo:<q>:<id>), and a family this page does not draw
     is skipped rather than guessed at, so a helper that grows a family does not break a reader that is behind it. The
     served demo.json is fetched every time — it is a few hundred bytes on loopback and it is the only thing that says
     which stamp, and therefore which cache entry, applies. */
  /* The families this manifest says are on disk and this page knows how to draw. A helper that grows a family it has
     no artifact for, or one this page is behind on, is skipped rather than guessed at; `minions` arrives here like any
     other, and the only thing that makes it different is where it is allowed to come from. */
  function demoManifestFams(man){
    var fams = (man && man.families) ? man.families : [], out = [];
    for (var i = 0; i < fams.length; i++){
      var f = fams[i];
      if (!f || !f.artifact || DEMO_DRAW.indexOf(f.id) < 0) continue;
      // THE INDEX WINS, not the table above. The index is written beside the artifacts and names the bucket width they
      // were actually written with; the table is what a match with no companion falls back to. The guard used to be
      // `&& !DEMO_S[f.id]`, which could never fire for a family this page already knew — so a helper that changed a
      // family's width (objectives 60 s -> 10 s, fog of war 2 s -> 1 s) would have had its rows bucketed and repainted
      // at the old width, and an aggregate family would have shown half the match.
      if (Number(f.s) > 0) DEMO_S[f.id] = Number(f.s);
      out.push(f);
    }
    /* THE INDEX PUBLISHES THE FRAME TOO, so this page never has to assume one. `shift` is the companion's own
       `localdemo::frame()` — the pair a row's x/y is offset by from world — and an index that carries it wins over the
       constant above, exactly as `s` wins over DEMO_S. An index written before the key existed is read with the
       measured pair, which is the same number on every artifact this build has produced. */
    var sh = man && man.shift;
    if (sh && isFinite(Number(sh[0])) && isFinite(Number(sh[1]))) DEMO_SHIFT = [Number(sh[0]), Number(sh[1])];
    return out;
  }
  /* THE GRAMMAR A CACHED ENTRY WAS WRITTEN IN: the bucket width of every family this page draws. The stamp (`q`) covers
     the query set; a width that moved inside a stamp does not move it, and rows bucketed at 60 s must never be painted
     at 10 s or 2 s rows at 1 s — the reader would show the wrong slice of the match, not a stale one. So the key carries
     both, and a rate change is a cache miss by construction instead of a wrong picture for up to `DEMO_TTL_MS`. */
  function demoGrammar(){
    var out = [], keys = Object.keys(DEMO_S).sort();
    for (var i = 0; i < keys.length; i++) out.push(keys[i] + DEMO_S[keys[i]]);
    /* THE FRAME IS PART OF THE GRAMMAR. Entries written before this page converted coordinates hold the provider's frame,
       and reading one would draw every cached layer 1075 units off with nothing to tell it from a wrong artifact. With
       it here, the frame change is a cache miss by construction instead of a stale picture. */
    out.push("sh" + DEMO_SHIFT[0].toFixed(3) + "," + DEMO_SHIFT[1].toFixed(3));
    return out.join(".");
  }
  /* One GET per family, decoded by the same reader. A family over ITS ceiling is dropped rather than fatal: losing
     creepCells falls back to the single centroid, and losing one family must never cost the others. A LOCAL family is
     optional by construction — an artifact that is not served, or does not decode, is simply absent, because the five
     families the provider path also carries must not fail for it. */
  /* ONE ARTIFACT PER TURN. `parquetRows` is synchronous, and the whole set is a quarter of a second of it: measured on
     match 154962556, 13 artifacts, 2 272 kB, 125 135 rows, 269 ms — of which `board` is 162 ms and `minions` 72 ms.
     Decoded in one go that is the freeze at every open. This decodes nothing differently: the same bytes, the same
     reader, the same rows. It only puts a turn between two artifacts so the engine composites in between and the map
     is on screen while the layers arrive. Smallest first, because the cheap families' dots are what a reader sees
     before the two heavy ones are ready. A family that is optional answers `rows: null` when its bytes are missing or
     it will not decode; one that is required rejects, exactly as the single-shot decode did. */
  function decodeEach(jobs){
    var order = jobs.map(function(job, i){ return { job: job, i: i }; })
      .sort(function(a, b){ return (a.job.buf ? a.job.buf.byteLength : 0) - (b.job.buf ? b.job.buf.byteLength : 0); });
    var out = [], n = 0;
    return new Promise(function(resolve, reject){
      function next(){
        if (n >= order.length){ resolve(out); return; }
        var held = order[n++], job = held.job, rows = null;
        try { rows = job.buf ? parquetRows(new Uint8Array(job.buf)) : null; }
        catch (e) { if (!job.optional){ reject(e); return; } }
        out[held.i] = { id: job.id, rows: rows };
        setTimeout(next, 0);
      }
      setTimeout(next, 0);
    });
  }

  /* ---------------- ONE BODY INSTEAD OF THIRTEEN: `demo.bin` ----------------
     THE BOX'S OTHER HALF. A new box publishes `/match/<id>/demo.bin` and names it from `demo.json` as
     `"bin": {"artifact": "/match/<id>/demo.bin", "b": "db1"}`; the file is

         [0..4]          u32 BIG-endian: the header's own length in bytes
         [4..4+hlen]     the header, UTF-8 JSON
         [4+hlen..]      the family payloads, concatenated in the header's `families` order

     and the header is the match's own demo.json with `bin` REMOVED, `"b": "db1"` ADDED, and every family given `off`
     (bytes from the first payload byte) and `len`. `bytes` keeps its old meaning, so the two documents agree about what
     a family weighs. For the archived 44-minute match that is 3 242 100 B in one round trip against 3 240 430 B in
     thirteen — the same bytes, one request, which is the latency half of what the owner asked for.

     THE PREFIX IS WHY THIS PARSE IS FOUR BYTES AND NOT A JSON SCANNER. The payloads are parquet and contain `}` bytes,
     so "read until the document balances" is a parser sitting on a container, and one a payload could in principle
     confuse. A length is a length. `tests/demo_bin.test.js` builds a body whose first payload contains braces and a
     quoted `"q": 9` to prove nothing here scans for the end of the JSON.

     WHAT IS REFUSED, AND WHAT HAPPENS THEN. Three states are a MISS and each falls back to the per-family files, which
     are unchanged and still present: a `demo.json` with no `bin` at all (every archive entry published before this file
     existed, and every picked file set), a `bin.b` this page does not know (a future layout), and a body that does not
     hold up — a 404, a header that will not parse or whose own `b` disagrees, a family with no `off`/`len`, or a slice
     that runs past the end of the body. A truncated body is worse than no body, because its offsets still decode.

     NOTHING ABOUT DECODING CHANGES. A slice is an ArrayBuffer and goes to `decodeEach` → `parquetRows` exactly as a
     per-family download did, which is the property that lets both paths be served from one folder at once. */
  var BIN_STAMP = "db1";
  var BIN_CACHE = {};          // mode|base|id -> the one promise for that container, shared by both byte readers
  function demoBinNamed(src){
    var b = src && src.man && src.man.bin;
    return !!(b && b.artifact && String(b.b || "") === BIN_STAMP);
  }
  /* THE WHOLE CONTAINER, ONCE. `{ ok: true, at, slices }` or `{ ok: false, why }`; never a half-read. Both readers of
     demo bytes (demoArtifacts for the layers, boardDocument for the record) call this, and it is memoised per source and
     match so they share one request rather than making two. */
  function demoBinOpen(src){
    if (!demoBinNamed(src)) return Promise.resolve({ ok: false, why: "no bin named" });
    var key = String(src.mode) + "|" + String(src.base) + "|" + String(src.id);
    if (BIN_CACHE[key]) return BIN_CACHE[key];
    var url = demoArtifactUrl(src, src.id, src.man.bin.artifact);
    if (!url){
      BIN_CACHE[key] = Promise.resolve({ ok: false, why: "the bin's path is the other source's shape" });
      return BIN_CACHE[key];
    }
    var ask = src.mode === "store"
      ? fetchIn(url, { mode: "cors" }, STORE_DOC_MS, "demo.bin")
      : localAnswer(url, { mode: "cors", cache: "no-store" }, PROVIDER_TIMEOUT_MS, "demo.bin");
    BIN_CACHE[key] = ask.then(function(r){
      if (!r.ok) throw new Error("demo.bin HTTP " + r.status);
      return r.arrayBuffer();
    }).then(function(buf){
      return demoBinSay(demoBinSplit(buf), buf.byteLength);
    }).catch(function(e){
      return demoBinSay({ ok: false, why: String((e && e.message) || e) }, 0);
    });
    return BIN_CACHE[key];
  }
  /* ONE LINE IN THE CHANNEL THE PANEL LOGS (console.log reaches the game's own log), so a reader can tell a
     one-request open from a fallback without opening a devtools window: the byte count and the family count when it
     worked, and the sentence that says which rule bit when it did not. Said on both paths, because "the box served a
     404" is exactly the case a reader needs named. */
  function demoBinSay(open, bytes){
    try {
      if (window.console && console.log) console.log(open.ok
        ? "demo.bin: one request, " + bytes + " B, " + Object.keys(open.slices).length + " families"
        : "demo.bin refused (" + open.why + "): reading the per-family files");
    } catch (e) { /* no console */ }
    return open;
  }
  /* THE SPLIT, AS A PURE FUNCTION OF THE BYTES, so the test can drive it without a network or a DOM. */
  function demoBinSplit(buf){
    var all = new Uint8Array(buf);
    if (all.length < 4) return { ok: false, why: all.length + " bytes is shorter than the prefix" };
    var hlen = ((all[0] << 24) | (all[1] << 16) | (all[2] << 8) | all[3]) >>> 0;
    var end = 4 + hlen;
    if (all.length < end) return { ok: false, why: "the header says " + hlen + " bytes and the body carries " +
      (all.length - 4) };
    var head = null;
    try {
      /* THE HEADER IS UTF-8, AND IT CARRIES PLAYER NAMES, which are not ASCII. `String.fromCharCode` over the raw bytes
         would mangle a multi-byte name and could fail the parse on a file whose only fault is a nick with an accent, so
         a real decoder does the job and the byte-wise read is only the fallback. */
      var text;
      if (typeof TextDecoder !== "undefined"){
        text = new TextDecoder("utf-8").decode(all.subarray(4, end));
      } else {
        var bytes = all.subarray(4, end), parts = [];
        for (var b0 = 0; b0 < bytes.length; b0 += 8192)
          parts.push(String.fromCharCode.apply(null, bytes.subarray(b0, b0 + 8192)));
        text = parts.join("");
      }
      head = JSON.parse(text);
    }
    catch (e) { return { ok: false, why: "the header is not JSON (" + ((e && e.message) || e) + ")" }; }
    if (!head || String(head.b || "") !== BIN_STAMP)
      return { ok: false, why: "the header's stamp is " + String((head && head.b) || "missing") + ", not " + BIN_STAMP };
    var fams = head.families;
    if (!fams || !fams.length) return { ok: false, why: "the header names no families" };
    /* THE OFFSETS MUST ACCOUNT FOR THE WHOLE BODY. A family with no `off`/`len`, or one that runs past the end, means
       the header and the bytes disagree — and a body short by one family is exactly that (its file is a 404, so the
       box streamed fewer payloads than the header describes). */
    var slices = {}, reach = 0;
    for (var i = 0; i < fams.length; i++){
      var f = fams[i];
      var off = Number(f && f.off), len = Number(f && f.len);
      if (!f || !f.id || !isFinite(off) || !isFinite(len) || off < 0 || len < 0)
        return { ok: false, why: "family " + (i + 1) + " of " + fams.length + " has no usable off/len" };
      if (end + off + len > all.length)
        return { ok: false, why: "family " + f.id + " runs to " + (end + off + len) + " and the body is " + all.length };
      slices[f.id] = { from: end + off, to: end + off + len };
      if (end + off + len > reach) reach = end + off + len;
    }
    return { ok: true, head: head, at: end, slices: slices, body: all, used: reach };
  }
  function demoBinFamily(open, id){
    var s = open.slices[id];
    if (!s) return null;
    return open.body.subarray(s.from, s.to);
  }
  /* WHICH BYTES FOR ONE FAMILY, IN ONE PLACE. The container when the match names one this page can read and its body
     holds up; the family's own file otherwise, exactly as before. Both readers below ask here, so the two paths cannot
     drift about which one they use. */
  function demoFamilyBytes(src, f){
    var store = src && src.mode === "store";
    return demoBinOpen(src).then(function(open){
      if (open.ok){
        var slice = demoBinFamily(open, f.id);
        if (slice) return { buf: slice, from: "bin" };
      }
      var url = demoArtifactUrl(src, src && src.id, f.artifact);
      if (!url) return { buf: null, from: "none" };
      // the seam, not the network: a picked file set answers these two paths out of memory, and the archive is its own
      // origin so it is asked directly rather than through a join meant for loopback
      var ask = store ? fetchIn(url, { mode: "cors" }, STORE_DOC_MS, "the " + f.id + " artifact")
                      : localAnswer(url, { mode: "cors", cache: "no-store" }, PROVIDER_TIMEOUT_MS, "the " + f.id + " artifact");
      return ask.then(function(r){
        if (!r.ok) throw new Error(f.id + " HTTP " + r.status);
        return r.arrayBuffer();
      }).then(function(buf){ return { buf: buf, from: "file" }; });
    });
  }
  function demoArtifacts(fams, src){
    // The bytes come first, in parallel, because that is I/O; the decode follows one artifact per turn (decodeEach),
    // because that is the quarter second which used to block the first paint.
    // `src` is the index that named these families: its own join decides where their bytes live, and a family whose
    // path is the other source's shape answers "" and is simply absent rather than fetched from the wrong host.
    var jobs = fams.map(function(f){
      var read = demoFamilyBytes(src, f).then(function(got){
        return { id: f.id, buf: got.buf, optional: !!DEMO_LOCAL[f.id] };
      });
      if (!DEMO_LOCAL[f.id]) return read;
      return read.catch(function(){ return { id: f.id, buf: null, optional: true }; });
    });
    return Promise.all(jobs).then(decodeEach).then(function(parts){
      var rows = {}, kept = 0;
      parts.forEach(function(part){
        if (!part.rows) return;
        if (part.rows.length > demoCeiling(part.id)) return;
        // the frame is undone here, where an artifact's rows become the page's rows, and nowhere else
        rows[part.id] = demoToWorld(part.id, part.rows); kept++;
      });
      if (!kept) throw new Error("every family was over its row ceiling");
      return rows;
    });
  }
  function demoCeiling(id){ return DEMO_LOCAL[id] ? DEMO_MAX_LOCAL_ROWS : DEMO_MAX_ROWS; }
  /* What is worth keeping in localStorage: the provider's aggregates, which cost a queue slot to ask for again.
     The local family is deliberately NOT cached — 68,085 rows is about 4 MB as JSON against a 5 MB origin budget
     shared with the map, the hero table and every match metadata this page holds, so one family would evict all of
     them and the write would fail atomically anyway. It is re-read from the companion instead, which costs no quota. */
  function demoCacheRows(rows){
    var out = {};
    Object.keys(rows || {}).forEach(function(k){ if (!DEMO_LOCAL[k]) out[k] = rows[k]; });
    return out;
  }

  function demoLoad(id){
    /* WHICH SOURCE ANSWERS IS NO LONGER A QUESTION THIS FUNCTION ASKS: demoIndex() tries the companion (a picked file
       set answers through that same request) and then the public archive, in that order, and hands back the index
       together with the base it came from. The guard that used to stop here with "no companion" is gone with it —
       the archive is a source that needs no probe, so a page with no helper is not a page with no replay. */
    return demoIndex(id)
      .then(function(src){
        var man = src.man;
        /* THE NAMES COME WITH THE INDEX, and this is the one fetch that happens on every load of a match that has a
           replay behind it — a companion record, a picked file set or an archive entry, whichever answered. Idempotent,
           so the second reader of the same document below costs nothing. */
        if (namesFromReplay(man)){
          namesArrived();
          paintNameSource();
        }
        var q = String((man && man.q) || "dm2");
        /* WHAT THIS MATCH'S INDEX ADVERTISES, kept whether or not it is fetched: it is the difference between a
           family this match does not have (a locked switch, as it always was) and one nobody has asked for yet (a
           switch that fetches — see demoDeferred). */
        var listed = demoManifestFams(man);
        DEMO_LISTED = {};
        for (var li = 0; li < listed.length; li++) DEMO_LISTED[listed[li].id] = true;
        // the layers, minus the record's five, minus anything the screen has not asked for (demoWanted)
        var fams = demoWanted(listed.filter(function(f){ return !DEMO_RECORD[f.id]; }));
        // an entry written under an older stamp is a miss, not a decode with the wrong grammar
        var cached = cacheGet(CACHE_PREFIX + "demo:" + q + ":" + id + ":" + demoGrammar(), TTL_MATCH);
        if (cached && cached.creeps){
          // A cache hit must not be the reason a layer is missing: the local families were never written to the cache,
          // so they are read again here, from the index that was fetched anyway. With no companion listing them this
          // is a no-op and the cached five are drawn exactly as before.
          var late = fams.filter(function(f){ return DEMO_LOCAL[f.id] && !cached[f.id]; });
          if (!late.length){
            DEMO = { ok: true, why: "browser cache", id: id, q: q, rows: cached };
            return DEMO;
          }
          var keepCached = function(){
            DEMO = { ok: true, why: "browser cache", id: id, q: q, rows: cached };
            return DEMO;
          };
          // a local family that the index lists but does not serve is absent, never fatal: what is already decoded in
          // this browser is not thrown away because one optional artifact 404s
          return demoArtifacts(late, src).then(function(extra){
            Object.keys(extra).forEach(function(k){ cached[k] = extra[k]; });
            return keepCached();
          }, keepCached);
        }
        /* A MATCH WITH NO DRAWABLE FAMILY IS A BUG; A MATCH WHOSE ONLY FAMILY IS DEFERRED IS NOT. The index still has
           to list something this page draws — `listed` is that test — or a `minions`-only index would report itself as
           broken the moment the layer stopped being wanted by default. */
        if (!listed.length) throw new Error("no drawable family in " + q);
        if (!fams.length){
          // a source DID answer; it is the layers that nobody has asked for yet, so `why` keeps the same three words
          // the menu already reads rather than inventing a fourth
          DEMO = { ok: true, why: src.mode === "store" ? "archive" : filesHave(id) ? "files" : "companion",
                   id: id, q: q, rows: {} };
          return DEMO;
        }
        return demoArtifacts(fams, src).then(function(rows){
          /* WHICH SOURCE, IN ONE WORD, because the menu says it and a reader who is told "the companion" while the
             archive answered cannot tell a missing feed from a missing install. */
          DEMO = { ok: true, why: src.mode === "store" ? "archive" : filesHave(id) ? "files" : "companion",
                   id: id, q: q, rows: rows };
          cachePut(CACHE_PREFIX + "demo:" + q + ":" + id + ":" + demoGrammar(), demoCacheRows(rows));
          // the pre-stamp key this page used before; dropping it keeps an old shape from ever being read again
          try { localStorage.removeItem(CACHE_PREFIX + "demo:" + id); } catch (e) { /* no cache */ }
          return DEMO;
        });
      })
      .catch(function(e){
        // a 404, a decode throw or a quota error leaves the page exactly as it was
        DEMO = { ok: false, why: String((e && e.message) || e), id: id, q: "", rows: null };
        return DEMO;
      });
  }

  /* ---------------- fetching the same rows from the provider, on a press ----------------
     A reader without the companion can ask api.deadlock-api.com for the same artifacts, and the whole point of this
     block is that asking is bounded. Every rule below is a bound, not a nicety:

       · ONE JOB carries every provider family this page draws — one POST, one poll loop, one artifact batch. The one
        family that is local-only (`minions`) is never part of it: demoProviderIds() is what a submission is built from.
       · NOTHING HERE RUNS ON ITS OWN. No probe, no timer, no load-time request: the plan is submitted from a click and
         from nothing else, and the button is not even rendered when the rows are already on disk.
       · ONE JOB AT A TIME per browser, across tabs: a lock with a 90 s life is taken before the POST and released on
         every exit path.
       · THE JOB ID IS REMEMBERED per match, so a reload (or a second press) polls the job it already has instead of
         submitting a second one.
       · A MATCH WITH NO DEMO IS REMEMBERED for 24 h. A 429 is shown and waited out to the provider's own number, capped
         at 10 s, and never retried in a loop.
       · TEN SUBMISSIONS AN HOUR per browser, counted in localStorage and said out loud when it stops.

     The rows it decodes are cached under exactly the key the local path uses (ps2d:demo:<q>:<id>), so after one
     successful job the two sources are indistinguishable and the next open costs nothing. */
  var DQ = { LOCK: "ps2d:lock", JOB: "ps2d:job:", MISS: "ps2d:nodemo:", BUDGET: "ps2d:jobs:",
    LOCK_MS: 90 * 1000, MISS_MS: 24 * 3600 * 1000, MAX_PER_HOUR: 10, POLL_CAP_S: 10, JOB_MAX_AGE: 15 * 60 * 1000 };
  var JOB = { phase: "", id: "", fams: null, started: 0, ctrl: null, poll: 0, tick: 0, note: "", waitS: 0 };

  function qStore(k, v){ try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); }
    catch (e) { /* no store: the guards still bound this tab */ } }
  function qRead(k){ try { return localStorage.getItem(k); } catch (e) { return null; } }
  function qNum(k){ var v = Number(qRead(k)); return isFinite(v) ? v : 0; }

  function jobLockAge(){
    var t = qNum(DQ.LOCK);
    if (!t) return -1;
    if (Date.now() - t > DQ.LOCK_MS){ qStore(DQ.LOCK, null); return -1; }
    return Date.now() - t;
  }
  function jobHourUsed(){
    var hour = Math.floor(Date.now() / 3600000);
    var v = qNum(DQ.BUDGET + hour);
    return { hour: hour, used: isFinite(v) ? v : 0 };
  }
  function jobSpend(){
    var h = jobHourUsed();
    qStore(DQ.BUDGET + h.hour, String(h.used + 1));
    return h.used + 1;
  }
  function jobWait(body, retryHeader){
    var s = parseInt(retryHeader, 10);
    if (!(s > 0) && body){
      if (isFinite(+body.next_request_in)) s = +body.next_request_in;
      else if (body.quota && isFinite(+body.quota.period)) s = +body.quota.period;
      else if (isFinite(+body.retry_after)) s = +body.retry_after;
    }
    if (!(s > 0)) s = 2;
    return Math.min(Math.max(1, Math.round(s)), DQ.POLL_CAP_S);   // the provider's own wait, capped at 10 s
  }

  function jobSay(phase, note){
    JOB.phase = phase;
    JOB.note = note || "";
    var label = { "": "fetch demo", queued: "queued", running: "running", done: "done",
      nodemo: "no demo for this match", wait: "provider asked us to wait", cancelled: "cancelled",
      error: "fetch failed" }[phase] || phase;
    var b = document.getElementById("btnDemoFetch");
    if (b){
      var t = label;
      if (phase === "wait" && JOB.waitS) t = "wait " + waitWord(JOB.waitS);
      if (phase === "running" || phase === "queued"){
        var secs = Math.max(0, Math.round((Date.now() - JOB.started) / 1000));
        t = label + (phase === "running" ? " " + secs + " s" : " " + secs + " s");
      }
      b.textContent = t;
      b.disabled = (phase === "done" || phase === "nodemo");
    }
    var c = document.getElementById("btnDemoCancel");
    if (c) c.disabled = !(phase === "queued" || phase === "running");
    var row = document.getElementById("demoCancelRow");
    if (row) row.style.display = (phase === "queued" || phase === "running") ? "" : "none";
    var note = document.getElementById("demoJobNote");
    if (note){
      menuStat(note, JOB.note);
      note.style.display = JOB.note ? "" : "none";
    }
  }
  function jobTickStart(){
    jobTickStop();
    JOB.tick = setInterval(function(){
      if (JOB.phase === "running" || JOB.phase === "queued") jobSay(JOB.phase, JOB.note);
    }, 1000);
  }
  function jobTickStop(){ if (JOB.tick){ clearInterval(JOB.tick); JOB.tick = 0; } }
  function jobPollStop(){ if (JOB.poll){ clearTimeout(JOB.poll); JOB.poll = 0; } }

  function jobRelease(){
    jobPollStop(); jobTickStop();
    if (JOB.ctrl){ try { JOB.ctrl.abort(); } catch (e) { /* already done */ } JOB.ctrl = null; }
    qStore(DQ.LOCK, null);
  }

  /* Every successful decode, from either source, lands here: one cache key, one repaint, one note. */
  function demoAdopt(rows, why, q){
    // a provider job's aggregates are in the same query frame as an artifact's rows, so the same conversion applies —
    // and it is applied BEFORE the cache write below, so what is stored is world coordinates and a cache hit needs none
    rows = demoWorldRows(rows);
    DEMO = { ok: true, why: why, id: MATCH.id, q: q, rows: rows };
    if (veilUp && rows){ veilWarm.demo = true; veilMaybeOpen(); }
    demoClusters = null; demoSig = "";
    panesDirty();               // the damage and trooper panes are built from this set
    minionTracksCache = null; minionTracksId = ""; minionSig = "";
    zipSortedCache = null; zipSortedRows = null; zipSig = "";
    cachePut(CACHE_PREFIX + "demo:" + q + ":" + MATCH.id + ":" + demoGrammar(), demoCacheRows(rows));
    renderDemoMenu(); paintDemo(); paintCreeps();
    // the same derivation on the provider path, and the same two readers
    if (!(MI && MI.objectives && MI.objectives.length) && objectiveFallsFromDemo()){
      buildBandMarks(); paintObjectives();
    }
    var total = 0;
    for (var k in rows) if (Object.prototype.hasOwnProperty.call(rows, k)) total += rows[k].length;
    var b = document.getElementById("btnDemoFetch");
    if (b) b.disabled = true;
    jobSay("done", total + " rows from " + (why === "provider" ? "the provider" : "the companion") +
      ", cached as ps2d:demo:" + q + ":" + MATCH.id + " — this open and every later one costs no request.");
  }

  function demoFetchPress(){
    if (!MATCH.id) return;
    var id = MATCH.id;
    // the rows are already here, from either source: there is nothing to ask for, and the button is not even shown
    if (DEMO.ok && DEMO.id === String(id)) return;
    if (JOB.phase === "queued" || JOB.phase === "running") return;         // already watching one
    // a job this browser already submitted for this match: poll it, never submit a second
    var saved = qRead(DQ.JOB + id);
    if (saved){
      var rec = null;
      try { rec = JSON.parse(saved); } catch (e) { rec = null; }
      if (rec && rec.id && Date.now() - (Number(rec.t) || 0) < DQ.JOB_MAX_AGE){
        JOB.id = String(rec.id);
        JOB.fams = rec.fams || demoProviderIds();
        JOB.started = Number(rec.t) || Date.now();
        qStore(DQ.LOCK, String(Date.now()));
        jobSay("queued", "resuming the job this browser already has; nothing has been submitted.");
        jobTickStart();
        demoPoll();
        return;
      }
      qStore(DQ.JOB + id, null);
    }
    var miss = qNum(DQ.MISS + id);
    if (miss && Date.now() - miss < DQ.MISS_MS){
      jobSay("nodemo", "remembered from an earlier ask: this match has no demo, and the page will not ask again for " +
        Math.max(1, Math.round((DQ.MISS_MS - (Date.now() - miss)) / 3600000)) + " h.");
      return;
    }
    var lockAge = jobLockAge();
    if (lockAge >= 0){
      jobSay("wait", "another tab is already running a provider job (" + Math.round(lockAge / 1000) +
        " s in, the lock expires at 90 s). Nothing was submitted.");
      return;
    }
    var used = jobHourUsed();
    if (used.used >= DQ.MAX_PER_HOUR){
      jobSay("error", "this browser has asked the provider " + used.used + " times this hour; the page stops at " +
        DQ.MAX_PER_HOUR + " and will not submit another.");
      return;
    }
    qStore(DQ.LOCK, String(Date.now()));
    jobSpend();
    JOB.id = ""; JOB.fams = null; JOB.started = Date.now();
    jobSay("queued", "submitting one job for " + demoProviderIds().length + " families.");
    jobTickStart();
    demoSubmit(id);
  }

  function demoSubmit(id){
    // DEMO_FAMILIES intersected with DEMO_DRAW: a descriptor exists for every family the SQL grammar is written for,
    // and a local-only family has none, so it can never reach a submission
    var allowed = demoProviderIds(), fams = [];
    DEMO_FAMILIES.forEach(function(f){ if (allowed.indexOf(f.id) >= 0) fams.push(f); });
    JOB.fams = fams.map(function(f){ return f.id; });
    JOB.ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
    fetch(API + "/matches/demo/query", {
      method: "POST", mode: "cors",
      headers: withKey({ "Content-Type": "application/json" }),
      body: JSON.stringify(demoRequest(id, fams)),
      signal: JOB.ctrl ? JOB.ctrl.signal : undefined
    }).then(function(r){
      return r.text().then(function(text){
        var parsed = null;
        try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
        return { status: r.status, retry: r.headers.get("retry-after"), body: parsed, text: text };
      });
    }).then(function(rep){
      if (rep.status === 200 || rep.status === 202){
        var job = rep.body || {};
        if (!job.job_id){ jobRelease(); jobSay("error", "the provider accepted the plan but returned no job id."); return; }
        JOB.id = String(job.job_id);
        qStore(DQ.JOB + id, JSON.stringify({ id: JOB.id, fams: JOB.fams, t: Date.now() }));
        jobSay(job.status === "running" ? "running" : "queued", "one job, " + JOB.fams.length + " families, id " + JOB.id + ".");
        demoPoll();
        return;
      }
      if (rep.status === 404){
        qStore(DQ.MISS + id, String(Date.now()));
        jobRelease();
        jobSay("nodemo", "the provider has no demo for this match; remembered for 24 h so it is not asked again.");
        return;
      }
      if (rep.status === 429){ demoWait(rep); return; }
      jobRelease();
      jobSay("error", "the provider answered HTTP " + rep.status + ".");
    }).catch(function(e){
      if (JOB.phase === "cancelled") return;
      jobRelease();
      jobSay("error", "the submission failed: " + String((e && e.message) || e));
    });
  }

  function demoWait(rep){
    var capped = jobWait(rep.body, rep.retry);                   // what any automatic retry would use, if there were one
    var quota = quotaFrom(rep.text, rep.retry);                  // what the provider actually said
    var shown = (quota && quota.wait) || capped;
    jobRelease();
    JOB.waitS = shown;
    jobSay("wait", "the provider asked us to wait " + waitWord(shown) + "." +
      (quota && quota.limit && quota.period ? " The allowance is " + quota.limit + " requests " + periodWord(quota.period) +
        " from this address." : "") + " Nothing was retried; press again when the wait is over.");
  }

  function demoPoll(){
    if (!JOB.id) return;
    var id = MATCH.id;
    JOB.ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
    fetch(API + "/matches/demo/query/" + encodeURIComponent(JOB.id), {
      mode: "cors", headers: withKey({}), signal: JOB.ctrl ? JOB.ctrl.signal : undefined
    }).then(function(r){
      return r.text().then(function(text){
        var parsed = null;
        try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
        return { status: r.status, retry: r.headers.get("retry-after"), body: parsed, text: text };
      });
    }).then(function(rep){
      if (rep.status === 429){ demoWait(rep); return; }
      if (rep.status === 404){
        qStore(DQ.JOB + id, null);
        jobRelease();
        jobSay("error", "the provider no longer has this job (404); the next press will submit a fresh one.");
        return;
      }
      if (rep.status !== 200){
        jobRelease();
        jobSay("error", "the poll answered HTTP " + rep.status + ".");
        return;
      }
      var status = rep.body && rep.body.status;
      if (status === "queued" || status === "running"){
        jobSay(status, "one job, " + (JOB.fams ? JOB.fams.length : demoProviderIds().length) + " families, id " + JOB.id + ".");
        JOB.poll = setTimeout(demoPoll, jobWait(rep.body, 0) * 1000);
        return;
      }
      if (status !== "done"){
        qStore(DQ.JOB + id, null);
        jobRelease();
        jobSay("error", "the job ended as " + status + (rep.body && rep.body.error ? ": " + String(rep.body.error).slice(0, 40) : "") + ".");
        return;
      }
      var urls = (rep.body.result_urls && rep.body.result_urls.length) ? rep.body.result_urls
        : (rep.body.result_url ? [rep.body.result_url] : []);
      demoCollect(urls);
    }).catch(function(e){
      if (JOB.phase === "cancelled") return;
      jobRelease();
      jobSay("error", "the poll failed: " + String((e && e.message) || e));
    });
  }

  function demoCollect(urls){
    var id = MATCH.id;
    if (!urls.length){
      jobRelease();
      jobSay("error", "the job finished without artifacts.");
      return;
    }
    var fams = JOB.fams || demoProviderIds();
    var jobs = [];
    for (var i = 0; i < urls.length; i++){
      jobs.push({ id: fams[i] || "", url: urls[i] });
    }
    Promise.all(jobs.map(function(job){
      return fetch(job.url, { mode: "cors", signal: JOB.ctrl ? JOB.ctrl.signal : undefined }).then(function(r){
        if (!r.ok) throw new Error("artifact " + r.status);
        return r.arrayBuffer();
      }).then(function(buf){
        return { id: job.id, buf: buf };
      });
    })).then(decodeEach).then(function(parts){
      var rows = {}, kept = 0;
      parts.forEach(function(part){
        if (!part.id || demoProviderIds().indexOf(part.id) < 0) return;
        if (part.rows.length > DEMO_MAX_ROWS) return;      // same ceiling, same per-family rule as the local path
        rows[part.id] = part.rows; kept++;
      });
      if (!kept) throw new Error("no family came back inside the row ceiling");
      qStore(DQ.JOB + id, null);
      jobRelease();
      demoAdopt(rows, "provider", DEMO_STAMP);
    }).catch(function(e){
      if (JOB.phase === "cancelled") return;
      jobRelease();
      jobSay("error", "decoding the provider's artifacts failed: " + String((e && e.message) || e));
    });
  }

  function demoCancel(){
    if (!(JOB.phase === "queued" || JOB.phase === "running")) return;
    jobRelease();
    jobSay("cancelled", "stopped watching (the provider's job may still finish on its side). The job id is kept, so " +
      "pressing again resumes it instead of submitting another.");
  }

  function demoFade(tSec){
    var age = clockT - tSec;
    if (age < 0) return 0;
    return Math.max(0.12, 1 - age / 600);        // solid at the clock, ~0.12 ten minutes back
  }
  function bucketNow(seconds){ return Math.floor(clockT / seconds); }

  /* ---------------- objectives that fall ----------------
     `match_info.objectives[]` carries `team_objective_id`, Valve's ECitadelTeamObjective kind, `team`, the OWNER
     that lost the structure, and `destroyed_time_s`. The map asset publishes positions by name, and the only
     number the two tables share is the lane: Lane<n> joins team<T>_tier1_<n> and team<T>_tier2_<n>, with T from
     objectives[].team. This map has three lanes, so ids 2 and 6 have no slot, and 10..15 (titan shield
     generators, barrack bosses) have no published position at all — those are listed with their enum kind and
     left off the map rather than guessed onto it. `destroyed_time_s === 0` means damaged, never destroyed. */
  var OBJ_SLOT = { 0:"core", 1:"tier1_1", 2:null, 3:"tier1_3", 4:"tier1_4", 5:"tier2_1", 6:null, 7:"tier2_3",
    8:"tier2_4", 9:"titan", 10:null, 11:null, 12:null, 13:null, 14:null, 15:null };
  var OBJ_KIND = { 0:"Patron", 1:"Guardian", 2:"Tier 1 \u00b7 Lane 2", 3:"Guardian", 4:"Guardian",
    5:"Walker", 6:"Tier 2 \u00b7 Lane 2", 7:"Walker", 8:"Walker", 9:"Patron",
    10:"Titan shield \u00b7 1", 11:"Titan shield \u00b7 2", 12:"Barrack boss \u00b7 Lane 1",
    13:"Barrack boss \u00b7 Lane 2", 14:"Barrack boss \u00b7 Lane 3", 15:"Barrack boss \u00b7 Lane 4" };

  function objLabel(e){
    if (e.id === 0 || e.id === 9) return e.kind + " \u00b7 " + teamLabel(e.owner);
    if (e.slot && (e.slot.indexOf("tier1_") === 0 || e.slot.indexOf("tier2_") === 0)){
      var lane = laneName(e.slot.split("_").pop());
      return e.kind + (lane ? " \u00b7 " + tc(lane) : "");
    }
    return e.kind;
  }

  function buildObjectives(info, positions){
    OBJECTIVES = []; OBJ_OFFMAP = []; OBJ_BY_KEY = {};
    STRUCT_KEYS = { 1: [], 2: [] };
    var pos = positions || {};
    // the denominator of "5 / 8" is a published number: every slot the asset places for that team
    Object.keys(pos).forEach(function(name){
      var m = /^team([01])_(.+)$/.exec(name);
      if (!m || !pos[name] || pos[name].left_relative === undefined) return;
      var team = m[1] === "0" ? 1 : 2;
      if (STRUCT_KEYS[team].indexOf(name) < 0) STRUCT_KEYS[team].push(name);
    });
    (info.objectives || []).forEach(function(o){
      var id = Number(o.team_objective_id);
      var metaTeam = Number(o.team) === 0 ? 0 : 1;
      var slot = OBJ_SLOT[id] || null;
      var key = slot ? "team" + metaTeam + "_" + slot : "";
      var e = { t: Number(o.destroyed_time_s) || 0, id: id, owner: metaTeam === 0 ? 1 : 2, key: key, slot: slot || "",
        kind: OBJ_KIND[id] || ("Objective " + id),
        firstDamage: Number(o.first_damage_time_s) || 0,
        playerDamage: Number(o.player_damage) || 0,
        creepDamage: Number(o.creep_damage) || 0,
        spiritDamage: Number(o.player_spirit_damage) || 0 };
      e.label = objLabel(e);
      if (!key || !pos[key] || pos[key].left_relative === undefined){ OBJ_OFFMAP.push(e); return; }
      if (!e.t) return;                                  // damaged, never destroyed
      OBJECTIVES.push(e);
      OBJ_BY_KEY[key] = e;
    });
    OBJECTIVES.sort(function(a, b){ return a.t - b.t; });
    OBJ_OFFMAP.sort(function(a, b){ return a.t - b.t; });
  }

  /* ---------------- falls derived from the objectives family ----------------
     THE FAMILY DOES NOT CARRY A SLOT, SO A LANE CANNOT BE DERIVED FROM IT. `objectives` is written every 10 s, one row per
     (bucket, owner team, class) with `n` = how many packet sightings of that class the bucket carried and `x`/`y` = the
     MEAN position of the ones it saw. There is no entity id and no health column, so "lane 3's Walker fell at 08:32" is
     not in it: a row's centroid is a mean over the visible SUBSET of that class, and the subset is not recoverable —
     measured on 154432237, 58 of the 74 walker buckets are the mean of some subset of the three published lane slots to
     within 150 units, and the ones that are not include the lane-2 slot the map asset publishes no position for.

     WHAT IT DOES SAY, EXACTLY: a class that stops appearing has stopped existing. So a class whose last row is followed
     by silence to the end of the recording is a fall, at the end of that bucket — localised to one 10 s sample, and by
     CLASS ONLY. That is why these rows carry no map position: the strip can mark the moment, and the pane can list it,
     but a cross would have to name a lane the record never named. `derived: true` is on every one of them so a reader
     can tell a derived fall from a recorded one, and the strip's title says the same.
     A class still present in the last bucket of the recording did not fall inside it, and is not listed. */
  var OBJ_DERIVED_KIND = { 0: "Walker", 1: "Patron", 2: "Barracks", 3: "Mid boss" };
  function objectiveFallsFromDemo(){
    var rows = (DEMO.ok && DEMO.rows && DEMO.rows.objectives) || [];
    if (!rows.length) return 0;
    var s = DEMO_S.objectives || 10, by = {}, top = -1, i;
    for (i = 0; i < rows.length; i++){
      var r = rows[i], b = Number(r.b), key = Number(r.team) + "/" + Number(r.kind);
      if (!isFinite(b)) continue;
      if (b > top) top = b;
      var g = by[key] || (by[key] = { team: Number(r.team), kind: Number(r.kind), rows: 0, last: -1 });
      g.rows += 1;
      if (b > g.last) g.last = b;
    }
    var added = 0;
    Object.keys(by).forEach(function(k){
      var g = by[k];
      // still there at the end of the recording: not a fall
      if (g.last >= top - 1) return;
      // one or two sightings is a blip in the replication, not a structure
      if (g.rows < 3) return;
      var label = (OBJ_DERIVED_KIND[g.kind] || ("Objective class " + g.kind));
      var owner = g.team === 0 ? 1 : g.team === 1 ? 2 : 0;
      /* THE BUCKET IT WAS LAST SEEN IN, not the bucket after it: a structure that falls at 1 455 s can still be
         replicated in 1 460-1 470 (measured on team 1's walkers on this match), so the fall is at or just before that
         bucket's start and the row's own second is the bucket, not the silence that follows it. */
      var e = { t: g.last * s, id: -1, owner: owner, key: "", slot: "",
        kind: label, label: label + (owner ? " \u00b7 " + teamLabel(owner) : " \u00b7 neutral"),
        firstDamage: 0, playerDamage: 0, creepDamage: 0, spiritDamage: 0, derived: true,
        window: s };
      OBJECTIVES.push(e);
      OBJ_OFFMAP.push(e);
      added += 1;
    });
    if (added){
      OBJECTIVES.sort(function(a, b){ return a.t - b.t; });
      OBJ_OFFMAP.sort(function(a, b){ return a.t - b.t; });
    }
    return added;
  }

  /* ---------------- the damage matrix: which source did the killing ----------------
     `damage_matrix` samples cumulative damage per (dealer, source, target) about every three minutes, so the
     damage inside a window is arr[i] - arr[i-1] and the biggest source in that window is an INFERENCE about a
     kill that happened somewhere inside it — the record has no per-kill ability at all. Both the icon and its
     title say so. */
  function buildDamageIndex(dm){
    if (!dm || !dm.sample_time_s) return null;
    var times = [], details = dm.source_details || {}, names = details.source_name || [], pairs = {};
    for (var i = 0; i < dm.sample_time_s.length; i++) times.push(Number(dm.sample_time_s[i]) || 0);
    (dm.damage_dealers || []).forEach(function(dealer){
      var K = Number(dealer.dealer_player_slot);
      (dealer.damage_sources || []).forEach(function(src){
        var name = names[Number(src.source_details_index)] || "";
        if (!name) return;
        (src.damage_to_players || []).forEach(function(tp){
          var k = K + ">" + Number(tp.target_player_slot);
          if (!pairs[k]) pairs[k] = [];
          pairs[k].push({ name: name, arr: tp.damage || [] });
        });
      });
    });
    return { times: times, pairs: pairs };
  }

  function killSource(d){
    if (!DMG || !DMG.pairs) return null;
    var list = DMG.pairs[d.killer + ">" + d.slot];
    if (!list || !list.length) return null;
    var times = DMG.times, n = times.length, i = 0, k;
    for (k = 0; k < n; k++) if (times[k] <= d.t) i = k;
    var best = null, sum = 0;
    for (var j = 0; j < list.length; j++){
      var s = list[j], arr = s.arr, L = arr ? arr.length : 0, v = 0;
      // THE ARRAYS ARE RIGHT-ALIGNED. They are not all `times.length` long — in this match they run from 1 to 15
      // entries — and no array in the record starts at 0, so the API trims the leading zeros: the last element is
      // the last sample and the first element is sample (n - L). Reading arr[i] directly (the obvious formula) is
      // only right when L === n, and it puts the whole first three minutes of the match into every early window.
      var a2 = i - (n - L);
      if (a2 >= 0) v = (Number(arr[a2]) || 0) - (a2 > 0 ? (Number(arr[a2 - 1]) || 0) : 0);
      if (!(v > 0)) v = 0;
      sum += v;
      if (!best || v > best.v) best = { name: s.name, v: v };
    }
    if (!best || sum <= 0 || !(best.v > 0)) return null;
    return { name: best.name, damage: best.v, share: best.v / sum, sampleT: times[i] };
  }

  /* ---------------- events with icons and player avatars ---------------- */

  function initials(name){
    var clean = String(name || "").replace(/[^a-zA-Z]/g, "");
    return clean.slice(0, 2).toUpperCase();
  }
  function avatar(p){
    /* A portrait OR the initials. Laying the initials under the portrait to survive a failed image request put white
       letters in the transparent corners of every hero icon, which reads as two avatars stacked: the initials are the
       fallback, not a second layer. A refused image says so in its own title instead. */
    var inner = p.icon
      ? '<img src="' + esc(p.icon) + '" alt="" title="' + esc(p.hero || p.name) + '">'
      : initials(p.hero);
    return '<span class="av' + (p.team === 2 ? " t2" : "") + '" title="' + esc(p.name) + '">' + inner + '</span>';
  }

  /* The coarse class of a damage source, used when the source is too generic to have an icon of its own
     ("Bullet", "Melee", "Ability", the crowd-control graph nodes, the _crit weapon variants). */
  function coarseIcon(name){
    var n = String(name || "").toLowerCase();
    if (n.indexOf("weapon") >= 0 || n.indexOf("bullet") >= 0) return ICONS.weapon;
    if (n.indexOf("melee") >= 0) return ICONS.melee;
    return ICONS.spirit;
  }

  function killIcon(e){
    var s = e.src;
    // The table is only worth a request while the feed is on screen and a row wants an icon. Until then this row shows
    // the coarse glyph, and ensureItems repaints it when the table arrives.
    if (!itemsAsked){
      var pane = document.getElementById("pane-events");
      if (!pane || pane.className.indexOf("on") >= 0) ensureItems();
    }
    if (s && s.share >= 0.4 && ITEM_ICON[s.name]){
      /* the page's own coloured file when it has one for this class, the provider's mask otherwise */
      var art = itemLocal(ITEM_ID_OF[s.name]) || ITEM_ICON[s.name];
      var share = Math.round(s.share * 100);
      var title = "~ " + (ITEM_NAME[s.name] || s.name) + " \u2014 " + share + "% of the damage " +
        (e.who ? e.who.name : "the killer") + " dealt to " + (e.whom ? e.whom.name : "the victim") +
        " in the 3-minute damage sample ending " + fmt(s.sampleT) + ", the last one before this death. " +
        "Inferred from 3-minute damage samples; the exact killing ability needs the demo route.";
      return '<span class="icw" title="' + esc(title) + '"><img src="' + esc(art) + '" alt=""></span>';
    }
    var glyphTitle = "~ " + (s ? s.name : "no damage source for this pair") +
      " \u2014 coarse class only, so this glyph is a damage TYPE and not the ability. The killing ability is inferred " +
      "from 3-minute damage samples; the exact one needs the demo route.";
    return '<span class="icw coarse" title="' + esc(glyphTitle) + '">' + coarseIcon(s ? s.name : "") + '</span>';
  }

  var ICONS = {
    kill: '<svg class="ic" viewBox="0 0 16 16"><path d="M8 1v4M8 11v4M1 8h4M11 8h4" stroke="#E2603F" stroke-width="1.6" stroke-linecap="round" fill="none"/><circle cx="8" cy="8" r="1.6" fill="#E2603F"/></svg>',
    weapon: '<svg class="ic" viewBox="0 0 16 16"><rect x="2.5" y="2.5" width="11" height="11" fill="none" stroke="#E58A00" stroke-width="1.5"/><path d="M5 11L11 5" stroke="#E58A00" stroke-width="1.5"/></svg>',
    melee: '<svg class="ic" viewBox="0 0 16 16"><path d="M3 13L11 5" stroke="#E58A00" stroke-width="1.6" stroke-linecap="round" fill="none"/><path d="M2 14l1.8-4.2L8 12z" fill="#E58A00"/></svg>',
    vitality: '<svg class="ic" viewBox="0 0 16 16"><path d="M8 3.5l4 4.5-4 4.5-4-4.5z" fill="none" stroke="#00F794" stroke-width="1.5"/></svg>',
    spirit: '<svg class="ic" viewBox="0 0 16 16"><circle cx="8" cy="8" r="4.4" fill="none" stroke="#CE90FF" stroke-width="1.5"/><circle cx="8" cy="8" r="1.3" fill="#CE90FF"/></svg>',
    objective: '<svg class="ic" viewBox="0 0 16 16"><path d="M8 2l6 6-6 6-6-6z" fill="none" stroke="#FFED79" stroke-width="1.5"/></svg>'
  };

  /* ---------------- geometry ---------------- */
  function at(p, t){
    var n = p.path.length - 1, f = (t / DURATION) * n;
    var i = Math.max(0, Math.min(n - 1, Math.floor(f))), frac = f - i;
    var a = p.path[i], b = p.path[i + 1];
    // A step marked as a teleport is never interpolated: the marker holds where it was and appears where it
    // went, which is what the record says. Drawing across it is the "hero streaks through the enemy base"
    // artefact, the most common 2D-replay bug there is.
    if (p.jump && p.jump[i + 1]) return [a[0], a[1]];
    if (!INTERP) return [a[0], a[1]];
    return [a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac];
  }
  /* Write only when the markup changed. Every list on this page is rebuilt from the clock, so a frame that ends up
     saying exactly what the last one said used to replace every node in it — twelve portraits re-decoded, once a
     second, which is a flicker and not a redraw. The string is the cache: it is built anyway, and comparing it is
     cheaper than the layout it avoids. */
  function setHTML(host, html){
    if (!host) return;
    if (host.__html === html) return;
    host.__html = html;
    host.innerHTML = html;
  }

  function svgEl(tag, attrs){
    var n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }

  var gHeat = document.getElementById("gHeat"), gTrails = document.getElementById("gTrails"),
      gDeaths = document.getElementById("gDeaths"), gStructures = document.getElementById("gStructures"),
      markersHost = document.getElementById("markers");

  /* Structures, ziplines and camps are drawn by drawStructures/drawZiplines/drawCamps in loadMatch, from
     /v1/assets/map — the same JSON that publishes radius 10752. Nothing here is a literal position. */

  /* ---------------- paints ---------------- */
  var heatSig = "";
  /* THE PANES HAVE THEIR OWN CLOCKS. `paintAll` runs about four times a second while the clock moves (a 2-game-second
     window at 8 game seconds per real second), and every pane used to rebuild its markup inside that — 40 feed rows
     with their titles, the damage table, the objective list — whether or not anything in it had changed. Each pane now
     keeps the inputs it actually reads, and a frame that would produce the same markup does no work at all. The
     strings are cheap next to the layout they skip, which is the same argument `setHTML` above already makes.
     `panesDirty()` is what a late arrival calls: names and item icons land after the first paint, and a pane that
     skipped the frame they arrived in would keep its placeholders forever. */
  var evSig = "", dmSig = "", crSig = "", obSig = "", klSig = "", nwSig = "";
  var evShown = [];            // the rows the feed last rendered, so data-i can name its event
  function panesDirty(){ evSig = ""; dmSig = ""; crSig = ""; obSig = ""; klSig = ""; nwSig = ""; }
  function paintHeat(){
    var cells = new Array(HEAT_COLS * HEAT_COLS).fill(0);
    for (var i = 0; i < deaths.length; i++){
      var d = deaths[i];
      if (d.t > clockT) continue;
      var col = Math.max(0, Math.min(HEAT_COLS - 1, Math.floor(d.u * HEAT_COLS)));
      var row = Math.max(0, Math.min(HEAT_COLS - 1, Math.floor(d.v * HEAT_COLS)));
      cells[row * HEAT_COLS + col]++;
    }
    var sig = cells.join(",");
    if (sig === heatSig) return;
    heatSig = sig;
    gHeat.innerHTML = "";
    if (!heatOn) return;
    var cw = 1000 / HEAT_COLS, max = 1;
    for (var m = 0; m < cells.length; m++) if (cells[m] > max) max = cells[m];
    for (var c = 0; c < cells.length; c++){
      var n = cells[c];
      if (!n) continue;
      var band = n >= Math.max(3, Math.round(max * 0.66)) ? 4 : n >= Math.max(2, Math.round(max * 0.33)) ? 3 : n >= 2 ? 2 : 1;
      gHeat.appendChild(svgEl("rect", { x:(c % HEAT_COLS)*cw, y:Math.floor(c/HEAT_COLS)*cw, width:cw, height:cw,
        fill: band === 4 ? "rgba(226,96,63,.90)" : band === 3 ? "rgba(232,146,12,.78)" :
              band === 2 ? "rgba(232,146,12,.48)" : "rgba(232,146,12,.24)" }));
    }
  }

  /* ONE COLOUR PER PLAYER. The trail has always been team-coloured, which is right for reading a fight and useless for
     following one person through it: six amber lines crossing are one amber line. Twelve colours, assigned by roster
     index and never by team, so a player keeps the same colour all match. Tuned to sit on the dark art: no two adjacent
     hues within a team, and every one of them light enough to read over the map's own ink. The first two are the team
     colours, so a reader who flicks the switch back sees no jump under the two players they were watching. */
  var EACH_TRAIL = false;
  var TRAIL_RGB = [
    "232,146,12", "77,127,224", "105,231,153", "206,144,255", "242,193,78", "127,224,224",
    "226,96,63", "174,170,148", "143,167,255", "224,127,176", "158,224,77", "192,192,192"
  ];
  var EACH_KEY = CACHE_PREFIX + "eachtrail";
  function eachLoad(){
    try { EACH_TRAIL = localStorage.getItem(EACH_KEY) === "1"; } catch (e) { /* no store */ }
    var sw = document.getElementById("swEach");
    if (sw) sw.classList.toggle("on", EACH_TRAIL);
  }
  function eachSave(){
    try { localStorage.setItem(EACH_KEY, EACH_TRAIL ? "1" : "0"); } catch (e) { /* no store */ }
  }
  // The colour a player is drawn with, everywhere: the trail under him, and the ring and tip around his icon on the
  // map (paintMarkers). Anything else that asks by index gets the same answer.
  function rgbOf(p){
    if (!EACH_TRAIL || !p) return p && p.team === 1 ? "232,146,12" : "77,127,224";
    return TRAIL_RGB[(Number(p.i) || 0) % TRAIL_RGB.length];
  }

  /* THE RING AROUND A PORTRAIT. The timeline draws six a side and the board draws twelve, and each of those is a
     player drawn as himself, so his ring carries the colour his trail and his marker do - from rgbOf() above, never
     from a palette of its own. Nothing is returned when the switch is off, and then the two rules that have always
     drawn those rings (team amber, team sapphire in the sheet) are exactly what is used: a reader who never touches
     the switch sees no change at all.
     The callers put it in the markup as `--ring:rgb(...)` rather than as an inline box-shadow, because the sheet owns
     the ring's SHAPE: an inline shadow would also beat the timeline's hover ring (2px ink) and the per-side rule, and
     a portrait that stops answering the mouse is a worse trade than one that answers in a different colour. */
  function ringColour(p){
    return EACH_TRAIL ? "rgb(" + rgbOf(p) + ")" : "";
  }

  /* THE TRAIL INK IS KEPT, NOT REBUILT. This group used to be emptied and repopulated four times a second — a defs,
     twelve linear gradients with three stops each, and one path per run, all thrown away and recreated on every frame of
     a playing clock. The geometry changes every frame; the elements never do. So each player owns a pool of gradients
     and paths that is grown when he needs another run and then reused: the `d`, the gradient's two endpoints and the
     stroke keep their place and only their values are written. A pooled path that this frame did not use is hidden
     rather than removed, which is what keeps a filtered or unfocused player from leaving his old trail on the map. */
  var trailInk = { defs: null, byPlayer: {} };
  function paintTrails(){
    if (!trailInk.defs || trailInk.defs.parentNode !== gTrails){
      gTrails.innerHTML = "";
      trailInk = { defs: svgEl("defs", {}), byPlayer: {} };
      gTrails.appendChild(trailInk.defs);
    }
    var defs = trailInk.defs;
    var drew = {};
    players.forEach(function(p){
      if (teamFilter && p.team !== teamFilter) return;
      if (sel !== null && sel !== p.i) return;
      if (!p.path.length) return;
      // THE TRAIL IS THE SAMPLES, not a resampling of them. `match_paths` is 1 Hz, so walking the sample array
      // between the tail and the clock is exactly the record; sampling every 20 s and joining the dots is what
      // makes a trail look like it is jumping. `TRAIL_STEP` thins the walk and nothing else.
      // It is CUT at a respawn, too: a death parks the sample at the box corner and the respawn puts the player
      // back in the base, so one polyline over that is a chord through the whole map.
      var n = p.path.length;
      var i1 = sampleIndex(p, clockT);
      var i0 = sampleIndex(p, Math.max(0, clockT - TRAIL_LEN));
      /* A stride wider than the window is a window with one sample in it: two numbers that cancel each other, and the
         trail collapses to a stub. So the stride is clamped to the window, which is the most it can mean. */
      var stride = Math.max(1, Math.min(Math.round(TRAIL_STEP), Math.max(1, Math.round(TRAIL_LEN))));
      var runs = [], run = [], k;
      for (k = i0; k <= i1; k += stride){
        if (p.jump && p.jump[k] && run.length){
          if (run.length > 1) runs.push(run);
          run = [];
        }
        run.push(p.path[k]);
      }
      var head = at(p, clockT);
      if (!run.length) run.push(head);
      else {
        var lastPt = run[run.length - 1];
        if (Math.abs(lastPt[0] - head[0]) > 0.5 || Math.abs(lastPt[1] - head[1]) > 0.5) run.push(head);
      }
      if (run.length > 1) runs.push(run);
      var rgb = rgbOf(p);
      var box = trailInk.byPlayer[p.i] || (trailInk.byPlayer[p.i] = { grads: [], paths: [] });
      drew[p.i] = true;
      var live = {};                  // which pooled runs this frame actually drew, BY INDEX: a run can be skipped
      runs.forEach(function(pts, ri){
        if (pts.length < 2) return;
        var d = pts.map(function(q, i){ return (i ? "L" : "M") + q[0].toFixed(1) + " " + q[1].toFixed(1); }).join(" ");
        var gid = "trailgrad" + p.i + "_" + ri;
        // fade along the trail: transparent at the tail, solid at the head, never a hard cut
        var tail = pts[0], tip = pts[pts.length - 1];
        var grad = box.grads[ri];
        if (!grad){
          grad = svgEl("linearGradient", { id:gid, gradientUnits:"userSpaceOnUse" });
          grad.appendChild(svgEl("stop", { offset:"0%" }));
          grad.appendChild(svgEl("stop", { offset:"45%" }));
          grad.appendChild(svgEl("stop", { offset:"100%" }));
          defs.appendChild(grad);
          box.grads[ri] = grad;
        }
        grad.setAttribute("x1", tail[0]); grad.setAttribute("y1", tail[1]);
        grad.setAttribute("x2", tip[0]);  grad.setAttribute("y2", tip[1]);
        var stops = grad.childNodes;
        if (stops[0]) stops[0].setAttribute("stop-color", "rgba(" + rgb + ",0)");
        if (stops[1]) stops[1].setAttribute("stop-color", "rgba(" + rgb + ",0.22)");
        if (stops[2]) stops[2].setAttribute("stop-color", "rgba(" + rgb + ",0.75)");
        var path = box.paths[ri];
        if (!path){
          path = svgEl("path", { fill:"none", "stroke-linecap":"round", "stroke-linejoin":"round" });
          gTrails.appendChild(path);
          box.paths[ri] = path;
        }
        path.setAttribute("d", d);
        path.setAttribute("stroke", "url(#" + gid + ")");
        path.setAttribute("stroke-width", (sel === p.i ? TRAIL_W + 1.1 : TRAIL_W).toFixed(1));
        path.setAttribute("opacity", sel === p.i ? 1 : .9);
        if (path.style.display === "none") path.style.display = "";
        live[ri] = true;
      });
      // whatever this player had last frame and does not have now is hidden, not deleted
      for (var m = 0; m < box.paths.length; m++){
        if (live[m]) continue;
        if (box.paths[m] && box.paths[m].style.display !== "none") box.paths[m].style.display = "none";
      }
    });
    // and a player filtered out of this frame keeps none of his ink on the map
    Object.keys(trailInk.byPlayer).forEach(function(k){
      if (drew[k]) return;
      var box2 = trailInk.byPlayer[k];
      for (var i2 = 0; i2 < box2.paths.length; i2++){
        if (box2.paths[i2] && box2.paths[i2].style.display !== "none") box2.paths[i2].style.display = "none";
      }
    });
  }

  function paintDeaths(){
    gDeaths.innerHTML = "";
    for (var i = 0; i < deaths.length; i++){
      var d = deaths[i];
      if (d.t > clockT || clockT - d.t > DEATH_LINGER) continue;
      var age = (clockT - d.t) / DEATH_LINGER;
      // the ring is the first thing a reader asks about, so it answers on hover: who died, when, by whose hand
      var ring = svgEl("circle", { cx:d.u*1000, cy:d.v*1000, r:7 + age*13, fill:"none",
        stroke: d.team === 1 ? "rgba(232,146,12,"+(1-age)+")" : "rgba(77,127,224,"+(1-age)+")", "stroke-width":2 });
      var dt = svgEl("title", {});
      dt.textContent = (d.vName || "a hero") + " died at " + fmt(d.t) +
        (d.kName ? " \u00b7 killed by " + d.kName + killExtras(d.aNames, d.headshot) : "") +
        (d.ttk > 0 ? " \u00b7 " + Math.abs(d.ttk).toFixed(1) + "s from first hit to death" : "") +
        " \u00b7 the ring fades over " + DEATH_LINGER + "s of match time";
      ring.appendChild(dt);
      gDeaths.appendChild(ring);
      gDeaths.appendChild(svgEl("rect", { x:d.u*1000-4, y:d.v*1000-4, width:8, height:8,
        transform:"rotate(45 "+(d.u*1000)+" "+(d.v*1000)+")", fill:"rgba(226,96,63,"+(1-age*.7)+")" }));
    }
  }

  function buildMarkers(){
    markersHost.innerHTML = "";
    players.forEach(function(p){
      var el = document.createElement("div");
      el.className = "mark" + (p.team === 2 ? " t2" : "");
      // the art is the hero's own minimap icon (p.icon); the alt text is the initials, so a refused image still
      // leaves two letters rather than a broken-image glyph
      var face = p.icon
        ? '<img class="face" src="' + esc(p.icon) + '" alt="' + esc(initials(p.hero)) + '" title="' + esc(whoTitle(p)) + '">'
        : '<div class="dot" title="' + esc(whoTitle(p)) + '"></div>';
      el.innerHTML = '<div class="ring"></div><div class="nose"></div>' + face + '<div class="hp">100</div>';
      el.addEventListener("click", function(ev){ ev.stopPropagation(); focusToggle(p.i); });
      markersHost.appendChild(el);
      /* THE THREE PARTS A FRAME WRITES ARE FOUND ONCE. paintMarkers runs on every frame of a playing clock and used to
         query for its ring, its nose and its badge each time — thirty-six selectors a frame. They belong to this
         element, which lives as long as the match does, so they are found here and written by reference. */
      el.__ring = el.querySelector(".ring");
      el.__nose = el.querySelector(".nose");
      el.__hp = el.querySelector(".hp");
      p.el = el;
    });
  }

  function paintMarkers(){
    // WHO THE MAP DRAWS BIG, resolved once for all twelve (see focusIndex): the focused player, else you, else the
    // first of the roster. Never nobody, so the map always has one marker the eye lands on first.
    var big = focusIndex();
    players.forEach(function(p){
      var el = p.el; if (!el) return;
      /* NO PATH, NO MARKER. A board-only match — every match with no demo set, which is every match the provider
         has not been paid for — has no positions at all. `at()` interpolates between two samples, so with none it
         reads `p.path[0]` on an empty array and throws, and this pass is not isolated: the throw used to escape into
         whatever called it and the board was left with its default figures, twelve rows of "0 / 0 / —" beside a
         perfectly readable scoreboard. paintTrails() has always returned early for exactly this case; the markers
         did not, which is why the map being empty emptied the board too. */
      if (!p.path.length){ if (el.__disp !== 0){ el.__disp = 0; el.style.display = "none"; } return; }
      // A sample with health 0 is a corpse: the payload parks it at its box corner, so the marker goes away
      // rather than sitting on the map's edge. No player is drawn from a position the feed invented.
      var idx = sampleIndex(p, clockT), health = p.hp.length ? (p.hp[idx] || 0) : 100;
      if (health <= 0){ if (el.__disp !== 0){ el.__disp = 0; el.style.display = "none"; } return; }
      if (el.__disp !== 1){ el.__disp = 1; el.style.display = ""; }
      var dim = (teamFilter && p.team !== teamFilter) || (sel !== null && sel !== p.i);
      // The three classes are written only when the answer changes. Twelve markers times three toggles is thirty-six
      // style recalculations a frame on a clock that runs at 60 Hz, and the ones that signal nothing are most of them.
      var marks = (dim ? 1 : 0) + (sel === p.i ? 2 : 0) + (Number(p.i) === big ? 4 : 0);
      if (el.__marks !== marks){
        el.__marks = marks;
        el.classList.toggle("off", !!dim);
        el.classList.toggle("sel", sel === p.i);
        el.classList.toggle("big", Number(p.i) === big);
      }
      /* ONE COLOUR PER PLAYER, ON THE RING AS WELL AS THE TRAIL. The value is the same rgbOf() the path under the
         ring is drawn in, so a followed player's border and his own trail cannot disagree. The ring and the tip above
         it are ONE outline on this page and have been the team colour together since they were drawn, so both take
         the colour here rather than splitting into two. It goes on the elements themselves, which beats the team
         rule in the sheet (`border-color` on `.mark .ring` / `.mark.t2 .ring`) and also the focus's ink ring, and it
         is CLEARED when the switch is off rather than left at a stale value - the empty string hands both back to
         the sheet, so no player-coloured border can survive on a map that is drawn by team again. The health badge
         keeps the team colour: it is a reading (100% of that side's health), not an identity. */
      var pcColour = EACH_TRAIL ? "rgb(" + rgbOf(p) + ")" : "";
      var ring = el.__ring;
      if (ring && ring.__ink !== pcColour){ ring.__ink = pcColour; ring.style.borderColor = pcColour; }
      var q = at(p, clockT), q2 = at(p, Math.min(DURATION, clockT + 15));
      // With the map turned, a point mirrors (left = 100 - left, top = 100 - top) and its direction turns 180deg. The
      // element is never rotated, so the portrait and the HP badge stay upright — that is the whole reason the
      // overlays mirror instead of turning with the SVG.
      el.style.left = (FLIP ? 100 - q[0] / 10 : q[0] / 10) + "%";
      el.style.top = (FLIP ? 100 - q[1] / 10 : q[1] / 10) + "%";
      var ang = Math.atan2(q2[1] - q[1], q2[0] - q[0]) * 180 / Math.PI + 90 + (FLIP ? 180 : 0);
      var nose = el.__nose;
      if (nose){ nose.style.transform = "rotate(" + ang + "deg)"; nose.style.borderBottomColor = pcColour; }
      var hp = el.__hp, hpText = Math.round(health) + "%";
      if (hp && hp.__hp !== hpText){ hp.__hp = hpText; hp.textContent = hpText; }
    });
  }

  /* ================= WHERE A PLAYER'S POSITION COMES FROM, NAMED IN ONE PLACE =================
     THE BIG MAP ALREADY ANSWERS "WHERE WAS HE", and this does not add a second answer: `positionsAt` reads the same
     arrays the markers read (`p.path` in plot space, `p.hp` for the health), through the same two functions (`at` and
     `sampleIndex`), so a doll and a marker cannot disagree about where a player was. What was missing was not a reader
     but a NAME: three different records can fill `p.path`, and nothing on the page said which one had. `POS_SRC` says
     it, in one place, and `posFrom` is the only writer.

       "metadata"  the match document's own `match_info.match_paths` — one sample per player per second
                   (`interval_s: 1`), each in that player's own quantisation box, dequantised by
                   `world = lo + q / resolution * (hi - lo)` and projected to the plot. Measured on match 138743283
                   (12 players, 1 974 samples each, 16 383 on both axes): that transform puts a death's own
                   full-precision `death_pos` a median 82.6 units from the player's sample of the same second on a
                   21 504-unit map — 0.22 s of a 331-unit-per-second player, i.e. "the death fell between two samples".
                   Every other candidate is out by 1 076 (the demo artifacts' frame shift), 1 755 (the axes swapped) or
                   11 399 (the box ignored) units. tests/match_paths.test.js holds those numbers.
       "board"     the replay's own `board` family — one row per player per second, read out of the artifacts when the
                   record had to be rebuilt from the replay and there is no metadata document at all.
       "box"       NOT IMPLEMENTED, and named so it can be: the box's parsed layers are the record the owner wants these
                   positions to end up on ("use the metadata position while we wait for the box with the better data
                   and then it updates with that data"). The plan, when it exists: `boardSamples`-style rows from the
                   box's layers fill `p.path`/`p.hp` and call `posFrom("box")`. Nothing else changes — not a reader, not
                   a marker, not a trail. This is a plan and not a promise: until a source sets it, "box" is never
                   returned.
       "none"      no positions at all: a record with no paths and no board rows. Every caller draws nothing, and
                   nothing fakes a position.

     ONE WRITER. `posFrom` is called once per load, from the single place that decides which record built the roster's
     paths (see `positionsFromRecord`), so there is no way for two branches to disagree about the name. */
  var POS_SRC = "none";
  var POS_VALUES = { metadata: 1, board: 1, box: 1, none: 1 };
  function posFrom(src){
    var k = String(src || "none");
    POS_SRC = POS_VALUES[k] ? k : "none";
    return POS_SRC;
  }
  function posSource(){ return POS_SRC; }
  /* WHICH RECORD ANSWERS FOR POSITIONS, decided once for the whole roster: the document's paths when they are there,
     else the replay's board rows when they are, else nothing. Called from loadMatch, and the only caller of posFrom. */
  function positionsFromRecord(hasPaths, hasBoard){
    return posFrom(hasPaths ? "metadata" : hasBoard ? "board" : "none");
  }
  /* THE SEAM, NAMED ON THE WINDOW the way the reveal and its timing are, so it is a contract and not dead code: a
     box-side implementation, or a console, can ask where everyone was and which record answered, without reaching into
     this closure. Nothing on the page draws from this yet — the big map reads `p.path` directly, as it always has. */
  try { window.PS2DPositions = { at: positionsAt, source: posSource, from: posFrom }; } catch (e) { /* no window */ }

  /* Every player with a position at `t`, in plot space (0..1000, the space the big map draws in), or nobody. The same
     two readers the markers use, and the same rule about a corpse: the payload parks a dead sample at its own box
     corner, so a player whose health is 0 at that second is simply absent rather than parked on the map's edge. */
  function positionsAt(t){
    var out = [], big = focusIndex();
    for (var k = 0; k < players.length; k++){
      var p = players[k];
      if (!p || !p.path || !p.path.length) continue;
      var idx = sampleIndex(p, t), hp = p.hp && p.hp.length ? (p.hp[idx] || 0) : 100;
      if (hp <= 0) continue;
      var q = at(p, t);
      out.push({ i: p.i, team: p.team, x: q[0], y: q[1], hp: hp, big: Number(p.i) === Number(big) });
    }
    return out;
  }

  /* The keyframe a clock second falls on, for the health array (1 Hz samples, no timestamps in the payload). */
  function sampleIndex(p, t){
    var n = p.hp.length; if (!n) return 0;
    return Math.max(0, Math.min(n - 1, Math.round((t / (DURATION || n)) * (n - 1))));
  }

  /* ---------------- side panels ---------------- */
  /* ---------------- event pings: a click says where ----------------
     Positions are the record's own — death_pos and killer_pos are full precision in death_details, and an objective
     slot comes from /v1/assets/map — never an interpolated marker position, and never a guess. An event with no
     published position (an objective id the asset has no slot for) pings nothing at all; its title already says why.
     The only fallback is killer_pos missing, which uses the killer's own 1 Hz sample at that second. */
  var pingHost = document.getElementById("pings");

  function teamPingColour(team){ return team === 2 ? "var(--sapphire)" : "var(--amber)"; }
  function softMotion(){
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }
  function dropPing(el){ if (el && el.parentNode) el.parentNode.removeChild(el); }
  function sweepPings(){
    if (!pingHost) return;
    var now = Date.now(), kids = pingHost.children, i;
    for (i = kids.length - 1; i >= 0; i--){
      if (now - (Number(kids[i].getAttribute("data-born")) || 0) > 4000) dropPing(kids[i]);
    }
  }

  /* u, v are plot fractions (0..1), the same space the markers use. `linkTo` draws the 1px thread to a second
     position — the kill pair — inside this element, so it fades and is removed with it. */
  function pingAt(u, v, colour, linkTo){
    if (!pingHost || u === null || u === undefined || v === null || v === undefined) return null;
    if (!isFinite(u) || !isFinite(v)) return null;
    var soft = softMotion();
    var el = document.createElement("div");
    el.className = "ping" + (soft ? " soft" : "");
    el.style.left = (FLIP ? 100 - u * 100 : u * 100).toFixed(3) + "%";
    el.style.top = (FLIP ? 100 - v * 100 : v * 100).toFixed(3) + "%";
    el.style.color = colour;
    el.setAttribute("data-born", String(Date.now()));
    el.innerHTML = '<i></i><i></i><i></i><b></b>';
    if (linkTo && !soft){
      // the thread is sized in px because a percentage width would be a percentage of the 24px box, not the plot
      var box = document.getElementById("plot").getBoundingClientRect();
      var dx = (linkTo[0] - u) * box.width, dy = (linkTo[1] - v) * box.height;
      var lnk = document.createElement("div");
      lnk.className = "lnk";
      lnk.style.width = Math.sqrt(dx * dx + dy * dy).toFixed(1) + "px";
      lnk.style.transform = "rotate(" + (Math.atan2(dy, dx) * 180 / Math.PI + (FLIP ? 180 : 0)).toFixed(2) + "deg)";
      el.appendChild(lnk);
    }
    pingHost.appendChild(el);
    // the last thing to finish is the third ring, or the soft dot; that is what removes the element
    var last = soft ? el.querySelector("b") : el.children[2];
    if (last) last.addEventListener("animationend", function(){ dropPing(el); });
    sweepPings();
    return el;
  }

  function objPos(o){
    var p = (o && o.key && ASSET && ASSET.objective_positions) ? ASSET.objective_positions[o.key] : null;
    if (!p || p.left_relative === undefined || p.top_relative === undefined) return null;
    return [p.left_relative, p.top_relative];
  }

  function killerPing(e){
    if (e.ku !== null && e.ku !== undefined && e.kv !== null && e.kv !== undefined) return [e.ku, e.kv];
    var k = e.who;
    if (!k || !k.path || k.path.length < 2) return null;
    var q = at(k, e.t);
    return [q[0] / 1000, q[1] / 1000];
  }

  function pingEvent(e){
    if (!e) return;
    if (e.kind === "kill"){
      var k = killerPing(e);
      var v = [e.u, e.v];
      if (k) pingAt(k[0], k[1], teamPingColour(e.who ? e.who.team : 0), [v[0], v[1]]);
      pingAt(v[0], v[1], "var(--bad)");
    } else if (e.kind === "objective"){
      var q = objPos(e.obj);
      if (q) pingAt(q[0], q[1], "var(--gold)");
    }
  }

  /* The row's own title: what happened, when, and — for a kill — the damage source the icon came from, so the
     inference travels with the row and not only with the 15px glyph. */
  function rowTitle(e){
    var head = fmt(e.t) + " \u00b7 ";
    if (e.kind === "objective") return head + e.obj.label + " fell (" + teamLabel(e.obj.owner) + " lost it).";
    var out = head + whoTitle(e.who) + " killed " + whoTitle(e.whom) + killExtras(e.as, e.hs);
    if (e.ttk > 0) out += " \u00b7 " + e.ttk.toFixed(1) + "s from first hit to death";
    if (e.src) out += " \u00b7 biggest damage source in the 3-minute sample before it: " + e.src.name +
      " (" + Math.round(e.src.share * 100) + "% of the damage that killer dealt that victim). Inferred, not a killing blow.";
    /* THE TWO WAYS THE SOURCE CAN BE UNKNOWN ARE NOT THE SAME FACT. A document with a damage matrix and no row for this
       pair is one thing; a record with no damage matrix at all is another, and a replay-only match is the second — its
       death message carries no ability, so the weapon is left out rather than named. */
    else out += DMG ? " \u00b7 no damage-matrix row for this pair, so the source is unknown rather than guessed."
      : " \u00b7 this record has no damage matrix, so the weapon is left out of the row rather than guessed.";
    return out + " Click to seek.";
  }

  /* The extras only a replay's own death feed carries: `(headshot, assisted by A and B)`, or "" when the record says
     neither. A document's `death_details[]` carries no assister and no headshot flag, so every document row is
     unchanged by this — the page does not invent them where the source is silent. */
  function killExtras(names, headshot){
    var bits = [];
    if (headshot) bits.push("headshot");
    if (names && names.length) bits.push("assisted by " + names.join(" and "));
    return bits.length ? " (" + bits.join(", ") + ")" : "";
  }

  function paintEvents(){
    var host = document.getElementById("pane-events");
    var shown = EVENTS.filter(function(e){ return e.t <= clockT; }).slice(-40).reverse();
    /* The feed changes when a new event crosses the clock, when the focus or the team filter changes, or when a name
       or an item icon arrives (both call panesDirty). Nothing else in it moves, so nothing else costs a rebuild. */
    var sig = EVENTS.length + "|" + (shown.length ? shown[0].t : "-") + "|" + shown.length + "|" + sel + "|" +
      teamFilter + "|" + MATCH.id;
    if (sig === evSig) return;
    evSig = sig;
    if (!shown.length){ setHTML(host, '<div class="ev"><span class="t">&mdash;</span><span class="tx">nothing yet</span></div>'); evShown = shown; return; }
    evShown = shown;
    setHTML(host, shown.map(function(e, i){
      /* LOGO + NAME, then the kill's own icon, then logo + name: the two portraits alone said nothing about who was
         who, and the sentence under them repeated both names a third time. The whole sentence is still in the title. */
      var icon = e.kind === "kill" ? killIcon(e) : (ICONS[e.kind] || ICONS.objective);
      var left = e.who ? '<span class="pl">' + avatar(e.who) + '<b>' + esc(e.who.name) + "</b></span>" : "";
      var right = e.whom ? '<span class="pl">' + avatar(e.whom) + '<b>' + esc(e.whom.name) + "</b></span>"
        : (e.obj ? '<b class="ob">' + esc(e.obj.label) + "</b>" : "");
      // time_to_kill_s is exact in death_details, so it is shown as a muted suffix rather than folded into the text
      var ttk = (e.ttk && e.ttk > 0) ? '<span class="ttk">\u00b7 ' + e.ttk.toFixed(1) + 's</span>' : "";
      var foc = sel !== null && ((e.who && e.who.i === sel) || (e.whom && e.whom.i === sel));
      return '<div class="ev ' + (e.team === 1 ? "amber" : "sapphire") + (foc ? " foc" : (sel !== null ? " off" : "")) +
        '" data-t="' + e.t +
        '" data-i="' + i + '" title="' + esc(rowTitle(e)) + '">' +
        '<span class="t">' + fmt(e.t) + '</span>' + left + icon + right + ttk + '</div>';
    }).join(""));
    /* THE LISTENERS BELONG TO THE HOST, NOT TO THE ROWS. Four per row went down with every rebuild — 40 rows, four
       times a second, 640 registrations a second that were all thrown away again. One delegated listener answers for
       whichever row the pointer is on, and `data-i` still names the event it came from, because `evShown` is the array
       that was rendered. `mouseover`/`mouseout` rather than `mouseenter`/`mouseleave`: only the first pair bubbles. */
    if (!host.__bound){
      host.__bound = true;
      var rowOf = function(ev){ return ev && ev.target && ev.target.closest ? ev.target.closest(".ev[data-t]") : null; };
      host.addEventListener("click", function(ev){
        var row = rowOf(ev);
        if (!row) return;
        seekTo(Number(row.getAttribute("data-t")) || 0);
        var one = evShown[Number(row.getAttribute("data-i"))];
        if (one) pingEvent(one);
        row.classList.remove("ack");
        void row.offsetWidth;              // restart the wipe on a repeated click instead of ignoring it
        row.classList.add("ack");
      });
      host.addEventListener("animationend", function(ev){
        var row = rowOf(ev);
        if (row) row.classList.remove("ack");
      });
      // the other half of the tie: hovering a feed row lights the mark for the same moment on the band
      host.addEventListener("mouseover", function(ev){
        var row = rowOf(ev);
        // `mouseover` fires on every child the pointer crosses, and `mouseenter` fired once per row: the row is the
        // thing that changed or nothing did
        if (!row || row === host.__hotRow) return;
        host.__hotRow = row;
        hotAt(Number(row.getAttribute("data-t")) || 0);
      });
      host.addEventListener("mouseout", function(ev){
        var row = rowOf(ev);
        if (!row) return;
        if (ev.relatedTarget && row.contains(ev.relatedTarget)) return;   // still in this row
        if (host.__hotRow === row) host.__hotRow = null;
        clearHot();
      });
    }
  }

  function paintStats(){
    var host = document.getElementById("pane-stats");
    host.innerHTML = players.map(function(p){
      var off = teamFilter && p.team !== teamFilter;
      return '<div class="pl' + (p.team === 2 ? " t2" : "") + (off ? " off" : "") +
        (sel !== null && p.i === sel ? " foc" : (sel !== null ? " dim" : "")) + '" data-i="' + p.i +
        '" title="' + esc(whoTitle(p)) + '">' +
        '<span class="sw"></span><span class="nm">' + p.name + '</span><span class="kd">' + p.k + '/' + p.d + '</span></div>';
    }).join("");
    Array.prototype.forEach.call(host.querySelectorAll(".pl"), function(row){
      row.addEventListener("click", function(){ var i = Number(row.dataset.i); sel = (sel === i) ? null : i; paintAll(); });
    });
  }

  function paintNet(){
    var host = document.getElementById("pane-net");
    var rows = players.map(function(p){ return { p: p, w: worthAt(p, clockT) }; });
    /* WHAT THIS PANE SHOWS IS A ROUNDED NUMBER AND A PERCENTAGE. Both were rebuilt four times a second from figures
       that move every few seconds at best (the record's economy samples are ~3 minutes apart and interpolated), so the
       key is the pair actually printed: each player's thousands() and its share of the leader. */
    var maxNw = 1;
    rows.forEach(function(r){ if (r.w > maxNw) maxNw = r.w; });
    if (!(maxNw > 0)) maxNw = 1;
    var sig = MATCH.id + "|" + sel + "|" + teamFilter + "|" + rows.map(function(r){
      return (r.w === null || r.w === undefined) ? "-" : thousands(r.w) + ":" + Math.round(r.w / maxNw * 100);
    }).join(",");
    if (sig === nwSig) return;
    nwSig = sig;
    var known = rows.filter(function(r){ return r.w !== null && r.w !== undefined; });
    var missing = rows.filter(function(r){ return r.w === null || r.w === undefined; });
    known.sort(function(a, b){ return b.w - a.w; });
    var max = known.length ? known[0].w : 1;
    if (!(max > 0)) max = 1;
    var out = known.map(function(r){
      var off = teamFilter && r.p.team !== teamFilter;
      return '<div class="nw' + (r.p.team === 2 ? " t2" : "") + '" style="opacity:' + (off ? .3 : 1) + '">' +
        '<span class="nm">' + r.p.name + '</span><span class="bar"><i style="width:' +
        Math.max(1, Math.round(r.w / max * 100)) + '%"></i></span>' +
        '<span class="v">' + thousands(r.w) + '</span></div>';
    }).join("");
    out += missing.map(function(r){
      return '<div class="nw' + (r.p.team === 2 ? " t2" : "") + '" style="opacity:.45">' +
        '<span class="nm">' + r.p.name + '</span><span class="bar"><i style="width:0%"></i></span>' +
        '<span class="v">&mdash;</span></div>';
    }).join("");
    if (missing.length){
      out += '<div class="psub">' + missing.length + (missing.length === 1 ? " player has" : " players have") +
        ' no <code>stats</code> rows in this match, so ' + (missing.length === 1 ? "it is" : "they are") +
        ' an em dash and out of every total rather than a guess.</div>';
    }
    out += '<div class="psub">Souls are <code>stats[].net_worth</code>, the only per-time economy the metadata carries: ~3-minute samples, interpolated between and held at the last one. Nothing here is extrapolated.</div>';
    setHTML(host, out);
  }

  /* ---------------- panes fed by the assets, and panes that have no source yet ----------------
     Deadlock has THREE lanes: /v1/assets/map publishes exactly three lane slots per side
     (tier1_1, tier1_3, tier1_4 and the same for tier2), and a current match's `assigned_lane` takes exactly
     three values. They are named here by their own published position — LEFT / MID / RIGHT from the
     team-0 tier-1 coordinates — because the two tables number lanes differently (1,3,4 for objectives,
     1,4,6 for players) and no published table maps one to the other. No lane is invented, and none is named
     by an internal id. */
  var LANES = [];

  function buildLanes(positions){
    var rows = [];
    Object.keys(positions || {}).forEach(function(name){
      if (!/^team0_tier1_/.test(name)) return;
      var at2 = positions[name];
      if (at2 && at2.left_relative !== undefined) rows.push({ id: name.replace("team0_tier1_", ""), u: at2.left_relative });
    });
    rows.sort(function(a, b){ return a.u - b.u; });
    // The three lanes are named streets, and their order left-to-right is York / Broadway / Greenwich — which
    // is also how a player's `assigned_lane` reads (1 left, 4 centre, 6 right). The objective slots number
    // their lanes 1/3/4 and the players number theirs 1/4/6, so the geometry is what orders them here.
    var order = ["YORK", "BROADWAY", "GREENWICH"];
    LANES = rows.map(function(r, i){ return { id: r.id, name: order[i] || ("LANE " + (i + 1)) }; });
    return LANES;
  }

  function objDamageTitle(o){
    return "player " + thousands(o.playerDamage) + " / creep " + thousands(o.creepDamage) +
      " / spirit " + thousands(o.spiritDamage) + " damage \u00b7 first damage " + fmt(o.firstDamage);
  }

  function paintObjectives(){
    var host = document.getElementById("pane-objectives");
    var slots = (ASSET && ASSET.objective_positions) || {};
    /* THE LIST ONLY CHANGES WHEN A STRUCTURE FALLS. Everything else in it is the asset's own slots, so the key is how
       many of them are down at this clock, the off-map rows, and the identity of the map asset itself. */
    var down = 0;
    Object.keys(OBJ_BY_KEY).forEach(function(k){ var o = OBJ_BY_KEY[k]; if (o && o.t <= clockT) down++; });
    var offDown = 0;
    OBJ_OFFMAP.forEach(function(o){ if (o.t && o.t <= clockT) offDown++; });
    var sig = MATCH.id + "|" + Object.keys(slots).length + "|" + down + "|" + OBJ_OFFMAP.length + "|" + offDown +
      "|" + sel + "|" + teamFilter;
    if (sig === obSig) return;
    obSig = sig;
    var names = Object.keys(slots).sort();
    var out = '<div class="phead"><span>Objectives</span><span class="v">' + names.length + ' slots</span></div>';
    if (!names.length) out += '<div class="prow"><span class="nm">the map asset did not load</span></div>';
    names.forEach(function(name){
      var team = name.indexOf("team0_") === 0 ? 1 : name.indexOf("team1_") === 0 ? 2 : 0;
      // the pane lists the asset's own slots, so it says core and titan; the EVENT says Patron, which is what the
      // game calls that structure and what the brief's wording uses
      var tier = name.indexOf("_core") > 0 ? "core" : name.indexOf("_titan") > 0 ? "titan"
        : name.indexOf("_tier1_") > 0 ? "guardian" : "walker";
      var laneId = name.split("_").pop(), lane = "";
      if (tier === "guardian" || tier === "walker"){
        var ln = laneName(laneId);
        if (ln) lane = " &middot; " + tc(ln);
      }
      var o = OBJ_BY_KEY[name];
      var down = !!(o && o.t <= clockT);
      var title = tier + " \u00b7 " + (team ? teamLabel(team) : "neutral") + " \u00b7 " + name + " \u00b7 " +
        (o ? objDamageTitle(o) + " \u00b7 " + (o.t ? "fell " + fmt(o.t) : "standing") : "standing \u2014 nothing destroyed it");
      out += '<div class="obj' + (team === 1 ? " t1" : team === 2 ? " t2" : " tn") + (down ? " down" : "") +
        '" title="' + esc(title) + '">' +
        '<span class="d"></span>' +
        '<span class="nm">' + tier + (team ? " &middot; " + teamLabel(team) : "") + lane + '</span>' +
        '<span class="t">' + (down ? "fell " + fmt(o.t) : "standing") + '</span></div>';
    });
    if (OBJ_OFFMAP.length){
      out += '<div class="phead"><span>No map position</span><span class="v">' + OBJ_OFFMAP.length + '</span></div>';
      OBJ_OFFMAP.forEach(function(o){
        var down = !!o.t && o.t <= clockT;
        /* A DERIVED FALL IS A DIFFERENT FACT FROM A RECORDED ONE and says so in its own words: the second is one bucket
           either side of the truth (the family is a 10 s aggregate) and it names a class, not a lane, because the row it
           comes from is a mean over an unknown visible subset. */
        var title = o.derived
          ? o.kind + (o.owner ? " \u00b7 " + teamLabel(o.owner) : "") + " \u00b7 derived from the demo's objectives family: "
            + "every structure of this class stopped appearing after " + fmt(o.t - o.window) + ", so the last of them fell at "
            + fmt(o.t) + " \u00b1 " + o.window + " s. The family carries no entity id and no health, so which lane it was, "
            + "and what destroyed it, are not in the record"
          : o.kind + " \u00b7 " + teamLabel(o.owner) + " \u00b7 " + objDamageTitle(o) +
            " \u00b7 /v1/assets/map publishes no position for team_objective_id " + o.id + ", so this one has no marker";
        out += '<div class="obj ' + (o.owner === 1 ? "t1" : o.owner === 2 ? "t2" : "tn") + (down ? " down" : "") +
          '" title="' + esc(title) + '">' +
          '<span class="d"></span><span class="nm">' + o.kind.toLowerCase() +
          (o.owner ? " &middot; " + teamLabel(o.owner) : "") + (o.derived ? " &middot; derived" : "") + '</span>' +
          '<span class="t">' + (o.t ? (o.derived ? "\u00b1" : "") + "fell " + fmt(o.t) : "standing") + '</span></div>';
      });
    }
    out += '<div class="psub">Positions are the map asset\u2019s own, the same JSON that publishes radius 10752. Which slot fell, and when, is <code>match_info.objectives[]</code>: <code>team_objective_id</code> is Valve\u2019s ECitadelTeamObjective kind, filtered by <code>team</code>, the owner that lost it. The only number those two tables share is the lane, so Lane&lt;n&gt; joins <code>team&lt;T&gt;_tier1_&lt;n&gt;</code> and <code>_tier2_&lt;n&gt;</code>. Ids 2 and 6 are the lane-2 slots this three-lane map does not publish, and ids 10\u201315 (titan shield generators, barrack bosses) have no published position at all \u2014 they are listed above with their enum kind and no marker, rather than guessed onto the map. A row\u2019s title carries its player / creep / spirit damage split.</div>';
    setHTML(host, out);
  }

  /* Per side, the observation in the bucket the clock is in and the largest one anywhere in the match. Summing the
     buckets would count the same troopers ninety times over, which is the one thing this pane has always refused to
     do. ---------- */
  function demoBucketStat(family, team, seconds){
    var rows = (DEMO.rows && DEMO.rows[family]) || [], nowB = bucketNow(seconds), now = null, peak = 0, seen = 0;
    rows.forEach(function(r){
      if (team !== null && r.team !== team) return;
      seen++;
      if (typeof r.n === "number" && r.n > peak) peak = r.n;
      if (r.b === nowB && typeof r.n === "number") now = r.n;
    });
    return { now: now, peak: peak, seen: seen };
  }
  /* Per lane, per side, for one bucket, straight from the cells: the same assignment the map uses, so the pane and the
     dots cannot disagree. */
  function laneBucketCounts(seconds){
    var rows = (DEMO.rows && DEMO.rows.creepCells) || [], lanes = laneSegments(), nowB = bucketNow(seconds), out = {};
    lanes.forEach(function(l){ out[l.id] = { name: l.name, a: 0, b: 0 }; });
    rows.forEach(function(r){
      if (r.b !== nowB || !(r.n > 0)) return;
      var px = isFinite(r.cx) ? r.cx * DEMO_CELL_COARSE : r.x;
      var py = isFinite(r.cy) ? r.cy * DEMO_CELL_COARSE : r.y;
      if (!isFinite(px) || !isFinite(py)) return;
      var lane = nearestLane(lanes, uOf(px), vOf(py));
      if (!lane || !out[lane.id]) return;
      if (r.team === 1) out[lane.id].b += r.n; else out[lane.id].a += r.n;
    });
    return out;
  }

  /* Per camp: the latest observation at or before the clock, and the largest one anywhere in the match. Sorted by the
     current one, so the pane's five rows are the five that matter at this second. A dm2 artifact has one camp id (0) and
     this returns exactly the single aggregate it used to show. */
  function demoCampPeaks(seconds){
    var rows = (DEMO.rows && DEMO.rows.neutrals) || [], nowB = bucketNow(seconds), by = {}, out = [];
    rows.forEach(function(r){
      var k = String(r.camp);
      var c = by[k] || (by[k] = { camp: k, now: null, at: -1, peak: 0 });
      if (r.n > c.peak) c.peak = r.n;
      if (r.b <= nowB && r.b > c.at){ c.at = r.b; c.now = r.n; }
    });
    for (var key in by) if (Object.prototype.hasOwnProperty.call(by, key)) {
      if (by[key].at >= 0) out.push(by[key]);
    }
    out.sort(function(a, b){ return (b.now || 0) - (a.now || 0); });
    return out;
  }

  function demoStatRow(label, team, stat, cls){
    var swatch = team === 2 ? " t2" : "";
    return '<div class="pl' + swatch + (cls ? " " + cls : "") + '" style="cursor:default">' +
      '<span class="sw"></span><span class="nm">' + label + '</span>' +
      '<span class="kd">now ' + (stat.now === null ? "\u2014" : thousands(stat.now)) +
      ' \u00b7 peak ' + (stat.peak ? thousands(stat.peak) : "\u2014") + '</span></div>';
  }
  function paintCreepsDemo(host){
    var cells = (DEMO.rows && DEMO.rows.creepCells) || [];
    var haveCells = false;
    for (var ci = 0; ci < cells.length; ci++) if (isFinite(cells[ci].cx) && isFinite(cells[ci].cy)) { haveCells = true; break; }
    var out;
    if (haveCells){
      // the cells give a front per lane, so the pane stops pretending the two sides are uniform
      var lanes = laneSegments(), counts = laneBucketCounts(30), nowB = bucketNow(30), total = { a: 0, b: 0 };
      out = '<div class="phead"><span>Troopers by lane</span><span class="v">' + fmt(nowB * 30) + '</span></div>';
      if (!lanes.length){
        out += '<div class="prow"><span class="nm">lane geometry did not load</span></div>';
      }
      lanes.forEach(function(l){
        var c = counts[l.id] || { a: 0, b: 0 };
        total.a += c.a; total.b += c.b;
        out += '<div class="prow"><span class="nm">' + tc(l.name) + '</span><span class="v">' +
          '<span style="color:var(--t1)">' + thousands(c.a) + '</span> / ' +
          '<span style="color:var(--t2)">' + thousands(c.b) + '</span></span></div>';
      });
      var all = demoBucketStat("creeps", null, 30);
      out += '<div class="prow"><span class="nm">All lanes, both sides</span><span class="v">' +
        thousands(total.a + total.b) + ' &middot; peak ' + (all.peak ? thousands(all.peak) : "\u2014") + '</span></div>';
    } else {
      out = '<div class="phead"><span>Troopers</span><span class="v">per 30 s bucket</span></div>';
      [1, 2].forEach(function(team){
        out += demoStatRow(teamLabel(team), team, demoBucketStat("creeps", team === 1 ? 0 : 1, 30));
      });
    }
    out += '<div class="phead"><span>Lane bosses</span><span class="v">per 30 s bucket</span></div>';
    [1, 2].forEach(function(team){
      out += demoStatRow(teamLabel(team), team, demoBucketStat("creepsBoss", team === 1 ? 0 : 1, 30));
    });
    // A dm3 artifact has one camp id per derived position square — sixty of them here — so the pane shows the busiest
    // handful and a total rather than sixty rows nobody can scan.
    var camps = demoCampPeaks(60), neut = demoBucketStat("neutrals", null, 60);
    out += '<div class="phead"><span>Neutral camps</span><span class="v">' +
      (camps.length > 1 ? camps.length + ' camps, per 60 s' : 'per 60 s bucket') + '</span></div>';
    camps.slice(0, 5).forEach(function(c){
      out += '<div class="pl" style="cursor:default"><span class="sw" style="background:var(--ink27)"></span>' +
        '<span class="nm">' + (camps.length > 1 ? 'camp ' + c.camp : 'all camps') + '</span>' +
        '<span class="kd">now ' + (c.now === null ? "\u2014" : thousands(c.now)) +
        ' \u00b7 peak ' + (c.peak ? thousands(c.peak) : "\u2014") + '</span></div>';
    });
    if (camps.length > 5){
      out += '<div class="prow"><span class="nm">' + (camps.length - 5) + ' quieter camps</span><span class="v">' +
        '&hellip;</span></div>';
    }
    out += '<div class="prow"><span class="nm">All camps, both sides</span><span class="v">now ' +
      (neut.now === null ? "\u2014" : thousands(neut.now)) + ' &middot; peak ' +
      (neut.peak ? thousands(neut.peak) : "\u2014") + '</span></div>';
    var neutralRows = (DEMO.rows && DEMO.rows.neutrals) || [];
    var camps = {}, campIds = 0;
    neutralRows.forEach(function(r){ if (!(String(r.camp) in camps)){ camps[String(r.camp)] = 1; campIds++; } });
    out += '<div class="psub">Observations per bucket, not a body count: the artifact carries counts and centroids, ' +
      'so summing the buckets would count the same troopers ninety times. ' +
      (haveCells ? 'A lane is assigned per 2048-unit cell by the nearest lane segment of the map asset, weighted by ' +
        'that cell\u2019s count, and the map draws one front per side per lane. '
        : 'This artifact has one centroid per side rather than per cell, so no lane is claimed here. ') +
      (campIds > 1 ? campIds + ' camps appear in this file, each a derived position id, and the map draws one point each.'
        : '<code>camp</code> is 0 on every row of this file, so the one neutral point is the aggregate of all camps, ' +
          'not any single camp.') + '</div>';
    setHTML(host, out);
  }

  function paintCreeps(){
    var host = document.getElementById("pane-creeps");
    /* Two shapes, one key: the demo's own density (which moves on its 30 s samples) or the fixed lane template that
       says there is no source. Neither changes between two frames of the same bucket. */
    var sig = MATCH.id + "|" + (DEMO.ok && DEMO.rows && DEMO.rows.creeps ? "demo:" + bucketNow(30) : "none") +
      "|" + LANES.length + "|" + teamFilter;
    if (sig === crSig) return;
    crSig = sig;
    if (DEMO.ok && DEMO.rows && DEMO.rows.creeps && DEMO.rows.creeps.length){ paintCreepsDemo(host); return; }
    var out = '<div class="phead"><span>Troopers</span><span class="v">' + (LANES.length || 3) + ' lanes</span></div>';
    if (LANES.length){
      LANES.forEach(function(l){
        out += '<div class="lane"><span class="ln">' + l.name + '</span>' +
          '<span class="two"><i class="a" style="width:0%"></i><i class="b" style="width:0%"></i></span>' +
          '<span class="n">&mdash;</span></div>';
      });
    } else {
      out += '<div class="prow"><span class="nm">lane positions did not load</span></div>';
    }
    out += '<div class="prow"><span class="nm">Total on the map</span><span class="v">&mdash;</span></div>';
    out += '<div class="psub">No trooper source is wired in this build. Troopers, camps and damage live behind the demo route, not in metadata — and the counts that route returns are observations per bucket, not bodies, so they are drawn as density when they arrive and never as a body count.</div>';
    setHTML(host, out);
  }

  /* ---------------- the Dmg pane: the damage family's own three kinds ----------------
     The pane exists for the one split a metadata document cannot give: bullet, spirit and melee. `heroDamage` carries it
     per 5 s bucket, per player, per source ability — so this pane is built from the RECORD (players[].damageKinds,
     which boardDocumentFrom filled), not from DEMO.rows, and a match whose record is a document has none of it: that
     record carries a damage MATRIX (who dealt what to whom, by source) and no damage-type rows at all, which is a
     different table and not the same one missing. The pane says which of the two it has instead of going blank.

     WHOLE MATCH, NOT THE CLOCK, and that is deliberate: the family's buckets are 5 s apart and a damage-by-type table
     that re-sorted itself every two seconds would be unreadable. The card's own damage figures do follow the clock (they
     ride on the board's samples), so the two agree at the end and the pane says which one it is. */
  function paintDamage(){
    var host = document.getElementById("pane-damage");
    if (!host) return;
    /* WHOLE MATCH, NOT THE CLOCK — the pane says so two paragraphs up — so it is built once per match and once per
       change of focus or filter, instead of being rebuilt inside every frame of a playing clock. */
    var sig = MATCH.id + "|" + players.length + "|" + (DEMO.id || "-") + "|" + sel + "|" + teamFilter;
    if (sig === dmSig) return;
    dmSig = sig;
    var kinds = {}, sources = {}, have = false;
    players.forEach(function(p){
      if (!p.damageKinds) return;
      have = true;
      p.damageKinds.forEach(function(k){
        var t = kinds[k.kind] || (kinds[k.kind] = { kind: k.kind, dealt: 0, taken: 0, n: 0 });
        t.dealt += Number(k.dealt) || 0; t.taken += Number(k.taken) || 0; t.n += Number(k.n) || 0;
      });
      (p.damageSources || []).forEach(function(s){
        var src = Number(s.src);
        var t = sources[src] || (sources[src] = { src: src, dealt: 0, taken: 0, n: 0 });
        t.dealt += Number(s.dealt) || 0; t.taken += Number(s.taken) || 0; t.n += Number(s.n) || 0;
      });
    });
    if (!have){
      var hasMatrix = !!(DMG && DMG.pairs);
      var fromReplay = !!(MI && MI.from_board);
      /* THREE WAYS TO HAVE NO SPLIT, and they are not the same absence: a document has a damage matrix and no type
         column at all; a replay whose artifact set predates this family is a real gap in the set, not in the record
         (12.parquet is what carries it); and with neither there is simply no source. */
      var why = hasMatrix
        ? "a document, and it carries a damage matrix instead: who hit whom, by source ability, with no type column. " +
          "Open the same match from its replay and this pane fills in."
        : fromReplay
          ? "the replay, but its artifact set has no <code>heroDamage</code> rows (12.parquet), so the split is absent " +
            "rather than zero — re-export the match and the pane fills in."
          : "neither a document nor a replay, so there is nothing here to read.";
      host.innerHTML = '<div class="phead"><span>Damage by type</span><span class="v">no source</span></div>' +
        '<div class="psub">Bullet, spirit and melee are not in a metadata document: they come from the replay\u2019s ' +
        '<code>heroDamage</code> family — one row per 5 s bucket, per player, per source ability, per damage kind. This ' +
        'record is ' + why + '</div>';
      return;
    }
    var order = Object.keys(kinds).map(function(k){ return kinds[k]; }).sort(function(a, b){
      return dmgKindRank(a.kind) - dmgKindRank(b.kind);
    });
    var dealt = 0, taken = 0, namedTaken = 0;
    order.forEach(function(k){ dealt += k.dealt; taken += k.taken; });
    Object.keys(sources).forEach(function(k){ if (sources[k].src > 0) namedTaken += sources[k].taken; });
    var out = '<div class="phead"><span>Damage by type</span><span class="v">dealt &middot; taken</span></div>';
    order.forEach(function(k){
      // a label, not `tc(word)`: tc lowercases the rest of a word (it is for "MID" -> "Mid"), so it would leave
      // "bullet" as "bullet". The three named kinds are words; the rest say which enum value they are.
      var word = dmgKindWord(k.kind);
      var label = word.charAt(0).toUpperCase() + word.slice(1) + (DMG_KIND[k.kind] ? "" : " (kind " + esc(k.kind) + ")");
      out += '<div class="prow"><span class="nm">' + label + '</span><span class="v">' +
        thousands(k.dealt) + ' &middot; ' + thousands(k.taken) + '</span></div>';
    });
    out += '<div class="prow"><span class="nm">Every kind</span><span class="v">' + thousands(dealt) + ' &middot; ' +
      thousands(taken) + '</span></div>';
    /* THE SOURCES, BY NAME WHERE THE TABLE HAS ONE. `src` is an ability or weapon id, and all 78 of this match's ids
       resolve through /v1/assets/items; a name the table does not have is printed as the bare id rather than invented.
       The `src > 0` filter and the trailing unnamed row below stay as the shape a family with an unnameable bucket
       needs: none exists on this match, and an entry labelled "unknown source" beats a number that quietly vanished. */
    var named = Object.keys(sources).map(function(k){ return sources[k]; }).filter(function(s){ return s.src > 0; })
      .sort(function(a, b){ return b.dealt - a.dealt; });
    var top = named.slice(0, 8);
    /* THE UNNAMEABLE BUCKET IS ALWAYS LAST AND NEVER CUT: it is the row that says what the card's taken leaves out, so a
       "top eight" that dropped it would be exactly the quiet remainder this pane exists to avoid. */
    if (sources[0]) top = top.concat([sources[0]]);
    out += '<div class="phead"><span>Top sources</span><span class="v">whole match</span></div>';
    top.forEach(function(s){
      var known = s.src > 0 ? ITEM_BY_ID[s.src] : null;
      var label = s.src > 0 ? (known ? known.name : String(s.src)) : "unknown source";
      out += '<div class="prow"><span class="nm">' + esc(label) + '</span><span class="v">' +
        thousands(s.dealt) + ' &middot; ' + thousands(s.taken) + '</span></div>';
    });
    out += '<div class="psub">The replay\u2019s <code>heroDamage</code> family: 5 s buckets, one row per player, ' +
      'per source ability, per damage kind, summed over the whole match \u2014 so this table does not follow the clock. ' +
      'Kind 1 is bullet and 2 spirit and 3 melee because the shipped item table says so: every weapon entry that appears ' +
      'is kind 1, the abilities are kind 2, and the one called Melee is kind 3. Both figures are hero to hero, which is ' +
      'the scope a metadata document\u2019s <code>player_damage</code> and <code>player_damage_taken</code> have: what one ' +
      'hero did to another and what one hero took from another' +
      (namedTaken === taken
        ? '.'
        : ' \u2014 here the rows that name a source are ' + thousands(namedTaken) + ' of ' + thousands(taken) + '.') +
      '</div>';
    setHTML(host, out);
  }

  function paintKills(){
    var host = document.getElementById("pane-kills");
    /* The bars are whole-match buckets and cannot move; the list is "kills up to the clock", which changes when a kill
       passes it. One game second is the finest thing it can show, and one is enough. */
    var sig = MATCH.id + "|" + DURATION + "|" + COLUMNS + "|" + EVENTS.length + "|" + bucketNow(1) + "|" + sel;
    if (sig === klSig) return;
    klSig = sig;
    var buckets = 9, out = "";
    var per = (COLUMNS - 1) / (buckets - 1);
    var max = 1;
    var vals = [];
    for (var b = 0; b < buckets; b++){
      var c = Math.min(COLUMNS - 1, Math.round(b * per));
      var v1 = SERIES.k1[c], v2 = SERIES.k2[c];
      if (v1 > max) max = v1;
      if (v2 > max) max = v2;
      vals.push([c, v1, v2]);
    }
    out += '<div class="phead"><span>Kills per team</span><span class="v">5 min buckets</span></div>';
    out += '<div class="kb">' + vals.map(function(v){
      return '<span class="col">' +
        '<i style="height:' + (v[2] / max * 46) + 'px" class="t2"></i>' +
        '<i style="height:' + (v[1] / max * 46) + 'px"></i></span>';
    }).join("") + '</div>';
    out += '<div class="kb cap"><span>' + fmt(vals[0][0] ? COL_T[vals[0][0]] : 0) + '</span><span>' + fmt(DURATION) + '</span></div>';
    out += '<div class="phead"><span>Recent kills</span><span class="v">HeroKilledEvent</span></div>';
    var kills = EVENTS.filter(function(e){ return e.kind === "kill" && e.t <= clockT; }).slice(-5).reverse();
    if (!kills.length) out += '<div class="prow"><span class="nm">nothing yet</span></div>';
    kills.forEach(function(e){
      out += '<div class="prow"><span class="av pair">' + avatar(e.who) + avatar(e.whom) + '</span>' +
        '<span class="nm">' + e.who.name + ' &rarr; ' + e.whom.name + '</span>' +
        '<span class="v">' + fmt(e.t) + '</span></div>';
    });
    out += '<div class="psub">The <code>kills</code> family groups <code>HeroKilledEvent</code> by <code>victim_team_number</code> every 15 s; it carries no coordinates, so it feeds this panel and not the map.</div>';
    setHTML(host, out);
  }


  /* ---------------- the bottom band: mirrored souls, one column at a time ----------------
     One band replaces the three readout rows. The centre line is even; team 1 (amber) fills upward and team 2
     (sapphire) fills downward, so the shaded side IS the team in front and the 2px curve is the soul lead itself.
     Every column is a team worth sum computed with worthAt — the same helper the Net pane reads — so there is no
     second, quieter source of numbers down here.

     The marks on the centre line are the record's own times: one triangle per kill (up for team 1, down for team
     2), a gold diamond for each objective that fell, drawn toward the side of the team that LOST it, and a hollow
     gold circle for the mid boss, which belongs to neither team. */
  var LEAD_MAX = 1, LEAD_P90 = 0;
  /* THE SCALE FITS THE DATA, NOT A SYMMETRIC GUESS.
     It used to be one symmetric range, +/- the 90th percentile of |lead|, so a match that one team led from minute
     two spent the whole lower half of the plot on a range that never happened — the curve was squeezed into 46 of
     92 px and the empty half read as a bug. Each side is now scaled on ITS OWN 90th percentile, the zero line sits
     where the two ranges meet, and a side that never led gets no height at all: the other side gets the plot.
     Both numbers are printed on the plot (LEAD_UP / LEAD_DN), because two scales on one picture must say so. */
  var BAND = { up: 0, dn: 0, zeroY: 0.5, mode: "team" };
  // the series the current build of the band is drawn from: {mode, vals, p, q, up, dn, lab}. Kept because the
  // marks and the title are built after the curve and must read the same numbers the curve was drawn from.
  var BANDSER = null;
  function bandZeroFrac(){
    /* ALWAYS THE MIDDLE. Each patron owns one half of the band - amber above, sapphire below - and that symmetry is
       how the plot is read at a glance, so the line does not move when one side happens to never lead. A side with
       nothing in it stays a full-size half with its own scale starting at zero; the axis label prints both scales. */
    return 0.5;
  }
  /* 0..100 of the box height, with the box's own zero line: a square root keeps the sign and the ordering and only
     compresses the top, which is what makes a 200-soul lead visible next to a 30 000-soul one. */
  function bandY(v){
    var frac = BAND.zeroY;
    if (v >= 0){
      var f = BAND.up > 0 ? Math.min(1, v / BAND.up) : 0;
      return (frac - Math.sqrt(f) * frac * 0.94) * 100;
    }
    var g = BAND.dn > 0 ? Math.min(1, -v / BAND.dn) : 0;
    return (frac + Math.sqrt(g) * (1 - frac) * 0.94) * 100;
  }

  /* The chart is drawn in the box's own PIXELS. It used to be a 1000x100 space stretched to fit, which scaled every
     mark on it by different factors — a kill's 3.4-unit triangle came out 1.2x across and 0.9x down at a 1600px
     window, so the band read as a wobbly diagram instead of a drawn one. buildBandFrame() rewrites the viewBox to
     the measured box on every build, so one unit is one pixel at any size and every mark keeps its proportions. */
  function graphPx(){
    var g = document.getElementById("graph");
    var w = g ? g.clientWidth : 1000, h = g ? g.clientHeight : 92;
    return { w: Math.max(40, Math.round(w)), h: Math.max(20, Math.round(h)) };
  }
  function buildBandFrame(){
    var box = graphPx(), svg = document.querySelector("#graph svg");
    BAND.zeroY = bandZeroFrac();
    var mid = BAND.zeroY * box.h;
    if (svg) svg.setAttribute("viewBox", "0 0 " + box.w + " " + box.h);
    var line = document.getElementById("bandMid");
    if (line){
      line.setAttribute("x1", "0"); line.setAttribute("y1", mid.toFixed(1));
      line.setAttribute("x2", box.w); line.setAttribute("y2", mid.toFixed(1));
    }
    var cu = document.querySelector("#clipUp rect"), cd = document.querySelector("#clipDn rect");
    if (cu){
      cu.setAttribute("x", "0"); cu.setAttribute("y", "0");
      cu.setAttribute("width", box.w); cu.setAttribute("height", Math.max(0, mid).toFixed(1));
    }
    if (cd){
      cd.setAttribute("x", "0"); cd.setAttribute("y", mid.toFixed(1));
      cd.setAttribute("width", box.w); cd.setAttribute("height", Math.max(0, box.h - mid).toFixed(1));
    }
    return box;
  }

  /* The scale is the 90th percentile of |lead|, not the maximum. One late rout otherwise owns it: on match 153386736
     the maximum is 34 288, so an early 300-soul lead would map to sqrt(0.01)*42 = 4px and the whole first half of the
     match would read as a flat line. At the 90th percentile the middle of the match fills the band, and only the two
     biggest swings clamp to the edge. A match with no lead at all falls back to 1, and the title says so. */
  function leadPercentile(){
    if (!SERIES.lead.length) return 0;
    var vals = SERIES.lead.map(function(v){ return Math.abs(v); }).sort(function(a, b){ return a - b; });
    return vals[Math.ceil(vals.length * 0.9) - 1] || 0;
  }
  /* ONE SIGNED NUMBER PER COLUMN, AND THREE WAYS TO PICK IT.
     The band is a transport before it is a chart, so it has three doors and they all land on the same drawing code:
     the team's soul lead (default), the focused player's net worth against the player in the same slot on the other
     team (a click on a marker, a card, a row), and in VS the gap between the two picked players. Because one function
     draws all three, the curve, the axis label, the marks and the chip cannot disagree about what the plot is. */
  function oppositeOf(p){
    if (!p) return null;
    var list = players.filter(function(q){ return q.team !== p.team; });
    for (var i = 0; i < list.length; i++) if (list[i].slot === p.slot) return list[i];
    return list[0] || null;
  }
  /* WHOSE COLOUR IS ON TOP. On the team plot, amber above and sapphire below are the two patrons and the reading is
     fixed. On the player and VS plots the plot is a duel between two PEOPLE, so the colour has to follow the people:
     above the line is "the one on the left of the label is ahead", painted in HIS team's colour, and below is the
     other one ahead in his. Without this a winning Archmother was drawn in the Hidden King's amber.
     `teamHex` is the same two colours the map and the blocks use; SVG attributes need a literal, not a var(). */
  var TEAM_HEX = { 1: "#E8920C", 2: "#4D7FE0" };
  function teamHex(team){ return TEAM_HEX[Number(team) === 2 ? 2 : 1]; }
  function bandMode(){
    if (VIEW === "vs" && VS.a !== null && VS.b !== null && players[VS.a] && players[VS.b]) return "vs";
    if (sel !== null && players[sel]) return "player";
    /* On the Player tab the subject is already chosen - you, or whoever #p= / a click put there - so the plot is his
       duel rather than the team lead he did not ask to see. */
    if (VIEW === "player" && players.length) return "player";
    return "team";
  }
  function worthSeries(p){
    return COL_T.map(function(t){ return p ? worthAt(p, t) : 0; });
  }
  /* A column with no stats[] row at or before it is not a zero: it is a hole. It is filled from the last column that
     had a number (or 0 before the first one), which is the same rule worthAt applies inside a sample pair. */
  function fillGaps(vals){
    var last = 0, seen = false;
    return vals.map(function(v){
      if (v === null || v === undefined || !isFinite(v)) return seen ? last : 0;
      last = v; seen = true; return v;
    });
  }
  function bandSeries(){
    var mode = bandMode(), vals, meta = { mode: mode };
    if (mode === "player"){
      var p = (sel !== null ? players[sel] : null) || defaultPlayer();
      var q = oppositeOf(p), a = worthSeries(p), b = q ? worthSeries(q) : null;
      vals = COL_T.map(function(t, i){
        if (a[i] === null) return null;
        return (b && b[i] !== null) ? a[i] - b[i] : a[i];
      });
      meta.p = p; meta.q = q;
      meta.upHex = teamHex(p.team); meta.dnHex = teamHex(q ? q.team : (p.team === 1 ? 2 : 1));
      meta.up = q ? p.name + " ahead of " + q.name : p.name + " net worth";
      meta.dn = q ? q.name + " ahead of " + p.name : "no opposite player in this record";
      meta.lab = (q ? p.name + " \u2212 " + q.name : p.name) + " \u00b7 souls";
    } else if (mode === "vs"){
      var pa = players[VS.a], pb = players[VS.b], va = worthSeries(pa), vb = worthSeries(pb);
      vals = COL_T.map(function(t, i){
        if (va[i] === null || vb[i] === null) return null;
        return va[i] - vb[i];
      });
      meta.p = pa; meta.q = pb;
      meta.upHex = teamHex(pa.team); meta.dnHex = teamHex(pb.team);
      meta.up = pa.name + " ahead"; meta.dn = pb.name + " ahead";
      meta.lab = pa.name + " \u2212 " + pb.name + " \u00b7 souls";
    } else {
      vals = SERIES.lead.slice();
      meta.upHex = teamHex(1); meta.dnHex = teamHex(2);
      meta.up = teamLabel(1) + " ahead"; meta.dn = teamLabel(2) + " ahead";
      meta.lab = "soul lead";
    }
    /* THE TEAM PLOT KEEPS ITS HOLES. SERIES.lead is all-finite on every path that builds it today, so fillGaps was
       an identity on it — but a partial band from the host carries did-not-read columns as NaN, and fillGaps would
       draw them as the last value carried across the gap (or 0 before the first read): a lead the screen never
       showed. The holes therefore survive into meta.vals and buildBandCurve skips them. The player and VS plots
       keep fillGaps: their holes are stats[] sampling gaps, where carrying the last sample forward is the rule. */
    meta.vals = mode === "team" ? vals : fillGaps(vals);
    return meta;
  }
  /* A 90th percentile per side, not the maximum: one late rout otherwise owns the whole plot and the first twenty
     minutes read as a flat line. A side that is never ahead gets no height at all. */
  function scaleSeries(vals){
    var ups = [], dns = [];
    vals.forEach(function(v){ if (v > 0) ups.push(v); else if (v < 0) dns.push(-v); });
    function p90(a){ if (!a.length) return 0; a.sort(function(x, y){ return x - y; }); return a[Math.ceil(a.length * 0.9) - 1]; }
    BAND.up = p90(ups); BAND.dn = p90(dns);
    BAND.zeroY = bandZeroFrac();
  }
  function buildBandCurve(){
    var meta = bandSeries();
    BANDSER = meta; BAND.mode = meta.mode;
    scaleSeries(meta.vals);
    LEAD_P90 = Math.max(BAND.up, BAND.dn);
    LEAD_MAX = LEAD_P90 > 0 ? LEAD_P90 : 1;
    var box = buildBandFrame(), mid = BAND.zeroY * box.h, c;
    /* A DID-NOT-READ COLUMN IS SKIPPED, NOT DRAWN. The decoder keeps an unread column as NaN; drawing it as 0 (or
       carrying the last value across it) would print a lead the screen never showed. The curve therefore breaks at
       every hole — each readable run starts its own M — and each fill closes over its own run instead of spanning
       the gap. With no holes there is exactly one run and the path is the one this always drew. */
    var runs = [], run = null;
    for (c = 0; c < COLUMNS; c++){
      var v = meta.vals[c];
      if (typeof v !== "number" || !isFinite(v)){ run = null; continue; }
      if (!run){ run = { line: [], up: [], dn: [] }; runs.push(run); }
      var x = ((c / (COLUMNS - 1)) * box.w).toFixed(1);
      var y = (bandY(v) / 100) * box.h;
      run.line.push(x + "," + y.toFixed(1));
      run.up.push(x + "," + Math.min(mid, y).toFixed(1));
      run.dn.push(x + "," + Math.max(mid, y).toFixed(1));
    }
    var d = runs.map(function(r){ return "M" + r.line.join(" L"); }).join(" ");
    function fillD(key){
      return runs.map(function(r){
        var pts = r[key], first = pts[0].split(",")[0], last = pts[pts.length - 1].split(",")[0];
        return "M" + first + "," + mid.toFixed(1) + " L" + pts.join(" L") +
          " L" + last + "," + mid.toFixed(1) + " Z";
      }).join(" ");
    }
    var cu = meta.upHex || TEAM_HEX[1], cd2 = meta.dnHex || TEAM_HEX[2];
    function tint(hex, a){
      var n = parseInt(hex.slice(1), 16);
      return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + a + ")";
    }
    var upPath = document.getElementById("leadUp"), dnPath = document.getElementById("leadDn");
    if (upPath) upPath.setAttribute("stroke", cu);
    if (dnPath) dnPath.setAttribute("stroke", cd2);
    var upFill = document.getElementById("fillUp"), dnFill = document.getElementById("fillDn");
    if (upFill) upFill.setAttribute("fill", tint(cu, 0.2));
    if (dnFill) dnFill.setAttribute("fill", tint(cd2, 0.2));
    document.getElementById("leadUp").setAttribute("d", d);
    document.getElementById("leadDn").setAttribute("d", d);
    document.getElementById("fillUp").setAttribute("d", fillD("up"));
    document.getElementById("fillDn").setAttribute("d", fillD("dn"));
    buildBandTitle();
  }

  /* One sentence about what the plot actually contains, because a half that is empty all match looks like a broken
     chart until you are told nobody was ever ahead on that side - and because two different scales on one picture
     have to say so out loud. */
  function buildBandTitle(){
    var meta = BANDSER || { mode: "team", vals: SERIES.lead, up: "", dn: "", lab: "" };
    var vals = meta.vals || [];
    var hi = -1, lo = -1, i;
    for (i = 0; i < vals.length; i++){
      var v = vals[i];
      if (typeof v !== "number" || !isFinite(v)) continue;   // a did-not-read column is not a candidate
      if (hi < 0){ hi = lo = i; continue; }
      if (v > vals[hi]) hi = i;
      if (v < vals[lo]) lo = i;
    }
    if (hi < 0) hi = lo = 0;
    var best = (typeof vals[hi] === "number" && isFinite(vals[hi])) ? vals[hi] : 0,
        worst = (typeof vals[lo] === "number" && isFinite(vals[lo])) ? vals[lo] : 0;
    var scale = (BAND.up > 0 || BAND.dn > 0)
      ? "The two halves are scaled separately so both stay readable, and both scales are printed on the plot: up " +
        thousands(Math.round(BAND.up)) + ", down " + thousands(Math.round(BAND.dn)) + "."
      : "Nobody was ever ahead in this match, so the line stays on the middle.";
    var out;
    if (meta.mode === "team"){
      out = "Souls each side had, sampled about every three minutes. Amber fills above the zero line for " +
        teamLabel(1) + ", sapphire below it for " + teamLabel(2) + ". Largest lead " + teamLabel(1) + " +" +
        thousands(best > 0 ? best : 0) + " at " + fmt(COL_T[hi] || 0) + ", " + teamLabel(2) + " \u2212" +
        thousands(worst < 0 ? -worst : 0) + " at " + fmt(COL_T[lo] || 0) + ". " + scale;
      if (!(worst < 0)) out += " " + teamLabel(2) + " never led, so the zero line sits on the bottom edge and the whole plot is the other side's.";
      if (!(best > 0)) out += " " + teamLabel(1) + " never led, so the zero line sits on the top edge.";
    } else {
      out = "Net worth difference, sampled from stats[]. Bigger on the left " + (meta.up || "") +
        ", bigger on the right " + (meta.dn || "") + ". Peak " + thousands(best) + " at " + fmt(COL_T[hi] || 0) +
        ", trough " + thousands(worst) + " at " + fmt(COL_T[lo] || 0) + ". " + scale;
    }
    document.getElementById("graph").setAttribute("title", out);
    // both scales on the plot itself: a reader must never have to hover to learn that up and down are different
    var lab = document.querySelector("#graph .leadlab");
    if (lab){
      lab.textContent = (meta.mode === "team" ? "lead" : meta.lab) + "  \u25b2" +
        (BAND.up > 0 ? thousands(Math.round(BAND.up)) : "\u2014") + "  \u25bc" +
        (BAND.dn > 0 ? "\u2212" + thousands(Math.round(BAND.dn)) : "\u2014");
    }
    paintLeadNotes();
  }

  /* A half that stays flat is not a broken chart, but the picture cannot say which it is. The block of a side that never
     led says so in words, with its closest approach and when, computed from the same 40 columns the curve is drawn from
     so the sentence and the shape cannot disagree. A side that did lead gets no extra line. */
  function paintLeadNotes(){
    /* NO COLUMNS, NO CLAIM. A record with no per-second series has no lead to describe: "never led · best −98 142 at
       01:12" would be computed from forty identical copies of the final totals, which is a sentence about arithmetic
       and not about the match. Both notes stay empty and say why. */
    if (!SERIES.lead.length || document.getElementById("tl").classList.contains("noseries")){
      var a = document.getElementById("tb1Never"), b = document.getElementById("tb2Never");
      if (a){ a.textContent = ""; a.title = "This record has no per-second series: the lead is not known, only the two final totals."; }
      if (b){ b.textContent = ""; b.title = "This record has no per-second series: the lead is not known, only the two final totals."; }
      return;
    }
    /* The note under each block is about a team that never led, which is a fact about the team plot only: on the
       player and VS plots the same slot says which of the two was ahead, and that is in the axis label instead. */
    if (BAND.mode !== "team"){
      var n1 = document.getElementById("tb1Never"), n2 = document.getElementById("tb2Never");
      if (n1){ n1.textContent = ""; n1.title = ""; }
      if (n2){ n2.textContent = ""; n2.title = ""; }
      return;
    }
    /* Column 0 is kickoff, where both teams are level by construction (souls start at zero), so it is excluded: left
       in, every "best" would be 0 at 00:00, which is noise rather than a fact about the match. A did-not-read column
       is excluded too — it is not a 0 and not a lead, so it is never a candidate for best or closest approach. */
    var hi = -1, lo = -1, i;
    for (i = 1; i < SERIES.lead.length; i++){
      var v = SERIES.lead[i];
      if (typeof v !== "number" || !isFinite(v)) continue;
      if (hi < 0){ hi = lo = i; continue; }
      if (v > SERIES.lead[hi]) hi = i;
      if (v < SERIES.lead[lo]) lo = i;
    }
    if (hi < 0){
      /* no column read at all: there is no closest approach to name, and a sentence computed from nothing would be
         arithmetic rather than a fact */
      var z1 = document.getElementById("tb1Never"), z2 = document.getElementById("tb2Never");
      if (z1){ z1.textContent = ""; z1.title = "No column of this band read: the lead is not known column by column."; }
      if (z2){ z2.textContent = ""; z2.title = "No column of this band read: the lead is not known column by column."; }
      return;
    }
    function line(el, best, idx, team){
      if (!el) return;
      if (!SERIES.lead.length || best > 0){ el.textContent = ""; el.title = ""; return; }
      el.textContent = best < 0
        ? "never led \u00b7 best \u2212" + thousands(Math.abs(best)) + " at " + fmt(COL_T[idx] || 0)
        : "never led";
      el.title = "no column of this match puts " + teamLabel(team) + " ahead of " + teamLabel(team === 1 ? 2 : 1) +
        "; the " + (team === 1 ? "amber" : "sapphire") + " half of the band stays empty by fact, not by a bug. " +
        "Computed from the 40 columns the curve is drawn from.";
    }
    line(document.getElementById("tb1Never"), SERIES.lead.length ? SERIES.lead[hi] : 0, hi, 1);
    line(document.getElementById("tb2Never"), SERIES.lead.length ? -SERIES.lead[lo] : 0, lo, 2);
  }

  /* A mark and the feed row for the same moment light each other, and a click on one seeks to it. Before this, a
     triangle on the band was a colour with a title: nothing said which kill it was, and pressing it did nothing. The
     slack is a few seconds because the two are the same event rounded to the same second. */
  function hotAt(t){
    var k = 3;
    Array.prototype.forEach.call(document.querySelectorAll("#graph .bmk"), function(m){
      m.classList.toggle("hot", Math.abs(Number(m.getAttribute("data-t")) - t) <= k);
    });
    Array.prototype.forEach.call(document.querySelectorAll("#pane-events .ev[data-t]"), function(r){
      r.classList.toggle("hot", Math.abs(Number(r.getAttribute("data-t")) - t) <= k);
    });
  }
  function clearHot(){ hotAt(-999); }
  function bandSeek(t){
    seekTo(Number(t) || 0);
    hotAt(Number(t) || 0);
    clearTimeout(bandSeek.timer);
    bandSeek.timer = setTimeout(clearHot, 1200);
  }
  bandSeek.timer = 0;

  function buildBandMarks(){
    var kg = document.getElementById("bandKills"), og = document.getElementById("bandObjs");
    kg.innerHTML = ""; og.innerHTML = "";
    var box = buildBandFrame(), mid = BAND.zeroY * box.h;
    /* WHICH SIDE OF THE LINE A KILL SITS ON. On the team plot it is the team that got it. With one player focused it
       is his own kills above and the ones he gave away below, and every other kill of the match is left off the band
       rather than cluttering the shape he is reading. In VS the two picked players take a side each. */
    var bp = BANDSER && BANDSER.p, bq = BANDSER && BANDSER.q;
    deaths.forEach(function(d){
      var up;
      if (BAND.mode === "player"){
        if (!bp) return;
        if (d.killer === bp.slot) up = true;
        else if (d.slot === bp.slot) up = false;
        else return;
      } else if (BAND.mode === "vs"){
        if (bp && d.killer === bp.slot) up = true;
        else if (bq && d.killer === bq.slot) up = false;
        else return;
      } else {
        if (d.kTeam !== 1 && d.kTeam !== 2) return;
        up = d.kTeam === 1;
      }
      var x = (d.t / DURATION) * box.w;
      // a 6.8px-wide triangle standing on the zero line: the same shape at every window width, because these are
      // pixels now and not stretched plot units
      var y0 = mid + (up ? -0.015 : 0.015) * box.h, y1 = mid + (up ? -0.09 : 0.09) * box.h;
      var el = svgEl("path", { "class": "bmk", "data-t": String((Number(d.t) || 0).toFixed(1)),
        d: "M" + x.toFixed(1) + " " + y1.toFixed(1) + " L" + (x - 3.4).toFixed(1) + " " +
        y0.toFixed(1) + " L" + (x + 3.4).toFixed(1) + " " + y0.toFixed(1) + " Z",
        fill: up ? (BANDSER && BANDSER.upHex ? BANDSER.upHex : "#E8920C")
                 : (BANDSER && BANDSER.dnHex ? BANDSER.dnHex : "#4D7FE0"), opacity: ".95" });
      el.appendChild(svgEl("title", {})).textContent = d.kName + " killed " + d.vName + killExtras(d.aNames, d.headshot) + " at " + fmt(d.t);
      kg.appendChild(el);
    });
    OBJECTIVES.forEach(function(o){
      var x = (o.t / DURATION) * box.w, cy = mid + (o.owner === 1 ? -0.07 : 0.07) * box.h, h = 5.5;
      var el = svgEl("path", { "class": "bmk", "data-t": String((Number(o.t) || 0).toFixed(1)),
        d: "M" + x.toFixed(1) + " " + (cy - h).toFixed(1) + " L" + (x + h).toFixed(1) + " " +
        cy.toFixed(1) + " L" + x.toFixed(1) + " " + (cy + h).toFixed(1) + " L" + (x - h).toFixed(1) + " " +
        cy.toFixed(1) + " Z", fill: "#FFED79", opacity: ".9" });
      el.appendChild(svgEl("title", {})).textContent = o.derived
        ? o.kind + " fell at " + fmt(o.t) + " \u00b1 " + o.window + " s (derived: every " + o.kind.toLowerCase() +
          " of " + (o.owner ? teamLabel(o.owner) : "no side") + " stopped appearing in the demo's objectives family, " +
          "which carries no lane and no health)"
        : o.label + " fell at " + fmt(o.t) + " (" + teamLabel(o.owner) + ")";
      og.appendChild(el);
    });
    MID_BOSS.forEach(function(mb){
      var t = Number((mb && mb.destroyed_time_s) || 0);
      if (!t) return;
      var el = svgEl("circle", { "class": "bmk", "data-t": String(t.toFixed(1)), cx: ((t / DURATION) * box.w).toFixed(1),
        cy: mid.toFixed(1), r: 3.4, fill: "none", stroke: "#FFED79", "stroke-width": "1.3" });
      el.appendChild(svgEl("title", {})).textContent = "Mid boss fell at " + fmt(t);
      og.appendChild(el);
    });
    [kg, og].forEach(function(g){
      g.onclick = function(ev){
        var t = ev && ev.target && ev.target.getAttribute ? ev.target.getAttribute("data-t") : null;
        if (t === null || t === undefined) return;
        ev.stopPropagation();              // the band under the mark seeks too; this is the mark's own moment
        bandSeek(Number(t));
      };
      g.onmouseover = function(ev){
        var t = ev && ev.target && ev.target.getAttribute ? ev.target.getAttribute("data-t") : null;
        if (t !== null && t !== undefined) hotAt(Number(t));
      };
      g.onmouseleave = clearHot;
    });
  }

  function buildStrips(){
    var strips = document.getElementById("strips");
    strips.innerHTML = "";
    for (var c = 0; c < COLUMNS; c++){
      var s = document.createElement("div");
      s.className = "strip";
      s.dataset.c = c;
      s.style.left = (c === 0 ? 0 : ((c - 0.5) / (COLUMNS - 1)) * 100) + "%";
      s.style.width = (100 / (COLUMNS - 1)) + "%";
      strips.appendChild(s);
    }
  }

  /* The axis is the match's own length: a label every 5 minutes and never one past DURATION. The old loop ran to
     45 regardless, which put labels off the end of a 30-minute match. */
  function buildAxis(){
    var axis = document.getElementById("axis");
    axis.innerHTML = "";
    if (!DURATION) return;
    for (var m = 0; m * 60 <= DURATION; m += 5){
      var f = (m * 60) / DURATION;
      if (f > 0.985) continue;                        // a label at 100% hangs half off the band
      var lab = document.createElement("div");
      lab.className = "lab";
      lab.style.left = (f * 100) + "%";
      lab.textContent = (m < 10 ? "0" : "") + m + ":00";
      axis.appendChild(lab);
    }
  }

  /* ---------------- painting the demo layers ----------------
     All four live inside the rotated SVG, so the flip and the calibration nudges keep working on them without a line
     of their own. Each dot is one bucket's centroid, faded by age: the record says where a side's troopers were on
     average in that 30 s, which is a shape the provider cannot give and a body count it never claimed to be. */
  function paintDemoDots(hostId, family, style, on){
    var host = document.getElementById(hostId);
    if (!host) return;
    host.innerHTML = "";
    if (!on || !DEMO.ok || !DEMO.rows || !DEMO.rows[family]) return;
    var rows = DEMO.rows[family], s = DEMO_S[family] || 30, nowB = bucketNow(s), newest = -1, i;
    for (i = 0; i < rows.length; i++) if (rows[i].b <= nowB && rows[i].b > newest) newest = rows[i].b;
    for (i = 0; i < rows.length; i++){
      var r = rows[i];
      if (r.b > nowB) continue;
      if (r.x === null || r.y === null || !isFinite(r.x) || !isFinite(r.y)) continue;
      var op = demoFade(r.b * s);
      var colour = style === "neutral" ? "rgba(255,239,215,.27)"
        : (r.team === 1 ? "rgba(77,127,224,.9)" : "rgba(232,146,12,.9)");
      var rad = style === "boss" ? 4.5 : style === "neutral" ? 3 : 2.5;
      var at2 = { cx: plotX(r.x), cy: plotY(r.y), r: rad, opacity: op.toFixed(3) };
      if (style === "boss"){ at2.fill = "none"; at2.stroke = colour; at2["stroke-width"] = "1.4"; }
      else at2.fill = colour;
      host.appendChild(svgEl("circle", at2));
      if (r.b === newest) host.appendChild(svgEl("circle", { cx: plotX(r.x), cy: plotY(r.y), r: rad + 3,
        fill: "none", stroke: colour, "stroke-width": "1.1", opacity: Math.max(0.35, op).toFixed(3) }));
    }
  }

  /* The demo's objective rows are per entity per bucket, so the same (team, kind) can appear at several positions in
     one bucket. A cluster needs three buckets of company to be called a structure: a sighting in one bucket is a
     blip, and following it would put a cross on nothing. */
  function demoObjectiveClusters(){
    if (demoClusters && demoClustersId === DEMO.id) return demoClusters;
    var rows = (DEMO.ok && DEMO.rows && DEMO.rows.objectives) || [], map = {}, out = [];
    rows.forEach(function(r){
      if (r.x === null || r.y === null || !isFinite(r.x) || !isFinite(r.y)) return;
      var k = r.team + "/" + r.kind + "/" + Math.round(r.x / 50) + "," + Math.round(r.y / 50);
      var c = map[k];
      if (!c) c = map[k] = { team: r.team, kind: r.kind, sx: 0, sy: 0, hits: 0, rows: [] };
      c.sx += r.x; c.sy += r.y; c.hits++;
      c.rows.push(r);
    });
    Object.keys(map).forEach(function(k){
      var c = map[k];
      if (c.hits < 3) return;
      c.x = c.sx / c.hits;
      c.y = c.sy / c.hits;
      c.rows.sort(function(a, b){ return a.b - b.b; });
      out.push(c);
    });
    out.sort(function(a, b){ return (a.team - b.team) || (a.kind - b.kind); });
    demoClusters = out; demoClustersId = DEMO.id;
    return out;
  }

  function nearestSlotName(x, y){
    var pos = (ASSET && ASSET.objective_positions) || {}, best = "", bestD = Infinity;
    var u = uOf(x), v = vOf(y);
    Object.keys(pos).forEach(function(k){
      var p = pos[k];
      if (!p || p.left_relative === undefined || p.top_relative === undefined) return;
      var d = (p.left_relative - u) * (p.left_relative - u) + (p.top_relative - v) * (p.top_relative - v);
      if (d < bestD){ bestD = d; best = k; }
    });
    return best;
  }

  function paintDemoObjectives(on){
    var host = document.getElementById("gDemObj");
    var assetHost = document.getElementById("gStructures");
    if (!host) return;
    host.innerHTML = "";
    var use = !!(on && DEMO.ok && DEMO.rows && DEMO.rows.objectives && DEMO.rows.objectives.length);
    /* A BUCKET INDEX IS NOT A SECOND. This layer was written when `objectives` was a 60 s aggregate and read its buckets as
       `b * 60`; the family is 10 s now (measured: 10 s rows on match 154432237), and a hard 60 would have drawn every fall
       six buckets late and hidden every structure that had not been observed for an hour. The width comes from the index
       that wrote the rows, like every other rate on this page, with the fallback only for a match that has no index. */
    var bucketS = DEMO_S.objectives || 10;
    // exactly one of the two structure layers is on screen: the demo's own positions, or the published slots
    if (assetHost) assetHost.style.display = use ? "none" : "";
    if (!use) return;
    demoObjectiveClusters().forEach(function(c){
      var last = null, fell = 0, i;
      for (i = 0; i < c.rows.length; i++){
        var r = c.rows[i];
        if (r.b * bucketS > clockT) break;
        last = r;
        if (!fell && r.n === 0) fell = r.b * bucketS;
      }
      if (!last) return;                                   // not observed yet at this second
      var mid = (c.team === 2 && c.kind === 3);
      var side = mid ? 18 : c.kind === 1 ? 15 : c.kind === 0 ? 11 : 8;
      var fill = mid ? "rgba(255,237,121,.9)"
        : (c.team === 1 ? "rgba(77,127,224,.85)" : c.team === 0 ? "rgba(232,146,12,.85)" : "rgba(255,239,215,.5)");
      var x = plotX(c.x), y = plotY(c.y);
      var g = svgEl("g", { opacity: fell ? "0.25" : "1" });
      g.appendChild(svgEl("rect", { x: x - side / 2, y: y - side / 2, width: side, height: side,
        transform: "rotate(45 " + x + " " + y + ")", fill: fill, stroke: "rgba(6,8,5,.85)", "stroke-width": "1.5" }));
      if (fell){
        var cc = Math.round(side * 0.6);
        g.appendChild(svgEl("path", { fill: "none", stroke: "#FFED79", "stroke-width": "1.6", "stroke-linecap": "round",
          d: "M" + (x - cc) + " " + (y - cc) + "L" + (x + cc) + " " + (y + cc) +
             "M" + (x + cc) + " " + (y - cc) + "L" + (x - cc) + " " + (y + cc) }));
      }
      var slot = nearestSlotName(c.x, c.y);
      var ttl = svgEl("title", {});
      ttl.textContent = (slot || "no published slot") + " \u00b7 inferred name \u00b7 health " + last.n +
        " at " + fmt(last.b * bucketS) + (fell ? " \u00b7 fell " + fmt(fell) : "") +
        " \u00b7 demo objectives, team " + c.team + " kind " + c.kind;
      g.appendChild(ttl);
      host.appendChild(g);
    });
  }

  /* ---------------- lane fronts from the coarse cells (dm3) ----------------
     A cell is where the troopers of one side actually were: creepCells is one row per (bucket, side, 2048-unit cell) with
     the count and that cell's centroid. The lane is derived here, from the map asset's own lane endpoints, because this
     map's lanes run diagonally and a band in x would put one lane's troopers in another's front. One dot per (bucket,
     side, lane), at the lane's count-weighted centroid — that is a front, and it is the one thing the cruder `creeps`
     family cannot show. With no cx/cy in the artifact there is no cell to assign and no front is drawn. */
  function laneSegments(){
    var out = [], pos = (ASSET && ASSET.objective_positions) || {};
    LANES.forEach(function(l){
      var a = pos["team0_tier1_" + l.id], b = pos["team1_tier1_" + l.id];
      if (!a || !b || a.left_relative === undefined || b.left_relative === undefined) return;
      out.push({ id: l.id, name: l.name, a: [a.left_relative, a.top_relative], b: [b.left_relative, b.top_relative] });
    });
    return out;
  }
  function nearestLane(lanes, u, v){
    var best = null, bestD = Infinity;
    for (var i = 0; i < lanes.length; i++){
      var L = lanes[i], ax = L.a[0], ay = L.a[1], dx = L.b[0] - ax, dy = L.b[1] - ay;
      var len2 = dx * dx + dy * dy;
      var t = len2 > 0 ? ((u - ax) * dx + (v - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      var qx = ax + dx * t - u, qy = ay + dy * t - v, d = qx * qx + qy * qy;
      if (d < bestD){ bestD = d; best = L; }
    }
    return best;
  }
  function creepFronts(nowB){
    var rows = (DEMO.rows && DEMO.rows.creepCells) || [], lanes = laneSegments(), out = [], acc = {};
    if (!lanes.length) return out;
    for (var i = 0; i < rows.length; i++){
      var r = rows[i];
      if (r.b > nowB || !(r.n > 0)) continue;
      // A row whose team was never replicated has NO side: teamSql maps it to 2, and painting those as the amber
      // team is what put phantom trooper fronts in the wrong half of the map. They are dropped, not coloured.
      if (r.team !== 1 && r.team !== 0) continue;
      // the lane comes from the cell's own centroid: snapping to the cell's grid point first can move the point a
      // kilometre, which is enough to hand it to the neighbouring lane near a junction
      var px = isFinite(r.x) ? r.x : (isFinite(r.cx) ? r.cx * DEMO_CELL_COARSE : NaN);
      var py = isFinite(r.y) ? r.y : (isFinite(r.cy) ? r.cy * DEMO_CELL_COARSE : NaN);
      if (!isFinite(px) || !isFinite(py)) continue;
      var lane = nearestLane(lanes, uOf(px), vOf(py));
      if (!lane) continue;
      var k = r.b + "|" + r.team + "|" + lane.id;
      var a = acc[k];
      if (!a) a = acc[k] = { b: r.b, team: r.team, lane: lane.id, w: 0, sx: 0, sy: 0 };
      a.w += r.n;
      a.sx += r.n * (isFinite(r.x) ? r.x : px);
      a.sy += r.n * (isFinite(r.y) ? r.y : py);
    }
    for (var key in acc) if (Object.prototype.hasOwnProperty.call(acc, key)) out.push(acc[key]);
    return out;
  }

  function paintDemoFronts(on){
    var host = document.getElementById("gDemCreeps");
    if (!host) return false;
    if (!on || !DEMO.ok || !DEMO.rows || !DEMO.rows.creepCells || !DEMO.rows.creepCells.length) return false;
    var s = DEMO_S.creepCells || 30, nowB = bucketNow(s), fronts = creepFronts(nowB);
    var newest = {}, i;
    for (i = 0; i < fronts.length; i++){
      var fk = fronts[i].team + "|" + fronts[i].lane;
      if (!(fk in newest) || fronts[i].b > newest[fk]) newest[fk] = fronts[i].b;
    }
    host.innerHTML = "";
    for (i = 0; i < fronts.length; i++){
      var f = fronts[i], op = demoFade(f.b * s);
      var x = plotX(f.sx / f.w), y = plotY(f.sy / f.w);
      var colour = f.team === 1 ? "rgba(77,127,224,.9)" : "rgba(232,146,12,.9)";
      var dot = svgEl("circle", { cx: x, cy: y, r: 2.5, fill: colour, opacity: op.toFixed(3) });
      var ttl2 = svgEl("title", {});
      ttl2.textContent = teamLabel(f.team) + " troopers \u00b7 a front on one lane, averaged over the " +
        (DEMO_S.creepCells || 30) + "s bucket at " + fmt(f.b * s) + " \u00b7 " + f.w + " bodies in it. " +
        "The dot is the count-weighted centroid of the cells that side held, not a body count and not a path.";
      dot.appendChild(ttl2);
      host.appendChild(dot);
      if (f.b === newest[f.team + "|" + f.lane])
        host.appendChild(svgEl("circle", { cx: x, cy: y, r: 5.5, fill: "none", stroke: colour,
          "stroke-width": "1.1", opacity: Math.max(0.35, op).toFixed(3) }));
    }
    return true;
  }

  /* One point per camp. In a dm2 artifact `camp` is 0 on every row and this collapses to the single aggregated dot it
     used to be; in a dm3 one it is a derived position id, so six camps get six points. */
  function paintDemoCamps(on){
    var host = document.getElementById("gDemNeutral");
    if (!host) return;
    host.innerHTML = "";
    if (!on || !DEMO.ok || !DEMO.rows || !DEMO.rows.neutrals) return;
    var rows = DEMO.rows.neutrals, s = DEMO_S.neutrals || 60, nowB = bucketNow(s), by = {};
    for (var i = 0; i < rows.length; i++){
      var r = rows[i];
      if (r.b > nowB) continue;
      var k = String(r.camp);
      if (!by[k] || r.b >= by[k].b) by[k] = r;
    }
    for (var key in by){
      if (!Object.prototype.hasOwnProperty.call(by, key)) continue;
      var c = by[key];
      if (c.x === null || c.y === null || !isFinite(c.x) || !isFinite(c.y)) continue;
      var op = demoFade(c.b * s);
      host.appendChild(svgEl("circle", { cx: plotX(c.x), cy: plotY(c.y), r: 3, fill: "rgba(255,239,215,.27)",
        opacity: op.toFixed(3) }));
    }
  }

  /* ---------------- the four things a match is fought over: idol, rifts, breakables, shrines ----------------
     THE BOX'S dm4 PARSE APPENDS FOUR FAMILIES (ids 13-16, so no existing id moved), and this is the one switch that draws
     them. Every row carries a position in the ARTIFACT frame, which `demoToWorld` has already converted exactly once (see
     DEMO_WORLD_FAMS), so a dot here goes through the same `plotX`/`plotY` the camps and the ziplines use — no second
     projection, and nothing nudged to fit the art.

     WHAT EACH ONE SAYS, AND WHAT IT DOES NOT:
       urn             one row per second while a carrier holds the Golden Idol: `held_s` is how long the hold has run and
                       x/y is the CARRIER's path. So it is a trail with a head, not a pedestal.
       rift            three rows a match, with a lane and a window (announce, capture, expire). A rift with no position is
                       absent from the record rather than standing at (0,0), so a row without finite x/y draws nothing.
       breakables      placement and kind ONLY: `hp` is 1 and `team` is 2 on every row, and a broken prop stops being
                       sent, so the break time is not in the record. Nothing here draws a destroyed state, because
                       inventing one would be inventing the one fact the family cannot carry.
       sinnersSacrifice  the shrines, with health descending 500 -> 400 -> ... -> 1 -> 0 and then re-arming for a new
                       cycle, so the reading is the LATEST row at or before the clock and a shrine at 0 is gone. */
  /* FOUR STATES, AND "NOT YET" IS ONE OF THEM. A rift announced at 652 does not exist at 400: drawing a ring there would
     put a marker on the map for something the record says is not out. So `pending` (before its announce) draws nothing,
     `announced` (out, nobody has it) is a hollow ring, `captured` is a filled diamond, and `gone` (past expiry) is
     nothing again. */
  var RIFT_STATE = { pending: "pending", announced: "announced", captured: "captured", gone: "gone" };
  /* A CAPTURE IS THE END OF A RIFT, EVEN WHEN THE RECORD CARRIES NO EXPIRY. Measured on match 155839699: all four rows
     have `capture_t` and `expire_t: null`, so treating the absence of an expiry as "still there" left four filled
     diamonds on the map for the remaining half hour — the static look the owner reported. The capture is drawn for
     `RIFT_CAPTURED_S` so the hand-off is visible, and then the rift is off the map. A rift with an expiry but no capture
     still goes at the expiry; one with neither is kept, because the record genuinely does not say. */
  var RIFT_CAPTURED_S = 8;
  function riftState(r, t){
    var ann = Number(r.announce_t), cap = Number(r.capture_t), exp = r.expire_t === null || r.expire_t === undefined ? null : Number(r.expire_t);
    if (isFinite(ann) && t < ann) return RIFT_STATE.pending;        // nothing is on the map yet
    if (exp !== null && isFinite(exp) && t >= exp) return RIFT_STATE.gone;
    if (isFinite(cap) && t >= cap + RIFT_CAPTURED_S) return RIFT_STATE.gone;
    if (isFinite(cap) && t >= cap) return RIFT_STATE.captured;      // taken, and shown for the beat that says so
    return RIFT_STATE.announced;
  }
  /* IS THE GOLDEN IDOL ON THE MAP AT THIS CLOCK, AND HOW SOLID. The family sends one row per second per hold and NOTHING
     while the idol lies on the ground, so "where is it" has an answer only inside a hold: ten holds of 20-60 s against
     2 483 s of match on the one measured here, with 250-310 s gaps between them. `demoFade` returns a 0.12 floor over ten
     minutes, so a head drawn with it never left the map — that is why five idol marks stood at once. An ended hold
     lingers `URN_FADE_S` and then stops being drawn at all; the record carries no position for a grounded idol, and
     inventing one would be inventing the one fact this family cannot say. */
  var URN_LIVE_S = 2.5;      // one row a second, plus a second of slack: this recent means somebody is carrying it now
  var URN_FADE_S = 15;       // an ended hold lingers this long, so the hand-off is followable, then it is gone
  function urnOpacity(t, lastRowT){
    var age = Number(t) - Number(lastRowT);
    if (!isFinite(age) || age < -0.001) return 0;
    if (age <= URN_LIVE_S) return 1;
    var op = 1 - (age - URN_LIVE_S) / URN_FADE_S;
    return op > 0 ? op : 0;
  }
  /* The rows of one family at or before the clock, grouped by an index column, keeping the latest row per group. The same
     reading the camps use, and the only one that is true for a re-arming shrine: the value now is the last one said. */
  function demoLatestByIdx(rows, t, key){
    var by = {}, k;
    for (var i = 0; i < (rows || []).length; i++){
      var r = rows[i];
      if (!r || Number(r.t) > t) continue;
      k = String(r[key]);
      if (!by[k] || Number(r.t) >= Number(by[k].t)) by[k] = r;
    }
    return by;
  }
  function stageDot(host, attrs, title){
    var el = svgEl("circle", attrs);
    if (title){ var t2 = document.createElementNS("http://www.w3.org/2000/svg", "title"); t2.textContent = title; el.appendChild(t2); }
    host.appendChild(el);
    return el;
  }
  function fmtClock(sec){ return isFinite(Number(sec)) ? fmt(Number(sec)) : "—"; }
  var stageSig = "";
  function paintDemoStages(on){
    var host = document.getElementById("gDemStages");
    if (!host) return;
    /* ONE REBUILD PER GAME SECOND. All four families are 1 Hz, so a repaint per frame would rebuild 680 breakable dots
       sixty times a second for a picture that changes once — the same rule paintDemoMinions follows. */
    var sig = (DEMO.id || "-") + "|" + (on ? 1 : 0) + "|" + (DEMO.ok ? 1 : 0) + "|" + Math.round(clockT);
    if (sig === stageSig) return;
    stageSig = sig;
    host.innerHTML = "";
    if (!on || !DEMO.ok || !DEMO.rows) return;
    var t = clockT, rows = DEMO.rows;

    /* THE GOLDEN IDOL: where the carrier has been, and where he is with it now. One hold is a run of rows for one entity
       index, so the trail is that run up to the clock; a hold that has stopped (the record's last row is behind the
       clock) fades by age like every other demo row, rather than vanishing. */
    var urn = rows.urn || [];
    var holds = {}, order = [];
    for (var u = 0; u < urn.length; u++){
      var ur = urn[u];
      if (Number(ur.t) > t) continue;
      if (Number(ur.x) === null || !isFinite(Number(ur.x)) || !isFinite(Number(ur.y))) continue;
      var uk = String(ur.idx);
      if (!holds[uk]){ holds[uk] = []; order.push(uk); }
      holds[uk].push(ur);
    }
    for (var oi = 0; oi < order.length; oi++){
      var run = holds[order[oi]], head = run[run.length - 1], age = urnOpacity(t, head.t);
      if (age <= 0) continue;                 // the hold ended a while ago: the idol is off the map, not faded to nothing
      var live = (t - Number(head.t)) <= URN_LIVE_S;
      if (run.length > 1){
        var d = "";
        for (var p2 = 0; p2 < run.length; p2++){
          d += (p2 ? "L" : "M") + plotX(Number(run[p2].x)).toFixed(1) + " " + plotY(Number(run[p2].y)).toFixed(1);
        }
        host.appendChild(svgEl("path", { d: d, fill: "none", stroke: zipColour(Number(head.team), (0.55 * age).toFixed(3)),
          "stroke-width": "2.4", "stroke-linejoin": "round", "stroke-linecap": "round" }));
      }
      /* THE IDOL HAS A SHAPE OF ITS OWN. It was a 5 px filled circle — the same mark as a camp and a trooper speck —
         which is why "which of these is the idol" was a fair question, and why the gold diamonds (structures that fall)
         got blamed for it. A cream ring with the carrier's colour inside reads as a marker and still says whose it is. */
      var icx = plotX(Number(head.x)).toFixed(1), icy = plotY(Number(head.y)).toFixed(1);
      host.appendChild(svgEl("circle", { cx: icx, cy: icy, r: live ? 7.5 : 6, fill: "none",
        stroke: "rgba(255,239,215," + (0.85 * age).toFixed(3) + ")", "stroke-width": "1.6" }));
      host.appendChild(svgEl("circle", { cx: icx, cy: icy, r: live ? 3.4 : 2.6,
        fill: zipColour(Number(head.team), age.toFixed(3)) }));
      stageDot(host, { cx: icx, cy: icy, r: 0.1, fill: "none", stroke: "none" },
        "Golden Idol " + (live ? "carried" : "last carried") + " by slot " + esc(String(head.slot)) + " · held " +
        Number(head.held_s || 0).toFixed(1) + " s · " + (live ? "now" : "ended " + fmtClock(head.t)));
    }

    /* THE RIFTS: three a match. A row with no position is absent, not at (0,0); a rift whose window has closed is gone. */
    var rifts = rows.rift || [];
    for (var ri = 0; ri < rifts.length; ri++){
      var rf = rifts[ri];
      var rx = Number(rf.x), ry = Number(rf.y);
      if (!isFinite(rx) || !isFinite(ry) || (rx === 0 && ry === 0)) continue;
      var state = riftState(rf, t);
      if (state === RIFT_STATE.gone || state === RIFT_STATE.pending) continue;
      var cx = plotX(rx).toFixed(1), cy = plotY(ry).toFixed(1);
      var col = zipColour(Number(rf.team), state === RIFT_STATE.captured ? "0.9" : "0.4");
      /* A SOFT HALO, BECAUSE A RIFT IS AT THE EDGE OF THE ART: measured on match 155839699, all four sit on the centre
         line at plot x 144 or 856 — the far left and far right — and a 7 px diamond there is invisible until you know
         to look. The halo is a mark, not a claim: it says "something is here", the ring or diamond says which state. */
      host.appendChild(svgEl("circle", { cx: cx, cy: cy, r: 13, fill: "none", stroke: col, "stroke-width": "6",
        opacity: "0.16" }));
      // announced = a hollow ring (out, nobody has it); captured = a filled diamond in the team's colour
      if (state === RIFT_STATE.announced){
        host.appendChild(svgEl("circle", { cx: cx, cy: cy, r: 8, fill: "none", stroke: col, "stroke-width": "1.6",
          "stroke-dasharray": "3 3" }));
      } else {
        host.appendChild(svgEl("path", { d: "M" + cx + " " + (Number(cy) - 7) + "L" + (Number(cx) + 7) + " " + cy +
          "L" + cx + " " + (Number(cy) + 7) + "L" + (Number(cx) - 7) + " " + cy + "Z", fill: col,
          stroke: "rgba(6,8,5,.85)", "stroke-width": "1.2" }));
      }
      stageDot(host, { cx: cx, cy: cy, r: 0.1, fill: "none", stroke: "none" },
        "Rift " + esc(String(rf.rift)) + " · lane " + esc(String(rf.lane)) + " · announced " +
        fmtClock(rf.announce_t) + " · captured " + fmtClock(rf.capture_t) + " · " +
        (rf.expire_t === null ? "no expiry in this record" : "expires " + fmtClock(rf.expire_t)) + " · " +
        state);
    }

    /* THE BREAKABLES: placement and kind, and nothing else. No destroyed state: the family stops sending a prop when it
       breaks and carries no break time, so the dot is "a prop of this kind stood here, first seen at t" for the rest of
       the match. `team` is 2 and `hp` is 1 on every row, so neither is drawn as a fact. */
    var brk = rows.breakables || [];
    var brkFirst = {};
    for (var b = 0; b < brk.length; b++){
      var rb = brk[b];
      if (!rb || !isFinite(Number(rb.x)) || !isFinite(Number(rb.y))) continue;
      var bid = String(rb.idx);
      // the same prop can be sent more than once (measured: 365 repeated indices of 1 045 rows); its placement is the
      // EARLIEST row, because that is when the record first puts it on the map
      if (!brkFirst[bid] || Number(rb.t) < Number(brkFirst[bid].t)) brkFirst[bid] = rb;
    }
    Object.keys(brkFirst).forEach(function(k){
      var rb2 = brkFirst[k];
      if (Number(rb2.t) > t) return;                     // not placed yet at this clock
      stageDot(host, { cx: plotX(Number(rb2.x)).toFixed(1), cy: plotY(Number(rb2.y)).toFixed(1), r: 2.2,
        fill: "rgba(174,170,148,.5)" },
        "Breakable kind " + esc(String(rb2.kind)) + " · first seen " + fmtClock(rb2.t) +
        " · the record carries no break time");
    });

    /* THE SHRINES: the latest health at or before the clock, descending 500 -> 0 and re-arming for the next cycle. A
       shrine at 0 is gone (that IS observable), so it draws nothing. */
    var shr = rows.sinnersSacrifice || [];
    var now = demoLatestByIdx(shr, t, "idx");
    Object.keys(now).forEach(function(k){
      var rs = now[k];
      var sx = Number(rs.x), sy = Number(rs.y), hp = Number(rs.hp);
      if (!isFinite(sx) || !isFinite(sy)) return;
      if (isFinite(hp) && hp <= 0) return;               // destroyed, and the record says so
      var frac = isFinite(hp) ? Math.max(0, Math.min(1, hp / 500)) : 1;
      var cx2 = plotX(sx).toFixed(1), cy2 = plotY(sy).toFixed(1), side = 4 + 5 * frac;
      host.appendChild(svgEl("path", { d: "M" + cx2 + " " + (Number(cy2) - side) + "L" + (Number(cx2) + side) + " " +
        cy2 + "L" + cx2 + " " + (Number(cy2) + side) + "L" + (Number(cx2) - side) + " " + cy2 + "Z",
        fill: "rgba(255,237,121," + (0.25 + 0.55 * frac).toFixed(3) + ")", stroke: "rgba(6,8,5,.7)", "stroke-width": "1" }));
      stageDot(host, { cx: cx2, cy: cy2, r: 0.1, fill: "none", stroke: "none" },
        "Sinner's Sacrifice · " + (isFinite(hp) ? Math.round(hp) + " of 500 health" : "health not in the record") +
        " · last seen " + fmtClock(rs.t));
    });
  }

  /* ---------------- minions: individual bodies, cut where an index is recycled ----------------
     Every family above is an aggregate: a centroid per bucket, faded by age, explicitly "not a body count". This one is
     the opposite — the companion's `minions` artifact is one row per body per second, `t, idx, team, x, y`, its
     coordinates already in the map frame (no CELL * m_cellX + m_vecX arithmetic here: those rows were not written from
     the cell grid). Two things measured on a real 1,994 s artifact decide the shape of everything below:

       · ENTITY INDICES ARE RECYCLED. Of 67,874 consecutive samples inside a track, 20,534 (30.3%) sit more than 800
         units from the one before, and 135 of the 211 tracks contain such a step, the largest 17,539 units. A body does
         not cross the map in one second; that sample is a DIFFERENT BODY that inherited the index. So the track is CUT
         there — two segments — and nothing is drawn across the cut. Interpolating it is exactly the teleport this map
         is not supposed to have, and it would put a dot in a spawn box it was never in.
       · THE SIDE IS THE ONLY THING IN THE ROW WORTH READING besides the position. team is 0 or 1 (measured: 0 and 1 are
         the whole domain of the artifact). Anything else is a body whose team the demo did not replicate, and it is
         dropped, not guessed at. Nothing here derives a lane, a camp or a neighbourhood from a position: whether a body
         is "in a lane" is not in the artifact, 38% of the entities on this map are not players at all, and a filter on
         geometry would quietly delete the minions that fight in the jungle.

     A dot lives exactly as long as its sample is fresh: at the clock it interpolates toward the next sample when that
     sample is one second later and inside the same segment, and it disappears the second the index stops appearing —
     a body that left the record is not parked at its last position for the rest of the match. */
  var MINION_CUT = 800;        // measured: a recycled index moves 800+ units in one second, 30.3% of all steps
  var MINION_FRESH_S = 1;      // one sample a second, so a body with no sample for a second has left the map
  var minionTracksCache = null, minionTracksId = "";

  // rows -> tracks -> segments. Memoised per match id like demoObjectiveClusters, because it reads 68,000 rows.
  function minionTracks(){
    if (minionTracksCache && minionTracksId === DEMO.id) return minionTracksCache;
    var rows = (DEMO.ok && DEMO.rows && DEMO.rows.minions) || [], by = {}, out = [];
    for (var i = 0; i < rows.length; i++){
      var r = rows[i], team = Number(r.team), t = Number(r.t), x = Number(r.x), y = Number(r.y);
      if (team !== 0 && team !== 1) continue;          // no side replicated: not drawn, and not given one
      if (!isFinite(t) || !isFinite(x) || !isFinite(y)) continue;
      var k = r.idx + "|" + team;
      if (!by[k]) by[k] = { idx: r.idx, team: team, s: [] };
      by[k].s.push({ t: t, x: x, y: y });
    }
    Object.keys(by).forEach(function(k){
      var tr = by[k];
      tr.s.sort(function(a, b){ return a.t - b.t; });
      tr.segs = [];
      var seg = [tr.s[0]];
      for (var j = 1; j < tr.s.length; j++){
        var a = tr.s[j - 1], b = tr.s[j], dx = b.x - a.x, dy = b.y - a.y;
        if (Math.sqrt(dx * dx + dy * dy) > MINION_CUT){
          // a recycled index: the two samples are two bodies, so the track stops being one line here
          tr.segs.push({ pts: seg });
          seg = [];
        }
        seg.push(b);
      }
      if (seg.length) tr.segs.push({ pts: seg });
      out.push(tr);
    });
    minionTracksCache = out; minionTracksId = DEMO.id;
    return out;
  }

  /* The dots at one instant. Pure: rows in, positions out, no DOM. One dot per body that has a sample at or before the
     clock and whose segment has not aged past MINION_FRESH_S. */
  function minionDots(tracks, tNow){
    var out = [];
    for (var i = 0; i < tracks.length; i++){
      var segs = tracks[i].segs, chosen = null;
      // the body's LATEST appearance at or before the clock, not its first: a recycled index comes back as a later
      // segment, and reading the first one would leave it looking absent for as long as the earlier segment is ahead
      for (var s = 0; s < segs.length; s++) if (tNow >= segs[s].pts[0].t) chosen = segs[s];
      if (!chosen) continue;                                    // it has not appeared yet
      var p = chosen.pts, k = -1;
      for (var j = 0; j < p.length; j++){ if (p[j].t <= tNow) k = j; else break; }
      if (k < 0) continue;
      var a = p[k];
      // FRESHNESS IS MEASURED FROM THE SAMPLE, not from the end of the track: the one real artifact has a 16 s hole in
      // it (t steps by 1 for 1,980 of its 1,981 intervals, by 16 for the other), and a body that has no sample for a
      // second has left the map. Holding the last position across a hole is the same invention as a teleport.
      if (tNow - a.t > MINION_FRESH_S) continue;
      var b = p[k + 1], x = a.x, y = a.y, held = true;
      // interpolate only to the IMMEDIATE next sample: a gap in the record is not a path, and a segment boundary is
      // a different body, so both hold the last known position instead of drawing a line that was never measured
      if (INTERP && b && b.t - a.t <= 1){
        var f = (tNow - a.t) / (b.t - a.t);
        x = a.x + (b.x - a.x) * f;
        y = a.y + (b.y - a.y) * f;
        held = false;
      }
      out.push({ idx: tracks[i].idx, team: tracks[i].team, x: x, y: y, t: a.t, held: held });
    }
    return out;
  }

  var minionSig = "";
  /* ---------------- zipline ownership: the companion's `ziplines` family ----------------
     These rows are CHANGES, not a series: one row when a node is first observed, and one more each time its owner flips
     — about 4,000 rows for a match. `t, node, team, lane, x, y`, coordinates already in the map frame, team 2 meaning
     nobody owns it. So the page holds, per node, the latest row at or before the playhead and draws THAT: a node is a
     marker, and the nodes of one lane are joined into a line in the colour of the lane's owner.

     Three rules, because each one is a guess somebody would otherwise make silently:
       · A NODE DOES NOT EXPIRE. Ownership holds until a row says it changed, so a node first seen at 0:30 is still the
         same node at 40:00 with the same colour. The clock only moves the cutoff: `latest row with t <= clockT` per
         node, and a node with no row yet is not drawn at all.
       · A LINE IS COLOURED WHERE THE NODES AGREE, AND GAPPED WHERE THEY DO NOT. Nodes carry their own team, and a real
         lane is split: measured on a full match, the three lanes hold 119, 93 and 122 nodes and every one of them has
         both sides on it, so "majority owner" would paint all three grey and the colour would say nothing. Instead a lane
         is drawn as RUNS of consecutive nodes that share an owner — a run of two or more is one line in that owner's
         colour, neutral runs grey — and the stretch between two different owners is left as a GAP, because the record
         does not say who owns it and grey would claim it is nobody's. Order along a lane is by projection on the axis
         between the two farthest-apart nodes of that lane, so a line follows the lane instead of zig-zagging by node id.
       · THIS ADDS TO THE MAP, IT DOES NOT REPLACE IT. The static `zipline_paths` ribbons from /v1/assets/map stay
         drawn underneath — a node is a point, not a ribbon — so a match whose index has no such family, or a machine
         with no companion, shows exactly the geometry it showed before and the switch has nothing to add. That is the
         fallback: `drawZiplines(assets.zipline_paths)` in loadMatch, untouched.

     THE PAINTER NOW HAS A SOURCE, AND IT WAS CHECKED AGAINST IT rather than assumed. `11.parquet` of match 154432237 is
     the first artifact this layer has ever read: 3 985 rows, 334 distinct nodes over 3 lanes (119 / 93 / 122), teams 0,
     1 and 2 all present, `t` 0 … 1980. Three facts measured from it, which is what the numbers below are:
       · THE FRAME IS ALREADY UNDONE, so nothing here converts. `x`/`y` arrive world after demoToWorld (the family is in
         DEMO_WORLD_FAMS), and against the map asset's own `zipline_paths` — 3 polylines, one per lane — the converted
         nodes sit a median 0.5 / 3.3 / 3.4 world units off their lane's cable (worst 50 / 113 / 123) on lanes 4 / 1 / 6.
         The raw artifact-frame pair is 1 112 / 1 293 / 1 146 units away, i.e. exactly one shift: the family is written
         in the provider's frame like every other position family, and one conversion is right. Lane ids are 1, 4 and 6.
       · THE STATE AT THE LOAD CLOCK DRAWS 12 RUNS AND 334 MARKERS (every node has a row at t = 0, so the map is never
         empty when the switch comes on), and at the end of the match the same three lanes hold 6 runs — one amber and
         one sapphire stretch per lane, no neutral one — because by then each lane has settled to one owner per half.
       · THE 500-UNIT STRAND RULE IS CALIBRATED, not conservative: of the 331 consecutive pairs the lane ordering
         produces at the end of that match, 325 are within 500 units and 6 are not (the worst is 1 192). Those six are
         where two strands of one lane meet in the ordering, and a segment drawn across them would be a cable the record
         does not contain. */
  var zipSortedCache = null, zipSortedRows = null, zipSig = "", zipEpoch = 0;

  function zipSorted(){
    var rows = (DEMO.ok && DEMO.rows && DEMO.rows.ziplines) || [];
    /* KEYED ON THE ARRAY, NOT ON THE MATCH ID. The rows can be replaced under an unchanged id — a second load of the
       same match, a provider job landing on top of a companion's copy, a file set re-picked — and a cache keyed on
       `DEMO.id` would have kept drawing the previous read. The array identity is the one thing that cannot lie about
       which rows are being drawn, and `zipEpoch` carries the same fact into the painter's own signature below. */
    if (zipSortedCache && zipSortedRows === rows) return zipSortedCache;
    var out = [];
    for (var i = 0; i < rows.length; i++){
      var r = rows[i], t = Number(r.t), x = Number(r.x), y = Number(r.y), lane = Number(r.lane);
      if (!isFinite(t) || !isFinite(x) || !isFinite(y)) continue;
      if (r.node === undefined || r.node === null || r.node === "") continue;
      var team = Number(r.team);
      // 0 and 1 are the two sides; anything else is unowned. A team of 2 is the documented neutral value and is kept,
      // and so is any other number, because "not one of the two sides" is exactly what neutral means here
      if (team !== 0 && team !== 1) team = 2;
      out.push({ t: t, node: String(r.node), team: team, lane: isFinite(lane) ? lane : -1, x: x, y: y });
    }
    out.sort(function(a, b){ return a.t - b.t; });
    zipSortedCache = out; zipSortedRows = rows; zipEpoch++;
    return out;
  }
  // How many changes have happened at or before the clock. A binary search, so the painter can keep a cheap signature.
  function zipCut(sorted, tNow){
    var lo = 0, hi = sorted.length;
    while (lo < hi){ var mid = (lo + hi) >> 1; if (sorted[mid].t <= tNow) lo = mid + 1; else hi = mid; }
    return lo;
  }
  // The ownership state at one instant: for each node, the latest of the first `cut` rows.
  function ziplineState(sorted, cut){
    var by = {}, out = [];
    for (var i = 0; i < cut; i++) by[sorted[i].node] = sorted[i];   // time-ordered, so the last write is the latest
    for (var k in by) if (Object.prototype.hasOwnProperty.call(by, k)) out.push(by[k]);
    out.sort(function(a, b){ return (a.lane - b.lane) || (a.node < b.node ? -1 : a.node > b.node ? 1 : 0); });
    return out;
  }
  /* The nodes of each lane, ordered ALONG the lane. Ordering is what makes a lane a line: the axis is the pair of nodes
     furthest apart in that lane, and everyone else is placed by projection onto it, so the line follows the lane rather
     than the order the rows happened to arrive in. A lane of one node is not a line and is left to the marker. */
  function ziplineLaneGroups(nodes){
    var byLane = {}, lanes = [];
    for (var i = 0; i < nodes.length; i++){
      var n = nodes[i];
      if (n.lane < 0) continue;                       // no lane id: a marker, never a line
      if (!byLane[n.lane]) byLane[n.lane] = { lane: n.lane, nodes: [] };
      byLane[n.lane].nodes.push(n);
    }
    Object.keys(byLane).forEach(function(k){
      var pts = byLane[k].nodes;
      if (pts.length < 2) return;                     // one node is a point, and the marker already draws it
      var a = pts[0], stop = pts[1], best = -1, i, j;
      for (i = 0; i < pts.length; i++) for (j = i + 1; j < pts.length; j++){
        var dx = pts[j].x - pts[i].x, dy = pts[j].y - pts[i].y, d = dx * dx + dy * dy;
        if (d > best){ best = d; a = pts[i]; stop = pts[j]; }
      }
      var ax = stop.x - a.x, ay = stop.y - a.y, len2 = ax * ax + ay * ay;
      var ordered = pts.slice().sort(function(p, q){
        var dp = len2 ? ((p.x - a.x) * ax + (p.y - a.y) * ay) / len2 : 0;
        var dq = len2 ? ((q.x - a.x) * ax + (q.y - a.y) * ay) / len2 : 0;
        return dp - dq;
      });
      lanes.push({ lane: byLane[k].lane, pts: ordered });
    });
    lanes.sort(function(p, q){ return p.lane - q.lane; });
    return lanes;
  }
  /* And the drawable runs: consecutive nodes of one lane that share an owner. A run of two or more is a line, in that
     owner's colour (team 2 neutral grey); a boundary between two owners is a gap, because nothing in the record says who
     owns the stretch between them and grey would claim it belongs to nobody. */
  function ziplineLanes(nodes){
    var groups = ziplineLaneGroups(nodes), runs = [];
    groups.forEach(function(L){
      var run = [L.pts[0]], i;
      for (i = 1; i < L.pts.length; i++){
        if (L.pts[i].team === run[run.length - 1].team) run.push(L.pts[i]);
        else {
          if (run.length > 1) runs.push({ lane: L.lane, team: run[0].team, pts: run });
          run = [L.pts[i]];
        }
      }
      if (run.length > 1) runs.push({ lane: L.lane, team: run[0].team, pts: run });
    });
    return runs;
  }
  function zipWord(team){ return team === 0 ? "Hidden King" : team === 1 ? "Archmother" : "nobody"; }
  function zipColour(team, alpha){
    var rgb = team === 0 ? "232,146,12" : team === 1 ? "77,127,224" : "255,239,215";
    return "rgba(" + rgb + "," + alpha + ")";
  }

  function paintDemoZiplines(on){
    var host = document.getElementById("gDemZips");
    if (!host) return;
    var rows = (DEMO.ok && DEMO.rows && DEMO.rows.ziplines) || null;
    if (!on || !DEMO.ok || !rows || !rows.length){
      if (zipSig !== "off"){ host.innerHTML = ""; zipSig = "off"; }
      return;
    }
    var sorted = zipSorted(), cut = zipCut(sorted, clockT);
    // only a change mattering to the picture moves the signature: rows applied, not the clock running — and the epoch,
    // because a different read of the rows with the same number of changes in it is a different picture
    var sig = DEMO.id + "|" + zipEpoch + "|" + cut;
    if (sig === zipSig) return;
    zipSig = sig;
    var nodes = ziplineState(sorted, cut), runs = ziplineLanes(nodes), i;
    host.innerHTML = "";
    /* A LANE IS TWO OR THREE STRANDS, NOT ONE. Measured on match 154432237's own artifact: nodes within a lane sit
       215-331 world units apart (median 225, 66 nodes on lane 6 and 31 on lane 4), so a "consecutive" pair ordered by
       projection onto the lane axis can be two different strands hundreds or thousands of units apart. A run is
       therefore drawn as a segment only where the two nodes are actually close; a longer step starts a new piece and
       draws nothing across the gap. Before this, one lane was a handful of chords across the whole map — which is what
       "the ziplines are off-centre" looked like on screen, and it was never the frame: the towers anchor to the
       published slots to within one world unit. */
    var ZIP_SEG = 500;
    for (i = 0; i < runs.length; i++){
      var R = runs[i], piece = [], p;
      for (p = 0; p < R.pts.length; p++){
        var here = R.pts[p];
        if (piece.length){
          var prev = piece[piece.length - 1];
          if (Math.hypot(here.x - prev.x, here.y - prev.y) > ZIP_SEG){
            if (piece.length > 1) drawZipPiece(host, piece, R);
            piece = [];
          }
        }
        piece.push(here);
      }
      if (piece.length > 1) drawZipPiece(host, piece, R);
    }
    // the markers last, so a node sits over the line it belongs to
    drawZipNodes(host, nodes);
  }

  /* ---------------- fog of war: the game's own minimap feed ----------------
     One ring per (observing team, enemy hero) at the clock, from `CCitadelTeam.m_vecFOWEntities` sampled every 2 s: the
     list the game draws its own minimap from, not a field of view computed here. A ring is a hero that team could SEE
     at that second; a dimmer one is the last-seen position the recording still carried, which `m_bVisibleOnMap` marks.
     The newest row at or before the clock decides, so a hero that has not been seen for a minute is drawn where it was
     last seen and not where it is. */
  var fowSig = "";
  function paintFow(on){
    var host = document.getElementById("gDemFow");
    if (!host) return;
    var rows = (DEMO.ok && DEMO.rows && DEMO.rows.fow) || null;
    if (!on || !DEMO.ok || !rows || !rows.length){
      if (fowSig !== "off"){ host.innerHTML = ""; fowSig = "off"; }
      return;
    }
    var sig = DEMO.id + "|" + Math.floor(clockT / DEMO_S.fow);
    if (sig === fowSig) return;
    fowSig = sig;
    var latest = {}, key;
    for (var i = 0; i < rows.length; i++){
      var r = rows[i], t = Number(r.t), team = Number(r.team), hero = Number(r.hero);
      if (!isFinite(t) || t > clockT || !isFinite(hero)) continue;
      key = team + ":" + hero;
      if (!latest[key] || latest[key].t < t) latest[key] = r;
    }
    host.innerHTML = "";
    Object.keys(latest).forEach(function(k){
      var r = latest[k], x = Number(r.x), y = Number(r.y);
      if (!isFinite(x) || !isFinite(y)) return;
      var team = Number(r.team), seen = Number(r.vis) !== 0;
      var ring = svgEl("circle", { cx: plotX(x), cy: plotY(y), r: seen ? 5.5 : 4,
        fill: "none", stroke: team === 0 ? "rgba(232,146,12," : "rgba(77,127,224,",
        "stroke-width": seen ? "1.8" : "1.2" });
      // the colour is the OBSERVER: what one team could see of the other. Not the hero's own side.
      ring.setAttribute("stroke", (team === 0 ? "rgba(232,146,12," : "rgba(77,127,224,") + (seen ? "0.95)" : "0.45)"));
      ring.setAttribute("stroke-dasharray", seen ? "" : "3 3");
      var ttl = svgEl("title", {});
      ttl.textContent = "fog of war \u00b7 " + (team === 0 ? "The Hidden King" : "The Archmother") + " could " +
        (seen ? "see" : "last saw") + " hero " + (HERO_NAME[Number(r.hero)] || Number(r.hero)) + " at " + fmt(Number(r.t));
      ring.appendChild(ttl);
      host.appendChild(ring);
    });
  }

  /// One drawn piece of a zipline run: the polyline, its own title, and nothing else.
  function drawZipPiece(host, piece, R){
    var d = "";
    for (var p = 0; p < piece.length; p++){
      d += (p ? "L" : "M") + plotX(piece[p].x).toFixed(1) + " " + plotY(piece[p].y).toFixed(1);
    }
    var line = svgEl("path", { d: d, fill: "none", stroke: zipColour(R.team, 0.72), "stroke-width": "2.2",
      "stroke-linecap": "round", "stroke-linejoin": "round" });
    var lt = svgEl("title", {});
    lt.textContent = "zipline lane " + R.lane + " \u00b7 " + (R.team === 2 ? "neutral run" : zipWord(R.team) + " run") +
      " of " + R.pts.length + " nodes at " + fmt(clockT) +
      " \u00b7 consecutive nodes of one lane that share an owner, joined in lane order where they are close \u2014 not a measured cable path";
    line.appendChild(lt);
    host.appendChild(line);
  }

  /* The nodes themselves, after the runs: a lane with one node has no segment to draw and is only ever a marker. */
  function drawZipNodes(host, nodes){
    for (var i = 0; i < nodes.length; i++){
      var n = nodes[i];
      var dot = svgEl("circle", { cx: plotX(n.x), cy: plotY(n.y), r: n.team === 2 ? 2.2 : 2.8,
        fill: zipColour(n.team, n.team === 2 ? 0.55 : 0.95) });
      var ttl = svgEl("title", {});
      ttl.textContent = "zipline node " + n.node + " \u00b7 lane " + (n.lane < 0 ? "none" : n.lane) + " \u00b7 " +
        (n.team === 2 ? "neutral" : "owned by " + zipWord(n.team)) + " since " + fmt(n.t);
      dot.appendChild(ttl);
      host.appendChild(dot);
    }
  }

  function paintDemoMinions(on){
    var host = document.getElementById("gDemMinions");
    if (!host) return;
    if (!on || !DEMO.ok || !DEMO.rows || !DEMO.rows.minions || !DEMO.rows.minions.length){
      // the empty state has to be able to undo a previous frame: a match with no such family draws nothing
      if (minionSig !== "off"){ host.innerHTML = ""; minionSig = "off"; }
      return;
    }
    // ONE GAME SECOND OF GRANULARITY, because that is the artifact's own: `minions` is one row per body per second —
    // 68,085 rows over 1,994 s of a real match — so a quarter-second gate redrew the same samples four times over for no
    // new pixel: 32 rebuilds of the group per real second at 1x, against a clock that moves 8 game seconds a second.
    // At 1 Hz the same clock asks for 8 a second at 1x, half that at 0.5x, and none while the clock is paused. A seek
    // that lands between two samples still interpolates — that is minionDots' fractional case, not this gate.
    var sig = DEMO.id + "|" + Math.round(clockT) + "|" + MINION_R;
    if (sig === minionSig) return;
    var dots = minionDots(minionTracks(), clockT);
    minionSig = sig;
    PROBE_FRAME.minions++;
    PROBE_FRAME.dots += dots.length;
    /* THE DOTS ARE MOVED, NOT REMADE. Every body alive at this second used to be a fresh <circle> — up to a hundred of
       them, cleared and recreated on each game second the clock crosses, which at 1x is eight times a real second. A
       pool is grown to the widest frame the match ever has and then only its coordinates and colour are written; the
       circles a frame does not need are hidden. Nothing about the picture changes: same radius, same two colours, same
       opacity for a held position as for an interpolated one. */
    if (minionPool.length && minionPool[0].parentNode !== host) minionPool = [];   // the host was emptied elsewhere
    while (minionPool.length < dots.length){
      var made = svgEl("circle", {});
      host.appendChild(made);
      minionPool.push(made);
    }
    for (var i = 0; i < minionPool.length; i++){
      var el = minionPool[i];
      if (i >= dots.length){
        if (el.style.display !== "none") el.style.display = "none";
        continue;
      }
      var d = dots[i];
      // the two side colours the whole page uses, and the same opacity whether a dot is interpolated or held: a held
      // dot is still a real sighting, and dimming it would invent a confidence the record does not carry
      el.setAttribute("cx", plotX(d.x));
      el.setAttribute("cy", plotY(d.y));
      el.setAttribute("r", MINION_R);
      el.setAttribute("fill", d.team === 1 ? "rgba(77,127,224,.88)" : "rgba(232,146,12,.88)");
      if (el.style.display === "none") el.style.display = "";
    }
  }
  var minionPool = [];

  function paintDemo(){
    var on = DEMO.ok ? DEMO_ON : { creeps: false, boss: false, neutral: false, hp: false, minions: true, ziplines: false,
      stages: false };
    var sig = (DEMO.id || "-") + "|" + (on.creeps ? 1 : 0) + (on.boss ? 1 : 0) + (on.neutral ? 1 : 0) +
      (on.hp ? 1 : 0) + (on.minions ? 1 : 0) + (on.ziplines ? 1 : 0) + (on.stages ? 1 : 0) + "|" +
      bucketNow(30) + "|" + bucketNow(60);
    if (sig === demoSig) return;
    demoSig = sig;
    // a lane front is strictly better than one dot per side: it is only skipped when the artifact has no cells at all
    if (!paintDemoFronts(on.creeps)) paintDemoDots("gDemCreeps", "creeps", "creeps", on.creeps);
    paintDemoDots("gDemBoss", "creepsBoss", "boss", on.boss);
    paintDemoCamps(on.neutral);
    paintDemoObjectives(on.hp);
    // the one layer here that is per-second rather than per-bucket: it keeps its own signature and is also driven
    // from the marker frame, because a clock at 8x with 1 Hz samples is a slideshow at this page's paint cadence
    paintDemoMinions(on.minions);
    paintDemoZiplines(on.ziplines);
    paintDemoStages(on.stages);
  }

  /* The two blocks: team name, souls, K / D, structures standing, and six hero icons dimmed to .25 while that
     player's health sample at the time is 0. Nothing scrolls, and nothing needs the mouse: with no column hovered
     the blocks follow the playhead, at the playhead's exact second rather than the nearest column. */
  var BLOCK = { 1: { players: [], dots: [] }, 2: { players: [], dots: [] } };
  var blocksSig = "";

  function buildBlocks(){
    [1, 2].forEach(function(team){
      var host = document.getElementById("tb" + team + "Heroes");
      var list = players.filter(function(p){ return p.team === team; })
        .sort(function(a, b){ return (a.slot || 0) - (b.slot || 0); });
      BLOCK[team].players = list;
      // each icon carries its player's deaths at the clock (paintBlocks writes the number): a row of portraits that
      // also reads as the team's death list, without a second table for it
      host.innerHTML = list.map(function(p){
        var ring = ringColour(p);
        return '<span class="av' + (team === 2 ? " t2" : "") + '"' + (ring ? ' style="--ring:' + ring + '"' : "") +
          ' title="' + esc(p.name) + '">' +
          (p.icon ? '<img src="' + esc(p.icon) + '" alt="">' : initials(p.hero)) + '<em class="d"></em></span>';
      }).join("");
      BLOCK[team].dots = host.querySelectorAll(".av");
      // A portrait in the band is a player, so it behaves like every other place one is drawn: a click focuses him
      // everywhere - the map rings him, the feed keeps his rows, and the band draws his duel instead of the team lead.
      Array.prototype.forEach.call(BLOCK[team].dots, function(dot, idx){
        dot.style.cursor = "pointer";
        dot.addEventListener("click", function(ev){
          ev.stopPropagation();
          var pl = list[idx];
          if (pl) focusToggle(pl.i);
        });
      });
    });
    /* THE DOM WAS JUST REPLACED, so everything paintBlocks last wrote into it - the death count under each portrait
       and the dead/dim classes - is gone with the old nodes. Clearing its signature is what makes the next paint fill
       them again instead of deciding from a stale signature that there was nothing to write; without it the counts
       vanish on every focus click (afterFocus rebuilds the band) and on every switch click. */
    blocksSig = "";
  }

  function paintBlocks(t){
    var txt = {}, deadSigs = [];
    // deaths per slot up to the clock, once, for the icons and the selected-player dim
    var lostBy = {};
    for (var q = 0; q < deaths.length; q++){
      if (deaths[q].t > t) continue;
      lostBy[deaths[q].slot] = (lostBy[deaths[q].slot] || 0) + 1;
    }
    [1, 2].forEach(function(team){
      var b = BLOCK[team], w = 0, known = 0, kills = 0, lost = 0, fallen = 0, i;
      b.players.forEach(function(p){
        var v = worthAt(p, t);
        if (v === null) return;
        w += v; known++;
      });
      for (i = 0; i < deaths.length; i++){
        var d = deaths[i];
        if (d.t > t) continue;
        if (d.kTeam === team) kills++;
        if (d.team === team) lost++;
      }
      STRUCT_KEYS[team].forEach(function(k){
        var o = OBJ_BY_KEY[k];
        if (o && o.t <= t) fallen++;
      });
      var total = STRUCT_KEYS[team].length;
      // K / D with the letters on the numbers: kills(team 1) === deaths(team 2) at every column, so a reader
      // who sees "28 K" on the left must see "28 D" on the right, and the labels make that check possible
      // the row already says "k / d", so the figure is the pair and not a second pair of letters
      // "45 / 29" beside "kills / deaths" still made a reader count columns, and "2 / 8" said nothing at all
      txt[team] = [ known ? thousands(w) : "\u2014", kills + " \u00b7 " + lost, (total - fallen) + " of " + total ];
      var ds = "";
      b.players.forEach(function(p){
        ds += (p.hp.length && (p.hp[sampleIndex(p, t)] || 0) <= 0) ? "0" : "1";
      });
      deadSigs.push(ds);
    });
    var sig = txt[1].join("|") + "#" + txt[2].join("|") + "#" + deadSigs.join("#");
    if (sig === blocksSig) return;
    blocksSig = sig;
    [1, 2].forEach(function(team){
      document.getElementById("tb" + team + "Souls").textContent = txt[team][0];
      document.getElementById("tb" + team + "KD").textContent = txt[team][1];
      document.getElementById("tb" + team + "St").textContent = txt[team][2];
      var dots = BLOCK[team].dots, ds = deadSigs[team - 1], plist = BLOCK[team].players;
      for (var i = 0; i < dots.length; i++){
        dots[i].classList.toggle("dead", ds.charAt(i) === "0");
        var pl = plist[i], n = pl ? (lostBy[pl.slot] || 0) : 0;
        var em = dots[i].querySelector("em");
        if (em){
          em.textContent = n ? String(n) : "";
          dots[i].title = pl ? pl.name + (n ? " \u00b7 " + n + (n === 1 ? " death" : " deaths") + " by " + fmt(t)
            : " \u00b7 no deaths by " + fmt(t)) : "";
        }
        // focusing one player narrows the row to him; the rest of the block stays, dimmed, so the team is still there
        dots[i].classList.toggle("dim", sel !== null && !!pl && pl.i !== sel);
      }
    });
  }

  function buildTimeline(){
    buildBandCurve();
    buildBandMarks();
    buildStrips();
    buildAxis();
    buildBlocks();
  }

  function setHover(c){
    var cursor = document.getElementById("cursor"), dot = document.getElementById("cursordot"),
        chip = document.getElementById("chip");
    if (c < 0){
      cursor.classList.remove("on"); dot.classList.remove("on"); chip.classList.remove("on");
      hoverCol = -1;
      markStrip(-1);
      document.getElementById("colCap").textContent = "column " + (colIndexFor(clockT) + 1) + " / " + COLUMNS;
      paintBlocks(clockT);
      return;
    }
    hoverCol = c;
    markStrip(c);
    var pct = (c / (COLUMNS - 1)) * 100;
    var lead = SERIES.lead[c];
    var read = typeof lead === "number" && isFinite(lead);
    /* a did-not-read column puts the dot on the centre line and says so, instead of printing a lead */
    var y = read ? bandY(lead) : bandY(0);
    cursor.classList.add("on"); cursor.style.left = "calc(" + pct + "% - 1px)";
    dot.classList.add("on"); dot.style.left = pct + "%"; dot.style.top = y + "%";
    chip.classList.add("on"); chip.style.left = pct + "%"; chip.style.top = y + "%";
    // near the top of the band the chip would be clipped by .graph, so it drops below the dot instead
    chip.style.transform = y < 26 ? "translate(-50%,18%)" : "translate(-50%,-115%)";
    if (read){
      var sign = lead > 0 ? "+" : lead < 0 ? "\u2212" : "";
      chip.textContent = sign + thousands(Math.abs(lead)) + " souls \u00b7 " +
        SERIES.k1[c] + "-" + SERIES.k2[c] + " kills";
    } else {
      chip.textContent = "did not read \u00b7 " + SERIES.k1[c] + "-" + SERIES.k2[c] + " kills";
    }
    document.getElementById("colCap").textContent = "column " + (c + 1) + " / " + COLUMNS;
    paintBlocks(COL_T[c]);
  }

  function activeCol(){ return hoverCol >= 0 ? hoverCol : colIndexFor(clockT); }

  /* The only highlight on a strip: whatever column the pointer (or the playhead) is on. */
  function markStrip(c){
    var strips = document.getElementById("strips").children;
    for (var i = 0; i < strips.length; i++) strips[i].classList.toggle("on", i === c);
  }

  function paintTimeline(){
    var pct = (clockT / DURATION) * 100;
    document.getElementById("playhead").style.left = "calc(" + pct + "% - 1px)";
    document.getElementById("clock").textContent = fmt(clockT);
    document.getElementById("colCap").textContent = "column " + (activeCol() + 1) + " / " + COLUMNS;
    paintBlocks(hoverCol >= 0 ? COL_T[hoverCol] : clockT);
    if (VIEW === "board") paintBoardClock();
  }


  /* PROBE (frame): remove once the numbers are recorded.
     "It feels the same" is not a measurement, and the panel has no devtools. So every five seconds this says, in the one
     channel the game reads: how many full repaints ran, how long they took in total, how many times the trooper dots
     were rebuilt and how many dots they drew, and how many animation frames the page saw. `paintms` is the JS cost of
     the repaint only — if the frame count is far below 60 while the game stutters, the cost is compositing a 2560x1440
     CEF surface and not this code. The title is borrowed and handed back, as the storage probe does. */
  var PROBE_FRAME = { paints: 0, paintMs: 0, minions: 0, dots: 0, frames: 0 };
  function paintAll(){
    var t0 = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
    paintAllWork();
    PROBE_FRAME.paints++;
    PROBE_FRAME.paintMs += ((typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now()) - t0;
  }
  function paintAllWork(){
    paintHeat(); paintTrails(); paintDeaths(); paintStructures(); paintDemo(); paintMarkers();
    paintEvents(); paintNet(); paintObjectives(); paintCreeps(); paintDamage(); paintKills();
    paintActiveView();          // the scoreboard / dossier / VS numbers, in the same frame as the map
  }
  /* A PROBE IS NOT A FAULT, AND IT IS NOT FOR EVER. Every one of these lines used to carry the `2DPS-ERROR:` prefix,
     which is the channel the pak logs as a page fault — so a healthy open wrote `the page reported 2DPS-ERROR: frame
     probe …` every five seconds, and the tab in a real browser was titled the same thing. It is telemetry: it says
     `2DPS:NOTE`, the pak prints it as a note, and the two real fault reporters keep the word ERROR to themselves.
     IT ALSO STOPS. Sixty samples is five minutes of an open, which covers every moment worth measuring; a panel that
     is drawing nothing (CEF throttles a surface nobody is looking at) reports two idle samples and gives up, so a
     window left open overnight does not turn into a wall of zeroes. */
  var PROBE_LEFT = 60, PROBE_IDLE = 0;
  setInterval(function(){
    if (PROBE_LEFT <= 0) return;
    var p = PROBE_FRAME, was = "", idle = (p.paints === 0 && p.frames === 0);
    var line = "2DPS:NOTE frame probe paints=" + p.paints + " paintms=" + Math.round(p.paintMs) +
               " minionpaints=" + p.minions + " dots=" + p.dots + " frames=" + p.frames;
    p.paints = 0; p.paintMs = 0; p.minions = 0; p.dots = 0; p.frames = 0;
    if (idle){
      if (++PROBE_IDLE >= 2){ PROBE_LEFT = 0; return; }
    } else PROBE_IDLE = 0;
    PROBE_LEFT--;
    try { was = String(document.title || ""); } catch (e) { was = ""; }
    try { document.title = line; } catch (e) { /* the document is the casualty */ }
    if (was.indexOf("2DPS:MATCH") === 0 || was.indexOf("2DPS:CLOSE") === 0 ||
        was.indexOf("2DPS:WANT:") === 0){
      setTimeout(function(){ try { document.title = was; } catch (e) {} }, 100);
    }
  }, 5000);

  /* ---------------- clock ---------------- */
  /* A BOARD OR RECORD LANDED AND NO FRAME HAS PAINTED IT YET. The clock's gate below (`playing && DURATION`) is
     right for playback and wrong for a landing: a board delivered over the fragment, a graph series the pak
     streams, or a record the box finishes can arrive on a page that is paused — or on a match whose duration is
     still 0 — and the old chain then either never ran (paused, nothing armed) or ran at 60 fps painting nothing
     (`playing` true with `DURATION` 0 arms the chain but closes the gate: the measured `paints=0 frames=300`).
     This flag is set by the landing paths and consumed here, outside the clock's gate, so the first paint after a
     landing happens exactly once, whatever the clock is doing. */
  var PAINT_DUE = false;
  function tick(ts){
    LOOP.frames++;
    PROBE_FRAME.frames++;
    /* IS THE PAGE SMOOTH YET? Twenty-four frames in a row inside 17.5 ms is ~57 fps, which is this panel's refresh rate,
       so the sheet has done its job and stops being the thing between the reader and the map. A long frame resets the
       run: a single hitch during the warm-up must not count as smooth. */
    if (veilUp){
      var vms = veilRaf.last ? (ts - veilRaf.last) : 0;
      veilRaf.last = ts;
      /* HAS THE PAGE BEHIND THE SHEET ANYTHING TO SHOW YET? Counted on consecutive frames, because the sheet may only be
         lifted one frame after the last empty container filled — that frame is what painted it. */
      if (!contentMissing().length) CONTENT_PAINT.frames++;
      else CONTENT_PAINT.frames = 0;
      if (vms > 0){
        veilRaf.run = vms <= VEIL_SMOOTH_MS ? veilRaf.run + 1 : 0;
        // a rolling second of frame times, so "smooth" is an average and not one lucky burst
        veilRaf.frames.push(vms); veilRaf.sum += vms;
        if (veilRaf.frames.length > 60) veilRaf.sum -= veilRaf.frames.shift();
        var avg = veilRaf.sum / veilRaf.frames.length;
        /* loaded AND smooth, or the ceiling. The page's own frames cannot see the engine's stutter — measured: the page
           held 53-60 fps while the game sat at 12-16 — so "smooth" is the weaker of the two conditions and the floor is
           what keeps the sheet up through the first seconds of it. */
        if (VEIL_EASE && veilWarmDone() && CONTENT_PAINT.frames >= 1 && veilRaf.run >= VEIL_SMOOTH_RUN &&
            veilRaf.frames.length >= 60 && avg <= VEIL_SMOOTH_MS &&
            (Date.now() - veilShownAt) >= VEIL_MIN_MS) veilOpen();
      }
    } else if (veilRaf.last || veilRaf.run || veilRaf.frames.length){
      veilRaf.last = 0; veilRaf.run = 0; veilRaf.frames.length = 0; veilRaf.sum = 0;
    }
    var mine = LOOP.gen;                        // the generation this callback belongs to
    if (!last) last = ts;
    var dt = (ts - last) / 1000; last = ts;
    if (mine === LOOP.gen && playing && DURATION){
      clockT += dt * speed * 8;
      if (clockT >= DURATION){
        clockT = DURATION; playing = false;
        var b = document.getElementById("btnPlay"); b.classList.remove("on"); b.textContent = "Play";
      }
      paintTimeline();
      paintMarkers();
      // the minion dots are the one overlay sampled finer than the bucket families, and it sits on its own signature:
      // the call is a no-op unless the layer is on and the GAME SECOND it was last drawn at has changed, which is the
      // resolution of the artifact itself (one row per body per second)
      if (DEMO_ON.minions) paintDemoMinions(true);
      if (DEMO_ON.ziplines) paintDemoZiplines(true);
      /* the four dm4 families are 1 Hz samples too (the idol's trail moves every second), so they are driven from this
         frame rather than only from the bucket gate in paintDemo — on their own signature, one rebuild per game second */
      if (DEMO_ON.stages) paintDemoStages(true);
      if (DEMO_ON.fow) paintFow(true);
      if (Math.floor(clockT) % 2 === 0) paintAll();
    }
    /* THE LANDING'S FIRST PAINT, OUTSIDE THE CLOCK'S GATE. paintAllWork skips the board (paintActiveView returns
       early for it), so the board tab is re-rendered here too — the same trio startLoad paints with. */
    if (mine === LOOP.gen && PAINT_DUE){
      PAINT_DUE = false;
      paintAll(); paintStats();
      if (VIEW === "board") renderBoard();
    }
    /* NOTHING MOVING MEANS NO FRAMES. A paused clock used to keep the chain alive at 60 Hz, which asks CEF to composite a
       2560x1440 surface sixty times a second to show the same picture — work the game pays for. The chain is armed only
       when it has something to animate: the clock playing (and a duration to play — `playing` with `DURATION` 0 used to
       arm the chain while the gate above stayed shut, which is the zero-paint spin), a versus sheet that is sampling the
       page to decide when to open (see veilShow), or one landing paint still due. Everything a reader does to a paused
       page — seek, hover, a layer switch — paints directly in its own handler, so no frame is needed for it. */
    if (mine === LOOP.gen){
      LOOP.raf = ((playing && DURATION) || veilUp || PAINT_DUE) ? requestAnimationFrame(tick) : 0;
    }
  }

  /* ---------------- controls ---------------- */
  function togglePlay(){
    /* A PRESS AT THE END IS A REQUEST TO WATCH IT, not to sit at the last frame: the clock goes back to 00:00 first.
       Half a second of slack, because a drag to the right edge lands at duration - 1 sample. */
    if (!playing && DURATION > 1 && clockT >= DURATION - 0.5) seekTo(0);
    playing = !playing;
    var b = document.getElementById("btnPlay");
    b.classList.toggle("on", playing);
    b.textContent = playing ? "Pause" : "Play";
    if (playing) restartLoop();       // the chain is only armed when there is something to animate
  }
  document.getElementById("btnPlay").addEventListener("click", togglePlay);
  document.getElementById("btnPrev").addEventListener("click", function(){ seekTo(clockT - 30); });
  document.getElementById("btnNext").addEventListener("click", function(){ seekTo(clockT + 30); });
  document.getElementById("speed").addEventListener("change", function(){ speed = Number(this.value); });

  /* ---------------- the band is a transport, not a picture ----------------
     ONE clock and ONE seek. setClock moves the time; seekTo moves it and repaints. The band's press, its drag, its
     keyboard, the Events rows, the step buttons and the hash all call these, so there is no second time source that
     can disagree with the first. The columns are computed from the pointer's x and the band's own rect — the strips
     are decoration with pointer-events off, so they cannot swallow a press. */
  var band = document.getElementById("graph"), bandDrag = false;

  function setClock(t){
    clockT = Math.max(0, Math.min(DURATION, Number(t) || 0));
    playing = false;
    var b = document.getElementById("btnPlay");
    if (b){ b.classList.remove("on"); b.textContent = "Play"; }
  }
  function seekTo(t){ setClock(t); paintTimeline(); paintAll(); }

  function bandFraction(clientX){
    var r = band.getBoundingClientRect();
    if (!r.width) return 0;
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width));
  }
  function colAtX(clientX){ return Math.round(bandFraction(clientX) * (COLUMNS - 1)); }
  function tAtX(clientX){ return bandFraction(clientX) * DURATION; }

  /* THE COLUMN UNDER THE CURSOR, FROM THE ENGINE'S OWN HIT TEST (the pointer-space fix). bandFraction above mixes
     the event's clientX with the band's getBoundingClientRect — two coordinate spaces that agree in a current
     desktop browser but can disagree inside the game's CEF panel, where .wrap carries a CSS zoom (the panel
     reports 1518px wide, so zoom:1.28 applies; replay.css). When they disagree the fraction inflates and the
     hover chip, the cursor ring and the seek all land to the RIGHT of the pointer — the owner's report. The
     engine's hit test has no such ambiguity: the element an event targets IS the element under the cursor, in
     every engine, zoomed or not. The column strips are the hit targets now (replay.css), so the column is read
     from the strip the event landed on; elementFromPoint is the second opinion for captured drags, which
     retarget every move to the band itself. The clientX math stays as the fallback (over a bookmark, past the
     last strip, or anywhere no strip was hit) and as the within-column fine position for the seek. */
  function stripColOf(el){
    var strips = document.getElementById("strips");
    while (el && el !== strips){
      if (el.parentNode === strips && el.dataset && el.dataset.c !== undefined) return el;
      el = el.parentNode;
    }
    return null;
  }
  function bandStripFromEvent(ev){
    var s = stripColOf(ev.target);
    if (s) return s;
    if (document.elementFromPoint){
      /* a captured drag retargets every move to the band itself: ask the document what is under the pointer.
         (If clientX itself were the broken quantity this would name the wrong element — the one-shot probe below
         records both sides, so the next in-game session settles which space is off.) */
      var under = null;
      try { under = document.elementFromPoint(ev.clientX, ev.clientY); } catch (e) { under = null; }
      if (under) s = stripColOf(under);
    }
    return s;
  }
  /* THE SEEK, CLAMPED TO THE STRIP THE ENGINE SAYS THE CURSOR IS OVER. The clamp span is read from the strip's own
     layout box as a ratio of the strips row — layout-local quantities, so the ratio is invariant to zoom and to
     any viewport scaling. On a desktop browser the clientX math already lands inside that box wherever a strip
     was hit, so the clamp is a no-op and the scrub is identical to before; where the spaces have diverged it
     keeps the seek inside the column under the pointer instead of jumping right with the inflated fraction. */
  function bandSeekTime(ev, strip){
    var t = tAtX(ev.clientX);
    if (!strip) return t;
    var row = document.getElementById("strips");
    var w = row ? row.clientWidth : 0;
    if (!w) return t;
    var lo = strip.offsetLeft / w, hi = (strip.offsetLeft + strip.offsetWidth) / w;
    return Math.max(lo * DURATION, Math.min(hi * DURATION, t));
  }
  /* PROBE (pointer space): remove once the numbers are recorded. The owner's report — the timeline hover readout
     sits to the right of the cursor in the game's panel — is a coordinate-space question, and the panel has no
     devtools. The first pointer move over the band writes one title line with every number that decides it: the
     event's clientX and offsetX, the element the engine hit-tested, the band's rect against its layout width
     (their ratio is the zoom adjustment, if any), what elementFromPoint names under the same clientX (if that is
     a different element than the event target, clientX itself lives in a different space than the hit test), the
     viewport, the dpr, and whether the zoom media query is active. Borrowed and handed back like the other probes. */
  var bandProbeDone = false;
  function bandProbe(ev){
    if (bandProbeDone) return;
    bandProbeDone = true;
    try {
      var r = band.getBoundingClientRect();
      var under = document.elementFromPoint ? document.elementFromPoint(ev.clientX, ev.clientY) : null;
      var name = function(el){ return el ? (el.id || el.getAttribute("class") || el.tagName) : "null"; };
      noteLine("band probe clientX=" + Math.round(ev.clientX) + " offsetX=" + Math.round(ev.offsetX) +
        " target=" + name(ev.target) + " efp=" + name(under) +
        " rect=" + Math.round(r.left) + "+" + Math.round(r.width) + " layoutW=" + band.offsetWidth +
        " win=" + window.innerWidth + "x" + window.innerHeight + " dpr=" + window.devicePixelRatio +
        " zoom=" + (window.matchMedia && window.matchMedia("(min-width:1440px)").matches ? "1.28" :
          (window.matchMedia && window.matchMedia("(min-width:1200px)").matches ? "1.16" : "1")));
    } catch (e) { /* the probe is a nicety, not the mechanism */ }
  }

  function bandPress(ev){
    bandDrag = true;
    if (band.setPointerCapture && ev.pointerId !== undefined){
      try { band.setPointerCapture(ev.pointerId); } catch (e) { /* capture is a nicety, not the mechanism */ }
    }
    var strip = bandStripFromEvent(ev);
    setHover(strip ? Number(strip.dataset.c) : colAtX(ev.clientX));
    seekTo(bandSeekTime(ev, strip));
  }
  // one handler for hover and for drag: the press starts the scrub, pointer capture keeps it alive outside the band
  function bandMove(ev){
    if (!ev || ev.clientX === undefined) return;
    bandProbe(ev);
    var strip = bandStripFromEvent(ev);
    setHover(strip ? Number(strip.dataset.c) : colAtX(ev.clientX));
    if (bandDrag) seekTo(bandSeekTime(ev, strip));
  }
  function bandRelease(){ bandDrag = false; }

  band.addEventListener("pointerdown", bandPress);
  band.addEventListener("pointermove", bandMove);
  band.addEventListener("pointerup", bandRelease);
  band.addEventListener("pointercancel", bandRelease);
  band.addEventListener("mousedown", bandPress);        // hosts that synthesise mouse events only
  band.addEventListener("mousemove", bandMove);
  band.addEventListener("mouseup", bandRelease);
  band.addEventListener("mouseleave", function(){ bandRelease(); setHover(-1); });
  band.addEventListener("click", function(ev){ seekTo(bandSeekTime(ev, bandStripFromEvent(ev))); });
  window.addEventListener("pointerup", bandRelease);
  window.addEventListener("mouseup", bandRelease);

  /* Heat is a map layer, and the Display menu is where layers live: this function is the only way it is turned on or
     off, so the switch in Overlays and the layer itself can never disagree. The timeline header's own Heat button was
     the second control for the same thing, which is the redundancy the owner kept noticing; it is gone. */
  function setHeat(on){
    heatOn = on;
    document.getElementById("menuHeat").classList.toggle("on", on);
    // the key goes with the layer: a ramp printed under the map while nothing on the map is shaded is a legend for
    // a layer that is not on, and it was on every tab because the dock keeps the legend
    var key = document.getElementById("legendHeat");
    if (key) key.classList.toggle("off", !on);
    heatSig = ""; paintHeat();
  }
  document.getElementById("menuHeat").addEventListener("click", function(){ setHeat(!heatOn); });

  /* menu */
  var menu = document.getElementById("menu");
  // one delegated write per interaction: whatever row was clicked, if it changed a map setting it is remembered. Deferred
  // by a macrotask so the row's own handler has already run and the DOM says what the reader now sees.
  menu.addEventListener("click", function(){ setTimeout(uixSave, 0); });
  document.getElementById("btnMenu").addEventListener("click", function(ev){
    ev.stopPropagation();
    hubOpen(false);                       // one popover at a time: the panel takes over from the menu that opened it
    menu.classList.toggle("on");
    this.classList.toggle("on", menu.classList.contains("on"));
    if (menu.classList.contains("on")) selectCal(CAL_SEL || "s");
  });
  document.getElementById("menuX").addEventListener("click", function(){ menu.classList.remove("on"); document.getElementById("btnMenu").classList.remove("on"); });

  /* ---------------- the header's one menu ----------------
     At 2048 wide the header carried brand + match + source + three team-filter buttons + six view buttons + Settings +
     Notes + Close on one line, and the last of them fell off the panel. What is left is what the page IS (the title),
     what you switch BETWEEN (the five views) and the way out; everything you open occasionally is behind this button.

     Two rules, because a menu is where a control goes to be forgotten:
       · NO VIEW LIVES ONLY IN HERE. The Career row calls the same setView() the header buttons call — through the same
         delegated selector they use — so the hash, the header, `.wrap[data-view]` and the panel cannot disagree, and
         `#v=season` opens nothing this menu cannot also reach.
       · IT OPENS SAYING WHAT IS TRUE. syncHub() reads live state (VIEW, teamFilter, the notes drawer, the settings
         panel) every time it opens and after every view change, so a mark can never be stale. */
  var hub = document.getElementById("hub"), btnHub = document.getElementById("btnHub"),
      hubWrap = document.getElementById("hubWrap");
  function hubIsOpen(){ return !!(hub && hub.classList.contains("on")); }
  function hubOpen(on){
    if (!hub) return;
    hub.classList.toggle("on", !!on);
    if (btnHub){
      btnHub.setAttribute("aria-expanded", on ? "true" : "false");
      btnHub.classList.toggle("on", !!on);
    }
    if (on){
      // ONE POPOVER AT A TIME, both ways round: the settings panel is anchored in the same wrap, so opening the menu
      // over it would stack two panels in one place
      var panel = document.getElementById("menu"), setBtn = document.getElementById("btnMenu");
      if (panel && panel.classList.contains("on")){
        panel.classList.remove("on");
        if (setBtn) setBtn.classList.remove("on");
      }
      syncHub();
    }
  }
  function syncHub(){
    if (!hub) return;
    Array.prototype.forEach.call(hub.querySelectorAll("[data-v]"), function(b){
      b.classList.toggle("on", b.getAttribute("data-v") === VIEW);
    });
    // the filter is one set of buttons whether the menu is open or shut, but its mark is written here as well so a
    // filter changed by any other path still reads correctly the next time the menu opens
    Array.prototype.forEach.call(hub.querySelectorAll(".filt button"), function(b){
      b.classList.toggle("on", Number(b.getAttribute("data-t")) === teamFilter);
    });
    // the Notes row carries state because the drawer can be open behind the menu. The Settings row does not: opening
    // this menu closes that panel (they share one anchor), so a mark for it could never be true, and a control that
    // pretends to be a state when it is an action is worse than a plain one.
    var notes = document.getElementById("btnNotes"), drawer = document.getElementById("drawer");
    if (notes && drawer) notes.classList.toggle("on", drawer.classList.contains("on"));
  }
  if (btnHub) btnHub.addEventListener("click", function(ev){
    ev.stopPropagation();
    hubOpen(!hubIsOpen());
  });
  // a click anywhere outside the wrap closes it: the same rule the settings panel and the scoreboard's menu follow
  document.addEventListener("click", function(ev){
    if (!hubIsOpen()) return;
    if (hubWrap && hubWrap.contains(ev.target)) return;   // a row inside decides for itself what happens next
    hubOpen(false);
  });
  syncHub();
  document.addEventListener("click", function(ev){
    if (!menu.classList.contains("on")) return;
    if (menu.contains(ev.target) || ev.target.id === "btnMenu") return;
    menu.classList.remove("on"); document.getElementById("btnMenu").classList.remove("on");
  });

  // "tunnels" is not a layer any more. #gTunnels is the design's schematic placeholder and stays hidden; the real
  // tunnel render is a MODE over the base art, below.
  var LAYERS = { camps:"gCamps", trails:"gTrails", deaths:"gDeaths", season:"gSeason" };
  Array.prototype.forEach.call(document.querySelectorAll(".sw[data-layer]"), function(sw){
    sw.addEventListener("click", function(){
      var on = sw.classList.toggle("on");
      var g = document.getElementById(LAYERS[sw.dataset.layer]);
      if (g) g.style.display = on ? "" : "none";
      if (sw.dataset.layer === "trails" || sw.dataset.layer === "deaths") paintAll();
      // the camps key is a legend for a layer: it appears with the dots and leaves with them
      if (sw.dataset.layer === "camps") paintCampKey();
      // the season layer is the whole tier's deaths, fetched the first time it is asked for and then kept
      if (sw.dataset.layer === "season"){ if (on) seasonEnsure(); else paintSeason(); }
    });
  });
  /* Tunnels and rat holes are a MODE, not an overlay: /v1/assets/map publishes mid_tunnels and rat_tunnels as full
     second renders of the same city, so stacking one over the base is two maps on top of each other. The chosen
     render goes to full strength and the base dims out of its way; the two are exclusive because a player tunnel
     network and a rat network over the same city cannot both be the map. */
  var artMode = "";
  function setArtMode(mode){
    artMode = mode || "";
    setArt("artBase", null, artMode === "tunnels" ? 0.25 : artMode === "rats" ? 0.35 : 1);
    setArt("artTunnels", null, artMode === "tunnels" ? 0.95 : 0);
    setArt("artRats", null, artMode === "rats" ? 0.90 : 0);
    Array.prototype.forEach.call(document.querySelectorAll(".sw[data-mode]"), function(sw){
      sw.classList.toggle("on", sw.dataset.mode === artMode);
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll(".sw[data-mode]"), function(sw){
    sw.addEventListener("click", function(){
      setArtMode(artMode === sw.dataset.mode ? "" : sw.dataset.mode);
    });
  });

  /* ---------------- the art-vs-grid calibration ----------------
     /v1/assets/map publishes left_relative/top_relative, the markers are drawn at exactly those numbers, and the map
     art underneath them is a PNG whose city, lane by lane, is a pixel or two off that grid. Which way, and by how
     much, nobody has proved: a brightness fit against 3 900 path samples scored better on random rotations than on
     the real one, so there is no transform here to bake and no automatic correction of any kind. What this is, is a
     pair of nudges the owner can settle by eye and read out — two numbers, applied to what the page DRAWS, never to
     the art it draws on.

     Two independent pairs, and they COMPOSE: "structures" moves the structure crosses on their own, "all ink" moves
     every layer the page draws (trails, deaths, structures, ziplines, camps, objectives, heat, the marker host and
     the ping host) as one. A structure therefore sits at structures + all ink, computed once into a single
     translate — never two translates over each other.

     Units are the plot's own 0..1000 grid, the same units left_relative is expressed in: 1 unit = 0.1% of the plot,
     which is the same for the SVG's 1000-unit viewBox and for the HTML overlays' percentage positions. That is why
     one pair of numbers can move both without them drifting apart. */
  /* THE SHIPPED OFFSET IS GONE, AND THE TWO FRAMES ARE NOW ONE. What was baked here as +54 / +50 was the artifact
     frame's own displacement in plot units (1075.394 / 21.504 = 50.01 and 1075.188 / 21.504 = 50.00), and it was only
     ever right for `objective_positions` — the one table in `/v1/assets/map` that is written in the artifact frame. The
     other two are already world: `neutral_camps` matches the converted artifact rows to 165 units and `zipline_paths`
     to 63, while `objective_positions` matched the raw ones to 40. Applying one nudge to "the structures and the camps
     together" therefore had to be wrong for one of them, which is why the camps read as off.
     So the conversion moved to where the data is: `assetToWorld()` shifts the one table once at load, `demoToWorld()`
     shifts every artifact row once at decode, and everything on the page is in world coordinates and the art's own
     frame. The distances that proved it: a published tower to its published cable is 1 121 units unshifted and 67 with
     the conversion; the page's drawn path point against the game's own coordinate for all 85 deaths is a median
     2.70/1000 of the map, and 70.39 with the artifact conversion disabled.
     The two Calibrate rows remain as nudges ON TOP of this, and 0/0 there means "as converted". */
  var CAL_BAKED = { a: { dx: 0, dy: 0 }, s: { dx: 0, dy: 0 } };
  var CAL_VERSION = 3;
  var CAL = { s: { dx: 0, dy: 0 }, a: { dx: 0, dy: 0 }, bright: false };
  var CAL_SEL = "s", CAL_RANGE = 60;
  // The map can be turned to put your side at the bottom. It is a property of the view, so it lives with the other
  // view state in ps2d:cal; the default is off, and nothing in the payload can set it (no field names the viewer).
  var FLIP = false;

  var CAL_GROUPS = ["gTrails", "gDeaths", "gZiplines", "gCamps", "gObjectives", "gHeat",
    "gDemCreeps", "gDemBoss", "gDemNeutral", "gDemMinions", "gDemZips", "gDemObj", "gDemFow"];

  function calLoad(){
    var saved = cacheGet(CACHE_PREFIX + "cal", Infinity);
    if (!saved) return;
    /* A nudge stored before the offset was baked has no meaning against it: his browser carries s 54/50, and on top of
       a baked 54/50 that would draw the structures at 108/100. A pre-version entry is therefore DISCARDED rather than
       subtracted — silently rewriting somebody's numbers is worse than starting them at zero — and only the two
       switches it carries survive, because a flip and a brightening are not nudges. What an old entry now sees: 0 / 0
       in both rows, with the shipped offset applied once. */
    if (saved.v !== CAL_VERSION){
      CAL.bright = !!saved.bright;
      FLIP = !!saved.flip;
      return;
    }
    ["s", "a"].forEach(function(k){
      var v = saved[k];
      if (!v) return;
      CAL[k].dx = Math.max(-CAL_RANGE, Math.min(CAL_RANGE, Math.round(Number(v.dx) || 0)));
      CAL[k].dy = Math.max(-CAL_RANGE, Math.min(CAL_RANGE, Math.round(Number(v.dy) || 0)));
    });
    CAL.bright = !!saved.bright;
    FLIP = !!saved.flip;
  }
  function calSave(){ cachePut(CACHE_PREFIX + "cal", { v: CAL_VERSION, s: CAL.s, a: CAL.a, bright: CAL.bright, flip: FLIP }); }

  function calSvg(el, dx, dy){
    if (!el) return;
    if (!dx && !dy) el.removeAttribute("transform");
    else el.setAttribute("transform", "translate(" + dx + " " + dy + ")");
  }
  /* The SVG ink is nudged inside the rotated view, the HTML overlays are nudged on screen, so with the map turned
     the same plot-unit nudge has to be mirrored for the overlays or the two would drift apart by 2 * the nudge.
     The numbers stay in plot units on both sides; only the screen direction changes with the flip. */
  function calHtml(el, dx, dy){
    if (!el) return;
    var sx = FLIP ? -dx : dx, sy = FLIP ? -dy : dy;
    el.style.transform = (sx || sy) ? "translate(" + (sx * 0.1) + "%, " + (sy * 0.1) + "%)" : "";
  }
  function applyCal(){
    var a = CAL.a, st = CAL.s, i;
    var adx = a.dx + CAL_BAKED.a.dx, ady = a.dy + CAL_BAKED.a.dy;
    for (i = 0; i < CAL_GROUPS.length; i++) calSvg(document.getElementById(CAL_GROUPS[i]), adx, ady);
    // the asset's own table — structures and the camps beside them — carries the shipped offset plus all-ink plus its
    // own nudge, in ONE transform, so the three compose and never overwrite each other
    var tdx = adx + st.dx + CAL_BAKED.s.dx, tdy = ady + st.dy + CAL_BAKED.s.dy;
    calSvg(document.getElementById("gStructures"), tdx, tdy);
    calHtml(document.getElementById("markers"), adx, ady);
    calHtml(document.getElementById("pings"), adx, ady);
    var arts = ["artBase", "artTunnels", "artRats"];
    for (i = 0; i < arts.length; i++){
      var im = document.getElementById(arts[i]);
      if (im) im.classList.toggle("bright", !!CAL.bright);
    }
    var sw = document.getElementById("swBright");
    if (sw) sw.classList.toggle("on", !!CAL.bright);
  }

  function signed(n){ return (n > 0 ? "+" : "") + n; }
  /* ---------------- the menu, scoped to the tab ----------------
     Twenty rows in one list is a wall, and most of them belong to one pane: the art, the overlays, the trail widths and
     the four demo layers are the map's business and read as noise while you are looking at a scoreboard. A group
     declares its scope with data-set, and the menu shows the groups that belong to the open tab plus the ones that
     belong to every tab. "Show all" is the way back to the whole list, and it is remembered. */
  var SCOPE_KEY = CACHE_PREFIX + "scopeset";
  function menuScopeAll(){ return qRead(SCOPE_KEY) === "all"; }
  function paintMenuScope(){
    var all = menuScopeAll(), m = document.getElementById("menu");
    if (!m) return;
    // a tab may own a group of its own: the map owns the art and the overlays, the career owns what only a career has
    var scope = VIEW === "map" ? "map" : VIEW === "season" ? "season" : "data";
    Array.prototype.forEach.call(m.querySelectorAll("[data-set]"), function(el){
      var set = el.getAttribute("data-set");
      // "data" settings are every tab's business; everything else is its own tab's
      var show = all || set === "data" || set === scope;
      el.style.display = show ? "" : "none";
    });
    var b = document.getElementById("menuScope");
    if (b){
      b.textContent = all ? "Fit to tab" : "Show all";
      b.title = all ? "Show only the settings that belong to the open tab" :
        "Settings are grouped by the tab they belong to. This shows every group, whichever tab is open.";
    }
  }
  (function(){
    var b = document.getElementById("menuScope");
    if (b) b.addEventListener("click", function(ev){
      ev.stopPropagation();
      qStore(SCOPE_KEY, menuScopeAll() ? "tab" : "all");
      paintMenuScope();
    });
  })();

  function renderCal(){
    Array.prototype.forEach.call(document.querySelectorAll(".calrow"), function(row){
      var which = row.getAttribute("data-cal"), o = CAL[which];
      Array.prototype.forEach.call(row.querySelectorAll(".step.cal"), function(grp){
        var axis = grp.getAttribute("data-k"), b = grp.querySelector("b");
        if (b) b.textContent = axis + " " + signed(o[axis]);
      });
      row.classList.toggle("calsel", which === CAL_SEL);
    });
    var note = document.getElementById("calNote");
    if (note){
      // the two live numbers only: the shipped offset they sit on top of is in the row's title, not in this line
      note.textContent = "structures dx " + CAL.s.dx + " dy " + CAL.s.dy +
        " \u00b7 all ink dx " + CAL.a.dx + " dy " + CAL.a.dy;
    }
  }

  function nudgeCal(which, axis, delta){
    if (!CAL[which]) return;
    var o = CAL[which];
    o[axis] = Math.max(-CAL_RANGE, Math.min(CAL_RANGE, o[axis] + delta));
    applyCal(); renderCal(); calSave();
  }
  function selectCal(which){
    CAL_SEL = which;
    renderCal();
  }
  function resetCal(){
    CAL.s = { dx: 0, dy: 0 };
    CAL.a = { dx: 0, dy: 0 };
    applyCal(); renderCal(); calSave();
  }

  Array.prototype.forEach.call(document.querySelectorAll(".calrow"), function(row){
    var which = row.getAttribute("data-cal");
    row.addEventListener("click", function(){ selectCal(which); });     // the label selects the row
    Array.prototype.forEach.call(row.querySelectorAll(".step.cal"), function(grp){
      var axis = grp.getAttribute("data-k");
      Array.prototype.forEach.call(grp.querySelectorAll("button[data-d]"), function(btn){
        btn.addEventListener("click", function(ev){
          ev.stopPropagation();                                           // a step is not a selection
          selectCal(which);
          nudgeCal(which, axis, Number(btn.getAttribute("data-d")));
        });
      });
    });
  });
  /* ---------------- the Demo group ----------------
     One switch per family, over data that only exists when the companion answered. When it did not — or when the index
     arrived without that one family — the row goes .locked and its switch goes disabled rather than disappearing: a
     group that is absent reads as a bug, a group that says why it cannot work reads as a decision. */
  /* ONE SWITCH, FOUR FAMILIES. `stages` is the Golden Idol's carrier, the rifts, the breakables and the shrines: four
     layers that answer the same question (what is on the map that a player fights over), so they are one control rather
     than four. It defaults OFF in DEMO_WANT above, and `demoWanted` keeps all four off the wire until it is on. */
  var DEMO_KEY_FAM = { creeps: ["creeps", "creepCells"], boss: ["creepsBoss"], neutral: ["neutrals"],
    hp: ["objectives"], minions: ["minions"], ziplines: ["ziplines"], fow: ["fow"],
    stages: ["urn", "rift", "breakables", "sinnersSacrifice"] };
  /* WHICH FAMILY IS BEHIND WHICH SWITCH, built back from the table above so the two cannot drift. */
  function demoFamilyKey(id){
    var keys = Object.keys(DEMO_KEY_FAM);
    for (var i = 0; i < keys.length; i++) if (DEMO_KEY_FAM[keys[i]].indexOf(id) >= 0) return keys[i];
    return "";
  }
  /* FAMILIES THAT ARE NOT FETCHED UNTIL THEIR SWITCH IS ON. `minions` was the first (1.3 MB for a layer of dots); the
     four dm4 families are the next (2 181 + 22 507 + 3 034 + 8 053 bytes in the fixture, small but still four requests
     nobody asked for). Every other layer keeps the behaviour it has always had — fetched, renamed by the index, drawn
     when its switch is on — because changing that was not asked for and B.1's rule was about the two heavy ones. */
  var DEMO_GATED = { minions: true, urn: true, rift: true, breakables: true, sinnersSacrifice: true };
  function renderDemoMenu(){
    var rows = document.querySelectorAll(".mrow[data-demo-row]"), i;
    /* AVAILABILITY, THEN INTENT, THEN THE KNOB — in that order, and the intent is never overwritten by a miss. The
       switch and its legend key follow DEMO_ON, which demoApplyOn() has just computed from both. */
    demoApplyOn();
    for (i = 0; i < rows.length; i++){
      var sw = rows[i].querySelector(".sw");
      var key = sw ? sw.getAttribute("data-demo") : "";
      var have = demoHas(key);
      /* A FAMILY THAT HAS NOT BEEN ASKED FOR IS NOT A FAMILY THIS MATCH LACKS. `minions` is 1.3 MB and is fetched only
         when this switch is on, so at first paint `demoHas("minions")` is false for a match whose index lists it — and
         locking the row would make a lazy layer unreachable, which is how a saving becomes a missing feature. So the
         lock follows demoDeferred(): listed but not in hand is pressable, absent is not. */
      var deferred = demoDeferred(key);
      rows[i].classList.toggle("locked", !have && !deferred);
      if (sw){
        sw.disabled = !have && !deferred;
        /* THE KNOB FOLLOWS THE INTENT WHILE THE FILE IS ON ITS WAY. DEMO_ON is "arrived", and a switch that stayed off
           for the second or two a 1.3 MB family takes to land would read as a press that did nothing. Once the rows are
           here the two agree, because DEMO_ON = WANT ∩ arrived. */
        sw.classList.toggle("on", deferred && !have ? !!DEMO_WANT[key] : !!DEMO_ON[key]);
        /* THE ROW SAYS WHAT PRESSING IT COSTS, so the wait is a wait rather than a fault. The row's own sentence is
           kept (drawn from the markup) and the lazy one appended once, then put back when the family lands — the menu
           is rebuilt on every layer change and a sentence that accumulated per rebuild would read as a fault itself. */
        if (deferred && !have){
          if (rows[i].getAttribute("data-lazy") !== "1"){
            rows[i].setAttribute("data-t0", String(rows[i].getAttribute("title") || ""));
            rows[i].setAttribute("data-lazy", "1");
            rows[i].title = String(rows[i].getAttribute("data-t0")) + " Not downloaded yet: this match's replay lists " +
              "it, and switching it on reads it now" + (key === "minions" ? " (1.3 MB of the match)" : "") + ".";
          }
        } else if (rows[i].getAttribute("data-lazy") === "1"){
          rows[i].title = String(rows[i].getAttribute("data-t0") || "");
          rows[i].removeAttribute("data-t0");
          rows[i].removeAttribute("data-lazy");
        }
      }
      if (key === "minions"){
        var lk = document.getElementById("legendMinions");
        if (lk) lk.classList.toggle("off", !DEMO_ON.minions);
        minionSig = "";
      }
      if (key === "ziplines"){
        var zk = document.getElementById("legendZips");
        if (zk) zk.classList.toggle("off", !DEMO_ON.ziplines);
        zipSig = "";
      }
    }
    // the provider button is offered only when there is nothing on disk: with the rows loaded it is not rendered at all
    var fetchRow = document.getElementById("demoFetchRow");
    if (fetchRow){
      fetchRow.style.display = DEMO.ok ? "none" : "";
      if (!DEMO.ok && !document.getElementById("btnDemoFetch").textContent.trim())
        document.getElementById("btnDemoFetch").textContent = "fetch demo";
    }
    var note = document.getElementById("demoNote");
    if (!note) return;
    var gateNote = companionGate();
    // WHICH SOURCE THIS GROUP IS TALKING ABOUT. With files picked for this match the rows are already in memory, so
    // "needs the local companion" over decoded data would be a lie about a working page — and a set picked for a
    // DIFFERENT match is worth naming, because that is the one confusion this source can cause.
    var fromFiles = !!DEMO.id && (filesHave(DEMO.id) || DEMO.why === "files");
    // the archive is a source in its own right, and the group's sentence has to name it: "needs the local companion"
    // over rows the archive served would tell a reader to install something they do not need
    var fromStore = DEMO.why === "archive";
    var other = (FILES.ok && !fromFiles) ? FILES.mid : "";
    var head = fromFiles
      ? "Read from the files you picked: demo.json and its parquet artifacts, in this tab's memory only."
      : fromStore
      ? "Read from the public archive: demo.json and its parquet artifacts over https, with no key and no install."
      : "Needs a source that holds this match's replay: the local companion, a picked file set, or the public archive " +
        "\u2014 api.deadlock-api.com has no route for these families.";
    if (!DEMO.ok){
      // A MATCH THAT IS BEING PREPARED IS NOT A MATCH WITHOUT A REPLAY. The companion said `fetching` on the trigger,
      // so these four layers are late rather than absent, and a reader told the difference waits instead of concluding
      // the mod is broken.
      if (LOCAL.ok && LOCAL.state === "fetching"){
        menuStat(note, "This match is being prepared: the companion is fetching its replay now \u2014 a 200\u2013400 MB " +
          "download and a few seconds of parsing, about a minute in all. The map, the board and the events above are " +
          "already drawn from the match record; these four layers arrive with the replay, and this page re-reads once " +
          "by itself in 45 seconds. " + (gateNote ? gateNote + " " : ""));
        return;
      }
      /* AND WHICH OF THE THREE DID NOT HAVE IT. A store that holds no such match is the ordinary case for a match just
         played, and saying so is the difference between "this page has nothing" and "this page asked and was told no". */
      var storeWord = !STORE.ok ? "no public archive answered (" + STORE.why + ")"
        : "the public archive does not hold it (" + STORE.count + " matches there)";
      menuStat(note, ((other ? "The files you picked are for match " + other + ", not this one (" + DEMO.why + ")"
        : !LOCAL.ok ? "No companion answered on " + LOCAL_BASE
        : "The companion had no demo for this match (" + DEMO.why + ")") + ", and " + storeWord +
        ", so the four layers stay off. " + head + " " +
        // the map is not waiting on this: say what is drawn and what is merely late
        (MATCH.loaded ? "The map, the board and the events are drawn from the match record already on disk; these four " +
          "layers need the match's replay and will appear when the companion has it and you switch one on. " : "") +
        (gateNote ? gateNote + " " : "") +
        "\u201cFetch from provider\u201d asks api.deadlock-api.com for the same artifacts: one job for all five " +
        "families, one at a time, at most ten an hour, and only when pressed."));
      return;
    }
    var r = DEMO.rows || {}, bits = [];
    ["creeps", "creepCells", "creepsBoss", "neutrals", "objectives", "minions", "ziplines",
      "urn", "rift", "breakables", "sinnersSacrifice"].forEach(function(k){
      if (r[k]) bits.push(r[k].length + " " + ({ creeps: "trooper", creepCells: "cell", creepsBoss: "lane-boss",
        neutrals: "neutral", objectives: "objective", minions: "minion sample", ziplines: "zip change",
        urn: "idol sample", rift: "rift", breakables: "breakable", sinnersSacrifice: "shrine sample" })[k]);
    });
    menuStat(note, (bits.length ? "Decoded " + bits.join(", ") + " rows" : "No layer rows are decoded yet") +
      (DEMO.why === "browser cache" ? " from this browser's cache" : "") +
      (fromFiles ? " from the files you picked" : "") +
      (fromStore ? " from the public archive" : "") + ". " + head +
      /* AND WHAT IS NOT DECODED BECAUSE NOBODY HAS ASKED: the sentence above would otherwise read as a group that
         arrived empty, which is the one thing a lazily-fetched layer must never look like. */
      (demoDeferred("minions") && !demoHas("minions")
        ? " The troopers layer is not downloaded yet: switching it on reads its rows now (1.3 MB of this match)." : "") +
      (gateNote ? " " + gateNote : ""));
  }
  /* ---------------- Refresh assets: the deliberate escape hatch ----------------
     Everything above is local-first. This is the one action that asks the provider for the three asset documents again,
     for the day a patch changes them: it drops the three cache entries, asks ONCE per document, stores what arrived and
     reports the sizes. A refusal (429, 404, a dead network) leaves the copy already in use exactly where it is — the
     bundled one, the helper's or this browser's — and prints the provider's own quota sentence when that is what it said.
     Nothing here runs on load and nothing retries. */
  var ASSET_DOCS = ["map", "heroes", "items"];
  function assetNote(text){ menuStat(document.getElementById("assetNote"), text); }
  function refreshAssets(){
    var btn = document.getElementById("btnRefresh");
    if (btn) btn.disabled = true;
    assetNote("asking api.deadlock-api.com for map, heroes and items \u2014 once each, no retry\u2026");
    var got = [], failed = null;
    var jobs = ASSET_DOCS.map(function(name){
      var url = API + "/assets/" + name;
      try { localStorage.removeItem(CACHE_PREFIX + url); } catch (e) { /* no cache */ }
      return fetchIn(url, { mode: "cors" }, PROVIDER_TIMEOUT_MS, "api.deadlock-api.com", providerKey(url))
        .then(function(r){
          if (!r.ok){
            return r.text().then(function(text){
              var e = new Error("HTTP " + r.status);
              e.status = r.status;
              e.quota = r.status === 429 ? quotaFrom(text, r.headers ? r.headers.get("retry-after") : null) : null;
              throw e;
            }, function(){ throw new Error("HTTP " + r.status); });
          }
          return r.text().then(function(text){
            var data = JSON.parse(text);                       // a document that does not parse is a failed refresh
            cachePut(CACHE_PREFIX + url, data);
            got.push(name + " " + Math.round(text.length / 1024) + " KB");
          });
        })
        .catch(function(e){ if (!failed) failed = e; });
    });
    Promise.all(jobs).then(function(){
      if (btn) btn.disabled = false;
      if (failed){
        // the copy in use stays in use: nothing in memory was cleared, and the bundled files are untouched
        var wait = failed.quota && failed.quota.wait;
        assetNote("the provider refused (" + (failed.message || "error") + ")" +
          (failed.quota ? ". " + rateLimitedBody(failed) : "") +
          (wait ? "" : "") + " The copy already in use is still in use" +
          (SOURCE.bundled ? " \u2014 the bundled assets beside this page" : "") + ".");
        return;
      }
      if (!got.length){ assetNote("no document came back; the copy already in use is still in use."); return; }
      assetNote("refreshed " + got.join(", ") + ". They are read on the next open; this map keeps the tables it was built with.");
      demoSig = "";
    });
  }
  document.getElementById("btnRefresh").addEventListener("click", refreshAssets);

  /* ---------------- who you are, as a setting ----------------
     The same shape as the key row: one field, save, clear. Saving re-reads the roster rather than reloading the page,
     so the turn and the panels change while the record if already on screen. */
  var youInput = document.getElementById("youInput"), youNote = document.getElementById("youNote");
  function youEcho(){
    if (youInput && youInput.value !== (YOU_ID || "")) youInput.value = YOU_ID || "";
    if (!youNote) return;
    if (!YOU_ID){ youNote.textContent = "no player is marked as you"; return; }
    youNote.textContent = (YOU !== null && players[YOU])
      ? "this match: " + players[YOU].name + " \u00b7 slot " + players[YOU].slot + " \u00b7 " +
        (players[YOU].team === 1 ? "The Hidden King" : "The Archmother")
      : "no player in this record carries that id";
  }
  function applyYou(){
    YOU = null;
    if (YOU_ID && players.length){
      for (var i = 0; i < players.length; i++){
        if (String(players[i].account) === String(YOU_ID)) { YOU = players[i].i; break; }
      }
    }
    if (YOU !== null){
      var mine = players[YOU];
      if ((mine.team === 2) !== FLIP){ FLIP = mine.team === 2; applyFlip(); }
    }
    youEcho();
    if (MATCH.loaded){ renderActiveView(); if (DURATION){ buildTimeline(); paintAll(); } }
  }
  if (youInput){
    document.getElementById("youSave").addEventListener("click", function(){
      YOU_ID = String(youInput.value || "").replace(/[^0-9]/g, "");
      try { if (YOU_ID) localStorage.setItem("ps2d:you", YOU_ID); else localStorage.removeItem("ps2d:you"); } catch (e) { /* no store */ }
      applyYou();
    });
    document.getElementById("youClear").addEventListener("click", function(){
      YOU_ID = "";
      try { localStorage.removeItem("ps2d:you"); } catch (e) { /* no store */ }
      if (youInput) youInput.value = "";
      applyYou();
    });
  }
  youEcho();

  /* ---------------- hover, in the page's own ink ----------------
     One delegated handler for the whole document. It looks for the nearest element carrying a title (or, for SVG, a
     <title> child), shows that sentence in #tip beside the pointer, and blanks the attribute while it is up so a
     browser that does draw native tooltips does not draw both. Nothing is added to the markup: every explanation the
     page already has works here, and it works inside the game's panel, which is the point. */
  var tipEl = null, tipOwner = null, tipSaved = "", tipSavedNode = null;
  /* NO HOVER TEXT ON THE MAP, AND NONE ON THE VIEW SWITCH. The owner's call, 2026-12-17: a tooltip over a dot covers
     the very thing being looked at, and inside the game's panel it lands wherever the engine thinks the pointer is —
     one was seen hanging over empty space beside the map. Anything worth saying about a map element belongs in a
     panel (`docs/FINDINGS.md` in the mods repo has the geometry rule). The titles are REMOVED here rather than only
     ignored, so the browser cannot answer the hover with its own native tooltip either, and this is one place instead
     of the six that create map titles — so a layer added tomorrow is covered without anyone remembering to. A player's
     own marker is the one thing that may earn a hover later; it is not excluded today because nothing draws one yet. */
  function hoverOff(el){
    if (!el || !el.closest) return false;
    if (el.closest("#views")) return true;
    var svg = el.closest("svg");
    return !!(svg && svg.closest("#plot"));
  }
  function dropTitle(el){
    if (el.removeAttribute && el.getAttribute && el.getAttribute("title")) el.removeAttribute("title");
    if (el.querySelector){
      var kid = el.querySelector("title");
      if (kid && kid.parentNode) kid.parentNode.removeChild(kid);
    }
  }
  function tipShow(el, x, y){
    if (!tipEl) tipEl = document.getElementById("tip");
    if (!tipEl || !el) return;
    if (hoverOff(el)){ dropTitle(el); tipHide(); return; }
    var text = "";
    if (el.getAttribute){
      var t = el.getAttribute("title");
      if (t){ text = t; tipSaved = t; el.removeAttribute("title"); tipOwner = el; tipSavedNode = null; }
    }
    if (!text && el.querySelector){
      var kid = el.querySelector("title");
      if (kid && kid.textContent){
        text = kid.textContent;
        tipSavedNode = kid; tipOwner = el; tipSaved = text;
        kid.textContent = "";                       // so a browser's own tooltip cannot double it
      }
    }
    if (!text){ tipHide(); return; }
    /* A TOOLTIP IS A LABEL, NOT A PAGE. Anything longer than a sentence or two is cut here, so no single title can
       become a wall of text again - the data behind it is still in the panels, which is where a reader looks for it. */
    if (text.length > 300) text = text.slice(0, 297).replace(/[\s,;.]+$/, "") + "\u2026";
    tipEl.textContent = text;
    tipEl.classList.add("on");
    tipPlace(x, y);
  }
  function tipPlace(x, y){
    if (!tipEl) return;
    var w = tipEl.offsetWidth || 200, h = tipEl.offsetHeight || 30;
    var left = Math.min(x + 14, window.innerWidth - w - 8);
    var top = y + 16;
    if (top + h > window.innerHeight - 8) top = y - h - 12;
    tipEl.style.left = Math.max(6, left) + "px";
    tipEl.style.top = Math.max(6, top) + "px";
  }
  function tipHide(){
    if (!tipEl) tipEl = document.getElementById("tip");
    if (tipEl) tipEl.classList.remove("on");
    if (tipOwner && tipSaved){
      if (tipSavedNode) tipSavedNode.textContent = tipSaved;
      else if (tipOwner.setAttribute) tipOwner.setAttribute("title", tipSaved);
    }
    tipOwner = null; tipSaved = ""; tipSavedNode = null;
  }
  document.addEventListener("mouseover", function(ev){
    var el = ev.target;
    if (!el || !el.closest || el.closest("#tip")) return;
    tipShow(el, ev.clientX, ev.clientY);
  });
  document.addEventListener("mousemove", function(ev){
    if (tipEl && tipEl.classList.contains("on")){
      tipPlace(ev.clientX, ev.clientY);
      /* THE ELEMENT CAN GO AWAY UNDER THE POINTER, AND THEN NOBODY WILL EVER TELL US. Every map layer is rebuilt on
         its own refresh (`gCamps.innerHTML = ""` and the rest), so a hovered dot is destroyed and replaced without a
         mouseout: the tip stayed up over empty space, pointing at a dot that no longer exists — seen live in the game's
         panel on 2026-12-17, a title hanging in the black area to the right of the map. So ask the document what is
         actually under the pointer instead of trusting an event that will not arrive. */
      var under = document.elementFromPoint ? document.elementFromPoint(ev.clientX, ev.clientY) : null;
      if (under && tipOwner &&
          !(under === tipOwner || (tipOwner.contains && tipOwner.contains(under)) ||
            (under.closest && under.closest("#tip")))) tipHide();
    }
  });
  document.addEventListener("mouseout", tipHide);
  window.addEventListener("blur", tipHide);

  /* ---------------- the key ----------------
     Stored in this browser, sent to api.deadlock-api.com and nowhere else. The field shows the first four characters back
     so a reader can tell which key is in there without it being readable across a shoulder. */
  var keyInput = document.getElementById("keyInput");
  function keyEcho(){
    var key = apiKey(), note = document.getElementById("keyNote");
    if (!note) return;
    var base = "Optional, and yours: it is stored in this browser, sent as X-API-KEY to api.deadlock-api.com and to " +
      "nothing else, and never put in a URL or a log. It buys a larger share of the provider's queue, nothing more.";
    menuStat(note, (key
      ? "Key stored: " + key.slice(0, 4) + "\u2026, " + key.length + " characters"
      : "No key stored, so no header is sent") + ". " + base);
    if (keyInput) keyInput.placeholder = key ? key.slice(0, 4) + "\u2026" : "none";
  }
  if (keyInput){
    keyInput.addEventListener("keydown", function(ev){ if (ev.key === "Enter"){ ev.preventDefault(); document.getElementById("keySave").click(); } });
  }
  document.getElementById("keySave").addEventListener("click", function(){
    var key = keyInput ? String(keyInput.value || "").trim() : "";
    try { if (key) localStorage.setItem(KEY_STORE, key); else localStorage.removeItem(KEY_STORE); } catch (e) { /* no store */ }
    if (keyInput) keyInput.value = "";
    keyEcho();
  });
  document.getElementById("keyClear").addEventListener("click", function(){
    try { localStorage.removeItem(KEY_STORE); } catch (e) { /* no store */ }
    if (keyInput) keyInput.value = "";
    keyEcho();
  });
  keyEcho();

  document.getElementById("btnDemoFetch").addEventListener("click", demoFetchPress);
  document.getElementById("btnDemoCancel").addEventListener("click", demoCancel);

  /* ---------------- files as a source: the pick, the drop, the clear ----------------
     Three ways in, one path. A multi-select of the ten files, the folder they are in, and that folder dropped anywhere
     on the window all end in filesTake() — which validates the set and says which file is wrong — and then in
     openMatch(), the same entry every other way into a match uses. The source changes where the bytes come from and
     nothing else about the load, which is why there is no second loader here to drift from the first. */
  function fileNote(text){ menuStat(document.getElementById("fileNote"), text); }
  function fileLoaded(){
    if (!FILES.ok){ fileNote("no files picked: the companion, or a provider job, is the source."); return; }
    fileNote("match " + FILES.mid + ": demo.json + " + FILES.n + " artifacts, " + Math.round(FILES.bytes / 1024) +
      " KB, this tab only");
  }
  function fileTake(list){
    if (!list || !list.length) return;
    fileNote("reading " + list.length + " file" + (list.length === 1 ? "" : "s") + "\u2026");
    filesTake(list).then(function(f){
      fileLoaded();
      renderDemoMenu();
      openMatch(f.mid, true);            // the files named the match: their id is the only one they answer for
    }, function(e){
      fileNote("not loaded: " + String((e && e.message) || e));
    });
  }
  var fileInput = document.getElementById("fileInput"), dirInput = document.getElementById("dirInput");
  // the same folder picked twice has to fire again, so the input is emptied after its files are copied out of it
  if (fileInput) fileInput.addEventListener("change", function(){
    fileTake(Array.prototype.slice.call(fileInput.files || []));
    fileInput.value = "";
  });
  if (dirInput) dirInput.addEventListener("change", function(){
    fileTake(Array.prototype.slice.call(dirInput.files || []));
    dirInput.value = "";
  });
  var btnFilePick = document.getElementById("btnFilePick"), btnDirPick = document.getElementById("btnDirPick");
  if (btnFilePick) btnFilePick.addEventListener("click", function(){ if (fileInput) fileInput.click(); });
  if (btnDirPick) btnDirPick.addEventListener("click", function(){ if (dirInput) dirInput.click(); });
  var btnFileClear = document.getElementById("btnFileClear");
  if (btnFileClear) btnFileClear.addEventListener("click", function(){
    // the SOURCE goes, not the picture: what is drawn came out of DEMO.rows, so it stays until the next load
    filesForget();
    fileNote("files cleared: what is drawn stays until the next load.");
    renderDemoMenu();
  });

  /* ---------------- the archive's one control: an id, and a press ----------------
     Two presses deep in this menu rather than in the header, because the header carries what the page IS and what you
     switch between, and the post-game panel has no third line to spare. Enter acts, like the picker's own id field, and
     the button carries the same rule as the field so the two cannot disagree about what a match id is.
     IT SAYS WHAT THE STORE SAID, in both directions: which matches it holds (from its own index.json), and — the case
     that matters — "this one is not there", rather than opening nothing and leaving the reader to guess. A miss still
     opens the id, because the companion and the provider are the other two sources and this control is not the page. */
  var storeInput = document.getElementById("storeInput"), btnStoreOpen = document.getElementById("storeOpen");
  function storeSync(){
    if (btnStoreOpen) btnStoreOpen.disabled = !matchId(storeInput && storeInput.value);
  }
  function storeFind(raw){
    var id = matchId(raw);
    if (!id){ storeSay("That is not a match id: six to twenty digits, or the #m=<id>:<t> form this page reads."); return; }
    storeSay("Looking for match " + id + " in the public archive\u2026");
    storeIndex().then(function(){
      if (!STORE.ok){ storeSay("The public archive could not be read (" + STORE.why + "), so this id goes to the companion and the provider as usual."); openMatch(id, true); return; }
      if (!storeHas(id)){
        storeSay("The public archive does not hold match " + id + " \u2014 it holds " + STORE.count + " match" +
          (STORE.count === 1 ? "" : "es") + ". Opening it anyway, which asks the companion and then the provider.");
        openMatch(id, true);
        return;
      }
      storeSay("Match " + id + " is in the public archive: drawing it from there, with nothing installed.");
      openMatch(id, true);
    });
  }
  if (storeInput){
    storeInput.addEventListener("input", storeSync);
    storeInput.addEventListener("keydown", function(ev){
      if (ev.key === "Enter"){
        ev.preventDefault();
        // unlike the button, Enter answers bad input in words: a disabled button says nothing about why
        storeFind(storeInput.value);
        return;
      }
      if (ev.key === "Escape") ev.stopPropagation();     // nothing to close here
    });
  }
  if (btnStoreOpen) btnStoreOpen.addEventListener("click", function(){ storeFind(storeInput && storeInput.value); });
  storeSync();
  /* THE COUNT IS THE INDEX'S OWN ANSWER, asked once per page after the match on screen has had its documents: the
     index is ~2 KB and it is the same read every store lookup reuses, so this costs one request and no quota. It is
     late by a second on purpose — a page opening a match should not have a menu's read ahead of the map's. */
  setTimeout(function(){
    storeSay("Reading the public archive's index\u2026");
    storeIndex();
  }, 1200);
  var dropDepth = 0;
  function dropShow(on){
    var el = document.getElementById("dropHint");
    if (el) el.classList.toggle("on", !!on);
    if (!on) dropDepth = 0;
  }
  function droppedFiles(ev){
    var types = ev.dataTransfer && ev.dataTransfer.types;
    return !!types && Array.prototype.indexOf.call(types, "Files") >= 0;
  }
  window.addEventListener("dragenter", function(ev){
    if (!droppedFiles(ev)) return;
    ev.preventDefault();
    dropDepth++;
    if (dropDepth === 1) dropShow(true);
  });
  window.addEventListener("dragover", function(ev){ if (droppedFiles(ev)) ev.preventDefault(); });
  window.addEventListener("dragleave", function(ev){
    if (!droppedFiles(ev)) return;
    dropDepth = Math.max(0, dropDepth - 1);
    if (!dropDepth) dropShow(false);
  });
  window.addEventListener("drop", function(ev){
    if (!droppedFiles(ev)) return;
    ev.preventDefault();
    dropShow(false);
    var dt = ev.dataTransfer;
    dropFiles(dt).then(function(list){
      fileTake(list);
    }, function(){
      fileTake(Array.prototype.slice.call((dt && dt.files) || []));
    });
  });
  fileLoaded();

  Array.prototype.forEach.call(document.querySelectorAll(".sw[data-flag]"), function(sw){
    var flag = sw.getAttribute("data-flag");
    // interpolation is the only flag so far, and it is the honest one to expose: the record is 1 Hz, so "off" is
    // what the data says and "on" is what the eye wants
    if (flag === "interp") sw.classList.toggle("on", INTERP);
    sw.addEventListener("click", function(){
      if (flag === "interp"){
        INTERP = !INTERP;
        sw.classList.toggle("on", INTERP);
        // both layers cache their build per game second, so a change has to invalidate them or the next frame of the
        // same second returns early and keeps the old positions
        minionSig = ""; demoSig = "";
        paintAll();
      }
    });
  });

  Array.prototype.forEach.call(document.querySelectorAll(".sw[data-demo]"), function(sw){
    // the switch follows the value, not the other way round: a layer that starts on must not paint a switch that
    // says off, and the legend key follows with it
    sw.classList.toggle("on", !!DEMO_ON[sw.getAttribute("data-demo")]);
    sw.addEventListener("click", function(){
      var k = sw.getAttribute("data-demo");
      /* THE INTENT IS RECORDED EVEN WHEN THE FAMILY IS NOT HERE YET — that is the whole of the late-arrival rule, and it
         is why this line tests absence rather than availability. A family this match really does not have stays a
         locked row (its switch is disabled above, so this handler is never reached); a family that is merely not
         downloaded yet is a control that fetches. */
      if (!demoHas(k) && !demoDeferred(k)) return;   // a locked row says why on hover; it is not a control
      DEMO_WANT[k] = !DEMO_ON[k];
      demoApplyOn();
      sw.classList.toggle("on", DEMO_ON[k]);
      // and when the family is behind the fetch, ask for it now: the layer turns itself on when the rows land
      demoNeedLayer(k);
      // the legend key follows the layer, the same way the heat ramp does: a key printed under the map while nothing
      // is drawn is a legend for a layer that is not on
      if (k === "minions"){
        var key = document.getElementById("legendMinions");
        if (key) key.classList.toggle("off", !DEMO_ON.minions);
      }
      if (k === "ziplines"){
        var zkey = document.getElementById("legendZips");
        if (zkey) zkey.classList.toggle("off", !DEMO_ON.ziplines);
      }
      /* THE IDOL'S KEY APPEARS WITH ITS LAYER, like the two above it: a legend entry for a mark nothing is drawing is a
         legend for a layer that is off, and this one is off by default. */
      if (k === "stages"){
        var iKey = document.getElementById("legendIdol");
        if (iKey) iKey.classList.toggle("off", !DEMO_ON.stages);
      }
      demoSig = "";
      minionSig = "";
      paintDemo();
      paintCreeps();
    });
  });

  function applyFlip(){
    var plot = document.getElementById("plot");
    if (plot) plot.classList.toggle("flip", !!FLIP);
    var sw = document.getElementById("swFlip");
    if (sw) sw.classList.toggle("on", !!FLIP);
    // a ping in flight was built in the old orientation; ending it beats leaving it on the wrong spot
    var host = document.getElementById("pings");
    if (host) host.innerHTML = "";
    applyCal();      // calHtml mirrors the overlays' nudge, so it depends on FLIP
    paintMarkers();
  }
  document.getElementById("swEach").addEventListener("click", function(){
    EACH_TRAIL = !EACH_TRAIL;
    document.getElementById("swEach").classList.toggle("on", EACH_TRAIL);
    eachSave();
    paintTrails();
    paintMarkers();   // the marker rings are the same twelve colours, so they turn with the switch
    /* THE TWO SURFACES THAT ARE BUILT RATHER THAN PAINTED. The band's twelve portraits and the board's twelve rows
       carry their ring in the markup that made them, so the switch rebuilds them; a rebuild leaves the band's death
       counts and dead/dim classes to the next paint, which buildBlocks has just asked for (it clears blocksSig), and
       paintTimeline() writes them now rather than at the next tick - the switch also works with the clock stopped. */
    if (DURATION){
      buildTimeline();
      paintTimeline();
    }
    if (VIEW === "board") renderBoard();
  });

  document.getElementById("swFlip").addEventListener("click", function(){
    FLIP = !FLIP;
    applyFlip(); calSave();
  });
  /* The sheet holds until the page is smooth again, not for a number of seconds. Off: it holds the full 3.4 s and the
     open is the same shape every time, which is what someone who likes the transition as a title card would rather. */
  var swEase = document.getElementById("swVeil");
  if (swEase){
    swEase.classList.toggle("on", VEIL_EASE);
    swEase.addEventListener("click", function(){
      VEIL_EASE = !VEIL_EASE;
      swEase.classList.toggle("on", VEIL_EASE);
      uixSave();
    });
  }
  document.getElementById("swBright").addEventListener("click", function(){
    CAL.bright = !CAL.bright;
    applyCal(); calSave();
  });

  document.getElementById("menuClean").addEventListener("click", function(){
    Array.prototype.forEach.call(document.querySelectorAll(".sw[data-layer]"), function(sw){
      var on = sw.dataset.layer === "trails" || sw.dataset.layer === "deaths";
      sw.classList.toggle("on", on);
      var g = document.getElementById(LAYERS[sw.dataset.layer]);
      if (g) g.style.display = on ? "" : "none";
    });
    setArtMode("");
    CAL.bright = false;
    resetCal();
    setHeat(false); paintAll();
  });
  document.getElementById("menuAll").addEventListener("click", function(){
    Array.prototype.forEach.call(document.querySelectorAll(".sw[data-layer]"), function(sw){
      sw.classList.add("on");
      var g = document.getElementById(LAYERS[sw.dataset.layer]);
      if (g) g.style.display = "";
    });
    // art modes are modes, not layers: "everything on" cannot mean both full-map renders at once, so this leaves
    // the base-map choice exactly as the reader set it. It does zero the two calibration nudges, like Clean does,
    // because "everything on" cannot mean "and also a stale offset nobody remembers setting".
    resetCal();
    paintAll();
  });

  // the calibration is read before anything else paints, so the first frame is already the owner's numbers
  calLoad();
  eachLoad();
  applyCal();
  applyFlip();
  renderCal();

  /* numeric rows: trail length, sample step, width, death linger */
  Array.prototype.forEach.call(document.querySelectorAll(".step[data-num]"), function(step){
    var key = step.dataset.num, spec = NUM_SPEC[key], out = step.querySelector("b");
    Array.prototype.forEach.call(step.querySelectorAll("button[data-d]"), function(btn){
      btn.addEventListener("click", function(ev){
        ev.stopPropagation();
        var v = NUM_VALUES[key] + Number(btn.dataset.d) * spec.step;
        v = Math.round(Math.max(spec.min, Math.min(spec.max, v)) * 10) / 10;
        NUM_VALUES[key] = v;
        spec.apply(v);
        out.textContent = spec.fmt(v);
        paintAll();
      });
    });
  });

  /* team filter */
  Array.prototype.forEach.call(document.querySelectorAll(".filt button"), function(b){
    b.addEventListener("click", function(){
      Array.prototype.forEach.call(document.querySelectorAll(".filt button"), function(x){ x.classList.remove("on"); });
      b.classList.add("on");
      teamFilter = Number(b.dataset.t);
      paintAll(); paintStats();
      hubOpen(false);                     // the thing the filter changes is the map, so get out of its way
    });
  });

  /* side tabs */
  Array.prototype.forEach.call(document.querySelectorAll(".side .tabs button"), function(b){
    b.addEventListener("click", function(){
      Array.prototype.forEach.call(document.querySelectorAll(".side .tabs button"), function(x){ x.classList.remove("on"); });
      Array.prototype.forEach.call(document.querySelectorAll(".side .pane"), function(x){ x.classList.remove("on"); });
      b.classList.add("on");
      document.getElementById("pane-" + b.dataset.pane).classList.add("on");
    });
  });

  /* states */
  var STATES = {
    live:null,
    "not-ingested":["not-ingested","Match not in the API yet","The provider has no record of this match. A match played in the last few minutes is usually not ingested yet. Frame and clock stay."],
    "rate-limited":["rate-limited","Provider asked us to wait","The retry window is capped at 10 s rather than obeyed literally, so this never looks like a hang."],
    "no-demo":["no-demo","No demo file for this match","The metadata answer is complete, so the map draws from it. Creeps and neutrals need the demo route and stay absent rather than approximated."],
    "pieces-missing":["pieces-missing","Payload came back short","One request in flight at a time, then retry. A partial payload is never treated as the whole match."],
    // The two the companion added. Neither is a failure of this page, and both are worth saying rather than falling
    // through to a generic word.
    "absent":["absent","The companion does not have this match","It has nothing cached for this id, so it cannot answer from disk. Opening it anyway asks the provider, which may be the very thing that is throttled; the other rows in the picker need no network at all."],
    "stale":["stale","Cached under an older contract","The companion has this match, but written by an older version of the demo contract, so the rows on disk are not the ones this page reads. It refetches on the next announce; until then, opening it asks the provider."]
  };

  /* The word a picker row shows for a state. The pipeline's own names are kept, `no-demo` and `api-error` are spelled
     out, and the two the helper added say what they are: `absent` (nothing cached at all) and `stale` (cached, but
     under an older contract). An id from a newer helper falls through as itself rather than being called unknown. */
  var STATE_WORD = { ready: "ready", partial: "partial", demo: "demo", "no-demo": "no demo", "api-error": "api error",
    absent: "absent", stale: "stale", noted: "noted, nothing published yet" };
  function stateWord(state){
    var key = String(state || "");
    return STATE_WORD[key] || key || "no status";
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-state]"), function(b){
    b.addEventListener("click", function(){
      Array.prototype.forEach.call(document.querySelectorAll("[data-state]"), function(x){ x.classList.remove("on"); });
      b.classList.add("on");
      var s = STATES[b.dataset.state], panel = document.getElementById("reason");
      if (!s){ panel.classList.remove("on"); return; }
      document.getElementById("rCode").textContent = s[0];
      document.getElementById("rTitle").textContent = s[1];
      document.getElementById("rBody").textContent = s[2];
      panel.classList.add("on");
      var way = document.getElementById("rPick");
      if (way) way.style.display = "none";          // demonstrating a state is not a refusal to escape from
    });
  });
  document.getElementById("rRetry").addEventListener("click", function(){ document.getElementById("reason").classList.remove("on"); });

  /* The way out: the card closes and the PICKER opens, through the functions that already exist — no second list. An id
     chosen there goes through openMatch, which is the path ?m= takes, so a match picked here is loaded exactly like one
     arrived at in the address bar. */
  document.getElementById("rPick").addEventListener("click", function(){
    document.getElementById("reason").classList.remove("on");
    PICK_ID = matchId(CURRENT) || "";        // the match that was refused, named so no row can look like it
    showPicker(PICK_ID ? "other" : "noid");
  });

  /* The waiting card's one extra action: the same list, entered deliberately as a choice of a DIFFERENT match, while the
     wait for the known id keeps running behind the card. Nothing here loads anything by itself. */
  document.getElementById("wOther").addEventListener("click", function(){
    PICK_ID = matchId(WAIT.id) || matchId(CURRENT) || "";
    showPicker(PICK_ID ? "other" : "noid");
  });
  document.getElementById("pickBack").addEventListener("click", function(){
    AUTO.closed = true;                       // a card this person closed is not a card to reopen behind their back
    hidePicker();
  });

  /* The disclosure: closed it costs one word, open it reveals the same rows — and only then does the 3 s refresh run,
     because a list nobody is looking at is not worth asking the companion about. */
  document.getElementById("pickDisc").addEventListener("click", function(){
    PICK_OPEN = !PICK_OPEN;
    var shelf = document.getElementById("pickShelf");
    if (shelf) shelf.classList.toggle("open", PICK_OPEN);
    pickDiscLabel();
    if (PICK_OPEN){ pickLoad(); }
    else if (PICK_TIMER){ clearTimeout(PICK_TIMER); PICK_TIMER = 0; }
  });

  /* ---------------- layout: the plot is square and fits the row ---------------- */
  function fitPlot(){
    var wrapEl = document.querySelector(".plotWrap");
    var plot = document.getElementById("plot");
    if (!wrapEl || !plot) return;
    // 226 px is the floor: below that the lanes stop reading. On the map view the box is as big as both
    // dimensions allow; on the four panels the minimap is docked and the side panes take the rest of the column.
    var floor = VIEW === "map" ? 140 : 226;
    var size = Math.max(floor, Math.min(wrapEl.clientWidth, wrapEl.clientHeight) - 2);
    plot.style.width = size + "px";
    plot.style.height = size + "px";
  }
  /* A resize changes the band's pixel box, and the band is drawn in pixels now, so it is rebuilt once the dust
     settles (one 120 ms timer, not one rebuild per event). fitPlot runs on every event: the plot's square has no
     such cost. */
  var bandFit = 0;
  window.addEventListener("resize", function(){
    fitPlot();
    if (bandFit || !DURATION || !MATCH.loaded) return;
    bandFit = setTimeout(function(){
      bandFit = 0;
      buildTimeline();
      markStrip(activeCol());
      paintTimeline();
    }, 120);
  });

  // The way out of the panel. Panorama reads the page's title and matches this sentinel; in a browser nothing
  // listens and the title just changes, which is harmless.
  var btnBack = document.getElementById("btnBack");
  if (btnBack) btnBack.addEventListener("click", function(){
    AUTO.closed = true;                       // the panel is being dismissed: nothing may open a match into it now
    document.title = "2DPS:CLOSE";
  });

  document.getElementById("btnNotes").addEventListener("click", function(){
    hubOpen(false);
    document.getElementById("drawer").classList.toggle("on");
  });
  document.getElementById("drawerX").addEventListener("click", function(){
    document.getElementById("drawer").classList.remove("on");
  });
  /* The page is a transport: left/right step 5 s, space plays or pauses. Escape still closes the notes drawer.
     A focused button, select or field keeps its own keys, so the speed menu and the switches still work. */
  document.addEventListener("keydown", function(ev){
    if (ev.key === "Escape"){
      /* AND WHEN THERE IS NOTHING LEFT OF OURS TO CLOSE, THE PRESS BELONGS TO THE GAME. The page is a browser inside a
         Panorama panel, so every key lands here first: `return` without doing anything swallowed Escape for as long as
         the map was up, and the only way back was the footer's own button — reported as "sometimes escape doesn't work"
         on 2026-12-17, and "sometimes" because the first press closed a drawer or the menu and the second one died.
         The title is the pak's close channel (the same one the page's Close button uses), and the host script deletes
         the panel on it. Two presses: one for whatever is open here, one to leave. */
      var drawerEl = document.getElementById("drawer");
      var hadDrawer = !!(drawerEl && drawerEl.classList.contains("on"));
      var hadHub = !!(typeof hub !== "undefined" && hub && hub.classList.contains("on"));
      var hadMenu = !!(typeof menu !== "undefined" && menu && menu.classList.contains("on"));
      if (drawerEl) drawerEl.classList.remove("on");
      hubOpen(false);
      if (!hadDrawer && !hadHub && !hadMenu) document.title = "2DPS:CLOSE";
      return;
    }
    var tag = (ev.target && ev.target.tagName) || "";
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "BUTTON") return;
    // with the Display menu open the arrows belong to the selected calibration row, not to the clock
    if (menu.classList.contains("on") && CAL[CAL_SEL] && /^Arrow(Left|Right|Up|Down)$/.test(ev.key)){
      ev.preventDefault();
      var step = ev.shiftKey ? 5 : 1;
      if (ev.key === "ArrowLeft") nudgeCal(CAL_SEL, "dx", -step);
      else if (ev.key === "ArrowRight") nudgeCal(CAL_SEL, "dx", step);
      else if (ev.key === "ArrowUp") nudgeCal(CAL_SEL, "dy", -step);
      else nudgeCal(CAL_SEL, "dy", step);
      return;
    }
    if (ev.key === "ArrowLeft" || ev.key === "ArrowRight"){
      ev.preventDefault();
      seekTo(clockT + (ev.key === "ArrowLeft" ? -5 : 5));
    } else if (ev.key === " " || ev.key === "Spacebar"){
      ev.preventDefault();
      togglePlay();
    }
  });

  /* ---------------- boot ---------------- */
  // #m=<matchId> is the whole contract with the mod, and #t=900 or #t=15:00 opens the view paused at that
  // second. Nothing else crosses the boundary: no payload, no chunking, no base64.
  // WHERE THE MATCH COMES FROM. Both, because they behave differently: a changed QUERY is a new document (a full
  // load, which is what the game needs when you switch matches), while a changed FRAGMENT is a same-document
  // navigation that reloads nothing. Read the query first and let the hash override, so #m= still works for a quick
  // look in a browser and ?m= is what the mod passes.
  var HASH = (function(){
    var out = {};
    /* TWO SEPARATORS, NOT ONE, AND THE SECOND IS THE GRAPHS'. The fragment carries more than one key now:
       `<url>#g=<board>#gs=<key>:<payload>` is the pair the pak sends while a match's graphs stream in, and a key/value
       pair ends at a `#` exactly as it ends at a `&`. A reader that only split on `&` gave `g` the whole rest of the
       fragment — the board payload with `#gs=…` stuck to its end — and `gameBoard` refused it as a version it does not
       know, so a document that reloaded on a fragment drew no board at all. */
    function add(raw){
      String(raw || "").replace(/^[?#]/, "").split(/[&#]/).forEach(function(kv){
        var m = /^([a-z]+)=(.+)$/.exec(kv);
        if (m) out[m[1]] = decodeURIComponent(m[2]);
      });
    }
    add(location.search);
    add(location.hash);
    return out;
  })();

  /* ---------------- the game's own scoreboard, carried in the URL ----------------
     WHY IT IS HERE. A match that ended a moment ago has no replay: Valve publishes it 2.5 to 5.1 minutes after the bell,
     and the parse on the box is another 16 to 110 s after that. Meanwhile the game's own post-game screen is one panel
     behind the map with every number on it, and the Detailed PostGame mod proves those numbers can be read off the
     panels. `2d_native.js` in the pak reads them (twelve rows, six a side, plus both team totals and the result) and
     this page is the only thing that can draw them — so the pak carries them here in the panel URL, which is the one
     channel a CEF document has. It is the SAME document shape the helper serves, so nothing below this comment knows
     the difference: the board, the table, the player tab and the versus tab read it unchanged, and the map says what
     it always says when there are no positions (board only).

     THE FORMAT, one line, because a URL is a budget: `1~id~duration_s~winning_team~score0~score1~at~rows`, rows split
     on `;`, a row's fields on `,` in the order below, the last field the player's name percent-encoded (it is the only
     free text in it). ~1 KB for a match, against 2.8 KB of the pak's own JSON. A leading `1` is the format's version:
     a page that meets a `2` it does not know decodes nothing and falls through to the helper, which is the right
     failure for a contract that changed under it. */
  function gameBoard(raw){
    raw = String(raw || "");
    if (!raw) return null;
    var p = raw.split("~");
    var version = String(p[0] || "");
    /* TWO SHAPES, ONE READER, AND THE OLD ONE STAYS. v1 is `1~id~dur~win~s0~s1~at~rows` with rows split on `;` and a
       row's fields on `,` — the shape every pak up to 182 emits, and a page that could only read v2 would go blind on
       every install that has not updated. v2 is the same eight fields and three more: `~band~sources~len`, fields
       still on `~` but rows now split on `!` and a row's fields on `.`, because `,` and `;` are not unreserved in a
       URI and `encodeURIComponent` spells each one as three characters — 286 of v1's 867 characters were punctuation.
       v3 adds the bucket names beside the sources. v4 keeps v3's twelve-field header and gives each row a twelfth
       number — `items`, the comma-joined item ids, empty when none — ahead of the name, which stays last as the
       format's only free text. A version this page does not know decodes nothing and falls through to the helper,
       which is the right failure for a contract that changed under it. */
    if (version !== "1" && version !== "2" && version !== "3" && version !== "4") return null;
    if (version === "1" && p.length < 8) return null;
    if (version === "2" && p.length < 11) return null;
    if ((version === "3" || version === "4") && p.length < 12) return null;
    /* THE PAYLOAD NAMES ITS OWN LENGTH, AND THAT IS THE POINT OF THE FIELD. The query is the pak's only channel into
       this page and its ceiling has never been measured above 867 characters; a URL the channel cut short would
       otherwise be indistinguishable from a shorter board and drawn as one. A mismatch is not a match: the record
       arrived damaged, so it is refused whole and the helper is asked instead. v2's length sits at field 10, v3's
       and v4's — same header — at field 11. */
    if (version !== "1" && Number(p[version === "2" ? 10 : 11]) !== raw.length) return null;
    var id = String(p[1] || "").replace(/[^0-9]/g, "");
    if (!id) return null;
    var win = parseInt(p[3], 10);
    var doc = { match_info: { match_id: Number(id), duration_s: Number(p[2]) || 0,
      winning_team: isFinite(win) && win >= 0 ? win : null, players: [] }, timeline: [] };
    if (p[4] !== "" && p[5] !== "") doc.match_info.team_score = [Number(p[4]) || 0, Number(p[5]) || 0];
    var isV4 = version === "4";
    String(p[7] || "").split(version === "1" ? ";" : "!").forEach(function(row){
      if (!row) return;
      var f = row.split(version === "1" ? "," : ".");
      /* v1–v3 rows carry eleven numbers and the name; v4 rows carry twelve — `items`, the comma-joined item ids
         (empty when none), sits between mvp_rank and the name, which stays last as the format's only free text. */
      if (f.length < (isV4 ? 12 : 11)) return;
      var one = { player_slot: Number(f[0]), account_id: Number(f[1]) || 0, hero_id: Number(f[2]) || 0,
        team: Number(f[0]) < 6 ? 0 : 1, net_worth: Number(f[3]) || 0, kills: Number(f[4]) || 0,
        deaths: Number(f[5]) || 0, assists: Number(f[6]) || 0, player_damage: Number(f[7]) || 0,
        objective_damage: Number(f[8]) || 0, player_healing: Number(f[9]) || 0, mvp_rank: Number(f[10]) || 0 };
      if (isV4){
        /* THE BUILD, IN EITHER SHAPE THE CAPTURE SIDE CAN SEND. A numeric token is an item id and reads exactly as
           a record row does; anything else is an image-name STEM — current game clients expose no numeric id on the
           scoreboard's item icons, so the capture sends the art's name ("spirit_shredder_bullets,infuser") — kept
           on the row as `stem` and resolved at paint time through ITEM_BY_STEM, which absorbItems builds from the
           provider's item list (class name and image basename -> the entry and its numeric id, and that id finds
           the same-origin art via itemLocal). The scoreboard names no purchase times, so each reads as owned from
           00:00 and never sold; the rows draw through the same kitStrip/kitIcons painters a box record uses. An
           empty field means none, and absent stays absent — no `items` key at all, which is what `p.items || []`
           downstream expects. */
        var ids = String(f[11] || "").split(","), items = [];
        for (var ii = 0; ii < ids.length; ii++){
          var tok = String(ids[ii] || "").replace(/^\s+|\s+$/g, "");
          if (!tok) continue;
          if (/^\d+$/.test(tok)){
            var iid = Number(tok);
            if (isFinite(iid) && iid > 0) items.push({ item_id: Math.round(iid), game_time_s: 0, sold_time_s: 0 });
          } else {
            var stem = tok;
            try { stem = decodeURIComponent(tok); } catch (e) { stem = tok; }
            items.push({ stem: stem, game_time_s: 0, sold_time_s: 0 });
          }
        }
        if (items.length) one.items = items;
      }
      var nm = String(f[isV4 ? 12 : 11] || "");
      // Absent stays absent: the screen may not have filled a name yet, and an empty string would read as a blank one
      if (nm){ try { one.personaname = decodeURIComponent(nm); } catch (e) { one.personaname = nm; } }
      doc.match_info.players.push(one);
    });
    if (!doc.match_info.players.length) return null;
    /* THE BAND AND THE SOULS BY SOURCE TRAVEL BESIDE THE DOCUMENT, NOT INSIDE IT. The band is the team-0 soul lead at
       each stock graph column (signed; negative means team 1 leads) and the sources are each player's souls by bucket
       in the panel's own order. Their count is the panel's business, not this format's: a recorded client gives 40
       columns and 7–9 buckets per player, so nothing here assumes a number. `""` means "not read", which is not the
       same as zero and is why both start empty rather than filled. */
    var band = [], sources = [];
    /* v3 ADDS THE BUCKET NAMES, so the numbers can be labelled instead of positionally guessed — and v4 keeps
       v3's header, sources and band fields exactly, so it reads them the same way. The names vary
       between players in one match (Urn and Trophy Collector appear only for the hero who has them), so they travel
       once as a header and every player aligns to it — and a bucket a player does not have is an empty element,
       never a zero, because zero souls is a number the game never said. */
    if (version !== "1"){
      if (p[8]){
        String(p[8]).split(".").forEach(function(v){
          /* AN EMPTY ELEMENT IS A COLUMN THAT DID NOT READ — never a zero. The host packs a null as "" ("an empty
             element means this column did not read, which is not a level game"), and Number("") is 0, which would
             decode an unread column as a level game. A column that does not parse is did-not-read too. The split
             preserves positions, so a hole never shifts the columns after it. */
          if (v === ""){ band.push(NaN); return; }
          var n = Number(v);
          band.push(isFinite(n) ? Math.round(n) : NaN);
        });
        /* A PARTIAL BAND IS LEGAL: only a band in which NO column read at all is refused. The old rule voided the
           whole band on any unreadable column, on the theory that a gap would shift every column after it and draw
           a lead that never happened — the split preserves positions, so a hole is a hole and not a shift, and the
           painter skips did-not-read columns instead of drawing them (buildBandCurve). */
        var read = 0;
        for (var bi = 0; bi < band.length; bi++){ if (isFinite(band[bi])) read++; }
        if (!read) band = [];
      }
      var head = [];
      if ((version === "3" || version === "4") && p[10]){
        String(p[10]).split(".").forEach(function(nm){
          var t = nm;
          try { t = decodeURIComponent(nm); } catch (e) { t = nm; }
          head.push(t);
        });
      }
      if (p[9]){
        String(p[9]).split("!").forEach(function(entry){
          if (!entry) return;
          var parts = entry.split("."), slot = Number(parts[0]), buckets = [], bad = !isFinite(slot);
          for (var k = 1; k < parts.length && !bad; k++){
            var cell = parts[k], name = head[k - 1] || "";
            if (version === "3" || version === "4"){
              if (cell === ""){ buckets.push({ name: name, value: null }); continue; }
              var v3n = Number(cell);
              if (!isFinite(v3n)) { bad = true; break; }
              buckets.push({ name: name, value: Math.round(v3n) });
            } else {
              var b = Number(cell);
              if (!isFinite(b)) { bad = true; break; }
              buckets.push(Math.round(b));
            }
          }
          if (!bad && buckets.length) sources.push({ slot: Math.round(slot), buckets: buckets, head: head });
        });
      }
    }
    doc._capture = { source: "2d_native.js", at: Number(p[6]) || 0, players: doc.match_info.players.length,
      timeline_columns: band.length, note: "Read from the game's own post-game scoreboard by the pak, and carried in this URL." };
    return { id: id, at: Number(p[6]) || 0, doc: doc, spent: false, band: band, sources: sources, v: version };
  }
  /* ONE READER, TWO WAYS IN. The board the URL already carried is read here, at boot; a board the URL could not carry
     arrives afterwards and is read by `deliverBoard()` below. */
  var GAME = gameBoard(HASH.g);
  /* ASKING THE PAK FOR WHAT ITS URL COULD NOT CARRY. The page's only channel back is its title, so a request is a
     title: `2DPS:WANT:<THING> <match id>`. Two things are worth asking for, and both are one-shot per match so a pak
     that cannot answer can never turn this into a reload loop.
       BOARD — the pak reads the game's scoreboard a second or two AFTER the press on the Career path (the panel opens
               at the press, the panels fill after it), so the URL that opened this page carried no `&g=` and the page
               fell through to the box for a match it could have drawn instantly. Measured 2026-12-17: press at
               00:59:26 with `g 0 chars`, board readable at 00:59:27.
       BAND  — the graphs pass finishes later still, because a column's numbers only exist in the tooltip its hover
               opens. Worth asking for only when the URL carried a board but no band. */
  var ASKED = {};
  function askPak(kind, id){
    id = String(id || "");
    if (!id) return;
    if (ASKED[kind + ":" + id]) return;
    ASKED[kind + ":" + id] = 1;
    try { document.title = "2DPS:WANT:" + kind + " " + id; } catch (e) { /* the document is the casualty */ }
  }
  function askBoardOnce(id){
    id = String(id || "");
    if (!id || (GAME && GAME.id === id)) return;    // the URL already carried this match's board
    askPak("BOARD", id);
  }
  function askBandOnce(id){
    id = String(id || "");
    /* ANY BOARD OF OURS THAT CARRIED NO BAND, not only a v2 one. The test here read `GAME.v !== "2"`, which was the
       current version at the time and became a mute button the moment the pak emitted v3: every board this page has
       received since is a v3, so the band was never asked for once. A version the reader knows is a version whose
       source of a band this page can name, and `""` in that field means "not read". */
    if (!GAME || !id || (GAME.band && GAME.band.length)) return;
    askPak("BAND", id);
  }

  /* ---------------- the reveal: one crossfade, or two waves shaped by the mark (`SWAP_WASH`) ----------------
     WHAT RUNS NOW, in the owner's words of 2026-12-17, is "the heightmap removed … so it's a normal fade": the old data
     leaves in one beat and the new arrives in the next. The mask below is still here, and still the same code, because
     `SWAP_WASH` is one edit away from turning it back on.
     A data swap should read as one deliberate transition, not a page restart. The Deadlock mark is loaded ONCE and
     NEVER DRAWN: it is sampled into a coarse lattice and used only to decide which of two waves each piece of text
     belongs to — the text over the green mass goes first, everything else follows when the first wave has faded back
     in. Each wave fades out and back in over REVEAL.FADE_MS, so the whole thing settles at twice that.
     It is keyed on GREENNESS, not luminance: the art is a flat green mark on white, and luma would smear the wheel's
     spokes into the background and lose the shape the waves are supposed to follow.
     It plays whether or not the values changed: the reveal is a transition, not a diff. If the mark cannot be read
     (a missing file, a refused canvas), the split degrades to left/right of centre rather than doing nothing.
     THE SWAP IS A CROSSFADE NOW, not a fade on the new answer. The waves used to run on the new text, because by the
     time they ran the paint had already replaced the values — so the page faded its own answer out and back in, and
     the number that was there a moment ago was simply gone, with nothing for the eye to follow. So the old values are
     COPIED OUT FIRST (`revealSnapshot`, taken before the paint writes anything): one layer of clones, each pinned to
     the box it occupied and showing the text it held. Then the paint replaces the real text underneath, the same two
     waves dissolve the GHOSTS in mark order, and the matching new text comes up in their place over the same window —
     old out, new in, offset by the same wave delay. */
  var REVEAL = { on: true, FADE_MS: 700, HOLD_MS: 160, GW: 24, GH: 24, img: "img/brand/deadlock-logo.png", grid: null };
  /* THE SWAP'S SHAPE, AS ONE SWITCH — the owner asked for the heightmap to be off and the swap to be "a normal fade",
     so this is the edit that does it and the edit that undoes it.
       true  = THREE BEATS, shaped by the mark: `revealMask` samples the Deadlock logo into a 24x24 lattice and
               `revealWaves` uses it to split every piece of text into two waves; the old values leave in wave order, the
               answers are held behind the `html.ps2d-wash` rule for HOLD_MS, and the same two waves come back in the
               same order. Nothing else in the page reads the lattice, so with this false the logo is never fetched.
       false = A PLAIN CROSSFADE: everything that was readable leaves together over one beat, and the answers come back
               together over the next. No lattice, no waves, no held rule.
     The grandfather clause is deliberate: the mask is the only part of the swap that is a *picture*, and the owner's
     word for it was the heightmap. */
  var SWAP_WASH = false;
  function revealMask(){
    if (REVEAL.grid) return REVEAL.grid;
    REVEAL.grid = { on: [] };
    try {
      var img = new Image();
      img.onload = function(){
        try {
          var c = document.createElement("canvas"); c.width = REVEAL.GW; c.height = REVEAL.GH;
          var cx = c.getContext("2d"); cx.drawImage(img, 0, 0, REVEAL.GW, REVEAL.GH);
          var d = cx.getImageData(0, 0, REVEAL.GW, REVEAL.GH).data, on = [];
          for (var i = 0; i < d.length; i += 4){
            on.push(d[i + 3] > 40 && d[i + 1] > d[i] + 20 && d[i + 1] > d[i + 2] + 20 ? 1 : 0);
          }
          REVEAL.grid.on = on;
        } catch (e) { /* the mask is a nicety: left/right still reads */ }
      };
      img.onerror = function(){ /* no mark: the fallback split stands */ };
      img.src = REVEAL.img;
    } catch (e) { /* no canvas: same */ }
    return REVEAL.grid;
  }
  function revealWaves(nodes){
    /* ONE WAVE, WHEN THE WASH IS OFF. The split is the mark's lattice and nothing else uses it, so a plain crossfade
       never loads the image and never asks the canvas for a pixel: everything goes out together and comes back
       together, which is the fade the owner asked for. */
    if (!SWAP_WASH) return [nodes.slice ? nodes.slice() : Array.prototype.slice.call(nodes), []];
    var grid = revealMask(), a = [], b = [];
    var W = Math.max(1, document.documentElement.clientWidth), H = Math.max(1, document.documentElement.clientHeight);
    var n = REVEAL.GW * REVEAL.GH, ready = grid.on && grid.on.length === n;
    for (var i = 0; i < nodes.length; i++){
      var el = nodes[i], r = null;
      try { r = el.getBoundingClientRect(); } catch (e) { r = null; }
      var first;
      if (!r || !r.width){ first = false; }
      else {
        var gx = Math.min(REVEAL.GW - 1, Math.max(0, Math.floor(((r.left + r.width / 2) / W) * REVEAL.GW)));
        var gy = Math.min(REVEAL.GH - 1, Math.max(0, Math.floor(((r.top + r.height / 2) / H) * REVEAL.GH)));
        first = ready ? !!grid.on[gy * REVEAL.GW + gx] : (gx < REVEAL.GW / 2);
      }
      (first ? a : b).push(el);
    }
    return [a, b];
  }
  /* THE ANSWERS ARE HELD OUT OF SIGHT FROM THE PAINT, with no transition, so nothing of the new data is legible while
     the old is still leaving. Same list, same order, one job: be invisible now. */
  function revealHold(list){
    for (var i = 0; i < list.length; i++){
      try {
        list[i].style.transition = "opacity 0ms";
        list[i].style.opacity = "0";
        GHOST.done.push(list[i]);            // and get the stylesheet's own opacity back when the wash is over
      } catch (e) { /* an element that cannot be hidden is simply left as it was painted */ }
    }
  }
  /* THE HOLD, AS A RULE RATHER THAN AS A SET OF INLINE STYLES. Between the paint and the fade-in the answers must stay
     invisible, and inline opacity is not durable: anything that rebuilds a panel in that window — a name arriving is
     enough, and it repaints the twelve cards — creates fresh nodes with no inline style, and they flash up mid-wash.
     Measured in a virtual screen 2026-12-17: exactly that, once. So the same selector the reveal walks is written into
     a stylesheet once, keyed on a class on `<html>`, and the rule is scoped to `.wrap` — which is where every value
     lives and is the one place the GHOST LAYER never is (it is appended to `<body>`), because a rule that hid the
     ghosts too would leave nothing at all on screen during the fade-out. */
  function revealHoldRule(){
    try {
      if (document.getElementById("revealHoldCss")) return;
      var st = document.createElement("style");
      st.id = "revealHoldCss";
      st.textContent = "html.ps2d-wash .wrap " + REVEAL_SEL.split(", ").join(", html.ps2d-wash .wrap ") +
        "{opacity:0 !important}";
      (document.head || document.documentElement).appendChild(st);
    } catch (e) { /* no head: the inline hold is all there is, and it is what this replaces */ }
  }
  function revealWash(on){
    try { document.documentElement.classList[on ? "add" : "remove"]("ps2d-wash"); } catch (e) { /* no classList */ }
  }
  /* AND THEN BACK, slowly, one wave at a time. Every node is set to `0` and given the fade in the same breath, so the
     transition has a start to come from — and it must be the value the node is ALREADY computed at. That is the trap
     this cost: setting `opacity: 0` with a zero-length transition and then re-arming a long one in the same frame makes
     the browser interpolate the *change* over the new duration, so the "held" value faded down from 1 for seconds
     instead of starting at 0. Measured in a virtual screen 2026-12-17: `.net inline 0 computed 0.97`. In the ghost case
     the held wash rule is what keeps the computed value at 0, so the inline write lands on a node already at zero;
     without ghosts the nodes were created in this same task and have no previous style to interpolate from. */
  function revealUp(list, at, half){
    for (var i = 0; i < list.length; i++){
      (function(el, i){
        try {
          el.style.transition = "opacity " + half + "ms ease";
          el.style.opacity = "0";
          GHOST.done.push(el);
          setTimeout(function(){ try { el.style.opacity = "1"; } catch (e) {} }, at + (i % 6) * 10);
        } catch (e) { /* an element that will not animate is simply left as it was painted */ }
      })(list[i], i);
    }
  }
  /* THE TEXT THE WAVES CARVE UP: the numbers and names the boards and the timeline draw, never the opening or the
     cards — those are already animated, and two animations on one element look like a fault. The ghosts are skipped
     by hand: `.tlNum` is an unqualified selector, so a ghost clone would come back as one of its own subjects and be
     faded out and back in at the same time.
     ONE LIST, TWO USERS: `revealNodes()` selects with it, and the held wash below writes it into a stylesheet so the
     hold survives a repaint. */
  var REVEAL_SEL = "#board .ns, #board .nm, #board .num, .pnl .num, .pnl .nm, #tl .cap, #tl .num, #clock, #clockTot, .tlNum, #matchLine, #srcLine, #mapNote, #rb .nm, #rb .sc, #rb .mid b, #rb .mid span, #rb .win, #rb .lost, #bcols .kda, #bcols .net, #bcols .nums, #bcols .who b, #bcols .who i, #bcols .acct, #bcols .hd .v, #bcols .mode, #sbWrap td[data-k], #sbWrap .hname, #sbWrap .acct, #tb1Souls, #tb2Souls, #tb1KD, #tb2KD, #tb1St, #tb2St, #tb1Never, #tb2Never";
  function revealNodes(){
    /* EVERY VIEW, NOT JUST THE ONE THAT HAPPENED TO USE `.num`. The reveal was written for the map: its panes and the
       timeline are `.num`/`.nm` and it held those. The Board tab draws `#rb` (team names, the score, the duration) and
       `#bcols` (twelve cards: K/D/A, souls, the numbers line, level, account) and not one of them carries `.num` or
       `.nm` — so on the tab where a swap changes most, the numbers a reader is reading were the numbers that cut away.
       Measured in a virtual screen 2026-12-17: five ghosts, and not one of them a number. The Table's cells are
       `<td data-k>`, which is the same problem in a different shape.
       SMALL UNITS, AND THAT IS NOT A STYLE CHOICE. The first attempt held a whole card (`#bcols .pc`) and the ghost
       landed exactly on the card — L330px W582px against the card's L330 W582 — with its own text a few hundred pixels
       off inside it: a clone keeps its class names but not its `grid-template-columns`, and `REVEAL_LOOK` copies the
       longhands a font and a colour need, not the ones a grid needs, so the card's insides re-flowed while its box
       stayed put. A ghost is a picture of a value, so the unit is the node that holds the value. */
    var sel = REVEAL_SEL;
    var all = null, out = [];
    try { all = document.querySelectorAll(sel); } catch (e) { return []; }
    if (!all) return out;
    for (var i = 0; i < all.length; i++){
      if (GHOST && GHOST.layer){ try { if (GHOST.layer.contains(all[i])) continue; } catch (e) { /* held by nothing */ } }
      out.push(all[i]);
    }
    return out;
  }

  /* ---------------- the ghost layer: the old values, held still ----------------
     ONE LAYER, CREATED ONCE AND REUSED, pinned to the viewport because `getBoundingClientRect` answers in viewport
     coordinates and the document itself never scrolls (`html,body{overflow:hidden}`). It sits above the panels and
     below the tip, the modals and the versus veil, and it takes no pointer events, so it is a picture of the last
     match and not a thing anyone can click.
     A CLONE IS NOT A COPY OF THE LOOK. The clone keeps its class names, which is what keeps its text — same words,
     same ellipsis — but it lands outside `#board` and the panels, so every rule that shaped it as a descendant
     (`#board .num`, `.nw .nm`, `.tb .nm i`) stops applying. So the computed style is read off each original and each
     of its children, longhand by longhand, and the box is then set explicitly from the rectangle it was measured at.
     The ids are stripped: `#clock` cloned with its id is a second `#clock` on the page. */
  var GHOST = { layer: null, gen: 0, live: false, wave: [[], []], done: [] };
  var REVEAL_LOOK = ["font-family", "font-size", "font-weight", "font-style", "font-variant", "font-stretch",
    "font-feature-settings", "letter-spacing", "word-spacing", "line-height", "text-transform", "text-align",
    "text-indent", "text-shadow", "text-decoration-line", "text-decoration-color", "text-decoration-style",
    "white-space", "overflow-wrap", "word-break", "color", "display", "align-items", "justify-content",
    "flex-direction", "flex-wrap", "gap", "column-gap", "row-gap", "overflow", "text-overflow", "box-sizing",
    "vertical-align", "opacity", "visibility", "background-color", "background-image", "background-size",
    "background-position", "background-repeat", "border-radius", "transform", "filter", "mix-blend-mode",
    "width", "height", "min-width", "min-height", "max-width", "max-height",
    "padding-top", "padding-right", "padding-bottom", "padding-left",
    "-webkit-text-stroke-width", "-webkit-text-stroke-color", "-webkit-font-smoothing"];
  function revealLayer(){
    try {
      if (GHOST.layer && GHOST.layer.parentNode) return GHOST.layer;
      var d = document.createElement("div");
      d.id = "revealGhost";
      d.setAttribute("aria-hidden", "true");
      d.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;margin:0;padding:0;border:0;overflow:visible;" +
        "pointer-events:none;z-index:80;contain:layout style";
      document.body.appendChild(d);
      GHOST.layer = d;
      return d;
    } catch (e) { return null; }
  }
  function revealLook(src, dst){
    var cs = null;
    try { cs = getComputedStyle(src); } catch (e) { cs = null; }
    if (!cs || !dst || !dst.style) return;
    for (var i = 0; i < REVEAL_LOOK.length; i++){
      var v = "";
      try { v = cs.getPropertyValue(REVEAL_LOOK[i]); } catch (e) { v = ""; }
      if (!v) continue;
      try { dst.style.setProperty(REVEAL_LOOK[i], v); } catch (e) { /* a property this renderer will not take */ }
    }
  }
  /* ONE GHOST: the element it stands for, cloned, given that element's look, and pinned to the box it was measured in.
     Answers null when it cannot be built, which the caller reads as "do not animate this one". */
  function revealGhost(el, r){
    var g = null;
    try { g = el.cloneNode(true); } catch (e) { return null; }
    if (!g) return null;
    try {
      var dup = g.querySelectorAll("[id]");
      for (var k = 0; k < dup.length; k++){ try { dup[k].removeAttribute("id"); } catch (e) {} }
      try { g.removeAttribute("id"); } catch (e) {}
    } catch (e) { /* no ids to strip */ }
    revealLook(el, g);
    try {
      var sc = el.querySelectorAll("*"), dc = g.querySelectorAll("*");
      for (var i = 0; i < sc.length && i < dc.length; i++) revealLook(sc[i], dc[i]);
    } catch (e) { /* the children keep their inherited look, which is most of it */ }
    try {
      var s = g.style, w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
      s.setProperty("position", "absolute");
      s.setProperty("left", Math.round(r.left) + "px");
      s.setProperty("top", Math.round(r.top) + "px");
      s.setProperty("width", w + "px");
      s.setProperty("height", h + "px");
      s.setProperty("min-width", "0");
      s.setProperty("min-height", "0");
      s.setProperty("max-width", "none");
      s.setProperty("max-height", "none");
      s.setProperty("margin", "0");
      s.setProperty("box-sizing", "border-box");
      s.setProperty("opacity", "1");
      s.setProperty("visibility", "visible");
      s.setProperty("transition", "none");
      /* A PINNED PICTURE IS NOT A CLIPPED BOX. The clone inherits the stylesheet's `text-overflow: ellipsis` and
         `overflow: hidden`, so a ghost whose box is a few pixels narrower than its text draws "Dyna…" where the page
         said "Dynamo" — measured in a virtual screen 2026-12-17. The box is the one the text was measured in, so letting
         it overflow shows the word the reader was reading. */
      s.setProperty("overflow", "visible");
      s.setProperty("text-overflow", "clip");
      s.setProperty("pointer-events", "none");
      s.setProperty("user-select", "none");
      s.setProperty("-webkit-user-select", "none");
    } catch (e) { return null; }
    return g;
  }
  /* THE SNAPSHOT, TAKEN BEFORE THE PAINT REPLACES ANYTHING. Every node the reveal would animate is measured where it
     stands and cloned into the ghost layer, and the two waves are decided HERE, on the old boxes — so the split is the
     same rule as it always was, answered by the values that are about to disappear. Answers what it managed to hold
     still, so the caller can log it; an empty answer means the paint is free to do what it did before. */
  function revealSnapshot(){
    var out = { ghosts: 0, wave: [0, 0] };
    if (!REVEAL.on) return out;
    revealGhostClear();                       // an earlier reveal still in flight belongs to an older paint
    try {
      if (!document.body) return out;
      var nodes = revealNodes(), list = [], box = [];
      if (!nodes || !nodes.length) return out;
      for (var i = 0; i < nodes.length; i++){
        var r = null;
        try { r = nodes[i].getBoundingClientRect(); } catch (e) { r = null; }
        if (!r || !(r.width > 0) || !(r.height > 0)) continue;     // no box on screen: nothing to hold still
        if (!String(nodes[i].textContent || "").replace(/\s+/g, "")) continue;   // nothing to dissolve either
        list.push(nodes[i]); box.push(r);
      }
      if (!list.length) return out;
      var layer = revealLayer();
      if (!layer) return out;
      var split = revealWaves(list), made = 0;
      for (var wv = 0; wv < 2; wv++){
        for (var k = 0; k < split[wv].length; k++){
          var el = split[wv][k], at = -1;
          for (var j = 0; j < list.length; j++){ if (list[j] === el){ at = j; break; } }
          if (at < 0) continue;
          var g = revealGhost(el, box[at]);
          if (!g) continue;
          try { layer.appendChild(g); } catch (e) { continue; }
          GHOST.wave[wv].push(g);
          made++;
        }
      }
      if (!made){ revealGhostClear(); return out; }
      GHOST.gen++;
      GHOST.live = true;
      out.ghosts = made;
      out.wave = [GHOST.wave[0].length, GHOST.wave[1].length];
      return out;
    } catch (e) { revealGhostClear(); return out; }
  }
  /* THE OLD VALUES LEAVE, IN WAVE ORDER. */
  function revealGhostOut(list, at, half){
    for (var i = 0; i < list.length; i++){
      (function(el, i){
        try {
          el.style.transition = "opacity " + half + "ms ease";
          setTimeout(function(){ try { el.style.opacity = "0"; } catch (e) {} }, at + (i % 6) * 10);
        } catch (e) { /* a ghost that will not animate simply does not */ }
      })(list[i], i);
    }
  }
  /* THE LAYER GOES, AND NOTHING IS LEFT WITH A STALE STYLE: every real node the reveal touched gets its inline opacity
     and transition back to the stylesheet. Safe to call twice, safe to call when there was never a reveal. */
  function revealGhostClear(){
    var l = GHOST.layer;
    try { if (l && l.parentNode) l.parentNode.removeChild(l); } catch (e) { /* already gone */ }
    GHOST.layer = null;
    revealWash(false);                 // a wash left on by a failed reveal would hide the page for ever
    for (var i = 0; i < GHOST.done.length; i++){
      try { GHOST.done[i].style.opacity = ""; } catch (e) {}
      try { GHOST.done[i].style.transition = ""; } catch (e) {}
      try { if (!GHOST.done[i].getAttribute("style")) GHOST.done[i].removeAttribute("style"); } catch (e) {}
    }
    GHOST.done = [];
    GHOST.wave = [[], []];
    GHOST.live = false;
  }
  /* ONE LINE, IN THE CHANNEL THE PAGE ALREADY REPORTS THROUGH, so the effect can be read in the console instead of
     photographed. (The call that stood here said `note(...)`, which is not defined in this scope — the ReferenceError
     was eaten by the very try/catch around it, so the line the reveal was supposed to leave never appeared.) */
  function revealNote(text){
    try { if (typeof console !== "undefined" && console && console.log) console.log(text); } catch (e) {}
    try { artLog(text); } catch (e) { /* no reporter */ }
  }
  /* THE WASH, AFTER THE PAINT — three beats, in this order, and the order is the whole point. It is what `SWAP_WASH`
     true runs; with it false the swap is `revealFade` below and none of this happens.
       1. EVERY PIECE OF TEXT LEAVES, in the mark's two waves: the values over the green mass go first, the rest follow
          one wave later. What fades is the GHOST LAYER, because the real nodes were wiped by `resetForMatch` before the
          fetch — the ghosts are the only copy of what the reader was reading, and holding them through the load is
          what makes this possible at all.
       2. THE SWAP HAPPENS WHILE NOTHING IS LEGIBLE. It has already happened, in fact: the new values were painted
          before this function ran. They are held at zero opacity from that paint until the last ghost is gone, so the
          reader never sees two numbers in one box, and never sees an emptied box either — the screen is simply blank of
          text for `HOLD_MS`, long enough to read as a beat, short enough not to read as a failure.
       3. THEN IT COMES BACK, slowly, in the same two waves and the same order — so a value returns where it left,
          and the eye follows the same path out and in.
     The owner's words for the version this replaces: "the text still cut away and I saw this all empty" (a reload, no
     ghosts) and then "fade out old data gone, new data hidden, fade out so it looks like nothing is there" (a
     cross-dissolve, two half-visible numbers in one box). A sequential wash is the answer to both.
     WITHOUT GHOSTS — the first load of a document, a page whose fetch finished before anything was drawn — there is
     nothing to take away, so it is beat three only. */
  /* A PLAIN CROSSFADE — out, then in, one beat each, nothing in between (`SWAP_WASH` false).
     The old values are the ghost layer and the new ones are the real nodes, exactly as in the wash: the ghosts leave
     over one `half`, the answers are held invisible from the paint until they are gone, and then they come up over the
     next `half`. What is gone is the lattice, the second wave, and the held rule — so there is no window in which the
     page is blank and no order for the eye to follow, which is what "a normal fade" means. */
  function revealFade(half, gen){
    var have = GHOST.live && (GHOST.wave[0].length || GHOST.wave[1].length);
    var nodes = revealNodes(), live = (nodes && nodes.length) ? nodes : [];
    if (!live.length && !have){ return 0; }
    if (!have){
      // nothing was on screen to take away (a first load): the answers simply arrive
      revealHold(live);
      revealUp(live, 0, half);
      setTimeout(function(){ if (GHOST.gen === gen) revealGhostClear(); }, half + 80);
      revealNote("reveal: plain crossfade, nothing to take away, " + live.length + " values in over " + half + "ms");
      return live.length;
    }
    var old = GHOST.wave[0].concat(GHOST.wave[1]);
    revealGhostOut(old, 0, half);          // OUT: every ghost at once, no wave order
    revealHold(live);                      // and the answers are invisible from this paint until they have gone
    setTimeout(function(){
      if (GHOST.gen !== gen) return;
      revealUp(live, 0, half);             // IN: the same beat for every value
      revealNote("reveal: plain crossfade, " + old.length + " ghosts out, " + live.length + " values in, one beat each");
    }, half);
    setTimeout(function(){ if (GHOST.gen === gen) revealGhostClear(); }, half + half + 80);
    return old.length;
  }
  function revealPlay(){
    if (!REVEAL.on) return 0;
    var half = Math.max(120, REVEAL.FADE_MS / 2), gen = GHOST.gen;
    if (!SWAP_WASH) return revealFade(half, gen);
    var back = REVEAL.FADE_MS + half + REVEAL.HOLD_MS;      // the instant the last ghost is gone, plus the held beat
    if (GHOST.live && (GHOST.wave[0].length || GHOST.wave[1].length)){
      try {
        var nodes = revealNodes(), waves = (nodes && nodes.length) ? revealWaves(nodes) : [[], []];
        /* 1. OUT, in wave order */
        for (var wv = 0; wv < 2; wv++) revealGhostOut(GHOST.wave[wv], wv * REVEAL.FADE_MS, half);
        /* 2. HELD: the answers are invisible from this paint by the wash rule and by nothing else — no inline opacity,
              because an inline write here would be interpolated over the fade armed for beat three */
        revealHoldRule();
        revealWash(true);
        /* 3. BACK, in the same order, starting when the last ghost has gone. The inline zero is written while the rule
              still holds the node at zero, and the rule comes off in the same breath — so nothing jumps, and every wave
              then rises on its own delay. */
        setTimeout(function(){
          if (GHOST.gen !== gen) return;
          for (var uw = 0; uw < 2; uw++) revealUp(waves[uw], uw * REVEAL.FADE_MS, half);
          revealWash(false);
        }, back);
        setTimeout(function(){ if (GHOST.gen === gen) revealGhostClear(); }, back + REVEAL.FADE_MS + half + 80);
        revealNote("reveal: " + (GHOST.wave[0].length + GHOST.wave[1].length) + " ghosts out, " +
          GHOST.wave[0].length + " then " + GHOST.wave[1].length + " at +" + REVEAL.FADE_MS + "ms, " +
          nodes.length + " values held " + back + "ms and back in " + waves[0].length + "/" + waves[1].length);
        return GHOST.wave[0].length + GHOST.wave[1].length;
      } catch (e) { revealGhostClear(); }
    }
    try {
      var live = revealNodes();
      if (!live || !live.length) return 0;
      var w = revealWaves(live);
      revealHold(live);
      revealUp(w[0], REVEAL.HOLD_MS, half);
      revealUp(w[1], REVEAL.HOLD_MS + REVEAL.FADE_MS, half);
      setTimeout(function(){ if (GHOST.gen === gen) revealGhostClear(); }, REVEAL.HOLD_MS + REVEAL.FADE_MS * 2 + 80);
      revealNote("reveal: 0 ghosts, " + live.length + " values fade in, " + w[0].length + " first, " +
        w[1].length + " after " + REVEAL.FADE_MS + "ms (nothing was on screen to take away)");
      return live.length;
      return nodes.length;
    } catch (e) { return 0; }
  }
  try { window.PS2DReveal = revealPlay; } catch (e) { /* no window */ }
  /* THE TIMING, FOR WHOEVER IS LOOKING AT IT RATHER THAN READING IT. `FADE_MS` is 1.25 s, so the whole crossfade settles
     in under two seconds — too fast to photograph without luck, which is exactly why the reveal was unit-tested and
     unseen for a day. Exposing the object the waves read lets a harness (or a console, or a virtual screen) stretch the
     same transition to seconds and photograph the middle of it. Nothing reads this at runtime; the page behaves the
     same whether or not anyone touches it. */
  try { window.PS2DRevealCfg = REVEAL; } catch (e) { /* no window */ }
  /* Has this page been handed the game's own board for this match, and has it not drawn it yet. */
  function gameHave(id){ return !!(GAME && GAME.id === String(id) && !GAME.spent); }

  /* ---------------- the board arrives into the page that is already open ----------------
     WHAT USED TO HAPPEN, IN THE OWNER'S WORDS: "the text still cut away and i saw this all empty" (2026-12-17). The pak
     answered `2DPS:WANT:BOARD` by REOPENING the panel with a fresh `&g=` and `&r=1` — and an open is a document. The
     page that had the scoreboard on it was destroyed, the new one started from nothing, and what was on screen in
     between was the shell: header reading `no match`, `no source`, empty panes. A crossfade cannot cross a document
     boundary — the ghost layer dies with the document it belongs to — so the crossfade added for exactly this case
     could never be seen. Nothing was wrong with the reveal; it was being handed a page with nothing to dissolve.
     THE CHANNEL THAT DOES NOT RELOAD IS THE FRAGMENT. `SetURL(url + "#g=<payload>")` is a same-document navigation —
     the thing a person does by typing a `#` in an address bar: no fetch, no script restart, and `hashchange` fires in
     a page still holding the old numbers, which is the state the ghost layer needs. Three other mods in this game push
     JSON through the same channel (QOLLOCK's storage bridge, HPv2's store, Orange Track's tracker); the pak keeps its
     reopen as the fallback for a panel that has gone away.
     THE KEY IS `g=`, THE SAME ONE THE QUERY USES, and that is the point rather than laziness: `HASH` reads the query
     and then the hash, so if a client does reload on the fragment the board still draws on the FIRST frame of the new
     document instead of leaving a second empty one. In place is what makes the crossfade possible; either way the
     reader stops waiting for a board the pak has already read. */
  var DELIVER = { id: "" };
  function boardInHash(){
    /* A PAYLOAD ENDS AT A `#` AS WELL AS AT A `&`: `#g=<board>#gs=<series>` is one fragment carrying two keys while the
       graphs stream in, and a payload that swallowed the second one would fail its own length check and be refused. */
    var m = /(?:^|[#&])g=([^&#]+)/.exec(String(location.hash || ""));
    return m ? m[1] : "";
  }
  function deliverBoard(){
    var raw = boardInHash();
    if (!raw) return false;
    var board = null;
    try { board = gameBoard(decodeURIComponent(raw)); } catch (e) { board = null; }
    if (!board) return false;                        // damaged on the way: the ordinary load is already asking for it
    var id = String(board.id || "");
    if (!id || DELIVER.id === id) return false;      // once per document per match, so a delivery cannot loop
    DELIVER.id = id;
    /* AN OLDER READ IS NOT NEWS. The fragment carries what the pak read a moment ago, and a page holding a fresher
       board of its own must not be talked back into an older one. `at` is the pak's own read stamp. */
    if (GAME && !GAME.spent && String(GAME.id) === id && Number(board.at) <= Number(GAME.at)) return false;
    var had = !!(GAME && String(GAME.id) === id);
    GAME = board;
    board.spent = false;                             // unspent is what `gameHave` asks: this one has not been drawn yet
    try {
      document.title = "2DPS:NOTE board over the fragment, " + raw.length + " chars, " +
        (board.band && board.band.length ? board.band.length + " band columns" : "no band") +
        (had ? ", replacing one already here" : ", first one for this document");
    } catch (e) { /* no document */ }
    /* THE READER'S PLACE. A delivery lands on a page somebody is looking at: the clock they had, the tab they chose,
       playing or paused. `RESUME` is the slot `watchBox` already uses for the same reason, and the load clears it. */
    if (String(CURRENT || "") === id) RESUME = { id: id, t: clockT, playing: playing };
    /* A LANDING OWES ONE PAINT WHATEVER THE LOAD DOES. The load below paints on success, but it can be superseded
       or fail — and a board that landed on a paused page must not wait for a clock that is not running. */
    PAINT_DUE = true;
    loadInto(id);            // the one path that snapshots the old values, paints, and dissolves the ghosts
    return true;
  }

  /* ---------------- the game's own graphs, one series at a time ----------------
     THE OTHER HALF OF `#gs=`, AND UNTIL NOW THERE WAS NO OTHER HALF. The pak reads all seventeen types the post-game
     Graphs screen offers and hands each one over as `SetURL(<url> + "#gs=<key>:<payload>")` — a same-document
     navigation, one fragment per type, each replacing the last (`docs/HANDOFF_GRAPHS.md`, slice 2, which is the design
     and `docs/PITFALLS.md` has the channel's limits). Nothing on this side read that key, so seventeen messages arrived
     per match and every one was ignored. Nothing reported an error, because an unrecognised fragment is not one: the
     pak logged seventeen sends and the page simply had nowhere to put them. This is the reader.

     THE CONTRACT IS THE PAK'S `graphPayload()` AND ITS COMMENT IS THE SPECIFICATION (mods/2d-poststats/…/2d_poststats.js).
     Fourteen fields on `~`, rows on `!`, values on `.`, one payload per series:
        0  "2"          the payload's own version — a page that meets another decodes nothing rather than guessing
        1  key          soulsCollected, soulsBySource, … — the same key the fragment names before the colon
        2  engineId     `type_<n>` in the screen's dropdown, or -1 when only the label named it
        3  label        what the screen calls it, escaped ("Souls%20by%20Source")
        4  kind         pair (the two teams) | named (labelled categories) | players (a row per player)
        5  unit         souls | soulsPerMin | health | damage | count | s | percent | ""
        6  scale        decimal places the tooltip printed
        7  names        the row names, `!`-joined, escaped
        8  colours      six hex digits per swatch (or an escaped colour word), `!`-joined
        9  keys         one per row, "<name index>.<slot>.<hero>.<colour index>", 1-based into those dictionaries
       10  times        the tooltip's own clock per column, in seconds, `.`-joined
       11  series       one list per row, `.`-joined, one value per COLUMN, `""` where the row had no value — a player
                         on zero is left out of the tooltip, and no value is not the same number as zero
       12  total        the tooltip's own total, `.`-joined
       13  len          the whole payload's length, so one cut short is refused instead of drawn
     A VALUE IS AN INTEGER AND A SCALE: "2.33s" travels as 233 with unit "s" and scale 2, because `.`, `!` and `~` are
     the separators. The division by 10^scale happens once, here, and nothing downstream knows the channel's arithmetic.

     WHAT LANDS, AND WHAT IS ONLY KEPT. Two of the seventeen have a home on this page already. `soulsCollected` is the
     two teams' souls at each column, so the band is drawn from it when the record has no per-second series of its own —
     which is the whole point of the channel: that is the record read off the game's own scoreboard, where the box has
     nothing and the band used to say `band needs the replay` for ever. `soulsBySource` is decoded and kept: it is the
     panel's own labelled buckets and no pane here draws them yet, which is a decision about the page and not about the
     channel. The other fifteen are kept the same way — available, unread — and nothing on screen claims otherwise.
  */

  var GRAPHS = { id: "", by: {}, count: 0, at: 0 };

  /* ONE INTEGER FIELD, OR NaN. `Number("")` is 0, and every empty field in this payload means "not read", so a blank
     must not become a number here. */
  function graphInt(text){
    var t = String(text === undefined || text === null ? "" : text);
    if (!/^-?\d+$/.test(t)) return NaN;
    return parseInt(t, 10);
  }
  function graphText(text){
    var t = String(text === undefined || text === null ? "" : text);
    if (!t) return "";
    try { return decodeURIComponent(t); } catch (e) { return t; }
  }
  /* A field's entries, with an empty field read as no entries at all rather than one empty one. The positions in `names`
     and `colours` are what the row keys index, so nothing here is ever filtered: order is the contract. */
  function graphList(text, sep){
    var t = String(text === undefined || text === null ? "" : text);
    return t === "" ? [] : t.split(sep);
  }

  /* ONE PAYLOAD -> ONE SERIES, or null when it does not check out. EVERY refusal is whole: a series that arrived
     damaged is not drawn in part, because a curve with a hole in it reads as data. */
  function graphSeries(payload){
    var raw = String(payload || "");
    if (!raw) return null;
    var p = raw.split("~");
    if (p.length !== 14) return null;                       // the contract is fourteen fields; another one is another contract
    if (String(p[0]) !== "2") return null;                  // a version this page does not know decodes nothing
    if (graphInt(p[13]) !== raw.length) return null;        // the length counts itself: this is the truncation check
    var key = String(p[1] || "");
    if (!key) return null;
    var scale = graphInt(p[6]);
    if (!isFinite(scale) || scale < 0 || scale > 6) return null;
    var factor = Math.pow(10, scale);
    var times = graphList(p[10], ".").map(graphInt);
    if (!times.length || times.some(function(t){ return !isFinite(t); })) return null;
    var names = graphList(p[7], "!").map(graphText);
    var colours = graphList(p[8], "!").map(graphText);
    var keys = graphList(p[9], "!");
    var lists = graphList(p[11], "!");
    if (!keys.length || keys.length !== lists.length) return null;
    var rows = [];
    for (var i = 0; i < keys.length; i++){
      var k = String(keys[i] || "").split(".");
      var atName = graphInt(k[0]), slot = graphInt(k[1]), hero = graphInt(k[2]), atColour = graphInt(k[3]);
      if (k.length !== 4 || !isFinite(atName) || !isFinite(slot) || !isFinite(hero) || !isFinite(atColour)) return null;
      if (atName < 0 || atName > names.length || atColour < 0 || atColour > colours.length) return null;
      var cells = String(lists[i] || "").split("."), values = [];
      if (cells.length !== times.length) return null;       // one value per column, or this is not this series
      for (var c = 0; c < cells.length; c++){
        if (cells[c] === ""){ values.push(null); continue; } // no value is not zero
        var v = graphInt(cells[c]);
        if (!isFinite(v)) return null;
        values.push(v / factor);
      }
      rows.push({ name: atName ? names[atName - 1] : "", slot: slot, hero: hero,
        colour: atColour ? colours[atColour - 1] : "", values: values });
    }
    var total = [];
    graphList(p[12], ".").forEach(function(n){ var v = graphInt(n); if (isFinite(v)) total.push(v / factor); });
    return { v: "2", key: key, engineId: graphInt(p[2]), label: graphText(p[3]), kind: String(p[4] || ""),
      unit: String(p[5] || ""), scale: scale, names: names, colours: colours, rows: rows, times: times, total: total,
      chars: raw.length };
  }

  /* THE MATCH A SERIES BELONGS TO. A graph payload carries NO match id, on purpose — the pak only streams for the match
     it is serving, so the two can never disagree — which leaves this page to name it. The record on screen first, then
     the board a delivery just handed over (a delivery is announced before the load that follows it has set `MATCH`),
     then the id the URL names. `GRAPHS` keeps one match's series at a time so a stray fragment cannot paint over
     another match's band. */
  function graphMatch(){
    return String((MATCH && MATCH.id) || CURRENT || (GAME && GAME.id) || (HASH && HASH.m) || "");
  }

  function graphInHash(){
    /* THE PAYLOAD NEVER CARRIES `&` — `~`, `!` and `.` are its separators — so this stops at the first one, and `gs=`
       cannot be mistaken for the board's `g=` because that one needs its `=` immediately. */
    var m = /(?:^|[#&])gs=([^&]+)/.exec(String(location.hash || ""));
    return m ? m[1] : "";
  }

  /* ONE FRAGMENT -> ONE STORED SERIES, and the paint that follows if it is the band. Read on `hashchange`, and once at
     boot for the case a client reloads on the fragment: the store is what makes both the same, and a reload then lands
     its series in the ordinary load instead of drawing nothing. */
  function deliverGraph(){
    var raw = graphInHash();
    if (!raw) return false;
    var cut = raw.indexOf(":");
    if (cut <= 0) return false;
    var key = raw.slice(0, cut), body = raw.slice(cut + 1), series = null;
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(key)) return false;
    try { series = graphSeries(body); } catch (e) { series = null; }
    if (!series){
      /* THE HOST THAT RE-ENCODES THE WHOLE FRAGMENT. The pak writes the payload as it stands — `~`, `!` and `.` are its
         own separators and a name arrives already `%20`-escaped — and a URL that comes back percent-encoded whole has no
         `~` left to split on. So the second reading is the decoded one. The length field counts the pak's characters,
         which is exactly why this is two attempts and not one decode up front: decode first and a payload that arrived
         intact is a known length short of what it claims, and refused. */
      try { series = graphSeries(decodeURIComponent(body)); } catch (e) { series = null; }
    }
    if (!series){ noteLine("graph " + key + " refused: " + body.length + " chars did not check out"); return false; }
    /* THE KEY IS NAMED TWICE, once by the fragment and once inside it. A payload under another series' name is a fault
       in the channel and not data, so the two have to agree. */
    if (series.key !== key){ noteLine("graph " + key + " refused: its payload calls itself " + series.key); return false; }
    var id = graphMatch();
    if (!id){ noteLine("graph " + key + " refused: this document names no match to put it on"); return false; }
    if (GRAPHS.id !== id){ GRAPHS.id = id; GRAPHS.by = {}; GRAPHS.count = 0; }
    GRAPHS.by[key] = series;
    GRAPHS.count = Object.keys(GRAPHS.by).length;
    GRAPHS.at = Date.now();
    noteLine("graph " + key + " for " + id + ": " + series.rows.length + " row(s), " + series.times.length +
      " column(s), " + series.chars + " chars, " + (series.unit || "no unit") +
      (series.scale ? " at scale " + series.scale : ""));
    /* THE SERIES LANDED, SO ONE FULL PAINT IS DUE — landGraphBand below draws the timeline only, and on a paused
       page nothing else would ever repaint the panes the new numbers belong to. */
    PAINT_DUE = true;
    landGraphBand();
    return true;
  }

  /* IS THE BAND'S OWN SOURCE MISSING. The same test `startLoad` makes for `hasSeries`, and for the same reason: a
     replay's board family is finer than forty hovers, so a graph fragment never replaces one — it fills the case that
     has nothing, which is the board read off the game's own post-game screen. */
  function bandMissing(){
    if (MI && MI.timeline && MI.timeline.length) return false;
    for (var i = 0; i < players.length; i++){
      if (players[i] && players[i].stats && players[i].stats.length) return false;
    }
    return true;
  }

  /* The graph column whose clock is nearest this band column's. The band is forty columns over the record's duration and
     the graph is the panel's own columns; where the two agree — forty and forty, which is what the reader reads — this is
     the identity, and where they do not it takes the panel's nearest column rather than interpolating a number the
     screen never printed. */
  function graphColumnAt(times, t){
    var best = 0, gap = Infinity;
    for (var i = 0; i < times.length; i++){
      var d = Math.abs(Number(times[i]) - t);
      if (d < gap){ gap = d; best = i; }
    }
    return best;
  }

  /* THE BAND OUT OF THE PANEL'S OWN GRAPH. `soulsCollected` is `kind: "pair"`: two rows, the two teams, one value per
     column, so the lead the band draws is the first minus the second — the same number the pak's `band` field carries,
     and the one thing a scoreboard cannot have. A hole in either row voids the whole band: a lead drawn through a gap
     looks like data and is not. */
  function landGraphBand(){
    var id = String((MATCH && MATCH.id) || CURRENT || "");
    if (!id || GRAPHS.id !== id) return false;
    var g = GRAPHS.by.soulsCollected;
    if (!g || g.kind !== "pair" || g.rows.length < 2 || g.times.length < 2) return false;
    if (!bandMissing()) return false;                       // a replay outranks forty hovers
    if (!DURATION) return false;                            // no length, no columns to lay it over
    var a = g.rows[0].values, b = g.rows[1].values, lead = [], one = [], two = [];
    for (var c = 0; c < COLUMNS; c++){
      var t = COL_T.length === COLUMNS ? COL_T[c] : (c / (COLUMNS - 1)) * DURATION;
      var j = graphColumnAt(g.times, t), va = a[j], vb = b[j];
      if (typeof va !== "number" || typeof vb !== "number") return false;   // a hole voids the field, as the pak's does
      one.push(va); two.push(vb); lead.push(Math.round(va - vb));
    }
    for (c = 0; c < COLUMNS; c++){ SERIES.lead[c] = lead[c]; SERIES.w1[c] = one[c]; SERIES.w2[c] = two[c]; }
    var tl = document.getElementById("tl"), note = document.getElementById("tlNote");
    if (tl) tl.classList.remove("noseries");
    if (note){
      note.textContent = "band from the game's own graph";
      note.title = "There is no replay for this match yet, so the lead is drawn from the game's own Souls Collected " +
        "graph: " + g.times.length + " columns read off the post-game screen by the mod, each the two teams' souls at " +
        "that moment. The replay replaces it when it lands.";
    }
    buildTimeline();
    fitPlot();
    paintTimeline();
    noteLine("band from the graph: " + lead.length + " columns, largest lead " + Math.max.apply(null, lead));
    return true;
  }

  /* THE BAND THE BOARD FRAGMENT CARRIED, landed into the painted series. The board payload's `band` field is the
     team-0 soul lead at each stock graph column, read off the post-game screen beside the document — until now it
     was decoded, gated (askBandOnce) and noted, and never painted: the band on screen came only from the record's
     own per-second series or the #gs= graph stream, so a board-only match dropped on the floor the field the pak
     worked to read. This lands it, mirroring landGraphBand: only when the record has no per-second series of its
     own (a replay outranks the scoreboard's columns), only when there is a duration to lay the columns over, and
     only when at least one column read — the decoder already voids an all-unread band. Did-not-read columns stay
     NaN in SERIES.lead and the painter skips them (buildBandCurve). The graph stream outranks this when it arrives:
     landGraphBand is called after this one and writes the same slots. Only the lead is landed — the field carries
     no per-team souls, and SERIES.w1/w2 are write-only today. The sign convention matches SERIES.lead already:
     positive is the page's team 1 (the document's team 0) ahead. */
  function landBoardBand(){
    var id = String((MATCH && MATCH.id) || CURRENT || (GAME && GAME.id) || "");
    if (!id || !GAME || String(GAME.id) !== id) return false;
    var band = GAME.band;
    if (!band || !band.length) return false;
    if (!bandMissing()) return false;                       // a replay outranks the scoreboard's columns
    if (!DURATION) return false;                            // no length, no columns to lay it over
    var lead = [], read = 0, c;
    for (c = 0; c < COLUMNS; c++){
      /* the field's columns are the panel's stock columns; where the counts disagree, take the band column nearest
         this plot column by proportion rather than interpolating a number the screen never printed */
      var bi = band.length === COLUMNS ? c : Math.round((c / (COLUMNS - 1)) * (band.length - 1));
      var v = band[bi];
      var ok = typeof v === "number" && isFinite(v);
      lead.push(ok ? v : NaN);                              // did-not-read stays did-not-read
      if (ok) read++;
    }
    if (!read) return false;
    for (c = 0; c < COLUMNS; c++){ SERIES.lead[c] = lead[c]; }
    var tl = document.getElementById("tl"), note = document.getElementById("tlNote");
    if (tl) tl.classList.remove("noseries");
    if (note){
      note.textContent = "band from the game's own scoreboard";
      note.title = "There is no replay for this match yet, so the lead is drawn from the band the mod read off the " +
        "post-game scoreboard and carried in the URL: " + band.length + " columns, the team-0 soul lead at each, " +
        "with the columns that did not read left as gaps. The replay or the graph stream replaces it when it lands.";
    }
    buildTimeline();
    fitPlot();
    paintTimeline();
    var largest = 0;
    for (c = 0; c < lead.length; c++){
      if (isFinite(lead[c]) && Math.abs(lead[c]) > Math.abs(largest)) largest = lead[c];
    }
    noteLine("band from the board: " + read + " of " + COLUMNS + " columns read, largest lead " + largest);
    return true;
  }

  /* ONE ASK, ONE STREAM. `2DPS:WANT:GRAPHS <id>` is the third request the pak answers and the only one that keeps
     sending after it: one fragment per type as each is read, ~11 s for the whole menu and ~1.5 s for the two this page
     draws. It is asked for on the same branch as the band — a board, and nothing per-second behind it — because that is
     the case the channel exists for. */
  function askGraphsOnce(id){
    id = String(id || "");
    if (!id) return;
    if (GRAPHS.id === id && GRAPHS.by.soulsCollected) return;   // it has already landed: there is nothing to ask for
    askPak("GRAPHS", id);
  }

  /* ---------------- which match? ----------------
     The pak opens this panel with no match id when the game's own page is throttled, so the first question is not what
     is wrong with a match but which match. ONE rule decides what an id is, and every way in uses it: trim, drop anything
     from the first colon (the #m=<id>:<t> clock form this page already reads), then six to twenty digits. Nothing else
     counts — a malformed id is not a match, and it is not an error either, it is the picker. */

  /* ---------------------------------------------------------------- the picker's two questions
     This card answers "we do not know which match" — and it must never answer it by guessing. The pak opens the panel
     with no id when the game's own page is throttled, and that page's retry card never fills the id in, so nothing on
     this side can know which match was just played. Therefore: no row is ever labelled as if it were his, and every
     row says in words that it is a cached match and probably not the one he played; the only automatic thing is the
     pak's own navigation, so the card asks him to wait rather than substituting.

     Two modes, one list:
       "noid"  — nothing is known: the most recent cached match is a single primary action, the next two are rows;
       "other" — a match id IS known and is not ready (or hit a quota wall): the same list, framed as a deliberate
                 choice of a DIFFERENT match, while the wait for the known one keeps running behind it. */
  var PICK_MODE = "noid", PICK_ID = "", PICK_TIMER = 0, PICK_OPEN = false, PICK_COUNT = -1;

  function pickEl(id){ return document.getElementById(id); }

  /* The static half of the card, per mode. Neither mode ever claims to know which match is being played, and neither
     opens on a list: the list is behind one collapsed disclosure, and only in "other" mode — which a person has already
     asked for by pressing "Open another cached match" — is it open. */
  function pickChrome(){
    var code = pickEl("pickCode"), title = pickEl("pickTitle"), hint = pickEl("pickHint"),
        bar = pickEl("pickBar"), quiet = pickEl("pickQuiet"), qid = pickEl("pickQuietId"),
        disc = pickEl("pickDisc"), shelf = pickEl("pickShelf"), back = pickEl("pickBackRow"),
        lead = pickEl("pickLead"), list = pickEl("pickList");
    var other = PICK_MODE === "other";
    if (other){
      if (code) code.textContent = "match " + PICK_ID + " not ready";
      if (title) title.textContent = "Open a different match instead";
      if (hint) hint.textContent = "The companion is still preparing " + PICK_ID + " and this page keeps asking: it will " +
        "open by itself when that match is ready. Anything below is a different match.";
      if (bar) bar.style.display = "none";
      if (qid) qid.textContent = PICK_ID;
      if (quiet) quiet.style.display = "";
      if (disc) disc.style.display = "none";
      if (shelf) shelf.classList.add("open");          // asked for: the list is the point of this mode
      if (back) back.style.display = "";
      PICK_OPEN = true;
    } else {
      if (code) code.textContent = "no match id";
      if (title) title.textContent = "The game has not named this match";
      if (hint) hint.textContent = "Valve is throttling the post-game page, so its retry card never fills in the id and " +
        "this page cannot know which match you just played. The panel switches to it by itself the moment the game names " +
        "it, so if this is the match you just played, wait a moment.";
      if (bar) bar.style.display = "";
      if (quiet) quiet.style.display = "none";         // nothing is being waited for by id: the sentence above says it
      if (disc) disc.style.display = "";
      if (shelf) shelf.classList.toggle("open", PICK_OPEN);
      if (back) back.style.display = "none";
      if (!PICK_OPEN){ if (lead) lead.innerHTML = ""; if (list) list.innerHTML = ""; }
    }
    pickDiscLabel();
  }

  function pickDiscLabel(){
    var disc = pickEl("pickDisc");
    if (!disc) return;
    disc.textContent = "cached matches" + (PICK_COUNT > 0 ? " (" + PICK_COUNT + ")" : "");
    disc.setAttribute("aria-expanded", PICK_OPEN ? "true" : "false");
    disc.classList.toggle("open", PICK_OPEN);
  }

  function showPicker(mode){
    openingHide();                    // a picker over a spinning wheel is two answers to the same question
    revealGhostClear();               // and the last match's numbers are not an answer either
    PICK_MODE = mode === "other" ? "other" : "noid";
    if (PICK_MODE === "noid") PICK_ID = "";
    PICK_OPEN = PICK_MODE === "other";
    var el = pickEl("picker");
    if (el) el.classList.add("on");
    var r = pickEl("reason");
    if (r) r.classList.remove("on");
    pickChrome();
    pickCount();                 // the disclosure's own number: one loopback request, no quota
    if (PICK_OPEN) pickLoad();   // "other" mode wants the rows immediately
    else { pickSchedule(); recentLoad(); }
  }

  function hidePicker(){
    var el = pickEl("picker");
    if (el) el.classList.remove("on");
    if (PICK_TIMER){ clearTimeout(PICK_TIMER); PICK_TIMER = 0; }   // closed means closed: no more loopback traffic
  }

  /* While the card is up it re-reads the companion every 3 s, which costs no network and no quota, so a match the
     helper finishes fetching appears without a reload. It stops the moment the card closes, and does nothing at all
     while the list is collapsed. */
  function pickSchedule(){
    if (PICK_TIMER){ clearTimeout(PICK_TIMER); PICK_TIMER = 0; }
    var el = pickEl("picker");
    if (!el || !el.classList.contains("on")) return;
    if (!PICK_OPEN) return;                    // nothing on screen to refresh: no timer, no traffic
    PICK_TIMER = setTimeout(function(){
      PICK_TIMER = 0;
      var again = pickEl("picker");
      if (!again || !again.classList.contains("on")) return;
      pickLoad();
    }, 3000);
  }

  // The picker's hint, with the companion's own gate appended when it reports one (and nothing when it does not).
  function pickHintText(text){
    var hint = pickEl("pickHint");
    if (!hint) return;
    var gate = companionGate();
    hint.textContent = text + (gate ? " " + gate : "");
  }
  function pickNote(text){
    var hint = pickEl("pickHint");
    if (hint) hint.textContent = text;
    var list = pickEl("pickList"), lead = pickEl("pickLead");
    if (list) list.innerHTML = "";
    if (lead) lead.innerHTML = "";
    // a note is not always the end of the list: what this page has opened before is still openable with no companion
    seenPickAppend();
    pickSchedule();
  }

  /* ---------------- the match just played, when the game will not say ----------------
     The pak announces every match it sees to the companion, so the helper knows the newest one even when Valve's page
     refused to name it: GET /recent answers {id, at, age_s, state, source, cached}. That is the ONLY thing on this
     path that can support the words "you just played": an id plus an age under two hours. Anything else — an old
     announcement, or none — falls back to the card with the disclosure, and nothing is ever substituted for a match
     this page cannot know. One request on open; the 2 s status poll that already exists takes over from there. */
  var RECENT_MAX_AGE = 2 * 3600;

  function ageWord(sec){
    var secs = Math.max(0, Math.round(Number(sec) || 0));
    if (secs < 90) return "under a minute ago";
    var m = Math.round(secs / 60);
    if (m < 60) return m + (m === 1 ? " minute ago" : " minutes ago");
    var h = Math.floor(m / 60), rest = m % 60;
    return h + (h === 1 ? " hour" : " hours") + (rest ? " " + rest + (rest === 1 ? " minute" : " minutes") : "") + " ago";
  }

  function pickRecentText(text){
    var hint = pickEl("pickHint");
    if (hint) hint.textContent = text;
  }

  function recentLoad(){
    probeLocal().then(function(up){
      if (!up) return false;
      return fetchIn(LOCAL_BASE + "/recent", { mode: "cors", cache: "no-store" }, LOCAL_TIMEOUT_MS,
        "the local companion").then(function(r){
        return r.ok ? r.json() : null;
      }).then(function(doc){
        return recentApply(doc);
      }).catch(function(){ return recentApply(null); });
    }).catch(function(){ /* nothing to say: pickChrome already said it */ });
  }

  function recentApply(doc){
    var card = pickEl("picker");
    if (!card || !card.classList.contains("on") || PICK_MODE !== "noid") return false;   // the card moved on
    var id = doc && matchId(doc.id);
    // an absent age is not an age of zero: null/undefined must not reach the comparison below as 0
    var hasAge = !!(doc && doc.age_s !== null && doc.age_s !== undefined && isFinite(Number(doc.age_s)));
    var age = hasAge ? Number(doc.age_s) : NaN;
    var state = doc ? String(doc.state || "") : "";
    var source = doc ? String(doc.source || "") : "";
    var announced = source === "announced";
    var verb = announced ? "announced" : "recorded";
    if (!id || !hasAge || age < 0 || age > RECENT_MAX_AGE){
      // nothing recent enough to offer as "the match you just played"
      pickRecentText(hasAge
        ? "The game did not name this match. The companion's newest announcement is " + ageWord(age) +
          ", which is older than two hours, so it is not offered as the one you played. Valve throttles that page, so " +
          "its retry card never fills in the id; the panel still switches by itself the moment the game names the match."
        : "The game did not name this match, and the companion reports nothing recent. Valve throttles that page, so " +
          "its retry card never fills in the id; the panel still switches by itself the moment the game names the match.");
      return false;
    }
    /* THE APPENDIX MATTERS MORE THAN THE AGE. See AUTO_SOURCES below: a ledger id is an id the provider has seen, not a
       match this person played, so it is the list's material and never the thing this page offers as "the one you
       just played". It is named, so the reader can still choose it, and it is never opened on its own. */
    if (!recentFromPerson(source)){
      pickRecentText("The game did not name this match. The companion's newest id, " + id + ", " + verb + " " +
        ageWord(age) + ", comes from its " + (source || "own") + " record rather than from the HUD, so it is not " +
        "offered as the match you just played and is not opened by itself. It is in the list below if you want it; " +
        "the panel still switches to the real id the moment the game names it.");
      return false;
    }
    var who = announced ? "the last match it was told about" : "the last match the helper knows of";
    var head = "The game did not name this match, so this page is offering " + who + ": " + id + ", " + verb + " " +
      ageWord(age);
    if (state === "ready"){
      pickRecentText(head + ", ready on the companion. It is opening now.");
      openMatch(id, false);            // the ordinary path; no URL claim the game never made
      return true;
    }
    if (PENDING_STEP[state]){
      pickRecentText(head + ", and the companion is still preparing it. This page keeps asking and opens it by itself.");
      openMatch(id, false);            // loadInto shows the waiting card for it, with the same bar and countdown
      return true;
    }
    // a state that is neither ready nor on its way: name it and leave the choice to the disclosure
    pickRecentText(head + ", but the companion reports it as " + (stateWord(state) || "unknown") +
      ". It is not opened on its own; pick another match below, or wait for the panel to be told the real id.");
    return false;
  }

  /* ---------------- the matches this page has opened before ----------------
     AN ID IS THE ONE THING THAT CANNOT BE RECOVERED. When the game refuses to name the match, the companion is not
     running and the hour's provider budget is spent, every way back into a match you have already looked at goes
     through an id you no longer have. So every id this page draws is remembered for a month, and the picker offers the
     newest few back: one button, no companion, no provider — and the load itself still finds the metadata in this
     browser's own cache first, because getJSON asks localStorage before anybody else. The store is a plain map,
     id -> the epoch ms it was FIRST seen, pruned to thirty days and capped at two hundred ids, so a browser nobody ever
     clears cannot grow it without bound. FIRST seen and not last: a match does not become a new match because it was
     reopened, and a stable order is what makes "the newest five" a list a person can act on instead of one that
     reshuffles under the pointer. */
  var SEEN_STORE = CACHE_PREFIX + "seen", SEEN_TTL = 30 * 24 * 3600 * 1000, SEEN_CAP = 200;
  var SEEN_KEEP = 5;                 // rows offered: a way back into a match, not a history page

  function seenLoad(){
    var stored = cacheGet(SEEN_STORE, SEEN_TTL), out = {}, now = Date.now(), k, t;
    if (stored && typeof stored === "object"){
      for (k in stored){
        if (!Object.prototype.hasOwnProperty.call(stored, k)) continue;
        t = Number(stored[k]);
        if (!isFinite(t) || t <= 0 || now - t > SEEN_TTL) continue;    // past its month: not a row any more
        if (!matchId(k)) continue;             // only an id this page could open is an id it can offer
        out[matchId(k)] = t;
      }
    }
    return out;
  }

  /* Writing happens only when the set actually changed: the picker re-reads the companion every three seconds while
     its list is open, and a store rewritten on every poll is a store that spends a write on nothing. The cap is applied
     here rather than on read, so the entry that never gets written is the one that was never going to be shown. */
  function seenSave(map){
    var ids = [], i, k;
    for (k in map) if (Object.prototype.hasOwnProperty.call(map, k)) ids.push(k);
    if (ids.length > SEEN_CAP){
      ids.sort(function(a, b){ return (map[b] || 0) - (map[a] || 0); });
      for (i = SEEN_CAP; i < ids.length; i++) delete map[ids[i]];      // the oldest go first
    }
    cachePut(SEEN_STORE, map);
  }

  function seenTouchMany(raws){
    var map = seenLoad(), added = 0, i, one;
    for (i = 0; i < raws.length; i++){
      one = matchId(raws[i]);
      if (!one) continue;                    // a malformed id is not a match and not a row
      if (Object.prototype.hasOwnProperty.call(map, one)) continue;    // the first sighting is the one kept
      map[one] = Date.now();
      added++;
    }
    if (added) seenSave(map);
    return added;
  }
  function seenTouch(raw){ return seenTouchMany([raw]) > 0; }

  function seenTop(n){
    var map = seenLoad(), rows = [], k;
    for (k in map) if (Object.prototype.hasOwnProperty.call(map, k)) rows.push({ id: k, at: map[k] });
    rows.sort(function(a, b){
      if (b.at !== a.at) return b.at - a.at;            // newest first
      return Number(b.id) - Number(a.id);               // a tie broken by the id, so the order never wobbles
    });
    return rows.slice(0, n);
  }

  // How long ago this page first drew it, in ageWord's words, with days kept as days: a month-old id reading "720 hours
  // ago" is a number nobody counts back from.
  function seenWord(ms){
    var mins = Math.round(Math.max(0, Number(ms) || 0) / 60000);
    if (mins < 60) return ageWord(mins * 60);
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return ageWord(hrs * 3600);
    var dys = Math.floor(hrs / 24);
    return dys + (dys === 1 ? " day ago" : " days ago");
  }

  /* The memory, drawn with the SAME row markup the companion's list uses: no second list, no new element, no CSS, and
     the shelf stays one container. These rows come last, because the companion's rows answer "what is ready now" and
     these answer "what have I already looked at" — and an id the companion already offered above is never offered a
     second time, so one match cannot appear as two different things. */
  function seenPickAppend(){
    var list = pickEl("pickList"), lead = pickEl("pickLead");
    if (!list || !lead) return;
    var rows = seenTop(SEEN_KEEP), shown = {}, mine = [], i, row;
    Array.prototype.forEach.call(document.querySelectorAll("#picker .pick"), function(b){
      shown[String(b.getAttribute("data-id"))] = 1;
    });
    for (i = 0; i < rows.length; i++){
      row = rows[i];
      if (shown[row.id]) continue;
      if (PICK_MODE === "other" && row.id === PICK_ID) continue;   // that one is the match already being waited for
      mine.push(row);
    }
    if (!mine.length) return;
    var html = mine.map(function(one){
      var when = "opened here " + seenWord(Date.now() - one.at);
      return '<button class="pick" data-id="' + esc(one.id) + '" title="' +
        esc("this page has drawn " + one.id + " before, " + when + "; the load reads this browser's own cache first, " +
          "so neither the companion nor the provider has to answer") + '">' +
        '<span class="line1"><span class="id">' + esc(one.id) + '</span>' +
        '<span class="st">' + esc(when) + '</span></span>' +
        '<span class="cap">opened by this page before</span></button>';
    }).join("");
    var before = list.querySelectorAll(".pick").length;
    // insertAdjacentHTML and not `innerHTML +=`: a += reparses the whole list, which would throw away the handlers
    // already bound to the companion's rows and leave them looking clickable and doing nothing
    list.insertAdjacentHTML("beforeend", html);   // a floor under the companion's rows, never a replacement for them
    // only the rows just added are bound: the companion's own handlers are already on the buttons above these
    Array.prototype.forEach.call(Array.prototype.slice.call(list.querySelectorAll(".pick"), before), function(btn){
      btn.addEventListener("click", function(){ openMatch(btn.getAttribute("data-id"), true); });
    });
  }

  /* ---------------- opened for you, when the game will not name the match ----------------
     The pak opens this panel with no &m when Valve throttles the game's match-details page. Then the only thing that
     can know the id is the companion's own note of what it just saw, so it is asked — once — after the picker is
     already on screen.

     THE WINDOW IS SHORT ON PURPOSE. Measured on the machine this was written on: /recent answered
     {"id":144088898,"age_s":8638,"source":"ledger"} — two and a half hours of id that nobody had just played. A window
     wide enough to include that is a window that replaces the picker with the PREVIOUS match, which is the one thing
     this page must never do. Twenty minutes covers a real game and the walk back to the panel; anything older is the
     picker's business, exactly as it is today. */
  var AUTO_OPEN_MAX_AGE = 20 * 60;        // seconds, not the two hours the picker's own sentence allows
  /* Where the companion says its id came from. `hud` is the in-game hook writing down the match in front of the player
     and `state` is the page's own record of the live match, so either one is evidence about THIS player. `ledger` is
     the provider ingest's salt ledger: ids it has seen, and nothing about who played them — so it can feed the list and
     can never support the words "you just played". (`announced` is the older companion's word for the HUD note, kept
     so an older helper is not treated as a stranger.) */
  /* WHY "click" IS ON THIS LIST AND "list" IS NOT. A click is evidence of intent: the person picked that match out of
     their history, so it may be a week old and is still the one they asked for — no age limit applies to it. A row the
     probe merely *scanned*, or an id the ingest's ledger happens to hold, is evidence about the files on this machine
     and never about what somebody wanted to look at, so those can feed the list and can never open on their own. */
  var AUTO_SOURCES = { hud: 1, state: 1, announced: 1, click: 1 };
  function recentFromPerson(source){ return !!AUTO_SOURCES[String(source || "")]; }
  var AUTO = { tried: false, closed: false, id: "", why: "" };
  /* WHEN THIS DOCUMENT OPENED, in epoch seconds. A claim timestamped before this belongs to the match that was already
     on screen when the panel opened; one timestamped after it can only come from something the person did since, and
     that is the only kind this watcher acts on. It is how "click A, go back, click B" works while the panel is still
     open: the game will not name B (it is throttled), so the only evidence that B was chosen is the claim itself. */
  var OPENED_AT = Math.floor(Date.now() / 1000);
  var CLAIM_EVERY = 4000;          // one loopback request every four seconds, and only while this panel exists
  // Which claim this document has already obeyed, so a re-read of the same one cannot reload the same match twice.
  var CLAIM_SEEN = 0;
  var AUTO_WORD_HUD = "opened automatically from the HUD note, the game is not answering match details";
  var AUTO_WORD_STATE = "opened automatically from the live match state, the game is not answering match details";
  var AUTO_WORD_CLICK = "opened because you picked it in match history";

  /* What the header owes a match it opened by itself: the reader never asked for this one, so the line keeps saying
     where the id came from even after the duration is known. "" for every other match, which is what keeps every other
     header exactly as it was. */
  function autoWord(id){
    return AUTO.id && AUTO.why && String(id) === AUTO.id ? AUTO.why : "";
  }

  function autoRecent(){
    if (AUTO.tried) return false;                // one page load, one question: an answer is not polled for
    AUTO.tried = true;
    probeLocal().then(function(up){
      if (!up) return false;                     // no companion: the picker is the whole answer, as it is today
      return fetchIn(LOCAL_BASE + "/recent", { mode: "cors", cache: "no-store" }, LOCAL_TIMEOUT_MS,
        "the local companion").then(function(r){
        return r.ok ? r.json() : null;
      }).then(function(doc){
        return autoApply(doc);
      }).catch(function(){ return false; });
    }).catch(function(){ return false; });
    return true;
  }

  function autoApply(doc){
    if (!doc) return false;                      // no answer: today's behaviour, untouched
    if (AUTO.closed) return false;               // the person closed the card: their answer stands
    var id = matchId(doc.id);
    if (!id) return false;                       // "/recent gives no usable id" is the picker, as it always was
    // an absent age is not an age of zero: it is not an age at all, and this is the only path that opens by itself
    if (!(doc.age_s !== null && doc.age_s !== undefined && isFinite(Number(doc.age_s)))) return false;
    var age = Number(doc.age_s);
    // `note_source` is the claim ("click", "hud", "list"); `source` is the older field saying how the helper found
    // out. Prefer the claim and fall back, so a helper from before this field is not treated as a stranger.
    var source = String(doc.note_source || doc.source || "");
    if (!recentFromPerson(source)) return false;  // the ledger's id is the list's material, never an automatic open
    /* THE AGE RULE ONLY APPLIES TO GUESSES. "hud" and "state" say "this is the match in front of you", which is only
       true near the time they were written — hence the twenty minutes. A click says "this is the match I chose", and a
       match chosen yesterday is still the match chosen. */
    if (source !== "click" && (age < 0 || age > AUTO_OPEN_MAX_AGE)) return false;
    if (CURRENT || MATCH.loaded) return false;    // something is already on its way to the screen: one match, one load
    var card = pickEl("picker");
    if (!card || !card.classList.contains("on") || PICK_MODE !== "noid") return false;   // the card moved on
    AUTO.id = id;
    AUTO.why = source === "state" ? AUTO_WORD_STATE
      : source === "click" ? AUTO_WORD_CLICK
      : AUTO_WORD_HUD;
    openMatch(id, false);                        // the ordinary path: loadInto decides how it is drawn
    return true;
  }

  /* A SWITCH THAT DOES NOT RELOAD THE PANEL. The pak navigates when the game names a new match, but a throttled page
     never names one — that is the whole reason this exists. So the document that is already open watches the one claim
     that can mean "a different match was chosen": /recent saying `note_source: "click"` with a timestamp from after
     this document opened. It then loads that match in place, exactly as a picker row does, and remembers which claim
     it obeyed so the same one is never loaded twice.
     Deliberately narrow: only a click (a HUD note is a guess about the match in front of you, not a request), only a
     newer timestamp than this document, only while nothing else is loading, and never after the person closed the
     card. A loopback read every four seconds is the cheapest thing on this page; the game's own request is the one
     that is rationed. */
  /* THE FIRST CALL IS ON THE SAME TICK AS THE LOAD, AND THE PROBE ANSWERS LATER. `boot()` starts this immediately
     after `openMatch()`, while `probeLocal()` is a promise that has not resolved, so `LOCAL.ok` is false at that
     moment: the early return below ended the chain before it began, on every open, and the switch this whole block
     exists for never ran. Measured on a live panel with the companion up — no `/recent` request in ninety seconds,
     while the companion's own fifteen-second scan showed in the same counters. So the question is put to the probe
     instead of to the flag, and the chain is started once, by whatever gets the first "yes". */
  var CLAIM_LOOP = false;
  function watchClaims(){
    if (!localProbe){ probeLocal().then(function(up){ if (up) watchClaims(); }); return; }
    if (!LOCAL.ok) return;                     // no companion: there is nothing to ask, and nothing to switch to
    if (CLAIM_LOOP) return;                    // one chain, however many callers; a second is a doubled poll
    CLAIM_LOOP = true;
    pollClaims();
  }
  function pollClaims(){
    fetch(LOCAL_BASE + "/recent", { mode: "cors", cache: "no-store" }).then(function(r){
      return r.ok ? r.json() : null;
    }).then(function(doc){
      var id = doc && matchId(doc.id);
      var at = doc && Number(doc.at);
      if (!id || !isFinite(at)) return;
      if (String(doc.note_source || "") !== "click") return;
      if (at < OPENED_AT) return;               // a claim from before this document: not something done since
      if (at <= CLAIM_SEEN) return;             // the claim this document already obeyed
      if (AUTO.closed) return;                  // they closed the card; their answer stands
      if (id === (MATCH && MATCH.id)) { CLAIM_SEEN = at; return; }   // that is the match already on screen
      if (CURRENT && CURRENT !== id) return;    // a load is already in flight for something else
      CLAIM_SEEN = at;
      AUTO.id = id;
      AUTO.why = AUTO_WORD_CLICK;
      openMatch(id, false);
    }).catch(function(){}).then(function(){
      setTimeout(pollClaims, CLAIM_EVERY);
    });
  }

  // The count behind the disclosure's label: the ids only, no statuses, one request, and only while the card is up.
  function pickCount(){
    probeLocal().then(function(up){
      if (!up){ PICK_COUNT = 0; pickDiscLabel(); return; }
      return fetch(LOCAL_BASE + "/matches", { mode: "cors", cache: "no-store" })
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(function(doc){
          var ids = [], raw = (doc && doc.match_ids) || [];
          for (var i = 0; i < raw.length; i++){
            var one = matchId(raw[i]);
            if (one && ids.indexOf(one) < 0) ids.push(one);
          }
          PICK_COUNT = ids.length;
          pickDiscLabel();
          // the companion's list is also a list of ids this browser can be told to open, so it feeds the memory too
          seenTouchMany(ids);
        });
    }).catch(function(){ PICK_COUNT = 0; pickDiscLabel(); });
  }

  // The list is a convenience, never a requirement: one /matches and one status per id, loopback only.
  function pickLoad(){
    probeLocal().then(function(up){
      if (!up){
        /* THE ONE PLACE THE PAGE CAN STILL HELP WITH NO COMPANION: its own memory of what it has drawn. The sentence
           stays true — there is nothing to offer from the network — and then says where the rows below came from. */
        pickNote("No local companion answered on " + LOCAL_BASE + ", so there is nothing to offer without the network." +
          (seenTop(1).length ? " The matches this page has opened before are listed below: they need neither the " +
            "companion nor the provider." : "") +
          " Paste the id from the game's page or from your match history.");
        return;
      }
      return fetch(LOCAL_BASE + "/matches", { mode: "cors", cache: "no-store" })
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(function(doc){
          var ids = [], raw = (doc && doc.match_ids) || [];
          for (var i = 0; i < raw.length; i++){
            var one = matchId(raw[i]);
            if (one && ids.indexOf(one) < 0) ids.push(one);
          }
          PICK_COUNT = ids.length;
          pickDiscLabel();
          seenTouchMany(ids);
          if (!ids.length){
            pickNote("The companion is running and has no cached match yet. Paste an id and it will ask the provider.");
            return;
          }
          return pickStatuses(ids);
        });
    }).catch(function(){
      pickNote("The companion did not answer. Paste the id instead.");
    });
  }

  // One request per id, in parallel, and no polling of the provider: this is a human-pressed recovery screen.
  function pickStatuses(ids){
    var jobs = ids.map(function(id){
      return fetch(LOCAL_BASE + "/match/" + encodeURIComponent(id) + "/status", { mode: "cors", cache: "no-store" })
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(function(st){ return { id: id, st: st || {} }; })
        .catch(function(){ return { id: id, st: {} }; });
    });
    return Promise.all(jobs).then(function(rows){ pickRender(rows); });
  }

  /* When the helper last wrote this record — the only time these two endpoints carry. It is labelled "held since", not
     "played at", because the play time lives in the match metadata and that is exactly what this card does not have. */
  function heldSince(st){
    var u = Number((st && st.updated_at) || 0);
    if (!u || !isFinite(u)) return "";
    var d = new Date(u * 1000);
    return "held since " + ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
  }

  function pickRender(rows){
    rows.sort(function(a, b){
      var d = Number(b.id) - Number(a.id);                       // newest first, by the id itself
      if (d) return d;
      return (Number(b.st.updated_at) || 0) - (Number(a.st.updated_at) || 0);
    });
    var lead = pickEl("pickLead"), list = pickEl("pickList");
    if (!lead || !list) return;
    var other = PICK_MODE === "other";
    /* In "other" mode the list is a choice of a DIFFERENT match, so the match being waited for is removed from it
       rather than being offered with a caption that says it is not itself. */
    if (other) rows = rows.filter(function(row){ return String(row.id) !== String(PICK_ID); });
    if (!rows.length){
      pickNote(other
        ? "The companion holds no other match yet. Paste an id, or do nothing: " + PICK_ID + " opens by itself when it is ready."
        : "The companion is running and has no cached match yet. Paste an id and it will ask the provider.");
      return;
    }
    var leadCap = other ? "most recent \u2014 another match, not " + PICK_ID
                        : "most recent \u2014 probably not the one you just played";
    var rowCap = other ? "a different match, not " + PICK_ID : "probably not the one you just played";

    function parts(row, cap){
      var st = row.st || {};
      var bits = [stateWord(String(st.state || ""))];
      if (st.cached === true) bits.push("cached");
      else if (st.cached === false) bits.push("not cached");
      var when = heldSince(st);
      var key = st.state ? String(st.state) : "";
      // the reason card's own words for the same state, when there are any, so a hover says what "absent" means
      var says = key && STATES[key] ? STATES[key][1] + ". " + STATES[key][2] + " " : "";
      return { id: row.id, meta: (when ? when + " \u00b7 " : "") + bits.join(" \u00b7 "), title: says + cap };
    }

    var first = parts(rows[0], leadCap);
    lead.innerHTML = '<button class="pick lead" data-id="' + esc(first.id) + '" title="' + esc(first.title) + '">' +
      '<span class="line1"><span class="id">' + esc(first.id) + '</span>' +
      '<span class="st">' + esc(first.meta) + '</span></span>' +
      '<span class="cap">' + esc(leadCap) + '</span></button>';
    list.innerHTML = rows.slice(1, 3).map(function(row){
      var pt = parts(row, rowCap);
      return '<button class="pick" data-id="' + esc(pt.id) + '" title="' + esc(pt.title) + '">' +
        '<span class="line1"><span class="id">' + esc(pt.id) + '</span>' +
        '<span class="st">' + esc(pt.meta) + '</span></span>' +
        '<span class="cap">' + esc(rowCap) + '</span></button>';
    }).join("");
    Array.prototype.forEach.call(document.querySelectorAll("#picker .pick"), function(btn){
      btn.addEventListener("click", function(){ openMatch(btn.getAttribute("data-id"), true); });
    });
    // after the companion's own rows and their handlers: this only ever adds rows the companion did not offer
    seenPickAppend();
    pickSchedule();
  }

  // Every way in lands here: the query string, a listed id, a typed id. One load path, no fork.
  function openMatch(raw, push){
    var id = matchId(raw);
    if (!id) return;
    CURRENT = id;
    if (push !== false) pushMatchId(id);
    hidePicker();
    // the header names the match the page is trying to draw, and the load replaces this with the real duration.
    // An auto-opened match says so here instead of "loading": the reader did not ask for it, so the reason comes first.
    var line = document.getElementById("matchLine");
    if (line) line.textContent = "Match " + id + " \u00b7 " + (autoWord(id) || "loading");
    loadInto(id);
  }

  /* Keep the panel's own query shape: v stays, m is replaced or added. A CLOCK DOES NOT FOLLOW THE ID: `t=1500` in the
     address named the match the address named, so switching to another one drops it and the new match starts at 00:00,
     rather than landing at the end of a shorter match because a stale second was clamped to its duration. */
  function pushMatchId(id){
    var search = String(location.search || "").replace(/^[?]/, "");
    var kept = [], had = false;
    search.split("&").forEach(function(kv){
      if (!kv) return;
      var key = kv.split("=")[0];
      if (key === "m"){ kept.push("m=" + id); had = true; return; }
      if (key === "t") return;                       // the old match's clock
      kept.push(kv);
    });
    if (!had) kept.push("m=" + id);
    HASH.m = id;
    HASH.t = "";
    var hash = location.hash || "";
    if (/^#?m=/.test(hash)) hash = "";               // #m=<id>:<t> named the previous match as well
    try { history.replaceState(null, "", location.pathname + "?" + kept.join("&") + hash); }
    catch (e) { /* a host without history: the page still shows the match, the URL just does not say so */ }
  }

  function seekFromHash(){
    var m = /^([0-9]+)(?::([0-9]+))?$/.exec(HASH.t || "");
    if (!m) return;
    var secs = m[2] !== undefined ? Number(m[1]) * 60 + Number(m[2]) : Number(m[1]);
    if (!isFinite(secs)) return;
    setClock(secs);
  }

  /* ---------------- a match the companion is still preparing ----------------
     /match/{id}/status is the only thing that knows: `metadata`, `demo` and `partial` mean "not yet, ask again", and it
     is also the only source asked — the provider is never polled, and never re-asked. Nothing here invents a progress
     figure: the helper reports none, so the bar is indeterminate and the numbers that do appear are the helper's own. */
  /* `noted` is the helper's word for "I know the id, nothing is published yet". `demo`/`partial` are only waiting
     states when there is no record on disk — see recordAvailable() — because everything except the four demo layers
     draws from metadata alone. */
  var PENDING_STEP = { noted: "waiting for the provider to publish it", metadata: "reading its metadata",
    demo: "running the demo", partial: "finishing the parts it has",
    /* A BOX THAT CANNOT ASK IS STILL A BOX THAT WILL ASK. `rate-limited` is the helper's provider window being shut,
       `api-error` a refusal it will retry, `stale` a copy it is about to refetch — all three mean "not now, and nobody
       else can do better". They are pending states because the alternative is what the page used to do: spend its own
       three-an-hour on the provider, be told 429, and show "the provider asked us to wait" over a match that arrives
       by itself a minute later. */
    "rate-limited": "held by the provider's window", "api-error": "unable to reach the provider",
    stale: "re-reading a copy in an older format",
    /* AND A MATCH WITH NO REPLAY HAS NOTHING TO PREPARE. `no-demo` was missing from this map, so a match the box could
       not see fell straight through to the load and ended on a failure card with no reason on it — while
       `waitTitle` and `paintWaitBar` already had a shape waiting for it (no bar, "cannot get this one yet"). The truth
       it lives with is two-sided: a match played a minute ago is only waiting for the books, and one Valve has dropped
       will never appear, which is why the body says both and the plate has a stop button. */
    "no-demo": "waiting for Valve to publish a replay of it" };

  /* THE INVARIANT: if the match record exists for this id, the map draws. Only the demo layers need the parsed demo,
     so a failure card is for "no record", never for "no demo". A HEAD on the companion's copy answers this without a
     body, without a byte of quota and without guessing from a state word. */
  function recordAvailable(id){
    return fetchIn(LOCAL_BASE + "/match/" + encodeURIComponent(id) + "/metadata.json",
      { method: "HEAD", mode: "cors", cache: "no-store" }, LOCAL_TIMEOUT_MS, "the local companion")
      .then(function(r){ return !!r.ok; }).catch(function(){ return false; });
  }
  var WAIT = { id: "", timer: 0, polls: 0, tick: 0, until: 0, st: null };

  /* ---------------- the note under the title, and the box behind a board ----------------
     THE WAIT, WHEN THERE IS SOMETHING TO READ. A card in the middle of the page is the right answer when nothing can be
     drawn — there is nothing to cover. It is the wrong answer the moment a board IS on screen: the reader wants the
     scoreboard, plus one line saying what else is coming and when. So the same information lives in two places, and
     which one appears is decided by whether anything is drawn.

     WHAT IT SAYS IS THE HELPER'S OWN. `state` is the pipeline's word, `detail` is the helper's own sentence (today
     often the provider's quota: "2 per hour, 0 left, 3598 s to wait"), `next_pull_in_s` / `retry_after` is its own
     countdown, and `replay.part_bytes` is the download on its disk. Nothing here is inferred, and the bar is a STAGE
     COUNT — the helper publishes no percentage, and a percentage this page invented would be a lie with a progress
     bar's shape. */
  var NOTE = { id: "", off: {}, timer: 0, text: "" };
  /* BOX MESSAGES AUTO-DISMISS (the owner's request): the floating plate fades out 1.5 s after its message appears,
     and the timer RESETS whenever the message text changes, so a new state still shows its line for the full 1.5 s.
     The middle-of-page waiting plate (waitcard) is a different component and is deliberately left as is. */
  var NOTE_AUTO_MS = 1500;
  function armNoteAuto(id){
    if (NOTE.timer) clearTimeout(NOTE.timer);
    NOTE.timer = setTimeout(function(){
      NOTE.timer = 0;
      if (NOTE.id === String(id)) hideNote();
    }, NOTE_AUTO_MS);
  }
  var NOTE_STAGE = [
    ["asked", 0, "asked the box for this match"],
    ["noted", 1, "the box knows the id; waiting for Valve to publish the replay"],
    ["metadata", 2, "the box is reading the match document"],
    ["demo", 3, "the box is downloading and parsing the replay"],
    ["partial", 4, "the box is finishing the last families"],
    ["ready", 5, "the box has the whole match"]
  ];
  function noteStage(state){
    for (var i = 0; i < NOTE_STAGE.length; i++) if (NOTE_STAGE[i][0] === state) return { i: NOTE_STAGE[i][1], word: NOTE_STAGE[i][2] };
    return null;
  }
  function agoWord(at){
    var ms = Date.now() - Number(at || 0);
    if (!(ms > 0)) return "";
    var s = Math.round(ms / 1000);
    if (s < 90) return "read " + s + " s ago";
    return "read " + Math.round(s / 60) + " min ago";
  }
  function mbWord(bytes){
    var b = Number(bytes) || 0;
    if (!(b > 0)) return "";
    return b >= 1048576 ? (b / 1048576).toFixed(0) + " MB" : Math.round(b / 1024) + " KB";
  }
  /* HOW FAR THE DOWNLOAD HAS GOT, WHEN THE BOX CAN SAY. `total_bytes` is the replay's own Content-Length as the box's
     read loop saw it and `part_bytes` is what is on its disk; both are the box's numbers, and the bar is their ratio.
     A box built before the field existed reports neither, returns null here, and the bar counts stages instead — no
     percentage is ever claimed that the helper did not give. Once the replay is whole the ratio pins at 1, which is
     true and uninformative: the card says "parsing" in words and the stage count takes the bar back. */
  function replayFraction(st){
    var r = (st && st.replay) || null;
    if (!r) return null;
    var total = Number(r.total_bytes) || 0;
    var have = Number(r.bytes) || Number(r.part_bytes) || 0;
    if (!(total > 0) || !(have > 0)) return null;
    var frac = have / total;
    if (!(frac < 0.999)) return null;      // whole: the download is not the thing being waited on any more
    return Math.max(0.01, Math.min(0.99, frac));
  }
  function replayBytesWord(st){
    var r = (st && st.replay) || null;
    if (!r) return "";
    var have = mbWord(Number(r.bytes) || Number(r.part_bytes)), total = mbWord(r.total_bytes);
    if (!have) return "";
    return total ? have + " of " + total : have;
  }
  /* ---------------- THE MAGIC BOX: what it says while it works ----------------
     The box has a name and a voice, and three rules keep the voice honest:
       1. A LINE IS ONLY EVER USED FOR THE STATE IT WAS WRITTEN FOR. Nothing says "sniffing" over a finished match, and
          a state with no line of its own gets a plain sentence rather than somebody else's cheerful one.
       2. EVERY NUMBER IN IT IS THE BOX'S. The bytes come from `replay.bytes` / `replay.total_bytes`, the countdown from
          its own retry fields. The page contributes the wording and never a figure.
       3. THE CHOICE IS MADE ONCE PER STATE, NOT ONCE PER POLL. `pickBoxLine` remembers the state it chose for, so the
          sentence does not change under a reader every four seconds — variety between matches, not a flicker within one. */
  var BOX_NAME = "The Magic Box";
  var BOX_LINES = {
    asked: [
      "{{box}} has your match and is looking it up.",
      "{{box}} is checking whether it already holds this match.",
      "{{box}} has taken the request."
    ],
    noted: [
      "{{box}} found the door to this match (salt received); Valve has not published the replay yet.",
      "{{box}} knows which replay to fetch and is waiting for Valve to publish it.",
      "{{box}} has the salt for this match \u2014 the replay itself is not up yet."
    ],
    metadata: [
      "{{box}} is reading the match sheet.",
      "{{box}} is opening the match's own record.",
      "{{box}} is checking who was in this one."
    ],
    demo: [
      "{{box}} is sniffing out the replay{{size}}.",
      "{{box}} is pulling in the replay{{size}}.",
      "{{box}} is working through the replay{{size}}.",
      "{{box}} is reading the replay second by second{{size}}."
    ],
    partial: [
      "{{box}} is filing the last of it.",
      "{{box}} is finishing the remaining tables.",
      "{{box}} has nearly all of it."
    ],
    done: [
      "{{box}} is pleased with your match! The last layers are still arriving.",
      "{{box}} has your match and is pleased with it. The last layers are on their way.",
      "{{box}} approves of this match. The last layers are nearly here."
    ],
    silent: [
      "{{box}} has not answered yet. Still asking.",
      "{{box}} is quiet \u2014 the page keeps asking.",
      "{{box}} has not replied yet; trying again."
    ],
    refused: [
      "{{box}} cannot reach this match yet. It keeps trying.",
      "{{box}} cannot get this one yet \u2014 Valve has not published it. Still trying.",
      "{{box}} is being refused this match for now. It will try again."
    ],
    exhausted: [
      "{{box}} is out of requests for the moment.",
      "{{box}} has spent its requests and is resting them."
    ],
    stale: [
      "{{box}} is re-reading this match in a newer format.",
      "{{box}} holds an older copy of this match and is reading it again."
    ],
    /* CAUSE (a) in the box's own voice: no replay exists anywhere, so there is nothing to fetch and no wait helps. */
    absent: [
      "{{box}} cannot fetch this one — no replay of it exists anywhere.",
      "{{box}} has looked, and there is no replay to fetch; Valve no longer holds this one."
    ]
  };
  var PICK = { state: "", line: "" };
  function pickBoxLine(state){
    var pool = BOX_LINES[state], i;
    if (!pool || !pool.length) return BOX_NAME + " is working on it.";
    if (PICK.state === state && PICK.line) return PICK.line;      // rule 3: stable within one state
    i = Math.floor(Math.random() * pool.length);
    if (pool.length > 1 && pool[i] === PICK.line) i = (i + 1) % pool.length;
    PICK.state = state;
    PICK.line = pool[i];
    return PICK.line;
  }
  /* One sentence of what the box is doing, in its own voice, from its own fields. `st` may be null — nothing answered —
     which is a state of its own and says so rather than leaving the last sentence up as if it were still true. */
  function noteWord(id, st){
    var state = String((st && st.state) || "");
    var spent = (BOXW.id === id && BOXW.start) ? Math.round((Date.now() - BOXW.start) / 1000) : 0;
    var line, size = "";
    function fill(text){
      var bytes = replayBytesWord(st);
      size = bytes ? " \u2014 " + bytes : "";
      return String(text).replace(/\{\{box\}\}/g, BOX_NAME).replace(/\{\{size\}\}/g, size);
    }
    if (!st){
      line = pickBoxLine("silent");
      return fill(line) + (spent > 45 ? " (asking for " + waitWord(spent) + ")" : "");
    }
    /* CAUSE (a) outranks the state word here too: a box that cannot fetch because no replay exists should not be
       described as still trying. */
    if (st.replay_absent || CAUSE.absent[id]) return fill(pickBoxLine("absent"));
    if (state === "rate-limited"){
      var back = statusWait(st);
      return fill(pickBoxLine("exhausted")) + (back > 0 ? " Back in " + waitWord(back) + "." : "");
    }
    if (state === "api-error" || state === "no-demo"){
      return fill(pickBoxLine("refused")) +
        (spent > 45 ? " (still trying, " + waitWord(spent) + ")" : "");
    }
    if (state === "stale") return fill(pickBoxLine("stale"));
    /* A COMPLETE RECORD WITH NO REPLAY LAYERS IS NOT "DONE" TO THE PERSON LOOKING AT IT: the box's word describes the
       document it holds, and the page's troopers and ziplines are still absent, so this is where "pleased with your
       match" belongs. */
    if (state === "ready" || (st && st.cached)) return fill(pickBoxLine("done"));
    return fill(pickBoxLine(noteStage(state) ? state : "asked"));
  }
  function paintNote(id, st){
    var el = document.getElementById("psnote");
    if (!el || !id || NOTE.off[id]) return;
    var state = String((st && st.state) || "");
    var warn = state === "rate-limited" || state === "api-error" || state === "no-demo" || state === "stale";
    /* IN AND OUT, NOT ON AND OFF: the plate is absolutely positioned over the map, so showing it costs no layout —
       but a plate that appears instantly still reads as a glitch. One class carries the transition (see .psnote.on). */
    if (el.hidden){ el.hidden = false; el.classList.remove("on"); }
    void el.offsetWidth;                 // one reflow, so the transition has a start to animate from
    el.classList.add("on");
    el.classList.toggle("warn", !!warn);
    var bar = document.getElementById("pnBar"), fill = document.getElementById("pnFill"),
        line = document.getElementById("pnWord");
    if (line){
      var text = noteWord(id, st);
      if (text !== NOTE.text){           /* a new message gets its own full 1.5 s on screen */
        NOTE.text = text;
        line.textContent = text;
        line.title = text;
        armNoteAuto(id);
      }
    }
    /* THE BAR IS ONLY EVER A REAL FRACTION. `replayFraction` returns null unless the box itself reports both the bytes
       it has and the bytes it was told to expect, so the bar appears during a download and is ABSENT the rest of the
       time rather than pulsing over work nobody can measure. A stage counter dressed as a progress bar is the thing the
       owner asked to have removed. */
    var frac = warn ? null : replayFraction(st);
    if (bar && fill){
      bar.hidden = frac === null;
      if (frac !== null) fill.style.width = Math.round(frac * 100) + "%";
    }
    NOTE.id = String(id);
  }
  /* A LAST LINE, THEN OUT. The plate used to vanish the instant the final family landed, which is a window closing
     without a word; the box is pleased with the match, says so, and leaves 2.6 s later. `PICK` is reset so the
     celebration is its own line rather than whatever "ready" happened to say. */
  function noteDone(id){
    var el = document.getElementById("psnote");
    if (!el || !id || NOTE.off[id]) return;
    PICK.state = "";
    var line = document.getElementById("pnWord"), bar = document.getElementById("pnBar"), fill = document.getElementById("pnFill");
    if (line){
      var text = String(pickBoxLine("done")).replace(/\{\{box\}\}/g, BOX_NAME).replace(/\{\{size\}\}/g, "");
      NOTE.text = text;
      line.textContent = text;
      line.title = text;
    }
    if (bar) bar.hidden = true;
    if (fill) fill.style.width = "0";
    el.hidden = false;
    el.classList.add("on");
    el.classList.remove("warn");
    NOTE.id = String(id);
    armNoteAuto(id);   /* the pleased line gets the same 1.5 s as every other message (was a fixed 2.6 s) */
  }
  function hideNote(){
    if (NOTE.timer){ clearTimeout(NOTE.timer); NOTE.timer = 0; }
    NOTE.text = "";   /* so the same sentence can earn a fresh 1.5 s the next time it appears */
    var el = document.getElementById("psnote");
    if (el && !el.hidden){
      el.classList.remove("on");
      // the element goes entirely once it has faded, so nothing invisible is left over the map
      setTimeout(function(){ if (el && !el.classList.contains("on")) el.hidden = true; }, 200);
    }
    NOTE.id = "";
  }
  (function(){
    var x = document.getElementById("pnClose");
    if (x) x.addEventListener("click", function(){
      if (NOTE.id) NOTE.off[NOTE.id] = 1;      // dismissed for this match, this session
      hideNote();
    });
  })();

  /* THE DEMO, RE-READ WITHOUT RELOADING THE PAGE.
     This is the whole point of the note under the title for a match that is already on screen: the document draws the
     board, the band and the dossiers, and the families behind troopers, ziplines, fog and structure health arrive
     later. `demoLoad` is the only reader of those rows, it is idempotent, and everything it fills is repainted by
     `paintDemo` + `paintCreeps` + `renderDemoMenu` — the same three calls the switches themselves make. So nothing is
     reset: the clock stays where the reader left it, the tab stays, and the layer that was locked a second ago is on
     because it was wanted all along. */
  function demoRefresh(id, mine){
    if (String(CURRENT || "") !== String(id)) return Promise.resolve(false);
    if (!demoMissing()) return Promise.resolve(true);
    return demoLoad(id).then(function(){
      if (mine !== undefined && mine !== LOAD_GEN) return false;
      demoApplyOn();
      paintDemo(); paintCreeps(); renderDemoMenu();
      var all = !demoMissing();
      if (all) noteDone(id);               // the last line, then out — nothing the reader wanted is missing
      else paintNote(id, BOXW.st);
      return all;
    }, function(){ return false; });
  }

  /* THE BOX, BEHIND A BOARD. Started when the first paint came from the game's own scoreboard, or when the record on
     screen is a document without its demo families: either way something better exists or will. It asks only the two
     routes that answer "is there more": `/status`, and a HEAD on the document itself — never the provider, which this
     page has already spent its quota on once today. When the answer is yes it re-enters the ordinary load path, which
     is the one place that decides what to draw; nothing here draws anything. */
  /* WHERE THE READER WAS, when the record arrives under a board that is already being read. Only the game-board case
     re-reads a match, and a reload that put the clock back to 00:00 with a different tab would be the "reset" this
     page is not supposed to do. One slot, cleared as soon as it is used. */
  var RESUME = null;
  /* IS THIS LOAD REPLACING A MATCH THAT IS ALREADY ON SCREEN? A delivery of the board, and the box's record arriving
     under a board, are both loads of the match the reader is looking at. The versus sheet exists to introduce a roster
     nobody has seen yet; over an upgrade it is a curtain drawn in front of the one thing worth watching, which is the
     values being replaced in place. So an upgrade never plays it — see `sawOpening` in `startLoad`. */
  var UPGRADE = false;
  /* ONE-SHOT, READ BY THE PAINTERS. True only while the load that set UPGRADE is in flight and through its first
     paint: `renderBoard` then takes the in-place path (the layout must not move under a same-match upgrade) and
     the footer is swapped under a fade. Cleared when that load settles — success or failure — so every later
     repaint (a view switch, a sort change, a late item table) behaves exactly as it did before. */
  var UPGRADE_SWAP = false;
  var BOXW = { id: "", timer: 0, polls: 0, start: 0, st: null };
  function boxStop(){
    if (BOXW.timer){ clearTimeout(BOXW.timer); BOXW.timer = 0; }
    BOXW.id = ""; BOXW.polls = 0; BOXW.start = 0; BOXW.st = null;
  }
  function watchBox(id){
    if (!id || NOTE.off[id]) return;
    if (BOXW.id !== id){ boxStop(); BOXW.id = String(id); BOXW.start = Date.now(); }
    if (BOXW.timer) return;
    armBox();
  }
  function armBox(){
    var id = BOXW.id;
    if (!id) return;
    var wait = BOXW.polls < 15 ? 4000 : 9000;          // the first minute is worth watching closely
    BOXW.timer = setTimeout(function(){
      BOXW.timer = 0;
      if (BOXW.id !== id) return;
      if (String(CURRENT || "") !== String(id)){ boxStop(); return; }
      if (BOXW.polls > 90){ boxStop(); return; }        // ~12 minutes: the box's own schedule is longer than a look
      BOXW.polls++;
      probeLocal().then(function(up){ return up ? statusOf(id) : null; }).then(function(st){
        if (BOXW.id !== id) return;
        BOXW.st = st;
        paintNote(id, st);
        var state = String((st && st.state) || "");
        /* THE TWO THINGS THIS PAGE CAN BE MISSING, and they want different answers:
           - the RECORD (positions, paths, a band): only a document can give that, so that one case re-reads the match —
             with the playhead carried across, so it does not read as a reset;
           - the DEMO (troopers, ziplines, fog, structure health): the page already has the record, so nothing is
             reloaded at all. `demoRefresh` reads the families again and the three painters do the rest. */
        var more = !!(st && st.cached) || state === "ready" || state === "demo" || state === "partial";
        if (!more){
          /* THE BOX FORGETS A WAIT BY DESIGN. `start_next()` has no timer — "the next attempt is the next `/seen`" —
             so a match refused while the provider window was shut stays refused until somebody asks again, and the
             somebody was always a human pressing. A reader already watching this match is the next attempt: once
             the wait the box named has passed, ask once (ten seconds apart at most, so a poll is not a stampede). */
          if (refusalElapsed(st) && (!BOXW.asked || Date.now() - BOXW.asked > 10000)){
            BOXW.asked = Date.now();
            pingLocal();
          }
          armBox(); return null;
        }
        return recordAvailable(id).then(function(have){
          if (BOXW.id !== id) return;
          if (!have){ armBox(); return; }
          if (MATCH_SOURCE === "the game's own scoreboard"){
            boxStop();
            RESUME = { id: String(id), t: clockT, playing: playing };
            loadInto(id);                       // a board has no positions: only the record can give them
            return;
          }
          if (!demoMissing()){ boxStop(); hideNote(); return; }
          return demoRefresh(id, LOAD_GEN).then(function(all){ if (all) boxStop(); else armBox(); });
        });
      }).catch(function(){ if (BOXW.id === id) armBox(); });
    }, wait);
  }

  /* WHAT A REFUSAL LEFT BEHIND, and nothing more. Two numbers can say when the box may start again: the provider
     window's own end (`quota.until`, epoch seconds) and the box's countdown (`retry_after` / `next_request_in`,
     seconds counted from when the document was written). Neither present means nothing is known, and guessing would
     turn a countdown into a busy loop. */
  function refusalElapsed(st){
    if (!st) return false;
    var q = st.quota;
    if (q && isFinite(+q.until) && +q.until > 0) return (Date.now() / 1000) >= +q.until;
    var left = +st.retry_after || +st.next_request_in || 0;
    return left > 0 && (Date.now() - (BOXW.start || Date.now())) / 1000 >= left;
  }

  /* The countdown: the companion's own number, kept in step locally so it moves between polls instead of standing still
     for two seconds at a time. It is a clock on a number the helper gave, never a progress figure this page made up. */
  function waitTick(){
    if (!WAIT.id) return;
    var left = WAIT.until ? Math.round((WAIT.until - Date.now()) / 1000) : 0;
    var body = document.getElementById("wBody");
    if (body && WAIT.st && left > 0){
      var copy = {}, k;
      for (k in WAIT.st) if (Object.prototype.hasOwnProperty.call(WAIT.st, k)) copy[k] = WAIT.st[k];
      copy.retry_after = left;                 // desired: the remaining seconds, not the original estimate
      delete copy.next_request_in;
      if (copy.quota){ var q = {}; for (k in copy.quota) if (Object.prototype.hasOwnProperty.call(copy.quota, k)) q[k] = copy.quota[k]; delete q.until; copy.quota = q; }
      body.textContent = waitBody(copy);
    }
    WAIT.tick = setTimeout(waitTick, 1000);
  }
  function waitSet(st){
    WAIT.st = st;
    var wait = statusWait(st);
    WAIT.until = wait > 0 ? Date.now() + wait * 1000 : 0;
    if (WAIT.tick){ clearTimeout(WAIT.tick); WAIT.tick = 0; }
    if (WAIT.id) WAIT.tick = setTimeout(waitTick, 1000);
  }

  function statusOf(id){
    return fetchIn(LOCAL_BASE + "/match/" + encodeURIComponent(id) + "/status", { mode: "cors", cache: "no-store" },
      LOCAL_TIMEOUT_MS, "the local companion").then(function(r){
        return r.ok ? r.json() : null;
      }).then(function(st){
        /* CAUSES (a) and (c), read where the box reports them: salt.replay_absent means no replay exists anywhere
           (surface it on the status object so the plate can branch on it), and `starts` is the box's proactive
           parse-budget numbers, kept for the plate's sentence. */
        if (st){
          if (st.salt && st.salt.replay_absent === true){ st.replay_absent = true; CAUSE.absent[String(id)] = true; }
          if (st.starts) CAUSE.starts = st.starts;
        }
        return st;
      }).catch(function(){ return null; });
  }
  /* WHOSE COMPANION. The same card serves the helper on this machine and the one that answers for everyone, and the
     difference is worth a word: "the local companion" about a box in Frankfurt is the sentence that makes a reader
     give up looking for something to install. */
  function companionName(){
    return LOCAL.home ? "the local helper" : BOX_NAME;
  }
  function companionTitle(){
    return LOCAL.home ? "The local helper" : BOX_NAME;
  }
  /* THE STAGES, SHORT. One dot per stage the helper reports, so the card says where in the fetch it is at a glance; the
     words are the helper's own states, shortened to fit a card. */
  var STEP_LABEL = { asked: "asked", noted: "published", metadata: "document", demo: "replay", partial: "families", ready: "done" };
  function paintSteps(state){
    var list = document.getElementById("wSteps");
    if (!list) return;
    var stage = noteStage(state), now = stage ? stage.i : 0, html = "";
    for (var i = 0; i < NOTE_STAGE.length; i++){
      var cls = i < now ? "done" : i === now ? "now" : "";
      html += "<li" + (cls ? ' class="' + cls + '"' : "") + ">" + STEP_LABEL[NOTE_STAGE[i][0]] + "</li>";
    }
    list.innerHTML = html;
  }
  function paintWaitBar(state, st){
    var bar = document.getElementById("wBar"), fill = document.getElementById("wFill");
    if (!bar || !fill) return;
    var stage = noteStage(state);
    var stuck = state === "rate-limited" || state === "api-error" || state === "no-demo" || state === "stale";
    /* A SPENT WINDOW DRAWS NO PROGRESS, even when a part file from an earlier attempt is still on the box's disk: the
       number would be real and the meaning would be a lie — nothing is downloading. */
    var frac = stuck ? null : replayFraction(st);
    if (frac !== null){ bar.classList.remove("unk"); fill.style.width = Math.round(frac * 100) + "%"; }
    else if (stage && !stuck){ bar.classList.remove("unk"); fill.style.width = Math.max(4, Math.round(stage.i / 5 * 100)) + "%"; }
    else if (stuck){ bar.classList.remove("unk"); fill.style.width = "0"; }
    else { bar.classList.add("unk"); fill.style.width = ""; }
  }
  function waitTitle(state){
    /* CAUSE (a) outranks every state word: when no replay exists anywhere, "preparing" would be a lie. */
    if ((WAIT.st && WAIT.st.replay_absent) || CAUSE.absent[WAIT.id]) return "No replay of this match exists";
    if (state === "noted") return "Waiting for Valve to publish the replay";
    if (state === "rate-limited") return companionTitle() + " has spent its requests for now";
    if (state === "api-error" || state === "no-demo") return companionTitle() + " cannot get this one yet";
    if (state === "ready") return companionTitle() + " has the whole match";
    return companionTitle() + " is preparing this match";
  }
  /* Everything the waiting plate shows, in one place: called on the first paint and on every poll, so the steps, the
     bar, the title and the paragraph can never disagree with each other. */
  function paintWait(id, st){
    var state = String((st && st.state) || "waiting");
    var step = document.getElementById("wStep"), body = document.getElementById("wBody"),
        title = document.getElementById("wTitle");
    if (step) step.textContent = state;
    if (title) title.textContent = waitTitle(state);
    if (body) body.textContent = waitBody(st);
    paintSteps(state);
    paintWaitBar(state, st);
  }
  /* A WINDOW THAT IS SPENT IS NOT A MATCH THAT IS BROKEN. The box answers `rate-limited` with the provider's own numbers
     in `detail`, and a card that says "preparing" over that is the sentence that had a reader waiting forty minutes on
     a match nothing was fetching. This branch says which of the two it is. */
  function waitBody(st){
    var state = String((st && st.state) || "");
    var wait = statusWait(st), bits = [];
    var id = WAIT.id;
    /* THROTTLED (pak 98c3c0b): extends the cause plate — Valve is throttling match details, with the real wait when
       one is available (provider 429 retry-after), and says so when the press carried no id. */
    if (CAUSE.throttled){
      bits.push("Valve is throttling match details right now — " +
        (CAUSE.throttleWait > 0 ? "wait about " + waitWord(CAUSE.throttleWait) + " and press again" : "wait a minute, then press again") +
        (CAUSE.noId ? " (this press reached the page with no match id)" : "") + ".");
    }
    /* CAUSE (a): no replay exists anywhere — the one cause no retry fixes. Say it plainly and stop promising
       anything; every other branch below promises a wait that would never end. */
    if ((st && st.replay_absent) || CAUSE.absent[id]){
      bits.push("No replay of this match exists anywhere. Valve keeps replays for about 30 days and this one is " +
        "older than that (or was never published), so no retry and no wait will produce it — pick another match.");
      bits.push("This page asks " + companionName() + " only, every 2 seconds, and opens the match by itself when the record lands.");
      return bits.join(" ");
    }
    if (state === "rate-limited"){
      bits.push("The provider window this box shares is spent" +
        (st && st.detail ? " — " + st.detail : "") + ", so it cannot ask for anything at all right now. " +
        "Nothing is wrong with this match.");
      if (wait > 0) bits.push("The window opens again in about " + waitWord(wait) + ".");
    } else if (state === "noted"){
      // the id is known and nothing is published: say what happens, and when the companion will ask again
      bits.push(companionTitle() + " knows this match's id, and nothing is published for it yet.");
      bits.push("Valve publishes a replay 2.5 to 5 minutes after the bell, and the box parses it a few seconds later.");
      if (wait > 0) bits.push("The next try is in about " + waitWord(wait) + ".");
      if (isFinite(+st.retry_after) && +st.retry_after > 0 && wait <= 0) bits.push("The provider asked us to wait.");
      var pulls = Number(st.pulls);
      if (isFinite(pulls) && pulls > 0) bits.push("It has asked " + pulls + (pulls === 1 ? " time so far." : " times so far."));
    } else if (state === "no-demo"){
      /* NO REPLAY IS A DIFFERENT FACT FROM A SLOW PARSE, and the generic sentence below ("its replay is 200-400 MB and
         the parse is a few seconds") is a promise the box cannot keep here: there is nothing to download. `detail` is
         the box's own words for why — today the provider's 404 — so it is printed rather than interpreted. No time is
         promised in either direction: a match that just ended appears in minutes, and one Valve has dropped never
         appears at all. */
      bits.push(companionTitle() + " cannot see this match yet" +
        (st && st.detail ? " — " + st.detail : "") + ".");
      bits.push("Valve publishes a replay 2.5 to 5 minutes after the bell and keeps it for about a month, so a match " +
        "this fresh will appear by itself. One older than that, or one Valve has already dropped, will not appear " +
        "however long this waits.");
      if (wait > 0) bits.push("The next try is in about " + waitWord(wait) + ".");
      var tried = Number(st.pulls);
      if (isFinite(tried) && tried > 0) bits.push("It has asked " + tried + (tried === 1 ? " time so far." : " times so far."));
    } else {
      bits.push("This match is being prepared: " + companionName() + " is " + (PENDING_STEP[state] || "working on it") +
        ". Its replay is 200\u2013400 MB and the parse is a few seconds \u2014 measured on the box that answers for " +
        "everyone, 16 s for a short match and 110 s for a long one.");
      if (wait > 0) bits.push("Its own estimate is about " + waitWord(wait) + ".");
      var bytes = replayBytesWord(st);
      if (bytes) bits.push("Its replay is " + bytes + " so far.");
      var quota = (st && st.quota) || null;
      if (quota && isFinite(+quota.limit) && isFinite(+quota.period) && +quota.limit > 0 && +quota.period > 0){
        bits.push("The provider's window is " + Math.round(+quota.limit) + " requests " + periodWord(+quota.period) + ".");
      }
    }
    /* CAUSE (b): the READER's own provider window is spent — only this page can see it, because the salts request
       is spent from the reader's address. */
    if (CAUSE.salt429 === id) bits.push("This page's own provider allowance is spent as well (its salt request " +
      "answered 429), so the page cannot hand " + companionName() + " a salt itself; the box asks with its own shared window.");
    /* CAUSE (c): the box's parse budget — refused outright on /seen, or proactively reported spent in `starts`.
       Every number in the sentence is the box's own field. */
    var starts = CAUSE.starts;
    if (CAUSE.budgetId === id || (starts && isFinite(+starts.per_client_hour) && +starts.per_client_hour > 0 &&
        isFinite(+starts.client_used) && +starts.client_used >= +starts.per_client_hour)){
      var cbits = "The box's own parse budget is spent";
      if (starts && isFinite(+starts.client_used) && isFinite(+starts.per_client_hour) && +starts.per_client_hour > 0)
        cbits += " — " + Math.round(+starts.client_used) + " of " + Math.round(+starts.per_client_hour) + " parses this hour used";
      if (starts && isFinite(+starts.used) && isFinite(+starts.per_hour) && +starts.per_hour > 0)
        cbits += ", " + Math.round(+starts.used) + " of " + Math.round(+starts.per_hour) + " in total";
      bits.push(cbits + ", so nothing new is being parsed right now.");
    }
    /* CAUSE (d): the box-shared provider window shut. The rate-limited branch above already says it when the state
       word agrees; say it here too when quota.open is false but the state word has not caught up. */
    if (state !== "rate-limited" && st && st.quota && st.quota.open === false){
      var qwait = statusWait(st);
      bits.push("The provider window this box shares is shut" +
        (qwait > 0 ? "; it opens again in about " + waitWord(qwait) : "") + ". Nothing is wrong with this match.");
    }
    bits.push("This page asks " + companionName() + " only, every 2 seconds, and opens the match by itself when the record lands.");
    return bits.join(" ");
  }
  /* THROTTLED / NO-ID NOTE (pak 98c3c0b): when the URL carries throttled=1, the press arrived with no match id, or
     the page's own provider fetch answered 429, the waiting area says so honestly instead of showing a black or
     silently-waiting panel. Reuses the waiting plate's own elements (wTitle/wBody/wStep/wBar) — no parallel path.
     No poll is started, so ?throttled=1 renders with zero network. The × close and ESC are the panel's own and are
     untouched, so the reader can always get back. */
  function showThrottleNote(id, waitSec, noId){
    CAUSE.throttled = true;
    CAUSE.noId = !!noId;
    if (waitSec > 0) CAUSE.throttleWait = Math.round(waitSec);
    openingHide();
    revealGhostClear();
    hidePicker();
    var card = document.getElementById("waitcard");
    if (card) card.classList.add("on");
    var reason = document.getElementById("reason");
    if (reason) reason.classList.remove("on");
    var step = document.getElementById("wStep"), title = document.getElementById("wTitle"),
        body = document.getElementById("wBody"), bar = document.getElementById("wBar");
    if (step) step.textContent = "throttled";
    if (title) title.textContent = noId ? "No match id reached this page" : "Valve is throttling match details";
    if (body){
      var w = CAUSE.throttleWait;
      body.textContent = (noId ? "The press reached this page with no match id, so there is nothing to load. " : "") +
        "Valve is throttling match details right now — " +
        (w > 0 ? "wait about " + waitWord(w) + " and press again" : "wait a minute, then press again") +
        ". The × at the top right or ESC closes this panel and takes you back.";
    }
    if (bar) bar.classList.add("unk");
    var line = document.getElementById("matchLine");
    if (line) line.textContent = (noId ? "No match id" : "Match " + id) + " · throttled by Valve";
    dbgLog("throttled note shown" + (noId ? " (no id)" : " for " + id) + (CAUSE.throttleWait > 0 ? ", wait " + CAUSE.throttleWait + "s" : ""));
  }
  function showWaiting(id, st){
    WAIT.id = id; WAIT.polls = 0;
    /* NO FULL-SCREEN PLATE OVER A READABLE BOARD (the owner, 2026-12-18 night): the wait used to take over the whole
       panel with a 93%-opaque card, locking the reader out of a board the game had already drawn. The wait is now
       the box's own note — the same auto-dismissing plate every other box message uses — plus the header line,
       which keeps saying what is happening and that the map opens by itself. The poll below still runs, so the
       match still opens on its own when the record lands; dismissing the note does not stop that, and the board
       on screen stays usable throughout. */
    openingHide();
    hidePicker();
    var reason = document.getElementById("reason");
    if (reason) reason.classList.remove("on");
    paintWait(id, st);
    waitSet(st);
    paintNote(id, st);
    var line = document.getElementById("matchLine");
    if (line) line.textContent = "Match " + id + " \u00b7 waiting for " + companionName() +
      " \u2014 the map opens by itself when it lands";
  }
  function stopWaiting(quiet){
    if (WAIT.timer){ clearTimeout(WAIT.timer); WAIT.timer = 0; }
    if (WAIT.tick){ clearTimeout(WAIT.tick); WAIT.tick = 0; }
    WAIT.id = ""; WAIT.until = 0; WAIT.st = null;
    var card = document.getElementById("waitcard");
    if (card) card.classList.remove("on");
    if (!quiet){
      var line = document.getElementById("matchLine");
      if (line) line.textContent = "Match " + CURRENT + " \u00b7 waiting stopped";
    }
  }
  /* The poll: the companion's status, every 2 s, and nothing else. It stops on dismissal, on a new load, on `ready`
     (which opens the match through the ordinary path) and on any final state (which leaves today's cards to say so). */
  function pollWaiting(id, mine){
    WAIT.timer = setTimeout(function(){
      WAIT.timer = 0;
      if (mine !== LOAD_GEN || WAIT.id !== id) return;
      WAIT.polls++;
      statusOf(id).then(function(st){
        if (mine !== LOAD_GEN || WAIT.id !== id) return;
        var state = String((st && st.state) || "");
        // the record can land before the demo does: from that moment this match is loadable
        if (state === "demo" || state === "partial"){
          return recordAvailable(id).then(function(have){
            if (mine !== LOAD_GEN || WAIT.id !== id) return;
            if (have){ stopWaiting(true); startLoad(id, mine); return; }
            paintWait(id, st);
            waitSet(st);
            pollWaiting(id, mine);
          });
        }
        if (PENDING_STEP[state]){
          paintWait(id, st);
          waitSet(st);
          pollWaiting(id, mine);
          return;
        }
        stopWaiting(true);
        var line = document.getElementById("matchLine");
        if (state === "ready" && line) line.textContent = "Match " + id + " \u00b7 ready from " + companionName();
        // ready, silent, or final: the ordinary load path decides what to draw, and it is the path ?m= takes
        startLoad(id, mine);
      });
    }, 2000);
  }
  document.getElementById("wStop").addEventListener("click", function(){ stopWaiting(false); });

  /* The way out of a quota wall: the picker, which lists what is already on disk. Offered ONLY for a rate limit and
     only when the companion answered /health — anywhere else it would be an empty promise. */
  function canOpenCached(code){ return code === "rate-limited" && !!LOCAL.ok; }
  function showPickAction(){
    var btn = document.getElementById("rPick");
    if (btn) btn.style.display = canOpenCached(document.getElementById("rCode").textContent) ? "" : "none";
    var gate = canOpenCached("rate-limited") ? companionGate() : "";
    var body = document.getElementById("rBody");
    if (gate && body && body.textContent.indexOf(gate) < 0) body.textContent = body.textContent + " " + gate;
  }

  /* The companion's status for this id may carry its own wait. Ask it once, on the failure path only, and prefer its
     number — never retry the load, and say nothing if it does not answer. */
  function preferCompanionWait(id, err){
    if (!LOCAL.ok || !id) return;
    fetchIn(LOCAL_BASE + "/match/" + encodeURIComponent(id) + "/status", { mode: "cors", cache: "no-store" },
      LOCAL_TIMEOUT_MS, "the local companion").then(function(r){
        return r.ok ? r.json() : null;
      }).then(function(st){
        var wait = statusWait(st);
        if (!(wait > 0)) return;
        var quota = (err && err.quota) || { limit: 0, period: 0, remaining: null, wait: 0 };
        var body = document.getElementById("rBody"), panel = document.getElementById("reason");
        if (!body || !panel || panel.className.indexOf("on") < 0) return;
        body.textContent = rateLimitedBody({ quota: { limit: quota.limit, period: quota.period,
          remaining: quota.remaining, wait: wait } }, "companion") +
          (companionGate() ? " " + companionGate() : "");
      }).catch(function(){ /* a companion with no opinion changes nothing */ });
  }

  function failPage(title, body, code){
    var el = document.getElementById("reason");
    if (!el) return;
    /* THE GHOSTS GO WITH THE CARD. `loadInto` holds the outgoing values in the ghost layer for the length of a load, so
       that they can dissolve into the new ones. A load that ends here has no new values to dissolve into, and a ghost of
       a match the page has given up on is a lie with a fade on it. */
    revealGhostClear();
    hidePicker();              // a card about a match you know replaces the one about a match nobody knows
    el.classList.add("on");
    var tag = document.getElementById("rCode"), head = document.getElementById("rTitle"), text = document.getElementById("rBody");
    if (tag) tag.textContent = code || "no-match";
    if (head) head.textContent = title;
    if (text) text.textContent = body;
    showPickAction();          // the way out appears only where it can work: a quota wall with a companion to ask
  }

  // There is nothing to fold any more: the readout rows are gone and the band is one fixed block pair, so the
  // Rows button went with them instead of becoming a switch over an empty box.
  // The picker owns "we do not know which match". The reason card keeps its own four answers about a match we DO know.
  var CURRENT = "";
  // The load generation: a load that is overtaken by a newer one stops quietly instead of painting over it.
  var LOAD_GEN = 0;
  /* Every id this document has actually drawn. Consulted by the failure path — an upgrade that fails must not cover a
     board that is already readable — and by nothing else: it is a record of what happened, not of what was asked. */
  var DRAWN = {};

  /* ---------------- the board: the screen our pak replaced ----------------
     Scoreboard, twelve cards and the money graph, all from the metadata already loaded — nothing here fetches, and a
     field the record does not carry is left out rather than printed as a zero. The only way out of the board is the
     MAP button, and the only thing a card does to the map is select that player, which the map already understands. */
  var VIEW_STORE = CACHE_PREFIX + "view";
  var VIEW = "map";

  var VIEWS = { map: 1, board: 1, table: 1, player: 1, vs: 1, season: 1 };
  /* True when at least one player carries a position stream: that, and not the record's presence, is what a map
     needs. A metadata document alone is twelve rows of numbers with nowhere to put them. */
  function mapReady(){
    for (var i = 0; i < players.length; i++){
      if (players[i] && players[i].path && players[i].path.length > 1) return true;
    }
    return false;
  }
  /* While there is nothing to draw, the map is not offered: its tab goes, the plot goes, and the header says why.
     The board, the scoreboard and the dossier are all readable from the record alone, so they stay. */
  function setMapReady(on){
    var wrap = document.querySelector(".wrap");
    if (wrap) wrap.classList.toggle("no-map", !on);
    var note = document.getElementById("mapNote");
    if (note){
      note.textContent = on ? "" : "map needs positions \u00b7 board only";
      note.title = on ? "" : "The positions for this match have not arrived yet. The scoreboard, the board and the " +
        "player pages work without them, and the map appears on its own once they do.";
    }
    if (!on && VIEW === "map") setView("board", false);
    /* A BOARD IS A FINAL SCOREBOARD. With no positions there is nothing to watch, so the playhead belongs at the end
       where the numbers are the match's own — reading twelve rows at 00:00 shows a game nobody has played yet. Never
       while it is playing: a reader who pressed play owns the clock. */
    if (!on && !playing && DURATION > 1) seekTo(Math.max(0, DURATION - 1));
  }

  function setView(view, remember){
    VIEW = VIEWS[view] ? view : "map";
    var noMap = document.querySelector(".wrap");
    if (view === "map" && noMap && noMap.classList.contains("no-map")){ view = "board"; VIEW = "board"; }
    var wrap = document.querySelector(".wrap");
    if (wrap) wrap.setAttribute("data-view", VIEW);
    Array.prototype.forEach.call(document.querySelectorAll("#views button, #hub [data-v]"), function(b){
      b.classList.toggle("on", b.getAttribute("data-v") === VIEW);
    });
    var who = document.getElementById("dockWho");
    var fp = playerAt(sel);
    if (who) who.textContent = fp ? fp.name : "";
    renderActiveView();
    // the map is resized by CSS on a view change and the band lives in pixels, so both are re-measured here rather
    // than waiting for a window resize that will never come. The career tab has neither: its stage and its band are
    // hidden, so measuring them would hand the plot a floor of 226 px and rebuild forty strips into nodes nobody can
    // see. Cheap to skip, and the next view change measures everything again.
    if (VIEW !== "season"){
      fitPlot();
      if (MATCH.loaded){
        buildTimeline();
        markStrip(activeCol());
        paintTimeline();
        paintAll();
      }
    }
    paintMenuScope();          // the menu follows the tab: its own groups, plus the ones every tab needs
    /* THE MAP IS WATCHED FROM THE START. Every other tab is a reading of the record and keeps the playhead where it
       was; the big map is a replay, and a replay opens at 00:00 — otherwise a tab switch back from the board drops the
       reader at the final whistle with nothing left to see. */
    if (VIEW === "map" && MATCH.loaded && DURATION > 1 && clockT !== 0 && !playing) seekTo(0);
    if (remember !== false) cachePut(VIEW_STORE, VIEW);
  }

  /* ================= ONE SELECTION, FOUR PANELS =================
     A row in the scoreboard, a card in the board, a marker on the map, a portrait in the band and a line in the feed
     are all the same player, and they all call focusSet()/focusToggle(). Nothing keeps its own idea of who is
     focused, so the timeline, the map, the feed and the panels cannot drift apart: they are one state read five ways.
     The timeline follows it too - with a player focused the band stops drawing the team lead and draws THAT player's
     net worth against the player in the same slot on the other team, with his kills above the line and his deaths
     below. Clicking him again clears the focus and the lead comes back. */
  function playerAt(i){ return (i === null || i === undefined) ? null : (players[Number(i)] || null); }

  /* WHO THE MAP DRAWS BIG. There is always exactly one, and the map never falls back to "nobody":
       - the focused player, when the viewer clicked a board row, a timeline portrait or a marker (focusSet and
         focusToggle are the only writers of `sel`, so this branch cannot disagree with the panels);
       - else YOU: the local player who opened this match from the game. The page learns that account id from the
         pak's own link (#you=), from a link a match was shared with, or from the Settings row, keeps it in this
         browser, and resolves it against the roster's own account ids into `YOU` - so a match the account did not
         play resolves to null rather than to a stranger with the same slot;
       - else the first player of the roster: a match is open, so draw someone, and that is the one order that
         pretends to know nothing it does not.
     Nothing can be focused twice, because the first branch IS the focus: the marker that is drawn big is the same
     marker that carries the selection ring, never a second one beside it. And because the two later branches are
     evaluated on every paint, clearing the focus (clicking the focused player again, which is what the panels use to
     go back to the team lead on the band) returns the big marker to you instead of leaving the map with none. */
  function focusIndex(){
    if (sel !== null && playerAt(sel)) return Number(sel);
    if (YOU !== null && playerAt(YOU)) return Number(YOU);
    return players.length ? Number(players[0].i) : null;
  }

  /* ---------------- a Steam account, drawn the way the page draws things ----------------
     The companion resolves names only, so the avatar is fetched once per account from the provider and kept in this
     browser for a week; a failure is silent and the mark keeps its place, because a missing picture must not shift a
     single row. Steam's own blue is the one colour on this page that is not a patron colour, and it is used for the
     mark alone, so a Steam account reads as an account and never as a team. */
  var AV_KEY = CACHE_PREFIX + "avatars";
  var AV = (function(){ try { return JSON.parse(localStorage.getItem(AV_KEY) || "{}") || {}; } catch (e) { return {}; } })();
  var avAsked = {};
  function avSave(){ try { localStorage.setItem(AV_KEY, JSON.stringify(AV)); } catch (e) { /* no store */ } }
  function ensureAvatars(ids){
    var want = [], seen = {};
    (ids || []).forEach(function(a){
      var k = String(a || "");
      if (!k || seen[k]) return;
      seen[k] = 1;
      var rec = AV[k];
      if (rec && (rec.at || 0) > Date.now() - 7 * 24 * 3600 * 1000) return;
      if (avAsked[k]) return;
      avAsked[k] = 1;
      want.push(k);
    });
    if (!want.length) return;
    var url = API + "/players/steam?account_ids=" + want.slice(0, 100).join(",");
    fetchIn(url, { mode: "cors" }, PROVIDER_TIMEOUT_MS, "api.deadlock-api.com", providerKey(url)).then(function(r){
      return r.ok ? r.json() : null;
    }).then(function(list){
      if (!list || !list.length) return;
      list.forEach(function(x){
        var id = String(x.account_id || x.accountId || "");
        if (!id) return;
        // A NAME THE REPLAY GAVE IS NOT REPLACED BY THE PROVIDER'S. This fetch exists for the picture; `personaname`
        // comes along with it, and writing it here would put a second, older spelling back over the file's own — the
        // one thing the header promised not to do. The picture and its TTL are still this record's to keep.
        var keep = NAME_SRC[id] ? ((AV[id] && AV[id].name) || "") : "";
        AV[id] = { avatar: x.avatar || x.avatarfull || x.avatarmedium || "", name: keep || x.personaname || "", at: Date.now() };
      });
      avSave();
      if (typeof renderActiveView === "function") renderActiveView();
    }).catch(function(){ /* the mark stays */ });
  }
  /* ONE READER IS ONE OF THE TWELVE. Wherever a row is drawn, the account that matches the page's own gets a chip — the
     page already knows it (`?you=`, then `ps2d:you`), and a scoreboard you cannot find yourself in is one you read twice. */
  function youBadge(account){
    var a = String(account === undefined || account === null ? "" : account);
    if (!a || !YOU_ID) return "";
    /* A span, not an <i>: the board card's level slot is `.who i` and bindCards reads the FIRST one, so an <i> mark
       emitted before the level <i> used to swallow the level updates and park itself in the level slot (measured on
       the kiosk screen 2026-12-18: the gold box where "LV n" belongs). */
    return a === String(YOU_ID) ? '<span class="you">\u00b7 you</span>' : "";
  }
  function steamChip(account, cls){
    var id = String(account || "");
    if (!id) return "";
    var rec = AV[id] || null;
    return '<span class="schip' + (cls ? " " + cls : "") + '" title="Steam account ' + esc(id) +
      (rec && rec.name ? " \u00b7 " + esc(rec.name) : "") + '">' +
      (rec && rec.avatar ? '<img src="' + esc(rec.avatar) + '" alt="">' : '<i class="dot"></i>') + "</span>";
  }
  /* THE BEST OF EACH TEAM, from the record's own mvp_rank (1 is the best). Two players carry it, one per side, and the
     panels say which they are rather than leaving it to be inferred from a column. */
  function teamMvps(){
    var out = { 1: null, 2: null };
    players.forEach(function(q){
      var r = Number(q.mvp) || 0;
      if (!(r > 0)) return;
      var cur = out[q.team];
      if (cur === null || r < (Number(players[cur].mvp) || 99)) out[q.team] = q.i;
    });
    return out;
  }
  function mvpTag(p){
    if (!p) return "";
    var m = teamMvps()[p.team];
    if (m === null || m !== p.i) return "";
    return '<span class="mk mvp" title="mvp_rank ' + esc(String(p.mvp)) + ' \u00b7 the best player on ' +
      esc(teamLabel(p.team)) + '">MVP ' + esc(String(p.mvp)) + "</span>";
  }
  function focusSet(i){
    var n = Number(i);
    sel = (i === null || i === undefined || !isFinite(n) || !playerAt(n)) ? null : n;
    afterFocus();
  }
  function focusToggle(i){
    var n = Number(i);
    sel = (sel === n) ? null : (playerAt(n) ? n : null);
    afterFocus();
  }
  function afterFocus(){
    var p = playerAt(sel), who = document.getElementById("dockWho");
    if (who) who.textContent = p ? p.name : "";
    if (VIEW === "vs" && p && VS.a === null) VS.a = p.i;
    if (VIEW === "player") renderDossier();
    else if (VIEW === "table") markTableFocus();
    else if (VIEW === "vs") renderVS();
    if (DURATION) buildTimeline();
    paintAll();
  }
  /* The player the PLAYER panel opens on: the focused one; else the one the page was told to show (#p=<slot>); else
     the richest player on team 1, which is the side the map draws at the bottom. Never a guess presented as a fact -
     the head says which of the three it used. */
  function defaultPlayer(){
    var p = playerAt(sel);
    if (p) return p;
    /* WHO THE PAGE OPENS ON. `#you=` (or `#p=`) names the local player by ACCOUNT ID, which is what the record
       carries and what the ingest ledger records - 417558716 on this machine, at slot 5, 7, 9 or 11 depending on the
       match. A bare slot is still accepted. With neither, the richest player of team 1 stands in, and the head says
       nothing about being "you" because it is not. */
    // an explicit "show me this one" wins over the default identity: #p= is a request, #you= is who you are
    if (HASH.p !== undefined){
      var asked = players.filter(function(q){ return String(q.slot) === String(HASH.p); })[0];
      if (asked) return asked;
    }
    if (YOU !== null && playerAt(YOU)) return playerAt(YOU);
    if (YOU_ID){
      var byId = players.filter(function(q){ return String(q.account || "") === String(YOU_ID); })[0] ||
                 players.filter(function(q){ return String(q.slot) === String(YOU_ID); })[0];
      if (byId) return byId;
    }
    var t1 = players.filter(function(q){ return q.team === 1; });
    t1.sort(function(a, b){ return (worthAt(b, clockT) || 0) - (worthAt(a, clockT) || 0); });
    return t1[0] || players[0] || null;
  }
  /* FOUR OF THESE FIVE VIEWS READ THE ROSTER, AND THE ROSTER IS THE `board` FAMILY when the record has to be built from
     the replay. So this is where the record's demand is raised, once per match, before anything is drawn: a reader who
     opens the Board tab (or the Table, the Player card or versus) on a match whose record was deferred gets the record
     fetched here, and the ordinary in-place load paints it. The map is not on the list on purpose — see demoNeedBoard.
     The season tab reads this account's history rather than this match's roster, so it is not on the list either. */
  function renderActiveView(){
    if (VIEW === "board" || VIEW === "table" || VIEW === "player" || VIEW === "vs") demoNeedBoard();
    if (VIEW === "season") renderSeason();
    else if (VIEW === "board") renderBoard();
    else if (VIEW === "table") renderTable();
    else if (VIEW === "player") renderDossier();
    else if (VIEW === "vs") renderVS();
  }
  /* The panels are built from the roster, and the roster arrives after the view is restored. One signature decides
     whether the open panel still matches what it was built from - the view, the match, how many players, who is
     focused - so a loaded match rebuilds the panel it found empty, and a normal paint only writes numbers. */
  var VIEWBUILT = "";
  function paintActiveView(){
    if (VIEW === "map" || VIEW === "board") return;
    var sig = VIEW + "|" + (MATCH.id || "") + "|" + players.length + "|" + (sel === null ? "-" : sel) +
      "|" + (VIEW === "vs" ? (VS.a + ":" + VS.b) : "");
    if (sig !== VIEWBUILT){
      VIEWBUILT = sig;
      renderActiveView();
      return;
    }
    if (VIEW === "table") paintTableClock();
    else if (VIEW === "player") paintDossierClock();
    else if (VIEW === "vs") paintVSClock();
  }

  /* ---------------- the scoreboard ----------------
     Twelve rows, one grid, every cell read at the playhead by the same readers the board uses (kdaAt, worthAt,
     sampleAt), so the two views cannot disagree about a match. A column header sorts; a row focuses; the seek button
     in the last cell walks that player's deaths, which is the timeline link a scoreboard needs. */
  /* THE HEADER, AND THE TWO LABELS THAT COLLIDED. "SOULS" and "SOULS / MIN" sat side by side, both beginning with the
     same word, at 8px with 1.3px of tracking — read at a glance that is one run of letters ("SOULS LVSRB" on the
     owner's screen at 1800x1000). So the width column is "per min" (its title still says souls per minute, which is
     what it is), no two labels share an opening word, and every header carries its full name and the sort hint in a
     `title` — the cell can then be as short as it likes without losing the meaning. */
  var SB_COLS = [
    { k: "hero", l: "player", cls: "l", t: "the roster, in the order this table is sorted by" },
    { k: "lvl", l: "lv", t: "level at the playhead" },
    { k: "kda", l: "k / d / a", t: "kills, deaths and assists at the playhead" },
    { k: "net", l: "souls", t: "net worth in souls at the playhead" },
    { k: "spm", l: "per min", t: "souls per minute: net worth over the minutes played" },
    { k: "lh", l: "last hits", t: "last hits at the playhead" },
    { k: "dn", l: "denies", t: "denies at the playhead" },
    { k: "dmg", l: "dmg", t: "hero damage dealt" },
    { k: "heal", l: "heal", t: "healing done" },
    { k: "taken", l: "taken", t: "damage taken" }
  ];
  var SB = { key: "net", dir: -1 };
  function sbNum(p, key, t){
    var s = sampleAt(p, t), kda = kdaAt(p, t), w = worthAt(p, t);
    if (key === "lvl") return levelAt(p, t) || 0;
    if (key === "kda") return kda.k * 1000000 + kda.d * 1000 + (kda.a === null ? 0 : kda.a);
    if (key === "net") return w === null ? -1 : w;
    if (key === "spm") return (w === null || !(t > 60)) ? -1 : w / (t / 60);
    if (!s) return -1;
    if (key === "lh") return Number(s.creep_kills) || 0;
    if (key === "dn") return Number(s.denies) || 0;
    if (key === "dmg") return Number(s.player_damage) || 0;
    if (key === "heal") return Number(s.player_healing) || 0;
    if (key === "taken") return Number(s.player_damage_taken) || 0;
    return 0;
  }
  function sbCell(p, key, t){
    if (key === "kda") return kdaText(kdaAt(p, t));
    var v = sbNum(p, key, t);
    if (key === "lvl") return v ? String(v) : "\u2014";
    if (v < 0) return "\u2014";
    return thousands(Math.round(v));
  }
  function sbHead(){
    var note = document.getElementById("sbSort");
    if (note){
      var c = SB_COLS.filter(function(x){ return x.k === SB.key; })[0];
      note.textContent = SB.key === "hero" ? "in team order"
        : "sorted by " + (c ? c.l : SB.key) + (SB.dir > 0 ? ", ascending" : ", descending");
    }
    sbMenu();
  }
  /* THE ORDER IS A CHOICE, SO IT IS A MENU AND NOT A HIDDEN CLICK. The header has sorted on click since the table was
     written, but a reader cannot see that: the only trace is a caption. This mirrors the same state into a picker and a
     direction button, both kept in step with the header (a click on a column updates them, and this updates the column
     heads). One source of truth: SB.key and SB.dir. */
  var SB_ORDER = SB_COLS.map(function(c){ return { k:c.k, l:c.l }; });
  var SB_MENU_READY = false;
  function sbMenu(){
    var pick = document.getElementById("sbPick"), dir = document.getElementById("sbDir");
    if (!pick || !dir) return;
    if (!SB_MENU_READY){
      SB_MENU_READY = true;
      pick.innerHTML = SB_ORDER.map(function(o){
        return '<option value="' + esc(o.k) + '">' + esc(o.l) + "</option>";
      }).join("");
      pick.addEventListener("change", function(){
        var k = pick.value;
        if (!k || k === SB.key) return;
        SB.key = k;
        SB.dir = (k === "hero" || k === "dn" || k === "deaths") ? 1 : -1;
        renderTable();
      });
      dir.addEventListener("click", function(){
        SB.dir = -SB.dir;
        renderTable();
      });
    }
    if (pick.value !== SB.key) pick.value = SB.key;
    dir.textContent = SB.dir > 0 ? "\u25B4" : "\u25BE";
    dir.title = (SB.dir > 0 ? "ascending" : "descending") + " \u2014 click to flip";
  }
  function markTableFocus(){
    var host = document.getElementById("sbWrap");
    if (!host) return;
    Array.prototype.forEach.call(host.querySelectorAll("tbody tr"), function(tr){
      tr.classList.toggle("foc", sel !== null && Number(tr.getAttribute("data-i")) === sel);
    });
  }
  function renderTable(){
    var host = document.getElementById("sbWrap");
    if (!host) return;
    sbHead();
    if (!MATCH.loaded || !players.length){
      host.innerHTML = '<div class="dempty">no match loaded</div>';
      return;
    }
    var t = clockT, list = players.slice();
    if (SB.key === "hero"){
      list.sort(function(a, b){ return (a.team - b.team) || ((a.slot || 0) - (b.slot || 0)); });
    } else {
      list.sort(function(a, b){
        var d = sbNum(a, SB.key, t) - sbNum(b, SB.key, t);
        return d === 0 ? (a.team - b.team) : SB.dir * d;
      });
    }
    var rows = list.map(function(p){
      return '<tr data-i="' + p.i + '" class="t' + p.team + (sel === p.i ? " foc" : "") +
        (YOU !== null && p.i === YOU ? " you" : "") + '">' +
        SB_COLS.map(function(c){
          if (c.k === "hero"){
            return '<td class="l bar"><span class="wid">' + avatar(p) + '<span><span class="hname">' +
              esc(p.name) + youBadge(p.account) + "</span>" + (nameOf(p) ? '<span class="acct">' + esc(nameOf(p)) + "</span>" : "") +
              (teamMvps()[p.team] === p.i ? '<span class="mvph" title="mvp_rank ' + esc(String(p.mvp)) + '">MVP</span>' : "") +
              "</span></span></td>";
          }
          return '<td data-k="' + c.k + '"' + (c.k === "net" ? ' class="gold"' : c.k === "kda" ? ' class="kda"' : "") +
            ">" + esc(sbCell(p, c.k, t)) + "</td>";
        }).join("") +
        // the triangle is the transport's own glyph: Pulp has no single guillemet, so it drew an empty box
        '<td class="l"><button class="seek" data-seek="' + p.i + '" title="seek to ' + esc(p.name) +
          "\u2019s next death\">&#9654;</button></td></tr>";
    }).join("");
    host.innerHTML = '<table class="sbt"><thead><tr>' + SB_COLS.map(function(c){
      /* the label is short on purpose; the title says what it counts and what clicking does, so a clipped or an
         abbreviated head never costs a reader the meaning */
      var hint = (c.t || c.l) + " \u00b7 click to sort by this column" +
        (SB.key === c.k ? " (now " + (SB.dir > 0 ? "ascending" : "descending") + ")" : "");
      return '<th class="' + (c.cls || "") + (SB.key === c.k ? " on" : "") + (SB.dir > 0 ? " up" : "") +
        '" data-sk="' + c.k + '" title="' + esc(hint) + '">' + c.l + "</th>";
    }).join("") + '<th class="l" title="the death seeker: walks this player\u2019s deaths">&nbsp;</th></tr></thead><tbody>' +
      rows + "</tbody></table>";
  }
  function paintTableClock(){
    var host = document.getElementById("sbWrap");
    if (!host || !MATCH.loaded) return;
    var t = clockT;
    Array.prototype.forEach.call(host.querySelectorAll("tbody tr"), function(tr){
      var p = playerAt(tr.getAttribute("data-i"));
      if (!p) return;
      Array.prototype.forEach.call(tr.querySelectorAll("td[data-k]"), function(td){
        var v = sbCell(p, td.getAttribute("data-k"), t);
        if (td.textContent !== v) td.textContent = v;
      });
      tr.classList.toggle("foc", sel !== null && p.i === sel);
    });
  }
  /* Seek to a player's next death, or back to the last one once the clock is past them all. The ping is the map's
     own: the death position the record carries, not an interpolated marker. */
  function seekNextDeath(i){
    var p = playerAt(i);
    if (!p) return;
    var mine = deaths.filter(function(d){ return d.slot === p.slot; });
    if (!mine.length) return;
    var next = null;
    for (var k = 0; k < mine.length; k++){ if (mine[k].t > clockT + 1){ next = mine[k]; break; } }
    var d = next || mine[mine.length - 1];
    seekTo(d.t);
    pingAt(d.u, d.v, p.team === 2 ? "var(--sapphire)" : "var(--amber)");
    focusSet(p.i);
  }

  /* ---------------- THE SEASON, KEPT ON THIS DISK ----------------
     Every match the panel opens leaves a compact record in this browser: the fields a "wrapped" needs and nothing
     more, with a single entry per match id so opening a match twice updates that entry rather than adding a second,
     and capped so the store cannot grow without bound. The companion's archive stays the full document; this is the
     index that outlives the provider's retention, because a season summary needs a year of matches and the API's
     copy is only guaranteed for weeks. */
  var SEASON_KEY = CACHE_PREFIX + "season";
  function seasonLoad(){
    try { var raw = localStorage.getItem(SEASON_KEY); return raw ? JSON.parse(raw) : []; } catch (e) { return []; }
  }
  function seasonSave(list){
    try { localStorage.setItem(SEASON_KEY, JSON.stringify(list.slice(-500))); } catch (e) { /* no store */ }
  }
  function seasonRecord(){
    if (!MATCH.loaded || !players.length || !YOU_ID || !DURATION) return;
    var me = players.filter(function(q){ return String(q.account) === String(YOU_ID); })[0];
    if (!me) return;
    var t = DURATION, kda = kdaAt(me, t), worth = worthAt(me, t), smp = sampleAt(me, t) || {};
    var win = winnerTeam();
    var rec = {
      id: String(MATCH.id), t: Math.round(t), hero: me.hero, slot: me.slot,
      win: win === me.team ? 1 : 0, team: me.team,
      k: kda.k, d: kda.d, a: kda.a === null ? 0 : kda.a, souls: Math.round(worth || 0),
      gpm: Math.round((worth || 0) / (t / 60)),
      dmg: Number(smp.player_damage) || 0, taken: Number(smp.player_damage_taken) || 0,
      heal: Number(smp.player_healing) || 0,
      // the record's last_hits, not stats.creep_kills: they are different counters (291 against 181 on a measured
      // match, and last_hits can even exceed possible_creeps), so the season must keep the record's own number
      lh: Number(me.last_hits) || Number(smp.creep_kills) || 0,
      dn: Number(smp.denies) || Number(me.denies) || 0,
      mit: Number(smp.damage_mitigated) || 0,          // damage mitigated
      boss: Number(smp.boss_damage) || 0,              // objective damage
      mvp: Number(me.mvp) || 0,                        // 1..3, exactly three players per match
      mode: Number((MI && MI.match_mode) !== undefined ? MI.match_mode : -1),
      // WHEN THE MATCH WAS PLAYED, not when this browser opened it. Without it a window filter would answer "what did I
      // look at this week", which is not the question a career asks. Records written before this field fall back to
      // `at`, and the filter row says which it used rather than pretending the difference away.
      st: Number((MI && MI.start_time) || 0),
      at: Date.now(),
      rank: me.rank ? {
        d: Number(me.rank.initial_display_rank) || 0,
        rp: Number(me.rank.final_flat_progress) || 0,
        rp0: Number(me.rank.initial_flat_progress) || 0,
        delta: Number(me.rank.desired_progress_change) || 0,
        streak: Number(me.rank.initial_win_streak) || 0,
        prot: !!me.rank.consumed_demotion_protection
      } : null,
      // the teammates are kept as well, because "who do I win with" cannot be answered from my own line alone
      mates: players.filter(function(q){ return q.team === me.team && q.i !== me.i; }).map(function(q){
        var kd = kdaAt(q, t), nm = "";
        try { nm = nameOf(q) || ""; } catch (e) { nm = ""; }
        return { a: q.account || "", nm: nm, h: q.hero, k: kd.k, d: kd.d, a: kd.a === null ? 0 : kd.a };
      })
    };
    var list = seasonLoad().filter(function(x){ return x && x.id !== rec.id; });
    list.push(rec);
    seasonSave(list);
    seasonRender();
    ensureAvatars([YOU_ID].concat(keepLoad().map(function(k){ return k.a; }))
      .concat((list[list.length - 1] && list[list.length - 1].mates || []).map(function(m){ return m.a; })));
    // a match you opened is a match this browser can offer to the shared store, if sharing is switched on
    if (SHARE.on) shareOne(rec.id);
  }
  function seasonRender(){
    // the Player tab's card, NOT the Career section: both used to answer to #pvSeason, so this wrote through whichever
    // node came first in the document and a third one would have broken it silently
    var host = document.getElementById("pvSeasonCard"), cap = document.getElementById("pvSeasonCap");
    if (!host) return;
    var list = seasonLoad().filter(function(x){ return x && x.id; });
    if (!list.length){
      host.innerHTML = '<div class="dempty">nothing recorded for this season yet \u00b7 every match opened here ' +
        'is added to it once, and that list is what a wrapped is built from</div>';
      if (cap) cap.textContent = "";
      return;
    }
    var n = list.length, w = 0, k = 0, d = 0, a = 0, souls = 0, best = {}, secs = 0;
    list.forEach(function(x){
      w += x.win ? 1 : 0; k += x.k || 0; d += x.d || 0; a += x.a || 0;
      souls += x.souls || 0; secs += x.t || 0;
      var hero = x.hero || "unknown";
      best[hero] = best[hero] || { n: 0, w: 0, k: 0, d: 0 };
      best[hero].n++; best[hero].w += x.win ? 1 : 0; best[hero].k += x.k || 0; best[hero].d += x.d || 0;
    });
    var top = Object.keys(best).sort(function(p1, p2){ return best[p2].n - best[p1].n; }).slice(0, 5);
    host.innerHTML = '<div class="tiles">' +
      [["matches", n, "recorded on this machine"],
       ["won", w + " / " + n, n ? Math.round((w / n) * 100) + "% of them" : ""],
       ["k / d / a", k + " / " + d + " / " + a, "totals across the season"],
       ["souls / min", secs ? thousands(Math.round(souls / (secs / 60))) : "\u2014", thousands(souls) + " in total"],
       ["played", secs >= 5400 ? (Math.round(secs / 360)) / 10 + " h" : Math.round(secs / 60) + " min", "match time"]
      ].map(function(x){
        return '<div class="tile"><span>' + x[0] + "</span><b>" + esc(String(x[1])) + "</b><i>" + esc(x[2]) + "</i></div>";
      }).join("") + "</div>" +
      '<div style="margin-top:8px">' + top.map(function(h){
        var b = best[h];
        return '<div class="drow"><span class="tx">' + esc(h) + '</span><span class="ttk">' +
          b.n + " played \u00b7 " + b.w + " won \u00b7 " + b.k + "/" + b.d + "</span></div>";
      }).join("") + "</div>";
    if (cap) cap.textContent = n + " match" + (n === 1 ? "" : "es") + " \u00b7 kept in this browser";
  }

  /* ---------------- the season, as a page ----------------
     The same grammar as every other panel: hairline cards, a micro-label in Pulp, one figure in Reaver. The bars are a
     share of the busiest agent, not of a score, so they answer "who do I actually play" at a glance. */
  function seasonGroup(list, pick){
    var out = {};
    list.forEach(function(x){
      var key = pick(x);
      if (!key) return;
      out[key] = out[key] || { n: 0, w: 0, k: 0, d: 0, a: 0, souls: 0, secs: 0 };
      var g = out[key];
      g.n++; g.w += x.win ? 1 : 0; g.k += x.k || 0; g.d += x.d || 0; g.a += x.a || 0;
      g.souls += x.souls || 0; g.secs += x.t || 0;
    });
    return out;
  }
  function seasonBars(groups, what, note){
    var keys = Object.keys(groups).sort(function(x, y){ return groups[y].n - groups[x].n; }).slice(0, 8);
    if (!keys.length) return '<div class="dempty">nothing recorded yet</div>';
    var max = groups[keys[0]].n;
    return keys.map(function(k){
      var g = groups[k], pct = max ? Math.round((g.n / max) * 100) : 0;
      var rate = g.n ? Math.round((g.w / g.n) * 100) : 0;
      // A teammate's percentage is YOUR result in the matches they turned up in, not theirs: the record carries your
      // outcome, not theirs. Saying so in the title is the difference between a stat and a misreading.
      var why = what === "together" ? g.w + " of " + g.n + " won when they were on your team"
                                    : g.w + " of " + g.n + " won";
      var howmany = what === "together" ? "matches you opened with them" : "games";
      return '<div class="sxrow"><span class="h">' + esc(k) + "</span>" +
        '<span class="b"><i style="width:' + pct + '%"></i></span>' +
        '<span class="n" title="' + esc(howmany) + '">' + g.n + "</span>" +
        '<span class="r" title="' + esc(why) + '">' + rate + "%</span>" +
        '<span class="k" title="kills / deaths / assists across these games">' + g.k + "/" + g.d + "/" + g.a + "</span></div>";
    }).join("") + (note ? '<div class="dempty" style="margin-top:6px">' + esc(note) + "</div>" : "");
  }
  /* ---------------- the career's one filter row ----------------
     A career that cannot be narrowed is a career nobody can read: "won 1 of 2" and "won 19 of 38 ranked this season"
     are different answers to the same question, and both are true. Every card below is computed from the rows this
     returns, and every caption says how many rows it counted.

     The two date constants are the provider's own, not guesses: /v1/patches/big-days puts the last map patch at
     2026-09-29T20:25:11Z (the streets this page draws) and /v1/assets/ranked-seasons puts Beta Season 2's start at
     1793908800. They are presets over records already on this disk, not a claim about the live season; a later pass
     fetches both so they cannot rot. */
  var SX_FILTER_KEY = CACHE_PREFIX + "sxfilter";
  var SX_PATCH = 1790713511;                 // 2026-09-29T20:25:11Z, the canonical value from /v1/patches/big-days
  var SX_SEASON2 = 1793908800;               // 2026-11-05T20:00:00Z, Beta Season 2 interval 2 start
  var SX_FILTER = (function(){
    var out = { mode: "all", win: "all", hero: "" };
    try {
      var raw = JSON.parse(localStorage.getItem(SX_FILTER_KEY) || "null");
      if (raw && typeof raw === "object"){
        if (raw.mode === "ranked" || raw.mode === "standard") out.mode = raw.mode;
        if (raw.win) out.win = String(raw.win);
        if (raw.hero) out.hero = String(raw.hero);
      }
    } catch (e) { /* no store: the defaults are the honest answer */ }
    return out;
  })();
  function sxSaveFilter(){
    try { localStorage.setItem(SX_FILTER_KEY, JSON.stringify(SX_FILTER)); } catch (e) { /* no store */ }
  }
  /* ranked is the record's own mode where it has one, and the presence of rank data where it does not: a record
     written before `mode` existed still knows whether the match moved a rank */
  function sxIsRanked(x){ return Number(x.mode) === 4 || !!(x.rank && x.rank.rp); }
  function sxWhen(x){
    // when the match was played; a record written before `st` existed falls back to when it was opened, which is a
    // different question and is why the filter row states the window rather than assuming it
    return Number(x.st) || Math.round((x.at || 0) / 1000);
  }
  function sxFrom(kind){
    kind = String(kind || "");
    // a date picked in the calendar is its own case: "since 27 Nov" is a timestamp, not a preset name
    if (kind.indexOf("since:") === 0) return Number(kind.slice(6)) || 0;
    if (kind === "patch") return SX_PATCH;
    if (kind === "season") return SX_SEASON2;
    if (kind === "today"){ var d = new Date(); d.setHours(0, 0, 0, 0); return Math.round(d.getTime() / 1000); }
    if (kind === "7") return Math.round(Date.now() / 1000) - 7 * 86400;
    if (kind === "30") return Math.round(Date.now() / 1000) - 30 * 86400;
    return 0;
  }
  function sxFromLabel(kind){
    kind = String(kind || "");
    if (kind.indexOf("since:") === 0) return "since " + sxDate(Number(kind.slice(6)));
    var names = { all: "any time", today: "today", "7": "7 days", "30": "30 days", patch: "this patch",
                  season: "this season" };
    return names[kind] || kind;
  }
  function sxFiltered(list){
    var from = sxFrom(SX_FILTER.win);
    return list.filter(function(x){
      if (SX_FILTER.mode === "ranked" && !sxIsRanked(x)) return false;
      if (SX_FILTER.mode === "standard" && sxIsRanked(x)) return false;
      if (SX_FILTER.hero && x.hero !== SX_FILTER.hero) return false;
      if (from && sxWhen(x) < from) return false;
      return true;
    });
  }
  function sxPaintFilter(all){
    var host = document.getElementById("sxFilter");
    if (!host) return;
    Array.prototype.forEach.call(host.querySelectorAll("button[data-f]"), function(b){
      var f = b.getAttribute("data-f"), k = b.getAttribute("data-k");
      b.classList.toggle("on", String(SX_FILTER[f] || "all") === k);
    });
    /* the hero list is what has actually been recorded, not the game's sixty-five heroes: a picker full of heroes this
       browser has never seen would be a list of empty answers */
    var sel = document.getElementById("sxHero");
    if (sel){
      var heroes = {}, keys = [];
      (all || []).forEach(function(x){ if (x.hero) heroes[x.hero] = 1; });
      // the provider's history names heroes this browser has never opened a match with, and the picker must offer them
      (CAREER.hist || []).forEach(function(r){ if (r) heroes[heroNameOf(r.hero_id)] = 1; });
      keys = Object.keys(heroes).sort();
      var sig = keys.join("|");
      if (sel.getAttribute("data-sig") !== sig){
        sel.innerHTML = '<option value="">every hero</option>' + keys.map(function(h){
          return '<option value="' + esc(h) + '">' + esc(h) + "</option>";
        }).join("");
        sel.setAttribute("data-sig", sig);
      }
      sel.value = heroes[SX_FILTER.hero] ? SX_FILTER.hero : "";
    }
    var n = document.getElementById("sxCount");
    var rb = document.getElementById("sxRangeBtn");
    if (rb) rb.textContent = sxFromLabel(SX_FILTER.win);
    if (n){
      var shown = sxFiltered(all || []).length, bits = [];
      if (SX_FILTER.mode !== "all") bits.push(SX_FILTER.mode);
      if (SX_FILTER.win !== "all") bits.push(sxFromLabel(SX_FILTER.win));
      if (SX_FILTER.hero) bits.push(SX_FILTER.hero);
      n.innerHTML = "<b>" + shown + "</b> of " + (all || []).length + " match" +
        ((all || []).length === 1 ? "" : "es") + (bits.length ? " \u00b7 " + esc(bits.join(" \u00b7 ")) : "") +
        ((CAREER.hist || []).length ? " \u00b7 " + CAREER.hist.length + " recorded from the provider" : "");
    }
  }
  /* ---------------- the window, as a calendar ----------------
     One button in the header, one small panel behind it: the presets on the left and the month on the right, with a dot
     under every day this account has a match on. Clicking a date means "since that day", which is the question a range
     of buttons cannot ask. The month arrows move one month at a time and never scroll anything. */
  var SX_CAL = { month: null };
  function sxCalOpen(on){
    var cal = document.getElementById("sxCal"), btn = document.getElementById("sxRangeBtn");
    if (!cal) return;
    cal.classList.toggle("on", !!on);
    if (btn) btn.setAttribute("aria-expanded", on ? "true" : "false");
    if (on) sxCalPaint();
  }
  function sxCalIsOpen(){
    var cal = document.getElementById("sxCal");
    return !!(cal && cal.classList.contains("on"));
  }
  function sxDayKey(d){ return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); }
  /* which days have matches, from BOTH sources and never through the filter: a calendar that hides the days you played
     because of the window you picked would be useless at exactly the moment you want it */
  function sxPlayedDays(){
    var out = {}, seen = {};
    function add(sec){
      var t = Number(sec) || 0;
      if (!t) return;
      var k = sxDayKey(new Date(t * 1000));
      out[k] = (out[k] || 0) + 1;
    }
    (CAREER.hist || []).forEach(function(r){ if (r) add(r.start_time); });
    seasonLoad().forEach(function(x){
      if (!x || !x.id || seen[x.id]) return;
      seen[x.id] = 1;
      add(sxWhen(x));
    });
    return out;
  }
  function sxCalPaint(){
    var grid = document.getElementById("sxCalGrid"), title = document.getElementById("sxCalTitle"),
        foot = document.getElementById("sxCalFoot");
    if (!grid) return;
    var now = new Date();
    if (!SX_CAL.month) SX_CAL.month = new Date(now.getFullYear(), now.getMonth(), 1);
    var first = new Date(SX_CAL.month.getFullYear(), SX_CAL.month.getMonth(), 1);
    var mon = ["January","February","March","April","May","June","July","August","September","October","November","December"];
    if (title) title.textContent = mon[first.getMonth()] + " " + first.getFullYear();
    var played = sxPlayedDays();
    var todayKey = sxDayKey(now);
    var win = String(SX_FILTER.win || "");
    var selKey = win.indexOf("since:") === 0 ? sxDayKey(new Date(Number(win.slice(6)) * 1000)) : "";
    var html = ["Mo","Tu","We","Th","Fr","Sa","Su"].map(function(d){
      return '<span class="dw">' + d + "</span>";
    }).join("");
    // monday first, because a week that starts on Sunday is a week nobody here means
    var lead = (first.getDay() + 6) % 7, i, d, dt, k, cls;
    for (i = 0; i < lead; i++) html += '<button class="gap" disabled></button>';
    var days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    for (d = 1; d <= days; d++){
      dt = new Date(first.getFullYear(), first.getMonth(), d);
      k = sxDayKey(dt);
      cls = (played[k] ? " played" : "") + (k === todayKey ? " today" : "") + (k === selKey ? " sel" : "");
      html += '<button class="' + cls.trim() + '" data-day="' + Math.round(dt.getTime() / 1000) + '" title="' +
        esc(d + " " + mon[first.getMonth()] + (played[k] ? " \u00b7 " + played[k] + " match" + (played[k] === 1 ? "" : "es") : "")) +
        '">' + d + "</button>";
    }
    grid.innerHTML = html;
    if (foot) foot.innerHTML = "a dot is a day with a match \u00b7 clicking a date means <b>since that day</b>";
  }
  function sxCalShift(months){
    var base = SX_CAL.month || new Date();
    SX_CAL.month = new Date(base.getFullYear(), base.getMonth() + months, 1);
    sxCalPaint();
  }
  // a click anywhere outside the calendar closes it: one listener on the document, added once
  document.addEventListener("click", function(ev){
    if (!sxCalIsOpen()) return;
    var wrap = document.getElementById("sxRangeWrap");
    if (wrap && wrap.contains(ev.target)) return;
    sxCalOpen(false);
  });
  function renderSeason(){
    var all = seasonLoad().filter(function(x){ return x && x.id; });
    sxPaintFilter(all);
    // one ask per half hour, in parallel, and it paints itself when it answers; a career whose local record is empty
    // still gets a page from it, which is the whole point of asking the provider at all
    careerEnsure();
    /* WHERE ONE AVERAGE SITS AGAINST EVERYONE'S MEDIAN: two calls an hour, and nothing at all if either refuses. */
    ensureMedians(CAREER.id || String(YOU_ID || ""));
    var list = sxFiltered(all);
    var sum = document.getElementById("sxSummary");
    if (!sum) return;
    /* WHOSE CAREER THIS IS. It opens on your account, because a career page that does not say whose it is reads as
       somebody else's. The name comes from whichever player in the last recorded match carried that account. */
    var who = document.getElementById("sxWho");
    if (who){
      var meName = "", meHero = "", seen = 0;
      list.forEach(function(x){ if (x.hero) seen++; });
      if (YOU !== null && players[YOU] && YOU_ID && String(players[YOU].account) === String(YOU_ID)){
        try { meName = nameOf(players[YOU]) || ""; } catch (e) { meName = ""; }
        meHero = players[YOU].name || "";
      }
      who.innerHTML = '<div class="dhead" style="border-bottom:0;padding-bottom:2px">' +
        (players[YOU] ? avatar(players[YOU]) : "") +
        '<div class="id"><b>' + esc(meName || YOU_ID || "nobody named") + "</b>" +
        '<span class="as">' + (meHero ? "as " + esc(meHero) + " in the last match" : "no match open") + "</span>" +
        '<span class="acctline">' + (YOU_ID ? steamChip(YOU_ID) + " " + esc(String(YOU_ID)) : "no account id set") +
        " \u00b7 " + all.length + " match" + (all.length === 1 ? "" : "es") + " recorded</span></div></div>";
    }
    /* TWO DIFFERENT EMPTIES, and they must not read the same: nothing recorded at all, or nothing inside the window the
       reader chose. The second is the filter doing its job, not a fault, so it offers the way back. */
    if (!list.length){
      if (all.length){
        sum.innerHTML = '<div class="dcard"><div class="dempty">no match in this window \u00b7 ' + all.length +
          (all.length === 1 ? " match is" : " matches are") + ' recorded, and none of them match the filter row. ' +
          '<button class="mini" id="sxWiden">show every match</button></div></div>';
      } else {
        sum.innerHTML = '<div class="dcard"><div class="dempty">nothing recorded yet \u00b7 every match you open here is ' +
          'added once, and that list is what the career is built from</div></div>';
      }
      ["sxAgents", "sxBest", "sxMates", "sxForm", "sxRank"].forEach(function(id){
        var el = document.getElementById(id); if (el) el.innerHTML = "";
      });
      var wid = document.getElementById("sxWiden");
      if (wid) wid.addEventListener("click", function(){
        SX_FILTER.mode = "all"; SX_FILTER.win = "all"; SX_FILTER.hero = ""; sxSaveFilter(); renderSeason();
      });
      // nothing local, but the provider may still have a hundred matches for this account: paint its cards
      careerPaint();
      return;
    }
    var n = list.length, w = 0, k = 0, d = 0, a = 0, souls = 0, secs = 0;
    list.forEach(function(x){
      w += x.win ? 1 : 0; k += x.k || 0; d += x.d || 0; a += x.a || 0; souls += x.souls || 0; secs += x.t || 0;
    });
    var best = list.slice().sort(function(x, y){
      return (y.souls / Math.max(1, y.t)) - (x.souls / Math.max(1, x.t));
    })[0];
    sum.innerHTML = '<div class="tiles">' +
      [["matches", n, n === all.length ? "recorded" : "of " + all.length + " recorded"],
       ["won", w + " / " + n, n ? Math.round((w / n) * 100) + "% of them" : ""],
       ["k / d / a", k + " / " + d + " / " + a, "totals"],
       ["souls / min", secs ? thousands(Math.round(souls / (secs / 60))) : "\u2014", thousands(souls) + " in total"],
       ["played", secs >= 5400 ? (Math.round(secs / 360)) / 10 + " h" : Math.round(secs / 60) + " min", "match time"],
       ["best game", best ? thousands(best.souls) + " souls" : "\u2014", best ? esc(best.hero) : ""]
      ].map(function(x){
        return '<div class="tile"><span>' + x[0] + "</span><b>" + esc(String(x[1])) + "</b><i>" + esc(x[2]) + "</i></div>";
      }).join("") + "</div>";

    var agents = seasonGroup(list, function(x){ return x.hero; });
    var el;
    if ((el = document.getElementById("sxAgents"))) el.innerHTML = seasonBars(agents, "played");
    var cap = document.getElementById("sxAgentCap");
    if (cap) cap.textContent = Object.keys(agents).length + " agents";

    if ((el = document.getElementById("sxBest"))){
      var ranked = Object.keys(agents).filter(function(x){ return agents[x].n >= 3; })
        .sort(function(x, y){
          var rx = agents[x].w / agents[x].n, ry = agents[y].w / agents[y].n;
          return (ry - rx) || (agents[y].n - agents[x].n);
        });
      var pick = ranked[0] || Object.keys(agents).sort(function(x, y){ return agents[y].n - agents[x].n; })[0];
      /* THE CARD MUST NOT CONTRADICT ITSELF. With no agent on three games there is no "best by win rate", so the card
         becomes what it can actually answer - the most played - and its caption says so, instead of printing a 0% win
         rate under a heading that promised a winner. */
      var bcap = document.getElementById("sxBestCap");
      if (bcap) bcap.textContent = ranked.length ? "by win rate, three games or more"
                                                 : "most played \u00b7 no agent has three games yet";
      if (!pick){ el.innerHTML = '<div class="dempty">nothing recorded yet</div>'; }
      else {
        var g = agents[pick];
        el.innerHTML = '<div style="display:flex;align-items:baseline;gap:9px">' +
          '<b style="font-family:var(--f-sans);font-size:17px;color:var(--ink);font-weight:400">' + esc(pick) + "</b>" +
          '<span class="cap">' + g.n + " games</span></div>" +
          '<div class="tiles" style="margin-top:7px"><div class="tile"><span>win rate</span><b>' +
          Math.round((g.w / g.n) * 100) + "%</b><i>" + g.w + " of " + g.n + "</i></div>" +
          '<div class="tile"><span>k / d / a</span><b>' + g.k + "/" + g.d + "/" + g.a + "</b><i>across them</i></div></div>" +
          (ranked.length ? "" : '<div class="dempty" style="margin-top:6px">no agent has three games yet \u00b7 ' +
            'showing the most played instead</div>');
      }
    }

    /* TEAMMATES ARE ACCOUNT IDS, NOT HEROES. Grouping by hero merged two different people who happened to play the
       same one; the record carries each player's account id, so that is the key and the resolved Steam name is the
       label (with the hero as the fallback while a name has not been resolved yet). */
    var mates = {}, mateNames = {};
    list.forEach(function(x){
      (x.mates || []).forEach(function(m){
        if (!m) return;
        var key = m.a || (m.h ? "hero:" + m.h : "");
        if (!key) return;
        mates[key] = mates[key] || { n: 0, w: 0, k: 0, d: 0, a: 0 };
        var g2 = mates[key];
        g2.n++; g2.w += x.win ? 1 : 0; g2.k += m.k || 0; g2.d += m.d || 0; g2.a += m.a || 0;
        if (m.nm) mateNames[key] = m.nm;
        else if (!mateNames[key]) mateNames[key] = m.h || key;
      });
    });
    var byName = {};
    Object.keys(mates).forEach(function(k){ byName[mateNames[k] || k] = mates[k]; });
    if ((el = document.getElementById("sxMates"))) el.innerHTML = seasonBars(byName, "together",
      "grouped by Steam account \u00b7 a name we could not look up shows the hero instead");
    var mcap = document.getElementById("sxMateCap");
    if (mcap) mcap.textContent = Object.keys(mates).length + " " +
      (Object.keys(mates).length === 1 ? "player" : "players") + " \u00b7 by account";

    /* rank: what the badge is, what the last ranked matches moved, and the line they draw */
    if ((el = document.getElementById("sxRank"))){
      ensureRanks();
      var ranked = list.filter(function(x){ return x.rank && x.rank.rp; })
        .sort(function(x, y){ return (x.at || 0) - (y.at || 0); });
      if (!ranked.length){
        el.innerHTML = '<div class="dempty">no ranked match recorded yet \u00b7 ranked results, gains and losses ' +
          'appear here once one is opened</div>';
      } else {
        var last = ranked[ranked.length - 1], first = ranked[0];
        var total = last.rank.rp - first.rank.rp0;
        var ups = ranked.filter(function(x){ return (x.rank.delta || 0) > 0; }).length;
        var downs = ranked.filter(function(x){ return (x.rank.delta || 0) < 0; }).length;
        el.innerHTML = '<div class="rankrow">' +
            '<div class="badge" title="' + esc(badgeTitle(last.rank.d, "the rank this account held at that match")) + '">' +
              "<b>" + esc(rankLabel(last.rank.d)) + "</b><span>" +
              esc(last.rank.d ? "badge " + last.rank.d : "no badge") + "</span></div>" +
            '<div class="rpts"><b>' + thousands(last.rank.rp) + "</b><span>rank points</span></div>" +
            '<div class="rtot ' + (total >= 0 ? "up" : "down") + '"><b>' + (total >= 0 ? "+" : "") + thousands(total) +
              "</b><span>across " + ranked.length + " ranked</span></div>" +
            '<div class="rstreak"><b>' + ups + " / " + downs + "</b><span>gained / lost</span></div>" +
          "</div>" +
          // ONE POINT IS NOT A LINE. A single ranked match drew a 900 x 64 empty box with a dot in its corner, which
          // reads as a graph that failed. Say what it is instead; the line appears with the second match.
          (ranked.length > 1
            ? sparkline(ranked.map(function(x){ return x.rank.rp; }), 900, 64, total >= 0 ? "#5FE69E" : "#E8920C")
            : '<div class="dempty" style="margin:4px 0 6px">one ranked match is a point, not a line \u00b7 the graph ' +
              'appears with the second, and the whole history comes from the provider once this tab asks it</div>') +
          '<div class="rlist">' + ranked.slice().reverse().slice(0, 8).map(function(x){
            var d = x.rank.delta || 0;
            return '<div class="drow"><span class="tx">' + esc(x.hero || "?") + " \u00b7 " +
              (x.win ? "won" : "lost") + (x.rank.streak ? " \u00b7 streak " + x.rank.streak : "") + '</span>' +
              '<span class="ttk ' + (d >= 0 ? "up" : "down") + '">' + (d >= 0 ? "+" : "") + thousands(d) +
              " \u00b7 " + thousands(x.rank.rp) + "</span></div>";
          }).join("") + "</div>";
      }
    }
    var rcap = document.getElementById("sxRankCap");
    if (rcap){
      var rc = list.filter(function(x){ return x.rank && x.rank.rp; }).length;
      rcap.textContent = rc ? rc + " ranked match" + (rc === 1 ? "" : "es") : "ranked only";
    }

    /* kept players: who they are, and how often they have turned up in a match you opened */
    if ((el = document.getElementById("sxKeep"))){
      var kept = keepLoad(), mateSeen = {};
      list.forEach(function(x){
        (x.mates || []).forEach(function(m){ if (m && m.a) mateSeen[m.a] = (mateSeen[m.a] || 0) + 1; });
      });
      el.innerHTML = kept.length ? kept.slice().reverse().map(function(k){
        var n = mateSeen[String(k.a)] || 0;
        return '<div class="drow"><span class="tx">' + steamChip(k.a) + " " + esc(k.nm || String(k.a)) +
          '</span><span class="ttk">' + (n ? n + " " + (n === 1 ? "match" : "matches") + " with you"
            : "not met yet") + '</span><button class="mini unkeep" data-a="' + esc(String(k.a)) + '">drop</button></div>';
      }).join("") : '<div class="dempty">nobody kept yet \u00b7 open a player on the Player tab and press keep</div>';
    }
    var sc = document.getElementById("seasonCount");
    if (sc) sc.textContent = all.length + " match" + (all.length === 1 ? "" : "es") + " recorded in this browser";
    var sc2 = document.getElementById("seasonForgetNote");
    if (sc2) sc2.textContent = all.length + " recorded \u00b7 forget them in Settings";
    var kcap = document.getElementById("sxKeepCap");
    if (kcap) kcap.textContent = keepLoad().length + " kept";

    if ((el = document.getElementById("sxForm"))){
      el.innerHTML = list.slice().sort(function(x, y){ return (y.at || 0) - (x.at || 0); }).slice(0, 24)
        .map(function(x){
          return '<span class="sxres ' + (x.win ? "w" : "l") + '" title="' + esc((x.hero || "?") + " \u00b7 " +
            (x.win ? "won" : "lost") + " \u00b7 " + Math.round((x.t || 0) / 60) + " min \u00b7 " +
            (x.k || 0) + "/" + (x.d || 0) + "/" + (x.a || 0)) + '">' + (x.win ? "W" : "L") + "</span>";
        }).join("") || '<div class="dempty">nothing recorded yet</div>';
    }
    // the provider's cards go last, so they are never overwritten by the local ones that were just painted
    careerPaint();
    sxSetSec(SX_SEC, false);
  }
  (function(){
    var b = document.getElementById("seasonForget");
    if (b) b.addEventListener("click", function(){
      try { localStorage.removeItem(SEASON_KEY); } catch (e) { /* no store */ }
      renderSeason();
    });
  })();

  /* the filter row: the chips are static markup, the "show every match" button lives inside the empty state, so one
     delegated listener covers both. The state is remembered, so the tab opens on the answer you last asked for. */
  (function(){
    var host = document.getElementById("sxFilter");
    if (host) host.addEventListener("click", function(ev){
      var el = ev.target;
      while (el && el !== host && !(el.tagName === "BUTTON" && el.getAttribute("data-f"))) el = el.parentNode;
      if (!el || el === host) return;
      var f = el.getAttribute("data-f"), k = el.getAttribute("data-k");
      if (f !== "mode" && f !== "win") return;
      SX_FILTER[f] = k;
      sxSaveFilter();
      if (f === "win") sxCalOpen(false);
      renderSeason();
    });
    var sel = document.getElementById("sxHero");
    if (sel) sel.addEventListener("change", function(){
      SX_FILTER.hero = sel.value || "";
      sxSaveFilter();
      renderSeason();
    });
  })();

  /* ================= THE CAREER, AS THE PROVIDER KNOWS IT =================
     Everything above sums what this browser happened to open. This block asks api.deadlock-api.com for the account's
     actual history - the profile, the rank, the region, the matches, the heroes and the teammates - and paints it into
     the same cards. A career with a hundred matches then reads as well as one with two.

     It is additive and it always falls back. On a quota wall, a flight or a machine with no network every card keeps
     the local answer it already had, nothing is blanked, and the note under the plate says who spoke. Six requests on a
     cold open, none of them twice inside half an hour, and never one per frame.

     Nothing here invents a number. A badge is the provider's badge, a date is the match's own start_time, and a win is
     player_match_outcome, which is 1 for a win and 2 for a loss (0/3/4/5 are not scored, penalised, or invalid). */
  var TTL_CAREER = 30 * 60 * 1000, TTL_HISTORY = 6 * 3600 * 1000;
  var CAREER = { id: "", at: 0, histAt: 0, steam: null, rank: null, region: null, hist: null, mates: null,
                 heroes: null, dist: null, ladder: null, enemies: null, loading: false, err: "" };
  var SX_SHOW = 24;                       // rows the old scrolling list drew before asking for more
  var SX_PAGE = 18;                       // rows a section shows: what fits without scrolling the page
  var SX_HEROES = 12, SX_MATES = 6;       // the same arithmetic for the two list sections

  function careerJSON(url){
    return fetchIn(url, { mode: "cors" }, PROVIDER_TIMEOUT_MS, "api.deadlock-api.com", providerKey(url))
      .then(function(r){
        if (!r.ok){ var e = new Error(url.replace(API, "") + " -> HTTP " + r.status); e.status = r.status; throw e; }
        SOURCE.api++;
        return r.json();
      });
  }
  /* the cache is three pieces on purpose: a heavy account's match history is megabytes, so it is only stored when it
     fits and simply refetched when it does not. Every piece is optional, and every card checks its own before painting. */
  function careerRestore(){
    var key = CACHE_PREFIX + "career:" + CAREER.id;
    var small = cacheGet(key, TTL_CAREER);
    if (small){
      CAREER.steam = small.steam || null;
      CAREER.rank = small.rank || null;
      CAREER.region = small.region || null;
      CAREER.at = small.at || 0;
    }
    var rows = cacheGet(key + ":hist", TTL_HISTORY);
    if (rows && rows.rows){ CAREER.hist = rows.rows; CAREER.histAt = rows.at || 0; }
    var agg = cacheGet(key + ":agg", TTL_HISTORY);
    if (agg){ CAREER.heroes = agg.heroes || null; CAREER.mates = agg.mates || null; }
  }
  function careerSave(){
    var key = CACHE_PREFIX + "career:" + CAREER.id;
    try {
      cachePut(key, { at: CAREER.at, steam: CAREER.steam, rank: CAREER.rank, region: CAREER.region });
      if (CAREER.hist && JSON.stringify(CAREER.hist).length < 1200000)
        cachePut(key + ":hist", { at: CAREER.histAt, rows: CAREER.hist });
      cachePut(key + ":agg", { heroes: CAREER.heroes, mates: CAREER.mates });
    } catch (e) { /* a full store is not a fault: the next open refetches */ }
  }
  function careerStale(at, ttl){ return !at || (Date.now() - at) > ttl; }
  /* THE LADDER IS PUBLISHED PER REGION, AND A DATACENTER IS NOT A REGION. /v1/players/region answers "dpkt-frankfurt",
     which is where the servers are, not where the player is; this maps the datacenter family onto one of the five boards
     Valve publishes. Anything unrecognised falls back to Europe rather than guessing a continent. */
  function lbRegion(){
    var r = String((CAREER.region && CAREER.region.region) || "").toLowerCase();
    if (r.indexOf("sao") >= 0 || r.indexOf("s_america") >= 0 || r.indexOf("south") >= 0) return "SAmerica";
    if (r.indexOf("singapore") >= 0 || r.indexOf("tokyo") >= 0 || r.indexOf("se_asia") >= 0 ||
        r.indexOf("hongkong") >= 0 || r.indexOf("asia") >= 0) return "Asia";
    if (r.indexOf("sydney") >= 0 || r.indexOf("oceania") >= 0) return "Oceania";
    if (r.indexOf("us_") >= 0 || r.indexOf("north") >= 0 || r.indexOf("washington") >= 0 ||
        r.indexOf("california") >= 0 || r.indexOf("texas") >= 0) return "NAmerica";
    return "Europe";
  }
  /* WHERE MY BADGE SITS AMONG EVERYONE THE DISTRIBUTION COUNTS, stated as the share of players at or below it rather than
     as a "top N%". Those are the same number said two ways, and only one of them cannot flatter: badge 33 is at the 14th
     percentile (69 219 of 497 428 players counted), which "top 86%" would dress up as a compliment. Fetched over the
     provider's default 30-day window, placements excluded, so the caption says 30 days. */
  function careerPctBelow(){
    var rows = CAREER.dist, badge = (CAREER.rank && Number(CAREER.rank.badge)) || 0;
    if (!rows || !rows.length || !badge) return null;
    var total = 0, below = 0;
    rows.forEach(function(r){
      var n = Number(r.players) || 0;
      total += n;
      if (Number(r.badge) <= badge) below += n;
    });
    if (!total || !below) return null;
    return Math.round((below / total) * 100);
  }
  function careerLadderRank(){
    var rows = CAREER.ladder, id = Number(YOU_ID) || 0;
    if (!rows || !id) return null;
    for (var i = 0; i < rows.length; i++){
      var ids = rows[i] && rows[i].possible_account_ids;
      if (ids && ids.indexOf(id) >= 0) return { rank: Number(rows[i].rank) || 0, of: rows.length };
    }
    return null;
  }
  function careerEnsure(){
    var id = String(YOU_ID || "").trim();
    if (!id) return;
    if (CAREER.id !== id){
      CAREER.id = id;
      CAREER.steam = CAREER.rank = CAREER.region = CAREER.hist = CAREER.mates = CAREER.heroes = null;
      CAREER.at = CAREER.histAt = 0; CAREER.err = "";
      careerRestore();
    }
    if (CAREER.loading) return;
    var want = [];
    // the profile, the rank and the region answer together and expire together: one freshness window for three calls
    if (careerStale(CAREER.at, TTL_CAREER)){
      want.push(["steam", "/players/steam?account_ids=" + id]);
      want.push(["rank", "/players/" + id + "/rank"]);
      want.push(["region", "/players/region?account_ids=" + id]);
    }
    if (careerStale(CAREER.histAt, TTL_HISTORY)) want.push(["hist", "/players/" + id + "/match-history"]);
    if (!CAREER.heroes) want.push(["heroes", "/players/hero-stats?account_ids=" + id]);
    if (!CAREER.mates) want.push(["mates", "/players/" + id + "/mate-stats?min_matches_played=2"]);
    // the other side of the same question: who this account keeps meeting, and how that has gone
    if (!CAREER.enemies) want.push(["enemies", "/players/" + id + "/enemy-stats?min_matches_played=2"]);
    // how my badge sits in the population, and where I sit on my region's ladder. Both are one call, neither is in a
    // match record, and both are what every tracker puts on the profile.
    if (!CAREER.dist) want.push(["dist", "/players/rank/distribution"]);
    if (!CAREER.ladder) want.push(["ladder", "/leaderboard/" + lbRegion()]);
    if (!want.length) return;
    CAREER.loading = true;
    Promise.all(want.map(function(w){
      return careerJSON(API + w[1]).then(function(data){ return [w[0], data]; },
        function(e){
          // one refused call must not hide the five that answered: keep the reason and carry on
          if (!CAREER.err) CAREER.err = (e && e.status ? "provider asked us to wait" : "provider unreachable");
          return [w[0], null];
        });
    })).then(function(pairs){
      pairs.forEach(function(p){
        var k = p[0], v = p[1];
        if (v === null || v === undefined) return;
        if (k === "steam"){ CAREER.steam = (v && v[0]) || null; CAREER.at = Date.now(); }
        else if (k === "rank") CAREER.rank = v || null;
        else if (k === "region") CAREER.region = (v && v[0]) || null;
        else if (k === "hist"){ CAREER.hist = v || []; CAREER.histAt = Date.now(); }
        else if (k === "heroes") CAREER.heroes = v || [];
        else if (k === "mates") CAREER.mates = v || [];
        else if (k === "enemies") CAREER.enemies = v || [];
        else if (k === "dist") CAREER.dist = v || null;
        else if (k === "ladder") CAREER.ladder = v && v.entries ? v.entries : null;
      });
      CAREER.loading = false;
      careerSave();
      // a full repaint, not just the provider's cards: the hero filter and the count both grew a list
      renderSeason();
    });
  }
  function heroNameOf(id){ return HERO_NAME[id] || HERO_NAME[String(id)] || ("hero " + id); }
  function heroIconOf(id){ return HERO_ICON[id] || HERO_ICON[String(id)] || ""; }
  function sxDate(sec){
    var d = new Date((Number(sec) || 0) * 1000);
    if (!d.getTime()) return "\u2014";
    var mon = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][d.getMonth()];
    return d.getDate() + " " + mon;
  }
  /* HOW FAR BACK THE RECORD GOES. Not a detail: the provider's history is built from matches observers collected, and
     an account that is not friends with one of their bots gets only that archive - so "272 matches" is "272 RECORDED",
     and a match nobody collected never appears at all. Printing a bare total would claim a completeness this data does
     not have, which is exactly the overclaim the whole page is written to avoid. */
  function sxOldest(){
    var rows = CAREER.hist || [], oldest = 0;
    rows.forEach(function(r){
      var t = Number(r && r.start_time) || 0;
      if (t && (!oldest || t < oldest)) oldest = t;
    });
    return oldest;
  }
  /* the provider's rows, narrowed by the same filter row as the local ones: a career card that ignored the filter above
     it would be answering a question nobody asked */
  function sxHistRows(){
    var from = sxFrom(SX_FILTER.win), out = [];
    (CAREER.hist || []).forEach(function(r){
      if (!r) return;
      if (SX_FILTER.mode === "ranked" && Number(r.match_mode) !== 4) return;
      if (SX_FILTER.mode === "standard" && Number(r.match_mode) === 4) return;
      if (SX_FILTER.hero && heroNameOf(r.hero_id) !== SX_FILTER.hero) return;
      if (from && Number(r.start_time) < from) return;
      out.push(r);
    });
    out.sort(function(a, b){ return b.start_time - a.start_time; });
    return out;
  }
  function sxRankRows(){
    return sxHistRows().filter(function(r){ return Number(r.ranked_display_badge) > 0; })
      .sort(function(a, b){ return a.start_time - b.start_time; });
  }
  /* ---------------- the plate: who this is ---------------- */
  function careerPaintPlate(){
    var host = document.getElementById("sxPlate");
    if (!host) return;
    var st = CAREER.steam, rk = CAREER.rank, reg = CAREER.region;
    if (!st && !rk && !reg){ host.innerHTML = ""; return; }
    var name = (st && st.personaname) || "";
    var av = (st && (st.avatarfull || st.avatarmedium || st.avatar)) || "";
    var cc = (st && st.countrycode) || "";
    var region = (reg && reg.region) || "";
    var badge = (rk && Number(rk.badge)) || 0;
    var m30 = (st && st.matches_played_last_30d);
    var friends = (st && st.friends) ? st.friends.length : 0;
    var pts = (rk && rk.last_match && Number(rk.last_match.player_rank_final_flat_progress)) || 0;
    var bits = [];
    /* A REGION IS NOT A COUNTRY AND A DATACENTER IS NOT A REGION. /v1/players/region answers with the server you play on
       most this month ("dpkt-frankfurt", with eight other EU datacenters behind it), so it is labelled as what it is and
       never dressed up as where somebody lives. A country comes only from Steam, and only when that profile publishes it. */
    if (region) bits.push("usually on " + region);
    bits.push(badge ? rankLabel(badge) : "unranked");
    if (friends) bits.push(friends + " Steam friends");
    // where this account sits on its region's board: Valve publishes names only, so the entry is found by the account id
    // in possible_account_ids and the number is its place, nothing more
    var lad = careerLadderRank();
    if (lad) bits.push("#" + lad.rank + " " + lbRegion() + " ladder");
    var pctBelow = careerPctBelow();
    host.innerHTML = '<div class="plate">' +
        (av ? '<span class="av"><img src="' + esc(av) + '" alt=""></span>' : "") +
        '<div class="who"><b>' + esc(name || String(YOU_ID || "")) + "</b>" +
          '<span class="sub">' + (cc ? '<span class="flag">' + esc(cc) + "</span>" : "") +
          esc(bits.join(" \u00b7 ")) + "</span></div>" +
        '<div class="rfigs">' +
          (pts ? '<div class="rfig"><b>' + thousands(pts) + "</b><span>rank points</span></div>" : "") +
          (m30 === 0 || m30 ? '<div class="rfig"><b>' + m30 + "</b><span>in 30 days</span></div>" : "") +
          (pctBelow !== null ? '<div class="rfig" title="share of the players the provider counted by badge in the last 30 ' +
            'days who sit at or below this badge \u00b7 placements excluded"><b>' + pctBelow + "%</b><span>you beat</span></div>" : "") +
        "</div>" +
        '<img class="rbadge' + (badge ? "" : " missing") + '" alt="" src="' +
          esc(API + "/players/" + CAREER.id + "/rank/image?format=png") + '">' +
      "</div>" +
      '<div class="srcnote">' + esc("profile, badge and region from api.deadlock-api.com" +
        (sxOldest() ? " \u00b7 history recorded since " + sxDate(sxOldest()) + " \u00b7 matches nobody collected are missing" : "") +
        (CAREER.err ? " \u00b7 " + CAREER.err : "")) + "</div>";
    // the provider's card says who this is better than the local head can, so the local one steps aside
    var who = document.getElementById("sxWho");
    if (who && (name || badge)) who.innerHTML = "";
  }
  /* ---------------- the rank history: a step line, because a badge changes at a match ---------------- */
  function rankGraphSVG(rows, width){
    var n = rows.length;
    if (!n) return "";
    /* The viewBox is the card's own width, measured, not a fixed 1000: with preserveAspectRatio="none" a mismatch
       stretches every label horizontally, and the dates read as if the page had been pulled sideways. */
    var w = Math.max(360, Math.round(Number(width) || 1000)), h = 104;
    var padL = 62, padR = 14, padT = 14, padB = 20;
    var t0 = Number(rows[0].start_time), t1 = Number(rows[n - 1].start_time), span = (t1 - t0) || 1;
    var bs = rows.map(function(r){ return Number(r.ranked_display_badge); });
    var lo = Math.min.apply(null, bs), hi = Math.max.apply(null, bs);
    function yOf(b){ return hi === lo ? h / 2 : padT + (1 - (b - lo) / (hi - lo)) * (h - padT - padB); }
    function xOf(t){ return padL + ((Number(t) - t0) / span) * (w - padL - padR); }
    var d = "", dots = "", i, x, y;
    /* A MINIMUM GAP BETWEEN MATCHES, or two games a few minutes apart draw a vertical line. The axis is still time - a
       month across the card - but no two points may sit closer than a few pixels, so a climb is always a visible
       diagonal and never a 90 degree step that reads as a rendering fault. */
    var gaps = Math.min(16, (w - padL - padR) / Math.max(1, n - 1));
    var xs = [], prevX = -1e9;
    for (i = 0; i < n; i++){
      var raw = xOf(rows[i].start_time);
      var px = Math.max(raw, prevX + gaps);
      xs.push(px);
      prevX = px;
    }
    var over = xs[n - 1] - (w - padR);
    if (over > 0) for (i = 0; i < n; i++) xs[i] -= over;
    d = "M" + xs[0].toFixed(1) + " " + yOf(bs[0]).toFixed(1);
    for (i = 1; i < n; i++){
      d += " L" + xs[i].toFixed(1) + " " + yOf(bs[i]).toFixed(1);
    }
    for (i = 0; i < n; i++){
      x = xs[i].toFixed(1);
      y = yOf(bs[i]).toFixed(1);
      var dl = Number(rows[i].ranked_delta) || 0;
      var col = dl > 0 ? "#5FE69E" : dl < 0 ? "#E8920C" : "rgba(255,239,215,.35)";
      dots += '<circle cx="' + x + '" cy="' + y + '" r="2.6" fill="' + col + '">' +
        "<title>" + esc(sxDate(rows[i].start_time) + " \u00b7 " + heroNameOf(rows[i].hero_id) + " \u00b7 " +
          (Number(rows[i].player_match_outcome) === 1 ? "won" : "lost") + " \u00b7 " +
          (dl > 0 ? "+" : "") + thousands(dl) + " \u00b7 " + rankLabel(bs[i])) + "</title></circle>";
    }
    var area = d + " L" + xs[n - 1].toFixed(1) + " " + (h - padB) + " L" + xs[0].toFixed(1) + " " + (h - padB) + " Z";
    var lbl = 'fill="rgba(255,239,215,.32)" font-size="9" font-family="Pulp" letter-spacing=".6"';
    return '<svg class="sxgraph" viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none" role="img" ' +
        'aria-label="rank over time">' +
        '<path d="' + area + '" fill="rgba(95,230,158,.08)"/>' +
        '<path d="' + d + '" fill="none" stroke="#5FE69E" stroke-width="1.6" stroke-linejoin="round" ' +
          'vector-effect="non-scaling-stroke"/>' +
        dots +
        '<text x="4" y="' + (yOf(hi) + 3).toFixed(1) + '" ' + lbl + ">" + esc(rankLabel(hi)) + "</text>" +
        (hi === lo ? "" : '<text x="4" y="' + (yOf(lo) + 3).toFixed(1) + '" ' + lbl + ">" +
          esc(rankLabel(lo)) + "</text>") +
        '<text x="' + (padL + 2) + '" y="' + (h - 5) + '" ' + lbl + ">" + esc(sxDate(t0)) + "</text>" +
        '<text x="' + (w - padR) + '" y="' + (h - 5) + '" text-anchor="end" ' + lbl + ">" +
          esc(sxDate(t1)) + "</text>" +
      "</svg>";
  }
  function careerPaintHistory(){
    var host = document.getElementById("sxRankHist"), host2 = document.getElementById("sxRankHist2");
    if (!host && !host2) return;
    var cap = document.getElementById("sxRankHistCap"), cap2 = document.getElementById("sxRankHistCap2");
    var rows = sxRankRows();
    if (!rows.length){
      var nothing = '<div class="dempty">' + (CAREER.hist
        ? "no ranked match in this window"
        : "ranked history comes from the provider and has not answered yet") + "</div>";
      if (host) host.innerHTML = nothing;
      if (host2) host2.innerHTML = nothing;
      if (cap) cap.textContent = "from the provider";
      if (cap2) cap2.textContent = "from the provider";
      return;
    }
    var last = rows[rows.length - 1], peak = rows[0], moved = 0, ups = 0, downs = 0;
    rows.forEach(function(r){
      var dl = Number(r.ranked_delta) || 0;
      moved += dl; if (dl > 0) ups++; if (dl < 0) downs++;
      if (Number(r.ranked_display_badge) > Number(peak.ranked_display_badge)) peak = r;
    });
    var legend = '<div class="sxlegend" title="' + esc("peak badge: the highest badge after a ranked match in this " +
        "window. Eternus divisions are Valve's daily percentile cuts and are shown without a subrank") + '">' +
      "<b>" + esc(rankLabel(last.ranked_display_badge)) + "</b> now" +
      '<span class="sp"></span>' + esc("peak badge " + rankLabel(peak.ranked_display_badge)) +
      " \u00b7 " + (moved >= 0 ? "+" : "") + thousands(moved) + " in this window" +
      " \u00b7 " + ups + " gained, " + downs + " lost" +
      " \u00b7 " + rows.length + " ranked recorded" + "</div>";
    // two sections show this line at their own width, so it is drawn per host rather than stretched from one
    [host, host2].forEach(function(h){
      if (h) h.innerHTML = legend + rankGraphSVG(rows, h.clientWidth || 1000);
    });
    if (cap) cap.textContent = rows.length + " ranked \u00b7 provider";
    if (cap2) cap2.textContent = rows.length + " ranked \u00b7 provider";
    /* the results that moved the line, newest first: a delta with the badge it landed on, which is what a rank chart is
       actually asked about */
    var list = document.getElementById("sxRankList");
    if (list){
      list.innerHTML = rows.slice().reverse().slice(0, 12).map(function(r){
        var dl = Number(r.ranked_delta) || 0;
        return '<div class="drow"><span class="tx">' + esc(sxDate(r.start_time)) + " \u00b7 " +
            esc(heroNameOf(r.hero_id)) + " \u00b7 " + (Number(r.player_match_outcome) === 1 ? "won" : "lost") +
            "</span><span class=\"ttk " + (dl > 0 ? "up" : dl < 0 ? "down" : "") + '">' +
            (dl > 0 ? "+" : "") + thousands(dl) + " \u2192 " + esc(rankLabel(r.ranked_display_badge)) + "</span></div>";
      }).join("");
      var lcap = document.getElementById("sxRankListCap");
      if (lcap) lcap.textContent = Math.min(12, rows.length) + " of " + rows.length + " ranked, newest first";
    }
  }
  /* ---------------- one honest percentile ----------------
     /v1/analytics/player-stats/metrics with `account_ids` computes its percentiles over the FILTERED set, which is that
     player's own matches — so on its own it says "you are better than yourself". Measured 2026-12-17: on account
     898512070 the account-scoped call answers player_damage avg 42 023 with percentile50 39 168 (his own median),
     while the unfiltered call answers percentile50 30 720 for the population. Two calls, one hour each, and the only
     sentence the pair supports: where one average sits against the population's median.
     `min_matches=0` IS NOT OPTIONAL on the account-scoped call: the route's default of 20 empties the answer for an
     account with fewer than 20 recorded matches, which is the trap that cost this project 780 MB once.
     A FAILURE SHOWS NOTHING. No placeholder, no "no data", no guess — the caller prints nothing and the tab is the tab
     it was. */
  var MEDIAN = { mine: null, all: null, at: 0, id: "", pending: null };
  var MEDIAN_TTL = 3600 * 1000;
  var MEDIAN_METRICS = [
    { k: "healing", label: "healing", pct: false },
    { k: "player_damage", label: "player damage", pct: false },
    { k: "net_worth", label: "net worth", pct: false },
    { k: "accuracy", label: "accuracy", pct: true }
  ];
  function medianUrl(id){
    return API + "/analytics/player-stats/metrics?" + (id ? "account_ids=" + encodeURIComponent(id) + "&" : "") +
      "min_matches=0";
  }
  function medianFmt(v, pct){
    if (pct) return Math.round(Number(v) * 100) + "%";
    return thousands(Math.round(Number(v)));
  }
  function medianPaint(){
    var host = document.getElementById("sxMedian");
    if (!host) return;
    var mine = MEDIAN.mine, all = MEDIAN.all;
    if (!mine || !all){ host.innerHTML = ""; return; }
    var rows = [];
    MEDIAN_METRICS.forEach(function(m){
      var a = mine[m.k], b = all[m.k];
      if (!a || !b) return;
      var av = Number(a.avg), med = Number(b.percentile50);
      if (!isFinite(av) || !isFinite(med)) return;
      var over = av >= med;
      // a plain span, not an award chip: these are comparisons, and `.mk` is a gold badge
      rows.push('<span title="' + esc(m.label + ": this account's average per match is " +
        medianFmt(av, m.pct) + ", and the median of every recorded match at the provider is " + medianFmt(med, m.pct) +
        " (" + (over ? "above" : "below") + " it). /v1/analytics/player-stats/metrics, min_matches=0, one hour cached") +
        '">' + (over ? "above" : "below") + " the median in " + esc(m.label) + " \u00b7 " +
        '<b>' + esc(medianFmt(av, m.pct)) + "</b> vs " + esc(medianFmt(med, m.pct)) + "</span>");
    });
    host.innerHTML = rows.length ? '<div class="sxlegend">' + rows.join(" \u00b7 ") + "</div>" : "";
  }
  /* ONE ASK PER HOUR FOR EACH, and the population half is the same answer for every account, so it is cached under one
     key. Both are read through careerJSON, which is where the provider key and the failure counting already live. */
  function ensureMedians(id){
    id = String(id || "");
    var keyAll = CACHE_PREFIX + "median:all", keyMine = CACHE_PREFIX + "median:" + (id || "-");
    var all = cacheGet(keyAll, MEDIAN_TTL), mine = id ? cacheGet(keyMine, MEDIAN_TTL) : null;
    if (all && mine){ MEDIAN.all = all; MEDIAN.mine = mine; medianPaint(); return; }
    if (!id || MEDIAN.pending === id) return;
    MEDIAN.pending = id;
    // careerJSON answers the parsed document, so this is two documents and not two responses
    return Promise.all([
      all || careerJSON(medianUrl("")),
      careerJSON(medianUrl(id))
    ]).then(function(pair){
      if (MEDIAN.pending !== id) return;
      MEDIAN.pending = null;
      if (pair[0] && typeof pair[0] === "object"){ MEDIAN.all = pair[0]; cachePut(keyAll, pair[0]); }
      if (pair[1] && typeof pair[1] === "object"){ MEDIAN.mine = pair[1]; cachePut(keyMine, pair[1]); }
      medianPaint();
    }, function(){
      MEDIAN.pending = null;      // a refusal shows nothing: no line is better than a guessed one
    });
  }

  /* ---------------- the ladder: the climb, from the rows this tab already holds ----------------
     NOT ONE REQUEST. `/players/{id}/match-history` is fetched for the match list anyway and every row carries
     `ranked_display_badge` and `ranked_delta`; `/players/{id}/rank` is fetched for the badge in the plate and its
     `last_match` carries the flat-progress step. So the climb, the tally per tier and the last step are arithmetic on
     two documents the tab has already read — nothing here asks the provider for a summary of what it can count.

     WHAT IS NOT DRAWN, BECAUSE IT IS NOT PUBLISHED: a "15 350 of 20 000 into Acolyte III" bar needs the points a tier
     ends at, and the route does not publish that ceiling — `player_rank_desired_progress_change` is the step the LAST
     match was aiming for, not the width of the tier. Measured on this account 2026-12-17: badge 33, initial 15 000,
     final 15 350, desired change 350. So the step is shown as a step ("15 000 -> 15 350, +350 of the 350 it asked")
     and no bar is invented. Eternus (tier 11) has no subrank for the same reason: its cuts are recomputed daily. */
  function ladderTiers(){
    var rows = sxRankRows(), out = [], by = {};
    rows.forEach(function(r){
      var b = Number(r.ranked_display_badge) || 0;
      if (!b) return;
      var tier = Math.floor(b / 10), k = String(tier);
      var e = by[k];
      if (!e){
        e = by[k] = { tier: tier, n: 0, won: 0, moved: 0, lo: b, hi: b };
        out.push(e);
      }
      var dl = Number(r.ranked_delta) || 0;
      e.n++; e.moved += dl;
      if (Number(r.player_match_outcome) === 1) e.won++;
      if (b < e.lo) e.lo = b;
      if (b > e.hi) e.hi = b;
    });
    out.sort(function(a, b){ return b.tier - a.tier; });
    return out;
  }
  function careerPaintLadder(){
    var host = document.getElementById("sxLadder");
    if (!host) return;
    var cap = document.getElementById("sxLadderCap");
    var rows = sxRankRows();
    if (!rows.length){
      host.innerHTML = '<div class="dempty">' + (CAREER.hist
        ? "no ranked match in this window \u00b7 the climb is counted from this account\u2019s own matches"
        : "ranked history comes from the provider and has not answered yet") + "</div>";
      if (cap) cap.textContent = CAREER.hist ? "nothing in this window" : "from the provider";
      return;
    }
    var first = rows[0], last = rows[rows.length - 1];
    var moved = 0;
    rows.forEach(function(r){ moved += Number(r.ranked_delta) || 0; });
    var now = rankLabel(last.ranked_display_badge);
    var out = '<div class="sxlegend" title="' + esc("counted from this account's own ranked matches in this window: " +
      rows.length + " of them, and the points the provider says each one moved") + '"><b>' + esc(now) + "</b> now" +
      '<span class="sp"></span>' + thousands(moved >= 0 ? moved : moved) + (moved >= 0 ? " points gained" : " points lost") +
      " \u00b7 " + rows.length + " ranked" +
      (first !== last && first.ranked_display_badge !== last.ranked_display_badge
        ? " \u00b7 from " + esc(rankLabel(first.ranked_display_badge)) : "") +
      "</div>";
    /* THE LAST STEP, from the rank document the plate already read: what the newest ranked match did inside the tier. */
    var lm = CAREER.rank && CAREER.rank.last_match;
    if (lm){
      var i0 = Number(lm.player_rank_initial_flat_progress), i1 = Number(lm.player_rank_final_flat_progress);
      var want = Number(lm.player_rank_desired_progress_change);
      if (isFinite(i0) && isFinite(i1)){
        var got = i1 - i0;
        out += '<div class="drow" title="' + esc("from the provider's own last_match block: the flat progress this " +
          "account held when its newest ranked match started, and what it held after it. The change the match was " +
          "aiming for was " + (isFinite(want) ? want : "not published") + " points") + '">' +
          '<span class="tx">last ranked step</span><span class="ttk ' + (got > 0 ? "up" : got < 0 ? "down" : "") + '">' +
          thousands(i0) + " \u2192 " + thousands(i1) + " (" + (got > 0 ? "+" : "") + thousands(got) +
          (isFinite(want) && want ? " of " + thousands(want) + " asked" : "") + ")</span></div>";
      }
    }
    /* THE TALLY, TIER BY TIER: what a climb is actually made of. */
    var tiers = ladderTiers();
    tiers.slice(0, 6).forEach(function(e){
      var range = e.lo === e.hi ? rankLabel(e.lo) : rankRange(e.lo, e.hi);
      out += '<div class="drow" title="' + esc(e.n + " ranked matches at " + range + ", " + e.won + " won, " +
        (e.moved >= 0 ? "+" : "") + e.moved + " rank points across them") + '">' +
        '<span class="tx">' + esc(RANK_NAME[String(e.tier)] || "rank " + e.tier) + "</span>" +
        '<span class="ttk">' + e.n + " \u00b7 " + e.won + " won \u00b7 " +
        (e.moved >= 0 ? "+" : "") + thousands(e.moved) + "</span></div>";
    });
    host.innerHTML = out;
    if (cap) cap.textContent = rows.length + " ranked \u00b7 counted here";
  }

  /* ---------------- the match list: the provider's history, one row a match, a way to its map ---------------- */
  function careerPaintMatches(){
    var host = document.getElementById("sxMatches");
    if (!host) return;
    var cap = document.getElementById("sxMatchCap");
    var rows = sxHistRows();
    if (!rows.length){
      host.innerHTML = '<div class="dempty">' + (CAREER.hist
        ? "no match in this window"
        : "the provider has not answered yet \u00b7 the list appears when it does") + "</div>";
      if (cap) cap.textContent = CAREER.hist ? "provider \u00b7 nothing in this window" : "from the provider";
      return;
    }
    var shown = rows.slice(0, SX_PAGE);
    host.innerHTML = shown.map(matchRow).join("") + (rows.length > shown.length
      ? '<div class="sxmore"><button class="mini" data-all="matches">all ' + rows.length +
        " matches</button></div>"
      : "");
    if (cap) cap.textContent = shown.length + " of " + rows.length + " recorded \u00b7 provider";
    var allBtn = host.querySelector("button[data-all]");
    if (allBtn) allBtn.addEventListener("click", function(){ sxWinOpen("all matches \u00b7 " + rows.length, matchRowsAll()); });
  }
  /* one row per match, used by the section and by the window that holds all of them. THE ROW IS THE BUTTON: a 26px
     "map" chip at the end of a row that already means "this match" was something to aim at instead of something to
     click. A button element, so it is focusable and Enter works, with the page's own font and no chrome. */
  function matchRow(r){
    var outcome = Number(r.player_match_outcome);
    var win = outcome === 1, loss = outcome === 2;
    var dl = Number(r.ranked_delta) || 0;
    var ranked = Number(r.ranked_display_badge) > 0;
    var icon = heroIconOf(r.hero_id);
    return '<button class="sxm ' + (win ? "w" : loss ? "l" : "") + '" data-open="' + r.match_id + '" ' +
        'title="' + esc("open this match on the map \u00b7 " + sxDate(r.start_time) + " \u00b7 " +
          heroNameOf(r.hero_id) + " \u00b7 " + (win ? "won" : loss ? "lost" : "not scored")) + '">' +
        '<span class="d">' + esc(sxDate(r.start_time)) + "</span>" +
        '<span class="hi">' + (icon ? '<img src="' + esc(icon) + '" alt="">' : "") + "</span>" +
        '<span class="h">' + esc(heroNameOf(r.hero_id)) + "</span>" +
        '<span class="res">' + (win ? "won" : loss ? "lost" : "not scored") + "</span>" +
        '<span class="md">' + (ranked ? "ranked" : "std") + "</span>" +
        '<span class="k">' + (r.player_kills || 0) + " / " + (r.player_deaths || 0) + " / " + (r.player_assists || 0) + "</span>" +
        '<span class="lv" title="hero level">' + (r.hero_level || 0) + "</span>" +
        '<span class="lv" title="last hits">' + (r.last_hits || 0) + "</span>" +
        '<span class="s">' + thousands(r.net_worth) + "</span>" +
        '<span class="t">' + Math.round((Number(r.match_duration_s) || 0) / 60) + " m</span>" +
        '<span class="dl ' + (dl > 0 ? "up" : dl < 0 ? "down" : "") + '">' +
          (ranked ? (dl > 0 ? "+" : "") + thousands(dl) : "") + "</span>" +
      "</button>";
  }
  function matchRowsAll(){
    var rows = sxHistRows();
    return '<div class="sxlegend">' + esc(rows.length + " matches in this window \u00b7 newest first \u00b7 map opens " +
      "any of them here") + "</div>" + rows.map(matchRow).join("");
  }
  /* Opening a past match goes through the loader the page already has: same provenance checks, same waiting card, same
     everything. The one thing that can surprise is the map era - a match played before 2026-09-29 draws on streets this
     page's art does not have - so the tab says so on the way in rather than drawing the wrong city. */
  function openFromCareer(id){
    id = String(id || "").trim();
    if (!id) return;
    setView("map", true);
    if (typeof openMatch === "function") openMatch(id, false);
  }

  /* ---------------- the match a tile named, when nothing named the id ----------------
     MEASURED IN GAME, 2026-12-16: pressing a past match on the Career tab or in the match-history list sometimes opens
     this panel with no id at all. `CitadelShowMatchDetails` names the match most of the time and not always, the rows
     carry no navigate id any more (the pak's own scan: "16 row(s), 0 with a navigate id"), and the companion that used
     to resolve it is gone. So the pak sends what the tile PRINTS instead of an id:

        replay.html?v=<n>&you=<account id>&t=<hero>|<duration>|<souls>|<date>|<result>
        ...&t=Mina|30:47|29k|12/15/2026 9:57 PM|win

     One parameter, pipe-separated, URL-encoded, and any field possibly empty — these five are exactly what the pak's own
     tile classifier produces (its DUR, WHEN, SOULS and RESULT grammars, and the first label that is none of them). This
     block turns that text into an id inside the page, with no server: the account's own match history already carries
     every row's duration, final souls, hero, start time and outcome, so the tile is a query against a list the page
     already knows how to fetch.

     FOUR RULES, in order:
       · NO DURATION OR NO SOULS IS NOT A QUESTION. Those two are what makes a row identifiable. With either missing,
         nothing is fetched and nothing is said: the page behaves exactly as it did before this block existed — which
         matters, because `t=` is also the clock this page reads (`#t=900`, `#t=15:00`).
       · THE HISTORY IS READ ONCE PER TTL, under the Career tab's own cache key, so a second click spends nothing and a
         Career visit finds its list already warm.
       · A ROW MUST FIT, NOT MERELY BE CLOSEST. Duration to the second, souls within the tile's own rounding — and then
         hero, date and outcome decide between the rows that already fit. None of the three can rescue a row that does
         not fit.
       · NO ID IS DRAWN FROM A WEAK SCORE. A candidate that needed every point of tolerance to fit, with nothing else
         agreeing, is a guess, and this page does not open a match on a guess. */
  var TILE = { raw: "", why: "", tried: false, id: "", score: 0, fits: 0, rows: 0, pending: null, pendingFor: "" };
  // the score a best candidate must reach to be used: duration exact (3) + souls inside half the tile's precision (2)
  // clears it; a second of duration slack plus the far edge of the souls tolerance (1 + 1) does not, and needs a hero,
  // a date or an outcome to agree before it is worth an id
  var TILE_MIN = 4;
  // the tile prints thousands ("29k"), so the value it shows can be off by the rounding; 1.5% of it, or half the
  // resolution the text printed, whichever is larger, is what "the same souls figure" means here
  var TILE_TOL = 0.015;

  /* "30:47" -> 1847. The tile's grammar is minutes and seconds and nothing else, and 0 means "not a duration", which is
     the answer for an empty field, for "0:00" (the brawl round average, which the pak refuses too) and for anything that
     is not a clock at all. */
  function tileDuration(raw){
    var m = /^(\d{1,3}):([0-5]\d)$/.exec(String(raw === undefined || raw === null ? "" : raw).trim());
    if (!m) return 0;
    var secs = Number(m[1]) * 60 + Number(m[2]);
    return secs > 0 ? secs : 0;
  }
  /* "29k" -> 29 000 souls, "1.5k" -> 1 500, and a bare "29" -> 29 000 as well: the tile prints thousands and the pak's
     own soulsNumber() sends them with the k stripped, so both shapes are the same number and reading the bare one as
     souls would be off by a factor of a thousand. `step` is half of what the text could have rounded away — 500 for
     "29k", 50 for "1.5k" — and it is the floor under the souls tolerance, because at small figures the tile's own
     rounding is wider than 1.5%. */
  function tileSouls(raw){
    var m = /^(\d{1,4})(?:[.,](\d{1,2}))?k?$/i.exec(String(raw === undefined || raw === null ? "" : raw).trim());
    if (!m) return null;
    var frac = m[2] ? Number("0." + m[2]) : 0;
    var souls = Math.round((Number(m[1]) + frac) * 1000);
    if (!(souls > 0)) return null;
    var step = m[2] ? Math.round(Math.pow(10, 3 - m[2].length) / 2) : 500;
    return { souls: souls, step: step || 1 };
  }
  /* "12/15/2026 9:57 PM" in the machine's own clock: the tile prints local time and it is printed on this machine, so the
     page reads it the same way rather than as UTC. Returns epoch ms or 0. A date is corroboration, never a requirement —
     the tile's formatter and the provider's start_time can disagree by a day across a time-zone edge, and that is worth
     a deduction, not a rejection. */
  function tileWhen(raw){
    var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?:\s*([AP])M)?$/i.exec(String(raw === undefined || raw === null ? "" : raw).trim());
    if (!m) return 0;
    var h = Number(m[4]), ap = (m[6] || "").toUpperCase();
    if (ap === "P" && h < 12) h += 12;
    if (ap === "A" && h === 12) h = 0;
    if (h > 23) return 0;
    var d = new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]), h, Number(m[5]), 0, 0);
    var ms = d.getTime();
    return isFinite(ms) ? ms : 0;
  }
  /* The pipe form, split defensively: five fields in the pak's own order, and nothing positional is trusted — a text
     with fewer parts fills what it can and leaves the rest empty. A "+" is read as the space it means in every other
     client's encoding (the pak writes %20, and a link that has been through a form does not); `raw` keeps the text as it
     arrived, because that is what the failure sentence has to quote back. */
  function tileFields(raw){
    var text = String(raw === undefined || raw === null ? "" : raw);
    var parts = text.replace(/\+/g, " ").split("|");
    var souls = tileSouls(parts[2]);
    return { raw: text, hero: String(parts[0] || "").trim(), dur: tileDuration(parts[1]),
             souls: souls ? souls.souls : 0, step: souls ? souls.step : 0, when: tileWhen(parts[3]),
             result: String(parts[4] || "").trim().toLowerCase() };
  }
  function tileUsable(f){ return !!(f && f.dur > 0 && f.souls > 0); }
  /* THE SCORE, and what each point is for. Duration and souls are the pair that identifies the row, so they are scored
     first and a row that fails either is not a candidate at all — `null`, which is not the same number as a low score,
     because a row can fit the tile's numbers and still agree about nothing else. Hero, date and outcome then separate
     the rows that already fit; a different hero is a genuine "not this match" and costs points, a different date only
     one. */
  function tileScore(f, row, heroName){
    function norm(s){ return String(s === undefined || s === null ? "" : s).toLowerCase().replace(/[^a-z0-9]+/g, ""); }
    var dur = Math.round(Number(row && row.match_duration_s) || 0);
    var souls = Number(row && row.net_worth) || 0;
    if (!dur || !(souls > 0)) return null;
    var off = Math.abs(dur - f.dur);
    if (off > 1) return null;                                   // a second of rounding, not a minute
    var tol = Math.max(f.souls * TILE_TOL, f.step || 0);
    var gap = Math.abs(souls - f.souls);
    if (gap > tol) return null;
    var score = (off === 0 ? 3 : 1) +
      (gap === 0 ? 3 : gap <= Math.max(f.souls * 0.005, (f.step || 0) / 2) ? 2 : 1);
    var hero = norm(f.hero), mine = norm(heroName ? heroName(row.hero_id) : "");
    if (hero && mine){
      if (hero === mine) score += 2;
      else if (mine.indexOf(hero) === 0 || hero.indexOf(mine) === 0) score += 1;   // "Mina" and "Mina Harper"
      else score -= 2;                                                             // a different hero is a different match
    }
    var start = Number(row && row.start_time) || 0;
    if (start > 1e12) start = Math.round(start / 1000);          // milliseconds from some payloads, seconds from others
    if (f.when && start){
      var a = new Date(f.when), b = new Date(start * 1000);
      if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()) score += 2;
      else score -= 1;
    }
    if (f.result === "win" && Number(row.player_match_outcome) === 1) score += 1;
    else if (f.result === "loss" && Number(row.player_match_outcome) === 2) score += 1;
    else if ((f.result === "win" || f.result === "loss") &&
             (Number(row.player_match_outcome) === 1 || Number(row.player_match_outcome) === 2)) score -= 1;
    return score;
  }
  /* WHICH ROW, from the rows that fit. Best score wins; two rows scoring the same means the more recent one, because
     the press that got here was almost certainly the newest of them. A best score under TILE_MIN is not an answer, and
     `fits` is reported so the note can say whether nothing fitted or nothing fitted well. */
  function tilePick(rows, f, heroName){
    var list = rows || [], best = null, bestScore = -1e9, bestStart = 0, fits = 0, i, row, score, start;
    for (i = 0; i < list.length; i++){
      row = list[i];
      if (!row || row.match_id === undefined || row.match_id === null || matchId(row.match_id) === "") continue;
      score = tileScore(f, row, heroName);
      if (score === null || score === undefined) continue;
      fits++;
      start = Number(row.start_time) || 0;
      if (start > 1e12) start = Math.round(start / 1000);
      if (score > bestScore || (score === bestScore && start > bestStart)){
        best = row; bestScore = score; bestStart = start;
      }
    }
    if (!best || bestScore < TILE_MIN) return { ok: false, id: "", score: best ? bestScore : 0, fits: fits };
    return { ok: true, id: String(best.match_id), score: bestScore, fits: fits, row: best, start: bestStart };
  }
  /* The picker card's own note line: empty and therefore invisible on every page that does not need it (`.pickQuiet`
     hides itself when it is empty), so a failure here changes nothing except the one sentence. */
  function tileNote(text){
    var el = document.getElementById("pickTile");
    if (!el) return;
    var t = String(text || "");
    el.textContent = t;
    el.title = t;
  }
  /* ONE REQUEST, AND ONLY ONE. The key and the TTL are the Career tab's own (ps2d:career:<account>:hist, six hours), so
     a second click of the same session reads this browser's copy and a Career visit finds the list already warm. The
     provider's history route is rate-limited per address, which is why it is asked for after the tile text has been read
     AND judged usable, and never on a hover or a hunch. One in-flight read is shared, not two. */
  function tileHistory(account){
    var key = CACHE_PREFIX + "career:" + account + ":hist";
    var kept = cacheGet(key, TTL_HISTORY);
    if (kept && kept.rows) return Promise.resolve(kept.rows);
    if (TILE.pending && TILE.pendingFor === account) return TILE.pending;
    TILE.pendingFor = account;
    TILE.pending = careerJSON(API + "/players/" + account + "/match-history").then(function(rows){
      var list = Array.isArray(rows) ? rows : [];
      try {
        // the Career tab's own size guard: a heavy account's history is megabytes and is simply refetched when it is
        if (JSON.stringify(list).length < 1200000) cachePut(key, { at: Date.now(), rows: list });
      } catch (e) { /* a full store is not a fault: the request worked, the cache did not */ }
      if (CAREER.id === String(account)){ CAREER.hist = list; CAREER.histAt = Date.now(); }
      TILE.pending = null;
      return list;
    }, function(e){ TILE.pending = null; throw e; });
    return TILE.pending;
  }
  /* THE ANSWER, OR A SENTENCE. Resolves with the id it found, or "" — and when the text was usable but nothing fitted,
     the card says which text it was and what was read. Unusable text says nothing and asks nothing. */
  function tileResolve(raw, account){
    var text = String(raw === undefined || raw === null ? "" : raw);
    var f = tileFields(text);
    TILE.raw = text; TILE.tried = true; TILE.why = ""; TILE.id = ""; TILE.fits = 0; TILE.rows = 0; TILE.score = 0;
    if (!tileUsable(f)) return Promise.resolve("");     // no duration or no souls: not a question, and not a request
    var who = String(account || YOU_ID || "").replace(/[^0-9]/g, "");
    if (!who){
      TILE.why = "no account";
      tileNote("The tile named \u201c" + text + "\u201d and this page does not know whose account to ask: no account id " +
        "came with it and none is stored here, so nothing was looked up.");
      return Promise.resolve("");
    }
    tileNote("");
    /* THE HERO NAME IS THE ONE FIELD THE HISTORY DOES NOT CARRY: a row has hero_id and the tile prints a name, so the
       page's own hero table has to be in hand before the rows are scored. It is the copy beside the page
       (assets/heroes.json) — same origin, no provider request — and it is cached for a day like every other read of it. */
    return getJSON(API + "/assets/heroes", TTL_ASSET).catch(function(){ return []; }).then(function(list){
      (list || []).forEach(function(h){ if (h && h.id && !HERO_NAME[h.id]) HERO_NAME[h.id] = h.name; });
      return tileHistory(who);
    }).then(function(rows){
      TILE.rows = rows.length;
      var got = tilePick(rows, f, function(id){ return HERO_NAME[id] || HERO_NAME[String(id)] || ""; });
      TILE.fits = got.fits || 0;
      TILE.score = got.score || 0;
      if (got.ok) return (TILE.id = got.id);
      TILE.why = got.fits ? "weak" : "none";
      tileNote(got.fits
        ? "The tile named \u201c" + text + "\u201d and " + got.fits + " row" + (got.fits === 1 ? "" : "s") +
          " in this account's history " + (got.fits === 1 ? "comes" : "come") +
          " close on duration or souls but agree about nothing else, so nothing is drawn on a guess."
        : "The tile named \u201c" + text + "\u201d and no match in this account's history fits it (" + rows.length +
          " row" + (rows.length === 1 ? "" : "s") + " read, matched on duration to the second and on souls to " +
          Math.round(TILE_TOL * 100) + "% first, then on hero and date).");
      return "";
    }, function(e){
      TILE.why = (e && e.status) ? "provider asked us to wait" : "provider unreachable";
      tileNote("The tile named \u201c" + text + "\u201d and this account's match history could not be read (" +
        TILE.why + "), so nothing is drawn on a guess.");
      return "";
    });
  }
  /* ---------------- heroes: the provider's per-hero totals, every match, not just the opened ones ---------------- */
  function careerPaintHeroes(){
    var host = document.getElementById("sxHeroes");
    if (!host) return;
    var list = (CAREER.heroes || []).slice().sort(function(a, b){
      return (Number(b.matches_played) || 0) - (Number(a.matches_played) || 0);
    });
    if (!list.length){ host.innerHTML = '<div class="dempty">the provider has not answered yet</div>'; return; }
    var max = Number(list[0].matches_played) || 1;
    var allGames = 0, allWins = 0;
    list.forEach(function(hd){ allGames += Number(hd.matches_played) || 0; allWins += Number(hd.wins) || 0; });
    host.innerHTML = '<div class="sxlegend">' + esc(list.length + " heroes \u00b7 " + allGames + " games \u00b7 " +
        (allGames ? Math.round((allWins / allGames) * 100) : 0) + "% won \u00b7 every match the provider holds, whatever " +
        "the filter row says") + "</div>" +
      list.slice(0, SX_HEROES).map(function(hd){ return heroRow(hd, max); }).join("") +
      '<div class="dempty" style="margin-top:6px">games, win rate, k / d / a, souls per minute \u00b7 every ' +
      'match the provider holds for this account</div>' +
      (list.length > SX_HEROES
        ? '<div class="sxmore"><button class="mini" data-all="heroes">all ' + list.length + " heroes</button></div>"
        : "");
    var cap = document.getElementById("sxHeroCap");
    if (cap) cap.textContent = Math.min(list.length, SX_HEROES) + " of " + list.length + " heroes \u00b7 provider";
    var allBtn = host.querySelector("button[data-all]");
    if (allBtn) allBtn.addEventListener("click", function(){ sxWinOpen("all " + list.length + " heroes", heroRowsAll()); });
  }
  function heroRow(hd, max){
    var games = Number(hd.matches_played) || 0, wins = Number(hd.wins) || 0;
    var wr = games ? Math.round((wins / games) * 100) : 0;
    var icon = heroIconOf(hd.hero_id);
    var spm = Number(hd.networth_per_min) || 0;
    return '<div class="sxrow"><span class="h">' +
        (icon ? '<img src="' + esc(icon) + '" alt="">' : "") + esc(heroNameOf(hd.hero_id)) + "</span>" +
      '<span class="b"><i style="width:' + Math.round((games / (max || 1)) * 100) + '%"></i></span>' +
      '<span class="n">' + games + "</span>" +
      '<span class="r" title="' + esc(wins + " of " + games + " won") + '">' + wr + "%</span>" +
      '<span class="k" title="kills / deaths / assists">' + (hd.kills || 0) + "/" + (hd.deaths || 0) + "/" +
        (hd.assists || 0) + "</span>" +
      '<span class="k" title="souls per minute">' + thousands(spm) + "</span>" +
      '<span class="mvp" title="first-place MVP finishes across these games">' +
        (Number((hd.mvp_rank_counts || [])[0]) ? "mvp " + Number(hd.mvp_rank_counts[0]) : "") + "</span></div>";
  }
  function heroRowsAll(){
    var list = (CAREER.heroes || []).slice().sort(function(a, b){
      return (Number(b.matches_played) || 0) - (Number(a.matches_played) || 0);
    });
    var max = Number(list[0] && list[0].matches_played) || 1;
    return '<div class="sxlegend">' + esc(list.length + " heroes \u00b7 games, win rate, k / d / a, souls per minute") +
      "</div>" + list.map(function(hd){ return heroRow(hd, max); }).join("");
  }
  /* ---------------- teammates: who they played with, and whether that person is a friend ---------------- */
  function careerPaintMates(){
    var host = document.getElementById("sxMates"), host2 = document.getElementById("sxMates2");
    if (!host && !host2) return;
    var list = (CAREER.mates || []).slice().sort(function(a, b){
      return (Number(b.matches_played) || 0) - (Number(a.matches_played) || 0);
    });
    if (!list.length) return;                 // the local card already has an answer; leave it alone
    var friends = {};
    ((CAREER.steam && CAREER.steam.friends) || []).forEach(function(f){
      if (f && f.account_id) friends[String(f.account_id)] = f.friend_since || "";
    });
    ensureAvatars(list.slice(0, 24).map(function(m){ return m.mate_id; }));
    var max = Number(list[0].matches_played) || 1;
    function rows(howmany){
      return list.slice(0, howmany).map(function(m){
        var games = Number(m.matches_played) || 0, wins = Number(m.wins) || 0;
        var wr = games ? Math.round((wins / games) * 100) : 0;
        var id = String(m.mate_id);
        var av = AV[id] || {};
        var nm = av.name || id;
        return '<div class="sxrow"><span class="h">' +
            (av.avatar ? '<span class="mateav"><img src="' + esc(av.avatar) + '" alt=""></span>' : "") +
            esc(nm) + (friends[id] ? ' <span class="friend">friend</span>' : "") + "</span>" +
          '<span class="b"><i style="width:' + Math.round((games / max) * 100) + '%"></i></span>' +
          '<span class="n" title="matches played together">' + games + "</span>" +
          '<span class="r" title="' + esc(wins + " of " + games + " won together") + '">' + wr + "%</span>" +
          '<span class="k"></span></div>';
      }).join("");
    }
    var note = '<div class="dempty" style="margin-top:6px">games together and how many you won \u00b7 a name and a ' +
      'picture from Steam, the tick from your own friend list</div>';
    if (host) host.innerHTML = rows(SX_MATES) + note;
    if (host2) host2.innerHTML = rows(list.length) + note;
    var cap = document.getElementById("sxMateCap");
    if (cap) cap.textContent = Math.min(SX_MATES, list.length) + " of " + list.length + " \u00b7 provider";
    var cap2 = document.getElementById("sxMateCap2");
    if (cap2) cap2.textContent = list.length + " players \u00b7 provider";
  }
  /* ---------------- the numbers behind the list, so the column beside it is not empty ----------------
     Streaks are counted oldest-first because a streak has a direction, everything else is a plain sum over the rows the
     filter row selected. Nothing here is extrapolated: a window with one match says one match. */
  function careerPaintMath(){
    var host = document.getElementById("sxMath");
    if (!host) return;
    var cap = document.getElementById("sxMathCap");
    var rows = sxHistRows();
    if (!rows.length){
      host.innerHTML = '<div class="dempty">no match in this window</div>';
      if (cap) cap.textContent = "this window";
      return;
    }
    var wins = 0, k = 0, d = 0, a = 0, secs = 0, souls = 0, best = null, ranked = 0, moved = 0;
    var bestW = 0, bestL = 0, run = 0, runWin = null;
    rows.slice().reverse().forEach(function(r){
      var oc = Number(r.player_match_outcome);
      if (oc !== 1 && oc !== 2) return;
      var win = oc === 1;
      run = (runWin === win) ? run + 1 : 1;
      runWin = win;
      if (win && run > bestW) bestW = run;
      if (!win && run > bestL) bestL = run;
    });
    rows.forEach(function(r){
      if (Number(r.player_match_outcome) === 1) wins++;
      k += Number(r.player_kills) || 0; d += Number(r.player_deaths) || 0; a += Number(r.player_assists) || 0;
      secs += Number(r.match_duration_s) || 0; souls += Number(r.net_worth) || 0;
      if (!best || Number(r.net_worth) > Number(best.net_worth)) best = r;
      if (Number(r.ranked_display_badge) > 0){ ranked++; moved += Number(r.ranked_delta) || 0; }
    });
    var n = rows.length;
    var tile = function(label, value, note){
      return '<div class="tile"><span>' + esc(label) + "</span><b>" + esc(String(value)) + "</b><i>" +
        esc(note || "") + "</i></div>";
    };
    host.innerHTML = '<div class="tiles">' +
        tile("matches", n, ranked ? ranked + " ranked" : "all standard") +
        tile("won", wins + " / " + n, n ? Math.round((wins / n) * 100) + "% of them" : "") +
        tile("k / d / a", Math.round(k / n) + " / " + Math.round(d / n) + " / " + Math.round(a / n), "per match") +
        tile("souls", secs ? thousands(Math.round(souls / (secs / 60))) : "\u2014", "per minute") +
      "</div>" +
      '<div style="margin-top:8px">' +
        '<div class="drow"><span class="tx">longest win streak</span><span class="ttk up">' + bestW + "</span></div>" +
        '<div class="drow"><span class="tx">longest loss streak</span><span class="ttk down">' + bestL + "</span></div>" +
        '<div class="drow"><span class="tx">average length</span><span class="ttk">' +
          Math.round(secs / n / 60) + " min</span></div>" +
        (ranked ? '<div class="drow"><span class="tx">rank points moved</span><span class="ttk ' +
          (moved >= 0 ? "up" : "down") + '">' + (moved >= 0 ? "+" : "") + thousands(moved) + "</span></div>" : "") +
        (best ? '<div class="drow"><span class="tx">best game</span><span class="ttk">' + thousands(best.net_worth) +
          " souls \u00b7 " + esc(heroNameOf(best.hero_id)) + "</span></div>" : "") +
      "</div>";
    if (cap) cap.textContent = n + " matches in this window";
  }
  /* the pool: what the provider's per-hero table says about which heroes are actually carrying */
  /* the days it happened on: newest first, wins as a share of the day, rank points beside it when the day was ranked */
  function careerPaintDay(){
    var host = document.getElementById("sxDay");
    if (!host) return;
    var rows = sxHistRows(), byDay = {}, order = [];
    rows.forEach(function(r){
      var key = String(Number(r.start_time) ? sxDate(r.start_time) : "\u2014");
      if (!byDay[key]){
        byDay[key] = { key: key, w: 0, l: 0, n: 0, moved: 0, t: Number(r.start_time) || 0 };
        order.push(key);
      }
      var g = byDay[key];
      g.n++;
      if (Number(r.player_match_outcome) === 1) g.w++;
      else if (Number(r.player_match_outcome) === 2) g.l++;
      g.moved += Number(r.ranked_delta) || 0;
    });
    order.sort(function(a, b){ return byDay[b].t - byDay[a].t; });
    if (!order.length){
      host.innerHTML = '<div class="dempty">no match in this window</div>';
      var c0 = document.getElementById("sxDayCap"); if (c0) c0.textContent = "this window";
      return;
    }
    host.innerHTML = order.slice(0, 10).map(function(k){
      var g = byDay[k], max = Math.max(1, g.w + g.l);
      return '<div class="sxrow"><span class="h">' + esc(g.key) + "</span>" +
        '<span class="b"><i style="width:' + Math.round((g.w / max) * 100) + '%"></i></span>' +
        '<span class="n" title="matches that day">' + g.n + "</span>" +
        '<span class="r">' + g.w + "w" + (g.l ? " " + g.l + "l" : "") + "</span>" +
        (g.moved ? '<span class="k ' + (g.moved > 0 ? "up" : "down") + '">' + (g.moved > 0 ? "+" : "") +
          thousands(g.moved) + "</span>" : '<span class="k"></span>') + "</div>";
    }).join("") + '<div class="dempty" style="margin-top:6px">the bar is the share of that day you won, the number is ' +
      'matches, the last column is rank points moved</div>';
    var cap = document.getElementById("sxDayCap");
    if (cap) cap.textContent = order.length + " days \u00b7 this window";
  }
  /* ================= FOCUS: WHERE THIS PLAYER ACTUALLY STANDS =================
     Three requests per hero: my own distribution, the distribution of everyone in my badge tier, and the top one per cent
     (badges 105 and up). The provider returns avg, std and percentiles 1..99 per metric over single matches, so "my
     average against their median" is the comparison and "the percentile my average lands in" is the sentence. Nothing is
     extrapolated: a metric the provider does not report is left out, never drawn as a zero. */
  var FOCUS_METRICS = [
    ["net_worth_per_min", "souls / min", 1, "int"],
    ["player_damage_per_min", "hero dmg / min", 1, "int"],
    ["last_hits", "last hits", 1, "dec"],
    ["denies", "denies", 1, "dec"],
    ["deaths", "deaths", -1, "dec"],
    ["kda", "kda", 1, "dec2"],
    ["accuracy", "accuracy", 1, "pct"],
    ["crit_shot_rate", "crit rate", 1, "pct"]
  ];
  var FOCUS = { hero: 0, key: "", mine: null, bracket: null, top: null, items: null, abilities: null,
                loading: false, err: "", asked: "" };
  function focusBadge(){
    var b = (CAREER.rank && Number(CAREER.rank.badge)) || 0;
    return b > 0 ? b : 0;
  }
  /* the bracket is the same tier: badge 33 means 31..36, which is "the people I am actually queued with" */
  function focusBracket(){
    var b = focusBadge();
    if (!b) return [0, 0];
    var tier = Math.floor(b / 10);
    if (tier >= 11) return [110, 116];
    return [tier * 10 + 1, tier * 10 + 6];
  }
  function focusFrom(){
    var from = sxFrom(SX_FILTER.win);
    return from || (Math.round(Date.now() / 1000) - 90 * 86400);
  }
  function focusUrl(extra){
    // the filter row governs this too: a comparison that quietly ignored the mode above it would answer a question
    // nobody asked, and "standard" and "ranked" are different games
    var mode = SX_FILTER.mode === "ranked" ? "&match_mode=ranked"
      : SX_FILTER.mode === "standard" ? "&match_mode=unranked" : "";
    return API + "/analytics/player-stats/metrics?hero_ids=" + FOCUS.hero + mode +
      "&min_unix_timestamp=" + focusFrom() + (extra || "");
  }
  function focusModeLabel(){
    return SX_FILTER.mode === "ranked" ? "ranked" : SX_FILTER.mode === "standard" ? "standard" : "all modes";
  }
  /* the two routes that answer "what does the crowd buy and level", with the same hero, mode, window and badge window */
  function focusMetaUrl(route, br, ranked){
    var mode = SX_FILTER.mode === "ranked" ? "&match_mode=ranked"
      : SX_FILTER.mode === "standard" ? "&match_mode=unranked" : "";
    var badge = ranked && br[0] ? "&min_average_badge=" + br[0] + "&max_average_badge=" + br[1] : "";
    return API + "/analytics/" + route + "?hero_id=" + FOCUS.hero + mode + badge +
      "&min_unix_timestamp=" + focusFrom();
  }
  function focusEnsure(){
    var heroes = (CAREER.heroes || []).slice().sort(function(a, b){
      return (Number(b.matches_played) || 0) - (Number(a.matches_played) || 0);
    });
    if (!FOCUS.hero && heroes.length) FOCUS.hero = Number(heroes[0].hero_id) || 0;
    if (!FOCUS.hero || !YOU_ID) return;
    var br = focusBracket();
    var ranked = SX_FILTER.mode === "ranked";
    var key = FOCUS.hero + "|" + focusFrom() + "|" + br[0] + "-" + br[1] + "|" + SX_FILTER.mode;
    if (FOCUS.key === key && (FOCUS.loading || FOCUS.mine)) return;
    FOCUS.key = key;
    FOCUS.loading = true;
    FOCUS.err = "";
    var get = function(url){
      return careerJSON(url).catch(function(e){
        if (!FOCUS.err) FOCUS.err = (e && e.status === 429) ? "provider asked us to wait" : "provider unreachable";
        return null;
      });
    };
    /* BADGE BUCKETS ARE A RANKED THING. Asking for "standard, lobby badge 31-36" returns nothing, which is what an
       empty column looks like: so with the mode on standard or all, the comparison is against everyone playing that
       mode, and the header says "everyone" instead of pretending a bracket exists. */
    Promise.all([
      get(focusUrl("&account_ids=" + String(YOU_ID))),
      ranked && br[0] ? get(focusUrl("&min_average_badge=" + br[0] + "&max_average_badge=" + br[1]))
                      : get(focusUrl("")),
      ranked ? get(focusUrl("&min_average_badge=105")) : Promise.resolve(null),
      // what the bracket actually buys and levels: the same hero, the same window, the same crowd
      get(focusMetaUrl("item-stats", br, ranked)),
      get(focusMetaUrl("ability-max-first-stats", br, ranked))
    ]).then(function(res){
      FOCUS.mine = res[0];
      FOCUS.bracket = res[1];
      FOCUS.top = res[2];
      FOCUS.items = res[3];
      FOCUS.abilities = res[4];
      FOCUS.loading = false;
      focusPaint();
    });
  }
  function focusPct(val, dist, dir){
    if (!dist || val === null || val === undefined || isNaN(val)) return null;
    var marks = [1, 5, 10, 25, 50, 75, 90, 95, 99], at = 0, i;
    for (i = 0; i < marks.length; i++){
      var v = dist["percentile" + marks[i]];
      if (v === null || v === undefined) continue;
      if (val >= Number(v)) at = marks[i];
    }
    return dir < 0 ? 100 - at : at;
  }
  function focusFmt(v, how){
    if (v === null || v === undefined || isNaN(Number(v))) return "\u2014";
    var n = Number(v);
    if (how === "int") return thousands(Math.round(n));
    if (how === "pct") return Math.round(n * 100) + "%";
    if (how === "dec2") return (Math.round(n * 100) / 100).toFixed(2);
    return (Math.round(n * 10) / 10).toFixed(1);
  }
  function focusBracketLabel(){
    var br = focusBracket();
    return SX_FILTER.mode === "ranked" && br[0] ? rankRange(br[0], br[1]) : "everyone";
  }
  /* WHAT THE BRACKET BUYS, and which ability it maxes first. Two aggregates over the same crowd as the table above, so a
     reader can put "my souls are p25" next to "these are the items the p75 player has". The win rate is confounded and
     says so: winners finish more items, so the purchase time sits beside it. */
  function focusAbilitiesLine(){
    var rows = (FOCUS.abilities || []).filter(function(r){ return r && r.ability_id; });
    if (!rows.length) return "";
    var total = 0;
    rows.forEach(function(r){ total += Number(r.matches) || 0; });
    var top = rows.slice().sort(function(a, b){
      return (Number(b.matches) || 0) - (Number(a.matches) || 0);
    }).slice(0, 3);
    return '<div class="sxlegend" style="margin-top:8px"><b>maxed first</b><span class="sp"></span>' +
      top.map(function(r){
        var known = ITEM_BY_ID[r.ability_id] || null;
        var share = total ? Math.round((Number(r.matches) / total) * 100) : 0;
        return esc((known ? known.name : "ability " + r.ability_id) + " " + share + "%");
      }).join(" \u00b7 ") + "</div>";
  }
  function focusPaintItems(){
    var host = document.getElementById("sxFocusItems");
    if (!host) return;
    var cap = document.getElementById("sxItemsCap");
    var list = (FOCUS.items || []).filter(function(r){
      return r && (Number(r.matches) || 0) >= 200;
    }).map(function(r){
      var m = Number(r.matches) || 0, w = Number(r.wins) || 0;
      return { id: r.item_id, matches: m, wr: m ? w / m : 0, buy: Number(r.avg_buy_time_s) || 0 };
    }).sort(function(a, b){ return (b.wr - a.wr) || (b.matches - a.matches); });
    if (!list.length){
      host.innerHTML = '<div class="dempty">the provider has not answered yet</div>';
      if (cap) cap.textContent = "";
      return;
    }
    var max = 0;
    list.forEach(function(x){ if (x.matches > max) max = x.matches; });
    host.innerHTML = list.slice(0, 14).map(function(x){
      var known = ITEM_BY_ID[x.id] || null;
      /* THE PAGE'S OWN FILE FIRST, the provider's mask second — the same rule the build rows use. These rows were
         drawing the provider's mask as an <img>, which is a white silhouette on a dark row: the "old ones without
         colour" the owner means, and not what the game shows. */
      var art = itemLocal(x.id) || (known && known.icon) || "";
      return '<div class="sxrow"><span class="h">' +
          (art ? '<img src="' + esc(art) + '" alt="">' : "") +
          esc(known ? known.name : "item " + x.id) + "</span>" +
        '<span class="b"><i style="width:' + Math.round((x.matches / (max || 1)) * 100) + '%"></i></span>' +
        '<span class="n" title="matches this item was bought in">' + thousands(x.matches) + "</span>" +
        '<span class="r" title="' + esc(Math.round(x.wr * 100) + "% of those matches were won") + '">' +
          Math.round(x.wr * 100) + "%</span>" +
        '<span class="k" title="average time it is bought">' + (x.buy ? fmt(x.buy) : "\u2014") + "</span></div>";
    }).join("") + focusAbilitiesLine() +
      '<div class="dempty" style="margin-top:6px">bought by ' + esc(heroNameOf(FOCUS.hero)) + " in " +
      esc(focusBracketLabel()) + ', best win rate first among items with 200+ matches \u00b7 an item\u2019s win rate is ' +
      'confounded (winners finish more items), so read it beside the purchase time rather than instead of it</div>';
    if (cap) cap.textContent = list.length + " items \u00b7 " + focusBracketLabel();
  }
  /* ================= WHERE THE TIME GOES =================
     Positions exist in exactly one place - match_paths, inside each match's own metadata - so "my routes" can only be built
     from matches already on this disk. That is why this reads the COMPANION only: a 404 costs nothing, while asking the
     provider for twelve documents costs 36 units and might hand back nothing new. The grid is eight by eight districts
     (2 688 world units a side), because that is the resolution at which a player's dwell share is stable; finer and it is
     sampling noise, coarser and every route looks the same.

     The right-hand grid is NOT the same quantity: it is the provider's kill/death raster for my badge tier, downsampled
     onto the same districts. Where a bracket DIES is not where it WALKS, and the caption says so rather than letting two
     grids side by side imply a comparison the data does not support. */
  var ROUTE_CELLS = 8, ROUTE_CELL = 2688, ROUTE_HALF = 10752;
  var ROUTE = { key: "", mine: null, bracket: null, n: 0, loading: false, err: "", asked: "" };
  function routeCell(x, y){
    var cx = Math.floor((x + ROUTE_HALF) / ROUTE_CELL), cy = Math.floor((y + ROUTE_HALF) / ROUTE_CELL);
    if (cx < 0 || cy < 0 || cx >= ROUTE_CELLS || cy >= ROUTE_CELLS) return -1;
    return cy * ROUTE_CELLS + cx;
  }
  function routeAccumulate(doc, acc){
    var mi = doc && doc.match_info, mp = mi && mi.match_paths, paths = mp && mp.paths;
    if (!paths || !paths.length) return 0;
    var me = (mi.players || []).filter(function(p){ return String(p.account_id) === String(YOU_ID); })[0];
    if (!me) return 0;
    var path = paths.filter(function(p){ return p && p.player_slot === me.player_slot; })[0];
    if (!path || !path.x_pos || path.x_pos.length < 60) return 0;
    var xs = path.x_pos, ys = path.y_pos, hp = path.health || [];
    var x0 = path.x_min, x1 = path.x_max, y0 = path.y_min, y1 = path.y_max;
    var used = 0, k, c;
    for (k = 0; k < xs.length; k++){
      // a dead player is parked at its own quantisation corner; counting those invents a hotspot nobody stood on
      if (hp.length && !((hp[k] || 0) > 0)) continue;
      c = routeCell(x0 + (xs[k] / 16383) * (x1 - x0), y0 + (ys[k] / 16383) * (y1 - y0));
      if (c < 0) continue;
      acc[c] = (acc[c] || 0) + 1;
      used++;
    }
    return used;
  }
  function routeEnsure(){
    if (!FOCUS.hero || !YOU_ID) return;
    var ranked = SX_FILTER.mode === "ranked", br = focusBracket();
    var key = FOCUS.hero + "|" + focusFrom() + "|" + (ranked && br[0] ? br[0] + "-" + br[1] : "all") + "|" + SX_FILTER.mode;
    if (ROUTE.key === key && (ROUTE.loading || ROUTE.mine)) return;
    ROUTE.key = key;
    ROUTE.loading = true;
    ROUTE.err = "";
    var acc = {}, ids = [], seen = {};
    (CAREER.hist || []).forEach(function(r){
      if (!r || !r.match_id) return;
      if (SX_FILTER.hero && heroNameOf(r.hero_id) !== SX_FILTER.hero) return;
      var t = Number(r.start_time) || 0;
      if (focusFrom() && t < focusFrom()) return;
      var id = String(r.match_id);
      if (seen[id]) return;
      seen[id] = 1;
      ids.push(id);
    });
    ids = ids.slice(0, 14);
    var got = 0, tried = 0;
    function next(){
      if (tried >= ids.length){
        ROUTE.mine = got ? acc : null;
        ROUTE.n = got;
        // the bracket's deaths: one analytics call, the only population-scale positional data the provider publishes.
        // It is billed by the compressed bytes ClickHouse reads, so the window is a WEEK rather than the whole filter
        // window: a quarter-year of a badge tier is a multi-gigabyte read and gets shed, which looks like a fault.
        var rasterFrom = Math.round(Date.now() / 1000) - 7 * 86400;
        careerJSON(API + "/analytics/kill-death-stats?match_mode=ranked&min_unix_timestamp=" + rasterFrom +
          (ranked && br[0] ? "&min_average_badge=" + br[0] + "&max_average_badge=" + br[1] : ""))
          .then(function(rows){
            var cells = {}, max = 0;
            (rows || []).forEach(function(r){
              var c = routeCell(Number(r.position_x), Number(r.position_y));
              if (c < 0) return;
              var v = (Number(r.deaths) || 0);
              cells[c] = (cells[c] || 0) + v;
              if (cells[c] > max) max = cells[c];
            });
            ROUTE.bracket = Object.keys(cells).length ? { cells: cells, max: max } : null;
          }, function(e){ if (!ROUTE.err) ROUTE.err = "the bracket raster was refused"; })
          .then(function(){
            ROUTE.loading = false;
            routePaint();
          });
        return;
      }
      var id = ids[tried++];
      // the companion answers from disk or 404s; either way this costs no provider units
      fetch(LOCAL_BASE + "/match/" + id + "/metadata.json", { mode: "cors", cache: "no-store" })
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(function(doc){ if (doc && routeAccumulate(doc, acc)) got++; })
        .catch(function(){ /* a miss is normal: a half-filled cache */ })
        .then(next);
    }
    next();
  }
  function routeGridSVG(cells, max, colour, label){
    var side = ROUTE_CELLS, out = "", i, cx, cy, v, a;
    if (!max) max = 1;
    for (i = 0; i < side * side; i++){
      cx = i % side; cy = Math.floor(i / side);
      v = cells[i] || 0;
      a = v ? Math.max(0.08, Math.min(1, v / max)) : 0;
      out += '<rect x="' + (cx * 21) + '" y="' + (cy * 21) + '" width="20" height="20" fill="' +
        (a ? colour : "rgba(255,239,215,.03)") + '" fill-opacity="' + (a || 1) + '"><title>' + esc(label(cx, cy, v)) +
        "</title></rect>";
    }
    return '<svg viewBox="0 0 168 168" role="img" aria-label="' + esc(label(-1, -1, 0)) + '">' + out + "</svg>";
  }
  function routePaint(){
    var host = document.getElementById("sxRoute");
    if (!host) return;
    var cap = document.getElementById("sxRouteCap");
    if (!ROUTE.mine && !ROUTE.loading){
      host.innerHTML = '<div class="dempty">no match on this disk carries positions for ' + esc(heroNameOf(FOCUS.hero)) +
        " in this window \u00b7 open a few matches so the companion holds them and this fills in</div>";
      if (cap) cap.textContent = "";
      return;
    }
    var mine = ROUTE.mine || {}, total = 0, i;
    for (i = 0; i < ROUTE_CELLS * ROUTE_CELLS; i++) total += mine[i] || 0;
    var maxMine = 0;
    for (i = 0; i < ROUTE_CELLS * ROUTE_CELLS; i++) if ((mine[i] || 0) > maxMine) maxMine = mine[i] || 0;
    var shared = function(cx, cy, v){
      var name = "district " + (cy + 1) + "-" + (cx + 1);
      if (cx < 0) return "8 by 8 districts of 2 688 world units";
      return name + (v ? " \u00b7 " + thousands(v) + (total ? " \u00b7 " + Math.round((v / total) * 100) + "% of my time" : "") : " \u00b7 nothing recorded here");
    };
    var brk = ROUTE.bracket;
    host.innerHTML = '<div class="rgrids">' +
      '<div class="rgrid">' + routeGridSVG(mine, maxMine || 1, "#5FE69E", shared) +
        '<span class="cap2">where I was \u00b7 ' + ROUTE.n + " match" + (ROUTE.n === 1 ? "" : "es") +
        " from this disk</span></div>" +
      (brk ? '<div class="rgrid">' +
          routeGridSVG(brk.cells, brk.max, "#E8920C", function(cx, cy, v){
            var name = "district " + (cy + 1) + "-" + (cx + 1);
            return cx < 0 ? "8 by 8 districts of 2 688 world units" : name + " \u00b7 " + thousands(v) + " deaths";
          }) +
          '<span class="cap2">where my bracket dies \u00b7 ' + esc(focusBracketLabel()) +
          " \u00b7 provider raster, last 7 days</span></div>" : "") +
      '<div class="rnote">Left is where I actually stood, sampled at 1 Hz with the dead seconds dropped: a cell with nothing ' +
        "in it means no sample landed there, not that I never went. Right is where my bracket <em>died</em>, which is a " +
        "different quantity \u2014 it is the only positional data the provider publishes for a whole population, and it is " +
        "deaths, not visits. " + esc(ROUTE.err || "") + "</div>" +
      "</div>";
    if (cap) cap.textContent = (ROUTE.n || 0) + " of my matches \u00b7 8\u00d78 districts";
  }
  function focusPaint(){
    var host = document.getElementById("sxFocus"), worst = document.getElementById("sxFocusWorst");
    if (!host) return;
    var heroes = (CAREER.heroes || []).slice().sort(function(a, b){
      return (Number(b.matches_played) || 0) - (Number(a.matches_played) || 0);
    });
    if (!heroes.length){
      host.innerHTML = '<div class="dempty">the hero table has not arrived yet \u00b7 this section compares one hero at a time</div>';
      if (worst) worst.innerHTML = "";
      var none = document.getElementById("sxFocusItems");
      if (none) none.innerHTML = "";
      return;
    }
    var picker = '<div class="sxfocusHead"><label class="cap">hero</label><select id="sxFocusHero">' +
      heroes.map(function(hd){
        return '<option value="' + hd.hero_id + '"' + (Number(hd.hero_id) === FOCUS.hero ? " selected" : "") + ">" +
          esc(heroNameOf(hd.hero_id) + " \u00b7 " + (hd.matches_played || 0) + " games") + "</option>";
      }).join("") + "</select>" +
      '<span class="cap" id="sxFocusNote">' + esc(FOCUS.loading ? "asking the provider" : "") + "</span></div>";
    if (!FOCUS.mine){
      host.innerHTML = picker + '<div class="dempty">' + esc(FOCUS.err ||
        "asking the provider for this hero's distribution") + "</div>";
      if (worst) worst.innerHTML = "";
      focusPaintItems();
      return;
    }
    var br = focusBracket();
    var rankedMode = SX_FILTER.mode === "ranked";
    var head = '<div class="fxrow head"><span class="m">metric</span><span class="v">me</span>' +
      '<span class="v" title="' + esc(rankedMode ? badgeTitle(br[0], "the bracket this table is filtered to, by average " +
        "lobby badge") + " — " + rankRange(br[0], br[1]) : "no badge filter") + '">' +
        (rankedMode ? esc(rankRange(br[0], br[1])) : "everyone") + '</span>' +
      '<span class="v" title="matches whose LOBBY average badge is 105 or more, which is the top one per cent of ranked ' +
        'players; the bucket is small, so treat a wild number here as a small sample">top 1%</span>' +
      '<span class="v" style="text-align:left">' +
        (rankedMode ? "percentile in my bracket" : "percentile of everyone") + '</span></div>';
    var rows = FOCUS_METRICS.map(function(m){
      var key = m[0], label = m[1], dir = m[2], how = m[3];
      var mineSet = FOCUS.mine[key] || null, brSet = FOCUS.bracket ? FOCUS.bracket[key] : null,
          topSet = FOCUS.top ? FOCUS.top[key] : null;
      var myAvg = mineSet ? Number(mineSet.avg) : null;
      var pct = focusPct(myAvg, brSet, dir);
      if (myAvg === null && !brSet && !topSet) return "";
      return '<div class="fxrow"><span class="m">' + esc(label) + "</span>" +
        '<span class="v me">' + focusFmt(myAvg, how) + "</span>" +
        '<span class="v">' + focusFmt(brSet ? brSet.percentile50 : null, how) + "</span>" +
        '<span class="v">' + focusFmt(topSet ? topSet.percentile50 : null, how) + "</span>" +
        '<span class="v" style="text-align:left"><span class="fxb"><i style="width:' +
          (pct === null ? 0 : pct) + '%"></i></span>' + (pct === null ? "" : " p" + pct) + "</span></div>";
    }).join("");
    host.innerHTML = picker + head + rows +
      '<div class="dempty" style="margin-top:6px">my average per match against the median of everyone in my badge tier ' +
      'and of the top one per cent \u00b7 the provider ranks single matches, so the percentile is where my average lands ' +
      'among theirs' + (FOCUS.err ? " \u00b7 " + esc(FOCUS.err) : "") + "</div>";
    var cap = document.getElementById("sxFocusCap");
    if (cap) cap.textContent = heroNameOf(FOCUS.hero) + " \u00b7 " + focusModeLabel() + " \u00b7 " + sxFromLabel(SX_FILTER.win);
    var sel = document.getElementById("sxFocusHero");
    if (sel) sel.addEventListener("change", function(){
      FOCUS.hero = Number(sel.value) || FOCUS.hero;
      FOCUS.key = "";
      FOCUS.mine = FOCUS.bracket = FOCUS.top = null;
      FOCUS.items = FOCUS.abilities = null;
      focusEnsure();
      focusPaint();
    });
    /* THE BOTTOM THREE. Sorted by where I stand, worst first, in the direction each metric is good; a metric with no
       distribution is not ranked at all rather than being guessed into a place. */
    if (worst){
      var scored = FOCUS_METRICS.map(function(m){
        var my = FOCUS.mine[m[0]] ? Number(FOCUS.mine[m[0]].avg) : null;
        var p = focusPct(my, FOCUS.bracket ? FOCUS.bracket[m[0]] : null, m[2]);
        return { label: m[1], pct: p, v: my, how: m[3], dir: m[2] };
      }).filter(function(x){ return x.pct !== null && !isNaN(x.v); })
        .sort(function(a, b){ return a.pct - b.pct; }).slice(0, 3);
      worst.innerHTML = scored.length ? scored.map(function(x){
        return '<div class="drow"><span class="tx">' + esc(x.label) + "</span>" +
          '<span class="ttk ' + (x.pct < 50 ? "down" : "up") + '">' + focusFmt(x.v, x.how) + " \u00b7 p" + x.pct +
          "</span></div>";
      }).join("") + '<div class="dempty" style="margin-top:6px">the three metrics where you sit lowest against your own ' +
        'badge tier, lower is a place to look' + (scored.length < 3 ? " \u00b7 only " + scored.length + " could be placed" : "") +
        "</div>" : '<div class="dempty">no distribution to place you in yet</div>';
    }
    focusPaintItems();
    routeEnsure();
    routePaint();
  }
  /* ================= PATCH: WHO MOVED =================
     Two populations, one subtraction. The same hero table over the last fourteen days and the fourteen before it, so a
     row says "this hero won 3.2 points more often in the last fortnight than in the one before" and nothing else. It is
     not a tier list and it is not a prediction: a win rate shift can be a patch, a meta, or who happened to queue.
     Heroes under 200 games on either side are left out rather than ranked on noise. */
  var PATCH = { a: null, b: null, key: "", loading: false, err: "" };
  function patchWindows(){
    var now = Math.round(Date.now() / 1000), day = 86400;
    return { a: [now - 14 * day, now], b: [now - 28 * day, now - 14 * day] };
  }
  function patchEnsure(){
    var w = patchWindows(), key = w.a[0] + "-" + w.a[1];
    if (PATCH.key === key && (PATCH.loading || PATCH.a)) return;
    PATCH.key = key;
    PATCH.loading = true;
    var mode = SX_FILTER.mode === "standard" ? "&match_mode=unranked"
      : SX_FILTER.mode === "ranked" ? "&match_mode=ranked" : "";
    function url(win){
      return API + "/analytics/hero-stats?min_unix_timestamp=" + win[0] + "&max_unix_timestamp=" + win[1] + mode;
    }
    Promise.all([
      careerJSON(url(w.a)).catch(function(){ PATCH.err = "the provider asked us to wait"; return null; }),
      careerJSON(url(w.b)).catch(function(){ return null; })
    ]).then(function(res){
      PATCH.a = res[0];
      PATCH.b = res[1];
      PATCH.loading = false;
      patchPaint();
    });
  }
  function patchPaint(){
    var host = document.getElementById("sxPatch"), note = document.getElementById("sxPatchNote");
    if (!host) return;
    if (!PATCH.a || !PATCH.b){
      host.innerHTML = '<div class="dempty">' + esc(PATCH.err || "asking the provider for both windows") + "</div>";
      if (note) note.innerHTML = "";
      return;
    }
    var byA = {}, byB = {}, rows = [];
    (PATCH.a || []).forEach(function(r){ if (r) byA[r.hero_id] = r; });
    (PATCH.b || []).forEach(function(r){ if (r) byB[r.hero_id] = r; });
    Object.keys(byA).forEach(function(h){
      var a = byA[h], b = byB[h];
      if (!a || !b) return;
      var ma = Number(a.matches) || 0, mb = Number(b.matches) || 0;
      if (ma < 200 || mb < 200) return;
      var ra = (Number(a.wins) || 0) / ma, rb = (Number(b.wins) || 0) / mb;
      rows.push({ hero: Number(h), now: ra, before: rb, games: ma, delta: (ra - rb) * 100 });
    });
    if (!rows.length){
      host.innerHTML = '<div class="dempty">no hero had 200 games in both windows yet</div>';
      return;
    }
    rows.sort(function(x, y){ return Math.abs(y.delta) - Math.abs(x.delta); });
    var mine = {};
    (CAREER.heroes || []).forEach(function(h){ mine[Number(h.hero_id)] = true; });
    host.innerHTML = rows.slice(0, 14).map(function(r){
      var icon = heroIconOf(r.hero);
      var up = r.delta >= 0;
      return '<div class="sxrow"><span class="h">' +
          (icon ? '<img src="' + esc(icon) + '" alt="">' : "") + esc(heroNameOf(r.hero)) +
          (mine[r.hero] ? ' <span class="friend">yours</span>' : "") + "</span>" +
        '<span class="b"><i style="width:' + Math.round(Math.abs(r.delta) * 12) + "%;background:" +
          (up ? "var(--brand)" : "var(--warn)") + '"></i></span>' +
        '<span class="n" title="games in the last 14 days">' + thousands(r.games) + "</span>" +
        '<span class="r" title="win rate now, then">' + Math.round(r.now * 100) + "%</span>" +
        '<span class="k ' + (up ? "up" : "down") + '" title="' + esc("against " + Math.round(r.before * 100) +
          "% in the 14 days before") + '">' + (up ? "+" : "") + (Math.round(r.delta * 10) / 10) + " pp</span></div>";
    }).join("");
    var w = patchWindows();
    var cap = document.getElementById("sxPatchCap");
    if (cap) cap.textContent = sxDate(w.a[0]) + " to " + sxDate(w.a[1]) + " against the 14 before";
    if (note) note.innerHTML = '<div class="dempty">the bar is the size of the move, the number is games in the newer ' +
      "window, the four figure is its win rate now, and the last column is points of win rate against the window " +
      "before. A shift can be a patch, a meta, or who queued; heroes under 200 games in either window are left out. " +
      esc(PATCH.err || "") + "</div>";
  }
  /* ================= SEASON FIGHTS, AS A MAP LAYER =================
     The provider's kill/death raster for a whole badge tier, bucketed onto 512-unit squares and drawn under the trails.
     It is the only positional fact the API publishes for a population, and it is DEATHS, not visits — the settings row,
     the title on every square and the layer's own note all say so, because a heat map of deaths read as a heat map of
     movement would be a lie with a nice gradient. Fetched once, the first time the layer is switched on. */
  var SEASON = { rows: null, cells: null, max: 0, loading: false, err: "" };
  var SEASON_CELL = 512, SEASON_N = 42;
  function seasonUrl(){
    var br = focusBracket(), ranked = SX_FILTER && SX_FILTER.mode === "ranked";
    return API + "/analytics/kill-death-stats?match_mode=ranked&min_unix_timestamp=" +
      (Math.round(Date.now() / 1000) - 7 * 86400) +
      (ranked && br[0] ? "&min_average_badge=" + br[0] + "&max_average_badge=" + br[1] : "");
  }
  function seasonEnsure(){
    if (SEASON.rows || SEASON.loading) return;
    SEASON.loading = true;
    careerJSON(seasonUrl()).then(function(rows){
      var cells = {}, max = 0;
      (rows || []).forEach(function(r){
        var x = Number(r.position_x), y = Number(r.position_y);
        if (!isFinite(x) || !isFinite(y)) return;
        var cx = Math.floor((x + MAP_RADIUS) / SEASON_CELL), cy = Math.floor((y + MAP_RADIUS) / SEASON_CELL);
        if (cx < 0 || cy < 0 || cx >= SEASON_N || cy >= SEASON_N) return;
        var k = cy * SEASON_N + cx, v = Number(r.deaths) || 0;
        if (!v) return;
        cells[k] = (cells[k] || 0) + v;
        if (cells[k] > max) max = cells[k];
      });
      SEASON.rows = rows || [];
      SEASON.cells = cells;
      SEASON.max = max;
      SEASON.loading = false;
      paintSeason();
    }, function(){
      SEASON.loading = false;
      SEASON.err = "the provider asked us to wait";
      paintSeason();
    });
  }
  function paintSeason(){    var g = document.getElementById("gSeason");
    if (!g) return;
    if (!SEASON.cells || !SEASON.max){ g.innerHTML = ""; return; }
    var size = 1000 * SEASON_CELL / MAP_SPAN, out = [], k, cx, cy, v, a, wx, wy;
    Object.keys(SEASON.cells).forEach(function(kk){
      k = Number(kk); v = SEASON.cells[kk];
      cx = k % SEASON_N; cy = Math.floor(k / SEASON_N);
      // a square root, not a linear share: one lane cell holds most of the deaths, and a linear ramp leaves every other
      // square invisible. Every cell with a death in it gets at least 0.14 of amber, so "no shading" means "no deaths".
      a = Math.min(0.8, 0.14 + 0.66 * Math.sqrt(v / SEASON.max));
      wx = -MAP_RADIUS + cx * SEASON_CELL;
      wy = -MAP_RADIUS + cy * SEASON_CELL;
      out.push('<rect x="' + plotX(wx).toFixed(1) + '" y="' + plotY(wy + SEASON_CELL).toFixed(1) +
        '" width="' + size.toFixed(1) + '" height="' + size.toFixed(1) + '" fill="#E8920C" fill-opacity="' +
        a.toFixed(2) + '"><title>' + thousands(v) + " deaths in this square, badge tier, last 7 days</title></rect>");
    });
    g.innerHTML = out.join("");
  }
  /* the layer can be linked: `#season=1` switches it on and builds it, which is both how a screenshot of it can be
     reproduced and how a player can send someone the map they are talking about */
  function setSeasonLayer(on){
    var sw = document.querySelector('.sw[data-layer="season"]');
    var isOn = !!(sw && sw.classList.contains("on"));
    if (sw && isOn !== !!on){ sw.click(); return; }
    var g = document.getElementById("gSeason");
    if (g) g.style.display = on ? "" : "none";
    if (on){ seasonEnsure(); paintSeason(); }
    uixSave();                       // a link that switched it on is also a choice worth keeping
  }
  /* ================= SHARING: THE CLIENT HALF =================
     Opt-in, off by default, and inert until a store address exists. What would be sent is the provider's own public
     document for the match — the same JSON anybody can fetch from api.deadlock-api.com — so a store built on it can only
     ever answer "the provider has not ingested this yet", never "here is a different opinion about a match it has". The
     twelve players' account ids are inside that document; that is the cost of the feature, and the settings row says so
     in as many words rather than hiding it behind "anonymous".
     Content-addressed: the sha256 goes first as a HEAD, and bytes the store already holds are never sent twice. No
     identifying header, no token, no name. */
  var SHARE_URL = "";                      // the store's base address; empty means the switch does nothing
  var SHARE_KEY = CACHE_PREFIX + "share";
  var SHARE = (function(){
    try { return JSON.parse(localStorage.getItem(SHARE_KEY) || "null") || { on: false, sent: 0 }; }
    catch (e) { return { on: false, sent: 0 }; }
  })();
  function shareSave(){ try { localStorage.setItem(SHARE_KEY, JSON.stringify(SHARE)); } catch (e) { /* no store */ } }
  function shareNote(txt){
    var el = document.getElementById("shareNote");
    if (el) el.textContent = txt;
  }
  function shareDigest(text){
    /* sha256 when the page is a secure context (https in game, loopback in preview). The fallback is still content
       addressed — a collision there would cost one redundant upload, never a wrong document. */
    var bytes = new TextEncoder().encode(text);
    if (typeof crypto !== "undefined" && crypto.subtle && crypto.subtle.digest){
      return crypto.subtle.digest("SHA-256", bytes).then(function(buf){
        return Array.prototype.map.call(new Uint8Array(buf), function(b){
          return ("0" + b.toString(16)).slice(-2);
        }).join("");
      });
    }
    var h = 0;
    for (var i = 0; i < bytes.length; i++) h = (h * 31 + bytes[i]) | 0;
    return Promise.resolve("len" + bytes.length + "-" + (h >>> 0).toString(16));
  }
  function shareOne(id){
    if (!SHARE.on || !SHARE_URL || !id) return Promise.resolve(false);
    var doc = cacheGet(CACHE_PREFIX + API + "/matches/" + String(id) + "/metadata", Infinity);
    if (!doc) return Promise.resolve(false);
    var text = JSON.stringify(doc);
    return shareDigest(text).then(function(hash){
      return fetch(SHARE_URL + "/blob/" + hash, { method: "HEAD", cache: "no-store" }).then(function(r){
        if (r && r.ok) return false;                      // the store has these bytes already
        return fetch(SHARE_URL + "/blob/" + hash, {
          method: "PUT", cache: "no-store", headers: { "content-type": "application/json" }, body: text
        }).then(function(r2){
          if (!r2 || !r2.ok) return false;
          SHARE.sent = (SHARE.sent || 0) + 1;
          shareSave();
          paintShare();
          return true;
        });
      });
    }).catch(function(){ return false; });
  }
  function paintShare(){
    var sw = document.getElementById("swShare");
    if (sw) sw.classList.toggle("on", !!SHARE.on);
    if (!SHARE_URL){
      shareNote(SHARE.on
        ? "on, but no store address is configured \u00b7 nothing is being sent"
        : "no store address is configured \u00b7 nothing leaves this machine, and this switch does nothing yet");
      return;
    }
    shareNote(SHARE.on
      ? (SHARE.sent || 0) + " match document" + (SHARE.sent === 1 ? "" : "s") + " sent \u00b7 the provider's own JSON"
      : "off \u00b7 nothing leaves this machine");
  }
  (function(){
    var sw = document.getElementById("swShare");
    if (!sw) return;
    sw.addEventListener("click", function(){
      SHARE.on = !SHARE.on;
      shareSave();
      paintShare();
      // the match already on screen goes first, so the switch has a visible effect the moment it is turned on
      if (SHARE.on && SHARE_URL && MATCH && MATCH.id) shareOne(MATCH.id);
    });
    paintShare();
  })();
  /* the other side of the same question: who this account keeps meeting, and how that has gone */
  function careerPaintEnemies(){
    var host = document.getElementById("sxEnemies");
    if (!host) return;
    var list = (CAREER.enemies || []).slice().sort(function(a, b){
      return (Number(b.matches_played) || 0) - (Number(a.matches_played) || 0);
    });
    if (!list.length){
      host.innerHTML = '<div class="dempty">' + (CAREER.loading ? "asking the provider"
        : "no opponent has met this account twice in the record the provider holds") + "</div>";
      var c0 = document.getElementById("sxEnemyCap");
      if (c0) c0.textContent = "";
      return;
    }
    ensureAvatars(list.slice(0, 12).map(function(m){ return m.enemy_id; }));
    var max = Number(list[0].matches_played) || 1;
    host.innerHTML = list.slice(0, 8).map(function(m){
      var games = Number(m.matches_played) || 0, w = Number(m.wins) || 0, l = Math.max(0, games - w);
      var id = String(m.enemy_id), av = AV[id] || {};
      return '<div class="sxrow"><span class="h">' +
          (av.avatar ? '<span class="mateav"><img src="' + esc(av.avatar) + '" alt=""></span>' : "") +
          esc(av.name || id) + "</span>" +
        '<span class="b"><i style="width:' + Math.round((games / (max || 1)) * 100) + '%"></i></span>' +
        '<span class="n" title="matches against them">' + games + "</span>" +
        '<span class="r" title="your record against them">' + w + "\u2013" + l + "</span>" +
        '<span class="k"></span></div>';
    }).join("") + '<div class="dempty" style="margin-top:6px">games against them and your record in them \u00b7 ' +
      'a meeting is any match both accounts were in, on either side</div>';
    var cap = document.getElementById("sxEnemyCap");
    if (cap) cap.textContent = list.length + " players \u00b7 provider";
  }
  function careerPaint(){
    careerPaintPlate();
    careerPaintHistory();
    careerPaintLadder();
    careerPaintMatches();
    careerPaintMath();
    careerPaintDay();
    careerPaintHeroes();
    careerPaintMates();
    careerPaintEnemies();
  }

  /* ---------------- sections, and the one small window ----------------
     The rail switches a section; a section is what fits the panel; and the only thing that scrolls in this tab is the
     window that holds a list too long to fit - opened by a click, closed by a click, never scrolling on its own. */
  var SX_SEC_KEY = CACHE_PREFIX + "sxsec";
  var SX_SECS = ["overview", "matches", "focus", "patch"];
  var SX_SEC = (function(){
    var v = "";
    try { v = localStorage.getItem(SX_SEC_KEY) || ""; } catch (e) { v = ""; }
    return SX_SECS.indexOf(v) >= 0 ? v : "overview";
  })();
  function sxSetSec(name, remember){
    SX_SEC = SX_SECS.indexOf(name) >= 0 ? name : "overview";
    var rail = document.getElementById("sxRail");
    if (rail) Array.prototype.forEach.call(rail.querySelectorAll(".nav"), function(b){
      b.classList.toggle("on", b.getAttribute("data-sec") === SX_SEC);
    });
    var pane = document.getElementById("pvSeason");
    if (pane) Array.prototype.forEach.call(pane.querySelectorAll(".sxsec"), function(s){
      s.classList.toggle("on", s.getAttribute("data-sec") === SX_SEC);
    });
    if (remember !== false){ try { localStorage.setItem(SX_SEC_KEY, SX_SEC); } catch (e) { /* no store */ } }
    /* the graph is drawn at the width it is displayed at, so a section that has just become visible is redrawn: a
       line measured while its host was display:none is a line at the fallback width, which looks stretched */
    if (SX_SEC === "matches"){ careerPaintMatches(); careerPaintMath(); careerPaintDay(); }
    else if (SX_SEC === "focus"){ focusEnsure(); focusPaint(); }
    else if (SX_SEC === "patch"){ patchEnsure(); patchPaint(); }
  }
  function sxWinOpen(title, html){
    var win = document.getElementById("sxWin"), body = document.getElementById("sxWinBody"),
        t = document.getElementById("sxWinTitle");
    if (!win || !body) return;
    if (t) t.textContent = title;
    body.innerHTML = html;
    win.classList.add("on");
  }
  function sxWinClose(){
    var win = document.getElementById("sxWin");
    if (win) win.classList.remove("on");
  }
  /* one delegated listener for the whole tab: the rail, every "all N" button, and the map button in every row that gets
     repainted. Delegation is the point - nothing has to be bound again after a paint. */
  (function(){
    var pane = document.getElementById("pvSeason");
    if (!pane) return;
    pane.addEventListener("click", function(ev){
      var el = ev.target, hit = null;
      while (el && el !== pane){
        if (el.getAttribute && (el.getAttribute("data-sec") || el.getAttribute("data-all") ||
            el.getAttribute("data-open") || el.getAttribute("data-cal") || el.getAttribute("data-day") ||
            el.id === "sxWinX" || el.id === "sxRangeBtn")){ hit = el; break; }
        el = el.parentNode;
      }
      if (!hit) return;
      if (hit.id === "sxWinX"){ sxWinClose(); return; }
      if (hit.id === "sxRangeBtn"){ sxCalOpen(!sxCalIsOpen()); return; }
      if (hit.getAttribute("data-cal")){ sxCalShift(Number(hit.getAttribute("data-cal")) || 0); return; }
      if (hit.getAttribute("data-day")){
        SX_FILTER.win = "since:" + hit.getAttribute("data-day");
        sxSaveFilter();
        sxCalOpen(false);
        renderSeason();
        return;
      }
      var sec = hit.getAttribute("data-sec");
      if (sec){ sxSetSec(sec); return; }
      var open = hit.getAttribute("data-open");
      if (open){ sxWinClose(); openFromCareer(open); return; }
      var all = hit.getAttribute("data-all");
      if (all === "matches") sxWinOpen("all matches \\u00b7 " + sxHistRows().length, matchRowsAll());
      else if (all === "heroes") sxWinOpen("all heroes", heroRowsAll());
    });
  })();

  /* ---------------- players you keep an eye on ----------------
     A kept player is an account id in this browser, nothing more: the page cannot follow someone who has not been in a
     match you opened, and it does not pretend to. What it can do is remember the people you have met and say how often
     they turned up. */
  var KEEP_KEY = CACHE_PREFIX + "kept";
  function keepLoad(){
    try { var raw = localStorage.getItem(KEEP_KEY); return raw ? JSON.parse(raw) : []; } catch (e) { return []; }
  }
  function keepSave(list){
    try { localStorage.setItem(KEEP_KEY, JSON.stringify(list.slice(-60))); } catch (e) { /* no store */ }
  }
  function keepToggle(p){
    if (!p || !p.account) return;
    var list = keepLoad(), id = String(p.account);
    var at = -1;
    list.forEach(function(x, i){ if (String(x.a) === id) at = i; });
    var nm = "";
    try { nm = nameOf(p) || ""; } catch (e) { nm = ""; }
    if (at >= 0) list.splice(at, 1);
    else list.push({ a: id, nm: nm || p.name, h: p.hero, at: Date.now() });
    keepSave(list);
    renderDossier();
    renderSeason();
  }
  function isKept(p){ return !!p && keepLoad().some(function(x){ return String(x.a) === String(p.account); }); }

  /* ---------------- the window on top ----------------
     The figures that are worth reading once and never fit on a card. Everything here is computed from the record
     already in memory: no request, and nothing invented. Distance is summed along the position stream; the engine's
     own unit is close enough to an inch that the map (21 504 units across) reads as about 550 m, which is the size of
     this map, so metres are shown with that conversion stated in the title rather than assumed. */
  function metresWalked(p){
    var path = p.path || [], total = 0;
    for (var i = 1; i < path.length; i++){
      var dx = path[i][0] - path[i - 1][0], dy = path[i][1] - path[i - 1][1];
      total += Math.sqrt(dx * dx + dy * dy);
    }
    // path points are in plot units, 1000 across a map that is 21 504 world units wide, and one world unit is
    // treated as an inch (the engine's convention) - stated, not hidden
    return { plot: total, m: total * 21.504 * 0.0254 };
  }
  function xRow(label, value, note){
    return '<div class="xrow"><span class="l">' + esc(label) + '</span><span class="v">' + esc(String(value)) +
      '</span><span class="n">' + esc(note || "") + "</span></div>";
  }
  function openExtras(p){
    var win = document.getElementById("xwin"), body = document.getElementById("xBody");
    var title = document.getElementById("xTitle"), sub = document.getElementById("xSub");
    if (!win || !body || !p) return;
    var nm = "";
    try { nm = nameOf(p) || ""; } catch (e) { nm = ""; }
    if (title) title.textContent = (nm || p.name) + " \u00b7 " + p.name;
    if (sub) sub.textContent = "everything below is worked out from this match";
    var t = DURATION || 1, d = metresWalked(p), kda = kdaAt(p, t), worth = worthAt(p, t) || 0;
    var smp = sampleAt(p, t) || {};
    // time spent dead, from the 1 Hz health stream
    var dead = 0, hp = p.hp || [];
    for (var i = 0; i < hp.length; i++) if ((hp[i] || 0) <= 0) dead++;
    var deadPct = hp.length ? Math.round((dead / hp.length) * 100) : 0;
    var items = (p.items || []);
    var buys = items.filter(function(x){ return (Number(x.game_time_s) || 0) > 0; });
    var sold = items.filter(function(x){ return (Number(x.sold_time_s) || 0) > 0; });
    var firstBuy = buys.length ? buys.map(function(x){ return Number(x.game_time_s) || 0; })
      .sort(function(a, b){ return a - b; })[0] : 0;
    var kills = deaths.filter(function(x){ return x.killer === p.slot; }).length;
    var myDeaths = deaths.filter(function(x){ return x.slot === p.slot; });
    body.innerHTML =
      '<div class="xsec">Movement</div>' +
      xRow("distance walked", thousands(Math.round(d.m)) + " m", "summed from your position every second") +
      xRow("per minute", thousands(Math.round(d.m / (t / 60))) + " m/min", "over " + fmt(t) + " of match time") +
      xRow("time dead", deadPct + " %", Math.round(dead * (t / (hp.length || 1))) + " s in " + myDeaths.length + " deaths") +
      '<div class="xsec">Purchases</div>' +
      xRow("items and upgrades", String(items.length), buys.length + " dated purchases" + (sold.length ? ", " + sold.length + " sold" : "")) +
      xRow("first purchase", firstBuy ? fmt(firstBuy) : "\u2014", "the minute it was bought") +
      '<div class="xsec">Output</div>' +
      xRow("damage per soul", worth ? (Number(smp.player_damage || 0) / worth).toFixed(2) : "\u2014", "damage per soul earned") +
      xRow("mitigated", thousands(Number(smp.damage_mitigated) || 0), "damage you prevented") +
      xRow("objective damage", thousands(Number(smp.boss_damage) || 0), "damage dealt to objectives") +
      '<div class="xsec">Lane</div>' +
      xRow("last hits", thousands(Number(p.lastHits || 0)), "lane and neutral last hits") +
      xRow("denies", thousands(Number(smp.denies) || 0), "by " + fmt(t)) +
      xRow("kills / deaths", kills + " / " + myDeaths.length, "exact, from the death list");
    win.classList.add("on");
  }
  (function(){
    var c = document.getElementById("xClose"), w = document.getElementById("xwin");
    if (c) c.addEventListener("click", function(){ if (w) w.classList.remove("on"); });
    if (w) w.addEventListener("click", function(ev){ if (ev.target === w) w.classList.remove("on"); });
    document.addEventListener("keydown", function(ev){
      if (ev.key === "Escape" && w && w.classList.contains("on")) w.classList.remove("on");
    });
  })();
  document.addEventListener("click", function(ev){
    var t = ev.target;
    if (!t || !t.closest) return;
    var keep = t.closest("#pvKeep");
    if (keep){ ev.stopPropagation(); keepToggle(playerAt(Number(keep.getAttribute("data-i")))); return; }
    var more = t.closest("#pvMore");
    if (more){ ev.stopPropagation(); openExtras(playerAt(Number(more.getAttribute("data-i")))); return; }
    var un = t.closest("#sxKeep .unkeep");
    if (un){
      var list = keepLoad().filter(function(x){ return String(x.a) !== String(un.getAttribute("data-a")); });
      keepSave(list); renderSeason(); return;
    }
  });

  /* ---------------- the player's own page ---------------- */
  function dRow(t, who, extra, seekTo2){
    return '<div class="drow" data-t="' + (Number(t) || 0) + '"' +
      (seekTo2 ? ' data-tx="' + esc(String(seekTo2)) + '"' : "") +
      '><span class="t">' + fmt(t) + "</span><span class=\"tx\">" + who + "</span>" +
      (extra ? '<span class="ttk">' + extra + "</span>" : "") + "</div>";
  }
  function renderDossier(){
    var p = defaultPlayer();
    var head = document.getElementById("pvHead");
    if (!head) return;
    /* THE PLAYER PANEL WEARS ITS SIDE. Nothing on this panel carried a team before — the team appeared as text in the
       header and nowhere else — so the wash in replay.css had no class to hang on. One word, set here rather than in the
       markup, because the markup has no player and a guess in static HTML would be a rule that lies on first paint. */
    var panel = document.getElementById("pvPlayer");
    if (panel) panel.className = "panev" + (p ? (Number(p.team) === 2 ? " t2" : " t1") : "");
    if (!p){
      head.innerHTML = '<div class="dempty">no match loaded</div>';
      ["pvTiles", "pvDeaths", "pvKills", "pvFarm", "pvDmg", "pvKit", "pvPick"].forEach(function(id){
        var el = document.getElementById(id); if (el) el.innerHTML = "";
      });
      return;
    }
    var t = clockT, kda = kdaAt(p, t), worth = worthAt(p, t), lvl = levelAt(p, t), nm = nameOf(p);
    /* THE PERSON, THEN HIS HERO. The head used to lead with the hero and bury the player's name in a caption; it now
       reads "Greamos as Lash", with the Steam account beside it, because the dossier is about a person who played a
       hero, not about the hero. A player whose name has not resolved says so instead of showing the hero twice. */
    head.innerHTML = '<div class="dhead">' + avatar(p) +
      '<div class="id"><b>' + esc(nm || p.name) + "</b>" +
      '<span class="as">' + (nm ? "as " + esc(p.name) : "hero " + esc(p.name)) + "</span>" +
      '<span class="acctline">' + (p.account ? steamChip(p.account) + " " + esc(String(p.account))
        : "no account id in the record") + " \u00b7 " +
      esc(teamLabel(p.team)) + " \u00b7 slot " + esc(String(p.slot)) + "</span>" +
      '<span class="acctline" title="' + esc(cardTitle(p, t)) + '">' + esc(kdaText(kda)) + " \u00b7 " +
      (worth === null ? "\u2014" : thousands(worth)) + " souls</span></div>" +
      '<div class="lvl">level<b>' + (lvl || "\u2014") + "</b></div>" + mvpTag(p) + marksOf(p) +
      '<button class="mini keep" id="pvKeep" data-i="' + p.i + '">keep</button>' +
      '<button class="mini" id="pvMore" data-i="' + p.i + '">more</button>' + "</div>";
    // the picker: twelve portraits, so the page can be read for any player without going back to the map
    var pick = document.getElementById("pvPick");
    if (pick){
      pick.innerHTML = players.slice().sort(function(a, b){ return (a.team - b.team) || (a.slot - b.slot); })
        .map(function(q){
          return '<button data-i="' + q.i + '" class="' + (q.i === p.i ? "on" : "") + '" title="' +
            esc(q.name + (nameOf(q) ? " \u00b7 " + nameOf(q) : "")) + '">' + avatar(q) + "<b>" + esc(q.name) + "</b>" +
          (teamMvps()[q.team] === q.i ? '<i class="mvp" title="best of ' + esc(teamLabel(q.team)) + '">\u2605</i>' : "") +
          "</button>";
        }).join("");
    }
    var s = sampleAt(p, t), farm = farmAt(p, t), ds = damageSplit(p, t);
    var tiles = [
      ["souls", worth === null ? "\u2014" : thousands(worth), "net worth at the clock"],
      ["souls / min", (worth === null || !(t > 60)) ? "\u2014" : thousands(Math.round(worth / (t / 60))), "souls per minute"],
      ["kills", kda.k, "kills by " + fmt(t)],
      ["deaths", kda.d, "deaths by " + fmt(t)],
      ["assists", kda.a === null ? "\u2014" : kda.a, "as of the latest sample"],
      ["lvl", lvl || "\u2014", "level"],
      ["lh", s ? thousands(Number(s.creep_kills) || 0) : "\u2014", "lane creep kills"],
      ["dn", s ? thousands(Number(s.denies) || 0) : "\u2014", "denies"],
      ["dmg", s ? thousands(Number(s.player_damage) || 0) : "\u2014", "player damage"],
      ["taken", s ? thousands(Number(s.player_damage_taken) || 0) : "\u2014", "damage taken"],
      ["heal", s ? thousands(Number(s.player_healing) || 0) : "\u2014", "player healing"],
      ["mit", s ? thousands(Number(s.damage_mitigated) || 0) : "\u2014", "damage mitigated"]
    ];
    var host = document.getElementById("pvTiles");
    if (host){
      host.innerHTML = tiles.map(function(x){
        return '<div class="tile" data-k="' + x[0] + '"><span>' + x[0] + "</span><b>" + esc(String(x[1])) +
          "</b><i>" + esc(x[2]) + "</i></div>";
      }).join("");
    }
    // deaths and kills, each row a seek; a death also says how long it took and who got it
    var mineD = deaths.filter(function(d){ return d.slot === p.slot; });
    var mineK = deaths.filter(function(d){ return d.killer === p.slot; });
    var dh = document.getElementById("pvDeaths");
    if (dh){
      dh.innerHTML = mineD.length ? mineD.map(function(d){
        return dRow(d.t, "killed by <b>" + esc(d.kName || "unknown") + "</b>",
          (Math.abs(d.ttk) > 0 ? Math.abs(d.ttk).toFixed(1) + "s" : "") , d.t);
      }).join("") : '<div class="dempty">no deaths in this record</div>';
      Array.prototype.forEach.call(dh.querySelectorAll(".drow"), function(row){
        row.addEventListener("click", function(){
          var d = mineD.filter(function(x){ return x.t === Number(row.getAttribute("data-t")); })[0];
          seekTo(Number(row.getAttribute("data-t")));
          if (d) pingAt(d.u, d.v, "var(--bad)");
        });
      });
    }
    var kh = document.getElementById("pvKills");
    if (kh){
      kh.innerHTML = mineK.length ? mineK.map(function(d){
        return dRow(d.t, "killed <b>" + esc(d.vName || "unknown") + "</b>",
          Math.abs(d.ttk) > 0 ? Math.abs(d.ttk).toFixed(1) + "s" : "", d.t);
      }).join("") : '<div class="dempty">no kills in this record</div>';
      Array.prototype.forEach.call(kh.querySelectorAll(".drow"), function(row){
        row.addEventListener("click", function(){
          var d = mineK.filter(function(x){ return x.t === Number(row.getAttribute("data-t")); })[0];
          seekTo(Number(row.getAttribute("data-t")));
          if (d) pingAt(d.u, d.v, "var(--amber)");
        });
      });
    }
    var fh = document.getElementById("pvFarm");
    if (fh){
      fh.innerHTML = farm && farm.parts.length
        ? stackBar(farm.parts, "souls") + '<div style="margin-top:7px">' + farm.parts.map(function(x){
            return '<div class="drow"><span class="tx">' + esc(x.label) + '</span><span class="ttk">' +
              thousands(x.v) + "</span></div>";
          }).join("") + "</div>"
        : '<div class="dempty">no stats row at or before ' + fmt(t) + "</div>";
      var cap = document.getElementById("pvFarmCap");
      if (cap) cap.textContent = farm ? "at " + fmt(t) + " \u00b7 named counters " + thousands(farm.sum) +
        " of " + (farm.net === null ? "\u2014" : thousands(farm.net)) : "";
    }
    var gh = document.getElementById("pvDmg");
    if (gh){
      if (ds){
        var parts = [
          { label: "bullet", v: ds.bullet, colour: "#E8920C" },
          { label: "headshot", v: ds.headshot, colour: "#FFED79" },
          { label: "melee", v: ds.melee, colour: "#AEAA94" },
          { label: "ability", v: ds.ability, colour: "#CE90FF" }
        ].filter(function(x){ return x.v > 0; });
        gh.innerHTML = stackBar(parts, "damage") + '<div style="margin-top:7px">' + parts.map(function(x){
          return '<div class="drow"><span class="tx">' + x.label + '</span><span class="ttk">' +
            thousands(Math.round(x.v)) + "</span></div>";
        }).join("") + (ds.top && ds.top.length ? '<div class="drow"><span class="tx">biggest sources: ' +
          ds.top.map(function(x){ return esc(x.name) + " " + thousands(Math.round(x.v)); }).join(", ") +
          "</span></div>" : "") + "</div>";
        var dcap = document.getElementById("pvDmgCap");
        if (dcap) dcap.textContent = "sample at " + fmt(ds.sampleT);
      } else {
        gh.innerHTML = '<div class="dempty">no damage sample at or before ' + fmt(t) + "</div>";
      }
    }
    var kit = document.getElementById("pvKit");
    if (kit){
      kit.innerHTML = '<div class="dkit">' + (kitIcons(p, DURATION, "b") || "") + "</div>" +
        '<div class="dkit" style="opacity:.8">' + (kitIcons(p, DURATION, "ab") || "") + "</div>";
      var kcap = document.getElementById("pvKitCap");
      if (kcap) kcap.textContent = "final build \u00b7 " + kitTitle(p, "b").split(" \u00b7 ").length + " items";
      paintDossierClock();
    }
    Array.prototype.forEach.call(document.querySelectorAll("#pvPick button"), function(b){
      b.classList.toggle("on", Number(b.getAttribute("data-i")) === p.i);
    });
    seasonRender();
    // one batched ask for the twelve on screen, so every Steam mark on this page can become a face
    ensureAvatars(players.map(function(q){ return q.account; }));
  }
  function paintDossierClock(){
    var p = defaultPlayer();
    if (!p) return;
    var t = clockT, kda = kdaAt(p, t), worth = worthAt(p, t), s = sampleAt(p, t);
    var vals = {
      souls: worth === null ? "\u2014" : thousands(worth),
      spm: (worth === null || !(t > 60)) ? "\u2014" : thousands(Math.round(worth / (t / 60))),
      kills: String(kda.k), deaths: String(kda.d), assists: kda.a === null ? "\u2014" : String(kda.a),
      lvl: String(levelAt(p, t) || "\u2014"),
      lh: s ? thousands(Number(s.creep_kills) || 0) : "\u2014",
      dn: s ? thousands(Number(s.denies) || 0) : "\u2014",
      dmg: s ? thousands(Number(s.player_damage) || 0) : "\u2014",
      taken: s ? thousands(Number(s.player_damage_taken) || 0) : "\u2014",
      heal: s ? thousands(Number(s.player_healing) || 0) : "\u2014",
      mit: s ? thousands(Number(s.damage_mitigated) || 0) : "\u2014"
    };
    Array.prototype.forEach.call(document.querySelectorAll("#pvTiles .tile"), function(el){
      var b = el.querySelector("b"), k = el.getAttribute("data-k");
      if (b && k in vals) setText(b, vals[k]);
    });
    Array.prototype.forEach.call(document.querySelectorAll("#pvDeaths .drow, #pvKills .drow"), function(row){
      row.classList.toggle("off", Number(row.getAttribute("data-t")) > t);
      row.style.opacity = Number(row.getAttribute("data-t")) > t ? ".38" : "";
    });
  }

  /* ---------------- player vs player ----------------
     Two players, one row per stat, the longer bar wins, and the timeline under the panel draws the gap between the
     two of them instead of the team lead. Everything is read at the playhead like the rest of the page. */
  var VS_ROWS = [
    { k: "net", l: "souls" }, { k: "spm", l: "souls / min" }, { k: "k", l: "kills" }, { k: "d", l: "deaths" },
    { k: "a", l: "assists" }, { k: "lvl", l: "level" }, { k: "lh", l: "last hits" }, { k: "dn", l: "denies" },
    { k: "dmg", l: "damage" }, { k: "taken", l: "taken" }, { k: "heal", l: "healing" }, { k: "mit", l: "mitigated" }
  ];
  function vsNum(p, k, t){    if (!p) return -1;
    var s = sampleAt(p, t), kda = kdaAt(p, t), w = worthAt(p, t);
    if (k === "net") return w === null ? -1 : w;
    if (k === "spm") return (w === null || !(t > 60)) ? -1 : w / (t / 60);
    if (k === "k") return kda.k;
    if (k === "d") return kda.d;
    if (k === "a") return kda.a === null ? -1 : kda.a;
    if (k === "lvl") return levelAt(p, t) || -1;
    if (!s) return -1;
    if (k === "lh") return Number(s.creep_kills) || 0;
    if (k === "dn") return Number(s.denies) || 0;
    if (k === "dmg") return Number(s.player_damage) || 0;
    if (k === "taken") return Number(s.player_damage_taken) || 0;
    if (k === "heal") return Number(s.player_healing) || 0;
    if (k === "mit") return Number(s.damage_mitigated) || 0;
    return 0;
  }
  /* THE SECOND SLOT IS A FAIR FIGHT, NOT A FIXTURE. With you in the first slot the obvious opponent is the player in
     the same slot on the other team, but the interesting one is whoever is closest to you on souls right now - so the
     enemy within the nearest few by net worth is picked, and the pick is seeded on the match and on you so it does not
     jump to a different name every time the panel repaints. */
  function closeEnemy(a){
    if (!a) return null;
    var mine = worthAt(a, clockT) || 0;
    var rivals = players.filter(function(q){ return q.team !== a.team; })
      .map(function(q){ return { p: q, gap: Math.abs((worthAt(q, clockT) || 0) - mine) }; })
      .sort(function(x, y){ return x.gap - y.gap; });
    if (!rivals.length) return null;
    var pool = rivals.slice(0, Math.min(3, rivals.length));
    var seed = String(MATCH.id || "") + ":" + a.i;
    var h = 0;
    for (var i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 9973;
    return pool[h % pool.length].p;
  }
  function vsPair(){
    if (!players.length) return { a: null, b: null };
    var a = playerAt(VS.a), b = playerAt(VS.b);
    if (!a) a = (YOU !== null && playerAt(YOU)) || playerAt(sel) || defaultPlayer();
    if (!b || (a && b.i === a.i)) b = closeEnemy(a) || oppositeOf(a);
    if (!b) b = players.filter(function(q){ return a && q.team !== a.team; })[0] || null;
    if (a){ VS.a = a.i; }
    VS.b = b ? b.i : null;
    return { a: a, b: b };
  }
  function pickButtons(list, side, chosen){
    return list.map(function(q){
      return '<button data-side="' + side + '" data-i="' + q.i + '" class="' + (chosen === q.i ? "on" : "") +
        '" title="' + esc(q.name + (nameOf(q) ? " \u00b7 " + nameOf(q) : "")) + '">' + avatar(q) + "<b>" +
        esc(q.name) + "</b></button>";
    }).join("");
  }
  function renderVS(){
    var host = document.getElementById("vsPick");
    if (!host) return;
    var pair = vsPair(), a = pair.a, b = pair.b;
    var wa = a ? (worthAt(a, clockT) || 0) : 0, wb = b ? (worthAt(b, clockT) || 0) : 0;
    function sideBox(p, side, cls){
      var ahead = side === "a" ? wa > wb : wb > wa;
      if (!p) return '<div class="vsside" data-side="' + side + '"><div class="who"><b>pick a player</b>' +
        '<span>' + cls + "</span></div></div>";
      return '<div class="vsside ' + side + (sel === p.i ? " on" : "") + (Number(p.team) === 2 ? " t2" : " t1") + '" data-side="' + side +
        '" data-i="' + p.i + '">' + avatar(p) + '<div class="who"><b>' + esc(p.name) + youBadge(p.account) + "</b><span>" +
        esc(teamLabel(p.team)) + (nameOf(p) ? " \u00b7 " + esc(nameOf(p)) : "") + '</span></div>' +
        '<div class="souls' + (ahead ? " win" : "") + '">' +
        (worthAt(p, clockT) === null ? "\u2014" : thousands(worthAt(p, clockT))) + "</div></div>";
    }
    var t1 = players.filter(function(q){ return q.team === 1; }).sort(function(x, y){ return x.slot - y.slot; });
    var t2 = players.filter(function(q){ return q.team === 2; }).sort(function(x, y){ return x.slot - y.slot; });
    host.innerHTML = '<div class="vscards">' + sideBox(a, "a", "left") + sideBox(b, "b", "right") + "</div>" +
      '<div class="vschips"><span class="grp dpicks t1">' + pickButtons(t1, "a", a ? a.i : null) + "</span>" +
      '<i class="vsdiv"></i><span class="grp dpicks t2">' + pickButtons(t2, "b", b ? b.i : null) + "</span></div>";
    var rows = document.getElementById("vsRows");
    if (!rows) return;
    if (!a || !b){
      rows.innerHTML = '<div class="dempty">two players are needed for a comparison</div>';
      return;
    }
    /* WHOSE COLOUR A BAR WEARS. The fills used to be keyed to the SIDE of the panel — a on the left, b on the right —
       while `vsPair()` puts YOU on side a. So a player on The Archmother got a sapphire card on the left and an amber bar
       inside it: the panel said one team and the ink said the other. Each bar now carries the TEAM of the player it is
       drawing (`ta`/`tb`, derived here from the two players), and replay.css fills by that class instead of by side. */
    var ta = a && Number(a.team) === 2 ? "t2" : "t1";
    var tb = b && Number(b.team) === 2 ? "t2" : "t1";
    rows.innerHTML = '<div class="vsbody">' + VS_ROWS.map(function(r){
        /* NUMBER, BAR, LABEL, BAR, NUMBER. The two fills start at the label and run outward, so what the eye compares
           is a pair of bars sitting next to each other instead of two bars at opposite ends of the panel. */
        return '<div class="vsrow" data-k="' + r.k + '">' +
          '<span class="n a ' + ta + '"></span><span class="bar a ' + ta + '"><i></i></span>' +
          '<span class="lbl">' + r.l + "</span>" +
          '<span class="bar b ' + tb + '"><i></i></span><span class="n b ' + tb + '"></span></div>';
      }).join("") +
      '<div class="vssum"><span class="a"><b class="na"></b></span>' +
      '<span class="lbl">rows led</span><span class="b"><b class="nb"></b></span></div></div>';
    paintVSClock();
    paintVsMode();
  }
  function paintVSClock(){
    var rows = document.getElementById("vsRows");
    if (!rows || !MATCH.loaded) return;
    var pair = vsPair(), a = pair.a, b = pair.b;
    if (!a || !b) return;
    var t = clockT, won = { a: 0, b: 0 };
    Array.prototype.forEach.call(rows.querySelectorAll(".vsrow"), function(row){
      var k = row.getAttribute("data-k");
      var va = vsSideVal("a", k, t), vb = vsSideVal("b", k, t);
      var max = Math.max(va, vb);
      var na = row.querySelector(".n.a"), nb = row.querySelector(".n.b");
      var ba = row.querySelector(".bar.a i"), bb = row.querySelector(".bar.b i");
      var fmtV = function(v){
        if (v < 0) return "\u2014";
        return k === "spm" ? thousands(Math.round(v)) : thousands(Math.round(v));
      };
      if (na) na.textContent = fmtV(va);
      if (nb) nb.textContent = fmtV(vb);
      if (na) na.classList.toggle("win", va > vb);
      if (nb) nb.classList.toggle("win", vb > va);
      var sa = row.querySelector(".bar.a"), sb = row.querySelector(".bar.b");
      if (sa) sa.classList.toggle("win", va > vb);
      if (sb) sb.classList.toggle("win", vb > va);
      /* A TUG OF WAR, NOT TWO RACES. Scaled against the pair, the two bars always add up to the full width, so the
         gap IS the comparison at every moment - at 363 against 439 the reader sees 45/55 instead of two bars that both
         look full because the maximum early in a match is a few hundred souls. */
      var sum = Math.max(0, va) + Math.max(0, vb), has = sum > 0;
      if (ba) ba.style.width = has ? ((Math.max(0, va) / sum) * 100).toFixed(1) + "%" : "0%";
      if (bb) bb.style.width = has ? ((Math.max(0, vb) / sum) * 100).toFixed(1) + "%" : "0%";
      row.classList.toggle("nodata", !has);
      if (va > vb) won.a++; else if (vb > va) won.b++;
    });
    /* THE CARDS READ THE SAME CLOCK AS THE ROWS. They used to be written only when the panel was rebuilt, so a match
       that had moved on showed one pair of figures in the cards and another in the rows underneath them. */
    var wA = worthAt(a, t), wB = worthAt(b, t);
    Array.prototype.forEach.call(document.querySelectorAll("#vsPick .vsside"), function(card){
      var p = playerAt(card.getAttribute("data-i"));
      if (!p) return;
      var el = card.querySelector(".souls"), w = worthAt(p, t);
      var other = card.getAttribute("data-side") === "a" ? wB : wA;
      if (el) setText(el, w === null ? "\u2014" : thousands(w));
      if (el) el.classList.toggle("win", w !== null && other !== null && w > other);
    });
    var na2 = rows.querySelector(".vssum .na"), nb2 = rows.querySelector(".vssum .nb");
    if (na2) na2.textContent = won.a + " / " + VS_ROWS.length;
    if (nb2) nb2.textContent = won.b + " / " + VS_ROWS.length;
  }

  /* One delegated listener for everything the new panels draw, so a rebuilt panel never leaves a dead button behind:
     the target is looked up at click time, exactly like the view switch. */
  document.addEventListener("click", function(ev){
    var t = ev.target;
    if (!t || !t.closest) return;
    var th = t.closest(".sbt thead th[data-sk]");
    if (th){
      var k = th.getAttribute("data-sk");
      if (SB.key === k) SB.dir = -SB.dir;
      else { SB.key = k; SB.dir = (k === "hero" || k === "dn" || k === "deaths") ? 1 : -1; }
      renderTable();          // which calls sbHead, which comes back through sbMenu: the menu never lags the table
      return;
    }
    var seekBtn = t.closest(".sbt .seek");
    if (seekBtn){ ev.stopPropagation(); seekNextDeath(Number(seekBtn.getAttribute("data-seek"))); return; }
    var tr = t.closest(".sbt tbody tr");
    if (tr){ focusSet(Number(tr.getAttribute("data-i"))); return; }
    var pick = t.closest(".dpicks button");
    if (pick){
      var i = Number(pick.getAttribute("data-i")), side = pick.getAttribute("data-side");
      if (side === "a") VS.a = i; else if (side === "b") VS.b = i;
      if (side) renderVS();
      focusSet(i);
      return;
    }
    var vside = t.closest(".vsside[data-i]");
    if (vside){ focusSet(Number(vside.getAttribute("data-i"))); return; }
  });

  function winnerTeam(){
    var w = Number(MI && MI.winning_team);
    if (!isFinite(w) || MI.winning_team === null || MI.winning_team === undefined) return 0;
    return w === 0 ? 1 : w === 1 ? 2 : 0;
  }
  /* ---------------- the board reads the clock ----------------
     Everything on the board is a value AT clockT, not a total for the match. Three sources, kept apart on purpose:
       - kills and deaths come from `deaths`, one entry per death carrying the killer's slot: exact to the second;
       - assists, damage, healing and level come from `stats[]`, the record's ~3-minute samples, so the nearest
         sample at or before clockT is used and the card's title says exactly that;
       - souls are `stats[].net_worth` interpolated by worthAt, the same helper the band's blocks read.
     Nothing is invented: before the first sample the sampled fields read an em dash rather than 0, and at the end of
     the clock every one of them lands on the record's own last row, so the board's last state IS the scoreboard. */
  /* A NUMBER THE DOCUMENT DOES NOT CARRY IS `null`, NEVER ZERO. A zero is a figure the record never said, and on this
     page it is indistinguishable from a real one. */
  function fig(v){ return typeof v === "number" && isFinite(v) ? v : null; }

  /* A RECORD WITH NO PER-TIME SERIES IS A BOARD, NOT A BROKEN BAND.
     The provider's metadata carries `stats[]` — a ~3-minute series of {time_stamp_s, net_worth, level, ...} — and every
     accessor below answers out of it. A document rebuilt from the game's own post-game screen does not carry one: the
     screen publishes the match's finals, and the graph publishes the series one hover at a time. So a match drawn from
     the game used to come out as twelve rows of "0 / 0 / —" beside a scoreboard the game was showing in full.

     Nothing is interpolated to fix that. When there is no series, the figures the document DOES carry are the match's
     own finals, and at the end of the match the clock is asking about exactly those — so they are the answer, and
     `finalOnly()` is how a caller knows to say where they came from. Souls per minute, rows led and souls by source stay
     empty in that case, because those are properties of a series and there is not one. */
  function finalOnly(p){ return !(p.stats && p.stats.length); }

  function sampleAt(p, t){
    var rows = p.stats || [], best = null, bestT = -Infinity;
    for (var i = 0; i < rows.length; i++){
      var r = rows[i], ts = r ? Number(r.time_stamp_s) : NaN;
      if (!isFinite(ts) || ts > t || ts < bestT) continue;
      best = r; bestT = ts;
    }
    return best;
  }
  function kdaAt(p, t){
    // No series and no death feed: k/d cannot be counted from events that are not there, and the record's own finals
    // are the only truthful answer. With a series this is unchanged, because then the events exist.
    if (finalOnly(p) && !deaths.length) return { k: p.k, d: p.d, a: p.a, final: true };
    var s = sampleAt(p, t);
    /* A SERIES WITHOUT A DEATH FEED IS STILL A RECORD OF THE COUNTERS. A match rebuilt from its replay has the board's
       own cumulative kills, deaths and assists every five seconds and no feed that names a killer, so counting events
       would answer 0 / 0 for every player all match. The feed wins whenever it exists — it is second-exact where a
       sample is up to one step stale — and the sample is what answers when it does not. */
    if (!deaths.length && s && isFinite(+s.kills) && isFinite(+s.deaths)){
      return { k: +s.kills, d: +s.deaths, a: isFinite(+s.assists) ? +s.assists : null };
    }
    var k = 0, d = 0;
    for (var i = 0; i < deaths.length; i++){
      var dd = deaths[i];
      if (dd.t > t) continue;
      if (dd.killer === p.slot) k++;
      if (dd.slot === p.slot) d++;
    }
    return { k: k, d: d, a: s && isFinite(+s.assists) ? +s.assists : null };
  }
  function teamKillsAt(team, t){
    // The same rule as kdaAt: the feed when there is one, the board's own counters when there is not.
    if (!deaths.length && players.length){
      var total = 0, known = false;
      players.forEach(function(p){
        if (p.team !== team) return;
        var s = sampleAt(p, t);
        if (s && isFinite(+s.kills)){ total += +s.kills; known = true; }
      });
      if (known) return total;
    }
    var n = 0;
    for (var i = 0; i < deaths.length; i++) if (deaths[i].t <= t && deaths[i].kTeam === team) n++;
    return n;
  }
  function worthSum(list, t){
    var w = 0, known = 0;
    list.forEach(function(p){ var v = worthAt(p, t); if (v === null) return; w += v; known++; });
    return { w: w, known: known };
  }
  function sampleBits(s, p){
    // A board-only record has no sample and still has damage, healing and damage taken: the match's own finals. The
    // three bits keep the sample's order so a row reads the same either way, and each is `null` when the document does
    // not carry it, which is why they are tested one by one rather than assumed.
    if (!s && p && finalOnly(p)){
      var own = [];
      if (p.dmg !== null) own.push(thousands(p.dmg) + " dmg");
      if (p.heal !== null) own.push(thousands(p.heal) + " heal");
      if (p.taken !== null) own.push(thousands(p.taken) + " taken");
      return own;
    }
    var bits = [];
    if (!s) return bits;
    if (isFinite(+s.player_damage)) bits.push(thousands(+s.player_damage) + " dmg");
    if (isFinite(+s.player_healing)) bits.push(thousands(+s.player_healing) + " heal");
    if (isFinite(+s.player_damage_taken)) bits.push(thousands(+s.player_damage_taken) + " taken");
    return bits;
  }
  function levelAt(p, t){
    // The screen does not publish a level, so a board-only record has none: 0 is "not known here" and the row prints
    // nothing for it rather than "LV 0".
    if (finalOnly(p)) return 0;
    var s = sampleAt(p, t);
    return s && isFinite(+s.level) ? +s.level : 0;
  }
  /* THE BUILD AND THE ABILITIES ARE TWO ROWS, the way the game's own screen draws them. Measured on match 153386736,
     players[].items holds 229 entries of type "upgrade" and 188 of type "ability" — ability upgrades are purchases too,
     with their own game_time_s — so one purchase-ordered row reads as "nothing but abilities". Split by type:
       BUILD      type "upgrade" (and "weapon" if it ever appears) — the item build, primary row, 15px icons;
       ABILITIES  type "ability" — a second, smaller row (13px), dimmed more, same titles.
     An id the table cannot type is drawn with the build, which is where it was before the split. */
  function kitKind(it){
    var known = itemKnown(it);
    var kind = known && known.type ? known.type : "";
    return kind === "ability" ? "ab" : "b";
  }
  /* ONE LOOKUP FOR BOTH ITEM SHAPES. A record row names its item by numeric id; a v4 board row may name it by
     image-name stem instead, and the stem resolves through ITEM_BY_STEM — built in absorbItems from the provider's
     item list when that lands — to the same entry, whose numeric id then finds the same-origin art. Declared right
     after kitKind on purpose: the test harnesses concatenate their slices into one function body, and a declaration
     inside the sliced region hoists for every slice that calls it. */
  function itemKnown(it){
    if (!it) return null;
    if (it.item_id !== undefined && it.item_id !== null) return ITEM_BY_ID[it.item_id] || null;
    if (it.stem) return ITEM_BY_STEM[String(it.stem).toLowerCase()] || null;
    return null;
  }
  /* The whole of one row, in that row's title: every item, when it was bought, when it was sold. */
  function kitTitle(p, kind){
    return (p.items || []).filter(function(it){ return kitKind(it) === kind; }).map(function(it){
      var known = itemKnown(it);
      var sold = (Number(it.sold_time_s) || 0) > 0;
      return (known ? known.name : (it.stem ? String(it.stem) : "item " + it.item_id)) + " @ " + fmt(Number(it.game_time_s) || 0) +
        (sold ? " (sold " + fmt(Number(it.sold_time_s)) + ")" : "");
    }).join(" \u00b7 ");
  }
  /* A FAILED MASK IS SILENT. The item art is not an <img>: it is a CSS mask on an <i>, so the fetch belongs to the
     style engine, fires no error event on the element, and a 404 leaves exactly the box an item with no art leaves.
     So each URL is probed once as an Image; a URL that comes back bad is drawn as the item's first letter in the
     row's own placeholder box, which a slot that is merely empty never shows. The probe starts on first use, the
     answer is remembered for the page, and the rows are repainted in place when it arrives. */
  var ICON_FAILED = {}, ICON_ASKED = {};
  function iconFailed(url){
    if (!url) return false;
    if (ICON_FAILED[url] === true) return true;
    if (ICON_ASKED[url]) return false;      // still in flight: draw the mask, repaint if it comes back bad
    ICON_ASKED[url] = true;
    var probe = new Image();
    probe.onerror = function(){ ICON_FAILED[url] = true; repaintKits(); };
    probe.src = url;
    return false;
  }
  /* Same class and the same box as the no-art slot, so no new styling is needed for it: the letter is the only
     difference, and it is what makes a server that stopped serving art look different from a purchase not made yet. */
  function kitPh(sold, title, letter){
    return '<span class="ph' + (sold ? " sold" : "") + '" title="' + esc(title) + '" style="display:flex;' +
      "align-items:center;justify-content:center;font-family:var(--f-block);font-size:8px;line-height:1;color:var(--ink44)\">" +
      esc(letter) + "</span>";
  }
  /* Only the cards' item rows are rebuilt, never the board: a repaint that redrew the board would reset the panels'
     scroll position for an icon that failed somewhere off screen. The dossier's own kit row (`#pvKit`, the final build)
     is drawn by the same function, so it is repainted here too — it used to be left with whatever it was painted with
     before an icon failed, which on the Player tab is a row of empty boxes for a file that was never there. */
  function repaintKits(){
    if (VIEW === "player"){ try { renderDossier(); } catch (e) { /* the pane is gone: nothing to repaint */ } return; }
    if (VIEW !== "board" || BVIEW !== "items") return;
    players.forEach(function(p){
      var el = p._el;
      if (!el || !el.kit) return;
      el.sig = buildSig(p, clockT);
      el.kit.innerHTML = kitFill(p, clockT);
    });
  }
  /* One row AS OWNED at clockT: something bought later is not on the card yet, and something sold by then stays on it,
     dimmed, because it was part of the build and the record says when it left. At the end of the clock this is the
     final row the card has always shown. */
  /* A SLOT IS AN <img> WHEN THE PAGE HAS THE FILE, AND A MASK ONLY WHEN IT DOES NOT.
     The game's own icon for an item is a white mask that the client paints in the item's shop colour, and the provider
     still serves that mask — which is why a build row was drawn as a CSS mask over an inline background. A mask is the
     one picture in this page with no element to fail on: a 404, a refused image or a mask the renderer does not apply
     all paint *nothing*, silently, which is exactly the empty box the owner reported, and the page's own `onerror`
     reporter cannot see it because there is no element to report. So the art beside the page (`assets/item_icons.json`,
     written once from the game install with the slot's colour already in the file) is drawn as a real <img>: it has
     intrinsic size, it paints anywhere, its `iconFailed` probe covers a missing file, and it is same-origin so there is
     no second origin in the path at all. An id with no local file keeps the old mask, unchanged. */
  function kitIcons(p, t, kind){
    var items = p.items || [], out = [];
    for (var i = 0; i < items.length && out.length < 14; i++){
      var it = items[i], bought = Number(it.game_time_s) || 0;
      if (bought > t) continue;
      if (kitKind(it) !== kind) continue;
      var soldAt = Number(it.sold_time_s) || 0;
      var sold = soldAt > 0 && soldAt <= t;
      var known = itemKnown(it);
      var title = (known ? known.name : (it.stem ? String(it.stem) : "item " + it.item_id)) + " \u00b7 bought " + fmt(bought) +
        (soldAt > 0 ? " \u00b7 sold " + fmt(soldAt) : "");
      /* the same-origin art is keyed by numeric id, so a stem reaches it through the entry the provider's list gave
         the stem — entry.id -> itemLocal(id); a numeric row asks itemLocal directly, as it always did */
      var local = (it.item_id !== undefined && it.item_id !== null)
        ? itemLocal(it.item_id)
        : (known && known.id !== undefined && known.id !== null ? itemLocal(known.id) : "");
      if (local && !iconFailed(local)){
        out.push('<img class="it' + (sold ? " sold" : "") + '" src="' + esc(local) + '" alt="" title="' +
          esc(title) + '">');
      } else if (local){
        // the manifest lists this id and the file did not arrive: the same lettered box a failed mask gets
        out.push(kitPh(sold, title, String((known && known.name) || "?").charAt(0).toUpperCase()));
      } else if (known && known.icon && !iconFailed(known.icon)){
        out.push('<i class="it' + (sold ? " sold" : "") + '" title="' + esc(title) + '" style="background:' +
          esc(known.tint || "rgba(255,239,215,.72)") + ";-webkit-mask-image:url(" + esc(known.icon) +
          ");mask-image:url(" + esc(known.icon) + ')"></i>');
      } else if (known && known.icon){
        // the table knows this item and the file did not arrive: the slot keeps its size and carries the item's
        // first letter, so it cannot be read as a purchase that has not happened yet
        out.push(kitPh(sold, title, String(known.name || "?").charAt(0).toUpperCase()));
      } else if (it.stem){
        /* A STEM THAT RESOLVED TO NOTHING — or to an entry with no art — still draws the lettered box, the same box
           a failed mask gets, so an item the tables do not know cannot be read as a slot that was never bought. */
        out.push(kitPh(sold, title, String((known && known.name) || it.stem).charAt(0).toUpperCase()));
      } else {
        out.push('<span class="ph' + (sold ? " sold" : "") + '" title="' + esc(title) + '"></span>');
      }
    }
    return out.join("");
  }
  /* The row is drawn even when it is empty: a card with one purchase would otherwise be two lines shorter than its
     neighbours, and the icon rows would step up and down the panel instead of lining up across it. What it says when
     it is empty is the whole point of the row: at a playhead before the first purchase there are no slots to draw, and
     a run of empty boxes for that reads as art that failed to load. One muted label in the row's own place says which
     of the two it is, and it says it per row, because the build row and the ability row fill at different clocks. */
  function kitRow(p, t, kind, label){
    var icons = kitIcons(p, t, kind);
    return '<span class="krow ' + kind + '"><b>' + label + "</b>" +
      '<span class="bk" title="' + esc(kitTitle(p, kind) || "nothing bought") + '">' +
      (icons || '<span class="none">' + (kind === "ab" ? "no abilities yet" : "no purchases yet") + "</span>") +
      "</span></span>";
  }
  function kitHtml(p, t){
    return kitRow(p, t, "b", "build") + kitRow(p, t, "ab", "abilities");
  }
  /* ---------------- the build, ON the scoreboard row ----------------
     THE OWNER'S WORDS: "the dmg heal taken can be a small 3 column section maybe with a logo of the game thing", and
     the build icons belong on the row rather than three presses away. The rows layout hid both the build and the mode
     lines because six players a team have to fit the panel (replay.css: `.bteam .rows .pc{grid-template-rows:auto auto}`
     and `.kit,.mode{display:none}`) — so this is not a third line. It is the SAME second line the row has always had:
     the item strip at its start, the three-column block at its end, the award chips after that, nothing wrapping, and
     the line's height fixed by CSS so a row cannot grow no matter what a player bought.
     WHAT TRUNCATES, AND IN WHAT ORDER. The item strip is the only shrinkable thing on that line: the three columns and
     the chips are `flex:0 0 auto`. The strip is right-aligned inside its own box, so when the panel is narrow the
     overflow is clipped at its START — the oldest purchase leaves first, which is the owner's rule — and the DOM cap
     below bounds how many are ever built. The block goes second (it is the point of the change); the row never wraps.
     THE PLAYER TAB IS UNTOUCHED: `#pvKit` still draws the two labelled rows at 22px through kitHtml/kitIcons, and
     `kitFill()` is what the board's rows use instead. */
  var KIT_ROW_MAX = 10;      // the worst case here is 8; the cap is the bound on DOM, not the design
  function kitStrip(p, t){
    var all = p.items || [], kept = [];
    // the LAST ten owned purchases that are the build: newest in, so the oldest is what leaves when the line is short
    for (var i = 0; i < all.length; i++){
      var it = all[i], bought = Number(it.game_time_s) || 0;
      if (bought > t) continue;
      if (kitKind(it) !== "b") continue;
      kept.push(it);
    }
    if (kept.length > KIT_ROW_MAX) kept = kept.slice(kept.length - KIT_ROW_MAX);
    // the same painter the Player tab uses, so a sold item is dimmed here for the same reason it is there
    return kitIcons({ items: kept }, t, "b");
  }
  /* One place decides which shape the board's rows want, so the first paint, the clock's rebuild and the icon-failure
     repaint cannot disagree about it. */
  function kitFill(p, t){
    return BVIEW === "items" ? kitStrip(p, t) : kitHtml(p, t);
  }
  /* THREE NUMBERS, THREE GLYPHS, FROM THE PAGE'S OWN VOCABULARY. `ICONS` above is the set the kill feed and the pane
     legends already draw (js/page.js:3878-3883): the weapon square for damage dealt, the vitality diamond for healing,
     the red target for damage taken. Nothing new is fetched and nothing new is invented — the same three marks the
     damage pane uses for the same three quantities. */
  var TRIO = [
    { k: "dmg", glyph: "weapon", label: "hero damage dealt" },
    { k: "heal", glyph: "vitality", label: "healing done" },
    { k: "taken", glyph: "kill", label: "damage taken" }
  ];
  /* THE SAME THREE FIGURES `sampleBits` PRINTS AS WORDS, read from the same source in the same order, so the row and
     its tooltip cannot drift: the sample when there is one, a board-only record's own finals when there is not. */
  function trioNums(s, p){
    if (!s && p && finalOnly(p)) return [p.dmg, p.heal, p.taken];
    if (!s) return [null, null, null];
    return [isFinite(+s.player_damage) ? +s.player_damage : null,
            isFinite(+s.player_healing) ? +s.player_healing : null,
            isFinite(+s.player_damage_taken) ? +s.player_damage_taken : null];
  }
  /* COMPACT, BECAUSE THE COLUMN IS 22px WIDE. Three full figures are 18 characters of tabular type on a line that also
     carries a build; one figure per column at three significant digits is what a glance can compare. */
  function kil(n){
    if (n === null || n === undefined || !isFinite(Number(n))) return "\u2014";
    var v = Math.round(Number(n));
    if (v < 1000) return String(v);
    var k = v / 1000;
    return (k < 10 ? (Math.round(k * 10) / 10) : Math.round(k)) + "k";
  }
  function trioSig(s, p){
    var v = trioNums(s, p);
    return v[0] + "|" + v[1] + "|" + v[2];
  }
  function trioHtml(s, p){
    var v = trioNums(s, p), out = [];
    for (var i = 0; i < TRIO.length; i++){
      var t = TRIO[i], label = t.label + ": " + (v[i] === null ? "not in this record" : thousands(v[i]));
      out.push('<span class="tk" title="' + esc(label) + '">' + ICONS[t.glyph] +
        "<b>" + esc(kil(v[i])) + "</b></span>");
    }
    return out.join("");
  }
  /* Rebuilding fourteen item images sixty times a second is not free, so the build is only re-made when the owned
     set actually changes: this is the signature of that set. */
  function buildSig(p, t){
    var parts = [];
    (p.items || []).forEach(function(it){
      var bought = Number(it.game_time_s) || 0;
      if (bought > t) return;
      var soldAt = Number(it.sold_time_s) || 0;
      parts.push((it.item_id !== undefined && it.item_id !== null ? it.item_id : it.stem) +
        (soldAt > 0 && soldAt <= t ? "s" : ""));
    });
    return parts.join(",");
  }
  /* The card's own sentence about where its numbers come from. It is long because the difference matters: kills and
     deaths are exact, assists / damage / healing / level are the record's ~3-minute samples, souls are interpolated. */
  function cardTitle(p, t){
    var s = sampleAt(p, t), kda = kdaAt(p, t), worth = worthAt(p, t), lvl = levelAt(p, t);
    var head = [p.name, lvl ? "LV " + lvl : "", kdaText(kda),
      worth === null ? "souls \u2014" : thousands(worth) + " souls"].concat(sampleBits(s, p));
    var ab = (p.abilities || []).slice().sort(function(a, b){
      return (Number(b.ability_value) || 0) - (Number(a.ability_value) || 0);
    })[0];
    if (ab && ITEM_BY_ID[ab.ability_id]){
      head.push("top ability " + ITEM_BY_ID[ab.ability_id].name + " (" + ab.ability_value + ") over the whole match");
    }
    /* WHAT `taken` IS COUNTING, when the family is where it came from. The figure on the card is the damage an ability
       accounts for — a metadata document's own scope — while the family also carries the damage nothing names (trooper,
       neutral and boss hits), which is `takenAll`. A card that printed one and meant the other would be wrong by 10-78%
       on this match, so the tooltip says which one it has and how much the other would add. */
    if (p.damageKinds && p.takenAll !== null && p.taken !== null && Number(p.takenAll) > Number(p.taken)){
      head.push("taken counts the damage an ability accounts for; " + thousands(Number(p.takenAll) - Number(p.taken)) +
        " more came from sources no ability names (the Dmg pane lists them)");
    }
    // SAY WHAT THE FIGURES ARE, because a final total read as a moment is the same lie as a zero.
    if (finalOnly(p)){
      head.push("no per-time series in this record, so souls, kills, deaths, assists, damage, healing and damage taken "
        + "are the match's own final totals; souls per minute, level, last hits and denies are not in this record at all");
    } else {
      head.push("at " + fmt(t) + ". Souls are spelled out between samples; damage, healing, level and assists are as of the latest sample at or before this time" +
        (kda.a === null ? " (no sample yet, so assists read \u2014)" : ""));
    }
    return head.join(" \u00b7 ");
  }
  /* AWARDS BY NAME. The record gives `accolade_id` and a value, which is a decoder ring, and the tooltip was printing
     every one of them: twenty-odd "accolade 9 = 33 (threshold 1)" lines in a box. The names come from the game's own
     table, fetched once and kept with the other assets; until it lands the badge just says how many there are. */
  var ACC_NAME = {};
  var accAsked = false;
  var RANK_NAME = {};
  var rankAsked = false;
  function ensureRanks(){
    if (rankAsked) return;
    rankAsked = true;
    getJSON(API + "/assets/ranks", TTL_ASSET).then(function(list){
      /* TWO SHAPES, ONE READER. The provider answers an array of tiers; the copy beside the page
         (assets/ranks.json) is an object that carries its own provenance in `src`/`badge` and the tiers under `tiers`.
         A stale cache of either shape reads the same, so this never has to guess which build wrote it. */
      var rows = Array.isArray(list) ? list : (list && Array.isArray(list.tiers) ? list.tiers : []);
      rows.forEach(function(r){
        if (!r) return;
        var nm = r.name || r.rank_name || "";
        if (!nm) return;
        [r.id, r.tier, r.display_rank, r.rank].forEach(function(k){
          if (k !== undefined && k !== null) RANK_NAME[String(k)] = nm;
        });
      });
      if (MATCH.loaded) renderActiveView();
    }).catch(function(){ /* the number still reads */ });
  }
  /* A BADGE IS A RANK AND A SUBRANK, NOT AN INDEX: the game stores ten times the rank plus the subrank, so 33 is rank
     3 subrank 3, and the tier table names rank 3 "Acolyte". The handoff left this open because the mapping was not
     documented; /v1/players/{id}/rank answers it in one call ({"badge":33,"rank":3,"subrank":3}), and badge 33 for this
     account is "Acolyte III" on every tracker that shows it. Until the table lands the number still reads, which is the
     same honesty the awards have. */
  var SUBRANK = { 1: "I", 2: "II", 3: "III", 4: "IV", 5: "V", 6: "VI" };
  function rankLabel(n){
    var b = Number(n) || 0;
    if (!b) return "unranked";
    var tier = Math.floor(b / 10), sub = b % 10;
    var nm = RANK_NAME[String(tier)] || RANK_NAME[String(b)] || "";
    if (!nm) return "rank " + b;
    // ETERNUS HAS NO HONEST SUBRANK. Its divisions are percentile cuts Valve recomputes daily, so they move without a
    // match being played; printing "Eternus IV" would claim a standing the data cannot support. The tier is the fact.
    if (tier === 11) return nm;
    return nm + (SUBRANK[sub] ? " " + SUBRANK[sub] : "");
  }
  /* A BRACKET IS TWO BADGES, AND ITS TEXT SHOULD NOT BE TWO NUMBERS. The provider filters on `min_average_badge` and
     `max_average_badge` — 31 and 36 for an Acolyte III lobby — and the page printed "badge 31-36", which is a query
     parameter shown to a reader. Inside one tier it reads "Acolyte I\u2013IV"; across two it names both ends. */
  function rankRange(lo, hi){
    var a = Number(lo) || 0, b = Number(hi) || 0;
    if (!a && !b) return "everyone";
    if (!a || !b) return rankLabel(a || b);
    if (a === b) return rankLabel(a);          // one badge is not a range
    var ta = Math.floor(a / 10), tb = Math.floor(b / 10);
    if (ta === tb && ta !== 11){
      var sa = SUBRANK[a % 10], sb = SUBRANK[b % 10];
      if (sa && sb) return (RANK_NAME[String(ta)] || "rank " + ta) + " " + sa + "\u2013" + sb;
    }
    return rankLabel(a) + " \u2013 " + rankLabel(b);
  }
  /* THE NUMBER STAYS, IN THE ONE PLACE IT IS USEFUL: a title. Every chip that used to print a bare badge prints the
     name and keeps "badge 33" in its tooltip, so a reader who knows the numbers still has them and a reader who does
     not is no longer told that their rank is thirty-three. */
  function badgeTitle(n, lead){
    var b = Number(n) || 0;
    return (lead ? lead + " \u00b7 " : "") + (b ? "the provider's badge is " + b + " (tier " + Math.floor(b / 10) +
      ", subrank " + (b % 10) + "), which is " + rankLabel(b) : "no badge in this record");
  }
  /* a small line in the page's own ink: one point per ranked match, area under it, a dot per result */
  function sparkline(points, w, h, colour){
    if (!points.length) return "";
    var lo = Math.min.apply(null, points), hi = Math.max.apply(null, points);
    var span = (hi - lo) || 1, pad = 3;
    var step = points.length > 1 ? (w - pad * 2) / (points.length - 1) : 0;
    var xy = points.map(function(v, i){
      var y = h - pad - ((v - lo) / span) * (h - pad * 2);
      return [pad + i * step, y];
    });
    var line = xy.map(function(q, i){ return (i ? "L" : "M") + q[0].toFixed(1) + " " + q[1].toFixed(1); }).join(" ");
    var area = "M" + xy[0][0].toFixed(1) + " " + (h - pad) + " L" +
      xy.map(function(q){ return q[0].toFixed(1) + " " + q[1].toFixed(1); }).join(" L") +
      " L" + xy[xy.length - 1][0].toFixed(1) + " " + (h - pad) + " Z";
    return '<svg class="spark" viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none">' +
      '<path d="' + area + '" fill="' + colour + '" opacity=".14"/>' +
      '<path d="' + line + '" fill="none" stroke="' + colour + '" stroke-width="1.6"/>' +
      xy.map(function(q){
        return '<circle cx="' + q[0].toFixed(1) + '" cy="' + q[1].toFixed(1) + '" r="1.8" fill="' + colour + '"/>';
      }).join("") + "</svg>";
  }
  function ensureAccolades(){
    if (accAsked) return;
    accAsked = true;
    getJSON(API + "/assets/accolades", TTL_ASSET).then(function(list){
      (Array.isArray(list) ? list : []).forEach(function(a){
        if (!a) return;
        var id = a.id !== undefined ? a.id : a.accolade_id;
        var nm = a.name || a.friendly_name || a.display_name || "";
        if (id !== undefined && nm) ACC_NAME[String(id)] = nm;
      });
      var b = document.querySelector("#pvHead .mk:not(.mvp)");
      if (b) paintEvents();
      if (MATCH.loaded) renderActiveView();
    }).catch(function(){ /* the count is still true */ });
  }
  function marksOf(p){
    var out = [];
    if (p.mvp) out.push('<span class="mk" title="mvp_rank ' + esc(p.mvp) + ' from this match">MVP ' + esc(p.mvp) + "</span>");
    var ac = p.accolades || [];
    if (ac.length){
      ensureAccolades();
      // the three he earned hardest first, by name, then a count: a badge says what it is worth, not the whole ledger
      var named = ac.slice().sort(function(x, y){
        return (Number(y.accolade_threshold_achieved) || 0) - (Number(x.accolade_threshold_achieved) || 0);
      }).map(function(a){
        var nm = ACC_NAME[String(a.accolade_id)];
        var val = Number(a.accolade_stat_value) || 0;
        return nm ? nm + (val ? " \u00b7 " + val : "") : "";
      }).filter(Boolean);
      var title = named.length
        ? named.slice(0, 3).join(" \u00b7 ") + (named.length > 3 ? " and " + (named.length - 3) + " more awards" : "")
        : ac.length + (ac.length === 1 ? " award" : " awards") + " this match";
      out.push('<span class="mk" title="' + esc(title) + '">' + ac.length + " awards</span>");
    }
    return out.length ? '<span class="marks">' + out.join("") + "</span>" : "";
  }
  /* ---------------- three things a row can show ----------------
     The original board — Detailed PostGame, merged into QOLLOCK as pg_board.js — turns each row through a FAMILY of
     stats on a click of the row's name, because inside the client it can only read the stock graph panels: SOULS ->
     SOULS/MIN, KILLS -> KDA, DEATHS -> DAMAGE TAKEN -> TAKEN/LIFE, ASSISTS -> KILL PARTICIPATION, PLAYER DAMAGE ->
     DAMAGE/MIN -> DAMAGE/LIFE -> BULLET -> HEADSHOT -> ABILITY -> MELEE, OBJECTIVE DAMAGE -> /MIN, HEALING -> HEALING
     ONLY -> BARRIERS. This page has the whole record instead of twelve graphs, so the same families are one switch,
     and the two the client could never show are here: souls BY SOURCE, and damage BY SOURCE — which ability did it.
     Everything is read at the clock, so a row answers "by minute 20" as well as "at the end". */
  var BVIEW = "items";
  /* these three live HERE, above every function that reads them, because bindBoardView() runs at parse time and a `var`
     assigned further down the file is `undefined` when that call happens — which is exactly how the board died with
     "BSORT_LABEL is undefined" the first time it was wired. */
  var BSORT_KEY = CACHE_PREFIX + "bsort";
  var BSORT = (function(){
    var v = "";
    try { v = localStorage.getItem(BSORT_KEY) || ""; } catch (e) { v = ""; }
    return ["slot", "souls", "kda", "level", "damage", "deaths", "name"].indexOf(v) >= 0 ? v : "slot";
  })();
  var BSORT_LABEL = {
    slot: "slot", souls: "souls", kda: "k / d / a", level: "level", damage: "damage", deaths: "deaths", name: "name"
  };
  var BVIEW_NOTE = {
    items: "Purchases up to the clock \u00b7 build \u00b7 ability upgrades",
    farm: "Souls by source, stats[] up to the clock \u00b7 the named counters are not all of net worth",
    damage: "Damage dealt by source, damage_matrix up to the clock \u00b7 headshot is split out of bullet"
  };
  /* stats[] carries eight gold counters per ~4-minute row. They are NOT a partition of net_worth: on match 153386736
     they sum 2.3k-7.4k short of it, so what they do not account for is drawn as its own slice and said so, never
     folded into a real one. */
  var FARM_SRC = [
    ["gold_lane_creep", "lane creeps", "#FFED79"],
    ["gold_lane_creep_orbs", "lane orbs", "rgba(255,237,121,.52)"],
    ["gold_neutral_creep", "neutrals", "#5FE69E"],
    ["gold_boss", "bosses", "rgba(95,230,158,.45)"],
    ["gold_player", "hero kills", "#CE90FF"],
    ["gold_treasure", "treasure", "#AEAA94"],
    ["gold_denied", "denies", "rgba(255,239,215,.42)"]
  ];
  function farmAt(p, t){
    var s = sampleAt(p, t);
    if (!s) return null;
    var parts = [], sum = 0, i;
    for (i = 0; i < FARM_SRC.length; i++){
      var v = Number(s[FARM_SRC[i][0]]) || 0;
      sum += v;
      if (v > 0) parts.push({ label: FARM_SRC[i][1], v: v, colour: FARM_SRC[i][2] });
    }
    var net = worthAt(p, t);
    var other = net === null ? 0 : Math.round(net) - sum;
    if (other > 0) parts.push({ label: "not in a named counter", v: other, colour: "rgba(255,239,215,.22)" });
    return { parts: parts, sum: sum, other: other > 0 ? other : 0, net: net, loss: Number(s.gold_death_loss) || 0,
      kills: Number(s.creep_kills) || 0, neutrals: Number(s.neutral_kills) || 0, denies: Number(s.denies) || 0,
      possible: Number(s.possible_creeps) || 0, rowT: Number(s.time_stamp_s) || 0 };
  }
  /* damage_matrix keeps cumulative damage per (dealer, source, target) at ~15 samples, and its arrays are
     right-aligned (see killSource), so a sample's value is (arr[a2] - arr[a2-1]) summed over targets. Grouped into the
     four things the original board's family names — bullet (crit split out), headshot, melee, ability — by source
     name, which is how the client grouped its graph rows too. Mitigation and crowd-control nodes are not damage. */
  function damageSplit(p, t){
    if (!DMG || !DMG.pairs) return null;
    var times = DMG.times, n = times.length, idx = -1, i;
    for (i = 0; i < n; i++) if (times[i] <= t) idx = i;
    if (idx < 0) return null;
    if (p._ds && p._ds.idx === idx) return p._ds.val;
    var out = { bullet: 0, headshot: 0, melee: 0, ability: 0, byName: {}, sampleT: times[idx] }, byName = out.byName;
    var mine = String(p.slot) + ">";
    Object.keys(DMG.pairs).forEach(function(k){
      if (k.indexOf(mine) !== 0) return;
      DMG.pairs[k].forEach(function(src){
        var arr = src.arr || [], L = arr.length, a2 = idx - (n - L);
        if (a2 < 0) return;
        var v = (Number(arr[a2]) || 0) - (a2 > 0 ? (Number(arr[a2 - 1]) || 0) : 0);
        if (!(v > 0)) return;
        var nm = String(src.name || ""), low = nm.toLowerCase();
        if (!nm) return;
        byName[nm] = (byName[nm] || 0) + v;
        if (low.indexOf("mitigation") >= 0 || low.indexOf("crowdcontrol") >= 0 || low === "misc" ||
            low.indexOf("resist") >= 0 || low.indexOf("immunity") >= 0) return;
        if (low.indexOf("_crit") >= 0) out.headshot += v;
        else if (low.indexOf("melee") >= 0) out.melee += v;
        else if (low.indexOf("weapon") >= 0 || low === "bullet" || low.indexOf("bullet") >= 0) out.bullet += v;
        else out.ability += v;
      });
    });
    var top = Object.keys(byName).map(function(k){ return { name: k, v: byName[k] }; })
      .sort(function(a, b){ return b.v - a.v; }).slice(0, 4);
    out.top = top;
    p._ds = { idx: idx, val: out };
    return out;
  }
  function stackBar(parts, what){
    var total = 0, i;
    for (i = 0; i < parts.length; i++) total += parts[i].v;
    if (!(total > 0)) return '<span class="mbar"></span>';
    return '<span class="mbar">' + parts.map(function(x){
      var share = total > 0 ? Math.round((x.v / total) * 100) : 0;
      return '<i style="width:' + ((x.v / total) * 100).toFixed(1) + '%;background:' + x.colour + '" title="' +
        esc(x.label + " \u00b7 " + thousands(x.v) + " " + what + " \u00b7 " + share + "% of the bar") + '"></i>';
    }).join("") + "</span>";
  }
  /* What the row is showing, in one sentence, for the parts of the row that are not a number themselves: the gaps
     between the bar and the labels used to fall through to the card's own paragraph, which reads as a wall. */
  function modeHint(kind, t){
    if (kind === "farm") return "Souls by source at " + fmt(t) + ". Each slice is one of the game's own soul counters, largest first, and " +
      "whatever they do not account for is the last, grey slice. Hover a slice for its number and share, the line " +
      "for the whole list, the figure for the rate.";
    return "Damage at " + fmt(t) + ". Each slice is a kind of damage (headshots split out of bullet, so the bar adds up) " +
      "and the figure is damage per minute. Hover a slice for its number, the line for damage taken, healing and " +
      "your biggest abilities.";
  }
  /* Before a player's first stats[] row there is nothing to read, and saying so with the time it starts is better than
     an empty row: every field in this mode is a sampled one. */
  function rowGap(p, what){
    var rows = (p && p.stats) || [], first = rows.length ? Number(rows[0].time_stamp_s) || 0 : 0;
    return "no " + what + " yet" + (first ? " \u00b7 the record's first row is " + fmt(first) : "");
  }
  function modeHtml(p, t){
    if (BVIEW === "farm"){
      var f = farmAt(p, t);
      if (!f) return '<span class="mtx">' + esc(rowGap(p, "sample")) + "</span>";
      var spm = t > 0 && f.net !== null ? f.net / (t / 60) : null;
      // THE SHARE, NOT JUST THE AMOUNT. "lane creeps 2 849" says nothing about whether that is most of the bar; the
      // percentage is the whole point of a stacked bar, and it sat in a tooltip where nobody reads it.
      var barTotal = 0;
      f.parts.forEach(function(x){ barTotal += x.v; });
      var shareOf = function(x){ return barTotal > 0 ? " (" + Math.round((x.v / barTotal) * 100) + "%)" : ""; };
      var labels = f.parts.slice(0, 3).map(function(x){
        return x.label + " " + thousands(x.v) + shareOf(x);
      }).join(" \u00b7 ");
      if (f.parts.length > 3) labels += " \u00b7 +" + (f.parts.length - 3) + " more";
      var farmTitle = "Souls by source at " + fmt(t) + " (stats[] row at " + fmt(f.rowT) + "), largest first: " +
        f.parts.map(function(x){
          return x.label + " " + thousands(x.v) +
            (f.net ? " (" + Math.round((x.v / Math.max(1, f.net)) * 100) + "% of net worth)" : "");
        }).join(" \u00b7 ") +
        ". The named counters total " + thousands(f.sum) + " of " + (f.net === null ? "\u2014" : thousands(Math.round(f.net))) +
        " net worth" + (f.other ? "; " + thousands(f.other) + " is not in a named counter" : "") +
        (f.loss ? "; " + thousands(f.loss) + " was also lost on death, which no counter above includes" : "") +
        ". Farm to this point: " + f.kills + " lane creeps, " + f.neutrals + " neutrals, " + f.denies + " denies" +
        (f.possible ? " of " + f.possible + " possible" : "") + ". Net worth is interpolated between the record's samples.";
      return stackBar(f.parts, "souls") + '<span class="mtx" title="' + esc(farmTitle) + '">' + esc(labels) + "</span>" +
        '<span class="mnum" title="' + esc("Net worth at " + fmt(t) + " divided by the minutes played so far: " +
          (f.net === null ? "no sample yet" : thousands(Math.round(f.net)) + " souls in " + (t / 60).toFixed(1) + " min") +
          ". Souls are stats[].net_worth, the only per-time economy the record carries, interpolated between its samples.") +
        '">' + (spm === null ? "\u2014" : thousands(Math.round(spm))) + "<small>souls / min</small></span>";
    }
    if (BVIEW === "damage"){
      var s = sampleAt(p, t), d = damageSplit(p, t);
      if (!s) return '<span class="mtx">' + esc(rowGap(p, "sample")) + "</span>";
      var pd = Number(s.player_damage) || 0, tk = Number(s.player_damage_taken) || 0;
      var hl = Number(s.player_healing) || 0, mit = Number(s.damage_mitigated) || 0;
      var parts = [];
      if (d){
        [["bullet", "bullet", "#E58A00"], ["headshot", "headshot", "#FFD18D"],
         ["melee", "melee", "#C98B4B"], ["ability", "ability", "#CE90FF"]].forEach(function(x){
          if (d[x[0]] > 0) parts.push({ label: x[1], v: d[x[0]], colour: x[2] });
        });
      }
      var dmgTitle = "Damage at " + fmt(t) + ": " + thousands(pd) + " dealt, " + thousands(tk) + " taken, " +
        thousands(hl) + " healed, " + thousands(mit) + " mitigated. Dealt splits into " +
        (parts.length ? parts.map(function(x){ return x.label + " " + thousands(x.v); }).join(" \u00b7 ") : "nothing yet") +
        ", and the totals are the nearest stats[] sample at or before this second while the split is damage_matrix " +
        "sample " + fmt(d ? d.sampleT : 0) + "." +
        (d && d.top.length ? " Biggest single sources: " +
          d.top.map(function(x){ return x.name + " " + thousands(x.v); }).join(", ") + "." : "");
      var perMin = t > 0 ? pd / (t / 60) : null;
      var dTotal = 0;
      parts.forEach(function(x){ dTotal += x.v; });
      var dShare = function(x){ return dTotal > 0 ? " (" + Math.round((x.v / dTotal) * 100) + "%)" : ""; };
      var labels = "dealt " + thousands(pd) +
        (parts.length ? " \u00b7 " + parts.slice(0, 3).map(function(x){
          return x.label + " " + thousands(x.v) + dShare(x);
        }).join(" \u00b7 ") : "");
      if (parts.length > 3) labels += " \u00b7 +" + (parts.length - 3) + " more";
      return stackBar(parts, "damage") + '<span class="mtx" title="' + esc(dmgTitle) + '">' +
        esc(labels) + "</span>" +
        '<span class="mnum" title="' + esc("Player damage dealt at " + fmt(t) + " (" + thousands(pd) + ") divided by " +
          "the minutes played so far. Over the whole match this is " + thousands(pd) + " in " + (t / 60).toFixed(1) +
          " min; per life it is " + thousands(Math.round(pd / Math.max(1, kdaAt(p, t).d))) + " over " +
          Math.max(1, kdaAt(p, t).d) + " deaths.") + '">' +
        (perMin === null ? "\u2014" : thousands(Math.round(perMin))) + "<small>dmg / min</small></span>";
    }
    return "";
  }
  /* THE KEY TO THE BARS. Eight slices in a 200px bar, repeated twelve times down the board, with the meaning only in a
     tooltip is a chart for the person who wrote it. One legend, per mode, at the top of the board, naming every colour
     the rows use — and the rows then carry their own share, so no number is hover-only. */
  function boardLegendRows(){
    if (BVIEW === "farm"){
      var out = FARM_SRC.map(function(x){ return { label: x[1], colour: x[2] }; });
      out.push({ label: "not a named counter", colour: "rgba(255,239,215,.22)" });
      return out;
    }
    if (BVIEW === "damage"){
      return [{ label: "bullet", colour: "#E58A00" }, { label: "headshot", colour: "#FFD18D" },
              { label: "melee", colour: "#C98B4B" }, { label: "ability", colour: "#CE90FF" }];
    }
    return [];
  }
  function paintBoardLegend(){
    var host = document.getElementById("bLegend");
    if (!host) return;
    var rows = boardLegendRows();
    if (!rows.length){ host.innerHTML = ""; return; }
    host.innerHTML = rows.map(function(r){
      return '<span><i style="background:' + esc(r.colour) + '"></i>' + esc(r.label) + "</span>";
    }).join("") + '<span class="tail">' + esc(BVIEW === "farm"
      ? "the bar is the named soul counters, the grey slice is the rest of net worth"
      : "headshot is split out of bullet, so the bar adds up") + "</span>";
  }
  function bindBoardView(){
    var btn = document.getElementById("bMenuBtn"), menu = document.getElementById("bMenu");
    var note = document.getElementById("bviewNote"), board = document.getElementById("board");
    if (!btn || !menu) return;
    function paint(){
      btn.textContent = BVIEW + (BSORT === "slot" ? "" : " \u00b7 " + BSORT_LABEL[BSORT]);
      if (note) note.textContent = BVIEW_NOTE[BVIEW] || "";
      if (board){
        board.classList.toggle("bv-farm", BVIEW === "farm");
        board.classList.toggle("bv-damage", BVIEW === "damage");
      }
      Array.prototype.forEach.call(menu.querySelectorAll("button"), function(b){
        var bv = b.getAttribute("data-bv"), bs = b.getAttribute("data-bs");
        b.classList.toggle("on", !!(bv && bv === BVIEW) || !!(bs && bs === BSORT));
      });
      paintBoardLegend();
    }
    btn.addEventListener("click", function(){
      var open = menu.classList.toggle("on");
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    });
    menu.addEventListener("click", function(ev){
      var b = ev.target;
      while (b && b !== menu && b.tagName !== "BUTTON") b = b.parentNode;
      if (!b || b === menu) return;
      var bv = b.getAttribute("data-bv"), bs = b.getAttribute("data-bs");
      if (bv) BVIEW = bv;
      else if (bs){
        BSORT = bs;
        try { localStorage.setItem(BSORT_KEY, BSORT); } catch (e) { /* no store */ }
      } else return;
      menu.classList.remove("on");
      paint();
      renderBoard();
    });
    // a click anywhere outside the menu closes it
    document.addEventListener("click", function(ev){
      if (!menu.classList.contains("on")) return;
      var wrap = document.getElementById("bMenuWrap");
      if (wrap && wrap.contains(ev.target)) return;
      menu.classList.remove("on");
      btn.setAttribute("aria-expanded", "false");
    });
    paint();
  }

  bindBoardView();
  function cardHtml(p){
    var t = clockT, s = sampleAt(p, t), kda = kdaAt(p, t), worth = worthAt(p, t), lvl = levelAt(p, t);
    var bits = sampleBits(s, p), items = BVIEW === "items", kit = kitFill(p, t), nm = nameOf(p);
    /* The portrait is the one real <img> on the card, so it can report its own failure: it becomes the same empty
       face box a player with no portrait already gets, which is a visible placeholder rather than a blank column.
       Its ring is the player's own colour when the switch is on - the placeholder too, because a row whose art was
       refused is still that player's row - and the sheet's team ring when it is off (ringColour returns "" then). */
    var ring = ringColour(p), ringAttr = ring ? ' style="--ring:' + ring + '"' : "";
    var face = p.icon
      ? '<img class="face" src="' + esc(p.icon) + '" alt=""' + ringAttr + ' onerror="this.className=&#39;face ph&#39;;' +
        'this.removeAttribute(&#39;src&#39;)">'
      : '<span class="face ph"' + ringAttr + "></span>";
    /* THE SECOND LINE, IN THE ITEMS VIEW, IS THE WHOLE ROW'S DATA: the build strip, then the three-column block, then
       the award chips — in that order, on ONE line (replay.css places and truncates them; nothing here decides a
       height). Every other view keeps the line it always had: the words `sampleBits` returns. */
    var line2 = items
      ? '<span class="line2"><span class="kit">' + kit + '</span>' +
        '<span class="nums d3" title="hero damage dealt \u00b7 healing done \u00b7 damage taken, as of the latest ' +
          'sample at or before this clock">' + trioHtml(s, p) + "</span>" + marksOf(p) + "</span>"
      : '<span class="line2"><span class="nums">' + (bits.join(" \u00b7 ") || "&mdash;") + "</span>" +
        marksOf(p) + "</span>";
    return '<button class="pc' + (items ? " it" : "") + '" data-i="' + p.i + '" title="' +
      esc(cardTitle(p, t)) + ' \u00b7 opens this player on the map">' +
      face +
      '<span class="who"><span class="top"><b>' + esc(p.name) + "</b>" + youBadge(p.account) + "<i>" + (lvl ? "LV " + esc(lvl) : "") + "</i></span>" +
      // the account line is ALWAYS drawn, even when the name never resolved: a card with one line fewer is a card that
      // is shorter than its neighbours, and six of those per panel is exactly what "the rows are not on the same line"
      // looks like. An unresolved name reserves the space and says nothing.
      '<span class="acct">' + (nm ? esc(nm) : "&nbsp;") + "</span></span>" +
      '<span class="kda">' + esc(kdaText(kda)) + "</span>" +
      '<span class="net">' + (worth === null ? "&mdash;" : thousands(worth)) + "</span>" +
      line2 +
      // the items view has already drawn the strip inside line 2, so nothing is repeated here
      (items ? "" : '<span class="kit"></span>') +
      '<span class="mode" title="' + (items ? "" : esc(modeHint(BVIEW, t))) + '">' +
        (items ? "" : modeHtml(p, t)) + "</span></button>";
  }
  function renderResult(host){
    var win = winnerTeam(), out = [];
    [1, 2].forEach(function(team){
      var score = (MI && MI.team_score && MI.team_score.length) ? MI.team_score[team === 1 ? 0 : 1] : null;
      var badge = MI ? Number(team === 1 ? MI.average_badge_team0 : MI.average_badge_team1) : 0;
      /* ONE CANONICAL CELL SHAPE, BOTH SIDES (the owner's symmetry pass). Every side emits the same blocks in the
         same DOM order — name stack, then score, then the optional badge — and the right side mirrors them with
         `row-reverse`, so the two cells are exact mirrors about the centre seam: names and dots at the outer
         edges, scores toward the middle, same fonts, same baselines, same padding.
         BOTH SIDES CARRY A LABEL ON THE SAME RESERVED LINE (the owner's follow-up: "maybe ass lost to the losing
         team"). The name block is always a two-line stack — label line above, dot-and-name row below — so both
         team titles sit on the SAME baseline and neither side is taller or shifted; that one-sided label was the
         asymmetry the owner photographed. The winner's line reads WON in its team's ink (amber/sapphire, the same
         variables the name dot uses); the loser's reads LOST in the neutral muted ink (--ink27, the tally
         captions' ink) — a loss should not shout as loudly as a win, and the team identity is already carried by
         the dot and the name. An inline label was rejected: it would push one side's name sideways relative to
         the other's. The winner's label keeps the class `win` (the reveal's subject list and the parity test's
         winner-mark extraction match `<span class="win">` exactly, so only the real winner is counted); the
         loser's is `lost` and is added to the reveal's subject list alongside it. */
      var label = !win ? '<span class="lost off">&nbsp;</span>'
        : win === team ? '<span class="win">won</span>'
        : '<span class="lost">lost</span>';
      /* When the record names no winner, NEITHER side is labelled — both emit the same invisible placeholder so
         the reserved line (and therefore both baselines) is identical to the labelled case. */
      var name = '<span class="nm stack">' + label +
        '<span class="nmrow"><i></i>' + esc(teamLabel(team)) + '</span></span>';
      var bits = [name];
      bits.push('<span class="sc" data-team="' + team + '">' + (score === null || score === undefined || score === ""
        ? thousands(teamKillsAt(team, clockT)) + " <small>kills</small>"
        : esc(score) + " <small>score</small>") + "</span>");
      if (badge > 0) bits.push('<span class="nm" title="' + esc(badgeTitle(badge, "the record's own average badge for " +
        teamLabel(team) + " (an average, so it can fall between two badges)")) + '">avg ' + esc(rankLabel(badge)) + "</span>");
      out.push('<div class="side t' + team + (team === 2 ? " r" : "") + '">' + bits.join("") + "</div>");
    });
    // The raw enums stay in the title and out of the strip: "game 1 · match 4 · outcome 11" is a decoder ring, not a
    // fact, and on screen it reads as a broken stat. What the record actually supports is a length, a winner and a
    // kill tally, and all three are computed here rather than mapped by guesswork.
    var enums = [];
    if (MI && MI.game_mode !== undefined) enums.push("game_mode " + MI.game_mode);
    if (MI && MI.match_mode !== undefined) enums.push("match_mode " + MI.match_mode);
    if (MI && MI.match_outcome !== undefined) enums.push("match_outcome " + MI.match_outcome);
    /* THE MIDDLE IS A CENTRED STACK, NOT A ROW (the owner's symmetry pass). The clock stays the middle element
       (the owner's arrows, kiosk screen 2026-12-18; HISTORY 2026-12-18 03:30) and sits on the band's exact centre
       line; the kills tally sits DIRECTLY BENEATH it, also centred, so no element hangs off to one side and the
       block reads symmetric. The old row put the tally to the right of the clock, which is what made the middle
       read lopsided. The kills numbers themselves are unchanged (the owner did not ask to move or remove them).
       The stack is ALWAYS exactly two lines — clock, then tally — because the band height is measured for two
       line boxes (see the .rb rule in replay.css). When the record names no winner, the honest absence is appended
       to the tally line after a middot instead of adding a third line, which would need a much taller band; the
       board test still finds the wording in the strip. The enums title stays on the tally span: the clock <b>
       must stay attribute-free because the board test matches its literal markup. */
    var tally = 'kills ' + teamKillsAt(1, DURATION) + " / " + teamKillsAt(2, DURATION) +
      (win ? "" : " \u00b7 no winner in the record");
    var mid = [];
    mid.push('<b>' + fmt(DURATION) + "</b>");
    mid.push('<span title="' + esc("the record's own enums, unmapped: " + (enums.join(", ") || "none")) + '">' +
      esc(tally) + "</span>");
    out.splice(1, 0, '<div class="mid">' + mid.join("") + "</div>");
    host.innerHTML = out.join("");
  }
  /* THE ORDER OF A TEAM'S ROWS. Slot order is the game's own and stays the default, but "who is ahead right now" is the
     question a board is opened to answer, and reading six rows to find it is work the page can do. Every comparator is
     read at the clock, so switching order changes who is on top at this second, not just at the end. */
  function bsortValue(p, kind){
    var t = clockT;
    if (kind === "souls") return worthAt(p, t) || 0;
    if (kind === "kda"){
      var k = kdaAt(p, t);
      return ((k.k || 0) + (k.a || 0)) / Math.max(1, k.d || 0);
    }
    if (kind === "level") return levelAt(p, t) || 0;
    if (kind === "damage"){ var s = sampleAt(p, t); return s ? Number(s.player_damage) || 0 : 0; }
    if (kind === "deaths") return kdaAt(p, t).d || 0;
    return 0;
  }
  function bsortList(list){
    var out = list.slice();
    if (BSORT === "slot") return out.sort(function(a, b){ return (a.slot || 0) - (b.slot || 0); });
    if (BSORT === "name") return out.sort(function(a, b){ return String(a.name || "").localeCompare(String(b.name || "")); });
    // deaths read upward (fewest first), everything else downward (most first)
    var dir = BSORT === "deaths" ? 1 : -1;
    return out.sort(function(a, b){
      var d = (bsortValue(a, BSORT) - bsortValue(b, BSORT)) * dir;
      return d || ((a.slot || 0) - (b.slot || 0));      // a tie keeps the game's own order
    });
  }
  function renderTeams(host){
    var out = [];
    [1, 2].forEach(function(team){
      var list = bsortList(players.filter(function(p){ return p.team === team; }));
      out.push('<div class="bteam t' + team + '"><div class="hd"><i></i>' + esc(teamLabel(team)) +
        '<span class="v">' + list.length + ' players' + (BSORT === "slot" ? "" : " \u00b7 by " + esc(BSORT_LABEL[BSORT])) +
        '</span></div><div class="rows">' +
        list.map(cardHtml).join('') + '</div></div>');
    });
    host.innerHTML = out.join("");
    bindCards(host);
  }
  /* The card holds five values that move with the clock. They are cached here so a repaint writes text instead of
     rebuilding twelve buttons (and their item images) on every frame. */
  function bindCards(host){
    Array.prototype.forEach.call(host.querySelectorAll(".pc"), function(el){
      var p = players[Number(el.getAttribute("data-i"))];
      if (!p) return;
      p._el = { root: el, who: el.querySelector(".who i"), kda: el.querySelector(".kda"),
        net: el.querySelector(".net"), nums: el.querySelector(".nums"), kit: el.querySelector(".kit"),
        mode: el.querySelector(".mode"), msig: "",
        sig: buildSig(p, clockT),
        // the three-column block is markup, so its own signature says whether the glyphs still say the right figures
        t3: BVIEW === "items" ? trioSig(sampleAt(p, clockT), p) : "" };
    });
  }
  /* Everything on the board that moves with the clock, written once per clock move - and only while the board is the
     visible view, on the frame the map already runs. No second loop. */
  function paintBoardClock(){
    if (VIEW !== "board" || !MATCH.loaded || !players.length) return;
    var t = clockT;
    players.forEach(function(p){
      var el = p._el; if (!el) return;
      var s = sampleAt(p, t), kda = kdaAt(p, t), worth = worthAt(p, t), lvl = levelAt(p, t);
      setText(el.kda, kdaText(kda));
      setText(el.net, worth === null ? "\u2014" : thousands(worth));
      /* THE THREE COLUMNS ARE MARKUP, NOT A SENTENCE: setText would wipe the glyphs. They are rebuilt only when one of
         the three figures moves, which is once per sample (~3 minutes), not once per frame. */
      if (BVIEW === "items"){
        var ts = trioSig(s, p);
        if (el.t3 !== ts){ el.t3 = ts; if (el.nums) el.nums.innerHTML = trioHtml(s, p); }
      } else setText(el.nums, sampleBits(s, p).join(" \u00b7 ") || "\u2014");
      setText(el.who, lvl ? "LV " + lvl : "");
      // the card's own paragraph is about the record's sampling; in the other two modes the row explains itself, so
      // the card keeps a one-liner and the block under it carries the detail
      if (el.root) el.root.title = BVIEW === "items"
        ? cardTitle(p, t) + " \u00b7 opens this player on the map"
        : p.name + " at " + fmt(t) + " \u00b7 " + (BVIEW === "farm" ? "souls by source" : "damage by source") +
          " \u00b7 " + kdaText(kda) + " \u00b7 " + (worth === null ? "\u2014" : thousands(worth)) + " souls" +
          " \u00b7 opens this player on the map";
      var sig = buildSig(p, t);
      if (BVIEW === "items"){
        if (el.kit && sig !== el.sig){ el.sig = sig; el.kit.innerHTML = kitFill(p, t); }
      } else if (el.mode){
        // the mode block moves with the nearest stats[] row and the damage-matrix sample, not with every frame
        var row = sampleAt(p, t), msig = BVIEW + ":" + (row ? Number(row.time_stamp_s) : "-");
        if (msig !== el.msig){
          el.msig = msig;
          el.mode.innerHTML = modeHtml(p, t);
          el.mode.title = modeHint(BVIEW, t);
        }
      }
    });
    // the strip's own tally, unless the record carries a real team_score (then that number is final, not a tally)
    if (!(MI && MI.team_score && MI.team_score.length)){
      [1, 2].forEach(function(team){
        var sc = document.querySelector('#rb .sc[data-team="' + team + '"]');
        if (sc) sc.innerHTML = thousands(teamKillsAt(team, t)) + " <small>kills</small>";
      });
    }
  }
  /* IS THIS MATCH'S RECORD STILL ON ITS WAY. True only between "the record has to be built from the replay" and "a view
     that reads it asked for it": a match whose document carries the roster is never pending, and neither is one whose
     record has landed. Used to tell a reader WHICH empty state they are looking at — a page that is reading a record and
     a page with no match are the same twelve empty boxes otherwise. */
  function recordPending(){ return !!RECORD.pending && String(RECORD.pending) === String(CURRENT || MATCH.id || ""); }
  function renderBoard(){
    var rb = document.getElementById("rb"), cols = document.getElementById("bcols");
    if (!rb || !cols) return;
    if (!MATCH.loaded || !players.length){
      /* AN UPGRADE IN FLIGHT KEEPS THE BOARD IT HAS. The state was reset (resetForMatch) but the nodes were not
         (keepDom), so what is on screen is still the readable old board; a landing paint due mid-fetch (PAINT_DUE)
         must not wipe it with the empty state. The load's own success or failure path clears UPGRADE_SWAP and
         paints what it means. */
      if (UPGRADE_SWAP) return;
      // three states, three sentences: a match being read, a match with no roster, and no match at all
      var why = recordPending() ? "reading this match\u2019s record"
        : MATCH.loaded ? "no roster in this record" : "no match loaded";
      rb.innerHTML = '<div class="side t1"><span class="nm"><i></i>' + esc(teamLabel(1)) + '</span>' +
        '<span class="sc">&mdash;</span></div><div class="mid"><span>' + why + '</span><b>&mdash;</b></div>' +
        '<div class="side t2 r"><span class="nm"><i></i>' + esc(teamLabel(2)) + '</span>' +
        '<span class="sc">&mdash;</span></div>';
      cols.innerHTML = "";
      return;
    }
    try {
      if (UPGRADE_SWAP) renderBoardUpgrade(rb, cols);
      else {
        renderResult(rb);
        renderTeams(cols);
      }
      // the item table is what gives a purchase its icon and its name: the feed asks for it when it needs one, and
      // the board asks for it here, so a row is never a box of empty squares. ensureItems is idempotent and repaints
      // the board itself when the table lands.
      if (BVIEW === "items") ensureItems();
    } catch (e) {
      // one bad field must not leave a blank screen with no reason: say so in the strip, in the page's own voice
      rb.innerHTML = '<div class="side t1"><span class="nm"><i></i>the board could not be drawn</span>' +
        '<span class="sc"><small>' + esc(String((e && e.message) || e)) + "</small></span></div>";
      cols.innerHTML = "";
    }
  }

  /* ---------------- the same match, better data: the layout must not move ----------------
     AN UPGRADE IS NOT A NEW MATCH. The scoreboard's board and the full record name the same players in the same
     slots, so the rows, the cards and the strip already have the right SHAPE — what changes is the values inside
     them. Rebuilding the hosts (the old path) tore every node down and laid the new ones out from scratch: rows,
     cards, borders and images snapped to a new layout while only the words crossfaded, and the ghosts hung at the
     old pixel positions over it. So on an upgrade the painters render into a detached template and the real hosts
     are updated IN PLACE: text nodes take the new words, a small set of attributes is synced, and no node is
     added, removed or re-positioned. The reveal (revealSnapshot/revealHold/revealFade) is untouched and does what
     it always did — except that now the ghosts sit exactly on the nodes they replace, because the layout never
     moved. First loads (UPGRADE_SWAP false) keep the ordinary rebuild path, byte for byte. */
  /* STRUCTURE, NOT CONTENT: same tag, same class, same child count, all the way down. Text and attribute values
     are deliberately ignored — they are what the upgrade changes. */
  function sameDomStructure(a, b){
    var ac = a.childNodes, bc = b.childNodes;
    if (ac.length !== bc.length) return false;
    for (var i = 0; i < ac.length; i++){
      var x = ac[i], y = bc[i];
      if (x.nodeType !== y.nodeType) return false;
      if (x.nodeType !== 1) continue;                    // text nodes: same shape by definition
      if (x.tagName !== y.tagName) return false;
      if (String(x.className) !== String(y.className)) return false;
      if (!sameDomStructure(x, y)) return false;
    }
    return true;
  }
  /* THE ATTRIBUTES AN UPGRADE MAY CHANGE WITHOUT MOVING ANYTHING. Everything else (class, style, event hooks) is
     either identical on a same-match upgrade or part of the structure compared above. */
  var INPLACE_ATTRS = ["src", "href", "title", "alt", "data-i", "data-team", "data-k", "data-t"];
  /* THE SWAP ITSELF, IN THE NODES THAT ARE ALREADY ON SCREEN. Assumes sameDomStructure passed. */
  function updateDomInPlace(a, b){
    var ac = a.childNodes, bc = b.childNodes;
    for (var i = 0; i < ac.length; i++){
      var x = ac[i], y = bc[i];
      if (x.nodeType === 3 && y.nodeType === 3){
        if (x.nodeValue !== y.nodeValue) x.nodeValue = y.nodeValue;   // the words change; the node does not
        continue;
      }
      if (x.nodeType !== 1 || y.nodeType !== 1) continue;
      for (var k = 0; k < INPLACE_ATTRS.length; k++){
        var at = INPLACE_ATTRS[k], v = y.getAttribute(at);
        if (v === null){ if (x.hasAttribute(at)) x.removeAttribute(at); }
        else if (x.getAttribute(at) !== v) x.setAttribute(at, v);
      }
      updateDomInPlace(x, y);
    }
  }
  /* A STRUCTURAL CHANGE UNDER A FADE — the residual case. When the shape genuinely differs (a different player
     count, a block the old record did not have), the host is rebuilt, but behind a fade of the container, so the
     change reads as a dissolve and not a snap. apply runs once the container is at zero. */
  function fadeSwap(host, apply){
    try { host.classList.add("ps2d-swapout"); } catch (e) { /* no classList: swap unwrapped */ }
    setTimeout(function(){
      try { apply(); } catch (e) { /* a failed swap leaves the old nodes up */ }
      try { host.classList.remove("ps2d-swapout"); } catch (e) {}
    }, 190);
  }
  /* RELEASE A PRE-HIDDEN HOST (ps2d-swapin). changed=true fades the new content in on the base transition;
     changed=false releases it with the transition suppressed, so a host whose markup did not actually change
     does not blink. */
  function swapFadeRelease(host, changed){
    try {
      if (changed){ void host.offsetWidth; host.classList.remove("ps2d-swapin"); }
      else {
        host.style.transition = "none";
        host.classList.remove("ps2d-swapin");
        void host.offsetWidth;
        host.style.transition = "";
      }
    } catch (e) { try { host.classList.remove("ps2d-swapin"); } catch (e2) { /* gone */ } }
  }
  function swapHostInPlace(host, template, afterApply){
    if (sameDomStructure(host, template)){
      updateDomInPlace(host, template);
      if (afterApply) afterApply();
      return true;
    }
    fadeSwap(host, function(){
      host.innerHTML = template.innerHTML;
      if (afterApply) afterApply();
    });
    return false;
  }
  /* THE BOARD, REPAINTED WITHOUT MOVING. Both renderers write innerHTML, so they render into detached templates
     first; the real hosts then take the template's values in place when the shape matches, or under a fade when
     it does not. bindCards runs after either path so `p._el` points at the nodes actually on screen —
     paintBoardClock keeps updating the kept cards on every clock tick, exactly as it does today. */
  function renderBoardUpgrade(rb, cols){
    var rbT = document.createElement("div"), colsT = document.createElement("div");
    renderResult(rbT);
    renderTeams(colsT);          // binds p._el to the TEMPLATE cards; re-bound to the real ones below
    swapHostInPlace(rb, rbT, null);
    swapHostInPlace(cols, colsT, function(){ bindCards(cols); });
  }

  /* ---------------- one reset, one loop ----------------
     Switching matches used to leave the last one on screen: the markers host and the ink groups kept its contents, the
     panes kept its rows, the signature caches kept saying "nothing changed" so no repaint happened, and every load
     started ANOTHER requestAnimationFrame chain, so two clocks advanced the same clockT. All of that is here. */
  var LOOP = { raf: 0, gen: 0, frames: 0 };

  function resetForMatch(keepDom){
    players = []; deaths = []; EVENTS = []; OBJECTIVES = [];
    OBJ_OFFMAP = []; OBJ_BY_KEY = {}; STRUCT_KEYS = { 1: [], 2: [] };
    COL_T = []; SERIES = { w1: [], w2: [], lead: [], k1: [], k2: [], d1: [], d2: [] };
    DURATION = 0; ASSET = null; MID_BOSS = []; DMG = null; MI = null;
    MATCH = { id: "", loaded: false, why: "" };
    MATCH_SOURCE = ""; BOARD_PATHS = null;
    /* THE PENDING RECORD IS PER MATCH; THE DEMAND IS NOT. `want` survives this reset on purpose: it is "a view on this
       page reads the record", which is still true after a load, and clearing it here would make the reload that
       demoNeedBoard() starts defer the very record it was asked for. The layer switches keep the reader's own intent in
       DEMO_WANT for the same reason — a reader who turned troopers on expects them on for the next match. */
    RECORD.pending = "";
    posFrom("none");                 // the next match's positions are decided again by positionsFromRecord
    stageSig = "";                   // and the dm4 layer is rebuilt for the new match's first second
    DEMO_LISTED = {};
    DEMO_LATE = { pending: null };
    /* AND THE CONTAINER GOES WITH THE MATCH. A demo.bin is held whole (3.2 MB for a 44-minute match) because its
       families are slices of it; keeping that across a match switch would hold every match the reader has opened. The
       key carries the id, so one match's entry is all that is ever needed — and both readers of it are inside one
       load, which is what makes the single-request promise above hold. */
    BIN_CACHE = {};
    DEMO = { ok: false, why: "not asked", id: "", rows: null };
    DEMO_SRC = { mode: "", id: "", why: "not asked" };
    demoClusters = null; demoClustersId = "";
    minionTracksCache = null; minionTracksId = ""; minionSig = "";
    zipSortedCache = null; zipSortedRows = null; zipSig = "";
    sel = null; hoverCol = -1; clockT = 0; VS = { a: null, b: null };
    setMapReady(false);
    /* THE DOM STAYS UP ON AN UPGRADE. keepDom is true only when this load is the same match already on screen
       (UPGRADE, set in loadInto): the scoreboard's board and the full record are one match, so the rows, cards,
       band and header keep their nodes and the painters replace the VALUES in them (renderBoardUpgrade) instead of
       the page being emptied and rebuilt — that teardown was the layout jump. Every piece of JS state above is
       still reset exactly as for a new match; only the nodes stay. The paint caches are cleared either way, so
       the first paint after the load redraws everything. */
    // the caches that decide whether a paint happens at all: a stale one is a blank frame, not a slow one
    heatSig = ""; structSig = ""; demoSig = ""; blocksSig = "";
    panesDirty();               // every pane key is per match: a new match rebuilds all of them
    if (!keepDom){
      ["rb", "bcols"].forEach(function(id){
        var el = document.getElementById(id);
        if (el) el.innerHTML = "";
      });
      // every host that holds per-match ink, emptied rather than overwritten
      ["gHeat", "gTrails", "gDeaths", "gStructures", "gZiplines", "gCamps", "gObjectives", "gFrame",
       "gDemCreeps", "gDemBoss", "gDemNeutral", "gDemMinions", "gDemZips", "gDemObj", "bandKills", "bandObjs", "strips", "axis",
       "markers", "pings", "tb1Heroes", "tb2Heroes", "pickList",
       "pane-events", "pane-objectives", "pane-creeps", "pane-damage", "pane-kills", "pane-stats", "pane-net",
       "sbWrap", "pvHead", "pvPick", "pvTiles", "pvDeaths", "pvKills", "pvFarm", "pvDmg", "pvKit", "vsPick", "vsRows"
      ].forEach(function(id){
        var el = document.getElementById(id);
        if (el) el.innerHTML = "";
      });
      ["leadUp", "leadDn", "fillUp", "fillDn"].forEach(function(id){
        var el = document.getElementById(id);
        if (el) el.setAttribute("d", "");
      });
      [["tb1Souls", "\u2014"], ["tb2Souls", "\u2014"], ["tb1KD", "\u2014"], ["tb2KD", "\u2014"],
       ["tb1St", "\u2014"], ["tb2St", "\u2014"], ["tb1Never", ""], ["tb2Never", ""]].forEach(function(pair){
        var el = document.getElementById(pair[0]);
        if (el) el.textContent = pair[1];
      });
      var tl = document.getElementById("tl");
      if (tl) tl.classList.add("nomatch");
      var clock = document.getElementById("clock");
      if (clock) clock.textContent = "00:00";
      var tot = document.getElementById("clockTot");
      if (tot) tot.textContent = " / \u2014";
      var line = document.getElementById("matchLine");
      if (line) line.textContent = "no match";
      var src = document.getElementById("srcLine");
      if (src){ src.textContent = "no source"; src.title = ""; }
    }
  }

  /* One animation chain for the life of the page. A load cancels the pending frame, bumps the generation (so a callback
     already in flight paints nothing and schedules nothing) and starts exactly one new frame. */
  function restartLoop(){
    if (LOOP.raf){ try { cancelAnimationFrame(LOOP.raf); } catch (e) { /* already gone */ } LOOP.raf = 0; }
    LOOP.gen++;
    last = 0;
    LOOP.raf = requestAnimationFrame(tick);
  }
  function boot(){
    /* A TAB CAN BE LINKED. What you looked at last is the default; `#v=vs` (or board, table, player, season) overrides
       it once, so a panel can be reopened exactly and a player can bookmark the tab they care about. Same rule as
       `#m=`: a value that names no tab is ignored rather than falling back to something surprising. */
    if (HASH.v && VIEWS[HASH.v]) setView(HASH.v, false);
    if (HASH.season === "1") setSeasonLayer(true);
    var id = matchId(HASH.m);
    /* THE BOARD CAN NAME THE MATCH WHEN THE GAME WILL NOT. The pak opens this panel with no id whenever Valve's own
       post-game page is throttled, and the same pak reads the scoreboard — which carries `{s:match_id}` on every row.
       So a capture in the URL is an id this page did not have to ask anybody for, and the picker's whole question is
       answered before it is asked. */
    if (!id && GAME) id = matchId(GAME.id);
    /* THROTTLED (pak 98c3c0b): Valve's retry card is up, so say so in the waiting area instead of loading into a
       black panel. No id at all is said out loud too — the pak logs the press, and the page should say what it got.
       Returns before any load, so ?throttled=1 renders the note with zero network. */
    if (THROTTLED){ showThrottleNote(id, 0, !id); watchClaims(); return; }
    if (!id){
      CAUSE.noId = true;
      /* NO ID: THE PICKER IS STILL THE ANSWER, but it is no longer the last word. The card is put up first, exactly as
         it is today, and only then is the companion asked the one question that can take the page over — a match the
         HUD or the live state noted in the last twenty minutes. The card's own /recent call (recentLoad, inside
         showPicker) is attached before this one, so if it has already opened something, autoApply finds the card gone
         and does nothing. An older note, a ledger id, a silent companion or no companion at all leave this screen
         byte-identical to the one that shipped. */
      showPicker();
      autoRecent();
      watchClaims();
      /* AND THE SECOND QUESTION, when the press named a TILE rather than an id (see tileResolve): the engine does not
         always name the match, the rows carry no id, and the companion is gone — so the tile's own text is the only
         evidence there is. It starts after the card is up and on the card's behalf, which is why a miss costs nothing
         but a sentence: an unusable text returns here immediately, without a request and without changing a pixel. */
      var tile = String(HASH.t || "");
      if (tile) tileResolve(tile, HASH.you || YOU_ID).then(function(found){
        // whoever got here first wins: a match the reader or the companion already opened is not replaced
        if (!found || CURRENT) return;
        tellMatch(found);        // the pak's stale-document channel, so a repair knows which match this panel drew
        openMatch(found, true);  // the same way in as ?m=<id>: the id is pushed and the tile text is dropped
      });
      return;
    }
    /* the header says which match is being fetched from the first frame: a page that is loading and a page with no
       match used to look identical, which is the one state a reader cannot tell apart from a fault */
    var line = document.getElementById("matchLine");
    if (line){ line.textContent = "match " + id + " \u00b7 loading"; line.title = "opened from #m=" + id; }
    openMatch(id, false);
    // Started here as well as in the no-id path: a document that opened straight onto a match must still notice a
    // later click on another one, because the pak cannot navigate a throttled page to it.
    watchClaims();
  }
  /* A PAK THAT HAS NOT READ THE GAME YET GETS THE FIRST SAY — BEFORE THE BOX, BEFORE THE SALT. The pak opens this
     panel at the press and reads the game's own post-game scoreboard a moment later, so the first load usually has no
     board; until now this page fired the box's trigger anyway, spending a start and a parse on a match whose twelve
     rows and totals were sitting in the game a second away. `&k=1` means a pak opened this panel, and with no board
     here it means "give the game a moment first".
     The delivery is a second document, so a pak that answers replaces this page and this timer never fires; a pak that
     cannot answer costs GAME_FIRST_MS of a wheel that is already spinning, and then the ordinary load runs exactly as
     before. No `&k=1` — a browser, or a pak older than this one — waits not at all. */
  var GAME_FIRST_MS = 6000;
  function gameFirst(mine){
    if (String(HASH.k || "") !== "1") return probeLocal();
    return new Promise(function(resolve){
      setTimeout(function(){
        if (mine === LOAD_GEN) resolve(probeLocal()); else resolve(null);
      }, GAME_FIRST_MS);
    });
  }
  function loadInto(id){
    var mine = ++LOAD_GEN;
    /* Read before `resetForMatch` below clears `MATCH`: whether this load is an upgrade of the match already drawn. */
    UPGRADE = !!(MATCH.loaded && String(MATCH.id) === String(id));
    /* THE OLD VALUES ARE COPIED OUT HERE, BEFORE THE RESET — and this is the fix for the crossfade nobody could see.
       `resetForMatch` below empties the board, the panes and the header (back to `no match`, `no source`), and the new
       values are painted in `startLoad` a fetch later. A snapshot taken just before that paint — where it used to be —
       therefore measured an emptied page and held NOTHING: the ghosts were always taken after the very thing they were
       meant to dissolve had already gone, so every swap was the old fallback, the new text fading its own answer in.
       Taken here, the outgoing numbers stand in the ghost layer through the reset and the fetch, and dissolve as the
       new ones come up — which is what the layer was built for. A load that ends in a card instead clears them (see
       `failPage` and `showWaiting`): a ghost of a match the page has given up on is a lie with a fade on it. */
    revealSnapshot();
    /* ON AN UPGRADE THE OLD TEXT IS ALSO HIDDEN WHERE IT STANDS. The snapshot above cloned it into the ghost layer;
       on an ordinary load `resetForMatch` empties the real nodes a line below, so the ghosts are the only copy.
       On an upgrade the nodes are KEPT (keepDom) — the same match is getting better data, not a new page — so
       without this the old words would be painted twice (live node and ghost) for the length of the fetch. Held
       here, the screen shows exactly what it showed before: the ghosts, in the old positions, which — because the
       layout will not move — are the positions the new words will come back into. */
    if (UPGRADE) revealHold(revealNodes());
    /* ASK BEFORE THE LOAD DECIDES ANYTHING. This used to sit at the end of `startLoad`, which only runs on the paths
       that reach a load at all — on a cold match the page takes the waiting path instead and never asked, which is
       exactly what happened on 2026-12-17 02:44: the pak read the board (12 rows, 33 min) and no delivery was ever
       requested. Once per match, and it costs one title message. */
    askBoardOnce(id);
    stopWaiting(true);                 // a wait from the previous match belongs to the previous match
    /* THE CARDS COME UP BEFORE THE SHELL DOES. If this load is not finished in 220 ms the opening spins over the page
       instead of leaving seven empty panes and a 00:00 clock to look at; a cached match finishes first and never sees
       it. See the block on the opening, above the veil. */
    openingStart(id);
    /* ON AN UPGRADE THE PAGE IS NOT EMPTIED (see resetForMatch): the match on screen is the same match, and the
       better record replaces its VALUES, not its layout. UPGRADE_SWAP is the one-shot flag the painters read. */
    UPGRADE_SWAP = UPGRADE;
    resetForMatch(UPGRADE);
    restartLoop();
    /* THE FILES ANSWER FIRST. A set of artifacts for THIS id has already been read and indexed, so there is no helper
       to probe, no status to wait on and nothing to wake: the ordinary startLoad path draws it, from the board and the
       artifacts in memory, exactly as it draws a companion match. */
    if (filesHave(id)){ startLoad(id, mine); return; }
    /* THE GAME'S OWN BOARD IS ALREADY IN HAND, so there is nothing to wait for: the pak read the post-game screen and
       carried it here, and the board it makes is on the first frame. The helper is asked behind it by `watchBox`, and
       a complete record replaces the board when it exists — the one thing that does NOT happen is a waiting card over
       a match that can already be read. */
    if (gameHave(id)){ startLoad(id, mine); return; }
    // The companion is the only one asked whether this match is ready: if it is still working, the waiting card takes
    // over and polls it every 2 s; anything else falls through to the ordinary load, which knows what to say.
    gameFirst(mine).then(function(up){
      if (mine !== LOAD_GEN) return;
      if (!up){ startLoad(id, mine); return; }
      return statusOf(id).then(function(st){
        if (mine !== LOAD_GEN) return;
        var state = String((st && st.state) || "");
        // the demo is not a reason to withhold a map: if the record is on disk, load, and let the layers arrive later
        if (state === "demo" || state === "partial"){
          return recordAvailable(id).then(function(have){
            if (mine !== LOAD_GEN) return;
            // `partial` means the record is here but the parsed layers are not: the board can be drawn from the
            // metadata alone, so it is drawn, and the map fills in when the families arrive.
            if (have){ startLoad(id, mine, true); return; }
            showWaiting(id, st); pollWaiting(id, mine);
          });
        }
        /* A SPENT WINDOW IS NOT A REASON TO SHOW A PLATE OVER NOTHING. `rate-limited` says the BOX cannot ask the
           provider for this match right now; it says nothing about whether a board can be drawn, and the reader's own
           provider window is a different window from the box's shared one. So the load goes on: the ordinary path reads
           the provider's metadata document on the reader's own address and draws the board without positions. The plate
           stays for the states where nothing can be drawn at all — `demo`/`partial` with no record on disk — which is
           what it was written for. The owner's words, 2026-12-17: that window "i dont expect to see at all". */
        if (state === "rate-limited"){ startLoad(id, mine); return; }
        if (PENDING_STEP[state]){ showWaiting(id, st); pollWaiting(id, mine); return; }
        /* A MATCH THE COMPANION HAS A SALT FOR COSTS NOTHING. The page used to fall straight through to the provider
           here, so opening the panel right after a match spent one of three hourly requests on a document the
           companion could pull from Valve's replay host for free. One sighting is sent, then this waits a few
           seconds for the record to appear on disk; loadMatch reads it from there and the provider is never asked. */
        if (state === "absent" || !state) return wakeCompanion(id, mine, 12);
        startLoad(id, mine);
      });
    }).catch(function(){
      if (mine === LOAD_GEN) startLoad(id, mine);
    });
  }

  /* Ask the companion to go and get this match, and give it a few seconds before the provider is considered at all.
     `/seen` is the trigger it already has (it arms the pull schedule); `/status` says whether the record has landed.
     Twelve polls at 500 ms is six seconds - the companion answers a salted match in about one to two, and a match it
     cannot find is not made worse by waiting six. */
  function wakeCompanion(id, mine, tries){
    var refused = false;
    return pingLocal().then(function(state){
      /* WAIT WHAT THE BOX ASKED FOR. 12 x 500 ms was a fixed 6 s, and the refusal that started this session asked
         for 7 — the loop stopped one second before the window it was waiting on. A refusal now costs its own wait
         and only three tries, so the longest this can spend is 3 x 15 s rather than a dozen of them. */
      refused = state === "budget";
      var wait = LOCAL.wait ? LOCAL.wait * 1000 : 500;
      return new Promise(function(resolve){ setTimeout(resolve, wait); });
    }).then(function(){
      if (mine !== LOAD_GEN) return;
      return statusOf(id).then(function(st){
        if (mine !== LOAD_GEN) return;
        var state = String((st && st.state) || "");
        if (state && state !== "absent"){ loadInto(id); return; }   // it has it: re-enter, now on the fast path
        if (tries > 1){ return wakeCompanion(id, mine, refused ? Math.min(tries - 1, 3) : tries - 1); }
        startLoad(id, mine);                                        // nothing came: the provider is the last resort
      });
    });
  }

  /* ---------------- the opening: twelve cards until the record names them ----------------
     WHAT THIS REPLACES. Opening a match used to show the page's own shell while the record was in the air: a header, seven
     empty panes, a timeline reading 00:00 and nothing else — the state that looks most like a fault and least like
     loading. Instead the twelve hero cards cycle through the game's own roster until the record arrives, then lock one
     at a time to the players it named. It is the case-opening beat the owner asked for, and it is honest: a spin says
     "we do not know yet" and the lock is the exact moment we do.

     IT COSTS NOTHING WHEN IT IS NOT NEEDED. The sheet only appears if the load has not finished in 220 ms, so a cached
     match never flashes it; a failed load takes it down and lets the reason or picker card have the screen.

     WHICH IMAGES. `HERO_CARD` is filled from the heroes table, which `loadMatch` fetches alongside the record — so on a
     cold document there is nothing to spin. One extra read of the same table fills it here (bundled copy first, so it is
     a local file in every build), and the spin starts as soon as it lands. */
  var OPEN = { on: false, lock: [], pool: [], show: 0, wanted: "", rows: [], skipped: false, shownAt: 0,
    landWaiters: [], revealTimer: 0, landTimer: 0 };
  /* HOW LONG THE WHEEL IS ENTITLED TO ROLL BEFORE THE WIND-DOWN, measured from the frame it went up. Without a floor a
     cached record lands in the same tick as the press and the "spin" is a single frame of strangers snapping straight to
     the line-up, which is the cut the hand-driven roll exists to avoid. A reader who is in a hurry clicks.
     1400 -> 900 ms (the owner's "load in quicker"): 900 ms is still ~54 frames of spin on a 60 fps panel and ~11
     frames at the in-game 12 fps, so a cached load still reads as a roll and not a cut, while the sheet comes up
     half a second sooner. This floor gates when openingLand may queue the line-up at all, so it is the lever that
     shortens the wait on every panel, fast or slow. */
  var OPEN_MIN_MS = 900;
  /* THE GATE THAT CANNOT STARVE. The smooth-frame gate in rollFrame (15 consecutive frames at 34 ms or better) is
     the right gate on a fast panel and NEVER PASSES in game: the engine's open choke runs ~12 fps (83 ms frames,
     FINDINGS §13a), so `smooth` resets to 0 on every frame and the confirm — real faces, team borders, the versus
     line — never played; the wheel spun strangers until independent wall-clock timers lifted the sheet over them.
     So beside the smooth gate there is a floor of REAL TIME: once the record has been naming the players for
     ROLL_MIN_MS, the next seam swaps whatever the frame rate is doing. Fast machines still take the smooth gate
     (it fires first, after ~15 frames); slow ones take the clock. The seam condition stays on both paths, because
     the seam is the only instant a swap cannot be seen. 2200 -> 1200 ms (the owner's "load in quicker"): the floor
     still guarantees a visible roll before any swap — at the in-game 12 fps, 1200 ms is ~14 frames of spinning
     (dt is clamped at 48 ms, so the strip advances ~27 px a frame and a full loop takes ~27 frames ≈ 2.3 s of real
     time), and the seam condition then adds up to one more loop before the swap actually happens, so the roll runs
     ~1.2-3.5 s in game before the wind-down begins. The wind-down itself (windMsFor, floor 2400 ms) and the
     reveal/hold beats after it are untouched, so the confirm/lock still plays in full on a slow panel; what the
     floor must not do is drop low enough that the swap fires before the roll is seen, and 1200 ms is safely above
     that. On a fast panel this floor rarely binds at all (the smooth gate fires after ~15 frames), so the desktop
     saving comes mostly from OPEN_MIN_MS above. */
  var ROLL_MIN_MS = 1200;
  /* WHO MAY APPEAR ON THE WHEEL. The heroes table ships unreleased heroes too, and their "art" is a black card with the
     name set in it — the wheel came up showing GUNSLINGER and FORTUNA between real faces. The table says which ones they
     are, exactly: `in_development` and `disabled` are true on every one of them. The bundled copy beside this page now
     carries those two fields (it did not before, which is why the filter looked broken), so the pool is the released
     roster whether the box or the bundled table answered. */
  var HERO_PLAYABLE = [];
  function noteHero(h){
    if (!h || !h.id) return;
    if (h.in_development === true || h.disabled === true) return;
    if (HERO_PLAYABLE.indexOf(h.id) < 0) HERO_PLAYABLE.push(h.id);
  }
  /* WHERE A SQUARE FACE COMES FROM. Ours first — cut once from the card at 280 and shipped beside this document — then
     the assets API's 128px square, then the 50px minimap icon it used to draw. One function so the wheel, the landing
     and the versus veil cannot disagree about which art a hero wears. */
  function noteSquare(h){
    var im = (h && h.images) || {};
    if (h.name) HERO_ID[h.name] = h.id;
    var med = imgSrc(im.icon_image_small_webp || im.icon_image_small || "");
    if (med) HERO_MED[h.id] = med;
    HERO_SQ[h.id] = "img/heroes/" + h.id + "_sq.webp";
    if (med) FACE_FB[HERO_SQ[h.id]] = med;
  }
  function heroSquare(id, fallback){
    return HERO_SQ[id] || HERO_MED[id] || fallback || "";
  }
  function openingPool(){
    var seen = {}, out = [], ids = HERO_PLAYABLE.length ? HERO_PLAYABLE : Object.keys(HERO_ICON);
    ids.forEach(function(k){
      var url = heroSquare(k, HERO_ICON[k]);
      if (!url || seen[url]) return;
      seen[url] = 1;
      out.push(url);
    });
    return out;
  }
  function openingEnsureHeroes(){
    if (openingPool().length >= 12) return Promise.resolve(true);
    return getJSON(API + "/assets/heroes", TTL_ASSET).then(function(list){
      (list || []).forEach(function(h){
        if (!h || !h.id) return;
        HERO_NAME[h.id] = h.name;
        var im = h.images || {};
        HERO_ICON[h.id] = imgSrc(im.minimap_image_webp || im.minimap_image || im.icon_image_small_webp || im.icon_image_small || "");
        HERO_CARD[h.name] = imgSrc(im.icon_hero_card_webp || im.icon_hero_card ||
                                   im.top_bar_vertical_image_webp || im.top_bar_vertical_image || "");
        noteHero(h);
        noteSquare(h);
      });
      return true;
    }, function(){ return false; });
  }

  /* TWO STRIPS, ROLLING OPPOSITE WAYS.
     The Hidden King's strip runs right to left, The Archmother's left to right — one round of the wheel each, so the two
     halves of the versus read as two machines rather than one list. Each strip is twelve cards: two copies of six, so a
     `-50%` translate is a seamless loop and the CSS animation can run for as long as the record takes without a timer in
     JS to drive it.

     THE SECRET LINE-UP. When the roster lands, each strip is REBUILT as `[six strangers][the six real agents]` and given
     one more move — a decelerating one — so the real six arrive from the direction the strip was already travelling and
     stop exactly aligned in the window. That is the "lined up one revolution early" the owner asked for: the players are
     never swapped in on screen, they are the next thing the wheel was always going to bring.
     Directions differ, so the strip's own two states differ: team 1 starts at 0 and stops at one copy left; team 2 starts
     one copy left and stops at 0. */
  var OROW = 6;                      // cards visible at once, six a side
  /* THE BEAT SHEET, in one place, because every one of these is a taste decision the owner will want to nudge.
       ROLL_MS    how long the strips slide to their stop
       STEP_MS    the gap between one card's border and the next — the colour travelling along the row
       REVEAL_MS  the pause before "these are the teams" fades in
       HOLD_MS    how long that line sits there before the sheet parts
       PART_MS    how long the parting (and the page rising behind it) takes
     Slower than it was: 1.15 s of roll and a 0.62 s hold read as a glitch, not a reveal. */
  var ROLL_MS = 1600, STEP_MS = 150, REVEAL_MS = 900, HOLD_MS = 2500, PART_MS = 820;
  function openingShell(){
    var host = document.getElementById("oCards");
    if (!host) return [];
    if (OPEN.rows.length) return OPEN.rows;
    var html = "", row, i;
    for (row = 0; row < 2; row++){
      html += '<div class="orow t' + (row + 1) + '">' +
        '<span class="otag"><i></i>' + esc(teamLabel(row + 1)) + '</span>' +
        '<div class="oview"><div class="otrack"></div></div>' +
      '</div>';
    }
    host.innerHTML = html;
    OPEN.rows = Array.prototype.slice.call(host.querySelectorAll(".orow"));
    return OPEN.rows;
  }
  /* A CARD ALWAYS HAS SOMETHING IN IT. This used to emit <img src=""> for a spare slot, and an empty source paints an empty
     frame with a border — the blank boxes the owner saw in a four-a-side mode, where two of each six have no player. A
     slot with no agent is a plate in its faction's ink with the faction's mark on it, which says "no one here" instead of
     "this did not load". */
  /* A FACE THAT CANNOT BE EMPTY: the square art, then the 128px square, then whatever came in as the last resort. The
     fallback lives in the element rather than in JS, because an image that dies during parsing has done so before any
     listener could be attached — and a blank frame is the one thing a card must never be. */
  function faceImg(src, fallback){
    var fb = (fallback && fallback !== src) ? fallback : "";
    return '<img alt="" src="' + esc(src || "") + '"' + (fb ? ' data-fb="' + esc(fb) + '"' : "") +
      ' onerror="var f=this.getAttribute(&quot;data-fb&quot;);' +
      'if(f){this.removeAttribute(&quot;data-fb&quot;);this.src=f}else{this.parentNode.classList.add(&quot;blank&quot;)}">';
  }
  function stripHtml(urls, team){
    var out = "", i;
    for (i = 0; i < urls.length; i++){
      out += urls[i]
        ? '<div class="ocard">' + faceImg(urls[i], FACE_FB[urls[i]]) + '</div>'
        : '<div class="ocard blank t' + (team || 1) + '"><i></i></div>';
    }
    return out;
  }
  /* twelve faces for a spinning strip: two copies of six different heroes, drawn from the released pool at an offset
     that moves each time, so two matches never open on the same six */
  /* NO FACE IN BOTH WINDOWS. Row 1 takes six consecutive heroes of the pool, row 2 takes the SIX AFTER THEM, so at every
     moment the twelve visible cards are twelve different heroes — an offset of three per row (what this did first) let the
     same face stand in both strips twice a rotation, which is the one thing a versus cannot show. The strip is then that
     six doubled, so a `-50%` loop still steps exactly one card.
     With a pool shorter than twelve the rows would have to overlap; the released roster is ~50, and the fallback clamps
     to a half-pool split rather than ever printing a duplicate. */
  function spinStrip(offset, row){
    var pool = OPEN.pool, out = [], i;
    if (!pool.length) return [];
    var half = Math.max(1, Math.floor(pool.length / 2));
    var base = (offset + row * Math.min(OROW, half)) % pool.length;
    var pick = [];
    for (i = 0; i < OROW; i++) pick.push(pool[(base + i) % pool.length]);
    for (i = 0; i < OROW; i++) out.push(pick[i]);
    for (i = 0; i < OROW; i++) out.push(pick[i]);      // the second copy, so -50% is a seamless step
    return out;
  }
  /* THE ROLL IS DRIVEN BY HAND, ONE FRAME AT A TIME, because a CSS animation cannot be stopped smoothly from an
     arbitrary position: the landing used to replace the strip's contents and reset its transform in the same frame, so a
     fast linear roll cut straight into a slow stop — the harshness the owner saw. Here a strip keeps an `x` in pixels and
     a velocity; nothing is ever reset, so there is no jump to see.
     THE WIND-DOWN: when the record names the players, the real cards are queued and swapped in AT THE NEXT SEAM (the
     instant the boundary between the strip's two copies crosses the window, where a content swap cannot be seen), and
     from there the strip travels ONE MORE WHOLE LOOP over 2.4 s on a quartic ease-out. So the agents come round once,
     then the wheel winds down and settles — never a cut. */
  var SPIN_PX_S = 560, WIND_MS = 2400;
  /* THE WIND-DOWN LEAVES AT THE SPEED THE ROLL WAS DOING, OR IT IS AN ACCELERATION.
     This used to be a quartic ease-out over one whole loop in a fixed 2.4 s. A quartic covers distance d in T with an
     initial speed of 4d/T, so on a 1600x900 panel (six cards, 122 px pitch, d = 732 px) the strip left the join at
     4 * 732 / 2.4 = 1220 px/s against a spin of 560 px/s: measured across a whole roll, 554-570 px/s in the spin and
     1193 px/s on the first frame after the real cards went in — 9.78 cards/s against 4.59, the "speeds up in the middle"
     the owner saw, and it was the wind-down doing it, not the spin.
     The fix is to DERIVE the duration from the distance instead of fixing it: a CUBIC ease-out starts at 3d/T, so
     T = 3d / SPIN_PX_S makes the join continuous (560 px/s on both sides) and still ends at zero velocity and zero
     acceleration, so the strip settles rather than stops dead. WIND_MS survives as the floor, for a strip too narrow to
     earn a longer wind-down. The 1000 is the seconds-to-milliseconds step and it is the whole difference between a
     continuous join and a 6 ms wind-down clamped back up to the 2.4 s floor. */
  function windMsFor(w){ return Math.max(WIND_MS, Math.round(3000 * Math.abs(w || 0) / SPIN_PX_S)); }
  /* Preload the real faces so the seam swap never decodes an image on screen. The old swap rebuilt the track's
     innerHTML — 18 fresh <img> cards on the frame the reader is watching — and on a choked engine those decodes
     are the flash and the visible swap the owner saw. st.ready flips when every face has answered, with a 4 s
     ceiling so a dead image cannot hold the landing for ever. */
  function preloadFaces(st){
    var urls = [], i;
    for (i = 0; i < (st.pending || []).length; i++) if (st.pending[i]) urls.push(st.pending[i]);
    if (!urls.length){ st.ready = true; return; }
    st.ready = false;
    var left = urls.length;
    urls.forEach(function (u) {
      var im = new Image();
      im.onload = im.onerror = function () { if (--left <= 0) st.ready = true; };
      im.src = u;
    });
    setTimeout(function () { st.ready = true; }, 4000);
  }
  function stripWidth(track, slots){
    var card = track.querySelector(".ocard");
    if (!card) return 0;
    return (card.offsetWidth + 10) * slots;
  }
  function rollFrame(ts){
    if (!OPEN.on) return;
    var dt = OPEN.last ? Math.min(48, ts - OPEN.last) : 16;
    OPEN.last = ts;
    OPEN.rows.forEach(function(rowEl){
      var st = rowEl._st;
      if (!st) return;
      if (st.phase === "spin"){
        st.x += st.v * dt / 1000;
        var wrapped = false;
        if (st.v < 0 && st.x <= -st.w){ st.x += st.w; wrapped = true; }
        if (st.v > 0 && st.x >= 0){ st.x -= st.w; wrapped = true; }
        if (st.x > 0) st.x = 0;
        /* SMOOTH-FRAME GATE, WITH A FLOOR BESIDE IT: the wind-down (the most visible moment — swap, borders,
           reveal, parting) prefers to start after 15 consecutive frames at ~30 fps or better, so the landing never
           fires inside the engine's open choke (measured ~12 fps for the first stretch of an open, FINDINGS §13a).
           But the smooth run is a PREFERENCE, not a precondition — on a panel that never produces 15 smooth frames
           it would starve for ever, which is exactly what happened in game. So the gate is smooth OR served: once
           the record has held the line-up for ROLL_MIN_MS of real time (st.pendingAt), the next seam swaps anyway.
           The roll keeps turning until then — the honest picture of "still loading" — and the 15 s cap still ends
           the sheet. dt is clamped at 48 ms, so any real gap above 48 ms reads as not-smooth here. 34 ms (not 25)
           because a loaded panel legitimately runs at 28-33 ms/frame; 25 ms would gate forever on a healthy 36 fps
           panel. */
        if (dt <= 34) OPEN.smooth = (OPEN.smooth || 0) + 1; else OPEN.smooth = 0;
        var gateOk = (OPEN.smooth || 0) >= 15 || (st.pendingAt && (ts - st.pendingAt) >= ROLL_MIN_MS);
        if (wrapped && st.pending && !st.swapped && st.ready && gateOk) swapToReal(st);
      } else if (st.phase === "wind"){
        var k = Math.min(1, (ts - st.t0) / st.dur);
        /* CUBIC, to match the duration windMsFor() picked: its derivative at k = 0 is exactly 3d/T, which is the spin's
           own px/s, so there is no jump at the join. A quartic here would need 4d/T and the strip would lurch. */
        var e = 1 - Math.pow(1 - k, 3);                  // cubic ease-out: starts at the roll's speed, settles at zero
        st.x = st.from + (st.to - st.from) * e;
        if (k >= 1){ st.phase = "done"; }
      }
      st.track.style.transform = "translateX(" + st.x.toFixed(1) + "px)";
    });
    var moving = OPEN.rows.some(function(r){ return r._st && r._st.phase !== "done"; });
    if (moving) OPEN.raf = requestAnimationFrame(rollFrame);
    else { OPEN.raf = 0; openSettled(); }   // the last strip has stopped: the line and the lift are scheduled from here
  }
  /* The seam is at the window when the strip is exactly a copy in — that is the only instant a swap is invisible. */
  function swapToReal(st){
    st.swapped = true;
    /* THREE COPIES OF THE WHOLE LINE-UP: the real agents, then the spare slots a smaller side leaves empty. The window
       stays six wide through the wind-down, so nothing changes shape while the strip is still moving; the spares fade and
       the window narrows afterwards, when the eye is on the reveal line. */
    var n = st.slots || OROW;
    /* NOTHING EMPTY, EVER. A spare slot used to be a dark plate, and a plate still reads as a box that failed to load —
       the owner said so twice. Every slot now carries a face: the real agents, then a random hero for each slot the side
       does not have. Those extras are marked so they can (a) be skipped by the border run, because they are not players,
       and (b) fade out once the strip has stopped, which is how a 4v4 sheds its two spare slots without the frame
       changing in one step. */
    var extras = [];
    var pool2 = OPEN.pool.length ? OPEN.pool : [];
    var k2 = 0;
    while (extras.length < OROW - n && pool2.length){
      var cand = pool2[(k2++ + 3) % pool2.length];
      if (!cand || st.pending.indexOf(cand) >= 0) continue;
      extras.push(cand);
    }
    /* the line-up (real agents first, then a random face for each spare slot) is built inside the re-facing loop
       below — the old code built an 18-card HTML string here and tore the track down to install it */
    /* RE-FACE IN PLACE, NEVER REBUILD: the old code replaced the track's innerHTML with 18 fresh <img> cards at the
       seam — a DOM tear-down plus 18 image decodes on the exact frame the reader is watching. That is the flash
       and the visible mid-roll swap. The strip keeps its 12 cards (two copies of six, so the loop stays seamless);
       only their faces change, and only after preloadFaces says every real face has answered, so no image decodes
       on screen. One geometric note: in a two-copy loop a card and its twin can never be off-screen at the same
       time, so a per-card off-screen swap is impossible here — the seam instant is the only fully hidden moment,
       and this makes that instant truly invisible. */
    var cards0 = st.track.querySelectorAll(".ocard");
    var lineup = [], a2, b2;
    for (a2 = 0; a2 < n; a2++) lineup.push(st.pending[a2] || "");
    for (b2 = 0; b2 < OROW - n; b2++) lineup.push(extras[b2] || "");
    /* THE FACE SWAP IS COVERED, AND THE COVER IS FRAME-GATED (the owner saw the swap in game, 2026-12-18 night).
       The old cover was a 70 ms wall-clock timer: at the in-game ~12 fps a painted frame is ~83 ms away, so the
       timer could land the face change on a frame still painting the old faces — the swap was visible. Now the
       swap waits for two PAINTED frames with the track measured at opacity ~0 (rAF runs once per painted frame),
       with a 600 ms wall-clock cap so a starved panel cannot hang the wind-down. The fades stay .06s out / .14s
       in: old faces fade out, the swap happens between fully covered frames, new faces fade in — no face is ever
       seen changing and no two faces are ever visible at once (same cards, same positions, one track per row).
       The geometry below (seam position, wind-down clock) stays synchronous so rollFrame keeps its timing; only
       the faces wait for the cover. Without a view (no row element) the swap applies immediately, as before. */
    var view = st.rowEl ? st.rowEl.querySelector(".oview") : null;
    var applyFaces = function(){
      for (var c2 = 0; c2 < cards0.length && c2 < OROW * 2; c2++){
        var card = cards0[c2], url = lineup[c2 % OROW] || "";
        var isExtra = (c2 % OROW) >= n;
        card.classList.toggle("extra", isExtra);
        card.classList.remove("blank", "gone", "win");
        var img = card.querySelector("img");
        if (url){
          if (img){ img.src = url; if (FACE_FB[url]) img.setAttribute("data-fb", FACE_FB[url]); }
          else card.innerHTML = faceImg(url, FACE_FB[url]);
          card.classList.remove("blank");
        } else {
          if (img) img.removeAttribute("src");
          card.classList.add("blank");
        }
      }
    };
    if (view){
      st.track.style.transition = "opacity .06s linear";   /* replaces openingRoll's inline transition:none */
      view.classList.add("covering");
      var coveredAt = performance.now(), coverFrames = 0;
      var uncover = function(){
        coverFrames++;
        var op = parseFloat(getComputedStyle(st.track).opacity);
        /* two painted frames fully covered before the faces change, or the cap — whichever comes first */
        if ((coverFrames >= 2 && !(op > 0.05)) || performance.now() - coveredAt > 600){
          try { applyFaces(); } catch (e) { /* covered swap failed: the old faces stay */ }
          st.track.style.transition = "opacity .14s linear";
          view.classList.remove("covering");
          return;
        }
        requestAnimationFrame(uncover);
      };
      requestAnimationFrame(uncover);
    } else {
      applyFaces();
    }
    st.x = st.v < 0 ? 0 : -st.w;
    st.from = st.x;
    st.to = st.v < 0 ? -st.w : 0;
    st.t0 = performance.now();
    /* THE DISTANCE DECIDES THE DURATION, not a constant: the wind covers one whole loop and must leave at the exact
       speed the roll was doing (see windMsFor). */
    st.dur = windMsFor(st.w);
    st.phase = "wind";
    /* THE BORDERS GO ON THE CARDS THAT ARE IN THE WINDOW. Every copy carries the class — only one is visible — and the
       spare slots are skipped, because a plate is not a player. This is the second time this bug bit: the first run put
       the colours on cards that had already left the frame, which is why the amber was missing on the top row. */
    var cards = st.track.querySelectorAll(".ocard");
    var shown = [];
    for (var c = 0; c < cards.length; c++) if (!cards[c].classList.contains("extra")) shown.push(cards[c]);
    var firstReal = st.v < 0 ? (OROW - 0) : 0;      // the window sits on the second copy for a leftwards strip
    shown.forEach(function(card, i){
      /* THE TWO ROWS SWEEP IN OPPOSITE DIRECTIONS (the owner's request): the top row's colour front travels
         left-to-right and the bottom row's right-to-left, so the two team colours move into each other instead of
         running the same way. The delay is per window position (i % OROW — both copies carry the class, only one
         is visible, and in the window the positions read left-to-right in DOM order on both rows); reversing the
         position order for the bottom row (team 2) reverses its front. STEP_MS still spaces the cards, so each
         front still travels one card at a time. */
      var pos = st.team === 2 ? (OROW - 1 - (i % OROW)) : (i % OROW);
      setTimeout(function(){
        if (OPEN.on) card.classList.add("win", st.team === 2 ? "t2" : "t1");
      }, st.dur - 520 + pos * STEP_MS);
    });
    /* THEN THE SPARE SLOTS LEAVE. They fade where they sit, and only once they are gone does the window narrow to the
       side's real width — so the change from six boxes to four happens off-screen instead of in the reader's face. */
    if (st.slots && st.slots < st.slots0){
      setTimeout(function(){
        if (!OPEN.on) return;
        Array.prototype.forEach.call(st.track.querySelectorAll(".ocard.extra"), function(c){ c.classList.add("gone"); });
      }, st.dur - 200);
      setTimeout(function(){
        if (!OPEN.on) return;
        if (st.rowEl) st.rowEl.style.setProperty("--slots", st.slots);
      }, st.dur + 320);
    }
  }
  function openingRoll(offset){
    if (OPEN.raf){ cancelAnimationFrame(OPEN.raf); OPEN.raf = 0; }
    OPEN.last = 0;
    OPEN.smooth = 0;
    OPEN.rows.forEach(function(rowEl, row){
      var track = rowEl.querySelector(".otrack");
      if (!track) return;
      track.classList.remove("land", "go1", "go2");
      track.style.transition = "none";
      track.innerHTML = stripHtml(spinStrip(offset, row), row + 1);
      var st = {
        track: track, rowEl: rowEl, team: row + 1, slots: OROW, slots0: OROW, w: 0,
        x: row === 0 ? 0 : 0, v: row === 0 ? -SPIN_PX_S : SPIN_PX_S,
        phase: "spin", pending: null, swapped: false, ready: false, from: 0, to: 0, t0: 0, dur: windMsFor(0)
      };
      st.w = stripWidth(track, OROW);
      if (row === 1) st.x = -st.w;          // start a copy in, so the rightwards roll has room
      rowEl._st = st;
      track.style.transform = "translateX(" + st.x.toFixed(1) + "px)";
    });
    if (!OPEN.raf) OPEN.raf = requestAnimationFrame(rollFrame);
  }

  /* The landing: rebuild each strip as [strangers][the real six], then one decelerating move. */
  function openingLand(){
    /* the page's own player objects, not the document's: `players[]` carries slot, team (1|2), hero and icon */
    var roster = players.slice().sort(function(a, b){ return (a.slot || 0) - (b.slot || 0); });
    if (!OPEN.on || !OPEN.rows.length) return Promise.resolve();
    /* IDEMPOTENT LANDING: in-game the record arrives in waves (opening payload, provider, game-board fragment,
       box record) and every load used to re-run this whole function — re-narrowing the window and re-scheduling
       the reveal line mid-roll, part of what the owner saw as visible swapping. Same roster = nothing to
       re-queue; a changed roster re-queues, and the seam swap applies it hidden. */
    var sig = roster.map(function(p){ return (p.slot || 0) + ":" + (p.hero || "") + ":" + (p.team || 0); }).join(",");
    if (OPEN.landSig === sig && OPEN.landPromise) return OPEN.landPromise;
    OPEN.landSig = sig;
    /* THE FLOOR BEFORE THE WIND-DOWN, and a re-entry rather than a timer inside the animation: a reader who skips while
       it waits turns `OPEN.on` off and the second call returns immediately, so a skipped sheet can never land on itself. */
    var hold = (OPEN.shownAt + OPEN_MIN_MS) - Date.now();
    if (hold > 0){
      return new Promise(function(res){ setTimeout(res, hold); }).then(openingLand);
    }
    var who = document.getElementById("oWho"), note = document.getElementById("oNote"),
        sheet = document.querySelector("#opening .osheet");
    if (who) who.textContent = roster.length + " players \u00b7 " + (DURATION ? fmt(DURATION) : "");
    if (sheet) sheet.classList.add("done");
    if (note) note.textContent = "landing";
    /* which row is whose, from the record's own team values (0|1 in a document, 1|2 in a board-built record) */
    var teamVals = [];
    roster.forEach(function(p){ var t = Number(p.team); if (teamVals.indexOf(t) < 0) teamVals.push(t); });
    teamVals.sort(function(a, b){ return a - b; });
    var rowOf = function(p){ var i = teamVals.indexOf(Number(p.team)); return i < 0 ? 0 : i; };
    /* A DOCUMENT'S PLAYER CARRIES A HERO NAME, NOT AN ID. `p.hero_id` only exists on a record the pak built from the
       game's own scoreboard, so keying the squares on it alone sent every landed card back to `p.icon` — the 50px
       minimap art the wheel had just stopped drawing, which is exactly the softening this change exists to remove.
       `HERO_ID` (name -> id, filled from the same table) is what makes the landing wear the same square the roll did. */
    var heroOf = function(p){
      var hid = p.hero_id || HERO_ID[p.hero] || 0;
      return heroSquare(hid, p.icon || HERO_ICON[hid] || HERO_CARD[p.hero] || HERO_CARD[HERO_NAME[hid]] || "");
    };
    var pool = OPEN.pool.length ? OPEN.pool : Object.keys(HERO_ICON).map(function(k){ return HERO_ICON[k]; });
    OPEN.rows.forEach(function(rowEl, row){
      var st = rowEl._st;
      if (!st) return;
      var mine = roster.filter(function(p){ return (rowOf(p) === 1 ? 1 : 0) === row; });
      /* THE WINDOW IS AS WIDE AS THE TEAM: six is the widest a side can be, not the size of every side. */
      var n = Math.max(1, Math.min(OROW, mine.length || OROW));
      st.slots = n;
      /* the window narrows only after the strip has stopped (swapToReal schedules it at st.dur + 320) — setting
         it here, mid-roll, was a visible shape change while the cards were still moving */
      var real = [];
      for (var i = 0; i < n; i++){
        var p = mine[i];
        real.push(p ? (heroOf(p) || "") : "");       // no art is a plate; the strip builder makes one
      }
      var strangers = [], k = 0;
      while (strangers.length < n){
        var cand = pool[(k++ + row * 7) % pool.length];
        if (!cand || real.indexOf(cand) >= 0) continue;
        strangers.push(cand);
      }
      /* NOTHING ON SCREEN CHANGES HERE. This only queues the line-up; the swap happens at the seam, inside the frame
         loop, and the window narrows at that same instant. Touching the strip here — which the first version did — was
         the cut the owner saw, just moved from the stop to the landing. */
      st.pending = real;
      st.pendingAt = performance.now();   // the clock the time fallback in rollFrame measures (ROLL_MIN_MS)
      preloadFaces(st);
      st.slots = n;
      st.strangers = strangers;
      /* the wind's duration is derived at the swap itself (swapToReal calls windMsFor on the strip's own width) —
         nothing is scheduled from a guess here any more; see openSettled below */
    });
    /* THE LINE AND THE PARTING WAIT ON THE WIND-DOWN ITSELF, NOT ON A TIMER'S GUESS OF WHEN IT ENDS. The old code
       scheduled both at `worst + REVEAL_MS` from THIS moment — a wall-clock guess that assumed the swap had already
       happened. In game it had not (the smooth gate starved, see ROLL_MIN_MS), so the sheet lifted on pure timers
       while strangers still spun. Now the promise below is resolved by openSettled(), which rollFrame calls on the
       frame the last strip actually stops — and which this call invokes at once when there is nothing to wait for
       (no hero pool, strips already done). REVEAL_MS and HOLD_MS still shape the beat; they are simply measured
       from the stop instead of from a guess. The 15 s cap in openingStart remains the only fallback. */
    OPEN.landPromise = new Promise(function(resolve){
      OPEN.landWaiters.push(resolve);
      openSettled();
    });
    return OPEN.landPromise;
  }
  /* EVERY STRIP STOPPED? A row with no state (the hero table never answered, so no roll ever started) has nothing
     to wait for and counts as done. */
  function openRowsDone(){
    if (!OPEN.rows.length) return true;
    return OPEN.rows.every(function(r){ return !r._st || r._st.phase === "done"; });
  }
  /* THE CONFIRM IS ON SCREEN AND THE WHEEL HAS STOPPED: schedule the versus line, then the lift. Called from
     rollFrame on the frame the last strip settles, and from openingLand when there is nothing to wait for. Never
     twice for the same wait — a late wave that re-queues the line-up rides the timers already running, and its
     waiter is flushed by them. */
  function openSettled(){
    if (!OPEN.on || !OPEN.landWaiters.length) return;
    if (!openRowsDone()) return;
    if (OPEN.landTimer) return;                  // already scheduled; new waiters are flushed by the running timer
    OPEN.revealTimer = setTimeout(function(){
      OPEN.revealTimer = 0;
      if (!OPEN.on) return;
      var line = document.getElementById("oReveal");
      if (line){
        line.innerHTML = '<b class="a">' + esc(teamLabel(1)) + '</b><em>vs</em><b class="b">' + esc(teamLabel(2)) + '</b>';
        line.classList.add("on");
      }
      var note2 = document.getElementById("oNote");
      if (note2) note2.textContent = "these are the teams";
    }, REVEAL_MS);
    OPEN.landTimer = setTimeout(function(){
      OPEN.landTimer = 0;
      var waiters = OPEN.landWaiters;
      OPEN.landWaiters = [];
      waiters.forEach(function(resolve){ resolve(); });
    }, REVEAL_MS + HOLD_MS);
  }
  /* ---------------- the page waits behind the sheet ----------------
     A LOADING SCREEN IS A COVER, NOT A CROSSFADE. The sheet is opaque; the page under it is not allowed to be visible while
     the sheet is at anything less than full opacity, because a page at 60 % behind a sheet at 40 % is a page you can read.
     Measured on the shipped code, the opening over a fully drawn board: 50 frames in which `#opening` was between 4 % and
     99 % and `.wrap` between 1 % and 99 % — most of a second of legible header and timeline through the loading screen —
     and the same overlap on the way IN, because the wheel fades up over a page that the previous hide had just released.
     So one hold covers the whole life of the sheet: it goes on before the sheet becomes visible and comes off only after
     the sheet is hidden. `out` is what lets the page rise, and nothing else adds it. */
  var PAGE_HOLD = { gen: 0 }, OPEN_RISE_MS = 340;
  function holdPage(){
    PAGE_HOLD.gen++;
    try {
      document.body.classList.add("opening-reveal");
      document.body.classList.remove("out");
    } catch (e) { /* no body: nothing to hold */ }
  }
  function releasePage(){
    var gen = ++PAGE_HOLD.gen;
    try {
      if (!document.body.classList.contains("opening-reveal")) return;
      document.body.classList.add("out");
      setTimeout(function(){
        if (gen !== PAGE_HOLD.gen) return;          // a sheet came up again in the meantime: the hold still stands
        try { document.body.classList.remove("opening-reveal", "out"); } catch (e) { /* gone */ }
      }, OPEN_RISE_MS + 60);
    } catch (e) { /* no body: nothing to release */ }
  }

  /* ---------------- the sheet lifts on the page, not on a counter ----------------
     `veilWarmDone()` and the fixed holds answered "have the fetches I know about finished". They do not answer "is there
     anything behind the sheet", and the owner's report is the difference: "sometimes the containers with the board etc is
     empty" — the sheet lifting on a page whose board, scoreline, map markers or map plate had not been drawn yet, because
     the thing that had just finished was a fetch and not a paint.
     So the lift now reads the DOM it is covering. A container that is present but empty holds the sheet, and the holder
     needs exactly one more frame after the last one fills, so what is uncovered has been painted at least once. Every wait
     has a ceiling (`CONTENT_WAIT_MS` here, `VEIL_MAX_MS` for the versus sheet): a match with no positions, or a provider
     that never answers, must not leave a cover on the screen for ever. */
  var CONTENT_WAIT_MS = 1500;
  var CONTENT_PAINT = { frames: 0 };
  /* ONE LINE, THROUGH THE PANEL'S OWN LOG, WHEN THE SHEET WAITED OR GAVE UP. The host logs every title this page sets and
     there are no devtools in a game panel, so "the sheet held 900 ms for the board" and "the sheet lifted at the ceiling
     with #artBase still empty" are the only way to tell a working gate from a stuck one. The panel's own title goes back
     exactly as it was, the way the frame probe already does it. */
  function noteLine(text){
    var was = "";
    try { was = String(document.title || ""); document.title = "2DPS:NOTE " + text; } catch (e) { return; }
    if (was.indexOf("2DPS:MATCH") === 0 || was.indexOf("2DPS:CLOSE") === 0 || was.indexOf("2DPS:WANT:") === 0){
      setTimeout(function(){ try { document.title = was; } catch (e) { /* the document is the casualty */ } }, 100);
    }
  }
  function cardUp(id){
    try {
      var el = document.getElementById(id);
      return !!(el && el.classList.contains("on"));
    } catch (e) { return false; }
  }
  /* WHAT THE SHEET IS COVERING, NAMED. Each entry is a container the reader is about to see, and the condition is
     "drawn", not "full": the scoreline says a match is loading in words, and that is drawn. */
  function contentMissing(){
    var miss = [], el;
    /* A CARD IS AN ANSWER. The picker, the waiting card and the failure card are the page saying what it is doing, so a
       sheet over one of them is covering a sentence and not a blank pane. `recordPending()` is the same statement in the
       board's own words ("reading this match's record"). */
    if (cardUp("reason") || cardUp("waitcard") || cardUp("picker") || recordPending()) return miss;
    if (!MATCH.loaded){ miss.push("record"); return miss; }
    el = document.getElementById("matchLine");
    if (!el || !/\S/.test(el.textContent || "")) miss.push("#matchLine");
    /* ONLY WHAT IS ON SCREEN. The board's rows are built when the Board is shown and the map's markers when the map is, so
       asking for the board's rows while the map is up would hold every sheet for a container the reader cannot see — and
       asking for the map's markers while the Board is up is the same mistake the other way round. */
    if (VIEW === "board"){
      el = document.getElementById("rb");
      if (el && !el.children.length) miss.push("#rb");
      el = document.getElementById("bcols");
      if (el && players.length && el.querySelectorAll(".pc").length < players.length) miss.push("#bcols");
    } else if (VIEW === "map"){
      el = document.getElementById("markers");
      if (el && players.length && el.children.length < players.length) miss.push("#markers");
      if (DURATION > 1){
        el = document.getElementById("strips");
        if (el && !el.children.length) miss.push("#strips");
      }
      if (ART_SET){
        el = document.getElementById("artBase");
        if (el && !el.getAttribute("href")) miss.push("#artBase");
      }
    }
    return miss;
  }
  /* ONE FRAME OF PAINT, THEN THE CALLBACK — or the ceiling, with whatever is still missing in hand. The timer beside the
     rAF is not belt and braces: a document CEF has stopped compositing gets no frames at all, and a cover that waits on a
     frame that never comes is a cover that never lifts. */
  function contentReadyFrame(done){
    var t0 = Date.now(), settled = false, seen = false;
    function finish(){
      if (settled) return;
      settled = true;
      var miss = contentMissing(), waited = Date.now() - t0;
      if (miss.length) noteLine("sheet lifted at the ceiling, still empty: " + miss.join(","));
      else if (waited > 60) noteLine("sheet held " + waited + "ms for the page");
      done(miss);
    }
    setTimeout(finish, CONTENT_WAIT_MS + 40);
    (function step(){
      if (settled) return;
      if (contentMissing().length){ seen = false; }
      else if (seen){ finish(); return; }             // it was already non-empty on the frame that just painted
      else { seen = true; }
      if (Date.now() - t0 >= CONTENT_WAIT_MS){ finish(); return; }
      requestAnimationFrame(step);
    })();
  }

  function openingHide(){
    var host = document.getElementById("opening");
    if (OPEN.raf){ cancelAnimationFrame(OPEN.raf); OPEN.raf = 0; }
    OPEN.rows.forEach(function(r){ if (r._st) r._st.phase = "done"; });
    OPEN.last = 0;
    OPEN.lock.forEach(function(t){ clearTimeout(t); });
    OPEN.lock = [];
    if (OPEN.show){ clearTimeout(OPEN.show); OPEN.show = 0; }
    /* A HIDE SETTLES THE LANDING TOO. The startLoad chain waiting on openingLand's promise must not hang when the
       sheet comes down by a skip, a failure, a picker or the 15 s cap: the waiters are released here (the chain
       continues into contentReadyFrame, which finds the sheet already down and does nothing further — and it
       checks the load generation first, so an older load can never lift a newer sheet), and the reveal/lift timers
       this hide replaces are cleared. */
    if (OPEN.revealTimer){ clearTimeout(OPEN.revealTimer); OPEN.revealTimer = 0; }
    if (OPEN.landTimer){ clearTimeout(OPEN.landTimer); OPEN.landTimer = 0; }
    if (OPEN.landWaiters.length){
      var waiters = OPEN.landWaiters;
      OPEN.landWaiters = [];
      waiters.forEach(function(resolve){ resolve(); });
    }
    if (!host) { OPEN.on = false; return; }
    var wasUp = !host.hidden;
    OPEN.on = false;
    try { document.body.classList.remove("opening-up"); } catch (e) { /* nothing to remove */ }
    /* IT OPENS UP, SLOWLY — AND IN TWO MOVES, NOT ONE. The two strips part along the seam and the sheet fades over PART_MS
       with the page held at zero the whole time; only once the sheet is hidden does `out` let the page rise. The page's own
       rise was folded into the same stretch before, which is what let the board show through the fading sheet (see
       holdPage). A hide with nothing to hide any more does not touch the page at all, so a skip or a failure cannot blank a
       page that was never covered. */
    host.classList.add("part");
    host.classList.remove("on");
    if (wasUp) holdPage();
    setTimeout(function(){
      if (OPEN.on) return;
      host.hidden = true;
      host.classList.remove("part");
      if (wasUp) releasePage();          // the sheet is gone: now the page may come up
    }, PART_MS);
  }
  function openingStart(id){
    if (!id) return;
    OPEN.wanted = String(id);
    /* ALREADY DRAWN, SO NOTHING OPENS — AND NOTHING HIDES THE PAGE EITHER. The class used to go on before this
       return, so a same-match reload (the box's upgrade, a board redelivered over the fragment) put `opening-up`
       on the body and only a later openingHide() took it off; the failure path that short-circuits on DRAWN never
       calls openingHide() at all, and `body.opening-up .wrap{visibility:hidden}` then held the whole content
       layer invisible for good — the black screen over an empty header. A reload of the match already on screen
       opens no sheet, so it must not take the page out of the picture either. */
    if (MATCH.loaded && String(MATCH.id) === String(id)) return;   // already drawn: nothing to open
    /* RESET FIRST, AND ONLY THEN HOLD THE PAGE ASIDE. openingHide() is also the reset for a previous sheet — the
       frame chain, the lock timers, the parting classes, a pending landing — and that resetting purpose is kept.
       But it also REMOVES `opening-up`, so the class has to go on after it, not before. The old order added the
       class and then called openingHide() in the same synchronous tick, which took it straight off again, so
       `body.opening-up .wrap{visibility:hidden}` (replay.css:1807) never applied while the sheet was up. That one
       rule is also what keeps #vsveil (z-index 9000, above the sheet's 8990, replay.css:1691) from painting over
       the wheel — the same rule hides #vsveil — so fixing the ordering covers the veil as well. */
    openingHide();
    /* IT OPENS ON THE PRESS, NOT ON A MISSED DEADLINE. This used to be a 220 ms timer, so a match whose record was
       already cached — every re-read of a match, every `filesHave`/`gameHave` open — finished the load before the
       sheet was allowed up and the wheel was never seen; the log then said `veil up 12 cards`, which is the OLD versus
       sheet, and the owner read it as "the slot machine did not open". A press is a deliberate act and the wheel is
       what a press looks like now, so it goes up in the same frame. The record landing is what starts the wind-down,
       and `OPEN_MIN_MS` keeps that from being an instant cut. */
    /* A REOPEN IS NOT A PRESS. `&r=1` is what the pak appends when it reopens this panel for something the page asked
       for — a wrong-match repair, or the band its first URL could not carry. The person already saw this match's wheel
       on the press that led here, so a second slot machine over a page that is about to be complete is the same match
       twice. Marked skipped rather than merely not played, so the versus sheet behind it does not take the opening's
       place either: the page simply appears. */
    if (String(HASH.r || "") === "1"){ OPEN.skipped = true; return; }
    /* `opening-up` goes on INSIDE the IIFE below, at the moment the sheet actually goes up — after the host check,
       so an early return can never leave the class (and with it `body.opening-up .wrap{visibility:hidden}`) on a
       page whose sheet never opened. */
    OPEN.skipped = false;
    OPEN.shownAt = Date.now();
    (function(){
      if (OPEN.wanted !== String(id)) return;
      var host = document.getElementById("opening");
      if (!host) return;
      openingShell();
      var who = document.getElementById("oWho"), note = document.getElementById("oNote"),
          sheet = document.querySelector("#opening .osheet");
      if (who) who.textContent = "waiting for the players";
      if (note) note.textContent = "the twelve heroes arrive with the match record";
      if (sheet) sheet.classList.remove("done");
      var rev = document.getElementById("oReveal");
      if (rev){ rev.classList.remove("on"); rev.innerHTML = ""; }
      host.classList.remove("part");
      /* THE PAGE STANDS ASIDE, AND NOT BY Z-INDEX. The opening is `position:fixed;inset:0` at z-index 8990 with an
         opaque background, and a score box still showed through it at the bottom right of a live screenshot (owner,
         2026-12-17). Whatever that element is, the reliable fix is not to out-rank it but to take the page out of
         the picture while the sheet is up: `body.opening-up` hides the content layer outright, so no stacking
         context and no future panel can leak — and the same rule (replay.css:1807) hides #vsveil (z-index 9000),
         which would otherwise paint over the wheel. It goes on HERE, with the sheet, and is removed by
         openingHide(), which is the one place the sheet comes down. It costs nothing when the opening never runs. */
      try { document.body.classList.add("opening-up"); } catch (e) { /* no body yet */ }
      /* BEFORE IT IS SHOWN, NOT AFTER: the wheel fades in over 300 ms and a page at 60 % behind a sheet at 40 % is a page
         you can read. The hold covers the fade-in as well as the fade-out. */
      holdPage();
      host.hidden = false;
      void host.offsetWidth;
      host.classList.add("on");
      OPEN.on = true;
      /* THE CAP THE OWNER ASKED FOR (2026-12-18): the wheel already waits for the record — openingLand only runs
         from startLoad's then, and any click or key skips it — but a load that never resolves must not hold the
         slot machine up for ever. 15 s, then the sheet comes down whatever the board is doing. Pushed on OPEN.lock
         so the normal landing (and a skip) clears it through openingHide. */
      OPEN.lock.push(setTimeout(function(){
        if (!OPEN.on) return;
        try { document.title = "2DPS:NOTE opening cap 15s"; } catch (e) {}
        openingHide();
      }, 15000));
      openingEnsureHeroes().then(function(){
        if (!OPEN.on) return;
        OPEN.pool = openingPool();
        if (!OPEN.pool.length){
          // no table at all: a wheel of empty frames is worse than the page behind it
          var line = document.getElementById("oNote");
          if (line) line.textContent = "the hero table has not answered \u00b7 waiting for the record";
          return;
        }
        OPEN.off = (OPEN.off || 0) + 5;
        openingRoll(OPEN.off);
      });
      /* A WHEEL WITH NO EXPLANATION IS A HANG. If nothing has landed in twelve seconds the line under the strips says
         what is actually happening, in the page's own words — the strips keep rolling, because they are the honest
         picture of "we still do not know", but the reader is told whether it is the network, the box or the provider.
         The reason and waiting cards take the opening down when they have real news, so this only ever appears over a
         load that is genuinely slow. */
      OPEN.lock.push(setTimeout(function(){
        if (!OPEN.on) return;
        var line = document.getElementById("oNote");
        if (!line) return;
        line.textContent = LOCAL.ok
          ? "the box has not named the players yet \u00b7 still asking"
          : "no helper answered \u00b7 asking the provider for the record";
      }, 12000));
    })();
  }

  /* ---------------- the versus veil ----------------
     Six a side from the official hero cards, arriving from the middle outward; then the sheet parts down the seam and
     the map is behind it, already warm. Two jobs in one: the reveal the owner asked for, and cover for the frames the
     engine spends building a 2560x1440 CEF surface — measured in game, the page holds 53-60 fps through the open while
     the game drops to about 12 for the first stretch (FINDINGS.md §13a). No script removes that; this makes it the
     seconds before the map, and holds the clock so nothing plays while it is covered.
     A click or any key skips it, and it happens once per match per document: re-reading the same match does not replay
     it. A page with no players — the picker, a failed load — never sees it at all. */
  var VEIL_HOLD_MS = 3400, VEIL_OPEN_MS = 820, veilTimer = 0, veilSeen = {};
  /* HOW LONG THE SHEET STAYS IS THE PAGE'S OWN ANSWER. The engine chokes for the first stretch of an open — measured in
     game at about 12 fps against the page's 53-60 (FINDINGS.md §13a) — so the sheet is worth holding until the panel is
     running smoothly again, and not one frame longer. "Smooth" is the page's own animation loop: 24 frames in a row at
     17.5 ms or less is ~57 fps, which is the refresh rate this panel runs at. A reader who would rather always see the
     full 3.4 s turns this off in the menu, and the fixed hold comes back. */
  var VEIL_MIN_MS = 3000, VEIL_MAX_MS = 11000, VEIL_SMOOTH_MS = 17.5, VEIL_SMOOTH_RUN = 60;
  var VEIL_EASE = true;                 // persisted in ps2d:ui as `ease`
  /* A RUN OF GOOD FRAMES IS NOT RECOVERY. Measured on the open at 01:30: the page averaged 38 fps over the first five
     seconds while the game was at 16, and a 24-frame run let the sheet go after 2.2 s — into the lag it was there to
     cover. Sixty frames in a row inside 17.5 ms is a full second of 57 fps with a hitch resetting it, and the average
     over the last sixty has to agree, so a burst between two slow frames cannot pass for smooth. */
  var veilRaf = { last: 0, run: 0, frames: [], sum: 0 }, veilShownAt = 0;
  /* FULLY LOADED, SAID PRECISELY. The sheet is covering work, so the only honest reason to open it is that the work is
     done: the match's own record drawn (that is why veilShow runs where it does), the demo families decoded, the item
     table and the player names in hand, and all twelve portraits decoded rather than still arriving. Each of those is
     counted here as it happens, from four different places, and `veilWarmDone()` is the one question the tick asks. */
  var veilWarm = { demo: false, items: false, names: false, art: 0, artTotal: 0 };
  function veilWarmDone(){
    return veilWarm.demo && veilWarm.items && veilWarm.names &&
           veilWarm.artTotal > 0 && veilWarm.art >= veilWarm.artTotal;
  }
  function veilMaybeOpen(){
    if (!veilUp || !veilWarmDone()) return;
    if ((Date.now() - veilShownAt) < VEIL_MIN_MS) return;   // the floor is held by the tick and the ceiling
    /* WARM IS NOT DRAWN. An image that finished decoding says nothing about whether the board behind it has a row yet, so
       the lift also asks the DOM (see contentMissing) and waits for the tick to have painted it once. The tick owns the
       lifting case because it is the only thing running every frame; VEIL_MAX_MS still bounds the whole wait. */
    if (contentMissing().length || CONTENT_PAINT.frames < 1) return;
    veilOpen();
  }
  /* WHO PAUSED THE CLOCK, ONCE. Two matches opened seconds apart used to leave the page paused for ever: the first
     sheet remembered "it was playing", the second sheet captured the false the first one had just written, and when
     both came down neither remembered to start again. Measured in game as `paintms=0 paints=0 frames=300` — a page
     running at 60 fps and painting nothing. The pause is owned by whether a sheet is up, not by whichever sheet it is.
     `veilGen` names the sheet that currently owns the one #vsveil host: every showing takes the next number, and a
     timer that fires for an older number is that sheet's late callback — it must not part a newer sheet's host,
     clear a newer sheet's hold, or restore a play intent a newer sheet has already spent. */
  var veilUp = false, veilWasPlaying = false, veilGen = 0;

  function syncPlayButton(){
    var b = document.getElementById("btnPlay");
    if (!b) return;
    b.classList.toggle("on", playing);
    b.textContent = playing ? "Pause" : "Play";
  }
  function veilCards(list, k0){
    return list.map(function(p, k){
      var art = HERO_CARD[p.hero] || p.icon || "";
      return '<figure class="vs-card" style="--k:' + (k0 + k) +
        (art ? ';--art:url(&quot;' + esc(art) + '&quot;)' : '') + '">' +
        (art ? '' : '<span class="blank"></span>') +
        '<figcaption><b>' + esc(p.name || "unknown") + '</b><i>' + esc(p.hero || "") + '</i></figcaption>' +
        '</figure>';
    }).join("");
  }
  function veilShow(){
    var host = document.getElementById("vsveil");
    if (!host || !players.length || veilSeen[MATCH.id]) return;
    veilSeen[MATCH.id] = true;
    var myGen = ++veilGen;      // this showing owns the host from here on
    var one = [], two = [];
    players.forEach(function(p){ (p.team === 2 ? two : one).push(p); });
    var line = (MATCH.id ? "match " + MATCH.id : "") + (DURATION ? " \u00b7 " + fmt(DURATION) : "");
    host.innerHTML =
      '<div class="sheet">' +
        '<div class="half l"><div class="side">' + veilCards(one, 0) + '</div></div>' +
        '<div class="half r"><div class="side">' + veilCards(two, one.length) + '</div></div>' +
        '<div class="seam"><span class="vs">VS</span>' +
          '<span class="mid">' + esc(line) + '</span>' +
          '<span class="teams"><i class="a"></i><span class="t1">' + esc(teamLabel(1)) + '</span>' +
          '<em>vs</em><span class="t2">' + esc(teamLabel(2)) + '</span><i class="b"></i></span>' +
        '</div>' +
        '<div class="glow"></div>' +
        '<div class="grain"></div>' +
      '</div>';
    host.classList.remove("open");
    host.hidden = false;
    if (veilTimer){ clearTimeout(veilTimer); veilTimer = 0; }
    // the page sits back while the sheet is up; it comes forward as the sheet parts
    try {
      document.body.classList.add("veiling");
      document.body.classList.remove("veil-open");
    } catch (e) { /* no body yet */ }
    veilWarm.demo = !!(DEMO && DEMO.ok && DEMO.rows);
    veilShownAt = Date.now();
    veilRaf.last = 0; veilRaf.run = 0; veilRaf.frames.length = 0; veilRaf.sum = 0;
    CONTENT_PAINT.frames = 0;
    /* the portraits are decoded here, counted, and only then is the card allowed to be the reason the sheet waits */
    veilWarm.art = 0; veilWarm.artTotal = 0;
    (one.concat(two)).forEach(function(p){
      var art = HERO_CARD[p.hero] || p.icon || "";
      if (!art) return;
      veilWarm.artTotal++;
      var probe = new Image();
      probe.onload = function(){ veilWarm.art++; veilMaybeOpen(); };
      probe.onerror = function(){ veilWarm.art++; veilMaybeOpen(); };   // a missing portrait is loaded, in its way
      probe.src = art;
    });
    var swVeil = document.getElementById("swVeil");
    if (swVeil) swVeil.classList.toggle("on", VEIL_EASE);
    /* ONE SECOND IN, WHILE IT IS COVERED. At 00:00 the record has nothing to draw yet — no marker has a sample behind it
       and the band is empty — so the sheet would uncover a map that fills in after the reader is already looking at it.
       Seeking to 00:01 puts the twelve players on the map, the band on its first column and the panes on their first
       rows, all behind the sheet; the cleanup below rewinds to 00:00 before playback starts, so the match is watched
       from its beginning and nothing is skipped. */
    /* WHY THIS IS CAPTURED BEFORE THE SEEK. seekTo() calls setClock(), and setClock() pauses. Warming the map to
       00:01 for the sheet therefore sets `playing` false, so a snapshot taken afterwards recorded "it was already
       paused" on every single open: the resume below never fired and the sheet parted on a frozen timeline and a
       motionless map — the fault logged as `veil gone playing=0`. What the resume needs is the reader's intent when
       the sheet covered the page, so that is read first and the page is moved for the preview second. */
    if (!veilUp){ veilWasPlaying = playing; veilUp = true; }
    try { if (DURATION > 1) seekTo(1); } catch (e) { /* no timeline yet */ }
    // the clock waits: the map is warm behind the sheet and nobody has looked at it yet
    playing = false;
    syncPlayButton();
    /* THE SHEET IS ALSO A WARMING ROOM. The map asks for the item table the first time a reader touches the build panel;
       asking for it here means it is already in hand when the sheet parts, and the two are the only fetches a loaded
       match still makes. Nothing here is drawn: it fills a table. */
    try {
      ensureItems().then(function(){ veilWarm.items = true; veilMaybeOpen(); },
                         function(){ veilWarm.items = true; veilMaybeOpen(); });
      fetchNames().then(function(){ veilWarm.names = true; veilMaybeOpen(); },
                        function(){ veilWarm.names = true; veilMaybeOpen(); });
    } catch (e) { veilWarm.items = true; veilWarm.names = true; }
    requestAnimationFrame(function(){ host.classList.add("in"); });
    // with easing on, the tick ends the hold the moment the page is smooth; this timer is the ceiling, not the plan
    veilTimer = setTimeout(function(){ veilOpen(myGen); }, VEIL_EASE ? VEIL_MAX_MS : VEIL_HOLD_MS);
    try { document.title = "2DPS:NOTE veil up " + (one.length + two.length) + " cards"; } catch (e) {}
  }
  function veilOpen(gen){
    /* A CALL THAT NAMES AN OLDER GENERATION IS A STALE SHEET'S LATE TIMER. Direct calls (a click or key skip, the
       tick's smoothness check, veilMaybeOpen) name none and act on whichever sheet is up now. */
    if (gen !== undefined && gen !== veilGen) return;
    var myGen = veilGen;
    var host = document.getElementById("vsveil");
    if (!host || host.hidden) return;
    if (veilTimer){ clearTimeout(veilTimer); veilTimer = 0; }
    host.classList.add("open");
    try { document.body.classList.add("veil-open"); } catch (e) { /* no body */ }
    veilTimer = setTimeout(function(){
      if (myGen !== veilGen) return;        // a newer sheet took the host while this one was parting
      host.classList.remove("in", "open");
      host.innerHTML = "";
      host.hidden = true;
      try {
        document.body.classList.remove("veiling");
        document.body.classList.remove("veil-open");
      } catch (e) { /* no body */ }
      // back to the first frame before it plays: the second shown while covered is a preview, not a head start
      try { if (clockT !== 0) seekTo(0); } catch (e) { /* no timeline */ }
      // the sheet is gone: whoever was playing when it went up plays again, and only then
      if (veilUp){
        veilUp = false;
        if (veilWasPlaying){ playing = true; syncPlayButton(); restartLoop(); }
        veilWasPlaying = false;
        try { document.title = "2DPS:NOTE veil gone playing=" + (playing ? 1 : 0); } catch (e) {}
      }
    }, VEIL_OPEN_MS);
  }
  /* ANY CLICK OR KEY ENDS WHICHEVER SHEET IS UP. The wheel is the longer of the two now that it opens on every press, so
     it listens to the same "let me in" the versus sheet always did; a skip does not re-open the versus sheet afterwards,
     because the reader has already said what they want to look at. */
  function openingSkip(){
    if (!OPEN.on) return;
    OPEN.skipped = true;
    openingHide();
  }
  document.addEventListener("keydown", function(){ openingSkip(); veilOpen(); }, true);
  document.addEventListener("click", function(){ openingSkip(); veilOpen(); }, true);

  /* The load itself, once we know the match is worth asking for. `mine` is the generation: if a newer load has started
     in the meantime, this one finishes its request and paints nothing. */
  function startLoad(id, mine, partial){
    /* THE FOOTER an upgrade pre-hides (ps2d-swapin) and the snapshot it is released against — set in the then
       below, released at the bottom of the success block or in the catch, so a failed load can never leave the
       footer invisible. */
    var tlSwap = null;
    loadMatch(id).then(function(){
      if (mine !== LOAD_GEN) return;
      /* A MATCH THAT IS ON SCREEN IS A MATCH THAT MUST NOT BE COVERED BY A LATER FAILURE. One entry per id, kept for
         the life of the document: `DRAWN` is what the failure path consults before it paints a card over a board. */
      DRAWN[String(id)] = 1;
      document.getElementById("reason").classList.remove("on");
      hidePicker();
      var tl = document.getElementById("tl");
      if (tl && UPGRADE_SWAP){
        /* THE FOOTER IS SWAPPED UNDER A FADE ON AN UPGRADE. The band can appear where none was (a scoreboard has
           no series) and .tl grows when it does — the one layout move this path still makes. So the footer is
           hidden with no transition FIRST (ps2d-swapin), everything below paints into it unseen, and the bottom of
           this block releases it: faded in if the markup actually changed, released instantly if it did not (an
           identical footer must not blink). */
        tlSwap = { el: tl, html: tl.innerHTML, nomatch: tl.classList.contains("nomatch") };
        try { tl.classList.add("ps2d-swapin"); } catch (e) { /* no classList: swap unwrapped */ }
      }
      if (tl) tl.classList.remove("nomatch");
      /* THE OLD VALUES WERE COPIED OUT WHEN THIS LOAD STARTED, not here: `loadInto` snapshots before `resetForMatch`
         empties the page, because a snapshot taken at this seam measured an emptied document and held nothing. The
         ghosts have been standing over the shell for the length of the fetch; `revealPlay` at the bottom of this block
         is what dissolves them. */
      setMapReady(mapReady());
      seasonRecord();
      seekFromHash();
      /* DEFAULT AT THE END (owner request 2026-12-18): a post-game board is read at its FINAL state — final souls,
         every item bought — and both the board rows and the kit strip draw at the playhead, so a clock parked near
         00:00 hid every late purchase (part of why items looked missing). Open at DURATION, paused, unless the URL
         named a time (#t=) or this is an upgrade of a match already on screen (never yank a reader's clock).
         Pressing Play at the end already seeks to 00:00 first (togglePlay), so play still replays from the start. */
      if (!UPGRADE && !HASH.t && DURATION > 1) seekTo(DURATION);
      buildMarkers();
      /* THE BAND IS BUILT FROM A LENGTH AND A SERIES, and a record still on request has neither: `DURATION` is 0 and
         every player list is empty. Building it anyway would divide by zero for the playhead's position and lay forty
         columns out over a zero-length match — the degenerate band the "needs the replay" note exists to avoid. So it
         is built when there is something to build it from, and the band's own empty state says which record would fill
         it. Everything else on this screen (the map art, the layers that were fetched) is drawn either way. */
      if (!recordPending()){
        buildTimeline();
        fitPlot();
        paintTimeline();
      }
      // A match whose replay is still being parsed has no map layers at all, and an empty map with a "waiting"
      // card is a worse answer than the post-game board — which is the same record, read from `match_info`: the
      // result, both teams, K/D/A, net worth, items, damage and the objective timeline. So the first paint is the
      // board, said out loud in the header, and the person's stored choice is left untouched (nothing is
      // remembered, so their next match opens the view they picked).
      if (partial && VIEW === "map"){
        setView("board", false);
        var line = document.getElementById("matchLine");
        if (line) line.textContent = "Match " + id + " \u00b7 " + Math.round(DURATION / 60) + " min \u00b7 board \u2014 map layers still parsing";
      }
      /* WHERE THIS FIRST PAINT CAME FROM DECIDES WHAT HAPPENS NEXT. A board read off the game's own screen is the
         freshest thing that exists for a match a minute old, and it is also the most incomplete: no positions, no
         band, no trooper layer. So the board is painted at once and the box is watched behind it — one line under the
         title saying what is still coming, and the ordinary load path re-entered the moment there is more. */
      if (MATCH_SOURCE === "the game's own scoreboard"){
        GAME.spent = true;
        /* THE BOARD IS UP AND THE BAND IS THE ONE THING A SCOREBOARD CANNOT HAVE, so this is the moment to say whether
           it is missing. It goes out after `2DPS:MATCH` has named the match, so the pak has already recorded what it
           served and can tell an answer from a request. */
        askBandOnce(id);
        /* AND THE WHOLE GRAPH MENU, which is where that band comes from when the URL carried neither. One ask, then the
           pak streams a fragment per type; `soulsCollected` is the first of the two this page draws and the pass reads
           it first on purpose, so the band is one and a half seconds behind this line rather than eleven. */
        askGraphsOnce(id);
        /* THE BAND THE FRAGMENT ITSELF CARRIED lands first; the graph stream, when it arrives, outranks it and
           writes the same slots afterwards. */
        landBoardBand();
        /* A SERIES THAT ARRIVED BEFORE THIS LOAD STARTED LANDS HERE, which is the reload case: the fragment was read at
           boot into `GRAPHS`, and this is the first moment the band has a duration and forty columns. */
        landGraphBand();
        watchBox(id);
        paintNote(id, null);          // "asked", until the first /status answer has numbers in it
      } else if (demoMissing()){
        /* THE DOCUMENT IS HERE AND THE LAYERS ARE NOT. That is a page with a board and no troopers, which reads as a
           failure unless something says what is coming — so the note goes up and the box is asked, whatever the
           helper's state word said at load time. THIS is the case that used to be silent: the first open of a match
           the box was still working on drew the record (from cache or the provider) and started nothing at all, and
           only a reload — which asked /status again — brought the waiting path back. */
        watchBox(id);
        paintNote(id, null);
      } else {
        hideNote();                   // nothing left to fetch: the note has no reason to exist
      }
      paintAll();
      paintStats();
      if (VIEW === "board") renderBoard();
      /* THE SWAP READS AS ONE TRANSITION, and it is a crossfade: the ghosts taken above are the values that were here
         before this paint, so the two waves now run on those while the new text comes up in their place. Both halves
         are needed — a snapshot with no play is a layer of last match's numbers left lying over this one. */
      revealPlay();
      /* the upgrade's one-shot is spent: the footer comes back — faded in if the band changed, released without a
         blink if it did not — and every later repaint (a view switch, a sort, a late item table) takes the
         ordinary path again. */
      if (tlSwap){
        var tlChanged = tlSwap.el.innerHTML !== tlSwap.html ||
          tlSwap.el.classList.contains("nomatch") !== tlSwap.nomatch;
        swapFadeRelease(tlSwap.el, tlChanged);
        tlSwap = null;
      }
      UPGRADE_SWAP = false;
      /* THE CARDS ARE THE REVEAL, when they were seen. If the opening was on screen it has already shown the twelve
         heroes landing one at a time; playing the versus sheet over it would be the same roster twice in a row, so the
         sheet is skipped and the page simply appears. A load fast enough to arrive before the opening (220 ms) keeps
         the sheet — that is the case the sheet was designed for. */
      var sawOpening = OPEN.on || OPEN.skipped || UPGRADE;
      openingLand().then(function(){
        if (mine !== LOAD_GEN) return;     // a newer load owns the page now: this chain must not lift its sheet
        /* THE WHEEL LIFTS ON THE PAGE, NOT ON THE RECORD. `openingLand` resolves when the line-up has settled —
           since the landing fix, when the strips have ACTUALLY stopped (openSettled), not on a wall-clock guess —
           which is a fact about the animation and not about the board, the scoreline, the twelve markers or the map
           plate. Those are read now, with a ceiling, so a sheet never uncovers a pane that has not been drawn and
           never waits for one that is not coming. */
        contentReadyFrame(function(){
          openingHide();
          /* the generation is re-checked before the veil, not before the hide: the guard above already stopped any
             chain whose load was superseded while it waited on the landing, and this second check covers a newer
             load that began during the gate's own wait — its sheet is not ours to play a veil over. (The hide
             itself stays first in this callback; the sheet it lifts is the one this load raised.) */
          if (mine !== LOAD_GEN) return;
          if (!sawOpening) veilShow();   // the versus sheet, over a map that is already drawn behind it
        });
      });
      fetchNames();                  // never awaited: a name arrives when it arrives, and its absence changes nothing
      restartLoop();                 // one chain, restarted: never a second one beside it
      /* AND THE READER'S PLACE, when this load is an upgrade of a match they were already watching. The clock goes
         back to the second they had, and playback resumes if it was playing — a record that arrives must feel like the
         map filling in, not like the page restarting. */
      if (RESUME && String(RESUME.id) === String(id)){
        var back = Math.max(0, Math.min(Number(RESUME.t) || 0, Math.max(0, DURATION - 1)));
        var wasPlaying = !!RESUME.playing;
        RESUME = null;
        try { seekTo(back); } catch (e) { /* no timeline yet */ }
        if (wasPlaying){ playing = true; syncPlayButton(); restartLoop(); }
      }
    }).catch(function(e){
      if (mine !== LOAD_GEN) return;
      var why = String((e && e.message) || e);
      var wasSwap = UPGRADE_SWAP;
      UPGRADE_SWAP = false;
      /* release the footer an upgrade pre-hid, so a failed load can never leave it invisible */
      if (tlSwap){ swapFadeRelease(tlSwap.el, true); tlSwap = null; }
      /* NOTHING DISSOLVES INTO A FAILURE. The outgoing values have been standing in the ghost layer since `loadInto`
         snapshotted them; every way out of this catch is a card or a note, and a card under a ghost's numbers is worse
         than either alone. */
      revealGhostClear();
      /* AN UPGRADE THAT FAILED IS NOT A MATCH THAT FAILED. When a board is already on screen for this id, the second
         load is an upgrade attempt, and covering a readable scoreboard with "the provider did not answer" would throw
         away the thing the reader opened the panel for. The note keeps saying what the box is doing instead. */
      if (DRAWN[String(id)]){
        /* THE SHEET COMES DOWN AND THE BOARD SAYS WHAT IT KNOWS. This load gave up, but the match was drawn once
           already, so the failure must not leave a sheet (or the opening's `opening-up` hold, which hides .wrap
           outright) standing over the page, and it must not leave #rb childless either: resetForMatch emptied it
           when this load started, and nothing else refills it on this path. The empty state renderBoard draws is
           the same sentence a tab switch would show. ON AN UPGRADE, though, resetForMatch kept the nodes
           (keepDom) — the old board is still on screen and readable, so it stays and the note says what the box
           is doing; only a load that emptied the page needs the empty state drawn back into it. */
        openingHide();
        if (VIEW === "board" && !wasSwap) renderBoard();
        paintNote(id, null); return;
      }
      openingHide();                 // no roster is coming: the reason card behind it says why
      var line = document.getElementById("matchLine");
      if (line) line.textContent = "Match " + id + " \u00b7 not loaded";
      // A 429 is not a missing match: the provider is well and asking us to slow down, which is a different thing to
      // say and a different thing to do about it. Both leave the Retry button useful.
      if (/HTTP 429/.test(why)){
        /* CAUSE (throttled): the page's own provider fetch answered 429 — record it (with the real wait when the
           answer carried one) so the waiting area can say Valve is throttling, with seconds when known. */
        CAUSE.throttled = true;
        if (e && e.quota && isFinite(+e.quota.wait) && +e.quota.wait > 0) CAUSE.throttleWait = Math.round(+e.quota.wait);
        failPage("THE PROVIDER ASKED US TO WAIT", rateLimitedBody(e), "rate-limited");
        preferCompanionWait(id, e);       // the companion knows when IT last asked: prefer its count, once
      } else if (/HTTP 404/.test(why)){
        failPage("MATCH NOT IN THE API YET",
          "The provider has no record of this match. One played in the last few minutes has usually not been ingested; anything much older than that is not coming.", "not-ingested");
      } else {
        failPage("THE PROVIDER DID NOT ANSWER", why, "api-error");
      }
    });
  }

  // Retry re-asks, and drops this match's cached metadata first so a retry is a real question rather than the same
  // answer out of localStorage.
  document.getElementById("rRetry").addEventListener("click", function(){
    try { localStorage.removeItem(CACHE_PREFIX + API + "/matches/" + matchId(CURRENT || HASH.m) + "/metadata"); } catch (e) { /* no cache */ }
    if (matchId(CURRENT || HASH.m)) openMatch(CURRENT || HASH.m, false); else showPicker();
  });

  /* ---------------- the picker's own controls ----------------
     The rule is the same one the query string is judged by, so the button and the address bar can never disagree about
     what a match id is. Escape belongs to nothing here: a panel that closes on an escape key would be closed by the
     game's own dismissal, which is not this card's business. */
  var pickInput = document.getElementById("pickInput"), pickOpenBtn = document.getElementById("pickOpen");
  function pickSync(){
    if (!pickOpenBtn) return;
    pickOpenBtn.disabled = !matchId(pickInput.value);
  }
  if (pickInput){
    pickInput.addEventListener("input", pickSync);
    pickInput.addEventListener("keydown", function(ev){
      if (ev.key === "Enter"){
        ev.preventDefault();
        if (matchId(pickInput.value)) openMatch(pickInput.value, true);   // the same rule as the button
        return;
      }
      if (ev.key === "Escape") ev.stopPropagation();                      // nothing to close here
    });
  }
  if (pickOpenBtn) pickOpenBtn.addEventListener("click", function(){ openMatch(pickInput.value, true); });

  setView(cacheGet(VIEW_STORE, Infinity) || "map", false);

  /* A LINK IS A LINK ON THE FIRST LOAD TOO. `#v=` was only read on a hash CHANGE, so a shared link opened whichever view
     the browser had stored last and looked exactly like a deep link that does not work — which is the one case a link is
     used. The stored view stays the default and a hash naming a real view overrides it before anything is drawn. */
  (function(){
    var hv = /(?:^|[#&])v=([a-z]+)/.exec(location.hash);
    if (hv && VIEWS[hv[1]]) setView(hv[1], false);
  })();

  /* A HASH CHANGE IS NOT A RELOAD. Chromium treats `#v=vs` typed into the address bar as a same-document navigation, so
     boot() never runs again and the page keeps the tab it had — which looks exactly like a broken deep link. Read the
     hash on every change: a view switches if it names one, and a match loads if it names a different one. */
  window.addEventListener("hashchange", function(){
    /* A FRAGMENT IS ALSO HOW THE PAK HANDS OVER A BOARD ITS FIRST URL COULD NOT CARRY, and that one is a paint rather
       than a navigation: `#g=<payload>` into a page that is already holding the previous values is what lets the
       reveal be a crossfade instead of a reload. See `deliverBoard`. It runs first because a delivery that names its
       own match also names the page's next load, and doing it the other way would load twice. */
    deliverBoard();
    /* AND THE SERIES THE PAK STREAMS BEHIND IT, one fragment per type. Same channel, same rule: applied in place, and
       the record's own band outranks it. */
    deliverGraph();
    var hv = /(?:^|[#&])v=([a-z]+)/.exec(location.hash), hm = /(?:^|[#&])m=(\d{6,20})/.exec(location.hash);
    if (hv && VIEWS[hv[1]]) setView(hv[1], false);
    if (hm && String(hm[1]) !== String(MATCH.id)) openMatch(hm[1], false);
    // the season-fights layer is linkable too, so a map can be sent to someone and open the way it was looked at
    if (/(?:^|[#&])season=1/.test(location.hash)) setSeasonLayer(true);
  });

  /* ---------------- DEBUG MODE driving (runs only with ?debug=swap or ?debug=opening) ----------------
     ?debug=swap     draws board fixture A from the payload the pak's format uses (gameBoard builds the document,
                     so no network is needed), then after &delay= ms delivers fixture B through the REAL fragment
                     channel — location.hash -> hashchange -> deliverBoard -> loadInto -> UPGRADE -> resetForMatch
                     (keepDom) -> the in-place painters -> revealSnapshot/revealHold/revealFade. Click or any key
                     repeats the cycle with the payloads alternating, so the swap can be watched over and over
                     without a reload. Fixture A carries no band columns and fixture B carries them, which mirrors
                     the real in-game order (scoreboard first, record with its band later).
     ?debug=opening  runs the real opening chain (openingStart -> openingRoll/rollFrame -> swapToReal ->
                     openingLand) on the fixture record. Press R to replay it without a reload.
     Tuning, by query param or by editing window.PS2DDebug.cfg before boot:
       &delay= ms    pause between board A and the upgrade delivery (default 1500)
       &fade= ms     REVEAL.FADE_MS for the crossfade (default: leave the production value)
       &openmin= ms  OPEN_MIN_MS wheel floor (opening mode; default: leave the production value)
       &rollmin= ms  ROLL_MIN_MS wheel floor (opening mode; default: leave the production value)
     Every phase logs with a DEBUG prefix to the console and to the title channel (noteLine), so a screen grab
     catches the state in the tab strip. Fixtures: debug/fixtures/boards.js — payload rows only, no secrets. */
  var DEBUG_CFG = { delay: 1500, fade: 0, openmin: 0, rollmin: 0 };
  var DEBUG_CYCLE = 0;
  function dbgNum(key, dflt){
    try {
      var m = new RegExp("[?&]" + key + "=(\\d+)").exec(String(location.search || ""));
      return m && isFinite(+m[1]) ? +m[1] : dflt;
    } catch (e) { return dflt; }
  }
  function debugPayload(which, at){
    var B = window.PS2D_DEBUG_BOARDS;
    if (!B) return "";
    var rows = (which === "B" ? B.rowsB : B.rowsA).map(function(r){
      return [r.slot, r.account || 0, r.hero || 0, r.net_worth || 0, r.kills || 0, r.deaths || 0, r.assists || 0,
        r.player_damage || 0, 0, 0, r.mvp_rank || 0, r.name ? encodeURIComponent(r.name) : ""].join(".");
    });
    /* the pak's payload shape, three passes for the self-counting length field (see tests/deliver_board.test.js) */
    var fields = ["3", B.id, B.duration_s, B.winning_team,
      which === "B" ? B.score0B : B.score0A, which === "B" ? B.score1B : B.score1A, at,
      rows.join("!"), (which === "B" ? (B.bandB || []) : (B.bandA || [])).join("."), "", ""];
    var body = fields.join("~"), len = "";
    for (var pass = 0; pass < 3; pass++){
      var next = String(body.length + 1 + len.length);
      if (next === len) break;
      len = next;
    }
    return body + "~" + len;
  }
  function debugDeliver(which){
    var raw = debugPayload(which, Date.now());
    if (!raw){ dbgLog("no fixture boards loaded"); return; }
    DELIVER.id = "";                    /* debug only: the once-per-document guard would block the repeat cycles */
    dbgLog("deliver board " + which + " (" + raw.length + " chars) via #g= -> deliverBoard -> loadInto (UPGRADE)");
    location.hash = "g=" + encodeURIComponent(raw);   /* the real channel: hashchange -> deliverBoard */
  }
  function debugSwapCycle(){
    DEBUG_CYCLE++;
    dbgLog("swap cycle " + DEBUG_CYCLE + " begin");
    debugDeliver(DEBUG_CYCLE % 2 === 1 ? "B" : "A");
  }
  function debugBoot(done){
    DEBUG_CFG.delay = dbgNum("delay", DEBUG_CFG.delay);
    DEBUG_CFG.fade = dbgNum("fade", 0);
    DEBUG_CFG.openmin = dbgNum("openmin", 0);
    DEBUG_CFG.rollmin = dbgNum("rollmin", 0);
    if (DEBUG_CFG.fade > 0) REVEAL.FADE_MS = DEBUG_CFG.fade;       /* window.PS2DRevealCfg === REVEAL, so this is live-tunable too */
    if (DEBUG === "opening"){
      if (DEBUG_CFG.openmin > 0) OPEN_MIN_MS = DEBUG_CFG.openmin;
      if (DEBUG_CFG.rollmin > 0) ROLL_MIN_MS = DEBUG_CFG.rollmin;
    }
    window.PS2DDebug = { cfg: DEBUG_CFG, swap: debugSwapCycle, payload: debugPayload };
    var s = document.createElement("script");
    s.src = "debug/fixtures/boards.js";
    s.onload = function(){
      try {
        var B = window.PS2D_DEBUG_BOARDS || {};
        if (DEBUG === "opening"){
          /* the fixture record is already in hand; the wheel plays on the open and R replays it */
          GAME = gameBoard(debugPayload("A", Date.now()));
          if (GAME) GAME.spent = false;
          dbgLog("opening mode: OPEN_MIN_MS=" + OPEN_MIN_MS + " ROLL_MIN_MS=" + ROLL_MIN_MS + " — press R to replay");
          document.addEventListener("keydown", function(ev){
            if (ev.key !== "r" && ev.key !== "R") return;
            dbgLog("opening replay (R)");
            MATCH = { id: "", loaded: false, why: "" };
            DELIVER.id = "";
            loadInto(String(B.id || ""));
          });
        } else {
          /* swap mode: no wheel and no versus veil over the draw — the swap is what is being watched
             (OPEN.skipped marks the opening as seen, which is what keeps veilShow from playing) */
          openingStart = function(){ dbgLog("opening skipped (debug swap)"); };
          OPEN.skipped = true;
          GAME = gameBoard(debugPayload("A", Date.now()));
          if (GAME) GAME.spent = false;
          dbgLog("swap mode: board A from fixture; upgrade B in " + DEBUG_CFG.delay + "ms; click or press any key to repeat");
          setTimeout(debugSwapCycle, DEBUG_CFG.delay);
          document.addEventListener("click", debugSwapCycle);
          document.addEventListener("keydown", debugSwapCycle);
        }
      } catch (e) { dbgLog("debug setup failed: " + ((e && e.message) || e)); }
      done();
    };
    s.onerror = function(){ dbgLog("debug fixtures failed to load"); done(); };
    document.head.appendChild(s);
  }

  uixApply();

  /* A FRAGMENT THAT SURVIVED A RELOAD IS STILL A SERIES. Nothing here draws it: `GRAPHS` is the store, and the load that
     `boot()` starts lands the band once the match has a duration and a set of columns to lay it over. */
  deliverGraph();

  if (DEBUG) debugBoot(boot); else boot();
})();
