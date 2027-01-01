import {
  AdditiveBlending, BackSide, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, CircleGeometry, Color, DirectionalLight, DoubleSide,
  DynamicDrawUsage, ExtrudeGeometry, Group, InstancedMesh, LatheGeometry, Matrix4, Mesh, MeshBasicMaterial, MeshDepthMaterial, MeshStandardMaterial, NeutralToneMapping,
  Object3D, PCFShadowMap, PerspectiveCamera, PMREMGenerator, PointLight, Points, RGBADepthPacking, Scene, ShaderMaterial, SphereGeometry, Sprite, SpriteMaterial,
  Vector2, WebGLRenderer, type Material,
} from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TREE_BODY, TREE_LEAVES } from './logo-shapes';

/*
 * The logo as a gold sculpture. The shapes are those of the logo, made solid; the middle of each is
 * rounded by a normal map worked out from how far a point is from the edge. The wind is a few lines in
 * the vertex shader, so one frame moves four numbers and not a hundred leaves. Drawn here from our
 * own shapes only: nothing is loaded from outside.
 */
const GOLD = 0xf3cb6c;
const FLOOR = -247;
/** A number from 0 to 1 that is the same on every visit. */
const dice = (n: number) => { const x = Math.sin(n * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };

/** Lets the page breathe: a letter typed while the tree is being made shows at once, also on a slow phone. */
let since = 0;
const breath = async () => {
  if (performance.now() - since < 8) return;
  await new Promise((go) => setTimeout(go));
  since = performance.now();
};

// ---------- Shapes ----------

function solid(d: string, depth: number, bevel: number) {
  const svg = new SVGLoader().parse(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${d}"/></svg>`);
  const g = new ExtrudeGeometry(svg.paths.flatMap((p) => p.toShapes()), { depth, curveSegments: 3, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2 });
  const at = g.getAttribute('position');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < at.count; i++) uv.setXY(i, at.getX(i) / 512, 1 - at.getY(i) / 512);
  // Only the faces are rounded by the normal map; the thin sides look at its empty corner.
  for (const { start, count, materialIndex } of g.groups) if (materialIndex === 1) for (let i = start; i < start + count; i++) uv.setXY(i, 0, 0);
  // A drawing counts downwards. Turned over, not mirrored, so the faces still look outwards.
  return g.applyMatrix4(new Matrix4().set(1, 0, 0, -256, 0, -1, 0, 256, 0, 0, -1, depth / 2, 0, 0, 0, 1));
}

/** How far each dot inside the shape is from its edge, up to `far` (two passes, 3-4 chamfer). */
async function inside(d: string[], size: number, far: number) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.scale(size / 512, size / 512);
  for (const one of d) x.fill(new Path2D(one));
  const px = x.getImageData(0, 0, size, size).data;
  const out = new Float32Array(size * size);
  for (let i = 0; i < out.length; i++) out[i] = px[i * 4 + 3]! > 127 ? far * 3 : 0;
  const near = (i: number, j: number, cost: number) => { const v = out[j]! + cost; if (v < out[i]!) out[i] = v; };
  await breath();
  for (let i = size + 1; i < out.length; i++) if (out[i]) { near(i, i - 1, 3); near(i, i - size, 3); near(i, i - size - 1, 4); near(i, i - size + 1, 4); }
  await breath();
  for (let i = out.length - size - 2; i >= 0; i--) if (out[i]) { near(i, i + 1, 3); near(i, i + size, 3); near(i, i + size + 1, 4); near(i, i + size - 1, 4); }
  for (let i = 0; i < out.length; i++) { const k = 1 - Math.min(1, out[i]! / 3 / far); out[i] = Math.sqrt(1 - k * k) * far; }
  return out;
}

async function roundness(size: number) {
  const body = await inside([TREE_BODY], size, size / 26);
  const leaves = await inside(TREE_LEAVES.map((l) => l[0]), size, size / 70);
  const h = body.map((v, i) => Math.max(v, leaves[i]!));
  // A few soft passes take the steps out of the slope.
  for (let n = 0; n < 6; n++) {
    await breath();
    for (let i = size + 1; i < h.length - size - 1; i++) if (h[i]) h[i] = (h[i]! * 2 + h[i - 1]! + h[i + 1]! + h[i - size]! + h[i + size]!) / 6;
  }
  await breath();
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const x = c.getContext('2d')!;
  const img = x.createImageData(size, size);
  for (let i = 0; i < h.length; i++) {
    const flat = !h[i] || i < size || i >= h.length - size;
    const a = flat ? 0 : (h[i - 1]! - h[i + 1]!) * 0.5;
    const b = flat ? 0 : (h[i + size]! - h[i - size]!) * 0.5;
    const l = 127 / Math.sqrt(a * a + b * b + 1);
    img.data[i * 4] = a * l + 128;
    img.data[i * 4 + 1] = b * l + 128;
    img.data[i * 4 + 2] = l + 128;
    img.data[i * 4 + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  const t = new CanvasTexture(c);
  t.anisotropy = 4;
  return t;
}

/** Every leaf in one drawing. Each dot knows where its leaf is held, so the shader can turn it there. */
async function crown(back: boolean) {
  const all: BufferGeometry[] = [];
  for (const [i, [d, x, y]] of TREE_LEAVES.entries()) {
    await breath();
    const n = i + (back ? 500 : 0);
    const g = solid(d, back ? 4 : 5, back ? 1 : 1.6);
    const [px, py] = [x - 256, 256 - y];
    // The crown is a dome: its middle comes forward, its rim stays at the woman's depth.
    const r = Math.min(1, Math.hypot(px / 180, (py - 118) / 125));
    const dome = Math.sqrt(1 - r * r * 0.9);
    const z = back ? -34 - dome * 62 - dice(n) * 30 : dome * 52 - 14 + (dice(n) - 0.5) * 40;
    const grow = back ? 1.05 : 1.02;
    const turn = new Object3D();
    turn.rotation.set((back ? 0.25 : -0.3) * ((py - 118) / 125) + (dice(n + 9) - 0.5) * 0.5, (back ? -0.4 : 0.45) * (px / 180) + (dice(n + 5) - 0.5) * 0.5, back ? (dice(n + 3) - 0.5) * 0.9 : 0);
    turn.scale.setScalar(grow);
    turn.updateMatrix();
    const shift = back ? [(dice(n + 1) - 0.5) * 26, (dice(n + 2) - 0.5) * 22] : [0, 0];
    g.translate(-px, -py, 0).applyMatrix4(turn.matrix);
    const count = g.getAttribute('position').count;
    const hold = new Float32Array(count * 4);
    for (let k = 0; k < count; k++) hold.set([px + shift[0]!, py + shift[1]!, z, r * 0.75 + dice(n + 7) * 0.25], k * 4);
    g.setAttribute('hold', new BufferAttribute(hold, 4));
    all.push(g);
  }
  await breath();
  const one = mergeGeometries(all);
  all.forEach((g) => g.dispose());
  return one;
}

// ---------- Wind ----------

const WIND = /* glsl */ `
uniform float uTime, uGust, uGrow;
vec3 bend(vec3 p) {
  float w = smoothstep(-10.0, 190.0, p.y);
  float s = sin(uTime * 0.95 - p.x * 0.006) * 0.7 + sin(uTime * 1.7 - p.x * 0.011 + 1.0) * 0.3;
  float shake = sin(uTime * 7.0 - p.x * 0.02 + p.y * 0.015) * uGust;
  float push = s * 7.0 + uGust * 16.0 + shake * 4.0;
  return p + vec3(push * w, -abs(push) * w * 0.12 + shake * w * 1.5, (cos(uTime * 0.8 + p.x * 0.008) * 7.0 + shake * 5.0) * w);
}`;
const LEAF = /* glsl */ `
attribute vec4 hold;
mat3 leafTurn() {
  float seed = hold.w * 40.0 + hold.x * 0.07;
  float z = sin(uTime * 1.5 + seed) * 0.10 + uGust * (0.22 + sin(uTime * 11.0 + seed * 2.0) * 0.22);
  float y = sin(uTime * 1.15 + seed * 1.7) * 0.22 + uGust * sin(uTime * 9.0 + seed) * 0.55;
  float x = cos(uTime * 1.3 + seed * 0.9) * 0.16 + uGust * cos(uTime * 8.0 + seed) * 0.35;
  float cz = cos(z), sz = sin(z), cy = cos(y), sy = sin(y), cx = cos(x), sx = sin(x);
  return mat3(cz, sz, 0.0, -sz, cz, 0.0, 0.0, 0.0, 1.0) * mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy) * mat3(1.0, 0.0, 0.0, 0.0, cx, sx, 0.0, -sx, cx);
}
float leafSize() {
  float k = clamp((uGrow - 0.28 - hold.w * 0.42) / 0.3, 0.0, 1.0) - 1.0;
  return 1.0 + 2.2 * k * k * k + 1.2 * k * k; // comes a little past its size, then settles
}`;
type Wind = Record<'uTime' | 'uGust' | 'uGrow', { value: number }>;

function inWind<M extends Material>(m: M, wind: Wind, leaf: boolean): M {
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, wind);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${WIND}\n${leaf ? LEAF : 'varying float vHigh;'}`)
      .replace('#include <beginnormal_vertex>', leaf ? '#include <beginnormal_vertex>\nobjectNormal = leafTurn() * objectNormal;' : '#include <beginnormal_vertex>')
      .replace('#include <begin_vertex>', leaf ? 'vec3 transformed = leafTurn() * position * leafSize() + bend(hold.xyz);' : 'vHigh = position.y; vec3 transformed = bend(position);');
    // The woman grows out of the floor, with a bright line where the gold is still setting.
    if (!leaf) s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uGrow;\nvarying float vHigh;')
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nfloat setting = mix(-250.0, 260.0, min(1.0, uGrow * 2.2)) - vHigh;\nif (setting < 0.0) discard;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.62, 0.2) * exp(-setting * 0.09) * step(uGrow, 0.999) * 2.0;');
  };
  m.customProgramCacheKey = () => (leaf ? 'leaf' : 'body');
  return m;
}

// ---------- Surroundings ----------

/** What the gold mirrors: a dark cherry room with a few warm lamps. */
function room(r: WebGLRenderer) {
  const s = new Scene();
  const box = (c: number, power: number, at: [number, number, number], size: [number, number, number]) => { const m = new Mesh(new BoxGeometry(...size), new MeshBasicMaterial({ color: new Color(c).multiplyScalar(power) })); m.position.set(...at); s.add(m); };
  s.add(new Mesh(new SphereGeometry(20), new MeshBasicMaterial({ color: 0x4a1a14, side: BackSide })));
  box(0xfff1d0, 9, [-6, 8, 6], [5, 3, 0.5]);
  box(0xffd48a, 6, [9, 3, 3], [0.5, 7, 3]);
  box(0xff8a6a, 3, [-9, -1, -2], [0.5, 6, 5]);
  box(0xfff6e4, 5, [1, 10, -3], [8, 0.5, 4]);
  box(0xffe9b8, 1.55, [-1, 4, 11], [15, 8, 0.5]);
  box(0x8a3a1e, 1.6, [0, -7, 3], [14, 0.5, 9]);
  const g = new PMREMGenerator(r);
  const t = g.fromScene(s, 0.03).texture;
  g.dispose();
  s.traverse((o) => { if (o instanceof Mesh) { o.geometry.dispose(); (o.material as Material).dispose(); } });
  return t;
}

function glow() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d')!;
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.25, 'rgba(255,214,130,.65)'); g.addColorStop(1, 'rgba(255,160,60,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  return new CanvasTexture(c);
}

/** A kolam of our own: rings of petals round the roots. */
function kolam() {
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const x = c.getContext('2d')!;
  x.translate(512, 512);
  const g = x.createRadialGradient(0, 0, 0, 0, 0, 512);
  g.addColorStop(0, 'rgba(255,190,90,.55)'); g.addColorStop(0.45, 'rgba(220,120,50,.16)'); g.addColorStop(1, 'rgba(160,40,40,0)');
  x.fillStyle = g;
  x.fillRect(-512, -512, 1024, 1024);
  x.strokeStyle = '#ffd78a';
  x.fillStyle = '#ffe2a6';
  for (const [n, from, to, wide, line] of [[12, 150, 250, 34, 4], [24, 255, 335, 24, 3], [36, 345, 400, 18, 2.5]] as const) for (let i = 0; i < n; i++) {
    x.save();
    x.rotate((i * 2 * Math.PI) / n);
    x.lineWidth = line;
    x.globalAlpha = 0.95 - from / 620;
    x.beginPath(); x.moveTo(from, 0); x.quadraticCurveTo((from + to) / 2, wide * 1.5, to, 0); x.quadraticCurveTo((from + to) / 2, -wide * 1.5, from, 0); x.stroke();
    x.beginPath(); x.arc(to + 9, 0, line * 1.3, 0, 7); x.fill();
    x.restore();
  }
  for (const r of [142, 252, 340, 425]) { x.globalAlpha = 0.7 - r / 900; x.lineWidth = 2.5; x.beginPath(); x.arc(0, 0, r, 0, 7); x.stroke(); }
  const t = new CanvasTexture(c);
  t.anisotropy = 8;
  return t;
}

const LAMPS = [-64, -32, 0, 32, 64].map((a) => (a * Math.PI) / 180);

export interface GoldTree {
  /** `grown`: the logo was already seen standing here, so begin with the whole tree. */
  start: (grown: boolean) => void;
  /** The box of the page in which the tree stands; the gold dust fills the whole canvas. */
  place: (stage: DOMRect) => void;
  /** Sign-in worked: a strong gust that carries leaves over the page. */
  gust: () => void;
  stop: () => void;
}

/** `onSlow` is called when the device draws too slowly to be pleasant. */
export async function goldTree(canvas: HTMLCanvasElement, context: WebGL2RenderingContext, still: boolean, onSlow: () => void): Promise<GoldTree> {
  const r = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  r.toneMapping = NeutralToneMapping;
  r.toneMappingExposure = 1.05;
  r.shadowMap.enabled = true;
  r.shadowMap.type = PCFShadowMap;
  const scene = new Scene();
  scene.environment = room(r);
  const camera = new PerspectiveCamera(26, 1, 100, 4000);
  const wind: Wind = { uTime: { value: still ? 2 : 0 }, uGust: { value: 0 }, uGrow: { value: still ? 1 : 0 } };
  await breath();
  const round = await roundness(window.innerWidth < 768 ? 512 : 768);

  // The sculpture
  const tree = new Group();
  const gold = (color: number, roughness: number, shape = 1.25) => new MeshStandardMaterial({ color, metalness: 1, roughness, normalMap: round, normalScale: new Vector2(shape, shape) });
  const shade = (leaf: boolean) => inWind(new MeshDepthMaterial({ depthPacking: RGBADepthPacking }), wind, leaf);
  const add = (g: BufferGeometry, m: MeshStandardMaterial, leaf: boolean, casts: boolean) => {
    const mesh = new Mesh(g, inWind(m, wind, leaf));
    mesh.customDepthMaterial = shade(leaf);
    mesh.castShadow = casts;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    tree.add(mesh);
  };
  add(solid(TREE_BODY, 20, 2.6), gold(GOLD, 0.27), false, true);
  add(await crown(false), gold(0xf8d27a, 0.28), true, true);
  add(await crown(true), gold(0x9c5f28, 0.42), true, false);
  scene.add(tree);

  // The floor with its kolam and lamps
  const floor = new Group();
  floor.position.y = FLOOR;
  const rings = new Mesh(new CircleGeometry(300, 64), new MeshBasicMaterial({ map: kolam(), transparent: true, blending: AdditiveBlending, depthWrite: false, side: DoubleSide }));
  rings.rotation.x = -Math.PI / 2;
  floor.add(rings);
  const soft = glow();
  const bowl = new LatheGeometry([[0, 0], [7, 0], [8, 2], [14, 7], [17, 12], [16, 13], [13, 10], [0, 8]].map(([x, y]) => new Vector2(x, y)), 24);
  const brass = new MeshStandardMaterial({ color: 0xd08a3a, metalness: 1, roughness: 0.3, side: DoubleSide });
  const flames = LAMPS.map((a, i) => {
    const lamp = new Group();
    lamp.position.set(Math.sin(a) * 218, 0, Math.cos(a) * 218);
    lamp.add(new Mesh(bowl, brass));
    const halo = new Sprite(new SpriteMaterial({ map: soft, color: 0xff9a3c, transparent: true, blending: AdditiveBlending, depthWrite: false, opacity: 0.55 }));
    const flame = new Sprite(new SpriteMaterial({ map: soft, color: 0xfff0c0, transparent: true, blending: AdditiveBlending, depthWrite: false }));
    halo.position.y = flame.position.y = 24;
    halo.scale.setScalar(74);
    lamp.add(halo, flame);
    floor.add(lamp);
    return { flame, halo, i };
  });
  scene.add(floor);

  // Lights
  const key = new DirectionalLight(0xffe7bd, 2.6);
  key.position.set(-260, 420, 460);
  key.castShadow = true;
  key.shadow.mapSize.setScalar(1024);
  key.shadow.radius = 5;
  key.shadow.bias = -0.002;
  key.shadow.normalBias = 1.5;
  Object.assign(key.shadow.camera, { left: -300, right: 300, top: 320, bottom: -320, near: 50, far: 1300 });
  const rim = new DirectionalLight(0xff6a5a, 2.2);
  rim.position.set(300, 120, -300);
  const fire = new PointLight(0xff9a40, 90_000, 900);
  fire.position.set(0, FLOOR + 40, 210);
  const shine = new PointLight(0xfff3d6, 0, 900);
  scene.add(key, rim, fire, shine);

  // Leaves on the wind, and gold dust
  const loose = solid(TREE_LEAVES[40]![0], 4, 1.2);
  loose.center().scale(0.9, 0.9, 0.9);
  const FLY = 46;
  const flying = new InstancedMesh(loose, new MeshStandardMaterial({ color: 0xf0c161, metalness: 1, roughness: 0.28, normalMap: round }), FLY);
  flying.instanceMatrix.setUsage(DynamicDrawUsage);
  flying.frustumCulled = false;
  scene.add(flying);
  const MOTES = 170;
  const spots = new Float32Array(MOTES * 3);
  const kinds = new Float32Array(MOTES);
  for (let i = 0; i < MOTES; i++) { spots.set([(dice(i) - 0.5) * 1900, (dice(i + 300) - 0.5) * 900, (dice(i + 600) - 0.5) * 700], i * 3); kinds[i] = dice(i + 900); }
  const dustShape = new BufferGeometry();
  dustShape.setAttribute('position', new BufferAttribute(spots, 3));
  dustShape.setAttribute('kind', new BufferAttribute(kinds, 1));
  const scale = { value: 1 };
  const dust = new Points(dustShape, new ShaderMaterial({
    uniforms: { ...wind, uScale: scale }, transparent: true, depthWrite: false, blending: AdditiveBlending,
    vertexShader: `uniform float uTime, uGust, uScale; attribute float kind; varying float vA;
      void main() { vec3 p = position; p.y = mod(p.y + 450.0 + uTime * (5.0 + kind * 11.0), 900.0) - 450.0; p.x += sin(uTime * 0.3 + kind * 40.0) * 26.0 + uGust * 90.0 * kind;
      vA = (0.25 + 0.75 * pow(0.5 + 0.5 * sin(uTime * (0.6 + kind * 1.6) + kind * 70.0), 2.0)) * smoothstep(450.0, 330.0, abs(p.y));
      vec4 m = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * m; gl_PointSize = (5.0 + kind * kind * 16.0) * uScale * 1100.0 / -m.z; }`,
    fragmentShader: 'varying float vA; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(1.0, 0.84, 0.5, pow(max(0.0, 1.0 - d), 2.0) * vA); }',
  }));
  dust.frustumCulled = false;
  scene.add(dust);

  // Where it can, the graphics chip makes its programs beside the page, not in front of it.
  if (context.getExtension('KHR_parallel_shader_compile')) await r.compileAsync(scene, camera);

  // ---------- Time ----------
  const start = { gust: -99, at: -1 };
  const mouse = { x: 0, y: 0, nowX: 0, nowY: 0 };
  const leaf = new Object3D();
  let t = 0;
  let last = 0;
  let frame = 0;
  let slow = 0;
  let seen = 0;
  let shown = 0;
  let quality = Math.min(window.devicePixelRatio || 1, window.innerWidth < 768 ? 1.75 : 2);

  const draw = () => {
    wind.uTime.value = still ? 2 : t;
    wind.uGrow.value = still ? 1 : Math.min(1, t / 2.1);
    // A soft gust now and then; the strong one when somebody signed in.
    const p = t % 11;
    const soon = p > 5 && p < 8.5 ? Math.sin(((p - 5) / 3.5) * Math.PI) ** 2 * 0.75 : 0;
    const big = t - start.gust < 2.4 ? Math.sin(Math.min(1, (t - start.gust) / 0.5) * (Math.PI / 2)) * (1 - Math.max(0, t - start.gust - 1) / 1.4) * 2.4 : 0;
    wind.uGust.value = still ? 0 : Math.max(soon, big);
    mouse.nowX += (mouse.x - mouse.nowX) * 0.05;
    mouse.nowY += (mouse.y - mouse.nowY) * 0.05;
    const turn = still ? -0.16 : Math.sin(t * 0.32) * 0.2 + mouse.nowX * 0.28;
    tree.rotation.y = turn;
    floor.rotation.y = turn * 0.6;
    rings.rotation.z = t * 0.05;
    camera.position.y = 40 - mouse.nowY * 50;
    camera.lookAt(0, -16, 0);
    const pass = (t % 7) / 2.2;
    shine.intensity = pass < 1 ? Math.sin(pass * Math.PI) * 420_000 : 0;
    shine.position.set(-420 + pass * 840, 260 - pass * 220, 260);
    for (const { flame, halo, i } of flames) {
      const f = 1 + Math.sin(t * 9 + i * 2.1) * 0.07 + Math.sin(t * 23 + i * 5) * 0.05;
      flame.scale.set(13 / f, 30 * f, 1);
      flame.position.x = Math.sin(t * 5 + i) * 1.2 + wind.uGust.value * 5;
      (halo.material as SpriteMaterial).opacity = 0.5 * f;
    }
    fire.intensity = 90_000 * (1 + Math.sin(t * 11) * 0.06 + Math.sin(t * 27) * 0.04);
    for (let i = 0; i < FLY; i++) {
      // The first six drift down now and then; the others wait for the strong gust.
      const quiet = i < 6;
      const k = quiet ? ((t - 6 - i * 1.9) % 12) / 7 : (t - start.gust - dice(i) * 0.5) / 1.5;
      leaf.scale.setScalar(0);
      if (k > 0 && k < 1 && !still) {
        const [x, y, z] = [(dice(i + 20) - 0.3) * 260, 60 + dice(i + 40) * 150, dice(i + 60) * 120];
        if (quiet) leaf.position.set(x + k * 190 + Math.sin(k * 11 + i) * 26, y - k * k * 330, z + Math.sin(k * 7 + i) * 40);
        else leaf.position.set(x + k * (700 + dice(i) * 700), y + Math.sin(k * 5 + i) * 90 - k * 60, z + k * (200 + dice(i + 80) * 420));
        leaf.rotation.set(k * 7 + i, k * 9 + i * 2, k * 5);
        leaf.scale.setScalar(Math.min(1, k * 9, (1 - k) * 5) * (quiet ? 0.9 : 1.1));
      }
      leaf.updateMatrix();
      flying.setMatrixAt(i, leaf.matrix);
    }
    flying.instanceMatrix.needsUpdate = true;
    r.render(scene, camera);
  };

  const tick = (now: number) => {
    const gone = last ? (now - last) / 1000 : 0;
    last = now;
    t += Math.min(gone, 0.05);
    draw();
    // Too slow: first fewer dots, then the flat tree; at once when it is hopeless. The first pictures
    // are left out (they load things), and a hidden tab counts as half a second.
    if (++shown > 4) { seen++; slow += Math.min(gone, 0.5); }
    if (seen >= 45 || (seen >= 4 && slow > 1)) {
      const each = slow / seen;
      if (each > 0.04) { if (quality > 1 && each < 0.1) { quality = 1; r.setPixelRatio(1); scale.value = 1; } else { frame = 0; onSlow(); return; } }
      seen = slow = 0;
    }
    frame = requestAnimationFrame(tick);
  };
  const move = (e: PointerEvent) => { if (e.pointerType === 'mouse') { mouse.x = (e.clientX / window.innerWidth) * 2 - 1; mouse.y = (e.clientY / window.innerHeight) * 2 - 1; } };
  // The browser can take the drawing away, for example after the computer slept.
  const lost = (e: Event) => { e.preventDefault(); onSlow(); };
  canvas.addEventListener('webglcontextlost', lost);
  if (!still) window.addEventListener('pointermove', move, { passive: true });

  return {
    start(grown) { if (grown) t = 2.1; },
    place(stage) {
      const page = canvas.getBoundingClientRect();
      if (!stage.width || !stage.height) return; // hidden: the keyboard of a phone is open
      // Never more dots than an everyday laptop can fill in time.
      quality = Math.min(quality, Math.max(1, Math.sqrt(3_200_000 / (page.width * page.height))));
      r.setPixelRatio(quality);
      scale.value = quality;
      r.setSize(page.width, page.height, false);
      // The tree fits its box in both directions.
      const tall = 590;
      const wide = 470;
      camera.aspect = stage.width / stage.height;
      const need = Math.max(tall, wide / camera.aspect);
      camera.position.z = need / 2 / Math.tan((camera.fov * Math.PI) / 360) + 60;
      camera.setViewOffset(stage.width, stage.height, page.left - stage.left, page.top - stage.top, page.width, page.height);
      draw();
      if (!still && !frame) frame = requestAnimationFrame(tick);
    },
    gust() { start.gust = t; },
    stop() {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      canvas.removeEventListener('webglcontextlost', lost);
      scene.traverse((o) => {
        if (o instanceof Mesh || o instanceof Points || o instanceof Sprite) { o.geometry.dispose(); const m = o.material as MeshStandardMaterial; m.map?.dispose(); m.dispose(); }
      });
      round.dispose();
      scene.environment?.dispose();
      r.dispose();
    },
  };
}
