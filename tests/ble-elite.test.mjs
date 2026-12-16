import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BleFtmsController,
  CSC_SERVICE_UUID,
  ELITE_SERVICE_UUID
} from '../js/ble-ftms.js';

function withMockBluetooth(requestDeviceImpl, fn) {
  const originalDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      bluetooth: {
        requestDevice: requestDeviceImpl
      }
    },
    configurable: true,
    writable: true
  });

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (originalDesc) {
        Object.defineProperty(globalThis, 'navigator', originalDesc);
      } else {
        delete globalThis.navigator;
      }
    });
}

function createMockCharacteristic(uuid, properties = {}) {
  const listeners = new Map();
  return {
    uuid,
    properties,
    addEventListener(type, cb) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(cb);
    },
    removeEventListener(type, cb) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((x) => x !== cb));
    },
    async startNotifications() {},
    emitValue(dataView) {
      const list = listeners.get('characteristicvaluechanged') || [];
      for (const cb of list) {
        cb({ target: { value: dataView } });
      }
    }
  };
}

test('connectTrainer uses extended filters for FTMS, Cycling Power, Elite UUID, and Rampa/Elite name prefixes', async () => {
  assert.equal(ELITE_SERVICE_UUID, '347b0001-7635-408b-8918-8ff3949ce592');
  assert.equal(CSC_SERVICE_UUID, 0x1816);

  const calls = [];
  const bikeDataChar = createMockCharacteristic('00002ad2-0000-1000-8000-00805f9b34fb', { notify: true });
  const ctrlChar = createMockCharacteristic('00002ad9-0000-1000-8000-00805f9b34fb', {
    write: true,
    indicate: true
  });
  ctrlChar.writeValueWithResponse = async () => {};

  const mockDevice = {
    name: 'Rampa 123',
    addEventListener() {},
    removeEventListener() {},
    gatt: {
      connected: true,
      async connect() {
        return {
          async getPrimaryServices() {
            return [
              {
                uuid: '00001826-0000-1000-8000-00805f9b34fb',
                async getCharacteristics() {
                  return [bikeDataChar, ctrlChar];
                }
              }
            ];
          },
          async getPrimaryService(uuid) {
            if (uuid === 0x1826) {
              return {
                async getCharacteristic(charUuid) {
                  if (charUuid === 0x2AD2) return bikeDataChar;
                  if (charUuid === 0x2AD9) return ctrlChar;
                  throw new Error('Unknown characteristic');
                }
              };
            }
            throw new Error('Unknown service');
          }
        };
      }
    }
  };

  await withMockBluetooth(async (options) => {
    calls.push(options);
    return mockDevice;
  }, async () => {
    const ble = new BleFtmsController({ writeTimeoutMs: 50, responseTimeoutMs: 20, postWriteDelayMs: 5 });
    const logs = [];
    ble.addEventListener('log', (e) => logs.push(e.detail.message));

    const ok = await ble.connectTrainer();
    assert.equal(ok, true);
    assert.equal(calls.length, 1);

    assert.deepEqual(calls[0], {
      filters: [
        { services: [0x1826] },
        { services: [0x1818] },
        { services: [ELITE_SERVICE_UUID] },
        { namePrefix: 'Rampa' },
        { namePrefix: 'Elite' },
        { namePrefix: 'ELITE' }
      ],
      optionalServices: [0x1826, 0x1818, 0x1816, ELITE_SERVICE_UUID]
    });

    assert.ok(logs.some((m) => m.includes('Služba: 00001826-0000-1000-8000-00805f9b34fb')));
    assert.ok(logs.some((m) => m.includes('00002ad9-0000-1000-8000-00805f9b34fb [write,indicate]')));

    // Wait briefly for queued init commands to settle before test exit
    await new Promise((r) => setTimeout(r, 70));
  });
});

test('connectTrainer({ acceptAll: true }) uses acceptAllDevices fallback with all optionalServices', async () => {
  const calls = [];
  await withMockBluetooth(async (options) => {
    calls.push(options);
    throw new Error('User cancelled');
  }, async () => {
    const ble = new BleFtmsController();
    const ok = await ble.connectTrainer({ acceptAll: true });
    assert.equal(ok, false);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      acceptAllDevices: true,
      optionalServices: [0x1826, 0x1818, 0x1816, ELITE_SERVICE_UUID]
    });
  });
});

test('connectTrainer logs GATT services and connects gracefully via Cycling Power (0x1818) when FTMS is missing', async () => {
  const cpChar = createMockCharacteristic('00002a63-0000-1000-8000-00805f9b34fb', {
    read: true,
    notify: true
  });
  const eliteChar = createMockCharacteristic('347b0012-7635-408b-8918-8ff3949ce592', {
    write: true,
    notify: true,
    indicate: true
  });

  const mockDevice = {
    name: 'Elite Rampa',
    addEventListener() {},
    removeEventListener() {},
    gatt: {
      connected: true,
      async connect() {
        return {
          async getPrimaryServices() {
            return [
              {
                uuid: '00001818-0000-1000-8000-00805f9b34fb',
                async getCharacteristics() {
                  return [cpChar];
                }
              },
              {
                uuid: ELITE_SERVICE_UUID,
                async getCharacteristics() {
                  return [eliteChar];
                }
              }
            ];
          },
          async getPrimaryService(uuid) {
            if (uuid === 0x1818) {
              return {
                async getCharacteristic(charUuid) {
                  if (charUuid === 0x2A63) return cpChar;
                  throw new Error('Not found');
                }
              };
            }
            throw new Error(`Service ${uuid} not supported`);
          }
        };
      }
    }
  };

  await withMockBluetooth(async () => mockDevice, async () => {
    const ble = new BleFtmsController();
    const logs = [];
    const toasts = [];
    const statuses = [];
    const powers = [];

    ble.addEventListener('log', (e) => logs.push(e.detail.message));
    ble.addEventListener('toast', (e) => toasts.push(e.detail.message));
    ble.addEventListener('trainer-status', (e) => statuses.push(e.detail));
    ble.addEventListener('power-data', (e) => powers.push(e.detail.power));

    const ok = await ble.connectTrainer();
    assert.equal(ok, true);
    assert.equal(ble.hasControlChar, false);
    assert.deepEqual(statuses, [{ connected: true, name: 'Elite Rampa', mode: 'Power Only' }]);

    const expectedMsg = 'Připojeno jen pro čtení wattů (bez FTMS) – zkontroluj diagnostický log.';
    assert.ok(logs.includes(expectedMsg));
    assert.ok(toasts.includes(expectedMsg));
    assert.ok(logs.some((m) => m.includes(`Služba: ${ELITE_SERVICE_UUID}`)));
    assert.ok(logs.some((m) => m.includes('347b0012-7635-408b-8918-8ff3949ce592 [write,notify,indicate]')));

    const dv = new DataView(new ArrayBuffer(4));
    dv.setUint16(0, 0x0000, true);
    dv.setInt16(2, 215, true);
    cpChar.emitValue(dv);
    assert.deepEqual(powers, [215]);
  });
});
