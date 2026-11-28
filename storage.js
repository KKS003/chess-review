let connection;

function openDatabase() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open('replay-chess-local', 1);

      request.onupgradeneeded = () => request.result.createObjectStore('data');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          connection = undefined;
        };
        resolve(db);
      };
    }).catch(error => {
      connection = undefined;
      throw error;
    });
  }

  return connection;
}

async function run(mode, operation) {
  const db = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('data', mode);
    const request = operation(transaction.objectStore('data'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error || new Error('Storage operation cancelled.'));
  });
}

export function read(key) {
  return run('readonly', store => store.get(key)).catch(() => undefined);
}

export function write(key, value) {
  return run('readwrite', store => store.put(value, key)).catch(() => undefined);
}

export async function hash(text) {
  if (!globalThis.crypto?.subtle) return text;

  try {
    const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return text;
  }
}