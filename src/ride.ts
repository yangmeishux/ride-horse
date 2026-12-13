import type { Route } from './route';

// 速度单位：米/秒。数值参考原站：步行 1.36（约 5 km/h）、小跑 3.4（约 12 km/h）、襲歩 46 km/h（约 12.8 m/s）。
export const SPEED = { walk: 1.36, trot: 3.4, gallop: 46 / 3.6 } as const;
export type RideMode = 'still' | 'walk' | 'trot' | 'gallop';

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// 体力：襲歩消耗最快，小跑缓慢消耗，停下和步行时恢复。
// 体力降到 CEILING 以下时，襲歩的速度上限开始下降，降到 FLOOR 时只能保持小跑速度。
const STAMINA = { gallopDrain: 0.02, trotDrain: 0.002, recover: 0.05, floor: 0.1, ceiling: 0.5 };

export function createRide(route: Route) {
  let mode: RideMode = 'still';
  let speed = 0;
  let progress = 0; // 0~1，沿路线的位置（按弧长）
  let stamina = 1; // 1 为满，0 为力竭

  return {
    get mode() { return mode; },
    get speed() { return speed; },
    get progress() { return progress; },
    get stamina() { return stamina; },
    setMode(next: RideMode) { mode = next; },
    // 跳转到路线上的某个进度（地图点击或快捷按钮）。速度和步态保持不变。
    seek(u: number) { progress = ((u % 1) + 1) % 1; },
    update(dt: number) {
      // 速度上限：襲歩时受体力限制，体力越低上限越接近小跑速度
      const fatigue = clamp((stamina - STAMINA.floor) / (STAMINA.ceiling - STAMINA.floor));
      const gallopCap = lerp(SPEED.trot, SPEED.gallop, fatigue);
      const base =
        mode === 'still' ? 0 :
        mode === 'walk' ? SPEED.walk :
        mode === 'trot' ? SPEED.trot :
        gallopCap;

      // 坡度影响：上坡降速（最多约 8%），下坡更容易加速到目标速度
      const grade = route.gradeAt(progress);
      const climb = clamp((grade - 0.01) / 0.13);
      const descent = clamp((-grade - 0.01) / 0.13);
      const target = base * (1 - 0.08 * climb);
      const response = (target > speed ? 1.2 * (1 + 0.2 * descent) : 0.9);
      speed += (target - speed) * (1 - Math.exp(-dt * response));

      // 体力变化：真正在襲歩（速度超过小跑）才消耗；被压到小跑速度时保持不变
      if (mode === 'gallop' && speed > SPEED.trot * 1.05) stamina -= STAMINA.gallopDrain * dt;
      else if (mode === 'trot' && speed > 1) stamina -= STAMINA.trotDrain * dt;
      else if (mode === 'walk' || mode === 'still') stamina += STAMINA.recover * dt;
      stamina = clamp(stamina);

      progress = (progress + (speed * dt) / route.length) % 1;
    }
  };
}
