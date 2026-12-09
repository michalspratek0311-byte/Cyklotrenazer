export const ZONES = [
  { id: 1, name: 'Z1 Regenerace', maxPct: 0.55, color: '#94a3b8', bg: 'bg-slate-400', skyTop: '#0f172a', skyBot: '#1e293b' },
  { id: 2, name: 'Z2 Vytrvalost', maxPct: 0.75, color: '#38bdf8', bg: 'bg-sky-400', skyTop: '#0c2d48', skyBot: '#1e3a5f' },
  { id: 3, name: 'Z3 Tempo',      maxPct: 0.90, color: '#34d399', bg: 'bg-emerald-400', skyTop: '#064e3b', skyBot: '#115e59' },
  { id: 4, name: 'Z4 Práh (FTP)', maxPct: 1.05, color: '#fbbf24', bg: 'bg-amber-400', skyTop: '#451a03', skyBot: '#78350f' },
  { id: 5, name: 'Z5 VO2max',     maxPct: 1.20, color: '#f87171', bg: 'bg-rose-500', skyTop: '#450a0a', skyBot: '#7f1d1d' },
  { id: 6, name: 'Z6 Anaerobní',  maxPct: 9.99, color: '#c084fc', bg: 'bg-purple-500', skyTop: '#2e1065', skyBot: '#581c87' }
];

/**
 * Pure zone lookup by watts and FTP.
 */
export function getZoneForWatts(watts, ftp = 250) {
  const pct = watts / (ftp || 250);
  for (const z of ZONES) {
    if (pct <= z.maxPct) return z;
  }
  return ZONES[ZONES.length - 1];
}

/**
 * Pure calculation of current target ERG/Free watts including ramp interpolation and bias.
 */
export function computeTargetWatts({
  ergMode,
  freeTargetWatts,
  steps,
  currentStepIdx,
  stepElapsedSec,
  ergBiasPct
}) {
  if (!ergMode) return freeTargetWatts;
  const step = steps[currentStepIdx];
  if (!step) return 100;

  let base = step.startWatts;
  if (step.isRamp && step.duration > 0) {
    const progress = Math.min(1, stepElapsedSec / step.duration);
    base = step.startWatts + (step.endWatts - step.startWatts) * progress;
  }
  return Math.max(30, Math.round(base * (ergBiasPct / 100)));
}

/**
 * Pure MM:SS or H:MM:SS formatter.
 */
export function formatMMSS(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

/**
 * Pure exporter for CSV and TCX telemetry formats.
 */
export function buildExportContent(format, snapshot) {
  const { records = [], distanceKm = 0, elapsedSec = 0 } = snapshot;
  if (format === 'csv') {
    const header = 'Time,Seconds,Power_W,Target_W,Cadence_RPM,HeartRate_BPM,Speed_kmh,Distance_km\n';
    const rows = records
      .map(
        (r) =>
          `${r.time},${r.sec},${r.power},${r.target},${r.cadence},${r.hr},${r.speed.toFixed(1)},${r.dist.toFixed(3)}`
      )
      .join('\n');
    return {
      content: header + rows,
      mime: 'text/csv;charset=utf-8;',
      ext: 'csv'
    };
  }

  const startIso = records[0].time;
  const totalDistM = (distanceKm * 1000).toFixed(1);
  const trackpoints = records
    .map(
      (r) => `
          <Trackpoint>
            <Time>${r.time}</Time>
            <DistanceMeters>${(r.dist * 1000).toFixed(1)}</DistanceMeters>
            ${r.hr > 0 ? `<HeartRateBpm><Value>${r.hr}</Value></HeartRateBpm>` : ''}
            <Cadence>${r.cadence}</Cadence>
            <Extensions>
              <ns3:TPX xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2">
                <ns3:Watts>${r.power}</ns3:Watts>
              </ns3:TPX>
            </Extensions>
          </Trackpoint>`
    )
    .join('');

  const content = `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
  <Activities>
    <Activity Sport="Biking">
      <Id>${startIso}</Id>
      <Lap StartTime="${startIso}">
        <TotalTimeSeconds>${elapsedSec}</TotalTimeSeconds>
        <DistanceMeters>${totalDistM}</DistanceMeters>
        <Intensity>Active</Intensity>
        <TriggerMethod>Manual</TriggerMethod>
        <Track>${trackpoints}
        </Track>
      </Lap>
    </Activity>
  </Activities>
</TrainingCenterDatabase>`;

  return {
    content,
    mime: 'application/xml;charset=utf-8;',
    ext: 'tcx'
  };
}

/**
 * Core workout state machine, 1 Hz clock, ERG target computation, telemetry & simulator.
 * Communicates outward strictly via EventTarget events (no DOM dependencies).
 */
export class WorkoutEngine extends EventTarget {
  constructor() {
    super();
    this.ftp = 250;
    this.maxHr = 185;

    // Workout state
    this.workoutName = 'Vytrvalost Z2 (60 min)';
    this.steps = []; // { duration, startWatts, endWatts, isRamp, text, cadence }
    this.totalDuration = 0;
    this.isRunning = false;
    this.elapsedSec = 0;
    this.currentStepIdx = 0;
    this.stepElapsedSec = 0;
    this.ergMode = true;
    this.ergBiasPct = 100;
    this.freeTargetWatts = 180;

    // Live sensor values
    this.rawPower = 0;
    this.powerHistorySmooth = [];
    this.smoothWindow = 3; // 1, 3, or 5
    this.displayPower = 0;
    this.cadence = 0;
    this.hr = 0;
    this.speedKmh = 0;
    this.distanceKm = 0;

    // Recorded telemetry (1 Hz)
    this.records = [];
    this.rolling30s = [];
    this.npSum4 = 0;
    this.npCount = 0;
    this.powerSum = 0;

    // Simulator
    this.simEnabled = false;
    this.simPower = 0;
    this.simHr = 105;

    this._clockId = null;
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  startClock() {
    if (this._clockId !== null) return;
    this._clockId = setInterval(() => this.tick(), 1000);
  }

  stopClock() {
    if (this._clockId !== null) {
      clearInterval(this._clockId);
      this._clockId = null;
    }
  }

  getCurrentTargetWatts() {
    return computeTargetWatts({
      ergMode: this.ergMode,
      freeTargetWatts: this.freeTargetWatts,
      steps: this.steps,
      currentStepIdx: this.currentStepIdx,
      stepElapsedSec: this.stepElapsedSec,
      ergBiasPct: this.ergBiasPct
    });
  }

  getState() {
    const targetWatts = this.getCurrentTargetWatts();
    const zone = getZoneForWatts(this.displayPower > 10 ? this.displayPower : targetWatts, this.ftp);
    const currentStep = this.steps[this.currentStepIdx] || null;
    const nextStep = this.steps[this.currentStepIdx + 1] || null;
    const nextTargetWatts = nextStep ? Math.round(nextStep.startWatts * (this.ergBiasPct / 100)) : null;
    const nextZone = nextTargetWatts !== null ? getZoneForWatts(nextTargetWatts, this.ftp) : null;
    const stepRemainingSec = currentStep ? Math.max(0, currentStep.duration - this.stepElapsedSec) : 0;
    const totalRemainingSec = Math.max(0, this.totalDuration - this.elapsedSec);
    const avgPower = this.elapsedSec > 0 ? Math.round(this.powerSum / this.elapsedSec) : 0;
    const np = this.npCount > 0 ? Math.round(Math.pow(this.npSum4 / this.npCount, 0.25)) : avgPower;

    return {
      ftp: this.ftp,
      maxHr: this.maxHr,
      workoutName: this.workoutName,
      steps: this.steps,
      totalDuration: this.totalDuration,
      isRunning: this.isRunning,
      elapsedSec: this.elapsedSec,
      currentStepIdx: this.currentStepIdx,
      stepElapsedSec: this.stepElapsedSec,
      ergMode: this.ergMode,
      ergBiasPct: this.ergBiasPct,
      freeTargetWatts: this.freeTargetWatts,
      rawPower: this.rawPower,
      smoothWindow: this.smoothWindow,
      displayPower: this.displayPower,
      cadence: this.cadence,
      hr: this.hr,
      speedKmh: this.speedKmh,
      distanceKm: this.distanceKm,
      records: this.records,
      simEnabled: this.simEnabled,
      targetWatts,
      zone,
      currentStep,
      nextStep,
      nextTargetWatts,
      nextZone,
      stepRemainingSec,
      totalRemainingSec,
      avgPower,
      np
    };
  }

  setAthleteConfig({ ftp, maxHr }) {
    if (ftp !== undefined) this.ftp = ftp;
    if (maxHr !== undefined) this.maxHr = maxHr;
    this._emit('state-change', this.getState());
  }

  loadWorkout(name, steps) {
    this.workoutName = name;
    this.steps = steps;
    this.totalDuration = steps.reduce((acc, s) => acc + s.duration, 0);
    this._resetStateOnly();
    this._emit('workout-reset', {});
    this._emit('workout-loaded', { name, steps });
    this._emit('state-change', this.getState());
  }

  _resetStateOnly() {
    this.isRunning = false;
    this.elapsedSec = 0;
    this.currentStepIdx = 0;
    this.stepElapsedSec = 0;
    this.records = [];
    this.rolling30s = [];
    this.npSum4 = 0;
    this.npCount = 0;
    this.powerSum = 0;
    this.distanceKm = 0;
  }

  resetWorkout() {
    this._resetStateOnly();
    this._emit('workout-reset', {});
    this._emit('state-change', this.getState());
  }

  toggleStartPause() {
    this.isRunning = !this.isRunning;
    if (this.isRunning) {
      this._emit('workout-start', { targetWatts: this.getCurrentTargetWatts() });
    } else {
      this._emit('workout-pause', {});
    }
    this._emit('state-change', this.getState());
  }

  nextInterval() {
    if (this.currentStepIdx < this.steps.length - 1) {
      const rem = this.steps[this.currentStepIdx].duration - this.stepElapsedSec;
      this.elapsedSec += rem;
      this.currentStepIdx++;
      this.stepElapsedSec = 0;
      const targetWatts = this.getCurrentTargetWatts();
      if (this.isRunning) {
        this._emit('target-power', { watts: targetWatts, force: true });
      }
      this._emit('interval-change', { manual: true });
      this._emit('state-change', this.getState());
    }
  }

  prevInterval() {
    if (this.stepElapsedSec > 5) {
      this.elapsedSec -= this.stepElapsedSec;
      this.stepElapsedSec = 0;
    } else if (this.currentStepIdx > 0) {
      this.elapsedSec -= this.stepElapsedSec;
      this.currentStepIdx--;
      this.elapsedSec -= this.steps[this.currentStepIdx].duration;
      this.stepElapsedSec = 0;
    }
    this.elapsedSec = Math.max(0, this.elapsedSec);
    if (this.isRunning) {
      this._emit('target-power', { watts: this.getCurrentTargetWatts(), force: true });
    }
    this._emit('state-change', this.getState());
  }

  adjustBias(delta) {
    this.ergBiasPct = Math.max(50, Math.min(150, this.ergBiasPct + delta));
    if (this.isRunning) {
      this._emit('target-power', { watts: this.getCurrentTargetWatts(), force: true });
    }
    this._emit('state-change', this.getState());
  }

  adjustFreeWatts(delta) {
    this.freeTargetWatts = Math.max(40, Math.min(1200, this.freeTargetWatts + delta));
    if (this.isRunning) {
      this._emit('target-power', { watts: this.freeTargetWatts, force: true });
    }
    this._emit('state-change', this.getState());
  }

  toggleErgMode() {
    this.ergMode = !this.ergMode;
    if (!this.ergMode) {
      this.freeTargetWatts = computeTargetWatts({
        ergMode: true,
        freeTargetWatts: this.freeTargetWatts,
        steps: this.steps,
        currentStepIdx: this.currentStepIdx,
        stepElapsedSec: this.stepElapsedSec,
        ergBiasPct: this.ergBiasPct
      });
    }
    if (this.isRunning) {
      this._emit('target-power', { watts: this.getCurrentTargetWatts(), force: true });
    }
    this._emit('state-change', this.getState());
  }

  toggleSimulator() {
    this.simEnabled = !this.simEnabled;
    if (!this.simEnabled) {
      this.ingestPowerSample(0);
      this.cadence = 0;
    }
    this._emit('simulator-change', { enabled: this.simEnabled });
    this._emit('state-change', this.getState());
  }

  cyclePowerSmoothing() {
    const order = [1, 3, 5];
    this.smoothWindow = order[(order.indexOf(this.smoothWindow) + 1) % order.length];
    this._emit('state-change', this.getState());
    return this.smoothWindow;
  }

  ingestPowerSample(watts) {
    this.rawPower = watts;
    this.powerHistorySmooth.push(watts);
    if (this.powerHistorySmooth.length > 5) this.powerHistorySmooth.shift();

    const slice = this.powerHistorySmooth.slice(-this.smoothWindow);
    this.displayPower = Math.round(slice.reduce((a, b) => a + b, 0) / slice.length);

    // Virtual cycling speed physics approximation on flat/rolling alpine road
    if (this.displayPower <= 5) {
      this.speedKmh = Math.max(0, this.speedKmh * 0.85);
    } else {
      const targetSpeed = Math.min(68, Math.pow(this.displayPower / 0.16, 1 / 2.65) * 3.1);
      this.speedKmh = this.speedKmh * 0.7 + targetSpeed * 0.3;
    }
  }

  ingestCadence(rpm) {
    this.cadence = rpm;
  }

  ingestHeartRate(bpm) {
    this.hr = bpm;
  }

  tick() {
    const targetW = this.getCurrentTargetWatts();

    // Simulator update
    if (this.simEnabled) {
      if (this.isRunning) {
        const noise = (Math.random() - 0.5) * 10;
        this.simPower += (targetW - this.simPower) * 0.35 + noise;
        this.ingestPowerSample(Math.max(0, Math.round(this.simPower)));

        const step = this.steps[this.currentStepIdx];
        const targetCad =
          step?.cadence && typeof step.cadence === 'number'
            ? step.cadence
            : targetW > this.ftp
              ? 96
              : 90;
        this.cadence = Math.round(targetCad + (Math.random() - 0.5) * 4);

        const intensity = Math.min(1.25, this.displayPower / this.ftp);
        const targetHr = 95 + intensity * (this.maxHr - 105);
        this.simHr += (targetHr - this.simHr) * 0.04;
        this.hr = Math.round(this.simHr);
      } else {
        this.simPower *= 0.6;
        this.ingestPowerSample(Math.round(this.simPower));
        this.cadence = 0;
      }
    }

    if (this.isRunning && this.steps.length > 0) {
      this.elapsedSec++;
      this.stepElapsedSec++;
      this.distanceKm += this.speedKmh / 3600;

      // Telemetry & NP calculation
      this.powerSum += this.rawPower;
      this.rolling30s.push(this.rawPower);
      if (this.rolling30s.length > 30) this.rolling30s.shift();
      if (this.rolling30s.length === 30) {
        const avg30 = this.rolling30s.reduce((a, b) => a + b, 0) / 30;
        this.npSum4 += Math.pow(avg30, 4);
        this.npCount++;
      }

      this.records.push({
        time: new Date().toISOString(),
        sec: this.elapsedSec,
        power: this.rawPower,
        target: targetW,
        cadence: this.cadence,
        hr: this.hr,
        speed: this.speedKmh,
        dist: this.distanceKm
      });

      // Step transition & 3-2-1 countdown
      const step = this.steps[this.currentStepIdx];
      const rem = step.duration - this.stepElapsedSec;

      this._emit('countdown', { remaining: rem <= 3 && rem > 0 ? rem : 0 });

      if (rem <= 0) {
        if (this.currentStepIdx < this.steps.length - 1) {
          this.currentStepIdx++;
          this.stepElapsedSec = 0;
          this._emit('interval-change', { manual: false });
        } else {
          this.isRunning = false;
          this._emit('workout-finish', {});
        }
      }

      // Send ERG update (every second on ramps if changed >= 2W, or immediately on step change)
      const newTarget = this.getCurrentTargetWatts();
      this._emit('target-power', { watts: newTarget, force: false });
    }

    this._emit('state-change', this.getState());
  }
}
