/**
 * Keeps the picture moving smoothly on whatever it runs on. It times real pictures, and when they come
 * too slowly gives up what is missed least (pixels first, then how often shadows are redrawn, then bodies
 * and far plants), one step at a time; when there is plenty to spare it takes the last step back.
 */
export interface Ease {
  sharpness: number;
  shadowTicks: number;
  effort: number;
}
const STEPS: readonly Ease[] = [
  { sharpness: 1, shadowTicks: 3, effort: 1 },
  { sharpness: 0.85, shadowTicks: 4, effort: 1 },
  { sharpness: 0.72, shadowTicks: 6, effort: 0.8 },
  { sharpness: 0.62, shadowTicks: 8, effort: 0.6 },
  { sharpness: 0.52, shadowTicks: 12, effort: 0.45 },
  { sharpness: 0.44, shadowTicks: 18, effort: 0.3 },
];
/** Pictures timed before deciding anything. */
const WINDOW = 24;
/** Seconds a picture may take: slower than this gives way, much slower gives way twice at once, quicker may take a step back. */
const SLOW = 1 / 50;
const CRAWL = 1 / 26;
const QUICK = 1 / 57;

export class Pace {
  private step = 0;
  private times: number[] = [];
  private span = 0;
  /** Quick windows in a row, and how many it takes before trying a dearer step again. */
  private easy = 0;
  private patience = 6;
  /** What a picture took at each step when last there. */
  private took: number[] = [];
  /** The display itself runs no faster than this: pictures at its own rate are not slow. */
  private floor = 0;
  /** Seconds a picture takes at present, for the curious. */
  typical = 0;
  /** Nothing more to give at this quality. */
  onSpent?: () => void;

  constructor(private readonly apply: (e: Ease) => void) {}

  get effort(): number {
    return STEPS[this.step].effort;
  }
  get level(): number {
    return this.step;
  }

  reset(): void {
    this.times = [];
    this.took = [];
    this.easy = 0;
    this.go(0);
  }

  frame(seconds: number): void {
    // A page just come back to says nothing about the device.
    if (seconds > 4) return void (this.times = []);
    this.times.push(seconds);
    this.span += seconds;
    // Very slow pictures need no long look.
    if (this.times.length < WINDOW && (this.span < 1.6 || this.times.length < 4)) return;
    const t = this.times.sort((a, b) => a - b)[this.times.length >> 1];
    this.times = [];
    this.span = 0;
    this.typical = t;
    this.took[this.step] = t;
    const slow = Math.max(SLOW, this.floor * 1.12);
    if (t > slow) {
      this.easy = 0;
      if (this.step === STEPS.length - 1) {
        // Everything given up and no quicker than at the start: the display or the battery sets the pace, not the drawing.
        if (this.took[0] && t > this.took[0] * 0.92 && t < 1 / 24) {
          this.floor = t;
          return this.go(1);
        }
        return this.onSpent?.();
      }
      // Having just tried this dearer step and found it too much, wait longer before the next try.
      this.patience = Math.min(60, this.patience * 1.5);
      return this.go(Math.min(STEPS.length - 1, this.step + (t > CRAWL ? 2 : 1)));
    }
    if (t > Math.max(QUICK, this.floor * 1.05) * 1.06 || this.step === 0) return void (this.easy = 0);
    if (++this.easy < this.patience) return;
    this.easy = 0;
    this.go(this.step - 1);
  }

  private go(step: number): void {
    if (step === this.step) return;
    this.step = step;
    this.apply(STEPS[step]);
  }
}
