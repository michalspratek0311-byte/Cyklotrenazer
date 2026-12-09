import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MetricsTracker,
  computeAerobicDecoupling,
  computeEfficiencyFactor,
  computeIntensityFactor,
  computeNormalizedPower,
  computeSmoothedPower,
  computeTSS,
  stepWPrimeBalance
} from '../js/metrics.js';
import { parseAthleteProfile } from '../js/intervals.js';
import { formatNextBlockAnnouncement } from '../js/audio.js';
import { WorkoutEngine } from '../js/engine.js';

test("stepWPrimeBalance depletes linearly above CP and recovers exponentially <= CP with upper clamp", () => {
  const cp = 250;
  const wMax = 20_000;

  // 10s at 350 W (+100 W over CP) -> depletes 1000 J
  let bal = wMax;
  for (let i = 0; i < 10; i++) {
    bal = stepWPrimeBalance(bal, 350, cp, wMax, 1);
  }
  assert.equal(bal, 19_000);

  // Depletes down to 0, never negative
  const floored = stepWPrimeBalance(200, 500, cp, wMax, 2);
  assert.equal(floored, 0);

  // Recovery below CP (150 W, dcp = 100): tau = 546 * exp(-1) + 316 ≈ 516.86s
  const tauExpected = 546 * Math.exp(-0.01 * 100) + 316;
  const recExpected = wMax - (wMax - 10_000) * Math.exp(-1 / tauExpected);
  const recActual = stepWPrimeBalance(10_000, 150, cp, wMax, 1);
  assert.ok(Math.abs(recActual - recExpected) < 1e-6);

  // Clamped at wMax when already full
  assert.equal(stepWPrimeBalance(wMax, 150, cp, wMax, 10), wMax);
});

test('computeSmoothedPower, NP, IF, TSS and MetricsTracker compute exact values', () => {
  const samples = [100, 150, 200, 250, 300, 350, 400, 450, 500, 550];
  assert.equal(computeSmoothedPower(samples, 1), 550);
  assert.equal(computeSmoothedPower(samples, 3), 500);
  assert.equal(computeSmoothedPower(samples, 10), 325);

  // Constant 250 W for 3600s at FTP 250 W -> NP = 250, IF = 1.0, TSS = 100.0
  const steady3600 = new Array(3600).fill(250);
  const npSteady = computeNormalizedPower(steady3600);
  assert.ok(Math.abs(npSteady - 250) < 1e-6);
  assert.ok(Math.abs(computeIntensityFactor(npSteady, 250) - 1.0) < 1e-6);
  assert.ok(Math.abs(computeTSS(3600, npSteady, 250) - 100) < 1e-6);

  // Alternating 30s @ 300W / 30s @ 100W (avg = 200 W, NP > avg due to 4th power weighting)
  const alt = [];
  for (let rep = 0; rep < 4; rep++) {
    for (let i = 0; i < 30; i++) alt.push(300);
    for (let i = 0; i < 30; i++) alt.push(100);
  }
  const npAlt = computeNormalizedPower(alt);
  assert.ok(npAlt > 200 && npAlt < 300);

  // MetricsTracker 1s/3s/10s timestamped smoothing + 1Hz recordSecond
  const tracker = new MetricsTracker({ ftp: 250, cp: 260, wPrimeKJ: 20.0, lthr: 170, smoothWindow: 3 });
  assert.equal(tracker.pushRawPower(200, 1000), 200);
  assert.equal(tracker.pushRawPower(300, 2000), 250);
  assert.equal(tracker.pushRawPower(400, 3000), 300);
  assert.equal(tracker.pushRawPower(500, 4000), 400); // window (1000, 4000] = 300, 400, 500 -> 400

  tracker.configure({ smoothWindow: 10 });
  assert.equal(tracker.getSmoothedPower(4000), 350); // (200+300+400+500)/4 = 350

  for (let i = 0; i < 60; i++) {
    tracker.recordSecond({ power: 300, hr: 160 });
  }
  const snap = tracker.getSnapshot();
  assert.equal(snap.np, 300);
  assert.ok(Math.abs(snap.intensityFactor - 1.2) < 1e-6);
  // 60s @ 300W (IF=1.2) / FTP 250 -> (60*300*1.2)/(250*3600)*100 = 2.4 TSS
  assert.ok(Math.abs(snap.tss - 2.4) < 1e-6);
  // 60s at +40W over CP 260 -> depleted 2400 J -> 17.6 kJ (88%)
  assert.equal(snap.wPrimeBalJ, 17600);
  assert.equal(snap.wPrimeBalKJ, 17.6);
  assert.equal(snap.wPrimeBalPct, 88);
  assert.ok(Math.abs(snap.ef - 300 / 160) < 1e-6);
});

test('computeEfficiencyFactor & computeAerobicDecoupling handle <10m, stable HR, and HR drift', () => {
  assert.equal(computeEfficiencyFactor(200, 35), null);
  assert.ok(Math.abs(computeEfficiencyFactor(225, 150) - 1.5) < 1e-6);

  // Fewer than 600 samples -> null
  const shortSamples = Array.from({ length: 599 }, () => ({ power: 200, hr: 140 }));
  assert.equal(computeAerobicDecoupling(shortSamples), null);

  // Stable 200 W @ 140 bpm for 600s -> ~0% decoupling
  const stable = Array.from({ length: 600 }, () => ({ power: 200, hr: 140 }));
  const decStable = computeAerobicDecoupling(stable);
  assert.ok(decStable !== null && Math.abs(decStable) < 1e-6);

  // Second half HR drifts from 140 to 154 bpm (+10% HR -> EF drops ~9.09%, decoupling > 5%)
  const drifted = [
    ...Array.from({ length: 300 }, () => ({ power: 200, hr: 140 })),
    ...Array.from({ length: 300 }, () => ({ power: 200, hr: 154 }))
  ];
  const decDrifted = computeAerobicDecoupling(drifted);
  assert.ok(decDrifted !== null && decDrifted > 8 && decDrifted < 10);
});

test('parseAthleteProfile extracts Ride sportSettings, root fallbacks, and defaults', () => {
  const withSportSettings = parseAthleteProfile({
    ftp: 240,
    sportSettings: [
      { types: ['Run'], ftp: 300, lthr: 180 },
      { types: ['Ride', 'VirtualRide'], ftp: 285, cp: 292, w_prime: 22450, lthr: 174, max_hr: 192 }
    ]
  });
  assert.deepEqual(withSportSettings, {
    ftp: 285,
    cp: 292,
    wPrimeKJ: 22.5,
    wPrimeJ: 22500,
    lthr: 174,
    maxHr: 192
  });

  const withRootPm = parseAthleteProfile({
    ftp: 260,
    icu_pm_cp: 268,
    icu_pm_w_prime: 18200,
    lthr: 168
  });
  assert.deepEqual(withRootPm, {
    ftp: 260,
    cp: 268,
    wPrimeKJ: 18.2,
    wPrimeJ: 18200,
    lthr: 168,
    maxHr: 185
  });

  const defaultsOnly = parseAthleteProfile({ ftp: 245 });
  assert.deepEqual(defaultsOnly, {
    ftp: 245,
    cp: 245,
    wPrimeKJ: 20.0,
    wPrimeJ: 20000,
    lthr: 170,
    maxHr: 185
  });
});

test('WorkoutEngine integrates smoothing [1,3,10], 10s voice cue, hydration, and session state', () => {
  assert.equal(
    formatNextBlockAnnouncement({ name: 'VO2max', watts: 310, durationSec: 120 }),
    'Za deset sekund: VO2max, 310 wattů, dvě minuty.'
  );

  let now = 0;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.setAthleteConfig({ ftp: 250, cp: 250, wPrimeKJ: 20.0, lthr: 170, maxHr: 185 });
  engine.setTrainingConfig({ autoPauseEnabled: false, hydrationReminderMin: 1 });
  engine.loadWorkout('Phase 2 Integration', [
    { duration: 70, startWatts: 300, endWatts: 300, isRamp: false, text: 'Hard', cadence: 95 },
    { duration: 120, startWatts: 150, endWatts: 150, isRamp: false, text: 'Easy', cadence: 85 }
  ]);

  assert.equal(engine.cyclePowerSmoothing(), 10);
  assert.equal(engine.cyclePowerSmoothing(), 1);
  assert.equal(engine.cyclePowerSmoothing(), 3);

  const cues = [];
  const hydrations = [];
  engine.addEventListener('voice-cue', (e) => cues.push({ t: now, ...e.detail }));
  engine.addEventListener('hydration-reminder', (e) => hydrations.push({ t: now, ...e.detail }));

  engine.ingestCadence(95);
  engine.ingestHeartRate(165);
  engine.ingestPowerSample(300, now);
  engine.toggleStartPause(now);

  // Advance 61 seconds (244 ticks * 250ms) -> passes 60s hydration & 10s-remaining voice cue (at 60s)
  for (let i = 0; i < 244; i++) {
    now += 250;
    engine.ingestPowerSample(300, now);
    engine.tick(now);
  }

  assert.equal(cues.length, 1);
  assert.equal(cues[0].kind, 'next-block');
  assert.equal(cues[0].watts, 150);
  assert.equal(cues[0].durationSec, 120);

  assert.equal(hydrations.length, 1);
  assert.equal(hydrations[0].minute, 1);

  const snap = engine.getState(now);
  assert.ok(snap.wPrimeBalJ < 20_000);
  assert.ok(snap.tss > 0);

  // Export & restore preserves W'bal and metrics state
  const exported = engine.exportSessionState();
  const restoredEngine = new WorkoutEngine({ nowFn: () => now });
  restoredEngine.restoreSessionState(exported);
  const restoredSnap = restoredEngine.getState(now);
  assert.equal(restoredSnap.wPrimeBalJ, snap.wPrimeBalJ);
  assert.equal(restoredSnap.np, snap.np);
});
