// 步态：每条腿的落蹄时刻（一个周期内的 0~1 相位）。
// 数值参考自原站的步态表：walk 四拍、trot 对角双拍、canter 三拍、gallop 四拍。
export type GaitName = 'walk' | 'trot' | 'canter' | 'gallop';
export type LegName = 'FL' | 'FR' | 'BL' | 'BR';

const CONTACTS: Record<GaitName, Record<LegName, number>> = {
  walk:   { BL: 0.035, FL: 0.281, BR: 0.551, FR: 0.793 },
  trot:   { BL: 0.035, FR: 0.035, BR: 0.535, FL: 0.535 },
  canter: { BL: 0.035, BR: 0.246, FL: 0.246, FR: 0.476 },
  gallop: { BL: 0.035, BR: 0.172, FL: 0.350, FR: 0.492 }
};

// 每秒周期数（按速度段取值，数值参考原站）
const STRIDE_RATE: Record<GaitName, number> = { walk: 0.855, trot: 1.49, canter: 1.68, gallop: 2.2 };
const SWING: Record<GaitName, number> = { walk: 0.22, trot: 0.30, canter: 0.36, gallop: 0.42 };

// 速度分段阈值（m/s），和原站一致
const THRESHOLDS: Array<[number, GaitName]> = [[2.28, 'walk'], [4.56, 'trot'], [7.18, 'canter']];

export function gaitForSpeed(speed: number): GaitName {
  for (const [limit, name] of THRESHOLDS) if (speed < limit) return name;
  return 'gallop';
}

export function createGait() {
  let cycle = 0;
  let amount = 0;
  let current: GaitName = 'walk';

  return {
    get cycle() { return cycle; },
    get amount() { return amount; },
    get gait() { return current; },
    get swingAmplitude() { return SWING[current] * amount; },
    update(dt: number, speed: number, mode: 'still' | 'walk' | 'trot' | 'gallop') {
      const moving = mode !== 'still' && speed > 0.05;
      amount += ((moving ? 1 : 0) - amount) * (1 - Math.exp(-dt / 0.25));
      if (moving) current = gaitForSpeed(speed);
      cycle += STRIDE_RATE[current] * dt * (moving ? 1 : 0);
    },
    // 某条腿在当前周期中的相位（0~1）
    legPhase(leg: LegName) {
      const contact = CONTACTS[current][leg];
      return ((cycle - contact) % 1 + 1) % 1;
    }
  };
}
