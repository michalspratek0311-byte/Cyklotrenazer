import { MetricsTracker } from './metrics.js';
import { computeVirtualSpeedMps, interpolateRoutePoint } from './gpx.js';
import { buildTcxXml } from './export.js';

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
  ergMode = true,
  freeTargetWatts = 180,
  steps,
  currentStepIdx,
  stepElapsedSec,
  ergBiasPct,
  intensityBias
}) {
  if (!ergMode) return freeTargetWatts;
  const step = steps?.[currentStepIdx];
  if (!step) return 100;

  const bias = intensityBias ?? ergBiasPct ?? 100;
  let base = step.startWatts;
  if (step.isRamp && step.duration > 0) {
    const progress = Math.max(0, Math.min(1, stepElapsedSec / step.duration));
    base = step.startWatts + (step.endWatts - step.startWatts) * progress;
  }
  return Math.max(30, Math.round(base * (bias / 100)));
}

/**
 * Pure ERG Pre-ramp decision: sends next block's target watts `preRampSec` early
 * when running in ERG mode, unless paused or next block is a continuous ramp at same power.
 */
export function computePreRampTarget({
  steps,
  currentStepIdx,
  stepRemainingSec,
  intensityBias = 100,
  preRampSec = 1.5,
  status = 'RUNNING',
  controlMode = 'ERG'
}) {
  if (
    status !== 'RUNNING' ||
    controlMode !== 'ERG' ||
    preRampSec <= 0 ||
    stepRemainingSec <= 0 ||
    stepRemainingSec > preRampSec
  ) {
    return { active: false, targetWatts: null };
  }

  const currentStep = steps?.[currentStepIdx];
  const nextStep = steps?.[currentStepIdx + 1];
  if (!currentStep || !nextStep) {
    return { active: false, targetWatts: null };
  }

  const currentEndWatts = Math.max(30, Math.round(currentStep.endWatts * (intensityBias / 100)));
  const nextStartWatts = Math.max(30, Math.round(nextStep.startWatts * (intensityBias / 100)));

  if (nextStep.isRamp && Math.abs(nextStartWatts - currentEndWatts) <= 1) {
    return { active: false, targetWatts: null };
  }

  return { active: true, targetWatts: nextStartWatts };
}

/**
 * Pure calculation of safe low ERG resistance during Auto-Pause.
 */
export function computeSafeResumeWatts(targetWatts, ftp = 250) {
  return Math.max(30, Math.min(Math.round(targetWatts), Math.round((ftp || 250) * 0.45), 110));
}

/**
 * Pure calculation of ERG Anti-Spiral recovery resistance (60% FTP, min 80 W).
 */
export function computeErgRecoveryWatts(ftp = 250) {
  return Math.max(80, Math.round((ftp || 250) * 0.60));
}

/**
 * Pure linear interpolation for 4s Soft Resume ramp.
 */
export function computeSoftResumeWatts({ startWatts, targetWatts, elapsedSec, durationSec = 4 }) {
  const progress = durationSec > 0 ? Math.max(0, Math.min(1, elapsedSec / durationSec)) : 1;
  return Math.max(30, Math.round(startWatts + (targetWatts - startWatts) * progress));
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
  const { records = [] } = snapshot || {};
  if (format === 'csv') {
    const header = 'Time,Seconds,Power_W,Target_W,Cadence_RPM,HeartRate_BPM,Speed_kmh,Distance_km\n';
    const rows = records
      .map((r) => {
        const time = r.timestampIso ?? r.time ?? '';
        const watts = r.watts ?? r.power ?? 0;
        const target = r.targetWatts ?? r.target ?? 0;
        const speedKmh = typeof r.speedMps === 'number' ? r.speedMps * 3.6 : (Number(r.speed) || 0);
        const distKm = typeof r.distanceM === 'number' ? r.distanceM / 1000 : (Number(r.dist) || 0);
        return `${time},${r.sec},${watts},${target},${r.cadence},${r.hr},${speedKmh.toFixed(1)},${distKm.toFixed(3)}`;
      })
      .join('\n');
    return {
      content: header + rows,
      mime: 'text/csv;charset=utf-8;',
      ext: 'csv'
    };
  }

  return {
    content: buildTcxXml(snapshot),
    mime: 'application/vnd.garmin.tcx+xml;charset=utf-8;',
    ext: 'tcx'
  };
}

/**
 * Core workout state machine with drift-free 250ms clock, 1 Hz telemetry & physiological metrics,
 * ERG/SLOPE control, Pre-ramp, Live Bias, +5m block extension, Auto-Pause, Soft Resume & voice/hydration cues.
 */
export class WorkoutEngine extends EventTarget {
  constructor({ nowFn = () => Date.now() } = {}) {
    super();
    this._nowFn = nowFn;
    this.ftp = 250;
    this.cp = 250;
    this.wPrimeKJ = 20.0;
    this.lthr = 170;
    this.maxHr = 185;
    this.riderWeightKg = 80;
    this.bikeWeightKg = 9;

    // Workout state
    this.workoutName = 'Vytrvalost Z2 (60 min)';
    this.steps = []; // { duration, startWatts, endWatts, isRamp, text, cadence }
    this.totalDuration = 0;
    this.status = 'IDLE'; // 'IDLE' | 'RUNNING' | 'PAUSED' | 'AUTO_PAUSED' | 'FINISHED'
    this.startedAtIso = null;
    this.activeRideSec = 0;
    this.elapsedSec = 0;
    this.workoutTimelineSec = 0;
    this.currentStepIdx = 0;
    this.stepElapsedSec = 0;

    // Control & tuning
    this.controlMode = 'ERG'; // 'ERG' | 'SLOPE'
    this.slopePercent = 2.0; // -5.0 to +15.0
    this.intensityBias = 100; // 50 to 150
    this.preRampSec = 1.5; // 0 to 3
    this.autoPauseEnabled = true;
    this.antiSpiralEnabled = true;
    this.hydrationReminderMin = 15; // 0 = off
    this.gpxRoute = null;
    this.gpxSlopeToTrainer = false;
    this.gpxSlopeRealismPct = 50; // 25 to 100 %

    // Live sensor values
    this.rawPower = 0;
    this.smoothWindow = 3; // 1, 3, or 10
    this.displayPower = 0;
    this.cadence = 0;
    this.hr = 0;
    this.speedKmh = 0;
    this.rideDistanceM = 0;
    this.virtualDistanceM = 0;
    this.gpxRouteDistanceM = 0;
    this.distanceKm = 0;
    this.elevationGainM = 0;
    this._lastSampleEle = null;

    // Recorded telemetry & physiology
    this.records = [];
    this.metrics = new MetricsTracker({
      ftp: this.ftp,
      cp: this.cp,
      wPrimeKJ: this.wPrimeKJ,
      lthr: this.lthr,
      smoothWindow: this.smoothWindow
    });

    // Simulator
    this.simEnabled = false;
    this.simCoast = false;
    this.simPower = 0;
    this.simHr = 105;

    // Internal timers & state machines
    this._clockId = null;
    this._lastTickMs = null;
    this._lastTelemetrySec = 0;
    this._lastSampleTimestampMs = 0;
    this._pausedSinceMs = null;
    this._lastCountdownNum = 0;
    this._zeroCadenceSinceMs = null;
    this._lowCadenceSinceMs = null;
    this._recoveryCadenceSinceMs = null;
    this.ergRecoveryMode = false;
    this._autoPauseSafeWatts = null;
    this._announcedNextForStepIdx = -1;
    this._lastHydrationBucket = 0;
    this._lastGpxGradeSentMs = 0;
    this._lastGpxGradeSentVal = null;
    this.softResume = null;
  }

  get isRunning() {
    return this.status === 'RUNNING';
  }

  _clearErgRecovery() {
    this.ergRecoveryMode = false;
    this._lowCadenceSinceMs = null;
    this._recoveryCadenceSinceMs = null;
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  startClock() {
    if (this._clockId !== null) return;
    this._lastTickMs = this._nowFn();
    this._clockId = setInterval(() => this.tick(), 250);
  }

  stopClock() {
    if (this._clockId !== null) {
      clearInterval(this._clockId);
      this._clockId = null;
    }
    this._lastTickMs = null;
  }

  _recomputeWorkoutTimelineSec() {
    let acc = 0;
    for (let i = 0; i < this.currentStepIdx && i < this.steps.length; i++) {
      acc += this.steps[i].duration;
    }
    return acc + this.stepElapsedSec;
  }

  _computeScaledGpxGrade() {
    if (!this.gpxRoute) return this.slopePercent;
    const gpxPt = interpolateRoutePoint(this.gpxRoute, this.gpxRouteDistanceM, true);
    if (!gpxPt) return this.slopePercent;
    return (
      Math.round(
        Math.max(-5.0, Math.min(15.0, gpxPt.gradePercent * (this.gpxSlopeRealismPct / 100))) * 10
      ) / 10
    );
  }

  getCurrentTargetWatts() {
    return computeTargetWatts({
      ergMode: true,
      steps: this.steps,
      currentStepIdx: this.currentStepIdx,
      stepElapsedSec: this.stepElapsedSec,
      intensityBias: this.intensityBias
    });
  }

  getState(nowMs = this._nowFn()) {
    const targetWatts = this.getCurrentTargetWatts();
    const zone = getZoneForWatts(this.displayPower > 10 ? this.displayPower : targetWatts, this.ftp);
    const currentStep = this.steps[this.currentStepIdx] || null;
    const nextStep = this.steps[this.currentStepIdx + 1] || null;
    const nextTargetWatts = nextStep ? Math.max(30, Math.round(nextStep.startWatts * (this.intensityBias / 100))) : null;
    const nextZone = nextTargetWatts !== null ? getZoneForWatts(nextTargetWatts, this.ftp) : null;
    const stepRemainingSec = currentStep ? Math.max(0, currentStep.duration - this.stepElapsedSec) : 0;
    const totalRemainingSec = Math.max(0, this.totalDuration - this.workoutTimelineSec);
    const metricsSnap = this.metrics.getSnapshot();

    let softResumeActive = false;
    let softResumeProgress = 0;
    let softResumeWatts = null;
    if (this.softResume?.active) {
      const softElapsed = Math.max(0, (nowMs - this.softResume.startMs) / 1000);
      softResumeActive = true;
      softResumeProgress = Math.min(1, softElapsed / this.softResume.durationSec);
      softResumeWatts = computeSoftResumeWatts({
        startWatts: this.softResume.startWatts,
        targetWatts,
        elapsedSec: softElapsed,
        durationSec: this.softResume.durationSec
      });
    }

    const preRamp = computePreRampTarget({
      steps: this.steps,
      currentStepIdx: this.currentStepIdx,
      stepRemainingSec,
      intensityBias: this.intensityBias,
      preRampSec: this.preRampSec,
      status: this.status,
      controlMode: this.controlMode
    });

    return {
      ftp: this.ftp,
      cp: this.cp,
      wPrimeKJ: this.wPrimeKJ,
      lthr: this.lthr,
      maxHr: this.maxHr,
      riderWeightKg: this.riderWeightKg,
      workoutName: this.workoutName,
      steps: this.steps,
      totalDuration: this.totalDuration,
      status: this.status,
      startedAtIso: this.startedAtIso,
      isRunning: this.isRunning,
      elapsedSec: Math.floor(this.activeRideSec),
      activeRideSec: this.activeRideSec,
      workoutTimelineSec: this.workoutTimelineSec,
      elapsedSecExact: this.workoutTimelineSec,
      currentStepIdx: this.currentStepIdx,
      stepElapsedSec: this.stepElapsedSec,
      controlMode: this.controlMode,
      slopePercent: this.slopePercent,
      intensityBias: this.intensityBias,
      preRampSec: this.preRampSec,
      autoPauseEnabled: this.autoPauseEnabled,
      antiSpiralEnabled: this.antiSpiralEnabled,
      hydrationReminderMin: this.hydrationReminderMin,
      gpxSlopeRealismPct: this.gpxSlopeRealismPct,
      gpxRoute: this.gpxRoute,
      gpxSlopeToTrainer: this.gpxSlopeToTrainer,
      gpxRouteDistanceM: this.gpxRouteDistanceM,
      gpxPoint: this.gpxRoute ? interpolateRoutePoint(this.gpxRoute, this.gpxRouteDistanceM, true) : null,
      rawPower: this.rawPower,
      smoothWindow: this.smoothWindow,
      displayPower: this.displayPower,
      cadence: this.cadence,
      hr: this.hr,
      speedKmh: this.speedKmh,
      rideDistanceM: this.rideDistanceM,
      virtualDistanceM: this.rideDistanceM,
      distanceKm: this.distanceKm,
      elevationGainM: Math.round(this.elevationGainM),
      records: this.records,
      simEnabled: this.simEnabled,
      simCoast: this.simCoast,
      targetWatts,
      zone,
      currentStep,
      nextStep,
      nextTargetWatts,
      nextZone,
      stepRemainingSec,
      totalRemainingSec,
      avgPower: metricsSnap.avgPower,
      np: metricsSnap.np,
      intensityFactor: metricsSnap.intensityFactor,
      tss: metricsSnap.tss,
      wPrimeMaxJ: metricsSnap.wPrimeMaxJ,
      wPrimeBalJ: metricsSnap.wPrimeBalJ,
      wPrimeBalKJ: metricsSnap.wPrimeBalKJ,
      minWPrimeBalKJ: metricsSnap.minWPrimeBalKJ,
      wPrimeBalPct: metricsSnap.wPrimeBalPct,
      ef: metricsSnap.ef,
      decouplingPct: metricsSnap.decouplingPct,
      softResumeActive,
      softResumeProgress,
      softResumeWatts,
      ergRecoveryActive: this.ergRecoveryMode,
      ergRecoveryWatts: this.ergRecoveryMode ? computeErgRecoveryWatts(this.ftp) : null,
      preRampActive: preRamp.active
    };
  }

  setAthleteConfig({ ftp, maxHr, cp, wPrimeKJ, lthr, riderWeightKg } = {}) {
    if (ftp !== undefined && Number.isFinite(Number(ftp))) {
      this.ftp = Math.max(50, Math.min(600, Math.round(Number(ftp))));
    }
    if (maxHr !== undefined && Number.isFinite(Number(maxHr))) {
      this.maxHr = Math.max(100, Math.min(240, Math.round(Number(maxHr))));
    }
    if (cp !== undefined && Number.isFinite(Number(cp))) {
      this.cp = Math.max(50, Math.min(600, Math.round(Number(cp))));
    }
    if (wPrimeKJ !== undefined && Number.isFinite(Number(wPrimeKJ))) {
      this.wPrimeKJ = Math.round(Math.max(2, Math.min(60, Number(wPrimeKJ))) * 10) / 10;
    }
    if (lthr !== undefined && Number.isFinite(Number(lthr))) {
      this.lthr = Math.max(80, Math.min(220, Math.round(Number(lthr))));
    }
    if (riderWeightKg !== undefined && Number.isFinite(Number(riderWeightKg))) {
      this.riderWeightKg = Math.max(35, Math.min(160, Number(riderWeightKg)));
    }

    this.metrics.configure({
      ftp: this.ftp,
      cp: this.cp,
      wPrimeKJ: this.wPrimeKJ,
      lthr: this.lthr
    });
    this._emit('state-change', this.getState());
  }

  setTrainingConfig({
    preRampSec,
    autoPauseEnabled,
    antiSpiralEnabled,
    hydrationReminderMin,
    smoothWindow,
    gpxSlopeRealismPct
  } = {}) {
    if (preRampSec !== undefined && Number.isFinite(Number(preRampSec))) {
      this.preRampSec = Math.round(Math.max(0, Math.min(3, Number(preRampSec))) * 10) / 10;
    }
    if (autoPauseEnabled !== undefined) {
      this.autoPauseEnabled = Boolean(autoPauseEnabled);
      if (!this.autoPauseEnabled) this._zeroCadenceSinceMs = null;
    }
    if (antiSpiralEnabled !== undefined) {
      this.antiSpiralEnabled = Boolean(antiSpiralEnabled);
      if (!this.antiSpiralEnabled) {
        this._clearErgRecovery();
      }
    }
    if (hydrationReminderMin !== undefined && Number.isFinite(Number(hydrationReminderMin))) {
      this.hydrationReminderMin = Math.max(0, Math.min(120, Math.round(Number(hydrationReminderMin))));
      this._lastHydrationBucket =
        this.hydrationReminderMin > 0
          ? Math.floor(this.elapsedSec / (this.hydrationReminderMin * 60))
          : 0;
    }
    if (smoothWindow !== undefined && [1, 3, 10].includes(Number(smoothWindow))) {
      this.smoothWindow = Number(smoothWindow);
      this.metrics.configure({ smoothWindow: this.smoothWindow });
      this.displayPower = this.metrics.getSmoothedPower(this._nowFn());
    }
    if (gpxSlopeRealismPct !== undefined && Number.isFinite(Number(gpxSlopeRealismPct))) {
      this.gpxSlopeRealismPct = Math.max(25, Math.min(100, Math.round(Number(gpxSlopeRealismPct))));
    }
    this._emit('state-change', this.getState());
  }

  setGpxRoute(route) {
    this.gpxRoute = route || null;
    this.gpxRouteDistanceM = 0;
    this._lastSampleEle = null;
    this._lastGpxGradeSentMs = 0;
    this._lastGpxGradeSentVal = null;
    this._emit('gpx-route-change', { route: this.gpxRoute });
    this._emit('state-change', this.getState());
  }

  setGpxSlopeToTrainer(enabled) {
    this.gpxSlopeToTrainer = Boolean(enabled);
    this._lastGpxGradeSentMs = 0;
    this._lastGpxGradeSentVal = null;
    this._emit('state-change', this.getState());
  }

  loadWorkout(name, steps) {
    this.workoutName = name;
    this.steps = steps.map((s) => ({ ...s }));
    this.totalDuration = this.steps.reduce((acc, s) => acc + s.duration, 0);
    this._resetStateOnly();
    this._emit('workout-reset', {});
    this._emit('workout-loaded', { name, steps: this.steps });
    this._emit('state-change', this.getState());
  }

  _resetStateOnly() {
    this.status = 'IDLE';
    this.startedAtIso = null;
    this.activeRideSec = 0;
    this.elapsedSec = 0;
    this.workoutTimelineSec = 0;
    this.currentStepIdx = 0;
    this.stepElapsedSec = 0;
    this.records = [];
    this.metrics.reset();
    this.rideDistanceM = 0;
    this.virtualDistanceM = 0;
    this.gpxRouteDistanceM = 0;
    this.distanceKm = 0;
    this.elevationGainM = 0;
    this._lastSampleEle = null;
    this._lastTelemetrySec = 0;
    this._lastSampleTimestampMs = 0;
    this._pausedSinceMs = null;
    this._lastCountdownNum = 0;
    this._zeroCadenceSinceMs = null;
    this._clearErgRecovery();
    this._autoPauseSafeWatts = null;
    this._announcedNextForStepIdx = -1;
    this._lastHydrationBucket = 0;
    this._lastGpxGradeSentMs = 0;
    this._lastGpxGradeSentVal = null;
    this.softResume = null;
    this._lastTickMs = this._nowFn();
  }

  resetWorkout() {
    this._resetStateOnly();
    this._emit('workout-reset', {});
    this._emit('state-change', this.getState());
  }

  _startSoftResume(startWatts, nowMs) {
    const targetWatts = this.getCurrentTargetWatts();
    if (this.controlMode !== 'ERG' || targetWatts <= startWatts) {
      this.softResume = null;
      return targetWatts;
    }
    this.softResume = {
      active: true,
      startMs: nowMs,
      startWatts,
      durationSec: 4,
      lastSentStep: 0
    };
    return startWatts;
  }

  finishWorkoutEarly(nowMs = this._nowFn()) {
    if (this.status === 'FINISHED') return;
    this.status = 'FINISHED';
    this.softResume = null;
    this._zeroCadenceSinceMs = null;
    this._clearErgRecovery();
    this._lastCountdownNum = 0;
    this._emit('countdown', { remaining: 0 });
    this._emit('workout-finish', { manual: true });
    this._emit('state-change', this.getState(nowMs));
  }

  toggleStartPause(nowMs = this._nowFn()) {
    if (this.status === 'RUNNING') {
      this.status = 'PAUSED';
      this._pausedSinceMs = nowMs;
      this.softResume = null;
      this._zeroCadenceSinceMs = null;
      this._clearErgRecovery();
      this._emit('workout-pause', {});
      this._emit('state-change', this.getState(nowMs));
      return;
    }

    const wasPaused = this.status === 'PAUSED' || this.status === 'AUTO_PAUSED';
    if (this.status === 'FINISHED') {
      this._resetStateOnly();
    }
    if (!this.startedAtIso) {
      this.startedAtIso = new Date(nowMs).toISOString();
    }

    if (wasPaused && this._pausedSinceMs !== null && nowMs - this._pausedSinceMs > 5000) {
      this.metrics.resetRollingWindow();
    }
    this._pausedSinceMs = null;

    this.status = 'RUNNING';
    this._lastTickMs = nowMs;
    this._zeroCadenceSinceMs = null;

    let initialWatts = this.getCurrentTargetWatts();
    if (wasPaused && this.controlMode === 'ERG') {
      const startW = this._autoPauseSafeWatts ?? computeSafeResumeWatts(initialWatts, this.ftp);
      initialWatts = this._startSoftResume(startW, nowMs);
      this._autoPauseSafeWatts = null;
    } else {
      this.softResume = null;
    }

    this._emit('workout-start', {
      targetWatts: initialWatts,
      controlMode: this.controlMode,
      slopePercent: this.slopePercent
    });
    this._emit('state-change', this.getState(nowMs));
  }

  nextInterval(nowMs = this._nowFn()) {
    if (this.currentStepIdx < this.steps.length - 1) {
      this.currentStepIdx++;
      this.stepElapsedSec = 0;
      this.workoutTimelineSec = this._recomputeWorkoutTimelineSec();
      this._lastCountdownNum = 0;
      this._announcedNextForStepIdx = -1;
      this.softResume = null;
      this._clearErgRecovery();
      const targetWatts = this.getCurrentTargetWatts();
      if (this.status === 'RUNNING' && this.controlMode === 'ERG') {
        this._emit('target-power', { watts: targetWatts, force: true });
      }
      this._emit('interval-change', { manual: true });
      this._emit('state-change', this.getState(nowMs));
    }
  }

  prevInterval(nowMs = this._nowFn()) {
    if (this.stepElapsedSec > 5) {
      this.stepElapsedSec = 0;
    } else if (this.currentStepIdx > 0) {
      this.currentStepIdx--;
      this.stepElapsedSec = 0;
    }
    this.workoutTimelineSec = this._recomputeWorkoutTimelineSec();
    this._lastCountdownNum = 0;
    this._announcedNextForStepIdx = -1;
    this.softResume = null;
    this._clearErgRecovery();
    if (this.status === 'RUNNING' && this.controlMode === 'ERG') {
      this._emit('target-power', { watts: this.getCurrentTargetWatts(), force: true });
    }
    this._emit('state-change', this.getState(nowMs));
  }

  adjustBias(delta, nowMs = this._nowFn()) {
    this.intensityBias = Math.max(50, Math.min(150, this.intensityBias + delta));
    if (this.status === 'RUNNING' && this.controlMode === 'ERG' && !this.softResume?.active) {
      const currentStep = this.steps[this.currentStepIdx];
      const rem = currentStep ? Math.max(0, currentStep.duration - this.stepElapsedSec) : 0;
      const preRamp = computePreRampTarget({
        steps: this.steps,
        currentStepIdx: this.currentStepIdx,
        stepRemainingSec: rem,
        intensityBias: this.intensityBias,
        preRampSec: this.preRampSec,
        status: this.status,
        controlMode: this.controlMode
      });
      if (preRamp.active) {
        this._emit('target-power', { watts: preRamp.targetWatts, force: true, preRamp: true });
      } else {
        this._emit('target-power', { watts: this.getCurrentTargetWatts(), force: true });
      }
    }
    this._emit('state-change', this.getState(nowMs));
  }

  extendCurrentBlock(extraSec = 300, nowMs = this._nowFn()) {
    const step = this.steps[this.currentStepIdx];
    if (!step || extraSec <= 0) return;
    this.steps[this.currentStepIdx] = {
      ...step,
      duration: step.duration + extraSec
    };
    this.totalDuration += extraSec;
    this._lastCountdownNum = 0;
    this._announcedNextForStepIdx = -1;
    this._emit('state-change', this.getState(nowMs));
  }

  setControlMode(mode, nowMs = this._nowFn()) {
    if (mode !== 'ERG' && mode !== 'SLOPE') return;
    if (this.controlMode === mode) return;
    this.controlMode = mode;

    if (mode === 'SLOPE') {
      this.softResume = null;
      this._clearErgRecovery();
      if (this.gpxSlopeToTrainer && this.gpxRoute) {
        const scaledGrade = this._computeScaledGpxGrade();
        this.slopePercent = scaledGrade;
        if (this.status === 'RUNNING') {
          this._lastGpxGradeSentMs = nowMs;
          this._lastGpxGradeSentVal = scaledGrade;
          this._emit('simulation-grade', { gradePercent: scaledGrade, force: true, fromGpx: true });
        } else {
          this._emit('simulation-grade', { gradePercent: scaledGrade, force: true });
        }
      } else {
        this._emit('simulation-grade', { gradePercent: this.slopePercent, force: true });
      }
    } else {
      const targetWatts = this.getCurrentTargetWatts();
      if (this.status === 'RUNNING') {
        if (targetWatts - this.rawPower > 40) {
          const startW = Math.max(
            30,
            Math.min(
              targetWatts,
              this.rawPower > 30 ? this.rawPower : computeSafeResumeWatts(targetWatts, this.ftp)
            )
          );
          const initialW = this._startSoftResume(startW, nowMs);
          this._emit('target-power', { watts: initialW, force: true, softResume: Boolean(this.softResume) });
        } else {
          this.softResume = null;
          this._emit('target-power', { watts: targetWatts, force: true });
        }
      }
    }
    this._emit('state-change', this.getState(nowMs));
  }

  toggleControlMode(nowMs = this._nowFn()) {
    this.setControlMode(this.controlMode === 'ERG' ? 'SLOPE' : 'ERG', nowMs);
  }

  adjustSlope(delta, nowMs = this._nowFn()) {
    if (this.controlMode === 'SLOPE' && this.gpxSlopeToTrainer) {
      this.gpxSlopeToTrainer = false;
      this._lastGpxGradeSentMs = 0;
      this._lastGpxGradeSentVal = null;
      this._emit('gpx-slope-override', {});
    }
    const next = Math.max(-5.0, Math.min(15.0, this.slopePercent + delta));
    this.slopePercent = Math.round(next * 10) / 10;
    if (this.controlMode === 'SLOPE') {
      this._emit('simulation-grade', { gradePercent: this.slopePercent, force: true });
    }
    this._emit('state-change', this.getState(nowMs));
  }

  toggleSimulator() {
    this.simEnabled = !this.simEnabled;
    if (!this.simEnabled) {
      this.simCoast = false;
      this.ingestPowerSample(0);
      this.cadence = 0;
    }
    this._emit('simulator-change', { enabled: this.simEnabled });
    this._emit('state-change', this.getState());
  }

  setSimCoast(enabled) {
    this.simCoast = Boolean(enabled);
    this._emit('state-change', this.getState());
  }

  toggleSimCoast() {
    this.setSimCoast(!this.simCoast);
    return this.simCoast;
  }

  cyclePowerSmoothing() {
    const order = [1, 3, 10];
    this.smoothWindow = order[(order.indexOf(this.smoothWindow) + 1) % order.length];
    this.metrics.configure({ smoothWindow: this.smoothWindow });
    this.displayPower = this.metrics.getSmoothedPower(this._nowFn());
    this._emit('smoothing-change', { smoothWindow: this.smoothWindow });
    this._emit('state-change', this.getState());
    return this.smoothWindow;
  }

  _getActiveGradePercent() {
    if (this.gpxRoute) {
      const pt = interpolateRoutePoint(this.gpxRoute, this.gpxRouteDistanceM, true);
      return pt ? pt.gradePercent : 0;
    }
    if (this.controlMode === 'SLOPE') {
      return this.slopePercent;
    }
    return 0;
  }

  ingestPowerSample(watts, nowMs = this._nowFn()) {
    this.rawPower = watts;
    this.displayPower = this.metrics.pushRawPower(watts, nowMs);

    const activeGrade = this._getActiveGradePercent();
    const targetSpeedKmh =
      computeVirtualSpeedMps(
        this.displayPower,
        activeGrade,
        this.riderWeightKg,
        this.bikeWeightKg
      ) * 3.6;

    if (this.displayPower <= 5 && activeGrade >= -1) {
      this.speedKmh = Math.max(0, this.speedKmh * 0.85);
    } else {
      this.speedKmh = this.speedKmh * 0.7 + targetSpeedKmh * 0.3;
    }
  }

  ingestCadence(rpm) {
    this.cadence = rpm;
  }

  ingestHeartRate(bpm) {
    this.hr = bpm;
  }

  exportSessionState() {
    const gpxClone = this.gpxRoute
      ? {
          ...this.gpxRoute,
          points: Array.isArray(this.gpxRoute.points)
            ? this.gpxRoute.points.map((p) => ({ ...p }))
            : []
        }
      : null;

    return {
      workoutName: this.workoutName,
      startedAtIso: this.startedAtIso,
      steps: this.steps.map((s) => ({ ...s })),
      totalDuration: this.totalDuration,
      elapsedSec: Math.floor(this.activeRideSec),
      activeRideSec: this.activeRideSec,
      workoutTimelineSec: this.workoutTimelineSec,
      blockIndex: this.currentStepIdx,
      blockElapsedSec: this.stepElapsedSec,
      intensityBias: this.intensityBias,
      controlMode: this.controlMode,
      slopePercent: this.slopePercent,
      ftp: this.ftp,
      cp: this.cp,
      wPrimeKJ: this.wPrimeKJ,
      lthr: this.lthr,
      maxHr: this.maxHr,
      riderWeightKg: this.riderWeightKg,
      rideDistanceM: this.rideDistanceM,
      virtualDistanceM: this.rideDistanceM,
      gpxRouteDistanceM: this.gpxRouteDistanceM,
      gpxRoute: gpxClone,
      gpxSlopeToTrainer: this.gpxSlopeToTrainer,
      distanceKm: this.distanceKm,
      elevationGainM: this.elevationGainM,
      metricsState: this.metrics.exportState(),
      samples: this.records.slice(),
      updatedAt: this._nowFn()
    };
  }

  restoreSessionState(saved) {
    if (!saved || !Array.isArray(saved.steps) || saved.steps.length === 0) return false;
    this.workoutName = saved.workoutName || 'Obnovený trénink';
    this.startedAtIso = saved.startedAtIso || null;
    this.steps = saved.steps.map((s) => ({ ...s }));
    this.totalDuration = this.steps.reduce((acc, s) => acc + s.duration, 0);
    this.currentStepIdx = Math.max(0, Math.min(this.steps.length - 1, Number(saved.blockIndex) || 0));
    this.stepElapsedSec = Math.max(0, Number(saved.blockElapsedSec) || 0);

    const restoredRideSec = Math.max(0, Number(saved.activeRideSec ?? saved.elapsedSec) || 0);
    this.activeRideSec = restoredRideSec;
    this.elapsedSec = restoredRideSec;
    this.workoutTimelineSec =
      typeof saved.workoutTimelineSec === 'number' && Number.isFinite(saved.workoutTimelineSec)
        ? Math.max(0, saved.workoutTimelineSec)
        : this._recomputeWorkoutTimelineSec();

    this.intensityBias = Math.max(50, Math.min(150, Number(saved.intensityBias) || 100));
    this.controlMode = saved.controlMode === 'SLOPE' ? 'SLOPE' : 'ERG';
    this.slopePercent = Math.max(-5.0, Math.min(15.0, Number(saved.slopePercent) ?? 2.0));

    // Restore athlete physiology config BEFORE restoring MetricsTracker so W'bal is not clamped to stale defaults
    this.setAthleteConfig({
      ftp: saved.ftp ?? this.ftp,
      cp: saved.cp ?? this.cp,
      wPrimeKJ: saved.wPrimeKJ ?? this.wPrimeKJ,
      lthr: saved.lthr ?? this.lthr,
      maxHr: saved.maxHr ?? this.maxHr,
      riderWeightKg: saved.riderWeightKg ?? this.riderWeightKg
    });

    const restoredDistM =
      typeof saved.rideDistanceM === 'number'
        ? saved.rideDistanceM
        : typeof saved.virtualDistanceM === 'number'
          ? saved.virtualDistanceM
          : (Number(saved.distanceKm) || 0) * 1000;
    this.rideDistanceM = Math.max(0, restoredDistM);
    this.virtualDistanceM = this.rideDistanceM;
    this.distanceKm = this.rideDistanceM / 1000;

    this.gpxRoute =
      saved.gpxRoute && Array.isArray(saved.gpxRoute.points) && saved.gpxRoute.points.length >= 2
        ? {
            ...saved.gpxRoute,
            points: saved.gpxRoute.points.map((p) => ({ ...p }))
          }
        : null;
    this.gpxRouteDistanceM =
      typeof saved.gpxRouteDistanceM === 'number' && Number.isFinite(saved.gpxRouteDistanceM)
        ? Math.max(0, saved.gpxRouteDistanceM)
        : this.gpxRoute
          ? this.rideDistanceM
          : 0;
    this.gpxSlopeToTrainer = Boolean(saved.gpxSlopeToTrainer);

    this.elevationGainM = Number(saved.elevationGainM) || 0;
    this.records = Array.isArray(saved.samples) ? saved.samples.slice() : [];
    const lastRec = this.records[this.records.length - 1];
    this._lastSampleEle = typeof lastRec?.ele === 'number' ? lastRec.ele : null;
    const lastRecMs = lastRec?.timestampIso ? Date.parse(lastRec.timestampIso) : NaN;
    this._lastSampleTimestampMs = Number.isFinite(lastRecMs) ? lastRecMs : 0;

    this.metrics.reset();
    if (saved.metricsState) {
      this.metrics.restoreState(saved.metricsState);
    } else if (this.records.length > 0) {
      this.metrics.restoreState({
        rolling30s: saved.rolling30s,
        npSum4: saved.npSum4,
        npCount: saved.npCount,
        powerSum: saved.powerSum,
        activeSec: Math.floor(this.activeRideSec)
      });
    }

    this._lastTelemetrySec = Math.floor(this.activeRideSec);
    this._pausedSinceMs = this._nowFn();
    this._lastCountdownNum = 0;
    this._zeroCadenceSinceMs = null;
    this._clearErgRecovery();
    this._autoPauseSafeWatts = null;
    this._announcedNextForStepIdx = -1;
    this._lastHydrationBucket =
      this.hydrationReminderMin > 0
        ? Math.floor(this.activeRideSec / (this.hydrationReminderMin * 60))
        : 0;
    this._lastGpxGradeSentMs = 0;
    this._lastGpxGradeSentVal = null;
    this.softResume = null;
    this.status = 'PAUSED';
    this._lastTickMs = this._nowFn();

    this._emit('gpx-route-change', { route: this.gpxRoute });
    this._emit('workout-loaded', { name: this.workoutName, steps: this.steps });
    this._emit('state-change', this.getState());
    return true;
  }

  tick(nowMs = this._nowFn()) {
    const rawDtSec =
      this._lastTickMs === null
        ? 0.25
        : Math.max(0, Math.min(3600, (nowMs - this._lastTickMs) / 1000));
    const simDtSec = Math.min(2.0, rawDtSec);
    this._lastTickMs = nowMs;

    const targetW = this.getCurrentTargetWatts();

    // Simulator update
    if (this.simEnabled) {
      if (this.simCoast) {
        this.cadence = 0;
        const decay = Math.pow(0.25, simDtSec);
        this.simPower = this.simPower < 5 ? 0 : this.simPower * decay;
        this.ingestPowerSample(Math.round(this.simPower), nowMs);
        const hrAlpha = 1 - Math.pow(0.96, simDtSec);
        this.simHr += (95 - this.simHr) * hrAlpha;
        this.hr = Math.round(this.simHr);
      } else if (this.status === 'RUNNING' || this.status === 'AUTO_PAUSED') {
        let simTargetW = targetW;
        if (this.controlMode === 'SLOPE') {
          simTargetW = Math.max(
            60,
            Math.min(this.ftp * 1.4, this.ftp * (0.62 + this.slopePercent * 0.045))
          );
        } else if (this.ergRecoveryMode && this.controlMode === 'ERG') {
          simTargetW = computeErgRecoveryWatts(this.ftp);
        } else if (this.softResume?.active) {
          const softElapsed = Math.max(0, (nowMs - this.softResume.startMs) / 1000);
          simTargetW = computeSoftResumeWatts({
            startWatts: this.softResume.startWatts,
            targetWatts: targetW,
            elapsedSec: softElapsed,
            durationSec: this.softResume.durationSec
          });
        }

        const pwrAlpha = 1 - Math.pow(0.65, simDtSec);
        const noise = (Math.random() - 0.5) * 8;
        this.simPower += (simTargetW - this.simPower) * pwrAlpha + noise * Math.min(1, simDtSec * 2);
        this.ingestPowerSample(Math.max(0, Math.round(this.simPower)), nowMs);

        const step = this.steps[this.currentStepIdx];
        const targetCad =
          step?.cadence && typeof step.cadence === 'number'
            ? step.cadence
            : simTargetW > this.ftp
              ? 96
              : 90;
        this.cadence = Math.round(targetCad + (Math.random() - 0.5) * 4);

        const intensity = Math.min(1.25, this.displayPower / (this.ftp || 250));
        const targetHr = 95 + intensity * (this.maxHr - 105);
        const hrAlpha = 1 - Math.pow(0.96, simDtSec);
        this.simHr += (targetHr - this.simHr) * hrAlpha;
        this.hr = Math.round(this.simHr);
      } else {
        this.simPower *= Math.pow(0.6, simDtSec);
        this.ingestPowerSample(Math.round(this.simPower), nowMs);
        this.cadence = 0;
      }
    }

    // Recover W'bal (P = 0) during paused / auto-paused intervals
    if ((this.status === 'PAUSED' || this.status === 'AUTO_PAUSED') && this.activeRideSec > 0 && rawDtSec > 0) {
      this.metrics.recordPauseSeconds(rawDtSec);
    }

    // Auto-Pause & Auto-Resume evaluation
    if (this.status === 'RUNNING' && this.autoPauseEnabled) {
      if (this.cadence === 0 && this.rawPower < 20) {
        if (this._zeroCadenceSinceMs === null) {
          this._zeroCadenceSinceMs = nowMs;
        } else if (nowMs - this._zeroCadenceSinceMs >= 3000) {
          this.status = 'AUTO_PAUSED';
          this._pausedSinceMs = nowMs;
          this.softResume = null;
          this._zeroCadenceSinceMs = null;
          this._clearErgRecovery();
          this.metrics.discardTrailingLowPowerSeconds(3, 20);
          const safeWatts = computeSafeResumeWatts(targetW, this.ftp);
          this._autoPauseSafeWatts = safeWatts;
          if (this.controlMode === 'ERG') {
            this._emit('target-power', { watts: safeWatts, force: true });
          }
          this._emit('auto-pause', { safeWatts });
          this._emit('state-change', this.getState(nowMs));
          return;
        }
      } else {
        this._zeroCadenceSinceMs = null;
      }
    } else if (this.status === 'AUTO_PAUSED') {
      if (this.cadence >= 25 || this.rawPower >= 30) {
        if (this._pausedSinceMs !== null && nowMs - this._pausedSinceMs > 5000) {
          this.metrics.resetRollingWindow();
        }
        this._pausedSinceMs = null;
        this.status = 'RUNNING';
        this._zeroCadenceSinceMs = null;
        const startW = this._autoPauseSafeWatts ?? computeSafeResumeWatts(targetW, this.ftp);
        this._autoPauseSafeWatts = null;
        const initialW = this._startSoftResume(startW, nowMs);
        if (this.controlMode === 'ERG') {
          this._emit('target-power', {
            watts: initialW,
            force: true,
            softResume: Boolean(this.softResume)
          });
        }
        this._emit('auto-resume', { softResumeActive: Boolean(this.softResume) });
      }
    }

    // Active workout progression & 1 Hz telemetry logging
    if (this.status === 'RUNNING' && this.steps.length > 0) {
      this.activeRideSec += rawDtSec;
      this.elapsedSec = this.activeRideSec;
      this.stepElapsedSec += rawDtSec;
      this.workoutTimelineSec = this._recomputeWorkoutTimelineSec();

      const stepDistM = (this.speedKmh / 3.6) * rawDtSec;
      this.rideDistanceM += stepDistM;
      this.virtualDistanceM = this.rideDistanceM;
      this.distanceKm = this.rideDistanceM / 1000;
      if (this.gpxRoute) {
        this.gpxRouteDistanceM += stepDistM;
      }

      // GPX -> Trainer SLOPE grade sync (throttled max 1x/sec and >= 0.2% change)
      if (this.gpxRoute && this.gpxSlopeToTrainer && this.controlMode === 'SLOPE') {
        const scaledGrade = this._computeScaledGpxGrade();
        const timeOk = nowMs - this._lastGpxGradeSentMs >= 1000;
        const deltaOk =
          this._lastGpxGradeSentVal === null ||
          Math.abs(scaledGrade - this._lastGpxGradeSentVal) >= 0.2;
        if (timeOk && deltaOk) {
          this._lastGpxGradeSentMs = nowMs;
          this._lastGpxGradeSentVal = scaledGrade;
          this.slopePercent = scaledGrade;
          this._emit('simulation-grade', { gradePercent: scaledGrade, force: false, fromGpx: true });
        }
      }

      // Record exactly 1 Hz telemetry & physiology samples with monotonically increasing timestamps
      const wholeSec = Math.floor(this.activeRideSec);
      const missingCount = wholeSec - this._lastTelemetrySec;
      let missingIdx = 0;
      while (this._lastTelemetrySec < wholeSec) {
        this._lastTelemetrySec++;
        missingIdx++;
        this.metrics.recordSecond({ power: this.rawPower, hr: this.hr });

        const gpxPt = this.gpxRoute
          ? interpolateRoutePoint(this.gpxRoute, this.gpxRouteDistanceM, true)
          : null;
        if (gpxPt && this._lastSampleEle !== null && gpxPt.ele > this._lastSampleEle) {
          this.elevationGainM += gpxPt.ele - this._lastSampleEle;
        }
        if (gpxPt) {
          this._lastSampleEle = gpxPt.ele;
        }

        let sampleMs = nowMs - (missingCount - missingIdx) * 1000;
        if (sampleMs <= this._lastSampleTimestampMs) {
          sampleMs = this._lastSampleTimestampMs + 1000;
        }
        this._lastSampleTimestampMs = sampleMs;
        const timestampIso = new Date(sampleMs).toISOString();

        const speedMps = this.speedKmh / 3.6;
        const sample = {
          sec: this._lastTelemetrySec,
          timestampIso,
          blockIndex: this.currentStepIdx,
          watts: this.rawPower,
          targetWatts: this.getCurrentTargetWatts(),
          cadence: this.cadence,
          hr: this.hr,
          speedMps,
          distanceM: this.rideDistanceM
        };
        if (gpxPt) {
          sample.lat = gpxPt.lat;
          sample.lon = gpxPt.lon;
          sample.ele = gpxPt.ele;
        }
        this.records.push(sample);
      }

      // Hydration reminder check (based on real active ride seconds)
      if (this.hydrationReminderMin > 0) {
        const hydrationBucket = Math.floor(this.activeRideSec / (this.hydrationReminderMin * 60));
        if (hydrationBucket > this._lastHydrationBucket) {
          this._lastHydrationBucket = hydrationBucket;
          this._emit('hydration-reminder', { minute: hydrationBucket * this.hydrationReminderMin });
        }
      }

      // Step transition (loop handles multi-block skips after background throttling), 10s voice cue & 3-2-1 countdown
      let step = this.steps[this.currentStepIdx];
      let rem = step.duration - this.stepElapsedSec;

      while (rem <= 0) {
        const overshoot = Math.max(0, -rem);
        if (this.currentStepIdx < this.steps.length - 1) {
          this.currentStepIdx++;
          this.stepElapsedSec = overshoot;
          this.workoutTimelineSec = this._recomputeWorkoutTimelineSec();
          this._lastCountdownNum = 0;
          this._emit('interval-change', { manual: false });
          step = this.steps[this.currentStepIdx];
          rem = step.duration - this.stepElapsedSec;
        } else {
          this.stepElapsedSec = step.duration;
          this.workoutTimelineSec = this.totalDuration;
          this.status = 'FINISHED';
          this.softResume = null;
          this._lastCountdownNum = 0;
          this._emit('countdown', { remaining: 0 });
          this._emit('workout-finish', {});
          this._emit('state-change', this.getState(nowMs));
          return;
        }
      }

      // Dynamic upcoming interval voice announcement (5s for <=45s blocks, 10s for longer blocks)
      const nextStep = this.steps[this.currentStepIdx + 1];
      const leadSec = nextStep ? (nextStep.duration <= 45 ? 5 : 10) : 10;
      if (
        nextStep &&
        rem <= leadSec &&
        rem > 0 &&
        this._announcedNextForStepIdx !== this.currentStepIdx
      ) {
        this._announcedNextForStepIdx = this.currentStepIdx;
        const nextWatts = Math.max(30, Math.round(nextStep.startWatts * (this.intensityBias / 100)));
        this._emit('voice-cue', {
          kind: 'next-block',
          name: nextStep.text,
          watts: nextWatts,
          durationSec: nextStep.duration,
          leadSec
        });
      }

      const cdNum = rem > 0 && rem <= 3 ? Math.ceil(rem) : 0;
      if (cdNum !== this._lastCountdownNum) {
        this._lastCountdownNum = cdNum;
        this._emit('countdown', { remaining: cdNum });
      }

      // ERG trainer command dispatch (Anti-Spiral Recovery > Soft Resume > Pre-ramp > Normal ERG)
      if (this.controlMode === 'ERG') {
        const currentTarget = this.getCurrentTargetWatts();

        if (this.antiSpiralEnabled) {
          if (!this.ergRecoveryMode) {
            if (currentTarget > this.ftp * 0.85 && this.cadence > 0 && this.cadence < 50 && !this.softResume?.active) {
              if (this._lowCadenceSinceMs === null) {
                this._lowCadenceSinceMs = nowMs;
              } else if (nowMs - this._lowCadenceSinceMs >= 2000) {
                this.ergRecoveryMode = true;
                this._lowCadenceSinceMs = null;
                this._recoveryCadenceSinceMs = null;
                const recWatts = computeErgRecoveryWatts(this.ftp);
                this._emit('erg-recovery', { active: true, watts: recWatts });
                this._emit('target-power', { watts: recWatts, force: true, ergRecovery: true });
              }
            } else {
              this._lowCadenceSinceMs = null;
            }
          } else {
            if (currentTarget <= this.ftp * 0.85) {
              this._clearErgRecovery();
              this._emit('erg-recovery', { active: false });
              this._emit('target-power', { watts: currentTarget, force: true });
            } else if (this.cadence >= 65) {
              if (this._recoveryCadenceSinceMs === null) {
                this._recoveryCadenceSinceMs = nowMs;
              } else if (nowMs - this._recoveryCadenceSinceMs >= 1000) {
                const recWatts = computeErgRecoveryWatts(this.ftp);
                this._clearErgRecovery();
                const initialW = this._startSoftResume(recWatts, nowMs);
                this._emit('erg-recovery', { active: false, softResumeActive: Boolean(this.softResume) });
                this._emit('target-power', {
                  watts: initialW,
                  force: true,
                  softResume: Boolean(this.softResume)
                });
              }
            } else {
              this._recoveryCadenceSinceMs = null;
            }
          }
        }

        if (this.ergRecoveryMode) {
          this._emit('target-power', { watts: computeErgRecoveryWatts(this.ftp), force: false, ergRecovery: true });
        } else if (this.softResume?.active) {
          const softElapsed = Math.max(0, (nowMs - this.softResume.startMs) / 1000);
          if (softElapsed >= this.softResume.durationSec) {
            this.softResume = null;
            this._emit('target-power', { watts: currentTarget, force: true });
          } else {
            const stepIdx = Math.floor(softElapsed / 0.5);
            if (stepIdx > this.softResume.lastSentStep) {
              this.softResume.lastSentStep = stepIdx;
              const softW = computeSoftResumeWatts({
                startWatts: this.softResume.startWatts,
                targetWatts: currentTarget,
                elapsedSec: softElapsed,
                durationSec: this.softResume.durationSec
              });
              this._emit('target-power', { watts: softW, force: true, softResume: true });
            }
          }
        } else {
          const preRamp = computePreRampTarget({
            steps: this.steps,
            currentStepIdx: this.currentStepIdx,
            stepRemainingSec: rem,
            intensityBias: this.intensityBias,
            preRampSec: this.preRampSec,
            status: this.status,
            controlMode: this.controlMode
          });
          if (preRamp.active) {
            this._emit('target-power', { watts: preRamp.targetWatts, force: false, preRamp: true });
          } else {
            this._emit('target-power', { watts: currentTarget, force: false });
          }
        }
      }
    }

    this._emit('state-change', this.getState(nowMs));
  }
}
