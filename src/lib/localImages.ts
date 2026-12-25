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


const THUMBNAIL_KEY_PREFIX = 'image-thumbnail:'

export async function loadImageThumbnail(cacheKey: string): Promise<Blob | null> {
  const cached = await run<Blob | undefined>('readonly', (store) => store.get(`${THUMBNAIL_KEY_PREFIX}${cacheKey}`))
  return cached instanceof Blob ? cached : null
}

export async function saveImageThumbnail(cacheKey: string, thumbnail: Blob): Promise<void> {
  await run('readwrite', (store) => store.put(thumbnail, `${THUMBNAIL_KEY_PREFIX}${cacheKey}`))
}

export async function deleteImageThumbnail(cacheKey: string): Promise<void> {
  await run('readwrite', (store) => store.delete(`${THUMBNAIL_KEY_PREFIX}${cacheKey}`))
}

export async function clearCloudImageThumbnails(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const openRequest = indexedDB.open(DB_NAME, 1)
    openRequest.onerror = () => reject(openRequest.error ?? new Error('Could not open browser image storage.'))
    openRequest.onsuccess = () => {
      const database = openRequest.result
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      const keysRequest = store.getAllKeys()

      keysRequest.onsuccess = () => {
        for (const key of keysRequest.result) {
          if (typeof key === 'string' && key.startsWith(`${THUMBNAIL_KEY_PREFIX}cloud:`)) {
            store.delete(key)
          }
        }
      }
      keysRequest.onerror = () => transaction.abort()
      transaction.oncomplete = () => {
        database.close()
        resolve()
      }
      transaction.onabort = () => {
        database.close()
        reject(transaction.error ?? keysRequest.error ?? new Error('Could not clear cloud image thumbnails.'))
      }
      transaction.onerror = () => {
        database.close()
        reject(transaction.error ?? new Error('Could not clear cloud image thumbnails.'))
      }
    }
  })
}
