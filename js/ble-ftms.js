function toDataView(input) {
  if (!input) return null;
  if (input instanceof DataView) return input;
  if (ArrayBuffer.isView(input)) {
    return new DataView(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) {
    return new DataView(input);
  }
  return null;
}

/**
 * Pure parser for Bluetooth GSS v9 Indoor Bike Data (0x2AD2).
 * @param {DataView|ArrayBufferView|ArrayBuffer} input
 * @returns {{ speedKmh: number|null, cadence: number|null, power: number|null, heartRate: number|null } | null}
 */
export function parseIndoorBikeData(input) {
  const dv = toDataView(input);
  if (!dv || dv.byteLength < 2) return null;

  const flags = dv.getUint16(0, true);
  let offset = 2;

  let speedKmh = null;
  let cadence = null;
  let power = null;
  let heartRate = null;

  // Bit 0: More Data (INVERTED! 0 = Instantaneous Speed IS present)
  if ((flags & 0x0001) === 0 && offset + 2 <= dv.byteLength) {
    speedKmh = dv.getUint16(offset, true) * 0.01;
    offset += 2;
  }
  // Bit 1: Average Speed present
  if ((flags & 0x0002) !== 0 && offset + 2 <= dv.byteLength) {
    offset += 2;
  }
  // Bit 2: Instantaneous Cadence present (UINT16 * 0.5 RPM)
  if ((flags & 0x0004) !== 0 && offset + 2 <= dv.byteLength) {
    cadence = Math.round(dv.getUint16(offset, true) * 0.5);
    offset += 2;
  }
  // Bit 3: Average Cadence present
  if ((flags & 0x0008) !== 0 && offset + 2 <= dv.byteLength) {
    offset += 2;
  }
  // Bit 4: Total Distance present (UINT24 = 3 bytes)
  if ((flags & 0x0010) !== 0 && offset + 3 <= dv.byteLength) {
    offset += 3;
  }
  // Bit 5: Resistance Level present (SINT16)
  if ((flags & 0x0020) !== 0 && offset + 2 <= dv.byteLength) {
    offset += 2;
  }
  // Bit 6: Instantaneous Power present (SINT16 in Watts)
  if ((flags & 0x0040) !== 0 && offset + 2 <= dv.byteLength) {
    power = Math.max(0, dv.getInt16(offset, true));
    offset += 2;
  }
  // Bit 7: Average Power present (SINT16)
  if ((flags & 0x0080) !== 0 && offset + 2 <= dv.byteLength) {
    offset += 2;
  }
  // Bit 8: Expended Energy present (UINT16 + UINT16 + UINT8 = 5 bytes)
  if ((flags & 0x0100) !== 0 && offset + 5 <= dv.byteLength) {
    offset += 5;
  }
  // Bit 9: Heart Rate present (UINT8)
  if ((flags & 0x0200) !== 0 && offset + 1 <= dv.byteLength) {
    const hr = dv.getUint8(offset);
    if (hr > 0) heartRate = hr;
    offset += 1;
  }

  return { speedKmh, cadence, power, heartRate };
}

/**
 * Pure parser for Cycling Power Measurement (0x2A63).
 * @param {DataView|ArrayBufferView|ArrayBuffer} input
 * @returns {{ power: number } | null}
 */
export function parseCyclingPowerData(input) {
  const dv = toDataView(input);
  if (!dv || dv.byteLength < 4) return null;
  return { power: Math.max(0, dv.getInt16(2, true)) };
}

/**
 * Pure parser for Heart Rate Measurement (0x2A37).
 * @param {DataView|ArrayBufferView|ArrayBuffer} input
 * @returns {{ heartRate: number } | null}
 */
export function parseHeartRateData(input) {
  const dv = toDataView(input);
  if (!dv || dv.byteLength < 2) return null;
  const flags = dv.getUint8(0);
  const heartRate = (flags & 0x01) && dv.byteLength >= 3
    ? dv.getUint16(1, true)
    : dv.getUint8(1);
  return { heartRate };
}

/**
 * Pure encoder for FTMS Set Target Power (OpCode 0x05, SINT16 little-endian).
 * Clamps watts to [30, 1500].
 * @param {number} watts
 * @returns {Uint8Array}
 */
export function encodeTargetPowerCommand(watts) {
  const clamped = Math.max(30, Math.min(1500, Math.round(watts)));
  const lo = clamped & 0xFF;
  const hi = (clamped >> 8) & 0xFF;
  return new Uint8Array([0x05, lo, hi]);
}

/**
 * Pure encoder for FTMS Set Indoor Bike Simulation Parameters (OpCode 0x11, 7 bytes).
 * Grade is clamped to [-20, +20] % with 0.01 % resolution (SINT16 LE).
 * Wind speed resolution: 0.001 m/s (SINT16 LE).
 * Crr resolution: 0.0001 (UINT8, default 0.004 -> 40).
 * Cw resolution: 0.01 kg/m (UINT8, default 0.51 -> 51).
 * @param {number} gradePercent
 * @param {number} crr
 * @param {number} cw
 * @param {number} windSpeedMps
 * @returns {Uint8Array}
 */
export function encodeSimulationCommand(gradePercent, crr = 0.004, cw = 0.51, windSpeedMps = 0) {
  const buf = new ArrayBuffer(7);
  const dv = new DataView(buf);

  const windRaw = Math.max(-32768, Math.min(32767, Math.round((Number(windSpeedMps) || 0) * 1000)));
  const clampedGrade = Math.max(-20, Math.min(20, Number(gradePercent) || 0));
  const gradeRaw = Math.round(clampedGrade * 100);
  const crrRaw = Math.max(0, Math.min(255, Math.round((Number(crr) || 0) * 10000)));
  const cwRaw = Math.max(0, Math.min(255, Math.round((Number(cw) || 0) * 100)));

  dv.setUint8(0, 0x11);
  dv.setInt16(1, windRaw, true);
  dv.setInt16(3, gradeRaw, true);
  dv.setUint8(5, crrRaw);
  dv.setUint8(6, cwRaw);

  return new Uint8Array(buf);
}

/**
 * Pure parser for FTMS Control Point indication/response (0x2AD9).
 * @param {DataView|ArrayBufferView|ArrayBuffer} input
 */
export function parseFtmsControlResponse(input) {
  const dv = toDataView(input);
  if (!dv) return null;
  const bytes = Array.from(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength));
  const hex = bytes.map(b => b.toString(16).padStart(2, '0')).join(' ');
  if (bytes[0] === 0x80 && bytes.length >= 3) {
    const requestOpCode = bytes[1];
    const resultCode = bytes[2];
    const statusMap = {
      1: 'SUCCESS',
      2: 'NOT SUPPORTED',
      3: 'INVALID PARAM',
      4: 'FAILED',
      5: 'CONTROL NOT PERMITTED'
    };
    return {
      hex,
      requestOpCode,
      resultCode,
      statusText: statusMap[resultCode] || String(resultCode)
    };
  }
  return { hex, requestOpCode: null, resultCode: null, statusText: null };
}

/**
 * Web Bluetooth FTMS & Heart Rate controller with sequential GATT command queue
 * and Screen Wake Lock management. Emits events via EventTarget without touching the DOM.
 */
export class BleFtmsController extends EventTarget {
  constructor() {
    super();
    this.trainerDevice = null;
    this.ftmsControlChar = null;
    this.hrDevice = null;
    this.bleQueue = [];
    this.bleBusy = false;
    this.lastSentErgWatts = null;
    this.lastSentGrade = null;
    this.wakeLock = null;
  }

  get hasControlChar() {
    return Boolean(this.ftmsControlChar);
  }

  get hasHrDevice() {
    return Boolean(this.hrDevice);
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  _log(message) {
    this._emit('log', { message });
  }

  _toast(message, duration = 3000) {
    this._emit('toast', { message, duration });
  }

  resetLastSentErg() {
    this.lastSentErgWatts = null;
    this.lastSentGrade = null;
  }

  enqueueCommand(bytes, desc = '') {
    if (!this.ftmsControlChar) return;
    this.bleQueue.push({ bytes: new Uint8Array(bytes), desc });
    this._processQueue();
  }

  async _processQueue() {
    if (this.bleBusy || this.bleQueue.length === 0 || !this.ftmsControlChar) return;
    this.bleBusy = true;
    const cmd = this.bleQueue.shift();
    try {
      await this.ftmsControlChar.writeValue(cmd.bytes);
      const hex = Array.from(cmd.bytes).map(b => b.toString(16).padStart(2, '0')).join(' ');
      this._log(`TX FTMS [${hex}] ${cmd.desc}`);
    } catch (err) {
      this._log(`ERR TX (${cmd.desc}): ${err.message}`);
    } finally {
      // Small safety delay for trainers that need breathing room between GATT writes
      setTimeout(() => {
        this.bleBusy = false;
        this._processQueue();
      }, 120);
    }
  }

  sendTargetPower(watts, { force = false } = {}) {
    const clamped = Math.max(30, Math.min(1500, Math.round(watts)));
    if (!force && this.lastSentErgWatts === clamped) return;
    this.lastSentErgWatts = clamped;
    this.lastSentGrade = null;

    if (!this.ftmsControlChar) return;
    this.enqueueCommand(encodeTargetPowerCommand(clamped), `Set Target Power = ${clamped} W`);
  }

  setSimulationGrade(gradePercent, { force = false, crr = 0.004, cw = 0.51, windSpeedMps = 0 } = {}) {
    const clamped = Math.max(-20, Math.min(20, Number(gradePercent) || 0));
    const rounded = Math.round(clamped * 100) / 100;
    if (!force && this.lastSentGrade === rounded) return;
    this.lastSentGrade = rounded;
    this.lastSentErgWatts = null;

    if (!this.ftmsControlChar) return;
    this.enqueueCommand(
      encodeSimulationCommand(rounded, crr, cw, windSpeedMps),
      `Set Simulation Grade = ${rounded.toFixed(1)}%`
    );
  }

  sendStartOrResume() {
    if (!this.ftmsControlChar) return;
    this.enqueueCommand([0x07], 'Start/Resume');
  }

  sendPause() {
    if (!this.ftmsControlChar) return;
    this.enqueueCommand([0x08, 0x02], 'Pause');
  }

  sendStop() {
    if (!this.ftmsControlChar) return;
    this.enqueueCommand([0x08, 0x01], 'Stop');
  }

  async connectTrainer() {
    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      this._toast('Web Bluetooth není v tomto prohlížeči podporován (použij Chrome na Androidu/PC).', 4500);
      return;
    }
    try {
      this._log('Vyhledávám trenažér (FTMS 0x1826 / Power 0x1818)...');
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [0x1826] }, { services: [0x1818] }],
        optionalServices: [0x1826, 0x1818, 0x180D]
      });

      this.trainerDevice = device;
      device.addEventListener('gattserverdisconnected', () => this._onTrainerDisconnected());

      this._log(`Připojuji k: ${device.name || 'Neznámý trenažér'}...`);
      const server = await device.gatt.connect();

      let connectedFTMS = false;
      try {
        const ftms = await server.getPrimaryService(0x1826);
        this._log('Nalezena služba FTMS (0x1826)');

        // Indoor Bike Data (0x2AD2)
        const bikeData = await ftms.getCharacteristic(0x2AD2);
        await bikeData.startNotifications();
        bikeData.addEventListener('characteristicvaluechanged', (event) => {
          const parsed = parseIndoorBikeData(event.target.value);
          if (parsed) this._emit('bike-data', parsed);
        });
        this._log('Aktivovány notifikace Indoor Bike Data (0x2AD2)');

        // FTMS Control Point (0x2AD9)
        try {
          const ctrl = await ftms.getCharacteristic(0x2AD9);
          this.ftmsControlChar = ctrl;
          await ctrl.startNotifications();
          ctrl.addEventListener('characteristicvaluechanged', (event) => {
            const resp = parseFtmsControlResponse(event.target.value);
            if (!resp) return;
            if (resp.requestOpCode !== null) {
              const reqOp = resp.requestOpCode.toString(16).padStart(2, '0');
              this._log(`RX FTMS [${resp.hex}] Op 0x${reqOp} -> ${resp.statusText}`);
            } else {
              this._log(`RX FTMS [${resp.hex}]`);
            }
          });
          this._log('Aktivovány indikace Control Point (0x2AD9)');

          // Init sequence: Request Control (0x00) -> Start/Resume (0x07)
          this.enqueueCommand([0x00], 'Request Control');
          this.enqueueCommand([0x07], 'Start or Resume');
          this.lastSentErgWatts = null;
        } catch (ctrlErr) {
          this._log(`Varování: Control Point (0x2AD9) nedostupný: ${ctrlErr.message}`);
        }
        connectedFTMS = true;
      } catch (ftmsErr) {
        this._log('FTMS nenalezeno, zkouším fallback Cycling Power (0x1818)...');
      }

      if (!connectedFTMS) {
        const cps = await server.getPrimaryService(0x1818);
        const cpChar = await cps.getCharacteristic(0x2A63);
        await cpChar.startNotifications();
        cpChar.addEventListener('characteristicvaluechanged', (event) => {
          const parsed = parseCyclingPowerData(event.target.value);
          if (parsed) this._emit('power-data', parsed);
        });
        this._log('Připojeno přes Cycling Power (0x1818) – pouze čtení dat.');
      }

      this._emit('trainer-status', {
        connected: true,
        name: device.name || 'Trenažér BLE',
        mode: connectedFTMS ? 'FTMS ERG' : 'Power Only'
      });
      this._toast(`Připojeno: ${device.name || 'Trenažér'}`);
    } catch (err) {
      this._log(`Chyba připojení: ${err.message}`);
      this._toast('Připojení zrušeno nebo selhalo.');
    }
  }

  disconnectTrainer() {
    if (this.trainerDevice && this.trainerDevice.gatt.connected) {
      this.trainerDevice.gatt.disconnect();
    }
  }

  _onTrainerDisconnected() {
    this._log('Trenažér odpojen (gattserverdisconnected).');
    this.ftmsControlChar = null;
    this.bleQueue = [];
    this.bleBusy = false;
    this.lastSentErgWatts = null;
    this.lastSentGrade = null;
    this._emit('trainer-status', { connected: false, name: '', mode: '' });
    this._toast('Trenažér byl odpojen!', 4000);
  }

  async connectHR() {
    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      this._toast('Web Bluetooth není podporován.');
      return;
    }
    try {
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [0x180D] }]
      });
      this.hrDevice = device;
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(0x180D);
      const char = await service.getCharacteristic(0x2A37);
      await char.startNotifications();
      char.addEventListener('characteristicvaluechanged', (e) => {
        const parsed = parseHeartRateData(e.target.value);
        if (parsed) this._emit('hr-data', parsed);
      });
      this._emit('hr-status', { connected: true, name: device.name || 'HR Senzor' });
      this._toast(`Tep připojen: ${device.name || 'HR'}`);
    } catch (err) {
      this._log(`HR chyba: ${err.message}`);
    }
  }

  async requestWakeLock() {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    try {
      this.wakeLock = await navigator.wakeLock.request('screen');
      this._emit('wakelock-change', { active: true });
      this.wakeLock.addEventListener('release', () => {
        this._emit('wakelock-change', { active: false });
      });
    } catch (e) {
      this._emit('wakelock-change', { active: false });
    }
  }

  releaseWakeLock() {
    if (this.wakeLock) {
      this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    }
    this._emit('wakelock-change', { active: false });
  }
}
