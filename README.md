# 骑马体验 · 复刻练习

一个基于 Three.js 的浏览器端骑马体验项目。玩家以骑手视角骑马穿行一圈林间小路，可以切换停、走、小跑、襲歩四种步态，经过湖畔和厩舎，并能切换毛色和季节。整个场景（地形、树林、草丛、天空、湖面）均由代码程序化生成，写实的马、手和近景树木使用 CC0 授权的模型与贴图。

## 功能特性

- **骑行系统**：停、走、小跑、襲歩四档步态，速度参考原站数值；上坡降速、下坡加速。
- **体力系统**：襲歩消耗体力，体力不足时最高速度逐步下降到小跑；停下或步行时恢复。
- **步态动画**：四条腿按步态相位（walk / trot / canter / gallop 的落蹄时刻）摆动，头颈和尾巴随步伐起伏。
- **毛色切换**：茶、银、黑、铜、白、花斑六种毛色，基于灰度贴图 + 色调实时着色。
- **季节切换**：通常、紅葉（秋）、冬三套配色，树冠、草地、天空、光照和雾色一起变化。
- **环视**：在画面上拖拽可以左右、上下环视，松开后平滑回到正前方。
- **小地图**：俯视渲染得到的真实底图，叠加路线、湖、厩舎和林地；点击小路或使用“厩舎 / 湖畔”按钮快速跳转。
- **程序化声音**：由 Web Audio 实时生成风声、蹄声和鸟鸣，默认关闭，需在界面中手动开启。
- **渲染效果**：ACES 色调映射、软阴影、环境光遮蔽（GTAO）、色彩分级与暗角，树冠遮光产生林间斑驳光影。
- **自适应分辨率**：帧率持续偏低时自动降低渲染像素比，帧率恢复后逐步升回。
- **响应式布局**：窄屏（手机竖屏）下界面重新排版，地图默认收起。

## 技术栈

| 类别 | 技术 |
| --- | --- |
| 3D 渲染 | [Three.js](https://threejs.org/) 0.170 |
| 语言 | TypeScript 5.6（`strict` 模式） |
| 构建 / 开发服务器 | [Vite](https://vitejs.dev/) 5.4 |
| 模型处理（工具） | gltf-transform、meshoptimizer、sharp（按需通过 `npm i --no-save` 安装） |

## 快速开始

### 环境要求

- Node.js（建议使用近期 LTS 版本）
- 支持 WebGL 的现代浏览器（Chrome、Edge、Firefox、Safari）

### 安装依赖

```bash
npm install
```

### 开发模式

```bash
npm run dev
```

Vite 启动后，在浏览器中打开终端输出的本地地址即可。

### 类型检查与构建

```bash
npm run build     # 先执行 tsc --noEmit 类型检查，再执行 vite build，产物输出到 dist/
npm run preview   # 本地预览构建产物
```

## 操作说明

| 操作 | 说明 |
| --- | --- |
| 键盘 `0` / `1` / `2` / `3` | 停 / 走 / 小跑 / 襲歩 |
| 顶部按钮 | 与键盘数字键对应的步态按钮 |
| 鼠标拖拽画面 | 环视（松开后回正） |
| 左下角“毛色” | 切换马的毛色 |
| 左下角“季节” | 切换通常 / 紅葉 / 冬 |
| 左下角“声音” | 开启或关闭程序化环境声音 |
| 左下角“体力” | 显示当前体力，低于 30% 时变红 |
| 右上角地图 | 点击小路跳转到该位置；“厩舎”“湖畔”按钮快速跳转 |

## URL 调试参数

可以在地址后追加查询参数，用于调试或直接进入某个状态：

| 参数 | 取值 | 作用 |
| --- | --- | --- |
| `mode` | `still` / `walk` / `trot` / `gallop` | 以指定步态开始 |
| `at` | `stable` / `lake` | 直接跳到厩舎或湖畔 |
| `season` | `normal` / `autumn` / `winter` | 指定季节 |
| `coat` | `bay` / `silver` / `black` / `copper` / `white` / `pinto` | 指定初始毛色 |
| `view` | `top` / `side` / `lake` | 俯视整个场景 / 马的右侧第三人称 / 湖面倒影检查 |
| `debug` | `1` | 在 HUD 中显示位置、相机、帧率、体力等调试信息 |

示例：

```
http://localhost:5173/?mode=trot&season=autumn&at=lake
```

## 项目结构

```
ride-horse/
├── index.html          # 页面结构与样式（HUD、步态栏、控制面板、地图面板）
├── package.json
├── tsconfig.json
├── src/                # 源代码
│   ├── main.ts         # 入口：组装场景、加载马模型、驱动动画循环、视角控制
│   ├── ride.ts         # 骑行状态：速度、步态模式、坡度影响、体力
│   ├── gait.ts         # 步态相位表（每条腿的落蹄时刻）与腿部摆动
│   ├── route.ts        # 林间小路的控制点与曲线，生成土路网格
│   ├── terrain.ts      # 地形高度函数、地面网格、湖的盆地与水面
│   ├── landmarks.ts    # 湖面、厩舎及其避让范围
│   ├── scenery.ts      # 树林、灌木、草丛、野花的程序化生成与季节切换
│   ├── billboard.ts    # 远景广告牌树：8 个方向的图集，面片始终朝向相机
│   ├── canopy-light.ts # 树冠遮光图：沿太阳方向投影，产生林间光斑
│   ├── grass-detail.ts # 2 米见方的可平铺草地细节纹理（高度图推导法线）
│   ├── textures.ts     # 外部贴图加载与程序化噪声、叶片纹理
│   ├── wind.ts         # 统一风场，所有植被共用同一风向与时间
│   ├── sky.ts          # 天空穹顶、太阳光晕、积云与环境贴图
│   ├── season.ts       # 季节配色（通常 / 紅葉 / 冬）
│   ├── coat.ts         # 马的毛色定义与着色控制
│   ├── horse-detail.ts # 马身材质的毛色调整
│   ├── rider.ts        # 骑手视角的双手（写实手模型）与缰绳
│   ├── map.ts          # 小地图 SVG：路线、湖、厩舎、林地与点击跳转
│   ├── map-bake.ts     # 用正交相机俯视渲染场景，生成小地图底图
│   ├── postfx.ts       # 后期处理：GTAO、抗锯齿、色彩分级、暗角
│   ├── performance.ts  # 自适应渲染分辨率
│   ├── sound.ts        # Web Audio 程序化声音（风、蹄声、鸟鸣）
│   ├── controls.ts     # 界面控件：步态栏、毛色、季节、声音、体力条
│   └── rng.ts          # 带种子的伪随机数（mulberry32），保证场景可复现
├── public/             # 静态资源（运行时以绝对路径加载）
│   ├── models/         # 马、手、树的 glb 模型及对应 LICENSE 文件
│   └── textures/ground # 地面 diffuse / normal 贴图及 LICENSE 文件
└── tools/              # 资源处理脚本
    ├── prepare-tree.mjs # 树模型减面、纹理压缩、顶点合并
    └── rig-horse.mjs    # 为马模型添加骨骼与蒙皮权重
```

## 资源与许可

项目中的第三方资源均为 CC0 1.0 Universal（公有领域）授权，详见 `public/` 下各目录的 LICENSE 文件：

- **马模型**（`public/models/horse.glb`）：来源 Grab3D「Bay Horse」。本项目做了减面、绑骨（12 根骨骼）、添加缰绳锚点等改动。
- **手模型**（`public/models/hand-right.glb`）：来源 Innerscene，未修改模型文件。
- **树模型**（`public/models/trees/`）：来源 Poly Haven（island_tree_01 / 02），已减面并压缩纹理。
- **地面贴图**（`public/textures/ground/`）：来源 Poly Haven（grass_ground、leaves_forest_ground、dirt_floor），取 1K 漫反射与法线贴图。

## 资源处理工具

### 树模型减面（`tools/prepare-tree.mjs`）

```bash
npm i --no-save @gltf-transform/core @gltf-transform/extensions @gltf-transform/functions meshoptimizer sharp
node tools/prepare-tree.mjs <input.gltf> <output.glb> <targetTris> [texSize]
```

- `targetTris`：目标三角面数
- `texSize`：纹理边长，默认 512
- 环境变量 `ERR` 控制简化误差，默认 0.002

### 马模型绑骨（`tools/rig-horse.mjs`）

1. 下载 CC0 马模型并保存为 `horse.glb`
2. 减面：`gltf-transform simplify horse.glb horse-simple.glb --ratio 0.35 --error 0.002`
3. 绑骨：`node tools/rig-horse.mjs horse-simple.glb public/models/horse.glb`

骨骼命名沿用原 Kiln 马的约定（`Joint_Leg_*_Upper`、`Joint_Head`、`Joint_Neck`、`Joint_Tail`），因此 `src/main.ts` 中的步态代码无需修改。

## 设计要点

- **确定性场景**：所有随机生成均使用带种子的 `mulberry32`，同一种子每次生成的树林和草丛完全一致。
- **统一的世界坐标**：路线、湖、厩舎、林地使用同一套坐标（x, z，单位米），小地图与 3D 画面保持一致。
- **远近分层渲染**：近景使用实景树模型，远景用广告牌代替；草地使用细节纹理，远处使用雾色淡出。
- **光照烘焙**：树冠遮光图和小地图底图只在场景变化（如换季）时重新烘焙，避免每帧开销。
- **骑手与马分离**：骑手视角的手和缰绳挂在相机下，缰绳端点每帧依据马嘴锚点的实际位置更新。

## 已知限制

- 目前没有自动化测试，主要依靠手动检查和调试参数验证效果。
- 声音需要用户点击后才能开启（浏览器自动播放策略限制）。
- 渲染效果较重（阴影、GTAO、阴影贴图），低端设备上依靠自适应分辨率保证帧率，画质会有所下降。
