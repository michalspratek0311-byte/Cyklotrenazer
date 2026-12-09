import { ensureAudio, playBeep, toggleMute as toggleAudioMute } from './audio.js';
import { BleFtmsController } from './ble-ftms.js';
import {
  buildTemplateWorkout,
  fetchIntervalsWorkouts,
  formatDateYMD,
  loadSettings,
  parseIntervalsWorkoutDoc,
  parseZwoXml,
  saveSettings
} from './intervals.js';
import {
  WorkoutEngine,
  buildExportContent,
  formatMMSS,
  getZoneForWatts
} from './engine.js';
import { createRoad25DView } from './views/road25d.js';

const engine = new WorkoutEngine();
const ble = new BleFtmsController();
const roadCanvas = document.getElementById('roadCanvas');
const roadView = createRoad25DView(roadCanvas);
const chartCanvas = document.getElementById('chartCanvas');
const chartCtx = chartCanvas.getContext('2d');

let viewMode = 'road'; // 'road' | 'pro'
let intervalsRange = 'today';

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

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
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

function resizeCanvases() {
  const roadSec = document.getElementById('roadSection');
  if (!roadSec.classList.contains('hidden')) {
    roadView.resize(roadSec.clientWidth, roadSec.clientHeight);
  }
  const chartCont = document.getElementById('chartContainer');
  chartCanvas.width = chartCont.clientWidth;
  chartCanvas.height = chartCont.clientHeight;
}

function setViewMode(mode) {
  viewMode = mode;
  roadView.setActive(mode === 'road');
  const roadSec = document.getElementById('roadSection');
  const chartCont = document.getElementById('chartContainer');
  const btnRoad = document.getElementById('btnViewRoad');
  const btnPro = document.getElementById('btnViewPro');

  if (mode === 'road') {
    roadSec.classList.remove('hidden');
    chartCont.classList.remove('h-48', 'sm:h-64');
    chartCont.classList.add('h-28', 'sm:h-36');
    btnRoad.classList.add('bg-sky-600', 'text-white');
    btnRoad.classList.remove('text-slate-300');
    btnPro.classList.remove('bg-sky-600', 'text-white');
    btnPro.classList.add('text-slate-300');
  } else {
    roadSec.classList.add('hidden');
    chartCont.classList.remove('h-28', 'sm:h-36');
    chartCont.classList.add('h-48', 'sm:h-64');
    btnPro.classList.add('bg-sky-600', 'text-white');
    btnPro.classList.remove('text-slate-300');
    btnRoad.classList.remove('bg-sky-600', 'text-white');
    btnRoad.classList.add('text-slate-300');
  }
  setTimeout(() => {
    resizeCanvases();
    drawChart(engine.getState());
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
  if (s.isRunning) {
    btn.classList.remove('bg-emerald-600', 'hover:bg-emerald-500');
    btn.classList.add('bg-amber-600', 'hover:bg-amber-500');
    icon.textContent = '⏸';
    txt.textContent = 'PAUZA';
  } else {
    btn.classList.add('bg-emerald-600', 'hover:bg-emerald-500');
    btn.classList.remove('bg-amber-600', 'hover:bg-amber-500');
    icon.textContent = '▶';
    txt.textContent = s.elapsedSec > 0 ? 'POKRAČOVAT' : 'START';
  }
}

function updateErgModeUI(s) {
  const btn = document.getElementById('btnErgFree');
  const ergCtrl = document.getElementById('ergBiasControls');
  const freeCtrl = document.getElementById('freeWattsControls');
  const label = document.getElementById('targetModeLabel');

  if (s.ergMode) {
    btn.textContent = 'Režim: ERG';
    label.textContent = 'Cíl ERG';
    ergCtrl.classList.remove('hidden');
    freeCtrl.classList.add('hidden');
    freeCtrl.classList.remove('grid');
  } else {
    btn.textContent = 'Režim: Volná (Manuál)';
    label.textContent = 'Manuální W';
    ergCtrl.classList.add('hidden');
    freeCtrl.classList.remove('hidden');
    freeCtrl.classList.add('grid');
  }
}

function updateSimUI(enabled) {
  const btn = document.getElementById('btnSimToggle');
  if (enabled) {
    btn.textContent = 'Sim: ZAP';
    btn.classList.remove('bg-slate-800', 'text-amber-400');
    btn.classList.add('bg-amber-500', 'text-slate-950');
  } else {
    btn.textContent = 'Sim: VYP';
    btn.classList.add('bg-slate-800', 'text-amber-400');
    btn.classList.remove('bg-amber-500', 'text-slate-950');
  }
}

/* =========================================================================
   HUD & PROFILE CHART RENDERING
   ========================================================================= */
function updateHUD(s) {
  const ftpPct = Math.round((s.displayPower / s.ftp) * 100);

  // Power & Zone
  document.getElementById('hudPower').textContent = s.displayPower;
  document.getElementById('hudFtpPct').textContent = `${ftpPct} % FTP`;
  document.getElementById('hudZoneLabel').textContent = s.zone.name;
  document.getElementById('hudZoneLabel').style.color = s.zone.color;
  document.getElementById('powerZoneBar').style.backgroundColor = s.zone.color;
  document.getElementById('zoneDot').style.backgroundColor = s.zone.color;
  document.getElementById('btnSmooth').textContent = `${s.smoothWindow}s průměr`;

  // Target & Deviation
  document.getElementById('hudTargetPower').textContent = s.targetWatts;
  document.getElementById('hudBiasBadge').textContent = `${s.ergBiasPct} %`;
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
    s.hr > 0 ? `${Math.round((s.hr / s.maxHr) * 100)} % max` : 'BPM';

  // Interval & Next Step
  if (s.currentStep) {
    document.getElementById('hudIntervalRem').textContent = formatMMSS(s.stepRemainingSec);
    document.getElementById('hudStepCounter').textContent = `${s.currentStepIdx + 1} / ${s.steps.length}`;
    document.getElementById('roadStepText').textContent = s.currentStep.text;

    if (s.nextStep) {
      document.getElementById('hudNextStep').textContent = `${s.nextTargetWatts} W (${formatMMSS(s.nextStep.duration)})`;
    } else {
      document.getElementById('hudNextStep').textContent = 'Cíl tréninku 🏁';
    }
  }

  // Totals
  document.getElementById('hudSpeed').textContent = s.speedKmh.toFixed(1);
  document.getElementById('hudElapsed').textContent = formatMMSS(s.elapsedSec);
  document.getElementById('hudTotalRem').textContent = formatMMSS(s.totalRemainingSec);
  document.getElementById('hudDist').textContent = `${s.distanceKm.toFixed(1)} km`;
  document.getElementById('hudAvgPower').textContent = `${s.avgPower} W`;
  document.getElementById('hudNP').textContent = `${s.np} W`;

  updateStartPauseUI(s);
  updateErgModeUI(s);
}

function drawChart(s) {
  if (!chartCanvas.width || !chartCanvas.height || s.steps.length === 0) return;
  const w = chartCanvas.width;
  const h = chartCanvas.height;
  const ctx = chartCtx;

  ctx.clearRect(0, 0, w, h);

  // Find max power for Y scaling
  let maxW = s.ftp * 1.25;
  for (const step of s.steps) {
    maxW = Math.max(maxW, step.startWatts * 1.15, step.endWatts * 1.15);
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

  // Draw workout blocks
  let tAcc = 0;
  s.steps.forEach((step, idx) => {
    const x1 = (tAcc / totalT) * w;
    const x2 = ((tAcc + step.duration) / totalT) * w;
    const y1 = h - padBot - (((step.startWatts * s.ergBiasPct) / 100) / maxW) * usableH;
    const y2 = h - padBot - (((step.endWatts * s.ergBiasPct) / 100) / maxW) * usableH;

    const z = getZoneForWatts((step.startWatts + step.endWatts) / 2, s.ftp);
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
      const x = (r.sec / totalT) * w;
      const y = h - padBot - (Math.min(maxW, r.power) / maxW) * usableH;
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
  const playX = Math.min(w, (s.elapsedSec / totalT) * w);
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(playX, 0);
  ctx.lineTo(playX, h);
  ctx.stroke();
}

/* =========================================================================
   SETTINGS, WORKOUTS & EXPORT ACTIONS
   ========================================================================= */
function applySavedSettings() {
  const cfg = loadSettings();
  document.getElementById('inpFtp').value = cfg.ftp;
  document.getElementById('inpMaxHr').value = cfg.maxHr;
  document.getElementById('inpAthleteId').value = cfg.athleteId;
  document.getElementById('inpApiKey').value = cfg.apiKey;
  engine.setAthleteConfig({ ftp: cfg.ftp, maxHr: cfg.maxHr });
}

function persistSettings() {
  const cfg = saveSettings({
    ftp: document.getElementById('inpFtp').value,
    maxHr: document.getElementById('inpMaxHr').value,
    athleteId: document.getElementById('inpAthleteId').value,
    apiKey: document.getElementById('inpApiKey').value
  });
  engine.setAthleteConfig({ ftp: cfg.ftp, maxHr: cfg.maxHr });
  return cfg;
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
      listEl.innerHTML =
        '<div class="text-amber-400">V tomto rozmezí nebyl nalezen žádný strukturovaný trénink. Zkus přepnout na ±3 dny.</div>';
      return;
    }

    listEl.innerHTML = '';
    workouts.forEach((w) => {
      const dateStr = (w.start_date_local || '').slice(0, 10);
      const durMin = Math.round((w.moving_time || w.workout_doc.duration || 0) / 60);
      const btn = document.createElement('button');
      btn.className =
        'w-full p-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 flex items-center justify-between text-left transition';
      btn.innerHTML = `
        <div class="min-w-0 pr-2">
          <div class="text-xs font-bold text-white truncate">${w.name || 'Trénink'}</div>
          <div class="text-[11px] text-slate-400">${dateStr} • ${durMin} min</div>
        </div>
        <span class="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold shrink-0">Načíst</span>
      `;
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
    listEl.innerHTML = `<div class="text-rose-400">Chyba API: ${err.message}. Zkontroluj API klíč a Athlete ID.</div>`;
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

function exportData(format) {
  const s = engine.getState();
  if (s.records.length === 0) {
    showToast('Zatím nejsou zaznamenána žádná data k exportu.');
    return;
  }

  const safeName = s.workoutName.replace(/[^a-z0-9]/gi, '_').toLowerCase();
  const { content, mime, ext } = buildExportContent(format, s);

  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}_${formatDateYMD(new Date())}.${ext}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`Exportováno jako .${ext.toUpperCase()}`);
}

/* =========================================================================
   EVENT WIRING: ENGINE <-> BLE <-> AUDIO <-> DOM
   ========================================================================= */
engine.addEventListener('state-change', (e) => {
  updateHUD(e.detail);
  drawChart(e.detail);
});

engine.addEventListener('workout-loaded', (e) => {
  document.getElementById('headerWorkoutName').textContent = e.detail.name;
});

engine.addEventListener('workout-reset', () => {
  ble.resetLastSentErg();
  ble.releaseWakeLock();
  document.getElementById('countdownOverlay').classList.add('hidden');
});

engine.addEventListener('workout-start', (e) => {
  ensureAudio();
  ble.requestWakeLock();
  playBeep(880, 120);
  if (ble.hasControlChar) {
    ble.sendStartOrResume();
    ble.resetLastSentErg();
    ble.sendTargetPower(e.detail.targetWatts, { force: true });
  }
});

engine.addEventListener('workout-pause', () => {
  ble.releaseWakeLock();
  if (ble.hasControlChar) {
    ble.sendPause();
  }
});

engine.addEventListener('workout-finish', () => {
  ble.releaseWakeLock();
  playBeep(1100, 400);
  showToast('Trénink dokončen! Skvělá práce 🎉', 5000);
  if (ble.hasControlChar) {
    ble.sendStop();
  }
});

engine.addEventListener('target-power', (e) => {
  const { watts, force } = e.detail;
  if (force || ble.lastSentErgWatts === null || Math.abs(watts - ble.lastSentErgWatts) >= 2) {
    ble.sendTargetPower(watts, { force });
  }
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
  updateSimUI(e.detail.enabled);
  if (e.detail.enabled) {
    showToast('Simulátor zapnut – klikni na START pro test jízdy.');
  }
});

ble.addEventListener('log', (e) => logBle(e.detail.message));
ble.addEventListener('toast', (e) => showToast(e.detail.message, e.detail.duration));
ble.addEventListener('wakelock-change', (e) => updateWakeLockUI(e.detail.active));

ble.addEventListener('trainer-status', (e) => {
  const { connected, name, mode } = e.detail;
  if (connected && engine.simEnabled) {
    engine.toggleSimulator();
  }
  updateBleUI(connected, name, mode);
});

ble.addEventListener('hr-status', (e) => {
  if (e.detail.connected) {
    const el = document.getElementById('hrStatusText');
    el.textContent = `Připojeno: ${e.detail.name}`;
    el.classList.add('text-rose-400');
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

document.getElementById('btnMute').addEventListener('click', () => {
  const muted = toggleAudioMute();
  document.getElementById('btnMute').textContent = muted ? '🔇' : '🔊';
  showToast(muted ? 'Zvuky ztlumeny' : 'Zvuky zapnuty');
});

document.getElementById('btnSimToggle').addEventListener('click', () => engine.toggleSimulator());
document.getElementById('btnSmooth').addEventListener('click', () => engine.cyclePowerSmoothing());

document.getElementById('btnStartPause').addEventListener('click', () => {
  ensureAudio();
  engine.toggleStartPause();
});
document.getElementById('btnPrevInterval').addEventListener('click', () => engine.prevInterval());
document.getElementById('btnNextInterval').addEventListener('click', () => engine.nextInterval());
document.getElementById('btnErgFree').addEventListener('click', () => engine.toggleErgMode());

document.querySelectorAll('[data-bias]').forEach((btn) => {
  btn.addEventListener('click', () => engine.adjustBias(Number(btn.dataset.bias)));
});

document.querySelectorAll('[data-free-watts]').forEach((btn) => {
  btn.addEventListener('click', () => engine.adjustFreeWatts(Number(btn.dataset.freeWatts)));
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

document.querySelectorAll('[data-intervals-range]').forEach((btn) => {
  btn.addEventListener('click', () => setIntervalsRange(btn.dataset.intervalsRange));
});

document.getElementById('btnFetchIntervals').addEventListener('click', handleFetchIntervals);

document.querySelectorAll('[data-template]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const { name, steps } = buildTemplateWorkout(btn.dataset.template, engine.ftp);
    engine.loadWorkout(name, steps);
    closeModal('modalWorkouts');
  });
});

document.getElementById('inpZwoFile').addEventListener('change', handleZwoUpload);

document.getElementById('btnConnectTrainer').addEventListener('click', () => ble.connectTrainer());
document.getElementById('btnDisconnectTrainer').addEventListener('click', () => ble.disconnectTrainer());
document.getElementById('btnConnectHR').addEventListener('click', () => ble.connectHR());
document.getElementById('btnClearBleLog').addEventListener('click', clearBleLog);

document.getElementById('inpFtp').addEventListener('change', persistSettings);
document.getElementById('inpMaxHr').addEventListener('change', persistSettings);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && engine.isRunning) {
    ble.requestWakeLock();
  }
});

window.addEventListener('resize', () => {
  resizeCanvases();
  drawChart(engine.getState());
});

/* =========================================================================
   BOOTSTRAP
   ========================================================================= */
function bootstrap() {
  applySavedSettings();
  const { name, steps } = buildTemplateWorkout('z2', engine.ftp);
  engine.loadWorkout(name, steps);
  resizeCanvases();
  drawChart(engine.getState());
  engine.startClock();
  roadView.start(() => engine.getState());
}

if (document.readyState === 'complete') {
  bootstrap();
} else {
  window.addEventListener('load', bootstrap);
}
