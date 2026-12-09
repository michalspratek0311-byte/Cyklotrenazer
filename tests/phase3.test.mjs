import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeVideoPlaybackRate,
  computeVirtualSpeedMps,
  getDemoGpxRoute,
  interpolateRoutePoint,
  parseGpxXml
} from '../js/gpx.js';
import { WorkoutEngine } from '../js/engine.js';

test('computeVirtualSpeedMps models flat, climbing, rider weight, zero-watt, and downhill coasting', () => {
  const flatKmh = computeVirtualSpeedMps(250, 0, 80, 9) * 3.6;
  assert.ok(flatKmh >= 35 && flatKmh <= 40, `Expected 35-40 km/h on flat, got ${flatKmh}`);

  const climbKmh = computeVirtualSpeedMps(250, 8, 80, 9) * 3.6;
  assert.ok(climbKmh > 9 && climbKmh < 15, `Expected ~11-13 km/h on 8% climb, got ${climbKmh}`);
  assert.ok(climbKmh < flatKmh * 0.45);

  // Zero watts on flat -> 0
  assert.equal(computeVirtualSpeedMps(0, 0, 80, 9), 0);

  // Heavier rider is slower up 8% climb at same 250 W
  const lightKmh = computeVirtualSpeedMps(250, 8, 65, 9) * 3.6;
  const heavyKmh = computeVirtualSpeedMps(250, 8, 95, 9) * 3.6;
  assert.ok(lightKmh > heavyKmh);

  // Downhill coasting at 0 W produces positive speed clamped <= 25 m/s
  const downhillMps = computeVirtualSpeedMps(0, -6, 80, 9);
  assert.ok(downhillMps > 5 && downhillMps <= 25);
  assert.equal(computeVirtualSpeedMps(1500, -15, 80, 9), 25);
});

test('parseGpxXml computes Haversine distance, elevation gain, bearing, and smoothed grade', () => {
  // 4 points moving straight north ~111.19 m apart each, climbing 10 m per ~111.19 m (~9.0%)
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
  <gpx version="1.1">
    <trk>
      <name>Test North Climb</name>
      <trkseg>
        <trkpt lat="45.0000" lon="6.0000"><ele>500</ele></trkpt>
        <trkpt lat="45.0010" lon="6.0000"><ele>510</ele></trkpt>
        <trkpt lat="45.0020" lon="6.0000"><ele>520</ele></trkpt>
        <trkpt lat="45.0030" lon="6.0000"><ele>530</ele></trkpt>
      </trkseg>
    </trk>
  </gpx>`;

  const route = parseGpxXml(gpx);
  assert.equal(route.name, 'Test North Climb');
  assert.equal(route.points.length, 4);
  assert.ok(route.totalDistanceM > 330 && route.totalDistanceM < 340);
  assert.equal(route.elevationGainM, 30);
  assert.ok(Math.abs(route.points[0].bearingDeg - 0) < 0.5 || route.points[0].bearingDeg > 359.5);
  assert.ok(route.points[1].gradePercent >= 8.5 && route.points[1].gradePercent <= 9.5);

  assert.throws(() => parseGpxXml('<gpx><trk><trkseg><trkpt lat="45" lon="6"/></trkseg></trk></gpx>'), /GPX/);

  const demo = getDemoGpxRoute();
  assert.ok(demo.points.length >= 40);
  assert.ok(demo.totalDistanceM >= 7000 && demo.totalDistanceM <= 12000);
  assert.ok(demo.elevationGainM >= 500);
});

test('interpolateRoutePoint interpolates midpoints and loops seamlessly', () => {
  const gpx = `<gpx><trk><name>Line</name><trkseg>
    <trkpt lat="45.0000" lon="6.0000"><ele>100</ele></trkpt>
    <trkpt lat="45.0020" lon="6.0000"><ele>120</ele></trkpt>
  </trkseg></trk></gpx>`;
  const route = parseGpxXml(gpx);

  const mid = interpolateRoutePoint(route, route.totalDistanceM * 0.5, true);
  assert.ok(Math.abs(mid.lat - 45.001) < 1e-5);
  assert.ok(Math.abs(mid.ele - 110) < 1e-5);
  assert.ok(Math.abs(mid.progressPct - 50) < 1e-5);

  // Looping past totalDistanceM wraps around to 25%
  const looped = interpolateRoutePoint(route, route.totalDistanceM * 1.25, true);
  assert.ok(Math.abs(looped.lat - 45.0005) < 1e-5);
  assert.ok(Math.abs(looped.ele - 105) < 1e-5);
});

test('computeVideoPlaybackRate scales smoothly and clamps to [0.25, 2.5]', () => {
  assert.equal(computeVideoPlaybackRate(25, 25, true), 0);
  assert.equal(computeVideoPlaybackRate(0.8, 25, false), 0);
  assert.equal(computeVideoPlaybackRate(25, 25, false), 1.0);
  assert.equal(computeVideoPlaybackRate(12.5, 25, false), 0.5);
  assert.equal(computeVideoPlaybackRate(3, 25, false), 0.25);
  assert.equal(computeVideoPlaybackRate(80, 25, false), 2.5);
});

test('WorkoutEngine integrates virtualDistanceM and throttled GPX slope -> trainer', () => {
  const gpx = `<gpx><trk><name>Steady 10%</name><trkseg>
    <trkpt lat="45.0000" lon="6.0000"><ele>500</ele></trkpt>
    <trkpt lat="45.0050" lon="6.0000"><ele>555.6</ele></trkpt>
  </trkseg></trk></gpx>`;
  const route = parseGpxXml(gpx);

  let now = 10_000;
  const engine = new WorkoutEngine({ nowFn: () => now });
  engine.setTrainingConfig({ autoPauseEnabled: false, gpxSlopeRealismPct: 50 });
  engine.loadWorkout('GPX Slope Test', [
    { duration: 600, startWatts: 250, endWatts: 250, isRamp: false, text: 'Climb' }
  ]);
  engine.setGpxRoute(route);
  engine.setGpxSlopeToTrainer(true);
  engine.setControlMode('SLOPE', now);

  const grades = [];
  engine.addEventListener('simulation-grade', (e) => {
    if (e.detail.fromGpx) grades.push({ t: now, grade: e.detail.gradePercent });
  });

  engine.ingestCadence(85);
  engine.ingestPowerSample(250, now);
  engine.toggleStartPause(now);

  // Advance 2.5 seconds (10 ticks of 250ms)
  for (let i = 0; i < 10; i++) {
    now += 250;
    engine.ingestPowerSample(250, now);
    engine.tick(now);
  }

  const snap = engine.getState(now);
  assert.ok(snap.virtualDistanceM > 5);
  assert.ok(grades.length >= 1 && grades.length <= 3); // throttled <= 1x/sec
  assert.ok(grades[0].grade >= 4.5 && grades[0].grade <= 5.5); // ~10% * 50% realism = ~5.0%
});
