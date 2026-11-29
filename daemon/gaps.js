'use strict';
// How much of each room a clean actually covered, and which spots keep being
// missed. Works on the saved map's room outlines and a clean's coverage cells
// (from iRobot's cloud). Pure functions, no I/O.

const MIN_PATCH_M2 = 0.2;      // ignore missed specks smaller than this
const CHRONIC_SHARE = 0.75;    // missed in at least this share of cleans...
const CHRONIC_MIN_RUNS = 3;    // ...of at least this many cleans of the room

function inside (poly, x, y) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

// Tables and similar furniture the robot recognised: floor under them is
// mostly chair legs and isn't counted.
function furnitureOf (map) {
  return (map.objects || []).filter((o) => /table|sofa|couch|bed/.test(o.type || '') && o.polygon && o.polygon.length);
}

// Grid cells (indices at the coverage cell size) of a room's cleanable floor.
function roomCells (room, size, furniture) {
  const xs = room.polygon.map((p) => p[0]), ys = room.polygon.map((p) => p[1]);
  const out = [];
  for (let i = Math.round(Math.min(...xs) / size); i <= Math.round(Math.max(...xs) / size); i++) {
    for (let j = Math.round(Math.min(...ys) / size); j <= Math.round(Math.max(...ys) / size); j++) {
      const x = i * size, y = j * size;
      if (inside(room.polygon, x, y) && !furniture.some((o) => inside(o.polygon, x, y))) out.push([i, j]);
    }
  }
  return out;
}

// Covered-cell lookup. A cell counts as cleaned if it or a neighbour was
// covered: the coverage grid and the room outlines don't line up exactly.
function coveredLookup (cov) {
  const size = cov.cell[0];
  const set = new Set((cov.cells || []).map(([x, y]) => `${Math.round(x / size)},${Math.round(y / size)}`));
  return (i, j) => {
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (set.has(`${i + a},${j + b}`)) return true;
    return false;
  };
}

// Join neighbouring cells into patches; drop specks.
function patches (cells, size) {
  const left = new Map(cells.map((c) => [`${c[0]},${c[1]}`, c]));
  const out = [];
  for (const [k, start] of left) {
    if (!left.has(k)) continue;
    left.delete(k);
    const group = []; const queue = [start];
    while (queue.length) {
      const [i, j] = queue.pop();
      group.push([i, j]);
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const kk = `${i + a},${j + b}`;
        if (left.has(kk)) { queue.push(left.get(kk)); left.delete(kk); }
      }
    }
    if (group.length * size * size >= MIN_PATCH_M2) out.push(group);
  }
  return out.sort((a, b) => b.length - a.length);
}

// Map metres -> the orientation the Map page shows (same as MapPage.qml).
function viewPoint (view, x, y) {
  let a = view && view.mirror ? -x : x, b = y;
  for (let i = 0; i < ((view && view.rotate) || 0); i++) { const t = a; a = -b; b = t; }
  return [a, b];
}

// "the top-left corner", "the right side", "the middle", as seen on the map.
function whereInRoom (group, size, room, view) {
  const pts = room.polygon.map((p) => viewPoint(view, p[0], p[1]));
  const x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0]));
  const y0 = Math.min(...pts.map((p) => p[1])), y1 = Math.max(...pts.map((p) => p[1]));
  const c = group.reduce((a, [i, j]) => [a[0] + i * size, a[1] + j * size], [0, 0]).map((v) => v / group.length);
  const [cx, cy] = viewPoint(view, c[0], c[1]);
  const fx = (cx - x0) / Math.max(1e-6, x1 - x0), fy = (cy - y0) / Math.max(1e-6, y1 - y0);
  const col = fx < 1 / 3 ? 'left' : fx > 2 / 3 ? 'right' : null;
  const row = fy > 2 / 3 ? 'top' : fy < 1 / 3 ? 'bottom' : null;
  if (col && row) return `the ${row}-${col} corner`;
  if (col || row) return `the ${col || row} side`;
  return 'the middle';
}

const round1 = (v) => Math.round(v * 10) / 10;

// Coverage of each room a clean was asked to do (all rooms for a whole-house
// clean): floor area, percent covered, and the missed patches.
function roomCoverage (map, cov, roomKeys, view) {
  const size = cov.cell[0];
  const furniture = furnitureOf(map);
  const hit = coveredLookup(cov);
  const wanted = roomKeys && roomKeys.length ? map.rooms.filter((r) => roomKeys.includes(r.key)) : map.rooms;
  return wanted.filter((r) => r.polygon && r.polygon.length > 2).map((r) => {
    const cells = roomCells(r, size, furniture);
    const missed = cells.filter(([i, j]) => !hit(i, j));
    return {
      key: r.key,
      name: r.name || `Room ${r.key}`,
      floorM2: round1(cells.length * size * size),
      pct: cells.length ? Math.round(100 * (cells.length - missed.length) / cells.length) : null,
      missed: patches(missed, size).map((g) => ({ areaM2: round1(g.length * size * size), where: whereInRoom(g, size, r, view), cells: g }))
    };
  });
}

// Spots missed in most cleans of a room. `runs` are completed cleans on the
// saved map: [{ rooms: [keys] (empty = whole house), cov }].
function chronicGaps (map, runs, view) {
  if (!runs.length) return { cell: null, rooms: [] };
  const size = runs[0].cov.cell[0];
  const furniture = furnitureOf(map);
  const out = [];
  for (const r of map.rooms) {
    if (!r.polygon || r.polygon.length < 3) continue;
    const mine = runs.filter((x) => !x.rooms.length || x.rooms.includes(r.key));
    if (mine.length < CHRONIC_MIN_RUNS) continue;
    const hits = mine.map((x) => coveredLookup(x.cov));
    const often = roomCells(r, size, furniture).filter(([i, j]) => hits.filter((h) => !h(i, j)).length / hits.length >= CHRONIC_SHARE);
    const groups = patches(often, size);
    if (!groups.length) continue;
    out.push({
      key: r.key, name: r.name || `Room ${r.key}`, runs: mine.length,
      patches: groups.map((g) => ({ areaM2: round1(g.length * size * size), where: whereInRoom(g, size, r, view), cells: g.map(([i, j]) => [round1(i * size * 100) / 100, round1(j * size * 100) / 100]) }))
    });
  }
  return { cell: size, rooms: out };
}

// Does a missed patch from one clean overlap a chronic patch of that room?
function isRepeat (patch, chronicRoom, size) {
  if (!chronicRoom) return false;
  const keys = new Set(chronicRoom.patches.flatMap((p) => p.cells.map(([x, y]) => `${Math.round(x / size)},${Math.round(y / size)}`)));
  const overlap = patch.cells.filter(([i, j]) => keys.has(`${i},${j}`)).length;
  return overlap >= Math.max(2, patch.cells.length * 0.3);
}

// One line for the activity log, e.g.
// "Entrance Hallway 81% (missed the top-left corner again, 1.1 m²); Kitchen 100%".
function summary (roomsCov, chronic, size) {
  return roomsCov.map((r) => {
    const top = r.missed[0];
    if (!top || r.pct >= 98) return `${r.name} ${r.pct}%`;
    const again = isRepeat(top, (chronic.rooms || []).find((c) => c.key === r.key), size) ? ' again' : '';
    return `${r.name} ${r.pct}% (missed ${top.where}${again}, ${top.areaM2} m²)`;
  }).join('; ');
}

// What's stored on a mission: drop the cell lists.
function compact (roomsCov) {
  return roomsCov.map(({ missed, ...r }) => ({ ...r, missed: missed.map(({ cells, ...m }) => m) }));
}

module.exports = { roomCoverage, chronicGaps, isRepeat, summary, compact, whereInRoom, MIN_PATCH_M2 };
