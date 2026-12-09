import { getDemoGpxRoute, parseGpxXml } from '../gpx.js';

const MAPLIBRE_VERSION = '4.7.1';
const MAPLIBRE_JS_URL = `https://unpkg.com/maplibre-gl@${MAPLIBRE_VERSION}/dist/maplibre-gl.js`;
const MAPLIBRE_CSS_URL = `https://unpkg.com/maplibre-gl@${MAPLIBRE_VERSION}/dist/maplibre-gl.css`;

let maplibrePromise = null;

function ensureMapLibreLoaded(timeoutMs = 8000) {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.maplibregl) return Promise.resolve(window.maplibregl);
  if (maplibrePromise) return maplibrePromise;

  maplibrePromise = new Promise((resolve, reject) => {
    if (!document.querySelector(`link[href="${MAPLIBRE_CSS_URL}"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = MAPLIBRE_CSS_URL;
      document.head.appendChild(link);
    }

    const script = document.createElement('script');
    script.src = MAPLIBRE_JS_URL;
    script.async = true;

    let settled = false;
    const cleanup = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      script.onload = null;
      script.onerror = null;
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (script.parentNode) script.parentNode.removeChild(script);
      maplibrePromise = null;
      reject(err);
    };

    let timerId = setTimeout(() => {
      fail(new Error('Časový limit načtení MapLibre GL z CDN vypršel.'));
    }, timeoutMs);

    script.onload = () => {
      if (settled) return;
      if (window.maplibregl) {
        settled = true;
        cleanup();
        resolve(window.maplibregl);
      } else {
        fail(new Error('MapLibre GL se nenačetlo.'));
      }
    };
    script.onerror = () => {
      fail(new Error('Nepodařilo se načíst MapLibre GL z CDN.'));
    };
    document.head.appendChild(script);
  });

  return maplibrePromise;
}

function buildRouteGeoJson(points) {
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: points.map((p) => [p.lon, p.lat])
    }
  };
}

function buildRiddenGeoJson(route, distanceM, currentPt) {
  if (!route || !route.points.length || !currentPt) {
    return { type: 'Feature', geometry: { type: 'LineString', coordinates: [] } };
  }
  const coords = [];
  for (const p of route.points) {
    if (p.distanceM <= distanceM) coords.push([p.lon, p.lat]);
    else break;
  }
  coords.push([currentPt.lon, currentPt.lat]);
  if (coords.length < 2) coords.push([currentPt.lon, currentPt.lat]);
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: coords
    }
  };
}

/**
 * 3D GPX Map view using lazy-loaded MapLibre GL + AWS Terrarium terrain + Canvas Elevation Profile.
 * @param {HTMLElement} container
 * @param {{ onRouteLoaded: Function, onToggleSlopeSync: Function, onToast: Function }} callbacks
 */
export function createGpx3DView(container, callbacks = {}) {
  container.innerHTML = `
    <div class="rounded-2xl bg-slate-900 border border-slate-800 overflow-hidden shadow-2xl flex flex-col">
      <!-- Map Viewport + Overlays -->
      <div class="relative w-full h-64 sm:h-80 md:h-96 bg-slate-950 overflow-hidden">
        <div id="gpxMapCanvas" class="w-full h-full"></div>

        <!-- Empty / Fallback Map Overlay -->
        <div id="gpxMapPlaceholder" class="absolute inset-0 flex flex-col items-center justify-center text-center px-6 bg-slate-950/85 pointer-events-none">
          <div class="text-3xl mb-1">🏔️</div>
          <div id="gpxPlaceholderTitle" class="text-sm sm:text-base font-extrabold text-white">3D GPX Mapa (MapLibre GL)</div>
          <p id="gpxPlaceholderDesc" class="text-xs text-slate-400 mt-1 max-w-md">Nahraj vlastní .GPX soubor nebo klikni na „Demo stoupání“ pro okamžitou jízdu v 3D terénu.</p>
          <button id="btnRetryMapLibre" class="hidden mt-1.5 min-h-[56px] min-w-[56px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold transition shadow pointer-events-auto">
            Zkusit znovu
          </button>
        </div>

        <!-- Top Floating Telemetry Strip -->
        <div class="absolute top-2.5 left-2.5 right-2.5 flex flex-wrap items-start justify-between gap-2 pointer-events-none z-10">
          <div class="bg-slate-950/80 backdrop-blur-md border border-slate-700/70 rounded-xl px-3 py-1.5 max-w-[65%]">
            <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Trasa GPX</div>
            <div id="gpxRouteTitle" class="text-xs sm:text-sm font-extrabold text-white truncate">Žádná trasa</div>
            <div id="gpxRouteStats" class="text-[11px] font-semibold text-slate-300 tabular-nums">0.0 / 0.0 km • +0 m</div>
          </div>

          <div class="flex items-center gap-2">
            <div id="gpxGradeBadge" class="bg-slate-950/85 backdrop-blur-md border border-slate-700 rounded-xl px-3 py-1.5 text-right tabular-nums">
              <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Sklon / Výška</div>
              <div class="text-sm sm:text-base font-black text-emerald-400"><span id="gpxGradeVal">0.0 %</span> <span class="text-xs text-slate-400">• <span id="gpxEleVal">0 m</span></span></div>
            </div>
            <div class="bg-slate-950/85 backdrop-blur-md border border-slate-700 rounded-xl px-3 py-1.5 text-right tabular-nums">
              <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Rychlost</div>
              <div class="text-sm sm:text-base font-black text-sky-400"><span id="gpxSpeedVal">0.0</span> <span class="text-[10px] text-slate-400">km/h</span></div>
            </div>
          </div>
        </div>

        <!-- Live Elevation Profile Canvas at Bottom of Map -->
        <div class="absolute bottom-0 left-0 right-0 h-16 bg-slate-950/80 backdrop-blur-sm border-t border-slate-800/90 pointer-events-none z-10">
          <canvas id="gpxProfileCanvas" class="w-full h-full"></canvas>
        </div>
      </div>

      <!-- SLOPE Mode Warning Banner (shown when GPX->Trainer active in ERG mode) -->
      <div id="gpxSlopeNotice" class="hidden px-3 py-2 bg-amber-950/80 border-t border-amber-600/50 text-amber-200 text-xs font-bold text-center">
        ⚠️ Pro řízení odporu trenažéru podle sklonu GPX přepni režim dole z ERG na SLOPE.
      </div>

      <!-- GPX Controls Bar (56px touch targets) -->
      <div class="p-2.5 bg-slate-950 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 flex-wrap">
          <label class="min-h-[56px] min-w-[56px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white text-xs font-extrabold cursor-pointer flex items-center gap-1.5 transition">
            <span>📂 Nahrát .GPX</span>
            <input id="inpGpxFile" type="file" accept=".gpx,.xml" class="hidden" />
          </label>
          <button id="btnDemoGpx" class="min-h-[56px] min-w-[56px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold transition shadow">
            🏔️ Demo stoupání
          </button>
        </div>

        <div class="flex items-center gap-2 flex-wrap">
          <button id="btnGpxCamera" class="min-h-[56px] min-w-[56px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sky-300 text-xs font-extrabold transition">
            Kamera: 3D Za jezdcem
          </button>
          <button id="btnGpxSlopeSync" class="min-h-[56px] min-w-[56px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs font-extrabold transition">
            Sklon z GPX → Trenažér: VYP
          </button>
        </div>
      </div>
    </div>
  `;

  const mapContainer = container.querySelector('#gpxMapCanvas');
  const placeholder = container.querySelector('#gpxMapPlaceholder');
  const placeholderTitle = container.querySelector('#gpxPlaceholderTitle');
  const placeholderDesc = container.querySelector('#gpxPlaceholderDesc');
  const btnRetryMapLibre = container.querySelector('#btnRetryMapLibre');
  const routeTitle = container.querySelector('#gpxRouteTitle');
  const routeStats = container.querySelector('#gpxRouteStats');
  const gradeBadge = container.querySelector('#gpxGradeBadge');
  const gradeVal = container.querySelector('#gpxGradeVal');
  const eleVal = container.querySelector('#gpxEleVal');
  const speedVal = container.querySelector('#gpxSpeedVal');
  const profileCanvas = container.querySelector('#gpxProfileCanvas');
  const profileCtx = profileCanvas.getContext('2d');
  const slopeNotice = container.querySelector('#gpxSlopeNotice');
  const inpGpxFile = container.querySelector('#inpGpxFile');
  const btnDemoGpx = container.querySelector('#btnDemoGpx');
  const btnCamera = container.querySelector('#btnGpxCamera');
  const btnSlopeSync = container.querySelector('#btnGpxSlopeSync');

  let active = false;
  let map = null;
  let mapReady = false;
  let mapLoading = false;
  let riderMarker = null;
  let cameraMode = 'chase'; // 'chase' | 'overview'
  let currentRoute = null;
  let smoothedBearing = null;
  let lastCameraUpdateMs = 0;
  let lastDrawnRoute = null;

  function updateSlopeSyncUI(enabled, controlMode) {
    if (enabled) {
      btnSlopeSync.textContent = 'Sklon z GPX → Trenažér: ZAP';
      btnSlopeSync.className =
        'min-h-[56px] min-w-[56px] px-3.5 py-2 rounded-xl bg-emerald-600/25 hover:bg-emerald-600/35 border border-emerald-500/50 text-emerald-300 text-xs font-extrabold transition';
      slopeNotice.classList.toggle('hidden', controlMode === 'SLOPE');
    } else {
      btnSlopeSync.textContent = 'Sklon z GPX → Trenažér: VYP';
      btnSlopeSync.className =
        'min-h-[56px] min-w-[56px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs font-extrabold transition';
      slopeNotice.classList.add('hidden');
    }
  }

  function resizeProfileCanvas() {
    const rect = profileCanvas.parentElement?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      profileCanvas.width = Math.round(rect.width);
      profileCanvas.height = Math.round(rect.height);
    }
    if (map && mapReady) {
      map.resize();
    }
  }

  function drawElevationProfile(route, currentDistM) {
    if (profileCanvas.width === 0 || profileCanvas.height === 0) {
      const rect = profileCanvas.parentElement?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        profileCanvas.width = Math.round(rect.width);
        profileCanvas.height = Math.round(rect.height);
      }
    }
    const w = profileCanvas.width;
    const h = profileCanvas.height;
    if (!w || !h || !route || route.points.length < 2) {
      profileCtx.clearRect(0, 0, w, h);
      return;
    }

    const ctx = profileCtx;
    ctx.clearRect(0, 0, w, h);

    const pts = route.points;
    const total = Math.max(1, route.totalDistanceM);
    const minEle = route.minEle;
    const eleSpan = Math.max(10, route.maxEle - minEle);
    const padTop = 8;
    const padBot = 4;
    const usableH = h - padTop - padBot;

    const toX = (d) => (d / total) * w;
    const toY = (e) => h - padBot - ((e - minEle) / eleSpan) * usableH;

    // Full route background profile
    ctx.beginPath();
    ctx.moveTo(0, h);
    pts.forEach((p) => ctx.lineTo(toX(p.distanceM), toY(p.ele)));
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.fill();

    // Full route top line
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const x = toX(p.distanceM);
      const y = toY(p.ele);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.7)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Ridden progress highlight
    const dWrapped = ((currentDistM % total) + total) % total;
    const playX = toX(dWrapped);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, playX, h);
    ctx.clip();

    ctx.beginPath();
    ctx.moveTo(0, h);
    pts.forEach((p) => ctx.lineTo(toX(p.distanceM), toY(p.ele)));
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
    ctx.fill();

    ctx.beginPath();
    pts.forEach((p, idx) => {
      const x = toX(p.distanceM);
      const y = toY(p.ele);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Rider playhead
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(playX, 0);
    ctx.lineTo(playX, h);
    ctx.stroke();
  }

  function applyRouteToMap(route) {
    if (!map || !mapReady || !route) return;
    const fullSrc = map.getSource('gpx-full');
    if (fullSrc) {
      fullSrc.setData(buildRouteGeoJson(route.points));
    }
    const riddenSrc = map.getSource('gpx-ridden');
    if (riddenSrc) {
      riddenSrc.setData(buildRiddenGeoJson(route, 0, route.points[0]));
    }
    const startPt = route.points[0];
    if (riderMarker && startPt) {
      riderMarker.setLngLat([startPt.lon, startPt.lat]);
    }
    fitRouteOverview(route);
    lastDrawnRoute = route;
  }

  function fitRouteOverview(route) {
    if (!map || !mapReady || !route || route.points.length < 2) return;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const p of route.points) {
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
    }
    try {
      map.fitBounds(
        [
          [minLon, minLat],
          [maxLon, maxLat]
        ],
        { padding: 48, pitch: 25, bearing: 0, duration: 500 }
      );
    } catch (e) {}
  }

  async function initMap() {
    if (map || mapLoading) return;
    mapLoading = true;
    btnRetryMapLibre.classList.add('hidden');
    try {
      const maplibregl = await ensureMapLibreLoaded();
      if (!maplibregl) throw new Error('MapLibre GL nedostupné.');

      const style = {
        version: 8,
        sources: {
          osm: {
            type: 'raster',
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
            tileSize: 256,
            attribution: '© OpenStreetMap'
          },
          terrainDem: {
            type: 'raster-dem',
            tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
            tileSize: 256,
            encoding: 'terrarium',
            maxzoom: 14
          }
        },
        layers: [
          {
            id: 'osm-tiles',
            type: 'raster',
            source: 'osm',
            minzoom: 0,
            maxzoom: 19
          }
        ],
        terrain: {
          source: 'terrainDem',
          exaggeration: 1.3
        }
      };

      const startCenter = currentRoute?.points?.[0]
        ? [currentRoute.points[0].lon, currentRoute.points[0].lat]
        : [6.031, 45.061];

      map = new maplibregl.Map({
        container: mapContainer,
        style,
        center: startCenter,
        zoom: 13.5,
        pitch: 55,
        bearing: 0,
        attributionControl: false
      });

      map.on('error', () => {
        // Gracefully fall back to 2D if Terrarium DEM or external tiles fail offline
        try {
          if (map && map.getTerrain && map.getTerrain()) {
            map.setTerrain(null);
          }
        } catch (e) {}
      });

      map.on('load', () => {
        mapReady = true;
        map.addSource('gpx-full', {
          type: 'geojson',
          data: currentRoute ? buildRouteGeoJson(currentRoute.points) : buildRouteGeoJson([])
        });
        map.addLayer({
          id: 'gpx-full-line',
          type: 'line',
          source: 'gpx-full',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': '#64748b', 'line-width': 5, 'line-opacity': 0.85 }
        });

        map.addSource('gpx-ridden', {
          type: 'geojson',
          data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] } }
        });
        map.addLayer({
          id: 'gpx-ridden-line',
          type: 'line',
          source: 'gpx-ridden',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': '#38bdf8', 'line-width': 6, 'line-opacity': 0.95 }
        });

        const markerEl = document.createElement('div');
        markerEl.className =
          'w-5 h-5 rounded-full bg-amber-400 border-2 border-white shadow-[0_0_16px_rgba(251,191,36,0.95)]';
        riderMarker = new maplibregl.Marker({ element: markerEl })
          .setLngLat(startCenter)
          .addTo(map);

        if (currentRoute) {
          applyRouteToMap(currentRoute);
          placeholder.classList.add('hidden');
        }
      });
    } catch (err) {
      placeholderTitle.textContent = '3D mapa offline / bez WebGL';
      placeholderDesc.textContent =
        'Výškový profil a fyzikální sklon GPX nadále běží v reálném čase.';
      btnRetryMapLibre.classList.remove('hidden');
    } finally {
      mapLoading = false;
    }
  }

  inpGpxFile.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const route = parseGpxXml(reader.result);
        currentRoute = route;
        smoothedBearing = null;
        lastDrawnRoute = null;
        callbacks.onRouteLoaded?.(route);
        if (mapReady) {
          applyRouteToMap(route);
          placeholder.classList.add('hidden');
        }
        callbacks.onToast?.(`Načtena GPX trasa: ${route.name}`);
      } catch (err) {
        callbacks.onToast?.(`Chyba GPX: ${err.message}`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  btnDemoGpx.addEventListener('click', () => {
    const route = getDemoGpxRoute();
    currentRoute = route;
    smoothedBearing = null;
    lastDrawnRoute = null;
    callbacks.onRouteLoaded?.(route);
    if (mapReady) {
      applyRouteToMap(route);
      placeholder.classList.add('hidden');
    }
    callbacks.onToast?.(`Načteno Demo stoupání (${(route.totalDistanceM / 1000).toFixed(1)} km)`);
  });

  btnCamera.addEventListener('click', () => {
    cameraMode = cameraMode === 'chase' ? 'overview' : 'chase';
    btnCamera.textContent =
      cameraMode === 'chase' ? 'Kamera: 3D Za jezdcem' : 'Kamera: Přehled trasy';
    if (cameraMode === 'overview' && currentRoute) {
      fitRouteOverview(currentRoute);
    }
  });

  btnSlopeSync.addEventListener('click', () => {
    callbacks.onToggleSlopeSync?.();
  });

  btnRetryMapLibre.addEventListener('click', () => {
    initMap();
  });

  function setActive(isActive) {
    active = Boolean(isActive);
    if (active) {
      initMap();
      setTimeout(resizeProfileCanvas, 50);
    }
  }

  function renderRouteState(s) {
    currentRoute = s.gpxRoute || null;
    updateSlopeSyncUI(s.gpxSlopeToTrainer, s.controlMode);
    speedVal.textContent = s.speedKmh.toFixed(1);

    if (!currentRoute) {
      routeTitle.textContent = 'Žádná trasa';
      routeStats.textContent = '0.0 / 0.0 km • +0 m';
      gradeVal.textContent = '0.0 %';
      eleVal.textContent = '0 m';
      placeholder.classList.remove('hidden');
      drawElevationProfile(null, 0);
      return;
    }

    if (mapReady) {
      placeholder.classList.add('hidden');
      if (lastDrawnRoute !== currentRoute) {
        applyRouteToMap(currentRoute);
      }
    }

    const pt = s.gpxPoint || currentRoute.points[0];
    const totalKm = (currentRoute.totalDistanceM / 1000).toFixed(1);
    const riddenKm = (pt.distanceM / 1000).toFixed(2);
    routeTitle.textContent = currentRoute.name;
    routeStats.textContent = `${riddenKm} / ${totalKm} km • +${currentRoute.elevationGainM} m`;

    const grade = pt.gradePercent;
    const sign = grade >= 0 ? '+' : '';
    gradeVal.textContent = `${sign}${grade.toFixed(1)} %`;
    eleVal.textContent = `${Math.round(pt.ele)} m`;

    if (grade > 9) {
      gradeBadge.className =
        'bg-rose-950/90 backdrop-blur-md border border-rose-500 rounded-xl px-3 py-1.5 text-right tabular-nums';
      gradeVal.parentElement.className = 'text-sm sm:text-base font-black text-rose-400';
    } else if (grade > 5) {
      gradeBadge.className =
        'bg-amber-950/90 backdrop-blur-md border border-amber-500 rounded-xl px-3 py-1.5 text-right tabular-nums';
      gradeVal.parentElement.className = 'text-sm sm:text-base font-black text-amber-400';
    } else {
      gradeBadge.className =
        'bg-slate-950/85 backdrop-blur-md border border-slate-700 rounded-xl px-3 py-1.5 text-right tabular-nums';
      gradeVal.parentElement.className = 'text-sm sm:text-base font-black text-emerald-400';
    }

    const routeDist = s.gpxRouteDistanceM ?? s.virtualDistanceM;
    drawElevationProfile(currentRoute, routeDist);

    if (map && mapReady && pt) {
      if (riderMarker) {
        riderMarker.setLngLat([pt.lon, pt.lat]);
      }
      const riddenSrc = map.getSource('gpx-ridden');
      if (riddenSrc) {
        riddenSrc.setData(buildRiddenGeoJson(currentRoute, pt.distanceM, pt));
      }

      if (active && cameraMode === 'chase') {
        const nowMs = performance.now();
        if (nowMs - lastCameraUpdateMs >= 200) {
          lastCameraUpdateMs = nowMs;
          if (smoothedBearing === null) {
            smoothedBearing = pt.bearingDeg;
          } else {
            const diff = ((pt.bearingDeg - smoothedBearing + 540) % 360) - 180;
            smoothedBearing = (smoothedBearing + diff * 0.25 + 360) % 360;
          }
          map.easeTo({
            center: [pt.lon, pt.lat],
            zoom: 15.2,
            pitch: 60,
            bearing: smoothedBearing,
            duration: 240,
            easing: (t) => t
          });
        }
      }
    }
  }

  function render(s) {
    if (!active) return;
    renderRouteState(s);
  }

  function syncRoute(s) {
    lastDrawnRoute = null;
    smoothedBearing = null;
    renderRouteState(s);
  }

  return {
    setActive,
    render,
    resize: resizeProfileCanvas,
    syncRoute
  };
}
