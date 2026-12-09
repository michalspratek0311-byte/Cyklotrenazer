export const DB_NAME = 'garaz_cockpit_db';
export const DB_VERSION = 1;
export const STORE_NAME = 'sessions';
export const ACTIVE_SESSION_ID = 'active_session';
export const MAX_RECOVERY_AGE_MS = 12 * 60 * 60 * 1000;
export const MIN_RECOVERY_ELAPSED_SEC = 10;

/**
 * Pure check whether a stored session qualifies for crash recovery.
 * @param {object|null|undefined} session
 * @param {number} nowMs
 * @returns {boolean}
 */
export function isRecoverableSession(session, nowMs = Date.now()) {
  if (!session || typeof session !== 'object') return false;
  if (typeof session.elapsedSec !== 'number' || session.elapsedSec <= MIN_RECOVERY_ELAPSED_SEC) {
    return false;
  }
  if (!Array.isArray(session.steps) || session.steps.length === 0) {
    return false;
  }
  if (typeof session.updatedAt !== 'number') {
    return false;
  }
  return nowMs - session.updatedAt < MAX_RECOVERY_AGE_MS;
}

function openDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Persist current active ride state to IndexedDB.
 * @param {object} sessionData
 * @returns {Promise<boolean>}
 */
export async function saveActiveSession(sessionData) {
  try {
    const db = await openDb();
    if (!db) return false;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record = {
        ...sessionData,
        id: ACTIVE_SESSION_ID,
        updatedAt: sessionData.updatedAt ?? Date.now()
      };
      store.put(record);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch (e) {
    return false;
  }
}

/**
 * Load stored active ride session from IndexedDB if any.
 * @returns {Promise<object|null>}
 */
export async function loadActiveSession() {
  try {
    const db = await openDb();
    if (!db) return null;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(ACTIVE_SESSION_ID);
      req.onsuccess = () => {
        const res = req.result || null;
        db.close();
        resolve(res);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch (e) {
    return null;
  }
}

/**
 * Remove stored active ride session from IndexedDB.
 * @returns {Promise<boolean>}
 */
export async function clearActiveSession() {
  try {
    const db = await openDb();
    if (!db) return false;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(ACTIVE_SESSION_ID);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch (e) {
    return false;
  }
}
