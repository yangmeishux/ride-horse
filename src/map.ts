import type { Route } from './route';
import { LAKE, LAKE_WATER_RADIUS, WATERLINE, lakeOutline } from './terrain';
import { STABLE } from './landmarks';
import { mulberry32 } from './rng';

// 地图：路线、湖、厩舎和林地都来自同一套世界坐标（x, z，单位米），SVG 的 y 对应 z。
const NS = 'http://www.w3.org/2000/svg';
const SAMPLES = 240; // 路线采样数，按弧长均匀分布，索引 i 对应进度 i / SAMPLES
const SNAP_DISTANCE = 14; // 点击离路线超过这个距离（米）就忽略

export interface MapUI {
  update(u: number, heading: number): void;
  // 设置俯视渲染得到的底图（data URL），设置后隐藏程序画的林地、湖和道路
  setBase(href: string): void;
}

export interface PlaceProgress {
  stable: number;
  lake: number;
}

function svgEl(tag: string, attrs: Record<string, string | number>, parent: Element): SVGElement {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  parent.appendChild(node);
  return node as SVGElement;
}

// 地图上的一棵树：平面位置、树的大小（与场景一致）、是否针叶、树冠颜色档（0~2）
export interface WoodsTree {
  x: number;
  z: number;
  s: number;
  pine: boolean;
  variant: number;
}

// woods：林地里每棵树，按树冠大小画成圆簇，针叶用尖一点的圆，颜色随树冠档次变化
export function createMap(route: Route, onSeek: (u: number) => void, woods: WoodsTree[] = []): { ui: MapUI; places: PlaceProgress } {
  const pts = route.curve.getSpacedPoints(SAMPLES);

  // 找离给定平面点最近的路线采样，返回进度和距离
  function nearest(x: number, z: number): { u: number; dist: number } {
    let best = Infinity, index = 0;
    for (let i = 0; i < SAMPLES; i++) {
      const d = (pts[i].x - x) ** 2 + (pts[i].y - z) ** 2;
      if (d < best) { best = d; index = i; }
    }
    return { u: index / SAMPLES, dist: Math.sqrt(best) };
  }

  const places: PlaceProgress = {
    stable: nearest(STABLE.x, STABLE.z).u,
    lake: nearest(LAKE.x, LAKE.z).u,
  };

  // DOM
  const panel = document.createElement('div');
  panel.id = 'map-panel';
  panel.innerHTML = `
    <button type="button" class="map-toggle" aria-expanded="true">地图 · 隐藏</button>
    <div class="map-body">
      <svg viewBox="-180 -170 360 360" role="img" aria-label="路线地图（点击小路可跳转）"></svg>
      <div class="map-jumps">
        <button type="button" data-jump="stable">厩舎</button>
        <button type="button" data-jump="lake">湖畔</button>
      </div>
    </div>`;
  document.body.appendChild(panel);

  const toggle = panel.querySelector('.map-toggle') as HTMLButtonElement;
  const body = panel.querySelector('.map-body') as HTMLDivElement;
  const svg = panel.querySelector('svg') as unknown as SVGSVGElement;

  const setOpen = (open: boolean) => {
    body.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? '地图 · 隐藏' : '地图 · 显示';
  };
  toggle.addEventListener('click', () => setOpen(body.hidden));
  // 窄屏默认收起地图，避免遮住步态按钮和画面
  if (window.innerWidth < 600) setOpen(false);

  const defs = svgEl('defs', {}, svg);
  const lakeGrad = svgEl('radialGradient', { id: 'map-lake', cx: '42%', cy: '36%', r: '70%' }, defs);
  svgEl('stop', { offset: '0', 'stop-color': '#c4e6f2' }, lakeGrad);
  svgEl('stop', { offset: '1', 'stop-color': '#5f9fbd' }, lakeGrad);

  // 底色：淡绿纸张
  svgEl('rect', { x: -180, y: -170, width: 360, height: 360, fill: '#e6ecd3' }, svg);
  // 程序画的图层放在一个分组里：有俯视底图时整组隐藏
  const drawn = svgEl('g', {}, svg);

  // 林地：每棵树一个小圆点，颜色略深，形成疏密不一的林子
  // 每棵树的轮廓各不相同：阔叶是随机半径的不规则多边形，针叶是细长的尖形。
  // 轮廓用随机数（固定种子）生成，同一颜色的树合并成一个 path，省节点。
  const rng = mulberry32(4242);
  const CANOPY = ['#557d43', '#6a9455', '#83ab65'];
  let shadowD = '';
  const canopyD: string[] = ['', '', ''];
  const shape = (cx: number, cy: number, r: number, pine: boolean, rot: number): string => {
    const n = pine ? 5 + Math.floor(rng() * 3) : 7 + Math.floor(rng() * 4);
    let d = '';
    for (let k = 0; k < n; k++) {
      const a = rot + (k / n) * Math.PI * 2;
      // 阔叶：半径随机 ±25%；针叶：交替的内外半径，形成尖的锥形
      const rad = pine
        ? (k % 2 === 0 ? r * (1.0 + rng() * 0.3) : r * (0.25 + rng() * 0.2))
        : r * (0.75 + rng() * 0.5);
      const sx = pine ? 0.55 : 1, sy = pine ? 1.35 : 1;
      const x = cx + Math.cos(a) * rad * sx, y = cy + Math.sin(a) * rad * sy;
      d += (k === 0 ? 'M' : 'L') + x.toFixed(2) + ' ' + y.toFixed(2);
    }
    return d + 'Z';
  };
  for (const t of woods) {
    if (Math.abs(t.x) > 180 || Math.abs(t.z) > 180) continue;
    const r = (t.pine ? 1.1 : 1.45) * t.s * (0.8 + rng() * 0.4) + (t.pine ? 0.4 : 0.6);
    const rot = rng() * Math.PI * 2;
    canopyD[t.variant] += shape(t.x, t.z, r, t.pine, rot);
    // 阴影：同一轮廓向右下偏移并放大一点
    shadowD += shape(t.x + r * 0.25, t.z + r * 0.25, r * 1.15, t.pine, rot);
  }
  svgEl('path', { d: shadowD, fill: '#3f5e33', opacity: 0.2 }, drawn);
  canopyD.forEach((d, i) => {
    if (d) svgEl('path', { d, fill: CANOPY[i], opacity: 0.85 }, drawn);
  });

  // 湖：渐变水面加一圈浅色岸线
  // 岸线与 3D 场景一致：沿同一条不规则轮廓（lakeOutline）
  const lakeD = 'M' + lakeOutline(WATERLINE, 72).map(p => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L') + 'Z';
  svgEl('path', { d: lakeD, fill: '#e9e2c4', stroke: '#e9e2c4', 'stroke-width': 3, 'stroke-linejoin': 'round' }, drawn);
  svgEl('path', { d: lakeD, fill: 'url(#map-lake)', stroke: '#4d88a6', 'stroke-width': 0.8 }, drawn);

  // 小路：深色边线加浅色路面，比单线更像土路
  const d = 'M' + pts.slice(0, SAMPLES).map(p => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L') + 'Z';
  svgEl('path', { d, fill: 'none', stroke: '#8f6d40', 'stroke-width': 8, 'stroke-linejoin': 'round', opacity: 0.85 }, drawn);
  svgEl('path', { d, fill: 'none', stroke: '#e6cf9f', 'stroke-width': 5, 'stroke-linejoin': 'round' }, drawn);
  // 透明的宽描边，只用于接收点击
  svgEl('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': 18, style: 'cursor:pointer' }, svg);

  // 厩舎：小屋图标（墙面 + 深色屋顶）
  const stable = svgEl('g', { transform: `translate(${STABLE.x} ${STABLE.z})` }, svg);
  svgEl('rect', { x: -6, y: -2, width: 12, height: 8, fill: '#9a6b44', stroke: '#4d3320', 'stroke-width': 0.8 }, stable);
  svgEl('polygon', { points: '-8,-2 0,-9 8,-2', fill: '#5b3b28' }, stable);

  const label = (text: string, x: number, y: number, anchor = 'middle') => {
    const t = svgEl('text', {
      x, y, 'text-anchor': anchor, 'font-size': 13, fill: '#25311f',
      stroke: '#f3f1dc', 'stroke-width': 3, 'paint-order': 'stroke', 'font-family': 'system-ui, sans-serif'
    }, svg);
    t.textContent = text;
  };
  label('厩舎', STABLE.x + 10, STABLE.z + 4, 'start');
  label('湖', LAKE.x, LAKE.z - LAKE_WATER_RADIUS - 6);

  // 指北箭头
  const north = svgEl('g', { transform: 'translate(-158 -146)' }, svg);
  svgEl('polygon', { points: '0,-12 5,6 0,2 -5,6', fill: '#3d4a33' }, north);
  label('北', 0, 20);

  // 骑手：白边圆点加红色方向三角，三角朝前进方向
  const rider = svgEl('g', {}, svg);
  svgEl('circle', { cx: 0, cy: 0, r: 9, fill: '#c0392b', opacity: 0.18 }, rider);
  svgEl('polygon', { points: '0,-10 6.5,6 0,3 -6.5,6', fill: '#c0392b', stroke: '#fff', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }, rider);

  svg.addEventListener('click', event => {
    const ctm = svg.getScreenCTM();
    if (!ctm) return;
    const p = svg.createSVGPoint();
    p.x = event.clientX;
    p.y = event.clientY;
    const q = p.matrixTransform(ctm.inverse());
    const hit = nearest(q.x, q.y);
    if (hit.dist <= SNAP_DISTANCE) onSeek(hit.u);
  });

  panel.querySelectorAll<HTMLButtonElement>('[data-jump]').forEach(button => {
    button.addEventListener('click', () => {
      const key = button.dataset.jump as keyof PlaceProgress;
      onSeek(places[key]);
    });
  });

  const ui: MapUI = {
    setBase(href) {
      if (!href) return;
      // 底图放在底色之上、程序图层之下：插到分组前面
      const img = document.createElementNS(NS, 'image');
      img.setAttribute('href', href);
      img.setAttribute('x', '-180');
      img.setAttribute('y', '-170');
      img.setAttribute('width', '360');
      img.setAttribute('height', '360');
      img.setAttribute('preserveAspectRatio', 'none');
      svg.insertBefore(img, drawn);
      drawn.setAttribute('display', 'none');
    },
    update(u, heading) {
      const p = route.point(u);
      // SVG 中三角形朝上为前方；heading 对应方向 (sin h, cos h)，旋转角为 π − h
      const angle = ((Math.PI - heading) * 180) / Math.PI;
      rider.setAttribute('transform', `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${angle.toFixed(1)})`);
    }
  };
  return { ui, places };
}
