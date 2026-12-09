import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BleFtmsController,
  encodeTargetPowerCommand
} from '../js/ble-ftms.js';
import {
  WorkoutEngine,
  buildExportContent
} from '../js/engine.js';
import {
  isCyclingWorkoutEvent,
  parseIntervalsWorkoutDoc
} from '../js/intervals.js';
import {
  buildTcxXml
} from '../js/export.js';

function createMockControlChar(writeHandler) {
  const target = new EventTarget();
  target.writes = [];
  target.writeValueWithResponse = async (bytes) => {
    const copy = new Uint8Array(bytes);
    target.writes.push(copy);
    if (writeHandler) {
      return writeHandler(copy, target);
    }
  };
  target.emitIndication = (bytes) => {
    target.value = new DataView(new Uint8Array(bytes).buffer);
    target.dispatchEvent(new Event('characteristicvaluechanged'));
  };
  return target;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('P0-2: BleFtmsController timeout does not deadlock queue, coalesces 0x05/0x11, and caches only on success', async () => {
  let firstWrite = true;
  const ctrl = createMockControlChar((bytes, mock) => {
    const op = bytes[0];
    if (firstWrite && op === 0x05) {
      firstWrite = false;
      // Never resolves -> triggers writeTimeoutMs
      return new Promise(() => {});
    }
    queueMicrotask(() => mock.emitIndication([0x80, op, 0x01]));
  });

  const ble = new BleFtmsController({ writeTimeoutMs: 30, responseTimeoutMs: 40, postWriteDelayMs: 5 });
  ble.attachControlCharacteristic(ctrl);

  // 1st write hangs and times out -> must NOT cache 220 W and must NOT deadlock queue
  ble.sendTargetPower(220);
  await wait(80);
  assert.equal(ble.bleBusy, false);
  assert.equal(ble.lastSentErgWatts, null);

  // Re-sending the exact same 220 W after failed write must still enqueue and succeed
  ble.sendTargetPower(220);
  await wait(40);
  assert.equal(ble.lastSentErgWatts, 220);

  // Coalescence: rapid queued 0x05 commands drop older unsent 0x05 commands
  const slowCtrl = createMockControlChar((bytes, mock) => {
    const op = bytes[0];
    return new Promise((resolve) => {
      setTimeout(() => {
        mock.emitIndication([0x80, op, 0x01]);
        resolve();
      }, 25);
    });
  });
  const ble2 = new BleFtmsController({ writeTimeoutMs: 200, responseTimeoutMs: 200, postWriteDelayMs: 5 });
  ble2.attachControlCharacteristic(slowCtrl);

  ble2.sendRequestControl(); // starts immediately (in-flight)
  ble2.sendTargetPower(180);
  ble2.sendTargetPower(200);
  ble2.sendTargetPower(260); // supersedes 180 and 200 while 0x00 is in-flight
  await wait(120);

  const ergWrites = slowCtrl.writes.filter((w) => w[0] === 0x05);
  assert.equal(ergWrites.length, 1);
  assert.equal(ergWrites[0][1] | (ergWrites[0][2] << 8), 260);

  // Grade coalescence
  ble2.setSimulationGrade(1.0); // starts immediately
  ble2.setSimulationGrade(3.0);
  ble2.setSimulationGrade(6.5); // supersedes 3.0
  await wait(120);
  const gradeWrites = slowCtrl.writes.filter((w) => w[0] === 0x11);
  assert.equal(gradeWrites.length, 2);
  const lastGradeRaw = new DataView(gradeWrites[1].buffer).getInt16(3, true);
  assert.equal(lastGradeRaw, 650);

  // encodeTargetPowerCommand(NaN) safely falls back to 100 W (never 0 W)
  assert.deepEqual(Array.from(encodeTargetPowerCommand(NaN)), [0x05, 100, 0]);
});

test('P0-3: BleFtmsController handles 0x05 CONTROL NOT PERMITTED with 0x00 auto-recovery and emits ftms-error on persistent rejection', async () => {
  let mode = 'reject-once';
  const ctrl = createMockControlChar((bytes, mock) => {
    const op = bytes[0];
    queueMicrotask(() => {
      if (op === 0x05 && mode === 'reject-once') {
        mode = 'accept';
        mock.emitIndication([0x80, 0x05, 0x05]); // CONTROL NOT PERMITTED
      } else if (mode === 'always-reject') {
        mock.emitIndication([0x80, op, 0x05]);
      } else {
        mock.emitIndication([0x80, op, 0x01]); // SUCCESS
      }
    });
  });

  const ble = new BleFtmsController({ writeTimeoutMs: 200, responseTimeoutMs: 200, postWriteDelayMs: 5 });
  const errors = [];
  ble.addEventListener('ftms-error', (e) => errors.push(e.detail));
  ble.attachControlCharacteristic(ctrl);

  ble.sendTargetPower(280);
  await wait(80);

  // Sequence: 0x05 (rejected) -> 0x00 Request Control -> 0x05 (retried & accepted)
  assert.deepEqual(
    ctrl.writes.map((w) => w[0]),
    [0x05, 0x00, 0x05]
  );
  assert.equal(ble.hasControl, true);
  assert.equal(ble.lastSentErgWatts, 280);
  assert.equal(errors.length, 0);

  // Persistent rejection must NOT infinite-loop and must emit ftms-error
  mode = 'always-reject';
  ctrl.writes.length = 0;
  ble.sendTargetPower(310, { force: true });
  await wait(80);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].resultCode, 0x05);
  assert.ok(ctrl.writes.length <= 2);
});

test('P0-4: Auto-Pause does NOT trigger on Cycling Power without cadence when rawPower >= 20 W, but triggers at 0 W', () => {
  let now = 0;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.loadWorkout('PowerOnly Test', [
    { duration: 300, startWatts: 220, endWatts: 220, isRamp: false, text: 'Tempo' }
  ]);
  engine.toggleStartPause(now);

  // Simulate Cycling Power only (cadence stays 0, power = 220 W) for 5 seconds
  engine.ingestCadence(0);
  engine.ingestPowerSample(220, now);
  for (let i = 0; i < 20; i++) {
    now += 250;
    engine.ingestPowerSample(220, now);
    engine.tick(now);
  }
  assert.equal(engine.status, 'RUNNING');

  // Stop pedaling (cadence = 0 AND power = 0) for > 3s -> must trigger AUTO_PAUSED
  engine.ingestPowerSample(0, now);
  for (let i = 0; i < 14; i++) {
    now += 250;
    engine.ingestPowerSample(0, now);
    engine.tick(now);
  }
  assert.equal(engine.status, 'AUTO_PAUSED');
});

test('P0-5: parseIntervalsWorkoutDoc maps power_zone, freeride, %hr fallback, and isCyclingWorkoutEvent filters non-cycling sports', () => {
  const doc = {
    ftp: 250,
    steps: [
      { duration: 600, power: { value: 2, units: 'power_zone' }, text: 'Z2 blok' },
      { duration: 300, power: { value: 4, units: 'power_zone' }, text: 'Z4 blok' },
      { duration: 180, freeride: true },
      { duration: 120, power: { value: 80, units: '%hr' }, text: 'Tepový blok' }
    ]
  };

  const steps = parseIntervalsWorkoutDoc(doc, 250);
  assert.equal(steps.length, 4);
  assert.equal(steps[0].startWatts, 163); // 0.65 * 250 (not 500 W!)
  assert.equal(steps[1].startWatts, 243); // 0.97 * 250 (not 30 W!)
  assert.equal(steps[2].freeride, true);
  assert.equal(steps[2].startWatts, 163);
  assert.equal(steps[3].startWatts, 163);
  assert.ok(steps[3].text.includes('%hr'));

  assert.equal(
    isCyclingWorkoutEvent({ category: 'WORKOUT', type: 'Ride', workout_doc: { steps: [{}] } }),
    true
  );
  assert.equal(
    isCyclingWorkoutEvent({ category: 'WORKOUT', type: 'VirtualRide', workout_doc: { steps: [{}] } }),
    true
  );
  assert.equal(
    isCyclingWorkoutEvent({ category: 'WORKOUT', workout_doc: { steps: [{}] } }),
    true
  );
  assert.equal(
    isCyclingWorkoutEvent({ category: 'WORKOUT', type: 'Run', workout_doc: { steps: [{}] } }),
    false
  );
});

test('P0-7: buildTcxXml guards empty samples, places xmlns:ns3 on root, splits Track on >3s pause, clamps HR/Cadence, and buildExportContent delegates', () => {
  assert.throws(() => buildTcxXml({ workoutName: 'Empty', samples: [] }), /0 trackpoint/);

  const session = {
    workoutName: 'Pause Split & Limits',
    ftp: 250,
    startedAtIso: '2026-12-09T10:00:00.000Z',
    steps: [{ duration: 600, startWatts: 200, endWatts: 200, text: 'Blok 1' }],
    samples: [
      { timestampIso: '2026-12-09T10:00:01.000Z', blockIndex: 0, watts: 200, cadence: 260, hr: 300, speedMps: 9, distanceM: 9 },
      { timestampIso: '2026-12-09T10:00:02.000Z', blockIndex: 0, watts: 210, cadence: 90, hr: 150, speedMps: 9, distanceM: 18 },
      // 120s pause inside same lap -> must split into a second <Track>
      { timestampIso: '2026-12-09T10:02:02.000Z', blockIndex: 0, watts: 220, cadence: 92, hr: 145, speedMps: 9, distanceM: 27 }
    ]
  };

  const xml = buildTcxXml(session);
  assert.equal((xml.match(/xmlns:ns3=/g) || []).length, 1);
  assert.equal((xml.match(/<Track>/g) || []).length, 2);
  assert.ok(xml.includes('<HeartRateBpm><Value>255</Value></HeartRateBpm>'));
  assert.ok(xml.includes('<Cadence>254</Cadence>'));
  assert.ok(xml.includes('<MaximumHeartRateBpm><Value>255</Value></MaximumHeartRateBpm>'));

  // buildExportContent('tcx', ...) delegates to buildTcxXml (has <Calories>)
  const delegated = buildExportContent('tcx', session);
  assert.ok(delegated.content.includes('<Calories>'));
});
