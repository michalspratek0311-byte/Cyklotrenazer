import { formatMMSS } from '../engine.js';

/**
 * High-contrast, zero-animation Pro Data HUD view optimized for intense intervals.
 * Receives only the engine state snapshot.
 * @param {HTMLElement} container
 * @param {{ onCycleSmooth: Function, onAdjustBias: Function, onAdjustSlope: Function }} handlers
 */
export function createProHudView(container, handlers = {}) {
  container.innerHTML = `
    <div class="space-y-2.5">
      <!-- HERO PRIMARY METRICS -->
      <div class="grid grid-cols-1 md:grid-cols-3 gap-2.5">
        <!-- 1. Smoothed Power -->
        <div class="relative overflow-hidden rounded-2xl bg-slate-900 border border-slate-800 p-4 flex flex-col justify-between shadow-lg">
          <div id="proZoneBar" class="absolute top-0 left-0 right-0 h-2 bg-slate-500"></div>
          <div class="flex items-center justify-between gap-2 mt-0.5">
            <span class="text-xs font-extrabold uppercase tracking-wider text-slate-400">Výkon</span>
            <button id="proBtnSmooth" class="min-h-[56px] min-w-[56px] px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-extrabold text-sky-400">
              3s průměr
            </button>
          </div>
          <div class="my-2 flex items-baseline gap-2">
            <span id="proHudPower" class="text-6xl sm:text-7xl font-black tracking-tight text-white tabular-nums leading-none">0</span>
            <span class="text-lg font-bold text-slate-400">W</span>
          </div>
          <div class="flex items-center justify-between text-sm font-bold">
            <span id="proHudFtpPct" class="text-slate-300 tabular-nums">0 % FTP</span>
            <span id="proHudZoneLabel" class="px-2.5 py-0.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-extrabold">Z1 Regenerace</span>
          </div>
        </div>

        <!-- 2. Target ERG / Slope & Live Bias -->
        <div class="rounded-2xl bg-slate-900 border border-slate-800 p-4 flex flex-col justify-between shadow-lg">
          <div class="flex items-center justify-between gap-2">
            <span id="proTargetLabel" class="text-xs font-extrabold uppercase tracking-wider text-amber-400">Cíl ERG</span>
            <span id="proHudBiasBadge" class="text-xs font-extrabold text-slate-200 bg-slate-800 px-2.5 py-1 rounded-lg tabular-nums">100 %</span>
          </div>
          <div class="my-2 flex items-baseline justify-between gap-2">
            <div class="flex items-baseline gap-1.5">
              <span id="proHudTargetMain" class="text-5xl sm:text-6xl font-black tracking-tight text-amber-400 tabular-nums leading-none">150</span>
              <span id="proHudTargetUnit" class="text-lg font-bold text-slate-400">W</span>
            </div>
            <div class="text-right">
              <div id="proHudDeviation" class="text-sm font-extrabold tabular-nums px-2 py-0.5 rounded bg-slate-800 text-slate-300">±0 W</div>
              <div id="proHudSlopeRef" class="hidden text-[11px] font-bold text-slate-400 mt-1 tabular-nums">Ref: 150 W</div>
            </div>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5 mt-1">
            <button data-pro-bias="-5" class="min-h-[56px] min-w-[56px] rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-xs font-extrabold text-slate-200 border border-slate-700">-5%</button>
            <button data-pro-bias="-1" class="min-h-[56px] min-w-[56px] rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-xs font-extrabold text-slate-200 border border-slate-700">-1%</button>
            <button data-pro-bias="1" class="min-h-[56px] min-w-[56px] rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-xs font-extrabold text-slate-200 border border-slate-700">+1%</button>
            <button data-pro-bias="5" class="min-h-[56px] min-w-[56px] rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-xs font-extrabold text-slate-200 border border-slate-700">+5%</button>
          </div>
          <div id="proSlopeControls" class="hidden grid-cols-2 sm:grid-cols-3 gap-1.5 mt-1.5 items-center">
            <button data-pro-slope="-0.5" class="min-h-[56px] min-w-[56px] rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-xs font-extrabold text-sky-300 border border-slate-700">-0.5 %</button>
            <div id="proHudSlopeVal" class="col-span-2 sm:col-span-1 order-first sm:order-none text-center text-sm font-black text-sky-400 tabular-nums">+2.0 %</div>
            <button data-pro-slope="0.5" class="min-h-[56px] min-w-[56px] rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-xs font-extrabold text-sky-300 border border-slate-700">+0.5 %</button>
          </div>
        </div>

        <!-- 3. Interval & Total Remaining -->
        <div class="rounded-2xl bg-slate-900 border border-slate-800 p-4 flex flex-col justify-between shadow-lg">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-extrabold uppercase tracking-wider text-slate-400">Zbývá v bloku</span>
            <span id="proHudStepCounter" class="text-xs font-extrabold text-slate-300 tabular-nums">1 / 5</span>
          </div>
          <div class="my-2">
            <div id="proHudIntervalRem" class="text-5xl sm:text-6xl font-black tracking-tight text-white tabular-nums leading-none">05:00</div>
            <div id="proHudStepText" class="text-xs font-bold text-slate-300 truncate mt-1.5">Rozjetí</div>
          </div>
          <div class="flex items-center justify-between gap-2 text-xs text-slate-400">
            <span class="truncate"><strong class="text-slate-200">Další:</strong> <span id="proHudNextStep">--</span></span>
            <span class="shrink-0 tabular-nums">Celk. zbývá: <strong id="proHudTotalRem" class="text-white">00:00</strong></span>
          </div>
        </div>
      </div>

      <!-- W'BAL BATTERY BAR -->
      <div class="rounded-2xl bg-slate-900 border border-slate-800 p-3.5 shadow-lg space-y-2">
        <div class="flex items-center justify-between gap-2 text-xs sm:text-sm">
          <span class="font-extrabold uppercase tracking-wider text-slate-300">W'bal (Anaerobní rezerva)</span>
          <span id="proWPrimeText" class="font-black tabular-nums text-emerald-400">20.0 / 20.0 kJ • 100 %</span>
        </div>
        <div class="w-full h-5 rounded-full bg-slate-950 border border-slate-700 overflow-hidden p-0.5">
          <div id="proWPrimeBar" class="h-full rounded-full bg-emerald-500" style="width: 100%"></div>
        </div>
      </div>

      <!-- SECONDARY PHYSIOLOGICAL METRICS GRID -->
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        <div class="rounded-2xl bg-slate-900 border border-slate-800 p-3 shadow">
          <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Tep</div>
          <div id="proHudHR" class="text-3xl font-black text-rose-400 tabular-nums mt-1">--</div>
          <div id="proHudLthrPct" class="text-[11px] font-semibold text-slate-400 mt-0.5">BPM</div>
        </div>

        <div class="rounded-2xl bg-slate-900 border border-slate-800 p-3 shadow">
          <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Kadence</div>
          <div id="proHudCadence" class="text-3xl font-black text-emerald-400 tabular-nums mt-1">0</div>
          <div id="proHudTargetCadence" class="text-[11px] font-semibold text-slate-400 mt-0.5">RPM</div>
        </div>

        <div class="rounded-2xl bg-slate-900 border border-slate-800 p-3 shadow">
          <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400">NP / IF</div>
          <div id="proHudNP" class="text-3xl font-black text-indigo-400 tabular-nums mt-1">0 W</div>
          <div id="proHudIF" class="text-[11px] font-semibold text-slate-400 mt-0.5 tabular-nums">IF 0.00</div>
        </div>

        <div class="rounded-2xl bg-slate-900 border border-slate-800 p-3 shadow">
          <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400">TSS</div>
          <div id="proHudTSS" class="text-3xl font-black text-amber-300 tabular-nums mt-1">0.0</div>
          <div class="text-[11px] font-semibold text-slate-400 mt-0.5">Živý stres</div>
        </div>

        <div class="rounded-2xl bg-slate-900 border border-slate-800 p-3 shadow">
          <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400">EF</div>
          <div id="proHudEF" class="text-3xl font-black text-sky-400 tabular-nums mt-1">--</div>
          <div class="text-[11px] font-semibold text-slate-400 mt-0.5">NP / avgHR</div>
        </div>

        <div id="proDecouplingCard" class="rounded-2xl bg-slate-900 border border-slate-800 p-3 shadow">
          <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Decoupling Pw:Hr</div>
          <div id="proHudDecoupling" class="text-3xl font-black text-slate-300 tabular-nums mt-1">&lt;10m</div>
          <div id="proHudDecouplingHint" class="text-[11px] font-semibold text-slate-400 mt-0.5">Cíl &le; 5 %</div>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#proBtnSmooth').addEventListener('click', () => {
    handlers.onCycleSmooth?.();
  });
  container.querySelectorAll('[data-pro-bias]').forEach((btn) => {
    btn.addEventListener('click', () => handlers.onAdjustBias?.(Number(btn.dataset.proBias)));
  });
  container.querySelectorAll('[data-pro-slope]').forEach((btn) => {
    btn.addEventListener('click', () => handlers.onAdjustSlope?.(Number(btn.dataset.proSlope)));
  });

  const els = {
    zoneBar: container.querySelector('#proZoneBar'),
    btnSmooth: container.querySelector('#proBtnSmooth'),
    power: container.querySelector('#proHudPower'),
    ftpPct: container.querySelector('#proHudFtpPct'),
    zoneLabel: container.querySelector('#proHudZoneLabel'),
    targetLabel: container.querySelector('#proTargetLabel'),
    biasBadge: container.querySelector('#proHudBiasBadge'),
    targetMain: container.querySelector('#proHudTargetMain'),
    targetUnit: container.querySelector('#proHudTargetUnit'),
    deviation: container.querySelector('#proHudDeviation'),
    slopeRef: container.querySelector('#proHudSlopeRef'),
    slopeControls: container.querySelector('#proSlopeControls'),
    slopeVal: container.querySelector('#proHudSlopeVal'),
    stepCounter: container.querySelector('#proHudStepCounter'),
    intervalRem: container.querySelector('#proHudIntervalRem'),
    stepText: container.querySelector('#proHudStepText'),
    nextStep: container.querySelector('#proHudNextStep'),
    totalRem: container.querySelector('#proHudTotalRem'),
    wPrimeText: container.querySelector('#proWPrimeText'),
    wPrimeBar: container.querySelector('#proWPrimeBar'),
    hr: container.querySelector('#proHudHR'),
    lthrPct: container.querySelector('#proHudLthrPct'),
    cadence: container.querySelector('#proHudCadence'),
    targetCadence: container.querySelector('#proHudTargetCadence'),
    np: container.querySelector('#proHudNP'),
    ifVal: container.querySelector('#proHudIF'),
    tss: container.querySelector('#proHudTSS'),
    ef: container.querySelector('#proHudEF'),
    decouplingCard: container.querySelector('#proDecouplingCard'),
    decoupling: container.querySelector('#proHudDecoupling'),
    decouplingHint: container.querySelector('#proHudDecouplingHint')
  };

  let active = false;

  function setActive(isActive) {
    active = Boolean(isActive);
  }

  function render(s) {
    if (!active) return;
    const safeFtp = s.ftp > 0 ? s.ftp : 250;
    const ftpPct = Math.round((s.displayPower / safeFtp) * 100);
    els.zoneBar.style.backgroundColor = s.zone.color;
    els.btnSmooth.textContent = `${s.smoothWindow}s průměr`;
    els.power.textContent = s.displayPower;
    els.ftpPct.textContent = `${ftpPct} % FTP`;
    els.zoneLabel.textContent = s.zone.name;
    els.zoneLabel.style.color = s.zone.color;

    els.biasBadge.textContent = `${s.intensityBias} %`;
    const dev = s.displayPower - s.targetWatts;
    els.deviation.textContent = `${dev >= 0 ? '+' : ''}${dev} W`;
    els.deviation.className =
      Math.abs(dev) <= 10
        ? 'text-sm font-extrabold tabular-nums px-2 py-0.5 rounded bg-emerald-950 text-emerald-400'
        : 'text-sm font-extrabold tabular-nums px-2 py-0.5 rounded bg-amber-950 text-amber-400';

    const sign = s.slopePercent >= 0 ? '+' : '';
    const formattedSlope = `${sign}${s.slopePercent.toFixed(1)}`;
    els.slopeVal.textContent = `${formattedSlope} %`;

    if (s.controlMode === 'SLOPE') {
      els.targetLabel.textContent = 'Sklon SLOPE';
      els.targetLabel.className = 'text-xs font-extrabold uppercase tracking-wider text-sky-400';
      els.targetMain.textContent = formattedSlope;
      els.targetMain.className = 'text-5xl sm:text-6xl font-black tracking-tight text-sky-400 tabular-nums leading-none';
      els.targetUnit.textContent = '%';
      els.slopeRef.textContent = `Ref: ${s.targetWatts} W`;
      els.slopeRef.classList.remove('hidden');
      els.slopeControls.classList.remove('hidden');
      els.slopeControls.classList.add('grid');
    } else {
      els.targetLabel.textContent = 'Cíl ERG';
      els.targetLabel.className = 'text-xs font-extrabold uppercase tracking-wider text-amber-400';
      els.targetMain.textContent = s.targetWatts;
      els.targetMain.className = 'text-5xl sm:text-6xl font-black tracking-tight text-amber-400 tabular-nums leading-none';
      els.targetUnit.textContent = 'W';
      els.slopeRef.classList.add('hidden');
      els.slopeControls.classList.add('hidden');
      els.slopeControls.classList.remove('grid');
    }

    if (s.currentStep) {
      els.stepCounter.textContent = `${s.currentStepIdx + 1} / ${s.steps.length}`;
      els.intervalRem.textContent = formatMMSS(Math.ceil(s.stepRemainingSec));
      els.stepText.textContent = s.currentStep.text;
      els.nextStep.textContent = s.nextStep
        ? `${s.nextTargetWatts} W (${formatMMSS(s.nextStep.duration)})`
        : 'Cíl tréninku 🏁';
    }
    els.totalRem.textContent = formatMMSS(Math.ceil(s.totalRemainingSec));

    // W'bal battery
    const maxKJ = (s.wPrimeMaxJ / 1000).toFixed(1);
    const balKJ = s.wPrimeBalKJ.toFixed(1);
    const pct = s.wPrimeBalPct;
    els.wPrimeText.textContent = `${balKJ} / ${maxKJ} kJ • ${pct} %`;
    els.wPrimeBar.style.width = `${pct}%`;

    if (pct < 20) {
      els.wPrimeText.className = 'font-black tabular-nums text-rose-400';
      els.wPrimeBar.className = 'h-full rounded-full bg-rose-500';
    } else if (pct < 40) {
      els.wPrimeText.className = 'font-black tabular-nums text-amber-400';
      els.wPrimeBar.className = 'h-full rounded-full bg-amber-500';
    } else {
      els.wPrimeText.className = 'font-black tabular-nums text-emerald-400';
      els.wPrimeBar.className = 'h-full rounded-full bg-emerald-500';
    }

    // Secondary metrics
    els.hr.textContent = s.hr > 0 ? s.hr : '--';
    els.lthrPct.textContent =
      s.hr > 0 ? `${Math.round((s.hr / (s.lthr || 170)) * 100)} % LTHR` : 'BPM';
    els.cadence.textContent = s.cadence;
    els.targetCadence.textContent = s.currentStep?.cadence
      ? `Cíl: ${s.currentStep.cadence} RPM`
      : 'RPM';
    els.np.textContent = `${s.np} W`;
    els.ifVal.textContent = `IF ${s.intensityFactor.toFixed(2)}`;
    els.tss.textContent = s.tss.toFixed(1);
    els.ef.textContent = s.ef !== null ? s.ef.toFixed(2) : '--';

    if (s.decouplingPct === null) {
      els.decoupling.textContent = '<10m';
      els.decoupling.className = 'text-3xl font-black text-slate-300 tabular-nums mt-1';
      els.decouplingCard.className = 'rounded-2xl bg-slate-900 border border-slate-800 p-3 shadow';
      els.decouplingHint.textContent = 'Cíl ≤ 5 %';
    } else {
      const dec = s.decouplingPct;
      els.decoupling.textContent = `${dec >= 0 ? '+' : ''}${dec.toFixed(1)} %`;
      if (dec > 5) {
        els.decoupling.className = 'text-3xl font-black text-rose-400 tabular-nums mt-1';
        els.decouplingCard.className = 'rounded-2xl bg-rose-950/60 border border-rose-500/70 p-3 shadow';
        els.decouplingHint.textContent = 'Zvýšený drift (> 5 %)';
      } else {
        els.decoupling.className = 'text-3xl font-black text-emerald-400 tabular-nums mt-1';
        els.decouplingCard.className = 'rounded-2xl bg-slate-900 border border-slate-800 p-3 shadow';
        els.decouplingHint.textContent = 'Stabilní (≤ 5 %)';
      }
    }
  }

  return { setActive, render };
}
