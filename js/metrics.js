/**
 * Pure physiological metrics module (NP, IF, TSS, W'bal Skiba, EF, Pw:Hr Decoupling).
 * Strictly DOM-free for Node.js unit testing.
 */

/**
 * Simple moving average of the trailing `windowSec` samples.
 * @param {number[]} samples
 * @param {number} windowSec
 * @returns {number}
 */
export function computeSmoothedPower(samples, windowSec = 3) {
  if (!Array.isArray(samples) || samples.length === 0) return 0;
  const n = Math.max(1, Math.round(windowSec));
  const slice = samples.slice(-n);
  return Math.round(slice.reduce((a, b) => a + b, 0) / slice.length);
}

/**
 * Normalized Power (NP) from 1 Hz power samples using 30s rolling averages.
 * Falls back to arithmetic mean when fewer than 30 samples exist.
 * @param {number[]} powerSamples
 * @returns {number}
 */
export function computeNormalizedPower(powerSamples) {
  if (!Array.isArray(powerSamples) || powerSamples.length === 0) return 0;
  if (powerSamples.length < 30) {
    return powerSamples.reduce((a, b) => a + b, 0) / powerSamples.length;
  }

  let rollingSum = 0;
  let sum4 = 0;
  let count = 0;
  for (let i = 0; i < powerSamples.length; i++) {
    rollingSum += powerSamples[i];
    if (i >= 30) {
      rollingSum -= powerSamples[i - 30];
    }
    if (i >= 29) {
      const avg30 = rollingSum / 30;
      sum4 += Math.pow(avg30, 4);
      count++;
    }
  }
  return count > 0 ? Math.pow(sum4 / count, 0.25) : 0;
}

/**
 * Intensity Factor: IF = NP / FTP.
 * @param {number} np
 * @param {number} ftp
 * @returns {number}
 */
export function computeIntensityFactor(np, ftp) {
  if (!(ftp > 0) || !(np > 0)) return 0;
  return np / ftp;
}

/**
 * Training Stress Score: TSS = (t_sec * NP * IF) / (FTP * 3600) * 100.
 * @param {number} durationSec
 * @param {number} np
 * @param {number} ftp
 * @returns {number}
 */
export function computeTSS(durationSec, np, ftp) {
  if (!(ftp > 0) || !(durationSec > 0) || !(np > 0)) return 0;
  const intensityFactor = np / ftp;
  return ((durationSec * np * intensityFactor) / (ftp * 3600)) * 100;
}

/**
 * Skiba differential W'bal model step (in Joules).
 * - Above CP: linear depletion W'bal - (P - CP) * dt
 * - At/Below CP: exponential recovery with tau = 546 * exp(-0.01 * (CP - P)) + 316
 * @param {number} wPrimeBalJ
 * @param {number} powerWatts
 * @param {number} cpWatts
 * @param {number} wPrimeMaxJ
 * @param {number} dtSec
 * @returns {number}
 */
export function stepWPrimeBalance(wPrimeBalJ, powerWatts, cpWatts, wPrimeMaxJ, dtSec = 1) {
  const wMax = Number.isFinite(Number(wPrimeMaxJ)) ? Number(wPrimeMaxJ) : 0;
  const rawBal = Number.isFinite(Number(wPrimeBalJ)) ? Number(wPrimeBalJ) : wMax;
  const dt = Number.isFinite(Number(dtSec)) ? Number(dtSec) : 0;
  if (!(wMax > 0) || dt <= 0) return Math.max(0, rawBal);

  const p = Number.isFinite(Number(powerWatts)) ? Math.max(0, Number(powerWatts)) : 0;
  const cp = Number.isFinite(Number(cpWatts)) ? Math.max(1, Number(cpWatts)) : 250;

  if (p > cp) {
    return Math.max(0, rawBal - (p - cp) * dt);
  }

  const dcp = cp - p;
  const tau = 546 * Math.exp(-0.01 * dcp) + 316;
  const recovered = wMax - (wMax - rawBal) * Math.exp(-dt / tau);
  return Math.min(wMax, recovered);
}

/**
 * Efficiency Factor: EF = NP / avgHR (requires valid HR > 40 and NP > 0).
 * @param {number} np
 * @param {number} avgHr
 * @returns {number|null}
 */
export function computeEfficiencyFactor(np, avgHr) {
  if (!(avgHr > 40) || !(np > 0)) return null;
  return np / avgHr;
}

/**
 * Aerobic Decoupling (Pw:Hr %) between first and second halves of active samples.
 * Returns null until at least 600 valid samples (10 min with HR > 40 and power > 0) exist.
 * @param {Array<{ power: number, hr: number }>} samples
 * @returns {number|null}
 */
export function computeAerobicDecoupling(samples) {
  if (!Array.isArray(samples)) return null;
  const valid = samples.filter((s) => s && s.hr > 40 && s.power > 0);
  if (valid.length < 600) return null;

  const mid = Math.floor(valid.length / 2);
  const firstHalf = valid.slice(0, mid);
  const secondHalf = valid.slice(mid);

  const np1 = computeNormalizedPower(firstHalf.map((s) => s.power));
  const avgHr1 = firstHalf.reduce((acc, s) => acc + s.hr, 0) / firstHalf.length;
  const np2 = computeNormalizedPower(secondHalf.map((s) => s.power));
  const avgHr2 = secondHalf.reduce((acc, s) => acc + s.hr, 0) / secondHalf.length;

  const ef1 = computeEfficiencyFactor(np1, avgHr1);
  const ef2 = computeEfficiencyFactor(np2, avgHr2);
  if (!ef1 || !ef2) return null;

  return ((ef1 - ef2) / ef1) * 100;
}

/**
 * Stateful live accumulator for power smoothing, NP, IF, TSS, W'bal, EF, and Pw:Hr Decoupling.
 */
export class MetricsTracker {
  constructor({ ftp = 250, cp = 250, wPrimeKJ = 20.0, lthr = 170, smoothWindow = 3 } = {}) {
    this.ftp = 250;
    this.cp = 250;
    this.wPrimeMaxJ = 20000;
    this.lthr = 170;
    this.smoothWindow = 3;
    this.activeSec = 0;
    this.wPrimeBalJ = this.wPrimeMaxJ;
    this.configure({ ftp, cp, wPrimeKJ, lthr, smoothWindow });
    this.reset();
  }

  configure({ ftp, cp, wPrimeKJ, lthr, smoothWindow } = {}) {
    if (ftp !== undefined && Number.isFinite(Number(ftp))) {
      this.ftp = Math.max(50, Math.min(600, Math.round(Number(ftp))));
    }
    if (cp !== undefined && Number.isFinite(Number(cp))) {
      this.cp = Math.max(50, Math.min(600, Math.round(Number(cp))));
    }
    if (wPrimeKJ !== undefined && Number.isFinite(Number(wPrimeKJ))) {
      const clampedKJ = Math.max(2, Math.min(60, Number(wPrimeKJ)));
      const nextMaxJ = Math.round(clampedKJ * 1000);
      const wasFull = this.activeSec === 0 || Math.abs(this.wPrimeBalJ - this.wPrimeMaxJ) < 1;
      this.wPrimeMaxJ = nextMaxJ;
      this.wPrimeBalJ = wasFull ? nextMaxJ : Math.min(this.wPrimeBalJ, nextMaxJ);
    }
    if (lthr !== undefined && Number.isFinite(Number(lthr))) {
      this.lthr = Math.max(80, Math.min(220, Math.round(Number(lthr))));
    }
    if (smoothWindow !== undefined && [1, 3, 10].includes(Number(smoothWindow))) {
      this.smoothWindow = Number(smoothWindow);
    }
  }

  reset() {
    this.wPrimeBalJ = this.wPrimeMaxJ;
    this.minWPrimeBalJ = this.wPrimeMaxJ;
    this.smoothSamples = []; // { t, w }
    this.rolling30s = [];
    this.rolling30Sum = 0;
    this.npSum4 = 0;
    this.npCount = 0;
    this.activeSec = 0;
    this.powerSum = 0;
    this.validEfSamples = []; // { power, hr }
    this.validHrSum = 0;
    this.decouplingPct = null;
    this._lastDecouplingCount = 0;
    this._efRolling30s = [];
    this._efRolling30Sum = 0;
    this._efNpSum4 = 0;
    this._efNpCount = 0;
    this._efPowerSum = 0;
    this._recentSeconds = [];
  }

  /**
   * Push a raw power reading (at any sample rate) and get smoothed display power
   * averaged over the configured `smoothWindow` seconds.
   * @param {number} watts
   * @param {number} nowMs
   * @returns {number}
   */
  pushRawPower(watts, nowMs = Date.now()) {
    const cleanW = Math.max(0, Number(watts) || 0);
    this.smoothSamples.push({ t: nowMs, w: cleanW });

    const maxKeepCutoff = nowMs - 12_000;
    while (this.smoothSamples.length > 120 || (this.smoothSamples.length > 1 && this.smoothSamples[0].t < maxKeepCutoff)) {
      this.smoothSamples.shift();
    }

    const cutoff = nowMs - this.smoothWindow * 1000;
    const windowValues = [];
    for (let i = 0; i < this.smoothSamples.length; i++) {
      if (this.smoothSamples[i].t > cutoff) {
        windowValues.push(this.smoothSamples[i].w);
      }
    }
    if (windowValues.length === 0) return Math.round(cleanW);
    return Math.round(windowValues.reduce((a, b) => a + b, 0) / windowValues.length);
  }

  /**
   * Recompute smoothed power from existing buffer without pushing a duplicate sample.
   * @param {number} nowMs
   * @returns {number}
   */
  getSmoothedPower(nowMs = Date.now()) {
    if (this.smoothSamples.length === 0) return 0;
    const cutoff = nowMs - this.smoothWindow * 1000;
    const windowValues = [];
    for (let i = 0; i < this.smoothSamples.length; i++) {
      if (this.smoothSamples[i].t > cutoff) {
        windowValues.push(this.smoothSamples[i].w);
      }
    }
    if (windowValues.length === 0) {
      return Math.round(this.smoothSamples[this.smoothSamples.length - 1].w);
    }
    return Math.round(windowValues.reduce((a, b) => a + b, 0) / windowValues.length);
  }

  /**
   * Advance physiological accumulators by 1 second of active riding.
   * @param {{ power: number, hr?: number }} sample
   */
  recordSecond({ power, hr = 0 }) {
    const p = Math.max(0, Number(power) || 0);
    const h = Math.max(0, Number(hr) || 0);
    const prevRolling30s = this.rolling30s.slice();
    const prevRolling30Sum = this.rolling30Sum;
    let addedNpSum4 = 0;
    let addedNpCount = 0;

    this.activeSec++;
    this.powerSum += p;

    this.rolling30s.push(p);
    this.rolling30Sum += p;
    if (this.rolling30s.length > 30) {
      this.rolling30Sum -= this.rolling30s.shift();
    }
    if (this.rolling30s.length === 30) {
      const avg30 = this.rolling30Sum / 30;
      addedNpSum4 = Math.pow(avg30, 4);
      addedNpCount = 1;
      this.npSum4 += addedNpSum4;
      this.npCount += 1;
    }

    this.wPrimeBalJ = stepWPrimeBalance(this.wPrimeBalJ, p, this.cp, this.wPrimeMaxJ, 1);
    if (this.wPrimeBalJ < this.minWPrimeBalJ) {
      this.minWPrimeBalJ = this.wPrimeBalJ;
    }

    let prevEfRolling30s = null;
    let prevEfRolling30Sum = 0;
    let addedEfNpSum4 = 0;
    let addedEfNpCount = 0;
    let hadValidEf = false;

    if (h > 40 && p > 0) {
      hadValidEf = true;
      prevEfRolling30s = this._efRolling30s.slice();
      prevEfRolling30Sum = this._efRolling30Sum;
      this.validEfSamples.push({ power: p, hr: h });
      this.validHrSum += h;
      this._efPowerSum += p;

      this._efRolling30s.push(p);
      this._efRolling30Sum += p;
      if (this._efRolling30s.length > 30) {
        this._efRolling30Sum -= this._efRolling30s.shift();
      }
      if (this._efRolling30s.length === 30) {
        const efAvg30 = this._efRolling30Sum / 30;
        addedEfNpSum4 = Math.pow(efAvg30, 4);
        addedEfNpCount = 1;
        this._efNpSum4 += addedEfNpSum4;
        this._efNpCount += 1;
      }

      if (
        this.validEfSamples.length >= 600 &&
        (this.decouplingPct === null || this.validEfSamples.length - this._lastDecouplingCount >= 15)
      ) {
        this.decouplingPct = computeAerobicDecoupling(this.validEfSamples);
        this._lastDecouplingCount = this.validEfSamples.length;
      }
    }

    this._recentSeconds.push({
      power: p,
      hr: h,
      prevRolling30s,
      prevRolling30Sum,
      addedNpSum4,
      addedNpCount,
      hadValidEf,
      prevEfRolling30s,
      prevEfRolling30Sum,
      addedEfNpSum4,
      addedEfNpCount
    });
    if (this._recentSeconds.length > 4) {
      this._recentSeconds.shift();
    }
  }

  /**
   * Recover W'bal with P = 0 W during paused / auto-paused time.
   * @param {number} dtSec
   */
  recordPauseSeconds(dtSec) {
    if (!(dtSec > 0)) return;
    this.wPrimeBalJ = stepWPrimeBalance(this.wPrimeBalJ, 0, this.cp, this.wPrimeMaxJ, dtSec);
  }

  /**
   * Clear 30s rolling NP window after long pauses so disconnected efforts aren't merged.
   */
  resetRollingWindow() {
    this.rolling30s = [];
    this.rolling30Sum = 0;
  }

  /**
   * Roll back trailing low-power coasting seconds immediately preceding Auto-Pause.
   */
  discardTrailingLowPowerSeconds(maxSec = 3, powerThreshold = 20) {
    let removed = 0;
    while (removed < maxSec && this._recentSeconds.length > 0) {
      const last = this._recentSeconds[this._recentSeconds.length - 1];
      if (last.power >= powerThreshold) break;
      this._recentSeconds.pop();
      this.activeSec = Math.max(0, this.activeSec - 1);
      this.powerSum = Math.max(0, this.powerSum - last.power);
      this.rolling30s = last.prevRolling30s;
      this.rolling30Sum = last.prevRolling30Sum;
      this.npSum4 = Math.max(0, this.npSum4 - last.addedNpSum4);
      this.npCount = Math.max(0, this.npCount - last.addedNpCount);
      if (last.hadValidEf && this.validEfSamples.length > 0) {
        this.validEfSamples.pop();
        this.validHrSum = Math.max(0, this.validHrSum - last.hr);
        this._efPowerSum = Math.max(0, this._efPowerSum - last.power);
        this._efRolling30s = last.prevEfRolling30s || [];
        this._efRolling30Sum = last.prevEfRolling30Sum;
        this._efNpSum4 = Math.max(0, this._efNpSum4 - last.addedEfNpSum4);
        this._efNpCount = Math.max(0, this._efNpCount - last.addedEfNpCount);
      }
      removed++;
    }
    return removed;
  }

  _rebuildEfAccumulators() {
    this._efRolling30s = [];
    this._efRolling30Sum = 0;
    this._efNpSum4 = 0;
    this._efNpCount = 0;
    this._efPowerSum = 0;
    for (const s of this.validEfSamples) {
      this._efPowerSum += s.power;
      this._efRolling30s.push(s.power);
      this._efRolling30Sum += s.power;
      if (this._efRolling30s.length > 30) {
        this._efRolling30Sum -= this._efRolling30s.shift();
      }
      if (this._efRolling30s.length === 30) {
        const avg30 = this._efRolling30Sum / 30;
        this._efNpSum4 += Math.pow(avg30, 4);
        this._efNpCount++;
      }
    }
  }

  getSnapshot() {
    const avgPower = this.activeSec > 0 ? Math.round(this.powerSum / this.activeSec) : 0;
    const npRaw =
      this.npCount > 0
        ? Math.pow(this.npSum4 / this.npCount, 0.25)
        : this.activeSec > 0
          ? this.powerSum / this.activeSec
          : 0;
    const np = Math.round(npRaw);
    const intensityFactor = computeIntensityFactor(npRaw, this.ftp);
    const tss = computeTSS(this.activeSec, npRaw, this.ftp);

    const wPrimeBalPct =
      this.wPrimeMaxJ > 0
        ? Math.max(0, Math.min(100, Math.round((this.wPrimeBalJ / this.wPrimeMaxJ) * 100)))
        : 100;
    const wPrimeBalKJ = Math.round((this.wPrimeBalJ / 1000) * 10) / 10;
    const minWPrimeBalKJ = Math.round((this.minWPrimeBalJ / 1000) * 10) / 10;

    const avgValidHr =
      this.validEfSamples.length > 0 ? this.validHrSum / this.validEfSamples.length : 0;
    const validEfNpRaw =
      this._efNpCount > 0
        ? Math.pow(this._efNpSum4 / this._efNpCount, 0.25)
        : this.validEfSamples.length > 0
          ? this._efPowerSum / this.validEfSamples.length
          : 0;
    const ef = computeEfficiencyFactor(validEfNpRaw, avgValidHr);

    return {
      avgPower,
      np,
      npRaw,
      intensityFactor,
      tss,
      wPrimeMaxJ: this.wPrimeMaxJ,
      wPrimeBalJ: this.wPrimeBalJ,
      wPrimeBalKJ,
      minWPrimeBalKJ,
      wPrimeBalPct,
      ef,
      decouplingPct: this.decouplingPct,
      validEfCount: this.validEfSamples.length
    };
  }

  exportState() {
    return {
      wPrimeMaxJ: this.wPrimeMaxJ,
      wPrimeBalJ: this.wPrimeBalJ,
      minWPrimeBalJ: this.minWPrimeBalJ,
      rolling30s: [...this.rolling30s],
      rolling30Sum: this.rolling30Sum,
      npSum4: this.npSum4,
      npCount: this.npCount,
      activeSec: this.activeSec,
      powerSum: this.powerSum,
      validEfSamples: this.validEfSamples.map((s) => ({ ...s })),
      validHrSum: this.validHrSum,
      decouplingPct: this.decouplingPct,
      lastDecouplingCount: this._lastDecouplingCount
    };
  }

  restoreState(saved) {
    if (!saved || typeof saved !== 'object') return;
    if (typeof saved.wPrimeBalJ === 'number' && Number.isFinite(saved.wPrimeBalJ)) {
      this.wPrimeBalJ = Math.max(0, Math.min(this.wPrimeMaxJ, saved.wPrimeBalJ));
    }
    this.minWPrimeBalJ =
      typeof saved.minWPrimeBalJ === 'number' && Number.isFinite(saved.minWPrimeBalJ)
        ? Math.max(0, Math.min(this.wPrimeMaxJ, saved.minWPrimeBalJ))
        : this.wPrimeBalJ;
    this.rolling30s = Array.isArray(saved.rolling30s) ? [...saved.rolling30s] : [];
    this.rolling30Sum =
      typeof saved.rolling30Sum === 'number' && Number.isFinite(saved.rolling30Sum)
        ? saved.rolling30Sum
        : this.rolling30s.reduce((a, b) => a + b, 0);
    this.npSum4 = Number(saved.npSum4) || 0;
    this.npCount = Number(saved.npCount) || 0;
    this.activeSec = Number(saved.activeSec) || 0;
    this.powerSum = Number(saved.powerSum) || 0;
    this.validEfSamples = Array.isArray(saved.validEfSamples)
      ? saved.validEfSamples.map((s) => ({ power: Number(s.power) || 0, hr: Number(s.hr) || 0 }))
      : [];
    this.validHrSum =
      typeof saved.validHrSum === 'number' && Number.isFinite(saved.validHrSum)
        ? saved.validHrSum
        : this.validEfSamples.reduce((a, s) => a + s.hr, 0);
    this._rebuildEfAccumulators();
    this.decouplingPct =
      typeof saved.decouplingPct === 'number'
        ? saved.decouplingPct
        : computeAerobicDecoupling(this.validEfSamples);
    this._lastDecouplingCount =
      typeof saved.lastDecouplingCount === 'number'
        ? saved.lastDecouplingCount
        : this.validEfSamples.length;
    this._recentSeconds = [];
  }
}
