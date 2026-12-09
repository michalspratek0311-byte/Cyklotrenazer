/**
 * Cycling physics virtual speed model, pure GPX XML parser, route interpolation,
 * video playback rate helper, and built-in demo climb. Strictly DOM-free.
 */

const G = 9.80665;
const AIR_DENSITY = 1.225; // kg/m^3 at sea level
const EARTH_RADIUS_M = 6371000;

/**
 * Solve cycling power balance P = v * (F_grav + F_roll + 0.5 * rho * CdA * v^2)
 * via bisection on [lo, 25] m/s.
 * @param {number} watts
 * @param {number} gradePercent
 * @param {number} riderWeightKg
 * @param {number} bikeWeightKg
 * @param {number} crr
 * @param {number} cda
 * @returns {number} Virtual speed in m/s clamped to [0, 25]
 */
export function computeVirtualSpeedMps(
  watts,
  gradePercent = 0,
  riderWeightKg = 80,
  bikeWeightKg = 9,
  crr = 0.004,
  cda = 0.32
) {
  const pTarget = Math.max(0, Number(watts) || 0);
  const gradePct = Number(gradePercent) || 0;

  if (pTarget <= 0 && gradePct >= 0) {
    return 0;
  }

  const totalMass = Math.max(30, Number(riderWeightKg) || 80) + Math.max(1, Number(bikeWeightKg) || 9);
  const grade = Math.max(-0.25, Math.min(0.30, gradePct / 100));
  const theta = Math.atan(grade);

  const fGrav = totalMass * G * Math.sin(theta);
  const fRoll = totalMass * G * Math.cos(theta) * crr;
  const fStatic = fGrav + fRoll;
  const k = 0.5 * AIR_DENSITY * cda;

  let lo = fStatic < 0 ? Math.sqrt(-fStatic / k) : 0;
  if (gradePct < -1 && fStatic < 0) {
    lo = Math.max(2.5, lo);
  }
  let hi = 25;

  if (lo >= hi) return hi;

  const powerAt = (v) => v * (fStatic + k * v * v);
  if (pTarget <= powerAt(lo)) {
    return Math.max(0, Math.min(25, lo));
  }
  if (pTarget >= powerAt(hi)) {
    return hi;
  }

  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) * 0.5;
    if (powerAt(mid) < pTarget) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return Math.max(0, Math.min(25, (lo + hi) * 0.5));
}

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

function haversineDistanceM(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeBearingDeg(lat1, lon1, lat2, lon2) {
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function unwrapXmlText(raw) {
  return String(raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number(dec);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function extractGpxPointsFromBlock(blockXml, tagName, segStartFirst = false) {
  const pts = [];
  const ptRe = new RegExp(`<${tagName}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${tagName}>)`, 'gi');
  let match;
  while ((match = ptRe.exec(blockXml)) !== null) {
    const attrs = match[1];
    const body = match[2] || '';
    const latMatch = attrs.match(/\blat\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    const lonMatch = attrs.match(/\blon\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    if (!latMatch || !lonMatch) continue;

    const lat = Number(latMatch[1] ?? latMatch[2]);
    const lon = Number(lonMatch[1] ?? lonMatch[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const eleMatch = body.match(/<ele\b[^>]*>([\s\S]*?)<\/ele>/i);
    const eleParsed = eleMatch ? Number(eleMatch[1].trim()) : NaN;
    const ele = Number.isFinite(eleParsed) ? eleParsed : null;

    pts.push({
      lat,
      lon,
      ele,
      segStart: segStartFirst && pts.length === 0
    });
  }
  return pts;
}

/**
 * Pure JS GPX XML parser (no DOMParser). Supports <trkseg>/<trkpt> and <rtept> fallback,
 * backfills leading missing elevations, and computes Haversine distances, elevation gain,
 * bearing, and smoothed grade over ~80 m window.
 * @param {string} xmlString
 */
export function parseGpxXml(xmlString) {
  const cleaned = String(xmlString || '').replace(/<!--[\s\S]*?-->/g, '');
  const trkNameMatch = cleaned.match(/<trk\b[^>]*>[\s\S]*?<name\b[^>]*>([\s\S]*?)<\/name>/i);
  const rteNameMatch = cleaned.match(/<rte\b[^>]*>[\s\S]*?<name\b[^>]*>([\s\S]*?)<\/name>/i);
  const anyNameMatch = cleaned.match(/<name\b[^>]*>([\s\S]*?)<\/name>/i);
  const name = unwrapXmlText(trkNameMatch?.[1] || rteNameMatch?.[1] || anyNameMatch?.[1] || '') || 'GPX Trasa';

  let rawPoints = [];
  const segRe = /<trkseg\b[^>]*>([\s\S]*?)<\/trkseg>/gi;
  let segMatch;
  let segIndex = 0;
  while ((segMatch = segRe.exec(cleaned)) !== null) {
    const segPts = extractGpxPointsFromBlock(segMatch[1], 'trkpt', segIndex > 0);
    if (segPts.length > 0) {
      rawPoints.push(...segPts);
      segIndex++;
    }
  }

  if (rawPoints.length < 2) {
    rawPoints = extractGpxPointsFromBlock(cleaned, 'trkpt', false);
  }
  if (rawPoints.length < 2) {
    rawPoints = extractGpxPointsFromBlock(cleaned, 'rtept', false);
  }

  if (rawPoints.length < 2) {
    throw new Error('GPX neobsahuje dostatek platných bodů (<trkpt> / <rtept>).');
  }

  // Backfill leading missing elevations from first valid <ele> (avoids artificial cliff from 0 m)
  const firstValidEle = rawPoints.find((p) => p.ele !== null)?.ele ?? 0;
  let lastEle = firstValidEle;
  for (const p of rawPoints) {
    if (p.ele === null) {
      p.ele = lastEle;
    } else {
      lastEle = p.ele;
    }
  }

  const points = [];
  let cumDist = 0;
  let elevationGainM = 0;
  let minEle = rawPoints[0].ele;
  let maxEle = rawPoints[0].ele;

  for (let i = 0; i < rawPoints.length; i++) {
    const cur = rawPoints[i];
    if (i > 0 && !cur.segStart) {
      const prev = rawPoints[i - 1];
      cumDist += haversineDistanceM(prev.lat, prev.lon, cur.lat, cur.lon);
      if (cur.ele > prev.ele) {
        elevationGainM += cur.ele - prev.ele;
      }
    }
    if (cur.ele < minEle) minEle = cur.ele;
    if (cur.ele > maxEle) maxEle = cur.ele;

    const bearingDeg =
      i < rawPoints.length - 1 && !rawPoints[i + 1].segStart
        ? computeBearingDeg(cur.lat, cur.lon, rawPoints[i + 1].lat, rawPoints[i + 1].lon)
        : i > 0
          ? points[i - 1].bearingDeg
          : 0;

    points.push({
      lat: cur.lat,
      lon: cur.lon,
      ele: cur.ele,
      distanceM: cumDist,
      bearingDeg,
      gradePercent: 0
    });
  }

  // Smooth grade over ~80 m symmetric window (+/- 40 m) to suppress GPS elevation noise
  for (let i = 0; i < points.length; i++) {
    let lo = i;
    while (lo > 0 && points[i].distanceM - points[lo - 1].distanceM <= 40) {
      lo--;
    }
    if (lo === i && i > 0) lo = i - 1;

    let hi = i;
    while (hi < points.length - 1 && points[hi + 1].distanceM - points[i].distanceM <= 40) {
      hi++;
    }
    if (hi === i && i < points.length - 1) hi = i + 1;

    const dDist = points[hi].distanceM - points[lo].distanceM;
    const dEle = points[hi].ele - points[lo].ele;
    const rawGrade = dDist > 1 ? (dEle / dDist) * 100 : 0;
    points[i].gradePercent = Math.round(Math.max(-20, Math.min(25, rawGrade)) * 10) / 10;
  }

  return {
    name,
    points,
    totalDistanceM: cumDist,
    elevationGainM: Math.round(elevationGainM),
    minEle,
    maxEle
  };
}

/**
 * Linearly interpolate a route point at `distanceMeters` (with optional seamless looping).
 * @param {object} route
 * @param {number} distanceMeters
 * @param {boolean} loop
 */
export function interpolateRoutePoint(route, distanceMeters, loop = true) {
  if (!route || !Array.isArray(route.points) || route.points.length === 0) return null;
  const pts = route.points;
  const total = route.totalDistanceM || 0;

  if (pts.length === 1 || total <= 0) {
    const p = pts[0];
    return {
      lat: p.lat,
      lon: p.lon,
      ele: p.ele,
      gradePercent: p.gradePercent,
      bearingDeg: p.bearingDeg,
      distanceM: 0,
      progressPct: 0
    };
  }

  const d = loop
    ? ((distanceMeters % total) + total) % total
    : Math.max(0, Math.min(total, distanceMeters));

  // Binary search for segment [lo, lo + 1]
  let lo = 0;
  let hi = pts.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].distanceM <= d) lo = mid;
    else hi = mid;
  }

  const p1 = pts[lo];
  const p2 = pts[Math.min(pts.length - 1, lo + 1)];
  const segLen = p2.distanceM - p1.distanceM;
  const t = segLen > 0 ? Math.max(0, Math.min(1, (d - p1.distanceM) / segLen)) : 0;

  const angleDiff = ((p2.bearingDeg - p1.bearingDeg + 540) % 360) - 180;
  const bearingDeg = (p1.bearingDeg + angleDiff * t + 360) % 360;

  return {
    lat: p1.lat + (p2.lat - p1.lat) * t,
    lon: p1.lon + (p2.lon - p1.lon) * t,
    ele: p1.ele + (p2.ele - p1.ele) * t,
    gradePercent: p1.gradePercent + (p2.gradePercent - p1.gradePercent) * t,
    bearingDeg,
    distanceM: d,
    progressPct: (d / total) * 100
  };
}

/**
 * Pure playback rate helper for synchronized POV video.
 * @param {number} speedKmh
 * @param {number} refSpeedKmh
 * @param {boolean} isPaused
 * @returns {number}
 */
export function computeVideoPlaybackRate(speedKmh, refSpeedKmh = 25, isPaused = false) {
  if (isPaused || !(speedKmh >= 1)) return 0;
  const ref = Math.max(1, Number(refSpeedKmh) || 25);
  return Math.max(0.25, Math.min(2.5, speedKmh / ref));
}

/**
 * Built-in ~8.8 km Alpine demo climb with hairpins and realistic grade variations (3% - 10%).
 */
export function getDemoGpxRoute() {
  const waypoints = [
    [45.0610, 6.0310, 740],
    [45.0624, 6.0322, 750],
    [45.0638, 6.0334, 761],
    [45.0650, 6.0348, 773],
    [45.0662, 6.0365, 786],
    [45.0672, 6.0384, 800],
    [45.0676, 6.0405, 813],
    [45.0670, 6.0422, 825],
    [45.0663, 6.0406, 838],
    [45.0660, 6.0385, 852],
    [45.0665, 6.0368, 866],
    [45.0678, 6.0360, 881],
    [45.0694, 6.0362, 896],
    [45.0708, 6.0375, 912],
    [45.0721, 6.0392, 929],
    [45.0732, 6.0412, 947],
    [45.0740, 6.0434, 965],
    [45.0742, 6.0456, 982],
    [45.0735, 6.0472, 996],
    [45.0728, 6.0454, 1010],
    [45.0725, 6.0432, 1025],
    [45.0731, 6.0416, 1041],
    [45.0745, 6.0410, 1057],
    [45.0761, 6.0415, 1074],
    [45.0776, 6.0428, 1091],
    [45.0790, 6.0445, 1108],
    [45.0802, 6.0464, 1122],
    [45.0814, 6.0484, 1131],
    [45.0827, 6.0504, 1136], // brief false-flat recovery shelf
    [45.0840, 6.0522, 1142],
    [45.0853, 6.0538, 1154],
    [45.0865, 6.0554, 1170],
    [45.0876, 6.0572, 1188],
    [45.0884, 6.0592, 1206],
    [45.0886, 6.0613, 1223],
    [45.0879, 6.0628, 1239],
    [45.0872, 6.0610, 1255],
    [45.0870, 6.0589, 1272],
    [45.0876, 6.0574, 1290],
    [45.0890, 6.0570, 1308],
    [45.0906, 6.0576, 1326],
    [45.0920, 6.0588, 1344],
    [45.0933, 6.0604, 1361],
    [45.0945, 6.0622, 1376],
    [45.0956, 6.0642, 1388],
    [45.0965, 6.0663, 1396]
  ];

  const trkpts = waypoints
    .map(([lat, lon, ele]) => `      <trkpt lat="${lat.toFixed(5)}" lon="${lon.toFixed(5)}"><ele>${ele}</ele></trkpt>`)
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Garaz Cockpit">
  <trk>
    <name>Alpe d'Huez Demo Stoupání</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>`;

  return parseGpxXml(xml);
}
