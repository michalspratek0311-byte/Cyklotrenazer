export const ELITE_SERVICE_UUID = '347b0001-7635-408b-8918-8ff3949ce592';
export const CSC_SERVICE_UUID = 0x1816;

function formatCharacteristicProperties(props) {
  if (!props) return 'none';
  const flags = [];
  if (props.read) flags.push('read');
  if (props.write) flags.push('write');
  if (props.writeWithoutResponse) flags.push('writeWithoutResponse');
  if (props.notify) flags.push('notify');
  if (props.indicate) flags.push('indicate');
  return flags.length > 0 ? flags.join(',') : 'none';
}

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
  const num = Number(watts);
  const safe = Number.isFinite(num) ? num : 100;
  const clamped = Math.max(30, Math.min(1500, Math.round(safe)));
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
  constructor({ writeTimeoutMs = 2500, responseTimeoutMs = 1500, postWriteDelayMs = 120 } = {}) {
    super();
    this.writeTimeoutMs = writeTimeoutMs;
    this.responseTimeoutMs = responseTimeoutMs;
    this.postWriteDelayMs = postWriteDelayMs;
    this.trainerDevice = null;
    this.lastTrainerDevice = null;
    this.ftmsControlChar = null;
    this.hrDevice = null;
    this.lastHrDevice = null;
    this.bleQueue = [];
    this.bleBusy = false;
    this.hasControl = false;
    this._connectionGeneration = 0;
    this._pendingIndication = null;
    this._postWriteTimer = null;
    this._boundControlHandler = null;
    this._trainerManualDisconnect = false;
    this._boundTrainerDisconnect = () => this._onTrainerDisconnected();
    this._boundHrDisconnect = () => this._onHrDisconnected();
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

  _clearTimersAndPending() {
    if (this._postWriteTimer !== null) {
      clearTimeout(this._postWriteTimer);
      this._postWriteTimer = null;
    }
    if (this._pendingIndication) {
      this._pendingIndication.cancel();
      this._pendingIndication = null;
    }
  }

  attachControlCharacteristic(ctrl) {
    this._connectionGeneration++;
    this._clearTimersAndPending();
    if (this.ftmsControlChar && this._boundControlHandler && typeof this.ftmsControlChar.removeEventListener === 'function') {
      this.ftmsControlChar.removeEventListener('characteristicvaluechanged', this._boundControlHandler);
    }
    this.ftmsControlChar = ctrl || null;
    this.bleQueue = [];
    this.bleBusy = false;
    this.hasControl = false;
    this.lastSentErgWatts = null;
    this.lastSentGrade = null;
    this._boundControlHandler = null;

    if (ctrl && typeof ctrl.addEventListener === 'function') {
      this._boundControlHandler = (event) => {
        const val = event?.target?.value ?? event?.value ?? event;
        this._handleControlIndication(val);
      };
      ctrl.addEventListener('characteristicvaluechanged', this._boundControlHandler);
    }
  }

  _handleControlIndication(value) {
    const resp = parseFtmsControlResponse(value);
    if (!resp) return;
    if (resp.requestOpCode !== null) {
      const reqOp = resp.requestOpCode.toString(16).padStart(2, '0');
      this._log(`RX FTMS [${resp.hex}] Op 0x${reqOp} -> ${resp.statusText}`);
    } else {
      this._log(`RX FTMS [${resp.hex}]`);
    }

    if (
      resp.requestOpCode !== null &&
      this._pendingIndication &&
      this._pendingIndication.opCode === resp.requestOpCode
    ) {
      const pending = this._pendingIndication;
      this._pendingIndication = null;
      pending.resolve(resp);
    }
  }

  _createResponseWaiter(opCode, generation) {
    if (this._pendingIndication) {
      this._pendingIndication.cancel();
      this._pendingIndication = null;
    }
    let timerId = null;
    let settled = false;
    let resolveFn;

    const finish = (val) => {
      if (settled) return;
      settled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if (this._pendingIndication && this._pendingIndication.opCode === opCode && this._pendingIndication.generation === generation) {
        this._pendingIndication = null;
      }
      resolveFn(val);
    };

    const promise = new Promise((resolve) => {
      resolveFn = resolve;
      timerId = setTimeout(() => finish({ timedOut: true }), this.responseTimeoutMs);
    });

    const entry = {
      opCode,
      generation,
      resolve: finish,
      cancel: () => finish({ cancelled: true })
    };
    this._pendingIndication = entry;
    return { promise, cancel: entry.cancel };
  }

  async _writeWithTimeout(char, bytes) {
    let timerId = null;
    const writePromise =
      typeof char.writeValueWithResponse === 'function'
        ? char.writeValueWithResponse(bytes)
        : char.writeValue(bytes);

    const timeoutPromise = new Promise((_, reject) => {
      timerId = setTimeout(() => {
        reject(new Error(`Timeout zápisu FTMS (${this.writeTimeoutMs} ms)`));
      }, this.writeTimeoutMs);
    });

    try {
      return await Promise.race([Promise.resolve(writePromise), timeoutPromise]);
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    }
  }

  enqueueCommand(bytes, desc = '', meta = {}) {
    if (!this.ftmsControlChar) return;
    const payload = new Uint8Array(bytes);
    if (payload.length === 0) return;
    const opCode = payload[0];

    // Coalesce pending Set Target Power (0x05) or Set Simulation Parameters (0x11)
    if (opCode === 0x05 || opCode === 0x11) {
      this.bleQueue = this.bleQueue.filter((item) => item.opCode !== opCode);
    }

    this.bleQueue.push({
      bytes: payload,
      desc,
      opCode,
      retryCount: meta.retryCount || 0,
      cacheType: meta.cacheType || null,
      cacheValue: meta.cacheValue ?? null
    });
    this._processQueue();
  }

  async _processQueue() {
    if (this.bleBusy || this.bleQueue.length === 0 || !this.ftmsControlChar) return;
    const gen = this._connectionGeneration;
    const char = this.ftmsControlChar;
    this.bleBusy = true;
    const cmd = this.bleQueue.shift();
    const waiter = this._createResponseWaiter(cmd.opCode, gen);

    try {
      await this._writeWithTimeout(char, cmd.bytes);
      if (gen !== this._connectionGeneration) {
        waiter.cancel();
        return;
      }

      const hex = Array.from(cmd.bytes).map((b) => b.toString(16).padStart(2, '0')).join(' ');
      this._log(`TX FTMS [${hex}] ${cmd.desc}`);

      const resp = await waiter.promise;
      if (gen !== this._connectionGeneration || resp?.cancelled) return;

      if (resp?.timedOut || resp?.resultCode === 0x01) {
        if (cmd.opCode === 0x00) {
          this.hasControl = true;
        } else if (cmd.opCode === 0x08 && cmd.bytes[1] === 0x01) {
          this.hasControl = false;
        }

        if (cmd.cacheType === 'erg') {
          this.lastSentErgWatts = cmd.cacheValue;
          this.lastSentGrade = null;
        } else if (cmd.cacheType === 'grade') {
          this.lastSentGrade = cmd.cacheValue;
          this.lastSentErgWatts = null;
        }
      } else if (resp?.resultCode === 0x05) {
        // CONTROL NOT PERMITTED -> release control cache, re-request 0x00 and retry once
        this.hasControl = false;
        this.lastSentErgWatts = null;
        this.lastSentGrade = null;

        if (cmd.opCode !== 0x00 && cmd.retryCount < 1) {
          this._log(`FTMS 0x05 CONTROL NOT PERMITTED (${cmd.desc}) – obnovuji 0x00 Request Control a opakuji.`);
          this.bleQueue.unshift(
            {
              bytes: new Uint8Array([0x00]),
              desc: 'Request Control (auto-obnova)',
              opCode: 0x00,
              retryCount: 0,
              cacheType: null,
              cacheValue: null
            },
            {
              ...cmd,
              retryCount: cmd.retryCount + 1
            }
          );
        } else {
          if (cmd.opCode === 0x00) {
            this.bleQueue = this.bleQueue.filter((item) => !(item.retryCount > 0));
          }
          this._emit('ftms-error', {
            opCode: cmd.opCode,
            resultCode: resp.resultCode,
            statusText: resp.statusText,
            desc: cmd.desc
          });
        }
      } else {
        if (cmd.opCode === 0x00) {
          this.hasControl = false;
          this.bleQueue = this.bleQueue.filter((item) => !(item.retryCount > 0));
        }
        this._emit('ftms-error', {
          opCode: cmd.opCode,
          resultCode: resp?.resultCode ?? null,
          statusText: resp?.statusText || 'FAILED',
          desc: cmd.desc
        });
      }
    } catch (err) {
      waiter.cancel();
      if (gen === this._connectionGeneration) {
        this._log(`ERR TX (${cmd.desc}): ${err.message}`);
      }
    } finally {
      if (gen === this._connectionGeneration) {
        this._postWriteTimer = setTimeout(() => {
          if (gen !== this._connectionGeneration) return;
          this._postWriteTimer = null;
          this.bleBusy = false;
          this._processQueue();
        }, this.postWriteDelayMs);
      }
    }
  }

  sendRequestControl() {
    if (!this.ftmsControlChar) return;
    this.enqueueCommand([0x00], 'Request Control');
  }

  sendTargetPower(watts, { force = false } = {}) {
    if (!this.ftmsControlChar) return;
    const num = Number(watts);
    const safe = Number.isFinite(num) ? num : 100;
    const clamped = Math.max(30, Math.min(1500, Math.round(safe)));
    if (!force && this.lastSentErgWatts === clamped) return;

    this.enqueueCommand(encodeTargetPowerCommand(clamped), `Set Target Power = ${clamped} W`, {
      cacheType: 'erg',
      cacheValue: clamped
    });
  }

  setSimulationGrade(gradePercent, { force = false, crr = 0.004, cw = 0.51, windSpeedMps = 0 } = {}) {
    if (!this.ftmsControlChar) return;
    const num = Number(gradePercent);
    const clamped = Math.max(-20, Math.min(20, Number.isFinite(num) ? num : 0));
    const rounded = Math.round(clamped * 100) / 100;
    if (!force && this.lastSentGrade === rounded) return;

    this.enqueueCommand(
      encodeSimulationCommand(rounded, crr, cw, windSpeedMps),
      `Set Simulation Grade = ${rounded.toFixed(1)}%`,
      {
        cacheType: 'grade',
        cacheValue: rounded
      }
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

  async _logGattDiagnostics(server) {
    if (typeof server?.getPrimaryServices !== 'function') return;
    try {
      const services = await server.getPrimaryServices();
      this._log(`GATT diagnostika: nalezeno ${services.length} primárních služeb`);
      for (const service of services) {
        this._log(`  Služba: ${service.uuid}`);
        try {
          const chars = typeof service.getCharacteristics === 'function'
            ? await service.getCharacteristics()
            : [];
          if (chars.length === 0) {
            this._log('    (žádné charakteristiky)');
          } else {
            for (const char of chars) {
              this._log(`    Char: ${char.uuid} [${formatCharacteristicProperties(char.properties)}]`);
            }
          }
        } catch (charErr) {
          this._log(`    (nelze načíst charakteristiky: ${charErr.message})`);
        }
      }
    } catch (diagErr) {
      this._log(`GATT diagnostika nedostupná: ${diagErr.message}`);
    }
  }

  async _connectTrainerDevice(device) {
    if (!device) return false;
    if (this.trainerDevice && typeof this.trainerDevice.removeEventListener === 'function') {
      this.trainerDevice.removeEventListener('gattserverdisconnected', this._boundTrainerDisconnect);
    }

    this.trainerDevice = device;
    this.lastTrainerDevice = device;
    this._trainerManualDisconnect = false;
    if (typeof device.addEventListener === 'function') {
      device.addEventListener('gattserverdisconnected', this._boundTrainerDisconnect);
    }

    this._log(`Připojuji k: ${device.name || 'Neznámý trenažér'}...`);
    const server = await device.gatt.connect();
    await this._logGattDiagnostics(server);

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
        this.attachControlCharacteristic(ctrl);
        await ctrl.startNotifications();
        this._log('Aktivovány indikace Control Point (0x2AD9)');

        // Init sequence: Request Control (0x00) -> Start/Resume (0x07)
        this.sendRequestControl();
        this.sendStartOrResume();
      } catch (ctrlErr) {
        this._log(`Varování: Control Point (0x2AD9) nedostupný: ${ctrlErr.message}`);
      }
      connectedFTMS = true;
    } catch (ftmsErr) {
      this._log('FTMS nenalezeno, zkouším fallback Cycling Power (0x1818)...');
    }

    if (!connectedFTMS) {
      this.attachControlCharacteristic(null);
      try {
        const cps = await server.getPrimaryService(0x1818);
        const cpChar = await cps.getCharacteristic(0x2A63);
        await cpChar.startNotifications();
        cpChar.addEventListener('characteristicvaluechanged', (event) => {
          const parsed = parseCyclingPowerData(event.target.value);
          if (parsed) this._emit('power-data', parsed);
        });
        const powerOnlyMsg = 'Připojeno jen pro čtení wattů (bez FTMS) – zkontroluj diagnostický log.';
        this._log(powerOnlyMsg);
        this._emit('trainer-status', {
          connected: true,
          name: device.name || 'Trenažér BLE',
          mode: 'Power Only'
        });
        this._toast(powerOnlyMsg, 5000);
        return true;
      } catch (cpErr) {
        this._log(`Nenalezeno FTMS (0x1826) ani Cycling Power (0x1818) – zkontroluj diagnostický log (${cpErr.message}).`);
        this._toast('Nenalezeno FTMS ani Cycling Power – zkontroluj diagnostický log.', 5000);
        if (typeof device.removeEventListener === 'function') {
          device.removeEventListener('gattserverdisconnected', this._boundTrainerDisconnect);
        }
        if (device.gatt?.connected && typeof device.gatt.disconnect === 'function') {
          this._trainerManualDisconnect = true;
          device.gatt.disconnect();
          this._trainerManualDisconnect = false;
        }
        this.trainerDevice = null;
        return false;
      }
    }

    this._emit('trainer-status', {
      connected: true,
      name: device.name || 'Trenažér BLE',
      mode: 'FTMS ERG'
    });
    this._toast(`Připojeno: ${device.name || 'Trenažér'}`);
    return true;
  }

  async connectTrainer({ acceptAll = false } = {}) {
    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      this._toast('Web Bluetooth není v tomto prohlížeči podporován (použij Chrome na Androidu/PC).', 4500);
      return false;
    }
    try {
      const optionalServices = [0x1826, 0x1818, CSC_SERVICE_UUID, ELITE_SERVICE_UUID];
      let requestOptions;
      if (acceptAll) {
        this._log('Vyhledávám všechna BLE zařízení (fallback)...');
        requestOptions = {
          acceptAllDevices: true,
          optionalServices
        };
      } else {
        this._log('Vyhledávám trenažér (FTMS / Power / Elite Rampa)...');
        requestOptions = {
          filters: [
            { services: [0x1826] },
            { services: [0x1818] },
            { services: [ELITE_SERVICE_UUID] },
            { namePrefix: 'Rampa' },
            { namePrefix: 'Elite' },
            { namePrefix: 'ELITE' }
          ],
          optionalServices
        };
      }
      const device = await navigator.bluetooth.requestDevice(requestOptions);
      return await this._connectTrainerDevice(device);
    } catch (err) {
      this._log(`Chyba připojení: ${err.message}`);
      this._toast('Připojení zrušeno nebo selhalo.');
      return false;
    }
  }

  async reconnectTrainer() {
    const device = this.lastTrainerDevice || this.trainerDevice;
    if (!device || !device.gatt) {
      this._toast('Žádný předchozí trenažér k obnovení spojení.');
      return false;
    }
    try {
      this._log(`Obnovuji spojení s trenažérem ${device.name || 'Trenažér BLE'}...`);
      return await this._connectTrainerDevice(device);
    } catch (err) {
      this._log(`Znovupřipojení selhalo: ${err.message}`);
      this._toast('Znovupřipojení trenažéru selhalo. Zkus to znovu nebo přes Senzory.', 4000);
      return false;
    }
  }

  disconnectTrainer() {
    if (this.trainerDevice && this.trainerDevice.gatt.connected) {
      this._trainerManualDisconnect = true;
      this.trainerDevice.gatt.disconnect();
    }
  }

  _onTrainerDisconnected() {
    const unexpected = !this._trainerManualDisconnect;
    this._trainerManualDisconnect = false;
    const lastName = this.lastTrainerDevice?.name || this.trainerDevice?.name || 'Trenažér BLE';
    this._log('Trenažér odpojen (gattserverdisconnected).');
    this._connectionGeneration++;
    this._clearTimersAndPending();
    if (this.ftmsControlChar && this._boundControlHandler && typeof this.ftmsControlChar.removeEventListener === 'function') {
      this.ftmsControlChar.removeEventListener('characteristicvaluechanged', this._boundControlHandler);
    }
    this.ftmsControlChar = null;
    this._boundControlHandler = null;
    this.bleQueue = [];
    this.bleBusy = false;
    this.hasControl = false;
    this.lastSentErgWatts = null;
    this.lastSentGrade = null;
    this._emit('trainer-status', {
      connected: false,
      name: '',
      mode: '',
      unexpected,
      canReconnect: Boolean(this.lastTrainerDevice || this.trainerDevice),
      lastName
    });
    this._toast('Trenažér byl odpojen!', 4000);
  }

  async connectHR() {
    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      this._toast('Web Bluetooth není podporován.');
      return false;
    }
    try {
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [0x180D] }]
      });
      if (this.hrDevice && typeof this.hrDevice.removeEventListener === 'function') {
        this.hrDevice.removeEventListener('gattserverdisconnected', this._boundHrDisconnect);
        if (this.hrDevice !== device && this.hrDevice.gatt?.connected) {
          this.hrDevice.gatt.disconnect();
        }
      }
      this.hrDevice = device;
      this.lastHrDevice = device;
      if (typeof device.addEventListener === 'function') {
        device.addEventListener('gattserverdisconnected', this._boundHrDisconnect);
      }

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
      return true;
    } catch (err) {
      this._log(`HR chyba: ${err.message}`);
      return false;
    }
  }

  _onHrDisconnected() {
    this._log('Snímač tepu odpojen (gattserverdisconnected).');
    this.hrDevice = null;
    this._emit('hr-status', { connected: false, name: '' });
    this._toast('Snímač tepu byl odpojen!', 4000);
  }

  async requestWakeLock() {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return false;
    if (this.wakeLock && !this.wakeLock.released) {
      this._emit('wakelock-change', { active: true });
      return true;
    }
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      this.wakeLock = sentinel;
      this._emit('wakelock-change', { active: true });
      sentinel.addEventListener('release', () => {
        if (this.wakeLock === sentinel) {
          this.wakeLock = null;
          this._emit('wakelock-change', { active: false });
        }
      });
      return true;
    } catch (e) {
      this.wakeLock = null;
      this._emit('wakelock-change', { active: false });
      return false;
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
