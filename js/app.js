import {
  cycleAudioMode,
  ensureAudio,
  formatNextBlockAnnouncement,
  getAudioMode,
  playBeep,
  playHydrationTone,
  setAudioMode,
  setVoiceCoachEnabled,
  speak
} from './audio.js';
import { BleFtmsController } from './ble-ftms.js';
import {
  buildTemplateWorkout,
  fetchAthleteProfile,
  fetchIntervalsWorkouts,
  formatDateYMD,
  loadSettings,
  parseIntervalsWorkoutDoc,
  parseZwoXml,
  saveSettings,
  uploadActivityToIntervals
} from './intervals.js';
import {
  WorkoutEngine,
  buildExportContent,
  formatMMSS,
  getZoneForWatts
} from './engine.js';
import {
  buildTcxFilename,
  buildTcxXml,
  computeSessionSummary
} from './export.js';
import { attachKeyboardControls } from './controls.js';
import {
  clearActiveSession,
  deleteRideFromHistory,
  isRecoverableSession,
  listRideHistory,
  loadActiveSession,
  saveActiveSession,
  saveRideToHistory
} from './storage.js';
import { createRoad25DView } from './views/road25d.js';
import { createProHudView } from './views/pro-hud.js';
import { createVideoSyncView } from './views/video-sync.js';
import { createGpx3DView } from './views/gpx-3d.js';

const engine = new WorkoutEngine();
const ble = new BleFtmsController();
const roadCanvas = document.getElementById('roadCanvas');
const roadView = createRoad25DView(roadCanvas);
const proHudView = createProHudView(document.getElementById('proHudSection'), {
  onCycleSmooth: () => engine.cyclePowerSmoothing(),
  onAdjustBias: (delta) => engine.adjustBias(delta),
  onAdjustSlope: (delta) => engine.adjustSlope(delta)
});
const videoView = createVideoSyncView(document.getElementById('videoSection'));
const gpxView = createGpx3DView(document.getElementById('gpxSection'), {
  onRouteLoaded: (route) => engine.setGpxRoute(route),
  onToggleSlopeSync: () => {
    engine.setGpxSlopeToTrainer(!engine.gpxSlopeToTrainer);
    showToast(
      engine.gpxSlopeToTrainer
        ? engine.controlMode === 'SLOPE'
          ? 'Sklon z GPX se přenáší do trenažéru'
          : 'Sklon z GPX zapnut — přepni režim dole na SLOPE'
        : 'Přenos sklonu z GPX vypnut'
    );
  },
  onToast: (msg) => showToast(msg)
});
const chartCanvas = document.getElementById('chartCanvas');
const chartCtx = chartCanvas.getContext('2d');

let viewMode = 'road'; // 'road' | 'pro' | 'video' | 'gpx'
let intervalsRange = 'today';
let lastSavedSessionSec = -1;
let pendingRecoverySession = null;
let suppressSessionClear = false;
let pipWindow = null;
let lastFinishedSummarySession = null;
let lastFinishedTcxXml = '';
let lastChartDrawKey = '';

/* =========================================================================
   UI HELPERS
   ========================================================================= */
function showToast(msg, duration = 3000) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('opacity-0');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add('opacity-0'), duration);
}

function showTopToast(msg, duration = 1500) {
  const el = document.getElementById('topToast');
  el.textContent = msg;
  el.classList.remove('opacity-0');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add('opacity-0'), duration);
}

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
  if (id === 'modalWorkouts') {
    refreshRideHistoryUI();
  }
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

function logBle(msg) {
  const box = document.getElementById('bleLogBox');
  const t = new Date().toLocaleTimeString('cs-CZ', { hour12: false });
  box.textContent += `\n[${t}] ${msg}`;
  box.scrollTop = box.scrollHeight;
}

function clearBleLog() {
  document.getElementById('bleLogBox').textContent = 'Log vymazán.';
}

async function copyBleLog() {
  const box = document.getElementById('bleLogBox');
  const text = box?.textContent?.trim() || '';
  if (!text) {
    showToast('Diagnostický log je prázdný.');
    return;
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(ta);
      if (!copied) {
        throw new Error('Schránka není dostupná');
      }
    }
    showToast('BLE log zkopírován do schránky.');
  } catch (err) {
    showToast(`Kopírování selhalo: ${err.message}`);
  }
}

function resizeCanvases() {
  const roadSec = document.getElementById('roadSection');
  if (!roadSec.classList.contains('hidden')) {
    roadView.resize(roadSec.clientWidth, roadSec.clientHeight);
  }
  const chartCont = document.getElementById('chartContainer');
  chartCanvas.width = chartCont.clientWidth;
  chartCanvas.height = chartCont.clientHeight;
}

function setViewMode(mode, { persist = true } = {}) {
  viewMode = ['road', 'pro', 'video', 'gpx'].includes(mode) ? mode : 'road';
  const mainEl = document.getElementById('cockpitMain');
  if (mainEl) {
    mainEl.dataset.view = viewMode;
  }
  const isRoad = viewMode === 'road';
  roadView.setActive(isRoad);
  if (isRoad) {
    roadView.start(() => engine.getState());
  } else {
    roadView.stop();
  }
  proHudView.setActive(viewMode === 'pro');
  videoView.setActive(viewMode === 'video');
  gpxView.setActive(viewMode === 'gpx');

  const roadSec = document.getElementById('roadSection');
  const hudGrid = document.getElementById('hudGrid');
  const proHudSec = document.getElementById('proHudSection');
  const videoSec = document.getElementById('videoSection');
  const gpxSec = document.getElementById('gpxSection');
  const chartCont = document.getElementById('chartContainer');

  const btnMap = {
    road: document.getElementById('btnViewRoad'),
    pro: document.getElementById('btnViewPro'),
    video: document.getElementById('btnViewVideo'),
    gpx: document.getElementById('btnViewGpx')
  };

  roadSec.classList.toggle('hidden', viewMode !== 'road');
  hudGrid.classList.toggle('hidden', viewMode !== 'road');
  proHudSec.classList.toggle('hidden', viewMode !== 'pro');
  videoSec.classList.toggle('hidden', viewMode !== 'video');
  gpxSec.classList.toggle('hidden', viewMode !== 'gpx');

  if (viewMode === 'pro') {
    chartCont.classList.remove('h-28', 'sm:h-36');
    chartCont.classList.add('h-36', 'sm:h-48');
  } else {
    chartCont.classList.remove('h-36', 'sm:h-48');
    chartCont.classList.add('h-28', 'sm:h-36');
  }

  Object.entries(btnMap).forEach(([key, btn]) => {
    if (key === viewMode) {
      btn.classList.add('bg-sky-600', 'text-white');
      btn.classList.remove('text-slate-300');
    } else {
      btn.classList.remove('bg-sky-600', 'text-white');
      btn.classList.add('text-slate-300');
    }
  });

  if (persist) {
    persistSettings();
  }

  const snap = engine.getState();
  updateStatusIndicators(snap);
  proHudView.render(snap);
  videoView.render(snap);
  gpxView.render(snap);

  setTimeout(() => {
    resizeCanvases();
    if (viewMode === 'gpx') {
      gpxView.resize();
    }
    maybeDrawChart(engine.getState(), { force: true });
  }, 50);
}

function updateWakeLockUI(active) {
  const badge = document.getElementById('wakeLockBadge');
  const text = document.getElementById('wakeLockText');
  if (active) {
    badge.classList.remove('text-slate-400');
    badge.classList.add('text-amber-400', 'border-amber-500/40');
    text.textContent = 'Zámek ZAP';
  } else {
    badge.classList.add('text-slate-400');
    badge.classList.remove('text-amber-400', 'border-amber-500/40');
    text.textContent = 'Auto';
  }
}

function updateBleUI(connected, name = '', mode = '') {
  const dot = document.getElementById('bleStatusDot');
  const status = document.getElementById('trainerStatusText');
  const btnConn = document.getElementById('btnConnectTrainer');
  const btnDisc = document.getElementById('btnDisconnectTrainer');

  if (connected) {
    dot.classList.remove('bg-rose-500');
    dot.classList.add('bg-emerald-400');
    status.textContent = `Připojeno: ${name} (${mode})`;
    status.classList.add('text-emerald-400');
    btnConn.textContent = 'Přepojit';
    btnDisc.classList.remove('hidden');
  } else {
    dot.classList.add('bg-rose-500');
    dot.classList.remove('bg-emerald-400');
    status.textContent = 'Nepřipojeno';
    status.classList.remove('text-emerald-400');
    btnConn.textContent = 'Připojit BLE';
    btnDisc.classList.add('hidden');
  }
}

function updateStartPauseUI(s) {
  const btn = document.getElementById('btnStartPause');
  const icon = document.getElementById('startPauseIcon');
  const txt = document.getElementById('startPauseText');
  if (s.status === 'RUNNING') {
    btn.classList.remove('bg-emerald-600', 'hover:bg-emerald-500');
    btn.classList.add('bg-amber-600', 'hover:bg-amber-500');
    icon.textContent = '⏸';
    txt.textContent = 'PAUZA';
  } else {
    btn.classList.add('bg-emerald-600', 'hover:bg-emerald-500');
    btn.classList.remove('bg-amber-600', 'hover:bg-amber-500');
    icon.textContent = '▶';
    if (s.status === 'AUTO_PAUSED') {
      txt.textContent = 'AUTO-PAUZA';
    } else {
      txt.textContent = s.elapsedSec > 0 && s.status !== 'FINISHED' ? 'POKRAČOVAT' : 'START';
    }
  }
}

function updateControlModeUI(s) {
  const btn = document.getElementById('btnControlMode');
  const slopeCtrl = document.getElementById('slopeControls');
  const slopeVal = document.getElementById('hudSlopeValue');
  const label = document.getElementById('targetModeLabel');
  const sign = s.slopePercent >= 0 ? '+' : '';
  const formattedSlope = `${sign}${s.slopePercent.toFixed(1)} %`;

  slopeVal.textContent = formattedSlope;

  if (s.controlMode === 'ERG') {
    btn.textContent = 'Režim: ERG';
    btn.className =
      'min-h-[56px] min-w-[56px] px-4 py-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 font-extrabold text-xs transition';
    label.textContent = 'Cíl ERG';
    label.className = 'text-[11px] font-bold uppercase tracking-wider text-amber-400';
    slopeCtrl.classList.add('hidden');
    slopeCtrl.classList.remove('grid');
  } else {
    btn.textContent = `Režim: SLOPE (${sign}${s.slopePercent.toFixed(1)}%)`;
    btn.className =
      'min-h-[56px] min-w-[56px] px-4 py-2.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-300 font-extrabold text-xs transition';
    label.textContent = 'Cíl (Ref.) • SLOPE';
    label.className = 'text-[11px] font-bold uppercase tracking-wider text-sky-400';
    slopeCtrl.classList.remove('hidden');
    slopeCtrl.classList.add('grid');
  }
}

function updateSimUI(s) {
  const btn = document.getElementById('btnSimToggle');
  const btnCoast = document.getElementById('btnSimCoast');
  if (s.simEnabled) {
    btn.textContent = 'Sim: ZAP';
    btn.classList.remove('bg-slate-800', 'text-amber-400');
    btn.classList.add('bg-amber-500', 'text-slate-950');
    btnCoast.classList.remove('hidden');
    if (s.simCoast) {
      btnCoast.textContent = 'Coast: AKTIVNÍ (0 RPM)';
      btnCoast.className =
        'min-h-[56px] min-w-[56px] px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 border border-rose-400 text-xs font-extrabold text-white transition shadow';
    } else {
      btnCoast.textContent = 'Sim: 0 RPM (Coast)';
      btnCoast.className =
        'min-h-[56px] min-w-[56px] px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-extrabold text-sky-300 transition';
    }
  } else {
    btn.textContent = 'Sim: VYP';
    btn.classList.add('bg-slate-800', 'text-amber-400');
    btn.classList.remove('bg-amber-500', 'text-slate-950');
    btnCoast.classList.add('hidden');
  }
}

function updateAudioModeUI(mode = getAudioMode()) {
  const btn = document.getElementById('btnMute');
  const voiceCheckbox = document.getElementById('inpVoiceCoach');
  if (btn) {
    if (mode === 'mute') {
      btn.textContent = '🔇 Ticho';
      btn.classList.remove('border-slate-700', 'text-slate-200', 'border-amber-500/50', 'text-amber-300');
      btn.classList.add('border-rose-500/50', 'text-rose-300');
    } else if (mode === 'beeps') {
      btn.textContent = '🔔 Pípání';
      btn.classList.remove('border-slate-700', 'text-slate-200', 'border-rose-500/50', 'text-rose-300');
      btn.classList.add('border-amber-500/50', 'text-amber-300');
    } else {
      btn.textContent = '🔊 Vše';
      btn.classList.remove('border-rose-500/50', 'text-rose-300', 'border-amber-500/50', 'text-amber-300');
      btn.classList.add('border-slate-700', 'text-slate-200');
    }
  }
  if (voiceCheckbox) {
    voiceCheckbox.checked = mode === 'all';
  }
}

function updateStatusIndicators(s) {
  const roadBanner = document.getElementById('roadStatusBanner');
  const hudBar = document.getElementById('hudStatusBar');
  const isRoad = viewMode === 'road';

  let msg = '';
  let roadClasses = '';
  let hudClasses = '';

  if (s.status === 'AUTO_PAUSED') {
    msg = '⏸ AUTO-PAUZA (0 RPM) — začni šlapat pro pokračování';
    roadClasses =
      'absolute bottom-2.5 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-xl bg-amber-950/95 border border-amber-400 text-xs sm:text-sm font-extrabold text-amber-200 shadow-xl pointer-events-none whitespace-nowrap max-w-[92%] truncate';
    hudClasses =
      'rounded-xl px-3.5 py-2 text-xs sm:text-sm font-extrabold text-center border shadow bg-amber-950/90 border-amber-500/70 text-amber-200';
  } else if (s.ergRecoveryActive) {
    msg = `🛡️ ERG RECOVERY (${s.ergRecoveryWatts} W) — roztoč nohy > 65 RPM`;
    roadClasses =
      'absolute bottom-2.5 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-xl bg-emerald-950/95 border border-emerald-400 text-xs sm:text-sm font-extrabold text-emerald-200 shadow-xl pointer-events-none whitespace-nowrap max-w-[92%] truncate';
    hudClasses =
      'rounded-xl px-3.5 py-2 text-xs sm:text-sm font-extrabold text-center border shadow bg-emerald-950/90 border-emerald-500/70 text-emerald-200';
  } else if (s.softResumeActive) {
    msg = `⚡ SOFT RESUME (${s.softResumeWatts} W → ${s.targetWatts} W)`;
    roadClasses =
      'absolute bottom-2.5 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-xl bg-sky-950/95 border border-sky-400 text-xs sm:text-sm font-extrabold text-sky-200 shadow-xl pointer-events-none whitespace-nowrap max-w-[92%] truncate';
    hudClasses =
      'rounded-xl px-3.5 py-2 text-xs sm:text-sm font-extrabold text-center border shadow bg-sky-950/90 border-sky-500/70 text-sky-200';
  }

  if (!msg) {
    roadBanner.classList.add('hidden');
    hudBar.classList.add('hidden');
  } else if (isRoad) {
    roadBanner.textContent = msg;
    roadBanner.className = roadClasses;
    hudBar.classList.add('hidden');
  } else {
    roadBanner.classList.add('hidden');
    hudBar.textContent = msg;
    hudBar.className = hudClasses;
  }
}

/* =========================================================================
   DOCUMENT PICTURE-IN-PICTURE
   ========================================================================= */
function updatePiP(s) {
  if (!pipWindow || pipWindow.closed) return;
  const doc = pipWindow.document;
  const pwrEl = doc.getElementById('pipPower');
  const tgtEl = doc.getElementById('pipTarget');
  const hrEl = doc.getElementById('pipHr');
  const wpEl = doc.getElementById('pipWPrime');
  const remEl = doc.getElementById('pipRem');
  if (!pwrEl) return;

  pwrEl.textContent = `${s.displayPower} W`;
  const sign = s.slopePercent >= 0 ? '+' : '';
  tgtEl.textContent =
    s.controlMode === 'SLOPE'
      ? `Sklon ${sign}${s.slopePercent.toFixed(1)} % (Ref ${s.targetWatts} W)`
      : `Cíl ${s.targetWatts} W (${s.intensityBias} %)`;
  hrEl.textContent = s.hr > 0 ? `${s.hr} BPM` : '-- BPM';
  wpEl.textContent = `W' ${s.wPrimeBalKJ.toFixed(1)} kJ (${s.wPrimeBalPct} %)`;
  remEl.textContent = formatMMSS(Math.ceil(s.stepRemainingSec));
}

async function togglePiPWindow() {
  if (!('documentPictureInPicture' in window)) return;
  if (pipWindow && !pipWindow.closed) {
    pipWindow.close();
    pipWindow = null;
    return;
  }

  try {
    pipWindow = await window.documentPictureInPicture.requestWindow({
      width: 340,
      height: 210
    });
    const doc = pipWindow.document;
    doc.head.innerHTML = `
      <title>Garáž Cockpit PiP</title>
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; font-family: system-ui, -apple-system, sans-serif; }
        body { background: #020617; color: #f8fafc; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
        .row { display: flex; justify-content: space-between; align-items: baseline; }
        .pwr { font-size: 42px; font-weight: 900; font-variant-numeric: tabular-nums; line-height: 1; }
        .rem { font-size: 28px; font-weight: 900; color: #38bdf8; font-variant-numeric: tabular-nums; }
        .tgt { font-size: 13px; font-weight: 700; color: #fbbf24; }
        .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
        .card { background: #0f172a; border: 1px solid #1e293b; border-radius: 10px; padding: 8px 10px; font-size: 13px; font-weight: 800; font-variant-numeric: tabular-nums; }
        .hr { color: #fb7185; }
        .wp { color: #34d399; }
      </style>
    `;
    doc.body.innerHTML = `
      <div class="row">
        <div id="pipPower" class="pwr">0 W</div>
        <div id="pipRem" class="rem">00:00</div>
      </div>
      <div id="pipTarget" class="tgt">Cíl 150 W</div>
      <div class="grid">
        <div id="pipHr" class="card hr">-- BPM</div>
        <div id="pipWPrime" class="card wp">W' 20.0 kJ (100 %)</div>
      </div>
    `;
    pipWindow.addEventListener('pagehide', () => {
      pipWindow = null;
    });
    updatePiP(engine.getState());
  } catch (err) {
    showToast('Nelze otevřít okno PiP.');
  }
}

/* =========================================================================
   HUD & PROFILE CHART RENDERING
   ========================================================================= */
function updateHUD(s) {
  const safeFtp = s.ftp > 0 ? s.ftp : 250;
  const safeMaxHr = s.maxHr > 0 ? s.maxHr : 185;
  const ftpPct = Math.round((s.displayPower / safeFtp) * 100);

  // Power & Zone (Road view HUD)
  document.getElementById('hudPower').textContent = s.displayPower;
  document.getElementById('hudFtpPct').textContent = `${ftpPct} % FTP`;
  document.getElementById('hudZoneLabel').textContent = s.zone.name;
  document.getElementById('hudZoneLabel').style.color = s.zone.color;
  document.getElementById('powerZoneBar').style.backgroundColor = s.zone.color;
  document.getElementById('zoneDot').style.backgroundColor = s.zone.color;
  document.getElementById('btnSmooth').textContent = `${s.smoothWindow}s průměr`;

  // Target & Deviation
  document.getElementById('hudTargetPower').textContent = s.targetWatts;
  document.getElementById('hudBiasBadge').textContent = `${s.intensityBias} %`;
  const dev = s.displayPower - s.targetWatts;
  const devEl = document.getElementById('hudDeviation');
  devEl.textContent = `${dev >= 0 ? '+' : ''}${dev} W`;
  devEl.className =
    Math.abs(dev) <= 10
      ? 'text-xs font-extrabold tabular-nums px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-400'
      : 'text-xs font-extrabold tabular-nums px-1.5 py-0.5 rounded bg-amber-950 text-amber-400';

  // Cadence & HR
  document.getElementById('hudCadence').textContent = s.cadence;
  document.getElementById('hudTargetCadence').textContent = s.currentStep?.cadence
    ? `Cíl: ${s.currentStep.cadence} RPM`
    : 'RPM';
  document.getElementById('hudHR').textContent = s.hr > 0 ? s.hr : '--';
  document.getElementById('hudHrPct').textContent =
    s.hr > 0 ? `${Math.round((s.hr / safeMaxHr) * 100)} % max` : 'BPM';

  // Interval & Next Step
  if (s.currentStep) {
    document.getElementById('hudIntervalRem').textContent = formatMMSS(Math.ceil(s.stepRemainingSec));
    document.getElementById('hudStepCounter').textContent = `${s.currentStepIdx + 1} / ${s.steps.length}`;
    document.getElementById('roadStepText').textContent = s.currentStep.text;

    if (s.nextStep) {
      document.getElementById('hudNextStep').textContent = `${s.nextTargetWatts} W (${formatMMSS(s.nextStep.duration)})`;
    } else {
      document.getElementById('hudNextStep').textContent = 'Cíl tréninku 🏁';
    }
  }

  // Totals & Chart stats
  document.getElementById('hudSpeed').textContent = s.speedKmh.toFixed(1);
  document.getElementById('hudElapsed').textContent = formatMMSS(s.elapsedSec);
  document.getElementById('hudTotalRem').textContent = formatMMSS(Math.ceil(s.totalRemainingSec));
  document.getElementById('hudDist').textContent = `${s.distanceKm.toFixed(1)} km`;
  document.getElementById('hudAvgPower').textContent = `${s.avgPower} W`;
  document.getElementById('hudNP').textContent = `${s.np} W`;
  document.getElementById('hudTSS').textContent = s.tss.toFixed(1);
  const wPrimeEl = document.getElementById('hudWPrimePct');
  wPrimeEl.textContent = `${s.wPrimeBalPct} %`;
  wPrimeEl.className =
    s.wPrimeBalPct < 20
      ? 'text-rose-400'
      : s.wPrimeBalPct < 40
        ? 'text-amber-400'
        : 'text-emerald-400';

  updateStartPauseUI(s);
  updateControlModeUI(s);
  updateSimUI(s);
  updateStatusIndicators(s);
  proHudView.render(s);
  videoView.render(s);
  gpxView.render(s);
  updatePiP(s);
}

function drawChart(s) {
  if (!chartCanvas.width || !chartCanvas.height || s.steps.length === 0) return;
  const w = chartCanvas.width;
  const h = chartCanvas.height;
  const ctx = chartCtx;

  ctx.clearRect(0, 0, w, h);

  const biasScale = s.intensityBias / 100;

  // Find max power for Y scaling (accounts for live intensityBias)
  let maxW = s.ftp * 1.25;
  for (const step of s.steps) {
    maxW = Math.max(maxW, step.startWatts * biasScale * 1.15, step.endWatts * biasScale * 1.15);
  }

  const totalT = Math.max(1, s.totalDuration);
  const padTop = 8;
  const padBot = 4;
  const usableH = h - padTop - padBot;

  // Draw FTP dashed line
  const ftpY = h - padBot - (s.ftp / maxW) * usableH;
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(0, ftpY);
  ctx.lineTo(w, ftpY);
  ctx.stroke();
  ctx.setLineDash([]);

  // Draw workout blocks scaled by intensityBias
  let tAcc = 0;
  s.steps.forEach((step, idx) => {
    const scaledStart = step.startWatts * biasScale;
    const scaledEnd = step.endWatts * biasScale;
    const x1 = (tAcc / totalT) * w;
    const x2 = ((tAcc + step.duration) / totalT) * w;
    const y1 = h - padBot - (scaledStart / maxW) * usableH;
    const y2 = h - padBot - (scaledEnd / maxW) * usableH;

    const z = getZoneForWatts((scaledStart + scaledEnd) / 2, s.ftp);
    ctx.fillStyle = z.color;
    ctx.globalAlpha = idx === s.currentStepIdx ? 0.85 : 0.42;

    ctx.beginPath();
    ctx.moveTo(x1, h - padBot);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x2, h - padBot);
    ctx.closePath();
    ctx.fill();

    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(15,23,42,0.8)';
    ctx.lineWidth = 1;
    ctx.stroke();

    tAcc += step.duration;
  });

  // Draw recorded power curve
  if (s.records.length > 1) {
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    s.records.forEach((r, i) => {
      const powerVal = r.watts ?? r.power ?? 0;
      const x = (r.sec / totalT) * w;
      const y = h - padBot - (Math.min(maxW, powerVal) / maxW) * usableH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Draw recorded HR curve
    if (s.records.some((r) => r.hr > 0)) {
      ctx.strokeStyle = 'rgba(251, 113, 133, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let started = false;
      s.records.forEach((r) => {
        if (r.hr <= 0) return;
        const x = (r.sec / totalT) * w;
        const y = h - padBot - (Math.min(s.maxHr + 10, r.hr) / (s.maxHr + 10)) * usableH;
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.stroke();
    }
  }

  // Playhead
  const playX = Math.min(w, (s.elapsedSecExact / totalT) * w);
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(playX, 0);
  ctx.lineTo(playX, h);
  ctx.stroke();
}

function maybeDrawChart(s, { force = false } = {}) {
  const key = `${s.elapsedSec}|${s.intensityBias}|${s.currentStepIdx}|${s.totalDuration}|${s.records.length}|${viewMode}|${chartCanvas.width}x${chartCanvas.height}`;
  if (!force && key === lastChartDrawKey) return;
  lastChartDrawKey = key;
  drawChart(s);
}

/* =========================================================================
   SETTINGS, WORKOUTS & EXPORT ACTIONS
   ========================================================================= */
function applySavedSettings() {
  const cfg = loadSettings();
  document.getElementById('inpFtp').value = cfg.ftp;
  document.getElementById('inpCp').value = cfg.cp;
  document.getElementById('inpWPrime').value = cfg.wPrimeKJ.toFixed(1);
  document.getElementById('inpLthr').value = cfg.lthr;
  document.getElementById('inpMaxHr').value = cfg.maxHr;
  document.getElementById('inpRiderWeight').value = cfg.riderWeightKg;
  document.getElementById('inpSlopeRealism').value = cfg.gpxSlopeRealismPct;
  document.getElementById('inpAthleteId').value = cfg.athleteId;
  document.getElementById('inpApiKey').value = cfg.apiKey;
  document.getElementById('inpPreRamp').value = cfg.preRampSec;
  document.getElementById('inpHydration').value = cfg.hydrationReminderMin;
  document.getElementById('inpAutoPause').checked = cfg.autoPauseEnabled;
  document.getElementById('inpAntiSpiral').checked = cfg.antiSpiralEnabled !== false;

  const initialMode = cfg.audioMode || (cfg.voiceCoachEnabled === false ? 'beeps' : 'all');
  setAudioMode(initialMode);
  updateAudioModeUI(getAudioMode());
  engine.setAthleteConfig({
    ftp: cfg.ftp,
    cp: cfg.cp,
    wPrimeKJ: cfg.wPrimeKJ,
    lthr: cfg.lthr,
    maxHr: cfg.maxHr,
    riderWeightKg: cfg.riderWeightKg
  });
  engine.setTrainingConfig({
    preRampSec: cfg.preRampSec,
    autoPauseEnabled: cfg.autoPauseEnabled,
    antiSpiralEnabled: cfg.antiSpiralEnabled !== false,
    hydrationReminderMin: cfg.hydrationReminderMin,
    smoothWindow: cfg.smoothWindow,
    gpxSlopeRealismPct: cfg.gpxSlopeRealismPct
  });
  viewMode = cfg.viewMode;
}

function persistSettings() {
  const audioMode = getAudioMode();
  const cfg = saveSettings({
    ftp: document.getElementById('inpFtp').value,
    cp: document.getElementById('inpCp').value,
    wPrimeKJ: document.getElementById('inpWPrime').value,
    lthr: document.getElementById('inpLthr').value,
    maxHr: document.getElementById('inpMaxHr').value,
    riderWeightKg: document.getElementById('inpRiderWeight').value,
    gpxSlopeRealismPct: document.getElementById('inpSlopeRealism').value,
    athleteId: document.getElementById('inpAthleteId').value,
    apiKey: document.getElementById('inpApiKey').value,
    preRampSec: document.getElementById('inpPreRamp').value,
    hydrationReminderMin: document.getElementById('inpHydration').value,
    autoPauseEnabled: document.getElementById('inpAutoPause').checked,
    antiSpiralEnabled: document.getElementById('inpAntiSpiral').checked,
    voiceCoachEnabled: audioMode === 'all',
    audioMode,
    smoothWindow: engine.smoothWindow,
    viewMode
  });
  document.getElementById('inpPreRamp').value = cfg.preRampSec;
  document.getElementById('inpWPrime').value = cfg.wPrimeKJ.toFixed(1);
  document.getElementById('inpRiderWeight').value = cfg.riderWeightKg;
  document.getElementById('inpSlopeRealism').value = cfg.gpxSlopeRealismPct;
  updateAudioModeUI(cfg.audioMode);
  engine.setAthleteConfig({
    ftp: cfg.ftp,
    cp: cfg.cp,
    wPrimeKJ: cfg.wPrimeKJ,
    lthr: cfg.lthr,
    maxHr: cfg.maxHr,
    riderWeightKg: cfg.riderWeightKg
  });
  engine.setTrainingConfig({
    preRampSec: cfg.preRampSec,
    autoPauseEnabled: cfg.autoPauseEnabled,
    antiSpiralEnabled: cfg.antiSpiralEnabled !== false,
    hydrationReminderMin: cfg.hydrationReminderMin,
    gpxSlopeRealismPct: cfg.gpxSlopeRealismPct
  });
  return cfg;
}

async function handleFetchProfile() {
  const cfg = persistSettings();
  if (!cfg.apiKey) {
    showToast('Nejprve zadej API klíč v okně Tréninky (Intervals.icu).', 4000);
    return;
  }
  const btn = document.getElementById('btnFetchProfile');
  const prevText = btn.textContent;
  btn.textContent = 'Načítám...';
  btn.disabled = true;

  try {
    const profile = await fetchAthleteProfile(cfg.athleteId, cfg.apiKey);
    document.getElementById('inpFtp').value = profile.ftp;
    document.getElementById('inpCp').value = profile.cp;
    document.getElementById('inpWPrime').value = profile.wPrimeKJ.toFixed(1);
    document.getElementById('inpLthr').value = profile.lthr;
    document.getElementById('inpMaxHr').value = profile.maxHr;
    persistSettings();
    showToast(
      `Profil načten: FTP ${profile.ftp} W, CP ${profile.cp} W, W' ${profile.wPrimeKJ.toFixed(1)} kJ`,
      4500
    );
  } catch (err) {
    showToast(`Chyba načtení profilu: ${err.message}`, 4500);
  } finally {
    btn.textContent = prevText;
    btn.disabled = false;
  }
}

function setIntervalsRange(range) {
  intervalsRange = range;
  document.getElementById('btnRangeToday').className =
    range === 'today'
      ? 'px-2 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold'
      : 'px-2 py-1 rounded-lg bg-slate-800 text-slate-300 text-[11px] font-bold';
  document.getElementById('btnRangeWeek').className =
    range === 'week'
      ? 'px-2 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold'
      : 'px-2 py-1 rounded-lg bg-slate-800 text-slate-300 text-[11px] font-bold';
}

async function handleFetchIntervals() {
  const cfg = persistSettings();
  if (!cfg.apiKey) {
    showToast('Zadej prosím API klíč z Intervals.icu.');
    return;
  }

  const listEl = document.getElementById('intervalsList');
  listEl.innerHTML = '<div class="text-sky-400">Stahuji tréninky z Intervals.icu...</div>';

  try {
    const workouts = await fetchIntervalsWorkouts({
      athleteId: cfg.athleteId,
      apiKey: cfg.apiKey,
      range: intervalsRange
    });

    if (workouts.length === 0) {
      listEl.textContent = '';
      const emptyMsg = document.createElement('div');
      emptyMsg.className = 'text-amber-400';
      emptyMsg.textContent =
        'V tomto rozmezí nebyl nalezen žádný cyklistický strukturovaný trénink. Zkus přepnout na ±3 dny.';
      listEl.appendChild(emptyMsg);
      return;
    }

    listEl.textContent = '';
    workouts.forEach((w) => {
      const dateStr = (w.start_date_local || '').slice(0, 10);
      const durMin = Math.round((w.moving_time || w.workout_doc.duration || 0) / 60);
      const btn = document.createElement('button');
      btn.className =
        'w-full p-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 flex items-center justify-between text-left transition';

      const infoWrap = document.createElement('div');
      infoWrap.className = 'min-w-0 pr-2';
      const titleEl = document.createElement('div');
      titleEl.className = 'text-xs font-bold text-white truncate';
      titleEl.textContent = w.name || 'Trénink';
      const metaEl = document.createElement('div');
      metaEl.className = 'text-[11px] text-slate-400';
      metaEl.textContent = `${dateStr} • ${durMin} min`;
      infoWrap.append(titleEl, metaEl);

      const loadBadge = document.createElement('span');
      loadBadge.className = 'px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold shrink-0';
      loadBadge.textContent = 'Načíst';

      btn.append(infoWrap, loadBadge);
      btn.addEventListener('click', () => {
        const parsed = parseIntervalsWorkoutDoc(w.workout_doc, engine.ftp);
        if (parsed.length > 0) {
          engine.loadWorkout(w.name || 'Intervals.icu trénink', parsed);
          closeModal('modalWorkouts');
          showToast(`Načten trénink: ${w.name}`);
        } else {
          showToast('Nepodařilo se rozparsovat kroky tréninku.');
        }
      });
      listEl.appendChild(btn);
    });
  } catch (err) {
    listEl.textContent = '';
    const errEl = document.createElement('div');
    errEl.className = 'text-rose-400';
    errEl.textContent = `Chyba API: ${err.message}. Zkontroluj API klíč a Athlete ID.`;
    listEl.appendChild(errEl);
  }
}

function handleZwoUpload(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const fallbackName = file.name.replace(/\.zwo$/i, '');
      const { name, steps } = parseZwoXml(reader.result, engine.ftp, fallbackName);
      engine.loadWorkout(name, steps);
      closeModal('modalWorkouts');
      showToast(`Načten .ZWO: ${name}`);
    } catch (err) {
      showToast(`Chyba .ZWO: ${err.message}`);
    }
  };
  reader.readAsText(file);
  e.target.value = '';
}

function downloadBlob(content, mime, filename) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function exportData(format) {
  const s = engine.getState();
  if (s.records.length === 0) {
    showToast('Zatím nejsou zaznamenána žádná data k exportu.');
    return;
  }

  if (format === 'tcx') {
    const tcxXml = buildTcxXml(engine.exportSessionState());
    downloadBlob(tcxXml, 'application/vnd.garmin.tcx+xml;charset=utf-8;', buildTcxFilename(new Date()));
    showToast('Exportováno jako .TCX (včetně lapů)');
    return;
  }

  const safeName = s.workoutName.replace(/[^a-z0-9]/gi, '_').toLowerCase();
  const { content, mime, ext } = buildExportContent(format, s);
  downloadBlob(content, mime, `${safeName}_${formatDateYMD(new Date())}.${ext}`);
  showToast(`Exportováno jako .${ext.toUpperCase()}`);
}

function openSummaryModal() {
  const session = engine.exportSessionState();
  const snap = engine.getState();
  lastFinishedSummarySession = session;
  lastFinishedTcxXml = buildTcxXml(session);

  const summary = computeSessionSummary(session, snap);
  document.getElementById('summaryWorkoutTitle').textContent = summary.workoutName;
  document.getElementById('sumDuration').textContent = formatMMSS(summary.durationSec);
  document.getElementById('sumDistance').textContent = `${summary.distanceKm.toFixed(1)} km`;
  document.getElementById('sumPowerNp').textContent = `${summary.avgWatts} / ${summary.np} W`;
  document.getElementById('sumIfTss').textContent = `${summary.intensityFactor.toFixed(2)} • ${summary.tss.toFixed(1)}`;
  document.getElementById('sumHr').textContent =
    summary.avgHr > 0 ? `${summary.avgHr} / ${summary.maxHr}` : '-- / --';

  const efStr = summary.ef !== null ? summary.ef.toFixed(2) : '--';
  const decStr =
    summary.decouplingPct !== null ? `${summary.decouplingPct.toFixed(1)} %` : '<10m';
  document.getElementById('sumEfDec').textContent = `${efStr} / ${decStr}`;
  document.getElementById('sumMinWPrime').textContent = `${summary.minWPrimeBalKJ.toFixed(1)} kJ`;
  document.getElementById('sumEleGain').textContent = `+${summary.elevationGainM} m`;

  const tbody = document.getElementById('summaryLapsBody');
  tbody.textContent = '';
  summary.laps.forEach((lap) => {
    const tr = document.createElement('tr');

    const tdIdx = document.createElement('td');
    tdIdx.className = 'px-3 py-2 text-slate-400 font-bold';
    tdIdx.textContent = String(lap.lapIndex);

    const tdName = document.createElement('td');
    tdName.className = 'px-3 py-2 font-semibold text-white max-w-[160px] truncate';
    tdName.textContent = lap.name;

    const tdDur = document.createElement('td');
    tdDur.className = 'px-3 py-2';
    tdDur.textContent = formatMMSS(lap.durationSec);

    const tdPwr = document.createElement('td');
    tdPwr.className = 'px-3 py-2 text-sky-400 font-bold';
    tdPwr.appendChild(document.createTextNode(`${lap.avgWatts} / `));
    const targetSpan = document.createElement('span');
    targetSpan.className = 'text-amber-300';
    targetSpan.textContent = `${lap.targetWatts} W`;
    tdPwr.appendChild(targetSpan);

    const tdHr = document.createElement('td');
    tdHr.className = 'px-3 py-2 text-rose-400';
    tdHr.textContent = lap.avgHr > 0 ? `${lap.avgHr} bpm` : '--';

    tr.append(tdIdx, tdName, tdDur, tdPwr, tdHr);
    tbody.appendChild(tr);
  });

  const cfg = loadSettings();
  const btnUpload = document.getElementById('btnSummaryUploadIntervals');
  btnUpload.disabled = !(cfg.apiKey && cfg.athleteId !== undefined);
  btnUpload.textContent = 'Nahrát do Intervals.icu';

  const statusEl = document.getElementById('summaryUploadStatus');
  statusEl.classList.add('hidden');
  statusEl.textContent = '';

  openModal('modalSummary');
}

async function refreshRideHistoryUI() {
  const listEl = document.getElementById('historyList');
  if (!listEl) return;

  const items = await listRideHistory();
  listEl.textContent = '';

  if (items.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'text-slate-400';
    emptyEl.textContent =
      'Zatím žádné dokončené jízdy. Dokonči jízdu (min. 10 s) a uloží se sem automaticky.';
    listEl.appendChild(emptyEl);
    return;
  }

  const cfg = loadSettings();
  const canUpload = Boolean(cfg.apiKey && cfg.athleteId !== undefined);

  items.forEach((item) => {
    const row = document.createElement('div');
    row.className =
      'bg-slate-800/80 border border-slate-700 rounded-lg p-2.5 flex flex-wrap items-center justify-between gap-2';

    const info = document.createElement('div');
    info.className = 'min-w-0 flex-1';

    const title = document.createElement('div');
    title.className = 'font-bold text-white truncate';
    title.textContent = item.workoutName || 'Trénink';

    const meta = document.createElement('div');
    meta.className = 'text-slate-400';
    const dateLabel = item.finishedAtIso
      ? new Date(item.finishedAtIso).toLocaleString('cs-CZ', {
          dateStyle: 'short',
          timeStyle: 'short'
        })
      : '';
    meta.textContent = `${dateLabel} • ${formatMMSS(item.durationSec || 0)} • NP ${item.np || 0} W • TSS ${Number(item.tss || 0).toFixed(0)} • ${Number(item.distanceKm || 0).toFixed(1)} km`;

    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-1.5 flex-wrap';

    const btnTcx = document.createElement('button');
    btnTcx.type = 'button';
    btnTcx.className =
      'px-2.5 py-1.5 rounded bg-sky-700 hover:bg-sky-600 text-white font-bold transition';
    btnTcx.textContent = 'Stáhnout .TCX';
    btnTcx.addEventListener('click', () => {
      try {
        const xml = buildTcxXml(item.session);
        const dt = item.finishedAtIso ? new Date(item.finishedAtIso) : new Date();
        downloadBlob(xml, 'application/vnd.garmin.tcx+xml;charset=utf-8;', buildTcxFilename(dt));
        showToast('Historický soubor .TCX stažen');
      } catch (err) {
        showToast(`Chyba exportu: ${err.message}`);
      }
    });

    const btnUpload = document.createElement('button');
    btnUpload.type = 'button';
    btnUpload.className =
      'px-2.5 py-1.5 rounded bg-emerald-700 hover:bg-emerald-600 disabled:opacity-40 text-white font-bold transition';
    btnUpload.textContent = 'Intervals.icu';
    btnUpload.disabled = !canUpload;
    btnUpload.addEventListener('click', async () => {
      const latestCfg = loadSettings();
      btnUpload.disabled = true;
      btnUpload.textContent = 'Nahrávám...';
      try {
        const xml = buildTcxXml(item.session);
        const dt = item.finishedAtIso ? new Date(item.finishedAtIso) : new Date();
        const res = await uploadActivityToIntervals({
          athleteId: latestCfg.athleteId,
          apiKey: latestCfg.apiKey,
          tcxXml: xml,
          filename: buildTcxFilename(dt),
          name: item.workoutName || 'Garáž Cockpit jízda',
          description: 'Nahráno z archivu Garáž Cockpit'
        });
        btnUpload.textContent = 'Nahráno ✓';
        showToast(`Nahráno do Intervals.icu${res.id ? ` (ID: ${res.id})` : ''}`);
      } catch (err) {
        btnUpload.disabled = false;
        btnUpload.textContent = 'Intervals.icu';
        showToast(`Chyba nahrání: ${err.message}`);
      }
    });

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className =
      'px-2.5 py-1.5 rounded bg-slate-700 hover:bg-rose-700 text-slate-200 hover:text-white font-bold transition';
    btnDel.textContent = 'Smazat';
    btnDel.addEventListener('click', async () => {
      await deleteRideFromHistory(item.id);
      await refreshRideHistoryUI();
    });

    actions.append(btnTcx, btnUpload, btnDel);
    row.append(info, actions);
    listEl.appendChild(row);
  });
}

async function saveFinishedRideToHistory() {
  try {
    const session = engine.exportSessionState();
    const snap = engine.getState();
    const summary = computeSessionSummary(session, snap);
    const finishedAt = Date.now();
    await saveRideToHistory({
      id: `ride_${finishedAt}_${Math.random().toString(36).slice(2, 7)}`,
      finishedAt,
      finishedAtIso: new Date(finishedAt).toISOString(),
      workoutName: summary.workoutName || session.workoutName || 'Trénink',
      durationSec: summary.durationSec,
      distanceKm: summary.distanceKm,
      avgWatts: summary.avgWatts,
      np: summary.np,
      tss: summary.tss,
      avgHr: summary.avgHr,
      session
    });
    await refreshRideHistoryUI();
  } catch {
    // Non-fatal if IndexedDB quota or private browsing rejects history write
  }
}

/* =========================================================================
   EVENT WIRING: ENGINE <-> BLE <-> STORAGE <-> AUDIO <-> DOM
   ========================================================================= */
engine.addEventListener('state-change', (e) => {
  const s = e.detail;
  updateHUD(s);
  maybeDrawChart(s);

  // Crash recovery autosave every 5 seconds while ride is active
  if (s.status === 'RUNNING' || s.status === 'AUTO_PAUSED') {
    if (s.elapsedSec > 0 && s.elapsedSec - lastSavedSessionSec >= 5) {
      lastSavedSessionSec = s.elapsedSec;
      saveActiveSession(engine.exportSessionState());
    }
  }
});

engine.addEventListener('smoothing-change', () => {
  persistSettings();
});

engine.addEventListener('workout-loaded', (e) => {
  document.getElementById('headerWorkoutName').textContent = e.detail.name;
  maybeDrawChart(engine.getState(), { force: true });
});

engine.addEventListener('workout-reset', () => {
  ble.resetLastSentErg();
  ble.releaseWakeLock();
  document.getElementById('countdownOverlay').classList.add('hidden');
  lastSavedSessionSec = -1;
  if (!suppressSessionClear) {
    clearActiveSession();
  }
  maybeDrawChart(engine.getState(), { force: true });
});

engine.addEventListener('workout-start', (e) => {
  ensureAudio();
  ble.requestWakeLock();
  playBeep(880, 120);
  document.getElementById('recoveryBanner').classList.add('hidden');
  if (ble.hasControlChar) {
    if (!ble.hasControl) {
      ble.sendRequestControl();
    }
    ble.sendStartOrResume();
    ble.resetLastSentErg();
    if (e.detail.controlMode === 'SLOPE') {
      ble.setSimulationGrade(e.detail.slopePercent, { force: true });
    } else {
      ble.sendTargetPower(e.detail.targetWatts, { force: true });
    }
  }
});

engine.addEventListener('workout-pause', () => {
  ble.releaseWakeLock();
  if (ble.hasControlChar) {
    ble.sendPause();
  }
  if (engine.elapsedSec > 10) {
    saveActiveSession(engine.exportSessionState());
  }
});

engine.addEventListener('auto-pause', () => {
  playBeep(440, 200);
  speak('Auto pauza.', { priority: true });
  showToast('Auto-Pauza aktivní – začni šlapat pro pokračování');
  if (engine.elapsedSec > 10) {
    saveActiveSession(engine.exportSessionState());
  }
});

engine.addEventListener('auto-resume', () => {
  ble.requestWakeLock();
  playBeep(880, 150);
  speak('Pokračujeme.', { priority: true });
  showToast('Soft Resume – plynulý návrat odporu (4 s)');
});

engine.addEventListener('gpx-slope-override', () => {
  showToast('Sklon z GPX vypnut (ruční sklon)');
});

engine.addEventListener('erg-recovery', (e) => {
  if (e.detail?.active) {
    playBeep(520, 180);
    showToast('🛡️ ERG Recovery aktivní – roztoč nohy nad 65 RPM', 4000);
  } else {
    showToast('ERG Recovery ukončeno – plynulý návrat výkonu', 2500);
  }
});

engine.addEventListener('voice-cue', (e) => {
  if (e.detail?.kind === 'next-block') {
    speak(formatNextBlockAnnouncement(e.detail));
  }
});

engine.addEventListener('hydration-reminder', () => {
  playHydrationTone();
  speak('Čas se napít.');
  showToast('💧 Čas se napít!', 4000);
});

engine.addEventListener('workout-finish', () => {
  ble.releaseWakeLock();
  playBeep(1100, 400);
  speak('Trénink dokončen. Skvělá práce.', { priority: true });
  showToast('Trénink dokončen! Skvělá práce 🎉', 5000);
  if (ble.hasControlChar) {
    ble.sendStop();
  }
  if (engine.elapsedSec >= 10 || engine.records.length > 0) {
    if (engine.elapsedSec >= 10 || engine.records.length >= 10) {
      saveFinishedRideToHistory();
    }
    openSummaryModal();
  }
  lastSavedSessionSec = -1;
  clearActiveSession();
  document.getElementById('recoveryBanner').classList.add('hidden');
});

engine.addEventListener('target-power', (e) => {
  const { watts, force } = e.detail;
  if (force || ble.lastSentErgWatts === null || Math.abs(watts - ble.lastSentErgWatts) >= 2) {
    ble.sendTargetPower(watts, { force });
  }
});

engine.addEventListener('simulation-grade', (e) => {
  ble.setSimulationGrade(e.detail.gradePercent, { force: e.detail.force });
});

engine.addEventListener('countdown', (e) => {
  const { remaining } = e.detail;
  const cdOverlay = document.getElementById('countdownOverlay');
  const cdNum = document.getElementById('countdownNumber');
  if (remaining > 0) {
    playBeep(660, 110);
    cdOverlay.classList.remove('hidden');
    cdNum.textContent = remaining;
  } else {
    cdOverlay.classList.add('hidden');
  }
});

engine.addEventListener('interval-change', (e) => {
  playBeep(990, e.detail?.manual ? 140 : 220);
});

engine.addEventListener('simulator-change', (e) => {
  if (e.detail.enabled) {
    showToast('Simulátor zapnut – klikni na START pro test jízdy.');
  }
});

ble.addEventListener('log', (e) => logBle(e.detail.message));
ble.addEventListener('toast', (e) => showToast(e.detail.message, e.detail.duration));
ble.addEventListener('ftms-error', (e) => {
  const { statusText, desc } = e.detail || {};
  showToast(`Trenažér odmítl příkaz (${statusText || 'chyba'}: ${desc || 'FTMS'}). Zkontroluj, zda ho neřídí jiné zařízení.`, 4500);
});
ble.addEventListener('wakelock-change', (e) => updateWakeLockUI(e.detail.active));

ble.addEventListener('trainer-status', (e) => {
  const { connected, name, mode, unexpected, canReconnect, lastName } = e.detail;
  const reconnectBanner = document.getElementById('bleReconnectBanner');
  if (connected) {
    reconnectBanner.classList.add('hidden');
    if (engine.simEnabled) {
      engine.toggleSimulator();
    }
    if (engine.status === 'RUNNING' || engine.status === 'AUTO_PAUSED') {
      if (engine.controlMode === 'SLOPE') {
        ble.setSimulationGrade(engine.slopePercent, { force: true });
      } else if (engine.status === 'RUNNING') {
        ble.sendTargetPower(engine.getCurrentTargetWatts(), { force: true });
      }
    }
  } else {
    engine.ingestPowerSample(0);
    engine.ingestCadence(0);
    if (unexpected && canReconnect) {
      document.getElementById('bleReconnectText').textContent = `Spojení s ${lastName || 'trenažérem'} bylo přerušeno.`;
      document.getElementById('btnQuickReconnectTrainer').textContent = `Znovu připojit ${lastName || 'trenažér'}`;
      reconnectBanner.classList.remove('hidden');
    }
  }
  updateBleUI(connected, name, mode);
});

ble.addEventListener('hr-status', (e) => {
  const el = document.getElementById('hrStatusText');
  if (e.detail.connected) {
    el.textContent = `Připojeno: ${e.detail.name}`;
    el.classList.add('text-rose-400');
  } else {
    engine.ingestHeartRate(0);
    el.textContent = 'Nepřipojeno (hrudní pás / Garmin Broadcast)';
    el.classList.remove('text-rose-400');
  }
});

ble.addEventListener('bike-data', (e) => {
  const { cadence, power, heartRate } = e.detail;
  if (cadence !== null) engine.ingestCadence(cadence);
  if (power !== null) engine.ingestPowerSample(power);
  if (heartRate !== null && !ble.hasHrDevice) engine.ingestHeartRate(heartRate);
});

ble.addEventListener('power-data', (e) => {
  engine.ingestPowerSample(e.detail.power);
});

ble.addEventListener('hr-data', (e) => {
  engine.ingestHeartRate(e.detail.heartRate);
});

/* =========================================================================
   DOM LISTENERS
   ========================================================================= */
document.getElementById('btnViewRoad').addEventListener('click', () => setViewMode('road'));
document.getElementById('btnViewPro').addEventListener('click', () => setViewMode('pro'));
document.getElementById('btnViewVideo').addEventListener('click', () => setViewMode('video'));
document.getElementById('btnViewGpx').addEventListener('click', () => setViewMode('gpx'));

if ('documentPictureInPicture' in window) {
  const btnPiP = document.getElementById('btnPiP');
  btnPiP.classList.remove('hidden');
  btnPiP.addEventListener('click', togglePiPWindow);
}

document.getElementById('btnMute').addEventListener('click', () => {
  const mode = cycleAudioMode();
  updateAudioModeUI(mode);
  persistSettings();
  const labels = {
    all: 'Zvuky: Vše (pípání + hlas)',
    beeps: 'Zvuky: Jen pípání (bez hlasu)',
    mute: 'Zvuky: Ztlumeno'
  };
  showToast(labels[mode] || 'Zvuky aktualizovány');
});

document.getElementById('btnSimToggle').addEventListener('click', () => engine.toggleSimulator());
document.getElementById('btnSimCoast').addEventListener('click', () => engine.toggleSimCoast());
document.getElementById('btnSmooth').addEventListener('click', () => engine.cyclePowerSmoothing());

document.getElementById('btnStartPause').addEventListener('click', () => {
  ensureAudio();
  engine.toggleStartPause();
});
document.getElementById('btnPrevInterval').addEventListener('click', () => engine.prevInterval());
document.getElementById('btnNextInterval').addEventListener('click', () => engine.nextInterval());
document.getElementById('btnExtendBlock').addEventListener('click', () => {
  engine.extendCurrentBlock(300);
  maybeDrawChart(engine.getState(), { force: true });
  showToast('Aktuální blok prodloužen o +5 min');
});
document.getElementById('btnControlMode').addEventListener('click', () => {
  engine.toggleControlMode();
  showToast(
    engine.controlMode === 'SLOPE'
      ? `Režim SLOPE (${engine.slopePercent.toFixed(1)} %)`
      : 'Režim ERG aktivní'
  );
});

document.querySelectorAll('[data-bias]').forEach((btn) => {
  btn.addEventListener('click', () => {
    engine.adjustBias(Number(btn.dataset.bias));
    maybeDrawChart(engine.getState(), { force: true });
  });
});

document.querySelectorAll('[data-slope]').forEach((btn) => {
  btn.addEventListener('click', () => engine.adjustSlope(Number(btn.dataset.slope)));
});

document.querySelectorAll('[data-export]').forEach((btn) => {
  btn.addEventListener('click', () => exportData(btn.dataset.export));
});

document.querySelectorAll('[data-open-modal]').forEach((btn) => {
  btn.addEventListener('click', () => openModal(btn.dataset.openModal));
});

document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
});

document.getElementById('btnConfirmReset').addEventListener('click', () => {
  engine.resetWorkout();
  closeModal('modalReset');
  showToast('Trénink byl resetován.');
});

document.getElementById('btnFinishWorkout').addEventListener('click', () => {
  if (engine.elapsedSec < 10 && engine.records.length === 0) {
    showToast('Odjeď alespoň 10 s pro uložení souhrnu.');
    return;
  }
  engine.finishWorkoutEarly();
});

document.getElementById('btnShortcutsHelp').addEventListener('click', () => {
  openModal('modalShortcuts');
});

document.getElementById('btnSummaryDownloadTcx').addEventListener('click', () => {
  if (!lastFinishedTcxXml) return;
  downloadBlob(
    lastFinishedTcxXml,
    'application/vnd.garmin.tcx+xml;charset=utf-8;',
    buildTcxFilename(new Date())
  );
  showToast('Soubor .TCX stažen');
});

document.getElementById('btnSummaryUploadIntervals').addEventListener('click', async () => {
  if (!lastFinishedTcxXml || !lastFinishedSummarySession) return;
  const cfg = loadSettings();
  const btn = document.getElementById('btnSummaryUploadIntervals');
  const statusEl = document.getElementById('summaryUploadStatus');
  btn.disabled = true;
  btn.textContent = 'Nahrávám...';
  statusEl.className = 'text-xs font-bold text-sky-400';
  statusEl.textContent = 'Nahrávám aktivitu do Intervals.icu...';

  try {
    const res = await uploadActivityToIntervals({
      athleteId: cfg.athleteId,
      apiKey: cfg.apiKey,
      tcxXml: lastFinishedTcxXml,
      filename: buildTcxFilename(new Date()),
      name: lastFinishedSummarySession.workoutName,
      description: 'Nahráno z Garáž Cockpit'
    });
    statusEl.className = 'text-xs font-bold text-emerald-400';
    statusEl.textContent = `Úspěšně nahráno do Intervals.icu${res.id ? ` (ID: ${res.id})` : ''}.`;
    btn.textContent = 'Nahráno ✓';
  } catch (err) {
    statusEl.className = 'text-xs font-bold text-rose-400';
    statusEl.textContent = err.message;
    btn.disabled = false;
    btn.textContent = 'Nahrát do Intervals.icu';
  }
});

document.getElementById('btnSummaryCloseClear').addEventListener('click', async () => {
  closeModal('modalSummary');
  lastFinishedSummarySession = null;
  lastFinishedTcxXml = '';
  await clearActiveSession();
  engine.resetWorkout();
  showToast('Kokpit připraven na další jízdu.');
});

attachKeyboardControls({
  getControlMode: () => engine.controlMode,
  isBlocked: () => {
    const blockingModals = ['modalWorkouts', 'modalSensors', 'modalReset', 'modalSummary'];
    return blockingModals.some((id) => !document.getElementById(id).classList.contains('hidden'));
  },
  onAction: (action) => {
    const viewLabels = { road: 'Silnice', pro: 'Pro HUD', video: 'Video', gpx: '3D GPX' };
    switch (action) {
      case 'TOGGLE_PLAY_PAUSE':
        ensureAudio();
        engine.toggleStartPause();
        showTopToast(engine.isRunning ? '▶ Trénink spuštěn' : '⏸ Pauza');
        break;
      case 'BIAS_UP_1':
        engine.adjustBias(1);
        showTopToast(`Bias: ${engine.intensityBias} %`);
        break;
      case 'BIAS_UP_5':
        engine.adjustBias(5);
        showTopToast(`Bias: ${engine.intensityBias} %`);
        break;
      case 'BIAS_DOWN_1':
        engine.adjustBias(-1);
        showTopToast(`Bias: ${engine.intensityBias} %`);
        break;
      case 'BIAS_DOWN_5':
        engine.adjustBias(-5);
        showTopToast(`Bias: ${engine.intensityBias} %`);
        break;
      case 'SLOPE_UP':
        engine.adjustSlope(0.5);
        showTopToast(`Sklon: ${engine.slopePercent >= 0 ? '+' : ''}${engine.slopePercent.toFixed(1)} %`);
        break;
      case 'SLOPE_DOWN':
        engine.adjustSlope(-0.5);
        showTopToast(`Sklon: ${engine.slopePercent >= 0 ? '+' : ''}${engine.slopePercent.toFixed(1)} %`);
        break;
      case 'SKIP_NEXT':
        engine.nextInterval();
        showTopToast('⏭ Další interval');
        break;
      case 'TOGGLE_MODE':
        engine.toggleControlMode();
        showTopToast(
          engine.controlMode === 'SLOPE'
            ? `Režim: SLOPE ${engine.slopePercent.toFixed(1)} %`
            : 'Režim: ERG'
        );
        break;
      case 'CYCLE_VIEW': {
        const order = ['road', 'pro', 'video', 'gpx'];
        const next = order[(order.indexOf(viewMode) + 1) % order.length];
        setViewMode(next);
        showTopToast(`Pohled: ${viewLabels[next]}`);
        break;
      }
      case 'EXTEND_BLOCK':
        engine.extendCurrentBlock(300);
        showTopToast('⏱ Blok prodloužen +5 min');
        break;
      case 'TOGGLE_SHORTCUTS_HELP': {
        const el = document.getElementById('modalShortcuts');
        el.classList.toggle('hidden');
        break;
      }
    }
  }
});

document.getElementById('btnRecoverSession').addEventListener('click', () => {
  if (!pendingRecoverySession) return;
  engine.restoreSessionState(pendingRecoverySession);
  document.getElementById('inpFtp').value = engine.ftp;
  document.getElementById('inpCp').value = engine.cp;
  document.getElementById('inpWPrime').value = engine.wPrimeKJ.toFixed(1);
  document.getElementById('inpLthr').value = engine.lthr;
  document.getElementById('inpMaxHr').value = engine.maxHr;
  document.getElementById('inpRiderWeight').value = engine.riderWeightKg;
  gpxView.syncRoute(engine.getState());
  lastSavedSessionSec = Math.floor(engine.elapsedSec);
  pendingRecoverySession = null;
  document.getElementById('recoveryBanner').classList.add('hidden');
  showToast('Trénink obnoven – klikni na POKRAČOVAT');
});

document.getElementById('btnDiscardSession').addEventListener('click', async () => {
  pendingRecoverySession = null;
  document.getElementById('recoveryBanner').classList.add('hidden');
  await clearActiveSession();
  showToast('Uložený záznam zahozen.');
});

document.getElementById('btnQuickReconnectTrainer').addEventListener('click', async () => {
  const btn = document.getElementById('btnQuickReconnectTrainer');
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Připojuji...';
  const ok = await ble.reconnectTrainer();
  btn.disabled = false;
  if (!ok) {
    btn.textContent = prevText;
  }
});

document.getElementById('btnDismissReconnect').addEventListener('click', () => {
  document.getElementById('bleReconnectBanner').classList.add('hidden');
});

document.querySelectorAll('[data-intervals-range]').forEach((btn) => {
  btn.addEventListener('click', () => setIntervalsRange(btn.dataset.intervalsRange));
});

document.getElementById('btnFetchIntervals').addEventListener('click', handleFetchIntervals);
document.getElementById('btnFetchProfile').addEventListener('click', handleFetchProfile);

document.querySelectorAll('[data-template]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const { name, steps } = buildTemplateWorkout(btn.dataset.template, engine.ftp);
    engine.loadWorkout(name, steps);
    closeModal('modalWorkouts');
  });
});

document.getElementById('inpZwoFile').addEventListener('change', handleZwoUpload);

document.getElementById('btnConnectTrainer').addEventListener('click', () => ble.connectTrainer());
document.getElementById('btnConnectTrainerAll').addEventListener('click', () => ble.connectTrainer({ acceptAll: true }));
document.getElementById('btnDisconnectTrainer').addEventListener('click', () => ble.disconnectTrainer());
document.getElementById('btnConnectHR').addEventListener('click', () => ble.connectHR());
document.getElementById('btnCopyBleLog').addEventListener('click', copyBleLog);
document.getElementById('btnClearBleLog').addEventListener('click', clearBleLog);

document.getElementById('inpVoiceCoach').addEventListener('change', (e) => {
  if (e.target.checked) {
    setVoiceCoachEnabled(true);
  } else if (getAudioMode() === 'all') {
    setVoiceCoachEnabled(false);
  }
  updateAudioModeUI(getAudioMode());
  persistSettings();
});

['inpFtp', 'inpCp', 'inpWPrime', 'inpLthr', 'inpMaxHr', 'inpRiderWeight', 'inpSlopeRealism', 'inpAthleteId', 'inpApiKey', 'inpPreRamp', 'inpHydration', 'inpAutoPause', 'inpAntiSpiral'].forEach(
  (id) => {
    document.getElementById(id).addEventListener('change', persistSettings);
  }
);

document.addEventListener('visibilitychange', () => {
  if (
    document.visibilityState === 'visible' &&
    (engine.status === 'RUNNING' || engine.status === 'AUTO_PAUSED')
  ) {
    ble.requestWakeLock();
  } else if (
    document.visibilityState === 'hidden' &&
    (engine.status === 'RUNNING' || engine.status === 'AUTO_PAUSED') &&
    engine.elapsedSec > 10
  ) {
    saveActiveSession(engine.exportSessionState());
  }
});

window.addEventListener('pagehide', () => {
  if (
    (engine.status === 'RUNNING' || engine.status === 'AUTO_PAUSED') &&
    engine.elapsedSec > 10
  ) {
    saveActiveSession(engine.exportSessionState());
  }
  videoView.destroy();
});

window.addEventListener('beforeunload', () => {
  videoView.destroy();
});

window.addEventListener('resize', () => {
  resizeCanvases();
  if (viewMode === 'gpx') {
    gpxView.resize();
  }
  maybeDrawChart(engine.getState(), { force: true });
});

/* =========================================================================
   BOOTSTRAP
   ========================================================================= */
async function bootstrap() {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  applySavedSettings();
  const savedSession = await loadActiveSession();

  suppressSessionClear = true;
  const { name, steps } = buildTemplateWorkout('z2', engine.ftp);
  engine.loadWorkout(name, steps);
  suppressSessionClear = false;

  setViewMode(viewMode, { persist: false });
  resizeCanvases();
  maybeDrawChart(engine.getState(), { force: true });
  engine.startClock();

  if (isRecoverableSession(savedSession)) {
    pendingRecoverySession = savedSession;
    const elapsedStr = formatMMSS(savedSession.elapsedSec);
    document.getElementById('recoveryText').textContent =
      `${savedSession.workoutName || 'Trénink'} • ${elapsedStr}`;
    document.getElementById('btnRecoverSession').textContent = `Obnovit trénink (${elapsedStr})`;
    document.getElementById('recoveryBanner').classList.remove('hidden');
  }
}

if (document.readyState === 'complete') {
  bootstrap();
} else {
  window.addEventListener('load', bootstrap);
}
