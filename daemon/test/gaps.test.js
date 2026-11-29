'use strict';
const test = require('node:test');
const assert = require('node:assert');
const gaps = require('../gaps');

const S = 0.1;
// A made-up 2 m × 2 m room and a table in the middle of a second room.
const MAP = {
  id: 'P', version: 'V',
  rooms: [
    { key: '0', name: 'Den', polygon: [[0, 0], [2, 0], [2, 2], [0, 2]] },
    { key: '1', name: 'Nook', polygon: [[3, 0], [5, 0], [5, 2], [3, 2]] }
  ],
  objects: [{ type: 'table/dining', polygon: [[3.5, 0.5], [4.5, 0.5], [4.5, 1.5], [3.5, 1.5]] }]
};
// Coverage of every cell in a box except those `skip` returns true for.
function cover (x0, x1, y0, y1, skip = () => false) {
  const cells = [];
  for (let i = Math.round(x0 / S); i <= Math.round(x1 / S); i++) for (let j = Math.round(y0 / S); j <= Math.round(y1 / S); j++) if (!skip(i * S, j * S)) cells.push([i * S, j * S]);
  return { cell: [S, S], cells };
}
const topLeftMissing = cover(0, 2, 0, 2, (x, y) => x < 0.8 && y > 1.2);

test('full coverage is 100% with nothing missed', () => {
  const [den] = gaps.roomCoverage(MAP, cover(0, 2, 0, 2), ['0']);
  assert.strictEqual(den.pct, 100);
  assert.deepStrictEqual(den.missed, []);
});

test('a missed corner is measured and named as seen on the map', () => {
  const [den] = gaps.roomCoverage(MAP, topLeftMissing, ['0']);
  assert.ok(den.pct > 80 && den.pct < 95, `pct ${den.pct}`);
  assert.strictEqual(den.missed.length, 1);
  assert.strictEqual(den.missed[0].where, 'the top-left corner');
  assert.ok(den.missed[0].areaM2 > 0.2);
  // Rotated a quarter turn on the Map page, the same spot is bottom-left.
  const [rot] = gaps.roomCoverage(MAP, topLeftMissing, ['0'], { rotate: 1 });
  assert.strictEqual(rot.missed[0].where, 'the bottom-left corner');
});

test('floor under a table is not counted', () => {
  const [nook] = gaps.roomCoverage(MAP, cover(3, 5, 0, 2, (x, y) => x > 3.6 && x < 4.4 && y > 0.6 && y < 1.4), ['1']);
  assert.strictEqual(nook.pct, 100);
});

test('whole-house cleans cover every room; specks are ignored', () => {
  const all = gaps.roomCoverage(MAP, cover(0, 5, 0, 2, (x, y) => Math.abs(x - 1) < 0.01 && Math.abs(y - 1) < 0.01), null);
  assert.deepStrictEqual(all.map((r) => r.key), ['0', '1']);
  assert.ok(all.every((r) => r.missed.length === 0));
});

test('a spot missed in most cleans is chronic, and a new miss there is "again"', () => {
  const runs = [
    { rooms: ['0'], cov: topLeftMissing },
    { rooms: ['0'], cov: topLeftMissing },
    { rooms: [], cov: cover(0, 5, 0, 2, (x, y) => x < 0.8 && y > 1.2) },
    { rooms: ['0'], cov: cover(0, 2, 0, 2) }
  ];
  const chronic = gaps.chronicGaps(MAP, runs);
  assert.strictEqual(chronic.rooms.length, 1);
  assert.strictEqual(chronic.rooms[0].key, '0');
  assert.strictEqual(chronic.rooms[0].runs, 4);
  assert.strictEqual(chronic.rooms[0].patches[0].where, 'the top-left corner');
  const now = gaps.roomCoverage(MAP, topLeftMissing, ['0']);
  assert.match(gaps.summary(now, chronic, S), /^Den \d+% \(missed the top-left corner again, [\d.]+ m²\)$/);
  // Too few cleans of a room: nothing chronic yet.
  assert.deepStrictEqual(gaps.chronicGaps(MAP, runs.slice(0, 2)).rooms, []);
});

test('compact drops cell lists for storage', () => {
  const [den] = gaps.compact(gaps.roomCoverage(MAP, topLeftMissing, ['0']));
  assert.ok(!('cells' in den.missed[0]));
});
