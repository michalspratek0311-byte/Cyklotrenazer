import test from 'node:test';
import assert from 'node:assert/strict';

import { encodeSimulationCommand } from '../js/ble-ftms.js';
import {
  WorkoutEngine,
  computePreRampTarget,
  computeSafeResumeWatts,
  computeSoftResumeWatts,
  computeTargetWatts
} from '../js/engine.js';
import { isRecoverableSession } from '../js/storage.js';

test('encodeSimulationCommand encodes positive, negative SINT16 LE and clamped grades', () => {
  // +2.5% -> 250 = 0x00FA -> [0x11, 0x00, 0x00, 0xFA, 0x00, 40, 51]
  const pos = encodeSimulationCommand(2.5);
  assert.equal(pos.length, 7);
  assert.deepEqual(Array.from(pos), [0x11, 0x00, 0x00, 0xFA, 0x00, 40, 51]);

  // -3.5% -> -350 = 0xFEA2 (two's complement LE: 0xA2, 0xFE)
  const neg = encodeSimulationCommand(-3.5);
  assert.deepEqual(Array.from(neg), [0x11, 0x00, 0x00, 0xA2, 0xFE, 40, 51]);

  // Clamp +35% -> +20% (2000 = 0x07D0) and -28% -> -20% (-2000 = 0xF830)
  const clampHi = encodeSimulationCommand(35);
  assert.deepEqual(Array.from(clampHi.slice(3, 5)), [0xD0, 0x07]);
  const clampLo = encodeSimulationCommand(-28);
  assert.deepEqual(Array.from(clampLo.slice(3, 5)), [0x30, 0xF8]);

  // Custom wind (-1.25 m/s -> -1250 = 0xFB1E), crr (0.005 -> 50), cw (0.6 -> 60)
  const custom = encodeSimulationCommand(4.0, 0.005, 0.6, -1.25);
  assert.deepEqual(Array.from(custom), [0x11, 0x1E, 0xFB, 0x90, 0x01, 50, 60]);
});

test('intensityBias scales target watts and extendCurrentBlock adds 300s', () => {
  const steps = [
    { duration: 600, startWatts: 200, endWatts: 200, isRamp: false, text: 'Block 1', cadence: 90 },
    { duration: 300, startWatts: 300, endWatts: 300, isRamp: false, text: 'Block 2', cadence: 95 }
  ];

  assert.equal(
    computeTargetWatts({ steps, currentStepIdx: 0, stepElapsedSec: 10, intensityBias: 95 }),
    190
  );
  assert.equal(
    computeTargetWatts({ steps, currentStepIdx: 0, stepElapsedSec: 10, intensityBias: 105 }),
    210
  );

  const engine = new WorkoutEngine({ nowFn: () => 1000 });
  engine.loadWorkout('Bias Test', steps);
  engine.adjustBias(-5);
  let s = engine.getState();
  assert.equal(s.intensityBias, 95);
  assert.equal(s.targetWatts, 190);
  assert.equal(s.nextTargetWatts, 285);

  engine.adjustBias(10);
  s = engine.getState();
  assert.equal(s.intensityBias, 105);
  assert.equal(s.targetWatts, 210);
  assert.equal(s.nextTargetWatts, 315);

  engine.extendCurrentBlock(300);
  s = engine.getState();
  assert.equal(s.currentStep.duration, 900);
  assert.equal(s.totalDuration, 1200);
});

test('computePreRampTarget & engine tick trigger pre-ramp accurately and skip when paused or continuous ramp', () => {
  const steps = [
    { duration: 10, startWatts: 150, endWatts: 150, isRamp: false, text: 'Easy', cadence: 85 },
    { duration: 30, startWatts: 300, endWatts: 300, isRamp: false, text: 'Hard', cadence: 95 }
  ];

  // Outside pre-ramp window
  assert.deepEqual(
    computePreRampTarget({ steps, currentStepIdx: 0, stepRemainingSec: 2.0, preRampSec: 1.5 }),
    { active: false, targetWatts: null }
  );
  // Inside pre-ramp window
  assert.deepEqual(
    computePreRampTarget({ steps, currentStepIdx: 0, stepRemainingSec: 1.25, preRampSec: 1.5 }),
    { active: true, targetWatts: 300 }
  );
  // Skipped when paused or in SLOPE
  assert.deepEqual(
    computePreRampTarget({ steps, currentStepIdx: 0, stepRemainingSec: 1.0, status: 'PAUSED' }),
    { active: false, targetWatts: null }
  );
  assert.deepEqual(
    computePreRampTarget({ steps, currentStepIdx: 0, stepRemainingSec: 1.0, controlMode: 'SLOPE' }),
    { active: false, targetWatts: null }
  );

  // Skipped when next block is a ramp starting at the same power
  const rampSteps = [
    { duration: 10, startWatts: 150, endWatts: 150, isRamp: false, text: 'Base' },
    { duration: 30, startWatts: 150, endWatts: 250, isRamp: true, text: 'Ramp Up' }
  ];
  assert.deepEqual(
    computePreRampTarget({ steps: rampSteps, currentStepIdx: 0, stepRemainingSec: 1.0, preRampSec: 1.5 }),
    { active: false, targetWatts: null }
  );

  // Engine tick integration at 250ms resolution
  let now = 10_000;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.loadWorkout('PreRamp Integration', steps);
  engine.setTrainingConfig({ preRampSec: 1.5, autoPauseEnabled: false });

  const sentTargets = [];
  engine.addEventListener('target-power', (e) => sentTargets.push({ t: now, ...e.detail }));

  engine.toggleStartPause(now);
  // Advance to 8.5s (rem = 1.5s -> pre-ramp activates)
  for (let i = 0; i < 34; i++) {
    now += 250;
    engine.tick(now);
  }
  const preRampEvents = sentTargets.filter((e) => e.preRamp);
  assert.equal(preRampEvents.length > 0, true);
  assert.equal(preRampEvents[0].watts, 300);
  assert.equal(preRampEvents[0].t, 18_500);
});

test('Auto-Pause after 3s at 0 RPM and 4s Soft Resume linear ramp', () => {
  assert.equal(computeSafeResumeWatts(250, 250), 110);
  assert.equal(computeSafeResumeWatts(200, 200), 90);
  assert.equal(computeSoftResumeWatts({ startWatts: 100, targetWatts: 300, elapsedSec: 2, durationSec: 4 }), 200);

  let now = 0;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.ftp = 250;
  engine.loadWorkout('AutoPause Test', [
    { duration: 600, startWatts: 270, endWatts: 270, isRamp: false, text: 'Threshold', cadence: 90 }
  ]);

  const events = [];
  engine.addEventListener('auto-pause', (e) => events.push({ type: 'auto-pause', t: now, ...e.detail }));
  engine.addEventListener('auto-resume', (e) => events.push({ type: 'auto-resume', t: now, ...e.detail }));
  engine.addEventListener('target-power', (e) => events.push({ type: 'target', t: now, ...e.detail }));

  engine.ingestCadence(90);
  engine.ingestPowerSample(270);
  engine.toggleStartPause(now);

  // Run 2 seconds normally
  for (let i = 0; i < 8; i++) {
    now += 250;
    engine.tick(now);
  }
  assert.equal(engine.status, 'RUNNING');
  assert.equal(engine.elapsedSec, 2);

  // Stop pedaling (0 RPM) for 3.0s -> triggers AUTO_PAUSED
  engine.ingestCadence(0);
  engine.ingestPowerSample(0);
  for (let i = 0; i < 13; i++) {
    now += 250;
    engine.tick(now);
  }
  assert.equal(engine.status, 'AUTO_PAUSED');
  const apEvent = events.find((e) => e.type === 'auto-pause');
  assert.ok(apEvent);
  assert.equal(apEvent.safeWatts, 110);

  // Elapsed timer must freeze while AUTO_PAUSED
  const frozenElapsed = engine.elapsedSec;
  for (let i = 0; i < 4; i++) {
    now += 250;
    engine.tick(now);
  }
  assert.equal(engine.elapsedSec, frozenElapsed);

  // Resume pedaling -> transitions to RUNNING + 4s Soft Resume ramp (110 W -> 270 W)
  engine.ingestCadence(80);
  now += 250;
  engine.tick(now);
  assert.equal(engine.status, 'RUNNING');
  assert.equal(events.some((e) => e.type === 'auto-resume'), true);
  assert.equal(engine.getState(now).softResumeActive, true);

  const softTargets = [];
  const collector = (e) => {
    if (e.detail.softResume) softTargets.push(e.detail.watts);
  };
  engine.addEventListener('target-power', collector);

  // Step through 4.0 seconds of Soft Resume (16 ticks of 250ms)
  for (let i = 0; i < 16; i++) {
    now += 250;
    engine.tick(now);
  }
  assert.equal(engine.getState(now).softResumeActive, false);
  // 0.5s steps from 110 to 270 (+20W per 0.5s): 130, 150, 170, 190, 210, 230, 250
  assert.deepEqual(softTargets, [130, 150, 170, 190, 210, 230, 250]);
  const lastTarget = events.filter((e) => e.type === 'target').pop();
  assert.equal(lastTarget.watts, 270);
});

test('ERG <-> SLOPE switching and IndexedDB session recoverability checks', () => {
  let now = 5000;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.loadWorkout('Mode Test', [
    { duration: 300, startWatts: 220, endWatts: 220, isRamp: false, text: 'Tempo' }
  ]);

  const grades = [];
  engine.addEventListener('simulation-grade', (e) => grades.push(e.detail.gradePercent));

  engine.toggleStartPause(now);
  engine.toggleControlMode(now);
  assert.equal(engine.controlMode, 'SLOPE');
  assert.deepEqual(grades, [2.0]);

  engine.adjustSlope(0.5, now);
  engine.adjustSlope(0.5, now);
  assert.equal(engine.slopePercent, 3.0);
  assert.deepEqual(grades, [2.0, 2.5, 3.0]);

  // Target watts remain visible as reference while in SLOPE
  assert.equal(engine.getState(now).targetWatts, 220);

  // Switching back to ERG with rawPower=0 triggers Soft Resume
  engine.toggleControlMode(now);
  assert.equal(engine.controlMode, 'ERG');
  assert.equal(engine.getState(now).softResumeActive, true);

  // Crash recovery predicate checks
  const validSession = {
    workoutName: 'Z2',
    steps: [{ duration: 300, startWatts: 150, endWatts: 150, isRamp: false }],
    elapsedSec: 45,
    updatedAt: 100_000
  };
  assert.equal(isRecoverableSession(validSession, 100_000 + 60_000), true);
  assert.equal(isRecoverableSession({ ...validSession, elapsedSec: 8 }, 105_000), false);
  assert.equal(isRecoverableSession(validSession, 100_000 + 13 * 60 * 60 * 1000), false);
  assert.equal(isRecoverableSession(null, 105_000), false);
});
