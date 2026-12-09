# Technický, funkční a UX audit — Garáž Cockpit

**Datum auditu:** 2026-12-09  
**Režim:** READ-ONLY (žádný aplikační ani testovací kód nebyl upraven)  
**Rozsah kontroly:**
- Statická revize všech **24 souborů** v repozitáři (`index.html`, `manifest.json`, `css/style.css`, `.agent/rules/architecture.md`, 14 JS modulů v `js/`, 5 testovacích sad v `tests/`).
- Stávající unit testy: `node --test tests/*.test.mjs` — **26 / 26 PASS** (ale se zásadními slepými místy, viz oblast 5 a P2-4).
- Cílené edge-case ověření v Node.js (nulové/hraniční hodnoty FTP/CP/MaxHR, ZWO/GPX/Intervals parsery, prázdný TCX export).
- Živý test v prohlížeči (`http://127.0.0.1:4173/`) na **Desktop `1280×800`**, **Mobile Portrait `390×844`** a **Mobile Landscape `844×390`**.

---

## 1. Manažerské shrnutí

**Garáž Cockpit** má velmi dobře navržený základ pro čistý statický ES6 web bez build kroku: oddělení datového jádra od vizuálních pohledů je přehledné, všechny relativní ES6 importy mají příponu `.js`, DOM ID selektory v `js/app.js` přesně odpovídají `index.html` (0 chybějících selektorů) a `formatDateYMD` korektně používá lokální čas místo UTC.

Zároveň však audit odhalil **kritická rizika selhání při reálném tréninku v garáži na Android Chrome**, která stávající unit testy nezachytávají:
1. **Totální závislost na online Tailwind Play CDN** bez lokálního CSS fallbacku a Service Workeru — při výpadku Wi-Fi v garáži zmizí i třída `.hidden` a celá aplikace se zhroutí do neovladatelné změti všech modalů najednou (**P0-1**).
2. **Neodolná BLE FTMS komunikace** — `writeValue()` bez timeoutu může trvale zablokovat GATT frontu, protokol nečeká na `0x80` potvrzení, ignoruje `0x05 CONTROL NOT PERMITTED`, při startu po `Stop` neposílá znovu `0x00 Request Control` (**P0-2**, **P0-3**) a při připojení přes Cycling Power (`0x1818`) bez kadence spadne do nekonečné 3s smyčky Auto-Pause ↔ Auto-Resume (**P0-4**).
3. **Nebezpečné parsování zón z Intervals.icu** — tréninky definované přes `power_zone` (např. Z2) zadají trenažéru **200 % FTP (500 W)** místo ~65 % FTP (**P0-5**).
4. **Problémy s mobilní ergonomií, výkonem a perzistencí** — horizontální overflow **+733 px** při otočení telefonu zpět do portrait kvůli `#chartCanvas` (**P0-6**), nevalidní okrajové stavy `.tcx` (**P0-7**), nezastavený 60fps `requestAnimationFrame` pohledu Silnice v režimu Pro HUD (**P1-2**), ztráta GPX trasy po reloadu a nulování vzdálenosti při načtení GPX za jízdy (**P1-3**), nepřesnosti fyziologie při pauzách a přepnutí aplikace na pozadí (**P1-4**) a sticky hlavička zabírající až **40,9 % výšky** obrazovky v mobile landscape (**P1-8**).

### Souhrn nálezů podle závažnosti

| Závažnost | Počet | Hlavní dopad |
|---|---:|---|
| **P0 – Kritické** | **7** | Nefunkční UI offline, deadlock/chyby BLE FTMS, 3s smyčka Auto-Pause, 200% FTP bug u `power_zone`, +733 px mobilní overflow, chyby `.tcx` XSD |
| **P1 – Vážné** | **9** | Zamrzlé HR při odpojení, 60fps rAF běh na pozadí, ztráta GPX při reloadu, chyby $W'\text{bal}$/NP/času v pauze, race conditions, nefunkční Wake Lock po Auto-Pause, parser edge cases, mobilní UX |
| **P2 – Architektura a testy** | **4** | Trvalý fail cache MapLibre CDN, duplicitní 1Hz záznamy + překreslování grafu, mrtvý kód a nečištěné listenery, slepá místa testů |
| **P3 – Návrhy pro garáž** | **8** | Offline PWA, Landscape layout, 1-tap BLE reconnect, ochrana proti ERG spiral-of-death, historie jízd, oddělení zvuku/hlasu aj. |

---

## 2. Přehled podle 7 auditovaných oblastí

### Oblast 1: Architektura, čistota kódu a soulad s `.agent/rules/architecture.md`
- **Inline CSS / `css/style.css`:** `css/style.css` má pouze 13 řádků (reset, font, scrollbary), protože veškerý layout a viditelnost komponent (`.hidden`) zajišťuje externí `<script src="https://cdn.tailwindcss.com"></script>` v `index.html:10`. Tím je porušeno pravidlo `.agent/rules/architecture.md:6` („výhradně přes stabilní CDN s pevnou verzí“) i odolnost pro garáž bez internetu.
- **Importy a DOM selektory:** Všech 14 modulů v `js/` má relativní ES6 importy se správnou příponou `.js` (`0` chybějících přípon). Všechna ID volaná přes `document.getElementById` v `js/app.js` existují v `index.html` (`0` rozbitých selektorů).
- **Mrtvý kód a duplicity:** V `js/engine.js:118-176` leží nepoužívaný duplicitní TCX generátor uvnitř `buildExportContent` (TCX export v `js/app.js:791-793` používá `js/export.js`). Dále existují nepoužívané gettery/exporty (`ergMode`, `ergBiasPct`, `computeSmoothedPower`, `isMuted`, `isVoiceCoachEnabled`) a `videoView.destroy()` v `js/views/video-sync.js:169` není nikdy zavoláno.
- **Offline odolnost CDN zdrojů:** `index.html:10-13` načítá Tailwind Play CDN a Google Fonts `Inter`; `js/views/gpx-3d.js:4-5, 327-333` načítá MapLibre GL `4.7.1`, OSM dlaždice a AWS Terrarium DEM. MapLibre má částečný fallback na 2D/offline stav (ale chybu trvale zakešuje), zatímco selhání Tailwind CDN zničí celé UI.

### Oblast 2: BLE FTMS a hardwarová spolehlivost (`js/ble-ftms.js`, `js/engine.js`)
- **Sekvence inicializace:** `connectTrainer()` (`js/ble-ftms.js:333-336`) zařadí `0x00 Request Control` a `0x07 Start/Resume` za sebou se 120ms prodlevou, aniž by čekal na indikaci `0x80` (`Response Code`) z `0x2AD9`. Chybové kódy (`0x02`–`0x05`) se pouze vypíší do diagnostického logu a ignorují se. Po `workout-finish` (`0x08 0x01 Stop`) další `workout-start` pošle pouze `0x07` bez nového `0x00 Request Control`.
- **Deadlock GATT fronty:** `_processQueue()` používá zastaralé `writeValue()` bez timeoutu; při výjimce nebo ztraceném callbacku může `this.bleBusy` zůstat `true` natrvalo, případně `lastSentErgWatts`/`lastSentGrade` uložené před zápisem zablokují opakování stejné hodnoty.
- **Odpojení uprostřed jízdy:** Trenažér má `gattserverdisconnected`, ale při odpojení nenuluje `rawPower`/`cadence` v `engine.js` a nenabízí rychlé 1-tap znovupřipojení. HR pás (`connectHR()`) nemá `gattserverdisconnected` vůbec.
- **Screen Wake Lock:** `visibilitychange` obnovuje Wake Lock jen při `engine.isRunning`, nikoli při `AUTO_PAUSED`, a `auto-resume` ho neobnoví vůbec.
- **Race conditions:** Změna Bias během aktivního Pre-rampu pošle starý cíl a `tick()` ho za 250 ms přebije; GPX sklon v `SLOPE` režimu do 1 s přepíše ruční úpravu sklonu; přepnutí `ERG → SLOPE` pošle nejdřív starý sklon a až pak GPX sklon.

### Oblast 3: Matematika, fyziologie, perzistence a export (`js/metrics.js`, `js/gpx.js`, `js/storage.js`, `js/export.js`)
- **Ochrana před `NaN`/`Infinity`:** `setAthleteConfig()` a konstruktor `MetricsTracker` nevalidují `ftp = 0` / `cp = 0` / `maxHr = 0`, což vede na `Infinity % FTP` a `NaN` v `encodeTargetPowerCommand` i `stepWPrimeBalance`.
- **NP, TSS, $W'\text{bal}$, Decoupling při pauzách:** Během `PAUSED`/`AUTO_PAUSED` se nepočítá regenerace $W'\text{bal}$ (`P = 0`), `rolling30s` spojuje vzorky přes dlouhou pauzu a 3 s nulového výkonu před Auto-Pause snižují NP. `computeAerobicDecoupling` se po 10. minutě přepočítává v každé sekundě ($O(N^2)$).
- **IndexedDB (`js/storage.js`):** Základní metriky (`MetricsTracker`, `elapsedSec`, `samples`, `steps`) se obnoví, ale **ztratí se GPX trasa i nastavení přenosu sklonu GPX** (ověřeno živě) a neobnoví se uložené nastavení jezdce z dané relace. Chybí serializační fronta zápisů a zápis na `pagehide` je pouze best-effort async.
- **Validita `.tcx` (`js/export.js`):** Pořadí elementů v `<Lap>` a `<Trackpoint>` i namespace `ns3` jsou v běžném případě v pořádku, ale při 0 záznamech vznikne XSD nevalidní `<Activity>` bez `<Lap>`, při pauzách se `<Track>` nedělí, HR/Cadence nemají XSD horní limit (`255`/`254`), `xmlns:ns3` se zbytečně opakuje na každém trackpointu a v `engine.js` zůstal nevalidní mrtvý TCX generátor.

### Oblast 4: Integrace Intervals.icu a parsování souborů (`js/intervals.js`, `js/gpx.js`)
- `formatDateYMD` správně používá lokální rok/měsíc/den (nehrozí UTC posun kolem půlnoci).
- `parseIntervalsWorkoutDoc` závažně selhává pro kroky v `power_zone` (vyhodnotí Z2 jako `2 × FTP`), ignoruje `freeride`, nefiltruje neběžecké/necyklistické sporty a neumí textový formát bez `workout_doc`.
- `uploadActivityToIntervals` má správnou URL (`POST /api/v1/athlete/{id}/activities`), `FormData` s klíčem `file` a srozumitelné CORS/HTTP chybové hlášky, ale chybí mu timeout (`AbortController`) a `btoa` spadne na non-ASCII API klíči.
- `parseZwoXml` je citlivý na velikost písmen tagů/atributů (`<steadystate>` selže), `Power="0"` přepíše na 65 % FTP, ignoruje `FreeRide` charakter a neumí `<![CDATA[...]]>`.
- `parseGpxXml` zvládá víceřádkové `<trkpt>` i prohozené `lon`/`lat`, ale neumí `<rtept>` a při chybějícím `<ele>` na začátku trasy vloží `0 m` (vytvoří umělý strmý výšlap na první bod s výškou).

### Oblast 5: Dynamický test v prohlížeči a slepá místa testů
- **Desktop `1280×800`:** Čistý start `200 OK` (16/16 lokálních zdrojů, 0 síťových chyb, 0 konzolových chyb/varování). Po zapnutí `Sim: 0 RPM (Coast)` se hlavička zalomí do 2 řádků a spodní lišta (`START`, `ERG`, `Ukončit`) se částečně odsune pod 800px hranici. Kompletní tok (Simulátor → Bias +5/-1 % → SLOPE +0.5 % → +5m → Auto-Pause → Soft Resume → 3D GPX Demo + Slope Sync → Reload & obnova z IndexedDB → klávesové zkratky → Souhrn → stažení `.tcx` `41.0 kB`) proběhl, ale odhalil ztrátu GPX po reloadu, vynulování vzdálenosti (`0.3 km → 0.0 km`) při načtení Demo GPX a duplicitní stavový banner.
- **Mobile Portrait `390×844`:** Na čistém načtení 0 horizontální overflow (`body.width = 384 px`), ale po přechodu z Desktop/Landscape do Portrait se `#chartCanvas` zasekne na široké šířce a způsobí **+733 px horizontální overflow**. Sticky hlavička zabírá až **197,5 px (23,4 %)** výšky. **12 dotykových prvků** nesplňuje `≥ 56×56 px` (`#btnViewRoad/Pro/Video/Gpx` 28 px výška, `#btnMute` 37×38 px, `#btnShortcutsHelp` 37×38 px, `#btnPiP` 41×30 px, `#btnSimToggle` 76×30 px, `Tréninky` 76×28 px, `Senzory` 89×30 px, `#btnSmooth` 68×21 px, label `Ref. km/h:` 55×16,5 px). V `3D GPX` překrývá horní telemetry lišta (~55 % mapy) marker jezdce.
- **Mobile Landscape `844×390`:** Sticky hlavička zabírá **103,5 px (26,5 %)** bez simulátoru a **159,5 px (40,9 %)** se simulátorem — v Silnici je vidět jen horních ~218 px silnice (jezdec i všechny datové karty a ovládání jsou pod ohybem), v Pro HUD jsou spodní tlačítka Bias oříznuta na hraně `390 px`. Při zmenšení z Desktopu vzniká **+279 px** overflow.
- **Unit testy (`tests/*.test.mjs`):** 26/26 prochází za 158 ms, ale pokrývají pouze happy-path čistých funkcí (viz P2-4).

### Oblast 6: Gap analýza pro garáž
- Největší riziko selhání v půlce tréninku je: výpadek Wi-Fi (Tailwind CDN), pád BLE bez rychlého reconnectu / deadlock fronty, zacyklení Auto-Pause na wattmetru bez kadence a ERG „spiral of death“ u VO2max 30/30 při poklesu kadence.
- Ergonomicky nejvíce chybí kompaktní landscape cockpit pro telefon na řídítkách, historie posledních jízd v IndexedDB (když uživatel zavře souhrn dřív, než stáhne `.tcx`), 3-2-1 odpočet i v Pro HUD / Video / 3D GPX a ruční tlačítko Lap.

---

## 3. Detailní nálezy podle závažnosti

### P0 – Kritické chyby

#### P0-1: Úplný kolaps UI bez internetu v garáži (Tailwind Play CDN + chybějící `.hidden` fallback a Service Worker)
1. **Přesné místo:** `index.html:10`, `css/style.css:1-13`, `manifest.json:1-18`, `.agent/rules/architecture.md:6`
2. **Co je špatně a jak se to projeví v praxi:**  
   `css/style.css` má jen 13 řádků a nedefinuje ani `.hidden`, protože veškerý layout, barvy i skrývání modalů/pohledů závisí na nepinovaném runtime skriptu `<script src="https://cdn.tailwindcss.com"></script>` (`index.html:10`), což navíc porušuje `.agent/rules/architecture.md:6`. V garáži se slabým nebo vypnutým Wi-Fi se Tailwind Play CDN nenačte: třída `.hidden` přestane existovat, takže se přes hlavní obrazovku naráz vykreslí všech 5 modalů (`modalWorkouts`, `modalSensors`, `modalReset`, `modalSummary`, `modalShortcuts`), banner obnovy i všechny 4 pohledy jako neostylovaný text. Aplikace je zcela nepoužitelná. Přestože existuje `manifest.json`, v projektu není žádný Service Worker pro offline cachování lokálních souborů.
3. **Konkrétní návrh opravy:**  
   - Nahradit runtime `cdn.tailwindcss.com` lokálním statickým CSS souborem vygenerovaným předem (např. `css/tailwind.min.css` verzovaným v repozitáři — bez build kroku pro uživatele/GitHub Pages) nebo přepsat kritické styly do `css/style.css`.
   - Jako okamžitou pojistku přidat do `css/style.css` minimálně `.hidden { display: none !important; }` a základní layoutové fallbacky.
   - Zaregistrovat lehký `sw.js` s Cache-First strategií pro `index.html`, `css/style.css`, `js/**`, `manifest.json` a `icons/icon.svg`.

---

#### P0-2: Deadlock GATT fronty při zaseknutém zápisu + zastaralé `writeValue()` bez timeoutu a koalescence
1. **Přesné místo:** `js/ble-ftms.js:220-243`, `js/ble-ftms.js:245-267`, `js/ble-ftms.js:374-383`
2. **Co je špatně a jak se to projeví v praxi:**  
   - `_processQueue()` (`js/ble-ftms.js:231`) volá deprecated `this.ftmsControlChar.writeValue(cmd.bytes)` (podle FTMS specifikace má Control Point `0x2AD9` pouze Write + Indicate, tedy `writeValueWithResponse()`). Navíc kolem GATT zápisu není žádný timeout. Pokud na Android Chrome při RF rušení nebo uspání trenažéru Promise z `writeValue()` nikdy neskončí, `this.bleBusy` zůstane navždy `true` a **GATT fronta ztuhne do konce tréninku** — trenažér přestane měnit odpor i sklon.
   - `sendTargetPower` (`ble-ftms.js:248`) a `setSimulationGrade` (`ble-ftms.js:259`) nastaví `this.lastSentErgWatts` / `this.lastSentGrade` **před** kontrolou `if (!this.ftmsControlChar)` a **před** úspěchem GATT zápisu. Když zápis selže (nebo je trenažér v tu chvíli odpojený), další pokus se stejnou hodnotou se kvůli cache vůbec nezařadí do fronty.
   - Fronta nemá koalescenci: při rychlém mačkání `+5%`/`+0.5%` se zařadí všechny mezihodnoty místo přepsání posledního nevyřízeného `0x05`/`0x11` příkazu.
   - `setTimeout(..., 120)` v `finally` (`ble-ftms.js:238-241`) nerespektuje odpojení/nové připojení — pokud se uživatel odpojí a během 120 ms znovu připojí, starý timeout shodí `bleBusy = false` pro novou relaci.
3. **Konkrétní návrh opravy:**  
   - Použít `ftmsControlChar.writeValueWithResponse ? writeValueWithResponse(bytes) : writeValue(bytes)` obalené `Promise.race` timeoutem (např. `2500 ms`).
   - Zavést `this._connectionGeneration` counter inkrementovaný při disconnectu/novém připojení; `finally` timer smí uvolnit `bleBusy` pouze pro aktuální generaci.
   - Aktualizovat `lastSentErgWatts`/`lastSentGrade` až po úspěšném odeslání a přesunout guard `if (!this.ftmsControlChar) return;` před změnu cache.
   - V `enqueueCommand` při příkazu `0x05` nebo `0x11` odstranit předchozí neodeslaný příkaz stejného opkódu z `this.bleQueue` (ponechat jen nejčerstvější cíl).

---

#### P0-3: Porušení FTMS Control Point protokolu (`0x2AD9`) — nečeká se na `0x80` indikaci, ignorují se chyby (`0x05`) a při dalším startu chybí `0x00 Request Control`
1. **Přesné místo:** `js/ble-ftms.js:317-336`, `js/app.js:892-900`, `js/app.js:945-947`
2. **Co je špatně a jak se to projeví v praxi:**  
   - Podle Bluetooth FTMS v1.0 (§4.16.1) musí klient po zápisu na Control Point `0x2AD9` vyčkat na Response Code indikaci (`0x80, <requestOpCode>, <resultCode>`), než pošle další příkaz. Kód ale pouze zařadí `[0x00]` a `[0x07]` se 120ms prodlevou (`ble-ftms.js:334-335`). Některé trenažéry (Tacx, Elite, Magene) odmítnou `0x07`/`0x05` dříve, než dokončí interní přechod z `0x00 Request Control`.
   - Když trenažér vrátí `0x05 CONTROL NOT PERMITTED`, `0x04 FAILED` nebo `0x02 NOT SUPPORTED`, listener (`ble-ftms.js:321-330`) chybu pouze zaloguje do sbalené sekce `<details>` v modalu Senzory — trenažér vůbec nemění odpor, ale kokpit dál ukazuje „Připojeno“ bez jakéhokoliv varování.
   - Po ukončení tréninku pošle `app.js:946` `ble.sendStop()` (`0x08 0x01`). Řada trenažérů po `Stop` automaticky odebere kontrolu (`CONTROL NOT PERMITTED`), ale při kliknutí na nový START (`app.js:893`) pošle aplikace jen `0x07 Start/Resume` bez předchozího `0x00 Request Control`.
3. **Konkrétní návrh opravy:**  
   - V `_processQueue()` čekat na spárovanou `0x80` indikaci s matching `requestOpCode` (s timeoutem ~1500 ms jako fallback pro non-compliant trenažéry).
   - Udržovat příznak `this.hasControl = false`; při `resultCode === 0x05` automaticky předřadit `[0x00] Request Control`, resetovat `lastSentErgWatts`/`lastSentGrade` a zopakovat zamítnutý příkaz; při trvalé chybě (`0x02`/`0x03`/`0x04`) emitovat toast jezdci.
   - V `app.js:893` (při `workout-start`) zajistit `0x00 Request Control`, pokud `ble.hasControl` není potvrzeno.

---

#### P0-4: Nekonečná 3s smyčka Auto-Pause ↔ Auto-Resume při připojení přes Cycling Power (`0x1818`) nebo bez kadence
1. **Přesné místo:** `js/ble-ftms.js:345-354`, `js/engine.js:883-919`
2. **Co je špatně a jak se to projeví v praxi:**  
   Pokud se trenažér nebo wattmetr připojí přes fallback službu Cycling Power (`0x1818` / `0x2A63`), `parseCyclingPowerData()` dekóduje jen `power`, zatímco `this.cadence` zůstává trvale `0`. Protože `autoPauseEnabled` je ve výchozím stavu `true`, podmínka v `engine.js:884` (`if (this.cadence === 0)`) vyhodnotí po 3 sekundách jízdy (např. při 250 W!) stav `AUTO_PAUSED`, shodí odpor na `safeWatts`, pípne a ohlásí „Auto pauza“. Hned v dalším 250ms tiku řádek `904` (`if (this.cadence >= 25 || this.rawPower >= 30)`) zjistí `rawPower >= 30`, okamžitě spustí `AUTO_RESUME` a 4s Soft Resume. Tento cyklus se opakuje každé 3 sekundy po celý zbytek tréninku a činí jízdu nejezditelnou.
3. **Konkrétní návrh opravy:**  
   - V `js/engine.js:884` změnit podmínku spuštění Auto-Pause na `if (this.cadence === 0 && this.rawPower < 20)` (při aktivním šlapání bez senzoru kadence se Auto-Pause nesmí spustit).
   - Volitelně v `parseCyclingPowerData` (`js/ble-ftms.js:84`) doplnit parsování Crank Revolution Data (bit 5 příznaků `0x2A63`) pro wattmetry, které kadenci v `0x2A63` vysílají.

---

#### P0-5: Kritická chyba `parseIntervalsWorkoutDoc` pro výkonové zóny (`power_zone`) — Z2 trénink zadá trenažéru 500 W
1. **Přesné místo:** `js/intervals.js:26-31`, `js/intervals.js:453-459`
2. **Co je špatně a jak se to projeví v praxi:**  
   Funkce `resolvePowerVal(val, units)` kontroluje pouze `units === 'w' || units === 'W'` a vše ostatní zpracuje větví `%ftp` s heuristikou `val > 3 ? (val / 100) * ftp : val * ftp`. V Intervals.icu je však běžné psát tréninky přes zóny (`- 20m Z2`, `- 10m Z4`), kdy `workout_doc` vrací `units: 'power_zone'` a `value: 2` (nebo `4`). Kód pak při `FTP = 250 W`:
   - `Z2` (`val = 2 <= 3`) spočítá jako `2 * 250 = 500 W` (**200 % FTP**!),
   - `Z4` (`val = 4 > 3`) spočítá jako `(4 / 100) * 250 = 10 W` (oříznuto na 30 W)!  
   Stejně selže i `%hr` / `%lthr` / `pace` nebo `freeride: true` (kdy krok dostane `150 W` bez označení volné jízdy). Navíc `fetchIntervalsWorkouts` nefiltruje `type` eventu (do seznamu se dostanou i běžecké strukturované tréninky).
3. **Konkrétní návrh opravy:**  
   - V `resolvePowerVal` explicitně rozlišit `units`: `w`/`W`, `%ftp`/`ftp`, `power_zone` (mapovat zóny Z1..Z7 na standardní % FTP, např. `[0.50, 0.65, 0.82, 0.97, 1.12, 1.35, 1.60]`), a neznámé/tepové jednotky bezpečně fallbackovat na Z2 (65 % FTP) nebo označit v textu kroku.
   - Respektovat `s.freeride` (označit krok pro info / volitelný SLOPE) a ve `fetchIntervalsWorkouts` filtrovat cyklistické typy (`Ride`, `VirtualRide`, `MountainBikeRide`, `GravelRide`, případně bez typu).

---

#### P0-6: Horizontální overflow (+733 px na mobilu) při otočení z Landscape/Desktopu do Portrait kvůli `#chartCanvas`
1. **Přesné místo:** `index.html:82, 224, 238-240`, `css/style.css:9`, `js/app.js:119-127`
2. **Co je špatně a jak se to projeví v praxi:**  
   Ověřeno živě v prohlížeči: na čistém načtení v `390×844` je overflow `0`, ale jakmile byl `#chartCanvas` vykreslen v širším viewportu (`1280×800` → atribut `width="1077"`, nebo `844×390` → `width="792"`) a uživatel otočí telefon na výšku (`390×844`), intrinsic HTML atribut `width` na `<canvas>` roztáhne flex/block kontejner `#chartContainer` → `#chartSection` → `<main>`, protože rodičům chybí `min-w-0` a `overflow-hidden`. Při `resize` eventu pak `resizeCanvases()` přečte roztažené `chartCont.clientWidth` (`1099 px`), takže se overflow **+733 px** zafixuje nastálo, mobilní Chrome oddálí celou stránku a uplatní se desktopové `sm:` breakpointy.
3. **Konkrétní návrh opravy:**  
   - Přidat `min-w-0 overflow-hidden` na `<main>`, `#chartSection` a `#chartContainer`.
   - Umístit `#chartCanvas` jako `class="block w-full h-full max-w-full"` nebo lépe `class="absolute inset-0 w-full h-full"` uvnitř `#chartContainer` (`relative w-full overflow-hidden`), aby jeho HTML atribut `width` nikdy neovlivňoval layoutovou šířku rodiče.

---

#### P0-7: Nevalidní `.tcx` v okrajových stavech, mrtvý duplicitní TCX exportér v `engine.js` a neefektivní/neúplné XSD detaily
1. **Přesné místo:** `js/export.js:148-245`, `js/export.js:110-112`, `js/engine.js:118-176`
2. **Co je špatně a jak se to projeví v praxi:**  
   - `buildTcxXml` (`js/export.js:148`) při prázdném poli `samples` vygeneruje `<Activity Sport="Biking"><Id>...</Id><Notes>...</Notes><Creator>...</Creator></Activity>` bez jediného `<Lap>` elementu — v Garmin TCX v2 XSD je ale `<Lap>` povinný (`minOccurs="1"`).
   - Pokud jezdec dá uprostřed intervalu např. 5minutovou pauzu, zůstanou všechny `<Trackpoint>` před i po pauze v jednom `<Track>` s časovým skokem, zatímco `<TotalTimeSeconds>` má jen aktivní sekundy; přísné parsery (Garmin Connect / Strava) při pauze uvnitř lapu očekávají rozdělení na více elementů `<Track>`.
   - `<HeartRateBpm><Value>` a `<Cadence>` nejsou omezeny na XSD typy `unsignedByte` (`1..255` resp. `0..254` podle `CadenceValue_t`); `speedMps` a `distanceM` nejsou chráněny proti `NaN`/`Infinity`.
   - `xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2"` je deklarováno opakovaně na každém z tisíců `<ns3:TPX>`, místo jednou na kořenovém `<TrainingCenterDatabase>` (zbytečně zvětšuje soubor o stovky kB).
   - `js/engine.js:118-176` (`buildExportContent('tcx', ...)`) je duplicitní mrtvý kód, kterému chybí povinný XSD element `<Calories>` v `<Lap>`, má špatné pořadí a při prázdných záznamech spadne na `TypeError: Cannot read properties of undefined (reading 'time')` (ověřeno v Node.js).
3. **Konkrétní návrh opravy:**  
   - Odstranit TCX větev z `buildExportContent` (ponechat jen CSV, nebo delegovat na `buildTcxXml`).
   - V `buildTcxXml` odmítnout export bez trackpointů (vyhodit srozumitelnou chybu), přesunout `xmlns:ns3` na `<TrainingCenterDatabase>`, rozdělit `<Track>` při časové mezeře > 3 s mezi po sobě jdoucími body a omezit HR na `[1, 255]` a Cadence na `[0, 254]`.

---

### P1 – Vážné chyby a funkční mezery

#### P1-1: Odpojení trenažéru a HR pásu uprostřed jízdy zanechává zamrzlá data a nemá rychlý reconnect
1. **Přesné místo:** `js/ble-ftms.js:296-297, 374-408`, `js/app.js:994-1008`
2. **Co je špatně a jak se to projeví v praxi:**  
   - `connectHR()` (`ble-ftms.js:385-408`) neregistruje `gattserverdisconnected`. Když se hrudní pás v garáži odpojí nebo vybije, `ble.hasHrDevice` zůstane `true`, UI stále hlásí „Připojeno“, `engine.hr` zamrzne na posledním tepu (např. 172 BPM) a po zbytek jízdy se zapisuje do grafu, EF, Decouplingu i `.tcx`!
   - `_onTrainerDisconnected()` (`ble-ftms.js:374-383`) nenuluje `engine.rawPower` ani `engine.cadence`. Výpadek BLE spojení uprostřed intervalu tak zanechá zamrzlé watty/kadenci a **Auto-Pause se nikdy nespustí**.
   - Pro znovupřipojení musí zpocený uživatel v jízdě otevírat modal `Senzory` a znovu procházet systémový Bluetooth picker, přestože `this.trainerDevice.gatt.connect()` lze zavolat jedním klepnutím z lišty (a po reconnectu v `SLOPE` režimu znovu poslat `setSimulationGrade`).
   - Při opakovaném připojení na stejné `device` se pokaždé přidává nový `gattserverdisconnected` listener (`ble-ftms.js:297`), takže po 3 přepojeních se `_onTrainerDisconnected` spustí 3×.
3. **Konkrétní návrh opravy:**  
   - Přidat `gattserverdisconnected` i pro `hrDevice` (resetovat `this.hrDevice = null`, emitovat `{ connected: false }`, v `app.js` nastavit `engine.ingestHeartRate(0)` a obnovit `#hrStatusText`).
   - V `app.js` při `trainer-status` (`connected === false`) vynulovat `engine.ingestPowerSample(0)` a `engine.ingestCadence(0)` a zobrazit neinvazivní banner/tlačítko `Znovu připojit <zařízení>` (1-tap `device.gatt.connect()` + znovunastavení notifikací a aktuálního `targetWatts`/`slopePercent`).
   - Používat `{ once: true }` nebo ukládat odkaz na handler a volat `removeEventListener` před přidáním nového.

---

#### P1-2: `requestAnimationFrame` 2.5D silnice běží 60×/s i mimo pohled Silnice (a GPX mapa dělá 4×/s WebGL resize)
1. **Přesné místo:** `js/views/road25d.js:107-115, 284-298`, `js/app.js:131, 467, 1311`, `js/views/gpx-3d.js:183-195, 530`
2. **Co je špatně a jak se to projeví v praxi:**  
   - `setViewMode()` (`app.js:131`) volá pouze `roadView.setActive(false)`, ale nikdy nezavolá `roadView.stop()`. Smyčka `requestAnimationFrame` v `road25d.js:286-289` tak běží **60× za sekundu nepřetržitě** i v režimu `Pro HUD` (navzdory jeho deklaraci „zero-animation“ pro úsporu baterie), Video a 3D GPX, a na každém snímku volá `engine.getState()`, čímž alokuje celý snapshot objekt včetně `metrics.getSnapshot()` a interpolace GPX!
   - `updateHUD()` (`app.js:467`) navíc každých 250 ms překresluje DOM všech prvků `proHudView` i tehdy, když je `proHudSection` skryté.
   - `gpx-3d.js:530` volá `drawElevationProfile()`, které při každém 250ms renderu volá `resizeProfileCanvas()` → `getBoundingClientRect()` (nucený layout reflow) a `map.resize()` (WebGL resize!).
3. **Konkrétní návrh opravy:**  
   - V `setViewMode` při přepnutí ze Silnice volat `roadView.stop()` a při přepnutí zpět `roadView.start(() => engine.getState())`.
   - Do `proHudView` přidat `setActive` a v `render()` vracet ihned při `!active` (a vyrenderovat při aktivaci).
   - V `gpx-3d.js` volat `resizeProfileCanvas()` a `map.resize()` jen na `window.resize` a při přepnutí pohledu na `gpx`, nikoli v každém `render()` tiku.

---

#### P1-3: Neúplná obnova z IndexedDB (ztráta GPX trasy), nulování vzdálenosti při načtení GPX za jízdy a race conditions úložiště
1. **Přesné místo:** `js/engine.js:445-453, 742-818`, `js/storage.js:50-128`, `js/app.js:860-866, 1225-1232, 1281-1288`
2. **Co je špatně a jak se to projeví v praxi:**  
   - **Ověřeno živě v prohlížeči:** `exportSessionState()` neukládá `gpxRoute` ani `gpxSlopeToTrainer`. Po reloadu stránky a kliknutí na „Obnovit trénink“ se čas a metriky obnoví, ale nahraná/demo GPX trasa zmizí (`"Žádná trasa"`) a přenos sklonu spadne na `VYP`.
   - `restoreSessionState()` (`engine.js:769-818`) ignoruje v záznamu uložené `ftp`, `cp`, `wPrimeKJ`, `lthr`, `maxHr`, `riderWeightKg` a neaktualizuje `metrics.configure(...)` před `metrics.restoreState(...)` — pokud byla `wPrimeKJ` jiná než výchozí, ořízne se `wPrimeBalJ` na špatné maximum.
   - **Ověřeno živě v prohlížeči:** `setGpxRoute()` (`engine.js:447-448`) při nahrání GPX uprostřed jízdy natvrdo vynuluje `this.virtualDistanceM = 0` a `this.distanceKm = 0` (`0.3 km → 0.0 km`), což znehodnotí celkovou vzdálenost i výpočet vzdálenosti lapů v `summarizeLaps()` (`js/export.js:110-112`: záporná/nulová delta).
   - `saveActiveSession` každých 5 s otevírá nové DB spojení, bez zámku přepisuje rostoucí pole `samples` (u 2h jízdy 7 200 objektů = několik MB každých 5 s), může závodit s `clearActiveSession()` při resetu/ukončení a na `pagehide` se async operace nemusí dokončit.
3. **Konkrétní návrh opravy:**  
   - Oddělit `this.rideDistanceM` (monotónní celková vzdálenost pro `.tcx` a HUD) od `this.gpxRouteDistanceM` (pozice na GPX trase, kterou jedinou `setGpxRoute` vynuluje).
   - Ukládat do IndexedDB `gpxRoute` (nebo příznak `isDemoGpx` + surové body) a `gpxSlopeToTrainer`; v `restoreSessionState()` obnovit i parametry jezdce.
   - V `storage.js` držet jedno DB spojení, serializovat operace přes frontu/promise chain a ukládat nové `samples` přírůstkově (nebo méně často se synchronizovaným flush).

---

#### P1-4: Fyziologické nepřesnosti a chyby hodin enginu (pauza, přepnutí aplikace na pozadí, skip bloků, $O(N^2)$ Decoupling)
1. **Přesné místo:** `js/engine.js:568-606, 821-825, 950-989, 1004-1024`, `js/metrics.js:234-264, 285-287`
2. **Co je špatně a jak se to projeví v praxi:**  
   - **Zamrzlá regenerace $W'\text{bal}$ v pauze:** Během `PAUSED` a `AUTO_PAUSED` se nevolá `stepWPrimeBalance`, takže po 2 minutách odpočinku má jezdec v HUDu stále vyčerpanou anaerobní rezervu z konce intervalu.
   - **Kontaminace NP a průměrného výkonu:** 3 sekundy nulového výkonu před aktivací Auto-Pause se zapíšou do `metrics.recordSecond()` a srazí NP/AvgW; po návratu z dlouhé pauzy zůstane `rolling30s` okno naplněné předpauzovými hodnotami a spojí nesouvislé úseky.
   - **Ztráta času na pozadí (`dtSec <= 2.0`):** Na Androidu Chrome po přepnutí do jiné aplikace zpomalí `setInterval` (např. na 1× za 60 s). Řádek `engine.js:824` však `dtSec` ořeže na `Math.min(2.0, ...)`, takže po návratu po minutě utečou jen 2 sekundy tréninku (hodiny nejsou „drift-free“).
   - **Rozbití osy času a souhrnu při `nextInterval()` / `prevInterval()`:** `nextInterval()` (`engine.js:571`) přičte přeskočenou dobu do `elapsedSec`, čímž falešně navýší celkový čas jízdy a přeskočí hydratační připomínky. `prevInterval()` (`engine.js:589-594`) naopak `elapsedSec` odečte, ale `this.records` ponechá — nové vzorky mají nižší `r.sec` než předchozí a graf kreslí čáru pozpátku.
   - **Duplicitní timestampy v 1Hz smyčce:** Pokud `dtSec >= 1` (`engine.js:952-966`), všechny vzorky vytvořené ve `while` smyčce dostanou identické `timestampIso = new Date(nowMs).toISOString()` → duplicitní `<Time>` v `.tcx`.
   - **Přeskakování krátkých bloků a $O(N^2)$ výkon:** Konec bloku (`engine.js:1004`) používá `if (rem <= 0)` místo `while (rem <= 0)`, takže při větším `dtSec` přeskočí jen jeden blok. `metrics.js:260-262` přepočítává celý `computeAerobicDecoupling` každou sekundu ($O(N^2)$ alokací na 2h jízdě) a `ef` (`metrics.js:287`) dělí celojízdní `npRaw` (včetně úseků bez HR) průměrem jen z validních HR vzorků.
3. **Konkrétní návrh opravy:**  
   - Oddělit `workoutTimelineSec` (pozice v předpisu pro skoky `nextInterval`/`prevInterval`) od `activeRideSec` (monotónní reálně odjetý čas pro `records`, graf, hydrataci a souhrn).
   - Při pauze aktualizovat $W'\text{bal}$ s `P = 0` podle reálného času pauzy; po dlouhé pauze resetovat `rolling30s` buffer.
   - Zrušit 2s strop při aktivní jízdě (případně inkrementovat `timestampIso` po `+1000 ms` krocích v `while` smyčce) a použít `while (rem <= 0)` pro přechod bloků.
   - Přepočítávat `decouplingPct` jen každých 15–30 s (nebo inkrementálně).

---

#### P1-5: Race conditions mezi Bias, Pre-ramp, Soft Resume a GPX SLOPE přenosem
1. **Přesné místo:** `js/engine.js:608-614, 634-636, 663-670, 929-948, 1072-1085`
2. **Co je špatně a jak se to projeví v praxi:**  
   - Pokud uživatel změní Bias (`+5%`) během aktivního Pre-rampu (posledních 1,5 s před dalším blokem), `adjustBias()` (`engine.js:611`) okamžitě pošle cíl aktuálního končícího bloku s `force: true` a o 250 ms později `tick()` znovu pošle vyšší cíl dalšího bloku — trenažér cukne dolů a hned nahoru.
   - Při zapnutém `gpxSlopeToTrainer` v režimu `SLOPE` umožní UI klikat na `-0.5 %` / `+0.5 %`, ale `tick()` (`engine.js:944-945`) hodnotu do 1 sekundy přepíše zpět sklonem z GPX.
   - Při přepnutí `ERG → SLOPE` se zapnutým `gpxSlopeToTrainer` pošle `setControlMode()` (`engine.js:636`) nejdřív starý manuální `this.slopePercent` a vzápětí ho `tick()` přepíše GPX sklonem.
3. **Konkrétní návrh opravy:**  
   - V `adjustBias()` ověřit, zda není aktivní `computePreRampTarget(...)`, a v tom případě poslat aktualizovaný Pre-ramp cíl.
   - Pro kombinaci GPX + manuální úprava sklonu buď udržovat oddělený `slopeOffsetPercent`, nebo při ručním zásahu `gpxSlopeToTrainer` vypnout s informativním toastem; v `setControlMode('SLOPE')` rovnou použít aktivní GPX sklon, pokud je zapnutý.

---

#### P1-6: Screen Wake Lock se neobnoví po návratu z jiné aplikace během Auto-Pause a uniká sentinel
1. **Přesné místo:** `js/app.js:922-926, 1269-1279`, `js/ble-ftms.js:410-429`, `index.html:43`
2. **Co je špatně a jak se to projeví v praxi:**  
   - Handler `visibilitychange` (`app.js:1270`) žádá o Wake Lock jen při `engine.isRunning` (`status === 'RUNNING'`). Když uživatel na Androidu během Auto-Pause krátce přepne do hudby/YouTube a vrátí se zpět, `status` je `AUTO_PAUSED`, Wake Lock se neobnoví, ani `auto-resume` (`app.js:922`) ho znovu nepožádá — displej během jízdy zhasne.
   - `requestWakeLock()` (`ble-ftms.js:410-421`) volá `navigator.wakeLock.request('screen')` bez uvolnění předchozího aktivního sentinelu (`this.wakeLock` se přepíše).
   - `#wakeLockBadge` má `hidden sm:flex` (`index.html:43`), takže na mobilu uživatel vůbec nevidí, zda zámek obrazovky drží.
3. **Konkrétní návrh opravy:**  
   - Obnovovat Wake Lock v `visibilitychange` pro `RUNNING` i `AUTO_PAUSED` a také při `auto-resume`.
   - V `requestWakeLock()` před novým požadavkem zkontrolovat `!this.wakeLock?.released` (pokud drží, nepožadovat duplicitní, jinak starý uvolnit) a v `release` handleru nastavit `this.wakeLock = null`.
   - Zobrazit kompaktní indikátor Wake Locku i na mobilních šířkách.

---

#### P1-7: Chyby v parsování `.zwo`, `.gpx` a nedokonalé ukládání/validace Intervals.icu API
1. **Přesné místo:** `js/intervals.js:123, 139-165, 423-514`, `js/gpx.js:121, 123, 138`, `js/app.js:1263-1267`
2. **Co je špatně a jak se to projeví v praxi:**  
   - **`parseZwoXml` (`intervals.js:123`):** Regex `<(Warmup|Cooldown|Ramp|SteadyState|FreeRide|IntervalsT)` nemá příznak `/i` a `attrs` čte case-sensitivně (`attrs.Duration`, `attrs.Power`) — ověřeno v Node.js, že `<steadystate Duration="60" Power="0.8"/>` vyhodí chybu `"Žádné platné kroky"`. Navíc `Number(attrs.Power) || 0.65` přepíše legitimní `Power="0"` (0 W / volný sjezd) na 65 % FTP, stejná chyba je u `Duration="0"`, `PowerLow="0"`, `OffPower="0"`. `<FreeRide>` bez atributu `Power` vnutí 65 % FTP ERG.
   - **`parseGpxXml` (`gpx.js:121, 138`):** Podporuje pouze `<trkpt>`, nikoli `<rtept>` (trasy z Mapy.cz / Strava Route Builderu selžou). Pokud první body GPX nemají `<ele>`, inicializuje se `lastEle = 0` — na prvním bodu s reálnou výškou (např. `500 m`) tak vznikne falešný 500m útes a `+25 %` sklon (ověřeno v Node.js).
   - **Intervals.icu síť & UI (`intervals.js:425-494`, `app.js:1263`):** Všem třem `fetch()` voláním chybí `AbortController` timeout (při zamrzlé garážové síti visí spinner donekonečna). `btoa('API_KEY:' + apiKey)` vyhodí `InvalidCharacterError` při non-Latin1 znaku v API klíči. V `app.js:1263` chybí `inpAthleteId` a `inpApiKey` v poli elementů s automatickým uložením na `change` — když uživatel zadá klíč a zavře modal bez kliknutí na „Načíst“, klíč se neuloží!
3. **Konkrétní návrh opravy:**  
   - V `parseZwoXml` použít `/i`, normalizovat klíče atributů na lowercase a nahradit `||` za `Number.isFinite(...)`; podporovat `FreeRide` bez vnuťování 65 % FTP.
   - V `parseGpxXml` podporovat `<rtept>` jako fallback a po načtení bodů zpětně doplnit úvodní chybějící výšky z prvního bodu s platným `<ele>`.
   - Přidat 15s `AbortController` timeout do `intervals.js`, validovat ASCII pro `apiKey` a přidat `inpAthleteId`, `inpApiKey` do `change` listenerů v `app.js:1263`.

---

#### P1-8: Mobilní UX — hlavička bere 40,9 % výšky v Landscape, 12 prvků pod 56×56 px, zakrytý jezdec v 3D GPX a duplicitní banner
1. **Přesné místo:** `index.html:19-79, 117-127, 137, 283`, `js/views/gpx-3d.js:86-103`, `js/app.js:300-322`
2. **Co je špatně a jak se to projeví v praxi (ověřeno měřením v prohlížeči):**  
   - **Landscape `844×390`:** Sticky `<header>` má výšku **103,5 px (26,5 % viewportu)** bez simulátoru a **159,5 px (40,9 %)** se simulátorem. V Silnici je vidět jen horních ~218 px cesty (jezdec, všechny metriky i tlačítko START jsou pod ohybem); v Pro HUD jsou spodní tlačítka Bias uříznutá na `y = 390`.
   - **Portrait `390×844` — dotykové cíle `< 56×56 px`:** Pravidlo `.agent/rules/architecture.md:12` požaduje min. `56×56 px` pro ovládání v potu. Reálně selhává **12 viditelných prvků**: `#btnViewRoad` (`59×28`), `#btnViewPro` (`69×28`), `#btnViewVideo` (`54×28`), `#btnViewGpx` (`65×28`), `#btnPiP` (`41×30`), `#btnMute` (`37×38`), `#btnShortcutsHelp` (`37×38`), `#btnSimToggle` (`76×30`), `Tréninky` (`76×28`), `Senzory` (`89×30`), `#btnSmooth` (`68×21`) a label `Ref. km/h:` (`55×16,5`).
   - **3D GPX na `390×844`:** Horní plovoucí strip (`TRASA GPX`, `SKLON / VÝŠKA`, `RYCHLOST`) se zalomí na 2 řádky, zabere ~55 % z 256px mapy a zakryje žlutý marker jezdce.
   - **Duplicitní banner & chybějící odpočet:** V Silnici se při Auto-Pause / Soft Resume zobrazí současně `#roadStatusBanner` i `#hudStatusBar` pod sebou se stejným textem. Naopak `#countdownOverlay` (3-2-1) je uvnitř `#roadSection`, takže v Pro HUD, Video a 3D GPX není odpočet vůbec vidět. `#topToast` (`fixed top-16`) na mobilu překrývá obsah karet/grafu.
3. **Konkrétní návrh opravy:**  
   - Na malých výškách (`max-height: 500px` / landscape mobil) zrušit `sticky` na `<header>` a zkompaktnit horní lištu do 1 řádku (sekundární ikony schovat do menu „Více“ nebo modalu).
   - Zvětšit primární dotykové prvky (`#btnSmooth`, přepínače pohledů/módů, tlačítka v hlavičce) na min. 48–56 px nebo přesunout přepínač pohledů do spodní ergonomické lišty.
   - V `gpx-3d.js` sloučit horní telemetry badge do kompaktní jednořádkové lišty; `#countdownOverlay` přesunout na úroveň `fixed` přes všechny pohledy; skrýt `#hudStatusBar` v režimu `road`, když je viditelný `#roadStatusBanner`.

---

#### P1-9: Riziko `NaN`/`Infinity` při `ftp = 0` / `maxHr = 0` a XSS přes `innerHTML`
1. **Přesné místo:** `js/engine.js:400-405`, `js/metrics.js:83-94, 138-145`, `js/ble-ftms.js:111-116`, `js/intervals.js:72`, `js/app.js:402, 431, 729-735, 749, 830-836`
2. **Co je špatně a jak se to projeví v praxi:**  
   - Volání `engine.setAthleteConfig({ ftp: 0, cp: 0, maxHr: 0 })` (ověřeno v Node.js) nastaví `engine.ftp = 0`, `engine.maxHr = 0`. V `app.js:402` (`displayPower / s.ftp`) a `431` (`s.hr / s.maxHr`) pak vznikne `Infinity % FTP` / `NaN % max`. V `parseIntervalsWorkoutDoc({ ftp: 0, ... }, 0)` vznikne text `"NaN % FTP"`. `stepWPrimeBalance(NaN, ...)` propustí `NaN`, a `encodeTargetPowerCommand(NaN)` vyrobí `[0x05, 0x00, 0x00]` (0 W místo bezpečného minima 30 W!).
   - `app.js:729-735`, `749` a `830-836` vkládají `w.name`, `err.message` a `lap.name` z externích XML/API zdrojů přímo do `innerHTML` bez escapování.
3. **Konkrétní návrh opravy:**  
   - Validovat a clampovat `ftp`, `cp`, `wPrimeKJ`, `lthr`, `maxHr` přímo v `setAthleteConfig()` a v konstruktoru `MetricsTracker`; v `encodeTargetPowerCommand` ošetřit `!Number.isFinite(watts)` fallbackem na `100` (nikdy `0`).
   - Nahradit `innerHTML` v seznamu Intervals.icu tréninků a tabulce lapů v `app.js` bezpečnou konstrukcí DOM elementů pomocí `createElement` + `textContent`.

---

### P2 – Architektonický a kódový dluh

#### P2-1: `gpx-3d.js` permanentně cachuje selhání MapLibre CDN a nemá timeout
1. **Přesné místo:** `js/views/gpx-3d.js:7-34, 415-420`
2. **Co je špatně a jak se to projeví v praxi:** Pokud se při prvním otevření `3D GPX` nepodaří načíst MapLibre z `unpkg.com` (výpadek Wi-Fi v garáži), `maplibrePromise` zůstane trvale rejected a `mapFailed = true` zablokuje mapu až do reloadu stránky, i když se síť později obnoví. Skript nemá ani timeout.
3. **Konkrétní návrh opravy:** Při `onerror` / timeoutu resetovat `maplibrePromise = null`, `mapFailed = false` (povolit retry při dalším přepnutí na pohled `gpx` nebo tlačítkem „Zkusit znovu“) a přidat 8s timeout načtení skriptu.

#### P2-2: Duplicitní pole v 1Hz záznamech (`records`) a zbytečné překreslování grafu 4× za sekundu
1. **Přesné místo:** `js/engine.js:968-982`, `js/app.js:473-576, 858`
2. **Co je špatně a jak se to projeví v praxi:** Každý 1Hz objekt v `engine.records` ukládá všechna pole dvakrát (`time` + `timestampIso`, `power` + `watts`, `speed` + `speedMps`, `dist` + `distanceM`), což zdvojnásobuje paměťovou stopu v RAM i objem zápisu do IndexedDB každých 5 s. Zároveň `drawChart(s)` na každém 250ms `state-change` znovu vymaže a projde všechny tisíce bodů v `s.records` i při změně jediné desetiny sekundy.
3. **Konkrétní návrh opravy:** Ukládat v `records` jen kanonické názvy polí (a v `export.js` / `buildExportContent` číst jednotný formát) a omezit překreslování `drawChart` na 1 Hz (nebo oddělit statické pozadí bloků do offscreen canvasu).

#### P2-3: Mrtvý kód, nepoužívané exporty a nečištěné prostředky
1. **Přesné místo:** `js/engine.js:118-176, 261-267`, `js/metrics.js:12-17`, `js/audio.js:38-40, 52-54`, `js/views/video-sync.js:169-174`, `js/app.js:72`, `js/gpx.js:98-107, 121-142`
2. **Co je špatně a jak se to projeví v praxi:** Mrtvá TCX větev v `buildExportContent`, nepoužívané gettery (`ergMode`, `ergBiasPct`), nepoužívané čisté funkce (`computeSmoothedPower`, `isMuted`, `isVoiceCoachEnabled`), metoda `videoView.destroy()` nikdy nevolaná (při případném unmountu zůstane `ObjectURL`), zastaralý komentář `// 'road' | 'pro'` na `app.js:72`, chybějící dekódování numerických XML entit (`&#38;`, `&#x27;`) v `gpx.js`/`intervals.js` a spojování oddělených `<trkseg>` v jeden souvislý segment.
3. **Konkrétní návrh opravy:** Pročistit mrtvé exporty, spojit TCX export do jediného zdroje pravdy (`export.js`), doplnit dekódování `&#...;` entit a oddělit více `<trkseg>` bez falešného sčítání vzdálenosti vzdušnou čarou.

#### P2-4: Značná slepá místa testovací sady (`tests/*.test.mjs`)
1. **Přesné místo:** `tests/core.test.mjs`, `tests/phase1.test.mjs`, `tests/phase2.test.mjs`, `tests/phase3.test.mjs`, `tests/phase4.test.mjs`
2. **Co je špatně a jak se to projeví v praxi:** 26 testů vzbuzuje falešný pocit jistoty, ale testují jen čisté happy-path funkce. Zcela chybí testy pro:
   - `BleFtmsController` (GATT fronta při chybě/timeoutu, `0x80` chybové kódy `0x02..0x05`, `gattserverdisconnected`, `encodeTargetPowerCommand(NaN)`).
   - `storage.js` (reálné chování serializace/obnovy mimo predikát `isRecoverableSession`).
   - `WorkoutEngine` v okrajových stavech: Auto-Pause na `0x1818` bez kadence, `nextInterval`/`prevInterval` dopad na `elapsedSec` a `records`, `setGpxRoute` za běhu, `dtSec > 2 s` na pozadí, pauzovaný $W'\text{bal}$, `ftp = 0`.
   - `intervals.js` & `gpx.js`: `power_zone`, `freeride`, lowercase ZWO tagy, `Power="0"`, `<rtept>`, chybějící úvodní `<ele>`.
   - `export.js`: 0 vzorků, pauza uvnitř lapu (`<Track>` split), HR > 255 / Cadence > 254.
3. **Konkrétní návrh opravy:** Doplnit unit testy pro všechny výše uvedené scénáře s mockem GATT charakteristiky a `FakeTimers`/krokovaným `nowFn`.

---

### P3 – Návrhy vylepšení a chybějící funkce pro garáž

| # | Návrh vylepšení | Přínos | Pracnost | Popis |
|---|---|---|---|---|
| **P3-1** | **Offline PWA balíček (lokální CSS + `sw.js`)** | Kritický | Střední | Umožní spolehlivě spustit kokpit v garáži i bez Wi-Fi (viz také P0-1). |
| **P3-2** | **Kompaktní 2-sloupcový Landscape layout pro mobil** | Vysoký | Střední | Telefon na řídítkách v landscape potřebuje vedle sebe Silnici/Profil a klíčové metriky + velká tlačítka bez scrollování. |
| **P3-3** | **1-tap BLE Reconnect + indikátor „Signál ztracen X s“** | Vysoký | Nízká–Střední | V potu uprostřed VO2max intervalu bez hledání modalu a Bluetooth pickeru. |
| **P3-4** | **Ochrana proti ERG „Spiral of Death“** | Vysoký | Nízká | Když kadence v nadprahovém intervalu klesne pod ~50 RPM na >2 s, dočasně snížit ERG odpor (např. na 65 % FTP), aby šlo pedály znovu roztočit. |
| **P3-5** | **Archiv posledních 5–10 dokončených jízd v IndexedDB** | Vysoký | Nízká–Střední | Ochrana před ztrátou tréninku, pokud uživatel v Souhrnu omylem klikne na „Zavřít a vyčistit“ před stažením `.tcx`. |
| **P3-6** | **Režim zvuku (Vše / Jen pípání / Ticho) + krátký hlas pro 30/30** | Střední–Vysoký | Velmi nízká | U 30/30 intervalů dlouhé věty „Za deset sekund...“ ruší; oddělit hlas od 3-2-1 pípání. |
| **P3-7** | **Přehled zbývajících bloků + tlačítko ručního Lapu** | Střední–Vysoký | Nízká–Střední | V 2×10 (30/30) jezdec vidí nejen „Krok 15/43“, ale „Zbývá 4×30/30 do pauzy“ + možnost rozdělit lap ručně. |
| **P3-8** | **Globální 3-2-1 odpočet a vizuální Target Gauge (±10 W)** | Střední | Nízká | Odpočet viditelný i v Pro HUD / Video / 3D GPX a intuitivní barevný ukazatel odchylky výkonu. |

---

## 4. Navrhovaný plán oprav ve 3 malých, bezpečných dávkách

### Dávka 1 — Bezpečnost jízdy, BLE & Offline základ (P0)
- **Rozsah:**
  1. Lokální kritické CSS / `.hidden` fallback + odstranění nepinovaného `cdn.tailwindcss.com` (příprava lokální kopie CSS + `sw.js`).
  2. Přepis GATT fronty v `js/ble-ftms.js`: `writeValueWithResponse()` + timeout `2500 ms`, koalescence `0x05`/`0x11`, aktualizace cache až po úspěchu, čekání na `0x80` indikaci s auto-retry při `0x05 CONTROL NOT PERMITTED` a `0x00 Request Control` při `workout-start`.
  3. Oprava Auto-Pause bez kadence (`cadence === 0 && rawPower < 20`) v `js/engine.js`.
  4. Oprava `power_zone` / `freeride` / sport filtru v `js/intervals.js`.
  5. Oprava `#chartCanvas` resize overflow (`min-w-0 overflow-hidden` + absolutní pozicování canvasu).
  6. Oprava TCX XSD (`<Lap>` guard, `<Track>` split při pauze, limity HR/Cadence, root `xmlns:ns3`, odstranění mrtvé TCX větve z `engine.js`).
- **Ověření po dávce:** `node --test tests/*.test.mjs` + nové unit testy na BLE frontu, `power_zone` a TCX XSD + prohlížečový test offline režimu a otočení `844×390 → 390×844`.

### Dávka 2 — Spolehlivost dat, fyziologie a recovery (P1 jádro)
- **Rozsah:**
  1. HR `gattserverdisconnected`, nulování výkonu/kadence při výpadku trenažéru a 1-tap reconnect banner v `js/ble-ftms.js` a `js/app.js`.
  2. Zastavení `roadView` `requestAnimationFrame` mimo režim Silnice, `setActive` guard v `pro-hud.js`, odstranění `map.resize()` thrashingu v `gpx-3d.js` + reset failed cache CDN.
  3. Perzistence `gpxRoute` + `gpxSlopeToTrainer` v IndexedDB, oddělení `rideDistanceM` od `gpxRouteDistanceM`, DB serializační fronta v `js/storage.js`.
  4. Oddělení `activeRideSec` od `workoutTimelineSec`, regenerace $W'\text{bal}$ v pauze, odstranění 2s stropu `dtSec`, `while (rem <= 0)`, inkrementální timestamp v 1Hz smyčce a throttling `computeAerobicDecoupling`.
  5. Oprava race conditions (Bias vs Pre-ramp, GPX vs manuální SLOPE) a obnova Wake Locku při `AUTO_PAUSED`/`auto-resume`.
  6. Oprava edge cases v `parseZwoXml`/`parseGpxXml`, `AbortController` timeouty pro Intervals.icu a `NaN`/XSS ochrany.
- **Ověření po dávce:** Rozšířená testovací sada `node --test` + kompletní E2E scénář v prohlížeči včetně reloadu s aktivním GPX.

### Dávka 3 — Mobilní ergonomie v garáži a testovací dluh (P1 UX + P2/P3)
- **Rozsah:**
  1. Kompaktní hlavička a 2-sloupcové rozložení pro Mobile Landscape (`844×390`), zvětšení dotykových cílů na `≥ 56×56 px`, jednořádkový overlay v 3D GPX, odstranění duplicitního status banneru a přesun 3-2-1 odpočtu přes všechny pohledy.
  2. Auto-save `inpAthleteId`/`inpApiKey` na `change`, vyčištění duplicitních polí v `records` a pročištění mrtvého kódu.
  3. Vybrané P3 funkce s nejvyšším poměrem přínos/pracnost: historie posledních jízd v IndexedDB, ochrana proti ERG „spiral of death“ a oddělené ovládání zvuku/hlasu.
- **Ověření po dávce:** Vizuální a dotykový audit v prohlížeči (`390×844` i `844×390` + kontrola 0 konzolových chyb) a plný průchod `node --test tests/*.test.mjs`.
