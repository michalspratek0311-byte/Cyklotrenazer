# Architektonická pravidla – Garáž Cockpit (Cyklotrenazer)

## Technologický stack a omezení
- Čistý statický web pro GitHub Pages: HTML5, CSS3, nativní ES6 moduly (`type="module"`).
- ŽÁDNÝ build krok, ŽÁDNÝ React/Vue/Angular, ŽÁDNÝ TypeScript, ŽÁDNÝ npm bundler (Vite/Webpack).
- Externí knihovny (např. MapLibre GL) načítat výhradně přes stabilní CDN (ESM/UMD) s pevnou verzí.
- Nulový backend: všechna nastavení a klíče (Intervals.icu Athlete ID, API Key, FTP/CP/W') zůstávají v `localStorage`; záznam probíhající jízdy ukládat průběžně do `IndexedDB` kvůli obnově po pádu prohlížeče.

## Hardwarová a tréninková pravidla
- BLE komunikace (`js/ble-ftms.js`) musí používat sekvenční frontu GATT příkazů (nikdy neposílat souběžné zápisy do FTMS Control Point).
- Zachovat a rozšiřovat vestavěný simulátor (watty, kadence, tep, simulace výpadku/pauzy), aby šlo 100 % UI a matematiky testovat bez fyzického trenažéru.
- Cílové zařízení: mobilní Chrome na Androidu (portrait i landscape), dotykové prvky minimálně 56×56 px pro ovládání v potu, povinný Screen Wake Lock během tréninku.

## Kvalita kódu a workflow
- Oddělit datové jádro (`engine.js`, `ble-ftms.js`, `intervals.js`) od vizuální vrstvy (`views/*`) pomocí čistého rozhraní (stavový objekt / EventTarget).
- Matematické funkce (NP, TSS, W'bal, Aerobic Decoupling, parsování FTMS bajtů) psát jako čisté funkce (pure functions) bez vazby na DOM, aby šly pokrýt rychlými testy v Node.js.
- Neměnit související moduly bez vysvětlení; po každé úpravě ověřit v prohlížeči nulový počet chyb v konzoli.