const DB_NAME = 'luma.gallery'
const STORE_NAME = 'kv'
const IMAGES_KEY = 'images'
const LEGACY_KEY = 'luma.gallery.images'

type LocalImage = { cloud?: boolean; url?: string; localBlob?: Blob }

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
  const persistentImages = await Promise.all(images.map(async (value) => {
    const image = value as T & LocalImage
    if (image.localBlob instanceof Blob) {
      return { ...image, url: '', localBlob: image.localBlob }
    }
    if (typeof image.url === 'string' && image.url.startsWith('blob:')) {
      const response = await fetch(image.url)
      if (!response.ok) throw new Error('Could not preserve a device-only image.')
      const localBlob = await response.blob()
      return { ...image, url: '', localBlob }
    }
    return image
  }))
  await run('readwrite', (store) => store.put(persistentImages, IMAGES_KEY))
}

export async function loadLocalImages<T extends LocalImage>(): Promise<T[]> {
  const stored = await run<T[] | undefined>('readonly', (store) => store.get(IMAGES_KEY))
  if (stored !== undefined) {
    return stored.map((image) => image.localBlob instanceof Blob
      ? { ...image, url: URL.createObjectURL(image.localBlob) }
      : image)
  }

  let legacy: T[]
  try {
    legacy = (JSON.parse(localStorage.getItem(LEGACY_KEY) ?? '[]') as T[]).filter((image) => !image.cloud)
  } catch {
    legacy = []
  }

  await saveLocalImages(legacy)
  localStorage.removeItem(LEGACY_KEY)
  return loadLocalImages<T>()
}
