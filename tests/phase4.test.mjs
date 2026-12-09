import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildTcxFilename,
  buildTcxXml,
  computeSessionSummary,
  escapeXml,
  summarizeLaps
} from '../js/export.js';
import { mapKeyToAction } from '../js/controls.js';

test('escapeXml escapes all XML special characters safely', () => {
  assert.equal(escapeXml(`VO2 & <Ramp> "100%" 'Test'`), 'VO2 &amp; &lt;Ramp&gt; &quot;100%&quot; &apos;Test&apos;');
});

test('buildTcxXml splits laps by blockIndex, calculates lap stats, and toggles Position by GPX', () => {
  const sessionNoGpx = {
    workoutName: 'Sweet Spot <Test> & "ERG"',
    ftp: 250,
    startedAtIso: '2026-12-09T10:00:00.000Z',
    steps: [
      { duration: 300, startWatts: 130, endWatts: 130, text: 'Rozjetí' },
      { duration: 600, startWatts: 225, endWatts: 225, text: 'Sweet Spot 1' }
    ],
    samples: [
      { timestampIso: '2026-12-09T10:00:01.000Z', blockIndex: 0, watts: 120, target: 130, cadence: 85, hr: 118, speedMps: 8.0, distanceM: 8.0 },
      { timestampIso: '2026-12-09T10:00:02.000Z', blockIndex: 0, watts: 140, target: 130, cadence: 87, hr: 122, speedMps: 8.5, distanceM: 16.5 },
      { timestampIso: '2026-12-09T10:00:03.000Z', blockIndex: 1, watts: 220, target: 225, cadence: 90, hr: 148, speedMps: 10.0, distanceM: 26.5 },
      { timestampIso: '2026-12-09T10:00:04.000Z', blockIndex: 1, watts: 240, target: 225, cadence: 92, hr: 156, speedMps: 10.5, distanceM: 37.0 }
    ]
  };

  const laps = summarizeLaps(sessionNoGpx);
  assert.equal(laps.length, 2);
  assert.equal(laps[0].avgWatts, 130);
  assert.equal(laps[0].maxWatts, 140);
  assert.equal(laps[0].avgHr, 120);
  assert.equal(laps[0].maxHr, 122);
  assert.equal(laps[0].intensity, 'Resting');
  assert.equal(laps[1].avgWatts, 230);
  assert.equal(laps[1].maxWatts, 240);
  assert.equal(laps[1].avgHr, 152);
  assert.equal(laps[1].maxHr, 156);
  assert.equal(laps[1].intensity, 'Active');
  assert.ok(Math.abs(laps[1].distanceMeters - 20.5) < 1e-6);

  const xmlNoGpx = buildTcxXml(sessionNoGpx);
  assert.equal((xmlNoGpx.match(/<Lap StartTime=/g) || []).length, 2);
  assert.ok(xmlNoGpx.includes('Sweet Spot &lt;Test&gt; &amp; &quot;ERG&quot; | Garaz Cockpit'));
  assert.ok(xmlNoGpx.includes('<ns3:AvgWatts>230</ns3:AvgWatts>'));
  assert.ok(xmlNoGpx.includes('<ns3:MaxWatts>240</ns3:MaxWatts>'));
  assert.ok(xmlNoGpx.includes('<AverageHeartRateBpm><Value>152</Value></AverageHeartRateBpm>'));
  assert.ok(xmlNoGpx.includes('<MaximumHeartRateBpm><Value>156</Value></MaximumHeartRateBpm>'));
  assert.equal(xmlNoGpx.includes('<Position>'), false);

  // With GPX coordinates -> <Position> and <AltitudeMeters> included
  const sessionWithGpx = {
    ...sessionNoGpx,
    samples: sessionNoGpx.samples.map((s, i) => ({
      ...s,
      lat: 45.061 + i * 0.0001,
      lon: 6.031 + i * 0.0001,
      ele: 740 + i
    }))
  };
  const xmlWithGpx = buildTcxXml(sessionWithGpx);
  assert.equal((xmlWithGpx.match(/<Position>/g) || []).length, 4);
  assert.ok(xmlWithGpx.includes('<LatitudeDegrees>45.061000</LatitudeDegrees>'));
  assert.ok(xmlWithGpx.includes('<AltitudeMeters>743.0</AltitudeMeters>'));

  const summary = computeSessionSummary(sessionWithGpx, {
    elapsedSec: 4,
    distanceKm: 0.037,
    avgPower: 180,
    np: 195,
    intensityFactor: 0.78,
    tss: 0.1,
    ef: 1.43,
    decouplingPct: null,
    minWPrimeBalKJ: 19.8,
    elevationGainM: 3
  });
  assert.equal(summary.laps.length, 2);
  assert.equal(summary.avgHr, 136);
  assert.equal(summary.maxHr, 156);
  assert.match(buildTcxFilename(new Date(2026, 11, 9, 16, 5)), /^garaz-cockpit-2026-12-09-1605\.tcx$/);
});

test('mapKeyToAction maps ERG vs SLOPE, Shift modifier, BT media keys, and ignores unknown keys', () => {
  assert.equal(mapKeyToAction(' ', 'Space', false, 'ERG'), 'TOGGLE_PLAY_PAUSE');
  assert.equal(mapKeyToAction('MediaPlayPause', 'MediaPlayPause', false, 'ERG'), 'TOGGLE_PLAY_PAUSE');

  assert.equal(mapKeyToAction('ArrowUp', 'ArrowUp', false, 'ERG'), 'BIAS_UP_1');
  assert.equal(mapKeyToAction('ArrowUp', 'ArrowUp', true, 'ERG'), 'BIAS_UP_5');
  assert.equal(mapKeyToAction('+', 'Equal', false, 'ERG'), 'BIAS_UP_1');
  assert.equal(mapKeyToAction('ArrowDown', 'ArrowDown', false, 'ERG'), 'BIAS_DOWN_1');
  assert.equal(mapKeyToAction('ArrowDown', 'ArrowDown', true, 'ERG'), 'BIAS_DOWN_5');
  assert.equal(mapKeyToAction('-', 'Minus', false, 'ERG'), 'BIAS_DOWN_1');

  assert.equal(mapKeyToAction('ArrowUp', 'ArrowUp', false, 'SLOPE'), 'SLOPE_UP');
  assert.equal(mapKeyToAction('ArrowDown', 'ArrowDown', false, 'SLOPE'), 'SLOPE_DOWN');

  assert.equal(mapKeyToAction('ArrowRight', 'ArrowRight', false, 'ERG'), 'SKIP_NEXT');
  assert.equal(mapKeyToAction('MediaTrackNext', 'MediaTrackNext', false, 'ERG'), 'SKIP_NEXT');
  assert.equal(mapKeyToAction('PageDown', 'PageDown', false, 'ERG'), 'SKIP_NEXT');

  assert.equal(mapKeyToAction('m', 'KeyM', false, 'ERG'), 'TOGGLE_MODE');
  assert.equal(mapKeyToAction('V', 'KeyV', true, 'ERG'), 'CYCLE_VIEW');
  assert.equal(mapKeyToAction('e', 'KeyE', false, 'ERG'), 'EXTEND_BLOCK');
  assert.equal(mapKeyToAction('h', 'KeyH', false, 'ERG'), 'TOGGLE_SHORTCUTS_HELP');
  assert.equal(mapKeyToAction('?', 'Slash', true, 'ERG'), 'TOGGLE_SHORTCUTS_HELP');

  assert.equal(mapKeyToAction('q', 'KeyQ', false, 'ERG'), null);
});
