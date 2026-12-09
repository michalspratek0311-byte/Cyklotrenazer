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

let sharedDbPromise = null;
let dbOpQueue = Promise.resolve();

function openDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (sharedDbPromise) {
    return sharedDbPromise;
  }
  sharedDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        sharedDbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        sharedDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      sharedDbPromise = null;
      reject(req.error);
    };
  });
  return sharedDbPromise;
}

function enqueueDbOp(fn) {
  const next = dbOpQueue.then(fn, fn);
  dbOpQueue = next.catch(() => {});
  return next;
}

/**
 * Persist current active ride state to IndexedDB (serialized via internal queue).
 * @param {object} sessionData
 * @returns {Promise<boolean>}
 */
export function saveActiveSession(sessionData) {
  return enqueueDbOp(async () => {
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
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) {
      sharedDbPromise = null;
      return false;
    }
  });
}

/**
 * Load stored active ride session from IndexedDB if any.
 * @returns {Promise<object|null>}
 */
export function loadActiveSession() {
  return enqueueDbOp(async () => {
    try {
      const db = await openDb();
      if (!db) return null;
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(ACTIVE_SESSION_ID);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      sharedDbPromise = null;
      return null;
    }
  });
}

/**
 * Remove stored active ride session from IndexedDB (serialized via internal queue).
 * @returns {Promise<boolean>}
 */
export function clearActiveSession() {
  return enqueueDbOp(async () => {
    try {
      const db = await openDb();
      if (!db) return false;
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.delete(ACTIVE_SESSION_ID);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) {
      sharedDbPromise = null;
      return false;
    }
  });
}
