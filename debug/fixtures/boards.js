/* DEBUG FIXTURES for ?debug=swap and ?debug=opening — loaded ONLY in debug mode (js/page.js injects this script
   when the debug param is present; production never requests it). Payload rows only: no secrets, no network, no
   writes. The page's debug block turns these rows into the pak's #g= payload format (see debugPayload in
   js/page.js and tests/deliver_board.test.js for the format).
   Fixture A mirrors the real in-game first state (the game's own scoreboard: numbers, no band columns).
   Fixture B mirrors the record that lands later: bigger, different numbers and the band columns, so the swap is
   visible in the text and in the band appearing under the footer's fade. */
window.PS2D_DEBUG_BOARDS = (function(){
  function rows(base){
    var out = [];
    for (var i = 0; i < 12; i++){
      out.push({
        slot: i,
        account: 417558716 + i,
        hero: (i % 12) + 1,
        net_worth: base.net + i * 137,
        kills: base.kills + (i % 5),
        deaths: base.deaths + (i % 4),
        assists: base.assists + (i % 6),
        player_damage: base.damage + i * 311,
        mvp_rank: 0,
        name: (base.names[i % base.names.length]) + " " + (i + 1)
      });
    }
    return out;
  }
  var names = ["Vex", "Morrow", "Kestrel", "Dain", "Sable", "Orrin", "Pike", "Wren", "Talon", "Brigg", "Ash", "Rook"];
  return {
    id: "155839699",
    duration_s: 2633,
    winning_team: 1,
    score0A: 41, score1A: 28,
    score0B: 57, score1B: 32,
    bandA: [],
    bandB: [0, -1, 2, 1, -2, 3, -1, 0, 2, -3, 1, 0, -2, 2, 1, -1],
    rowsA: rows({ net: 8200, kills: 2, deaths: 5, assists: 4, damage: 5200, names: names }),
    rowsB: rows({ net: 14600, kills: 6, deaths: 3, assists: 9, damage: 11800, names: names })
  };
})();
