/* THE WHEEL'S FACES ARE THE FILES BESIDE THE PAGE. `openingPool()` and the landing both draw `img/heroes/<id>_sq.webp`,
   cut once from the official 280x380 card by `tools/hero_squares.py` in the mod repository. Nothing at runtime can tell
   that a file is missing until a card comes up empty, so this holds the three things that would otherwise rot:

     1. every hero the wheel may draw has its square (the released roster, i.e. not in_development / not disabled);
     2. the file is square, and at least as wide as the card it is drawn into (112 px is the smallest the CSS allows);
     3. the table still marks the unreleased heroes, because that flag is what keeps their black placeholder cards out.

   Run: node tests/hero_squares.test.js   (from the page repository root) */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const heroes = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/heroes.json'), 'utf8'));

let fail = 0;
function check(ok, what) {
  if (!ok) { fail++; console.log('FAIL ' + what); } else { console.log('ok   ' + what); }
}
function webpSize(file) {
  const b = fs.readFileSync(file);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return null;
  const kind = b.toString('ascii', 12, 16);
  if (kind === 'VP8X') return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };   // extended header
  if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (kind === 'VP8L') {
    const bits = b.readUInt32LE(21);
    return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

const released = heroes.filter(h => h.in_development !== true && h.disabled !== true);
check(released.length >= 12, 'the released roster is bigger than one wheel (' + released.length + ' heroes)');

let missing = [], wrong = [];
released.forEach(h => {
  const file = path.join(ROOT, 'img/heroes/' + h.id + '_sq.webp');
  if (!fs.existsSync(file)) { missing.push(h.id + ':' + h.name); return; }
  const size = webpSize(file);
  if (!size || size.w !== size.h || size.w < 112) wrong.push(h.id + ':' + h.name + ' ' + (size ? size.w + 'x' + size.h : 'unreadable'));
});
check(missing.length === 0, 'every released hero has a square' + (missing.length ? ' — missing ' + missing.join(', ') : ''));
check(wrong.length === 0, 'every square is square and at least 112px wide' + (wrong.length ? ' — ' + wrong.join(', ') : ''));

const unreleased = heroes.filter(h => h.in_development === true || h.disabled === true);
check(unreleased.length > 0, 'the unreleased heroes are still flagged (' + unreleased.length + '), so the wheel filters them');

/* AND THE PAGE ASKS FOR THOSE FILES. A pool that never mentions `img/heroes` would leave every check above green while
   the wheel went back to the 50px minimap icons. */
const page = fs.readFileSync(path.join(ROOT, 'js/page.js'), 'utf8');
check(/img\/heroes\/" \+ h\.id \+ "_sq\.webp"/.test(page), 'page.js builds the square url from the hero id');
check(/function heroSquare\(id, fallback\)/.test(page), 'one resolver, so wheel and landing cannot disagree');
check(/HERO_SQ\[hid\]/.test(page) || /heroSquare\(hid/.test(page), 'the landing resolves a player name to that id');

if (fail) { console.log('\n' + fail + ' check(s) failed'); process.exit(1); }
console.log('\nall square-art checks passed');
