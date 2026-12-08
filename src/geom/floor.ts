// 路面网格生成：按四分之一格（2.5×2.5）判断边框，自动分配材质与 UV。
// UV 规则沿用 BBP / BME 原型：边框贴图 u=0 在路外沿、u=0.5 在路中线，v 方向每 5 个单位走 1。
// UV 与 BME 一致，采用 Blender 约定（v 向上）。
import {
  CELL, DX, DY, EndKey, HALF, MNode, Model, SINK_DEPTH, Seg, THICK,
  endZ, isFree, nodeLinks, nodePorts, opp,
} from '../model/types';
import { boundaryEdges, cellSet, insetCells, linkOpening, parseCell, platformInsets } from '../model/platform';
import type { Dir } from '../model/types';

export type MatName =
  | 'FloorTopBorder' | 'FloorTopBorderless' | 'FloorTopFlat'
  | 'FloorTopProfil' | 'FloorTopProfilFlat' | 'FloorSide'
  /** 厚度超过 5 的路面侧面（BBP：上 5 带边框、往下无边框） */
  | 'LightingFloorTopBorder' | 'LightingFloorTopBorderless';

export type V3 = [number, number, number];
export type V2 = [number, number];

export interface MeshPart { pos: number[]; uv: number[]; /** 每个三角形属于哪个元素（连通的一片路面合成一个网格时，点选靠它分出是哪一块） */ own?: number[] }
export interface ElemMesh {
  /** 元素 id（节点或直道） */
  id: number;
  kind: 'seg' | 'node';
  parts: Partial<Record<MatName, MeshPart>>;
}

export class MeshBuilder {
  parts: Partial<Record<MatName, MeshPart>> = {};

  /** 按期望朝外的法线自动修正绕序 */
  tri(mat: MatName, p: [V3, V3, V3], uv: [V2, V2, V2], outward: V3) {
    const e1 = sub(p[1], p[0]), e2 = sub(p[2], p[0]);
    const n = cross(e1, e2);
    if (Math.hypot(...n) < 1e-9) return;
    if (dot(n, outward) < 0) { p = [p[0], p[2], p[1]]; uv = [uv[0], uv[2], uv[1]]; }
    const part = (this.parts[mat] ??= { pos: [], uv: [] });
    for (let i = 0; i < 3; i++) { part.pos.push(...p[i]); part.uv.push(...uv[i]); }
  }

  quad(mat: MatName, p: [V3, V3, V3, V3], uv: [V2, V2, V2, V2], outward: V3) {
    this.tri(mat, [p[0], p[1], p[2]], [uv[0], uv[1], uv[2]], outward);
    this.tri(mat, [p[0], p[2], p[3]], [uv[0], uv[2], uv[3]], outward);
  }
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const UP: V3 = [0, 0, 1];

// ---------------- 直道链：保证接头两侧纹理连续 ----------------

interface ChainInfo { off: number; rev: boolean }

function len3(m: Model, s: Seg) {
  return Math.hypot(s.len, endZ(m, s, 'b') - endZ(m, s, 'a'));
}

/** 沿接头相连的直道共享一条连续的 v 坐标 */
export function computeChains(m: Model): Map<number, ChainInfo> {
  const res = new Map<number, ChainInfo>();
  const jointNext = (segId: number, k: EndKey): { seg: Seg; key: EndKey } | null => {
    const e = m.segs[segId][k];
    if (isFree(e)) return null;
    const n = m.nodes[e.node];
    if (!n || n.kind !== 'joint') return null;
    for (const p of nodePorts(m, n.id)) if (p && p.seg !== segId) return { seg: m.segs[p.seg], key: p.key };
    return null;
  };
  for (const s0 of Object.values(m.segs)) {
    if (res.has(s0.id)) continue;
    // 先往 a 端回溯到链头
    let cur = s0, entry: EndKey = 'a';
    const guard = new Set<number>([s0.id]);
    for (;;) {
      const prev = jointNext(cur.id, entry);
      if (!prev || guard.has(prev.seg.id)) break;
      guard.add(prev.seg.id);
      cur = prev.seg;
      entry = prev.key === 'a' ? 'b' : 'a';
    }
    // 再顺着链走，累计长度
    let off = 0;
    for (;;) {
      if (res.has(cur.id)) break;
      res.set(cur.id, { off, rev: entry === 'b' });
      off += len3(m, cur);
      const exit: EndKey = entry === 'a' ? 'b' : 'a';
      const next = jointNext(cur.id, exit);
      if (!next) break;
      cur = next.seg;
      entry = next.key;
    }
  }
  return res;
}

// ---------------- 直道 ----------------

function buildSeg(mb: MeshBuilder, m: Model, s: Seg, chain: ChainInfo) {
  if (s.len < 1e-6) return;
  const D: V2 = [DX[s.dir], DY[s.dir]];
  const P: V2 = [-D[1], D[0]]; // 左侧
  const za = endZ(m, s, 'a'), zb = endZ(m, s, 'b');
  const zf = (t: number) => za + ((zb - za) * t) / s.len;
  const k3 = Math.hypot(s.len, zb - za) / s.len;
  const vAt = (t: number) => (chain.rev ? chain.off + (s.len - t) * k3 : chain.off + t * k3) / 5;
  const pt = (t: number, l: number, dz = 0): V3 => [s.x + D[0] * t + P[0] * l, s.y + D[1] * t + P[1] * l, zf(t) + dz];
  const sink = s.style === 'sink' ? SINK_DEPTH : 0;
  const topMat: MatName = sink ? 'FloorTopProfil' : 'FloorTopBorder';
  const closedA = isFree(s.a) && s.a.style === 'closed';
  const closedB = isFree(s.b) && s.b.style === 'closed';
  // 封闭端各占 2.5；路段太短时截断（保留最前端的花纹，和开放端一样），不压缩贴图
  const cap = closedA && closedB ? Math.min(HALF, s.len / 2) : Math.min(HALF, s.len);
  const t0 = closedA ? cap : 0;
  const t1 = closedB ? s.len - cap : s.len;

  // 顶面：左右两条边框带
  if (t1 > t0 + 1e-9) {
    for (const side of [1, -1]) {
      mb.quad(topMat,
        [pt(t0, side * HALF), pt(t1, side * HALF), pt(t1, 0, -sink), pt(t0, 0, -sink)],
        [[0, vAt(t0)], [0, vAt(t1)], [0.5, vAt(t1)], [0.5, vAt(t0)]], UP);
    }
  }
  // 封闭端：两个外角。完整的外角是 2.5×2.5 的方块，沿对角线 C–O 分成两个三角形：
  //   靠端面的一半 uv = (d/5, w/5)，靠里的一半 uv = (0.5 - w/5, 0.5 - d/5)（d：离端面的距离，w：离中线的距离）
  // 不够 2.5 时在 d = cap 处截断，花纹大小不变
  const outerCorner = (tEnd: number, tIn: number) => {
    const sg = Math.sign(tIn - tEnd);
    for (const side of [1, -1]) {
      if (cap >= HALF - 1e-9) {
        const C = pt(tEnd, side * HALF), A1 = pt(tEnd, 0), A2 = pt(tIn, side * HALF), O = pt(tIn, 0, -sink);
        mb.tri(topMat, [C, A1, O], [[0, 0.5], [0, 0], [0.5, 0]], UP);
        mb.tri(topMat, [C, O, A2], [[0, 0.5], [0.5, 0], [0, 0]], UP);
        continue;
      }
      // 凹槽的下沉量也按完整外角的平面插值
      const v = (d: number, w: number, inner: boolean): V3 =>
        pt(tEnd + sg * d, side * w, inner ? -sink * (1 - w / HALF) : -sink * (d / HALF));
      const c = cap;
      const C = v(0, HALF, false), A1 = v(0, 0, false), R = v(c, 0, false), Q = v(c, HALF - c, false);
      const S = v(c, HALF, true);
      mb.quad(topMat, [A1, R, Q, C], [[0, 0], [c / 5, 0], [c / 5, (HALF - c) / 5], [0, 0.5]], UP);
      mb.tri(topMat, [C, Q, S], [[0, 0.5], [c / 5, (HALF - c) / 5], [0, 0.5 - c / 5]], UP);
    }
  };
  if (closedA) outerCorner(0, cap);
  if (closedB) outerCorner(s.len, s.len - cap);

  // 侧面
  for (const side of [1, -1]) {
    const out: V3 = [P[0] * side, P[1] * side, 0];
    mb.quad('FloorSide',
      [pt(0, side * HALF), pt(s.len, side * HALF), pt(s.len, side * HALF, -THICK), pt(0, side * HALF, -THICK)],
      [[0, vAt(0)], [0, vAt(s.len)], [THICK / 5, vAt(s.len)], [THICK / 5, vAt(0)]], out);
  }
  // 自由端的端面
  for (const k of ['a', 'b'] as EndKey[]) {
    const e = s[k];
    if (!isFree(e)) continue;
    const t = k === 'a' ? 0 : s.len;
    const sg = k === 'a' ? -1 : 1;
    const out: V3 = [D[0] * sg, D[1] * sg, 0];
    const notch = e.style === 'open' ? sink : 0;
    endFace(mb, pt(t, HALF), pt(t, 0, -notch), pt(t, -HALF), notch, out);
  }
}

/** 端面 / 侧面：左角 L、中点 M（可能下沉）、右角 R */
function endFace(mb: MeshBuilder, L: V3, M: V3, R: V3, notch: number, out: V3) {
  const bottomZ = L[2] - THICK;
  const Lb: V3 = [L[0], L[1], bottomZ], Mb: V3 = [M[0], M[1], bottomZ], Rb: V3 = [R[0], R[1], bottomZ];
  const uL = THICK / 5, uM = (THICK - notch) / 5;
  mb.quad('FloorSide', [L, M, Mb, Lb], [[0, 0], [0, 0.5], [uM, 0.5], [uL, 0]], out);
  mb.quad('FloorSide', [M, R, Rb, Mb], [[0, 0.5], [0, 1], [uL, 1], [uM, 0.5]], out);
}

// ---------------- 路块 ----------------

function buildBlock(mb: MeshBuilder, m: Model, n: MNode) {
  const ports = nodePorts(m, n.id).map((p) => !!p);
  const sink = n.style === 'sink' ? SINK_DEPTH : 0;
  const mat: MatName = sink ? 'FloorTopProfil' : 'FloorTopBorder';
  const cx = n.x, cy = n.y, z = n.z;
  for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
    const borderX = !ports[sx > 0 ? 0 : 2];
    const borderY = !ports[sy > 0 ? 1 : 3];
    // C：路块角点，O：路块中心，Ax：x 侧边中点，Ay：y 侧边中点
    let uv: { C: V2; Ax: V2; Ay: V2; O: V2 };
    if (borderX && borderY) uv = { C: [0, 0.5], Ax: [0, 0], Ay: [0, 0], O: [0.5, 0] };       // 外角
    else if (!borderX && !borderY) uv = { C: [0, 0], Ax: [0.5, 0], Ay: [0.5, 0], O: [0.5, 0.5] }; // 内角
    else if (borderX) uv = { C: [0, 0.5], Ax: [0, 0], Ay: [0.5, 0.5], O: [0.5, 0] };          // 沿 y 的边框带
    else uv = { C: [0, 0.5], Ay: [0, 0], Ax: [0.5, 0.5], O: [0.5, 0] };                       // 沿 x 的边框带
    const h = (u: V2) => z - sink * (u[0] / 0.5);
    const C: V3 = [cx + HALF * sx, cy + HALF * sy, h(uv.C)];
    const Ax: V3 = [cx + HALF * sx, cy, h(uv.Ax)];
    const Ay: V3 = [cx, cy + HALF * sy, h(uv.Ay)];
    const O: V3 = [cx, cy, h(uv.O)];
    mb.tri(mat, [C, Ax, O], [uv.C, uv.Ax, uv.O], UP);
    mb.tri(mat, [C, O, Ay], [uv.C, uv.O, uv.Ay], UP);
  }
  // 没有连接的一侧是外沿，需要侧面
  for (let d = 0; d < 4; d++) {
    if (ports[d]) continue;
    const ox = DX[d], oy = DY[d];
    const px = -oy, py = ox;
    const ex = cx + ox * HALF, ey = cy + oy * HALF;
    const L: V3 = [ex + px * HALF, ey + py * HALF, z];
    const R: V3 = [ex - px * HALF, ey - py * HALF, z];
    const M: V3 = [ex, ey, z];
    endFace(mb, L, M, R, 0, [ox, oy, 0]);
  }
}

// ---------------- 平凹转换块 ----------------

function buildTransition(mb: MeshBuilder, m: Model, n: MNode) {
  // 局部坐标：凹槽一侧在 lx=0，平路一侧在 lx=5；ly 横跨路宽
  const sd = n.sinkDir!;
  const a: V2 = [DX[opp(sd)], DY[opp(sd)]]; // 凹槽 -> 平路
  const p: V2 = [-a[1], a[0]];
  // 窄转换（BME floor_narrow_transition）：沿长度方向缩放 0.5，UV 不变
  const sx = n.narrow ? 0.5 : 1;
  const L = (lx: number, ly: number, lz: number): V3 =>
    [n.x + a[0] * (lx - HALF) * sx + p[0] * (ly - HALF), n.y + a[1] * (lx - HALF) * sx + p[1] * (ly - HALF), n.z + lz];
  // ramp：半块平路（普通路接凹槽平台），平台内侧（lx=0）整条边下沉 0.7
  const cz = n.ramp ? -SINK_DEPTH : 0;
  if (n.ramp) {
    for (const e0 of [0, 5]) {
      // 两条边框带：从路边沿（u=0）到中线（u=0.5），v 沿路方向
      const E0 = L(0, e0, cz), E1 = L(5, e0, 0), M1 = L(5, 2.5, 0), M0 = L(0, 2.5, cz);
      mb.quad('FloorTopBorder', [E0, E1, M1, M0], [[0, 0], [0, 0.5], [0.5, 0.5], [0.5, 0]], UP);
    }
  } else {
    // flatDeep：平路一侧（lx=5，贴着细边花纹平台下沉的内部）的两个顶点也下沉 0.7
    const fz = n.flatDeep ? -SINK_DEPTH : 0;
    const v0 = L(0, 0, 0), v1 = L(5, 0, fz), v2 = L(0, 2.5, -SINK_DEPTH), v3 = L(5, 5, fz), v4 = L(0, 5, 0);
    mb.tri('FloorTopProfilFlat', [v0, v1, v2], [[0, 1], [0, 0], [0.5, 1]], UP);
    mb.tri('FloorTopProfilFlat', [v3, v2, v1], [[1, 0], [0.5, 1], [0, 0]], UP);
    mb.tri('FloorTopProfilFlat', [v2, v3, v4], [[0.5, 1], [1, 0], [1, 1]], UP);
  }
  // 两条侧边
  for (const [ly, sg] of [[0, -1], [5, 1]] as const) {
    const A = L(0, ly, cz), B = L(5, ly, n.flatDeep ? -SINK_DEPTH : 0);
    const out: V3 = [p[0] * sg, p[1] * sg, 0];
    const Ab: V3 = [A[0], A[1], A[2] - THICK], Bb: V3 = [B[0], B[1], B[2] - THICK];
    mb.quad('FloorSide', [A, B, Bb, Ab], [[0, 0], [0, sx], [1, sx], [1, 0]], out);
  }
  // 端口如果没有连接，补端面
  const ports = nodePorts(m, n.id);
  for (const [d, notch] of [[sd, SINK_DEPTH], [opp(sd), 0]] as const) {
    if (ports[d]) continue;
    const ox = DX[d], oy = DY[d];
    const px = -oy, py = ox;
    const h = n.narrow ? HALF / 2 : HALF;
    const ex = n.x + ox * h, ey = n.y + oy * h;
    endFace(mb, [ex + px * HALF, ey + py * HALF, n.z], [ex, ey, n.z - notch], [ex - px * HALF, ey - py * HALF, n.z], notch, [ox, oy, 0]);
  }
}

// ---------------- 平台 ----------------

interface BSeg { x0: number; y0: number; x1: number; y1: number; hor: boolean }
interface Run { along: 0 | 1; out: number; line: number; from: number; to: number }

function distToSeg(px: number, py: number, b: BSeg) {
  const dx = b.x1 - b.x0, dy = b.y1 - b.y0;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - b.x0) * dx + (py - b.y0) * dy) / l2)) : 0;
  return Math.hypot(px - (b.x0 + dx * t), py - (b.y0 + dy * t));
}

/** 把同一直线上相邻的单位边合并成长边 */
function mergeRuns(edges: { x: number; y: number; along: 0 | 1; out: number }[]): Run[] {
  const groups = new Map<string, number[]>();
  for (const e of edges) {
    const key = [e.along, e.out, e.along === 0 ? e.y : e.x].join('|');
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(e.along === 0 ? e.x : e.y);
  }
  const runs: Run[] = [];
  for (const [key, list] of groups) {
    const [along, out, line] = key.split('|').map(Number);
    list.sort((a, b) => a - b);
    let from = list[0], to = list[0] + CELL;
    for (let i = 1; i <= list.length; i++) {
      if (i < list.length && Math.abs(list[i] - to) < 1e-6) { to += CELL; continue; }
      runs.push({ along: along as 0 | 1, out, line, from, to });
      if (i < list.length) { from = list[i]; to = list[i] + CELL; }
    }
  }
  return runs;
}

/**
 * 平台顶面：每个顶点的 u = min(到边界的距离, 2.5) / 5，与 BME 的边框 / 内外角规则一致；
 * 距边界 2.5 以外的部分用无边框贴图，并按行合并成大面。
 */
function buildPlatform(mb: MeshBuilder, m: Model, n: MNode) {
  const cells = cellSet(n);
  const sink = n.style === 'sink' ? SINK_DEPTH : 0;
  const ribbon = !!n.ribbon && !!sink;
  const bandMat: MatName = ribbon ? 'FloorTopFlat' : sink ? 'FloorTopProfil' : 'FloorTopBorder';
  const z0 = n.z;

  // 嵌入的窄转换：所占小格不画，外沿处作为开口；平台边框照常延续，不补道路边沿延长线
  const insets = platformInsets(m, n.id);
  const insetLinks = new Set(insets.map((i) => i.link));
  const skip = new Set(insets.flatMap((i) => insetCells(i)));
  // 嵌在平台里的风扇 / 变球器底座盖住的小格：不画顶面（底座顶面就是槽底）
  for (const c of embeddedCells(m, n)) skip.add(c);
  // 开口：从边界中扣掉，并补上道路两侧边沿的延长线
  // 同样式的路面接平台：开口处往里 2.5 的带子由两块 1/4 内角拼成（与 T 字路口一致），平台边框直线延续
  const cornerOpenings: { x: number; y: number; out: Dir }[] = [];
  const roadOpenings: { x: number; y: number; out: Dir }[] = [];
  for (const l of nodeLinks(m, n.id)) {
    if (insetLinks.has(l.seg)) continue;
    const o = linkOpening(m.segs[l.seg], l.key);
    const notch = insetCells({ tr: n, link: -1, out: o.out, ox: o.x, oy: o.y });
    if (m.segs[l.seg].style === n.style && notch.every((c) => cells.has(c))) {
      cornerOpenings.push(o);
      for (const c of notch) skip.add(c);
    } else roadOpenings.push(o);
  }
  const openings = [...roadOpenings, ...cornerOpenings, ...insets.map((i) => ({ x: i.ox, y: i.oy, out: i.out }))];
  const inOpening = (e: { x: number; y: number; along: 0 | 1; out: number }) => openings.some((o) => {
    if (o.out !== e.out) return false;
    if (e.along === 1) return Math.abs(e.x - o.x) < 1e-6 && e.y >= o.y - HALF - 1e-6 && e.y + CELL <= o.y + HALF + 1e-6;
    return Math.abs(e.y - o.y) < 1e-6 && e.x >= o.x - HALF - 1e-6 && e.x + CELL <= o.x + HALF + 1e-6;
  });
  const runs = mergeRuns(boundaryEdges(cells).filter((e) => !inOpening(e)));
  const bsegs: BSeg[] = runs.map((r) => r.along === 0
    ? { x0: r.from, y0: r.line, x1: r.to, y1: r.line, hor: true }
    : { x0: r.line, y0: r.from, x1: r.line, y1: r.to, hor: false });
  for (const o of roadOpenings) {
    const ox = DX[o.out], oy = DY[o.out], px = -oy, py = ox;
    for (const sg of [1, -1]) {
      const cx = o.x + px * HALF * sg, cy = o.y + py * HALF * sg;
      bsegs.push({ x0: cx, y0: cy, x1: cx + ox * 3, y1: cy + oy * 3, hor: oy === 0 });
    }
  }
  const near = (x: number, y: number) => {
    let d = Infinity, hor = true;
    for (const b of bsegs) {
      if (Math.min(b.x0, b.x1) - x > HALF || x - Math.max(b.x0, b.x1) > HALF) continue;
      if (Math.min(b.y0, b.y1) - y > HALF || y - Math.max(b.y0, b.y1) > HALF) continue;
      const dd = distToSeg(x, y, b);
      if (dd < d) { d = dd; hor = b.hor; }
    }
    return { d: Math.min(d, HALF), hor };
  };
  const uCache = new Map<string, number>();
  const uAt = (i: number, j: number) => {
    const k = `${i},${j}`;
    let u = uCache.get(k);
    if (u === undefined) { u = near(i * CELL, j * CELL).d / 5; uCache.set(k, u); }
    return u;
  };
  const uScale = ribbon ? 2 : 1;
  // 开口带的两块 1/4：
  //   平台外沿在角点 C 之外还继续 → 内角块（边框在 C 处拐进路面）；
  //   C 之外已没有平台（路的边沿与平台侧边共线）→ 直的边框条，纹路顺着侧边延续。
  for (const o of cornerOpenings) {
    const inward = opp(o.out);
    const px = -DY[o.out], py = DX[o.out];
    const zi = z0 - sink;
    const uv = (u: number, v: number): V2 => [u * uScale, v];
    for (const sg of [1, -1]) {
      const C: V3 = [o.x + px * HALF * sg, o.y + py * HALF * sg, z0];
      const A1: V3 = [o.x, o.y, zi];
      const O: V3 = [o.x + DX[inward] * HALF, o.y + DY[inward] * HALF, zi];
      const qx = C[0] + px * sg * CELL / 2 + DX[inward] * CELL / 2, qy = C[1] + py * sg * CELL / 2 + DY[inward] * CELL / 2;
      const continues = cells.has(`${Math.floor(qx / CELL)},${Math.floor(qy / CELL)}`);
      if (continues) {
        const A2: V3 = [C[0] + DX[inward] * HALF, C[1] + DY[inward] * HALF, zi];
        mb.tri(bandMat, [C, A1, O], [uv(0, 0), uv(0.5, 0), uv(0.5, 0.5)], UP);
        mb.tri(bandMat, [C, O, A2], [uv(0, 0), uv(0.5, 0.5), uv(0.5, 0)], UP);
      } else {
        // 边框沿 C—C' 这条侧边（u=0），中线 A1—O（u=0.5），v 沿进深方向
        const C2: V3 = [C[0] + DX[inward] * HALF, C[1] + DY[inward] * HALF, z0];
        mb.quad(bandMat, [C, C2, O, A1], [uv(0, 0), uv(0, 0.5), uv(0.5, 0.5), uv(0.5, 0)], UP);
      }
    }
  }
  const interior: [number, number][] = [];
  for (const key of cells) {
    if (skip.has(key)) continue;
    const [i, j] = parseCell(key);
    const c = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
    const us = c.map(([a, b]) => uAt(a, b));
    if (us.every((u) => u >= 0.5 - 1e-9)) { interior.push([i, j]); continue; }
    // 选择与真实距离场更吻合的对角线（让外角 / 内角的折痕落在对角线上）
    const uc = near((i + 0.5) * CELL, (j + 0.5) * CELL).d / 5;
    const diag02 = Math.abs((us[0] + us[2]) / 2 - uc) <= Math.abs((us[1] + us[3]) / 2 - uc);
    const tris = diag02 ? [[0, 1, 2], [0, 2, 3]] : [[0, 1, 3], [1, 2, 3]];
    for (const t of tris) {
      const pts = t.map((q) => [c[q][0] * CELL, c[q][1] * CELL, us[q]]);
      const hor = near((pts[0][0] + pts[1][0] + pts[2][0]) / 3, (pts[0][1] + pts[1][1] + pts[2][1]) / 3).hor;
      const P = pts.map(([x, y, u]) => [x, y, z0 - sink * (u / 0.5)] as V3);
      const UV = pts.map(([x, y, u]) => [u * uScale, (hor ? x : y) / 5] as V2);
      mb.tri(bandMat, [P[0], P[1], P[2]], [UV[0], UV[1], UV[2]], UP);
    }
  }
  // 内部：按行合并成长条
  const rows = new Map<number, number[]>();
  for (const [i, j] of interior) { let r = rows.get(j); if (!r) rows.set(j, (r = [])); r.push(i); }
  const zi = z0 - sink;
  for (const [j, list] of rows) {
    list.sort((a, b) => a - b);
    let s0 = list[0], prev = list[0];
    for (let q = 1; q <= list.length; q++) {
      if (q < list.length && list[q] === prev + 1) { prev = list[q]; continue; }
      const x0 = s0 * CELL, x1 = (prev + 1) * CELL, y0 = j * CELL, y1 = (j + 1) * CELL;
      mb.quad('FloorTopBorderless', [[x0, y0, zi], [x1, y0, zi], [x1, y1, zi], [x0, y1, zi]],
        [[x0 / 5, y0 / 5], [x1 / 5, y0 / 5], [x1 / 5, y1 / 5], [x0 / 5, y1 / 5]], UP);
      if (q < list.length) { s0 = list[q]; prev = list[q]; }
    }
  }
  // 侧面
  for (const r of runs) {
    const out: V3 = [DX[r.out], DY[r.out], 0];
    const A: V3 = r.along === 0 ? [r.from, r.line, z0] : [r.line, r.from, z0];
    const B: V3 = r.along === 0 ? [r.to, r.line, z0] : [r.line, r.to, z0];
    const Ab: V3 = [A[0], A[1], z0 - THICK], Bb: V3 = [B[0], B[1], z0 - THICK];
    mb.quad('FloorSide', [A, B, Bb, Ab], [[0, r.from / 5], [0, r.to / 5], [THICK / 5, r.to / 5], [THICK / 5, r.from / 5]], out);
  }
}

// ---------------- 汇总 ----------------

export type Chains = Map<number, ChainInfo>;

/** 元素几何的缓存键：只要键不变，网格就不需要重建 */
export function elemKey(m: Model, id: number, chains: Chains): string {
  const s = m.segs[id];
  if (s) return JSON.stringify([s, endZ(m, s, 'a'), endZ(m, s, 'b'), chains.get(id)]);
  const n = m.nodes[id];
  if (!n) return '';
  if (n.kind === 'platform') return JSON.stringify([n, nodeLinks(m, id).map((l) => linkOpening(m.segs[l.seg], l.key)), platformInsets(m, id).map((i) => i.tr.id), embeddedCells(m, n)]);
  // 相连直道的样式也会影响形状（例如平台里的衔接块要和路的截面对齐）
  return JSON.stringify([n, nodePorts(m, id).map((p) => (p ? m.segs[p.seg].style : null))]);
}

export function buildElem(m: Model, id: number, chains: Chains): ElemMesh | null {
  const mb = new MeshBuilder();
  const s = m.segs[id];
  if (s) {
    buildSeg(mb, m, s, chains.get(id) ?? { off: 0, rev: false });
    return { id, kind: 'seg', parts: mb.parts };
  }
  const n = m.nodes[id];
  if (!n || n.kind === 'joint' || n.kind === 'checkpoint' || n.kind === 'base') return null;
  if (n.kind === 'block') buildBlock(mb, m, n);
  else if (n.kind === 'platform') buildPlatform(mb, m, n);
  else buildTransition(mb, m, n);
  return { id, kind: 'node', parts: mb.parts };
}

export function buildFloorMeshes(m: Model): ElemMesh[] {
  const chains = computeChains(m);
  const ids = [...Object.keys(m.segs), ...Object.keys(m.nodes)].map(Number);
  return ids.map((id) => buildElem(m, id, chains)).filter((e): e is ElemMesh => !!e);
}

/** 平台上被嵌入的机关底座盖住的小格 */
function embeddedCells(m: Model, n: MNode): string[] {
  const own = cellSet(n);
  return Object.values(m.nodes).flatMap((b) => (b.kind === 'base' && b.hole ? b.hole.cells.filter((c) => own.has(c)) : []));
}

/**
 * 去掉 T 形接口：一个网格里（所有材质一起看）有顶点正好落在某条三角形边的中间时，把这个三角形在那个顶点处劈成两个，
 * UV 按边上的位置插值。合并小块时会去掉边上的共线点，相邻部分接上来的顶点就落在了长边中间，
 * 两边的边在同一条线上重叠（导出到 Blender、游戏里会有接缝和闪烁）。
 */
export function fixTJunctions(parts: Partial<Record<MatName, MeshPart>>) {
  const EPS = 1e-4, CELL_T = 4;
  // 所有顶点（去重）放进网格桶里，找落在边上的点时只看边的包围盒覆盖的桶；键都用数字（字符串键太慢）
  const q = (v: number) => Math.round(v / EPS);
  const hash3 = (x: number, y: number, z: number) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
  const seen = new Map<number, V3[]>();
  const verts: V3[] = [];
  for (const part of Object.values(parts)) {
    const p = part!.pos;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2], h = hash3(q(x), q(y), q(z));
      const l = seen.get(h);
      if (l?.some((v) => Math.abs(v[0] - x) < EPS && Math.abs(v[1] - y) < EPS && Math.abs(v[2] - z) < EPS)) continue;
      const v: V3 = [x, y, z];
      if (l) l.push(v); else seen.set(h, [v]);
      verts.push(v);
    }
  }
  if (verts.length < 4) return;
  const cellOf = (v: number) => Math.floor(v / CELL_T);
  const grid = new Map<number, V3[]>();
  for (const v of verts) { const k = hash3(cellOf(v[0]), cellOf(v[1]), cellOf(v[2])); (grid.get(k) ?? grid.set(k, []).get(k)!).push(v); }
  /** 落在 a→b 中间（不含两头）的顶点里离 a 最近的那个，返回它和它在边上的比例 */
  const onEdge = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): { v: V3; t: number } | null => {
    const dx = bx - ax, dy = by - ay, dz = bz - az, L2 = dx * dx + dy * dy + dz * dz;
    if (L2 < 4 * EPS * EPS) return null;
    const L = Math.sqrt(L2);
    let best: { v: V3; t: number } | null = null;
    const x0 = cellOf(Math.min(ax, bx) - EPS), x1 = cellOf(Math.max(ax, bx) + EPS);
    const y0 = cellOf(Math.min(ay, by) - EPS), y1 = cellOf(Math.max(ay, by) + EPS);
    const z0 = cellOf(Math.min(az, bz) - EPS), z1 = cellOf(Math.max(az, bz) + EPS);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      const vs = grid.get(hash3(x, y, z));
      if (!vs) continue;
      for (const v of vs) {
        const t = ((v[0] - ax) * dx + (v[1] - ay) * dy + (v[2] - az) * dz) / L2;
        if (t * L <= EPS || (1 - t) * L <= EPS) continue;
        const ex = ax + dx * t - v[0], ey = ay + dy * t - v[1], ez = az + dz * t - v[2];
        if (ex * ex + ey * ey + ez * ez > EPS * EPS) continue;
        if (!best || t < best.t) best = { v, t };
      }
    }
    return best;
  };
  for (const part of Object.values(parts)) {
    const src = part!, P = src.pos;
    // 先看有没有要劈的三角形：大多数网格一个都没有，不用重建数组
    let any = false;
    for (let i = 0; i < P.length && !any; i += 9) {
      for (let e = 0; e < 3; e++) {
        const a = i + e * 3, b = i + ((e + 1) % 3) * 3;
        if (onEdge(P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2])) { any = true; break; }
      }
    }
    if (!any) continue;
    const pos: number[] = [], uv: number[] = [], own: number[] | undefined = src.own ? [] : undefined;
    const emit = (p: V3[], u: V2[], o: number | undefined) => { for (let k = 0; k < 3; k++) { pos.push(p[k][0], p[k][1], p[k][2]); uv.push(u[k][0], u[k][1]); } if (own) own.push(o ?? -1); };
    for (let i = 0, t = 0; i < P.length; i += 9, t++) {
      const U = src.uv, ui = (i / 3) * 2;
      // f：每条边（p[e] → p[e+1]）是不是原三角形的边（的一段）。只劈原来的边：T 形接口只会出在原来的边上；
      // 劈出来的新对角线不再查——否则挨得很近的两个点会在新对角线上互相「落在边上」，劈回原样，停不下来。
      // 只劈原来的边时，每劈一次原来的边就被切短，点又是有限个，一定会停
      type Tr = { p: V3[]; u: V2[]; f: boolean[] };
      const stack: Tr[] = [{
        p: [[P[i], P[i + 1], P[i + 2]], [P[i + 3], P[i + 4], P[i + 5]], [P[i + 6], P[i + 7], P[i + 8]]],
        u: [[U[ui], U[ui + 1]], [U[ui + 2], U[ui + 3]], [U[ui + 4], U[ui + 5]]],
        f: [true, true, true],
      }];
      const o = src.own?.[t];
      // 保险：一个三角形最多劈这么多次（按上面的规则本来就会停；长平台边上挨着几十块小路也远到不了）
      let guard = 0;
      // 劈出来的两个按顺序处理（先处理靠前的那个），三角形的先后和原来一致
      const out: Tr[] = [];
      while (stack.length) {
        const tr = stack.pop()!;
        let split = false;
        if (guard < 1024) for (let e = 0; e < 3; e++) {
          if (!tr.f[e]) continue;
          const j = (e + 1) % 3, k = (e + 2) % 3, A = tr.p[e], B = tr.p[j];
          const hit = onEdge(A[0], A[1], A[2], B[0], B[1], B[2]);
          // 第三个顶点自己就落在这条边上（压扁的三角形）：劈出来只是两个面积为 0 的，不劈
          const C = tr.p[k];
          if (!hit || Math.hypot(hit.v[0] - C[0], hit.v[1] - C[1], hit.v[2] - C[2]) <= EPS) continue;
          const mu: V2 = [tr.u[e][0] + (tr.u[j][0] - tr.u[e][0]) * hit.t, tr.u[e][1] + (tr.u[j][1] - tr.u[e][1]) * hit.t];
          // 绕序不变：一个把 j 换成新点，另一个把 e 换成新点
          // a = (A, V, C)：A→V 是原来的边的一段，V→C 是新对角线；b = (V, B, C)：C→V 是新对角线
          const a: Tr = { p: tr.p.slice(), u: tr.u.slice(), f: [tr.f[0], tr.f[1], tr.f[2]] }, b: Tr = { p: tr.p.slice(), u: tr.u.slice(), f: [tr.f[0], tr.f[1], tr.f[2]] };
          a.p[j] = hit.v; a.u[j] = mu; a.f[j] = false;
          b.p[e] = hit.v; b.u[e] = mu; b.f[k] = false;
          stack.push(b, a);
          split = true; guard++;
          break;
        }
        if (!split) out.push(tr);
      }
      for (const tr of out) emit(tr.p, tr.u, o);
    }
    src.pos = pos; src.uv = uv;
    if (own) src.own = own;
  }
}

/**
 * 三角形任何一条边都不超过这个长度。Virtools 里一个平面上有很长的边时，边两侧的反光会不一样（看起来像法线不对），
 * 所以平面要切成小而均匀的三角形
 */
export const MAX_TRI_EDGE = 10;

/**
 * 限制三角形大小：有边长超过 MAX_TRI_EDGE 的三角形，从最长的那条边的中点劈开，直到每条边都不超过。
 * 一条边劈不劈、劈在哪只看这条边自己的长度（长于上限就劈中点，两半再各自看），
 * 所以两个三角形共用的边两边劈出来的点完全一样，不会在两个网格之间留下 T 形接口；
 * 同一个网格里先劈的这一边的点落在邻居的长边上的情况由随后的 fixTJunctions 处理（只会更碎，不会更大）。
 * UV 线性插值；路面在一个三角形上本来就是线性的，结果不变。
 */
export function limitTriSize(parts: Partial<Record<MatName, MeshPart>>, max = MAX_TRI_EDGE) {
  const M2 = max * max * (1 + 1e-9);
  for (const part of Object.values(parts)) {
    const src = part!, P = src.pos, U = src.uv;
    let any = false;
    for (let i = 0; i < P.length && !any; i += 9) for (let e = 0; e < 3; e++) {
      const a = i + e * 3, b = i + ((e + 1) % 3) * 3;
      if ((P[a] - P[b]) ** 2 + (P[a + 1] - P[b + 1]) ** 2 + (P[a + 2] - P[b + 2]) ** 2 > M2) { any = true; break; }
    }
    if (!any) continue;
    const pos: number[] = [], uv: number[] = [], own: number[] | undefined = src.own ? [] : undefined;
    for (let i = 0, t = 0; i < P.length; i += 9, t++) {
      const ui = (i / 3) * 2, o = src.own?.[t];
      const stack: { p: V3[]; u: V2[] }[] = [{
        p: [[P[i], P[i + 1], P[i + 2]], [P[i + 3], P[i + 4], P[i + 5]], [P[i + 6], P[i + 7], P[i + 8]]],
        u: [[U[ui], U[ui + 1]], [U[ui + 2], U[ui + 3]], [U[ui + 4], U[ui + 5]]],
      }];
      // 劈出来的两个按顺序处理，三角形的先后和原来一致
      while (stack.length) {
        const tr = stack.pop()!;
        let e = -1, best = M2;
        for (let k = 0; k < 3; k++) {
          const A = tr.p[k], B = tr.p[(k + 1) % 3];
          const d = (A[0] - B[0]) ** 2 + (A[1] - B[1]) ** 2 + (A[2] - B[2]) ** 2;
          if (d > best) { best = d; e = k; }
        }
        if (e < 0) {
          for (let k = 0; k < 3; k++) { pos.push(tr.p[k][0], tr.p[k][1], tr.p[k][2]); uv.push(tr.u[k][0], tr.u[k][1]); }
          if (own) own.push(o ?? -1);
          continue;
        }
        const j = (e + 1) % 3, A = tr.p[e], B = tr.p[j], UA = tr.u[e], UB = tr.u[j];
        const mid: V3 = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2];
        const mu: V2 = [(UA[0] + UB[0]) / 2, (UA[1] + UB[1]) / 2];
        // 绕序不变：一个把 j 换成中点，另一个把 e 换成中点
        const a = { p: tr.p.slice(), u: tr.u.slice() }, b = { p: tr.p.slice(), u: tr.u.slice() };
        a.p[j] = mid; a.u[j] = mu;
        b.p[e] = mid; b.u[e] = mu;
        stack.push(b, a);
      }
    }
    src.pos = pos; src.uv = uv;
    if (own) src.own = own;
  }
}

/**
 * 去掉退化的三角形：高（2 × 面积 / 最长边）不到 minH 的。三个点几乎在一条线上的细条游戏引擎里会出问题；
 * 它们只出在路面差一点点（不到 0.001）没对齐的地方——求解如实切出了那么窄的一条——去掉后留下的缝看不见，球也感觉不到
 */
export function dropDegenerate(parts: Partial<Record<MatName, MeshPart>>, minH = 1e-3) {
  for (const part of Object.values(parts)) {
    const src = part!, P = src.pos, U = src.uv;
    const keep: number[] = [];
    for (let i = 0, t = 0; i < P.length; i += 9, t++) {
      const ux = P[i + 3] - P[i], uy = P[i + 4] - P[i + 1], uz = P[i + 5] - P[i + 2];
      const vx = P[i + 6] - P[i], vy = P[i + 7] - P[i + 1], vz = P[i + 8] - P[i + 2];
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      const wx = P[i + 6] - P[i + 3], wy = P[i + 7] - P[i + 4], wz = P[i + 8] - P[i + 5];
      const L = Math.sqrt(Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, wx * wx + wy * wy + wz * wz));
      // 高（2 × 面积 / 最长边）
      if (L > 0 && Math.hypot(cx, cy, cz) / L > minH) keep.push(t);
    }
    if (keep.length === P.length / 9) continue;
    const pos: number[] = [], uv: number[] = [], own: number[] | undefined = src.own ? [] : undefined;
    for (const t of keep) {
      for (let k = 0; k < 9; k++) pos.push(P[t * 9 + k]);
      for (let k = 0; k < 6; k++) uv.push(U[t * 6 + k]);
      if (own) own.push(src.own![t]);
    }
    src.pos = pos; src.uv = uv;
    if (own) src.own = own;
  }
}
