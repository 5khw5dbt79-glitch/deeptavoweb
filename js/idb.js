// idb.js — IndexedDB 冷存储层（conversations / sessions / avatars），支持增量按角色写入
const DB_NAME = 'tavo-web-db';
const DB_VERSION = 1;
const STORES = ['conversations', 'sessions', 'avatars'];

let dbPromise = null;

export function isSupported() {
  return typeof indexedDB !== 'undefined';
}

function openDB() {
  if (!isSupported()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('conversations')) {
          db.createObjectStore('conversations', { keyPath: 'characterId' });
        }
        if (!db.objectStoreNames.contains('sessions')) {
          db.createObjectStore('sessions', { keyPath: 'characterId' });
        }
        if (!db.objectStoreNames.contains('avatars')) {
          db.createObjectStore('avatars', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        console.warn('[idb] 打开 IndexedDB 失败，将回退到 localStorage', req.error);
        resolve(null);
      };
      req.onblocked = () => resolve(null);
    } catch (err) {
      console.warn('[idb] IndexedDB 不可用', err);
      resolve(null);
    }
  });
  return dbPromise;
}

export async function getAll(storeName) {
  const db = await openDB();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch (_) {
      resolve([]);
    }
  });
}

export async function put(storeName, value) {
  const db = await openDB();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch (_) {
      resolve(false);
    }
  });
}

export async function del(storeName, key) {
  const db = await openDB();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch (_) {
      resolve(false);
    }
  });
}

/** 单事务批量写入/删除，适合跨 store 的迁移、角色删除与会话归档 */
export async function writeBatch(ops = []) {
  if (!ops.length) return true;
  const db = await openDB();
  if (!db) return false;
  const stores = [...new Set(ops.map(o => o.store).filter(s => STORES.includes(s)))];
  if (!stores.length) return true;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(stores, 'readwrite');
      for (const op of ops) {
        const store = tx.objectStore(op.store);
        if (op.type === 'del') store.delete(op.key);
        else store.put(op.value);
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch (_) {
      resolve(false);
    }
  });
}

export async function clearAll() {
  const db = await openDB();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORES, 'readwrite');
      for (const name of STORES) tx.objectStore(name).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch (_) {
      resolve(false);
    }
  });
}
