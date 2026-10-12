// The bar clock and the beat fractions: where a time falls in the song, bar by
// bar, and where each beat starts inside its measure. Shared by the renderer
// (beat positions), the audio engine (scheduling) and the video sync (seeking),
// so none of them has to import the others. Pure, so Node tests cover it.

import { durationValue, clamp } from './util.js';

/** Start fraction (0..1) of each beat inside its measure, by cumulative duration. */
export function beatFractions(measure) {
  const total = measure.beats.reduce((a, b) => a + durationValue(b), 0) || 1;
  let acc = 0;
  return measure.beats.map((b) => {
    const start = acc / total;
    acc += durationValue(b);
    return start;
  });
}

const fractionsCache = new WeakMap(); // measure -> its beat fractions: the playhead asks every frame

/** Index of the beat playing at fraction `frac` (0..1) of the measure. */
export function beatIndexAt(measure, frac) {
  let starts = fractionsCache.get(measure);
  if (!starts) {
    starts = beatFractions(measure);
    fractionsCache.set(measure, starts);
  }
  let idx = 0;
  for (let i = 0; i < starts.length; i++) if (starts[i] <= frac + 1e-9) idx = i;
  return idx;
}

/** Bar <-> time mapping from a list of bar start times (seconds). */
export class BarClock {
  /** `end`: when the last bar ends; defaults to one more bar at the previous bar's length. */
  constructor(barTimes, { bpm = 120, timeSignature = [4, 4], end = null } = {}) {
    this.barTimes = barTimes;
    const nominal = (60 / bpm) * timeSignature[0] * (4 / timeSignature[1]);
    const n = barTimes.length;
    this.lastDuration = n >= 2 ? barTimes[n - 1] - barTimes[n - 2] : nominal;
    if (end !== null && n && end > barTimes[n - 1]) this.lastDuration = end - barTimes[n - 1];
    this.end = n ? barTimes[n - 1] + this.lastDuration : 0;
  }

  get bars() {
    return this.barTimes.length;
  }

  duration(bar) {
    const next = this.barTimes[bar + 1];
    return next !== undefined ? next - this.barTimes[bar] : this.lastDuration;
  }

  barToTime(bar, frac = 0) {
    const b = clamp(bar, 0, this.bars - 1);
    return this.barTimes[b] + this.duration(b) * frac;
  }

  /** Returns { bar, frac, before, after }. before: time is ahead of bar 1. */
  timeToBar(t) {
    const times = this.barTimes;
    if (!times.length) return { bar: 0, frac: 0, before: true, after: false };
    if (t < times[0]) return { bar: 0, frac: 0, before: true, after: false };
    let lo = 0;
    let hi = times.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (times[mid] <= t) lo = mid;
      else hi = mid - 1;
    }
    const dur = this.duration(lo);
    const frac = dur > 0 ? (t - times[lo]) / dur : 0;
    return { bar: lo, frac: clamp(frac, 0, 1), before: false, after: frac >= 1 };
  }
}
