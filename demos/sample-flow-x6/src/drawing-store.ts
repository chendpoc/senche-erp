const database = 'senche-sample-drawings';
const store = 'drawings';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      const request = operation(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export async function addDrawing(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 8 * 1024 * 1024) {
    throw new Error('请选择不超过 8 MB 的 PNG、JPEG 或 WebP 图片。');
  }
  const id = crypto.randomUUID();
  await run('readwrite', (files) => files.put(file, id));
  return { id, name: file.name, note: '' };
}

export function getDrawing(id: string): Promise<Blob | undefined> {
  return run<Blob | undefined>('readonly', (files) => files.get(id));
}
