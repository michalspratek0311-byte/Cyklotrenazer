import test from 'node:test';
import assert from 'node:assert/strict';

import { BleFtmsController } from '../js/ble-ftms.js';
import { WorkoutEngine } from '../js/engine.js';
import { MetricsTracker, stepWPrimeBalance } from '../js/metrics.js';
import { parseZwoXml } from '../js/intervals.js';
import { getDemoGpxRoute, parseGpxXml } from '../js/gpx.js';

test('P1-9: WorkoutEngine.setAthleteConfig and MetricsTracker clamp zero/invalid inputs without NaN or Infinity', () => {
  const engine = new WorkoutEngine({ nowFn: () => 1000 });
  engine.setAthleteConfig({ ftp: 0, cp: 0, maxHr: 0, wPrimeKJ: 0, lthr: 0, riderWeightKg: 0 });

  assert.ok(engine.ftp >= 50);
  assert.ok(engine.cp >= 50);
  assert.ok(engine.maxHr >= 100);
  assert.ok(engine.wPrimeKJ >= 2);
  assert.ok(engine.lthr >= 80);
  assert.ok(engine.riderWeightKg >= 35);

  const tracker = new MetricsTracker({ ftp: 0, cp: 0, wPrimeKJ: 0, lthr: 0 });
  assert.ok(tracker.ftp >= 50);
  assert.ok(tracker.cp >= 50);
  assert.ok(tracker.wPrimeMaxJ >= 2000);
  assert.equal(Number.isFinite(stepWPrimeBalance(NaN, 200, 0, 20000, 1)), true);

  const snap = engine.getState(1000);
  assert.equal(Number.isFinite(snap.displayPower / snap.ftp), true);
  assert.equal(Number.isFinite(snap.tss), true);
});

test('P1-3: setGpxRoute mid-ride preserves rideDistanceM/distanceKm and export/restore preserves GPX route + slope sync + rider config', () => {
  let now = 10_000;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.setAthleteConfig({ ftp: 280, cp: 285, wPrimeKJ: 24.5, lthr: 175, maxHr: 192, riderWeightKg: 72 });
  engine.setTrainingConfig({ autoPauseEnabled: false });
  engine.loadWorkout('GPX Persistence', [
    { duration: 600, startWatts: 240, endWatts: 240, isRamp: false, text: 'Tempo' }
  ]);
  engine.ingestCadence(90);
  engine.ingestPowerSample(240, now);
  engine.toggleStartPause(now);

  for (let i = 0; i < 40; i++) {
    now += 250;
    engine.ingestPowerSample(240, now);
    engine.tick(now);
  }
  const distBeforeGpx = engine.distanceKm;
  assert.ok(distBeforeGpx > 0.05);

  // Loading a GPX route mid-ride must NOT zero rideDistanceM / distanceKm
  const demo = getDemoGpxRoute();
  engine.setGpxRoute(demo);
  engine.setGpxSlopeToTrainer(true);
  assert.equal(engine.distanceKm, distBeforeGpx);
  assert.equal(engine.gpxRouteDistanceM, 0);

  for (let i = 0; i < 20; i++) {
    now += 250;
    engine.ingestPowerSample(240, now);
    engine.tick(now);
  }
  assert.ok(engine.distanceKm > distBeforeGpx);
  assert.ok(engine.gpxRouteDistanceM > 5);

  const saved = engine.exportSessionState();
  const restored = new WorkoutEngine({ nowFn: () => now });
  assert.equal(restored.restoreSessionState(saved), true);

  const snap = restored.getState(now);
  assert.equal(snap.ftp, 280);
  assert.equal(snap.wPrimeKJ, 24.5);
  assert.equal(snap.gpxRoute?.name, demo.name);
  assert.equal(snap.gpxSlopeToTrainer, true);
  assert.ok(Math.abs(snap.gpxRouteDistanceM - engine.gpxRouteDistanceM) < 1e-6);
  assert.ok(Math.abs(snap.distanceKm - engine.distanceKm) < 1e-6);
});

test('P1-4: nextInterval and prevInterval do not corrupt activeRideSec/elapsedSec or duplicate sample seconds', () => {
  let now = 0;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.setTrainingConfig({ autoPauseEnabled: false });
  engine.loadWorkout('Interval Jump', [
    { duration: 300, startWatts: 150, endWatts: 150, isRamp: false, text: 'B1' },
    { duration: 300, startWatts: 250, endWatts: 250, isRamp: false, text: 'B2' },
    { duration: 300, startWatts: 180, endWatts: 180, isRamp: false, text: 'B3' }
  ]);
  engine.ingestCadence(90);
  engine.ingestPowerSample(150, now);
  engine.toggleStartPause(now);

  for (let i = 0; i < 40; i++) {
    now += 250;
    engine.ingestPowerSample(150, now);
    engine.tick(now);
  }
  assert.equal(engine.getState(now).elapsedSec, 10);

  // Skip to next block -> activeRideSec / elapsedSec stays 10s (not 300s!)
  engine.nextInterval(now);
  assert.equal(engine.currentStepIdx, 1);
  assert.equal(engine.getState(now).elapsedSec, 10);
  assert.equal(engine.getState(now).workoutTimelineSec, 300);

  for (let i = 0; i < 8; i++) {
    now += 250;
    engine.ingestPowerSample(250, now);
    engine.tick(now);
  }
  assert.equal(engine.getState(now).elapsedSec, 12);

  // Jump back to previous block -> activeRideSec remains 12s and samples remain strictly monotonic
  engine.prevInterval(now);
  assert.equal(engine.currentStepIdx, 0);
  assert.equal(engine.getState(now).elapsedSec, 12);
  for (let i = 0; i < 8; i++) {
    now += 250;
    engine.ingestPowerSample(150, now);
    engine.tick(now);
  }
  assert.equal(engine.records.length, 14);
  for (let i = 1; i < engine.records.length; i++) {
    assert.ok(engine.records[i].sec > engine.records[i - 1].sec);
  }
});

test("P1-4: Pause recovers W'bal at P=0 and large background dtSec advances multi-block while generating unique timestamps", () => {
  let now = 10_000;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.setAthleteConfig({ ftp: 250, cp: 250, wPrimeKJ: 20.0 });
  engine.setTrainingConfig({ autoPauseEnabled: false });
  engine.loadWorkout('Background Catchup', [
    { duration: 4, startWatts: 350, endWatts: 350, isRamp: false, text: 'S1' },
    { duration: 4, startWatts: 350, endWatts: 350, isRamp: false, text: 'S2' },
    { duration: 300, startWatts: 150, endWatts: 150, isRamp: false, text: 'S3' }
  ]);
  engine.ingestCadence(95);
  engine.ingestPowerSample(350, now);
  engine.toggleStartPause(now);

  // Ride 3s at 350W -> depletes ~300 J
  for (let i = 0; i < 12; i++) {
    now += 250;
    engine.tick(now);
  }
  const depletedWPrime = engine.getState(now).wPrimeBalJ;
  assert.ok(depletedWPrime < 20_000);

  // Pause for 30s -> W'bal must recover noticeably
  engine.toggleStartPause(now);
  assert.equal(engine.status, 'PAUSED');
  now += 30_000;
  engine.tick(now);
  const recoveredWPrime = engine.getState(now).wPrimeBalJ;
  assert.ok(recoveredWPrime > depletedWPrime);

  // Resume and simulate 7s background jump -> while(rem<=0) crosses both S1 remaining (1s) and S2 (4s) into S3
  engine.toggleStartPause(now);
  now += 7000;
  engine.tick(now);
  assert.equal(engine.currentStepIdx, 2);
  assert.equal(engine.getState(now).elapsedSec, 10);

  // All 1Hz samples must have strictly increasing unique timestampIso values
  const tsSet = new Set(engine.records.map((r) => r.timestampIso));
  assert.equal(tsSet.size, engine.records.length);
  for (let i = 1; i < engine.records.length; i++) {
    assert.ok(Date.parse(engine.records[i].timestampIso) > Date.parse(engine.records[i - 1].timestampIso));
  }
});

test('P1-5: adjustBias during active Pre-ramp sends pre-ramp target, and adjustSlope turns off gpxSlopeToTrainer', () => {
  let now = 0;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.setTrainingConfig({ preRampSec: 1.5, autoPauseEnabled: false });
  engine.loadWorkout('Race Conditions', [
    { duration: 10, startWatts: 150, endWatts: 150, isRamp: false, text: 'Easy' },
    { duration: 30, startWatts: 300, endWatts: 300, isRamp: false, text: 'Hard' }
  ]);

  const targets = [];
  engine.addEventListener('target-power', (e) => targets.push(e.detail));

  engine.ingestCadence(90);
  engine.ingestPowerSample(150, now);
  engine.toggleStartPause(now);

  // Advance to 9.0s (rem = 1.0s <= 1.5s -> Pre-ramp active)
  for (let i = 0; i < 36; i++) {
    now += 250;
    engine.tick(now);
  }
  assert.equal(engine.getState(now).preRampActive, true);

  // Adjust bias +10% during Pre-ramp -> must send 330 W (next block), NOT 165 W (ending block)
  targets.length = 0;
  engine.adjustBias(10, now);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].watts, 330);
  assert.equal(targets[0].preRamp, true);

  // Manual slope adjustment disables gpxSlopeToTrainer and emits gpx-slope-override
  engine.setGpxRoute(getDemoGpxRoute());
  engine.setGpxSlopeToTrainer(true);
  engine.setControlMode('SLOPE', now);
  let overrideFired = false;
  engine.addEventListener('gpx-slope-override', () => {
    overrideFired = true;
  });
  engine.adjustSlope(0.5, now);
  assert.equal(overrideFired, true);
  assert.equal(engine.gpxSlopeToTrainer, false);
});

test('P1-7: parseZwoXml supports lowercase tags/attrs, Power=0 (0W), and FreeRide; parseGpxXml supports <rtept> and backfills leading missing <ele>', () => {
  const zwo = `<workout_file><name><![CDATA[Test & ZWO]]></name><workout>
    <steadystate duration="60" power="0"/>
    <freeride duration="180"/>
  </workout></workout_file>`;
  const parsedZwo = parseZwoXml(zwo, 250);
  assert.equal(parsedZwo.name, 'Test & ZWO');
  assert.equal(parsedZwo.steps.length, 2);
  assert.equal(parsedZwo.steps[0].startWatts, 0);
  assert.equal(parsedZwo.steps[1].freeride, true);

  const gpx = `<gpx><rte><name>Komoot &#38; Route</name>
    <rtept lon="6.0000" lat="45.0000"/>
    <rtept lon="6.0000" lat="45.0010"/>
    <rtept lon="6.0000" lat="45.0020"><ele>500</ele></rtept>
    <rtept lon="6.0000" lat="45.0030"><ele>510</ele></rtept>
  </rte></gpx>`;
  const parsedGpx = parseGpxXml(gpx);
  assert.equal(parsedGpx.name, 'Komoot & Route');
  assert.equal(parsedGpx.points.length, 4);
  assert.equal(parsedGpx.points[0].ele, 500);
  assert.equal(parsedGpx.points[1].ele, 500);
  assert.equal(parsedGpx.elevationGainM, 10);
});

test('P1-1: BleFtmsController emits hr-status disconnected on HR gattserverdisconnected and unexpected trainer disconnect metadata', async () => {
  const ble = new BleFtmsController();
  const hrStatuses = [];
  const trainerStatuses = [];
  ble.addEventListener('hr-status', (e) => hrStatuses.push(e.detail));
  ble.addEventListener('trainer-status', (e) => trainerStatuses.push(e.detail));

  const mockHrDev = new EventTarget();
  mockHrDev.name = 'Polar H10';
  mockHrDev.gatt = { connected: true };
  ble.hrDevice = mockHrDev;
  mockHrDev.addEventListener('gattserverdisconnected', ble._boundHrDisconnect);
  mockHrDev.dispatchEvent(new Event('gattserverdisconnected'));

  assert.equal(ble.hrDevice, null);
  assert.equal(hrStatuses[0].connected, false);

  const mockTrainerDev = new EventTarget();
  mockTrainerDev.name = 'Kickr Core';
  ble.trainerDevice = mockTrainerDev;
  ble.lastTrainerDevice = mockTrainerDev;
  mockTrainerDev.addEventListener('gattserverdisconnected', ble._boundTrainerDisconnect);
  mockTrainerDev.dispatchEvent(new Event('gattserverdisconnected'));

  assert.equal(trainerStatuses[0].connected, false);
  assert.equal(trainerStatuses[0].unexpected, true);
  assert.equal(trainerStatuses[0].canReconnect, true);
  assert.equal(trainerStatuses[0].lastName, 'Kickr Core');
});
