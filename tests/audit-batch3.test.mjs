import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AUDIO_MODES,
  cycleAudioMode,
  formatNextBlockAnnouncement,
  getAudioMode,
  setAudioMode,
  setVoiceCoachEnabled
} from '../js/audio.js';
import {
  WorkoutEngine,
  buildExportContent,
  computeErgRecoveryWatts
} from '../js/engine.js';
import { buildTcxXml } from '../js/export.js';
import { getDemoGpxRoute } from '../js/gpx.js';
import { pruneRideHistoryList } from '../js/storage.js';

test('P3-4: ERG Anti-Spiral activates after >2s at 0<cadence<50 on hard block, exits at >=65 RPM for 1s via Soft Resume, and skips Z2', () => {
  assert.equal(computeErgRecoveryWatts(250), 150);
  assert.equal(computeErgRecoveryWatts(100), 80);

  let now = 10_000;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.setAthleteConfig({ ftp: 250, cp: 250 });
  engine.setTrainingConfig({ antiSpiralEnabled: true, autoPauseEnabled: true, preRampSec: 0 });
  engine.loadWorkout('Anti-Spiral Test', [
    { duration: 300, startWatts: 280, endWatts: 280, isRamp: false, text: 'VO2max' },
    { duration: 300, startWatts: 160, endWatts: 160, isRamp: false, text: 'Z2' }
  ]);

  const recoveryEvents = [];
  const targets = [];
  engine.addEventListener('erg-recovery', (e) => recoveryEvents.push({ t: now, ...e.detail }));
  engine.addEventListener('target-power', (e) => targets.push({ t: now, ...e.detail }));

  engine.ingestCadence(88);
  engine.ingestPowerSample(280, now);
  engine.toggleStartPause(now);

  // Drop cadence to 42 RPM while still pedaling (>0)
  engine.ingestCadence(42);
  for (let i = 0; i < 8; i++) {
    now += 250;
    engine.tick(now);
  }
  // At exactly 2.0s elapsed low-cadence (first low tick was 10250 -> 2000ms later is 12250, after 8 ticks now=12000 -> 1750ms)
  assert.equal(engine.getState(now).ergRecoveryActive, false);

  // Two more ticks -> >2.0s triggers ergRecoveryMode
  now += 250;
  engine.tick(now);
  assert.equal(engine.getState(now).ergRecoveryActive, true);
  assert.equal(engine.getState(now).ergRecoveryWatts, 150);
  assert.equal(recoveryEvents.length, 1);
  assert.deepEqual(recoveryEvents[0], { t: 12250, active: true, watts: 150 });
  const lastErgTarget = targets[targets.length - 1];
  assert.equal(lastErgTarget.watts, 150);
  assert.equal(lastErgTarget.ergRecovery, true);

  // Increase cadence to 70 RPM for <1s -> still in recovery
  engine.ingestCadence(70);
  for (let i = 0; i < 4; i++) {
    now += 250;
    engine.tick(now);
  }
  assert.equal(engine.getState(now).ergRecoveryActive, true);

  // One more tick (>=1.0s at >=65 RPM) -> exits recovery into 4s Soft Resume
  now += 250;
  engine.tick(now);
  const sExit = engine.getState(now);
  assert.equal(sExit.ergRecoveryActive, false);
  assert.equal(sExit.softResumeActive, true);
  assert.equal(recoveryEvents.length, 2);
  assert.equal(recoveryEvents[1].active, false);

  // Wait out Soft Resume (4s), switch to Z2 block (160 W <= 0.85 * 250 = 212.5 W)
  for (let i = 0; i < 20; i++) {
    now += 250;
    engine.tick(now);
  }
  assert.equal(engine.getState(now).softResumeActive, false);

  engine.nextInterval(now);
  assert.equal(engine.getState(now).targetWatts, 160);
  engine.ingestCadence(40);
  for (let i = 0; i < 20; i++) {
    now += 250;
    engine.tick(now);
  }
  assert.equal(engine.getState(now).ergRecoveryActive, false);
});

test('P2-2: Canonical 1Hz records avoid duplicate legacy keys and export cleanly to TCX and CSV', () => {
  let now = 1_700_000_000_000;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.setAthleteConfig({ ftp: 250 });
  engine.setTrainingConfig({ autoPauseEnabled: false });
  engine.loadWorkout('Canonical Export', [
    { duration: 120, startWatts: 220, endWatts: 220, isRamp: false, text: 'Tempo' }
  ]);
  engine.setGpxRoute(getDemoGpxRoute());

  engine.ingestCadence(92);
  engine.ingestPowerSample(225, now);
  engine.ingestHeartRate(152);
  engine.toggleStartPause(now);

  for (let i = 0; i < 20; i++) {
    now += 250;
    engine.ingestPowerSample(225, now);
    engine.tick(now);
  }

  assert.equal(engine.records.length, 5);
  for (const r of engine.records) {
    assert.equal(typeof r.sec, 'number');
    assert.equal(typeof r.timestampIso, 'string');
    assert.equal(r.blockIndex, 0);
    assert.equal(r.watts, 225);
    assert.equal(r.targetWatts, 220);
    assert.equal(r.cadence, 92);
    assert.equal(r.hr, 152);
    assert.ok(r.speedMps > 0);
    assert.ok(r.distanceM > 0);
    assert.equal(typeof r.lat, 'number');
    assert.equal(typeof r.lon, 'number');
    assert.equal(typeof r.ele, 'number');

    // Legacy duplicate keys must NOT exist
    assert.equal('power' in r, false);
    assert.equal('target' in r, false);
    assert.equal('time' in r, false);
    assert.equal('speed' in r, false);
    assert.equal('dist' in r, false);
  }

  const tcx = buildTcxXml(engine.exportSessionState());
  assert.ok(tcx.includes('<ns3:Watts>225</ns3:Watts>'));
  assert.ok(tcx.includes('<Value>152</Value>'));
  assert.ok(tcx.includes('<Cadence>92</Cadence>'));
  assert.ok(tcx.includes('<Position>'));

  const csvOut = buildExportContent('csv', engine.getState(now));
  assert.equal(csvOut.ext, 'csv');
  const lines = csvOut.content.trim().split('\n');
  assert.equal(lines.length, 6); // header + 5 rows
  assert.ok(lines[1].includes(',225,220,92,152,'));
});

test('P3-6: 3-step audio modes and short (<=45s at 5s) vs long (>45s at 10s) voice cue announcements', () => {
  assert.deepEqual(AUDIO_MODES, ['all', 'beeps', 'mute']);
  setAudioMode('all');
  assert.equal(getAudioMode(), 'all');
  assert.equal(cycleAudioMode(), 'beeps');
  assert.equal(cycleAudioMode(), 'mute');
  assert.equal(cycleAudioMode(), 'all');

  assert.equal(setVoiceCoachEnabled(false), false);
  assert.equal(getAudioMode(), 'beeps');
  assert.equal(setVoiceCoachEnabled(true), true);
  assert.equal(getAudioMode(), 'all');

  setAudioMode('mute');
  assert.equal(setVoiceCoachEnabled(true), true);
  assert.equal(getAudioMode(), 'all');

  // Short interval (<=45s) vs long interval (>45s) formatting
  assert.equal(
    formatNextBlockAnnouncement({ name: 'VO2max 30/30', watts: 310, durationSec: 30 }),
    'Za pět: 310 wattů.'
  );
  const longMsg = formatNextBlockAnnouncement({ name: 'Threshold', watts: 265, durationSec: 120 });
  assert.ok(longMsg.startsWith('Za deset sekund: Threshold, 265 wattů,'));

  // Engine cue timing: 5s ahead for 30s block, 10s ahead for 120s block
  let now = 50_000;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.setTrainingConfig({ autoPauseEnabled: false });
  engine.loadWorkout('30/30 Voice Cues', [
    { duration: 20, startWatts: 150, endWatts: 150, isRamp: false, text: 'Easy' },
    { duration: 30, startWatts: 310, endWatts: 310, isRamp: false, text: 'Sprint 30s' },
    { duration: 120, startWatts: 180, endWatts: 180, isRamp: false, text: 'Tempo 2m' }
  ]);

  const cues = [];
  engine.addEventListener('voice-cue', (e) => cues.push({ elapsed: engine.elapsedSec, ...e.detail }));

  engine.toggleStartPause(now);

  // Advance 12s into block 0 (remaining = 8s). Because next block is 30s (<=45s), 10s cue must NOT fire yet!
  for (let i = 0; i < 48; i++) {
    now += 250;
    engine.tick(now);
  }
  assert.equal(cues.length, 0);

  // Advance 3s more (elapsed = 15s, remaining = 5s) -> 5s short cue MUST fire now
  for (let i = 0; i < 12; i++) {
    now += 250;
    engine.tick(now);
  }
  assert.equal(cues.length, 1);
  assert.equal(cues[0].durationSec, 30);
  assert.equal(cues[0].leadSec, 5);
  assert.equal(formatNextBlockAnnouncement(cues[0]), 'Za pět: 310 wattů.');

  // Advance through block 1 (to remaining <= 10s before 120s block 2 -> elapsed 40s)
  for (let i = 0; i < 100; i++) {
    now += 250;
    engine.tick(now);
  }
  assert.equal(cues.length, 2);
  assert.equal(cues[1].durationSec, 120);
  assert.equal(cues[1].leadSec, 10);
});

test('P3-5: pruneRideHistoryList keeps max 5 newest rides sorted descending and returns older IDs', () => {
  const rides = [
    { id: 'r1', finishedAt: 1000 },
    { id: 'r2', finishedAtIso: '2026-01-05T10:00:00.000Z' },
    { id: 'r3', finishedAt: 5000 },
    { id: 'r4', finishedAt: 2000 },
    { id: 'r5', finishedAtIso: '2026-01-04T10:00:00.000Z' },
    { id: 'r6', finishedAt: 9000 },
    { id: 'r7', finishedAtIso: '2026-01-06T10:00:00.000Z' }
  ];

  const { kept, removedIds } = pruneRideHistoryList(rides, 5);
  assert.equal(kept.length, 5);
  assert.deepEqual(
    kept.map((r) => r.id),
    ['r7', 'r2', 'r5', 'r6', 'r3']
  );
  assert.deepEqual(new Set(removedIds), new Set(['r4', 'r1']));
  assert.deepEqual(pruneRideHistoryList([], 5), { kept: [], removedIds: [] });
});
