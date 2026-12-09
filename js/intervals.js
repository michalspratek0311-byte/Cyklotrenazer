export const STORAGE_KEY = 'garaz_cockpit_cfg';

/**
 * Formats Date as YYYY-MM-DD in local time.
 * @param {Date} d
 * @returns {string}
 */
export function formatDateYMD(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const POWER_ZONE_PCT = [0.50, 0.65, 0.82, 0.97, 1.12, 1.35, 1.60];
const CYCLING_TYPES = new Set(['Ride', 'VirtualRide', 'MountainBikeRide', 'GravelRide']);

function resolvePowerZonePct(zoneVal) {
  const num = Number(zoneVal);
  if (!Number.isFinite(num)) return 0.65;
  const clamped = Math.max(1, Math.min(POWER_ZONE_PCT.length, num));
  const lo = Math.floor(clamped);
  const hi = Math.ceil(clamped);
  if (lo === hi) return POWER_ZONE_PCT[lo - 1];
  const t = clamped - lo;
  return POWER_ZONE_PCT[lo - 1] + (POWER_ZONE_PCT[hi - 1] - POWER_ZONE_PCT[lo - 1]) * t;
}

/**
 * Pure filter for cycling structured workouts from Intervals.icu events.
 * Accepts cycling types (Ride, VirtualRide, MountainBikeRide, GravelRide) or events without `type`.
 * @param {object} e
 * @returns {boolean}
 */
export function isCyclingWorkoutEvent(e) {
  if (!e || e.category !== 'WORKOUT') return false;
  if (!e.workout_doc || !Array.isArray(e.workout_doc.steps) || e.workout_doc.steps.length === 0) {
    return false;
  }
  if (e.type && !CYCLING_TYPES.has(e.type)) {
    return false;
  }
  return true;
}

/**
 * Pure parser for Intervals.icu workout_doc JSON (including nested reps, ramps, power_zone and freeride).
 * @param {object} doc
 * @param {number} defaultFtp
 * @returns {Array<{ duration: number, startWatts: number, endWatts: number, isRamp: boolean, text: string, cadence: any, freeride?: boolean }>}
 */
export function parseIntervalsWorkoutDoc(doc, defaultFtp = 250) {
  if (!doc || !Array.isArray(doc.steps)) return [];
  const ftp = Number(doc.ftp) > 0 ? Number(doc.ftp) : (Number(defaultFtp) > 0 ? Number(defaultFtp) : 250);
  const flat = [];

  function resolvePowerVal(val, units) {
    if (val == null || !Number.isFinite(Number(val))) {
      return { watts: Math.round(ftp * 0.65), fallbackNote: null };
    }
    const num = Number(val);
    const u = String(units || '%ftp').trim().toLowerCase();

    if (u === 'w' || u === 'watt' || u === 'watts') {
      return { watts: Math.max(0, Math.round(num)), fallbackNote: null };
    }
    if (u === 'power_zone' || u === 'zone' || u === 'z') {
      return { watts: Math.round(resolvePowerZonePct(num) * ftp), fallbackNote: null };
    }
    if (u === '%ftp' || u === 'ftp') {
      const watts = num > 3 ? Math.round((num / 100) * ftp) : Math.round(num * ftp);
      return { watts, fallbackNote: null };
    }
    // Unsupported target units (%hr, %lthr, hr_zone, pace, etc.) -> safe Z2 fallback
    return { watts: Math.round(ftp * 0.65), fallbackNote: `${units} → 65 % FTP` };
  }

  function walk(steps) {
    for (const s of steps) {
      if (s.reps && Array.isArray(s.steps)) {
        for (let r = 0; r < s.reps; r++) walk(s.steps);
        continue;
      }
      const dur = Number(s.duration) || 60;
      const p = s.power || {};
      const units = p.units || '%ftp';
      const isFreeride = Boolean(s.freeride) || String(units).toLowerCase() === 'freeride';

      let startW;
      let endW;
      let isRamp = false;
      let fallbackNote = null;

      if (isFreeride && p.value == null && p.start == null && p.end == null) {
        startW = endW = Math.round(ftp * 0.65);
      } else if (p.start != null && p.end != null) {
        const r1 = resolvePowerVal(p.start, units);
        const r2 = resolvePowerVal(p.end, units);
        fallbackNote = r1.fallbackNote || r2.fallbackNote;
        if (s.ramp) {
          startW = r1.watts;
          endW = r2.watts;
          isRamp = true;
        } else {
          startW = endW = Math.round((r1.watts + r2.watts) / 2);
        }
      } else if (p.value != null) {
        const r = resolvePowerVal(p.value, units);
        startW = endW = r.watts;
        fallbackNote = r.fallbackNote;
      } else {
        startW = endW = Math.round(ftp * 0.6);
      }

      let cad = null;
      if (s.cadence) {
        cad = s.cadence.value || (s.cadence.start ? `${s.cadence.start}-${s.cadence.end}` : null);
      }

      let text;
      if (s.text) {
        text = fallbackNote ? `${s.text} (${fallbackNote})` : s.text;
      } else if (isFreeride) {
        text = 'Volná jízda (FreeRide)';
      } else if (fallbackNote) {
        text = `Volný odhad (${fallbackNote})`;
      } else {
        text = isRamp ? 'Rampa' : `${Math.round((startW / ftp) * 100)} % FTP`;
      }

      const stepObj = {
        duration: dur,
        startWatts: startW,
        endWatts: endW,
        isRamp,
        text,
        cadence: cad
      };
      if (isFreeride) {
        stepObj.freeride = true;
      }

      flat.push(stepObj);
    }
  }

  walk(doc.steps);
  return flat;
}

function decodeXmlEntities(str) {
  return String(str)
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
    .replace(/&amp;/g, '&');
}

function parseAttributes(attrString) {
  const attrs = {};
  const attrRe = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = attrRe.exec(attrString)) !== null) {
    attrs[m[1].toLowerCase()] = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
  }
  return attrs;
}

function parseFiniteAttr(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * Pure JS parser for Zwift .ZWO XML files without DOMParser (Node.js + browser compatible).
 * @param {string} xmlText
 * @param {number} ftp
 * @param {string} fallbackName
 * @returns {{ name: string, steps: Array<{ duration: number, startWatts: number, endWatts: number, isRamp: boolean, text: string, cadence: string|null, freeride?: boolean }> }}
 */
export function parseZwoXml(xmlText, ftp = 250, fallbackName = 'ZWO Workout') {
  const safeFtp = Number(ftp) > 0 ? Number(ftp) : 250;
  const cleaned = String(xmlText || '').replace(/<!--[\s\S]*?-->/g, '');
  const nameMatch = cleaned.match(/<name\b[^>]*>([\s\S]*?)<\/name>/i);
  const parsedName = nameMatch ? decodeXmlEntities(nameMatch[1]).trim() : '';
  const name = parsedName || fallbackName;

  const workoutMatch = cleaned.match(/<workout\b[^>]*>([\s\S]*?)<\/workout>/i);
  if (!workoutMatch) {
    throw new Error('Chybí element <workout>');
  }

  const body = workoutMatch[1];
  const steps = [];

  // Match direct workout step elements case-insensitively (self-closing or with inner content such as <textevent>)
  const elemRe = /<(Warmup|Cooldown|Ramp|SteadyState|FreeRide|IntervalsT)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi;
  let match;
  while ((match = elemRe.exec(body)) !== null) {
    const rawTag = match[1];
    const tagLower = rawTag.toLowerCase();
    const attrs = parseAttributes(match[2]);
    const inner = match[3] || '';

    const durRaw = parseFiniteAttr(attrs.duration, 60);
    const dur = durRaw > 0 ? Math.round(durRaw) : 60;
    let text = rawTag;
    const textEventMatch = inner.match(/<textevent\b([^>]*?)(?:\/>|>[\s\S]*?<\/textevent>)/i);
    if (textEventMatch) {
      const teAttrs = parseAttributes(textEventMatch[1]);
      if (teAttrs.message) text = teAttrs.message;
    }

    if (tagLower === 'warmup' || tagLower === 'cooldown' || tagLower === 'ramp') {
      const pLo = Math.max(0, parseFiniteAttr(attrs.powerlow, 0.5));
      const pHi = Math.max(0, parseFiniteAttr(attrs.powerhigh, 0.75));
      steps.push({
        duration: dur,
        startWatts: Math.round(pLo * safeFtp),
        endWatts: Math.round(pHi * safeFtp),
        isRamp: true,
        text,
        cadence: attrs.cadence || null
      });
    } else if (tagLower === 'steadystate') {
      const p = Math.max(0, parseFiniteAttr(attrs.power, 0.65));
      const w = Math.round(p * safeFtp);
      steps.push({
        duration: dur,
        startWatts: w,
        endWatts: w,
        isRamp: false,
        text,
        cadence: attrs.cadence || null
      });
    } else if (tagLower === 'freeride') {
      const hasExplicitPower = attrs.power !== undefined && attrs.power !== '';
      const p = hasExplicitPower ? Math.max(0, parseFiniteAttr(attrs.power, 0.65)) : 0.65;
      const w = Math.round(p * safeFtp);
      const stepObj = {
        duration: dur,
        startWatts: w,
        endWatts: w,
        isRamp: false,
        text,
        cadence: attrs.cadence || null
      };
      if (!hasExplicitPower) {
        stepObj.freeride = true;
      }
      steps.push(stepObj);
    } else if (tagLower === 'intervalst') {
      const reps = Math.max(1, Math.round(parseFiniteAttr(attrs.repeat, 1)));
      const onDur = Math.max(1, Math.round(parseFiniteAttr(attrs.onduration, 30)));
      const offDur = Math.max(1, Math.round(parseFiniteAttr(attrs.offduration, 30)));
      const onW = Math.round(Math.max(0, parseFiniteAttr(attrs.onpower, 1.1)) * safeFtp);
      const offW = Math.round(Math.max(0, parseFiniteAttr(attrs.offpower, 0.55)) * safeFtp);
      for (let i = 0; i < reps; i++) {
        steps.push({
          duration: onDur,
          startWatts: onW,
          endWatts: onW,
          isRamp: false,
          text: `Interval ${i + 1}/${reps}`,
          cadence: attrs.cadence || null
        });
        steps.push({
          duration: offDur,
          startWatts: offW,
          endWatts: offW,
          isRamp: false,
          text: `Odpočinek ${i + 1}/${reps}`,
          cadence: attrs.cadenceresting || null
        });
      }
    }
  }

  if (steps.length === 0) {
    throw new Error('Žádné platné kroky');
  }

  return { name, steps };
}

/**
 * Pure builder for built-in workout templates.
 * @param {'z2'|'sweetspot'|'vo2max'|'free'} key
 * @param {number} ftp
 * @returns {{ name: string, steps: Array }}
 */
export function buildTemplateWorkout(key, ftp = 250) {
  const pct = (p) => Math.round(ftp * p);
  let name = '';
  let steps = [];

  if (key === 'z2') {
    name = 'Vytrvalost Z2 (60 min)';
    steps = [
      { duration: 300, startWatts: pct(0.50), endWatts: pct(0.65), isRamp: true, text: 'Rozjetí – plynulý náběh', cadence: 88 },
      { duration: 1200, startWatts: pct(0.68), endWatts: pct(0.68), isRamp: false, text: 'Stabilní Z2 vytrvalost', cadence: 90 },
      { duration: 1200, startWatts: pct(0.72), endWatts: pct(0.72), isRamp: false, text: 'Vyšší Z2 – klidné dýchání', cadence: 90 },
      { duration: 600, startWatts: pct(0.66), endWatts: pct(0.66), isRamp: false, text: 'Lehčí Z2 blok', cadence: 88 },
      { duration: 300, startWatts: pct(0.60), endWatts: pct(0.45), isRamp: true, text: 'Vyjetí a zklidnění', cadence: 85 }
    ];
  } else if (key === 'sweetspot') {
    name = 'Sweet Spot 3×12 min';
    steps = [
      { duration: 480, startWatts: pct(0.50), endWatts: pct(0.75), isRamp: true, text: 'Rozjetí', cadence: 90 },
      { duration: 720, startWatts: pct(0.90), endWatts: pct(0.90), isRamp: false, text: 'Sweet Spot 1/3 – drž tempo!', cadence: 90 },
      { duration: 240, startWatts: pct(0.55), endWatts: pct(0.55), isRamp: false, text: 'Odpočinek – napij se', cadence: 85 },
      { duration: 720, startWatts: pct(0.90), endWatts: pct(0.90), isRamp: false, text: 'Sweet Spot 2/3 – uvolni ramena', cadence: 90 },
      { duration: 240, startWatts: pct(0.55), endWatts: pct(0.55), isRamp: false, text: 'Odpočinek – napij se', cadence: 85 },
      { duration: 720, startWatts: pct(0.92), endWatts: pct(0.92), isRamp: false, text: 'Sweet Spot 3/3 – závěrečný blok', cadence: 92 },
      { duration: 360, startWatts: pct(0.60), endWatts: pct(0.45), isRamp: true, text: 'Vyjetí', cadence: 85 }
    ];
  } else if (key === 'vo2max') {
    name = 'VO2max 2×10 (30/30)';
    steps.push({ duration: 480, startWatts: pct(0.50), endWatts: pct(0.75), isRamp: true, text: 'Rozjetí', cadence: 90 });
    for (let set = 1; set <= 2; set++) {
      for (let i = 1; i <= 10; i++) {
        steps.push({ duration: 30, startWatts: pct(1.20), endWatts: pct(1.20), isRamp: false, text: `Série ${set} • VO2max ${i}/10`, cadence: 98 });
        steps.push({ duration: 30, startWatts: pct(0.55), endWatts: pct(0.55), isRamp: false, text: `Série ${set} • Pauza ${i}/10`, cadence: 85 });
      }
      if (set === 1) {
        steps.push({ duration: 300, startWatts: pct(0.55), endWatts: pct(0.55), isRamp: false, text: 'Mezisériová pauza 5 min', cadence: 85 });
      }
    }
    steps.push({ duration: 360, startWatts: pct(0.55), endWatts: pct(0.45), isRamp: true, text: 'Vyjetí', cadence: 85 });
  } else {
    name = 'Volná ERG jízda (60 min)';
    steps = [{ duration: 3600, startWatts: pct(0.65), endWatts: pct(0.65), isRamp: false, text: 'Volný ERG blok – upravuj watty dle potřeby', cadence: null }];
  }

  return { name, steps };
}

/**
 * Pure parser for Intervals.icu /api/v1/athlete/{id} response.
 * Extracts cycling FTP, CP, W' (kJ & J), LTHR and Max HR with safe fallbacks.
 * @param {object} data
 * @param {object} fallbacks
 * @returns {{ ftp: number, cp: number, wPrimeKJ: number, wPrimeJ: number, lthr: number, maxHr: number }}
 */
export function parseAthleteProfile(data, fallbacks = {}) {
  let ride = null;
  if (Array.isArray(data?.sportSettings)) {
    ride =
      data.sportSettings.find(
        (s) =>
          Array.isArray(s?.types) &&
          (s.types.includes('Ride') || s.types.includes('VirtualRide'))
      ) || null;
  } else if (data?.sportSettings && typeof data.sportSettings === 'object') {
    ride = data.sportSettings.Ride || data.sportSettings.VirtualRide || null;
  }

  const rawFtp = ride?.ftp ?? data?.ftp ?? data?.icu_pm_ftp ?? fallbacks.ftp ?? 250;
  const ftp = Math.max(80, Math.min(600, Math.round(Number(rawFtp) || 250)));

  const rawCp = ride?.cp ?? data?.cp ?? data?.icu_pm_cp ?? fallbacks.cp ?? ftp;
  const cp = Math.max(80, Math.min(600, Math.round(Number(rawCp) || ftp)));

  const rawWPrime = ride?.w_prime ?? data?.w_prime ?? data?.icu_pm_w_prime;
  let wPrimeKJ = fallbacks.wPrimeKJ ?? 20.0;
  if (rawWPrime !== undefined && rawWPrime !== null && Number(rawWPrime) > 0) {
    const val = Number(rawWPrime);
    wPrimeKJ = val > 500 ? val / 1000 : val;
  }
  wPrimeKJ = Math.round(Math.max(5, Math.min(50, wPrimeKJ)) * 10) / 10;
  const wPrimeJ = Math.round(wPrimeKJ * 1000);

  const rawLthr = ride?.lthr ?? data?.lthr ?? fallbacks.lthr ?? 170;
  const lthr = Math.max(100, Math.min(220, Math.round(Number(rawLthr) || 170)));

  const rawMaxHr = ride?.max_hr ?? data?.max_hr ?? fallbacks.maxHr ?? 185;
  const maxHr = Math.max(120, Math.min(225, Math.round(Number(rawMaxHr) || 185)));

  return { ftp, cp, wPrimeKJ, wPrimeJ, lthr, maxHr };
}

export function loadSettings() {
  const defaults = {
    ftp: 250,
    cp: 250,
    wPrimeKJ: 20.0,
    lthr: 170,
    maxHr: 185,
    riderWeightKg: 80,
    gpxSlopeRealismPct: 50,
    athleteId: '0',
    apiKey: '',
    preRampSec: 1.5,
    autoPauseEnabled: true,
    antiSpiralEnabled: true,
    smoothWindow: 3,
    audioMode: 'all',
    voiceCoachEnabled: true,
    hydrationReminderMin: 15,
    viewMode: 'road'
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (saved.ftp) defaults.ftp = Number(saved.ftp);
    defaults.cp = saved.cp ? Number(saved.cp) : defaults.ftp;
    if (saved.wPrimeKJ !== undefined && Number.isFinite(Number(saved.wPrimeKJ))) {
      defaults.wPrimeKJ = Math.round(Math.max(5, Math.min(50, Number(saved.wPrimeKJ))) * 10) / 10;
    }
    if (saved.lthr) defaults.lthr = Number(saved.lthr);
    if (saved.maxHr) defaults.maxHr = Number(saved.maxHr);
    if (saved.riderWeightKg !== undefined && Number.isFinite(Number(saved.riderWeightKg))) {
      defaults.riderWeightKg = Math.max(40, Math.min(150, Math.round(Number(saved.riderWeightKg))));
    }
    if (saved.gpxSlopeRealismPct !== undefined && Number.isFinite(Number(saved.gpxSlopeRealismPct))) {
      defaults.gpxSlopeRealismPct = Math.max(25, Math.min(100, Math.round(Number(saved.gpxSlopeRealismPct))));
    }
    if (saved.athleteId !== undefined) defaults.athleteId = saved.athleteId;
    if (saved.apiKey) defaults.apiKey = saved.apiKey;
    if (saved.preRampSec !== undefined && Number.isFinite(Number(saved.preRampSec))) {
      defaults.preRampSec = Math.round(Math.max(0, Math.min(3, Number(saved.preRampSec))) * 10) / 10;
    }
    if (typeof saved.autoPauseEnabled === 'boolean') {
      defaults.autoPauseEnabled = saved.autoPauseEnabled;
    }
    if (typeof saved.antiSpiralEnabled === 'boolean') {
      defaults.antiSpiralEnabled = saved.antiSpiralEnabled;
    }
    if ([1, 3, 10].includes(Number(saved.smoothWindow))) {
      defaults.smoothWindow = Number(saved.smoothWindow);
    }
    if (['all', 'beeps', 'mute'].includes(saved.audioMode)) {
      defaults.audioMode = saved.audioMode;
      defaults.voiceCoachEnabled = saved.audioMode === 'all';
    } else if (typeof saved.voiceCoachEnabled === 'boolean') {
      defaults.voiceCoachEnabled = saved.voiceCoachEnabled;
      defaults.audioMode = saved.voiceCoachEnabled ? 'all' : 'beeps';
    }
    if (saved.hydrationReminderMin !== undefined && Number.isFinite(Number(saved.hydrationReminderMin))) {
      defaults.hydrationReminderMin = Math.max(0, Math.min(120, Math.round(Number(saved.hydrationReminderMin))));
    }
    if (['road', 'pro', 'video', 'gpx'].includes(saved.viewMode)) {
      defaults.viewMode = saved.viewMode;
    }
  } catch (e) {}
  return defaults;
}

export function saveSettings({
  ftp,
  cp,
  wPrimeKJ,
  lthr,
  maxHr,
  riderWeightKg,
  gpxSlopeRealismPct,
  athleteId,
  apiKey,
  preRampSec,
  autoPauseEnabled,
  antiSpiralEnabled,
  smoothWindow,
  audioMode,
  voiceCoachEnabled,
  hydrationReminderMin,
  viewMode
}) {
  const preRampRaw =
    preRampSec !== undefined && preRampSec !== '' && Number.isFinite(Number(preRampSec))
      ? Number(preRampSec)
      : 1.5;
  const normFtp = Math.max(80, Math.min(600, Number(ftp) || 250));
  const normCp =
    cp !== undefined && cp !== '' && Number.isFinite(Number(cp))
      ? Math.max(80, Math.min(600, Math.round(Number(cp))))
      : normFtp;
  const normWPrime =
    wPrimeKJ !== undefined && wPrimeKJ !== '' && Number.isFinite(Number(wPrimeKJ))
      ? Math.round(Math.max(5, Math.min(50, Number(wPrimeKJ))) * 10) / 10
      : 20.0;
  const normLthr =
    lthr !== undefined && lthr !== '' && Number.isFinite(Number(lthr))
      ? Math.max(100, Math.min(220, Math.round(Number(lthr))))
      : 170;
  const normWeight =
    riderWeightKg !== undefined && riderWeightKg !== '' && Number.isFinite(Number(riderWeightKg))
      ? Math.max(40, Math.min(150, Math.round(Number(riderWeightKg))))
      : 80;
  const normRealism =
    gpxSlopeRealismPct !== undefined &&
    gpxSlopeRealismPct !== '' &&
    Number.isFinite(Number(gpxSlopeRealismPct))
      ? Math.max(25, Math.min(100, Math.round(Number(gpxSlopeRealismPct))))
      : 50;
  const normSmooth = [1, 3, 10].includes(Number(smoothWindow)) ? Number(smoothWindow) : 3;
  const normHydration =
    hydrationReminderMin !== undefined &&
    hydrationReminderMin !== '' &&
    Number.isFinite(Number(hydrationReminderMin))
      ? Math.max(0, Math.min(120, Math.round(Number(hydrationReminderMin))))
      : 15;
  const normViewMode = ['road', 'pro', 'video', 'gpx'].includes(viewMode) ? viewMode : 'road';

  const normAudioMode = ['all', 'beeps', 'mute'].includes(audioMode)
    ? audioMode
    : voiceCoachEnabled === false
      ? 'beeps'
      : 'all';

  const normalized = {
    ftp: normFtp,
    cp: normCp,
    wPrimeKJ: normWPrime,
    lthr: normLthr,
    maxHr: Math.max(120, Math.min(225, Number(maxHr) || 185)),
    riderWeightKg: normWeight,
    gpxSlopeRealismPct: normRealism,
    athleteId: String(athleteId ?? '0').trim() || '0',
    apiKey: String(apiKey ?? '').trim(),
    preRampSec: Math.round(Math.max(0, Math.min(3, preRampRaw)) * 10) / 10,
    autoPauseEnabled: autoPauseEnabled === undefined ? true : Boolean(autoPauseEnabled),
    antiSpiralEnabled: antiSpiralEnabled === undefined ? true : Boolean(antiSpiralEnabled),
    smoothWindow: normSmooth,
    audioMode: normAudioMode,
    voiceCoachEnabled: normAudioMode === 'all',
    hydrationReminderMin: normHydration,
    viewMode: normViewMode
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  } catch (e) {}
  return normalized;
}

const INTERVALS_TIMEOUT_MS = 15_000;

function buildBasicAuthHeader(apiKey) {
  const key = String(apiKey ?? '').trim();
  if (!key) {
    throw new Error('Chybí API klíč pro Intervals.icu.');
  }
  if (!/^[\x20-\x7E]+$/.test(key)) {
    throw new Error('API klíč obsahuje neplatné znaky (povoleno pouze standardní ASCII).');
  }
  return 'Basic ' + btoa('API_KEY:' + key);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = INTERVALS_TIMEOUT_MS) {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`Časový limit spojení s Intervals.icu (${Math.round(timeoutMs / 1000)} s) vypršel.`);
    }
    throw err;
  } finally {
    clearTimeout(timerId);
  }
}

export async function fetchAthleteProfile(athleteId = '0', apiKey) {
  const authHeader = buildBasicAuthHeader(apiKey);
  const url = `https://intervals.icu/api/v1/athlete/${encodeURIComponent(athleteId || '0')}`;
  const res = await fetchWithTimeout(url, {
    headers: { Authorization: authHeader }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${res.statusText})`);
  }
  const data = await res.json();
  return parseAthleteProfile(data);
}

export async function fetchIntervalsWorkouts({ athleteId = '0', apiKey, range = 'today' }) {
  const authHeader = buildBasicAuthHeader(apiKey);
  const now = new Date();
  const oldest = new Date(now);
  const newest = new Date(now);
  if (range === 'week') {
    oldest.setDate(now.getDate() - 3);
    newest.setDate(now.getDate() + 3);
  }

  const url = `https://intervals.icu/api/v1/athlete/${encodeURIComponent(athleteId || '0')}/events?oldest=${formatDateYMD(oldest)}&newest=${formatDateYMD(newest)}&resolve=true`;
  const res = await fetchWithTimeout(url, {
    headers: { Authorization: authHeader }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${res.statusText})`);
  }
  const events = await res.json();

  return events.filter(isCyclingWorkoutEvent);
}

/**
 * Optional direct upload of a finished `.tcx` activity to Intervals.icu.
 * Handles auth/HTTP/CORS/timeout errors with actionable Czech guidance.
 */
export async function uploadActivityToIntervals({
  athleteId = '0',
  apiKey,
  tcxXml,
  filename = 'garaz-cockpit.tcx',
  name,
  description
}) {
  if (!apiKey) {
    throw new Error('Chybí API klíč pro Intervals.icu. Stáhni si raději soubor .tcx lokálně.');
  }
  const authHeader = buildBasicAuthHeader(apiKey);

  const url = `https://intervals.icu/api/v1/athlete/${encodeURIComponent(athleteId || '0')}/activities`;
  const form = new FormData();
  form.append(
    'file',
    new Blob([tcxXml], { type: 'application/vnd.garmin.tcx+xml' }),
    filename
  );
  if (name) form.append('name', name);
  if (description) form.append('description', description);

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { Authorization: authHeader },
      body: form
    });
  } catch (err) {
    if (err?.message?.includes('Časový limit')) {
      throw err;
    }
    throw new Error(
      'Nepodařilo se spojit s Intervals.icu (síťová chyba nebo CORS). Stáhni si soubor .tcx lokálně a nahraj ho ručně.'
    );
  }

  if (res.status === 401 || res.status === 403) {
    throw new Error(
      `Neplatný API klíč nebo chybějící oprávnění (${res.status}). Stáhni si raději soubor .tcx lokálně.`
    );
  }
  if (!res.ok) {
    throw new Error(
      `Upload do Intervals.icu selhal (HTTP ${res.status}). Stáhni si soubor .tcx lokálně.`
    );
  }

  const data = await res.json().catch(() => ({}));
  return { id: data?.id ?? null, raw: data };
}
