// Rubik's Cube solver for make.fun rubiks-cube-solver-01.
// Two-phase (Kociemba) search written from scratch:
//  - move and pruning tables are generated at startup from the cubie model,
//    including a combined twist x flip phase-1 table,
//  - phase 1 is enumerated at increasing depth; every phase-1 finish goes to
//    a phase-2 search bounded by the best total found so far (children are
//    tried in heuristic order and failures are memoised),
//  - six views of each cube are tried (three slice axes, each also inverted)
//    sharing one incumbent bound; later passes spend the remaining budget
//    on the weakest solutions, ending with a deeper phase-1 search.
// All search limits are node budgets (never the wall clock), so two runs on
// the same set write identical bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubie model
// Faces U R F D L B. Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7),
// edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11); the UD-slice edges are
// FR FL BL BR (8..11). A move is face*3 + power (0 quarter, 1 half, 2 counter).
const FACES = 'URFDLB';
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
// Full 18 moves as cubie transforms, built by repeating the quarter turns.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let cur = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let p = 0; p < 3; p++) {
    cur = multiply(cur, BASIC[f]);
    MOVES.push(cur);
  }
}
function multiply(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const from = b.cp[to]; cp[to] = a.cp[from]; co[to] = (a.co[from] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = b.ep[to]; ep[to] = a.ep[from]; eo[to] = (a.eo[from] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
const _tcp = new Array(8), _tco = new Array(8), _tep = new Array(12), _teo = new Array(12);
function applyMove(c, m) {
  const b = MOVES[m];
  for (let i = 0; i < 8; i++) { _tcp[i] = c.cp[i]; _tco[i] = c.co[i]; }
  for (let i = 0; i < 12; i++) { _tep[i] = c.ep[i]; _teo[i] = c.eo[i]; }
  for (let to = 0; to < 8; to++) { const from = b.cp[to]; c.cp[to] = _tcp[from]; c.co[to] = (_tco[from] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = b.ep[to]; c.ep[to] = _tep[from]; c.eo[to] = (_teo[from] + b.eo[to]) % 2; }
}
const invMove = (m) => (m % 3 === 1 ? m : m - (m % 3) + (2 - (m % 3)));

// Facelet tables (Kociemba order U R F D L B, nine per face, row by row).
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseFacelets(s) {
  const c = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const col0 = s[CORNER_FACELET[i][ori]];
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === col0 && cc[1] === col1 && cc[2] === col2);
    c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function inverseCube(c) {
  const inv = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}

// ------------------------------------------------------------- coordinates
const Cnk = [[1], [1, 1], [1, 2, 1], [1, 3, 3, 1], [1, 4, 6, 4, 1], [1, 5, 10, 10, 5, 1], [1, 6, 15, 20, 15, 6, 1], [1, 7, 21, 35, 35, 21, 7, 1], [1, 8, 28, 56, 70, 56, 28, 8, 1], [1, 9, 36, 84, 126, 126, 84, 36, 9, 1], [1, 10, 45, 120, 210, 252, 210, 120, 45, 10, 1], [1, 11, 55, 165, 330, 462, 462, 330, 165, 55, 11, 1], [1, 12, 66, 220, 495, 792, 924, 792, 495, 220, 66, 12, 1]];
const cnk = (n, k) => (k < 0 || k > n ? 0 : Cnk[n][k]);

const twistOf = (co) => { let t = 0; for (let i = 6; i >= 0; i--) t = t * 3 + co[i]; return t; };
const flipOf = (eo) => { let t = 0; for (let i = 10; i >= 0; i--) t = t * 2 + eo[i]; return t; };
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return cnk(pos[0], 1) + cnk(pos[1], 2) + cnk(pos[2], 3) + cnk(pos[3], 4);
}
const SLICE_GOAL = sliceOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]); // 494

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POP8 = new Uint8Array(256);
for (let i = 1; i < 256; i++) POP8[i] = POP8[i >> 1] + (i & 1);
function permRank(p) {
  // Lehmer code via bitmask of still-unused values.
  let rank = 0;
  let used = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    const v = p[i];
    const smallerUnused = POP8[((1 << v) - 1) & ~used & 255];
    rank += smallerUnused * FACT[n - 1 - i];
    used |= 1 << v;
  }
  return rank;
}
function permUnrank(rank, n) {
  const p = new Array(n);
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let fact = 1;
    for (let k = 2; k <= n - 1 - i; k++) fact *= k;
    let idx = Math.floor(rank / fact);
    rank %= fact;
    let v = -1;
    while (idx >= 0) { v++; if (!used[v]) idx--; }
    p[i] = v; used[v] = true;
  }
  return p;
}

// Move tables.
function buildMoveTables() {
  const twistMove = new Int32Array(2187 * 18);
  const flipMove = new Int32Array(2048 * 18);
  const sliceMove = new Int32Array(495 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = new Array(8);
    let x = t, sum = 0;
    for (let i = 0; i < 7; i++) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const b = MOVES[m];
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = (co[b.cp[to]] + b.co[to]) % 3;
      twistMove[t * 18 + m] = twistOf(nc);
    }
  }
  for (let t = 0; t < 2048; t++) {
    const eo = new Array(12);
    let x = t, sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = x % 2; sum += eo[i]; x = (x / 2) | 0; }
    eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) {
      const b = MOVES[m];
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = (eo[b.ep[to]] + b.eo[to]) % 2;
      flipMove[t * 18 + m] = flipOf(ne);
    }
  }
  for (let s = 0; s < 495; s++) {
    const pos = [];
    let x = s;
    for (let k = 4; k >= 1; k--) {
      let p = k - 1;
      while (cnk(p + 1, k) <= x) p++;
      pos[k - 1] = p;
      x -= cnk(p, k);
    }
    const ep = new Array(12);
    const sliceSet = new Set(pos);
    let nextUd = 0, nextSlice = 8;
    for (let i = 0; i < 12; i++) ep[i] = sliceSet.has(i) ? nextSlice++ : nextUd++;
    for (let m = 0; m < 18; m++) {
      const b = MOVES[m];
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = ep[b.ep[to]];
      sliceMove[s * 18 + m] = sliceOf(ne);
    }
  }
  // Combined coordinates so a phase-1 node is two lookups plus pruning.
  const twistSliceMove = new Int32Array(2187 * 495 * 18);
  const flipSliceMove = new Int32Array(2048 * 495 * 18);
  for (let t = 0; t < 2187; t++) {
    for (let s = 0; s < 495; s++) {
      const base = (t * 495 + s) * 18;
      for (let m = 0; m < 18; m++) twistSliceMove[base + m] = twistMove[t * 18 + m] * 495 + sliceMove[s * 18 + m];
    }
  }
  for (let t = 0; t < 2048; t++) {
    for (let s = 0; s < 495; s++) {
      const base = (t * 495 + s) * 18;
      for (let m = 0; m < 18; m++) flipSliceMove[base + m] = flipMove[t * 18 + m] * 495 + sliceMove[s * 18 + m];
    }
  }
  return { twistMove, flipMove, sliceMove, twistSliceMove, flipSliceMove };
}

const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2
function buildPhase2Tables() {
  const cornerMove = new Int32Array(40320 * 10);
  const udEdgeMove = new Int32Array(40320 * 10);
  const slicePermMove = new Int32Array(24 * 10);
  for (let r = 0; r < 40320; r++) {
    const cp = permUnrank(r, 8);
    const ep8 = permUnrank(r, 8);
    for (let k = 0; k < 10; k++) {
      const b = MOVES[PHASE2_MOVES[k]];
      const nc = new Array(8), ne = new Array(8);
      for (let to = 0; to < 8; to++) { nc[to] = cp[b.cp[to]]; ne[to] = ep8[b.ep[to]]; }
      cornerMove[r * 10 + k] = permRank(nc);
      udEdgeMove[r * 10 + k] = permRank(ne);
    }
  }
  for (let r = 0; r < 24; r++) {
    const sp = permUnrank(r, 4).map((v) => v + 8);
    for (let k = 0; k < 10; k++) {
      const b = MOVES[PHASE2_MOVES[k]];
      const ne = new Array(4);
      for (let to = 0; to < 4; to++) ne[to] = sp[b.ep[to + 8] - 8];
      slicePermMove[r * 10 + k] = permRank(ne.map((v) => v - 8));
    }
  }
  // Corner permutation under all 18 moves, tracked during phase 1.
  const cornerMove18 = new Int32Array(40320 * 18);
  for (let r = 0; r < 40320; r++) {
    const cp = permUnrank(r, 8);
    for (let m = 0; m < 18; m++) {
      const b = MOVES[m];
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = cp[b.cp[to]];
      cornerMove18[r * 18 + m] = permRank(nc);
    }
  }
  return { cornerMove, udEdgeMove, slicePermMove, cornerMove18 };
}

function bfsPrune(sizeA, sizeB, goalA, goalB, moveA, moveB, strideA, strideB, moves) {
  const dist = new Int8Array(sizeA * sizeB).fill(-1);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  const start = goalA * sizeB + goalB;
  dist[start] = 0;
  queue[tail++] = start;
  const queueB = new Int32Array(sizeA * sizeB);
  queueB[0] = goalB;
  while (head < tail) {
    const cur = queue[head];
    const b = queueB[head++];
    const a = (cur - b) / sizeB;
    const d = dist[cur] + 1;
    const aBase = a * strideA, bBase = b * strideB;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const nb = moveB[bBase + m];
      const idx = moveA[aBase + m] * sizeB + nb;
      if (dist[idx] === -1) { dist[idx] = d; queue[tail] = idx; queueB[tail] = nb; tail++; }
    }
  }
  return dist;
}

const MT = buildMoveTables();
const P2 = buildPhase2Tables();
const ALL18 = [...Array(18).keys()];
const pruneTwistSlice = bfsPrune(2187, 495, 0, SLICE_GOAL, MT.twistMove, MT.sliceMove, 18, 18, ALL18);
const pruneFlipSlice = bfsPrune(2048, 495, 0, SLICE_GOAL, MT.flipMove, MT.sliceMove, 18, 18, ALL18);
const pruneTwistFlip = bfsPrune(2187, 2048, 0, 0, MT.twistMove, MT.flipMove, 18, 18, ALL18);
const pruneCornerSlice = bfsPrune(40320, 24, 0, 0, P2.cornerMove, P2.slicePermMove, 10, 10, [...Array(10).keys()]);
const pruneUdSlice = bfsPrune(40320, 24, 0, 0, P2.udEdgeMove, P2.slicePermMove, 10, 10, [...Array(10).keys()]);
// Exact corner-permutation distance under all 18 moves: any completion of
// a phase-1 node must solve its corner permutation, so this bounds the
// remaining total length from below during phase 1.
const cornerDist = (() => {
  const dist = new Int8Array(40320).fill(-1);
  const queue = new Int32Array(40320);
  let head = 0, tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur] + 1;
    for (let m = 0; m < 18; m++) {
      const nx = P2.cornerMove18[cur * 18 + m];
      if (dist[nx] === -1) { dist[nx] = d; queue[tail++] = nx; }
    }
  }
  return dist;
})();
let PTF_MAX = 0;
for (let i = 0; i < pruneTwistFlip.length; i++) if (pruneTwistFlip[i] > PTF_MAX) PTF_MAX = pruneTwistFlip[i];


// Exact phase-2 distances up to depth P2_TABLE_DEPTH from solved, with one
// solving move sequence per state (phase-2 move indices packed base 11).
// Phase-2 search then only has to reach this table.
const P2_TABLE_DEPTH = 7;
const p2Table = new Map();
{
  // BFS layers store [corner, udEdge, slicePerm, packedSeq].
  let layer = [[0, 0, 0, 0]];
  p2Table.set(0, 0);
  for (let d = 1; d <= P2_TABLE_DEPTH; d++) {
    const next = [];
    for (const [corner, udEdge, slicePerm, seq] of layer) {
      for (let k = 0; k < 10; k++) {
        const nc = P2.cornerMove[corner * 10 + k];
        const nu = P2.udEdgeMove[udEdge * 10 + k];
        const ns = P2.slicePermMove[slicePerm * 10 + k];
        const key = (nc * 40320 + nu) * 24 + ns;
        if (!p2Table.has(key)) {
          // Sequence that solves the new state: undo this move, then solve the parent.
          const invK = k < 6 ? (k % 3 === 0 ? k + 2 : k % 3 === 2 ? k - 2 : k) : k;
          const packed = (invK + 1) + seq * 11;
          p2Table.set(key, packed);
          next.push([nc, nu, ns, packed]);
        }
      }
    }
    layer = next;
  }
}
function p2TableLen(packed) { let n = 0, x = packed; while (x > 0) { n++; x = (x / 11) | 0; } return n; }
function p2TableMoves(packed) {
  const moves = [];
  let x = packed;
  while (x > 0) {
    moves.push(PHASE2_MOVES[(x % 11) - 1]);
    x = (x / 11) | 0;
  }
  return moves;
}

// Packed phase-1 child data: child coordinate and its slice-table bound in
// one lookup, plus the twist x flip table index parts.
const twistFromTs = new Int32Array(2187 * 495);
const twistBaseOf = new Int32Array(2187 * 495);
for (let t = 0; t < 2187; t++) for (let s = 0; s < 495; s++) { twistFromTs[t * 495 + s] = t; twistBaseOf[t * 495 + s] = t * 2048; }
const flipFromFs = new Int32Array(2048 * 495);
for (let t = 0; t < 2048; t++) for (let s = 0; s < 495; s++) flipFromFs[t * 495 + s] = t;
const tsChild = new Int32Array(2187 * 495 * 18);
const tfBase = new Int32Array(2187 * 495 * 18);
for (let i = 0; i < tsChild.length; i++) {
  const nts = MT.twistSliceMove[i];
  tsChild[i] = nts * 16 + pruneTwistSlice[nts];
  tfBase[i] = twistFromTs[nts] * 2048;
}
const fsChild = new Int32Array(2048 * 495 * 18);
const flip2Of = new Int16Array(2048 * 495 * 18);
for (let i = 0; i < fsChild.length; i++) {
  const nfs = MT.flipSliceMove[i];
  fsChild[i] = nfs * 16 + pruneFlipSlice[nfs];
  flip2Of[i] = flipFromFs[nfs];
}
// Packed flip x slice children: nfs | pb<<21 (the twist side is packed
// after tsOrder exists, below).
const fsPack = new Int32Array(2048 * 495 * 18);
for (let i = 0; i < fsPack.length; i++) {
  const v = fsChild[i];
  fsPack[i] = (v >> 4) | ((v & 15) << 21);
}

// ------------------------------------------------------------------- search
const PHASE1_ORDER = [1, 4, 7, 10, 13, 16, 0, 3, 6, 9, 12, 15, 2, 5, 8, 11, 14, 17];
const faceOf = (m) => (m / 3) | 0;
const axisOf = (m) => faceOf(m) % 3;
function moveAllowed(m, prev) {
  if (prev < 0) return true;
  if (faceOf(m) === faceOf(prev)) return false;
  if (axisOf(m) === axisOf(prev) && faceOf(m) < faceOf(prev)) return false;
  return true;
}
// Allowed next moves per previous move (index 18 = no previous move).
const ALLOWED1 = [];
for (let prev = -1; prev < 18; prev++) ALLOWED1.push(PHASE1_ORDER.filter((m) => moveAllowed(m, prev)));
const ALLOWED1_MASK = ALLOWED1.map((list) => list.reduce((mask, m) => mask | (1 << m), 0));
// Phase-1 move order per twist x slice coordinate, by child prune value.
const tsOrder = new Int8Array(2187 * 495 * 18);
{
  const keys = new Int32Array(18);
  const cnt = new Int32Array(20);
  for (let ts = 0; ts < 2187 * 495; ts++) {
    const base = ts * 18;
    let maxK = 0;
    for (let i = 0; i < 18; i++) {
      const k = pruneTwistSlice[MT.twistSliceMove[base + PHASE1_ORDER[i]]];
      keys[i] = k;
      if (k > maxK) maxK = k;
    }
    cnt.fill(0, 0, maxK + 1);
    for (let i = 0; i < 18; i++) cnt[keys[i]]++;
    let sum = 0;
    for (let k = 0; k <= maxK; k++) { const t = cnt[k]; cnt[k] = sum; sum += t; }
    for (let i = 0; i < 18; i++) tsOrder[base + cnt[keys[i]]++] = PHASE1_ORDER[i];
  }
}
const ALLOWED2 = [];
for (let prev = -1; prev < 18; prev++) ALLOWED2.push(PHASE2_MOVES.map((m, k) => [m, k]).filter(([m]) => moveAllowed(m, prev)));
// Packed phase-1 children in tsOrder sequence: move | nts<<5 | pa<<26.
const tsPack = new Int32Array(2187 * 495 * 18);
for (let ts = 0; ts < 2187 * 495; ts++) {
  const base = ts * 18;
  for (let r = 0; r < 18; r++) {
    const m = tsOrder[base + r];
    const v = tsChild[base + m];
    tsPack[base + r] = m | ((v >> 4) << 5) | ((v & 15) << 26);
  }
}

function mergeMoves(moves) {
  const stack = [];
  for (const m of moves) {
    let cur = m;
    while (stack.length && faceOf(stack[stack.length - 1]) === faceOf(cur)) {
      const top = stack.pop();
      const sum = (top % 3) + 1 + (cur % 3) + 1;
      const p = sum % 4;
      if (p === 0) { cur = -1; break; }
      cur = faceOf(cur) * 3 + (p - 1);
    }
    if (cur >= 0) stack.push(cur);
  }
  return stack;
}

const phase1lb = (ts, fs) => {
  const a = pruneTwistSlice[ts];
  const b = pruneFlipSlice[fs];
  const c = pruneTwistFlip[twistFromTs[ts] * 2048 + flipFromFs[fs]];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
};
const phase2lb = (corner, udEdge, slicePerm) => {
  const a = pruneCornerSlice[corner * 24 + slicePerm];
  const b = pruneUdSlice[udEdge * 24 + slicePerm];
  return a > b ? a : b;
};

// Solve one view of a cube, looking only for totals below `incumbent`.
// Phase-1 depths below `startD1` are skipped: an earlier call already
// enumerated and processed them against a bound at least as loose, and
// the incumbent only shrinks, so nothing there can beat it now.
// Returns { moves, nodes, completedDepth } with moves null when nothing
// better was found; completedDepth is the deepest phase-1 depth fully
// enumerated and processed within budget.
function solveTwoPhase(cube, budget, incumbent, maxD1 = 12, startD1 = 0) {
  if (isSolved(cube)) return { moves: [], nodes: 0, completedDepth: maxD1 };
  const ts0 = twistOf(cube.co) * 495 + sliceOf(cube.ep);
  const fs0 = flipOf(cube.eo) * 495 + sliceOf(cube.ep);
  const TSPACK = tsPack, FSPACK = fsPack, TFBASE = tfBase, FLIP2 = flip2Of;
  const PTS = pruneTwistSlice, PFS = pruneFlipSlice, PTF = pruneTwistFlip, MASK = ALLOWED1_MASK;
  const CM18 = P2.cornerMove18, CDIST = cornerDist;
  const corner0 = permRank(cube.cp);
  const work = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
  let nodes = 0;
  let nodes2 = 0;
  const p1Limit = budget - Math.max(2000, budget >> 3);
  let finishCount = 0;
  let aborted = false;
  let best = null;
  let bestLen = incumbent;
  const path1 = [];
  const path2 = [];
  // Per-depth candidate buffers (no allocation inside the search).
  const cand2 = Array.from({ length: 19 }, () => ({ h: new Int32Array(10), m: new Int32Array(10), c: new Int32Array(10), u: new Int32Array(10), s: new Int32Array(10), cnt: new Int32Array(20), ord: new Int32Array(10) }));
  // Phase-2 failure memo: state+prevFace -> largest depthLeft proven unsolvable.
  const tt2 = new Map();
  // Phase-1-finish memo: state+prevFace -> largest phase-2 bound proven useless.
  const finishMemo = new Map();

  function phase2(corner, udEdge, slicePerm, depthLeft, prev) {
    const key0 = (corner * 40320 + udEdge) * 24 + slicePerm;
    const packed = p2Table.get(key0);
    if (packed !== undefined) {
      const moves = p2TableMoves(packed);
      if (moves.length <= depthLeft) {
        for (const m of moves) path2.push(m);
        return true;
      }
      return false;
    }
    if (depthLeft <= P2_TABLE_DEPTH) return false;
    if (phase2lb(corner, udEdge, slicePerm) > depthLeft) return false;
    const key = key0 * 7 + (prev < 0 ? 6 : faceOf(prev));
    const seen = tt2.get(key);
    if (seen !== undefined && seen >= depthLeft) return false;
    // Children in heuristic order (counting sort by bound, ties by move order).
    const buf = cand2[path2.length];
    let cn = 0;
    let maxH = 0;
    for (const [m, k] of ALLOWED2[prev + 1]) {
      const nc = P2.cornerMove[corner * 10 + k];
      const nu = P2.udEdgeMove[udEdge * 10 + k];
      const ns = P2.slicePermMove[slicePerm * 10 + k];
      const h = phase2lb(nc, nu, ns);
      if (h <= depthLeft - 1) {
        buf.h[cn] = h; buf.m[cn] = m; buf.c[cn] = nc; buf.u[cn] = nu; buf.s[cn] = ns; cn++;
        if (h > maxH) maxH = h;
      }
    }
    buf.cnt.fill(0, 0, maxH + 1);
    for (let i = 0; i < cn; i++) buf.cnt[buf.h[i]]++;
    let sum = 0;
    for (let h = 0; h <= maxH; h++) { const t = buf.cnt[h]; buf.cnt[h] = sum; sum += t; }
    for (let i = 0; i < cn; i++) buf.ord[buf.cnt[buf.h[i]]++] = i;
    for (let oi = 0; oi < cn; oi++) {
      const i = buf.ord[oi];
      nodes2++;
      if (++nodes > budget) { aborted = true; return false; }
      path2.push(buf.m[i]);
      if (phase2(buf.c[i], buf.u[i], buf.s[i], depthLeft - 1, buf.m[i])) return true;
      path2.pop();
      if (aborted) return false;
    }
    if (!aborted) {
      if (tt2.size > 3_000_000) tt2.clear();
      tt2.set(key, depthLeft);
    }
    return false;
  }

  // Finishes in flat arrays; processed best total-bound first.
  const FMAX = 65536;
  const fLb = new Int16Array(FMAX);
  const fLen = new Int8Array(FMAX);
  const fCorner = new Int32Array(FMAX);
  const fUd = new Int32Array(FMAX);
  const fSlice = new Int32Array(FMAX);
  const fPathA = new Int32Array(FMAX);
  const fPathB = new Int32Array(FMAX);
  let fCount = 0;
  const udTmp = new Array(8);
  const slTmp = new Array(4);
  function collectFinish() {
    work.cp = cube.cp.slice(); work.co = cube.co.slice(); work.ep = cube.ep.slice(); work.eo = cube.eo.slice();
    for (const m of path1) applyMove(work, m);
    const corner = permRank(work.cp);
    for (let i = 0; i < 8; i++) udTmp[i] = work.ep[i];
    for (let i = 0; i < 4; i++) slTmp[i] = work.ep[8 + i] - 8;
    const udEdge = permRank(udTmp);
    const slicePerm = permRank(slTmp);
    const packed = p2Table.get((corner * 40320 + udEdge) * 24 + slicePerm);
    const lb = packed !== undefined ? p2TableLen(packed) : phase2lb(corner, udEdge, slicePerm);
    if (path1.length + lb >= bestLen) return;
    let a = 0, b = 0, mult = 1;
    for (let i = 0; i < path1.length; i++) {
      if (i === 6) mult = 1;
      if (i < 6) a += (path1[i] + 1) * mult; else b += (path1[i] + 1) * mult;
      mult *= 19;
    }
    const idx = fCount++;
    fLb[idx] = lb; fLen[idx] = path1.length;
    fCorner[idx] = corner; fUd[idx] = udEdge; fSlice[idx] = slicePerm;
    fPathA[idx] = a; fPathB[idx] = b;
    finishCount++;
    if (fCount >= 8) { processFinishes(); fCount = 0; }
  }
  function decodePath(idx) {
    const p1 = [];
    let a = fPathA[idx], b = fPathB[idx];
    for (let i = 0; i < fLen[idx]; i++) {
      if (i < 6) { p1.push((a % 19) - 1); a = (a / 19) | 0; }
      else { p1.push((b % 19) - 1); b = (b / 19) | 0; }
    }
    return p1;
  }

  function processFinishes() {
    // Counting order by total lower bound (d1 + lb), ascending.
    for (let total = 0; total < bestLen && total <= 30; total++) {
      for (let idx = 0; idx < fCount; idx++) {
        const d1 = fLen[idx];
        const lb = fLb[idx];
        if (d1 + lb !== total) continue;
        if (nodes > budget) return;
        const corner = fCorner[idx], udEdge = fUd[idx], slicePerm = fSlice[idx];
        const p1 = decodePath(idx);
        const prev = p1.length ? p1[p1.length - 1] : -1;
        const key = ((corner * 40320 + udEdge) * 24 + slicePerm) * 7 + (prev < 0 ? 6 : faceOf(prev));
        let bound = bestLen === Infinity ? 18 : bestLen - d1 - 1;
        if (bound < lb) continue;
        const memo = finishMemo.get(key);
        if (memo !== undefined && memo >= bound) continue;
        let proven = lb - 1;
        let done = false;
        while (bound >= lb) {
          path2.length = 0;
          aborted = false;
          if (phase2(corner, udEdge, slicePerm, bound, prev)) {
            const total2 = mergeMoves([...p1, ...path2]);
            if (total2.length < bestLen) { best = total2; bestLen = total2.length; }
            bound = bestLen - d1 - 1;
            continue;
          }
          if (aborted) { done = true; break; }
          proven = bound;
          break;
        }
        if (!done) {
          if (finishMemo.size > 3_000_000) finishMemo.clear();
          finishMemo.set(key, proven);
        }
      }
    }
  }

  function phase1(ts, fs, corner, depthLeft, prev) {
    if (ts === SLICE_GOAL && fs === SLICE_GOAL) {
      if (depthLeft === 0) collectFinish();
      return;
    }
    if (depthLeft === 0) return;
    const pa0 = PTS[ts];
    const pb0 = PFS[fs];
    let lb = pa0 > pb0 ? pa0 : pb0;
    if (lb > depthLeft) return;
    if (depthLeft <= PTF_MAX || path1.length + PTF_MAX >= bestLen) {
      const pc0 = PTF[twistBaseOf[ts] + flipFromFs[fs]];
      if (pc0 > lb) lb = pc0;
      if (lb > depthLeft) return;
    }
    if (path1.length + lb >= bestLen) return;
    // Children in the precomputed twist x slice order for this coordinate;
    // a cheap two-table bound filters them, the full bound runs at entry.
    const tsBase = ts * 18, fsBase = fs * 18, cBase = corner * 18;
    const mask = MASK[prev + 1];
    const plen = path1.length;
    const needPc = depthLeft - 1 <= PTF_MAX || plen + 1 + PTF_MAX >= bestLen;
    for (let r = 0; r < 18; r++) {
      const v1 = TSPACK[tsBase + r];
      const m = v1 & 31;
      if (((mask >> m) & 1) === 0) continue;
      const pa = v1 >> 26;
      if (pa > depthLeft - 1 || plen + 1 + pa >= bestLen) continue;
      const v2 = FSPACK[fsBase + m];
      const pb = v2 >> 21;
      let h = pa > pb ? pa : pb;
      if (h > depthLeft - 1 || plen + 1 + h >= bestLen) continue;
      const nts = (v1 >> 5) & 2097151;
      const nfs = v2 & 2097151;
      if (needPc) {
        const pc = PTF[TFBASE[tsBase + m] + FLIP2[fsBase + m]];
        if (pc > h) h = pc;
        if (h > depthLeft - 1 || plen + 1 + h >= bestLen) continue;
      }
      const ncorner = CM18[cBase + m];
      if (plen + 1 + CDIST[ncorner] >= bestLen) continue;
      if (++nodes > p1Limit) return;
      path1.push(m);
      phase1(nts, nfs, ncorner, depthLeft - 1, m);
      path1.pop();
      if (nodes > p1Limit) return;
      if (plen + lb >= bestLen) return;
    }
  }

  const lb1 = phase1lb(ts0, fs0);
  let completedDepth = startD1 - 1;
  for (let d1 = Math.max(lb1, startD1); d1 <= maxD1 && d1 < bestLen; d1++) {
    path1.length = 0;
    fCount = 0;
    phase1(ts0, fs0, corner0, d1, -1);
    processFinishes();
    if (nodes > p1Limit) break;
    if (nodes > budget) break;
    if (incumbent !== Infinity || bestLen !== Infinity || d1 >= 2) completedDepth = d1;
  }
  return { moves: best, nodes, nodes2, finishes: finishCount, exhausted: nodes > budget, completedDepth };
}

// ------------------------------------------------------- whole-cube rotations
// Facelet geometry: each facelet gets a 3D position and an outward normal.
function faceletGeometry() {
  const pos = [], nrm = [];
  const add = (x, y, z, nx, ny, nz) => { pos.push([x, y, z]); nrm.push([nx, ny, nz]); };
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(c - 1, 1, r - 1, 0, 1, 0); // U
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(1, 1 - r, 1 - c, 1, 0, 0); // R
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(c - 1, 1 - r, 1, 0, 0, 1); // F
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(c - 1, -1, 1 - r, 0, -1, 0); // D
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(-1, 1 - r, c - 1, -1, 0, 0); // L
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(1 - c, 1 - r, -1, 0, 0, -1); // B
  return { pos, nrm };
}
const GEO = faceletGeometry();
const faceOfNormal = (n) => (n[1] === 1 ? 0 : n[0] === 1 ? 1 : n[2] === 1 ? 2 : n[1] === -1 ? 3 : n[0] === -1 ? 4 : 5);
function makeRotation(rot) {
  const perm = new Array(54);
  const index = new Map();
  for (let i = 0; i < 54; i++) index.set(GEO.pos[i].join(',') + '|' + GEO.nrm[i].join(','), i);
  const faceMap = new Array(6);
  for (let fc = 0; fc < 6; fc++) {
    const n = [0, 0, 0];
    n[fc === 0 || fc === 3 ? 1 : fc === 1 || fc === 4 ? 0 : 2] = fc < 3 ? 1 : -1;
    faceMap[fc] = faceOfNormal(rot(n));
  }
  for (let i = 0; i < 54; i++) {
    const p2 = rot(GEO.pos[i]), n2 = rot(GEO.nrm[i]);
    perm[index.get(p2.join(',') + '|' + n2.join(','))] = i;
  }
  return { perm, faceMap };
}
const ROT_Z = makeRotation(([x, y, z]) => [-y, x, z]); // U axis -> R axis
const ROT_X = makeRotation(([x, y, z]) => [x, -z, y]); // U axis -> F axis
const ROT_Y = makeRotation(([x, y, z]) => [z, y, -x]); // spin about the U axis
function composeRot(a, b) {
  // Apply a, then b.
  const perm = new Array(54);
  for (let d = 0; d < 54; d++) perm[d] = a.perm[b.perm[d]];
  const faceMap = new Array(6);
  for (let fc = 0; fc < 6; fc++) faceMap[fc] = b.faceMap[a.faceMap[fc]];
  return { perm, faceMap };
}
const ROT_Y2 = composeRot(ROT_Y, ROT_Y);
const ROT_Y3 = composeRot(ROT_Y2, ROT_Y);

function rotateFacelets(s, rot) {
  const out = new Array(54);
  for (let dest = 0; dest < 54; dest++) {
    const src = rot.perm[dest];
    out[dest] = FACES[rot.faceMap[FACES.indexOf(s[src])]];
  }
  return out.join('');
}
function unmapMoves(moves, rot) {
  const inv = new Array(6);
  for (let fc = 0; fc < 6; fc++) inv[rot.faceMap[fc]] = fc;
  return moves.map((m) => inv[faceOf(m)] * 3 + (m % 3));
}

// ------------------------------------------------------------------- driver
// Six views: three slice axes, each plain and inverted. Budgets are per view;
// a budget of 0 skips the view in that pass. A view whose search completes
// within budget has proven its optimum and is never searched again.
const VIEW_BUDGETS_1 = [450_000, 450_000, 0, 0, 0, 0];
const VIEW_BUDGETS_2 = [0, 0, 1_200_000, 1_200_000, 1_200_000, 1_200_000];
const GLOBAL_NODE_CAP = 52_000_000;
const PASS2_NODE_LIMIT = 21_000_000;

function viewsOf(facelets) {
  const views = [];
  for (const rot of [null, ROT_Z, ROT_X]) {
    const cube = rot ? parseFacelets(rotateFacelets(facelets, rot)) : parseFacelets(facelets);
    const unmap = rot ? (sol) => mergeMoves(unmapMoves(sol, rot)) : (sol) => sol;
    views.push({ cube, unmap });
    views.push({ cube: inverseCube(cube), unmap: (sol) => unmap(mergeMoves(sol.slice().reverse().map(invMove))) });
  }
  return views;
}

// Spin views: rotate about the UD axis. The phase-1 coordinates are the
// same cube relabelled, but the move ordering differs, so a bounded search
// explores different finishes first.
function spinViewsOf(facelets) {
  const views = [];
  for (const rot of [ROT_Y, ROT_Y2, ROT_Y3]) {
    const cube = parseFacelets(rotateFacelets(facelets, rot));
    const unmap = (sol) => mergeMoves(unmapMoves(sol, rot));
    views.push({ cube, unmap });
    views.push({ cube: inverseCube(cube), unmap: (sol) => unmap(mergeMoves(sol.slice().reverse().map(invMove))) });
  }
  return views;
}

function solveWithBudgets(views, budgets, incumbent, doneViews, maxD1, stopAt = 14, viewStates = null) {
  let best = incumbent;
  let bestLen = incumbent ? incumbent.length : Infinity;
  let nodes = 0;
  let nodes2 = 0;
  let finishes = 0;
  for (let v = 0; v < budgets.length; v++) {
    if (bestLen <= stopAt) break;
    if (budgets[v] <= 0 || doneViews.has(v)) continue;
    const state = viewStates ? viewStates[v] : null;
    const startD1 = state ? state.doneDepth + 1 : 0;
    if (startD1 > maxD1) { doneViews.add(v); continue; }
    const r = solveTwoPhase(views[v].cube, budgets[v], bestLen, maxD1, startD1);
    nodes += r.nodes;
    nodes2 += r.nodes2 ?? 0;
    finishes += r.finishes ?? 0;
    if (state && r.completedDepth > state.doneDepth) state.doneDepth = r.completedDepth;
    if (!r.exhausted) doneViews.add(v);
    if (r.moves) {
      const sol = views[v].unmap(r.moves);
      if (sol.length < bestLen) { best = sol; bestLen = sol.length; }
    }
  }
  return { moves: best, nodes, nodes2, finishes };
}

const moveName = (m) => FACES[faceOf(m)] + ['', '2', "'"][m % 3];
const DEBUG = !!process.env.RUBIK_DEBUG;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
const faceletsOf = ids.map((id) => readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());

const doneViewsOf = ids.map(() => new Set());
const viewStatesOf = ids.map(() => Array.from({ length: 6 }, () => ({ doneDepth: -1 })));
const spinStatesOf = ids.map(() => Array.from({ length: 6 }, () => ({ doneDepth: -1 })));
let globalNodes = 0;
const results = faceletsOf.map((facelets, i) => {
  const r = solveWithBudgets(viewsOf(facelets), VIEW_BUDGETS_1, null, doneViewsOf[i], 12, 17, viewStatesOf[i]);
  globalNodes += r.nodes;
  if (DEBUG) console.error(`${ids[i]} pass1 moves=${r.moves ? r.moves.length : 'none'} nodes=${r.nodes} nodes2=${r.nodes2} finishes=${r.finishes}`);
  return r.moves;
});

// Later passes spend budget on the longest solutions first (they lose the
// most points). A solution of at most 14 moves always scores the maximum,
// since par is at least 14.
const order = ids.map((_, i) => i).sort((a, b) => (results[b]?.length ?? 99) - (results[a]?.length ?? 99));
for (const i of order) {
  if (results[i] && results[i].length <= 17) continue;
  const shallow = new Set();
  const r = solveWithBudgets(viewsOf(faceletsOf[i]), VIEW_BUDGETS_2, results[i], shallow, 11, 17, viewStatesOf[i]);
  globalNodes += r.nodes;
  if (DEBUG) console.error(`${ids[i]} pass2 moves=${r.moves ? r.moves.length : 'none'} nodes=${r.nodes} nodes2=${r.nodes2} finishes=${r.finishes}`);
  if (r.moves) results[i] = r.moves;
}
// Depth-12 rotations for cubes still at 18, shortest first.
const order3 = ids.map((_, i) => i).sort((a, b) => (results[a]?.length ?? 99) - (results[b]?.length ?? 99));
for (const i of order3) {
  if (globalNodes >= PASS2_NODE_LIMIT) break;
  if (results[i] && results[i].length !== 18) continue;
  const r = solveWithBudgets(viewsOf(faceletsOf[i]), VIEW_BUDGETS_2, results[i], doneViewsOf[i], 12, 16, viewStatesOf[i]);
  globalNodes += r.nodes;
  if (DEBUG) console.error(`${ids[i]} pass2deep moves=${r.moves ? r.moves.length : 'none'} nodes=${r.nodes} nodes2=${r.nodes2} finishes=${r.finishes}`);
  if (r.moves) results[i] = r.moves;
}
// Final rounds for the hardest cubes. A view needs a large budget to
// finish enumerating a phase-1 depth, so each weak cube gets one big
// shot; the first round stops at 18 moves so no cube hogs the budget
// proving a 17 that another cube needs more. Later rounds spend what
// remains on spin views and deeper shots. Per-cube budgets are clipped
// to the global cap so the total node count stays bounded.
function finalRound(makeViews, perViewCap, stopAt, label) {
  const weak = order.filter((i) => !results[i] || results[i].length > stopAt);
  for (const i of weak) {
    const remaining = GLOBAL_NODE_CAP - globalNodes;
    if (remaining < 3_000_000) return;
    if (results[i] && results[i].length <= stopAt) continue;
    const perView = perViewCap;
    const budgets = [perView, perView, perView, perView, perView, perView];
    const states = makeViews === spinViewsOf ? spinStatesOf[i] : viewStatesOf[i];
    const r = solveWithBudgets(makeViews(faceletsOf[i]), budgets, results[i], new Set(), 14, stopAt, states);
    globalNodes += r.nodes;
    if (r.moves) results[i] = r.moves;
    if (DEBUG) console.error(`${ids[i]} ${label} moves=${r.moves ? r.moves.length : 'none'} nodes=${r.nodes} nodes2=${r.nodes2} finishes=${r.finishes}`);
  }
}
finalRound(viewsOf, 2_600_000, 18, 'pass3');
finalRound(spinViewsOf, 1_200_000, 17, 'pass3spin');
finalRound(viewsOf, 2_500_000, 17, 'pass3deep');

// Safety net: a plain large-budget run always finds a solution.
results.forEach((sol, i) => {
  if (!sol) {
    for (const view of viewsOf(faceletsOf[i])) {
      const r = solveTwoPhase(view.cube, 4_000_000, Infinity);
      if (r.moves) { results[i] = view.unmap(r.moves); break; }
    }
  }
});

ids.forEach((id, i) => {
  const sol = results[i] ?? [];
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), sol.map(moveName).join(' ') + '\n');
});
