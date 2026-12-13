// 自适应分辨率：帧时间长时降低渲染分辨率，帧时间充裕时逐步恢复。
// 档位与原站一致：1 → 0.85 → 0.72 → 0.66（相对于基础像素比）。
const SCALES = [1, 0.85, 0.72, 0.66];
const SLOW_FRAME = 0.035; // 低于约 28 fps 视为慢
const FAST_FRAME = 0.0195; // 高于约 51 fps 视为快
const SLOW_TIME = 3; // 持续慢 3 秒才降档
const FAST_TIME = 12; // 持续快 12 秒才升档

export class AdaptiveResolution {
  private index = 0;
  private slow = 0;
  private fast = 0;
  private settle = 1.5; // 切换后忽略的预热时间（秒）

  constructor(private apply: (scale: number) => void) {}

  get scale() { return SCALES[this.index]; }

  // 页面切换、窗口尺寸变化等情况下重新计时
  restart(settle = 1) {
    this.slow = 0;
    this.fast = 0;
    this.settle = Math.max(this.settle, settle);
  }

  sample(seconds: number) {
    // 超长帧通常是切换标签页或暂停造成的，不计入
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 0.25) return;
    if (this.settle > 0) {
      this.settle -= seconds;
      return;
    }
    if (seconds > SLOW_FRAME) {
      this.slow += seconds;
      this.fast = 0;
      if (this.slow >= SLOW_TIME && this.index < SCALES.length - 1) {
        this.index++;
        this.slow = 0;
        this.apply(this.scale);
        this.restart(1);
      }
    } else if (seconds < FAST_FRAME) {
      this.fast += seconds;
      this.slow = 0;
      if (this.fast >= FAST_TIME && this.index > 0) {
        this.index--;
        this.fast = 0;
        this.apply(this.scale);
        this.restart(1);
      }
    } else {
      this.slow = 0;
      this.fast = 0;
    }
  }
}
