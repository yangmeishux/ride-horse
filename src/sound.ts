import type { Season } from './season';

// 声音全部由 Web Audio 程序生成：风是滤波后的噪声，蹄声是短促的噪声脉冲，鸟鸣是扫频正弦。
// 浏览器要求用户操作后才能发声，所以默认关闭，由界面按钮打开。
const LEG_STRENGTH: Record<string, number> = { walk: 0.22, trot: 0.3, canter: 0.38, gallop: 0.45 };

export interface GaitSource {
  gait: string;
  legPhase(leg: 'FL' | 'FR' | 'BL' | 'BR'): number;
}

export class RideSound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private wind: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private enabledFlag = false;
  private lastPhase: Partial<Record<'FL' | 'FR' | 'BL' | 'BR', number>> = {};
  private birdTimer = 4;
  private season: Season = 'normal';

  get enabled() { return this.enabledFlag; }

  // 必须在用户点击中调用：创建 AudioContext 并恢复播放
  async enable() {
    if (!this.ctx) this.build();
    await this.ctx!.resume();
    this.enabledFlag = true;
    this.master!.gain.setTargetAtTime(0.7, this.ctx!.currentTime, 0.15);
  }

  disable() {
    this.enabledFlag = false;
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
  }

  setSeason(season: Season) {
    this.season = season;
  }

  private build() {
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);

    // 两秒白噪声缓冲，循环用于风声和蹄声
    const length = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;

    // 风：持续的带通噪声，音量随速度变化
    const windSource = ctx.createBufferSource();
    windSource.buffer = this.noise;
    windSource.loop = true;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 520;
    band.Q.value = 0.6;
    this.wind = ctx.createGain();
    this.wind.gain.value = 0.05;
    windSource.connect(band).connect(this.wind).connect(this.master);
    windSource.start();
  }

  private hoof(strength: number) {
    const ctx = this.ctx!;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 240 + Math.random() * 180;
    filter.Q.value = 1.2;
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(strength, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    source.connect(filter).connect(gain).connect(this.master!);
    source.start(t, Math.random());
    source.stop(t + 0.08);
  }

  private bird() {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const base = 2200 + Math.random() * 1200;
    osc.frequency.setValueAtTime(base, t);
    osc.frequency.exponentialRampToValueAtTime(base * 1.35, t + 0.09);
    osc.frequency.exponentialRampToValueAtTime(base * 0.9, t + 0.18);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.035, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    osc.connect(gain).connect(this.master!);
    osc.start(t);
    osc.stop(t + 0.22);
  }

  // 每帧调用。speed 为当前速度（m/s），gait 提供落蹄相位
  update(dt: number, speed: number, gait: GaitSource) {
    if (!this.ctx || !this.enabledFlag || !this.wind) return;
    const winter = this.season === 'winter';

    // 风声：随速度增大（骑行时耳边的风），冬天更轻
    const target = (winter ? 0.03 : 0.05) + 0.05 * Math.min(speed / 12, 1);
    this.wind.gain.setTargetAtTime(target, this.ctx.currentTime, 0.4);

    // 蹄声：相位从接近 1 跳回 0 时即为落蹄
    const moving = speed > 0.2;
    for (const leg of ['FL', 'FR', 'BL', 'BR'] as const) {
      const phase = gait.legPhase(leg);
      const last = this.lastPhase[leg];
      if (moving && last !== undefined && last > 0.85 && phase < 0.15) {
        this.hoof((LEG_STRENGTH[gait.gait] ?? 0.25) * (winter ? 0.7 : 1));
      }
      this.lastPhase[leg] = phase;
    }

    // 鸟鸣：冬天没有鸟
    this.birdTimer -= dt;
    if (this.birdTimer <= 0) {
      this.birdTimer = 3 + Math.random() * 6;
      if (!winter) this.bird();
    }
  }
}
