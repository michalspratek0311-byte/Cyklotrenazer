import { formatMMSS } from '../engine.js';
import { computeVideoPlaybackRate } from '../gpx.js';

/**
 * Synchronized POV Video view (Rouvy-style local video playback scaled by virtual speed).
 * Automatically pauses when inactive or stopped to conserve battery.
 * @param {HTMLElement} container
 */
export function createVideoSyncView(container) {
  container.innerHTML = `
    <div class="rounded-2xl bg-slate-900 border border-slate-800 overflow-hidden shadow-2xl flex flex-col">
      <!-- Video Stage -->
      <div class="relative w-full h-64 sm:h-80 md:h-96 bg-black flex items-center justify-center overflow-hidden">
        <video id="povVideo" class="hidden w-full h-full object-cover" playsinline muted loop></video>

        <div id="videoEmptyState" class="text-center px-6 space-y-2 max-w-md">
          <div class="text-3xl">🎬</div>
          <div class="text-sm sm:text-base font-extrabold text-white">Synchronizované POV Video</div>
          <p class="text-xs text-slate-400">Nahraj lokální video z jízdy (.mp4 / .webm). Rychlost přehrávání se automaticky přizpůsobí tvé virtuální rychlosti bez nutnosti serveru.</p>
        </div>

        <!-- Semi-transparent Mini-HUD Overlay -->
        <div class="absolute top-2.5 left-2.5 right-2.5 flex flex-wrap items-start justify-between gap-2 pointer-events-none">
          <div class="bg-slate-950/75 backdrop-blur-md border border-slate-700/70 rounded-xl px-3 py-2 flex items-center gap-3 tabular-nums">
            <div>
              <div class="text-[10px] font-bold uppercase text-slate-400">Výkon / Cíl</div>
              <div class="text-base sm:text-lg font-black text-white"><span id="vidHudPower">0</span> <span class="text-xs text-amber-400">/ <span id="vidHudTarget">150</span> W</span></div>
            </div>
            <div class="border-l border-slate-700 pl-3">
              <div class="text-[10px] font-bold uppercase text-slate-400">Kadence</div>
              <div id="vidHudCadence" class="text-base sm:text-lg font-black text-emerald-400">0</div>
            </div>
            <div class="border-l border-slate-700 pl-3">
              <div class="text-[10px] font-bold uppercase text-slate-400">Tep</div>
              <div id="vidHudHR" class="text-base sm:text-lg font-black text-rose-400">--</div>
            </div>
            <div class="border-l border-slate-700 pl-3 hidden sm:block">
              <div class="text-[10px] font-bold uppercase text-slate-400">W'bal</div>
              <div id="vidHudWPrime" class="text-base sm:text-lg font-black text-emerald-300">100 %</div>
            </div>
          </div>

          <div class="bg-slate-950/75 backdrop-blur-md border border-slate-700/70 rounded-xl px-3 py-2 text-right tabular-nums">
            <div id="vidHudRem" class="text-base sm:text-lg font-black text-white">05:00</div>
            <div class="text-[11px] font-bold text-sky-400"><span id="vidHudSpeed">0.0</span> km/h • <span id="vidHudRate">0.00×</span></div>
          </div>
        </div>
      </div>

      <!-- Video Control Strip (56px touch targets) -->
      <div class="p-2.5 bg-slate-950 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 flex-wrap">
          <label class="min-h-[56px] min-w-[56px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold cursor-pointer flex items-center gap-2 transition">
            <span>📂 Nahrát video</span>
            <input id="inpVideoFile" type="file" accept="video/*" class="hidden" />
          </label>
          <span id="vidFileName" class="text-xs text-slate-400 truncate max-w-[180px] sm:max-w-[260px]">Žádné video nevybráno</span>
        </div>

        <div class="flex items-center gap-2 flex-wrap">
          <div class="flex items-center gap-1.5 bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5">
            <label for="inpVideoRefSpeed" class="text-[11px] font-bold text-slate-400 whitespace-nowrap">Ref. km/h:</label>
            <input id="inpVideoRefSpeed" type="number" min="15" max="40" step="1" value="25" class="w-14 px-2 py-1 rounded-lg bg-slate-800 border border-slate-700 text-xs font-black text-white text-center tabular-nums" />
          </div>
          <button id="btnVideoLoop" class="min-h-[56px] min-w-[56px] px-3.5 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-extrabold transition">
            Smyčka: ZAP
          </button>
        </div>
      </div>
    </div>
  `;

  const videoEl = container.querySelector('#povVideo');
  const emptyEl = container.querySelector('#videoEmptyState');
  const fileInput = container.querySelector('#inpVideoFile');
  const fileNameEl = container.querySelector('#vidFileName');
  const refSpeedInput = container.querySelector('#inpVideoRefSpeed');
  const btnLoop = container.querySelector('#btnVideoLoop');

  const hud = {
    power: container.querySelector('#vidHudPower'),
    target: container.querySelector('#vidHudTarget'),
    cadence: container.querySelector('#vidHudCadence'),
    hr: container.querySelector('#vidHudHR'),
    wPrime: container.querySelector('#vidHudWPrime'),
    rem: container.querySelector('#vidHudRem'),
    speed: container.querySelector('#vidHudSpeed'),
    rate: container.querySelector('#vidHudRate')
  };

  let active = false;
  let hasVideo = false;
  let objectUrl = null;
  let refSpeedKmh = 25;
  let loopEnabled = true;

  function revokeCurrentUrl() {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
  }

  fileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    revokeCurrentUrl();
    objectUrl = URL.createObjectURL(file);
    videoEl.src = objectUrl;
    videoEl.loop = loopEnabled;
    videoEl.classList.remove('hidden');
    emptyEl.classList.add('hidden');
    fileNameEl.textContent = file.name;
    hasVideo = true;
    e.target.value = '';
  });

  refSpeedInput.addEventListener('change', () => {
    const val = Math.max(15, Math.min(40, Math.round(Number(refSpeedInput.value) || 25)));
    refSpeedKmh = val;
    refSpeedInput.value = val;
  });

  btnLoop.addEventListener('click', () => {
    loopEnabled = !loopEnabled;
    videoEl.loop = loopEnabled;
    btnLoop.textContent = loopEnabled ? 'Smyčka: ZAP' : 'Smyčka: VYP';
    btnLoop.className = loopEnabled
      ? 'min-h-[56px] min-w-[56px] px-3.5 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-extrabold transition'
      : 'min-h-[56px] min-w-[56px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs font-extrabold transition';
  });

  function setActive(isActive) {
    active = Boolean(isActive);
    if (!active && hasVideo && !videoEl.paused) {
      videoEl.pause();
    }
  }

  function render(s) {
    if (!active) return;

    hud.power.textContent = s.displayPower;
    hud.target.textContent = s.targetWatts;
    hud.cadence.textContent = s.cadence;
    hud.hr.textContent = s.hr > 0 ? s.hr : '--';
    hud.wPrime.textContent = `${s.wPrimeBalPct} %`;
    hud.rem.textContent = formatMMSS(Math.ceil(s.stepRemainingSec));
    hud.speed.textContent = s.speedKmh.toFixed(1);

    const rate = computeVideoPlaybackRate(s.speedKmh, refSpeedKmh, s.status !== 'RUNNING');
    hud.rate.textContent = `${rate.toFixed(2)}×`;

    if (!hasVideo) return;

    if (rate === 0) {
      if (!videoEl.paused) videoEl.pause();
      return;
    }

    if (Math.abs(videoEl.playbackRate - rate) >= 0.03) {
      videoEl.playbackRate = rate;
    }
    if (videoEl.paused && videoEl.readyState >= 2) {
      videoEl.play().catch(() => {});
    }
  }

  function destroy() {
    if (!videoEl.paused) videoEl.pause();
    videoEl.removeAttribute('src');
    revokeCurrentUrl();
    hasVideo = false;
  }

  return {
    setActive,
    render,
    destroy
  };
}
