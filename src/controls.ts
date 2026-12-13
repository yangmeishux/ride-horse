import { COATS, CoatKey } from './coat';
import type { Season } from './season';
import type { RideMode } from './ride';

export interface ControlHandlers {
  onCoat(key: CoatKey): void;
  onSeason(season: Season): void;
  onSound(enabled: boolean): Promise<void> | void;
  onGait(mode: RideMode): void;
}

const SEASON_LABELS: Record<Season, string> = { normal: '通常', autumn: '紅葉', winter: '冬' };
// 步态按钮与 0/1/2/3 按键一一对应
const GAIT_BUTTONS: Array<{ mode: RideMode; key: string; label: string; title: string }> = [
  { mode: 'still', key: '0', label: '停', title: '停止' },
  { mode: 'walk', key: '1', label: '走', title: '歩く 5 km/h' },
  { mode: 'trot', key: '2', label: '小跑', title: '速歩 12 km/h' },
  { mode: 'gallop', key: '3', label: '襲歩', title: '襲歩 46 km/h' }
];

// 顶部居中的步态按钮
function createGaitBar(onGait: (mode: RideMode) => void) {
  const bar = document.createElement('div');
  bar.id = 'gaits';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', '馬の動き');
  bar.innerHTML = GAIT_BUTTONS
    .map(g => `<button type="button" data-gait="${g.mode}" title="${g.title} (${g.key})" aria-pressed="${g.mode === 'still'}">${g.label}<kbd>${g.key}</kbd></button>`)
    .join('');
  document.body.appendChild(bar);
  bar.querySelectorAll<HTMLButtonElement>('[data-gait]').forEach(b => {
    b.addEventListener('click', () => onGait(b.dataset.gait as RideMode));
  });
  return {
    set(mode: RideMode) {
      bar.querySelectorAll<HTMLButtonElement>('[data-gait]').forEach(b => {
        b.setAttribute('aria-pressed', String(b.dataset.gait === mode));
      });
    }
  };
}

// 左下角的控制面板：毛色、季节、声音
export function createControls(handlers: ControlHandlers) {
  const gaitBar = createGaitBar(handlers.onGait);

  const panel = document.createElement('div');
  panel.id = 'controls';
  const coatButtons = (Object.keys(COATS) as CoatKey[])
    .map(key => `<button type="button" data-coat="${key}" aria-pressed="${key === 'bay'}">${COATS[key].label}</button>`)
    .join('');
  const seasonButtons = (Object.keys(SEASON_LABELS) as Season[])
    .map(key => `<button type="button" data-season="${key}" aria-pressed="${key === 'normal'}">${SEASON_LABELS[key]}</button>`)
    .join('');
  panel.innerHTML = `
    <div class="row"><span>毛色</span>${coatButtons}</div>
    <div class="row"><span>季节</span>${seasonButtons}</div>
    <div class="status">
      <div class="row"><span>声音</span><button type="button" data-sound aria-pressed="false">关</button></div>
      <div class="row"><span>体力</span><div class="stamina"><i></i></div></div>
    </div>`;
  document.body.appendChild(panel);
  const staminaBar = panel.querySelector<HTMLElement>('.stamina i')!;

  const select = (attr: string, value: string) => {
    panel.querySelectorAll<HTMLButtonElement>(`[${attr}]`).forEach(b => {
      b.setAttribute('aria-pressed', String(b.getAttribute(attr) === value));
    });
  };

  panel.querySelectorAll<HTMLButtonElement>('[data-coat]').forEach(b => {
    b.addEventListener('click', () => {
      const key = b.dataset.coat as CoatKey;
      select('data-coat', key);
      handlers.onCoat(key);
    });
  });
  panel.querySelectorAll<HTMLButtonElement>('[data-season]').forEach(b => {
    b.addEventListener('click', () => {
      const key = b.dataset.season as Season;
      select('data-season', key);
      handlers.onSeason(key);
    });
  });
  const soundButton = panel.querySelector<HTMLButtonElement>('[data-sound]')!;
  let soundOn = false;
  soundButton.addEventListener('click', async () => {
    soundOn = !soundOn;
    soundButton.setAttribute('aria-pressed', String(soundOn));
    soundButton.textContent = soundOn ? '开' : '关';
    await handlers.onSound(soundOn);
  });

  return {
    setSeason(season: Season) { select('data-season', season); },
    setCoat(key: CoatKey) { select('data-coat', key); },
    setGait(mode: RideMode) { gaitBar.set(mode); },
    // 体力条：0 到 1，低于 30% 变红
    setStamina(value: number) {
      staminaBar.style.width = `${Math.round(value * 100)}%`;
      staminaBar.style.background = value < 0.3 ? '#b5452e' : '#5d8a4a';
    }
  };
}
