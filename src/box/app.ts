// Ballance Vibe Mapping 编辑器（box 版）：路面、素材件、机关、钢轨、护栏的放置与编辑
//   左键：点选 / 框选（Shift 加选）/ 拖动；Shift 拖动沿轴移动；Alt 拖动改高度；Ctrl 拖动改尺寸
//   按住 V 拖动：抓住顶点或边中点，吸附到别的元素的顶点、边中点或边上
//   格栅（G）：位置和尺寸吸附到步长 1；对齐（S）：边、中线、顶面靠近时对齐并画出辅助面
import * as THREE from 'three';
import { breakAt, closeCurve, curvePointAt, defaultCurve, insertAfter, nearestOnCurve, openAt, removePoint } from '../model/spline';
import { buildCurveRoad, minRadius, roadRings } from '../geom/curve-road';
import { KEY_DEFS, MAX_BINDS, actionFor, assignKey, bindsOf, comboOf, flyActionFor, hasKey, holdModeOf, isBareModifier, isDefaultKeys, keyDef, keyName, keyOf, keyText, keyTextAll, keysOf, loadKeys, removeKey, resetKey, resetKeys, savedKeys, tokens } from './keymap';
import { CURSOR_TINT, installCursors, toolCursor, type CursorBase } from './cursors';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { MatName } from '../geom/floor';
import { FAKE_EXTRA, FAKE_FIX, OBJ_TYPES, fakeModel, objType } from '../model/objects';
import { stopperCount, stopperMesh, stopperOff, stopperTops } from '../model/stoppers';
import { type AssetPiece, fallbackBox, getAsset, getStopperMaterial, setAssetLoadedCallback } from '../view/assets';
import { floorTexturesReady, getMaterial, getRailMaterial } from '../view/materials';
import { buildRail } from '../geom/rail';
import { RAIL_RADIUS, type RailPiece, SIDE_SPIRAL_SCREW, SPIRAL_RADIUS, SPIRAL_SCREW, advance, type RailState, railTopOffset } from '../model/rail';
import { Bounds, V3, canMirror, mirrorElems, pasteElems, boundsOf, duplicate, elemBounds, expandGroups, groupElems, mergeBoxes, rotateElem, rotateWorld, splitBox, translateElem, ungroupElems, uprightElem } from './ops';
import { type M3, I3, apply, fromQuat, mul, rotAxis, rotZ } from './xform';
import { zipStore } from '../export/model3d';
import { CHECK_FLAMES, CHECK_RESET_DZ, CP_OBJ_TYPES, FLAME_CONE, RESET_POINT, START_FLAMES, START_RESET_DZ, checkpointSectors, newCheckpoint, nextCheckSector, sectorTotal, startsOf } from './sectors';
import { CHANGELOG, LATEST } from './changelog';
import { type CustomModel, customModel, isCustom, modelsUsed, registerModels } from './custom-model';
import { type ImportResult, MODEL_ACCEPT, buildImport, importBounds, importModelFile, importTris, isModelFile, isSideFile } from './model-import';
import { zoneTris } from './export';
import { initTooltips } from '../view/tooltip';
import { initHelp } from './help';
import { MoveGizmo, RotateGizmo } from '../view/move-gizmo';
import { stretchUV } from '../view/uvstretch';
import { tileMesh } from '../view/tilemesh';
import { cutBoxes } from '../view/clipmesh';
import { SCENES } from './scenes';
import { decodeShare, encodeShare } from './share';
import { initModelStore } from './model-store';
import { type MapEntry, listMaps, newMapId, putMap, removeMap, renameMap } from './maps';
import { ASSET_INFO, assetInfo, meshScale, tileOf } from './asset-info';
import { checkLevel, type Issue } from './check';
import { type GPos, type GRoute, type Graph, distTo, distances, graphOf, nearFrom, nearest, pointOf, routeBetween, routeLength, truncate } from './guard-graph';
import { initAgentPanel } from './ai/panel';
import { BVM_EXT, decodeBvm, encodeBvm } from './file';
import { ASSET_SNAP } from './asset-snap';
import { renderThumb, thumbnail } from '../view/thumbs';
import { setTextureLoadedCallback } from '../view/assets';
import { AXIS_COLORS, GRID_THEMES, createGrid, setGridAxes, themeGrid } from '../view/grid';
import { type P3, feats as featsRaw } from './snap';
import { curveSamples, roadClosed, sampleRail } from '../model/rail';
import { ownOutline, solve, solveStats } from './solve';
import { type ChangedFloor, type Route, edgeAt, refitGuard, routeLen } from './guard';
import { guardFromRoute } from '../geom/railing';
import { DEFAULT_SETTINGS } from '../model/types';
/** 全图设置：文档里改过的项覆盖默认值 */
const mapSettings = (): MapSettings => ({ ...DEFAULT_SETTINGS, ...(doc.settings ?? {}) });
import { type Loop } from '../model/outline';
import { exportBoxGlb, exportBoxNmo, exportBoxObj, exportBoxScene } from './export';
import { bvmLink, embedded, hostTheme, initHostBridge, launchRockoon, ROCKOON_DOWNLOAD, type RockoonAction, saveFileToHost, saveToHost } from './rockoon';
import type { MapSettings } from '../model/types';
import {
  AssetElem, Box, DX, DY, Dir, Doc, Elem, Obj, PieceType, RailElem, SINK_DEPTH, Style, ZoneElem, anchorRects, baseSpec, boxTopAt, canTilt, dirToLocal, elemXf,
  footprint, isCheckpoint, isOriented, pieceLen, pivotOf, railPath, toLocal, toWorld, virtualCells, yawDeg,
  emptyDoc,
} from './types';

const host = document.getElementById('viewport')!;
const statusEl = document.getElementById('status')!;
const hintsEl = document.getElementById('hints')!;
const props = document.getElementById('props')!;
props.classList.add('fade');
const marqueeEl = document.getElementById('marquee')!;

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(window.devicePixelRatio);

// 按需渲染：画面没变就不画。下面这些都会要一帧：相机或画布变了、拖动 / 缓动 / 淡入进行中、刚有输入、场景重建、贴图加载完
let renderOnce = true, renderUntil = 0, renderCount = 0;
/** 要重画：下一帧画一次；ms 是接下来这段时间内每帧都画 */
function invalidate(ms = 0) {
  renderOnce = true;
  if (ms) renderUntil = Math.max(renderUntil, performance.now() + ms);
}
for (const t of ['pointerdown', 'pointerup', 'pointermove', 'wheel', 'keydown', 'keyup']) window.addEventListener(t, () => invalidate(300), { capture: true, passive: true });
for (const t of ['resize', 'focus']) window.addEventListener(t, () => invalidate(100));
document.addEventListener('visibilitychange', () => invalidate(100));
renderer.domElement.addEventListener('webglcontextrestored', () => invalidate(100));
THREE.DefaultLoadingManager.onProgress = () => invalidate(100);
host.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1d2330);
const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 4000);
camera.up.set(0, 0, 1);
camera.position.set(-20, -45, 45);
const controls = new OrbitControls(camera, renderer.domElement);
// 中键环视、Shift+中键平移（OrbitControls 自带：按着 Shift 的旋转键就是平移）；右键单击 / 按住是漫游（见下面的 fly）
controls.mouseButtons = { LEFT: -1 as THREE.MOUSE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: -1 as THREE.MOUSE };
controls.target.set(20, 10, 0);
controls.enableDamping = true;
// 滚轮缩放自己做，带缓动（每帧把相机到目标点的距离朝 zoomGoal 靠一部分）
controls.enableZoom = false;
let zoomGoal: number | null = null;
renderer.domElement.addEventListener('wheel', (e) => {
  e.preventDefault();
  const cur = zoomGoal ?? camera.position.distanceTo(controls.target);
  zoomGoal = THREE.MathUtils.clamp(cur * Math.exp(e.deltaY * 0.0012), 2, 3000);
}, { passive: false });
let lastFrame = performance.now();
scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(-0.4, -0.7, 1);
scene.add(sun);

const gridGroup = createGrid();
scene.add(gridGroup);

const world = new THREE.Group();
const overlay = new THREE.Group();
/** 选中物体的边框、包裹面、对准方块：拖动时跟着物体的缓动一起走 */
const selLayer = new THREE.Group();
scene.add(world, overlay, selLayer);

// ---------------- 状态 ----------------

// 帮助要在编辑器的键盘监听之前装上：开着时键盘留给它
initHelp(document.getElementById('help')!);
const STORE = 'bvm.box.doc';
/** 素材库默认的宽度（在两边时）和高度（在底部时） */
const LIB_W = 284, LIB_H = 236;
/** 本机偏好：素材库在哪一侧、格栅步长、机关显示方式、主题 */
/** 本机偏好，连同顶栏开关这些临时状态（格栅、对齐、小节、死亡区显示、漫游速度、素材库收起），刷新后保持 */
interface Prefs {
  side: 'left' | 'right' | 'bottom'; gridStep: number; modelView: boolean; theme: 'dark' | 'light'; tab: string;
  grid: boolean; align: boolean; sectors: boolean; sector: number; flySpeed: number; folded: boolean;
  /** 素材库「常用」：收藏的素材、最近放过的素材（素材库卡片的 type） */
  fav: string[]; recent: string[];
  /** 移动手柄（选中后的 X / Y / Z 箭头）一直显示：没设过时手机上开、电脑上关（关着时按住 Shift 临时显示） */
  gizmo: boolean | null;
  /** 护栏工具点一下放整条直边时，两头各往里缩多少 */
  guardInset: number;
  /** 自动对齐只看离选中的东西这么近（世界单位）的元素 */
  alignRange: number;
  /** 自动追踪：点选时视图中心移到点中的东西上（只拉远不拉近），默认关；换过键名，之前存下的 follow / autoFollow 不沿用 */
  followPick: boolean;
  /** 改过的快捷键（只存和默认不同的） */
  keys: Record<string, string | string[]>;
  /** 设置弹窗上次看的那一页 */
  settingsPage: string;
  /** 坐标系（只影响显示和 X / Y / Z 按键，内部数据一直是 Z 朝上）：game = 游戏坐标系，Y 朝上；math = 数学坐标系，Z 朝上 */
  coordSys: 'game' | 'math';
  /** 素材库的宽度（在两边时）、高度（在底部时） */
  libW: number; libH: number;
  /** 显示死亡区（换了键名：之前默认隐藏时存下的 zones 不再沿用，默认显示） */
  zonesShown: boolean;
  istopShown: boolean;
  skyShown: boolean;
  gridShown: boolean;
  /** AI 制图（实验功能）：默认关，在设置的「界面」里打开 */
  aiOn: boolean;
}
const prefs: Prefs = (() => {
  const d: Prefs = { fav: [], recent: [], keys: {}, settingsPage: 'map', side: 'right', gridStep: 1, modelView: true, theme: 'dark', tab: 'road', grid: false, align: true, sectors: false, sector: 1, zonesShown: true, istopShown: true, skyShown: true, gridShown: true, flySpeed: 100, folded: false, followPick: false, coordSys: 'game', gizmo: null, guardInset: 1.5, alignRange: 20, libW: LIB_W, libH: LIB_H, aiOn: false };
  try { return { ...d, ...JSON.parse(localStorage.getItem('bvm.box.prefs') ?? '{}') }; } catch { return d; }
})();
loadKeys(prefs.keys);
/**
 * 触摸屏界面：手机尺寸（横屏时高度、竖屏时宽度不超过 600）的触摸设备，平板和电脑不算。
 * 网址加 ?touch 可以在电脑上强制打开，方便调试。打开时 body 有 touch-ui 类（布局见 app.css）
 */
const PHONE_MQ = matchMedia('(pointer: coarse) and (max-height: 600px), (pointer: coarse) and (max-width: 600px)');
/** 平板：手指是主要的输入、没有能悬停的鼠标（接了鼠标 / 触控板的平板按电脑算）。手势、大按钮和手机一样，布局用电脑的 */
const TABLET_MQ = matchMedia('(pointer: coarse) and (hover: none)');
/** 网址加 ?touch 强制成手机界面，?touch=tablet 强制成平板界面 */
const TOUCH_PARAM = new URLSearchParams(location.search).get('touch');
const isPhone = () => (TOUCH_PARAM !== null && TOUCH_PARAM !== 'tablet') || PHONE_MQ.matches;
/** 触摸界面（手机和平板）：手势、提示、手柄大小；phoneUI 只管手机的紧凑布局（body.phone） */
let touchUI = TOUCH_PARAM !== null || PHONE_MQ.matches || TABLET_MQ.matches;
let phoneUI = isPhone();
const syncTouchClass = () => { document.body.classList.toggle('touch-ui', touchUI); document.body.classList.toggle('phone', phoneUI); };
syncTouchClass();
for (const mq of [PHONE_MQ, TABLET_MQ]) mq.addEventListener('change', () => {
  touchUI = TOUCH_PARAM !== null || PHONE_MQ.matches || TABLET_MQ.matches;
  phoneUI = isPhone();
  syncTouchClass();
  applySide(); updateStatus();
});
/** 触摸屏的框选开关：打开时单指在空白处拖是框选，关着是环视（按钮在文件末尾） */
let touchMarquee = false;
/** 手指按下时要做的单击操作：等手指抬起、确认没有变成拖动或双指才执行 */
let touchTap: { fn: () => void } | null = null;
/** 手机上正在拖着摆放的那根手指 */
let grabTouchId: number | null = null;
/** 鼠标立刻执行；手指等抬起（双指时第一根手指碰到开关不算数） */
const tapOr = (e: PointerEvent, fn: () => void) => { if (e.pointerType === 'touch') touchTap = { fn }; else fn(); };
/** 拉伸 / 坡面的按住键是 Ctrl、Alt 时，按着它直接拖（改绑成别的键后，Ctrl、Alt 不再有这个作用） */
const modBound = (id: string, e: { ctrlKey: boolean; altKey: boolean }) => (hasKey(id, 'control') && e.ctrlKey) || (hasKey(id, 'alt') && e.altKey);
const stretchMod = (e: { ctrlKey: boolean; altKey: boolean }) => modBound('hold.stretch', e);
const slopeMod = (e: { ctrlKey: boolean; altKey: boolean }) => modBound('hold.slope', e);
/** 这次点选是加选：按着 Shift，或者手机上开着多选 */
const addPick = (e: PointerEvent) => e.shiftKey || (touchMarquee && e.pointerType === 'touch');
/**
 * 工具（顶栏中间）：总有一个在用，默认是「选择」（permMode 为空、也不在护栏工具里）。点按钮或按数字键 1～6 是永久切换（蓝色），
 *   再点一次、按 Esc 或点「选择」回到选择；
 * 按住 G / Ctrl / Alt / R / K / P 是临时切换（橙色），松开回到原来的模式。每个模式有自己的手柄（见文件末尾）。
 *   拉伸 = 一直按着 Ctrl，坡面 = 一直按着 Alt：拖法和按修饰键拖完全一样（modDrag）
 */
type Mode = 'move' | 'stretch' | 'slope' | 'rotate' | 'split' | 'pattern';
const MODES: Mode[] = ['move', 'rotate', 'stretch', 'slope', 'split', 'pattern'];
const MODE_NAME: Record<Mode, string> = { move: '移动', stretch: '拉伸', slope: '坡面', rotate: '旋转', split: '切分', pattern: '衔接' };
let permMode: Mode | null = null;
let tempMode: Mode | null = null;
const mode = (): Mode | null => tempMode ?? permMode;
/** 鼠标正停在哪个拉伸 / 坡面抓点上（「种类:坐标」） */
let handleHover: string | null = null;
/** 手指点的容差比鼠标大：场景里的小圆圈开关、护栏把手 */
const hitPx = (mouse: number) => (touchUI ? Math.max(mouse * 2, 24) : mouse);
const savePrefs = () => { try { localStorage.setItem('bvm.box.prefs', JSON.stringify(prefs)); } catch { /* 存不了就算了 */ } };
/** 按格栅步长取整 */
const snapG = (v: number) => Math.round(v / prefs.gridStep) * prefs.gridStep;
let doc: Doc = (() => { try { const s = localStorage.getItem(STORE); if (s) return JSON.parse(s) as Doc; } catch { /* 读不了就从空白开始 */ } return emptyDoc(); })();
let sel = new Set<number>();
/**
 * 孤立模式：只留选中的那些元素，其余的暂存在 stash 里（不画、点不到、不参与吸附和花纹解算），退出时放回来。
 * doc 里这时只有看得见的元素；保存、导出、撤销、检查这些要整张图的地方一律用 fullDoc()。
 */
let stash: Record<number, Elem> | null = null;
const fullDoc = (): Doc => (stash ? { ...doc, elems: { ...stash, ...doc.elems } } : doc);
let gridOn = prefs.grid;
let alignOn = prefs.align; // 自动对齐默认开着，格栅默认关着
/** 新放的机关归到第几小节（顶栏的下拉框；放盘点时自动切到它的小节） */
let placeSector = prefs.sector;
let showSectors = prefs.sectors;
let wireOn = false;
let modelView = prefs.modelView;
let vHeld = false;
let splitMode = false;
/** 护栏工具：点路面外沿放一整条直边的护栏，按住拖动沿外沿放一段 */
let guardMode = false;
/** 上一次的求解结果：外沿环（护栏用）是用到时才算的 */
let lastSolved: { loops: Loop[] } = { loops: [] };
let guardPreview: Route | null = null;
/** 护栏工具的拖动：从 s0 沿外沿拖；replace：正在拖某条护栏的端头 */
let guardDrag: { start: GPos; cur: GPos; a: P3; replace?: number; moved: boolean; snaps: GuardSnapPt[]; snapWhy: string | null; gr: Graph } | null = null;
let splitAxis: 0 | 1 | null = null; // null：按路面较长的方向自动选
const undo: string[] = [];
// 当前地图在历史里的记录：编辑后过一会儿自动存（第一次打开、没动过的图不存）
const UNNAMED = '未命名地图';
const MAP_ID = 'bvm.box.mapId';
let mapId = (() => { try { return localStorage.getItem(MAP_ID); } catch { return null; } })() ?? newMapId();
try { localStorage.setItem(MAP_ID, mapId); } catch { /* 存不了就算了 */ }
/** 这张图换进来时的内容；没改过就不进历史。null：不管改没改都存 */
let cleanDoc: string | null = JSON.stringify(emptyDoc());
let mapTimer = 0;
async function flushMap() {
  clearTimeout(mapTimer);
  const full = fullDoc();
  const id = mapId, json = JSON.stringify(full), name = doc.name ?? '', count = Object.keys(full.elems).length;
  if (!count || json === cleanDoc) return;
  // 历史地图只记模型编号，网格在 IndexedDB 里（localStorage 装不下）
  const code = await encodeShare(full, { models: false });
  if (!putMap(localStorage, { id, name, code, count, updated: Date.now() })) flash('浏览器存储满了，历史地图没存上，删掉几张吧', true);
}
const scheduleMap = () => { clearTimeout(mapTimer); mapTimer = window.setTimeout(() => void flushMap(), 800); };
const mapNameEl = document.getElementById('map-name') as HTMLInputElement;
const syncMapName = () => { mapNameEl.value = doc.name ?? ''; };
function setMapName(name: string) {
  if (name) doc.name = name; else delete doc.name;
  syncMapName();
  cleanDoc = null;
  save();
}
/** 把名字框里正在打的字记到地图上（不改框里的内容，免得打断输入） */
function readMapName() {
  const name = mapNameEl.value.trim();
  if (name === (doc.name ?? '')) return;
  if (name) doc.name = name; else delete doc.name;
  cleanDoc = null;
  save();
  renameMap(localStorage, mapId, name);
}
mapNameEl.addEventListener('input', readMapName);
mapNameEl.addEventListener('change', () => { readMapName(); syncMapName(); });
/** 现在的地图名：保存、导出、交给 Rockoon 都从这里拿；光标还在名字框里时先同步一次 */
function currentMapName() {
  if (document.activeElement === mapNameEl) readMapName();
  return doc.name ?? '';
}
/** 保存、导出用的文件名（不带扩展名） */
const fileName = () => currentMapName().replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim() || 'map';
mapNameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') mapNameEl.blur(); });
syncMapName();
const redo: string[] = [];
const snapshot = () => { undo.push(JSON.stringify(fullDoc())); redo.length = 0; if (undo.length > 200) undo.shift(); };
const save = () => { try { localStorage.setItem(STORE, JSON.stringify(fullDoc())); } catch { /* 存不了就算了 */ } scheduleMap(); };

/** 提示消息：顶栏下方居中，新的排在下面，最多同时三条；同样的话连着说只把时间续上，轻轻跳一下 */
const toastHost = document.createElement('div');
toastHost.id = 'toasts';
document.getElementById('viewport')!.appendChild(toastHost);
const toasts: { el: HTMLDivElement; text: string; timer: number }[] = [];
function dropToast(t: (typeof toasts)[number]) {
  toasts.splice(toasts.indexOf(t), 1);
  clearTimeout(t.timer);
  // 先把高度定住再收起来，下面的消息跟着平滑上移
  t.el.style.height = `${t.el.offsetHeight}px`;
  void t.el.offsetHeight;
  t.el.classList.add('leave');
  setTimeout(() => t.el.remove(), 220);
}
function flash(text: string, warn = false) {
  const ms = warn ? 4000 : 2600;
  const same = toasts.find((t) => t.text === text);
  if (same) {
    clearTimeout(same.timer);
    same.timer = window.setTimeout(() => dropToast(same), ms);
    same.el.classList.remove('bump');
    void same.el.offsetWidth; // 重新触发动画
    same.el.classList.add('bump');
    return;
  }
  const el = document.createElement('div');
  el.className = `toast${warn ? ' warn' : ''}`;
  el.textContent = text;
  toastHost.appendChild(el);
  const t = { el, text, timer: 0 };
  t.timer = window.setTimeout(() => dropToast(t), ms);
  toasts.push(t);
  if (toasts.length > 3) dropToast(toasts[0]);
}

// ---------------- 渲染 ----------------

let pickables: THREE.Object3D[] = [];
const lastSolve = { ms: 0, tris: 0 };
const objBoxes = new Map<number, THREE.Box3>();

/** 转过的元素：网格按元素自己的坐标摆好，再整体套上元素 → 世界的变换 */
function xfGroup(e: Elem): THREE.Group {
  const g = new THREE.Group();
  if (isOriented(e) && (e.ang || e.q)) {
    const { m, t } = elemXf(e);
    g.matrixAutoUpdate = false;
    g.matrix.set(m[0], m[1], m[2], t[0], m[3], m[4], m[5], t[1], m[6], m[7], m[8], t[2], 0, 0, 0, 1);
  }
  return g;
}
/** 死亡区是否显示（顶栏的开关；导出时总是隐藏） */
let zonesOn = prefs.zonesShown; // 死亡区默认显示
let istopOn = prefs.istopShown; // 隐形挡块默认显示
let skyOn = prefs.skyShown; // 云层默认显示
const isSky = (e: Elem) => e.kind === 'asset' && !!assetInfo(e.name)?.sky;
/** 顶栏关掉显示的东西：不画、不能选、不参与吸附 */
const hiddenElem = (e: Elem) => (e.kind === 'zone' && (e.stop ? !istopOn : !zonesOn)) || (!skyOn && isSky(e));
const ZONE_MAT = new THREE.MeshBasicMaterial({ color: 0xff4040, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide });
const ZONE_EDGE = new THREE.LineBasicMaterial({ color: 0xff6a6a, transparent: true, opacity: 0.85 });
/** 隐形挡块：紫色 */
const ISTOP_MAT = new THREE.MeshBasicMaterial({ color: 0xa860ff, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide });
const ISTOP_EDGE = new THREE.LineBasicMaterial({ color: 0xc08cff, transparent: true, opacity: 0.9 });

/** 灯塔 / 柱子的长柱子：只做视觉效果，选不到，F 聚焦、包围盒都不算它 */
const COLUMN_PARTS = new Set(['Colums_blue', 'Colums_beige', 'Columns_beige_fade']);
function addMeshes(group: THREE.Group, pieces: AssetPiece[], id: number, place: (m: THREE.Mesh) => void) {
  for (const pc of pieces) {
    const mesh = new THREE.Mesh(pc.geometry, pc.material);
    place(mesh);
    mesh.userData.id = id;
    mesh.updateMatrixWorld();
    group.add(mesh);
    if (pc.name && COLUMN_PARTS.has(pc.name)) mesh.userData.visualOnly = true;
    else pickables.push(mesh);
  }
}
/** 拉伸过的木制件：UV 补偿成平铺（贴图重复，不被拉长）；按模型名 + 缩放缓存 */
const stretchCache = new Map<string, AssetPiece[]>();
function stretchedPieces(name: string, pieces: AssetPiece[], s: [number, number], off = 0): AssetPiece[] {
  if (!pieces.length) return pieces; // 模型还没加载好：别把空的缓存起来
  const key = `${name}@${s[0]},${s[1]},${off}`;
  let hit = stretchCache.get(key);
  if (!hit) {
    hit = pieces.map((pc) => {
      const g = pc.geometry.clone();
      const pos = g.getAttribute('position'), uv = g.getAttribute('uv');
      if (uv) g.setAttribute('uv', new THREE.BufferAttribute(stretchUV(pos.array, uv.array, s[0], s[1]), 2));
      return { ...pc, geometry: g };
    });
    // 花纹重复的木制件：沿长度方向接长 / 截断（另一个方向照常缩放，UV 上面已经补偿过）
    const tl = tileOf(name, s, off);
    if (tl) {
      const ms = meshScale(name, s);
      const flat = pieces.map((pc) => (pc.geometry.index ? pc.geometry.toNonIndexed() : pc.geometry));
      const parts = flat.map((g) => {
        const pa = g.getAttribute('position'), n = g.getAttribute('normal'), t = g.getAttribute('uv');
        const uv = t ? stretchUV(pa.array, t.array, ms[0], ms[1]) : new Float32Array(pa.count * 2);
        return { pos: Array.from(pa.array), uv: Array.from(uv), nrm: n ? Array.from(n.array) : undefined };
      });
      // 有的部分没有法线就都不带（tileMesh 要么都有要么都没有）
      const withN = parts.every((p) => p.nrm);
      const res = tileMesh(withN ? parts : parts.map((p) => ({ pos: p.pos, uv: p.uv })), { ai: tl.axis, zi: 2, dir: tl.dir, base: tl.base, period: tl.period, dz: tl.dz, len: tl.len, off: tl.off, cont: tl.cont });
      hit = pieces.map((pc, i) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(res[i].pos, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(res[i].uv, 2));
        if (res[i].nrm) g.setAttribute('normal', new THREE.Float32BufferAttribute(res[i].nrm!, 3)); else g.computeVertexNormals();
        return { ...pc, geometry: g };
      });
    }
    if (stretchCache.size > 64) stretchCache.clear();
    stretchCache.set(key, hit);
  }
  return hit;
}
/** 盘点路面裁掉延伸路：按模型名 + 裁剪范围缓存 */
const cropCache = new Map<string, AssetPiece[]>();
function croppedPieces(name: string, pieces: AssetPiece[], c: [number, number, number, number][]): AssetPiece[] {
  const key = `${name}#${JSON.stringify(c)}`;
  let hit = cropCache.get(key);
  if (!hit) {
    hit = pieces.map((pc) => {
      const g = pc.geometry.index ? pc.geometry.toNonIndexed() : pc.geometry;
      const pa = g.getAttribute('position'), n = g.getAttribute('normal'), t = g.getAttribute('uv');
      const r = cutBoxes({ pos: Array.from(pa.array), uv: t ? Array.from(t.array) : new Array(pa.count * 2).fill(0), nrm: n ? Array.from(n.array) : undefined }, c);
      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.Float32BufferAttribute(r.pos, 3));
      out.setAttribute('uv', new THREE.Float32BufferAttribute(r.uv, 2));
      if (r.nrm) out.setAttribute('normal', new THREE.Float32BufferAttribute(r.nrm, 3)); else out.computeVertexNormals();
      return { ...pc, geometry: out };
    });
    cropCache.set(key, hit);
  }
  return hit;
}
/** 一组网格的包围盒，不算只做视觉效果的部分 */
function solidBox(g: THREE.Object3D): THREE.Box3 {
  g.updateMatrixWorld(true);
  const b = new THREE.Box3();
  g.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !m.userData.visualOnly) b.expandByObject(m); });
  return b;
}
/** 看不见、只用来点选的方块（柱子整根都是视觉效果，靠顶上那一格选中它） */
const PROXY_MAT = new THREE.MeshBasicMaterial({ visible: false });

/** 清掉上一次生成的网格（资产库模型的几何体是共用的，不能释放） */
function clearWorld() {
  // keep：路面网格按签名缓存，下一次没变就接着用，不在这里释放（换掉时再释放）
  world.traverse((o) => { if ((o as THREE.Mesh).geometry && o.userData.own && !o.userData.keep) (o as THREE.Mesh).geometry.dispose(); });
  world.clear();
}
/** 路面网格缓存：求解结果的签名（加上切分线开关）→ 上次生成的 three.js 组 */
let floorGroups = new Map<string, THREE.Group>();

/** 每个元素的网格组（拖动时直接平移它们，不用每次都重算整张图） */
const elemGroups = new Map<number, THREE.Group[]>();
const addGroup = (id: number, g: THREE.Group) => { world.add(g); const l = elemGroups.get(id); if (l) l.push(g); else elemGroups.set(id, [g]); };

/** 拖动中：鼠标事件只改文档，每帧画之前重算一次（一帧里来几个事件也只算一次），画面始终是最新的状态 */
let rebuildWanted = false;

let rebuildCount = 0;
const rebuildTimes: number[] = [];
function rebuild() {
  const tStart = performance.now();
  rebuildInner();
  rebuildTimes.push(performance.now() - tStart);
  if (rebuildTimes.length > 200) rebuildTimes.shift();
}
/**
 * 护栏跟着路面走（算法见 guard.ts 的 refitGuard）：每次重建时看哪些路面和「基准」不一样了，贴着它们的护栏重新走线。
 * 基准是上一次没在拖动时的状态：拖动中每一帧都从基准重新算，不是一帧一帧累加，拖过头再拖回来、取消拖动都能原样回去。
 *   floors / guards：基准里每个元素的 JSON；followed：这一轮拖动里被我们改过的护栏（改完以后的 JSON）
 */
let followBase: { doc: Doc; floors: Map<number, string>; guards: Map<number, string> } | null = null;
const followed = new Map<number, string>();
type GuardEl = Extract<Elem, { kind: 'guard' }>;
function followGuards(solved: { loops: Loop[] }) {
  const all = Object.values(doc.elems);
  const guards = all.filter((e): e is GuardEl => e.kind === 'guard');
  if (!guards.length) { followBase = null; followed.clear(); return; }
  const floors = new Map<number, string>();
  for (const e of all) if (e.kind !== 'guard' && e.kind !== 'obj' && e.kind !== 'zone') floors.set(e.id, JSON.stringify(e));
  const snap = () => { followBase = { doc, floors, guards: new Map(guards.map((g) => [g.id, JSON.stringify(g)])) }; followed.clear(); };
  // 换了一张图（打开、撤销、重做）：直接拿它当基准
  if (!followBase || followBase.doc !== doc) { snap(); return; }
  const base = followBase;
  const ids = [...new Set([...floors.keys(), ...base.floors.keys()])].filter((id) => floors.get(id) !== base.floors.get(id));
  // 改过的路面各自的新旧外沿：用到时才解
  let changed: ChangedFloor[] | null = null;
  const own = (s: string | undefined) => { if (!s) return null; const e = JSON.parse(s) as Elem; return ownOutline({ ...doc, elems: { [e.id]: e } }); };
  const getChanged = () => (changed ??= ids.flatMap((id) => { const old = own(base.floors.get(id)); return old?.length ? [{ old, now: own(floors.get(id)) }] : []; }));
  for (const g of guards) {
    const b = base.guards.get(g.id), cur = JSON.stringify(g);
    if (!b) continue;
    // 用户自己动过这条护栏（和路一起选中拖着走、拖把手改长度）：不管它
    if (cur !== b && cur !== followed.get(g.id)) continue;
    const bg = JSON.parse(b) as GuardEl;
    const r = ids.length ? refitGuard(bg, getChanged(), solved.loops) : null;
    const next = r ? { pts: r.pts, outs: r.outs, x: r.pts[0][0], y: r.pts[0][1], z: r.pts[0][2] } : { pts: bg.pts, outs: bg.outs, x: bg.x, y: bg.y, z: bg.z };
    Object.assign(g, next);
    if (r) followed.set(g.id, JSON.stringify(g)); else followed.delete(g.id);
  }
  if (!drag) snap();
}
const featsCache = new Map<number, { e: Elem; f: ReturnType<typeof featsRaw>; b: Bounds }>();
function cached(e: Elem) {
  let c = featsCache.get(e.id);
  if (!c || c.e !== e) { c = { e, f: featsRaw(e), b: elemBounds(e) }; featsCache.set(e.id, c); }
  return c;
}
/** 元素的吸附点（顶点、边中点、边）：元素对象没变就用缓存 */
const feats = (e: Elem) => cached(e).f;
function rebuildInner() {
  featsCache.clear();
  rebuildCount++;
  rebuildWanted = false;
  clearWorld();
  elemGroups.clear();
  pickables = [];
  objBoxes.clear();
  const t0 = performance.now();
  const solved = solve(doc);
  lastSolved = solved;
  followGuards(solved);
  lastSolve.ms = performance.now() - t0;
  let tris = 0;
  const usedGroups = new Map<string, THREE.Group>();
  for (const m of solved.meshes.values()) {
    const ownerId = doc.elems[m.id] ? m.id : solved.owner.get(m.id) ?? m.id;
    const gk = m.sig ? `${m.sig}|${wireOn}` : null;
    const reuse = gk ? floorGroups.get(gk) : undefined;
    if (reuse && gk) {
      // 网格没变：直接沿用（拖动时大部分路面都是这样，省掉重新建几何体）
      usedGroups.set(gk, reuse);
      reuse.position.set(0, 0, 0);
      reuse.traverse((o) => { if ((o as THREE.Mesh).isMesh) { pickables.push(o); tris += ((o as THREE.Mesh).geometry.getAttribute('position').count) / 3; } });
      addGroup(ownerId, reuse);
      continue;
    }
    const g = new THREE.Group();
    // 连通的一片路面是一个网格：记下它包含哪些元素（拖动的缓动只在它们全都在动时才挪这个网格）
    const owners = new Set<number>();
    for (const [mat, part] of Object.entries(m.parts) as [MatName, { pos: number[]; uv: number[]; own?: number[] }][]) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(part.pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(part.uv, 2));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, getMaterial(mat));
      mesh.userData.own = true;
      if (gk) mesh.userData.keep = true;
      // 自动生成的转换件属于它嵌进去的那块路面
      mesh.userData.id = doc.elems[m.id] ? m.id : solved.owner.get(m.id) ?? m.id;
      // 每个三角形属于哪个元素：点选时按点中的三角形分出是哪一块路面
      if (part.own) { mesh.userData.faceOwner = part.own; for (const o of part.own) owners.add(o); }
      g.add(mesh);
      pickables.push(mesh);
      tris += part.pos.length / 9;
      if (wireOn) { const w = new THREE.LineSegments(new THREE.WireframeGeometry(geo), WIRE_MAT); w.userData.own = true; g.add(w); }
    }
    if (owners.size > 1) g.userData.owners = owners;
    if (gk) { g.traverse((o) => { o.userData.keep = true; }); usedGroups.set(gk, g); }
    addGroup(ownerId, g);
  }
  // 这次没用上的缓存网格：释放
  for (const [k, g] of floorGroups) if (!usedGroups.has(k)) g.traverse((o) => { const me = o as THREE.Mesh; if (me.geometry) me.geometry.dispose(); });
  floorGroups = usedGroups;
  lastSolve.tris = tris;
  // 专属路块、盘点路面（资产库模型 + 火焰 / 重生点占位符）
  for (const [id, parts] of solved.assets) {
    const g = new THREE.Group();
    for (const part of parts) {
      const raw = getAsset(part.kind, part.name) ?? (part.kind === 'asset' ? [fallbackBox(5, 5, 5)] : []);
      const pieces = part.crop && raw.length && getAsset(part.kind, part.name) ? croppedPieces(part.name, raw, part.crop) : raw;
      addMeshes(g, pieces, id, (m) => { m.position.set(...part.pos); m.rotation.z = (part.rotZ * Math.PI) / 180; });
    }
    addGroup(id, g);
    if (doc.elems[id]?.kind === 'piece' && g.children.length) objBoxes.set(id, new THREE.Box3().setFromObject(g));
  }
  // 特殊路面（资产库模型）
  for (const e of Object.values(doc.elems)) {
    if (e.kind !== 'asset' || hiddenElem(e)) continue;
    const g = new THREE.Group(), xg = xfGroup(e);
    g.add(xg);
    const pieces = getAsset('asset', e.name) ?? [];
    addMeshes(xg, e.scale || tileOf(e.name, e.scale, e.off) ? stretchedPieces(e.name, pieces, e.scale ?? [1, 1], e.off) : pieces, e.id, (m) => { m.position.set(e.x, e.y, e.z); m.rotation.z = (e.rot * Math.PI) / 2; if (e.scale) { const ms = meshScale(e.name, e.scale); m.scale.set(ms[0], ms[1], 1); } });
    addGroup(e.id, g);
    if (g.children.length) objBoxes.set(e.id, new THREE.Box3().setFromObject(g));
  }
  // 机关、装饰、挡块
  for (const e of Object.values(doc.elems)) {
    if (e.kind !== 'obj') continue;
    const outer = new THREE.Group(), g = xfGroup(e);
    outer.add(g);
    const t = objType(e.type);
    const deg = e.rot * 90;
    const fake = t?.cat === 'module' && modelView ? fakeModel(e.type) : null;
    const fakePieces = fake ? getAsset('fake', fake) : null;
    const pieces = fakePieces ?? getAsset(t?.cat === 'deco' ? 'asset' : 'element', e.type) ?? [];
    const fix = (fakePieces && FAKE_FIX[fake!]) || {};
    const r = (deg * Math.PI) / 180, fx = fix.dx ?? 0, fy = fix.dy ?? 0;
    addMeshes(g, pieces, e.id, (m) => {
      m.position.set(e.x + fx * Math.cos(r) - fy * Math.sin(r), e.y + fx * Math.sin(r) + fy * Math.cos(r), e.z + (fix.dz ?? 0));
      m.rotation.order = 'ZYX';
      m.rotation.y = ((fix.pitch ?? 0) * Math.PI) / 180;
      m.rotation.z = ((deg + (fix.rot ?? 0)) * Math.PI) / 180;
    });
    // 一起显示的附加模型（终点飞船前面的软木桥）：只显示，不导出
    if (fakePieces) for (const ex of FAKE_EXTRA[fake!] ?? []) {
      addMeshes(g, getAsset('fake', ex.name) ?? [], e.id, (m) => {
        m.position.set(e.x + ex.dx * Math.cos(r) - ex.dy * Math.sin(r), e.y + ex.dx * Math.sin(r) + ex.dy * Math.cos(r), e.z + ex.dz);
        m.rotation.z = r;
      });
    }
    const st = e.noStopper || e.q ? null : stopperMesh({ id: 0, cat: 'module', type: e.type, x: e.x, y: e.y, z: e.z, rot: deg, stopOff: e.stopOff });
    if (st) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(st.pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(st.uv, 2));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, getStopperMaterial());
      mesh.userData.id = e.id;
      mesh.userData.own = true;
      g.add(mesh);
      pickables.push(mesh);
    }
    // 整个模型都只是柱子（柱子（支撑））：用顶上对准的那一格当点选的方块
    if (g.children.length && g.children.every((c) => c.userData.visualOnly)) {
      for (const a of anchorRects(e)) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(a.x1 - a.x0, a.y1 - a.y0, a.depth), PROXY_MAT);
        m.position.set((a.x0 + a.x1) / 2, (a.y0 + a.y1) / 2, a.top - a.depth / 2);
        m.userData.id = e.id;
        m.userData.own = true;
        g.add(m);
        pickables.push(m);
      }
    }
    addGroup(e.id, outer);
    const sb = solidBox(outer);
    if (!sb.isEmpty()) objBoxes.set(e.id, sb);
  }
  // 死亡区：半透明的红色长方体；隐形挡块：紫色（「显示」菜单里各自一键隐藏）
  for (const e of Object.values(doc.elems)) {
    if (e.kind !== 'zone' || hiddenElem(e)) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(zoneTris(e), 3));
    const mesh = new THREE.Mesh(geo, e.stop ? ISTOP_MAT : ZONE_MAT);
    mesh.userData.id = e.id;
    mesh.userData.own = true;
    mesh.renderOrder = 2;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), e.stop ? ISTOP_EDGE : ZONE_EDGE);
    edges.userData.own = true;
    const g = new THREE.Group();
    g.add(mesh, edges);
    pickables.push(mesh);
    addGroup(e.id, g);
  }
  // 护栏：钢管 + 两头的铆钉
  for (const e of Object.values(doc.elems)) {
    if (e.kind !== 'guard') continue;
    const gm = guardFromRoute({ pts: e.pts, outs: e.outs }, mapSettings());
    if (!gm) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(gm.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(gm.nrm, 3));
    const mesh = new THREE.Mesh(geo, getRailMaterial());
    mesh.userData.id = e.id;
    mesh.userData.own = true;
    const g = new THREE.Group();
    g.add(mesh);
    pickables.push(mesh);
    for (const n of gm.nails) addMeshes(g, getAsset('asset', n.name) ?? [], e.id, (m) => { m.position.set(...n.pos); m.rotation.z = (n.rotZ * Math.PI) / 180; });
    addGroup(e.id, g);
    objBoxes.set(e.id, new THREE.Box3().setFromObject(g));
  }
  // 钢轨
  for (const e of Object.values(doc.elems)) {
    if (e.kind !== 'rail' || e.road) continue; // 曲线路面的网格在 solve 里出
    const rm = buildRail(e, mapSettings().guardPostDepth);
    if (!rm.pos.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(rm.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(rm.nrm, 3));
    const mesh = new THREE.Mesh(geo, getRailMaterial());
    mesh.userData.id = e.id;
    mesh.userData.own = true;
    const g = new THREE.Group();
    g.add(mesh);
    pickables.push(mesh);
    addGroup(e.id, g);
    objBoxes.set(e.id, new THREE.Box3().setFromObject(g));
  }
  if (!drag) save();
  syncSectorLabels();
  drawOverlay();
  updateStatus();
  if (!drag) syncProps(); // 拖动中不重写属性面板，松手时再更新
}
const WIRE_MAT = new THREE.LineBasicMaterial({ color: 0x00e0ff, transparent: true, opacity: 0.45 });
// 模型是一个个异步加载的：同一帧里加载完的合并成一次重建，不要每来一个就把整张图重算一遍
let assetRebuild = 0;
setAssetLoadedCallback(() => { if (!assetRebuild) assetRebuild = requestAnimationFrame(() => { assetRebuild = 0; if (!drag) rebuild(); }); });

// ---------------- 状态栏 ----------------

let dragInfo = '';
/**
 * 拖动的缓动与磁吸：鼠标给出原始值 raw，能吸附时给出吸附值 snap。
 *   画面上的值 val 每帧朝 goal 走一部分（EASE，缓动）；
 *   能吸附时 goal = snap + (raw - snap) × MAGNET：物体被轻轻吸向标准点，鼠标在附近小幅晃动时物体基本停在标准点上；
 *   松手时落到 final（能吸附就是 snap，正好对准）。所有拖动（移动、沿轴、改高度、V 吸附、改尺寸、拉坡、拖放）都走这一套。
 */
/**
 * 底层（文档、花纹求解）只认最终值 final：吸附住以后鼠标再怎么小幅晃动，final 不变，就不重算、花纹也不变；
 * 缓动只是画面上的：平移类拖动把这些元素的网格整体挪 (val - final)；改形状的拖动（改尺寸、拉坡）只让选中框缓动。
 */
interface Anim {
  val: number[]; goal: number[]; final: number[]; applied: number[] | null;
  apply: (v: number[]) => void;
  /** 平移类拖动：跟着缓动平移网格的元素 */
  ids?: Set<number>;
  /** 改形状的拖动：画面值 val 对应的形状（画选中框用） */
  preview?: (v: number[]) => Elem[];
}
let anim: Anim | null = null;
/** 当前是否处在吸附范围内（选中框变成绿色） */
let snapping = false;
const EASE = 0.35;
const MAGNET = 0.22;
function drive(raw: number[], snap: number[] | null, apply: (v: number[]) => void, init: number[], opt: { ids?: Set<number>; preview?: (v: number[]) => Elem[] } = {}) {
  const goal = snap ? snap.map((v, i) => v + (raw[i] - v) * MAGNET) : raw;
  const final = snap ?? raw;
  if (!anim) anim = { val: [...init], goal, final, applied: null, apply, ...opt };
  else Object.assign(anim, { goal, final, apply, ...opt });
  if (snapping !== !!snap) { snapping = !!snap; drawOverlay(); }
  // 最终值变了才改文档、重算花纹
  if (!anim.applied || anim.applied.some((v, i) => Math.abs(v - final[i]) > 1e-9)) {
    anim.apply(final);
    anim.applied = [...final];
    rebuildWanted = true;
  }
}
let lastStatus = '';
let lastHints = '';
type Hint = { keys: string[]; label: string };
const MOUSE: Record<string, string> = { LMB: 'l', MMB: 'm', RMB: 'r', Wheel: 'm' };
const mouseIcon = (b: string) => {
  const fill = (k: string) => (MOUSE[b] === k ? 'currentColor' : 'none');
  return `<svg class="mouse" viewBox="0 0 10 14" width="10" height="14"><rect x="0.6" y="0.6" width="8.8" height="12.8" rx="4.4" fill="none" stroke="currentColor" stroke-width="1"/>`
    + `<path d="M5 0.6 V5.5" stroke="currentColor" stroke-width="0.8"/>`
    + `<path d="M5 0.6 A4.4 4.4 0 0 0 0.6 5 V5.5 H5 Z" fill="${fill('l')}" opacity="0.9"/>`
    + `<path d="M5 0.6 A4.4 4.4 0 0 1 9.4 5 V5.5 H5 Z" fill="${fill('r')}" opacity="0.9"/>`
    + (b === 'MMB' || b === 'Wheel' ? '<rect x="4" y="2" width="2" height="3" rx="1" fill="currentColor"/>' : '')
    + '</svg>';
};
const keyHtml = (k: string) => (k in MOUSE ? mouseIcon(k) : `<kbd>${k}</kbd>`);
/** 当前情况下的按键提示（Blender 式） */
function currentHints(): Hint[] {
  const H = (keys: string[], label: string): Hint => ({ keys, label });
  const K = keysOf;
  if (touchUI) {
    // 手机：只提示手势，没有键盘和鼠标
    const t = drag?.t;
    if (t === 'marquee') return [H(['拖动'], '框选范围'), H(['松手'], '完成框选')];
    if (t === 'place') return [H(['拖动'], '摆放位置'), H(['松手'], '放下')];
    if (drag?.t === 'grab' && !drag.gz) return [H(['单指拖'], '移动'), H(['轻点'], '放下'), H(['双指'], '平移 / 缩放')];
    if (drag?.t === 'rotate' && !drag.gz) return [H(['轻点'], '确定')];
    if (drag?.t === 'splinePt' && drag.part === 'cp') {
      const e = doc.elems[drag.id] as RailElem;
      return [H(['拖动'], '调曲线'), H(['靠近'], curveEndAt(e, drag.node) ? splineSnapText(e) : '吸附到别的物体'), H(['松手'], '完成')];
    }
    if (t && t !== 'click') {
      const what = t === 'splinePt' ? '调曲线' : t === 'grab' || t === 'vsnap' ? '移动' : t === 'rotate' ? '旋转' : t === 'thick' ? '改厚度' : t === 'tilt' || t === 'railTilt' ? '拉坡' : '改尺寸';
      return [H(['拖动'], what), H(['松手'], '完成')];
    }
    if (guardMode) return [H(['轻点路边'], '放整条直边'), H(['沿路边拖'], '放一段'), H(['拖把手'], '改长度'), H(['选择按钮'], '退出')];
    if (splitMode) return [H(['轻点路面'], '切开'), H(['选择按钮'], '退出')];
    const m = mode();
    return [H(['单指拖'], touchMarquee ? '框选' : '环视'), ...(touchMarquee ? [] : [H(['长按再拖'], '框选')]), H(['双指'], '平移 / 缩放'), H(['轻点'], touchMarquee ? '加选 / 减选' : '选中'), ...(m ? [H([MODE_NAME[m]], modeHint(m))] : [])];
  }
  if (drag?.t === 'place') return [H(['LMB'], '松开放下'), H(K('hold.rotate'), '旋转'), H(['RMB'], '取消')];
  if (drag?.t === 'grab') {
    const d = drag;
    const lock = d.axis !== null ? `沿 ${AXIS_NAME[d.axis]}` : d.excl !== null ? `排除 ${AXIS_NAME[d.excl]}` : '水平';
    return [H(['LMB'], '确定'), H(['RMB'], '取消'), H(['X', 'Y', 'Z'], `限制轴向（${lock}）`), H(['Shift', 'X'], '排除轴'), H(K('vsnap'), '吸附顶点'), H(['0'], d.num ? `输入 ${d.num}` : '输入距离'), H(K('align'), alignOn ? '对齐：开' : '对齐：关')];
  }
  if (drag?.t === 'rotate') {
    const d = drag;
    return [H(['LMB'], '确定'), H(['RMB'], '取消'), H(['X', 'Y', 'Z'], `换轴（绕 ${AXIS_NAME[d.axis]}）`), H(['Ctrl'], alignOn ? '按住自由旋转' : '按住每 15° 吸附'), H(K('align'), alignOn ? '对齐：开（每 15°）' : '对齐：关'), H(['0'], d.num ? `输入 ${d.num}°` : '输入角度')];
  }
  if (fly) return [H([...K('fly.forward'), ...K('fly.left'), ...K('fly.back'), ...K('fly.right')], '移动'), H(K('fly.up'), '上升'), H(K('fly.down'), '下降'), H(['Wheel'], `速度 ${flyRate(fly.speed)}`), fly.latched ? H(['LMB', 'RMB', 'Esc'], '退出漫游') : H(['RMB'], '松开退出漫游')];
  if (drag?.t === 'splinePt') {
    const d = drag, e = doc.elems[d.id] as RailElem, split = e.curve!.pts[d.node].split;
    if (d.part === 'cp') return [H(['LMB'], '松开完成'), H(K('vsnap'), `按住：${curveEndAt(e, d.node) ? splineSnapText(e) : '吸附到别的物体'}`), H(K('grid'), gridOn ? '格栅：开' : '格栅：关')];
    if (d.part !== 'cz') return [H(['LMB'], `松开完成（${split ? '分离控制柄：两边长度各调各的' : '对称控制柄：另一边镜像跟着'}）`), H(K('grid'), gridOn ? '格栅：开' : '格栅：关')];
  }
  if (drag?.t === 'vsnap') return [H(['LMB'], '拖到别的物体的顶点 / 边中点上，松开贴上')];
  if (drag) return [H(['LMB'], '松开完成'), H(K('grid'), gridOn ? '格栅：开' : '格栅：关'), H(K('align'), alignOn ? '对齐：开' : '对齐：关')];
  if (guardMode) return [H(['LMB'], '点路边：放整条直边'), H(['LMB'], '沿路边拖：放一段'), H(['LMB'], '拖把手：改长度'), H(['Esc'], '退出')];
  if (splitMode) return [H(['LMB'], '在鼠标处切开（环形的曲线从这里断开）'), H(K('split.dir'), '换方向'), H(['RMB'], '退出'), H(['Esc'], '退出')];
  const spl = selectedSpline();
  if (vHeld) return [H([...K('vsnap'), 'LMB'], spl ? `拖控制点吸到别的物体${spl.curve!.closed ? '' : `；端点${splineSnapText(spl)}`}` : '抓住顶点 / 边中点拖到别的物体上吸附')];
  const vh = H(K('vsnap'), spl && !spl.curve!.closed ? `按住拖端点：${splineSnapText(spl)}` : '按住：吸附顶点');
  const hs = [H(['MMB'], '环视'), H(['Shift', 'MMB'], '平移'), H(['RMB'], '单击 / 按住：漫游'), H(['Wheel'], '缩放')];
  const m = mode();
  if (m) return [...hs, H(['LMB'], modeHint(m)), ...(m === 'pattern' ? [] : [vh])];
  if (sel.size) hs.push(H(K('focus'), '聚焦'), H(K('dup'), '复制'), H(K('delete'), '删除'));
  else hs.push(H(['LMB'], '点选 / 框选'), H(['Shift', 'LMB'], '加选'), H(K('focus'), '看全部'));
  return [...hs, vh];
}
/** 手机上切分没有 Tab 和右键，提示换成手势 */
const modeHint = (m: Mode) => (touchUI && m === 'split' ? '点路面切开，点「选择」退出' : MODE_HINT[m].replace('Tab', keyText('split.dir')));
/** 每个编辑模式在状态栏上的一句话 */
const MODE_HINT: Record<Mode, string> = {
  move: '拖东西或箭头：移动',
  stretch: '拖蓝色方块或路面的边：改尺寸；拖橙色方块或侧面下半截：改厚度',
  slope: '拖边上的圆圈：上下拉成坡',
  rotate: '拖圆环：绕那根轴转，拖东西：绕竖直轴转',
  split: '点路面：在鼠标处切开（Tab 换方向，右键退出）',
  pattern: '点边上的圆圈：自动 / 开口 / 封口；点挡块上的圆圈：开关挡块',
};
/**
 * 选择条（视图下方）：选中东西后出现，放对选中的东西做的事。复制、转 90°、聚焦、删除一直在；
 * 合并、绑定、解绑只在选中的东西能做这件事时出现。拖动中、漫游、护栏和切分工具里不显示
 */
const selbar = document.getElementById('selbar')!, selCount = document.getElementById('sel-count')!;
let selbarKey = '';
function syncOps() {
  const es = [...sel].map((id) => doc.elems[id]).filter(Boolean);
  const busy = (!!drag && drag.t !== 'click') || !!fly || guardMode || splitMode || !!guardDrag;
  const can = {
    merge: es.length >= 2 && es.every((e) => e.kind === 'box' && !e.slope && e.style === (es[0] as Box).style),
    group: es.length >= 2 && !(es.every((e) => e.group !== undefined && e.group === es[0].group)),
    ungroup: es.some((e) => e.group !== undefined),
  };
  // 绑定 / 已绑定只显示一个：能绑的时候是「绑定」，已经整个绑在一起时是按下去的「已绑定」，点一下解绑
  if (can.group) can.ungroup = false;
  // 孤立模式里没选东西也留着这一条：上面有「孤立中」（点一下退出），不会被困在里面
  const iso = !!stash, mirror = es.some(canMirror);
  const shown = (es.length > 0 || iso) && !busy;
  const key = shown ? `${es.length}:${+can.merge}${+can.group}${+can.ungroup}${+mirror}${+iso}${iso ? Object.keys(doc.elems).length : ''}${prefs.coordSys}` : '';
  if (key === selbarKey) return;
  selbarKey = key;
  // 动效：出现、消失淡入淡出；按钮变了宽度缓动过去，新出现的按钮淡入
  const wasShown = !selbar.hidden && selbar.classList.contains('shown');
  const w0 = wasShown ? selbar.getBoundingClientRect().width : 0;
  const before = new Set([...selbar.children].filter((c) => !(c as HTMLElement).hidden));
  showEl(selbar, shown);
  if (!shown) return;
  selCount.textContent = es.length ? `已选 ${es.length}` : '';
  selCount.hidden = !es.length;
  for (const [id, on] of Object.entries(can)) document.getElementById(id)!.hidden = !on;
  for (const b of selbar.querySelectorAll<HTMLElement>('.needs-sel')) b.hidden = !es.length;
  for (const a of [0, 1] as const) {
    const b = document.getElementById(a ? 'mirror-y' : 'mirror-x')!;
    b.hidden = !mirror;
    b.querySelector('span')!.textContent = `镜像 ${axisNames(prefs.coordSys !== 'math')[a]}`;
  }
  document.getElementById('isolate')!.hidden = iso || !es.length;
  document.getElementById('iso-exit')!.hidden = !iso;
  const chip = document.getElementById('iso-chip')!;
  chip.hidden = !iso;
  chip.textContent = `孤立中 · ${Object.keys(doc.elems).length} 个`;
  if (wasShown && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const w1 = selbar.getBoundingClientRect().width;
    if (Math.abs(w1 - w0) > 0.5) {
      // 内容贴着没变的那一边：变化（新出现 / 消失的按钮）在最左边没变的按钮之前（比如「孤立中 · N 个」）就贴右边，往左伸缩
      const kids = [...selbar.children], vis = kids.filter((c) => !(c as HTMLElement).hidden);
      const firstKept = kids.findIndex((c) => before.has(c) && vis.includes(c));
      const leftSide = firstKept > 0 && kids.slice(0, firstKept).some((c) => before.has(c) !== vis.includes(c));
      if (leftSide) selbar.style.justifyContent = 'flex-end';
      const a = selbar.animate([{ width: `${w0}px` }, { width: `${w1}px` }], { duration: 180, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)' });
      a.onfinish = a.oncancel = () => { selbar.style.justifyContent = ''; };
    }
    for (const c of selbar.children) if (!(c as HTMLElement).hidden && !before.has(c)) (c as HTMLElement).animate([{ opacity: 0, transform: 'scale(0.9)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'ease-out' });
  }
}
// ---- 小节（和上一版一样：顶栏选当前小节，新放的机关归到这个小节；不自动推断）----
const sectorCount = () => sectorTotal(Object.values(fullDoc().elems));
/** 小节盘点激活第几小节：旧式盘点按自己的编号；只有路面的盘点看同组的两火 */
const sectorOfCheck = (id: number) => {
  const all = Object.values(fullDoc().elems), e = all.find((x) => x.id === id);
  const g = e && e.kind === 'piece' && e.bare && e.group !== undefined ? all.find((x) => x.kind === 'obj' && x.type === CHECK_FLAMES && x.group === e.group) : undefined;
  return checkpointSectors(all).find((c) => c.e.id === (g ?? e)?.id)?.sector ?? 2;
};
const sectorBtn = document.getElementById('sector')!, sectorMenu = document.getElementById('sector-menu')!, sectorEye = document.getElementById('sector-eye')!;
let lastSectorKey = '';
function syncSector() {
  const n = sectorCount();
  if (placeSector > n) placeSector = n;
  const key = `${n}:${placeSector}`;
  if (key === lastSectorKey) return;
  lastSectorKey = key;
  document.getElementById('sector-label')!.textContent = `第 ${placeSector} 小节`;
  if (prefs.sector !== placeSector) { prefs.sector = placeSector; savePrefs(); }
  sectorMenu.innerHTML = Array.from({ length: n }, (_, i) => `<button data-s="${i + 1}" class="${i + 1 === placeSector ? 'on' : ''}"><span>第 ${i + 1} 小节</span><small>${i === 0 ? '从起点开始' : `从第 ${i} 个盘点开始`}</small></button>`).join('');
}
sectorBtn.addEventListener('click', (e) => { e.stopPropagation(); sectorMenu.classList.toggle('open'); sectorBtn.blur(); });
sectorMenu.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('button[data-s]');
  if (!b) return;
  placeSector = +b.dataset.s!;
  // 选中了机关时，顺便把它们改到这个小节
  const mods = [...sel].map((id) => doc.elems[id]).filter((x): x is Obj => x?.kind === 'obj' && objType(x.type)?.cat === 'module' && x.type !== 'PE_Balloon');
  if (mods.length) { snapshot(); for (const o of mods) o.sector = placeSector; flash(`已把 ${mods.length} 个机关改到第 ${placeSector} 小节`); rebuild(); }
  sectorMenu.classList.remove('open');
  syncSector();
});
window.addEventListener('pointerdown', (e) => { if (!sectorMenu.contains(e.target as Node) && !sectorBtn.contains(e.target as Node)) sectorMenu.classList.remove('open'); });
sectorEye.addEventListener('click', () => { showSectors = !showSectors; prefs.sectors = showSectors; savePrefs(); sectorEye.classList.toggle('active', showSectors); sectorEye.blur(); syncSectorLabels(); });
sectorEye.classList.toggle('active', showSectors);
// 死亡区：一键显示 / 隐藏（隐藏时也选不到它们）
const viewBtn = document.getElementById('view-btn')!;
/** 东西隐藏着还要放：让顶栏的「显示」闪几下 */
function viewAttn() {
  viewBtn.classList.remove('attn');
  void viewBtn.offsetWidth; // 重新触发动画
  viewBtn.classList.add('attn');
}
const gridEye = document.getElementById('grid-eye')!;
gridGroup.visible = prefs.gridShown;
gridEye.classList.toggle('active', prefs.gridShown);
gridEye.addEventListener('click', () => {
  prefs.gridShown = gridGroup.visible = !gridGroup.visible; savePrefs();
  gridEye.classList.toggle('active', prefs.gridShown);
  gridEye.blur();
});
const zoneEye = document.getElementById('zone-eye')!;
zoneEye.classList.toggle('active', zonesOn);
zoneEye.addEventListener('click', () => {
  viewBtn.classList.remove('attn');
  zonesOn = !zonesOn;
  prefs.zonesShown = zonesOn; savePrefs();
  zoneEye.classList.toggle('active', zonesOn);
  zoneEye.blur();
  if (!zonesOn) for (const id of [...sel]) { const z = doc.elems[id]; if (z?.kind === 'zone' && !z.stop) sel.delete(id); }
  flash(zonesOn ? '显示死亡区' : '隐藏死亡区（导出时总是隐藏）');
  rebuild();
});
const istopEye = document.getElementById('istop-eye')!;
istopEye.classList.toggle('active', istopOn);
istopEye.addEventListener('click', () => {
  viewBtn.classList.remove('attn');
  istopOn = !istopOn;
  prefs.istopShown = istopOn; savePrefs();
  istopEye.classList.toggle('active', istopOn);
  istopEye.blur();
  if (!istopOn) for (const id of [...sel]) { const z = doc.elems[id]; if (z?.kind === 'zone' && z.stop) sel.delete(id); }
  flash(istopOn ? '显示隐形挡块' : '隐藏隐形挡块（导出时总是隐藏）');
  rebuild();
});
const skyEye = document.getElementById('sky-eye')!;
skyEye.classList.toggle('active', skyOn);
skyEye.addEventListener('click', () => {
  viewBtn.classList.remove('attn');
  skyOn = !skyOn;
  prefs.skyShown = skyOn; savePrefs();
  skyEye.classList.toggle('active', skyOn);
  skyEye.blur();
  if (!skyOn) for (const id of [...sel]) if (isSky(doc.elems[id])) sel.delete(id);
  flash(skyOn ? '显示云层' : '隐藏云层（导出时总是显示）');
  rebuild();
});
/** 机关上的小节编号（顶栏的「小节」打开时显示）：起点是 1，小节盘点是过了它进入的小节，终点气球显示「终点」 */
const secLabels = new Map<number, HTMLDivElement>();
function syncSectorLabels() {
  const live = new Set<number>();
  if (showSectors) for (const e of Object.values(doc.elems)) {
    const text = isCheckpoint(e) ? String(e.kind === 'piece' && e.type === 'start' ? 1 : sectorOfCheck(e.id))
      : e.kind !== 'obj' || objType(e.type)?.cat !== 'module' ? null
        : e.type === 'PE_Balloon' ? '终点' : String(Math.min(e.sector ?? 1, sectorCount()));
    if (text === null) continue;
    live.add(e.id);
    let l = secLabels.get(e.id);
    if (!l) { l = document.createElement('div'); l.className = 'sec-label fade'; document.body.appendChild(l); secLabels.set(e.id, l); requestAnimationFrame(() => l!.classList.add('shown')); }
    l.textContent = text;
  }
  for (const [id, l] of secLabels) if (!live.has(id)) { l.classList.remove('shown'); setTimeout(() => l.remove(), 160); secLabels.delete(id); }
}
function placeSectorLabels() {
  const r = host.getBoundingClientRect();
  for (const [id, l] of secLabels) {
    const e = doc.elems[id];
    if (!e) continue;
    const a = e.kind === 'obj' ? anchorRects(e)[0] : null;
    const p = new THREE.Vector3(...toWorld(e as Obj, [a ? (a.x0 + a.x1) / 2 : (e as Obj).x, a ? (a.y0 + a.y1) / 2 : (e as Obj).y, (a ? a.top : (e as Obj).z) + 4]));
    const v = p.clone().project(viewCam());
    const sx = (v.x + 1) / 2 * r.width + r.left, sy = (1 - v.y) / 2 * r.height + r.top;
    l.classList.toggle('shown', !(v.z > 1 || sx < r.left || sx > r.right || sy < r.top || sy > r.bottom));
    l.style.left = `${sx}px`; l.style.top = `${sy}px`;
  }
}
function updateStatus() {
  syncOps();
  syncMod();
  syncSector();
  const parts: string[] = [];
  if (dragInfo) parts.push(`<b>${dragInfo}</b>`);
  if (sel.size) {
    const b = boundsOf(doc, sel);
    parts.push(`选中 ${sel.size} 个 · ${fmt(b.x1 - b.x0)} × ${fmt(b.y1 - b.y0)} · 顶面 ${fmt(b.z1)}`);
  } else parts.push(`${Object.keys(doc.elems).length} 个元素`);
  const html = parts.join('　·　');
  if (html !== lastStatus) { statusEl.innerHTML = html; lastStatus = html; }
  const hs = currentHints().map((h) => `<span class="hint">${h.keys.map(keyHtml).join('')}<span>${h.label}</span></span>`).join('');
  if (hs !== lastHints) { hintsEl.innerHTML = hs; lastHints = hs; }
}
const fmt = (v: number) => String(+v.toFixed(3));
initTooltips();

// ---------------- 叠加层：选中框、吸附点、辅助面 ----------------

/** 吸附点的样式：圆点（顶点）、菱形（边中点）、圆环（边上的点） */
function spriteTex(shape: 'dot' | 'diamond' | 'ring'): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.lineWidth = 7;
  g.strokeStyle = 'rgba(12,16,26,0.95)';
  g.fillStyle = '#ffffff';
  g.beginPath();
  if (shape === 'diamond') { g.moveTo(32, 6); g.lineTo(58, 32); g.lineTo(32, 58); g.lineTo(6, 32); g.closePath(); g.fill(); g.stroke(); }
  else if (shape === 'dot') { g.arc(32, 32, 22, 0, Math.PI * 2); g.fill(); g.stroke(); }
  else { g.arc(32, 32, 20, 0, Math.PI * 2); g.lineWidth = 16; g.stroke(); g.lineWidth = 8; g.strokeStyle = '#ffffff'; g.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const TEX = { dot: spriteTex('dot'), diamond: spriteTex('diamond'), ring: spriteTex('ring') };
function marks(ps: P3[], shape: keyof typeof TEX, color: number, size: number, opacity = 1) {
  const g = new THREE.BufferGeometry().setFromPoints(ps.map((p) => new THREE.Vector3(...p)));
  const m = new THREE.Points(g, new THREE.PointsMaterial({ map: TEX[shape], color, size, sizeAttenuation: false, transparent: true, opacity, depthTest: false, alphaTest: 0.05 }));
  m.renderOrder = 10;
  return m;
}

/** 自动对齐的吸附距离（屏幕像素）：每次只对齐最近的一个东西，范围可以放宽一点，不容易差一点没对上 */
const ALIGN_PX = 8;

/** 元素外形的 8 个角：顶面 4 个（x0y0、x1y0、x1y1、x0y1），再是底面 4 个；机关按模型的包围盒 */
/**
 * 钢轨的包围盒：按钢轨自己的朝向（倾斜的跟着转）把网格框起来，直轨就是贴着轨的长方体。
 * 拉坡的钢轨和拉坡的路面一样，方块跟着坡度错切：用网格拟合一个斜面 z = a·x + b·y，整圈以上的螺旋没有整体坡度，不错切
 */
/** 钢轨包围盒的缓存：按元素 id 存，内容（连同立柱深度）没变就直接用。曲线路面每次都要重新生成整条网格，选中时每次重画叠加层都算会掉帧 */
const railCornerCache = new Map<number, { sig: string; c: P3[] }>();
function railCorners(e: RailElem): P3[] {
  const sig = `${mapSettings().guardPostDepth}|${JSON.stringify(e)}`;
  const hit = railCornerCache.get(e.id);
  if (hit?.sig === sig) return hit.c;
  const c = railCornersRaw(e);
  if (railCornerCache.size > 256) railCornerCache.clear();
  railCornerCache.set(e.id, { sig, c });
  return c;
}
function railCornersRaw(e: RailElem): P3[] {
  const pos = e.road ? Object.values(buildCurveRoad(e, ['closed', 'closed'])).flatMap((p) => p!.pos) : buildRail(e, mapSettings().guardPostDepth).pos;
  if (!pos.length) return [];
  const M = mul(e.q ? fromQuat(e.q) : I3, rotZ(e.heading));
  const ps: P3[] = [];
  // 转置就是逆旋转：钢轨自己坐标里的点
  for (let i = 0; i < pos.length; i += 3) ps.push([0, 1, 2].map((k) => M[k] * pos[i] + M[3 + k] * pos[i + 1] + M[6 + k] * pos[i + 2]) as P3);
  let a = 0, b = 0;
  if (e.pieces.every((p) => Math.abs(p.angle) < 360) && e.pieces.some((p) => p.dz)) {
    const c = [0, 1, 2].map((k) => ps.reduce((s, p) => s + p[k], 0) / ps.length);
    let xx = 0, yy = 0, xy = 0, xz = 0, yz = 0;
    for (const p of ps) { const x = p[0] - c[0], y = p[1] - c[1], z = p[2] - c[2]; xx += x * x; yy += y * y; xy += x * y; xz += x * z; yz += y * z; }
    const det = xx * yy - xy * xy;
    if (det > 1e-9) { a = (xz * yy - yz * xy) / det; b = (yz * xx - xz * xy) / det; }
  }
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of ps) {
    const q = [p[0], p[1], p[2] - a * p[0] - b * p[1]];
    for (let k = 0; k < 3; k++) { if (q[k] < lo[k]) lo[k] = q[k]; if (q[k] > hi[k]) hi[k] = q[k]; }
  }
  const at = (x: number, y: number, z: number) => apply(M, [x, y, z + a * x + b * y]) as P3;
  const ring = (z: number) => [at(lo[0], lo[1], z), at(hi[0], lo[1], z), at(hi[0], hi[1], z), at(lo[0], hi[1], z)];
  return [...ring(hi[2]), ...ring(lo[2])];
}

function cornersOf(e: Elem): P3[] {
  if (e.kind === 'rail') return railCorners(e);
  const ob = e.kind === 'obj' || e.kind === 'guard' || e.kind === 'asset' || isCheckpoint(e) ? objBoxes.get(e.id) : null;
  if (ob) {
    const a = ob.min, b = ob.max;
    return [[a.x, a.y, b.z], [b.x, a.y, b.z], [b.x, b.y, b.z], [a.x, b.y, b.z], [a.x, a.y, a.z], [b.x, a.y, a.z], [b.x, b.y, a.z], [a.x, b.y, a.z]];
  }
  const v = feats(e).verts; // boxFeats：顶面 4 个、底面 4 个，同样的顺序
  return v.length >= 8 ? v.slice(0, 8) : v;
}

function outlineOf(e: Elem, color: number, opacity = 1): THREE.Object3D {
  const c = cornersOf(e);
  const segs: P3[] = [];
  if (c.length === 8) for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]) segs.push(c[i], c[j]);
  const geo = new THREE.BufferGeometry().setFromPoints(segs.map((p) => new THREE.Vector3(...p)));
  const l = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false }));
  l.renderOrder = 5;
  return l;
}

/** 选中物体的半透明包裹面 */
function hullOf(e: Elem, color: number, opacity: number): THREE.Object3D | null {
  const c = cornersOf(e);
  if (c.length !== 8) return null;
  const quads = [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
  const pts: THREE.Vector3[] = [];
  for (const [a, b, cc, d] of quads) for (const i of [a, b, cc, a, cc, d]) pts.push(new THREE.Vector3(...c[i]));
  const m = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(pts), new THREE.MeshBasicMaterial({
    color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  m.renderOrder = 3;
  return m;
}

/** 对准方块：虚线框，顶面就是路面、往下 5 */
function anchorBoxes(o: Elem): THREE.Object3D {
  const segs: THREE.Vector3[] = [];
  for (const r of virtualCells(o)) {
    const z0 = r.top - (r.depth ?? 5), z1 = r.top + 0.03;
    const c = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
    for (let i = 0; i < 4; i++) {
      const [x, y] = c[i], [x2, y2] = c[(i + 1) % 4];
      for (const q of [[x, y, z1], [x2, y2, z1], [x, y, z0], [x2, y2, z0], [x, y, z0], [x, y, z1]] as P3[]) segs.push(new THREE.Vector3(...toWorld(o, q)));
    }
  }
  const l = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segs), new THREE.LineDashedMaterial({ color: 0xffb84c, dashSize: 0.5, gapSize: 0.35, transparent: true, opacity: 0.95, depthTest: false }));
  l.computeLineDistances();
  l.renderOrder = 6;
  return l;
}

let hoverId: number | null = null;
/** 鼠标正停在模式手柄（箭头、圆环、抓点）上 */
let handleHot = false;
/** 样条线正在编辑的控制点（手柄和属性面板跟着它） */
let splineNode = 0;
/** 鼠标正停在选中路面的侧面下半截（Ctrl / 拉伸模式下拖它是改厚度） */
let thickHover = false;
/** 鼠标不在抓点上时，现在按下去拖会操作的那个抓点（和抓点悬停一样高亮） */
let handleAim: string | null = null;
/** 拖动时要画的东西 */
/** 对齐：沿 axis 在 value 处对齐；m 是正在操作的物体（对齐后的位置），o 是对齐到的物体 */
/** 对齐参考线：按包围盒对齐的画辅助面；按吸附点对齐的（钢轨、机关）画两个对上的点和它们之间的连线（pts） */
let guides: { axis: 0 | 1 | 2; value: number; m: Bounds; o: Bounds; pts?: [P3, P3] }[] = [];
let axisLine: { p: THREE.Vector3; axis: 0 | 1 | 2 } | null = null;
let snapTarget: { p: P3; kind: 'v' | 'm' | 'e' } | null = null;
let snapGrab: P3 | null = null;
let splitPreview: { a: P3; b: P3 } | null = null;
/** Ctrl 改尺寸时顶面的测量线（on5：长度正好是 5 的整数倍） */
/** path：沿折线量（护栏），这时 a、b 都是标签的位置，两头的短横按 tick / tickB */
let measure: { a: P3; b: P3; tick: P3; text: string; on5: boolean; plane?: Bounds; path?: P3[]; tickB?: P3 } | null = null;
/** 改尺寸时长度吸附到 5 的整数倍的距离（屏幕像素） */
const SIZE5_PX = 7;
const measureLabel = document.createElement('div');
measureLabel.className = 'measure-label';
measureLabel.classList.add('fade');
document.body.appendChild(measureLabel);
/** 按内部的轴（0、1 水平，2 竖直）取颜色：跟着显示的轴名走，X 红、Y 绿、Z 蓝 */
const axisLineColors = (game: boolean) => (game ? [0xff5a5a, 0x5a9cff, 0x5adc7a] : [0xff5a5a, 0x5adc7a, 0x5a9cff]);
let AXIS_COLOR = axisLineColors(prefs.coordSys !== 'math');

/**
 * 叠加层的淡入淡出：每次重画时，叠加层里的东西按「键」（这是什么提示：哪个物体的选中框、哪种辅助线……）对上号，
 * 新出现的从透明淡入，消失的留在 fadeLayer 里淡出后再释放，一直都在的直接换成新的（不闪）。
 * 键只能写「这是哪个东西」，不能带位置、悬停、状态：带了的话，一动就成了旧的淡出、新的淡入，拖动时会拖出一串残影。
 */
const FADE_MS = 120;
const fadeLayer = new THREE.Group();
scene.add(fadeLayer);
const fading: { obj: THREE.Object3D; t0: number; from: number; to: number }[] = [];
const disposeNow = (o: THREE.Object3D) => o.traverse((x) => { const m = x as THREE.Mesh; if (m.geometry) m.geometry.dispose(); (m.material as THREE.Material | undefined)?.dispose(); /* 贴图不跟着材质释放，吸附点的贴图可以复用 */ });
/**
 * 叠加层换下来的物体：等下一帧画完再释放。马上释放的话，它的材质是这种着色器的最后一个使用者，three.js 会把编译好的着色器程序删掉，
 * 下一帧新的选中框、抓点又要重新编译一遍（拖动时每帧都重画叠加层，200 帧掉到几十帧就是这个）
 */
const disposeQueue: THREE.Object3D[] = [];
const disposeObj = (o: THREE.Object3D) => { disposeQueue.push(o); };
/** 按比例 k 设置一个物体里所有材质的不透明度（基准不透明度第一次用时记下来） */
function setFade(o: THREE.Object3D, k: number) {
  o.traverse((x) => {
    const mt = (x as THREE.Mesh).material as THREE.Material | undefined;
    if (!mt) return;
    if (mt.userData.baseOpacity === undefined) { mt.userData.baseOpacity = mt.opacity; mt.transparent = true; }
    mt.opacity = mt.userData.baseOpacity * k;
  });
}
function tickFades(now: number) {
  for (let i = fading.length - 1; i >= 0; i--) {
    const f = fading[i];
    const k = Math.min(1, (now - f.t0) / FADE_MS);
    setFade(f.obj, f.from + (f.to - f.from) * k);
    if (k >= 1) {
      fading.splice(i, 1);
      if (f.to === 0) { f.obj.parent?.remove(f.obj); disposeObj(f.obj); }
    }
  }
}
let overlayKeys = new Map<string, THREE.Object3D>();
/** 把一个提示放进叠加层，并给它一个键（同一个键的提示视为同一个东西） */
function put(layer: THREE.Group, key: string, ...objs: THREE.Object3D[]) {
  const g = new THREE.Group();
  g.userData.fkey = key;
  g.add(...objs);
  layer.add(g);
}
/** DOM 面板 / 标签的淡入淡出：显示时先去掉 hidden 再加 .shown；隐藏时去掉 .shown，过渡完再 hidden */
function showEl(el: HTMLElement, on: boolean) {
  if (on) {
    if (el.classList.contains('shown') && !el.hidden) return;
    el.hidden = false;
    clearTimeout(Number(el.dataset.fadeT));
    requestAnimationFrame(() => el.classList.add('shown'));
  } else {
    if (!el.classList.contains('shown')) { if (!el.dataset.fadeT) el.hidden = true; return; }
    el.classList.remove('shown');
    el.dataset.fadeT = String(setTimeout(() => { if (!el.classList.contains('shown')) el.hidden = true; delete el.dataset.fadeT; }, 160));
  }
}
function drawOverlay() {
  invalidate();
  const prev = overlayKeys;
  const old: THREE.Object3D[] = [];
  for (const layer of [overlay, selLayer]) { old.push(...layer.children); layer.clear(); }
  const drawStart = performance.now();
  drawOverlayInner();
  overlayDraws++; overlayMs += performance.now() - drawStart;
  const now = performance.now();
  const next = new Map<string, THREE.Object3D>();
  for (const layer of [overlay, selLayer]) for (const o of layer.children) {
    const key = o.userData.fkey as string | undefined;
    if (!key) continue;
    next.set(key, o);
    if (!prev.has(key)) { setFade(o, 0); fading.push({ obj: o, t0: now, from: 0, to: 1 }); }
    else {
      // 一直都在：如果它刚才还在淡入，接着淡入
      const f = fading.find((x) => x.obj === prev.get(key) && x.to === 1);
      if (f) { const k = Math.min(1, (now - f.t0) / FADE_MS); setFade(o, k); fading.push({ obj: o, t0: now - k * FADE_MS, from: 0, to: 1 }); }
    }
  }
  for (const o of old) {
    const key = o.userData.fkey as string | undefined;
    const i = fading.findIndex((x) => x.obj === o);
    if (i >= 0) fading.splice(i, 1);
    if (key && !next.has(key)) {
      // 消失了：留在淡出层里淡出
      fadeLayer.add(o);
      fading.push({ obj: o, t0: now, from: 1, to: 0 });
    } else disposeObj(o);
  }
  overlayKeys = next;
}
let overlayDraws = 0, overlayMs = 0;
function drawOverlayInner() {
  const hoverGroup = hoverId !== null ? expandGroups(doc, [hoverId]) : new Set<number>();
  for (const id of hoverGroup) if (!sel.has(id) && doc.elems[id]) put(overlay, `hover:${id}`, outlineOf(doc.elems[id], 0x9fc2ff, 0.45));
  const selElems = (anim?.preview ? anim.preview(anim.val) : [...sel].map((id) => doc.elems[id])).filter((e) => e && !hiddenElem(e));
  for (const e of selElems) {
    if (!e) continue;
    const c = snapping && drag ? 0x4cff8a : 0x4c8dff;
    const hull = hullOf(e, c, 0.16);
    put(selLayer, `sel:${e.id}`, ...(hull ? [hull] : []), outlineOf(e, c));
  }
  // 拖着拆开的盘点的火焰 / 重生点：盘点路面上它该在的位置
  if (drag?.t === 'grab') cpGhosts.forEach((s, i) => put(overlay, `cpslot:${i}:${s.hot ? 1 : 0}`, cpGhostObj(s)));
  // 机关的对准方块、盘点路口的虚拟路面：悬停、选中、吸附时靠近的都画出来
  for (const id of new Set([...hoverGroup, ...sel, ...(drag ? nearVirtual : [])])) {
    const e = doc.elems[id];
    if (e && virtualCells(e).length) put(sel.has(id) ? selLayer : overlay, `anchor:${id}`, anchorBoxes(e));
  }
  // 按住 V：显示鼠标下元素的顶点和边中点
  // 按住 V：有选中的东西时只显示选中物体的顶点 / 边中点（不管鼠标移到哪），否则显示鼠标下的物体
  // 悬停的是绑定组里的一个（比如盘点的火焰盖在路面上面）：整组的点都显示，盘点路面的点才看得到
  const vIds = vHeld && !drag ? (sel.size ? [...sel] : hoverId !== null ? [...expandGroups(doc, [hoverId])] : []) : [];
  for (const id of vIds) {
    if (!doc.elems[id]) continue;
    const f = feats(doc.elems[id]);
    put(overlay, `v:${id}`, marks(f.verts, 'dot', 0xffd34c, 11), marks(f.mids, 'diamond', 0xffd34c, 10, 0.85));
  }
  if (snapGrab) put(overlay, 'grab', marks([snapGrab], 'dot', 0xff8a4c, 13));
  if (snapTarget) put(overlay, 'snap', marks([snapTarget.p], snapTarget.kind === 'v' ? 'dot' : snapTarget.kind === 'm' ? 'diamond' : 'ring', 0x4cff8a, 18));
  guides.forEach((gd, i) => put(overlay, `guide:${i}`, guideLines(gd)));
  if (axisLine) {
    const d = new THREE.Vector3(...[0, 1, 2].map((i) => (i === axisLine!.axis ? 1 : 0)));
    const geo = new THREE.BufferGeometry().setFromPoints([axisLine.p.clone().addScaledVector(d, -500), axisLine.p.clone().addScaledVector(d, 500)]);
    const l = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: AXIS_COLOR[axisLine.axis], transparent: true, opacity: 0.9, depthTest: false }));
    l.renderOrder = 6;
    put(overlay, `axis:${axisLine.axis}`, l);
  }
  showEl(measureLabel, !!measure);
  if (measure) {
    const color = measure.on5 ? 0x4cff8a : 0xe6ebf5;
    const A = new THREE.Vector3(...measure.a), B = new THREE.Vector3(...measure.b);
    const side = new THREE.Vector3(...measure.tick);
    let segs = [A, B, A.clone().sub(side), A.clone().add(side), B.clone().sub(side), B.clone().add(side)];
    if (measure.path && measure.path.length > 1) {
      const ps = measure.path.map((q) => new THREE.Vector3(...q));
      const p0 = ps[0], p1 = ps[ps.length - 1], s1 = new THREE.Vector3(...(measure.tickB ?? measure.tick));
      segs = [...ps.slice(1).flatMap((q, i) => [ps[i], q]), p0.clone().sub(side), p0.clone().add(side), p1.clone().sub(s1), p1.clone().add(s1)];
    }
    const l = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segs), new THREE.LineBasicMaterial({ color, depthTest: false }));
    l.renderOrder = 7;
    put(overlay, 'measure', l);
    const m = toScreen(A.clone().add(B).multiplyScalar(0.5));
    Object.assign(measureLabel.style, { left: `${m.x}px`, top: `${m.y}px`, color: measure.on5 ? '#0b2a14' : '#e6ebf5', background: measure.on5 ? '#4cff8a' : 'rgba(20,26,38,.85)' });
    measureLabel.textContent = measure.text;
  }
  if (guardPreview && guardPreview.pts.length > 1) {
    // 预览就是放下后的护栏本身（同一套几何：往外偏、拐角圆弧、两头立柱），半透明绿色
    const gm = guardFromRoute(guardPreview, mapSettings());
    if (gm) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(gm.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(gm.nrm, 3));
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x4cff8a, transparent: true, opacity: 0.6, depthTest: false, depthWrite: false }));
      m.renderOrder = 7;
      put(overlay, 'guardPreview', m);
    }
  }
  // 拉伸 / 坡面模式的抓点：拉伸是蓝色方块（底边上橙色的是厚度），坡面是黄色圆圈；悬停的变白、变大
  if ((!drag || drag.t === 'splinePt') && !guardMode && !splitMode) {
    const hs = modeHandles();
    const nth = new Map<string, number>(); // 同一种抓点的第几个：键里不能带位置，见 put 上面的说明
    for (const hd of hs) {
      const ord = nth.get(hd.kind) ?? 0;
      nth.set(hd.kind, ord + 1);
      const hot = handleHover === `${hd.kind}:${hd.p.join()}` || handleAim === `${hd.kind}:${hd.p.join()}`;
      const size = (hot ? 19 : 15) * (touchUI ? 1.4 : 1);
      const spline = hd.node !== undefined;
      const shape = hd.kind === 'tilt' || hd.kind === 'cz' ? 'ring' : hd.kind === 'cp' ? 'dot' : 'diamond';
      const col = hot ? 0xffffff : (hd.kind === 'cin' || hd.kind === 'cout') && splitAtNode(hd) ? HANDLE_SPLIT : hd.kind === 'size' || hd.kind === 'cin' || hd.kind === 'cout' ? 0x5b8def : hd.kind === 'thick' || hd.kind === 'cz' ? 0xff9a3c : hd.kind === 'cp' ? (hd.node === Math.min(splineNode, hs.filter((x) => x.kind === 'cp').length - 1) ? 0xffd34c : 0x7aa3f5) : 0xffd34c;
      put(overlay, `hd:${hd.id}:${hd.kind}:${ord}`, marks([hd.p], shape, col, spline && hd.kind !== 'cp' ? size * 0.85 : size));
    }
    // 控制点到方向手柄、高度抓点的连线
    const spl = selectedSpline();
    if (spl) put(overlay, `splinePath:${spl.id}`, ...splinePathMarks(spl));
    const cp = spl && hs.find((x) => x.kind === 'cp' && x.node === Math.min(splineNode, spl.curve!.pts.length - 1));
    if (cp) {
      const seg: THREE.Vector3[] = [], tint: number[] = [];
      for (const x of hs) if (x.kind === 'cin' || x.kind === 'cout' || x.kind === 'cz') {
        seg.push(new THREE.Vector3(...cp.p), new THREE.Vector3(...x.p));
        const c = new THREE.Color(x.kind !== 'cz' && splitAtNode(x) ? HANDLE_SPLIT : 0x7aa3f5);
        tint.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
      const lg = new THREE.BufferGeometry().setFromPoints(seg);
      lg.setAttribute('color', new THREE.Float32BufferAttribute(tint, 3));
      const l = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.9 }));
      l.renderOrder = 9;
      put(overlay, `splineLines:${spl!.id}`, l);
    }
  }
  // 选中一个带挡块的机关时：每块挡块顶上一个开关（实心绿点：生成；灰色圆环：不生成），关掉的挡块画成红色虚影
  if (!drag && !guardMode && !splitMode) for (const t of stopToggles()) {
    const hov = t.id === stopHover?.id && t.part === stopHover.part;
    put(overlay, `stop:${t.id}:${t.part}`, marks([t.p], t.on ? 'dot' : 'ring', t.on ? 0x4cff8a : hov ? 0xffffff : 0xc4ccda, hov ? 16 : 13));
    if (!t.on) put(overlay, `stopghost:${t.id}:${t.part}`, stopGhost(t.id, t.part));
  }
  // 选中一块路面时：四条边的中点显示开口开关（实心点：封口；绿色圆环：开口），点一下切换
  if (!drag && !guardMode && !splitMode) for (const t of openToggles()) {
    const hov = t.id === openHover?.id && t.side === openHover.side;
    // 自动：灰点；开口：绿色圆环；封口：橙色菱形
    put(overlay, `open:${t.id}:${t.side}`, marks([t.p], t.mode === 'open' ? 'ring' : t.mode === 'closed' ? 'diamond' : 'dot', t.mode === 'open' ? 0x4cff8a : t.mode === 'closed' ? 0xffa64c : hov ? 0xffffff : 0x9aa6bd, hov ? 16 : 12));
  }
  // 护栏工具里：每条护栏两头的把手（拖它改长度），鼠标靠近的那个放大变绿
  if (guardMode) {
    // 不悬停的把手合成一个点集（护栏多时每次鼠标移动都给每个把手新建一个物体会掉帧），悬停的那个单独画
    const idle: P3[] = [];
    for (const g of Object.values(doc.elems)) {
      if (g.kind !== 'guard') continue;
      for (const end of [0, 1] as const) {
        if (guardEndHover?.id === g.id && guardEndHover.end === end) put(overlay, `gh:${g.id}:${end}`, marks([guardHandle(g, end)], 'dot', 0x4cff8a, 16));
        else idle.push(guardHandle(g, end));
      }
    }
    if (idle.length) put(overlay, 'gh', marks(idle, 'dot', 0xffd34c, 11));
  }
  if (splitPreview) {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...splitPreview.a), new THREE.Vector3(...splitPreview.b)]);
    const l = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffd34c, depthTest: false }));
    l.renderOrder = 6;
    put(overlay, 'split', l, marks([splitPreview.a, splitPreview.b], 'dot', 0xffd34c, 9));
  }
}

/**
 * 对齐提示：只用线条，不画面。
 *   两个物体在对齐面上的那条边画成实线（各自的高度），再用一条虚线把它们连起来、两头各伸出 1；
 *   高度对齐时，两个物体在那个高度的顶面轮廓画实线，中心之间连一条虚线。
 */
function guideLines(gd: (typeof guides)[number]): THREE.Object3D {
  const g = new THREE.Group();
  const C = 0x4cff8a;
  const solid: THREE.Vector3[] = [], dashed: THREE.Vector3[] = [];
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const { m, o } = gd;
  if (gd.pts) {
    // 按吸附点对齐：两个对上的点之间连一条虚线（它们在这根轴上坐标相同），两头各一个点
    const [a, b] = gd.pts;
    const dl = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([V(a[0], a[1], a[2]), V(b[0], b[1], b[2])]), new THREE.LineDashedMaterial({ color: C, dashSize: 0.5, gapSize: 0.35, depthTest: false }));
    dl.computeLineDistances();
    dl.renderOrder = 7;
    g.add(dl, marks([a, b], 'dot', C, 9));
    return g;
  }
  if (gd.axis === 2) {
    const z = gd.value + 0.04;
    for (const b of [m, o]) {
      const c = [V(b.x0, b.y0, z), V(b.x1, b.y0, z), V(b.x1, b.y1, z), V(b.x0, b.y1, z)];
      for (let i = 0; i < 4; i++) solid.push(c[i], c[(i + 1) % 4]);
    }
    dashed.push(V((m.x0 + m.x1) / 2, (m.y0 + m.y1) / 2, z), V((o.x0 + o.x1) / 2, (o.y0 + o.y1) / 2, z));
  } else {
    // 对齐面是 x = value（axis 0）或 y = value（axis 1）；w 是面上的另一个水平方向
    const P = (w: number, z: number) => (gd.axis === 0 ? V(gd.value, w, z) : V(w, gd.value, z));
    const lo = (b: Bounds) => (gd.axis === 0 ? b.y0 : b.x0), hi = (b: Bounds) => (gd.axis === 0 ? b.y1 : b.x1);
    for (const b of [m, o]) solid.push(P(lo(b), b.z1 + 0.04), P(hi(b), b.z1 + 0.04), P(lo(b), b.z1 + 0.04), P(lo(b), b.z0), P(hi(b), b.z1 + 0.04), P(hi(b), b.z0));
    const z = Math.max(m.z1, o.z1) + 0.04;
    const w0 = Math.min(lo(m), lo(o)) - 1, w1 = Math.max(hi(m), hi(o)) + 1;
    dashed.push(P(w0, z), P(w1, z));
    // 高度不同时，矮的那个的顶边往上连一条竖的虚线
    for (const b of [m, o]) if (b.z1 + 0.04 < z - 0.01) { const w = (lo(b) + hi(b)) / 2; dashed.push(P(w, b.z1 + 0.04), P(w, z)); }
  }
  const sl = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(solid), new THREE.LineBasicMaterial({ color: C, depthTest: false }));
  const dl = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(dashed), new THREE.LineDashedMaterial({ color: C, dashSize: 0.5, gapSize: 0.35, depthTest: false }));
  dl.computeLineDistances();
  sl.renderOrder = dl.renderOrder = 7;
  g.add(sl, dl);
  return g;
}

// ---------------- 拾取与投影 ----------------

const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function setRay(e: { clientX: number; clientY: number }) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, viewCam());
}
function pick(e: { clientX: number; clientY: number }, skip?: Set<number>): { id: number; p: THREE.Vector3 } | null {
  setRay(e);
  for (const h of ray.intersectObjects(pickables, false)) {
    const id = hitOwner(h);
    if (!skip?.has(id) && doc.elems[id]) return { id, p: h.point.clone() };
  }
  return null;
}
/**
 * 点中的是哪个元素。连通的一片路面是一个网格，三角形可能跨过两块路面的分界，所以按点中的位置判断：
 * 这片里包含这个点的路面中 id 最小的（和求解器分格子的规则一样）；都不包含时用三角形记下的元素。
 */
function hitOwner(h: THREE.Intersection): number {
  const fo = h.object.userData.faceOwner as number[] | undefined;
  const byFace = fo && h.faceIndex != null ? fo[h.faceIndex] : undefined;
  const owners = h.object.parent?.userData.owners as Set<number> | undefined;
  if (owners) {
    let best: number | null = null;
    for (const o of owners) {
      const e = doc.elems[o];
      if (e?.kind !== 'box') continue;
      const [x, y] = toLocal(e, [h.point.x, h.point.y, h.point.z]);
      if (x >= e.x - 1e-4 && x <= e.x + e.sx + 1e-4 && y >= e.y - 1e-4 && y <= e.y + e.sy + 1e-4 && (best === null || o < best)) best = o;
    }
    if (best !== null) return best;
    // 网格上记的 owners 不全（合并网格的缓存可能是旧的）：在所有路面里找包含落点、顶面就在这个高度的，取 id 最小的
    for (const e of Object.values(doc.elems)) {
      if (e.kind !== 'box' || e.q) continue;
      const [x, y] = toLocal(e, [h.point.x, h.point.y, h.point.z]);
      if (x >= e.x - 1e-4 && x <= e.x + e.sx + 1e-4 && y >= e.y - 1e-4 && y <= e.y + e.sy + 1e-4 && h.point.z <= boxTopAt(e, x, y) + 0.05 && h.point.z >= boxTopAt(e, x, y) - e.depth - 0.05 && (best === null || e.id < best)) best = e.id;
    }
    if (best !== null) return best;
  }
  return byFace ?? (h.object.userData.id as number);
}
function planeHit(e: { clientX: number; clientY: number }, plane: THREE.Plane) {
  setRay(e);
  return ray.ray.intersectPlane(plane, new THREE.Vector3());
}
/** 画布在页面上的位置：每帧取一次（getBoundingClientRect 会触发排版，吸附时要投影几百个点，不能每个点都取） */
let canvasRect: DOMRect | null = null;
let canvasRectFrame = -1;
let frameNo = 0;
const tmpV = new THREE.Vector3();
function toScreen(p: P3 | THREE.Vector3): THREE.Vector2 {
  if (canvasRectFrame !== frameNo || !canvasRect) { canvasRect = renderer.domElement.getBoundingClientRect(); canvasRectFrame = frameNo; }
  const v = (Array.isArray(p) ? tmpV.set(p[0], p[1], p[2]) : tmpV.copy(p)).project(viewCam());
  const r = canvasRect;
  return new THREE.Vector2((v.x + 1) / 2 * r.width + r.left, (1 - v.y) / 2 * r.height + r.top);
}
/** 某一点附近一个像素对应多少世界单位 */
function worldPerPx(p: THREE.Vector3) {
  // 正交视图：处处一样，按到视图中心的距离算
  const d = orthoOn ? camera.position.distanceTo(controls.target) : camera.position.distanceTo(p);
  return (2 * d * Math.tan((camera.fov * Math.PI) / 360)) / renderer.domElement.clientHeight;
}

/** 射线与线段最近的点 */
function rayToSegment(o: THREE.Vector3, d: THREE.Vector3, a: P3, b: P3): THREE.Vector3 {
  const A = new THREE.Vector3(...a), u = new THREE.Vector3(...b).sub(A);
  const w = o.clone().sub(A);
  const uu = u.dot(u), ud = u.dot(d), dd = d.dot(d), uw = u.dot(w), dw = d.dot(w);
  const den = uu * dd - ud * ud;
  let s = den > 1e-12 ? (uw * dd - ud * dw) / den : 0;
  s = Math.max(0, Math.min(1, s));
  return A.addScaledVector(u, s);
}

type Target = { p: P3; kind: 'v' | 'm' | 'e'; d: number };
/** 鼠标附近别的元素上的吸附目标：顶点优先，其次边中点，再次边上最近的点 */
/** 吸附时附近的机关 / 盘点：画出它们的虚拟路面，方便对准 */
const nearVirtual = new Set<number>();
function findTarget(x: number, y: number, exclude: Set<number>, px = 12): Target | null {
  let best: Target | null = null;
  const rank = { v: 0, m: 1, e: 2 };
  const at = new THREE.Vector2(x, y);
  const consider = (p: P3, kind: 'v' | 'm' | 'e', lim: number) => {
    const d = toScreen(p).distanceTo(at);
    if (d > lim) return;
    if (!best || rank[kind] < rank[best.kind] || (rank[kind] === rank[best.kind] && d < best.d)) best = { p, kind, d };
  };
  setRay({ clientX: x, clientY: y });
  const r = canvasRect ?? renderer.domElement.getBoundingClientRect();
  const far = Math.max(r.width, r.height);
  for (const e of Object.values(doc.elems)) {
    if (exclude.has(e.id) || hiddenElem(e)) continue;
    // 包围盒中心在屏幕上离鼠标比包围盒本身大得多：不可能有点在鼠标附近，跳过
    const b = cached(e).b;
    const cs = toScreen([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2]);
    const rad = toScreen([b.x1, b.y1, b.z1]).distanceTo(cs) + toScreen([b.x0, b.y0, b.z0]).distanceTo(cs);
    if (cs.distanceTo(at) > rad + px * 6 && rad < far) continue;
    const f = feats(e);
    if (virtualCells(e).length && !nearVirtual.has(e.id) && f.verts.some((v) => toScreen(v).distanceTo(at) < px * 5)) nearVirtual.add(e.id);
    for (const v of f.verts) consider(v, 'v', px);
    for (const m of f.mids) consider(m, 'm', px);
    for (const [a, b] of f.edges) { const q = rayToSegment(ray.ray.origin, ray.ray.direction, a, b); consider([q.x, q.y, q.z], 'e', px * 0.75); }
  }
  return best;
}

// ---------------- 移动的约束：格栅、对齐 ----------------

/** 移动量按格栅取整：让选中整体的最小角（高度看顶面）落在整数上 */
function gridDelta(b: Bounds, d: V3, axes: (0 | 1 | 2)[] = [0, 1, 2]): V3 {
  if (!gridOn) return d;
  const lo = [b.x0, b.y0, b.z1];
  return d.map((v, i) => (axes.includes(i as 0 | 1 | 2) ? snapG(lo[i] + v) - lo[i] : v)) as V3;
}

const unionB = (a: Bounds, b: Bounds): Bounds => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), z0: Math.min(a.z0, b.z0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), z1: Math.max(a.z1, b.z1) });
const shiftB = (b: Bounds, d: V3): Bounds => ({ x0: b.x0 + d[0], x1: b.x1 + d[0], y0: b.y0 + d[1], y1: b.y1 + d[1], z0: b.z0 + d[2], z1: b.z1 + d[2] });

const boundsGap = (m: Bounds, o: Bounds) => Math.hypot(Math.max(0, o.x0 - m.x1, m.x0 - o.x1), Math.max(0, o.y0 - m.y1, m.y0 - o.y1), Math.max(0, o.z0 - m.z1, m.z0 - o.z1));
/**
 * 对齐目标按远近分组（包围盒之间的距离，一样近的一组，由近到远）。一组里挑谁由调用的地方按对得准不准来定：
 * 推板这种两头都贴着路的，贴着的东西一大堆，按中心远近挑会挑到不相干的（以前就被路面上的护栏抢走过）。
 * 整个罩住选中东西（水平方向）的大平台不算贴着：按选中的东西离它最近的那条边算，不然站在平台上就永远只能和平台对齐
 */
function byNearness(m: Bounds, es: Elem[]): Elem[][] {
  const key = (e: Elem) => {
    const o = elemBounds(e);
    let g = boundsGap(m, o);
    if (o.x0 <= m.x0 && o.x1 >= m.x1 && o.y0 <= m.y0 && o.y1 >= m.y1) g = Math.hypot(Math.min(m.x0 - o.x0, o.x1 - m.x1, m.y0 - o.y0, o.y1 - m.y1), Math.max(0, o.z0 - m.z1, m.z0 - o.z1));
    return { e, g: Math.round(g * 100) / 100 };
  };
  const groups: Elem[][] = [];
  let last = NaN;
  for (const k of es.map(key).sort((u, v) => u.g - v.g)) {
    if (k.g !== last) { groups.push([]); last = k.g; }
    groups[groups.length - 1].push(k.e);
  }
  return groups;
}

/**
 * 能参与对齐的东西（没藏起来、离 m 不超过设置里的范围），按远近分组。
 * 护栏不算：它的包围盒在点外面留了余量、又从路端缩进去，拿它的边对齐必然差半格多
 */
function alignOthers(m: Bounds, skip: Set<number>): Elem[][] {
  const R = prefs.alignRange > 0 ? prefs.alignRange : 20;
  return byNearness(m, Object.values(doc.elems).filter((e) => e.kind !== 'guard' && !skip.has(e.id) && !hiddenElem(e) && boundsGap(m, elemBounds(e)) <= R));
}

/** 自动对齐：选中整体的边 / 中线 / 顶面与别的元素足够近时对齐，返回修正后的移动量，并记下辅助面 */
function alignDelta(b: Bounds, d: V3, axes: (0 | 1 | 2)[], near: THREE.Vector3, orig?: Map<number, string>): V3 {
  guides = [];
  if (!alignOn) return d;
  const thr = worldPerPx(near) * ALIGN_PX;
  const out = [...d] as V3;
  // 参与对齐的坐标：一般按包围盒（两边 + 中线、顶面 + 底面）；钢轨、机关和有预设吸附点的素材只用预设的吸附点
  const presetOnly = (e: Elem) => e.kind === 'rail' || e.kind === 'obj' || (e.kind === 'asset' && (assetInfo(e.name)?.snapTop !== undefined || e.name in ASSET_SNAP));
  const vals = (e: Elem, a: 0 | 1 | 2): number[] => {
    if (presetOnly(e)) { const f = feats(e); return [...new Set([...f.verts, ...f.mids].map((v) => +v[a].toFixed(4)))]; }
    const x = elemBounds(e);
    return a === 0 ? [x.x0, x.x1, (x.x0 + x.x1) / 2] : a === 1 ? [x.y0, x.y1, (x.y0 + x.y1) / 2] : [x.z1, x.z0];
  };
  // 只和附近的元素对齐：包围盒之间的距离不超过设置里的范围（远处的东西就算坐标碰巧接近也不算）
  const mb = shiftB(b, d);
  const others = alignOthers(mb, sel);
  // 选中的东西按拖动开始时的样子算（文档里的已经挪过了，再加 d 会算两遍）
  const keep = new Set(alignIds(sel));
  const selElems = (orig ? [...orig.values()].map((js) => JSON.parse(js) as Elem) : [...sel].map((id) => doc.elems[id]).filter(Boolean)).filter((e) => keep.has(e.id));
  const onlyPresets = selElems.length > 0 && selElems.every(presetOnly);
  // 按吸附点对齐时记下是哪两个点对上的：选中的点（拖动开始时的位置）、对方的点
  const myPts = onlyPresets ? selElems.flatMap((e) => { const f = feats(e); return [...f.verts, ...f.mids]; }) : [];
  const otherPts = new Map<Elem, P3[]>();
  const ptsOf = (e: Elem) => { let r = otherPts.get(e); if (!r) { const f = feats(e); r = [...f.verts, ...f.mids]; otherPts.set(e, r); } return r; };
  // 只认一个目标：按远近分组，最近的、有能对上的那一组里挑对上轴最多、差得最少的那个，各个轴都只和它对齐。
  // 不然 X 对上一个、Y 对上另一个，挨得近又没对齐的两个东西会同时冒出两条分不清的参考线
  const hitsWith = (oe: Elem) => {
    const ob = elemBounds(oe);
    const hits: { a: 0 | 1 | 2; diff: number; value: number; ob: Bounds; mine?: P3; other?: P3 }[] = [];
    for (const a of axes) {
      let best: { diff: number; value: number; mine?: P3; other?: P3 } | null = null;
      if (onlyPresets) {
        // 对方也是按吸附点的：用它的点；按包围盒的：两边和中线，参考线连到包围盒上离这个点最近的地方
        for (const mp of myPts) {
          const m = mp[a] + d[a];
          const cands: P3[] = presetOnly(oe) ? ptsOf(oe) : vals(oe, a).map((v) => { const q: P3 = [Math.min(Math.max(mp[0] + d[0], ob.x0), ob.x1), Math.min(Math.max(mp[1] + d[1], ob.y0), ob.y1), Math.min(Math.max(mp[2] + d[2], ob.z0), ob.z1)]; q[a] = v; return q; });
          for (const q of cands) {
            const diff = q[a] - m;
            if (Math.abs(diff) < thr && (!best || Math.abs(diff) < Math.abs(best.diff))) best = { diff, value: q[a], mine: mp, other: q };
          }
        }
      } else {
        const base = a === 0 ? [b.x0, b.x1, (b.x0 + b.x1) / 2] : a === 1 ? [b.y0, b.y1, (b.y0 + b.y1) / 2] : [b.z1, b.z0];
        for (const v of vals(oe, a)) for (const m0 of base) {
          const diff = v - (m0 + d[a]);
          if (Math.abs(diff) < thr && (!best || Math.abs(diff) < Math.abs(best.diff))) best = { diff, value: v };
        }
      }
      if (best) hits.push({ a, ob, ...best });
    }
    return hits;
  };
  let hits: ReturnType<typeof hitsWith> = [];
  const cost = (hs: typeof hits) => hs.reduce((t, h) => t + Math.abs(h.diff), 0);
  for (const group of others) {
    for (const oe of group) {
      const hs = hitsWith(oe);
      if (hs.length > hits.length || (hs.length && hs.length === hits.length && cost(hs) < cost(hits))) hits = hs;
    }
    if (hits.length) break;
  }
  for (const h of hits) out[h.a] += h.diff;
  // 辅助面盖住正在操作的物体和对齐到的物体，一眼看出是和谁对齐；按吸附点对齐的画那两个点
  for (const h of hits) {
    const pts: [P3, P3] | undefined = h.mine && h.other ? [[h.mine[0] + out[0], h.mine[1] + out[1], h.mine[2] + out[2]], h.other] : undefined;
    guides.push({ axis: h.a, value: h.value, m: shiftB(b, out), o: h.ob, ...(pts ? { pts } : {}) });
  }
  return out;
}

/** 选中整体（顶面 b.z1 + dz）靠近的平面：和选中东西在平面上有重叠的路面的顶面、凹槽的槽底。返回吸附后的 dz */
function planeSnap(b: Bounds, dz: number, near: THREE.Vector3): number | null {
  // 选中的全是单轨：贴顶面的是单轨的平顶（比路径高度低），不是路径高度（那是双轨的顶）
  const es = [...sel].map((id) => doc.elems[id]).filter(Boolean);
  const off = es.length && es.every((e) => e.kind === 'rail' && !e.road && e.pieces.every((p) => p.kind === 'mono')) ? railTopOffset('mono') : 0;
  const top = b.z1 + off;
  const z = top + dz, thr = worldPerPx(near) * SIZE5_PX;
  let best: { v: number; d: number; ob: Bounds } | null = null;
  for (const e of Object.values(doc.elems)) {
    if (sel.has(e.id) || e.kind !== 'box' || e.slope || e.q) continue;
    const f = elemBounds(e);
    if (Math.min(f.x1, b.x1) - Math.max(f.x0, b.x0) <= 0 || Math.min(f.y1, b.y1) - Math.max(f.y0, b.y0) <= 0) continue;
    for (const v of e.style === 'normal' ? [e.z] : [e.z, e.z - SINK_DEPTH]) {
      const dd = Math.abs(v - z);
      if (dd < thr && (!best || dd < best.d)) best = { v, d: dd, ob: elemBounds(e) };
    }
  }
  if (!best) { guides = []; return null; }
  guides = [{ axis: 2, value: best.v, m: shiftB(b, [0, 0, best.v - top]), o: best.ob }];
  return best.v - top;
}

// ---------------- 拖动 ----------------

type Drag =
  /** G：移动模式（跟着鼠标走，X / Y / Z 限制轴向，Shift+轴 排除这根轴；左键 / 回车确定，右键 / Esc 取消）；dup：复制出来的，取消就删掉 */
  | { t: 'grab'; orig: Map<number, string>; b: Bounds; start: THREE.Vector3; axis: 0 | 1 | 2 | null; excl: 0 | 1 | 2 | null; grab: P3 | null; num: string; dup?: boolean; /** 按住移动手柄的箭头拖：松手就确定 */ gz?: boolean; /** 手机：手指上一次在移动平面上的落点（世界坐标） */ touchHit?: THREE.Vector3 }
  /** R：旋转模式（绕选中整体的中心，默认绕 Z，X / Y / Z 换轴，Ctrl 按 15° 吸附） */
  | { t: 'rotate'; orig: Map<number, string>; pivot: THREE.Vector3; axis: 0 | 1 | 2; prev: number; acc: number; num: string; /** 按住圆环或东西拖：松手就确定 */ gz?: boolean }
  | { t: 'size'; id: number; orig: Map<number, string>; plane: THREE.Plane; start: THREE.Vector3; side: Dir }
  | { t: 'thick'; id: number; orig: Map<number, string>; plane: THREE.Plane; start: THREE.Vector3; steep?: { y: number; k: number } }
  /** Ctrl 拉伸木制件：沿模型本地 axis 轴，拖的是正方向（pos）还是负方向那一头 */
  | { t: 'stretch'; id: number; orig: Map<number, string>; plane: THREE.Plane; start: THREE.Vector3; axis: 0 | 1; pos: boolean }
  | { t: 'railLen'; id: number; orig: Map<number, string>; plane: THREE.Plane; start: THREE.Vector3; end: 0 | 1 }
  | { t: 'railTilt'; id: number; orig: Map<number, string>; plane: THREE.Plane; start: THREE.Vector3; end: 0 | 1 }
  | { t: 'guardLen'; id: number; orig: Map<number, string>; plane: THREE.Plane; fixed: GPos; cur: GPos; snaps: GuardSnapPt[]; /** 按下时的路沿图（拖动中路面不变，不用每帧重建） */ gr: Graph }
  | { t: 'tilt'; id: number; orig: Map<number, string>; plane: THREE.Plane; start: THREE.Vector3; axis: 0 | 1; hi: boolean }
  | { t: 'vsnap'; orig: Map<number, string>; grab: P3; plane: THREE.Plane }
  | { t: 'marquee'; sx: number; sy: number; add: boolean }
  | { t: 'place'; ids: number[] | null; orig?: Map<number, string>; /** 蓝图：没转过的原样（按 R 时从它转）；bpRot：orig 现在是转了几个 90° 的 */ bpBase?: Map<number, string>; bpRot?: number; type: string; moved: boolean; rotOff: number; /** 手指长按或横拖开始的：松手没拖进场景就什么都不放 */ touch?: boolean }
  /** 左键按下：没拖动就是点选（Shift 加选 / 减选），拖动了就变成框选 */
  | { t: 'click'; id: number | null; sx: number; sy: number; add: boolean }
  /** 样条线：拖控制点、方向手柄或高度抓点 */
  | { t: 'splinePt'; id: number; orig: Map<number, string>; node: number; part: 'cp' | 'cin' | 'cout' | 'cz'; plane: THREE.Plane; start: THREE.Vector3; y0: number; k: number; join?: boolean };
let drag: Drag | null = null;

const origOf = (ids: Iterable<number> = sel) => new Map([...ids].map((id) => [id, JSON.stringify(doc.elems[id])]));
function restore(orig: Map<number, string>) { for (const [id, s] of orig) doc.elems[id] = JSON.parse(s); }
/** 拖动整体平移：鼠标位置 dRaw，自动对齐给出 dSnap（和 dRaw 一样时表示没吸上） */
// ---- 拆开的盘点：拖火焰 / 重生点时，附近的盘点路面上显示它该在的位置（虚影），靠近就吸进去，朝向也对上 ----
interface CpSlot { pos: P3; rot: Dir; ang?: number; type: string; hot: boolean }
/** 拖动中要画的虚影 */
let cpGhosts: CpSlot[] = [], cpGhostKey = '';
/** 吸进去的范围（水平、竖直） */
const SLOT_R = 6, SLOT_DZ = 8, SLOT_SHOW = 60;
/** 这种火焰 / 重生点在盘点路面上的位置：四火在起点上、两火在小节盘点上、重生点两种都行（高度不同）；已经有同类占着的不算 */
function cpSlots(type: string, exclude: Set<number>): CpSlot[] {
  const out: CpSlot[] = [];
  const all = Object.values(doc.elems);
  for (const p of all) {
    if (p.kind !== 'piece' || !p.bare || p.q || exclude.has(p.id) || (p.type !== 'start' && p.type !== 'check')) continue;
    if ((type === START_FLAMES && p.type !== 'start') || (type === CHECK_FLAMES && p.type !== 'check')) continue;
    const dz = -FLAME_CONE + (type === RESET_POINT ? (p.type === 'start' ? START_RESET_DZ : CHECK_RESET_DZ) : 0);
    const pos = toWorld(p, [p.x, p.y, p.z + dz]) as P3;
    const turn = type === START_FLAMES ? 1 : type === RESET_POINT ? 2 : 0;
    const taken = all.some((o) => o.kind === 'obj' && o.type === type && !exclude.has(o.id) && Math.hypot(...toWorld(o, [o.x, o.y, o.z]).map((v, i) => v - pos[i])) < 0.05);
    if (!taken) out.push({ pos, rot: ((p.rot + turn) % 4) as Dir, ang: p.ang, type, hot: false });
  }
  return out;
}
/**
 * 拖着的东西里有一个火焰 / 重生点：找离它最近的空位，够近就吸过去（顺带把朝向转成和盘点一致），返回吸住了没有。
 * 同时更新要画的虚影（附近的空位，吸住的那个高亮）
 */
function slotMove(orig: Map<number, string>, raw: V3): boolean {
  cpGhosts = [];
  const parts = [...orig.values()].map((js) => JSON.parse(js) as Elem).filter((e): e is Obj => e.kind === 'obj' && CP_OBJ_TYPES.has(e.type) && !e.q);
  if (parts.length !== 1) return false;
  const o = parts[0], from = toWorld(o, [o.x, o.y, o.z]);
  const at: P3 = [from[0] + raw[0], from[1] + raw[1], from[2] + raw[2]];
  const slots = cpSlots(o.type, new Set(orig.keys()));
  let best: CpSlot | null = null, bd = Infinity;
  for (const s of slots) {
    const h = Math.hypot(s.pos[0] - at[0], s.pos[1] - at[1]);
    if (h < SLOT_SHOW) cpGhosts.push(s);
    if (h < SLOT_R && Math.abs(s.pos[2] - at[2]) < SLOT_DZ && h < bd) { best = s; bd = h; }
  }
  if (!best) return false;
  best.hot = true;
  const v: V3 = [best.pos[0] - from[0], best.pos[1] - from[1], best.pos[2] - from[2]];
  const slot = best;
  drive(raw, v, (x) => {
    moveSel(orig, x as V3);
    // 吸住了：朝向也换成盘点的（朝向坐标系的角度变了，坐标跟着换算，世界位置不变）
    const e = doc.elems[o.id];
    if (e?.kind !== 'obj') return;
    const w = toWorld(e, [e.x, e.y, e.z]);
    e.rot = slot.rot;
    if (slot.ang) e.ang = slot.ang; else delete e.ang;
    const l = toLocal(e, w);
    e.x = l[0]; e.y = l[1]; e.z = l[2];
  }, [0, 0, 0], { ids: new Set(orig.keys()) });
  dragInfo = `对齐到${o.type === RESET_POINT ? '盘点的重生点位置' : '盘点的火焰位置'}`;
  return true;
}
/** 虚影：占位符模型的半透明副本，吸住的那个是绿色 */
function cpGhostObj(s: CpSlot): THREE.Object3D {
  const g = new THREE.Group();
  for (const pc of getAsset('element', s.type) ?? []) {
    const m = new THREE.Mesh(pc.geometry.clone(), new THREE.MeshBasicMaterial({ color: s.hot ? 0x4cff8a : 0xffffff, transparent: true, opacity: s.hot ? 0.45 : 0.28, depthWrite: false }));
    g.add(m);
  }
  g.position.set(...s.pos);
  g.rotation.z = ((s.rot * 90 + (s.ang ?? 0)) * Math.PI) / 180;
  g.renderOrder = 5;
  return g;
}

function moveWithSnap(orig: Map<number, string>, dRaw: V3, dSnap: V3) {
  const on = dSnap.some((v, i) => Math.abs(v - dRaw[i]) > 1e-6);
  drive(dRaw, on ? dSnap : null, (v) => moveSel(orig, v as V3), [0, 0, 0], { ids: new Set(orig.keys()) });
  const f = on ? dSnap : dRaw;
  const shown = prefs.coordSys !== 'math' ? [f[0], f[2], f[1]] : f; // 按显示的坐标系排：x、y、z
  dragInfo = `移动 ${fmt(shown[0])}, ${fmt(shown[1])}, ${fmt(shown[2])}${on ? '（对齐）' : ''}`;
}

function moveSel(orig: Map<number, string>, d: V3) {
  restore(orig);
  d = d.map((v) => Math.round(v * 1000) / 1000) as V3; // 只保留到 0.001，免得坐标一长串小数
  for (const id of orig.keys()) translateElem(doc.elems[id], d);
}

/** 拖动中的刷新：交给动画循环，在下一帧画之前重算（重算里会顺带更新叠加层和状态栏） */
function liveUpdate() {
  rebuildWanted = true;
}

const el = renderer.domElement;
el.addEventListener('contextmenu', (e) => e.preventDefault());
// ---------------- 漫游：鼠标转视角，WASD 前后左右，空格上升、Shift 下降 ----------------
// 两种进法：单击右键进入、再点一下（或 Esc）退出；或者按住右键拖着看、松开退出。
// 单击那种不用按着右键移动鼠标，浏览器自带的鼠标手势（Edge 等，网页拦不住）就不会被触发
/**
 * 漫游：vel 是当前速度（带缓动地追目标速度），look 是还没转完的鼠标视角（每帧转掉一部分，带一点缓动）。
 * latched：单击进来的，松开右键也不退出；downAt / moved：按下的时刻和按着时鼠标走了多远，用来分辨单击和按住
 */
let fly: { keys: Set<string>; speed: number; dist: number; vel: THREE.Vector3; look: [number, number]; latched: boolean; downAt: number; moved: number } | null = null;
// 旧版默认 80（没调过的就是 80）：现在的默认是 100（显示 1.0x）
let flySpeed = prefs.flySpeed === 80 ? 100 : prefs.flySpeed;
/** 右键按下到松开不超过这么久、鼠标也几乎没动，算单击 */
const FLY_TAP_MS = 250, FLY_TAP_PX = 8;
// 单击进来的漫游里：再点一下左键或右键退出（鼠标锁定失败时指针可能在别处，所以挂在 window 上）
window.addEventListener('pointerdown', (e) => {
  if (!fly?.latched || e.button === 1) return;
  e.preventDefault(); e.stopImmediatePropagation();
  // 右键：等松开再退出（见 pointerup）。按下就解除鼠标锁定的话，右键还按着、指针又能动了，浏览器自带的鼠标手势会被触发
  if (e.button === 2) return;
  endFly();
}, true);
el.addEventListener('pointerdown', (e) => {
  if (e.button !== 2 || drag || fly) return;
  // 切分模式里右键：退出切分（不进漫游）
  if (splitMode) { e.preventDefault(); e.stopImmediatePropagation(); clearModes(); return; }
  e.preventDefault();
  fly = { keys: new Set(), speed: flySpeed, dist: camera.position.distanceTo(controls.target), vel: new THREE.Vector3(), look: [0, 0], latched: false, downAt: performance.now(), moved: 0 };
  controls.enabled = false;
  zoomGoal = null; camAnim = null;
  el.setPointerCapture(e.pointerId);
  el.requestPointerLock?.();
  showEl(flyHud, true);
  syncFlyHud();
  updateStatus();
}, true);
// 漫游时叠在画面上的 HUD：准星、四角取景框、按键（按下的亮起）、速度
const flyHud = document.createElement('div');
flyHud.id = 'fly-hud';
flyHud.className = 'fade';
flyHud.hidden = true;
flyHud.innerHTML = `
  <div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>
  <div class="cross"></div>
  <div class="panel">
    <div class="title">漫游</div>
    <div class="keys">
      <span></span><kbd data-a="fly.forward"></kbd><span></span><kbd data-a="fly.up" data-alias>E</kbd>
      <kbd data-a="fly.left"></kbd><kbd data-a="fly.back"></kbd><kbd data-a="fly.right"></kbd><kbd data-a="fly.down" data-alias>Q</kbd>
    </div>
    <div class="ud"><kbd data-a="fly.up" data-suffix=" 上升"></kbd><kbd data-a="fly.down" data-suffix=" 下降"></kbd></div>
    <div class="speed"><span>速度</span><div class="bar"><i></i></div><b></b></div>
    <div class="tip"></div>
  </div>`;
host.appendChild(flyHud);
/** 漫游速度显示成倍率：100 是 1.0x */
const flyRate = (v: number) => `${(v / 100).toFixed(v < 100 ? 2 : 1)}x`;
function syncFlyHud() {
  if (!fly) return;
  flyHud.querySelectorAll<HTMLElement>('kbd[data-a]').forEach((k) => {
    const a = k.dataset.a!;
    if ('alias' in k.dataset) { const k2 = bindsOf(a)[1]; k.textContent = k2 ? tokens(k2).join('+') : ''; k.style.visibility = k2 ? '' : 'hidden'; }
    else k.textContent = `${keyOf(a) === 'space' ? '空格' : keyText(a)}${k.dataset.suffix ?? ''}`;
    k.classList.toggle('on', fly!.keys.has(a));
  });
  // 速度条按对数刻度（2～400）
  const f = Math.log(fly.speed / 2) / Math.log(200);
  flyHud.querySelector<HTMLElement>('.bar i')!.style.width = `${(f * 100).toFixed(1)}%`;
  flyHud.querySelector('.speed b')!.textContent = flyRate(fly.speed);
  flyHud.querySelector('.tip')!.textContent = `滚轮调速度 · ${fly.latched ? '单击或 Esc 退出' : '松开右键退出'}`;
}
function endFly() {
  if (!fly) return;
  showEl(flyHud, false);
  // 视图中心放回相机前方原来的距离处，之后环视、缩放照常
  const dir = camera.getWorldDirection(new THREE.Vector3());
  controls.target.copy(camera.position).addScaledVector(dir, fly.dist);
  flySpeed = fly.speed;
  prefs.flySpeed = Math.round(flySpeed); savePrefs();
  fly = null;
  controls.enabled = true;
  controls.update();
  if (document.pointerLockElement) document.exitPointerLock();
  updateStatus();
}
window.addEventListener('pointerup', (e) => {
  if (e.button !== 2) return;
  gestureGuardUntil = performance.now() + 400;
  if (!fly) return;
  if (fly.latched) { endFly(); return; } // 单击进来的漫游里再点右键：松开时退出
  // 单击（很快松开、鼠标几乎没动、也没按移动键）：留在漫游里；按住拖过的：松开就退出
  if (performance.now() - fly.downAt < FLY_TAP_MS && fly.moved < FLY_TAP_PX && !fly.keys.size) {
    fly.latched = true;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    syncFlyHud();
    updateStatus();
  } else endFly();
}, true);
window.addEventListener('blur', endFly);
// 鼠标锁定被浏览器解除（按了 Esc、切走窗口）：跟着退出漫游
document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement) endFly(); });
// 挡住浏览器扩展的右键手势：漫游期间（以及松开右键后紧跟着的那次右键菜单）不让页面里的鼠标事件和右键菜单事件往下传。
// 指针锁定后鼠标坐标不再变化，手势扩展也就认不出轨迹；这里再把它们可能监听的事件截在最外层。
// 浏览器自带的手势（不经过页面事件）网页拦不住
let gestureGuardUntil = 0;
const gestureGuard = (e: Event) => {
  if (!fly && performance.now() > gestureGuardUntil) return;
  e.preventDefault();
  e.stopImmediatePropagation();
};
for (const t of ['mousedown', 'mousemove', 'mouseup', 'contextmenu', 'auxclick']) window.addEventListener(t, gestureGuard, true);
window.addEventListener('pointermove', (e) => {
  if (!fly) return;
  // 鼠标转视角：先记下要转多少，每帧转掉一部分（tickFly）
  const k = 0.0025;
  fly.look[0] += -e.movementX * k;
  fly.look[1] += -e.movementY * k;
  fly.moved += Math.abs(e.movementX) + Math.abs(e.movementY);
}, true);
// 漫游时键盘只管移动（不触发别的快捷键）；Esc 退出
window.addEventListener('keydown', (e) => {
  if (!fly) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); endFly(); return; }
  const a = flyActionFor(keyName(e));
  if (a) { fly.keys.add(a); syncFlyHud(); }
  e.preventDefault(); e.stopImmediatePropagation();
}, true);
window.addEventListener('keyup', (e) => { if (fly) { const a = flyActionFor(keyName(e)); if (a) fly.keys.delete(a); syncFlyHud(); e.stopImmediatePropagation(); } }, true);
renderer.domElement.addEventListener('wheel', (e) => {
  if (!fly) return;
  // 漫游时滚轮调速度
  e.preventDefault(); e.stopImmediatePropagation();
  fly.speed = THREE.MathUtils.clamp(fly.speed * Math.exp(-e.deltaY * 0.0015), 2, 400);
  syncFlyHud();
  updateStatus();
}, { passive: false, capture: true });
function tickFly(dt: number) {
  if (!fly) return;
  // 视角：转掉剩下的一部分（约 50 ms 追上）；水平绕世界 Z 轴，竖直绕相机右方向（不翻过头顶）
  const kl = 1 - Math.exp(-dt / 0.05);
  const yaw = fly.look[0] * kl, pitch = fly.look[1] * kl;
  fly.look[0] -= yaw; fly.look[1] -= pitch;
  if (yaw || pitch) {
    const dir = camera.getWorldDirection(new THREE.Vector3());
    dir.applyAxisAngle(new THREE.Vector3(0, 0, 1), yaw);
    const right = new THREE.Vector3().crossVectors(dir, camera.up).normalize();
    const d2 = dir.clone().applyAxisAngle(right, pitch);
    if (Math.abs(d2.z) < 0.995) dir.copy(d2);
    camera.lookAt(camera.position.clone().add(dir));
  }
  const f = camera.getWorldDirection(new THREE.Vector3());
  const r = new THREE.Vector3().crossVectors(f, camera.up).normalize();
  const m = new THREE.Vector3();
  const k = fly.keys;
  if (k.has('fly.forward')) m.add(f);
  if (k.has('fly.back')) m.sub(f);
  if (k.has('fly.right')) m.add(r);
  if (k.has('fly.left')) m.sub(r);
  if (k.has('fly.up')) m.z += 1;
  if (k.has('fly.down')) m.z -= 1;
  // 移动：速度带缓动地追目标速度（约 100 ms 起步 / 停下）
  const goal = m.lengthSq() ? m.normalize().multiplyScalar(fly.speed) : m;
  fly.vel.lerp(goal, 1 - Math.exp(-dt / 0.1));
  if (fly.vel.lengthSq() < 1e-6) return;
  camera.position.addScaledVector(fly.vel, dt);
}

el.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  if (e.pointerType === 'touch' && touchPos.size > 1) return; // 双指手势：别的操作都不响应
  if (drag?.t === 'grab' || drag?.t === 'rotate') { // 移动 / 旋转模式里：左键确定（手机：轻点确定，拖动摆放）
    tapOr(e, finishDrag);
    if (e.pointerType === 'touch' && drag.t === 'grab' && !drag.gz) beginTouchGrab(e, drag);
    return;
  }
  if (splitMode) { tapOr(e, () => doSplit(e)); return; }
  if (guardMode) { guardDown(e); return; }
  // 模式的手柄：移动的箭头、旋转的圆环、拉伸 / 坡面的抓点（按着 Ctrl / Alt / V 时是别的拖法）
  if (!stretchMod(e) && !slopeMod(e) && !vHeld) {
    const gax = gizmoAt(e);
    if (gax !== null) { startGizmoDrag(e, gax); return; }
    const rax = rotGizmoAt(e);
    if (rax !== null) { startRingDrag(e, rax); return; }
  }
  // 拉伸 / 坡面的抓点：临时模式是按着 Ctrl / Alt 进来的，所以修饰键不挡它
  const hd0 = handleAt(e);
  if (hd0?.node !== undefined) { startSplineDrag(e, hd0); return; } // 按住 V 拖控制点是吸附
  if (!vHeld) {
    const hd = hd0;
    if (hd) {
      el.setPointerCapture(e.pointerId); pauseControls();
      // 抓点就是一个现成的落点：拉伸、厚度 = Ctrl 拖（厚度的抓点在底边，落在下半截），坡面 = Alt 拖，从这个点开始
      if (modDrag(e, { id: hd.id, p: new THREE.Vector3(...hd.p) }, hd.kind !== 'tilt', hd.kind === 'tilt')) { drawOverlay(); syncProps(); updateStatus(); }
      return;
    }
  }
  // 点机关挡块上的开关：这块挡块生成 / 不生成
  const stog = !stretchMod(e) && !slopeMod(e) && !e.shiftKey && !vHeld ? stopToggleAt(e) : null;
  if (stog) {
    tapOr(e, () => {
      snapshot();
      toggleStopper(doc.elems[stog.id] as Obj, stog.part);
      rebuild();
    });
    return;
  }
  // 点路面边上的开口开关：切换这一侧开口 / 封口
  const tog = !stretchMod(e) && !slopeMod(e) && !e.shiftKey && !vHeld ? openToggleAt(e) : null;
  if (tog) {
    tapOr(e, () => {
      snapshot();
      const b = doc.elems[tog.id] as Box;
      // 点一下依次切换：自动 → 开口 → 封口 → 自动
      const next: SideMode = ({ auto: 'open', open: 'closed', closed: 'auto' } as const)[sideMode(b, tog.side)];
      setSideMode(b, tog.side, next);
      flash(SIDE_MSG[next]);
      rebuild();
    });
    return;
  }
  if (vHeld && sel.size) {
    const at = new THREE.Vector2(e.clientX, e.clientY);
    // 范围：包围盒的 8 个角，加上画出来的吸附点（机关的吸附点在对准方块上，可能在模型的包围盒外面）
    const inside = [...sel].some((id) => {
      const b = elemBounds(doc.elems[id]), f = feats(doc.elems[id]);
      const ss = [...[b.x0, b.x1].flatMap((x) => [b.y0, b.y1].flatMap((y) => [b.z0, b.z1].map((z) => toScreen([x, y, z])))), ...[...f.verts, ...f.mids].map((v) => toScreen(v))];
      const m = 14;
      return at.x >= Math.min(...ss.map((q) => q.x)) - m && at.x <= Math.max(...ss.map((q) => q.x)) + m && at.y >= Math.min(...ss.map((q) => q.y)) - m && at.y <= Math.max(...ss.map((q) => q.y)) + m;
    });
    el.setPointerCapture(e.pointerId);
    if (!inside) { drag = { t: 'marquee', sx: e.clientX, sy: e.clientY, add: addPick(e) }; return; }
    snapshot();
    const grab = nearestSelPoint(at);
    if (!grab) { undo.pop(); return; }
    drag = { t: 'vsnap', orig: origOf(), grab, plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -grab[2]) };
    snapGrab = grab;
    drawOverlay(); syncProps(); updateStatus();
    return;
  }
  let h = pick(e);
  const m = mode();
  // 移动 / 旋转模式：按在东西上直接拖（没选中的先选上），松手确定
  if (h && (m === 'move' || m === 'rotate') && !stretchMod(e) && !slopeMod(e) && !vHeld) {
    const group = expandGroups(doc, [h.id]);
    if (!sel.has(h.id)) sel = e.shiftKey ? new Set([...sel, ...group]) : group;
    el.setPointerCapture(e.pointerId); pauseControls();
    if (m === 'move') startGrab(e); else startRotate(e);
    const d = drag as Drag | null;
    if (d?.t === 'grab' || d?.t === 'rotate') d.gz = true;
    return;
  }
  // 拉伸模式 = 一直按着 Ctrl，坡面模式 = 一直按着 Alt
  const ctrlV = stretchMod(e) || m === 'stretch', altV = slopeMod(e) || m === 'slope';
  // 模式里按在没选中的东西上：先选中它（不是拉它）
  if (h && (ctrlV || altV) && !(stretchMod(e) || slopeMod(e)) && !sel.has(h.id)) { drag = { t: 'click', id: h.id, sx: e.clientX, sy: e.clientY, add: addPick(e) }; return; }
  // 按住 Ctrl / Alt 时只操作已经选中的东西：鼠标下面就算是别的路面也不会选到它
  if ((stretchMod(e) || slopeMod(e)) && sel.size) h = modHit(e);
  el.setPointerCapture(e.pointerId);
  // 不带修饰键（或者鼠标下什么都没有）：只负责点选 / 框选；移动用 G，旋转用 R
  if (!h || !(ctrlV || altV || vHeld)) { drag = { t: 'click', id: h?.id ?? null, sx: e.clientX, sy: e.clientY, add: addPick(e) }; return; }
  if (!modDrag(e, h, ctrlV, altV)) { drag = { t: 'click', id: h.id, sx: e.clientX, sy: e.clientY, add: addPick(e) }; return; }
  pauseControls(); // 拉伸、拉坡是单指拖的，这时候不环视
  drawOverlay(); syncProps(); updateStatus();
});

/**
 * 按修饰键拖（拉伸 / 坡面模式和它们的抓点也走这里）：ctrl 拉伸尺寸（按在侧面下半截是改厚度）、alt 拉坡、按住 V 是顶点吸附。
 * h 是落点：拉哪条边、哪一头，按离落点最近的算。开始了一种拖动返回 true；这里没有对应的拖法返回 false（当作点选）
 */
function modDrag(e: PointerEvent, h: { id: number; p: THREE.Vector3 }, ctrl: boolean, alt: boolean): boolean {
  if (ctrl) alt = false; // 两个都按（比如坡面模式里按 Ctrl）按 Ctrl 算
  const group = expandGroups(doc, [h.id]);
  const hb = doc.elems[h.id];
  const camN = () => camera.getWorldDirection(new THREE.Vector3()).setZ(0).normalize();
  if ((alt || ctrl) && hb.kind === 'rail' && hb.q) { flash('倾斜的钢轨请在属性面板里改长度和高差', true); return true; }
  if (alt && !ctrl && hb.kind === 'rail' && !hb.curve && hb.pieces.length === 1 && hb.pieces[0].angle === 0) {
    snapshot();
    sel = new Set([h.id]);
    drag = { t: 'railTilt', id: h.id, orig: origOf([h.id]), plane: new THREE.Plane().setFromNormalAndCoplanarPoint(camN(), h.p), start: h.p, end: railEndAt(hb, h.p) };
    drawOverlay(); syncProps(); updateStatus();
    return true;
  }
  if (alt && !ctrl && hb.kind === 'box') {
    // Alt：拖路面的一头上下，拉成坡（只动靠近鼠标的那一端）
    if (hb.q) { flash('倾斜的路面不能拉坡（属性面板里可以摆正）', true); return true; }
    snapshot();
    sel = new Set([h.id]);
    const { axis, hi } = tiltTarget(hb, h.p);
    drag = { t: 'tilt', id: h.id, orig: origOf([h.id]), plane: new THREE.Plane().setFromNormalAndCoplanarPoint(camN(), h.p), start: h.p, axis, hi };
    drawOverlay(); syncProps(); updateStatus();
    return true;
  }
  const elem = doc.elems[h.id];
  if (ctrl && !vHeld && (elem.kind === 'box' || elem.kind === 'zone') && !elem.q && onLowerHalf(elem, h.p)) {
    // Ctrl 按在侧面下半截：上下拖改厚度（顶面不动，底面跟着走）。相机接近俯视时竖直平面算不准，改按屏幕上下拖的距离算
    snapshot();
    sel = new Set([h.id]);
    const steep = Math.abs(camera.getWorldDirection(new THREE.Vector3()).z) > 0.85;
    drag = { t: 'thick', id: h.id, orig: origOf([h.id]), plane: new THREE.Plane().setFromNormalAndCoplanarPoint(camN(), h.p), start: h.p, steep: steep ? { y: e.clientY, k: worldPerPx(h.p) } : undefined };
  } else if (vHeld) {
    // 按住 V：抓住离鼠标最近的顶点或边中点
    if (!sel.has(h.id)) sel = group;
    snapshot();
    const f = feats(elem);
    let grab = f.verts[0], bd = Infinity;
    for (const v of [...f.verts, ...f.mids]) { const d = toScreen(v).distanceTo(new THREE.Vector2(e.clientX, e.clientY)); if (d < bd) { bd = d; grab = v; } }
    drag = { t: 'vsnap', orig: origOf(), grab, plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -grab[2]) };
    snapGrab = grab;
  } else if (ctrl && !alt && elem.kind === 'guard') {
    snapshot();
    sel = new Set([h.id]);
    const a = elem.pts[0], b = elem.pts[elem.pts.length - 1];
    const end: 0 | 1 = Math.hypot(h.p.x - a[0], h.p.y - a[1]) <= Math.hypot(h.p.x - b[0], h.p.y - b[1]) ? 0 : 1;
    if (!startGuardLen(h.id, end)) { undo.pop(); return true; }
  } else if (ctrl && !alt && elem.kind === 'rail' && !elem.curve && elem.pieces.length === 1 && elem.pieces[0].angle === 0) {
    snapshot();
    sel = new Set([h.id]);
    drag = { t: 'railLen', id: h.id, orig: origOf([h.id]), plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -h.p.z), start: h.p, end: railEndAt(elem, h.p) };
  } else if (ctrl && !alt && elem.kind === 'asset' && assetInfo(elem.name)?.stretch) {
    // Ctrl：拉伸木制件（木板、木制斜坡、凹凸木轨道是缩放；木桥、波浪板这类花纹重复的是接长 / 截断），拖的是离鼠标最近的那一头
    if (elem.q) { flash('倾斜的东西不能拉伸', true); return true; }
    snapshot();
    sel = new Set([h.id]);
    const inf = assetInfo(elem.name)!, sc = elem.scale ?? [1, 1];
    const lp = toLocal(elem, [h.p.x, h.p.y, h.p.z]);
    const a = (elem.rot * Math.PI) / 2, dx = lp[0] - elem.x, dy = lp[1] - elem.y;
    const u = dx * Math.cos(a) + dy * Math.sin(a), v = -dx * Math.sin(a) + dy * Math.cos(a);
    const ds = [inf.max[0] * sc[0] - u, inf.max[1] * sc[1] - v, u - inf.min[0] * sc[0], v - inf.min[1] * sc[1]].map(Math.abs);
    const k = ds.indexOf(Math.min(...ds));
    drag = { t: 'stretch', id: h.id, orig: origOf([h.id]), plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -h.p.z), start: h.p, axis: (k % 2) as 0 | 1, pos: k < 2 };
  } else if (ctrl && !alt && (elem.kind === 'box' || elem.kind === 'zone')) {
    if (elem.q) { flash('倾斜的东西请在属性面板里改尺寸', true); return true; }
    snapshot();
    sel = new Set([h.id]);
    const side = nearSide(elem, h.p) as Dir;
    drag = { t: 'size', id: h.id, orig: origOf([h.id]), plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -h.p.z), start: h.p, side };
  } else return false;
  return true;
}

/** 按着 Ctrl / Alt 时操作的落点：只看选中的东西；鼠标下面没有的话算在选中范围的顶面高度上 */
function modHit(e: { clientX: number; clientY: number }): { id: number; p: THREE.Vector3 } {
  const others = new Set(Object.keys(doc.elems).map(Number).filter((id) => !sel.has(id)));
  const hs = pick(e, others);
  if (hs) return hs;
  const b = boundsOf(doc, sel);
  const p = planeHit(e, new THREE.Plane(new THREE.Vector3(0, 0, 1), -b.z1)) ?? new THREE.Vector3((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, b.z1);
  return { id: [...sel][0], p };
}
/** 离这个点最近的一条边（0：+x 1：+y 2：-x 3：-y） */
function nearSide(e: Box | ZoneElem, p: THREE.Vector3): 0 | 1 | 2 | 3 {
  const f = footprint(e), lp = toLocal(e, [p.x, p.y, p.z]);
  const ds = [f.x1 - lp[0], f.y1 - lp[1], lp[0] - f.x0, lp[1] - f.y0].map(Math.abs);
  return ds.indexOf(Math.min(...ds)) as 0 | 1 | 2 | 3;
}
/** 拉坡拉的是哪一头：已经是坡的只有两头，平的拉离鼠标最近的那条边 */
function tiltTarget(b: Box, p: THREE.Vector3): { axis: 0 | 1; hi: boolean } {
  if (b.slope) {
    const f = footprint(b), lp = toLocal(b, [p.x, p.y, p.z]), axis = b.slope.axis;
    return { axis, hi: axis === 0 ? lp[0] > (f.x0 + f.x1) / 2 : lp[1] > (f.y0 + f.y1) / 2 };
  }
  const side = nearSide(b, p);
  return { axis: (side % 2) as 0 | 1, hi: side < 2 };
}
/** 这个点在路面 / 死亡区侧面的下半截（顶面和上半截还是改尺寸）。厚度抓点可能挪到边外面，顶面高度按边上算 */
function onLowerHalf(e: Box | ZoneElem, p: THREE.Vector3): boolean {
  const lp = toLocal(e, [p.x, p.y, p.z]), f = footprint(e);
  const x = Math.min(f.x1, Math.max(f.x0, lp[0])), y = Math.min(f.y1, Math.max(f.y0, lp[1]));
  return lp[2] < (e.kind === 'box' ? boxTopAt(e, x, y) : e.z) - e.depth / 2;
}

/** 选中物体上离鼠标最近的顶点 / 边中点（V 吸附的抓手） */
function nearestSelPoint(at: THREE.Vector2): P3 | null {
  let grab: P3 | null = null, bd = Infinity;
  for (const id of sel) { const f = feats(doc.elems[id]); for (const v of [...f.verts, ...f.mids]) { const d = toScreen(v).distanceTo(at); if (d < bd) { bd = d; grab = v; } } }
  return grab;
}

// ---------------- G 移动 / R 旋转（Blender 式） ----------------

/** 内部的轴（0、1 水平，2 竖直）显示成什么名字；游戏坐标系里竖直的是 Y */
const axisNames = (game: boolean) => (game ? ['X', 'Z', 'Y'] : ['X', 'Y', 'Z']);
let AXIS_NAME = axisNames(prefs.coordSys !== 'math');
/**
 * 拖动、对齐时代表这一组东西的元素：选中里有盘点路面时，去掉和它一起的火焰、重生点——
 * 重生点比路面高 2.4，算进包围盒的话顶面对齐、吸附都会按重生点的高度来，路面就接不上路
 */
function alignIds(ids: Iterable<number>): number[] {
  const list = [...ids].filter((id) => doc.elems[id]);
  const hasFloor = list.some((id) => isCheckpoint(doc.elems[id]));
  const out = hasFloor ? list.filter((id) => { const e = doc.elems[id]; return !(e.kind === 'obj' && CP_OBJ_TYPES.has(e.type)); }) : list;
  // 连着护栏一起选的：护栏的包围盒有余量，不拿它对齐（只选了护栏时照旧）
  const noGuard = out.filter((id) => doc.elems[id].kind !== 'guard');
  return noGuard.length ? noGuard : out.length ? out : list;
}
/** G：进入移动模式。dup：刚复制出来的（取消就删掉；复制时已经记过撤销） */
function startGrab(mouse: { clientX: number; clientY: number }, dup = false) {
  if (!sel.size || drag) return;
  if (!dup) snapshot();
  const b = boundsOf(doc, alignIds(sel));
  const start = planeHit(mouse, new THREE.Plane(new THREE.Vector3(0, 0, 1), -b.z1)) ?? new THREE.Vector3((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, b.z1);
  drag = { t: 'grab', orig: origOf(), b, start, axis: null, excl: null, grab: nearestSelPoint(new THREE.Vector2(mouse.clientX, mouse.clientY)), num: '', dup };
  hoverId = null;
  grabMove(mouse);
  drawOverlay(); syncProps(); updateStatus();
}
function grabMove(e: { clientX: number; clientY: number }) {
  const d = drag;
  if (d?.t !== 'grab') return;
  guides = []; snapTarget = null; axisLine = null; cpGhosts = [];
  const ax = d.axis, ex = d.excl;
  const n = parseFloat(d.num);
  // 打字输入：限制了轴向时就是沿这根轴的距离
  if (d.num && Number.isFinite(n) && ax !== null) {
    const v: V3 = [0, 0, 0]; v[ax] = n;
    moveWithSnap(d.orig, v, v);
    axisLine = { p: d.start.clone().add(new THREE.Vector3(...v)), axis: ax };
    dragInfo = `移动 ${AXIS_NAME[ax]} ${d.num}`;
    liveUpdate();
    return;
  }
  // 按住 V：选中物体上的抓手吸到别的物体的顶点 / 边中点 / 边上
  if (vHeld && d.grab) {
    const tg = findTarget(e.clientX, e.clientY, sel);
    if (tg) {
      const g = d.grab;
      const v: V3 = [tg.p[0] - g[0], tg.p[1] - g[1], tg.p[2] - g[2]];
      drive(v, v, (x) => moveSel(d.orig, x as V3), [0, 0, 0], { ids: new Set(d.orig.keys()) });
      snapTarget = tg;
      dragInfo = `吸附到${tg.kind === 'v' ? '顶点' : tg.kind === 'm' ? '边中点' : '边上'}`;
      liveUpdate();
      return;
    }
  }
  let raw: V3 = [0, 0, 0];
  let axes: (0 | 1 | 2)[] = [0, 1];
  let near = d.start;
  if (ax === 0 || ax === 1) {
    const dir = new THREE.Vector3(ax === 0 ? 1 : 0, ax === 1 ? 1 : 0, 0);
    setRay(e);
    const q = rayToSegment(ray.ray.origin, ray.ray.direction, d.start.clone().addScaledVector(dir, -1e4).toArray() as P3, d.start.clone().addScaledVector(dir, 1e4).toArray() as P3);
    raw[ax] = q.getComponent(ax) - d.start.getComponent(ax);
    axes = [ax];
  } else if (ax === 2 || (ex !== null && ex !== 2)) {
    // 竖直方向：在一个竖直的平面上拖（Z：朝着相机；Shift+X / Shift+Y：垂直于被排除的那根轴）
    const nrm = ax === 2 ? camera.getWorldDirection(new THREE.Vector3()).setZ(0).normalize() : new THREE.Vector3(ex === 0 ? 1 : 0, ex === 1 ? 1 : 0, 0);
    const p = planeHit(e, new THREE.Plane().setFromNormalAndCoplanarPoint(nrm, d.start));
    if (!p) return;
    const v = p.clone().sub(d.start);
    raw = [ax === 2 || ex === 0 ? 0 : v.x, ax === 2 || ex === 1 ? 0 : v.y, v.z];
    axes = ax === 2 ? [2] : ex === 0 ? [1, 2] : [0, 2];
    near = p;
  } else {
    const p = planeHit(e, new THREE.Plane(new THREE.Vector3(0, 0, 1), -d.start.z));
    if (!p) return;
    raw = [p.x - d.start.x, p.y - d.start.y, 0];
    near = p;
  }
  raw = gridDelta(d.b, raw, axes);
  const slotted = ax === null && ex === null && slotMove(d.orig, raw);
  // 虚影变了（出现、消失、吸住的换了）要重画叠加层
  const gk = cpGhosts.map((s) => `${s.pos.join()}:${+s.hot}`).join('|');
  if (gk !== cpGhostKey) { cpGhostKey = gk; drawOverlay(); }
  if (slotted) { liveUpdate(); return; }
  // 竖直移动：吸附到底下 / 旁边路面的顶面、凹槽槽底；其余按自动对齐
  const pz = ax === 2 ? planeSnap(d.b, raw[2], near) : null;
  moveWithSnap(d.orig, raw, pz !== null ? [0, 0, pz] : alignDelta(d.b, raw, axes, near, d.orig));
  if (ax !== null) axisLine = { p: d.start.clone().add(new THREE.Vector3(...raw)), axis: ax };
  liveUpdate();
}

/** R：进入旋转模式（转轴过选中整体包围盒的中心） */
function startRotate(mouse: { clientX: number; clientY: number }) {
  if (!sel.size || drag) return;
  snapshot();
  const b = boundsOf(doc, sel);
  const pivot = new THREE.Vector3((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2);
  drag = { t: 'rotate', orig: origOf(), pivot, axis: 2, prev: screenAngle(pivot, mouse), acc: 0, num: '' };
  hoverId = null;
  rotateMove(mouse);
  drawOverlay(); syncProps(); updateStatus();
}
function screenAngle(p: THREE.Vector3, m: { clientX: number; clientY: number }) {
  const s = toScreen(p);
  return Math.atan2(-(m.clientY - s.y), m.clientX - s.x);
}
let rotCtrl = false;
function rotateMove(e: { clientX: number; clientY: number }) {
  const d = drag;
  if (d?.t !== 'rotate') return;
  const a = screenAngle(d.pivot, e);
  let da = a - d.prev;
  if (da > Math.PI) da -= 2 * Math.PI; else if (da < -Math.PI) da += 2 * Math.PI;
  d.acc += da; d.prev = a;
  // 屏幕上逆时针 = 绕朝着相机的那个方向的轴正转
  const axisV = new THREE.Vector3(d.axis === 0 ? 1 : 0, d.axis === 1 ? 1 : 0, d.axis === 2 ? 1 : 0);
  const toward = axisV.dot(camera.getWorldDirection(new THREE.Vector3())) < 0 ? 1 : -1;
  const raw = ((d.acc * 180) / Math.PI) * toward;
  const n = parseFloat(d.num);
  // 开着对齐时每次吸附 15°；按住 Ctrl 临时反过来（对齐开着时自由转，关着时按 15°）
  const step15 = alignOn !== rotCtrl;
  let snap: number | null = null;
  if (d.num && Number.isFinite(n)) snap = n;
  else if (step15) snap = Math.round(raw / 15) * 15;
  else if (Math.abs(raw - Math.round(raw / 90) * 90) < 3) snap = Math.round(raw / 90) * 90; // 自由转时靠近 90° 的整数倍轻轻吸住
  const final = snap ?? Math.round(raw * 100) / 100;
  drive([raw], [final], (v) => {
    restore(d.orig);
    const R: M3 = rotAxis(d.axis, v[0]);
    for (const id of d.orig.keys()) rotateWorld(doc.elems[id], R, [d.pivot.x, d.pivot.y, d.pivot.z]);
  }, [0]);
  const on = snap !== null && !d.num;
  if (snapping !== on) { snapping = on; drawOverlay(); }
  axisLine = { p: d.pivot.clone(), axis: d.axis };
  dragInfo = `旋转 ${d.num ? `${d.num}°` : `${fmt(final)}°`}（绕 ${AXIS_NAME[d.axis]}${step15 ? ' · 每 15°' : ' · 自由'}）`;
  syncRotLine(e);
  liveUpdate();
}
/** 旋转时从转轴中心连到鼠标的虚线（屏幕上） */
const rotLine = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
rotLine.id = 'rot-line';
rotLine.innerHTML = '<line /><circle r="4" />';
document.body.appendChild(rotLine);
function syncRotLine(m?: { clientX: number; clientY: number }) {
  const d = drag;
  const on = d?.t === 'rotate' && !!m;
  rotLine.classList.toggle('on', on);
  if (!on || d?.t !== 'rotate' || !m) return;
  const s = toScreen(d.pivot);
  const l = rotLine.querySelector('line')!, c = rotLine.querySelector('circle')!;
  l.setAttribute('x1', String(s.x)); l.setAttribute('y1', String(s.y)); l.setAttribute('x2', String(m.clientX)); l.setAttribute('y2', String(m.clientY));
  c.setAttribute('cx', String(s.x)); c.setAttribute('cy', String(s.y));
}
/** 移动 / 旋转模式里的按键：轴向、打字输入、确定、取消。返回 true 表示已处理（其它快捷键不再响应） */
function transformKey(e: KeyboardEvent): boolean {
  const d = drag;
  if (d?.t !== 'grab' && d?.t !== 'rotate') return false;
  const k = e.key.toLowerCase();
  if (k === 'escape') { cancelTransform(); return true; }
  if (k === 'enter') { finishDrag(); return true; }
  if (k === 'control') { rotCtrl = true; if (d.t === 'rotate') rotateMove(lastMouse); updateStatus(); return true; }
  if (k === 'x' || k === 'y' || k === 'z') {
    const a = AXIS_NAME.indexOf(k.toUpperCase()) as 0 | 1 | 2; // 按的是显示的轴名
    if (d.t === 'grab') {
      if (e.shiftKey) { d.excl = d.excl === a ? null : a; d.axis = null; }
      else { d.axis = d.axis === a ? null : a; d.excl = null; }
      grabMove(lastMouse);
    } else {
      if (a !== 2 && [...d.orig.keys()].some((id) => !canTilt(doc.elems[id]))) { flash('护栏、盘点只能绕竖直轴转', true); return true; }
      d.axis = a; d.acc = 0; d.prev = screenAngle(d.pivot, lastMouse);
      rotateMove(lastMouse);
    }
    drawOverlay(); updateStatus();
    return true;
  }
  if (/^[0-9.]$/.test(k) || k === '-' || k === 'backspace') {
    e.preventDefault();
    if (k === 'backspace') d.num = d.num.slice(0, -1);
    else if (k === '-') d.num = d.num.startsWith('-') ? d.num.slice(1) : `-${d.num}`;
    else d.num += k;
    if (d.t === 'grab') { if (d.axis === null && d.num) { d.axis = 0; d.excl = null; } grabMove(lastMouse); } else rotateMove(lastMouse);
    updateStatus();
    return true;
  }
  // 模式里还能用：对齐开关、顶点吸附、格栅开关（按当前的快捷键）
  const pass = actionFor(comboOf(e));
  return !(pass === 'align' || pass === 'grid' || hasKey('vsnap', keyName(e)) || k === 'tab' || k === 'shift');
}
function cancelTransform() {
  const d = drag;
  if (!d || !('orig' in d) || d.t === 'place') return;
  anim = null; snapping = false;
  if (d.t === 'grab' && d.dup) { for (const id of d.orig.keys()) delete doc.elems[id]; sel.clear(); }
  else restore(d.orig);
  undo.pop();
  drag = null; guides = []; axisLine = null; snapTarget = null; dragInfo = ''; measure = null;
  syncRotLine();
  rebuild();
}
// 移动 / 旋转模式里右键取消（在漫游之前拦下来）
window.addEventListener('pointerdown', (e) => {
  if (e.button === 2 && (drag?.t === 'grab' || drag?.t === 'rotate')) { e.preventDefault(); e.stopImmediatePropagation(); cancelTransform(); }
}, true);
window.addEventListener('keyup', (e) => { if (e.key === 'Control' && rotCtrl) { rotCtrl = false; if (drag?.t === 'rotate') rotateMove(lastMouse); updateStatus(); } });

window.addEventListener('pointermove', (e) => {
  if (!drag) {
    // 手指没有悬停：环视、双指时什么都不高亮（只有沿路边拖护栏要跟着手指）
    if (e.pointerType === 'touch') { if (guardDrag) guardHover(e); return; }
    if (e.target !== el) { setHandleAim(null); return; }
    if (splitMode) { splitHover(e); return; }
    // 悬停在模式手柄上：高亮，鼠标变成手形
    const free = !stretchMod(e) && !slopeMod(e) && !vHeld;
    const gh = free ? gizmoAt(e) : null, rh = free && gh === null ? rotGizmoAt(e) : null, hh0 = gh === null && rh === null ? handleAt(e) : null, hh = hh0 && (!vHeld || hh0.node !== undefined) ? hh0 : null; // 按住 V 时只有样条线的控制点还能抓（V 是吸附）
    const hk = hh ? `${hh.kind}:${hh.p.join()}` : null;
    const ch1 = moveGizmo.setHot(gh), ch2 = rotGizmo.setHot(rh), ch3 = hk !== handleHover;
    if (ch1 || ch2 || ch3) {
      handleHover = hk;
      handleHot = gh !== null || rh !== null || !!hh;
      dragInfo = gh !== null ? `拖动：沿 ${AXIS_NAME[gh]} 移动` : rh !== null ? `拖动：绕 ${AXIS_NAME[rh]} 转` : hh ? HANDLE_INFO[hh.kind] : '';
      if (ch3) drawOverlay();
      invalidate(); updateStatus();
    }
    thickHover = false;
    if (gh !== null || rh !== null || hh) { setHandleAim(null); return; }
    if (guardMode) { guardHover(e); return; }
    updateAim(e, stretchMod(e) || slopeMod(e));
    // 按住 Ctrl / Alt 时不提示别的路面（这时只会操作已经选中的东西）
    const sg = stopToggleAt(e);
    const sh = sg ? { id: sg.id, part: sg.part } : null;
    const tg = sg ? null : openToggleAt(e);
    const th = tg ? { id: tg.id, side: tg.side } : null;
    if (sh?.id !== stopHover?.id || sh?.part !== stopHover?.part || th?.id !== openHover?.id || th?.side !== openHover?.side) {
      stopHover = sh; openHover = th;
      dragInfo = sh ? '点击切换这块挡块：生成 / 不生成' : th ? '点击切换这一侧：自动 → 开口 → 封口' : '';
      drawOverlay(); updateStatus();
    }
    const id = (stretchMod(e) || slopeMod(e)) && sel.size ? null : pick(e)?.id ?? null;
    if (id !== hoverId) { hoverId = id; drawOverlay(); }
    return;
  }
  // 双指手势时不动；手机上复制后的放置模式：按下它的那根手指拖动才摆放（手指还没动的时候可能只是轻点确定）
  if (e.pointerType === 'touch') {
    if (touchPos.size > 1) return;
    if ((drag.t === 'grab' || drag.t === 'rotate') && !drag.gz) {
      if (drag.t !== 'grab' || e.pointerId !== grabTouchId || touchTap) return;
      drag.touchHit = planeHit(e, grabPlane(drag)) ?? drag.touchHit;
    }
  }
  nearVirtual.clear();
  if (drag.t === 'grab') { grabMove(e); return; }
  if (drag.t === 'rotate') { rotateMove(e); return; }
  if (drag.t === 'place') { placeMove(e); return; }
  if (drag.t === 'click') {
    // 按下后拖动：变成框选（触摸屏上单指拖是环视：手指一动就不算点选了，除非打开了框选）
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < (e.pointerType === 'touch' ? 10 : 5)) return;
    if (e.pointerType === 'touch' && !touchMarquee) { drag = null; return; }
    drag = { t: 'marquee', sx: drag.sx, sy: drag.sy, add: drag.add };
  }
  if (drag.t === 'marquee') { showMarquee(drag.sx, drag.sy, e.clientX, e.clientY); return; }
  if (drag.t === 'vsnap') {
    const p = planeHit(e, drag.plane);
    if (!p) return;
    const tg = findTarget(e.clientX, e.clientY, sel);
    const g = drag.grab;
    const raw: V3 = [p.x - g[0], p.y - g[1], 0];
    drive(raw, tg ? [tg.p[0] - g[0], tg.p[1] - g[1], tg.p[2] - g[2]] : null, (v) => moveSel((drag as { orig: Map<number, string> }).orig, v as V3), [0, 0, 0], { ids: new Set(drag.orig.keys()) });
    snapTarget = tg;
    snapGrab = tg ? null : [p.x, p.y, g[2]];
    dragInfo = tg ? `吸附到${tg.kind === 'v' ? '顶点' : tg.kind === 'm' ? '边中点' : '边上'}` : '';
    return;
  }
  if (drag.t === 'splinePt') { splineDragTo(drag, e); return; }
  if (drag.t === 'thick' && drag.steep) { thickTo(drag, drag.start.clone().setZ(drag.start.z - (e.clientY - drag.steep.y) * drag.steep.k)); return; }
  const p = planeHit(e, drag.plane);
  if (!p) return;
  if (drag.t === 'size') { resizeTo(drag, p); return; }
  if (drag.t === 'thick') { thickTo(drag, p); return; }
  if (drag.t === 'stretch') { stretchTo(drag, p); return; }
  if (drag.t === 'tilt') { tiltTo(drag, p); return; }
  if (drag.t === 'railLen') { railLenTo(drag, p); return; }
  if (drag.t === 'railTilt') { railTiltTo(drag, p); return; }
  if (drag.t === 'guardLen') { guardLenTo(drag, p); return; }
});

/** Ctrl 拉伸木制件：另一头不动，长度靠近 5 的整数倍时磁吸；格栅开着时长度取整 */
function stretchTo(d: Extract<Drag, { t: 'stretch' }>, p: THREE.Vector3) {
  const o = JSON.parse(d.orig.get(d.id)!) as AssetElem;
  const inf = assetInfo(o.name)!;
  const ax = d.axis, s0 = (o.scale ?? [1, 1])[ax], mn = inf.min[ax], mx = inf.max[ax], base = mx - mn;
  // 模型本地的这根轴在朝向坐标系里的方向
  const a = (o.rot * Math.PI) / 2;
  const axv: [number, number] = ax === 0 ? [Math.cos(a), Math.sin(a)] : [-Math.sin(a), Math.cos(a)];
  const dl = dirToLocal(o, [p.x - d.start.x, p.y - d.start.y, 0]);
  const along = dl[0] * axv[0] + dl[1] * axv[1];
  const fixed = d.pos ? mn * s0 : mx * s0, moving = (d.pos ? mx * s0 : mn * s0) + along;
  let raw = Math.max(0.5, d.pos ? moving - fixed : fixed - moving);
  if (gridOn) raw = Math.max(prefs.gridStep, snapG(raw));
  raw = Math.round(raw * 1000) / 1000;
  // 花纹重复的木制件沿长度方向：拉哪一头就在哪一头截断 / 接上。拉的是原点那一头时，花纹的起点（off）跟着变，另一头原样不动
  const tl = inf.tile?.axis === ax ? inf.tile : null;
  const off0 = o.off ?? 0, L0 = base * s0, atOrigin = !!tl && d.pos === (Math.abs(mx) < Math.abs(mn));
  // 磁吸：一般是 5 的整数倍；这类木制件是让被拉的那一头落在半个周期的整数倍上（波峰、波谷，接别的路正好是平的）
  const h = tl ? tl.period / 2 : 0;
  const L5 = !tl ? Math.round(raw / 5) * 5 : atOrigin ? L0 + off0 - Math.round((off0 + L0 - raw) / h) * h : Math.round((off0 + raw) / h) * h - off0;
  const snap = L5 > 0 && Math.abs(raw - L5) < worldPerPx(p) * SIZE5_PX ? L5 : null;
  const apply = (e: AssetElem, len: number) => {
    const s1 = len / base;
    const shift = (d.pos ? mn : mx) * (s0 - s1);
    const sc: [number, number] = [...(o.scale ?? [1, 1])] as [number, number];
    sc[ax] = Math.round(s1 * 1e6) / 1e6;
    e.scale = sc[0] === 1 && sc[1] === 1 ? undefined : sc;
    if (atOrigin) { const off = Math.round((off0 + L0 - len) * 1e6) / 1e6; if (off) e.off = off; else delete e.off; }
    e.x = Math.round((e.x + axv[0] * shift) * 1e6) / 1e6;
    e.y = Math.round((e.y + axv[1] * shift) * 1e6) / 1e6;
    return { s1, shift };
  };
  drive([raw], snap === null ? null : [snap], (v) => {
    restore(d.orig);
    const e = doc.elems[d.id] as AssetElem;
    const { s1 } = apply(e, v[0]);
    // 测量线：沿拉伸的方向，放在模型顶上
    const top = elemBounds(e).z1 + 0.08;
    const P = (t: number): P3 => toWorld(e, [e.x + axv[0] * t, e.y + axv[1] * t, top]);
    measure = { a: P(mn * s1), b: P(mx * s1), tick: [0.6 * -axv[1], 0.6 * axv[0], 0], text: fmt(snap ?? raw), on5: snap !== null };
  }, [raw], { preview: (v) => { const e: AssetElem = JSON.parse(d.orig.get(d.id)!); apply(e, v[0]); return [e]; } });
  dragInfo = `${inf.label} 长 ${fmt(snap ?? raw)}（原长 ${fmt(base)}）`;
}

/** Ctrl 拖侧面下半截：改厚度（顶面不动）。厚度靠近 5 的整数倍时磁吸；格栅开着时取整 */
function thickTo(d: Extract<Drag, { t: 'thick' }>, p: THREE.Vector3) {
  const o = JSON.parse(d.orig.get(d.id)!) as Box | ZoneElem;
  let raw = Math.max(0.1, o.depth - (p.z - d.start.z));
  if (gridOn) raw = Math.max(prefs.gridStep, snapG(raw));
  raw = Math.round(raw * 1000) / 1000;
  const L5 = Math.round(raw / 5) * 5;
  const snap = L5 > 0 && Math.abs(raw - L5) < worldPerPx(p) * SIZE5_PX ? L5 : null;
  const final = snap ?? raw;
  drive([raw], snap === null ? null : [snap], (v) => {
    restore(d.orig);
    const b = doc.elems[d.id] as Box | ZoneElem;
    b.depth = Math.max(0.1, Math.round(v[0] * 1000) / 1000);
    // 测量线：在离相机最近的那个角上，从顶面竖到底面
    const lb = elemBounds(b);
    const cs: [number, number][] = [[lb.x0, lb.y0], [lb.x1, lb.y0], [lb.x1, lb.y1], [lb.x0, lb.y1]];
    const [x, y] = cs.sort((u, w) => Math.hypot(u[0] - camera.position.x, u[1] - camera.position.y) - Math.hypot(w[0] - camera.position.x, w[1] - camera.position.y))[0];
    measure = { a: [x, y, lb.z1], b: [x, y, lb.z1 - b.depth], tick: [0.6, 0.6, 0], text: `厚度 ${fmt(final)}`, on5: snap !== null };
  }, [o.depth]);
  dragInfo = `厚度 ${fmt(final)}${final > 5 ? '（侧面：上 5 带边框、往下无边框）' : ''}`;
}

/** Ctrl 拖动改尺寸：拖的是离鼠标最近的那条边。对齐、长度取 5 的倍数都是磁吸（缓动 + 松手对准） */
function resizeTo(d: Extract<Drag, { t: 'size' }>, p: THREE.Vector3) {
  const o = JSON.parse(d.orig.get(d.id)!) as Box | ZoneElem;
  const s = d.side, ax: 0 | 1 = s % 2 === 0 ? 0 : 1;
  const lo = ax === 0 ? o.x : o.y, len = ax === 0 ? o.sx : o.sy;
  const start = s < 2 ? lo + len : lo;
  // 鼠标位移换到路面自己的坐标系（转过的路面沿它自己的边改尺寸）
  const dl = dirToLocal(o, [p.x - d.start.x, p.y - d.start.y, 0]);
  let raw = start + dl[ax];
  if (gridOn && !o.ang) raw = snapG(raw);
  raw = Math.round(raw * 1000) / 1000;
  let snap: number | null = null;
  guides = [];
  if (alignOn && !o.ang) {
    const thr = worldPerPx(p) * ALIGN_PX;
    let best = null as { diff: number; ob: Bounds } | null;
    // 和移动一样只认最近的一个能对上的东西
    for (const group of alignOthers(elemBounds(o), new Set([o.id]))) {
      for (const x of group) {
        const ob = elemBounds(x);
        for (const v of ax === 0 ? [ob.x0, ob.x1] : [ob.y0, ob.y1]) { const diff = v - raw; if (Math.abs(diff) < thr && (!best || Math.abs(diff) < Math.abs(best.diff))) best = { diff, ob }; }
      }
      if (best) break;
    }
    if (best) { snap = raw + best.diff; guides.push({ axis: ax, value: snap, m: elemBounds(o), o: best.ob }); }
  }
  // 长度接近 5 的整数倍时吸附（不管开没开格栅、对齐都有）
  const fixed = s < 2 ? lo : lo + len;
  const L0 = Math.abs(raw - fixed), L5 = Math.round(L0 / 5) * 5;
  const on5 = L5 > 0 && Math.abs(L0 - L5) < worldPerPx(p) * SIZE5_PX;
  if (on5) { snap = fixed + (s < 2 ? L5 : -L5); guides = []; }
  const setEdge = (b: Box | ZoneElem, edge: number) => {
    if (s < 2) { const n = Math.max(0.1, edge - lo); if (ax === 0) b.sx = n; else b.sy = n; }
    else { const e0 = Math.min(lo + len - 0.1, edge); if (ax === 0) { b.x = e0; b.sx = lo + len - e0; } else { b.y = e0; b.sy = lo + len - e0; } }
  };
  const finalLen = Math.abs((snap ?? raw) - fixed);
  drive([raw], snap === null ? null : [snap], (v) => {
    restore(d.orig);
    const b = doc.elems[d.id] as Box | ZoneElem;
    setEdge(b, Math.round(v[0] * 1000) / 1000);
    // 测量线：沿改尺寸的方向，放在顶面中线上；数字是松手后的长度
    const f = footprint(b);
    const mid = ax === 0 ? (f.y0 + f.y1) / 2 : (f.x0 + f.x1) / 2;
    // 坡面路：测量线画在较高那一头高度的水平虚拟面上（量的是 box 的长度，不是坡面的长度）
    const flatZ = b.kind === 'box' && b.slope ? Math.max(b.z, b.z + b.slope.dz) + 0.08 : null;
    const P = (t: number): P3 => { const x = ax === 0 ? t : mid, y = ax === 0 ? mid : t; return toWorld(b, [x, y, flatZ ?? (b.kind === 'box' ? boxTopAt(b, x, y) : b.z) + 0.08]); };
    const [t0, t1] = ax === 0 ? [f.x0, f.x1] : [f.y0, f.y1];
    const tk = toWorld(b, ax === 0 ? [b.x, b.y + 0.6, 0] : [b.x + 0.6, b.y, 0]), t00 = toWorld(b, [b.x, b.y, 0]);
    measure = { a: P(t0), b: P(t1), tick: [tk[0] - t00[0], tk[1] - t00[1], 0], text: fmt(finalLen), on5: snap !== null };
  }, [start], { preview: (v) => { const b: Box | ZoneElem = JSON.parse(d.orig.get(d.id)!); setEdge(b, v[0]); return [b]; } });
  const w = ax === 0 ? o.sy : o.sx;
  dragInfo = `尺寸 ${ax === 0 ? `${fmt(finalLen)} × ${fmt(w)}` : `${fmt(w)} × ${fmt(finalLen)}`}`;
}

/**
 * Alt+Shift 拖动：抬高 / 压低路面的一头。磁吸（缓动 + 松手对准）的高度：贴着 / 插进去的路面的高度、
 * 和另一头一样高（放平）、高差是 5 的整数倍、开着对齐时别的路面的顶面。格栅开着时高度取整。
 */
function tiltTo(d: Extract<Drag, { t: 'tilt' }>, p: THREE.Vector3) {
  const o = JSON.parse(d.orig.get(d.id)!) as Box;
  const len = d.axis === 0 ? o.sx : o.sy;
  const odz = o.slope && o.slope.axis === d.axis ? o.slope.dz : 0;
  const zLo = o.z, zHi = o.z + odz;
  const other = d.hi ? zLo : zHi;
  const start = d.hi ? zHi : zLo;
  let raw = start + (p.z - d.start.z);
  if (gridOn) raw = snapG(raw);
  raw = Math.round(raw * 1000) / 1000;
  const thr = worldPerPx(p) * SIZE5_PX;
  guides = [];
  // 这一头贴着的路面（端面相接），或者这一头插进去的路面（坡顶插进平台）
  const fo = footprint(o);
  const dEnd = (d.hi ? d.axis : d.axis + 2) as Dir;
  const line = [fo.x1, fo.y1, fo.x0, fo.y0][dEnd];
  const touching = Object.values(doc.elems).filter((x): x is Box => x.kind === 'box' && x.id !== o.id && !x.q && (x.ang ?? 0) === (o.ang ?? 0)).filter((x) => {
    const g = footprint(x);
    const near = [g.x0, g.y0, g.x1, g.y1][dEnd];
    const [a0, a1, b0, b1] = d.axis === 0 ? [fo.y0, fo.y1, g.y0, g.y1] : [fo.x0, fo.x1, g.x0, g.x1];
    const [g0, g1] = d.axis === 0 ? [g.x0, g.x1] : [g.y0, g.y1];
    const inside = line > g0 + 0.01 && line < g1 + 0.01;
    return (Math.abs(near - line) < 0.01 || inside) && Math.min(a1, b1) - Math.max(a0, b0) > 0.01;
  });
  const meet = touching.map((x) => { const g = footprint(x); const [px, py] = d.axis === 0 ? [line, (g.y0 + g.y1) / 2] : [(g.x0 + g.x1) / 2, line]; return boxTopAt(x, px, py); })
    .filter((z) => Math.abs(z - raw) < thr).sort((u, v) => Math.abs(u - raw) - Math.abs(v - raw))[0];
  const k5 = Math.round((raw - other) / 5);
  let snap: number | null = null;
  let label = '';
  if (meet !== undefined) { snap = meet; label = ' · 接上'; }
  else if (Math.abs(raw - other) < thr) { snap = other; label = ' · 水平'; }
  else if (k5 !== 0 && Math.abs(raw - other - k5 * 5) < thr) snap = other + k5 * 5;
  else if (alignOn) {
    let best = null as { diff: number; v: number; ob: Bounds } | null;
    for (const group of alignOthers(elemBounds(o), new Set([o.id]))) {
      for (const x of group) {
        const ob = elemBounds(x), diff = ob.z1 - raw;
        if (Math.abs(diff) < worldPerPx(p) * ALIGN_PX && (!best || Math.abs(diff) < Math.abs(best.diff))) best = { diff, v: ob.z1, ob };
      }
      if (best) break;
    }
    if (best) { snap = best.v; guides.push({ axis: 2, value: snap, m: elemBounds(o), o: best.ob }); }
  }
  const final = snap ?? raw;
  const setEnd = (x: Box, v: number) => {
    const dz = d.hi ? v - zLo : zHi - v;
    x.z = d.hi ? zLo : v;
    x.slope = Math.abs(dz) < 1e-6 ? undefined : { axis: d.axis, dz };
  };
  drive([raw], snap === null ? null : [snap], (v) => {
    restore(d.orig);
    const b = doc.elems[d.id] as Box;
    const cur = Math.round(v[0] * 1000) / 1000;
    setEnd(b, cur);
    // 测量线：在动的那一头，从另一头的高度竖到这一头的高度；数字是松手后的高差
    const f = footprint(b);
    const t = d.hi ? (d.axis === 0 ? f.x1 : f.y1) : (d.axis === 0 ? f.x0 : f.y0);
    const mid = d.axis === 0 ? (f.y0 + f.y1) / 2 : (f.x0 + f.x1) / 2;
    const [x, y] = d.axis === 0 ? [t, mid] : [mid, t];
    measure = { a: toWorld(b, [x, y, other]), b: toWorld(b, [x, y, cur]), tick: [0.6, 0.6, 0], text: `高差 ${fmt(final - other)}${label}`, on5: snap !== null };
  }, [start], { preview: (v) => { const b: Box = JSON.parse(d.orig.get(d.id)!); setEnd(b, v[0]); return [b]; } });
  dragInfo = `坡：长 ${fmt(len)} · 高差 ${fmt(Math.abs(final - other))}`;
}

/** 鼠标在直轨的哪一头：Ctrl / Alt 拖动时改靠近鼠标的那头 */
function railEndAt(r: RailElem, p: THREE.Vector3): 0 | 1 {
  const h = (r.heading * Math.PI) / 180;
  return (p.x - r.x) * Math.cos(h) + (p.y - r.y) * Math.sin(h) < r.pieces[0].len / 2 ? 0 : 1;
}

/** Alt 拖直轨：抬高 / 压低靠近鼠标的那一头，另一头不动。吸附：高差为 5 的倍数、放平、别的路面 / 钢轨在这一头的高度 */
function railTiltTo(d: Extract<Drag, { t: 'railTilt' }>, p: THREE.Vector3) {
  const o = JSON.parse(d.orig.get(d.id)!) as RailElem;
  const pc = o.pieces[0];
  const s1 = advance({ x: o.x, y: o.y, z: o.z, heading: o.heading }, pc);
  const end = d.end ? s1 : { x: o.x, y: o.y };
  const start = d.end ? s1.z : o.z, other = d.end ? o.z : s1.z;
  let raw = start + (p.z - d.start.z);
  if (gridOn) raw = snapG(raw);
  raw = Math.round(raw * 1000) / 1000;
  const thr = worldPerPx(p) * SIZE5_PX;
  const cands: number[] = [other];
  const k5 = Math.round((raw - other) / 5);
  if (k5 !== 0) cands.push(other + k5 * 5);
  const top = o.side ? RAIL_RADIUS : 0; // 侧轨的路径比路面低一个钢轨半径
  for (const x of Object.values(doc.elems)) {
    if (x.id === o.id) continue;
    if (x.kind === 'box' && !x.q) { const f = footprint(x); const [ex, ey] = toLocal(x, [end.x, end.y, 0]); if (ex > f.x0 - 0.5 && ex < f.x1 + 0.5 && ey > f.y0 - 0.5 && ey < f.y1 + 0.5) cands.push(boxTopAt(x, Math.min(Math.max(ex, f.x0), f.x1), Math.min(Math.max(ey, f.y0), f.y1)) - top); }
    if (x.kind === 'rail' && !x.q) {
      // 别的钢轨在这一头的高度：两根轨的截面中心对齐（侧轨的路径就是截面中心，普通钢轨的路径是轨顶）
      let s: RailState = { x: x.x, y: x.y, z: x.z, heading: x.heading };
      const ends = [s];
      for (const pc2 of x.pieces) s = advance(s, pc2);
      ends.push(s);
      for (const q of ends) if (Math.hypot(q.x - end.x, q.y - end.y) < 0.5) cands.push(q.z + (x.side ? 0 : -RAIL_RADIUS) + (o.side ? 0 : RAIL_RADIUS));
    }
  }
  const best = cands.filter((v) => Math.abs(v - raw) < thr).sort((a, b) => Math.abs(a - raw) - Math.abs(b - raw))[0];
  const snap = best ?? null;
  const final = snap ?? raw;
  drive([raw], snap === null ? null : [snap], (v) => {
    restore(d.orig);
    const r = doc.elems[d.id] as RailElem;
    const cur = Math.round(v[0] * 1000) / 1000;
    if (d.end) r.pieces[0].dz = Math.round((cur - r.z) * 1000) / 1000;
    else { r.z = cur; r.pieces[0].dz = Math.round((other - cur) * 1000) / 1000; }
    measure = { a: [end.x, end.y, other], b: [end.x, end.y, v[0]], tick: [0.6, 0.6, 0], text: `高差 ${fmt(final - other)}`, on5: snap !== null };
  }, [start]);
  dragInfo = `直轨：长 ${fmt(pc.len)} · 高差 ${fmt(final - other)}`;
}

/** 开始拖护栏的一头（end：0 起点 / 1 终点）：另一头固定，沿外沿改长度 */
function startGuardLen(id: number, end: 0 | 1): boolean {
  const g = doc.elems[id] as Extract<Elem, { kind: 'guard' }>;
  const fixedP = end === 0 ? g.pts[g.pts.length - 1] : g.pts[0];
  const movP = end === 0 ? g.pts[0] : g.pts[g.pts.length - 1];
  const gr = graphOf(lastSolved.loops);
  const pf = nearest(gr, fixedP, 1, false), pm = nearest(gr, movP, 1, false);
  if (!pf || !pm || pf.dist > 0.3 || pm.dist > 0.3) return false;
  // 拖动平面放在把手的高度（护栏顶）：放在路面高度的话，斜着看时鼠标和把手会错开，拖起来不跟手
  drag = { t: 'guardLen', id, orig: origOf([id]), plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -(movP[2] + mapSettings().guardTop)), fixed: { e: pf.e, t: pf.t }, cur: { e: pm.e, t: pm.t }, snaps: guardSnapPts(gr, id), gr };
  return true;
}

/** 护栏的路线调成和外沿同一个方向（护栏管子的朝向跟着路线走，反过来法线会翻） */
function orientRoute(gr: Graph, r: GRoute): GRoute {
  for (let i = 0; i + 1 < r.pts.length; i++) {
    const a = r.pts[i], b = r.pts[i + 1], m: P3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const n = nearest(gr, m, 1);
    if (!n || n.dist > 0.05) continue;
    const e = gr.edges[n.e];
    const fwd = (b[0] - a[0]) * (e.b[0] - e.a[0]) + (b[1] - a[1]) * (e.b[1] - e.a[1]) >= 0;
    return fwd ? r : { pts: [...r.pts].reverse(), outs: [...r.outs].reverse() };
  }
  return r;
}

/**
 * 护栏一头从 from 拉到 q（图上）时的长度和吸附：返回一条够长的路线（far）、没吸附时的长度（raw）、吸附后的长度（snap）。
 * 最终的护栏就是 far 的前 raw / snap 长。吸附：拐角内缩、别的护栏端头、路块接缝（沿图离 q 不远的）、长度是 5 的整数倍；格栅开着时长度取整
 */
function guardStretch(gr: Graph, from: GPos, q: GPos, snaps: GuardSnapPt[], thr: number): { far: GRoute; raw: number; snap: number | null; why: string | null } | null {
  const base = routeBetween(gr, from, q);
  if (!base) return null;
  const L = routeLength(base);
  // 沿 q 所在的边、顺着拉的方向，往前延长 extra（延长不了就是 null）
  const extend = (extra: number): GRoute | null => {
    if (extra <= 1e-9) return base;
    const e = gr.edges[q.e], last = base.pts[base.pts.length - 2], qp = base.pts[base.pts.length - 1];
    const fwd = (qp[0] - last[0]) * (e.b[0] - e.a[0]) + (qp[1] - last[1]) * (e.b[1] - e.a[1]) >= 0;
    const room = (fwd ? 1 - q.t : q.t) * e.len;
    if (extra > room + 1e-9) return null;
    const t = q.t + (fwd ? 1 : -1) * (extra / e.len);
    return { pts: [...base.pts.slice(0, -1), pointOf(gr, { e: q.e, t })], outs: base.outs };
  };
  let raw = L, far = base;
  if (gridOn) {
    const gl = Math.max(prefs.gridStep, snapG(L));
    const ex = gl > L ? extend(gl - L) : base;
    if (ex) { raw = gl; far = ex; }
  }
  const rq = distances(gr, q, thr);
  let best: { len: number; route: GRoute; why: string; d: number } | null = null;
  for (const c of snaps) {
    const d = distTo(gr, rq, q, c.pos);
    if (!(d < thr) || (best && d >= best.d)) continue;
    const rc = routeBetween(gr, from, c.pos);
    if (!rc) continue;
    const lc = routeLength(rc);
    if (lc > 0.2) best = { len: lc, route: rc, why: c.why, d };
  }
  const L5 = Math.round(raw / 5) * 5;
  if (L5 > 0.2 && Math.abs(L5 - raw) < thr && (!best || Math.abs(L5 - raw) < best.d)) {
    const r5 = L5 <= raw ? far : extend(L5 - L);
    if (r5) best = { len: L5, route: r5, why: `长 ${L5}`, d: Math.abs(L5 - raw) };
  }
  // 吸附点比现在远：路线用到吸附点的那条（现在的长度截在它上面）；比现在近：现在的路线本来就经过它
  if (best && best.len > raw) far = best.route;
  return { far, raw: Math.max(0.2, raw), snap: best ? best.len : null, why: best?.why ?? null };
}

/** 拖护栏的一头：沿路沿图走（能拐弯、能跨过断开的路）；吸附见 guardStretch */
function guardLenTo(d: Extract<Drag, { t: 'guardLen' }>, p: THREE.Vector3) {
  const gr = d.gr;
  d.cur = nearFrom(gr, [p.x, p.y, p.z], d.cur);
  const st = guardStretch(gr, d.fixed, d.cur, d.snaps, guardSnapThr(p));
  if (!st) return;
  const { far, raw, snap, why } = st;
  drive([raw], snap === null ? null : [snap], (v) => {
    restore(d.orig);
    const g = doc.elems[d.id] as Extract<Elem, { kind: 'guard' }>;
    const r = orientRoute(gr, truncate(far, Math.max(0.2, v[0])));
    if (r.pts.length < 2) return;
    g.pts = r.pts.map((q) => [...q] as P3);
    g.outs = r.outs.map((o) => [...o] as [number, number]);
    [g.x, g.y, g.z] = g.pts[0];
  }, [raw]);
  measure = guardMeasure(doc.elems[d.id] as Extract<Elem, { kind: 'guard' }>, snap !== null);
  dragInfo = `护栏长 ${fmt(snap ?? raw)}${why ? `（吸附：${why}）` : ''}`;
}

/** 护栏端头能吸附的位置（图上的位置）：一次拖动里路沿不变，按下时算一次 */
interface GuardSnapPt { pos: GPos; why: string }
function guardSnapPts(gr: Graph, skip?: number): GuardSnapPt[] {
  const out: GuardSnapPt[] = [];
  const inset = prefs.guardInset;
  // 拐角：每条真实的边两头各往里缩「护栏端头内缩」（和点一下放整条直边的护栏一样，立柱不会顶到拐角上）；内缩为 0 时就是拐角本身
  gr.edges.forEach((e, i) => {
    if (e.jump || e.len < 1e-6) return;
    if (inset <= 0) { out.push({ pos: { e: i, t: 0 }, why: '拐角' }, { pos: { e: i, t: 1 }, why: '拐角' }); return; }
    if (e.len > inset) out.push({ pos: { e: i, t: inset / e.len }, why: '拐角内缩' }, { pos: { e: i, t: 1 - inset / e.len }, why: '拐角内缩' });
  });
  // 别的护栏的端头：接上
  for (const g of Object.values(doc.elems)) {
    if (g.kind !== 'guard' || g.id === skip) continue;
    for (const q of [g.pts[0], g.pts[g.pts.length - 1]]) {
      const n = nearest(gr, q, 1, false);
      if (n && n.dist < 0.3) out.push({ pos: { e: n.e, t: n.t }, why: '护栏端头' });
    }
  }
  // 路块之间的接缝：路面顶面的角正好落在路沿上、又不是拐角的地方
  for (const e of Object.values(doc.elems)) {
    if (e.kind !== 'box' || hiddenElem(e)) continue;
    for (const q of cornersOf(e).slice(0, 4)) {
      const n = nearest(gr, q, 0.5, false);
      if (!n || n.dist > 0.05) continue;
      const len = gr.edges[n.e].len;
      if (n.t * len < 0.05 || (1 - n.t) * len < 0.05) continue;
      out.push({ pos: { e: n.e, t: n.t }, why: '路块接缝' });
    }
  }
  return out;
}
/** 吸附范围：屏幕上 12 像素，至少 0.5 个单位（拉近了也吸得上） */
const guardSnapThr = (p: THREE.Vector3) => Math.max(worldPerPx(p) * 12, 0.5);
/** 护栏的测量线：沿护栏走，比护栏顶高一点、往外让开一点；拐角处取两边朝外方向的平均；吸附时变绿 */
function guardMeasure(r: { pts: P3[]; outs: [number, number][] }, snapped: boolean): typeof measure {
  if (r.pts.length < 2 || !r.outs.length) return null;
  const st = mapSettings(), off = st.guardOffset + 0.8, up = st.guardTop + 0.5;
  const outAt = (i: number): [number, number] => {
    const a = r.outs[Math.max(0, Math.min(i - 1, r.outs.length - 1))], b = r.outs[Math.min(i, r.outs.length - 1)];
    const x = a[0] + b[0], y = a[1] + b[1], n = Math.hypot(x, y) || 1;
    return [x / n, y / n];
  };
  const path = r.pts.map((q, i) => { const o = outAt(i); return [q[0] + o[0] * off, q[1] + o[1] * off, q[2] + up] as P3; });
  // 标签放在路程的一半处
  const len = routeLen({ pts: path });
  let left = len / 2, mid = path[0];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (left <= d || i === path.length - 1) { const t = d > 0 ? Math.min(1, left / d) : 0; mid = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; break; }
    left -= d;
  }
  const o0 = r.outs[0], o1 = r.outs[r.outs.length - 1];
  return { a: mid, b: mid, path, tick: [o0[0] * 0.6, o0[1] * 0.6, 0], tickB: [o1[0] * 0.6, o1[1] * 0.6, 0], text: fmt(routeLen(r)), on5: snapped };
}

/** Ctrl 拖钢轨：沿钢轨末端方向拉长 / 缩短最后一段直线（最后一段是弯道时接一段新的直线）；长度靠近 5 的倍数时磁吸 */
function railLenTo(d: Extract<Drag, { t: 'railLen' }>, p: THREE.Vector3) {
  const o = JSON.parse(d.orig.get(d.id)!) as RailElem;
  const h = (o.heading * Math.PI) / 180, cx = Math.cos(h), cy = Math.sin(h);
  const along = (p.x - d.start.x) * cx + (p.y - d.start.y) * cy;
  const base = o.pieces[0].len;
  let raw = Math.max(0.5, base + (d.end ? along : -along));
  if (gridOn) raw = Math.max(prefs.gridStep, snapG(raw));
  raw = Math.round(raw * 1000) / 1000;
  const L5 = Math.round(raw / 5) * 5;
  const snap = L5 > 0 && Math.abs(raw - L5) < worldPerPx(p) * SIZE5_PX ? L5 : null;
  drive([raw], snap === null ? null : [snap], (v) => {
    restore(d.orig);
    const r = doc.elems[d.id] as RailElem;
    const len = Math.round(v[0] * 1000) / 1000;
    // 拖起点那头：终点不动，起点沿轨道挪
    if (!d.end) { r.x = o.x + cx * (base - len); r.y = o.y + cy * (base - len); }
    r.pieces[0].len = len;
    // 测量线：沿轨道，数字是松手后的长度
    const s0 = { x: r.x, y: r.y, z: r.z, heading: r.heading }, s1 = advance(s0, r.pieces[0]);
    measure = { a: [s0.x, s0.y, s0.z + 0.05], b: [s1.x, s1.y, s1.z + 0.05], tick: [-cy * 0.6, cx * 0.6, 0], text: fmt(snap ?? raw), on5: snap !== null };
  }, [base]);
  dragInfo = `钢轨长 ${fmt(snap ?? raw)}`;
}

window.addEventListener('pointerup', (e) => {
  if (guardDrag && e.button === 0) { guardUp(e); return; }
  if (!drag || e.button !== 0) return;
  if ((drag.t === 'grab' || drag.t === 'rotate') && drag.gz) { finishDrag(); moveGizmo.setHot(null); rotGizmo.setHot(null); return; } // 拖手柄 / 在模式里拖东西：松手就确定
  if (drag.t === 'grab' || drag.t === 'rotate') return; // 移动 / 旋转模式：按下时已经确定，或者还在模式里
  if (drag.t === 'place') { placeEnd(e); return; }
  if (drag.t === 'marquee') { finishMarquee(drag, e); return; }
  if (drag.t === 'click') {
    // 点选：点中的东西（连同绑定组）成为选择；Shift 加选 / 减选；点空白处清空
    const { id, add } = drag;
    drag = null;
    if (id === null) { if (!add) sel.clear(); }
    else {
      const group = expandGroups(doc, [id]);
      if (!add) sel = group;
      else if ([...group].every((g) => sel.has(g))) for (const g of group) sel.delete(g);
      else for (const g of group) sel.add(g);
    }
    drawOverlay(); syncProps(); updateStatus();
    // 自动追踪：点中的东西（连同绑定组）移到视图中心；Shift 减选掉的不追
    if (prefs.followPick && id !== null && sel.has(id)) followTo(expandGroups(doc, [id]));
    return;
  }
  finishDrag();
});

function finishDrag() {
  // 松手：落到最终位置（能吸附就正好对准；文档里本来就是最终位置）
  if (anim && !anim.applied) anim.apply(anim.final);
  anim = null;
  snapping = false;
  if (drag?.t === 'splinePt' && drag.join) {
    const c = (doc.elems[drag.id] as RailElem).curve!;
    if (closeCurve(c)) { splineNode = 0; props.dataset.id = ''; flash('首尾相连了'); }
  }
  if (drag && 'orig' in drag && drag.orig && !(drag.t === 'grab' && drag.dup)) {
    if ([...drag.orig].every(([id, s]) => JSON.stringify(doc.elems[id]) === s)) undo.pop();
  }
  drag = null;
  guides = []; axisLine = null; snapTarget = null; snapGrab = null; dragInfo = ''; measure = null;
  syncRotLine();
  rebuild();
}

// ---------------- 框选 ----------------

function showMarquee(x0: number, y0: number, x1: number, y1: number) {
  // 框是画在视图里的（position: absolute），换成相对视图的坐标
  const r = host.getBoundingClientRect();
  marqueeEl.classList.add('open', 'shown');
  Object.assign(marqueeEl.style, { left: `${Math.min(x0, x1) - r.left}px`, top: `${Math.min(y0, y1) - r.top}px`, width: `${Math.abs(x1 - x0)}px`, height: `${Math.abs(y1 - y0)}px` });
}
function finishMarquee(d: { sx: number; sy: number; add: boolean }, e: PointerEvent) {
  marqueeEl.classList.remove('shown');
  setTimeout(() => { if (!marqueeEl.classList.contains('shown')) marqueeEl.classList.remove('open'); }, 120);
  drag = null;
  const [x0, x1] = [Math.min(d.sx, e.clientX), Math.max(d.sx, e.clientX)], [y0, y1] = [Math.min(d.sy, e.clientY), Math.max(d.sy, e.clientY)];
  if (x1 - x0 < 4 && y1 - y0 < 4) { if (!d.add) sel.clear(); drawOverlay(); syncProps(); updateStatus(); return; }
  // 框住元素顶面的中心、或者它的任何一个顶点就算选中
  const hit: number[] = [];
  const inRect = (s: THREE.Vector2) => s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1;
  for (const it of Object.values(doc.elems)) {
    const b = elemBounds(it);
    if (inRect(toScreen([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, b.z1])) || feats(it).verts.some((v) => inRect(toScreen(v)))) hit.push(it.id);
  }
  const got = expandGroups(doc, hit);
  sel = d.add ? new Set([...sel, ...got]) : got;
  drawOverlay(); syncProps(); updateStatus();
}

// ---------------- 从顶栏拖进来放置 ----------------

function newElems(type: string): Elem[] {
  const bp = bpOf(type);
  if (bp) return blueprintElems(bp);
  const id = doc.nextId++;
  // 已经有起点了：只放起点的盘点路面，不再加四火和重生点（全图只能有一个起点）
  if (type === 'start' && startsOf(Object.values(doc.elems)).length) return [{ id, kind: 'piece', type: 'start', x: 0, y: 0, z: 0, rot: 0, bare: true }];
  if (type === 'start' || type === 'check') {
    doc.nextId--;
    const g = Math.max(0, ...Object.values(doc.elems).map((e) => e.group ?? 0)) + 1;
    return newCheckpoint(type, () => doc.nextId++, g, nextCheckSector(doc));
  }
  if (type === 'transition' || type === 'transition-narrow') return [{ id, kind: 'piece', type: type as PieceType, x: 0, y: 0, z: 0, rot: 0 }];
  if (type.startsWith('obj:')) {
    const t = type.slice(4);
    return [{ id, kind: 'obj', type: t, x: 0, y: 0, z: 0, rot: 0, sector: objType(t)?.cat === 'module' && t !== 'PE_Balloon' ? placeSector : undefined }];
  }
  if (type.startsWith('asset:')) return [{ id, kind: 'asset', name: type.slice(6), x: 0, y: 0, z: 0, rot: 0 }];
  if (type === 'zone') return [{ id, kind: 'zone', x: 0, y: 0, z: 0, sx: 10, sy: 10, depth: 5 }];
  if (type === 'istop') return [{ id, kind: 'zone', x: 0, y: 0, z: 0, sx: 5, sy: 1, depth: 3, stop: true }];
  if (type === 'rail') return [{ id, kind: 'rail', x: 0, y: 0, z: 0, heading: 0, pieces: [{ kind: 'double', len: 10, radius: 0, angle: 0, dz: 0 }] }];
  if (type === 'road-arc') return [{ id, kind: 'rail', x: 0, y: 0, z: 0, heading: 0, pieces: [{ kind: 'double', len: 0, radius: 15, angle: 90, dz: 0 }], road: { style: 'normal', depth: 5 } }];
  if (type === 'road-spline') return [{ id, kind: 'rail', x: 0, y: 0, z: 0, heading: 0, pieces: [{ kind: 'double', len: 0, radius: 0, angle: 0, dz: 0 }], curve: defaultCurve(), road: { style: 'normal', depth: 5 } }];
  if (type === 'rail-spline') return [{ id, kind: 'rail', x: 0, y: 0, z: 0, heading: 0, pieces: [{ kind: 'double', len: 0, radius: 0, angle: 0, dz: 0 }], curve: defaultCurve() }];
  if (type === 'rail-curve') return [{ id, kind: 'rail', x: 0, y: 0, z: 0, heading: 0, pieces: [{ kind: 'double', len: 0, radius: 5, angle: 90, dz: 0 }] }];
  if (type === 'side-rail') return [{ id, kind: 'rail', x: 0, y: 0, z: 0, heading: 0, pieces: [{ kind: 'double', len: 20, radius: 0, angle: 0, dz: 0 }], side: { dir: -1, ends: [false, false] } }];
  if (type === 'side-spiral') return [{ id, kind: 'rail', x: 0, y: 0, z: 0, heading: 0, pieces: [{ kind: 'mono', len: 0, radius: SPIRAL_RADIUS, angle: 720, dz: 2 * SIDE_SPIRAL_SCREW }], sideSpiral: true }];
  if (type === 'rail-spiral') return [{ id, kind: 'rail', x: 0, y: 0, z: 0, heading: 0, pieces: [{ kind: 'double', len: 0, radius: SPIRAL_RADIUS, angle: 360, dz: SPIRAL_SCREW }] }];
  return [{ id, kind: 'box', x: 0, y: 0, z: 0, sx: 10, sy: 5, depth: 5, style: type as Style }];
}

/** 新放的东西的「抓手」：机关是对准方块顶面中心，其余是顶面最小角 */
function handleOf(e: Elem): P3 {
  if (e.kind === 'asset') { const b = elemBounds(e), st = assetInfo(e.name)?.snapTop; return [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, st === undefined ? b.z1 : e.z + st]; }
  if (e.kind === 'rail') return [e.x, e.y, e.z + (!e.road && e.pieces[0]?.kind === 'mono' ? railTopOffset('mono') : 0)];
  if (isCheckpoint(e)) return toWorld(e, [e.x, e.y, e.z]);
  if (e.kind === 'obj') {
    const a = anchorRects(e)[0];
    return toWorld(e, a ? [(a.x0 + a.x1) / 2, (a.y0 + a.y1) / 2, a.top] : [e.x, e.y, e.z]);
  }
  const b = elemBounds(e);
  return [b.x0, b.y0, b.z1];
}

/** 蓝图放下时的元素：新编号，绑定组重新编号；地图里已经有起点时去掉蓝图里的起点 */
function blueprintElems(bp: Blueprint): Elem[] {
  // 起点连同和它绑在一起的火焰、重生点一起去掉
  const hasStart = startsOf(Object.values(doc.elems)).length > 0;
  const startGroups = new Set(bp.elems.filter((e) => (e.kind === 'piece' && e.type === 'start') || (e.kind === 'obj' && e.type === START_FLAMES)).map((e) => e.group).filter((g) => g !== undefined));
  // 拆开的起点只去掉四火和重生点，路面照放；旧式起点（自带火焰）整个去掉
  const isStartPart = (e: Elem) => (e.kind === 'piece' && e.type === 'start' && !e.bare) || (e.kind === 'obj' && e.type === START_FLAMES) || (e.group !== undefined && startGroups.has(e.group) && e.kind === 'obj' && e.type === RESET_POINT);
  const src = bp.elems.filter((e) => !(hasStart && isStartPart(e)));
  if (src.length < bp.elems.length) flash('全图只能有一个起点：蓝图里起点的四火和重生点没有放', true);
  let g = Math.max(0, ...Object.values(doc.elems).map((e) => e.group ?? 0));
  const remap = new Map<number, number>();
  return [...src].sort((a, b) => a.id - b.id).map((s) => {
    const e: Elem = JSON.parse(JSON.stringify(s));
    e.id = doc.nextId++;
    if (e.group !== undefined) { if (!remap.has(e.group)) remap.set(e.group, ++g); e.group = remap.get(e.group); }
    return e;
  });
}
/** 蓝图的抓手：整体的水平中心；高度取最低的路面顶面（放到路上时路面接平），没有路面就是底部 */
function blueprintHandle(ids: number[]): P3 {
  const b = boundsOf(doc, ids);
  const tops = ids.map((id) => doc.elems[id]).filter((e): e is Extract<Elem, { kind: 'box' }> => e?.kind === 'box').map((e) => elemBounds(e).z1);
  return [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, tops.length ? Math.min(...tops) : b.z0];
}
/** 拖着蓝图：整体保持原样（不按鼠标下的路自动转向），R 整体转 90°；跟着鼠标下的路面顶面（或地面），格栅、顶点吸附照常 */
function placeBlueprintMove(d: Extract<Drag, { t: 'place' }> & { ids: number[] }, e: PointerEvent, ids: Set<number>) {
  const n = ((d.rotOff % 4) + 4) % 4;
  const orig = d.orig!;
  // 转的次数变了才重新从原样转一遍（鼠标移动时不用每次都转）
  const turned = n !== (d.bpRot ?? 0);
  if (turned) {
    const base = [...d.bpBase!.values()].map((js) => JSON.parse(js) as Elem);
    const b = boundsOf({ elems: Object.fromEntries(base.map((x) => [x.id, x])), nextId: 0 }, base.map((x) => x.id));
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    for (let k = 0; k < n; k++) for (const x of base) rotateElem(x, cx, cy);
    for (const x of base) orig.set(x.id, JSON.stringify(x));
    d.bpRot = n;
  }
  restore(orig);
  const { p } = placeHit(e, ids);
  const hd = blueprintHandle(d.ids);
  let raw: V3 = [p.x - hd[0], p.y - hd[1], p.z - hd[2]];
  if (gridOn) { const b = boundsOf(doc, d.ids); raw = [snapG(b.x0 + raw[0]) - b.x0, snapG(b.y0 + raw[1]) - b.y0, raw[2]]; }
  moveSel(orig, raw);
  let best: { from: P3; to: P3; d: number; kind: 'v' | 'm' | 'e' } | null = null;
  for (const id of ids) {
    const f = feats(doc.elems[id]);
    for (const v of [...f.verts, ...f.mids]) {
      const sc = toScreen(v);
      const t = findTarget(sc.x, sc.y, ids, 16);
      if (t && Math.abs(t.p[2] - v[2]) > 1) continue;
      if (t && (!best || t.d < best.d)) best = { from: v, to: t.p, d: t.d, kind: t.kind };
    }
  }
  const snap: V3 | null = best ? [raw[0] + best.to[0] - best.from[0], raw[1] + best.to[1] - best.from[1], raw[2] + best.to[2] - best.from[2]] : null;
  if (anim?.applied) moveSel(orig, anim.applied as V3);
  drive(raw, snap, (v) => moveSel(orig, v as V3), raw, { ids });
  // 转了但落点没变（drive 只在落点变了时才重画）：也要马上重画，不然要等鼠标再动一下才看得到转过去
  if (turned) { moveSel(orig, (anim?.applied ?? snap ?? raw) as V3); rebuildWanted = true; }
  snapTarget = best ? { p: best.to, kind: best.kind } : null;
  dragInfo = n ? `蓝图 · 转了 ${n * 90}°` : '蓝图';
}
/** 选中的东西存成蓝图（连同绑在一起的） */
function saveBlueprint() {
  if (drag) return;
  const ids = [...expandGroups(doc, sel)].filter((id) => doc.elems[id]);
  if (!ids.length) { flash(`先选中要存成蓝图的东西，再按 ${keyText('blueprint')}`, true); return; }
  const { box, close } = openModal(`<h3>存为蓝图</h3><p class="set-note">选中的 ${ids.length} 个元素会存进素材库的「蓝图」里，以后在任何地图里都能拖出来用。蓝图存在这台电脑的这个浏览器里。</p><input type="text" maxlength="40" spellcheck="false"><div class="row"><button data-r="0">取消</button><button data-r="1" class="primary">保存</button></div>`, 'bp-box');
  const input = box.querySelector('input')!;
  input.value = `蓝图 ${blueprints.length + 1}`;
  input.select();
  const ok = () => {
    const name = input.value.trim() || `蓝图 ${blueprints.length + 1}`;
    close();
    const elems = ids.map((id) => JSON.parse(JSON.stringify(doc.elems[id])) as Elem);
    const bp: Blueprint = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, elems, thumb: blueprintThumb(ids), t: Date.now() };
    const models = modelsUsed(elems);
    if (models) bp.models = models;
    blueprints = [bp, ...blueprints];
    if (!saveBlueprints()) { blueprints = blueprints.slice(1); return; }
    BP_TAB.items = bpItems();
    prefs.tab = BP_TAB.id; savePrefs();
    libSearch.value = '';
    if (prefs.folded) toggleFold();
    renderLib();
    flash(`已存为蓝图「${name}」：在素材库的「蓝图」里，拖出来就能放`);
  };
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.isComposing) ok(); });
  box.addEventListener('click', (e) => { const b = (e.target as Element).closest<HTMLButtonElement>('button'); if (!b) return; if (b.dataset.r === '1') ok(); else close(); });
  input.focus();
}
/** 蓝图卡片的预览图：选中的东西现在的样子（路面按只有它们重新求解，免得带上相连的别的路面） */
function blueprintThumb(ids: number[]): string {
  const g = new THREE.Group();
  const part: Doc = { elems: Object.fromEntries(ids.map((id) => [id, doc.elems[id]])), nextId: doc.nextId };
  const solved = solve(part);
  const own: THREE.BufferGeometry[] = [];
  for (const m of solved.meshes.values()) for (const [mat, pt] of Object.entries(m.parts) as [MatName, { pos: number[]; uv: number[] }][]) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pt.pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(pt.uv, 2));
    geo.computeVertexNormals();
    own.push(geo);
    g.add(new THREE.Mesh(geo, getMaterial(mat)));
  }
  for (const [, parts] of solved.assets) for (const pa of parts) {
    for (const piece of getAsset(pa.kind, pa.name) ?? []) {
      const c = new THREE.Mesh(piece.geometry, piece.material);
      c.position.set(...pa.pos); c.rotation.z = (pa.rotZ * Math.PI) / 180;
      g.add(c);
    }
  }
  // 机关、木制件、钢轨、护栏：直接借场景里现成的网格（共用几何体，不释放）
  for (const id of ids) {
    const e = doc.elems[id];
    if (!e || e.kind === 'box' || e.kind === 'piece' || e.kind === 'zone' || (e.kind === 'rail' && e.road)) continue;
    for (const grp of elemGroups.get(id) ?? []) g.add(grp.clone());
  }
  const url = g.children.length ? renderThumb(g, true) : '';
  for (const geo of own) geo.dispose();
  return url;
}
function deleteBlueprint(bp: Blueprint) {
  const { box, close } = openModal(`<h3>删除蓝图</h3><p></p><div class="row"><button data-r="0">取消</button><button data-r="1" class="danger">删除</button></div>`, '');
  box.querySelector('p')!.textContent = `删除蓝图「${bp.name}」？删除后不能恢复，已经放进地图里的不受影响。`;
  box.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button');
    if (!b) return;
    close();
    if (b.dataset.r !== '1') return;
    blueprints = blueprints.filter((x) => x !== bp);
    saveBlueprints();
    const t = `bp:${bp.id}`;
    prefs.fav = prefs.fav.filter((x) => x !== t); prefs.recent = prefs.recent.filter((x) => x !== t); savePrefs();
    BP_TAB.items = bpItems();
    renderLib();
    flash(`已删除蓝图「${bp.name}」`);
  });
}
function renameBlueprint(bp: Blueprint) {
  const { box, close } = openModal('<h3>蓝图改名</h3><input type="text" maxlength="40" spellcheck="false"><div class="row"><button data-r="0">取消</button><button data-r="1" class="primary">确定</button></div>', 'bp-box');
  const input = box.querySelector('input')!;
  input.value = bp.name;
  input.select();
  const ok = () => { const n = input.value.trim(); close(); if (!n || n === bp.name) return; bp.name = n; saveBlueprints(); BP_TAB.items = bpItems(); renderLib(); };
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.isComposing) ok(); });
  box.addEventListener('click', (e) => { const b = (e.target as Element).closest<HTMLButtonElement>('button'); if (!b) return; if (b.dataset.r === '1') ok(); else close(); });
  input.focus();
}

function startPlace(type: string) {
  if (type === 'start' && startsOf(Object.values(doc.elems)).length) flash('已经有起点了：这次只放起点的盘点路面，不带四火和重生点');
  // 死亡区正隐藏着：放下去也看不到，提醒一下，顶栏的「死亡区」按钮闪几下
  if (type === 'istop' && !istopOn) {
    flash('隐形挡块当前是隐藏的，放下后看不到——在顶栏的「显示」里打开', true);
    viewAttn();
  }
  if (type === 'zone' && !zonesOn) {
    flash('死亡区当前是隐藏的，放下后看不到——在顶栏的「显示」里打开', true);
    viewAttn();
  }

  if (!skyOn && type.startsWith('asset:') && assetInfo(type.slice(6))?.sky) {
    flash('云层当前是隐藏的，放下后看不到——在顶栏的「显示」里打开', true);
    viewAttn();
  }
  drag = { t: 'place', ids: null, type, moved: false, rotOff: 0 };
  document.body.classList.add('placing');
}
/**
 * 拖素材进场景时的落点：鼠标下的东西（不算云层、死亡区这种铺在很低处的一大片，也不算远得离谱的）；
 * 悬空时放在鼠标方向上、离相机和环绕中心一样远的地方，镜头多高都在眼前、大小一样
 */
function placeHit(e: { clientX: number; clientY: number }, ids: Set<number>): { h: { id: number; p: THREE.Vector3 } | null; p: THREE.Vector3 } {
  const focus = camera.position.distanceTo(controls.target);
  const noLand = new Set([...ids, ...Object.values(doc.elems).filter((x) => x.kind === 'zone' || isSky(x)).map((x) => x.id)]);
  let h = pick(e, noLand);
  if (h && h.p.distanceTo(camera.position) > focus * 3) h = null;
  if (h) return { h, p: h.p };
  setRay(e);
  return { h: null, p: ray.ray.at(focus, new THREE.Vector3()) };
}
function placeMove(e: PointerEvent) {
  if (drag?.t !== 'place') return;
  const over = document.elementFromPoint(e.clientX, e.clientY) === el;
  if (!over) return;
  // 触摸屏：卡片真的拖进视图了，素材库收起来，整个视图都能放（轻点卡片放到视图中心时不收）
  if (!drag.moved && phoneUI && !prefs.folded) toggleFold();
  drag.moved = true;
  if (drag.ids === null) {
    snapshot();
    noteUsed(drag.type);
    const es = newElems(drag.type);
    if (!es.length) { undo.pop(); document.body.classList.remove('placing'); drag = null; return; }
    for (const n of es) doc.elems[n.id] = n;
    drag.ids = es.map((n) => n.id);
    drag.orig = origOf(drag.ids);
    if (drag.type.startsWith('bp:')) drag.bpBase = new Map(drag.orig);
    sel = new Set(drag.ids);
  }
  const ids = new Set(drag.ids);
  const orig = drag.orig!;
  if (drag.bpBase) { placeBlueprintMove(drag as Extract<Drag, { t: 'place' }> & { ids: number[] }, e, ids); return; }
  // 鼠标下的路面顶面（或地面）
  // 鼠标下的路面：按每块平路面的顶面平面求交（不看网格，凹槽里被底座挖掉的洞也算在路面上）
  let h: { id: number; p: THREE.Vector3 } | null = placeHit(e, ids).h;
  setRay(e);
  let top: { id: number; p: THREE.Vector3; d: number } | null = null;
  for (const x of Object.values(doc.elems)) {
    if (x.kind !== 'box' || x.slope || x.q || ids.has(x.id)) continue;
    const q = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -x.z), new THREE.Vector3());
    const lq = q && toLocal(x, [q.x, q.y, q.z]);
    if (!q || !lq || lq[0] < x.x || lq[0] > x.x + x.sx || lq[1] < x.y || lq[1] > x.y + x.sy) continue;
    const d = q.distanceTo(camera.position);
    if (!top || d < top.d) top = { id: x.id, p: q, d };
  }
  if (top && (!h || top.d <= h.p.distanceTo(camera.position) + 0.01)) h = { id: top.id, p: top.p };
  const p = h?.p ?? placeHit(e, ids).p;
  // 机关按鼠标下那条路的方向摆（沿路）；栅栏横跨路面；拖动中按 R 再转 90°
  const under = h ? doc.elems[h.id] : null;
  for (const [id, js] of orig) {
    const o = JSON.parse(js) as Elem;
    if (drag.type === 'start' || drag.type === 'check') break;
    if (o.kind !== 'obj' && o.kind !== 'rail' && o.kind !== 'asset') continue;
    // 顺着鼠标下那块路面摆（转过的路面上也是顺着路）
    const axis = under?.kind === 'box' ? (under.slope ? under.slope.axis : under.sx >= under.sy ? 0 : 1) : 0;
    const frame = under?.kind === 'box' && !under.q ? under.ang : undefined;
    if (o.kind === 'rail') o.heading = ((axis + drag.rotOff) % 4) * 90 + (frame ?? 0);
    else { o.rot = ((axis + (o.kind === 'obj' && o.type === 'P_Modul_01' ? 1 : 0) + drag.rotOff) % 4) as Dir; o.ang = frame; }
    orig.set(id, JSON.stringify(o));
  }
  restore(orig);
  const sr = doc.elems[drag.ids[0]];
  if (sr.kind === 'rail' && sr.side && under?.kind === 'box' && !under.q && !under.slope) {
    // 侧轨：贴住鼠标下那块路面离鼠标最近的那条边——下轨嵌在棱角里（外接正方形靠上轨的顶点在棱角上），顺着这条边，上轨偏向路外
    const f = footprint(under);
    const lp = toLocal(under, [p.x, p.y, p.z]);
    const ds = [f.x1 - lp[0], f.y1 - lp[1], lp[0] - f.x0, lp[1] - f.y0];
    const d = ds.indexOf(Math.min(...ds)) as Dir;
    const n = [DX[d], DY[d]], tdir = [-n[1], n[0]];
    const len = sr.pieces[0].len;
    const along = d % 2 === 0 ? lp[1] : lp[0];
    const lo = d % 2 === 0 ? f.y0 : f.x0, hi = d % 2 === 0 ? f.y1 : f.x1;
    // 起点：鼠标所在位置往回半段，夹在这条边的范围里（边比侧轨短时从边的一头开始）
    let t0 = along - (tdir[d % 2 === 0 ? 1 : 0] * len) / 2;
    const tMin = tdir[d % 2 === 0 ? 1 : 0] > 0 ? lo : lo + len, tMax = tdir[d % 2 === 0 ? 1 : 0] > 0 ? hi - len : hi;
    t0 = tMin <= tMax ? Math.min(Math.max(t0, tMin), tMax) : tMin;
    // 靠近这条边的两头时对齐到头
    if (Math.abs(t0 - tMin) < 1) t0 = tMin;
    else if (Math.abs(t0 - tMax) < 1) t0 = tMax;
    const edge = [f.x1, f.y1, f.x0, f.y0][d] - RAIL_RADIUS * (d < 2 ? 1 : -1);
    const local: P3 = d % 2 === 0 ? [edge, t0, under.z - RAIL_RADIUS] : [t0, edge, under.z - RAIL_RADIUS];
    const w = toWorld(under, local);
    const hdg = (Math.atan2(tdir[1], tdir[0]) * 180) / Math.PI + (under.ang ?? 0);
    // 上轨偏向路外：路外是 n，路径左侧是 tdir 转 90°
    const left = [-tdir[1], tdir[0]];
    const o = JSON.parse(orig.get(sr.id)!) as RailElem;
    Object.assign(o, { x: w[0], y: w[1], z: w[2], heading: ((hdg % 360) + 360) % 360, side: { ...o.side!, dir: left[0] * n[0] + left[1] * n[1] > 0 ? 1 : -1 } });
    doc.elems[sr.id] = o;
    anim = null;
    snapTarget = null;
    dragInfo = '侧轨贴住路边';
    rebuildWanted = true;
    return;
  }
  const hd = handleOf(doc.elems[drag.ids[0]]);
  // 变球器 / 风扇拖到凹路、细边框凹路上：底座顶面直接放到下沉 0.7 的槽底，嵌进凹槽
  const first = doc.elems[drag.ids[0]];
  let pz = p.z;
  if (first.kind === 'obj' && baseSpec(first.type)?.kind !== 'fence' && baseSpec(first.type) && under?.kind === 'box' && under.style !== 'normal' && !under.slope) pz = under.z - SINK_DEPTH;
  let raw: V3 = [p.x - hd[0], p.y - hd[1], pz - hd[2]];
  const snapIds = alignIds(ids);
  if (gridOn) { const b = boundsOf(doc, snapIds); raw = [snapG(b.x0 + raw[0]) - b.x0, snapG(b.y0 + raw[1]) - b.y0, raw[2]]; }
  // 自动吸附：新元素的顶点 / 边中点靠近别的元素的顶点、边中点或边就吸过去（磁吸，松手对准）
  moveSel(orig, raw);
  let best: { from: P3; to: P3; d: number; kind: 'v' | 'm' | 'e' } | null = null;
  if (vHeld) {
    // 按住 V：新元素上离鼠标最近的吸附点，吸到鼠标下的顶点 / 边中点 / 边上（不限高度，和移动时的 V 一样）
    const at = new THREE.Vector2(e.clientX, e.clientY);
    let from: P3 | null = null, fd = Infinity;
    for (const id of snapIds) { const f = feats(doc.elems[id]); for (const v of [...f.verts, ...f.mids]) { const dd = toScreen(v).distanceTo(at); if (dd < fd) { fd = dd; from = v; } } }
    const t = findTarget(e.clientX, e.clientY, ids, 16);
    if (from && t) best = { from, to: t.p, d: t.d, kind: t.kind };
  } else for (const id of snapIds) {
    const f = feats(doc.elems[id]);
    for (const v of [...f.verts, ...f.mids]) {
      const s = toScreen(v);
      const t = findTarget(s.x, s.y, ids, 16);
      // 落在路面上时只吸差不多一样高的点：屏幕上挨着的点可能在路面底下（侧面、底边），吸过去会把东西埋进路里；悬空时不限
      if (t && h && Math.abs(t.p[2] - v[2]) > 1) continue;
      if (t && (!best || t.d < best.d)) best = { from: v, to: t.p, d: t.d, kind: t.kind };
    }
  }
  const snap: V3 | null = best ? [raw[0] + best.to[0] - best.from[0], raw[1] + best.to[1] - best.from[1], raw[2] + best.to[2] - best.from[2]] : null;
  if (anim?.applied) moveSel(orig, anim.applied as V3); // 上面为了找吸附点临时挪过，先放回文档里的最终位置
  drive(raw, snap, (v) => moveSel(orig, v as V3), raw, { ids });
  snapTarget = best ? { p: best.to, kind: best.kind } : null;
}
function placeEnd(e: PointerEvent) {
  if (drag?.t !== 'place') return;
  const over = document.elementFromPoint(e.clientX, e.clientY) === el;
  document.body.classList.remove('placing');
  if (!drag.moved && !over && !drag.touch) {
    // 点击按钮：放到视图中心（手指按住又松开不算）
    snapshot();
    noteUsed(drag.type);
    const es = newElems(drag.type);
    for (const n of es) doc.elems[n.id] = n;
    const ids = es.map((n) => n.id);
    const b = boundsOf(doc, ids);
    const g = (v: number) => (gridOn ? snapG(v) : v);
    for (const id of ids) translateElem(doc.elems[id], [g(controls.target.x - (b.x1 - b.x0) / 2) - b.x0, g(controls.target.y - (b.y1 - b.y0) / 2) - b.y0, controls.target.z]);
    sel = new Set(ids);
  } else if (drag.ids !== null && !over) { for (const id of drag.ids) delete doc.elems[id]; undo.pop(); sel.clear(); }
  // 放了小节盘点：顶栏的小节切到它激活的那个小节
  const placed = drag.ids?.map((id) => doc.elems[id]).find((x) => (x?.kind === 'piece' && x.type === 'check') || (x?.kind === 'obj' && x.type === CHECK_FLAMES));
  if (placed) placeSector = sectorOfCheck(placed.id);
  anim = null; snapping = false;
  drag = null; snapTarget = null;
  rebuild();
}
// ---------------- 素材库（侧边，可左可右；分标签） ----------------

/** 素材库里的一项：type 是 newElems 认的类型名 */
interface LibItem { type: string; label: string; hint: string; icon?: string }
const svgThumb = (body: string) => `<svg viewBox="0 0 64 64">${body}</svg>`;
// 路面 / 素材件 / 钢轨的简图（等轴测的小方块），机关和装饰用模型渲染的预览图
const ROAD_TOP = '#c9b48a', ROAD_SIDE = '#8a7558', SINK = '#9c8665', RAIL = '#aab4c2';
const slab = (top: string, inner?: string) => svgThumb(`<path d="M8 30 L32 18 L56 30 L32 42 Z" fill="${top}"/><path d="M8 30 L32 42 L32 52 L8 40 Z" fill="${ROAD_SIDE}"/><path d="M56 30 L32 42 L32 52 L56 40 Z" fill="#76634a"/>${inner ?? ''}`);
/** 道具：分数球、生命球、箱子、道具球 */
const PROP_TYPES = new Set(['P_Extra_Point', 'P_Extra_Life', 'P_Box', 'P_Ball_Paper', 'P_Ball_Stone', 'P_Ball_Wood']);
const ISTOP_ICON = svgThumb('<path d="M32 10 L54 22 L54 44 L32 56 L10 44 L10 22 Z" fill="rgba(168,96,255,0.28)" stroke="#c08cff" stroke-width="2" stroke-linejoin="round"/><path d="M10 22 L32 34 L54 22 M32 34 V56" fill="none" stroke="#c08cff" stroke-width="1.6" opacity="0.8"/>');
const ZONE_ICON = svgThumb('<path d="M32 10 L54 22 L54 44 L32 56 L10 44 L10 22 Z" fill="rgba(255,64,64,0.28)" stroke="#ff6a6a" stroke-width="2" stroke-linejoin="round"/><path d="M10 22 L32 34 L54 22 M32 34 V56" fill="none" stroke="#ff6a6a" stroke-width="1.6" opacity="0.8"/><path d="M26 39 l12 7 M38 39 l-12 7" stroke="#ff8a8a" stroke-width="2.4" stroke-linecap="round"/>');
/** 资产库里的特殊路面：tab 指定了放在哪个标签（特殊路块、旋转门放路面，交叉轨放钢轨），其余（木制件）在「木制」 */
function assetItems(tab?: 'road' | 'rail' | 'deco'): LibItem[] {
  return ASSET_INFO.filter((a) => a.tab === tab).map((a) => ({
    type: `asset:${a.name}`, label: a.label,
    hint: `${a.group === 'wood' ? '木制' : tab === 'rail' ? '钢轨' : tab === 'deco' ? '装饰' : '特殊路块'} · ${a.name}${a.tile ? ' · Ctrl 拖可接长 / 截断' : a.stretch ? ' · Ctrl 拖可拉伸' : ''}`,
  }));
}
// ---------------- 蓝图：把选中的一组东西存进素材库，以后像素材一样拖出来放（存在这台电脑的浏览器里，所有地图共用） ----------------
interface Blueprint { id: string; name: string; elems: Elem[]; thumb: string; t: number; /** 用到的导入模型 */ models?: Record<string, CustomModel> }
const BP_STORE = 'bvm.box.blueprints';
let blueprints: Blueprint[] = (() => { try { const v = JSON.parse(localStorage.getItem(BP_STORE) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })();
for (const b of blueprints) registerModels(b.models);
function saveBlueprints(): boolean {
  try { localStorage.setItem(BP_STORE, JSON.stringify(blueprints)); return true; } catch { flash('浏览器的存储空间满了，蓝图没存上：删掉几个不用的蓝图再试', true); return false; }
}
const bpOf = (type: string) => (type.startsWith('bp:') ? blueprints.find((b) => b.id === type.slice(3)) ?? null : null);
// ---------------- 导入模型：文件 → 导入模型，或者把模型文件拖进窗口；直接放进地图（一个物体一个元素） ----------------
/** 导入一个或几个模型文件（其余的是 .mtl、贴图这些附属文件） */
async function importModels(files: File[]) {
  const mains = files.filter((f) => isModelFile(f.name));
  const side = files.filter((f) => !isModelFile(f.name));
  if (!mains.length) {
    const names = files.map((f) => f.name).join('、');
    fileError(names, side.length ? '图片、.mtl、.bin 不能单独导入：它们是模型用到的贴图和材质，要和模型文件（.glb .gltf .fbx .obj .nmo .cmo）一起多选（按住 Ctrl 点选）或一起拖进来' : '不支持这种文件：能导入的模型是 .glb .gltf .fbx .obj .nmo .cmo');
    return;
  }
  for (const f of mains) await importOne(f, side);
}
function importOne(f: File, side: File[]): Promise<void> {
  return new Promise((done) => {
    const { box, close: close0 } = openModal('<h3>导入模型</h3><p class="mi-file"></p><div class="mi-info">正在读取…</div><ul class="mi-notes"></ul><div class="row"><button data-r="0">取消</button><button data-r="1" class="primary" disabled>导入</button></div>', 'model-box');
    const close = () => { close0(); done(); };
    box.querySelector('.mi-file')!.textContent = f.name;
    const info = box.querySelector<HTMLElement>('.mi-info')!, notes = box.querySelector<HTMLElement>('.mi-notes')!;
    const ok = box.querySelector<HTMLButtonElement>('[data-r="1"]')!;
    box.querySelector('[data-r="0"]')!.addEventListener('click', close);
    let res: ImportResult | null = null;
    const show = () => {
      if (!res) return;
      const b = importBounds(res);
      const d = [0, 1, 2].map((i) => (Number.isFinite(b.max[i] - b.min[i]) ? (b.max[i] - b.min[i]).toFixed(1) : '0'));
      const machines = res.elems.filter((e) => e.kind === 'obj').length, zones = res.elems.filter((e) => e.kind === 'zone').length;
      const what = [`${res.objects.length} 个物体`, machines ? `${machines} 个机关` : '', zones ? `${zones} 个死亡区` : ''].filter(Boolean).join('、');
      info.textContent = `${what} · ${importTris(res)} 个三角形 · 范围 ${d[0]} × ${d[1]} × ${d[2]}（一格路宽 5）`;
    };
    importModelFile(f, side).then((r) => {
      res = r;
      notes.innerHTML = r.notes.map((n) => `<li>${escHtml(n)}</li>`).join('');
      show();
      ok.disabled = false;
      ok.focus();
    }, (err) => {
      box.classList.add('mi-fail');
      info.textContent = `导入失败：${(err as Error).message}`;
      ok.remove();
      box.querySelector<HTMLButtonElement>('[data-r="0"]')!.textContent = '知道了';
    });
    ok.addEventListener('click', () => {
      if (!res) return;
      close();
      if (drag) return;
      exitGuard(); clearModes();
      // 建模软件的模型：几个物体绑成一组，一起拖；NMO 关卡里的东西各自独立
      const src = buildImport(res, 1, res.absolute || res.objects.length + res.elems.length < 2 ? undefined : 1);
      if (!src.length) { flash('文件里没有能放进地图的东西', true); return; }
      snapshot();
      const ids = pasteElems(doc, src);
      sel = new Set(ids);
      if (res.absolute) {
        rebuild();
        frameSelection();
        flash(`已导入「${res.label}」：${ids.length} 个元素，按文件里的位置放好了`);
        return;
      }
      // 和粘贴一样：放到视图中间，跟着鼠标走，左键放下、右键取消
      const r = el.getBoundingClientRect(), at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      const b = boundsOf(doc, ids);
      const p = planeHit(at, new THREE.Plane(new THREE.Vector3(0, 0, 1), 0));
      if (p) for (const id of ids) translateElem(doc.elems[id], [p.x - (b.x0 + b.x1) / 2, p.y - (b.y0 + b.y1) / 2, -b.z0]);
      rebuild();
      startGrab(at, true);
      flash(`已导入「${res.label}」（${ids.length} 个元素）：移动鼠标，左键放下，右键 / Esc 取消`);
    });
  });
}
const bpItems = (): LibItem[] => blueprints.map((b) => ({ type: `bp:${b.id}`, label: b.name, hint: `蓝图 · ${b.elems.length} 个元素 · 拖动中 R 转 90° · 左上角改名、删除` }));

/** 「常用」标签：收藏的（星标）在前，最近放过的在后 */
const FAV_TAB = 'fav', RECENT_MAX = 12;
function favItems(): LibItem[] {
  const all = new Map(LIB.flatMap((g) => g.items).map((it) => [it.type, it]));
  return [...prefs.fav, ...prefs.recent.filter((t) => !prefs.fav.includes(t))].map((t) => all.get(t)).filter((it): it is LibItem => !!it);
}
/** 放下了一个素材：记到「最近用过」的最前面 */
function noteUsed(type: string) {
  if (prefs.recent[0] === type) return;
  prefs.recent = [type, ...prefs.recent.filter((t) => t !== type)].slice(0, RECENT_MAX);
  savePrefs();
  if (prefs.tab === FAV_TAB && !libSearch.value) renderLib();
}
const LIB: { id: string; label: string; items: LibItem[] }[] = [
  {
    id: 'road', label: '路面', items: [
      { type: 'normal', label: '平路', hint: 'Ctrl 拖改尺寸，拖侧面下半截改厚度，Alt 拖一头做坡', icon: slab(ROAD_TOP, '<path d="M14 30 L32 21 L50 30 L32 39 Z" fill="#d8c8a2"/>') },
      { type: 'sink', label: '凹路', hint: '凹槽路面', icon: slab(ROAD_TOP, `<path d="M16 30 L32 22 L48 30 L32 38 Z" fill="${SINK}"/>`) },
      { type: 'road-arc', label: '弧形路面', hint: '属性里调半径和角度，360° 是圆环', icon: svgThumb(`<path d="M12 52 A40 40 0 0 1 52 12" stroke="${ROAD_TOP}" stroke-width="14" fill="none" stroke-linecap="butt"/><path d="M12 52 A40 40 0 0 1 52 12" stroke="#8a7558" stroke-width="1.5" fill="none"/>`) },
      { type: 'road-spline', label: '曲线路面', hint: '选中后拖控制点和手柄改形状，端头吸到路面边上自动接上', icon: svgThumb(`<path d="M10 50 C26 50 22 18 54 14" stroke="${ROAD_TOP}" stroke-width="14" fill="none" stroke-linecap="butt"/><path d="M10 50 C26 50 22 18 54 14" stroke="#8a7558" stroke-width="1.5" fill="none"/>`) },
      { type: 'ribbon', label: '细边框凹路', hint: '细边框凹槽平台', icon: slab(ROAD_TOP, '<path d="M12 30 L32 20 L52 30 L32 40 Z" fill="#b29d79"/>') },
      { type: 'transition', label: '平凹转换', hint: '长 5，一头平路一头凹路', icon: slab(ROAD_TOP, `<path d="M20 36 L44 24 L50 27 L26 39 Z" fill="${SINK}"/>`) },
      { type: 'transition-narrow', label: '窄转换', hint: '长 2.5，凹路接细边框平台', icon: slab(ROAD_TOP, `<path d="M26 33 L44 24 L48 26 L30 35 Z" fill="${SINK}"/>`) },
      ...assetItems('road'),
    ],
  },
  {
    id: 'rail', label: '钢轨', items: [
      { type: 'rail', label: '直轨', hint: 'Ctrl 拖改长度，Alt 拖做坡', icon: svgThumb(`<path d="M8 40 L48 20 M16 44 L56 24" stroke="${RAIL}" stroke-width="4" stroke-linecap="round"/>`) },
      { type: 'rail-curve', label: '弯轨', hint: '属性里调半径、角度', icon: svgThumb(`<path d="M10 46 Q10 18 40 14 M18 50 Q18 26 46 22" stroke="${RAIL}" stroke-width="4" fill="none" stroke-linecap="round"/>`) },
      { type: 'rail-spiral', label: '螺旋', hint: '属性里调圈数、半径', icon: svgThumb(`<path d="M32 52 C10 50 10 36 32 36 C54 36 54 22 32 22 C14 22 14 12 32 10" stroke="${RAIL}" stroke-width="4" fill="none" stroke-linecap="round"/>`) },
      { type: 'rail-spline', label: '曲线钢轨', hint: '选中后拖控制点和手柄改形状', icon: svgThumb(`<path d="M8 48 C24 48 20 16 36 16 S48 30 56 18" stroke="${RAIL}" stroke-width="4" fill="none" stroke-linecap="round"/><circle cx="8" cy="48" r="4" fill="#5b8def"/><circle cx="56" cy="18" r="4" fill="#5b8def"/>`) },
      { type: 'side-rail', label: '侧轨', hint: '两根成角度的钢轨，拖到路面上会贴住最近的路边；属性里可以让上轨两头弯下去固定在路边', icon: svgThumb(`<path d="M8 46 L48 26" stroke="${RAIL}" stroke-width="4" stroke-linecap="round"/><path d="M14 30 L54 10" stroke="${RAIL}" stroke-width="4" stroke-linecap="round"/>`) },
      { type: 'side-spiral', label: '螺旋侧轨', hint: '单轨螺旋，层间距固定 3.6', icon: svgThumb(`<path d="M32 50 C12 48 12 38 32 38 C52 38 52 28 32 28 C14 28 14 18 32 16" stroke="${RAIL}" stroke-width="4" fill="none" stroke-linecap="round"/>`) },
      ...assetItems('rail'),
    ],
  },
  { id: 'wood', label: '木制', items: assetItems() },
  {
    id: 'module', label: '机关', items: [
      { type: 'start', label: '起点', hint: '四火，全图一个', icon: svgThumb('<ellipse cx="32" cy="34" rx="22" ry="12" fill="#a99a86"/><ellipse cx="32" cy="32" rx="14" ry="7" fill="#e3a35a"/><path d="M28 30 L32 10 L36 30 Z" fill="#f0b46e"/>') },
      { type: 'check', label: '小节', hint: '两火，按放置顺序编小节号', icon: svgThumb('<ellipse cx="32" cy="34" rx="20" ry="11" fill="#a99a86"/><ellipse cx="32" cy="32" rx="12" ry="6" fill="#e3a35a"/><path d="M14 32 L18 14 L22 32 Z M42 32 L46 14 L50 32 Z" fill="#f0b46e"/>') },
      ...OBJ_TYPES.filter((t) => t.cat === 'module' && !PROP_TYPES.has(t.type) && !t.part).map((t) => ({ type: `obj:${t.type}`, label: t.label, hint: `${t.type}${baseSpec(t.type) ? ' · 自带专属路块' : ''}` })),
      { type: 'zone', label: '死亡区', hint: '球碰到就死 · 导出时自动隐藏（DepthTestCubes）', icon: ZONE_ICON },
      { type: 'istop', label: '隐形挡块', hint: '看不见的挡板，挡住球 · 导出时自动隐藏，只归挡块组（Phys_FloorStopper），没有撞击声', icon: ISTOP_ICON },
    ],
  },
  { id: 'prop', label: '道具', items: OBJ_TYPES.filter((t) => PROP_TYPES.has(t.type)).map((t) => ({ type: `obj:${t.type}`, label: t.label, hint: `${t.type}${baseSpec(t.type) ? ' · 自带专属路块' : ''}` })) },
  { id: 'deco', label: '装饰', items: [...OBJ_TYPES.filter((t) => t.cat === 'deco').map((t) => ({ type: `obj:${t.type}`, label: t.label, hint: t.type })), ...assetItems('deco')] },
  { id: 'bp', label: '蓝图', items: bpItems() },
];
const BP_TAB = LIB[LIB.length - 1];
/** 素材卡片悬停时按 F1 跳到哪一节教程 */
function helpOf(type: string): string {
  if (type.startsWith('bp:')) return '1.6';
  if (type === 'zone' || type === 'istop') return '2.5';
  if (type.startsWith('rail') || type.startsWith('side-') || /^asset:(Rail|Monorail)/.test(type)) return '2.2';
  if (type === 'start' || type === 'check' || type.startsWith('obj:')) return objType(type.slice(4))?.cat === 'deco' ? '2.4' : '2.3';
  if (type.startsWith('asset:') && assetInfo(type.slice(6))?.tab === 'deco') return '2.4';
  return '2.1';
}
const palette = document.getElementById('palette')!;
palette.innerHTML = `
  <div class="lib-head">
    <span class="title">素材库</span>
    <span class="lib-dock">
      <button data-dock="left" title="停靠在左边"><svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5" /><path class="fill" d="M3 4h3.5v8H3z" /></svg></button>
      <button data-dock="bottom" title="停靠在底部"><svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5" /><path class="fill" d="M3 8.5h10V12H3z" /></svg></button>
      <button data-dock="right" title="停靠在右边"><svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5" /><path class="fill" d="M9.5 4H13v8H9.5z" /></svg></button>
    </span>
    <button class="fold" id="lib-fold" title="收起 / 展开"><svg viewBox="0 0 16 16"><path d="M6 4l4 4-4 4" /></svg></button>
  </div>
  <div class="lib-tabs"><button data-tab="${FAV_TAB}" title="常用：收藏的和最近放过的素材">常用<small>0</small></button>${LIB.map((g) => `<button data-tab="${g.id}">${g.label}<small>${g.items.length}</small></button>`).join('')}</div>
  <div class="lib-search"><input type="search" placeholder="搜索名称或代号…" /></div>
  <div class="lib-body"><div class="lib-grid"></div><div class="lib-empty" hidden>没有匹配的素材</div></div>
  <div class="lib-foot">按住卡片拖到场景里放下（拖动中 R 旋转、右键取消）· 点一下放到视图中心</div>`;
const libGrid = palette.querySelector<HTMLElement>('.lib-grid')!;
const libEmpty = palette.querySelector<HTMLElement>('.lib-empty')!;
const libSearch = palette.querySelector<HTMLInputElement>('.lib-search input')!;
/** 卡片说明里写的 Ctrl、Alt 换成现在的按键 */
const keyHint = (t: string) => t.replace(/\bCtrl\b/g, keyText('hold.stretch')).replace(/\bAlt\b/g, keyText('hold.slope'));
function renderLib() {
  const q = libSearch.value.trim().toLowerCase();
  // 搜索时跨所有标签找；不搜索时只显示当前标签
  const fav = !q && prefs.tab === FAV_TAB;
  const items = q ? LIB.flatMap((g) => g.items).filter((it) => `${it.label} ${it.hint}`.toLowerCase().includes(q)) : fav ? favItems() : (LIB.find((g) => g.id === prefs.tab) ?? LIB[0]).items;
  palette.querySelectorAll<HTMLButtonElement>('.lib-tabs button').forEach((b) => {
    b.classList.toggle('on', !q && b.dataset.tab === prefs.tab);
    if (b.dataset.tab === FAV_TAB) b.querySelector('small')!.textContent = String(favItems().length);
    else if (b.dataset.tab === BP_TAB.id) b.querySelector('small')!.textContent = String(BP_TAB.items.length);
  });
  const stars = new Set(prefs.fav);
  // 「常用」里先是收藏的，后面是最近放过的；两段之间隔一下
  const nFav = fav ? items.filter((it) => stars.has(it.type)).length : 0;
  libGrid.innerHTML = items.map((it, i) => `${fav && i === nFav && nFav > 0 ? '<div class="lib-sep">最近用过</div>' : ''}<div class="lib-card" data-type="${it.type}" data-help="${helpOf(it.type)}" title="${it.label}
${keyHint(it.hint)}"><div class="thumb">${it.icon ?? ''}</div><span>${it.label}</span><button type="button" class="lib-star${stars.has(it.type) ? ' on' : ''}" data-star title="${stars.has(it.type) ? '取消收藏' : '收藏：放进「常用」'}"><svg viewBox="0 0 16 16"><path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z" /></svg></button>${it.type.startsWith('bp:') ? '<button type="button" class="lib-del" data-bp-del title="删除这个蓝图"><svg viewBox="0 0 16 16"><path d="M3 4.5h10 M6 4.5V3h4v1.5 M4.5 4.5l.7 9h5.6l.7-9" /></svg></button><button type="button" class="lib-ren" data-bp-ren title="改名"><svg viewBox="0 0 16 16"><path d="M3 13l.6-2.8L10.8 3 13 5.2l-7.2 7.2z M9.4 4.4l2.2 2.2" /></svg></button>' : ''}</div>`).join('');
  libEmpty.textContent = fav ? '还没有常用的素材：放过的素材会出现在这里，点卡片右上角的星标可以收藏' : !q && prefs.tab === BP_TAB.id ? `还没有蓝图：选中一组东西，按 ${keyText('blueprint')} 或点选择条上的「蓝图」存进来` : '没有匹配的素材';
  libEmpty.hidden = items.length > 0;
  fillThumbs();
}
function fillThumbs() {
  for (const c of libGrid.querySelectorAll<HTMLElement>('.lib-card')) {
    const t = c.dataset.type!;
    const box = c.querySelector<HTMLElement>('.thumb')!;
    const url = t.startsWith('bp:') ? bpOf(t)?.thumb || null : ROAD_TYPES.has(t) || RAIL_TYPES.has(t) ? roadThumb(t) : t.startsWith('obj:') || t.startsWith('asset:') ? thumbnail(t.slice(t.indexOf(':') + 1), modelView ? 'model' : 'placeholder') : null;
    // 已经是这张图就不动（改 DOM 会打断鼠标悬停的提示）
    if (url && box.dataset.img !== url) { box.dataset.img = url; box.innerHTML = ''; box.style.setProperty('--img', `url(${url})`); box.classList.add('loaded'); }
  }
}
/** 路面类素材的预览：一块 5×5×5 的方块（窄转换长 2.5），曲线和弧形是刚放下时的形状，用求解器生成网格、真实的路面贴图渲染；钢轨用真实的网格和材质 */
const ROAD_TYPES = new Set(['normal', 'sink', 'ribbon', 'transition', 'transition-narrow', 'road-arc', 'road-spline']);
const RAIL_TYPES = new Set(['rail', 'rail-curve', 'rail-spiral', 'rail-spline', 'side-rail', 'side-spiral']);
/** 素材刚放下时的样子（只用来画预览，不占地图的编号） */
function previewElem(type: string): Elem {
  const next = doc.nextId, [e] = newElems(type);
  doc.nextId = next;
  e.id = 1;
  return e;
}
const roadThumbCache = new Map<string, string>();
let roadTexReady = false;
floorTexturesReady().then(() => { roadTexReady = true; fillThumbs(); });
function roadThumb(type: string): string | null {
  const hit = roadThumbCache.get(type);
  if (hit) return hit;
  if (!roadTexReady) return null;
  const g = new THREE.Group();
  if (RAIL_TYPES.has(type)) {
    const rm = buildRail(previewElem(type) as RailElem, mapSettings().guardPostDepth);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(rm.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(rm.nrm, 3));
    g.add(new THREE.Mesh(geo, getRailMaterial()));
  }
  const e: Elem | null = RAIL_TYPES.has(type) ? null : type.startsWith('road-') ? previewElem(type) : type === 'transition' || type === 'transition-narrow'
    ? { id: 1, kind: 'piece', type, x: 0, y: 0, z: 0, rot: 0 }
    : { id: 1, kind: 'box', x: -2.5, y: -2.5, z: 0, sx: 5, sy: 5, depth: 5, style: type as Style };
  if (e) for (const m of solve({ elems: { 1: e }, nextId: 2 }).meshes.values()) {
    for (const [mat, part] of Object.entries(m.parts) as [MatName, { pos: number[]; uv: number[] }][]) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(part.pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(part.uv, 2));
      geo.computeVertexNormals();
      g.add(new THREE.Mesh(geo, getMaterial(mat)));
    }
  }
  const url = renderThumb(g, type === 'road-arc' || type === 'road-spline' || type === 'rail-curve' || type === 'rail-spline');
  g.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
  roadThumbCache.set(type, url);
  return url;
}
palette.querySelector('.lib-tabs')!.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('button[data-tab]');
  if (!b) return;
  prefs.tab = b.dataset.tab!; savePrefs();
  libSearch.value = '';
  renderLib();
});
libSearch.addEventListener('input', renderLib);
libGrid.addEventListener('click', (e) => {
  const del = (e.target as Element).closest<HTMLElement>('[data-bp-del]');
  if (del) { const bp = bpOf(del.closest<HTMLElement>('.lib-card')?.dataset.type ?? ''); if (bp) deleteBlueprint(bp); return; }
  const ren = (e.target as Element).closest<HTMLElement>('[data-bp-ren]');
  if (ren) { const bp = bpOf(ren.closest<HTMLElement>('.lib-card')?.dataset.type ?? ''); if (bp) renameBlueprint(bp); return; }
  const st = (e.target as Element).closest<HTMLElement>('[data-star]'), type = st?.closest<HTMLElement>('.lib-card')?.dataset.type;
  if (!st || !type) return;
  prefs.fav = prefs.fav.includes(type) ? prefs.fav.filter((t) => t !== type) : [...prefs.fav, type];
  savePrefs();
  renderLib();
});
libGrid.addEventListener('pointerdown', (e) => {
  if ((e.target as Element).closest('[data-star], [data-bp-del], [data-bp-ren]')) return; // 点星标、删除不算拿起卡片
  const c = (e.target as Element).closest<HTMLElement>('.lib-card');
  if (!c || e.button !== 0) return;
  if (e.pointerType === 'touch') {
    const quiet = libFling !== 0; // 正在惯性滚动：这一下只是按停，不算点卡片
    cancelAnimationFrame(libFling); libFling = 0;
    cardPress = { id: e.pointerId, type: c.dataset.type!, x: e.clientX, y: e.clientY, timer: window.setTimeout(liftCard, CARD_HOLD_MS), quiet, scroll: null };
    return;
  }
  e.preventDefault();
  startPlace(c.dataset.type!);
});
// 手机上卡片要让位给滑动翻页：竖着滑是翻页，轻点什么都不放；按住一会儿，或者横着拖出来，才开始摆放。
// 滚动自己做（卡片是 touch-action: none）：交给浏览器的话，按住之后再竖着拖会被它抢去滚动，停靠在底部时就拖不上去了
const CARD_HOLD_MS = 300;
let cardPress: { id: number; type: string; x: number; y: number; timer: number; quiet: boolean; scroll: { top: number; y0: number; y: number; t: number; v: number } | null } | null = null;
let libFling = 0;
const libBody = palette.querySelector<HTMLElement>('.lib-body')!;
function liftCard() {
  if (!cardPress) return;
  clearTimeout(cardPress.timer);
  const { type } = cardPress;
  cardPress = null;
  if (drag) return;
  startPlace(type);
  const d = drag as Drag | null; // startPlace 刚设的，TS 看不出来
  if (d?.t === 'place') { d.touch = true; navigator.vibrate?.(12); }
}
function dropCardPress() { if (cardPress) { clearTimeout(cardPress.timer); cardPress = null; } }
/** 松手后接着滑一段，慢慢停下 */
function flingLib(v: number) {
  let last = performance.now();
  const step = (now: number) => {
    const dt = now - last;
    last = now;
    libBody.scrollTop += v * dt;
    v *= Math.pow(0.95, dt / 16);
    libFling = Math.abs(v) > 0.03 ? requestAnimationFrame(step) : 0;
  };
  libFling = requestAnimationFrame(step);
}
window.addEventListener('pointermove', (e) => {
  const p = cardPress;
  if (!p || e.pointerId !== p.id) return;
  if (!p.scroll) {
    const dx = Math.abs(e.clientX - p.x), dy = Math.abs(e.clientY - p.y);
    if (dx > 12 && dx > dy) { liftCard(); return; }
    if (dy <= 8) return;
    clearTimeout(p.timer);
    p.scroll = { top: libBody.scrollTop, y0: e.clientY, y: e.clientY, t: performance.now(), v: 0 };
    return;
  }
  const sc = p.scroll, now = performance.now(), dt = Math.max(1, now - sc.t);
  libBody.scrollTop = sc.top - (e.clientY - sc.y0);
  sc.v = sc.v * 0.6 + ((sc.y - e.clientY) / dt) * 0.4;
  sc.y = e.clientY; sc.t = now;
}, true);
window.addEventListener('pointerup', (e) => {
  const p = cardPress;
  if (!p || e.pointerId !== p.id) return;
  dropCardPress();
  if (p.scroll) { if (performance.now() - p.scroll.t < 80 && Math.abs(p.scroll.v) > 0.1) flingLib(p.scroll.v); }
  else if (!p.quiet) flash('按住卡片，或者横着拖出来，放到场景里');
}, true);
window.addEventListener('pointercancel', (e) => {
  if (e.pointerId === cardPress?.id) dropCardPress();
  if (e.pointerType === 'touch' && drag?.t === 'place' && drag.touch) placeEnd(e);
}, true);
libGrid.addEventListener('contextmenu', (e) => e.preventDefault());
/** 收起 / 展开：内容先淡出，大小缓动到位后再换内容淡入（见 app.css 的 .hiding / .narrow / .folded） */
const FOLD_MS = 200;
let foldSeq = 0;
function toggleFold() {
  const fold = !prefs.folded;
  prefs.folded = fold; savePrefs();
  const t = ++foldSeq;
  palette.classList.add('hiding');
  if (fold) palette.classList.add('narrow');
  else palette.classList.remove('folded', 'narrow');
  setTimeout(() => {
    if (t !== foldSeq) return; // 动画中途又点了一下，以后一次为准
    if (fold) palette.classList.add('folded');
    palette.classList.remove('hiding');
  }, FOLD_MS);
}
palette.querySelector('#lib-fold')!.addEventListener('click', (e) => { e.stopPropagation(); toggleFold(); });
// 收起时点哪里都能展开
palette.addEventListener('click', () => { if (palette.classList.contains('folded')) toggleFold(); });
palette.classList.toggle('folded', prefs.folded);
palette.classList.toggle('narrow', prefs.folded);
palette.querySelector<HTMLElement>('.lib-head .title')!.title = touchUI ? '竖着滑动翻页；按住卡片或横着拖出来，放到场景里' : '按住卡片拖到场景里放下（拖动中 R 旋转、右键取消），点一下放到视图中心';
// 拖素材库的内侧边缘改宽度（在底部时改高度），双击恢复默认
const libResize = document.createElement('div');
libResize.className = 'lib-resize';
libResize.title = '拖动改大小，双击恢复默认';
palette.appendChild(libResize);
function applyLibSize() {
  palette.style.setProperty('--lib-w', `${prefs.libW}px`);
  palette.style.setProperty('--lib-h', `${prefs.libH}px`);
}
libResize.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  libResize.setPointerCapture(e.pointerId);
  libResize.classList.add('on');
  document.body.classList.add('lib-resizing');
  document.body.classList.toggle('ns', prefs.side === 'bottom');
  const r = palette.getBoundingClientRect(), work = palette.parentElement!.getBoundingClientRect();
  const move = (ev: PointerEvent) => {
    if (prefs.side === 'bottom') prefs.libH = Math.round(Math.min(Math.max(r.bottom - ev.clientY, 120), work.height * 0.7));
    else prefs.libW = Math.round(Math.min(Math.max(prefs.side === 'right' ? r.right - ev.clientX : ev.clientX - r.left, 200), Math.min(640, work.width * 0.5)));
    applyLibSize();
  };
  const up = () => {
    libResize.classList.remove('on');
    document.body.classList.remove('lib-resizing', 'ns');
    libResize.removeEventListener('pointermove', move);
    savePrefs();
  };
  libResize.addEventListener('pointermove', move);
  libResize.addEventListener('pointerup', up, { once: true });
  libResize.addEventListener('pointercancel', up, { once: true });
});
libResize.addEventListener('dblclick', () => {
  if (prefs.side === 'bottom') prefs.libH = LIB_H; else prefs.libW = LIB_W;
  applyLibSize(); savePrefs();
});
applyLibSize();
setAssetLoadedCallback(fillThumbs);
setTextureLoadedCallback(fillThumbs);
/** 素材库在左边、右边还是底部：嵌在视图旁边。属性面板放在视图里素材库的另一边（素材库在底部时放左边） */
function applySide() {
  const work = document.getElementById('work')!;
  // 触摸屏横着拿时太矮，停靠底部按右边算
  const side = phoneUI && prefs.side === 'bottom' ? 'right' : prefs.side;
  work.classList.remove('dock-left', 'dock-right', 'dock-bottom');
  work.classList.add(`dock-${side}`);
  props.classList.toggle('right', side === 'left');
  palette.querySelectorAll<HTMLButtonElement>('.lib-dock button').forEach((b) => b.classList.toggle('on', b.dataset.dock === side));
}
// 标题栏上的停靠按钮：左 / 下 / 右
palette.querySelector('.lib-dock')!.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('button[data-dock]');
  if (!b) return;
  e.stopPropagation();
  b.blur();
  if (prefs.side === b.dataset.dock) return;
  prefs.side = b.dataset.dock as Prefs['side']; savePrefs();
  applySide();
});
applySide();
renderLib();
// 拖放中右键：取消。按住左键拖着卡片时再按右键，浏览器不发 pointerdown（同一个指针的第二个键只发 pointermove，
// button 是 2），所以两种都要接住
function cancelPlace(e: PointerEvent) {
  if (e.button !== 2 || drag?.t !== 'place') return;
  e.preventDefault(); e.stopPropagation();
  if (drag.ids) { for (const id of drag.ids) delete doc.elems[id]; undo.pop(); sel.clear(); }
  anim = null; snapping = false; drag = null; snapTarget = null;
  document.body.classList.remove('placing');
  rebuild();
}
window.addEventListener('pointerdown', cancelPlace, true);
window.addEventListener('pointermove', (e) => { if (e.button === 2 && e.buttons & 2) cancelPlace(e); }, true);

// ---------------- 切分 ----------------

function splitAt(e: { clientX: number; clientY: number }): { id: number; axis: 0 | 1; t: number } | null {
  const h = pick(e);
  const b = h && doc.elems[h.id];
  if (!h || b?.kind !== 'box' || b.q) return null;
  const axis: 0 | 1 = splitAxis ?? (b.sx >= b.sy ? 0 : 1);
  let t = toLocal(b, [h.p.x, h.p.y, h.p.z])[axis];
  t = gridOn && !b.ang ? snapG(t) : Math.round(t * 1000) / 1000;
  return { id: h.id, axis, t };
}
/** 切分工具指着首尾相连的曲线：曲线上最近的地方（从这里断开） */
function ringAt(e: { clientX: number; clientY: number }): { r: RailElem; i: number; u: number } | null {
  const h = pick(e), r = h && doc.elems[h.id];
  if (!h || r?.kind !== 'rail' || !r.curve?.closed) return null;
  return { r, ...nearestOnCurve(r.curve, worldToSpline(r, [h.p.x, h.p.y, h.p.z])) };
}
function splitHover(e: { clientX: number; clientY: number }) {
  const ring = ringAt(e);
  if (ring) {
    const { p, t } = curvePointAt(ring.r.curve!, ring.i, ring.u), l = Math.hypot(t[0], t[1]);
    const L: P3 = l > 1e-4 ? [(-t[1] / l) * 2.5, (t[0] / l) * 2.5, 0] : [2.5, 0, 0];
    const at = (k: number) => { const w = splineToWorld(ring.r, [p[0] + L[0] * k, p[1] + L[1] * k, p[2]]); return [w[0], w[1], w[2] + 0.02] as P3; };
    splitPreview = { a: at(1), b: at(-1) };
    dragInfo = '从这里断开';
    hoverId = ring.r.id;
    drawOverlay(); updateStatus();
    return;
  }
  const s = splitAt(e);
  splitPreview = null;
  if (s) {
    const b = doc.elems[s.id] as Box;
    const f = footprint(b);
    const top = (x: number, y: number): P3 => toWorld(b, [x, y, boxTopAt(b, x, y) + 0.02]);
    splitPreview = s.axis === 0 ? { a: top(s.t, f.y0), b: top(s.t, f.y1) } : { a: top(f.x0, s.t), b: top(f.x1, s.t) };
    const lo = s.axis === 0 ? f.x0 : f.y0, hi = s.axis === 0 ? f.x1 : f.y1;
    dragInfo = `切成 ${fmt(s.t - lo)} + ${fmt(hi - s.t)}`;
  } else dragInfo = '';
  hoverId = s?.id ?? null;
  drawOverlay(); updateStatus();
}
function doSplit(e: PointerEvent) {
  const ring = ringAt(e);
  if (ring) {
    snapshot();
    breakAt(ring.r.curve!, ring.i, ring.u);
    splineNode = 0;
    flash('断开了，选中后拖端点可以把两头分开');
    rebuild();
    if (e.pointerType !== 'touch') splitHover(e);
    return;
  }
  const s = splitAt(e);
  if (!s) return;
  snapshot();
  const n = splitBox(doc, s.id, s.axis, s.t);
  if (n === null) { undo.pop(); flash('太靠边了，切不开', true); return; }
  rebuild();
  if (e.pointerType !== 'touch') splitHover(e);
}
// ---------------- 护栏 ----------------

/** 鼠标下的路面顶面上的点（护栏工具用来找最近的外沿） */
function surfacePoint(e: { clientX: number; clientY: number }): P3 | null {
  const h = pick(e);
  if (h) return [h.p.x, h.p.y, h.p.z];
  return null;
}
/** 护栏工具里，鼠标下的护栏端头（屏幕上 18 像素以内）：可以拖它改长度 */
/** 路面开口的开关：选中一块路面时，四条边顶面的中点 */
type SideMode = 'auto' | 'open' | 'closed';
const sideMode = (b: Box, d: Dir): SideMode => ((b.open ?? 0) & (1 << d) ? 'open' : (b.closed ?? 0) & (1 << d) ? 'closed' : 'auto');
function setSideMode(b: Box, d: Dir, m: SideMode) {
  b.open = ((b.open ?? 0) & ~(1 << d)) | (m === 'open' ? 1 << d : 0) || undefined;
  b.closed = ((b.closed ?? 0) & ~(1 << d)) | (m === 'closed' ? 1 << d : 0) || undefined;
}
const SIDE_MSG: Record<SideMode, string> = { auto: '这一侧自动（贴着同样的路面就连成一片）', open: '这一侧开口（不画边框，露出凹槽截面）', closed: '这一侧封口（一定画边框，不和旁边的路面连起来）' };
function openToggles(): { id: number; side: Dir; p: P3; mode: SideMode }[] {
  if (sel.size !== 1 || mode() !== 'pattern') return [];
  const b = doc.elems[[...sel][0]];
  if (b?.kind !== 'box' || b.q) return [];
  const f = footprint(b);
  const cx = (f.x0 + f.x1) / 2, cy = (f.y0 + f.y1) / 2;
  const at: [number, number][] = [[f.x1, cy], [cx, f.y1], [f.x0, cy], [cx, f.y0]];
  return ([0, 1, 2, 3] as Dir[]).map((side) => {
    const [x, y] = at[side];
    return { id: b.id, side, p: toWorld(b, [x, y, boxTopAt(b, x, y) + 0.05]), mode: sideMode(b, side) };
  });
}
let openHover: { id: number; side: Dir } | null = null;
function openToggleAt(e: { clientX: number; clientY: number }) {
  const at = new THREE.Vector2(e.clientX, e.clientY);
  return openToggles().find((t) => toScreen(t.p).distanceTo(at) < hitPx(11)) ?? null;
}

/** 选中一个带挡块的机关时，每块挡块顶上的开关（倾斜的机关没有挡块，不显示） */
function stopToggles(): { id: number; part: number; p: P3; on: boolean }[] {
  if (sel.size !== 1 || mode() !== 'pattern') return [];
  const o = doc.elems[[...sel][0]];
  if (o?.kind !== 'obj' || o.q || !stopperCount(o.type)) return [];
  const r = (o.rot * Math.PI) / 2, c = Math.cos(r), s = Math.sin(r);
  return stopperTops(o.type).map(([x, y, z], part) => ({
    id: o.id, part, on: !stopperOff(o, part),
    p: toWorld(o, [o.x + x * c - y * s, o.y + x * s + y * c, o.z + z + 0.05]),
  }));
}
let stopHover: { id: number; part: number } | null = null;
function stopToggleAt(e: { clientX: number; clientY: number }) {
  const at = new THREE.Vector2(e.clientX, e.clientY);
  return stopToggles().find((t) => toScreen(t.p).distanceTo(at) < hitPx(11)) ?? null;
}
/** 关掉的那块挡块：红色半透明虚影，看得出关的是哪一块 */
function stopGhost(id: number, part: number): THREE.Object3D {
  const o = doc.elems[id] as Obj;
  const m = stopperMesh({ id: 0, cat: 'module', type: o.type, x: o.x, y: o.y, z: o.z, rot: o.rot * 90 }, (i) => i === part)!;
  const pos: number[] = [];
  for (let i = 0; i < m.pos.length; i += 3) pos.push(...toWorld(o, [m.pos[i], m.pos[i + 1], m.pos[i + 2]]));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xff6a6a, transparent: true, opacity: 0.4, side: THREE.DoubleSide, depthTest: false, depthWrite: false }));
  mesh.renderOrder = 6; // 挡块多半嵌在路面里，透过路面也要看得见
  return mesh;
}
/** 切换一块挡块：以前整体关掉的（noStopper）先换成逐块的记法 */
function toggleStopper(o: Obj, part: number) {
  const n = stopperCount(o.type);
  let mask = o.noStopper ? 2 ** n - 1 : o.stopOff ?? 0;
  mask ^= 1 << part;
  delete o.noStopper;
  if (mask) o.stopOff = mask; else delete o.stopOff;
  const on = !stopperOff(o, part);
  flash(n > 1 ? `第 ${part + 1} 块挡块：${on ? '生成' : '不生成'}` : `挡块：${on ? '生成' : '不生成'}`);
}

/** 护栏端头的把手位置：立柱顶上（和实际的护栏一样往外偏 guardOffset） */
function guardHandle(g: Extract<Elem, { kind: 'guard' }>, end: 0 | 1): P3 {
  const p = end === 0 ? g.pts[0] : g.pts[g.pts.length - 1];
  const o = end === 0 ? g.outs[0] : g.outs[g.outs.length - 1];
  const st = mapSettings();
  return [p[0] + o[0] * st.guardOffset, p[1] + o[1] * st.guardOffset, p[2] + st.guardTop];
}
let guardEndHover: { id: number; end: 0 | 1 } | null = null;
function guardEndAt(e: { clientX: number; clientY: number }): { id: number; end: 0 | 1 } | null {
  const at = new THREE.Vector2(e.clientX, e.clientY);
  let best: { id: number; end: 0 | 1; d: number } | null = null;
  for (const g of Object.values(doc.elems)) {
    if (g.kind !== 'guard') continue;
    ([0, 1] as const).forEach((end) => {
      const d = toScreen(guardHandle(g, end)).distanceTo(at);
      if (d < hitPx(18) && (!best || d < best.d)) best = { id: g.id, end, d };
    });
  }
  return best;
}
function guardHover(e: PointerEvent) {
  const p = surfacePoint(e);
  if (guardDrag) {
    // 沿路沿图从按下的地方走到鼠标这里（能拐弯、能跨过断开的路），吸附见 guardStretch
    const gd = guardDrag, gr = gd.gr;
    if (p) {
      gd.cur = nearFrom(gr, p, gd.cur);
      const st = guardStretch(gr, gd.start, gd.cur, gd.snaps, guardSnapThr(new THREE.Vector3(...p)));
      if (st) {
        if (st.raw > 0.3) gd.moved = true;
        gd.snapWhy = st.why;
        guardPreview = orientRoute(gr, truncate(st.far, st.snap ?? st.raw));
        measure = gd.moved ? guardMeasure(guardPreview, st.snap !== null) : null;
      }
    }
  } else {
    const end = guardEndAt(e);
    guardEndHover = end;
    measure = null;
    guardPreview = end ? null : p ? edgeAt(lastSolved.loops, p, prefs.guardInset) : null;
  }
  dragInfo = guardPreview ? `护栏长 ${fmt(routeLen(guardPreview))}${guardDrag?.snapWhy ? `（吸附：${guardDrag.snapWhy}）` : ''}` : '';
  // 鼠标在同一条边上移动时把手、预览都没变：不重画（每次都重画叠加层，护栏多时会掉帧）
  const key = `${guardEndHover ? `${guardEndHover.id}:${guardEndHover.end}` : ''}|${guardPreview ? JSON.stringify(guardPreview.pts) : ''}`;
  // 别处重画过叠加层（放下护栏、撤销……）就不算没变
  if (key === guardHoverKey && overlayDraws === guardHoverDraw) return;
  guardHoverKey = key;
  drawOverlay(); updateStatus();
  guardHoverDraw = overlayDraws;
}
let guardHoverDraw = -1;
let guardHoverKey = '';
function guardDown(e: PointerEvent) {
  // 拖护栏的端头：另一头固定，沿外沿改长度（可以跨拐角）
  const end = guardEndAt(e);
  if (end) {
    snapshot();
    sel = new Set([end.id]);
    if (!startGuardLen(end.id, end.end)) { undo.pop(); return; }
    el.setPointerCapture(e.pointerId); pauseControls();
    guardPreview = null;
    drawOverlay();
    return;
  }
  const p = surfacePoint(e);
  if (!p) return;
  const gr = graphOf(lastSolved.loops);
  const pr = nearest(gr, p, 1.5, false);
  if (!pr || pr.dist > 1.5) return;
  el.setPointerCapture(e.pointerId);
  // 起点也吸附（拐角内缩、别的护栏端头、路块接缝）：沿图离按下的地方最近、又在吸附范围里的
  const snaps = guardSnapPts(gr);
  const at: GPos = { e: pr.e, t: pr.t }, thr = guardSnapThr(new THREE.Vector3(...p)), r0 = distances(gr, at, thr);
  let start = at, bd = thr;
  for (const c of snaps) { const d = distTo(gr, r0, at, c.pos); if (d < bd) { bd = d; start = c.pos; } }
  guardDrag = { start, cur: start, a: pointOf(gr, at), moved: false, snaps, snapWhy: null, gr };
  pauseControls();
}
function guardUp(e: PointerEvent) {
  const gd = guardDrag!;
  guardDrag = null;
  // 点一下：整条直边；拖动：从按下的地方沿外沿走到松开的地方
  const route = gd.moved ? guardPreview : edgeAt(lastSolved.loops, gd.a, prefs.guardInset);
  if (route && route.pts.length > 1 && routeLen(route) > 0.2) {
    snapshot();
    const id = gd.replace ?? doc.nextId++;
    const p0 = route.pts[0];
    doc.elems[id] = { id, kind: 'guard', pts: route.pts.map((q) => [...q] as P3), outs: route.outs.map((o) => [...o] as [number, number]), x: p0[0], y: p0[1], z: p0[2] };
  }
  guardPreview = null;
  rebuild();
  guardHover(e);
}
const toolButtons = [...document.querySelectorAll<HTMLButtonElement>('button[data-tool]')];
const selectToolBtn = document.getElementById('tool-select')!;
/** 护栏按钮亮不亮；别的工具都没在用时亮「选择」 */
const syncTools = () => {
  toolButtons.forEach((b) => b.classList.toggle('active', b.dataset.tool === 'guard' && guardMode));
  selectToolBtn.classList.toggle('active', !permMode && !guardMode);
};
/** 回到选择工具（选中的东西留着） */
function selectTool() { clearModes(); exitGuard(); }
function setTool(t: string) {
  // 护栏工具：再点一次退出
  if (t === 'guard') (guardMode ? exitGuard() : enterGuard());
}
toolButtons.forEach((b) => b.addEventListener('click', () => { setTool(b.dataset.tool!); b.blur(); }));
syncTools(); // 打开时就选中「选择」
selectToolBtn.addEventListener('click', () => { selectTool(); announceTool(selectToolBtn, '选择 · 点选、框选'); selectToolBtn.blur(); });
function enterGuard() { permMode = tempMode = null; applyMode(); guardMode = true; sel.clear(); syncTools(); drawOverlay(); updateStatus(); }
function exitGuard() { if (!guardMode) return; guardMode = false; guardPreview = null; guardDrag = null; dragInfo = ''; syncTools(); drawOverlay(); updateStatus(); }

function enterSplit() { exitGuard(); splitMode = true; splitAxis = null; sel.clear(); syncTools(); drawOverlay(); updateStatus(); }
function exitSplit() { if (!splitMode) return; splitMode = false; splitPreview = null; dragInfo = ''; syncTools(); drawOverlay(); updateStatus(); }

// ---------------- 命令 ----------------

function doMerge() {
  snapshot();
  const r = mergeBoxes(doc, [...sel]);
  if (!r.ok) { undo.pop(); flash(r.msg, true); return; }
  sel = new Set([r.id]);
  flash('已合并');
  rebuild();
}
function doGroup() {
  if (sel.size < 2) { flash('至少选两个东西才能绑定', true); return; }
  snapshot(); groupElems(doc, sel); flash(`已绑定 ${sel.size} 个元素`); rebuild();
}
function doUngroup() {
  if (![...sel].some((id) => doc.elems[id].group !== undefined)) { flash('选中的东西没有绑定', true); return; }
  snapshot(); ungroupElems(doc, sel); flash('已解除绑定'); rebuild();
}
function doRotate() {
  if (!sel.size) return;
  snapshot();
  const b = boundsOf(doc, sel);
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  for (const id of sel) rotateWorld(doc.elems[id], rotZ(90), [cx, cy, 0]);
  // 开着格栅时，转完的最小角仍落在格栅上
  if (gridOn) { const nb = boundsOf(doc, sel); for (const id of sel) translateElem(doc.elems[id], [snapG(nb.x0) - nb.x0, snapG(nb.y0) - nb.y0, 0]); }
  rebuild();
}
function doDelete() {
  if (!sel.size) return;
  snapshot();
  for (const id of sel) delete doc.elems[id];
  sel.clear();
  rebuild();
}
function doDuplicate(mouse: { clientX: number; clientY: number }) {
  if (!sel.size) return;
  if (drag) return;
  snapshot();
  sel = new Set(duplicate(doc, sel));
  rebuild();
  // 复制出来的直接进入移动模式（和 Blender 的 Shift+D 一样）
  startGrab(mouse, true);
  flash(touchUI ? '复制：单指拖动摆放，轻点放下' : '复制：移动鼠标，左键放下，右键 / Esc 取消');
}
function nudge(d: V3) {
  if (!sel.size) return;
  snapshot();
  for (const id of sel) translateElem(doc.elems[id], d);
  rebuild();
}
const keepSel = () => { sel = new Set([...sel].filter((id) => doc.elems[id])); };
/** 撤销、重做不动地图名字（改名不算一步编辑） */
const restoreDoc = (s: string) => {
  const name = doc.name;
  doc = JSON.parse(s);
  if (name) doc.name = name; else delete doc.name;
  // 孤立模式里撤销：存的是整张图，进孤立时藏起来的那些还是藏着
  if (stash) {
    const hidden = stash, st: Record<number, Elem> = {};
    for (const e of Object.values(doc.elems)) if (e.id in hidden) { st[e.id] = e; delete doc.elems[e.id]; }
    stash = st;
  }
};
function undoOnce() { if (undo.length) { redo.push(JSON.stringify(fullDoc())); restoreDoc(undo.pop()!); keepSel(); rebuild(); } }
function redoOnce() { if (redo.length) { undo.push(JSON.stringify(fullDoc())); restoreDoc(redo.pop()!); keepSel(); rebuild(); } }

const lastMouse = { clientX: 0, clientY: 0 };
let lastPointerTouch = false;
window.addEventListener('pointermove', (e) => { lastMouse.clientX = e.clientX; lastMouse.clientY = e.clientY; lastPointerTouch = e.pointerType === 'touch'; }, true);

document.getElementById('merge')!.addEventListener('click', doMerge);
document.getElementById('group')!.addEventListener('click', doGroup);
document.getElementById('ungroup')!.addEventListener('click', doUngroup);
document.getElementById('dup')!.addEventListener('click', () => { const r = el.getBoundingClientRect(); doDuplicate({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }); });
document.getElementById('rot')!.addEventListener('click', doRotate);
document.getElementById('del')!.addEventListener('click', doDelete);
document.getElementById('focus-sel')!.addEventListener('click', () => frameSelection());
document.getElementById('mirror-x')!.addEventListener('click', () => doMirror(0));
document.getElementById('mirror-y')!.addEventListener('click', () => doMirror(1));
document.getElementById('isolate')!.addEventListener('click', () => enterIsolate());
document.getElementById('bp-save')!.addEventListener('click', (e) => { (e.currentTarget as HTMLElement).blur(); saveBlueprint(); });
document.getElementById('iso-exit')!.addEventListener('click', () => exitIsolate());
document.getElementById('desel')!.addEventListener('click', () => { sel.clear(); drawOverlay(); syncProps(); updateStatus(); });
const gridBtn = document.getElementById('grid')!;
gridBtn.classList.toggle('active', gridOn);
const toggleGrid = () => { gridOn = !gridOn; prefs.grid = gridOn; savePrefs(); gridBtn.classList.toggle('active', gridOn); flash(gridOn ? `格栅：开（步长 ${prefs.gridStep}）` : '格栅：关'); };
gridBtn.addEventListener('click', () => { toggleGrid(); gridBtn.blur(); });
const alignBtn = document.getElementById('align')!;
alignBtn.classList.toggle('active', alignOn);
const toggleAlign = () => { alignOn = !alignOn; prefs.align = alignOn; savePrefs(); alignBtn.classList.toggle('active', alignOn); flash(alignOn ? '自动对齐：开' : '自动对齐：关'); if (drag?.t === 'rotate') rotateMove(lastMouse); };
alignBtn.addEventListener('click', () => { toggleAlign(); alignBtn.blur(); });
document.getElementById('undo')!.addEventListener('click', () => undoOnce());
document.getElementById('redo')!.addEventListener('click', () => redoOnce());

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement).tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || document.querySelector('.confirm-mask')) return;
  const k = e.key.toLowerCase(), name = keyName(e);
  const act = actionFor(comboOf(e));
  if (hasKey('vsnap', name) && !vHeld) { vHeld = true; drawOverlay(); if (drag?.t === 'grab') grabMove(lastMouse); }
  // 移动 / 旋转模式里：轴向、打字输入、确定、取消
  if (transformKey(e)) { e.preventDefault(); return; }
  if (k === 'escape') { selectTool(); closeMenus(); }
  // 按住模式键：过一会儿（HOLD_MS）还按着就临时切到对应模式；松开时再看是轻按还是按住（见 keyup）。组合键占用的不算
  const holdMode = act === null || act.startsWith('hold.') ? holdModeOf(name) as Mode | null : null;
  if (!e.repeat && holdMode && !held && !drag && !guardMode) {
    held = { key: name, temp: false, timer: window.setTimeout(() => { if (held?.key === name && !drag) { held.temp = true; tempMode = holdMode; applyMode(); } }, HOLD_MS) };
  }
  if (act && (e.ctrlKey || e.altKey || name === 'tab')) e.preventDefault();
  if (act === 'grid') { toggleGrid(); return; }
  if (act === 'split.dir' && splitMode) { splitAxis = splitAxis === null ? 1 : ((1 - splitAxis) as 0 | 1); splitHover(lastMouse); }
  if (act === 'undo') undoOnce();
  else if (act === 'redo') redoOnce();
  else if (act === 'merge') doMerge();
  else if (act === 'group') doGroup();
  else if (act === 'ungroup') doUngroup();
  else if (act === 'dup') doDuplicate(lastMouse);
  else if (act === 'save') { void flushMap(); flash('地图会自动存到历史里'); }
  else if (act === 'history') void openHistory();
  else if (act === 'selectAll') { sel = new Set(Object.keys(doc.elems).map(Number)); drawOverlay(); syncProps(); updateStatus(); }
  else if (act === 'align') toggleAlign();
  else if (act === 'guard') (guardMode ? exitGuard() : enterGuard());
  else if (act === 'focus') frameSelection();
  else if (act === 'mirror.x') doMirror(0);
  else if (act === 'mirror.y') doMirror(1);
  else if (act === 'isolate') (stash ? exitIsolate() : enterIsolate());
  else if (act === 'blueprint') { e.preventDefault(); saveBlueprint(); } // 不拦的话，这个 B 会打进弹出来的名字输入框里
  else if (act === 'delete' && !drag) doDelete();
  else if (act === 'mode.select') selectTool();
  else if (act?.startsWith('mode.')) setPermMode(act.slice(5) as Mode);
  if (e.ctrlKey) return;
  // 拖着素材卡片时按旋转键转向（其它用法看 keyup）
  if (hasKey('hold.rotate', name) && drag?.t === 'place') { drag.rotOff++; placeMove(lastMouse as PointerEvent); }
  const step = e.shiftKey ? 0.1 : 1;
  const arrows: Record<string, V3> = { arrowleft: [-step, 0, 0], arrowright: [step, 0, 0], arrowup: [0, step, 0], arrowdown: [0, -step, 0], pageup: [0, 0, step], pagedown: [0, 0, -step] };
  if (arrows[k] && !drag) { e.preventDefault(); nudge(arrows[k]); }
});
window.addEventListener('keyup', (e) => { if (hasKey('vsnap', keyName(e))) { vHeld = false; drawOverlay(); if (drag?.t === 'grab') grabMove(lastMouse); } updateStatus(); });
// 松开按住的模式键：按住过就回到原来的模式；只是轻按的话，移动 / 旋转键是自由移动 / 旋转，切分 / 衔接键是永久切换
window.addEventListener('keyup', (e) => {
  const k = keyName(e);
  if (!held || held.key !== k) return;
  clearTimeout(held.timer);
  const wasTemp = held.temp;
  held = null;
  if (wasTemp) { tempMode = null; applyMode(); return; }
  const tag = (e.target as HTMLElement).tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || drag || guardMode) return;
  const tapped = holdModeOf(k);
  if (tapped === 'move' && !splitMode) { if (sel.size) startGrab(lastMouse); else flash('先选中要移动的东西', true); }
  else if (tapped === 'rotate' && !splitMode) { if (sel.size) startRotate(lastMouse); else flash('先选中要旋转的东西', true); }
  else if (tapped === 'split') setPermMode('split');
  else if (tapped === 'pattern') setPermMode('pattern');
});
window.addEventListener('blur', () => { if (held) { clearTimeout(held.timer); held = null; } if (tempMode) { tempMode = null; applyMode(); } });
// 修饰键变化时刷新按键提示
window.addEventListener('keydown', () => updateStatus());

// ---------------- 属性面板 ----------------

/** 属性面板里显示的位置：转过的元素换成世界坐标（路面、死亡区是最小角，其它是原点） */
const propPos = (e: Elem): P3 => (isOriented(e) ? toWorld(e, [e.x, e.y, e.z]) : [e.x, e.y, e.z]);
/** 绕 Z 的朝向（度）；倾斜的元素没有 */
function yawOfElem(e: Elem): number | null {
  if (!isOriented(e) || e.q) return null;
  return e.kind === 'box' || e.kind === 'zone' ? e.ang ?? 0 : yawDeg(e);
}

function syncProps() {
  if (sel.size > 1 && drag?.t !== 'grab' && drag?.t !== 'rotate') { syncMultiProps(); return; }
  const one = sel.size === 1 ? doc.elems[[...sel][0]] : null;
  if (!one || drag?.t === 'grab' || drag?.t === 'rotate') { showEl(props, false); return; }
  if (props.dataset.id === String(one.id) && props.contains(document.activeElement)) return;
  showEl(props, true);
  props.dataset.id = String(one.id);
  const num = (k: string, label: string, v: number, step = 0.1) => `<label>${label}</label><input data-k="${k}" type="number" step="${step}" value="${+v.toFixed(4)}">`;
  /** 分段开关（和设置面板里的一样） */
  const seg = (key: string, opts: [string, string][], cur: string) => `<span class="seg-toggle" data-seg="${key}">${opts.map(([v, n]) => `<button type="button" data-v="${v}" class="${v === cur ? 'on' : ''}">${n}</button>`).join('')}</span>`;
  /** 开 / 关的小药丸 */
  const roadFields = (r: RailElem) => {
    const road = r.road!, endOpts = [['auto', '自动'], ['open', '开口'], ['closed', '封口']] as [string, string][];
    return `<label>样式</label><select data-road="style">${([['normal', '平路'], ['sink', '凹路'], ['ribbon', '细边框凹路']] as [string, string][]).map(([v, n]) => `<option value="${v}"${v === road.style ? ' selected' : ''}>${n}</option>`).join('')}</select>`
      + `<label>厚度</label><input data-road="depth" type="number" step="0.5" min="0.1" value="${+road.depth.toFixed(3)}">`
      + (roadClosed(r) ? '' : `<label>起点</label>${seg('road-end-0', endOpts, road.ends?.[0] ?? 'auto')}<label>终点</label>${seg('road-end-1', endOpts, road.ends?.[1] ?? 'auto')}`);
  };
  const chip = (flag: string, label: string, on: boolean) => `<button type="button" class="chip${on ? ' on' : ''}" data-flag="${flag}">${label}</button>`;
  const [px, py, pz] = propPos(one);
  // 字段的 data-k 一直是内部的轴；游戏坐标系里按 x、y（高度）、z 的顺序排
  const game = prefs.coordSys !== 'math';
  const pos = () => (game ? num('x', 'x', px) + num('z', 'y', pz) + num('y', 'z', py) : num('x', 'x', px) + num('y', 'y', py) + num('z', 'z', pz));
  // 朝向：只绕 Z 转过的填角度（R 键可以自由旋转）；倾斜的显示「摆正」按钮
  const yaw = yawOfElem(one);
  const orient = () => ((isOriented(one) || one.kind === 'rail') && one.q
    ? '<label>朝向</label><div class="inline"><span class="muted">已倾斜</span><button data-act="upright" title="去掉绕水平轴的旋转，只保留朝向（中心不动）">摆正</button></div>'
    : yaw !== null ? num('yaw', '朝向 °', yaw, 15) : '');
  let h = '';
  if (one.kind === 'box') {
    h += `<div class="title">路面${one.group !== undefined ? '（已绑定）' : ''}${one.q ? '<small>倾斜：不参与花纹解算</small>' : ''}</div>`;
    h += pos() + num('sx', '长', one.sx) + num('sy', '宽', one.sy) + num('depth', '厚度', one.depth) + orient();
    h += `<label>样式</label><select data-k="style">${(['normal', 'sink', 'ribbon'] as Style[]).map((s) => `<option value="${s}"${s === one.style ? ' selected' : ''}>${{ normal: '平路', sink: '凹路', ribbon: '细边框凹路' }[s]}</option>`).join('')}</select>`;
    h += `<label>倾斜</label><select data-k="axis"><option value="-1">不倾斜</option><option value="0"${one.slope?.axis === 0 ? ' selected' : ''}>沿长</option><option value="1"${one.slope?.axis === 1 ? ' selected' : ''}>沿宽</option></select>`;
    if (one.slope) h += num('dz', '高差', one.slope.dz);
    h += `<div class="sub">四边<small>自动：贴着同样的路面就连成一片</small></div>`;
    h += (['+长', '+宽', '-长', '-宽'] as const).map((n, i) => `<label>${n}</label>${seg(`side-${i}`, [['auto', '自动'], ['open', '开口'], ['closed', '封口']], sideMode(one, i as Dir))}`).join('');
  } else if (one.kind === 'zone') {
    h += one.stop ? '<div class="title">隐形挡块<small>挡住球、没有撞击声；导出时隐藏，只归挡块组</small></div>' : `<div class="title">死亡区<small>球碰到包围盒就死；导出时隐藏</small></div>`;
    h += pos() + num('sx', '长', one.sx) + num('sy', '宽', one.sy) + num('depth', '高', one.depth) + orient();
  } else if (one.kind === 'rail' && one.curve) {
    const c = one.curve, nI = Math.min(splineNode, c.pts.length - 1), nd = c.pts[nI], w = splineToWorld(one, nd.p);
    h += `<div class="title">${one.road ? '曲线路面' : '曲线钢轨'}</div>`;
    h += num('x', '原点 x', one.x) + (game ? num('z', '原点 y', one.z) + num('y', '原点 z', one.y) : num('y', '原点 y', one.y) + num('z', '原点 z', one.z));
    h += one.q ? orient() : num('heading', '朝向 °', one.heading, 15);
    if (one.road) {
      h += roadFields(one);
      if (minRadius(roadRings(one)) < 2.5) h += `<div class="row warn-note">弯得太急，内侧的路面会叠在一起</div>`;
    } else {
      h += `<label>轨型</label><select data-rf="kind">${[['double', '双轨'], ['mono', '单轨']].map(([v, n]) => `<option value="${v}"${v === one.pieces[0].kind ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
      const closure = [['flat', '平直'], ['round', '球形']] as [string, string][];
      if (!c.closed) h += `<label>起点闭合</label>${seg('tip-0', closure, one.tips?.[0] ? 'round' : 'flat')}<label>终点闭合</label>${seg('tip-1', closure, one.tips?.[1] ? 'round' : 'flat')}`;
    }
    h += `<label>截面</label>${seg('curve-frame', [['vertical', '竖直'], ['parallel', '平行传递']], c.frame === 'parallel' ? 'parallel' : 'vertical')}`;
    h += `<div class="title">控制点 ${nI + 1} / ${c.pts.length}</div>`;
    const sp = (f: string, label: string, v: number, step = 0.5) => `<label>${label}</label><input data-sp="${f}" type="number" step="${step}" value="${+v.toFixed(3)}">`;
    h += sp('x', 'x', w[0]) + (game ? sp('z', 'y', w[2]) + sp('y', 'z', w[1]) : sp('y', 'y', w[1]) + sp('z', 'z', w[2]));
    if (c.frame === 'parallel') h += sp('bank', '侧倾 °', nd.bank ?? 0, 5);
    const swatch = (col: number) => `<i class="hd-swatch" style="background:#${col.toString(16).padStart(6, '0')}"></i>`;
    if (nd.in && nd.out) h += `<label>控制柄</label>${seg('curve-handle', [['mirror', `${swatch(0x5b8def)}对称`], ['split', `${swatch(HANDLE_SPLIT)}分离`]], nd.split ? 'split' : 'mirror')}`;
    h += `<div class="curve-btns"><button type="button" data-spn="ins">后面加一个点</button><button type="button" data-spn="del"${c.pts.length <= 2 ? ' disabled' : ''}>删除这个点</button></div>`;
    h += `<div class="curve-btns">${c.closed ? '<button type="button" data-spn="open">从这个点断开</button>' : `<button type="button" data-spn="close"${c.pts.length < 2 ? ' disabled' : ''}>首尾相连</button>`}</div>`;
  } else if (one.kind === 'rail' && one.road) {
    const pc = one.pieces[0], rnum = (f: string, label: string, v: number, step = 0.5, extra = '') => `<label>${label}</label><input data-rf="${f}" type="number" step="${step}"${extra} value="${+v.toFixed(3)}">`;
    h += `<div class="title">弧形路面<small>长 ${fmt((Math.abs(pc.angle) * Math.PI * pc.radius) / 180)}；转满 360° 是圆环</small></div>`;
    h += num('x', '起点 x', one.x) + (game ? num('z', '起点 y', one.z) + num('y', '起点 z', one.y) : num('y', '起点 y', one.y) + num('z', '起点 z', one.z));
    h += one.q ? orient() : num('heading', '朝向 °', one.heading, 15);
    h += roadFields(one);
    h += `<label>方向</label><select data-rf="dir"><option value="1"${pc.angle > 0 ? ' selected' : ''}>左转</option><option value="-1"${pc.angle < 0 ? ' selected' : ''}>右转</option></select>`;
    h += rnum('radius', '半径', pc.radius, 0.5, ` min="${ARC_ROAD_MIN_R}"`) + rnum('angle', '角度', Math.abs(pc.angle), 15, ' min="1" max="360"');
  } else if (one.kind === 'rail') {
    const pc = one.pieces[0];
    const shape = one.side ? '侧轨' : one.sideSpiral ? '螺旋侧轨' : pc.angle === 0 ? '直轨' : Math.abs(pc.angle) >= 360 ? '螺旋' : '弯轨';
    h += `<div class="title">${shape}</div>`;
    h += num('x', '起点 x', one.x) + (game ? num('z', '起点 y', one.z) + num('y', '起点 z', one.y) : num('y', '起点 y', one.y) + num('z', '起点 z', one.z));
    h += one.q ? orient() : num('heading', '朝向 °', one.heading, 15);
    if (one.side) {
      h += `<label>类型</label>${seg('side-type', [['normal', '普通'], ['stone', '石球']], one.side.stone ? 'stone' : 'normal')}`;
      h += `<label>上轨</label>${seg('side-dir', [['1', '偏左'], ['-1', '偏右']], String(one.side.dir))}`;
      const bend = [['flat', '平直'], ['bend', '弯下']] as [string, string][];
      h += `<label>起点上轨</label>${seg('end-0', bend, one.side.ends?.[0] ? 'bend' : 'flat')}<label>终点上轨</label>${seg('end-1', bend, one.side.ends?.[1] ? 'bend' : 'flat')}`;
    } else if (!one.sideSpiral) h += `<label>轨型</label><select data-rf="kind">${[['double', '双轨'], ['mono', '单轨'], ['transition', '单双转换']].map(([v, n]) => `<option value="${v}"${v === pc.kind ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
    const closure = [['flat', '平直'], ['round', '球形']] as [string, string][];
    h += `<label>起点闭合</label>${seg('tip-0', closure, one.tips?.[0] ? 'round' : 'flat')}<label>终点闭合</label>${seg('tip-1', closure, one.tips?.[1] ? 'round' : 'flat')}`;
    const rnum = (f: string, label: string, v: number, step = 0.5) => `<label>${label}</label><input data-rf="${f}" type="number" step="${step}" value="${+v.toFixed(3)}">`;
    if (pc.angle === 0) h += rnum('len', '长度', pc.len) + rnum('dz', '高差', pc.dz);
    else {
      h += `<label>方向</label><select data-rf="dir"><option value="1"${pc.angle > 0 ? ' selected' : ''}>左转</option><option value="-1"${pc.angle < 0 ? ' selected' : ''}>右转</option></select>`;
      h += rnum('radius', '半径', pc.radius);
      if (Math.abs(pc.angle) >= 360) h += rnum('turns', '圈数', Math.abs(pc.angle) / 360, 0.25) + (one.sideSpiral ? `<label>每圈升高</label><span class="muted">${SIDE_SPIRAL_SCREW}（固定）</span>` : rnum('screw', '每圈升高', pc.dz / (Math.abs(pc.angle) / 360)));
      else h += rnum('angle', '角度', Math.abs(pc.angle), 15) + rnum('dz', '高差', pc.dz);
    }
  } else if (one.kind === 'guard') {
    h += `<div class="title">护栏（长 ${fmt(routeLen(one))}）</div>`;
    h += `<div class="row">在护栏工具（H）里拖护栏的端头改长度</div>`;
  } else if (one.kind === 'piece' && isCheckpoint(one) && one.bare) {
    h += `<div class="title">${one.type === 'start' ? '起点路面' : '小节盘点路面'}<small>火焰、重生点是单独的元素，和路面绑在一起</small></div>`;
    h += pos() + num('yaw', '路口朝向 °', yawDeg(one), 15);
  } else if (one.kind === 'piece' && isCheckpoint(one)) {
    h += `<div class="title">${one.type === 'start' ? '起点' : `小节盘点（第 ${sectorOfCheck(one.id)} 小节）`}</div>`;
    h += pos() + num('yaw', '路口朝向 °', yawDeg(one), 15);
    const ARROW = ['→', '↗', '↑', '↖', '←', '↙', '↓', '↘'];
    const base = one.ang ?? 0;
    h += `<label>重生朝向</label><select data-k="spawn"><option value=""${one.spawn === undefined ? ' selected' : ''}>和路口一致</option>${ARROW.map((n, i) => `<option value="${i * 45}"${one.spawn !== undefined && Math.abs(((one.spawn + base) % 360) - i * 45) < 1e-6 ? ' selected' : ''}>${n}（${i * 45}°）</option>`).join('')}</select>`;
  } else if (one.kind === 'piece') {
    h += `<div class="title">${one.type === 'transition' ? '平凹转换' : '窄转换'}（长 ${pieceLen(one)}）</div>`;
    h += pos() + orient();
  } else if (one.kind === 'asset') {
    h += `<div class="title">${escHtml(assetInfo(one.name)?.label ?? one.name)}${isCustom(one.name) ? '<small>导入的模型</small>' : ''}</div>`;
    h += pos() + orient();
    if (isCustom(one.name)) {
      const PHYS: [string, string][] = [['', '装饰（没有碰撞）'], ['floor', '路面（石头的声音）'], ['wood', '木路面（木头的声音）'], ['rail', '钢轨']];
      h += `<label>导出为</label><select data-k="phys">${PHYS.map(([v, n]) => `<option value="${v}"${(one.phys ?? '') === v ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
      if (!customModel(one.name)) h += '<div class="warn-note">缺少这个模型的网格数据（地图码不完整），显示成占位盒子，不会导出</div>';
    }
  } else {
    const t = objType(one.type);
    h += `<div class="title">${t?.label ?? one.type}${one.q ? '<small>倾斜：没有专属路块和挡块</small>' : ''}</div>`;
    h += pos() + orient();
    const extra: string[] = [];
    if (baseSpec(one.type)) extra.push(chip('noBase', '专属路块', !one.noBase));
    if (t?.cat === 'module' && one.type !== 'PE_Balloon' && one.type !== START_FLAMES) h += `<label>${one.type === CHECK_FLAMES ? '激活' : '小节'}</label><select data-k="sector">${Array.from({ length: sectorCount() }, (_, i) => `<option value="${i + 1}"${i + 1 === Math.min(one.sector ?? 1, sectorCount()) ? ' selected' : ''}>第 ${i + 1} 小节</option>`).join('')}</select>`;
    if (extra.length) h += `<label>附带</label><div class="chips">${extra.join('')}</div>`;
    if (!one.q && stopperCount(one.type)) {
      // 每块挡块一个开关（和点场景里的圆圈一样）
      const n = stopperCount(one.type);
      h += `<label>挡块</label><div class="chips">${Array.from({ length: n }, (_, i) => chip(`stop:${i}`, n > 1 ? `挡块 ${i + 1}` : '生成挡块', !stopperOff(one, i))).join('')}</div>`;
    }
  }
  props.innerHTML = h;
  enhanceFields(props);
}
props.addEventListener('change', (ev) => {
  const t = ev.target as HTMLInputElement;
  const e = sel.size === 1 ? doc.elems[[...sel][0]] : null;
  if (!e) return;
  if (!numDrag) snapshot();
  const rdf = t.dataset.road;
  if (rdf && e.kind === 'rail' && e.road) {
    if (rdf === 'style') e.road.style = t.value as 'normal' | 'sink' | 'ribbon';
    else e.road.depth = Math.max(0.1, +t.value || 0.1);
    props.dataset.id = '';
    rebuild();
    return;
  }
  const spf = t.dataset.sp;
  if (spf && e.kind === 'rail' && e.curve) {
    const nd = e.curve.pts[Math.min(splineNode, e.curve.pts.length - 1)];
    if (spf === 'bank') { if (+t.value) nd.bank = +t.value; else delete nd.bank; }
    else {
      const w = splineToWorld(e, nd.p);
      w[{ x: 0, y: 1, z: 2 }[spf as 'x' | 'y' | 'z']] = +t.value;
      nd.p = worldToSpline(e, w).map(r3) as P3;
    }
    props.dataset.id = '';
    rebuild();
    return;
  }
  const k = t.dataset.k;
  if ((k === 'x' || k === 'y' || k === 'z') && e.kind !== 'guard') {
    // 位置按世界坐标改：算出位移再平移（转过的元素也对）
    const cur = propPos(e), d: V3 = [0, 0, 0];
    d[{ x: 0, y: 1, z: 2 }[k]] = +t.value - cur[{ x: 0, y: 1, z: 2 }[k]];
    if (e.kind === 'rail') e[k] = +t.value; else translateElem(e, d);
  }
  if (k === 'yaw') {
    // 绕 Z 转到给定的朝向：路面、死亡区绕中心转，其它绕原点
    const cur = yawOfElem(e);
    if (cur !== null && isOriented(e)) rotateWorld(e, rotZ(+t.value - cur), toWorld(e, pivotOf(e)));
  }
  if (e.kind === 'box') {
    if (k === 'style') e.style = t.value as Style;
    else if (k === 'axis') e.slope = +t.value < 0 ? undefined : { axis: +t.value as 0 | 1, dz: e.slope?.dz || 2.5 };
    else if (k === 'dz' && e.slope) e.slope.dz = +t.value;
  }
  if ((e.kind === 'box' || e.kind === 'zone') && (k === 'sx' || k === 'sy' || k === 'depth')) e[k] = Math.max(0.1, +t.value);
  if (e.kind === 'obj' && k === 'sector') e.sector = +t.value;
  if (e.kind === 'asset' && k === 'phys') e.phys = (t.value || undefined) as AssetElem['phys'];
  if (e.kind === 'piece' && k === 'spawn') e.spawn = t.value === '' ? undefined : ((+t.value - (e.ang ?? 0)) % 360 + 360) % 360;
  if (e.kind === 'rail') {
    if (k === 'heading') e.heading = +t.value;
    const pc = e.pieces[0];
    const f = t.dataset.rf, v = +t.value;
    const turns = Math.abs(pc.angle) / 360;
    if (f === 'kind') pc.kind = t.value as RailPiece['kind'];
    else if (f === 'len') pc.len = Math.max(0.1, v);
    else if (f === 'dz') pc.dz = v;
    else if (f === 'radius') pc.radius = Math.max(e.road ? ARC_ROAD_MIN_R : 0.5, v);
    else if (f === 'dir') pc.angle = Math.abs(pc.angle) * (v > 0 ? 1 : -1);
    else if (f === 'angle') pc.angle = Math.sign(pc.angle) * Math.min(e.road ? 360 : 359, Math.max(1, v));
    else if (f === 'turns') { const n = Math.max(1, v); pc.dz = e.sideSpiral ? SIDE_SPIRAL_SCREW * n * Math.sign(pc.dz || 1) : (pc.dz / turns) * n; pc.angle = Math.sign(pc.angle) * 360 * n; }
    else if (f === 'screw') pc.dz = v * turns;
  }
  props.dataset.id = '';
  rebuild();
});
const ARROW_ICON = (d: string) => `<svg viewBox="0 0 16 16"><path d="${d}"/></svg>`;
/** 换掉浏览器自带的数字框上下按钮和下拉：数字框两头加箭头，下拉换成自己画的按钮（原来的 select 留着存值、发 change） */
function enhanceFields(root: Element) {
  root.querySelectorAll<HTMLInputElement>('input[type=number]').forEach((inp) => {
    if (inp.parentElement!.classList.contains('num-field')) return;
    const w = document.createElement('span');
    w.className = 'num-field';
    inp.replaceWith(w);
    w.innerHTML = `<button type="button" data-d="-1" tabindex="-1">${ARROW_ICON('M10 4L6 8l4 4')}</button><button type="button" data-d="1" tabindex="-1">${ARROW_ICON('M6 4l4 4-4 4')}</button>`;
    w.insertBefore(inp, w.lastChild);
  });
  root.querySelectorAll<HTMLSelectElement>('select').forEach((s) => {
    if (s.classList.contains('native')) return;
    s.classList.add('native');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sel-btn';
    b.innerHTML = `<span>${s.selectedOptions[0]?.text ?? ''}</span>${ARROW_ICON('M4 6l4 4 4-4')}`;
    s.after(b);
  });
}

const selPop = document.createElement('div');
selPop.className = 'dropdown-menu sel-pop';
document.body.appendChild(selPop);
let selOpen: { btn: HTMLElement; sel: HTMLSelectElement } | null = null;
function closeSel() {
  selOpen?.btn.classList.remove('open');
  selOpen = null;
  selPop.classList.remove('open');
}
function openSel(btn: HTMLElement) {
  const sel = btn.previousElementSibling as HTMLSelectElement;
  selOpen = { btn, sel };
  btn.classList.add('open');
  selPop.innerHTML = [...sel.options].map((o, i) => `<button type="button" data-i="${i}" class="${o.selected ? 'on' : ''}"><span>${o.text}</span></button>`).join('');
  const r = btn.getBoundingClientRect();
  selPop.style.minWidth = `${r.width}px`;
  selPop.classList.add('open');
  // 下面放不下就往上开
  const hgt = selPop.offsetHeight;
  const top = r.bottom + 4 + hgt > window.innerHeight ? r.top - 4 - hgt : r.bottom + 4;
  selPop.style.left = `${Math.min(r.left, window.innerWidth - selPop.offsetWidth - 8)}px`;
  selPop.style.top = `${Math.max(8, top)}px`;
  selPop.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
}
selPop.addEventListener('click', (ev) => {
  const b = (ev.target as Element).closest<HTMLButtonElement>('button');
  if (!b || !selOpen) return;
  const { sel, btn } = selOpen;
  closeSel();
  if (sel.selectedIndex === +b.dataset.i!) return;
  sel.selectedIndex = +b.dataset.i!;
  btn.querySelector('span')!.textContent = sel.selectedOptions[0].text;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
});
document.addEventListener('pointerdown', (ev) => {
  const t = ev.target as Element;
  const btn = t.closest?.<HTMLElement>('.sel-btn');
  if (selPop.contains(t)) return;
  const again = !!btn && selOpen?.btn === btn;
  closeSel();
  if (btn) { ev.preventDefault(); if (!again) openSel(btn); }
  if (t.closest?.('.num-field button')) ev.preventDefault(); // 不抢焦点：焦点在面板里时面板不刷新
}, true);
window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeSel(); }, true);
window.addEventListener('resize', closeSel);

/** 数字框一步的大小：长度一个格栅步长，角度、圈数和设置面板里的值按自己的 step */
function numUnit(inp: HTMLInputElement): number {
  const step = +inp.step || 1;
  return inp.closest('#props') && step < 1 && inp.dataset.rf !== 'turns' ? prefs.gridStep : step;
}
document.addEventListener('click', (ev) => {
  const b = (ev.target as Element).closest?.<HTMLButtonElement>('.num-field button');
  if (!b) return;
  const inp = b.parentElement!.querySelector('input')!;
  inp.value = String(+(+inp.value + +b.dataset.d! * numUnit(inp)).toFixed(4));
  inp.dispatchEvent(new Event('change', { bubbles: true }));
});

// 数字框像 Blender 一样按住左右拖：在当前值上一步一步加减（长度 ±1 格，角度 ±15°，Shift 一步 0.1）；
// 没拖动就是点进去打字。改完面板会重画，所以每步按属性重新找输入框
const NUM_DRAG_PX = 8;
let numDrag = false;
document.addEventListener('pointerdown', (ev) => {
  const inp = (ev.target as Element).closest?.<HTMLInputElement>('#props input[type=number], .settings-panel input[type=number]');
  if (!inp || ev.button !== 0 || document.activeElement === inp) return;
  ev.preventDefault();
  const root = inp.closest('#props, .settings-panel')!;
  const attr = ['data-k', 'data-rf', 'data-road', 'data-sp', 'data-key', 'id'].find((a) => inp.hasAttribute(a))!;
  const query = `input[${attr}="${inp.getAttribute(attr)}"]`;
  const unit = numUnit(inp);
  const sx = ev.clientX, sy = ev.clientY, v0 = +inp.value;
  let moved = false;
  const stop = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', stop);
    document.body.classList.remove('num-drag');
    numDrag = false;
  };
  const move = (e: PointerEvent) => {
    const dx = e.clientX - sx;
    if (!moved) {
      // 手指竖着滑：是在滚动面板，不改数值
      if (e.pointerType === 'touch' && Math.abs(e.clientY - sy) >= 3 && Math.abs(e.clientY - sy) > Math.abs(dx)) { stop(); return; }
      if (Math.abs(dx) < 3) return;
      moved = true;
      document.body.classList.add('num-drag');
      if (root === props) { snapshot(); numDrag = true; }
    }
    const text = String(+(v0 + Math.round(dx / NUM_DRAG_PX) * (e.shiftKey ? 0.1 : unit)).toFixed(4));
    const cur = root.querySelector<HTMLInputElement>(query);
    if (!cur || cur.value === text) return;
    cur.value = text;
    cur.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const up = () => {
    stop();
    if (!moved) { inp.focus(); inp.select(); }
  };
  window.addEventListener('pointercancel', stop);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
});

// 分段开关（四边的自动 / 开口 / 封口）、药丸（挡块、专属路块）
props.addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement;
  const e = sel.size === 1 ? doc.elems[[...sel][0]] : null;
  if (!e) return;
  const segBtn = t.closest<HTMLButtonElement>('.seg-toggle button');
  const chipBtn = t.closest<HTMLButtonElement>('button.chip');
  const tip = /^tip-(\d)$/.exec(segBtn?.parentElement!.dataset.seg ?? '');
  const roadEnd = /^road-end-(\d)$/.exec(segBtn?.parentElement!.dataset.seg ?? '');
  if (e.kind === 'rail' && e.road && roadEnd) {
    const k = +roadEnd[1], v = segBtn!.dataset.v as 'auto' | 'open' | 'closed';
    if ((e.road.ends?.[k] ?? 'auto') === v) return;
    snapshot();
    const ends = [...(e.road.ends ?? ['auto', 'auto'])];
    ends[k] = v;
    if (ends.every((x) => x === 'auto')) delete e.road.ends; else e.road.ends = ends;
    props.dataset.id = '';
    rebuild();
    return;
  }
  if (e.kind === 'rail' && e.curve && segBtn?.parentElement!.dataset.seg === 'curve-handle') {
    const nd = e.curve.pts[Math.min(splineNode, e.curve.pts.length - 1)], split = segBtn.dataset.v === 'split';
    if (!!nd.split === split) return;
    snapshot();
    if (split) nd.split = true;
    else { delete nd.split; if (nd.out) nd.in = [-nd.out[0], -nd.out[1], -nd.out[2]]; } // 切回对称：进来的手柄镜像到出去的那根
    props.dataset.id = '';
    rebuild();
    return;
  }
  if (e.kind === 'rail' && e.curve && segBtn?.parentElement!.dataset.seg === 'curve-frame') {
    const parallel = segBtn.dataset.v === 'parallel';
    if ((e.curve.frame === 'parallel') === parallel) return;
    snapshot();
    if (parallel) e.curve.frame = 'parallel'; else delete e.curve.frame;
    props.dataset.id = '';
    rebuild();
    return;
  }
  if (e.kind === 'rail' && tip) {
    const k = +tip[1], round = segBtn!.dataset.v === 'round';
    if (!!e.tips?.[k] === round) return;
    snapshot();
    const tips: [boolean, boolean] = [...(e.tips ?? [false, false])] as [boolean, boolean];
    tips[k] = round;
    e.tips = tips[0] || tips[1] ? tips : undefined;
    props.dataset.id = '';
    rebuild();
    return;
  }
  if (e.kind === 'rail' && e.side && segBtn) {
    snapshot();
    const s = e.side;
    const key = segBtn.parentElement!.dataset.seg, v = segBtn.dataset.v;
    if (key === 'side-type') s.stone = v === 'stone' || undefined;
    else if (key === 'side-dir') s.dir = v === '1' ? 1 : -1;
    else if (key === 'end-0' || key === 'end-1') {
      const ends: [boolean, boolean] = [...(s.ends ?? [false, false])] as [boolean, boolean];
      ends[key === 'end-0' ? 0 : 1] = v === 'bend';
      s.ends = ends[0] || ends[1] ? ends : undefined;
    }
    props.dataset.id = '';
    rebuild();
    return;
  }
  if (segBtn) {
    const key = segBtn.parentElement!.dataset.seg!;
    const m = /^side-(\d)$/.exec(key);
    if (!m || e.kind !== 'box') return;
    const d = +m[1] as Dir, mode = segBtn.dataset.v as SideMode;
    if (sideMode(e, d) === mode) return;
    snapshot(); setSideMode(e, d, mode);
  } else if (chipBtn && e.kind === 'obj' && chipBtn.dataset.flag!.startsWith('stop:')) {
    snapshot(); toggleStopper(e, +chipBtn.dataset.flag!.slice(5));
  } else if (chipBtn && e.kind === 'obj') {
    const f = chipBtn.dataset.flag as 'noStopper' | 'noBase';
    snapshot(); e[f] = e[f] ? undefined : true;
  } else return;
  props.dataset.id = '';
  rebuild();
});
// 摆正：去掉倾斜
props.addEventListener('click', (ev) => {
  const b = (ev.target as Element).closest<HTMLButtonElement>('button[data-act="upright"]');
  const e = sel.size === 1 ? doc.elems[[...sel][0]] : null;
  if (!b || !e) return;
  snapshot();
  uprightElem(e);
  props.dataset.id = '';
  flash('已摆正');
  rebuild();
});

// 样条线：加点 / 删点（按钮）
props.addEventListener('click', (ev) => {
  const t = (ev.target as Element).closest<HTMLButtonElement>('[data-spn]');
  const e = sel.size === 1 ? doc.elems[[...sel][0]] : null;
  if (!t || t.disabled || e?.kind !== 'rail' || !e.curve) return;
  snapshot();
  const i = Math.min(splineNode, e.curve.pts.length - 1);
  if (t.dataset.spn === 'ins') splineNode = insertAfter(e.curve, i);
  else if (t.dataset.spn === 'close') {
    if (closeCurve(e.curve)) splineNode = Math.min(i, e.curve.pts.length - 1);
    else { undo.pop(); flash('这条曲线没法首尾相连', true); return; }
  } else if (t.dataset.spn === 'open') { openAt(e.curve, i); splineNode = 0; flash('断开了，拖端点可以把两头分开'); }
  else if (removePoint(e.curve, i)) splineNode = Math.min(i, e.curve.pts.length - 1);
  props.dataset.id = '';
  rebuild();
});

// 钢轨的段：添加 / 删除（按钮）
props.addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement;
  const e = sel.size === 1 ? doc.elems[[...sel][0]] : null;
  if (e?.kind !== 'rail' || (t.dataset.rpadd === undefined && t.dataset.rpdel === undefined)) return;
  snapshot();
  if (t.dataset.rpdel !== undefined) { if (e.pieces.length > 1) e.pieces.splice(+t.dataset.rpdel, 1); }
  else {
    const kind = e.pieces[e.pieces.length - 1]?.kind === 'mono' ? 'mono' : 'double';
    const a = t.dataset.rpadd;
    e.pieces.push(a === 'straight' ? { kind, len: 10, radius: 0, angle: 0, dz: 0 }
      : a === 'spiral' ? { kind, len: 0, radius: SPIRAL_RADIUS, angle: 360, dz: SPIRAL_SCREW }
        : { kind, len: 0, radius: 5, angle: a === 'left' ? 90 : -90, dz: 0 });
  }
  props.dataset.id = '';
  rebuild();
});

// ---------------- 文件 ----------------

function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// 下拉菜单：文件、导出
const fileMenu = document.getElementById('file-menu')!;
const fileBtn = document.getElementById('file-btn')!;
const viewMenu = document.getElementById('view-menu')!;
function closeMenus() { fileMenu.classList.remove('open'); viewMenu.classList.remove('open'); closeSubs(); }
/** 二级菜单：鼠标移上去就打开（同级的收起），移到普通项上收起；点标题切换（触屏靠这个，就地展开） */
const closeSubs = (keep?: Element) => fileMenu.querySelectorAll('.submenu.open').forEach((s) => { if (s !== keep) s.classList.remove('open'); });
fileMenu.addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse' || touchUI) return;
  const t = e.target as Element;
  const sub = t.closest('.submenu');
  if (sub) { closeSubs(sub); sub.classList.add('open'); } else if (t.closest('button')) closeSubs();
});
viewBtn.addEventListener('click', (e) => { e.stopPropagation(); const open = viewMenu.classList.contains('open'); closeMenus(); viewMenu.classList.toggle('open', !open); viewBtn.blur(); });
fileBtn.addEventListener('click', (e) => { e.stopPropagation(); viewMenu.classList.remove('open'); fileMenu.classList.toggle('open'); fileBtn.blur(); });
window.addEventListener('pointerdown', (e) => { const t = e.target as Node; if (!fileMenu.contains(t) && !viewMenu.contains(t) && !viewBtn.contains(t) && t !== fileBtn) closeMenus(); });
document.getElementById('scene-list')!.innerHTML = SCENES.map((sc, i) => `<button data-scene="${i}"><span>${sc.name}</span></button>`).join('');
/** 确认框（和设置面板一个样，不用浏览器自带的 confirm）：Enter 确定、Esc 或点外面取消 */
function askConfirm(text: string, ok = '确定'): Promise<boolean> {
  return new Promise((resolve) => {
    const mask = document.createElement('div');
    mask.className = 'confirm-mask';
    mask.innerHTML = `<div class="confirm-box"><p></p><div class="row"><button data-r="0">取消</button><button data-r="1" class="primary">${ok}</button></div></div>`;
    mask.querySelector('p')!.textContent = text;
    const done = (r: boolean) => { window.removeEventListener('keydown', key, true); mask.remove(); resolve(r); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      e.preventDefault(); e.stopPropagation();
      done(e.key === 'Enter');
    };
    mask.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLButtonElement>('button');
      if (b) done(b.dataset.r === '1');
      else if (e.target === mask) done(false);
    });
    window.addEventListener('keydown', key, true);
    document.body.appendChild(mask);
  });
}

fileMenu.addEventListener('click', async (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('button');
  if (!b) return;
  if (b.classList.contains('sub-trigger')) {
    const sub = b.parentElement!;
    // 鼠标悬停时已经打开了，点一下不要又收起来
    const open = touchUI ? !sub.classList.contains('open') : true;
    closeSubs(sub); sub.classList.toggle('open', open);
    return;
  }
  closeMenus();
  if (b.dataset.scene !== undefined) { setScene(+b.dataset.scene); return; }
  const act = b.dataset.act;
  if (act === 'new') setScene(-1);
  else if (act === 'history') void openHistory();
  else if (act === 'import') openImport();
  else if (act === 'copy') void copyMapCode();
  else if (act === 'nmo') void exportNmo();
  else if (act === 'rockoon-play') void exportRockoon('play');
  else if (act === 'rockoon-export') void exportRockoon('save');
  else if (act === 'obj' || act === 'glb') void exportModel(act);
  else if (act === 'check') void openCheck(false);
  else if (act === 'save-file') void saveFile();
  else if (act === 'open-file') fileInput.click();
  else if (act === 'import-model') modelInput.click();
});
/** 把当前地图的地图码放进剪贴板 */
async function copyMapCode() {
  if (!Object.keys(fullDoc().elems).length) { flash('地图是空的', true); return; }
  try {
    const code = await encodeShare(fullDoc());
    await navigator.clipboard.writeText(code);
    flash(`已复制地图码（${code.length} 个字符）`);
  } catch (e) { flash(`复制失败：${(e as Error).message}`, true); }
}

/** 弹一个对话框（和确认框一个样）：点外面、按 Esc 关闭 */
function openModal(html: string, cls: string): { box: HTMLElement; close: () => void } {
  const mask = document.createElement('div');
  mask.className = 'confirm-mask';
  mask.innerHTML = `<div class="confirm-box ${cls}">${html}</div>`;
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && document.querySelectorAll('.confirm-mask').length === 1) { e.stopPropagation(); close(); } };
  const close = () => { window.removeEventListener('keydown', key, true); mask.remove(); };
  mask.addEventListener('pointerdown', (e) => { if (e.target === mask) close(); });
  window.addEventListener('keydown', key, true);
  document.body.appendChild(mask);
  return { box: mask.firstElementChild as HTMLElement, close };
}

function openImport() {
  const { box, close } = openModal('<h3>导入地图码</h3><textarea rows="6" placeholder="把地图码粘贴到这里" spellcheck="false"></textarea><div class="row"><button data-r="0">取消</button><button data-r="1" class="primary">导入</button></div>', 'import-box');
  const text = box.querySelector('textarea')!;
  text.focus();
  box.addEventListener('click', async (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button');
    if (!b) return;
    if (b.dataset.r === '0') { close(); return; }
    try {
      const d = await decodeShare(text.value.replace(/\s+/g, ''));
      close();
      await switchMap(d);
      cleanDoc = null; // 导入的图直接进历史
      save();
      flash(`已导入${d.name ? `「${d.name}」` : '地图'}`);
    } catch { flash('这段地图码打不开，可能复制得不完整', true); }
  });
}

const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const mapTime = (t: number) => new Date(t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

async function openHistory() {
  await flushMap();
  const { box, close } = openModal('<h3>历史地图</h3><p class="hist-warn">清除本地网站数据或者更换设备会丢失记录，建议保存地图码！</p><div class="hist-list"></div><div class="row"><button data-close>关闭</button></div>', 'hist-box');
  const list = box.querySelector<HTMLElement>('.hist-list')!;
  const render = () => {
    const maps = listMaps(localStorage);
    list.innerHTML = maps.length ? maps.map((m) => `<div class="hist-row${m.id === mapId ? ' on' : ''}" data-id="${m.id}">
      <div class="hist-main"><b>${escHtml(m.name || UNNAMED)}</b><small>${m.count} 个元素 · ${mapTime(m.updated)}${m.id === mapId ? ' · 正在编辑' : ''}</small></div>
      <button data-a="rename">重命名</button>${m.id === mapId ? '' : '<button data-a="del">删除</button>'}
    </div>`).join('') : '<div class="hist-empty">还没有历史地图，编辑后会自动存在这里</div>';
  };
  render();
  const rename = (m: MapEntry, row: HTMLElement) => {
    const main = row.querySelector<HTMLElement>('.hist-main')!;
    main.innerHTML = `<input type="text" maxlength="40" value="${escHtml(m.name)}" placeholder="${UNNAMED}" spellcheck="false" />`;
    const inp = main.querySelector('input')!;
    inp.focus(); inp.select();
    let done = false;
    const commit = () => {
      if (done) return;
      done = true;
      const name = inp.value.trim();
      renameMap(localStorage, m.id, name);
      if (m.id === mapId) setMapName(name);
      render();
    };
    inp.addEventListener('blur', commit);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); e.stopPropagation(); });
  };
  box.addEventListener('click', async (e) => {
    const t = e.target as Element;
    if (t.closest('[data-close]')) { close(); return; }
    const row = t.closest<HTMLElement>('.hist-row');
    if (!row || t.closest('input')) return;
    const m = listMaps(localStorage).find((x) => x.id === row.dataset.id);
    if (!m) return;
    const a = t.closest<HTMLElement>('button')?.dataset.a;
    if (a === 'rename') { rename(m, row); return; }
    if (a === 'del') {
      if (await askConfirm(`删除「${m.name || UNNAMED}」？删除后找不回来`, '删除')) { removeMap(localStorage, m.id); render(); }
      return;
    }
    if (m.id === mapId) { close(); return; }
    try {
      const d = await decodeShare(m.code);
      // 在列表里改名只改了记录，地图码里还是旧名字
      if (m.name) d.name = m.name; else delete d.name;
      close();
      await switchMap(d, m.id);
      flash(`已打开「${m.name || UNNAMED}」`);
    } catch { flash('这张地图打不开了', true); }
  });
}

let exporting = false;
async function exportNmo() {
  if (exporting) return;
  if (embedded) { await exportToHost(false); return; }
  if (!await openCheck(true)) return;
  const file = `${fileName()}.nmo`;
  try {
    exporting = true;
    flash('正在生成 .nmo…');
    const { data, textures } = await exportBoxNmo(fullDoc());
    download(file, data as BlobPart, 'application/octet-stream');
    if (textures.size) {
      // 导入模型自带的贴图：游戏只从 Ballance/Textures 读外部贴图
      download(file.replace(/\.nmo$/, '_textures.zip'), zipStore([...textures].map(([name, d]) => ({ name, data: d }))) as BlobPart, 'application/zip');
      flash(`已导出 ${file}，导入模型的 ${textures.size} 张贴图在 _textures.zip 里：解压到 Ballance/Textures 才显示得出来`);
    } else flash(`已导出 ${file}`);
  } catch (err) { console.error(err); flash(`导出失败：${(err as Error).message}`, true); }
  finally { exporting = false; }
}
/**
 * 交给 Rockoon：它对应一个确定的游戏实例，保存位置由它决定，这里不让用户选目录。
 * 内嵌在 Rockoon 里时直接导出交过去；在浏览器里就用 rockoon://bvm 深链把地图码交过去（大地图走剪贴板），
 * Rockoon 在内嵌的制图器里打开这张图，再导出、保存（action = play 时接着启动）
 */
async function exportRockoon(action: Exclude<RockoonAction, 'open'>) {
  if (exporting) return;
  if (embedded) { await exportToHost(action === 'play'); return; }
  const full = fullDoc();
  if (!Object.keys(full.elems).length) { flash('地图是空的', true); return; }
  let link;
  try {
    link = await bvmLink(await encodeShare(full), currentMapName(), mapId, action,
      () => askConfirm('这张图比较大，放不进链接，要经剪贴板交给 Rockoon：剪贴板里原来的内容会被替换（Rockoon 读完就清空）。继续？', '继续'));
  } catch (err) { console.error(err); flash(`交给 Rockoon 失败：${(err as Error).message}`, true); return; }
  if (!link) return;
  // 地图码、剪贴板都要一点时间，浏览器可能已经不认这次点击了：这时再让用户点一下（打开外部程序要求刚点过）
  const ua = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  if (ua && !ua.isActive && !await askConfirm(action === 'play' ? '交给 Rockoon 试玩这张图？' : '交给 Rockoon 保存这张图？', '打开 Rockoon')) return;
  const via = link.viaClipboard ? '（经剪贴板交过去，Rockoon 读完会清空剪贴板）' : '';
  flash(action === 'play' ? `正在交给 Rockoon 试玩${via}` : `正在交给 Rockoon 保存${via}`);
  if (await launchRockoon(link.url)) return;
  // 几秒都没切到 Rockoon：多半没装或者版本太旧，问一句再打开下载页（这一下点击也让浏览器放行新标签页）
  if (await askConfirm('Rockoon 好像没有启动：可能还没装，或者版本太旧，不支持从 BVM 接收地图。去下载 Rockoon？', '去下载')) window.open(ROCKOON_DOWNLOAD, '_blank', 'noopener');
}
/** 内嵌在 Rockoon 里：生成好交给 Rockoon，它写进当前游戏的 ModLoader/Maps（play：接着启动） */
async function exportToHost(play: boolean) {
  if (!await openCheck(true)) return;
  const file = `${fileName()}.nmo`;
  try {
    exporting = true;
    flash('正在生成 .nmo…');
    const { data, textures } = await exportBoxNmo(fullDoc());
    const r = await saveToHost(file, data, textures, play);
    if (r.ok) flash(play ? `已放进游戏的地图目录，正在启动 ${file}` : `已放进游戏的地图目录：${file}`);
    else if (r.message) flash(r.message, true);
  } catch (err) { console.error(err); flash(`导出失败：${(err as Error).message}`, true); }
  finally { exporting = false; }
}
/** 内嵌时「保存为文件」、导出模型：交给 Rockoon 写进游戏的地图目录。等回话时不占着 exporting：旧版 Rockoon 不认这条消息，不会回 */
async function sendFileToHost(file: string, data: Uint8Array) {
  flash(`正在交给 Rockoon 保存 ${file}…`);
  const r = await saveFileToHost(file, data);
  if (r.ok) flash(`已保存到游戏的地图目录：${file}`);
  else flash(`保存 ${file} 失败：${r.message || 'Rockoon 没有说明原因'}`, true);
}
/** Rockoon 的地图列表里点了「在制图器中编辑」：把这个 .nmo 当成一张新地图打开（当前地图留在历史里） */
async function openFromHost(name: string, data: Uint8Array) {
  closeMenus();
  flash(`正在打开 ${name}…`);
  try {
    const res = await importModelFile(new File([data as BlobPart], name), []);
    const src = buildImport(res, 1);
    if (!src.length) { flash(`${name} 里没有能放进地图的东西`, true); return; }
    const d: Doc = { elems: {}, nextId: 1, name: name.replace(/\.(nmo|cmo)$/i, '') };
    pasteElems(d, src);
    await switchMap(d);
    flash(`已打开 ${name}：${Object.keys(d.elems).length} 个元素。导出时同名文件会覆盖原图，想留着原图就先在顶栏改个名字`);
  } catch (err) { console.error(err); flash(`打开 ${name} 失败：${(err as Error).message}`, true); }
}
/** 浏览器里的 BVM 通过深链交过来的地图码：在这里打开（同一张图沿用它的编号，反复试玩不新建历史），再按 action 保存 / 试玩 */
async function openCodeFromHost(code: string, name: string, id: string, action: RockoonAction) {
  closeMenus();
  try {
    const d = await decodeShare(code);
    if (name) d.name = name;
    await switchMap(d, /^[\w-]{1,40}$/.test(id) ? id : newMapId());
  } catch (err) { console.error(err); flash(`打开交过来的地图失败：${(err as Error).message}`, true); return; }
  if (action === 'open') { flash(`已打开「${doc.name || UNNAMED}」`); return; }
  await exportToHost(action === 'play');
}
initHostBridge({
  openFile: (name, data) => void openFromHost(name, data),
  openCode: (code, name, id, action) => void openCodeFromHost(code, name, id, action),
  theme: (t) => applyTheme(t),
});
/** 导出 .glb / .obj（zip）：和 NMO 一样是占位符；不进游戏，所以不先做关卡检查 */
async function exportModel(fmt: 'obj' | 'glb') {
  if (exporting) return;
  if (!Object.keys(fullDoc().elems).length) { flash('地图是空的', true); return; }
  const base = fileName();
  const file = `${base}.${fmt === 'obj' ? 'zip' : 'glb'}`;
  try {
    exporting = true;
    flash(`正在生成 ${file}…`);
    const { data } = fmt === 'obj' ? await exportBoxObj(fullDoc(), base) : await exportBoxGlb(fullDoc());
    if (embedded) { exporting = false; await sendFileToHost(file, data); return; }
    download(file, data as BlobPart, fmt === 'obj' ? 'application/zip' : 'model/gltf-binary');
    flash(`已导出 ${file}`);
  } catch (err) { console.error(err); flash(`导出失败：${(err as Error).message}`, true); }
  finally { exporting = false; }
}

// ---------------- 主题、设置 ----------------

/** 当前生效的明暗：一般就是 prefs.theme；内嵌在 Rockoon 里时跟着 Rockoon，不记进偏好（单独打开 BVM 时还是自己的设置） */
let curTheme: 'dark' | 'light' = prefs.theme;
function applyTheme(t: 'dark' | 'light') {
  curTheme = t;
  if (!embedded) { prefs.theme = t; savePrefs(); }
  document.documentElement.dataset.theme = t;
  const g = GRID_THEMES[t];
  (scene.background as THREE.Color).set(g.bg);
  themeGrid(gridGroup, g);
  const label = document.querySelector('#theme .theme-label');
  if (label) label.textContent = t === 'dark' ? '暗色' : '亮色';
}
applyTheme(hostTheme ?? prefs.theme);
// 内嵌在 Rockoon 里：主题开关（顶栏、「更多」菜单）藏起来，明暗由 Rockoon 决定
if (embedded) document.querySelectorAll('#theme, #more-menu [data-more="theme"]').forEach((b) => b.remove());
document.getElementById('theme')?.addEventListener('click', (e) => { applyTheme(curTheme === 'dark' ? 'light' : 'dark'); (e.currentTarget as HTMLButtonElement).blur(); });

// 设置：和帮助一样占满页面的半透明弹窗，左边分页，右边内容。点弹窗外面、右上角、Esc 关闭，记住上次看的那一页
const SET_PAGES: [string, string][] = [['map', '全图设置'], ['edit', '编辑'], ['ui', '界面'], ['keys', '快捷键'], ['about', '关于']];
/** 手机没有键盘，不显示快捷键这一页 */
const setPages = () => (touchUI ? SET_PAGES.filter(([id]) => id !== 'keys') : SET_PAGES);
const settingsModal = document.createElement('div');
settingsModal.id = 'settings-modal';
settingsModal.hidden = true;
settingsModal.innerHTML = `
  <div class="help-win" role="dialog" aria-label="设置">
    <nav class="help-nav"></nav>
    <article class="help-body"><div id="settings-panel" class="settings-panel help-doc"></div></article>
    <button class="help-close" title="关闭（Esc）"><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" /></svg></button>
  </div>`;
document.body.appendChild(settingsModal);
const settingsPanel = settingsModal.querySelector<HTMLElement>('#settings-panel')!;
const settingsNav = settingsModal.querySelector<HTMLElement>('.help-nav')!;
const settingsBody = settingsModal.querySelector<HTMLElement>('.help-body')!;
const aboutHtml = (document.getElementById('about-tpl') as HTMLTemplateElement).innerHTML;
const settingsOpen = () => !settingsModal.hidden;
/** 切到某一页：往后从右边滑进来，往前从左边（0 是不要动效，重新渲染时用） */
function showSetPage(id: string, dir: number | null = 0) {
  const pages = setPages().map(([p]) => p);
  const page = pages.includes(id) ? id : pages[0];
  if (prefs.settingsPage !== page) { prefs.settingsPage = page; savePrefs(); }
  settingsPanel.querySelectorAll<HTMLElement>('section[data-page]').forEach((p) => { p.hidden = p.dataset.page !== page; });
  settingsNav.querySelectorAll<HTMLElement>('a').forEach((a) => a.classList.toggle('on', a.dataset.set === page));
  if (dir === null) return;
  settingsBody.scrollTop = 0;
  settingsPanel.classList.remove('enter-next', 'enter-prev', 'enter');
  void settingsPanel.offsetWidth; // 重新触发动画
  settingsPanel.classList.add(dir > 0 ? 'enter-next' : dir < 0 ? 'enter-prev' : 'enter');
}
function openSettings() {
  settingsNav.innerHTML = `<div class="help-brand"><span class="logo"></span>设置</div>${setPages().map(([id, n]) => `<a href="#" data-set="${id}">${n}</a>`).join('')}`;
  renderSettings();
  settingsModal.hidden = false;
  requestAnimationFrame(() => settingsModal.classList.add('shown'));
  showSetPage(prefs.settingsPage);
}
function closeSettings() {
  if (!settingsOpen()) return;
  keyCapture = null; pendingBare = null;
  settingsModal.classList.remove('shown');
  setTimeout(() => { if (!settingsModal.classList.contains('shown')) settingsModal.hidden = true; }, 180);
}
settingsModal.addEventListener('click', (e) => {
  const t = e.target as Element;
  const go = t.closest<HTMLElement>('[data-set]');
  if (go) {
    e.preventDefault();
    const ids = setPages().map(([p]) => p);
    showSetPage(go.dataset.set!, Math.sign(ids.indexOf(go.dataset.set!) - ids.indexOf(prefs.settingsPage)));
    return;
  }
  if (t.closest('[data-changelog]')) { e.preventDefault(); openChangelog(); return; }
  if (t === settingsModal || t.closest('.help-close')) closeSettings();
});

// 快捷键这一页：每个动作一行，右边是它的按键（最多 MAX_BINDS 个）。点按键进入等待，按下新的键就改绑；「+」再加一个；
// 悬停时按键右上角的 × 去掉它。按键在别的动作上时从那边移过来。顶上的搜索框按动作名、分组、按键筛选
let keyCapture: { id: string; index: number } | null = null;
/** 等待中按下了单独的修饰键：松开时还没按别的键，才算绑定这个修饰键 */
let pendingBare: string | null = null;
let keysQuery = '';
const comboText = (k: string) => tokens(k).join('+');
const keyFind = (d: (typeof KEY_DEFS)[number]) => `${d.label} ${d.group} ${bindsOf(d.id).map(comboText).join(' ')}`.toLowerCase();
const keyMatch = (find: string) => keysQuery.trim().toLowerCase().split(/\s+/).every((w) => find.includes(w));
function keysHtml() {
  const row = (d: (typeof KEY_DEFS)[number]) => {
    const ks = bindsOf(d.id), changed = !isDefaultKeys(d.id), find = keyFind(d);
    const chips = ks.map((k, i) => `<span class="key-chip"><button class="key-bind" data-i="${i}" title="点一下，再按新的键">${tokens(k).map((c) => `<kbd>${c}</kbd>`).join('')}</button>`
      + `<button class="key-del" data-i="${i}" title="去掉这个按键">×</button></span>`).join('');
    const add = !ks.length ? '<button class="key-bind none" data-i="0" title="点一下，再按键">未设置</button>'
      : ks.length < MAX_BINDS ? `<button class="key-add" data-i="${ks.length}" title="再加一个按键">+</button>` : '';
    return `<div class="key-row${changed ? ' changed' : ''}" data-key-id="${d.id}" data-find="${escHtml(find)}"${keyMatch(find) ? '' : ' hidden'}>`
      + `<span class="key-name"><span>${d.label}</span>${d.note ? `<small>${d.note}</small>` : ''}</span>`
      + `<span class="key-acts">${changed ? '<button class="key-reset" title="恢复默认按键">↺</button>' : ''}${chips}${add}</span></div>`;
  };
  const groups = [...new Set(KEY_DEFS.map((d) => d.group))].map((g) => {
    const ds = KEY_DEFS.filter((d) => d.group === g);
    return `<div class="key-group"${ds.some((d) => keyMatch(keyFind(d))) ? '' : ' hidden'}><h3>${g}</h3>${ds.map(row).join('')}</div>`;
  }).join('');
  const any = KEY_DEFS.some((d) => keyMatch(keyFind(d)));
  return '<section data-page="keys"><h1>快捷键</h1>'
    + `<div class="keys-top"><input id="keys-search" type="search" placeholder="搜索动作或按键，例如：复制、Ctrl" spellcheck="false" value="${escHtml(keysQuery)}"><button id="keys-reset" title="所有动作恢复默认按键">全部恢复默认</button></div>`
    + `<p class="set-note">点按键，再按新的键就改绑；点 <b>+</b> 再加一个按键（每个动作最多 ${MAX_BINDS} 个），鼠标停在按键上点 <b>×</b> 去掉。按键已经在别的动作上时，会从那边移过来。<kbd>Esc</kbd> 取消。</p>`
    + `${groups}<p class="keys-empty set-note"${any ? ' hidden' : ''}>没有找到，换个词试试</p>`
    + '<div class="key-group fixed"><h3>固定的按键</h3><p class="set-note"><kbd>Esc</kbd> 取消、回到选择工具，<kbd>Enter</kbd> 确定，移动和旋转时 <kbd>X</kbd> <kbd>Y</kbd> <kbd>Z</kbd> 限轴、数字键输入距离和角度，方向键和 <kbd>PageUp</kbd> <kbd>PageDown</kbd> 微调位置，<kbd>F1</kbd> 帮助。</p></div></section>';
}
/** 搜索框打字：只切换显示，不重画（输入框不丢焦点） */
function filterKeys() {
  let any = false;
  settingsPanel.querySelectorAll<HTMLElement>('.key-group:not(.fixed)').forEach((g) => {
    let shown = false;
    g.querySelectorAll<HTMLElement>('.key-row').forEach((r) => { const ok = keyMatch(r.dataset.find!); r.hidden = !ok; shown ||= ok; });
    g.hidden = !shown;
    any ||= shown;
  });
  settingsPanel.querySelector<HTMLElement>('.keys-empty')!.hidden = any;
}
function keysChanged() { prefs.keys = savedKeys(); savePrefs(); syncKeyLabels(); }
function endKeyCapture() { keyCapture = null; pendingBare = null; renderSettings(); }
/** 按键从别的动作上移走了：说一声，哪些动作因此没有按键了 */
function tellTaken(taken: (typeof KEY_DEFS)[number][]) {
  if (!taken.length) return;
  const none = taken.filter((d) => !keyOf(d.id));
  flash(`按键原来在「${taken.map((d) => d.label).join('、')}」上，已经移过来${none.length ? `；「${none.map((d) => d.label).join('、')}」现在未设置` : ''}`, none.length > 0);
}
function commitKey(combo: string) {
  const { id, index } = keyCapture!;
  const taken = assignKey(id, combo, index);
  keysChanged();
  endKeyCapture();
  tellTaken(taken);
}
/** 等待改绑时按下的键。按住类和漫游只能是单个键；单独的修饰键松开时才算 */
function captureKey(e: KeyboardEvent) {
  e.preventDefault();
  if (e.repeat) return;
  const name = keyName(e), d = keyDef(keyCapture!.id);
  if (name === 'escape') { endKeyCapture(); return; }
  if (name === 'f1') { flash('F1 固定是帮助，不能改绑', true); return; }
  if (isBareModifier(name)) {
    if (d.single && name !== 'meta' && (d.fly || name !== 'shift')) pendingBare = name;
    return;
  }
  pendingBare = null;
  if (d.single && (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey)) { flash('这一项只能用单个键', true); return; }
  commitKey(d.single ? name : comboOf(e));
}
settingsModal.addEventListener('pointerdown', (e) => {
  if (keyCapture && !(e.target as Element).closest('.key-bind, .key-add')) endKeyCapture();
}, true);
settingsPanel.addEventListener('click', (e) => {
  const t = e.target as Element;
  const id = t.closest<HTMLElement>('[data-key-id]')?.dataset.keyId;
  const kb = id ? t.closest<HTMLElement>('.key-bind, .key-add') : null;
  if (id && kb) {
    const index = +kb.dataset.i!;
    if (keyCapture) renderSettings();
    keyCapture = { id, index };
    const b = settingsPanel.querySelector<HTMLElement>(`[data-key-id="${id}"] :is(.key-bind, .key-add)[data-i="${index}"]`)!;
    b.classList.add('wait');
    b.textContent = '按下按键…';
  } else if (id && t.closest('.key-del')) { removeKey(id, +t.closest<HTMLElement>('.key-del')!.dataset.i!); keysChanged(); renderSettings(); }
  else if (id && t.closest('.key-reset')) { const taken = resetKey(id); keysChanged(); renderSettings(); tellTaken(taken); }
  else if (t.closest('#keys-reset')) { resetKeys(); keysChanged(); renderSettings(); flash('快捷键已全部恢复默认'); }
  // 意见与反馈：点击时顺便复制群号
  const qq = t.closest<HTMLElement>('a.qq');
  if (qq) void navigator.clipboard.writeText(qq.dataset.qq!).then(() => flash(`已复制群号 ${qq.dataset.qq}`), () => flash(`QQ 群号：${qq.dataset.qq}`));
});
settingsPanel.addEventListener('input', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id !== 'keys-search') return;
  keysQuery = t.value;
  filterKeys();
});
// 开着设置时键盘只给弹窗：Esc 关闭，别的键不传给编辑器（数字框照常输入）
window.addEventListener('keydown', (e) => {
  if (!settingsOpen()) return;
  e.stopImmediatePropagation();
  if (keyCapture) captureKey(e);
  else if (e.key === 'Escape') { e.preventDefault(); closeSettings(); }
}, true);
window.addEventListener('keyup', (e) => {
  if (!settingsOpen()) return;
  e.stopImmediatePropagation();
  if (keyCapture && pendingBare === keyName(e)) commitKey(pendingBare);
}, true);
const SETTING_FIELDS: { key: keyof MapSettings; label: string; hint: string; step: number }[] = [
  { key: 'guardTop', label: '护栏顶部高度', hint: '横杆顶部离路面（默认 2.6）', step: 0.05 },
  { key: 'guardPostDepth', label: '护栏立柱深度', hint: '立柱伸到路面以下（默认 2）', step: 0.05 },
  { key: 'guardOffset', label: '护栏离路边', hint: '管中心在路边外侧多远', step: 0.05 },
  { key: 'guardRadius', label: '护栏管半径', hint: '', step: 0.01 },
  { key: 'nailDepth', label: '铆钉深度', hint: '铆钉顶部在路面以下', step: 0.05 },
];
function renderSettings() {
  const st = mapSettings();
  const seg = (id: string, opts: [string, string][], cur: string) => `<span class="seg-toggle" id="${id}">${opts.map(([v, n]) => `<button data-v="${v}" class="${v === cur ? 'on' : ''}">${n}</button>`).join('')}</span>`;
  const scrolled = settingsBody.scrollTop;
  settingsPanel.innerHTML = '<section data-page="map"><h1>全图设置</h1>'
    + SETTING_FIELDS.map((f) => `<label><span>${f.label}<small>${f.hint}</small></span><input type="number" data-key="${f.key}" step="${f.step}" value="${st[f.key]}"></label>`).join('')
    + '<div class="row"><button id="settings-reset-map">恢复默认</button></div></section><section data-page="edit"><h1>编辑</h1>'
    + `<label><span>格栅步长<small>打开格栅时位置和尺寸的步长（默认 1）</small></span><input type="number" id="grid-step" step="0.25" min="0.05" value="${prefs.gridStep}"></label>`
    + `<label><span>护栏端头内缩<small>点路边放整条直边时，两头各往里缩（默认 1.5）</small></span><input type="number" id="guard-inset" step="0.25" min="0" value="${prefs.guardInset}"></label>`
    + `<label><span>自动对齐范围<small>拖动时只和这么近（离选中的东西）的元素对齐，太大容易对到远处不相干的东西（默认 20，一格路宽 5）</small></span><input type="number" id="align-range" step="5" min="1" value="${prefs.alignRange}"></label>`
    + `<label class="stack"><span>自动追踪<small>点选时视角移到它上面：不拉近，太近时按 F 的距离拉远</small></span>${seg('follow', [['off', '关'], ['on', '开']], prefs.followPick ? 'on' : 'off')}</label>`
    + `<label class="stack"><span>坐标系<small>游戏坐标系 Y 朝上，数字和 Ballance 里一致；数学坐标系 Z 朝上</small></span>${seg('coord', [['game', '游戏坐标系'], ['math', '数学坐标系']], prefs.coordSys === 'math' ? 'math' : 'game')}</label>`
    + '<div class="row"><button id="settings-reset-edit">恢复默认</button></div></section><section data-page="ui"><h1>界面</h1>'
    + `<label class="stack"><span>机关显示<small>只影响编辑器里的显示，导出仍用占位符</small></span>${seg('module-view', [['model', '机关模型'], ['placeholder', '占位符']], modelView ? 'model' : 'placeholder')}</label>`
    + `<label class="stack"><span>AI 制图（实验）<small>极其不稳定，效果不佳，仅供娱乐。打开后顶栏多一个「AI」按钮，需要你自己的模型服务 API Key</small></span>${seg('ai-on', [['off', '关'], ['on', '开']], prefs.aiOn ? 'on' : 'off')}</label>`
    + `<label class="stack"><span>路面切分线<small>调试用：显示路面内部是怎么切的</small></span>${seg('wire', [['off', '关'], ['on', '开']], wireOn ? 'on' : 'off')}</label>`
    + `</section>${keysHtml()}<section data-page="about" class="about-panel">${aboutHtml}</section>`;
  enhanceFields(settingsPanel);
  settingsPanel.querySelectorAll<HTMLInputElement>('input[data-key]').forEach((inp) => inp.addEventListener('change', () => {
    const v = Number(inp.value);
    if (!Number.isFinite(v)) return;
    snapshot();
    doc.settings = { ...(doc.settings ?? {}), [inp.dataset.key!]: v };
    rebuild();
  }));
  settingsPanel.querySelector<HTMLInputElement>('#grid-step')!.addEventListener('change', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (Number.isFinite(v) && v > 0) { prefs.gridStep = v; savePrefs(); } else (e.target as HTMLInputElement).value = String(prefs.gridStep);
  });
  settingsPanel.querySelector<HTMLInputElement>('#align-range')!.addEventListener('change', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (Number.isFinite(v) && v > 0) { prefs.alignRange = v; savePrefs(); } else (e.target as HTMLInputElement).value = String(prefs.alignRange);
  });
  settingsPanel.querySelector<HTMLInputElement>('#guard-inset')!.addEventListener('change', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (Number.isFinite(v) && v >= 0) { prefs.guardInset = v; savePrefs(); } else (e.target as HTMLInputElement).value = String(prefs.guardInset);
  });
  const segClick = (id: string, fn: (v: string) => void) => settingsPanel.querySelectorAll<HTMLButtonElement>(`#${id} button`).forEach((b) => b.addEventListener('click', () => { fn(b.dataset.v!); renderSettings(); }));
  segClick('module-view', (v) => { modelView = v === 'model'; prefs.modelView = modelView; savePrefs(); renderLib(); rebuild(); });
  segClick('ai-on', (v) => {
    prefs.aiOn = v === 'on'; savePrefs(); syncAi();
    if (prefs.aiOn) flash('AI 制图已打开：实验功能，极其不稳定，仅供娱乐', true);
  });
  segClick('wire', (v) => { wireOn = v === 'on'; rebuild(); });
  segClick('follow', (v) => { prefs.followPick = v === 'on'; savePrefs(); });
  segClick('coord', (v) => { prefs.coordSys = v === 'math' ? 'math' : 'game'; savePrefs(); applyCoordSys(); });
  settingsPanel.querySelector('#settings-reset-map')!.addEventListener('click', () => { snapshot(); delete doc.settings; rebuild(); renderSettings(); });
  settingsPanel.querySelector('#settings-reset-edit')!.addEventListener('click', () => { prefs.gridStep = 1; prefs.guardInset = 1.5; prefs.alignRange = 20; savePrefs(); renderSettings(); });
  showSetPage(prefs.settingsPage, null);
  settingsBody.scrollTop = scrolled;
}
document.getElementById('settings')!.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  openSettings();
});


// ---------------- 视图立方体（右上角）：显示 XYZ 朝向，点一个面切到这个方向的正交视图，转视角时自动回到透视 ----------------

/** 正交视图：开着时画面和拾取都用 orthoCam（每帧跟着透视相机的位置、朝向，视野按到视图中心的距离算） */
let orthoOn = false;
let orthoFace = '';
const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -5000, 5000);
orthoCam.up.set(0, 0, 1);
function viewCam(): THREE.Camera { return orthoOn ? orthoCam : camera; }
function syncOrtho() {
  if (!orthoOn) return;
  const h = camera.position.distanceTo(controls.target) * Math.tan((camera.fov * Math.PI) / 360);
  orthoCam.left = -h * camera.aspect; orthoCam.right = h * camera.aspect; orthoCam.top = h; orthoCam.bottom = -h;
  orthoCam.position.copy(camera.position);
  orthoCam.quaternion.copy(camera.quaternion);
  orthoCam.updateProjectionMatrix();
  orthoCam.updateMatrixWorld();
}
function setOrtho(on: boolean, face = '') {
  if (orthoOn === on && orthoFace === face) return;
  orthoOn = on; orthoFace = face;
  syncOrtho();
  cubeLabel.textContent = on ? `正交 · ${face}` : '透视';
  cubeWrap.classList.toggle('ortho', on);
}

const cubeWrap = document.createElement('div');
cubeWrap.id = 'viewcube';
cubeWrap.innerHTML = '<div class="vc-label">透视</div>';
host.appendChild(cubeWrap);
const cubeLabel = cubeWrap.querySelector<HTMLElement>('.vc-label')!;
const CUBE_PX = 112;
const cubeRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
cubeRenderer.setPixelRatio(window.devicePixelRatio);
cubeRenderer.setSize(CUBE_PX, CUBE_PX);
cubeWrap.prepend(cubeRenderer.domElement);
const cubeScene = new THREE.Scene();
const cubeCam = new THREE.OrthographicCamera(-2.05, 2.05, 2.05, -2.05, 0.1, 20);
/** 六个面：BoxGeometry 的面顺序 +X、-X、+Y、-Y、+Z、-Z */
const FACES: { n: THREE.Vector3; label: string; name: string }[] = [
  { n: new THREE.Vector3(1, 0, 0), label: '右', name: '右（+X）' },
  { n: new THREE.Vector3(-1, 0, 0), label: '左', name: '左（-X）' },
  { n: new THREE.Vector3(0, 1, 0), label: '后', name: '后（+Y）' },
  { n: new THREE.Vector3(0, -1, 0), label: '前', name: '前（-Y）' },
  { n: new THREE.Vector3(0, 0, 1), label: '顶', name: '顶（+Z）' },
  { n: new THREE.Vector3(0, 0, -1), label: '底', name: '底（-Z）' },
];
function faceTex(label: string) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#26324a';
  g.font = '600 54px system-ui, "Microsoft YaHei", sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(label, 64, 68);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
const FACE_COLOR = 0xc9d6ee, FACE_HOVER = 0x8fb4ff, FACE_ON = 0x6fe0a0;
const faceMats = FACES.map((f) => new THREE.MeshBasicMaterial({ map: faceTex(f.label), color: FACE_COLOR, transparent: true, opacity: 0.92 }));
const cubeMesh = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.5, 1.5), faceMats);
cubeScene.add(cubeMesh);
cubeScene.add(new THREE.LineSegments(new THREE.EdgesGeometry(cubeMesh.geometry), new THREE.LineBasicMaterial({ color: 0x3a4660 })));
// 坐标轴：从立方体的一个角伸出去，末端标 X / Y / Z
function axisLabel(text: string, color: string) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = color; g.beginPath(); g.arc(32, 32, 26, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#0d1424'; g.font = '700 34px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 32, 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false }));
  s.scale.setScalar(0.42);
  s.renderOrder = 2;
  return s;
}
const O = new THREE.Vector3(-0.75, -0.75, -0.75);
const cubeAxes = new THREE.Group();
cubeScene.add(cubeAxes);
/** 立方体旁边的三根轴：方向不变，名字和颜色跟着坐标系 */
function syncCubeAxes() {
  cubeAxes.clear();
  const COL: Record<string, string> = { X: '#ff6b6b', Y: '#6bdc87', Z: '#6ba4ff' };
  ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const).forEach(([x, y, z], i) => {
    const d = new THREE.Vector3(x, y, z), t = AXIS_NAME[i], col = COL[t];
    const end = O.clone().addScaledVector(d, 1.95);
    const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([O, end]), new THREE.LineBasicMaterial({ color: col, depthTest: false }));
    l.renderOrder = 1;
    const s = axisLabel(t, col);
    s.position.copy(end).addScaledVector(d, 0.18);
    cubeAxes.add(l, s);
  });
}
syncCubeAxes();
let cubeHover = -1;
const cubeRay = new THREE.Raycaster();
function cubePick(e: MouseEvent): number {
  const r = cubeRenderer.domElement.getBoundingClientRect();
  cubeRay.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), cubeCam);
  const h = cubeRay.intersectObject(cubeMesh)[0];
  return h?.face ? h.face.materialIndex : -1;
}
cubeRenderer.domElement.addEventListener('pointermove', (e) => { cubeHover = cubePick(e); cubeRenderer.domElement.style.cursor = cubeHover >= 0 ? 'var(--cur-pointer, pointer)' : ''; });
cubeRenderer.domElement.addEventListener('pointerleave', () => { cubeHover = -1; });
cubeRenderer.domElement.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  const i = cubePick(e);
  if (i >= 0) viewFrom(i);
});
cubeLabel.addEventListener('click', () => setOrtho(false));
cubeLabel.title = '点击回到透视视图';

/** 平滑转到某个面的方向（视图中心、距离不变），转完切成正交 */
let viewAnim: { q0: THREE.Quaternion; q1: THREE.Quaternion; off: THREE.Vector3; k: number; face: number } | null = null;
function viewFrom(i: number) {
  if (fly) return;
  const off = camera.position.clone().sub(controls.target);
  // 正上 / 正下方差一点点，免得朝上的方向和视线平行
  const to = FACES[i].n.clone();
  if (Math.abs(to.z) > 0.5) to.y = -1e-4 * Math.sign(to.z || 1);
  to.normalize();
  viewAnim = { q0: new THREE.Quaternion(), q1: new THREE.Quaternion().setFromUnitVectors(off.clone().normalize(), to), off, k: 0, face: i };
  zoomGoal = null; camAnim = null;
}
function tickViewAnim(dt: number) {
  if (!viewAnim) return;
  const a = viewAnim;
  a.k = Math.min(1, a.k + dt / 0.3);
  const e = 1 - (1 - a.k) ** 3;
  const q = a.q0.clone().slerp(a.q1, e);
  camera.position.copy(controls.target).add(a.off.clone().applyQuaternion(q));
  camera.lookAt(controls.target);
  if (a.k >= 1) { viewAnim = null; setOrtho(true, FACES[a.face].name); }
}
// 转视角（中键环视，不按 Shift）、进入漫游：回到透视
el.addEventListener('pointerdown', (e) => {
  if ((e.button === 1 && !e.shiftKey) || e.button === 2) { viewAnim = null; setOrtho(false); }
}, true);

/** 立方体在视图右上角；属性面板在右边时让开它 */
let cubeRight = -1;
function placeViewCube() {
  let right = 12;
  if (prefs.side === 'left' && !props.hidden && props.classList.contains('shown')) right = props.offsetWidth + 20;
  if (right !== cubeRight) { cubeRight = right; cubeWrap.style.right = `${right}px`; }
}
/** 帧数：一秒里真正画了多少帧（画面没变不画，所以静止时是 0）。放在视图左上角，左边有面板时让开 */
const fpsEl = document.createElement('div');
fpsEl.id = 'fps';
fpsEl.textContent = '0 FPS';
host.appendChild(fpsEl);
let fpsLeft = -1, fpsAt = performance.now(), fpsBase = 0;
function tickFps(now: number) {
  let left = 12;
  if (prefs.side !== 'left' && !props.hidden && props.classList.contains('shown')) left = props.offsetWidth + 20;
  if (left !== fpsLeft) { fpsLeft = left; fpsEl.style.left = `${left}px`; }
  if (now - fpsAt < 1000) return;
  fpsEl.textContent = `${Math.round(((renderCount - fpsBase) * 1000) / (now - fpsAt))} FPS`;
  fpsAt = now;
  fpsBase = renderCount;
}
const tmpQ = new THREE.Quaternion();
function renderViewCube() {
  tmpQ.copy(camera.quaternion);
  cubeCam.position.set(0, 0, 6).applyQuaternion(tmpQ);
  cubeCam.quaternion.copy(tmpQ);
  cubeCam.updateMatrixWorld();
  faceMats.forEach((m, i) => m.color.setHex(i === cubeHover ? FACE_HOVER : orthoOn && FACES[i].name === orthoFace ? FACE_ON : FACE_COLOR));
  cubeRenderer.render(cubeScene, cubeCam);
}

// ---------------- 修饰键：Ctrl 改尺寸（侧面下半截改厚度）/ Alt 拉坡，换鼠标指针并在指针旁边显示当前模式 ----------------

type ModMode = 'size' | 'slope' | 'thick' | null;
const MOD_ICON: Record<Exclude<ModMode, null>, string> = {
  size: 'M4 14h20M4 14l4-4M4 14l4 4M24 14l-4-4M24 14l-4 4M10 6v16M18 6v16',
  slope: 'M4 21L24 9M4 21h20M24 9v12M15 6l3-3 3 3',
  thick: 'M14 4v20M14 4l-4 4M14 4l4 4M14 24l-4-4M14 24l4-4M6 4h16M6 24h16',
};
const MOD_LABEL: Record<Exclude<ModMode, null>, string> = {
  size: '拖动改尺寸，拖侧面下半截改厚度',
  slope: '拖动一头拉坡',
  thick: '上下拖改厚度',
};
const modChip = document.createElement('div');
modChip.id = 'mod-chip';
modChip.className = 'fade';
modChip.hidden = true;
document.body.appendChild(modChip);
let modShown: ModMode = null;
const modKeys = { ctrl: false, alt: false };
function currentMod(): ModMode {
  if (drag) return drag.t === 'size' || drag.t === 'stretch' || drag.t === 'railLen' ? 'size' : drag.t === 'tilt' || drag.t === 'railTilt' ? 'slope' : drag.t === 'thick' ? 'thick' : null;
  if (!sel.size || fly || guardMode || splitMode) return null;
  return modKeys.ctrl ? 'size' : modKeys.alt ? 'slope' : null;
}
function syncMod(e?: { clientX: number; clientY: number }) {
  const m = currentMod();
  if (m !== modShown) {
    modShown = m;
    if (m) {
      const label = MOD_LABEL[m], keys = keysOf(m === 'slope' ? 'hold.slope' : 'hold.stretch');
      modChip.innerHTML = `<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${MOD_ICON[m]}"/></svg>${keys.map((k) => `<kbd>${k}</kbd>`).join('')}<span>${label}</span>`;
    }
    showEl(modChip, !!m);
  }
  const p = e ?? lastMouse;
  if (m) { modChip.style.left = `${p.clientX + 18}px`; modChip.style.top = `${p.clientY + 20}px`; }
}
window.addEventListener('keydown', (e) => {
  if (e.key === 'Alt') e.preventDefault(); // 单按 Alt 不要激活浏览器菜单
  if (e.key === 'Control' || e.key === 'Alt') { modKeys.ctrl = stretchMod(e); modKeys.alt = slopeMod(e); syncMod(); }
});
window.addEventListener('keyup', (e) => { if (e.key === 'Control' || e.key === 'Alt') { modKeys.ctrl = stretchMod(e); modKeys.alt = slopeMod(e); syncMod(); } });
window.addEventListener('pointermove', (e) => { modKeys.ctrl = stretchMod(e); modKeys.alt = slopeMod(e); syncMod(e); });
window.addEventListener('blur', () => { modKeys.ctrl = modKeys.alt = false; syncMod(); });

// ---------------- 场景与视图 ----------------

/** 换一张地图：当前的先存进历史，撤销记录清掉（不能撤销到别的地图上） */
async function switchMap(d: Doc, id = newMapId()) {
  await flushMap();
  stash = null;
  doc = d;
  mapId = id;
  try { localStorage.setItem(MAP_ID, id); } catch { /* 存不了就算了 */ }
  cleanDoc = JSON.stringify(d);
  undo.length = 0;
  redo.length = 0;
  sel.clear();
  syncMapName();
  frameAll();
  rebuild();
}
function setScene(i: number) {
  const d: Doc = i < 0 ? { elems: {}, nextId: 1 } : SCENES[i].build();
  if (i >= 0) d.name = SCENES[i].name;
  void switchMap(d);
}

/** 平滑移动视图：视图中心移到 center，观察距离改成 dist（视线方向不变） */
let camAnim: { dT: THREE.Vector3; dP: THREE.Vector3; k: number } | null = null;
function moveCamera(center: THREE.Vector3, dist: number) {
  const t = controls.target;
  const off = camera.position.clone().sub(t).setLength(dist);
  camAnim = { dT: center.clone().sub(t), dP: center.clone().add(off).sub(camera.position), k: 0 };
  zoomGoal = null;
}
/** F：聚焦到选中的东西（按画出来的包围盒，距离 = 尺寸 × 1.4，限制在 20～800）；没选中时看全部 */
function frameSelection() {
  const ids = sel.size ? [...sel] : Object.keys(doc.elems).map(Number);
  if (!ids.length) { flash('场景是空的'); return; }
  const f = frameOf(ids);
  moveCamera(f.center, f.dist);
}
/** 自动追踪：视图中心移到这些东西上；距离取 F 的距离和现在的距离里远的那个（F 会拉近时不拉近，会拉远时照 F 拉远） */
function followTo(ids: Iterable<number>) {
  const f = frameOf([...ids]);
  moveCamera(f.center, Math.max(f.dist, camera.position.distanceTo(controls.target)));
}
/** F 的取景：包围盒中心，距离 = 尺寸 × 1.4，限制在 20～800 */
function frameOf(ids: number[]): { center: THREE.Vector3; dist: number } {
  const box = new THREE.Box3();
  for (const id of ids) {
    // 路面按它自己的范围（它的网格可能是和别的路面连在一起的一整片）
    if (doc.elems[id]?.kind === 'box') { const b = elemBounds(doc.elems[id]); box.union(new THREE.Box3(new THREE.Vector3(b.x0, b.y0, b.z0), new THREE.Vector3(b.x1, b.y1, b.z1))); continue; }
    for (const g of elemGroups.get(id) ?? []) box.union(solidBox(g));
    const b = elemBounds(doc.elems[id]);
    if (!elemGroups.get(id)?.length) box.union(new THREE.Box3(new THREE.Vector3(b.x0, b.y0, b.z0), new THREE.Vector3(b.x1, b.y1, b.z1)));
  }
  const size = box.getSize(new THREE.Vector3()).length();
  return { center: box.getCenter(new THREE.Vector3()), dist: THREE.MathUtils.clamp(size * 1.4, 20, 800) };
}
function frameAll() {
  const ids = sel.size ? [...sel] : Object.keys(doc.elems).map(Number);
  if (!ids.length) return;
  const b = boundsOf(doc, ids);
  const c = new THREE.Vector3((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, b.z1);
  const r = Math.max(b.x1 - b.x0, b.y1 - b.y0, 5);
  controls.target.copy(c);
  camera.position.copy(c).add(new THREE.Vector3(-0.2, -0.55, 1).normalize().multiplyScalar(r * 1.05 + 8));
}

function resize() {
  canvasRect = null;
  const w = host.clientWidth, h = host.clientHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
// 素材库收起、改大小、换位置时视图也会变大小。这个回调在排版之后、上屏之前：改了画布大小马上画一帧，不然会闪一下空白
new ResizeObserver(() => {
  if (renderer.domElement.width === Math.round(host.clientWidth * renderer.getPixelRatio()) && renderer.domElement.height === Math.round(host.clientHeight * renderer.getPixelRatio())) return;
  resize();
  syncOrtho();
  renderer.render(scene, viewCam());
  invalidate(100);
}).observe(host);
resize();
(() => {
  try {
    const v = JSON.parse(localStorage.getItem('bvm.box.view') ?? 'null');
    if (v) { camera.position.fromArray(v.p); controls.target.fromArray(v.t); controls.update(); return; }
  } catch { /* 用默认视角 */ }
  frameAll();
})();
setInterval(() => { try { localStorage.setItem('bvm.box.view', JSON.stringify({ p: camera.position.toArray(), t: controls.target.toArray() })); } catch { /* 存不了就算了 */ } }, 1500);
rebuild();
updateStatus();
// 路面贴图加载好之前先不显示（最多等 1.5 秒），免得先闪一下纯色的路面
renderer.domElement.style.opacity = '0';
Promise.race([floorTexturesReady(), new Promise((r) => setTimeout(r, 1500))]).then(() => {
  renderer.domElement.style.transition = 'opacity .15s';
  renderer.domElement.style.opacity = '1';
});
/** 上一次画的时候相机和画布的样子：比矩阵本身，阻尼、视图切换、窗口大小都不用单独记 */
const viewSig = new Float64Array(34);
function viewChanged(cam: THREE.Camera) {
  const c = renderer.domElement, w = cam.matrixWorld.elements, q = cam.projectionMatrix.elements;
  let changed = viewSig[32] !== c.width || viewSig[33] !== c.height;
  viewSig[32] = c.width; viewSig[33] = c.height;
  // OrbitControls 每帧重算相机位置，末位有浮点抖动，差得比这小的不算动（慢慢累积到这么大时还是会画）
  for (let i = 0; i < 16; i++) {
    if (Math.abs(viewSig[i] - w[i]) > 1e-6) { viewSig[i] = w[i]; changed = true; }
    if (Math.abs(viewSig[16 + i] - q[i]) > 1e-6) { viewSig[16 + i] = q[i]; changed = true; }
  }
  return changed;
}
let groupsMoved = false;
renderer.setAnimationLoop(() => {
  frameNo++;
  syncCursor();
  syncHandles();
  // 这一帧开始时就在动的：最后一步在这一帧里结束，也要画出来
  const busy = fading.length > 0 || !!fly || !!camAnim || zoomGoal !== null || !!drag || rebuildWanted;
  if (fading.length) tickFades(performance.now());
  if (fly) tickFly(Math.min(0.05, (performance.now() - lastFrame) / 1000));
  const now = performance.now(), dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  if (camAnim) {
    const a = camAnim, ease = (x: number) => 1 - (1 - x) ** 3;
    const k1 = Math.min(a.k + dt / 0.28, 1), f = ease(k1) - ease(a.k);
    a.k = k1;
    controls.target.addScaledVector(a.dT, f);
    camera.position.addScaledVector(a.dP, f);
    if (k1 >= 1) camAnim = null;
  }
  if (zoomGoal !== null) {
    const dir = camera.position.clone().sub(controls.target);
    const cur = dir.length();
    const next = cur + (zoomGoal - cur) * (1 - Math.exp(-dt / 0.07));
    camera.position.copy(controls.target).add(dir.setLength(next));
    if (Math.abs(zoomGoal - next) < Math.max(0.005, cur * 1e-4)) zoomGoal = null;
  }
  let moving = false;
  if (anim) {
    for (let i = 0; i < anim.val.length; i++) {
      const dv = anim.goal[i] - anim.val[i];
      if (Math.abs(dv) > 1e-4) { anim.val[i] += dv * EASE; moving = true; } else anim.val[i] = anim.goal[i];
    }
  }
  if (rebuildWanted) rebuild();
  // 画面上的缓动：平移类拖动把网格挪 (val - final)，选中框一起挪；改形状的拖动重画选中框
  const off = anim?.ids ? anim.val.map((v, i) => v - anim!.final[i]) : [0, 0, 0];
  // 没有缓动时不用每帧走一遍所有元素，缓动刚结束时再走一次把网格放回原位
  if (anim?.ids || groupsMoved) {
    for (const [id, gs] of elemGroups) {
      for (const g of gs) {
        const own = g.userData.owners as Set<number> | undefined;
        const m = !!anim?.ids && (own ? [...own].every((o) => anim!.ids!.has(o)) : anim.ids.has(id));
        g.position.set(m ? off[0] : 0, m ? off[1] : 0, m ? off[2] : 0);
      }
    }
    groupsMoved = !!anim?.ids;
  }
  selLayer.position.set(off[0], off[1], off[2]);
  if (moving && anim?.preview) drawOverlay();
  if (measure) { const m = toScreen(new THREE.Vector3(...measure.a).add(new THREE.Vector3(...measure.b)).multiplyScalar(0.5)); measureLabel.style.left = `${m.x}px`; measureLabel.style.top = `${m.y}px`; }
  tickViewAnim(dt);
  if (!fly) controls.update(); // 漫游时视角由鼠标直接控制，OrbitControls 会把相机掰回去对着视图中心
  syncOrtho();
  // 面板淡入淡出不经过重画，立方体和帧数每帧都看一下要不要让开
  placeViewCube();
  tickFps(performance.now());
  const cam = viewCam();
  cam.updateMatrixWorld();
  const camMoved = viewChanged(cam);
  if (!busy && !moving && !camMoved && !renderOnce && performance.now() > renderUntil) return;
  renderOnce = false;
  renderCount++;
  syncGizmo(cam);
  renderer.render(scene, cam);
  // 这一帧画完了，新的材质已经接上了着色器程序：换下来的叠加层物体可以释放了
  if (disposeQueue.length) for (const o of disposeQueue.splice(0)) disposeNow(o);
  renderViewCube();
  if (secLabels.size) placeSectorLabels();
});

// 截图脚本用
(window as unknown as Record<string, unknown>).__proto = {
  setScene,
  view: (pos: number[], target: number[]) => { camera.position.set(pos[0], pos[1], pos[2]); controls.target.set(target[0], target[1], target[2]); controls.update(); },
  project: (p: number[]) => { const s = toScreen([p[0], p[1], p[2]]); return { x: s.x, y: s.y }; },
  /** 调试点选：屏幕点下面打到的前几个网格（落点、按位置判断的元素、三角形记下的元素） */
  pickAt: (x: number, y: number) => {
    setRay({ clientX: x, clientY: y });
    return ray.intersectObjects(pickables, false).slice(0, 4).map((h) => ({ owner: hitOwner(h), byFace: (h.object.userData.faceOwner as number[] | undefined)?.[h.faceIndex ?? -1], id: h.object.userData.id, p: h.point.toArray().map((v) => +v.toFixed(2)), d: +h.distance.toFixed(2) }));
  },
  wire: (on: boolean) => { wireOn = on; rebuild(); },
  select: (ids: number[]) => { sel = new Set(ids); drawOverlay(); syncProps(); updateStatus(); },
  toggle: (k: 'grid' | 'align') => (k === 'grid' ? toggleGrid() : toggleAlign()),
  get sel() { return [...sel]; },
  get handleAim() { return handleAim; },
  /** 覆盖层重画了多少次、一共花了多少毫秒（性能排查用） */
  get overlayStats() { return { draws: overlayDraws, ms: Math.round(overlayMs * 10) / 10 }; },
  /** 正在淡出的叠加层物体数（残影检查用） */
  get fadingOut() { return fading.filter((f) => f.to === 0).length; },
  get rebuilds() { return rebuildCount; },
  get renders() { return renderCount; },
  camDist: () => +camera.position.distanceTo(controls.target).toFixed(2),
  camState: () => ({ t: controls.target.toArray(), d: camera.position.distanceTo(controls.target) }),
  camPos: () => camera.position.toArray(),
  get rebuildTimes() { return rebuildTimes; },
  get solveMs() { return lastSolve.ms; },
  get solveStats() { return { ...solveStats }; },
  get groups() { return elemGroups; },
  get doc() { return doc; },
  set doc(d: Doc) { stash = null; doc = d; rebuild(); },
  get isolated() { return !!stash; },
  get prefs() { return prefs; },
  /** 手柄现在在哪、多大（演示和测试找箭头、圆环用）：mode 是当前编辑模式 */
  gizmoInfo: () => ({
    mode: mode(),
    move: moveGizmo.group.visible ? { p: moveGizmo.group.position.toArray(), s: moveGizmo.group.scale.x } : null,
    rot: rotGizmo.group.visible ? { p: rotGizmo.group.position.toArray(), s: rotGizmo.group.scale.x } : null,
    handles: modeHandles(),
  }),
};
// 帮助里的实时演示：网址带 ?demo=名字 时按分镜自动操作（见 demo.ts）
{
  const demo = new URLSearchParams(location.search).get('demo');
  if (demo) void import('./demo').then((m) => m.runDemo(demo));
}

// 第一次打开编辑器：提示一下有教程
try {
  if (!localStorage.getItem('bvm.box.helpTip')) {
    localStorage.setItem('bvm.box.helpTip', '1');
    setTimeout(() => flash('第一次用？点右上角的「帮助」或按 F1 看图文教程'), 1200);
  }
} catch { /* 存不了就算了 */ }

// ---------------- 触摸屏 ----------------
// 单指拖：环视（OrbitControls）；双指：平移和缩放；轻点：选中（第一根手指按下时照常走点选，见上面的 pointerdown / pointermove）。
// 第二根手指落下时，第一根手指开始的点选 / 框选作废，交给 OrbitControls 平移缩放。
// 双指缩放自己做：滚轮缩放是自己实现的（平滑缩放，OrbitControls 的缩放关着），捏合也走同一套（两指距离变成几分之几，镜头距离就变成几倍）
const touchPos = new Map<number, { x: number; y: number }>();
// 长按再拖：框选一次（手指没怎么动地按住一会儿才算，手指一动就还是环视）；手机上没有 Shift，所以框选一律是加选，轻点空白处取消选择
const LONG_PRESS_MS = 320;
let pressTimer = 0, pressAt = { x: 0, y: 0 };
/** 手机上放置模式的移动平面：物体顶面的高度 */
const grabPlane = (d: { start: THREE.Vector3 }) => new THREE.Plane(new THREE.Vector3(0, 0, 1), -d.start.z);
/** 手指按下开始摆放：手指按在哪里都行，物体从现在的位置跟着手指的位移走，不跳到手指下面。落点用世界坐标记，中途双指调过视角也对得上 */
function beginTouchGrab(e: PointerEvent, d: Extract<Drag, { t: 'grab' }>) {
  const hit = planeHit(e, grabPlane(d));
  if (!hit) return;
  d.start.add(hit.clone().sub(d.touchHit ?? d.start));
  d.touchHit = hit;
  grabTouchId = e.pointerId;
  el.setPointerCapture(e.pointerId);
  pauseControls();
}
/** 第二根手指落下：双指手势优先。第一根手指已经开始的编辑作废并撤回，视图操作交还给 OrbitControls（要赶在它处理这根手指之前） */
function yieldToGesture() {
  touchTap = null;
  grabTouchId = null;
  clearTimeout(pressTimer);
  if (guardDrag) { guardDrag = null; guardPreview = null; measure = null; dragInfo = ''; drawOverlay(); }
  if (drag?.t === 'click' || drag?.t === 'marquee') { drag = null; marqueeEl.classList.remove('shown', 'open'); }
  else if (drag && drag.t !== 'place' && !((drag.t === 'grab' || drag.t === 'rotate') && !drag.gz)) {
    cancelTransform();
    snapGrab = null;
    moveGizmo.setHot(null); rotGizmo.setHot(null);
    syncProps();
  }
  if (gizmoPausedControls) {
    gizmoPausedControls = false;
    if (!fly) controls.enabled = true;
    // 暂停期间 OrbitControls 没记手指位置：补上，不然双指一开始视图会跳
    const known = (controls as unknown as { _pointerPositions: Record<number, THREE.Vector2> })._pointerPositions;
    for (const [id, p] of touchPos) known[id]?.set(p.x, p.y);
  }
  updateStatus();
}
function pressMarquee() {
  if (drag?.t !== 'click') return;
  const { sx, sy } = drag;
  drag = { t: 'marquee', sx, sy, add: true };
  pauseControls();
  navigator.vibrate?.(12);
  showMarquee(sx, sy, sx, sy);
  updateStatus();
}
let pinchDist = 0;
const fingerDist = () => { const [a, b] = [...touchPos.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
el.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') return;
  touchPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
  pinchDist = touchPos.size === 2 ? fingerDist() : 0;
  clearTimeout(pressTimer);
  pressAt = { x: e.clientX, y: e.clientY };
  if (touchPos.size === 1 && !touchMarquee) pressTimer = window.setTimeout(pressMarquee, LONG_PRESS_MS);
  if (touchPos.size > 1) yieldToGesture();
}, true);
window.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'touch' || !touchPos.has(e.pointerId)) return;
  touchPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) >= 10) { clearTimeout(pressTimer); touchTap = null; }
  if (touchPos.size !== 2) return;
  const d = fingerDist();
  if (pinchDist > 0 && d > 0) {
    const cur = zoomGoal ?? camera.position.distanceTo(controls.target);
    zoomGoal = THREE.MathUtils.clamp(cur * (pinchDist / d), 2, 3000);
  }
  pinchDist = d;
}, true);
for (const t of ['pointerup', 'pointercancel']) window.addEventListener(t, (e) => {
  if ((e as PointerEvent).pointerType !== 'touch') return;
  clearTimeout(pressTimer);
  touchPos.delete((e as PointerEvent).pointerId);
  pinchDist = touchPos.size === 2 ? fingerDist() : 0;
  if (touchTap && touchPos.size === 0) { const t = touchTap; touchTap = null; if (e.type === 'pointerup') t.fn(); }
  if (touchPos.size === 0) {
    grabTouchId = null;
    // 放置模式抬手后还没结束：环视要还回去，下一根手指 OrbitControls 才记得住
    if (gizmoPausedControls && drag?.t === 'grab' && !drag.gz) { gizmoPausedControls = false; controls.enabled = true; }
  }
}, true);
window.addEventListener('blur', () => { touchPos.clear(); touchTap = null; pinchDist = 0; });
// 双指操作视图时，别的手指碰到面板、按钮都不算（手掌、拇指误触）
for (const t of ['pointerdown', 'click']) window.addEventListener(t, (e) => {
  if (touchPos.size >= 2 && e.target !== el) { e.stopImmediatePropagation(); e.preventDefault(); }
}, true);
// iOS Safari 不认 user-scalable=no：双指缩放整个页面要另外拦住
document.addEventListener('gesturestart', (e) => e.preventDefault());

/** 框选开关（touchMarquee 在文件开头）：触摸屏上打开时单指拖是框选（这时单指不环视，双指照常平移缩放） */
const touchMarqueeBtn = document.getElementById('touch-marquee')!;
touchMarqueeBtn.addEventListener('click', () => {
  touchMarquee = !touchMarquee;
  touchMarqueeBtn.classList.toggle('active', touchMarquee);
  controls.touches.ONE = (touchMarquee ? -1 : THREE.TOUCH.ROTATE) as THREE.TOUCH;
  announceTool(touchMarqueeBtn, touchMarquee ? '多选 · 单指拖动框选，轻点加选 / 减选' : '退出多选 · 单指拖动环视', true);
  updateStatus();
  touchMarqueeBtn.blur();
  updateStatus();
});

/** 属性面板：触摸屏上点标题收起 / 展开（只剩标题一行，不挡视图） */
props.addEventListener('click', (ev) => {
  if (!touchUI || !(ev.target as Element).closest('.title')) return;
  props.classList.toggle('mini');
});

/** 全屏（安卓上进了全屏才能锁定横屏；iPhone 的 Safari 没有网页全屏） */
const canFullscreen = !!document.documentElement.requestFullscreen && !/iPad|iPhone|iPod/.test(navigator.userAgent);
async function fullscreenLandscape() {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    await (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape');
  } catch { /* 不支持锁定方向就算了，全屏也行 */ }
}

/** 顶栏放不下的按钮收在「⋯」里（窄窗口和触摸屏才有，哪些收进去见 app.css）：点菜单项就是点对应的按钮 */
const moreBtn = document.getElementById('more-btn')!, moreMenu = document.getElementById('more-menu')!;
moreMenu.querySelector<HTMLElement>('[data-more="fullscreen"]')!.hidden = !canFullscreen;
const MORE_TARGET: Record<string, string> = { help: 'help', settings: 'settings', theme: 'theme', align: 'align', grid: 'grid', ai: 'ai-btn' };
moreBtn.addEventListener('click', (ev) => {
  ev.stopPropagation();
  // 对齐、格栅（顶栏上放不下时才在菜单里）：开着的打个勾
  for (const k of ['align', 'grid']) moreMenu.querySelector(`[data-more="${k}"]`)!.classList.toggle('on', document.getElementById(k)!.classList.contains('active'));
  moreMenu.classList.toggle('open');
});
moreMenu.addEventListener('click', (ev) => {
  const b = (ev.target as Element).closest<HTMLButtonElement>('button[data-more]');
  if (!b || b.disabled) return;
  ev.stopPropagation();
  moreMenu.classList.remove('open');
  if (b.dataset.more === 'fullscreen') { void fullscreenLandscape(); return; }
  document.getElementById(MORE_TARGET[b.dataset.more!])!.click();
});
document.addEventListener('click', (ev) => { if (!(ev.target as Element).closest?.('#more-menu, #more-btn')) moreMenu.classList.remove('open'); });

/** 竖屏提示里的「全屏并横屏」：只有能全屏的浏览器才显示；iPhone 上提示关掉方向锁定 */
const rotateLock = document.getElementById('rotate-lock')!;
rotateLock.hidden = !canFullscreen;
document.getElementById('rotate-ios')!.hidden = canFullscreen;
rotateLock.addEventListener('click', () => void fullscreenLandscape());

// ---------------- 移动手柄：选中后的 X / Y / Z 三根箭头，按住拖动沿那根轴移动 ----------------
const moveGizmo = new MoveGizmo();
scene.add(moveGizmo.group);
let gizmoPausedControls = false;
/** 手柄放在哪：选中整体的顶面中心 */
function gizmoOrigin(): THREE.Vector3 | null {
  if (!sel.size) return null;
  const b = boundsOf(doc, sel);
  return new THREE.Vector3((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, b.z1);
}
/** 现在该不该显示手柄：开着、选中了东西、不在别的工具或拖动里（拖手柄时照常显示） */
/** 手柄开关开着（默认开） */
const gizmoOn = () => prefs.gizmo ?? true;
const gizmoShown = () => gizmoOn() && mode() === 'move' && sel.size > 0 && !guardMode && !splitMode && !fly && (!drag || (drag.t === 'grab' && !!drag.gz));
/** 每帧画之前：放到选中整体的顶面中心，屏幕上保持大约 80 像素长（手指操作时再大一些） */
function syncGizmo(cam: THREE.Camera) {
  // 拖手柄时暂停了环视（手指按在手柄上，OrbitControls 也会开始转）：拖完（松手、右键、Esc）恢复
  if (gizmoPausedControls && !drag && !guardDrag) { gizmoPausedControls = false; if (!fly) controls.enabled = true; moveGizmo.setHot(null); rotGizmo.setHot(null); }
  syncRotGizmo(cam);
  const o = gizmoShown() ? gizmoOrigin() : null;
  moveGizmo.group.visible = !!o;
  if (!o) return;
  // 一个世界单位在屏幕上多长：把原点和沿相机上方向挪 1 的点投影过去量一下（透视、正交都适用）
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
  const a = o.clone().project(cam), b = o.clone().add(up).project(cam);
  const pxPerUnit = Math.hypot((b.x - a.x) * renderer.domElement.clientWidth / 2, (b.y - a.y) * renderer.domElement.clientHeight / 2);
  const px = touchUI ? 96 : 80;
  moveGizmo.place(o, pxPerUnit > 1e-6 ? px / pxPerUnit : 1, touchUI ? 1.8 : 1);
}
/** 鼠标 / 手指下面是哪根箭头 */
function gizmoAt(e: { clientX: number; clientY: number }): 0 | 1 | 2 | null {
  if (!gizmoShown() || drag) return null;
  // 刚按下 Shift 时手柄还没画过（下一帧才摆好位置）：先摆好再拾取
  if (!moveGizmo.group.visible) syncGizmo(viewCam());
  setRay(e);
  return moveGizmo.hit(ray);
}
/** 按住箭头开始拖：就是限了轴的 G 移动，起点取按下的地方在这根轴上的位置（不会一按就跳），松手确定 */
function startGizmoDrag(e: { clientX: number; clientY: number }, axis: 0 | 1 | 2) {
  const o = gizmoOrigin();
  if (!o) return;
  snapshot();
  const b = boundsOf(doc, sel);
  let start = o.clone();
  if (axis === 2) {
    // 竖直：在朝着相机的竖直平面上拖（和 G 再按 Z 一样）
    const nrm = camera.getWorldDirection(new THREE.Vector3()).setZ(0).normalize();
    const p = planeHit(e, new THREE.Plane().setFromNormalAndCoplanarPoint(nrm, o));
    if (p) start = new THREE.Vector3(o.x, o.y, p.z);
  } else {
    const dir = new THREE.Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, 0);
    setRay(e);
    start = rayToSegment(ray.ray.origin, ray.ray.direction, o.clone().addScaledVector(dir, -1e4).toArray() as P3, o.clone().addScaledVector(dir, 1e4).toArray() as P3);
  }
  drag = { t: 'grab', orig: origOf(), b, start, axis, excl: null, grab: null, num: '', gz: true };
  moveGizmo.setHot(axis);
  pauseControls();
  el.setPointerCapture?.((e as PointerEvent).pointerId);
  hoverId = null;
  drawOverlay(); syncProps(); updateStatus();
}
/** 顶栏的开关 */
const gizmoBtn = document.getElementById('gizmo')!;
gizmoBtn.classList.toggle('active', gizmoOn());
gizmoBtn.addEventListener('click', () => {
  prefs.gizmo = !gizmoOn(); savePrefs();
  gizmoBtn.classList.toggle('active', prefs.gizmo);
  gizmoBtn.blur();
  flash(prefs.gizmo ? '手柄：开（移动、旋转、拉伸、坡面工具里显示）' : '手柄：关');
  invalidate();
});

// ---------------- 编辑模式（顶栏的模式按钮，状态在文件开头） ----------------
const HOLD_MS = 220;
/** 按住临时切换的键（e.key 小写） */
let held: { key: string; timer: number; temp: boolean } | null = null;
const modeButtons = [...document.querySelectorAll<HTMLButtonElement>('button[data-mode]')];
/** 按钮提示里的 {动作} 换成现在的按键（提示接管组件可能已经把 title 挪到 data-tip，两处都看） */
const keyTitles = [...document.querySelectorAll<HTMLElement>('[title*="{"], [data-tip*="{"]')].map((b) => ({ b, tpl: b.getAttribute('title') ?? b.dataset.tip! }));
/** 改了快捷键：按钮提示、模式按钮上的键帽、素材卡片说明、状态栏 */
function syncKeyLabels() {
  for (const { b, tpl } of keyTitles) b.setAttribute('title', tpl.replace(/\{([\w.]+)\}/g, (_, id: string) => keyTextAll(id)));
  modeButtons.forEach((b) => { b.querySelector('kbd')!.textContent = keysOf(`mode.${b.dataset.mode}`).join('+'); });
  selectToolBtn.querySelector('kbd')!.textContent = keysOf('mode.select').join('+');
  guardToolBtn.querySelector('kbd')!.textContent = keysOf('guard').join('+');
  renderLib();
  updateStatus();
}
const guardToolBtn = document.getElementById('guard-btn')!;
syncKeyLabels();
modeButtons.forEach((b) => b.addEventListener('click', () => {
  const m = b.dataset.mode as Mode;
  setPermMode(m);
  announceTool(b, permMode === m ? `${MODE_NAME[m]} · ${modeHint(m)}` : '选择 · 点选、框选');
  b.blur();
}));
guardToolBtn.addEventListener('click', () => announceTool(guardToolBtn, guardMode ? '护栏 · 点路边放整条直边，沿路边拖放一段' : '选择 · 点选、框选'));

/** 按钮只剩图标时（手机、窄窗口）看不出点的是什么：顶上说一声切到了哪个工具，连续切换只留最后一条 */
let toolNote: (typeof toasts)[number] | null = null;
function announceTool(b: HTMLElement, text: string, always = false) {
  if (!always && parseFloat(getComputedStyle(b).fontSize) !== 0) return;
  if (toolNote && toasts.includes(toolNote) && toolNote.text !== text) dropToast(toolNote);
  flash(text);
  toolNote = toasts[toasts.length - 1];
}

// ---------------- 鼠标指针：跟着工具和状态走 ----------------
installCursors();
const glyphOf = (sel: string) => document.querySelector(`${sel} svg`)?.innerHTML ?? '';
const MODE_GLYPH = Object.fromEntries(modeButtons.map((b) => [b.dataset.mode, b.querySelector('svg')!.innerHTML])) as Record<Mode, string>;
const GUARD_GLYPH = glyphOf('#guard-btn'), MARQUEE_GLYPH = glyphOf('#touch-marquee');
const THICK_GLYPH = '<path d="M8 3v10M8 3L6.3 4.7M8 3l1.7 1.7M8 13l-1.7-1.7M8 13l1.7-1.7M3 1.5h10M3 14.5h10"/>';
const EYE_GLYPH = '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2"/>';
const MOD_GLYPH = { size: MODE_GLYPH.stretch, slope: MODE_GLYPH.slope, thick: THICK_GLYPH };
/** 中键环视 / Shift+中键平移（漫游是右键，单独处理） */
let camDrag: 'orbit' | 'pan' | null = null;
el.addEventListener('pointerdown', (e) => { if (e.button === 1) camDrag = e.shiftKey ? 'pan' : 'orbit'; }, true);
window.addEventListener('pointerup', (e) => { if (!(e.buttons & 4)) camDrag = null; }, true);

/** 现在 3D 视图该是什么指针：优先级从高到低是 漫游、拖动中、环视平移、护栏、悬停的手柄和开关、当前工具 */
function cursorNow(): string {
  if (fly) return 'none'; // 漫游只看屏幕中间的准星
  const mod = currentMod();
  const color = tempMode || (!permMode && mod) ? CURSOR_TINT.temp : CURSOR_TINT.accent;
  const tool = (base: CursorBase, glyph: string) => toolCursor(base, glyph, color);
  const t = drag?.t;
  if (t && t !== 'click') {
    if (t === 'marquee') return toolCursor('cross', MARQUEE_GLYPH, CURSOR_TINT.accent);
    if (t === 'rotate') return tool('fist', MODE_GLYPH.rotate);
    if (t === 'grab' || t === 'vsnap' || t === 'place') return tool('fist', MODE_GLYPH.move);
    if (t === 'thick') return tool('fist', THICK_GLYPH);
    if (t === 'tilt' || t === 'railTilt') return tool('fist', MODE_GLYPH.slope);
    return tool('fist', MODE_GLYPH.stretch);
  }
  if (camDrag) return camDrag === 'orbit' ? toolCursor('arrow', EYE_GLYPH, CURSOR_TINT.muted) : 'var(--cur-grabbing, grabbing)';
  if (guardMode) return guardEndHover ? 'var(--cur-ew-resize, ew-resize)' : tool('arrow', GUARD_GLYPH);
  const m = mode();
  const glyph = m ? MODE_GLYPH[m] : mod ? MOD_GLYPH[mod] : null;
  // 手柄上，或者已经识别出这次拖动要操作哪个手柄：都是能抓的手
  const aimed = handleHot ? handleHover : handleAim;
  const thickAimed = aimed?.startsWith('thick:') || (thickHover && (m === 'stretch' || mod === 'size'));
  if (aimed || thickAimed) return glyph ? tool('open', thickAimed ? THICK_GLYPH : glyph) : 'var(--cur-grab, grab)';
  if (stopHover || openHover) return glyph ? tool('hand', glyph) : 'var(--cur-pointer, pointer)';
  if (!glyph) return '';
  return tool(hoverId !== null && (m === 'move' || m === 'rotate') ? 'open' : 'arrow', glyph);
}
let cursorShown = '';
function syncCursor() {
  const v = cursorNow();
  if (v !== cursorShown) { cursorShown = v; el.style.cursor = v; }
}
/** 永久切换：选中的模式再选一次就取消（回到选择模式） */
function setPermMode(m: Mode) {
  exitGuard();
  permMode = permMode === m ? null : m;
  applyMode();
}
function clearModes() { permMode = tempMode = null; applyMode(); }
/** 模式变了：切分模式进出、按钮高亮（永久蓝色、临时橙色）、手柄和提示重画 */
function applyMode() {
  const m = mode();
  if (m === 'split' && !splitMode) enterSplit();
  else if (m !== 'split' && splitMode) exitSplit();
  modeButtons.forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === permMode);
    b.classList.toggle('temp', b.dataset.mode === tempMode);
  });
  syncTools();
  handleHover = null;
  moveGizmo.setHot(null); rotGizmo.setHot(null);
  handleHot = false;
  handleAim = null;
  dragInfo = '';
  drawOverlay(); updateStatus(); invalidate();
}
/** 坐标系：轴名、颜色、按键、属性面板跟着换；场景、存档和导出都不受影响 */
function applyCoordSys() {
  const game = prefs.coordSys !== 'math';
  AXIS_NAME = axisNames(game);
  AXIS_COLOR = axisLineColors(game);
  const cs = game ? [AXIS_COLORS.x, AXIS_COLORS.z, AXIS_COLORS.y] : [AXIS_COLORS.x, AXIS_COLORS.y, AXIS_COLORS.z];
  moveGizmo.setColors(cs); rotGizmo.setColors(cs);
  setGridAxes(gridGroup, game);
  themeGrid(gridGroup, GRID_THEMES[curTheme]);
  syncCubeAxes();
  props.dataset.id = '';
  syncProps(); updateStatus(); drawOverlay(); invalidate();
}
/** 手柄拖动期间暂停环视（手指按在手柄上，OrbitControls 也会开始转），拖完自动恢复（syncGizmo） */
function pauseControls() { controls.enabled = false; gizmoPausedControls = true; }

// 旋转模式的圆环
const rotGizmo = new RotateGizmo();
scene.add(rotGizmo.group);
applyCoordSys();
/** 旋转的轴心：选中整体的中心（和 R 旋转一样） */
function rotPivot(): THREE.Vector3 | null {
  if (!sel.size) return null;
  const b = boundsOf(doc, sel);
  return new THREE.Vector3((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2);
}
const rotShown = () => gizmoOn() && mode() === 'rotate' && sel.size > 0 && !guardMode && !fly && (!drag || (drag.t === 'rotate' && !!drag.gz));
function syncRotGizmo(cam: THREE.Camera) {
  const o = rotShown() ? rotPivot() : null;
  rotGizmo.group.visible = !!o;
  if (!o) return;
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
  const a = o.clone().project(cam), b = o.clone().add(up).project(cam);
  const pxPerUnit = Math.hypot((b.x - a.x) * renderer.domElement.clientWidth / 2, (b.y - a.y) * renderer.domElement.clientHeight / 2);
  // 只能绕竖直轴转的（护栏、盘点）只显示 Z 环
  const tilt = [...sel].every((id) => canTilt(doc.elems[id]));
  rotGizmo.place(o, pxPerUnit > 1e-6 ? (touchUI ? 84 : 70) / pxPerUnit : 1, [tilt, tilt, true]);
}
function rotGizmoAt(e: { clientX: number; clientY: number }): 0 | 1 | 2 | null {
  if (!rotShown() || drag) return null;
  if (!rotGizmo.group.visible) syncRotGizmo(viewCam());
  return rotGizmo.hit(e.clientX, e.clientY, hitPx(8), (p) => { const q = toScreen([p.x, p.y, p.z]); return { x: q.x, y: q.y }; });
}
/** 按住圆环开始转：就是 R 旋转，转轴换成这个圆环的轴，松手确定 */
function startRingDrag(e: PointerEvent, axis: 0 | 1 | 2) {
  el.setPointerCapture(e.pointerId); pauseControls();
  startRotate(e);
  if (drag?.t !== 'rotate') return;
  drag.gz = true;
  drag.axis = axis; drag.acc = 0; drag.prev = screenAngle(drag.pivot, e);
  rotGizmo.setHot(axis);
  updateStatus();
}

// 拉伸 / 坡面模式的抓点（只对选中的一个东西）
type SplinePart = 'cp' | 'cin' | 'cout' | 'cz';
type Handle = { kind: 'size' | 'thick' | 'tilt' | SplinePart; id: number; p: P3; side?: number; node?: number };
const HANDLE_INFO: Record<Handle['kind'], string> = { size: '拖动：改尺寸', thick: '拖动：改厚度', tilt: '拖动：上下拉成坡', cp: '拖动：移动控制点（水平）', cin: '拖动：调曲线方向', cout: '拖动：调曲线方向', cz: '拖动：改控制点高度' };
/** 弧形路面的最小半径：路宽一半是 2.5，再小内侧就叠在一起了 */
const ARC_ROAD_MIN_R = 3;
/** 分离控制柄的颜色（对称控制柄是蓝色） */
const HANDLE_SPLIT = 0xe86bd8;
const splitAtNode = (hd: Handle) => !!(doc.elems[hd.id] as RailElem).curve?.pts[hd.node!]?.split;
/** 这个控制点是不是开放曲线的端点 */
const curveEndAt = (r: RailElem, node: number) => !r.curve!.closed && (node === 0 || node === r.curve!.pts.length - 1);
/** 提示栏里，曲线端点按住 V 能做的事 */
const splineSnapText = (r: RailElem) => `吸到${r.road ? '路面' : '钢轨'}自动转向衔接${r.curve!.pts.length >= 3 ? '，吸到另一头首尾相连' : ''}`;
/** 选中曲线时画出它的走向：一条线把控制点连起来，线上的箭头指向「后面」（按需渲染，不用一直动的流动线） */
function splinePathMarks(e: RailElem): THREE.Object3D[] {
  const sm = curveSamples(e);
  if (sm.length < 2) return [];
  const W = (p: number[]) => new THREE.Vector3(...toWorld(e, [p[0], p[1], p[2]]));
  const line: THREE.Vector3[] = [];
  for (let i = 0; i + 1 < sm.length; i++) line.push(W(sm[i].p), W(sm[i + 1].p));
  const arrows: THREE.Vector3[] = [];
  const total = sm[sm.length - 1].s, n = Math.max(1, Math.floor(total / 7));
  let j = 0;
  for (let k = 1; k <= n; k++) {
    const s = (total * k) / (n + 1);
    while (j < sm.length - 2 && sm[j + 1].s < s) j++;
    const a = sm[j], b = sm[j + 1], f = (s - a.s) / ((b.s - a.s) || 1);
    const p = W(a.p.map((v, i) => v + (b.p[i] - v) * f));
    const q = W(b.p.map((v, i) => v));
    const t = q.clone().sub(W(a.p)).normalize();
    const side = new THREE.Vector3().crossVectors(Math.abs(t.z) > 0.95 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1), t).normalize();
    const tip = p.clone().addScaledVector(t, 0.9), back = p.clone().addScaledVector(t, -0.5);
    arrows.push(tip, back.clone().addScaledVector(side, 1), tip, back.clone().addScaledVector(side, -1));
  }
  const mk = (pts: THREE.Vector3[], color: number) => {
    const l = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }));
    l.renderOrder = 8;
    return l;
  };
  return [mk(line, 0x7aa3f5), mk(arrows, 0xffd34c)];
}
/** 样条线控制点：本地坐标 → 世界坐标 */
function splineToWorld(e: RailElem, p: number[]): P3 {
  const h = (e.heading * Math.PI) / 180, c = Math.cos(h), s = Math.sin(h);
  return toWorld(e, [e.x + p[0] * c - p[1] * s, e.y + p[0] * s + p[1] * c, e.z + p[2]]);
}
/** 世界坐标 → 样条线的本地坐标 */
function worldToSpline(e: RailElem, w: number[]): P3 {
  const l = toLocal(e, [w[0], w[1], w[2]]), h = (e.heading * Math.PI) / 180, c = Math.cos(h), s = Math.sin(h);
  const dx = l[0] - e.x, dy = l[1] - e.y;
  return [dx * c + dy * s, -dx * s + dy * c, l[2] - e.z];
}
const r3 = (v: number) => +v.toFixed(3);
function selectedSpline(): RailElem | null {
  if (sel.size !== 1) return null;
  const e = doc.elems[[...sel][0]];
  return e?.kind === 'rail' && e.curve ? e : null;
}
/** 样条线的抓点：每个控制点一个，正在编辑的点再加两个方向手柄和一个改高度的抓点 */
function splineHandles(e: RailElem): Handle[] {
  const pts = e.curve!.pts, active = Math.min(splineNode, pts.length - 1);
  const out: Handle[] = pts.map((n, i) => ({ kind: 'cp', id: e.id, p: splineToWorld(e, n.p), node: i }));
  const nd = pts[active];
  const add = (a: number[], b: number[]) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  if (nd.in) out.push({ kind: 'cin', id: e.id, p: splineToWorld(e, add(nd.p, nd.in)), node: active });
  if (nd.out) out.push({ kind: 'cout', id: e.id, p: splineToWorld(e, add(nd.p, nd.out)), node: active });
  // 改高度的抓点放在控制点屏幕上方；快俯视时竖直方向在屏幕上没有长度，挪到旁边
  const w = splineToWorld(e, nd.p), s0 = toScreen(w), need = hitPx(12) * 2 + 6;
  const perZ = s0.distanceTo(toScreen([w[0], w[1], w[2] + 1]));
  if (perZ >= 6) out.push({ kind: 'cz', id: e.id, p: [w[0], w[1], w[2] + need / perZ], node: active });
  else {
    const r = new THREE.Vector3().crossVectors(camera.getWorldDirection(new THREE.Vector3()), camera.up).normalize();
    const perR = s0.distanceTo(toScreen([w[0] + r.x, w[1] + r.y, w[2] + r.z])) || 1;
    out.push({ kind: 'cz', id: e.id, p: [w[0] + (r.x * need) / perR, w[1] + (r.y * need) / perR, w[2] + (r.z * need) / perR], node: active });
  }
  return out;
}
function startSplineDrag(e: PointerEvent, hd: Handle) {
  const r = doc.elems[hd.id] as RailElem;
  splineNode = hd.node!;
  props.dataset.id = ''; syncProps();
  snapshot();
  el.setPointerCapture(e.pointerId); pauseControls();
  const base = new THREE.Vector3(...hd.p);
  const up = new THREE.Vector3(0, 0, 1);
  const w = new THREE.Vector3(...splineToWorld(r, r.curve!.pts[hd.node!].p));
  const perZ = toScreen(w.toArray() as P3).distanceTo(toScreen([w.x, w.y, w.z + 1]));
  drag = { t: 'splinePt', id: hd.id, orig: origOf([hd.id]), node: hd.node!, part: hd.kind as SplinePart, plane: new THREE.Plane().setFromNormalAndCoplanarPoint(up, base), start: base, y0: e.clientY, k: perZ >= 6 ? 1 / perZ : worldPerPx(w) };
  drawOverlay(); updateStatus();
}
/** 曲线的端点吸上去之后自动转向：路面端头垂直于相接的路面边（解算只认正对着的端头），钢轨和曲线路面顺着对方的端头接下去 */
function alignCurveEnd(r: RailElem, node: number, w: number[]) {
  const pts = r.curve!.pts, nd = pts[node];
  if (!curveEndAt(r, node)) return;
  const key = node === 0 ? 'out' : 'in';
  // 两头的手柄都朝着接上的东西的外面（终点的手柄是往回指的，正好也是这个方向）
  const aim = (d: number[]) => {
    const v = nd[key], l = v ? Math.hypot(v[0], v[1], v[2]) || 8 : 8;
    const a = worldToSpline(r, w), b = worldToSpline(r, [w[0] + d[0] * l, w[1] + d[1] * l, w[2] + d[2] * l]);
    nd[key] = [r3(b[0] - a[0]), r3(b[1] - a[1]), r3(b[2] - a[2])];
  };
  // 同类的端头：钢轨的吸附点分布在截面上，离路径中心不到 2；路面吸的就是中点
  const reach = r.road ? 0.05 : 2;
  for (const o of Object.values(doc.elems)) {
    if (o.kind !== 'rail' || o.id === r.id || o.side || !!o.road !== !!r.road || o.curve?.closed || roadClosed(o)) continue;
    const ss = sampleRail(o);
    if (ss.length < 2) continue;
    const cs = o.curve ? curveSamples(o) : null, n = ss.length;
    for (const [i, sg] of [[0, -1], [n - 1, 1]]) {
      const a = ss[i], A = toWorld(o, [a.x, a.y, a.z]);
      if (Math.hypot(A[0] - w[0], A[1] - w[1], A[2] - w[2]) > reach) continue;
      // 端头的精确切线（相邻采样点的弦在弯道上差好几度，接上会有折角）
      const f0 = ss[i === 0 ? 0 : n - 2], f1 = ss[i === 0 ? 1 : n - 1], run = Math.hypot(f1.x - f0.x, f1.y - f0.y) || 1, h = (a.heading * Math.PI) / 180;
      const t = cs ? cs[i].t : [Math.cos(h), Math.sin(h), (f1.z - f0.z) / run];
      const B = toWorld(o, [a.x + t[0] * sg, a.y + t[1] * sg, a.z + t[2] * sg]);
      const d = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], l = Math.hypot(d[0], d[1], d[2]) || 1;
      aim([d[0] / l, d[1] / l, d[2] / l]);
      return;
    }
  }
  if (!r.road) return;
  for (const b of Object.values(doc.elems)) {
    if (b.kind !== 'box' || b.q || b.slope || Math.abs(b.z - w[2]) > 0.05) continue;
    const [x, y] = toLocal(b, [w[0], w[1], w[2]]), f = footprint(b), eps = 0.02;
    const n: [number, number] | null = Math.abs(x - f.x1) < eps && y >= f.y0 - eps && y <= f.y1 + eps ? [1, 0]
      : Math.abs(x - f.x0) < eps && y >= f.y0 - eps && y <= f.y1 + eps ? [-1, 0]
        : Math.abs(y - f.y1) < eps && x >= f.x0 - eps && x <= f.x1 + eps ? [0, 1]
          : Math.abs(y - f.y0) < eps && x >= f.x0 - eps && x <= f.x1 + eps ? [0, -1] : null;
    if (!n) continue;
    const a = ((b.ang ?? 0) * Math.PI) / 180;
    aim([n[0] * Math.cos(a) - n[1] * Math.sin(a), n[0] * Math.sin(a) + n[1] * Math.cos(a), 0]);
    return;
  }
}
function splineDragTo(d: Extract<Drag, { t: 'splinePt' }>, e: PointerEvent) {
  const r = doc.elems[d.id] as RailElem;
  const o = JSON.parse(d.orig.get(d.id)!) as RailElem;
  r.curve = o.curve;
  const nd = r.curve!.pts[d.node];
  const g = (v: number) => (gridOn ? snapG(v) : r3(v));
  snapTarget = null;
  dragInfo = '';
  d.join = false;
  if (d.part === 'cz') {
    nd.p[2] = g(nd.p[2] - (e.clientY - d.y0) * d.k);
    dragInfo = `高度 ${fmt(splineToWorld(r, nd.p)[2])}`;
  } else {
    const hit = planeHit(e, d.plane);
    if (!hit) return;
    const w0 = splineToWorld(o, nd.p);
    if (d.part === 'cp') {
      const delta = hit.clone().sub(d.start);
      let w: number[] = [w0[0] + delta.x, w0[1] + delta.y, w0[2]];
      let snapped = false;
      if (vHeld || e.pointerType === 'touch') {
        // 端点吸到自己的另一头：松手就首尾相连
        const pts = r.curve!.pts;
        if (curveEndAt(r, d.node) && pts.length >= 3) {
          const far = splineToWorld(o, pts[d.node === 0 ? pts.length - 1 : 0].p);
          if (toScreen(far).distanceTo(new THREE.Vector2(e.clientX, e.clientY)) < hitPx(14)) { w = far; snapTarget = { p: far, kind: 'v' }; snapped = d.join = true; dragInfo = '松手：首尾相连'; }
        }
        const tg = d.join ? null : findTarget(e.clientX, e.clientY, new Set([d.id]));
        if (tg) { w = tg.p; snapTarget = tg; snapped = true; dragInfo = `吸附到${tg.kind === 'v' ? '顶点' : tg.kind === 'm' ? '边中点' : '边上'}`; }
      }
      const l = worldToSpline(r, w);
      nd.p = snapped ? [r3(l[0]), r3(l[1]), r3(l[2])] : [g(l[0]), g(l[1]), nd.p[2]];
      if (snapped && !d.join) alignCurveEnd(r, d.node, w);
    } else {
      // 方向手柄：对称控制柄另一边镜像跟着；分离控制柄另一边只跟着转方向（长度不变）。曲线在这个点上都保持平滑
      const key = d.part === 'cin' ? 'in' : 'out', other = d.part === 'cin' ? 'out' : 'in';
      const tgt = o.curve!.pts[d.node][key]!;
      const delta = hit.clone().sub(d.start);
      const wt = splineToWorld(o, [nd.p[0] + tgt[0], nd.p[1] + tgt[1], nd.p[2] + tgt[2]]);
      const l = worldToSpline(r, [wt[0] + delta.x, wt[1] + delta.y, wt[2]]);
      const v: P3 = [r3(l[0] - nd.p[0]), r3(l[1] - nd.p[1]), r3(l[2] - nd.p[2])];
      nd[key] = v;
      const ot = nd[other];
      const vl = Math.hypot(v[0], v[1], v[2]);
      if (ot && !nd.split) nd[other] = [r3(-v[0]), r3(-v[1]), r3(-v[2])];
      else if (ot && vl > 1e-6) { const ol = Math.hypot(ot[0], ot[1], ot[2]); nd[other] = [r3((-v[0] / vl) * ol), r3((-v[1] / vl) * ol), r3((-v[2] / vl) * ol)]; }
    }
  }
  liveUpdate();
}
function modeHandles(): Handle[] {
  const m = mode();
  const spl = selectedSpline();
  if (spl) { if (m === null || m === 'stretch') return splineHandles(spl); }
  if ((m !== 'stretch' && m !== 'slope') || sel.size !== 1 || !gizmoOn()) return [];
  const e = doc.elems[[...sel][0]];
  if (!e) return [];
  const out: Handle[] = [];
  if ((e.kind === 'box' || e.kind === 'zone') && !e.q) {
    const f = footprint(e);
    const cx = (f.x0 + f.x1) / 2, cy = (f.y0 + f.y1) / 2;
    const top = (x: number, y: number) => (e.kind === 'box' ? boxTopAt(e, x, y) : e.z);
    // 四条边的中点（0：+x 1：+y 2：-x 3：-y）
    const mids: [number, number][] = [[f.x1, cy], [cx, f.y1], [f.x0, cy], [cx, f.y0]];
    if (m === 'stretch') {
      mids.forEach(([x, y], side) => out.push({ kind: 'size', id: e.id, p: toWorld(e, [x, y, top(x, y)]), side }));
      // 厚度：朝向相机那一面的底边中点；快俯视时底边和顶边在屏幕上叠在一起，往边外挪开，两个抓点都点得到
      const cam = toLocal(e, [camera.position.x, camera.position.y, camera.position.z]);
      const gaps = [cam[0] - f.x1, cam[1] - f.y1, f.x0 - cam[0], f.y0 - cam[1]];
      const sd = gaps.indexOf(Math.max(...gaps));
      const [mx, my] = mids[sd], [ox, oy] = ([[1, 0], [0, 1], [-1, 0], [0, -1]] as const)[sd];
      const z = top(mx, my) - e.depth;
      const bottom = toScreen(toWorld(e, [mx, my, z]));
      const gap = toScreen(toWorld(e, [mx, my, top(mx, my)])).distanceTo(bottom);
      const perUnit = bottom.distanceTo(toScreen(toWorld(e, [mx + ox, my + oy, z])));
      const need = hitPx(12) * 2 + 4;
      const push = gap < need && perUnit > 1e-6 ? (need + gap) / perUnit : 0;
      out.push({ kind: 'thick', id: e.id, p: toWorld(e, [mx + ox * push, my + oy * push, z]) });
    } else if (e.kind === 'box') {
      // 已经是坡的只能拉它的两头
      const sides = e.slope ? (e.slope.axis === 0 ? [0, 2] : [1, 3]) : [0, 1, 2, 3];
      for (const sd of sides) { const [x, y] = mids[sd]; out.push({ kind: 'tilt', id: e.id, p: toWorld(e, [x, y, top(x, y)]), side: sd }); }
    }
  } else if (e.kind === 'rail' && !e.curve && !e.q && e.pieces.length === 1 && e.pieces[0].angle === 0) {
    // 直轨：两头（拉伸改长度，坡面改高差）
    const ps = railPath(e);
    for (const q of [ps[0], ps[ps.length - 1]]) out.push({ kind: m === 'stretch' ? 'size' : 'tilt', id: e.id, p: [q.x, q.y, q.z] });
  }
  return out;
}
function setHandleAim(k: string | null) {
  if (k === handleAim) return;
  handleAim = k;
  drawOverlay(); invalidate();
}
/** 鼠标移动（或刚进拉伸 / 坡面模式）时：算出现在按下去拖的是哪个操作，判断规则和 modDrag 一样 */
function updateAim(e: { clientX: number; clientY: number }, mod: boolean) {
  thickHover = false;
  const m = mode();
  const h = sel.size === 1 && !vHeld && (m === 'stretch' || m === 'slope' || mod) ? (mod ? modHit(e) : pick(e)) : null;
  const it = h && sel.has(h.id) ? doc.elems[h.id] : null;
  if (!h || !it || (it.kind === 'rail' && it.curve)) { setHandleAim(null); return; }
  const flat = it.kind === 'box' || it.kind === 'zone' ? it : null;
  thickHover = !!flat && !flat.q && onLowerHalf(flat, h.p);
  const hs = modeHandles();
  let aim: Handle | undefined;
  if (flat && m === 'stretch' && thickHover) aim = hs.find((x) => x.kind === 'thick');
  else if (flat) {
    let side: number = nearSide(flat, h.p);
    if (m === 'slope' && flat.kind === 'box') { const t = tiltTarget(flat, h.p); side = t.axis + (t.hi ? 0 : 2); }
    aim = hs.find((x) => x.side === side);
  } else {
    // 钢轨：离鼠标最近的那一头
    const dist = (x: Handle) => Math.hypot(x.p[0] - h.p.x, x.p[1] - h.p.y, x.p[2] - h.p.z);
    aim = [...hs].sort((a, b) => dist(a) - dist(b))[0];
  }
  setHandleAim(aim ? `${aim.kind}:${aim.p.join()}` : null);
}
/** 厚度抓点跟着相机换边：相机动了要重画 */
let handlesKey = '';
function syncHandles() {
  const hs = !drag && (mode() === 'stretch' || selectedSpline()) ? modeHandles() : null;
  const k = hs ? hs.map((h) => `${h.id}:${h.kind}:${h.node ?? ''}`).join('|') : '';
  if (k === handlesKey) { if (hs) moveHandleMarks(hs); return; }
  handlesKey = k;
  if (k) {
    drawOverlay(); invalidate();
    // 按住 Ctrl / Alt 进模式时鼠标可能没动，这里也算一次
    if (!lastPointerTouch && document.elementFromPoint(lastMouse.clientX, lastMouse.clientY) === el) updateAim(lastMouse, modKeys.ctrl || modKeys.alt);
  }
}
/** 相机动了、抓点还是那些：只挪标记的位置。整层重画太贵（选中框要重新生成钢轨网格），转视角时每帧都画会掉帧 */
function moveHandleMarks(hs: Handle[]) {
  const place = (o: THREE.Object3D | undefined, i: number, p: number[]) => {
    const g = (o as THREE.Points | undefined)?.geometry;
    if (!g) return;
    const a = g.getAttribute('position');
    if (a.getX(i) === Math.fround(p[0]) && a.getY(i) === Math.fround(p[1]) && a.getZ(i) === Math.fround(p[2])) return;
    a.setXYZ(i, p[0], p[1], p[2]);
    a.needsUpdate = true;
    g.computeBoundingSphere();
    invalidate();
  };
  const nth = new Map<string, number>();
  for (const hd of hs) {
    const ord = nth.get(hd.kind) ?? 0;
    nth.set(hd.kind, ord + 1);
    place(overlayKeys.get(`hd:${hd.id}:${hd.kind}:${ord}`)?.children[0], 0, hd.p);
  }
  // 控制点到方向手柄、高度抓点的连线：顺序和 drawOverlayInner 里画的时候一样
  const spl = selectedSpline();
  const cp = spl && hs.find((x) => x.kind === 'cp' && x.node === Math.min(splineNode, spl.curve!.pts.length - 1));
  if (!spl || !cp) return;
  const line = overlayKeys.get(`splineLines:${spl.id}`)?.children[0];
  let i = 0;
  for (const x of hs) if (x.kind === 'cin' || x.kind === 'cout' || x.kind === 'cz') { place(line, i++, cp.p); place(line, i++, x.p); }
}
function handleAt(e: { clientX: number; clientY: number }): Handle | null {
  if (drag) return null;
  const at = new THREE.Vector2(e.clientX, e.clientY);
  let best: Handle | null = null, bd = hitPx(12);
  for (const hd of modeHandles()) { const d = toScreen(hd.p).distanceTo(at); if (d < bd) { bd = d; best = hd; } }
  return best;
}
applyMode();

// ---------------- 多选时的属性面板：一起改高度、样式、厚度、小节、轨型 ----------------
/** 路面类（方块路面、曲线路面、弧形路面）的样式和厚度 */
const roadOf = (e: Elem) => (e.kind === 'box' ? e : e.kind === 'rail' && e.road ? e.road : null);
const isModule = (e: Elem): e is Obj => e.kind === 'obj' && objType(e.type)?.cat === 'module' && e.type !== 'PE_Balloon';
/** 普通钢轨（不是曲线路面 / 弧形路面 / 侧轨）：能换单轨 / 双轨 */
const plainRail = (e: Elem): e is RailElem => e.kind === 'rail' && !e.road && !e.side && !e.sideSpiral && e.pieces.every((p) => p.kind !== 'transition');
function syncMultiProps() {
  const es = [...sel].map((id) => doc.elems[id]).filter(Boolean);
  const key = `m:${es.map((e) => e.id).join(',')}`;
  if (props.dataset.id === key && props.contains(document.activeElement)) return;
  showEl(props, true);
  props.dataset.id = key;
  /** 都一样就是那个值，不一样是 null */
  const common = <T,>(vs: T[]): T | null => (vs.length && vs.every((v) => v === vs[0]) ? vs[0] : null);
  const num = (k: string, label: string, v: number | null, step = 0.5, extra = '') => `<label>${label}</label><input data-mk="${k}" type="number" step="${step}"${extra} value="${v === null ? '' : +v.toFixed(4)}" placeholder="多个值">`;
  const pick = (k: string, label: string, opts: [string, string][], v: string | null) => `<label>${label}</label><select data-mk="${k}">${v === null ? '<option value="" selected>多个值</option>' : ''}${opts.map(([o, n]) => `<option value="${o}"${o === v ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
  const NAMES: [string, (e: Elem) => boolean][] = [['路面', (e) => !!roadOf(e) || (e.kind === 'piece' && !isCheckpoint(e))], ['钢轨', (e) => e.kind === 'rail' && !e.road], ['机关', isModule], ['护栏', (e) => e.kind === 'guard'], ['死亡区', (e) => e.kind === 'zone' && !e.stop], ['隐形挡块', (e) => e.kind === 'zone' && !!e.stop]];
  const counts = NAMES.map(([n, f]) => [n, es.filter(f).length] as const).filter(([, c]) => c > 0);
  const rest = es.length - counts.reduce((s, [, c]) => s + c, 0);
  const roads = es.map(roadOf).filter((r): r is NonNullable<ReturnType<typeof roadOf>> => !!r), mods = es.filter(isModule), rails = es.filter(plainRail);
  const zs = es.filter((e) => e.kind !== 'guard').map((e) => +propPos(e)[2].toFixed(4));
  let h = `<div class="title"><span>已选 ${es.length} 个<small>${[...counts.map(([n, c]) => `${n} ${c}`), ...(rest ? [`其他 ${rest}`] : [])].join(' · ')}；改这里的值会一起改</small></span></div>`;
  if (zs.length) h += num('z', prefs.coordSys !== 'math' ? '高度 y' : '高度 z', common(zs), 0.5);
  if (roads.length) {
    h += `<div class="sub">路面 ${roads.length} 块</div>`;
    h += pick('style', '样式', [['normal', '平路'], ['sink', '凹路'], ['ribbon', '细边框凹路']], common(roads.map((r) => r.style)));
    h += num('depth', '厚度', common(roads.map((r) => +r.depth.toFixed(4))), 0.5, ' min="0.1"');
  }
  if (rails.length) {
    h += `<div class="sub">钢轨 ${rails.length} 条</div>`;
    h += pick('railkind', '轨型', [['double', '双轨'], ['mono', '单轨']], common(rails.map((r) => r.pieces[0].kind)));
  }
  if (mods.length) {
    h += `<div class="sub">机关 ${mods.length} 个</div>`;
    h += pick('sector', '小节', Array.from({ length: sectorCount() }, (_, i) => [String(i + 1), `第 ${i + 1} 小节`] as [string, string]), common(mods.map((m) => String(Math.min(m.sector ?? 1, sectorCount())))));
  }
  props.innerHTML = h;
  enhanceFields(props);
}
props.addEventListener('change', (ev) => {
  const t = ev.target as HTMLInputElement, mk = t.dataset.mk;
  if (!mk || sel.size < 2 || t.value === '') return;
  const es = [...sel].map((id) => doc.elems[id]).filter(Boolean);
  if (!numDrag) snapshot();
  if (mk === 'z') { for (const e of es) if (e.kind !== 'guard') translateElem(e, [0, 0, +t.value - propPos(e)[2]]); }
  else if (mk === 'style') { for (const e of es) { const r = roadOf(e); if (r) r.style = t.value as Style; } }
  else if (mk === 'depth') { const d = Math.max(0.1, +t.value || 0.1); for (const e of es) { const r = roadOf(e); if (r) r.depth = d; } }
  else if (mk === 'railkind') { for (const e of es) if (plainRail(e)) for (const p of e.pieces) p.kind = t.value as 'double' | 'mono'; }
  else if (mk === 'sector') { for (const e of es) if (isModule(e)) e.sector = +t.value; }
  props.dataset.id = '';
  rebuild();
});

// ---------------- 镜像：路面、钢轨、护栏、死亡区沿选中整体的中线翻过去 ----------------
function doMirror(axis: 0 | 1) {
  if (!sel.size || drag) return;
  const ids = [...expandGroups(doc, sel)];
  const b = boundsOf(doc, ids.filter((id) => canMirror(doc.elems[id])).length ? ids.filter((id) => canMirror(doc.elems[id])) : ids);
  snapshot();
  const r = mirrorElems(doc, ids, axis, axis === 0 ? (b.x0 + b.x1) / 2 : (b.y0 + b.y1) / 2);
  if (!r.done) { undo.pop(); flash('选中的东西不支持镜像：机关、木制件这些固定的模型，盘点，还有倾斜的东西都不行', true); return; }
  flash(`已沿 ${AXIS_NAME[axis]} 镜像 ${r.done} 个${r.skipped ? `；跳过了 ${r.skipped} 个不支持镜像的（机关、固定的模型、倾斜的东西）` : ''}`, r.skipped > 0);
  rebuild();
}

// ---------------- 孤立模式 ----------------
function enterIsolate() {
  if (stash || drag) return;
  const keep = expandGroups(doc, sel);
  if (!keep.size) { flash('先选中要单独留下的东西', true); return; }
  if (keep.size === Object.keys(doc.elems).length) { flash('地图里只有这些东西，不用孤立', true); return; }
  const st: Record<number, Elem> = {};
  for (const e of Object.values(doc.elems)) if (!keep.has(e.id)) { st[e.id] = e; delete doc.elems[e.id]; }
  stash = st;
  document.body.classList.add('isolated');
  flash(`孤立模式：只显示这 ${keep.size} 个，其余 ${Object.keys(st).length} 个先藏起来。按 ${keyText('isolate')} 或点选择条上的「孤立中」放回来`);
  frameSelection();
  rebuild();
}
function exitIsolate() {
  if (!stash) return;
  if (drag) return;
  // 孤立期间新绑的组，组号可能和藏起来的撞上：换成没用过的
  const taken = new Set(Object.values(stash).map((e) => e.group).filter((g): g is number => g !== undefined));
  let next = Math.max(0, ...taken, ...Object.values(doc.elems).map((e) => e.group ?? 0));
  const remap = new Map<number, number>();
  for (const e of Object.values(doc.elems)) if (e.group !== undefined && taken.has(e.group)) { if (!remap.has(e.group)) remap.set(e.group, ++next); e.group = remap.get(e.group); }
  Object.assign(doc.elems, stash);
  stash = null;
  document.body.classList.remove('isolated');
  flash('已退出孤立模式');
  rebuild();
}

// ---------------- 复制 / 粘贴：剪贴板里放一段地图码，同一张图或别的图里都能贴 ----------------
const CLIP_PREFIX = 'bvm-clip:';
/** 键盘正在别处用（输入框、弹窗、设置、帮助）：复制粘贴交给浏览器 */
function typingElsewhere(e: Event) {
  const t = e.target as HTMLElement | null, tag = t?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!t?.isContentEditable || !!document.querySelector('.confirm-mask') || settingsOpen() || !!document.querySelector('#help-modal.shown');
}
async function copySelection(cut: boolean) {
  const ids = [...expandGroups(doc, sel)];
  if (!ids.length) return;
  try {
    const part: Doc = { elems: Object.fromEntries(ids.map((id) => [id, doc.elems[id]])), nextId: doc.nextId };
    await navigator.clipboard.writeText(CLIP_PREFIX + await encodeShare(part));
  } catch (err) { flash(`复制失败：${(err as Error).message}`, true); return; }
  if (cut) { snapshot(); for (const id of ids) delete doc.elems[id]; sel.clear(); rebuild(); }
  flash(`已${cut ? '剪切' : '复制'} ${ids.length} 个元素：按 Ctrl+V 粘贴，在别的地图里也能粘贴`);
}
async function pasteText(text: string) {
  const own = text.startsWith(CLIP_PREFIX);
  let d: Doc;
  try { d = await decodeShare((own ? text.slice(CLIP_PREFIX.length) : text).replace(/\s+/g, '')); }
  catch { if (own) flash('剪贴板里的内容粘贴不了，可能复制得不完整', true); return; } // 别的文字：不是给我们的，不管
  const src = Object.values(d.elems);
  if (!src.length || drag) return;
  exitGuard(); clearModes();
  snapshot();
  const ids = pasteElems(doc, src);
  // 放到鼠标底下（鼠标不在视图里就放视图中间），高度不变；然后和复制一样跟着鼠标走，左键放下、右键取消
  const r = el.getBoundingClientRect();
  const inView = lastMouse.clientX >= r.left && lastMouse.clientX <= r.right && lastMouse.clientY >= r.top && lastMouse.clientY <= r.bottom;
  const at = inView ? lastMouse : { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  const b = boundsOf(doc, ids);
  const p = planeHit(at, new THREE.Plane(new THREE.Vector3(0, 0, 1), -b.z1));
  if (p) for (const id of ids) translateElem(doc.elems[id], [p.x - (b.x0 + b.x1) / 2, p.y - (b.y0 + b.y1) / 2, 0]);
  sel = new Set(ids);
  rebuild();
  startGrab(at, true);
  flash(`粘贴了 ${ids.length} 个元素：移动鼠标，左键放下，右键 / Esc 取消`);
}
document.addEventListener('copy', (e) => { if (typingElsewhere(e) || !sel.size || String(window.getSelection() ?? '')) return; e.preventDefault(); void copySelection(false); });
document.addEventListener('cut', (e) => { if (typingElsewhere(e) || !sel.size || drag) return; e.preventDefault(); void copySelection(true); });
document.addEventListener('paste', (e) => {
  if (typingElsewhere(e)) return;
  const text = e.clipboardData?.getData('text/plain')?.trim();
  if (!text) return;
  e.preventDefault();
  void pasteText(text);
});

// ---------------- 地图文件（.bvm）：保存到电脑上、从电脑上打开 ----------------
async function saveFile() {
  const full = fullDoc();
  if (!Object.keys(full.elems).length) { flash('地图是空的', true); return; }
  const file = fileName() + BVM_EXT;
  try {
    const text = await encodeBvm(fullDoc());
    if (embedded) { await sendFileToHost(file, new TextEncoder().encode(text)); return; }
    download(file, text, 'application/json');
    flash(`已保存 ${file}：以后用「文件 → 打开地图文件」打开`);
  } catch (err) { flash(`保存失败：${(err as Error).message}`, true); }
}
/** 打不开的文件：弹框说清楚是哪个文件、为什么（一闪而过的提示容易错过） */
function fileError(name: string, why: string) {
  const { box, close } = openModal(`<h3>打不开这个文件</h3><p></p><div class="row"><button class="primary" data-r="1">知道了</button></div>`, '');
  box.querySelector('p')!.textContent = `${name}\n${why}`;
  box.querySelector('button')!.addEventListener('click', close);
}
async function openFile(f: File) {
  let d: Doc;
  try {
    if (f.size > 20 * 1024 * 1024) throw new Error('文件太大了，不像是地图文件');
    d = await decodeBvm(await f.text());
  } catch (err) { fileError(f.name, (err as Error).message); return; }
  if (!d.name) { const n = f.name.replace(/\.[^.]+$/, '').slice(0, 40); if (n) d.name = n; }
  await switchMap(d);
  cleanDoc = null; // 打开的图直接进历史
  save();
  flash(`已打开「${d.name || UNNAMED}」（${Object.keys(d.elems).length} 个元素），原来的地图在历史里`);
}
const fileInput = document.createElement('input');
fileInput.type = 'file';
fileInput.accept = `${BVM_EXT},.txt,application/json`;
fileInput.hidden = true;
document.body.appendChild(fileInput);
fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; fileInput.value = ''; if (f) void openFile(f); });
// 把文件拖进窗口也能打开
const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
window.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; } });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  const files = [...e.dataTransfer!.files];
  // 拖进来的是模型（可以连同 .mtl、贴图一起拖）：导入模型；否则当地图文件打开
  if (files.some((f) => isModelFile(f.name))) { void importModels(files); return; }
  if (files.length && files.every((f) => isSideFile(f.name))) { void importModels(files); return; }
  if (files[0]) void openFile(files[0]);
});
const modelInput = document.createElement('input');
modelInput.type = 'file';
modelInput.multiple = true;
modelInput.accept = MODEL_ACCEPT;
modelInput.hidden = true;
document.body.appendChild(modelInput);
modelInput.addEventListener('change', () => { const fs = [...(modelInput.files ?? [])]; modelInput.value = ''; if (fs.length) void importModels(fs); });

// ---------------- 关卡检查：导出前、或者从文件菜单打开 ----------------
/** 列出检查结果。forExport：底下是「取消 / 导出」，返回要不要接着导出；没有任何问题时不弹，直接返回 true */
function openCheck(forExport: boolean): Promise<boolean> {
  const full = fullDoc();
  const issues: Issue[] = [...checkLevel(full), ...exportBoxScene(full).warnings.filter((w) => w.startsWith('未知')).map((w) => ({ level: 'warn' as const, text: w }))];
  if (forExport && !issues.length) return Promise.resolve(true);
  const errs = issues.filter((i) => i.level === 'error').length;
  return new Promise((resolve) => {
    const rows = issues.map((it, n) => `<div class="chk-row ${it.level}${it.ids?.length ? ' go' : ''}" data-n="${n}"><i></i><div><b>${escHtml(it.text)}</b>${it.hint ? `<small>${escHtml(it.hint)}</small>` : ''}</div>${it.ids?.length ? '<span class="chk-go">查看</span>' : ''}</div>`).join('');
    const head = !issues.length ? '没有发现问题' : errs ? `${errs} 个问题会让游戏拒绝加载这一关${issues.length > errs ? `，另有 ${issues.length - errs} 条提醒` : ''}` : `${issues.length} 条提醒：不影响导出，进游戏可能有问题`;
    const btns = forExport ? `<button data-r="0">取消</button><button data-r="1" class="primary">${errs ? '仍然导出' : '导出'}</button>` : '<button data-r="0" class="primary">关闭</button>';
    const { box, close } = openModal(`<h3>关卡检查</h3><p class="chk-head${errs ? ' error' : issues.length ? ' warn' : ' ok'}">${head}</p><div class="chk-list">${rows || '<div class="chk-ok">起点、终点、小节、云层、死亡区都齐了</div>'}</div><div class="row">${btns}</div>`, 'chk-box');
    let done = false;
    const finish = (v: boolean) => { if (done) return; done = true; close(); resolve(v); };
    // 点外面、按 Esc 关掉的也算取消
    new MutationObserver((_, o) => { if (!box.isConnected) { o.disconnect(); finish(false); } }).observe(document.body, { childList: true });
    box.addEventListener('click', (e) => {
      const t = e.target as Element, b = t.closest<HTMLButtonElement>('button');
      if (b) { finish(b.dataset.r === '1'); return; }
      const row = t.closest<HTMLElement>('.chk-row.go');
      if (!row) return;
      // 跳到出问题的元素：孤立模式里藏着的先放回来；隐藏着的类别（云层、死亡区）不管，选中框照样看得到
      const ids = issues[+row.dataset.n!].ids!;
      finish(false);
      if (stash && ids.some((id) => !doc.elems[id])) exitIsolate();
      sel = new Set(ids.filter((id) => doc.elems[id]));
      drawOverlay(); syncProps(); updateStatus();
      frameSelection();
    });
  });
}

// ---------------- AI 制图（实验）：对话面板在 ai/panel.ts，这里把它需要的编辑器能力接过去 ----------------
const aiBtn = document.getElementById('ai-btn')!;
const agent = initAgentPanel(document.getElementById('work')!, {
  // AI 看的、改的都是整张图：在孤立模式里先退出来
  doc: () => { if (stash) exitIsolate(); return doc; },
  busy: () => (drag ? '正在拖动，先放下再让 AI 动手' : fly ? '正在漫游，先退出漫游' : null),
  beginEdit: () => { exitGuard(); clearModes(); snapshot(); },
  cancelEdit: () => { undo.pop(); },
  refresh: (changed, follow) => {
    sel = new Set(changed.filter((id) => doc.elems[id]));
    rebuild();
    // 视角跟过去看；云层、死亡区这种铺满整张图的不跟（一跟就拉得老远）
    const big = (e: Elem) => e.kind === 'zone' || (e.kind === 'asset' && !!assetInfo(e.name)?.sky);
    if (follow && [...sel].some((id) => !big(doc.elems[id]))) frameSelection();
  },
  focus: (ids) => { sel = new Set(ids.filter((id) => doc.elems[id])); drawOverlay(); syncProps(); updateStatus(); if (sel.size) frameSelection(); },
  selection: () => [...sel],
  undoDepth: () => undo.length,
  undo: () => undoOnce(),
  flash,
  layout: (open) => { document.getElementById('work')!.classList.toggle('with-agent', open); aiBtn.classList.toggle('active', open); },
});
aiBtn.addEventListener('click', () => { agent.toggle(); aiBtn.blur(); });
/** 设置里的开关：关着时顶栏和「⋯」菜单里都没有 AI 入口（app.css 按 body.ai-on 显示），开着的面板也收起来 */
function syncAi() {
  document.body.classList.toggle('ai-on', prefs.aiOn);
  if (!prefs.aiOn && agent.isOpen()) agent.toggle(false);
}
syncAi();

// ---------------- 更新日志：最新版本没看过就在打开网页时弹出来，点「知道了」之后这个版本不再弹 ----------------
const SEEN_KEY = 'bvm.box.seenVersion';
function openChangelog(first = false) {
  const list = CHANGELOG.map((c, i) => `<section class="log-ver${i === 0 ? ' latest' : ''}"><h4>${c.version}${i === 0 ? '<span>最新</span>' : ''}</h4><ul>${c.items.map((t) => `<li>${escHtml(t)}</li>`).join('')}</ul></section>`).join('');
  const { box, close } = openModal(`<h3>${first ? 'BVM 更新了' : '更新日志'}</h3><div class="log-list">${list}</div><div class="row"><button class="primary" data-r="1">知道了</button></div>`, 'log-box');
  const ok = () => { try { localStorage.setItem(SEEN_KEY, LATEST); } catch { /* 存不了就下次再弹 */ } close(); };
  box.querySelector('[data-r="1"]')!.addEventListener('click', ok);
}
(() => {
  let seen: string | null = null;
  try { seen = localStorage.getItem(SEEN_KEY); } catch { /* 读不了当成没看过 */ }
  // 自动录制教程、测试时不弹
  if (seen !== LATEST && !navigator.webdriver) setTimeout(() => openChangelog(true), 400);
})();

// ---------------- 导入模型的持久化：刷新后先从 IndexedDB 读回来（地图里的元素只记 custom:编号） ----------------
void (async () => {
  await initModelStore((msg) => flash(msg, true));
  const missing = () => Object.values(fullDoc().elems).some((e) => e.kind === 'asset' && isCustom(e.name) && !customModel(e.name));
  // 以前的版本没存进 IndexedDB：这张图的历史记录里带着网格，解出来登记一下（登记时会顺带存进库）
  if (missing()) {
    const m = listMaps(localStorage).find((x) => x.id === mapId);
    if (m) { try { await decodeShare(m.code); } catch { /* 解不开就算了 */ } }
  }
  if (missing()) flash('有导入的模型找不到网格数据，显示成占位盒子：重新导入一次，或者打开带着模型的地图文件 / 地图码', true);
})();
