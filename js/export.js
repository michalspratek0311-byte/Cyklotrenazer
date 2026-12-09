/**
 * Multi-lap Garmin TCX v2 XML generator and post-ride session summary calculator.
 * Strictly DOM-free for Node.js unit testing.
 */

export function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildTcxFilename(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `garaz-cockpit-${y}-${m}-${d}-${hh}${mm}.tcx`;
}

function resolveSampleFields(s, sessionStartIso, idx) {
  const timestampIso =
    s.timestampIso ||
    s.time ||
    (sessionStartIso ? new Date(Date.parse(sessionStartIso) + idx * 1000).toISOString() : new Date().toISOString());
  const watts = Math.max(0, Math.round(Number(s.watts ?? s.power ?? 0) || 0));
  const targetWatts = Math.max(0, Math.round(Number(s.target ?? s.targetWatts ?? 0) || 0));
  const cadence = Math.max(0, Math.round(Number(s.cadence ?? 0) || 0));
  const hr = Math.max(0, Math.round(Number(s.hr ?? 0) || 0));
  const speedMps =
    typeof s.speedMps === 'number'
      ? Math.max(0, s.speedMps)
      : Math.max(0, (Number(s.speed ?? 0) || 0) / 3.6);
  const distanceM =
    typeof s.distanceM === 'number'
      ? Math.max(0, s.distanceM)
      : Math.max(0, (Number(s.dist ?? 0) || 0) * 1000);
  const blockIndex = Number.isFinite(Number(s.blockIndex)) ? Number(s.blockIndex) : 0;

  return {
    timestampIso,
    blockIndex,
    watts,
    targetWatts,
    cadence,
    hr,
    speedMps,
    distanceM,
    lat: Number.isFinite(Number(s.lat)) ? Number(s.lat) : null,
    lon: Number.isFinite(Number(s.lon)) ? Number(s.lon) : null,
    ele: Number.isFinite(Number(s.ele)) ? Number(s.ele) : null
  };
}

/**
 * Group 1Hz session samples into sequential interval laps based on `blockIndex`.
 * @param {object} session
 */
export function summarizeLaps(session) {
  const rawSamples = session?.samples || session?.records || [];
  if (!Array.isArray(rawSamples) || rawSamples.length === 0) return [];

  const steps = Array.isArray(session.steps) ? session.steps : [];
  const ftp = Number(session.ftp) || 250;
  const normalized = rawSamples.map((s, idx) => resolveSampleFields(s, session.startedAtIso, idx));

  const groups = [];
  let currentGroup = [];
  let currentBlockIdx = normalized[0].blockIndex;

  for (const s of normalized) {
    if (s.blockIndex !== currentBlockIdx && currentGroup.length > 0) {
      groups.push({ blockIndex: currentBlockIdx, samples: currentGroup });
      currentGroup = [];
      currentBlockIdx = s.blockIndex;
    }
    currentGroup.push(s);
  }
  if (currentGroup.length > 0) {
    groups.push({ blockIndex: currentBlockIdx, samples: currentGroup });
  }

  let prevEndDistM = 0;
  return groups.map((g, lapIdx) => {
    const pts = g.samples;
    const count = pts.length;
    let wattsSum = 0;
    let maxWatts = 0;
    let targetSum = 0;
    let hrSum = 0;
    let hrCount = 0;
    let maxHr = 0;
    let cadSum = 0;

    for (const p of pts) {
      wattsSum += p.watts;
      if (p.watts > maxWatts) maxWatts = p.watts;
      targetSum += p.targetWatts;
      if (p.hr > 0) {
        hrSum += p.hr;
        hrCount++;
        if (p.hr > maxHr) maxHr = p.hr;
      }
      cadSum += p.cadence;
    }

    const endDistM = pts[count - 1].distanceM;
    const distanceMeters = Math.max(0, endDistM - prevEndDistM);
    prevEndDistM = Math.max(prevEndDistM, endDistM);

    const avgWatts = Math.round(wattsSum / count);
    const targetWatts = Math.round(targetSum / count);
    const avgHr = hrCount > 0 ? Math.round(hrSum / hrCount) : 0;
    const avgCadence = Math.round(cadSum / count);
    const calories = Math.max(0, Math.round(wattsSum / 1000)); // ~1 kcal per mechanical kJ
    const step = steps[g.blockIndex];
    const intensity =
      (step?.startWatts || avgWatts) < Math.round(ftp * 0.6) ? 'Resting' : 'Active';

    return {
      lapIndex: lapIdx + 1,
      blockIndex: g.blockIndex,
      name: step?.text || `Blok ${g.blockIndex + 1}`,
      startTimeIso: pts[0].timestampIso,
      durationSec: count,
      distanceMeters,
      avgWatts,
      maxWatts,
      targetWatts,
      calories,
      avgHr,
      maxHr,
      avgCadence,
      intensity,
      samples: pts
    };
  });
}

/**
 * Generate valid Garmin Training Center Database v2 XML with multi-lap interval breakdown.
 * @param {object} session
 * @returns {string}
 */
export function buildTcxXml(session) {
  const laps = summarizeLaps(session);
  const startIso = laps[0]?.startTimeIso || session?.startedAtIso || new Date().toISOString();
  const workoutName = session?.workoutName || 'Garáž Cockpit Trénink';

  const lapXml = laps
    .map((lap) => {
      const hrStatsXml =
        lap.avgHr > 0
          ? `
        <AverageHeartRateBpm><Value>${lap.avgHr}</Value></AverageHeartRateBpm>
        <MaximumHeartRateBpm><Value>${lap.maxHr}</Value></MaximumHeartRateBpm>`
          : '';

      const trackpointsXml = lap.samples
        .map((tp) => {
          const posXml =
            tp.lat !== null && tp.lon !== null
              ? `
            <Position>
              <LatitudeDegrees>${tp.lat.toFixed(6)}</LatitudeDegrees>
              <LongitudeDegrees>${tp.lon.toFixed(6)}</LongitudeDegrees>
            </Position>`
              : '';
          const altXml =
            tp.ele !== null
              ? `
            <AltitudeMeters>${tp.ele.toFixed(1)}</AltitudeMeters>`
              : '';
          const hrXml =
            tp.hr > 0
              ? `
            <HeartRateBpm><Value>${tp.hr}</Value></HeartRateBpm>`
              : '';
          const cadXml =
            tp.cadence >= 0
              ? `
            <Cadence>${tp.cadence}</Cadence>`
              : '';

          return `
          <Trackpoint>
            <Time>${escapeXml(tp.timestampIso)}</Time>${posXml}${altXml}
            <DistanceMeters>${tp.distanceM.toFixed(1)}</DistanceMeters>${hrXml}${cadXml}
            <Extensions>
              <ns3:TPX xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2">
                <ns3:Speed>${tp.speedMps.toFixed(2)}</ns3:Speed>
                <ns3:Watts>${tp.watts}</ns3:Watts>
              </ns3:TPX>
            </Extensions>
          </Trackpoint>`;
        })
        .join('');

      return `
      <Lap StartTime="${escapeXml(lap.startTimeIso)}">
        <TotalTimeSeconds>${lap.durationSec}</TotalTimeSeconds>
        <DistanceMeters>${lap.distanceMeters.toFixed(1)}</DistanceMeters>
        <Calories>${lap.calories}</Calories>${hrStatsXml}
        <Intensity>${lap.intensity}</Intensity>
        <Cadence>${lap.avgCadence}</Cadence>
        <TriggerMethod>Manual</TriggerMethod>
        <Track>${trackpointsXml}
        </Track>
        <Extensions>
          <ns3:LX xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2">
            <ns3:AvgWatts>${lap.avgWatts}</ns3:AvgWatts>
            <ns3:MaxWatts>${lap.maxWatts}</ns3:MaxWatts>
          </ns3:LX>
        </Extensions>
      </Lap>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase
  xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2 http://www.garmin.com/xmlschemas/TrainingCenterDatabasev2.xsd">
  <Activities>
    <Activity Sport="Biking">
      <Id>${escapeXml(startIso)}</Id>${lapXml}
      <Notes>${escapeXml(workoutName)} | Garaz Cockpit</Notes>
      <Creator xsi:type="Device_t">
        <Name>Garaz Cockpit</Name>
        <UnitId>0</UnitId>
        <ProductID>0</ProductID>
        <Version>
          <VersionMajor>1</VersionMajor>
          <VersionMinor>0</VersionMinor>
          <BuildMajor>0</BuildMajor>
          <BuildMinor>0</BuildMinor>
        </Version>
      </Creator>
    </Activity>
  </Activities>
</TrainingCenterDatabase>`;
}

/**
 * Compute post-ride summary KPIs and per-lap table rows.
 * @param {object} session
 * @param {object} stateSnap
 */
export function computeSessionSummary(session, stateSnap = {}) {
  const laps = summarizeLaps(session);
  const rawSamples = session?.samples || session?.records || [];

  let hrSum = 0;
  let hrCount = 0;
  let maxHr = 0;
  for (const s of rawSamples) {
    const h = Number(s.hr || 0);
    if (h > 0) {
      hrSum += h;
      hrCount++;
      if (h > maxHr) maxHr = h;
    }
  }

  return {
    workoutName: session?.workoutName || stateSnap.workoutName || 'Trénink',
    durationSec: Number(stateSnap.elapsedSec ?? session?.elapsedSec ?? rawSamples.length) || 0,
    distanceKm: Number(stateSnap.distanceKm ?? session?.distanceKm ?? 0) || 0,
    avgWatts: Number(stateSnap.avgPower ?? 0) || 0,
    np: Number(stateSnap.np ?? 0) || 0,
    intensityFactor: Number(stateSnap.intensityFactor ?? 0) || 0,
    tss: Number(stateSnap.tss ?? 0) || 0,
    avgHr: hrCount > 0 ? Math.round(hrSum / hrCount) : 0,
    maxHr,
    ef: stateSnap.ef ?? null,
    decouplingPct: stateSnap.decouplingPct ?? null,
    minWPrimeBalKJ:
      stateSnap.minWPrimeBalKJ ??
      (typeof stateSnap.wPrimeBalKJ === 'number' ? stateSnap.wPrimeBalKJ : 20.0),
    elevationGainM: Number(stateSnap.elevationGainM ?? session?.elevationGainM ?? 0) || 0,
    laps
  };
}
