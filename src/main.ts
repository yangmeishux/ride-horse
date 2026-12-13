import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createGait } from './gait';
import { createRide, RideMode } from './ride';
import { createRoute, buildTrail } from './route';
import { createGround, terrainY, LAKE, LAKE_WATER_RADIUS } from './terrain';
import { createScenery } from './scenery';
import { createLake, createStable, STABLE, STABLE_CLEARANCE } from './landmarks';
import { createMap } from './map';
import { bakeTopDown } from './map-bake';
import { bakeCanopyLight } from './canopy-light';
import { createCoatController, CoatController, CoatKey } from './coat';
import { SEASONS, Season } from './season';
import { RideSound } from './sound';
import { AdaptiveResolution } from './performance';
import { createControls } from './controls';
import { createSky, createSkyEnvironment } from './sky';
import { createPostFx } from './postfx';
import { createRider } from './rider';
import { tuneHorseCoat } from './horse-detail';

const params = new URLSearchParams(location.search);
const topView = params.get('view') === 'top'; // 调试：从上方俯视整个场景

const canvas = document.getElementById('view') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLDivElement;

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
const basePixelRatio = Math.min(window.devicePixelRatio, 1.5);
renderer.setPixelRatio(basePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight, false);
// 写实感：ACES 色调映射 + 软阴影
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const SKY = '#d6e4c8';
const scene = new THREE.Scene();
const skyColor = new THREE.Color(SKY);
scene.background = skyColor;
const fog = new THREE.Fog(SKY, 160, 460);
if (!topView) scene.fog = fog;

// 环境光和反射：由天空穹顶生成环境贴图，颜色随天空和季节变化
const skyEnv = createSkyEnvironment(renderer);
scene.environmentIntensity = 0.55;

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.05, 1200);
scene.add(camera); // 相机需要在场景中，骑手的手和缰绳才会挂在它下面渲染
const rider = createRider(camera);
// 后期处理：环境光遮蔽、抗锯齿、色彩分级和暗角
const postfx = createPostFx(renderer, scene, camera, window.innerWidth, window.innerHeight, basePixelRatio);

// 天空穹顶跟随相机移动，颜色随季节变化
const sky = createSky();
scene.add(sky.mesh);

const hemi = new THREE.HemisphereLight('#eef6e6', '#4f6b35', 1.0);
scene.add(hemi);
// 太阳光带阴影；阴影范围围绕骑手移动（见 animate）
const SUN_OFFSET = new THREE.Vector3(-40, 80, 30);
const sun = new THREE.DirectionalLight('#fff0cc', 3.0);
sun.position.copy(SUN_OFFSET);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -50;
sun.shadow.camera.right = 50;
sun.shadow.camera.top = 50;
sun.shadow.camera.bottom = -50;
sun.shadow.camera.near = 20;
sun.shadow.camera.far = 260;
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);

// 路线、地面、土路、湖、厩舎、林地
const route = createRoute();
const ride = createRide(route);
const ground = createGround();
scene.add(ground.mesh);
const trail = buildTrail(route);
scene.add(trail.mesh);
scene.add(createLake());
scene.add(createStable());

// 湖和厩舎附近不种树和草
const reserved = (x: number, z: number) =>
  Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE_WATER_RADIUS * 1.5 ||
  Math.hypot(x - STABLE.x, z - STABLE.z) < STABLE_CLEARANCE;
const scenery = createScenery(trail.samples, reserved, { renderer, sunOffset: SUN_OFFSET });
// 近景写实阔叶树（Poly Haven CC0），加载后替换掉对应位置的程序化树
const loadGltf = (url: string) => new Promise<{ scene: THREE.Group }>((resolve, reject) => {
  new GLTFLoader().load(url, resolve, undefined, reject);
});
const heroReady = Promise.all([
  loadGltf('/models/trees/island_tree_01.glb').then(g => scenery.setHeroModel(0, g.scene)),
  loadGltf('/models/trees/island_tree_02.glb').then(g => scenery.setHeroModel(1, g.scene)),
]);
// 近景树都放好以后，从正上方渲染一次场景作为小地图底图（树、路、湖与画面一致）
heroReady.then(() => {
  const base = bakeTopDown(renderer, scene, {
    size: 1024,
    centerX: 0,
    centerZ: 10,
    halfSize: 180,
    sky: '#cfe0ea',
    hide: [sky.mesh, horseRoot, camera],
  });
  mapUI.setBase(base);
  // 树都放好以后，沿太阳方向烘焙一次树冠遮挡图（之后世界固定，不随骑手移动）
  bakeCanopyLight(renderer, scene, SUN_OFFSET);
});
scene.add(scenery.group);

// 地图：点击小路或使用快捷按钮跳转
const { ui: mapUI, places } = createMap(route, u => ride.seek(u), scenery.woods);

const horseRoot = new THREE.Group();
scene.add(horseRoot);

const gait = createGait();
const legJoints: Record<string, THREE.Object3D | undefined> = {};
let headJoint: THREE.Object3D | undefined;
let neckJoint: THREE.Object3D | undefined;
let tailJoint: THREE.Object3D | undefined;
let coat: CoatController | null = null;

const sound = new RideSound();

function setSeason(season: Season) {
  const palette = SEASONS[season];
  sky.setPalette(palette.zenith, palette.sky, palette.cloudCover);
  skyColor.set(palette.sky);
  fog.color.set(palette.sky);
  hemi.color.set(palette.hemiSky);
  hemi.groundColor.set(palette.hemiGround);
  hemi.intensity = palette.hemiIntensity;
  scene.environment = skyEnv.update(palette.zenith, palette.sky, palette.cloudCover, palette.groundDark);
  ground.setSeason(season);
  scenery.setSeason(season);
  // 冬季叶子隐藏，树冠遮光图要跟着变（只有可见的树冠会被烘焙）
  bakeCanopyLight(renderer, scene, SUN_OFFSET);
  sound.setSeason(season);
}
setSeason('normal');

// 写实手模型（CC0），加载后挂到骑手的袖子下面
new GLTFLoader().load('/models/hand-right.glb', gltf => rider.setHandModel(gltf.scene));

new GLTFLoader().load('/models/horse.glb', gltf => {
  const model = gltf.scene;
  const byName = new Map<string, THREE.Object3D>();
  model.traverse(o => byName.set(o.name, o));

  headJoint = byName.get('Joint_Head');
  neckJoint = byName.get('Joint_Neck');
  tailJoint = byName.get('Joint_Tail');
  for (const leg of ['FL', 'FR', 'BL', 'BR']) {
    legJoints[leg] = byName.get(`Joint_Leg_${leg}_Upper`);
  }
  // 马身已经有 12.8 万面（减面后的 Grab3D 写实马），不再细分；只调整毛色材质并让马身投影
  tuneHorseCoat(model);
  model.traverse(o => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = true;
  });
  const bitL = byName.get('Anchor_Bit_L'), bitR = byName.get('Anchor_Bit_R');
  if (bitL && bitR) rider.setBits(bitL, bitR);

  // 模型头朝 +Z（Joint_Head z≈+0.9，Joint_Tail z≈-1.0），不需要再旋转
  horseRoot.add(model);
  // 落地偏移只用模型自身的局部坐标计算：先把根节点归零，避免加载时的根节点高度影响结果
  horseRoot.position.set(0, 0, 0);
  horseRoot.rotation.set(0, 0, 0);
  model.position.set(0, 0, 0);
  horseRoot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  model.position.y = -box.min.y;

  coat = createCoatController(model);
  const startCoat = (params.get('coat') ?? 'bay') as CoatKey;
  coat.apply(startCoat);
  controls.setCoat(startCoat);

  hud.textContent = '按 0/1/2/3 切换 停/走/小跑/襲歩，或点击顶部按钮；拖拽画面可以环视';
});

// 界面：毛色、季节、声音、步态
const controls = createControls({
  onCoat: (key: CoatKey) => coat?.apply(key),
  onSeason: (season: Season) => setSeason(season),
  onSound: async on => {
    if (on) await sound.enable();
    else sound.disable();
  },
  onGait: (mode: RideMode) => setMode(mode)
});

// 自适应分辨率：帧时间长时降低像素比，帧时间充裕时恢复
const resolution = new AdaptiveResolution(scale => {
  applySize(basePixelRatio * scale);
});
// 渲染器（画布）和后期处理的渲染目标使用同一个像素比
function applySize(pixelRatio: number) {
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  postfx.setSize(window.innerWidth, window.innerHeight, pixelRatio);
}

const modeKeys: Record<string, RideMode> = {
  '0': 'still', '1': 'walk', '2': 'trot', '3': 'gallop'
};
// 步态切换：同时更新骑行状态和顶部按钮的高亮
function setMode(mode: RideMode) {
  ride.setMode(mode);
  controls.setGait(mode);
}

// 调试用：?mode=walk|trot|gallop 直接以某个步态开始；?at=stable|lake 直接跳到地标；?season=autumn|winter 换季节
const startMode = params.get('mode');
if (startMode && ['still', 'walk', 'trot', 'gallop'].includes(startMode)) setMode(startMode as RideMode);
const startAt = params.get('at');
if (startAt === 'stable' || startAt === 'lake') ride.seek(places[startAt]);
const startSeason = params.get('season');
if (startSeason === 'autumn' || startSeason === 'winter' || startSeason === 'normal') {
  setSeason(startSeason);
  controls.setSeason(startSeason);
}

window.addEventListener('keydown', e => {
  const m = modeKeys[e.key];
  if (m) setMode(m);
});

// 视角转换：在画面上拖拽环视，松开后平滑回到正前方
const lookAround = {
  yaw: 0, pitch: 0, // 当前偏移（弧度）
  targetYaw: 0, targetPitch: 0,
  dragging: false, lastX: 0, lastY: 0
};
const LOOK_YAW_MAX = 2.1; // 左右最多约 120°
const LOOK_PITCH_MIN = -0.45; // 向下最多约 26°
const LOOK_PITCH_MAX = 0.5; // 向上最多约 29°
const LOOK_RAD_PER_PX = 0.0045;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

canvas.addEventListener('pointerdown', e => {
  if (topView || e.button !== 0) return;
  lookAround.dragging = true;
  lookAround.lastX = e.clientX;
  lookAround.lastY = e.clientY;
  canvas.setPointerCapture(e.pointerId);
  canvas.toggleAttribute('data-dragging', true);
});
canvas.addEventListener('pointermove', e => {
  if (!lookAround.dragging) return;
  const dx = e.clientX - lookAround.lastX;
  const dy = e.clientY - lookAround.lastY;
  lookAround.lastX = e.clientX;
  lookAround.lastY = e.clientY;
  // 与常见的鼠标环视一致：向右拖 → 视线右转；向下拖 → 视线向下
  lookAround.targetYaw = clamp(lookAround.targetYaw + dx * LOOK_RAD_PER_PX, -LOOK_YAW_MAX, LOOK_YAW_MAX);
  lookAround.targetPitch = clamp(lookAround.targetPitch - dy * LOOK_RAD_PER_PX, LOOK_PITCH_MIN, LOOK_PITCH_MAX);
});
function endDrag() {
  lookAround.dragging = false;
  canvas.toggleAttribute('data-dragging', false);
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

window.addEventListener('resize', () => {
  applySize(resolution.scale * basePixelRatio);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  resolution.restart(0.5);
});

const clock = new THREE.Clock();
const tmp = new THREE.Vector3();
let headTurn = 0; // 0 为正前方，1 为完全进入转向状态
let elapsed = 0; // 累计时间（秒），只用于慢速摆动

// 指数逼近：每秒按 rate 的比例靠近目标
const approach = (value: number, target: number, rate: number, dt: number) =>
  value + (target - value) * (1 - Math.exp(-dt * rate));

function animate() {
  const realDt = clock.getDelta();
  resolution.sample(realDt);
  const dt = Math.min(realDt, 0.05);

  ride.update(dt);
  gait.update(dt, ride.speed, ride.mode);
  sound.update(dt, ride.speed, gait);

  // 沿路线放置马：位置、朝向（航向）和坡度（俯仰）都取自路线和地形
  const u = ride.progress;
  const here = route.point(u);
  const ahead = route.point(u + 0.6 / route.length);
  const behind = route.point(u - 0.6 / route.length);
  const heading = Math.atan2(ahead.x - behind.x, ahead.y - behind.y);
  const rise = terrainY(ahead.x, ahead.y) - terrainY(behind.x, behind.y);
  const pitch = Math.atan2(rise, 1.2);
  const groundY = terrainY(here.x, here.y);
  horseRoot.position.set(here.x, groundY, here.y);
  // 欧拉顺序 YXZ：先俯仰（局部 X），再转航向（Y）
  horseRoot.rotation.set(-pitch, heading, 0, 'YXZ');
  horseRoot.updateMatrixWorld(true); // 缰绳要用到衔铁的世界坐标，先同步矩阵
  mapUI.update(u, heading);
  controls.setStamina(ride.stamina);

  // 太阳和阴影范围跟随骑手，阴影始终覆盖马周围
  sun.position.set(here.x + SUN_OFFSET.x, groundY + SUN_OFFSET.y, here.y + SUN_OFFSET.z);
  sun.target.position.set(here.x, groundY, here.y);
  sky.mesh.position.copy(camera.position);

  // 步态：腿部关节按相位摆动
  for (const leg of ['FL', 'FR', 'BL', 'BR'] as const) {
    const j = legJoints[leg];
    if (!j) continue;
    j.rotation.x = Math.sin(gait.legPhase(leg) * Math.PI * 2) * gait.swingAmplitude;
  }
  // 头颈、尾巴随步伐摆动
  if (headJoint) headJoint.rotation.x = Math.sin(gait.cycle * Math.PI * 2) * 0.05 * gait.amount;
  if (neckJoint) neckJoint.rotation.x = Math.sin(gait.cycle * Math.PI * 2 + 0.6) * 0.04 * gait.amount;
  if (tailJoint) tailJoint.rotation.x = Math.sin(gait.cycle * Math.PI * 2 + 1.2) * 0.1 * gait.amount;

  // 停下时头颈慢慢转向一侧（左右张望），开始移动后回到正前方
  const standing = ride.speed < 0.1 && ride.mode === 'still' ? 1 : 0;
  headTurn += (standing - headTurn) * (1 - Math.exp(-dt * 1.5));
  elapsed += dt;
  scenery.setTime(elapsed); // 草丛随风摆动
  const sway = 0.5 + 0.5 * Math.sin(elapsed * 0.35);
  const yaw = headTurn * sway * 0.45;
  if (headJoint) headJoint.rotation.y = yaw;
  if (neckJoint) neckJoint.rotation.y = yaw * 0.6;

  // 松开鼠标后视角回正；拖拽时较快跟随
  if (!lookAround.dragging) {
    lookAround.targetYaw = 0;
    lookAround.targetPitch = 0;
  }
  const followRate = lookAround.dragging ? 14 : 5;
  lookAround.yaw = approach(lookAround.yaw, lookAround.targetYaw, followRate, dt);
  lookAround.pitch = approach(lookAround.pitch, lookAround.targetPitch, followRate, dt);

  if (topView) {
    scene.fog = null;
    camera.position.set(0, 560, 1);
    camera.lookAt(0, 0, 0);
  } else if (params.get('view') === 'lake') {
    // 调试：从湖的西南岸边看向湖面，检查倒影
    scene.fog = fog;
    camera.position.set(LAKE.x - 26, terrainY(LAKE.x - 26, LAKE.z) + 2.5, LAKE.z + 6);
    camera.lookAt(LAKE.x + 6, LAKE.level, LAKE.z - 2);
  } else if (params.get('view') === 'side') {
    // 调试：马的右侧第三人称视角，用于检查姿态
    scene.fog = fog;
    const rx = Math.cos(heading), rz = -Math.sin(heading);
    camera.position.set(here.x + rx * 5, groundY + 2.5, here.y + rz * 5);
    camera.lookAt(here.x, groundY + 1.0, here.y);
  } else {
    // 骑手视角：身体朝向取航向（不跟随坡度倾斜，避免画面晃动），视线再叠加环视偏移
    scene.fog = fog;
    const bodyFx = Math.sin(heading), bodyFz = Math.cos(heading);
    // 眼睛位于鞍座略靠后（马模型的头离鞍座较近、偏低），视线基准低头约 14°，
    // 配合 62° 的垂直视角，让耳朵和头落在画面下部，地平线在上三分之一
    // 新的 Grab3D 马头更高，视点降到 2.0 米，让马头和缰绳落在画面下半部
    const eyeY = groundY + 2.0;
    camera.position.set(here.x - bodyFx * 0.25, eyeY, here.y - bodyFz * 0.25);

    const viewYaw = heading + lookAround.yaw;
    const viewPitch = -(14 * Math.PI) / 180 + lookAround.pitch;
    const cp = Math.cos(viewPitch);
    tmp.set(
      camera.position.x + Math.sin(viewYaw) * cp * 14,
      camera.position.y + Math.sin(viewPitch) * 14,
      camera.position.z + Math.cos(viewYaw) * cp * 14
    );
    camera.lookAt(tmp);
  }

  // 双手和缰绳只在骑手视角显示（俯视和调试视角不显示）
  const riderView = !topView && params.get('view') !== 'side' && params.get('view') !== 'lake';
  rider.setVisible(riderView);
  if (riderView) rider.update(gait.amount, gait.cycle);

  if (params.get('debug') === '1') {
    const f = (v: THREE.Vector3) => `${v.x.toFixed(1)},${v.y.toFixed(1)},${v.z.toFixed(1)}`;
    hud.textContent = `root ${f(horseRoot.position)} cam ${f(camera.position)} scale ${resolution.scale} fps ${(1 / Math.max(realDt, 1e-3)).toFixed(0)} turn ${headTurn.toFixed(2)} yaw ${yaw.toFixed(2)} look ${lookAround.yaw.toFixed(2)},${lookAround.pitch.toFixed(2)} stamina ${ride.stamina.toFixed(2)}`;
  }

  postfx.render();
  requestAnimationFrame(animate);
}
animate();
