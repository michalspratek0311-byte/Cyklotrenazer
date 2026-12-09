import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseIndoorBikeData,
  parseCyclingPowerData,
  parseHeartRateData,
  encodeTargetPowerCommand
} from '../js/ble-ftms.js';
import {
  parseIntervalsWorkoutDoc,
  parseZwoXml
} from '../js/intervals.js';
import {
  computeTargetWatts
} from '../js/engine.js';

test('parseIndoorBikeData decodes speed + cadence + power (flags 0x0044)', () => {
  // Bit 0 = 0 (speed present), Bit 2 = 1 (cadence present), Bit 6 = 1 (power present)
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setUint16(0, 0x0044, true);
  dv.setUint16(2, 3250, true); // 32.50 km/h
  dv.setUint16(4, 180, true);  // 90 RPM (0.5 * 180)
  dv.setInt16(6, 245, true);   // 245 W

  const res = parseIndoorBikeData(dv);
  assert.deepEqual(res, {
    speedKmh: 32.5,
    cadence: 90,
    power: 245,
    heartRate: null
  });
});

test('parseIndoorBikeData skips intermediate fields and decodes cadence + power + HR (flags 0x0377)', () => {
  // Bit 0=1 (no inst speed), Bit 1=1 (avg speed 2B), Bit 2=1 (cadence 2B),
  // Bit 4=1 (total dist 3B), Bit 5=1 (resistance 2B), Bit 6=1 (power 2B),
  // Bit 8=1 (expended energy 5B), Bit 9=1 (HR 1B)
  // Flags = 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020 | 0x0040 | 0x0100 | 0x0200 = 0x0377
  const exactBuf = new ArrayBuffer(19);
  const edv = new DataView(exactBuf);
  edv.setUint16(0, 0x0377, true);
  edv.setUint16(2, 3000, true);  // avg speed (skipped)
  edv.setUint16(4, 193, true);   // cadence: 96.5 -> 97 RPM
  edv.setUint8(6, 0x10);         // total distance 3B (skipped)
  edv.setUint8(7, 0x20);
  edv.setUint8(8, 0x00);
  edv.setInt16(9, 12, true);     // resistance (skipped)
  edv.setInt16(11, 315, true);   // power: 315 W
  // Expended energy (5 bytes at 13..17)
  edv.setUint16(13, 450, true);
  edv.setUint16(15, 600, true);
  edv.setUint8(17, 15);
  // HR at offset 18
  edv.setUint8(18, 162);

  const res = parseIndoorBikeData(edv);
  assert.deepEqual(res, {
    speedKmh: null,
    cadence: 97,
    power: 315,
    heartRate: 162
  });
});

test('parseIndoorBikeData clamps negative power and handles short packets', () => {
  const shortDv = new DataView(new ArrayBuffer(1));
  assert.equal(parseIndoorBikeData(shortDv), null);

  const negBuf = new ArrayBuffer(4);
  const negDv = new DataView(negBuf);
  negDv.setUint16(0, 0x0041, true); // bit 0=1 (no speed), bit 6=1 (power)
  negDv.setInt16(2, -15, true);
  assert.deepEqual(parseIndoorBikeData(new Uint8Array(negBuf)), {
    speedKmh: null,
    cadence: null,
    power: 0,
    heartRate: null
  });
});

test('parseCyclingPowerData & parseHeartRateData decode standard payloads', () => {
  const cpDv = new DataView(new ArrayBuffer(4));
  cpDv.setUint16(0, 0x0000, true);
  cpDv.setInt16(2, 280, true);
  assert.deepEqual(parseCyclingPowerData(cpDv), { power: 280 });

  const hr8Dv = new DataView(new ArrayBuffer(2));
  hr8Dv.setUint8(0, 0x00);
  hr8Dv.setUint8(1, 148);
  assert.deepEqual(parseHeartRateData(hr8Dv), { heartRate: 148 });

  const hr16Dv = new DataView(new ArrayBuffer(3));
  hr16Dv.setUint8(0, 0x01);
  hr16Dv.setUint16(1, 192, true);
  assert.deepEqual(parseHeartRateData(hr16Dv), { heartRate: 192 });
});

test('encodeTargetPowerCommand encodes little-endian SINT16 with clamping and rounding', () => {
  assert.deepEqual(Array.from(encodeTargetPowerCommand(250)), [0x05, 0xFA, 0x00]);
  assert.deepEqual(Array.from(encodeTargetPowerCommand(300)), [0x05, 0x2C, 0x01]);
  assert.deepEqual(Array.from(encodeTargetPowerCommand(10)), [0x05, 0x1E, 0x00]);   // clamped to 30
  assert.deepEqual(Array.from(encodeTargetPowerCommand(2000)), [0x05, 0xDC, 0x05]); // clamped to 1500
  assert.deepEqual(Array.from(encodeTargetPowerCommand(255.6)), [0x05, 0x00, 0x01]); // rounded to 256
});

test('parseIntervalsWorkoutDoc unrolls reps, ramps, %ftp and watts', () => {
  const doc = {
    ftp: 200,
    steps: [
      {
        duration: 300,
        ramp: true,
        power: { start: 50, end: 75, units: '%ftp' },
        text: 'Rozjetí'
      },
      {
        reps: 2,
        steps: [
          {
            duration: 60,
            power: { value: 1.2, units: '%ftp' },
            cadence: { value: 95 },
            text: 'Úsek'
          },
          {
            duration: 30,
            power: { value: 110, units: 'w' },
            text: 'Pauza'
          }
        ]
      },
      {
        duration: 120,
        ramp: false,
        power: { start: 80, end: 90, units: '%ftp' }
      }
    ]
  };

  const steps = parseIntervalsWorkoutDoc(doc, 250);
  assert.equal(steps.length, 6);

  assert.deepEqual(steps[0], {
    duration: 300,
    startWatts: 100,
    endWatts: 150,
    isRamp: true,
    text: 'Rozjetí',
    cadence: null
  });

  // Unrolled rep 1 & rep 2
  assert.deepEqual(steps[1], {
    duration: 60,
    startWatts: 240,
    endWatts: 240,
    isRamp: false,
    text: 'Úsek',
    cadence: 95
  });
  assert.deepEqual(steps[2], {
    duration: 30,
    startWatts: 110,
    endWatts: 110,
    isRamp: false,
    text: 'Pauza',
    cadence: null
  });
  assert.equal(steps[3].startWatts, 240);
  assert.equal(steps[4].startWatts, 110);

  // Non-ramp range averages start & end: (160 + 180) / 2 = 170 W (85% of 200)
  assert.deepEqual(steps[5], {
    duration: 120,
    startWatts: 170,
    endWatts: 170,
    isRamp: false,
    text: '85 % FTP',
    cadence: null
  });
});

test('parseZwoXml parses ramps, steady states with textevent, and unrolls IntervalsT', () => {
  const zwo = `<?xml version="1.0" encoding="UTF-8"?>
  <workout_file>
    <name>VO2 Test &amp; Ramp</name>
    <workout>
      <Warmup Duration="300" PowerLow="0.50" PowerHigh="0.75" Cadence="85"/>
      <SteadyState Duration="180" Power="0.88" Cadence="90">
        <textevent timeoffset="10" message="Drž tempo!"/>
      </SteadyState>
      <IntervalsT Repeat="2" OnDuration="40" OffDuration="20" OnPower="1.20" OffPower="0.50" Cadence="100" CadenceResting="80"/>
      <Cooldown Duration="240" PowerLow="0.60" PowerHigh="0.40"/>
    </workout>
  </workout_file>`;

  const parsed = parseZwoXml(zwo, 250);
  assert.equal(parsed.name, 'VO2 Test & Ramp');
  assert.equal(parsed.steps.length, 7);

  assert.deepEqual(parsed.steps[0], {
    duration: 300,
    startWatts: 125,
    endWatts: 188,
    isRamp: true,
    text: 'Warmup',
    cadence: '85'
  });

  assert.deepEqual(parsed.steps[1], {
    duration: 180,
    startWatts: 220,
    endWatts: 220,
    isRamp: false,
    text: 'Drž tempo!',
    cadence: '90'
  });

  assert.deepEqual(parsed.steps[2], {
    duration: 40,
    startWatts: 300,
    endWatts: 300,
    isRamp: false,
    text: 'Interval 1/2',
    cadence: '100'
  });
  assert.deepEqual(parsed.steps[3], {
    duration: 20,
    startWatts: 125,
    endWatts: 125,
    isRamp: false,
    text: 'Odpočinek 1/2',
    cadence: '80'
  });
  assert.equal(parsed.steps[4].text, 'Interval 2/2');
  assert.equal(parsed.steps[5].text, 'Odpočinek 2/2');

  assert.deepEqual(parsed.steps[6], {
    duration: 240,
    startWatts: 150,
    endWatts: 100,
    isRamp: true,
    text: 'Cooldown',
    cadence: null
  });

  assert.throws(() => parseZwoXml('<workout_file><name>Bad</name></workout_file>', 250), /<workout>/);
});

test('computeTargetWatts interpolates ramps and applies ERG bias', () => {
  const steps = [{ duration: 100, startWatts: 100, endWatts: 200, isRamp: true }];
  assert.equal(
    computeTargetWatts({
      ergMode: true,
      freeTargetWatts: 180,
      steps,
      currentStepIdx: 0,
      stepElapsedSec: 50,
      ergBiasPct: 100
    }),
    150
  );
  assert.equal(
    computeTargetWatts({
      ergMode: true,
      freeTargetWatts: 180,
      steps,
      currentStepIdx: 0,
      stepElapsedSec: 50,
      ergBiasPct: 110
    }),
    165
  );
});
