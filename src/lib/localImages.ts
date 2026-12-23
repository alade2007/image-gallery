const DB_NAME = 'luma.gallery'
const STORE_NAME = 'kv'
const IMAGES_KEY = 'images'
const LEGACY_KEY = 'luma.gallery.images'

type LocalImage = { cloud?: boolean }

function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const openRequest = indexedDB.open(DB_NAME, 1)
    openRequest.onupgradeneeded = () => {
      if (!openRequest.result.objectStoreNames.contains(STORE_NAME)) {
        openRequest.result.createObjectStore(STORE_NAME)
      }
    }
    openRequest.onerror = () => reject(openRequest.error ?? new Error('Could not open browser image storage.'))
    openRequest.onsuccess = () => {
      const database = openRequest.result
      let transaction: IDBTransaction
      try {
        transaction = database.transaction(STORE_NAME, mode)
        const request = action(transaction.objectStore(STORE_NAME))
        let result: T
        request.onsuccess = () => { result = request.result }
        request.onerror = () => transaction.abort()
        transaction.oncomplete = () => {
          database.close()
          resolve(result!)
        }
        transaction.onabort = () => {
          database.close()
          reject(transaction.error ?? request.error ?? new Error('Browser image storage transaction failed.'))
        }
        transaction.onerror = () => {
          database.close()
          reject(transaction.error ?? new Error('Browser image storage transaction failed.'))
        }
      } catch (error) {
        database.close()
        reject(error)
      }
    }
  })
}

export async function saveLocalImages<T>(images: T[]): Promise<void> {
  await run('readwrite', (store) => store.put(images, IMAGES_KEY))
}

export async function loadLocalImages<T extends LocalImage>(): Promise<T[]> {
  const stored = await run<T[] | undefined>('readonly', (store) => store.get(IMAGES_KEY))
  if (stored !== undefined) return stored

  let legacy: T[]
  try {
    legacy = (JSON.parse(localStorage.getItem(LEGACY_KEY) ?? '[]') as T[]).filter((image) => !image.cloud)
  } catch {
    legacy = []
  }

  await saveLocalImages(legacy)
  localStorage.removeItem(LEGACY_KEY)
  return legacy
}
