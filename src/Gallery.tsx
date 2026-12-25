import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, FormEvent, SyntheticEvent } from 'react'
import type { User } from '@supabase/supabase-js'
import { Check, CheckCircle2, ChevronDown, Download, Eye, EyeOff, FolderPlus, Grid2X2, Heart, ImageOff, ImagePlus, Info, Link2, LoaderCircle, LogOut, Search, Share2, Trash2, Upload, UserRound, X, ChevronLeft, ChevronRight, ZoomIn, ZoomOut, RotateCcw, Maximize2, Minimize2, Pencil } from 'lucide-react'
import './Gallery.css'
import ThemeToggle from './theme/ThemeToggle'
import { supabase, isCloudConfigured } from './lib/supabase'
import { clearCloudImageThumbnails, deleteImageThumbnail, loadImageThumbnail, loadLocalImages, saveImageThumbnail, saveLocalImages } from './lib/localImages'
import { navigate } from './auth/navigation'

type GalleryImage = {
  id: string
  name: string
  url: string
  size: number
  type: string
  createdAt: string
  favorite: boolean
  collection: string
  shareToken?: string | null
  isPublic?: boolean
  cloud?: boolean
  owned?: boolean
  metadataStripped?: boolean
  storagePath?: string
  localBlob?: Blob
}

const URL_LIFETIME_SECONDS = 60 * 60
const URL_REFRESH_MS = 50 * 60 * 1000
const LOCAL_COLLECTIONS_KEY = 'luma.gallery.local-collections'

async function createImageThumbnail(source: Blob | HTMLImageElement, originalSize: number): Promise<Blob | null> {
  if (originalSize < 180 * 1024) return null

  let bitmap: ImageBitmap | null = null
  try {
    if (source instanceof Blob) bitmap = await createImageBitmap(source)

    const width = bitmap?.width ?? (source as HTMLImageElement).naturalWidth
    const height = bitmap?.height ?? (source as HTMLImageElement).naturalHeight
    if (!width || !height || Math.max(width, height) <= 640) return null

    const scale = 640 / Math.max(width, height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) return null

    context.drawImage(bitmap ?? source as HTMLImageElement, 0, 0, canvas.width, canvas.height)
    const thumbnail = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/webp', 0.76)
    })
    return thumbnail && thumbnail.size < originalSize ? thumbnail : null
  } catch {
    return null
  } finally {
    bitmap?.close()
  }
}

async function copyTextToClipboard(value: string): Promise<void> {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value)
      return
    } catch {
      // Fall through to the legacy copy method for browsers that deny clipboard access.
    }
  }

  const textarea = document.createElement('textarea')
  textarea.value = value
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  document.body.append(textarea)
  textarea.select()
  textarea.setSelectionRange(0, textarea.value.length)
  const copied = document.execCommand('copy')
  textarea.remove()
  if (!copied) throw new Error('Your browser blocked clipboard access. Copy the link from the address bar instead.')
}

function buildUserStoragePath(userId: string, extension: string): string {
  const safeExtension = extension.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg'
  return `${userId}/${crypto.randomUUID()}.${safeExtension}`
}

function readLocalCollections(): string[] {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_COLLECTIONS_KEY) ?? '[]')
  } catch {
    return []
  }
}

async function stripImageMetadata(file: File): Promise<File> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('For privacy and reliable metadata removal, upload JPEG, PNG, or WebP images.')
  }

  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  if (bitmap.width * bitmap.height > 40_000_000) {
    bitmap.close()
    throw new Error('This image is too large to safely process in the browser.')
  }
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const context = canvas.getContext('2d')
  if (!context) {
    bitmap.close()
    throw new Error('This browser could not prepare the image for upload.')
  }

  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => result ? resolve(result) : reject(new Error('Could not process this image.')), file.type, 0.92)
  })
  const extension = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg'
  const name = file.name.replace(/\.[^.]+$/, '')
  return new File([blob], `${name}.${extension}`, { type: blob.type, lastModified: Date.now() })
}

function describeUploadError(error: unknown): { message: string; code?: string } {
  if (error instanceof Error) return { message: error.message }
  if (typeof error === 'string') return { message: error }
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    const code = typeof record.code === 'string' ? record.code : undefined
    const parts = [record.message, record.details, record.hint]
      .filter((part): part is string => typeof part === 'string' && part.length > 0)
    if (parts.length) return { message: parts.join(' — '), code }
    try {
      return { message: JSON.stringify(record), code }
    } catch {
      return { message: 'Supabase returned an unreadable error response.', code }
    }
  }
  return { message: 'Unknown error while uploading.' }
}

export default function Gallery() {
  const [images, setImages] = useState<GalleryImage[]>([])
  const imagesRef = useRef<GalleryImage[]>([])
  const [localReady, setLocalReady] = useState(false)
  const [localFailed, setLocalFailed] = useState(false)
  const [urlRefresh, setUrlRefresh] = useState(0)
  const [localCollections, setLocalCollections] = useState<string[]>(readLocalCollections)
  const [cloudCollections, setCloudCollections] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [collection, setCollection] = useState('All images')
  const [selected, setSelected] = useState<GalleryImage | null>(null)
  const [renamingImageId, setRenamingImageId] = useState<string | null>(null)
  const [imageNameDraft, setImageNameDraft] = useState('')
  const [renameSaving, setRenameSaving] = useState(false)
  const [shareLoading, setShareLoading] = useState(() => new URLSearchParams(window.location.search).has('share') && !!supabase)
  const [shareFailed, setShareFailed] = useState(() => new URLSearchParams(window.location.search).has('share') && !supabase)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [cloudLoading, setCloudLoading] = useState(isCloudConfigured)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadStatus, setUploadStatus] = useState('')
  const [toast, setToast] = useState('')
  const [user, setUser] = useState<User | null>(null)
  const [localSyncing, setLocalSyncing] = useState(false)
  const [authOpen, setAuthOpen] = useState(false)
  const [authEmail, setAuthEmail] = useState('')
  const [authPassword, setAuthPassword] = useState('')
  const [authPasswordVisible, setAuthPasswordVisible] = useState(false)
  const [authBusy, setAuthBusy] = useState(false)
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin')
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [storageMenuOpen, setStorageMenuOpen] = useState(false)
  const [signoutConfirmOpen, setSignoutConfirmOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [collectionOpen, setCollectionOpen] = useState(false)
  const [collectionName, setCollectionName] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<GalleryImage | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [shareDialog, setShareDialog] = useState<{ url: string; title: string } | null>(null)
  const [copyFeedback, setCopyFeedback] = useState<{ imageId: string; url: string } | null>(null)
  const [previewDimensions, setPreviewDimensions] = useState<{ imageId: string; width: number; height: number } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const lightboxRef = useRef<HTMLElement>(null)
  const accountMenuRef = useRef<HTMLDivElement>(null)
  const storageMenuRef = useRef<HTMLDivElement>(null)
  const localMigrationUserRef = useRef<string | null>(null)
  const authenticatedUserIdRef = useRef<string | null>(null)
  const toastTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    imagesRef.current = images
  }, [images])

  const closeAuthModal = () => {
    setAuthOpen(false)
    setAuthPasswordVisible(false)
  }

  const showToast = useCallback((message: string, duration = 3000) => {
    window.clearTimeout(toastTimer.current)
    setToast(message)
    toastTimer.current = window.setTimeout(() => setToast(''), duration)
  }, [])

  useEffect(() => () => window.clearTimeout(toastTimer.current), [])

  useEffect(() => {
    if (!copyFeedback) return
    const timer = window.setTimeout(() => setCopyFeedback(null), 3600)
    return () => window.clearTimeout(timer)
  }, [copyFeedback])


  useEffect(() => {
    const closeTopmostLayer = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (deleteTarget) {
        if (!deleting) setDeleteTarget(null)
      } else if (renamingImageId) {
        if (!renameSaving) setRenamingImageId(null)
      } else if (shareDialog) {
        setShareDialog(null)
      } else if (signoutConfirmOpen) {
        if (!signingOut) setSignoutConfirmOpen(false)
      } else if (authOpen) {
        if (!authBusy) setAuthOpen(false)
      } else if (collectionOpen) {
        setCollectionOpen(false)
      } else if (uploadOpen) {
        if (!uploading) setUploadOpen(false)
      } else if (selected) {
        setSelected(null)
      } else {
        return
      }
      event.preventDefault()
    }
    window.addEventListener('keydown', closeTopmostLayer)
    return () => window.removeEventListener('keydown', closeTopmostLayer)
  }, [deleteTarget, deleting, renamingImageId, renameSaving, shareDialog, signoutConfirmOpen, signingOut, authOpen, authBusy, collectionOpen, uploadOpen, uploading, selected])


  useEffect(() => {
    let cancelled = false
    void loadLocalImages<GalleryImage>().then((stored) => {
      if (cancelled) return
      setImages((current) => {
        const ids = new Set(current.map((image) => image.id))
        return [...current, ...stored.filter((image) => !ids.has(image.id))]
      })
      const shareToken = new URLSearchParams(window.location.search).get('share')
      const shared = shareToken ? stored.find((image) => image.shareToken === shareToken) : undefined
      if (shared) setSelected(shared)
      setLocalReady(true)
    }).catch(() => {
      if (cancelled) return
      setLocalFailed(true)
      showToast('Could not read older device-only images. Cloud uploads are unaffected.', 5000)
    })
    return () => { cancelled = true }
  }, [showToast])

  useEffect(() => {
    if (!localReady) return
    void saveLocalImages(images.filter((image) => !image.cloud))
      .catch(() => showToast('Could not save your existing device-only images.', 5000))
  }, [images, localReady, showToast])

  useEffect(() => {
    localStorage.setItem(LOCAL_COLLECTIONS_KEY, JSON.stringify(localCollections))
  }, [localCollections])

  useEffect(() => {
    if (!accountMenuOpen) return

    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!accountMenuRef.current?.contains(event.target as Node)) setAccountMenuOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAccountMenuOpen(false)
    }

    document.addEventListener('pointerdown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [accountMenuOpen])

  useEffect(() => {
    if (!storageMenuOpen) return

    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!storageMenuRef.current?.contains(event.target as Node)) setStorageMenuOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setStorageMenuOpen(false)
    }

    document.addEventListener('pointerdown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [storageMenuOpen])

  useEffect(() => {
    if (!supabase) return

    void supabase.auth.getSession().then(({ data }) => {
      const sessionUser = data.session?.user ?? null
      setUser(sessionUser)
      if (!sessionUser) setCloudLoading(false)
    })
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      const nextUserId = session?.user?.id ?? null
      if (authenticatedUserIdRef.current && authenticatedUserIdRef.current !== nextUserId) {
        void clearCloudImageThumbnails().catch(() => {})
      }
      authenticatedUserIdRef.current = nextUserId
      setUser(session?.user ?? null)
      if (!session?.user) {
        localMigrationUserRef.current = null
        setLocalSyncing(false)
        setCloudLoading(false)
        setImages((current) => current.filter((image) => !image.owned))
        setSelected((current) => current?.owned ? null : current)
        setCloudCollections([])
      }
    })

    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    const shareToken = new URLSearchParams(window.location.search).get('share')
    if (!shareToken || !supabase) return
    const client = supabase

    const loadSharedImage = async () => {
      const { data, error } = await client.functions.invoke('get-shared-image', {
        body: { token: shareToken },
      })

      if (error || !data?.url) {
        setShareFailed(true)
        showToast('This share link is invalid or has been revoked.', 3500)
        setShareLoading(false)
        return
      }

      const sharedImage: GalleryImage = {
        id: data.id,
        name: data.name,
        url: data.url,
        size: 0,
        type: '',
        createdAt: '',
        favorite: false,
        collection: 'Shared',
        shareToken,
        isPublic: true,
        cloud: true,
        owned: false,
      }
      setSelected(sharedImage)
      setShareLoading(false)
    }

    void loadSharedImage()
  }, [showToast])

  useEffect(() => {
    if (!user) return

    let renewedAt = Date.now()
    const renewIfStale = () => {
      if (document.visibilityState !== 'visible' || Date.now() - renewedAt < URL_REFRESH_MS) return
      renewedAt = Date.now()
      setUrlRefresh((count) => count + 1)
    }
    const timer = window.setInterval(renewIfStale, 60 * 1000)
    document.addEventListener('visibilitychange', renewIfStale)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', renewIfStale)
    }
  }, [user])

  useEffect(() => {
    if (!supabase || !user) return
    const client = supabase

    const loadUserImages = async () => {
      const { data, error: imagesError } = await client
        .from('images')
        .select('id,name,storage_path,share_token,size_bytes,mime_type,favorite,collection,created_at,is_public,metadata_stripped')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
      if (imagesError) {
        setCloudLoading(false)
        showToast(`Could not load your gallery: ${imagesError.message}`, 3500)
        return
      }

      const { data: collectionRows, error: collectionsError } = await client
        .from('collections')
        .select('name')
        .eq('user_id', user.id)
        .order('created_at', { ascending: true })
      if (collectionsError) {
        showToast(`Could not load your collections: ${collectionsError.message}`, 3500)
      } else {
        setCloudCollections((collectionRows ?? []).map((row) => row.name))
      }

      const imageRows = [...(data ?? [])]
      const { data: rootObjects } = await client.storage
        .from('gallery-images')
        .list('', { limit: 1000, sortBy: { column: 'name', order: 'asc' } })
      const { data: folderObjects } = await client.storage
        .from('gallery-images')
        .list(user.id, { limit: 1000, sortBy: { column: 'name', order: 'asc' } })

      type ListedStorageObject = {
        name: string
        metadata?: { size?: number; mimetype?: string }
      }

      const storageObjects = new Map<string, ListedStorageObject>()
      for (const object of (rootObjects ?? []) as ListedStorageObject[]) {
        if (object.name && !object.name.endsWith('/')) storageObjects.set(object.name, object)
      }
      for (const object of (folderObjects ?? []) as ListedStorageObject[]) {
        if (object.name && !object.name.endsWith('/')) {
          storageObjects.set(`${user.id}/${object.name}`, object)
        }
      }

      const normalizeName = (value: string) => value
        .toLowerCase()
        .replace(/\.[^.]+$/, '')
        .replace(/[^a-z0-9]/g, '')

      const matchedObjects = new Set<string>()
      for (const row of imageRows) {
        const { data: exactSigned, error: exactError } = await client.storage
          .from('gallery-images')
          .createSignedUrl(row.storage_path, URL_LIFETIME_SECONDS)
        if (!exactError && exactSigned?.signedUrl) continue

        let bestPath = ''
        let bestScore = 0
        for (const [objectPath, object] of storageObjects) {
          if (matchedObjects.has(objectPath)) continue

          const objectName = objectPath.split('/').pop() ?? objectPath
          const rowStem = normalizeName(row.storage_path.split('/').pop() ?? row.storage_path)
          const objectStem = normalizeName(objectName)
          const stemMatches = rowStem.length > 8 && rowStem === objectStem
          const nameMatches = normalizeName(row.name) && normalizeName(row.name) === normalizeName(objectName)
          const sizeMatches = typeof object.metadata?.size === 'number' && row.size_bytes === object.metadata.size
          const mimeMatches = typeof object.metadata?.mimetype === 'string' && row.mime_type === object.metadata.mimetype

          if (!stemMatches && !nameMatches && !(sizeMatches && mimeMatches)) continue

          const score = (stemMatches ? 1000 : 0) + (nameMatches ? 100 : 0) + (sizeMatches ? 40 : 0) + (mimeMatches ? 30 : 0)
          if (score > bestScore) {
            bestScore = score
            bestPath = objectPath
          }
        }

        if (!bestPath) continue

        let repairedPath = bestPath
        if (!bestPath.startsWith(`${user.id}/`)) {
          const { data: original, error: downloadError } = await client.storage
            .from('gallery-images')
            .download(bestPath)
          if (downloadError || !original) continue

          const mimeType = row.mime_type || original.type || 'image/jpeg'
          const extension = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg'
          repairedPath = buildUserStoragePath(user.id, extension)
          const { error: uploadError } = await client.storage
            .from('gallery-images')
            .upload(repairedPath, original, { contentType: mimeType, cacheControl: '3600', upsert: false })
          if (uploadError) continue
        }

        const { error: updateError } = await client
          .from('images')
          .update({ storage_path: repairedPath })
          .eq('id', row.id)
          .eq('user_id', user.id)
        if (updateError) {
          if (repairedPath !== bestPath) await client.storage.from('gallery-images').remove([repairedPath])
          continue
        }

        row.storage_path = repairedPath
        matchedObjects.add(bestPath)
        if (repairedPath !== bestPath) await client.storage.from('gallery-images').remove([bestPath])
      }

      const userImages = await Promise.all((imageRows ?? []).map(async (row) => {
        const candidates = new Set<string>([row.storage_path])

        let signedUrl = ''
        for (const candidate of candidates) {
          const { data: signed, error: signedError } = await client.storage
            .from('gallery-images')
            .createSignedUrl(candidate, URL_LIFETIME_SECONDS)
          if (!signedError && signed?.signedUrl) {
            signedUrl = signed.signedUrl
            break
          }
        }

        return {
          id: row.id,
          name: row.name,
          url: signedUrl,
          size: row.size_bytes,
          type: row.mime_type ?? 'image',
          createdAt: row.created_at,
          favorite: row.favorite,
          collection: row.collection,
          shareToken: row.share_token,
          isPublic: row.is_public,
          cloud: true,
          owned: true,
          metadataStripped: row.metadata_stripped,
          storagePath: row.storage_path,
        } as GalleryImage
      }))

      setImages((current) => {
        const ids = new Set(userImages.map((image) => image.id))
        const previousUrls = new Map(current.map((image) => [image.id, image.url]))
        const renewedImages = userImages.map((image) => ({
          ...image,
          url: image.url || previousUrls.get(image.id) || '',
        }))
        return [...renewedImages, ...current.filter((image) => !ids.has(image.id))]
      })
      setSelected((current) => {
        if (!current) return current
        const renewed = userImages.find((image) => image.id === current.id)
        return renewed ? { ...renewed, url: renewed.url || current.url } : current
      })
      setCloudLoading(false)
    }

    void loadUserImages()
  }, [user, urlRefresh, showToast])

  useEffect(() => {
    if (!user || !localReady || localFailed || !supabase || renamingImageId) return
    if (localMigrationUserRef.current === user.id) return

    const localImages = images.filter((image) => !image.cloud)
    if (!localImages.length && !localCollections.length) {
      localMigrationUserRef.current = user.id
      return
    }

    const client = supabase
    localMigrationUserRef.current = user.id
    startTransition(() => setLocalSyncing(true))

    void (async () => {
      const migratedIds = new Set<string>()
      const migratedImages: GalleryImage[] = []
      let failedCount = 0

      try {
        const collectionNames = Array.from(new Set([
          ...localCollections,
          ...localImages.map((image) => image.collection).filter(Boolean),
        ])).filter((name) => !['All images', 'Favorites'].includes(name))

        for (const name of collectionNames) {
          const { error } = await client.from('collections').upsert(
            { user_id: user.id, name },
            { onConflict: 'user_id,name', ignoreDuplicates: true },
          )
          if (error) throw new Error(`Could not sync collection “${name}”: ${error.message}`)
        }

        setCloudCollections((current) => Array.from(new Set([...current, ...collectionNames])))

        for (const image of localImages) {
          if (localMigrationUserRef.current !== user.id) return

          let cloudId = image.id
          if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cloudId)) {
            cloudId = crypto.randomUUID()
          }

          const { data: existing, error: lookupError } = await client
            .from('images')
            .select('id,name,storage_path,share_token,size_bytes,mime_type,favorite,collection,created_at,is_public,metadata_stripped')
            .eq('id', cloudId)
            .eq('user_id', user.id)
            .maybeSingle()
          if (lookupError) {
            failedCount += 1
            continue
          }

          let storagePath = existing?.storage_path ?? ''
          let mimeType = existing?.mime_type ?? image.type
          let sizeBytes = existing?.size_bytes ?? image.size
          let imageName = existing?.name ?? image.name
          let signedUrl = ''

          if (existing) {
            const { data: signed, error: signedError } = await client.storage
              .from('gallery-images')
              .createSignedUrl(storagePath, URL_LIFETIME_SECONDS)
            if (signedError || !signed?.signedUrl) {
              failedCount += 1
              continue
            }
            signedUrl = signed.signedUrl
          } else {
            try {
              let blob = image.localBlob
              if (!(blob instanceof Blob)) {
                const response = await fetch(image.url)
                if (!response.ok) throw new Error('Could not read the device image.')
                blob = await response.blob()
              }
              if (!blob.size || blob.size > 50 * 1024 * 1024) {
                throw new Error('The device image is empty or exceeds the 50 MB limit.')
              }

              mimeType = image.type || blob.type || 'image/jpeg'
              sizeBytes = blob.size
              imageName = image.name
              const extension = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg'
              storagePath = buildUserStoragePath(user.id, extension)

              const { error: uploadError } = await client.storage
                .from('gallery-images')
                .upload(storagePath, blob, { contentType: mimeType, cacheControl: '3600', upsert: false })
              if (uploadError) throw uploadError

              const createdAt = Number.isNaN(Date.parse(image.createdAt)) ? undefined : image.createdAt
              const { error: insertError } = await client.from('images').insert({
                id: cloudId,
                user_id: user.id,
                name: imageName,
                storage_path: storagePath,
                collection: image.collection || 'Unsorted',
                favorite: image.favorite,
                size_bytes: sizeBytes,
                mime_type: mimeType,
                is_public: false,
                metadata_stripped: image.metadataStripped ?? true,
                ...(createdAt ? { created_at: createdAt } : {}),
              })

              if (insertError) {
                await client.storage.from('gallery-images').remove([storagePath])
                throw insertError
              }

              const { data: signed, error: signedError } = await client.storage
                .from('gallery-images')
                .createSignedUrl(storagePath, URL_LIFETIME_SECONDS)
              if (signedError || !signed?.signedUrl) throw new Error('Image was uploaded, but its secure preview URL could not be created.')
              signedUrl = signed.signedUrl
            } catch {
              failedCount += 1
              continue
            }
          }

          const localThumbnail = await loadImageThumbnail(`local:${image.id}`).catch(() => null)
          if (localThumbnail) {
            try {
              await saveImageThumbnail(`cloud:${user.id}:${cloudId}`, localThumbnail)
              await deleteImageThumbnail(`local:${image.id}`)
            } catch {
              // Keep the guest thumbnail if the cloud cache cannot be written.
            }
          }
          migratedIds.add(image.id)
          migratedImages.push({
            ...image,
            id: cloudId,
            name: imageName,
            url: signedUrl,
            size: sizeBytes,
            type: mimeType,
            cloud: true,
            owned: true,
            storagePath,
            localBlob: undefined,
            isPublic: existing?.is_public ?? false,
            shareToken: existing?.share_token ?? null,
            metadataStripped: existing?.metadata_stripped ?? image.metadataStripped ?? true,
          })
        }

        if (localMigrationUserRef.current !== user.id) return

        const remainingLocal = imagesRef.current.filter((image) => !image.cloud && !migratedIds.has(image.id))
        await saveLocalImages(remainingLocal)
        setImages((current) => {
          const migrated = new Set(migratedIds)
          const currentLocal = current.filter((image) => !image.cloud && !migrated.has(image.id))
          const currentCloudIds = new Set(current.filter((image) => image.cloud).map((image) => image.id))
          return [
            ...migratedImages.filter((image) => !currentCloudIds.has(image.id)),
            ...current.filter((image) => image.cloud),
            ...currentLocal,
          ]
        })

        if (migratedIds.size && failedCount) {
          showToast(`Synced ${migratedIds.size} device image(s). ${failedCount} remain on this device; refresh to retry.`, 6000)
        } else if (migratedIds.size) {
          showToast(`Synced ${migratedIds.size} device image(s) to your private cloud gallery.`, 4500)
        } else if (failedCount) {
          showToast(`${failedCount} device image(s) could not be synced. They remain safely on this device.`, 6000)
        } else {
          showToast('Your device collections are now available in your cloud account.', 3500)
        }
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not sync your device library. Your local images are safe.', 6000)
      } finally {
        if (localMigrationUserRef.current === user.id) setLocalSyncing(false)
      }
    })()
  }, [user, localReady, localFailed, images, localCollections, renamingImageId, showToast])

  const collections = useMemo(() => {
    const names = Array.from(new Set([...(user ? cloudCollections : localCollections), ...images.map((image) => image.collection).filter(Boolean)]))
    return ['All images', 'Favorites', ...names]
  }, [images, localCollections, cloudCollections, user])

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return images.filter((image) => {
      const matchesQuery = !normalized || image.name.toLowerCase().includes(normalized)
      const matchesCollection = collection === 'All images' || collection === 'Favorites'
        ? true
        : image.collection === collection
      const matchesFavorite = collection !== 'Favorites' || image.favorite
      return matchesQuery && matchesCollection && matchesFavorite
    })
  }, [images, query, collection])

  useEffect(() => {
    if (!selected?.shareToken || selected.owned) return

    const timer = window.setInterval(() => {
      void refreshPreview(selected)
    }, URL_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [selected])

  const selectedIndex = selected ? filtered.findIndex((image) => image.id === selected.id) : -1

  const toggleFavorite = useCallback(async (id: string) => {
    const target = images.find((image) => image.id === id)
    if (!target) return
    const nextFavorite = !target.favorite

    if (supabase && user && target.owned) {
      const { error } = await supabase.from('images').update({ favorite: nextFavorite }).eq('id', id).eq('user_id', user.id)
      if (error) {
        showToast(error.message, 3000)
        return
      }
    }

    setImages((current) => current.map((image) => image.id === id ? { ...image, favorite: nextFavorite } : image))
    setSelected((current) => current?.id === id ? { ...current, favorite: nextFavorite } : current)
  }, [images, user, showToast])

  useEffect(() => {
    const syncFullscreen = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', syncFullscreen)
    return () => document.removeEventListener('fullscreenchange', syncFullscreen)
  }, [])

  useEffect(() => {
    if (!selected) return

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const onKeyDown = (event: KeyboardEvent) => {
      if (deleteTarget || shareDialog || signoutConfirmOpen || authOpen || collectionOpen || uploadOpen) return
      if (event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) return
      if (event.key === 'ArrowLeft' && selectedIndex > 0) setSelected(filtered[selectedIndex - 1])
      if (event.key === 'ArrowRight' && selectedIndex >= 0 && selectedIndex < filtered.length - 1) setSelected(filtered[selectedIndex + 1])
      if (event.key.toLowerCase() === 'f' && selected) void toggleFavorite(selected.id)
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
    }
  }, [selected, selectedIndex, filtered, deleteTarget, shareDialog, signoutConfirmOpen, authOpen, collectionOpen, uploadOpen, toggleFavorite])

  async function addFiles(files: FileList | File[]): Promise<boolean> {
    const incomingFiles = Array.from(files)
    const selectedFiles = incomingFiles.filter((file) => ['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
    if (!selectedFiles.length) {
      showToast('Choose JPEG, PNG, or WebP images to upload.', 3500)
      return false
    }
    if (selectedFiles.length !== incomingFiles.length) {
      showToast('Some files were skipped. Only JPEG, PNG, and WebP images are supported.', 3500)
    }
    if (selectedFiles.length > 20) {
      showToast('Upload up to 20 images at a time.', 3000)
      return false
    }
    if (selectedFiles.some((file) => file.size > 50 * 1024 * 1024)) {
      showToast('Choose files smaller than 50 MB.', 3500)
      return false
    }

    if (!user) {
      if (!localReady || localFailed) {
        showToast('Device storage is not ready. Refresh and try again before adding images.', 4500)
        return false
      }
      const localCollection = !['All images', 'Favorites'].includes(collection) ? collection : 'Unsorted'
      setUploading(true)
      setUploadError('')
      setUploadProgress(2)
      setUploadStatus('Preparing images for this device')
      try {
        const additions: GalleryImage[] = []
        for (let index = 0; index < selectedFiles.length; index += 1) {
          setUploadStatus(`Preparing image ${index + 1} of ${selectedFiles.length}`)
          setUploadProgress(10 + Math.round((index / selectedFiles.length) * 80))
          const file = await stripImageMetadata(selectedFiles[index])
          if (file.size > 50 * 1024 * 1024) {
            throw new Error('The processed image exceeds the 50 MB limit. Try a smaller image.')
          }
          const id = crypto.randomUUID()
          const thumbnail = await createImageThumbnail(file, file.size)
          if (thumbnail) await saveImageThumbnail(`local:${id}`, thumbnail).catch(() => {})
          additions.push({
            id,
            name: file.name.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' '),
            url: URL.createObjectURL(file),
            localBlob: file,
            size: file.size,
            type: file.type,
            createdAt: new Date().toISOString(),
            favorite: false,
            collection: localCollection,
            cloud: false,
            owned: false,
            metadataStripped: true,
          })
        }
        await saveLocalImages([...additions, ...images.filter((image) => !image.cloud)])
        setImages((current) => [...additions, ...current])
        setUploadProgress(100)
        setUploadStatus('Saved on this device')
        showToast(`${additions.length} ${additions.length === 1 ? 'image' : 'images'} saved on this device`, 3000)
        window.setTimeout(() => {
          setUploading(false)
          setUploadOpen(false)
          setUploadProgress(0)
          setUploadStatus('')
        }, 420)
        return true
      } catch (error) {
        setUploading(false)
        setUploadProgress(0)
        setUploadStatus('')
        const message = error instanceof Error ? error.message : 'Could not save images on this device.'
        setUploadError(message)
        showToast(message, 6500)
        return false
      }
    }

    if (!isCloudConfigured || !supabase) {
      showToast('Cloud uploads are unavailable. Check your Supabase configuration.', 4500)
      return false
    }

    const client = supabase
    const rawLimit = 50
    if (selectedFiles.some((file) => file.size > rawLimit * 1024 * 1024)) {
      showToast(`Choose files smaller than ${rawLimit} MB before metadata cleanup.`, 3500)
      return false
    }
    const uploadCollection = !['All images', 'Favorites'].includes(collection) ? collection : 'Unsorted'
    setUploading(true)
    setUploadError('')
    setUploadProgress(2)
    setUploadStatus('Preparing your images')
    const uploadedPaths: string[] = []
    const insertedIds: string[] = []
    let currentStage = 'Preparing image'

    try {
      const preparedFiles: File[] = []
      for (let index = 0; index < selectedFiles.length; index += 1) {
        currentStage = `Preparing image ${index + 1} of ${selectedFiles.length}`
        setUploadStatus(currentStage)
        setUploadProgress(2 + Math.round((index / selectedFiles.length) * 13))
        preparedFiles.push(await stripImageMetadata(selectedFiles[index]))
      }
      setUploadProgress(15)
      const additions: GalleryImage[] = []

      for (let index = 0; index < preparedFiles.length; index += 1) {
          currentStage = `Uploading image ${index + 1} of ${preparedFiles.length} to your cloud gallery`
          setUploadStatus(currentStage)
          const file = preparedFiles[index]
          if (file.size > 50 * 1024 * 1024) throw new Error('The processed image exceeds the 50 MB upload limit. Try a smaller image.')

          const id = crypto.randomUUID()
          const thumbnail = await createImageThumbnail(file, file.size)
          const extension = file.name.split('.').pop()?.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg'
          const storagePath = buildUserStoragePath(user.id, extension)
          const { error: uploadError } = await client.storage
            .from('gallery-images')
            .upload(storagePath, file, { cacheControl: '3600', upsert: false })
          if (uploadError) throw uploadError
          uploadedPaths.push(storagePath)
          setUploadProgress(15 + Math.round(((index + 0.55) / preparedFiles.length) * 75))
          currentStage = `Recording image ${index + 1} of ${preparedFiles.length} in the database`
          setUploadStatus(currentStage)

          const name = file.name.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ')
          const { error: insertError } = await client.from('images').insert({
            id,
            user_id: user.id,
            name,
            storage_path: storagePath,
            collection: uploadCollection,
            favorite: false,
            size_bytes: file.size,
            mime_type: file.type,
            is_public: false,
            metadata_stripped: true,
          })
          if (insertError) throw insertError
          insertedIds.push(id)

          currentStage = `Creating secure access for image ${index + 1} of ${preparedFiles.length}`
          setUploadStatus(currentStage)
          const { data: signed, error: signedError } = await client.storage
            .from('gallery-images')
            .createSignedUrl(storagePath, URL_LIFETIME_SECONDS)
          if (signedError) throw signedError
          if (thumbnail) await saveImageThumbnail(`cloud:${user.id}:${id}`, thumbnail).catch(() => {})

          additions.push({
            id,
            name,
            url: signed?.signedUrl ?? '',
            size: file.size,
            type: file.type,
            createdAt: new Date().toISOString(),
            favorite: false,
            collection: uploadCollection,
            cloud: true,
            owned: true,
            metadataStripped: true,
            storagePath,
          })
            setUploadProgress(15 + Math.round(((index + 1) / preparedFiles.length) * 80))
      }

          setUploadProgress(100)
      currentStage = 'Finishing up'
          setUploadStatus('Finishing up')
      setImages((current) => [...additions, ...current])
      showToast(`${additions.length} ${additions.length === 1 ? 'image' : 'images'} uploaded`, 2600)
      window.setTimeout(() => {
        setUploading(false)
        setUploadOpen(false)
        setUploadProgress(0)
        setUploadStatus('')
      }, 420)
      return true
    } catch (error) {
      if (uploadedPaths.length) {
        try {
          await client.storage.from('gallery-images').remove(uploadedPaths)
          if (insertedIds.length) await client.from('images').delete().in('id', insertedIds)
        } catch {
          // Keep the original operation error visible if cleanup also fails.
        }
      }
      setUploading(false)
      setUploadProgress(0)
      setUploadStatus('')
      const { message: errorMessage, code } = describeUploadError(error)
      const diagnostic = code ? ` [${code}]` : ''
      const migrationHint = /row.level security|permission denied|column .* does not exist|42501|pgrst204/i.test(`${errorMessage} ${code ?? ''}`)
        ? ' Check that the latest supabase.sql was run in your project.'
        : ''
      const message = `${currentStage} failed${diagnostic}: ${errorMessage}.${migrationHint}`
      setUploadError(message)
      showToast(message, 8500)
      return false
    }
  }

  async function syncLocalImageToCloud(image: GalleryImage) {
    if (!isCloudConfigured || !supabase) {
      showToast('Configure Supabase before moving this image to the cloud.', 4500)
      return
    }
    if (!user) {
      setAuthOpen(true)
      showToast('Sign in to move this image to your cloud gallery.', 3500)
      return
    }

    try {
      const response = await fetch(image.url)
      if (!response.ok) throw new Error('Could not read the device-only image.')
      const blob = await response.blob()
      const extension = image.type.split('/')[1] || 'jpg'
      const file = new File([blob], `${image.name}.${extension}`, { type: image.type || blob.type })
      setUploadOpen(true)
      const uploaded = await addFiles([file])
      if (!uploaded) return

      const remainingLocalImages = images.filter((item) => !item.cloud && item.id !== image.id)
      await saveLocalImages(remainingLocalImages)
      setImages((current) => current.filter((item) => item.id !== image.id))
      setSelected(null)
      showToast('Image is now saved to your cloud gallery.', 3500)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not move this image to cloud storage.', 4000)
    }
  }

  async function createShareLink(image: GalleryImage): Promise<string | null> {
    if (!supabase || !user || !image.cloud || !image.owned) {
      showToast('Sign in and upload this image to create a shareable link.', 3000)
      return null
    }

    try {
      let updated = image
      if (!image.metadataStripped) {
      const { data: record, error: recordError } = await supabase
        .from('images')
        .select('storage_path,mime_type')
        .eq('id', image.id)
        .eq('user_id', user.id)
        .single()
      if (recordError || !record) {
        showToast(recordError?.message ?? 'Could not load this image.', 3000)
        return null
      }

      const { data: original, error: downloadError } = await supabase.storage
        .from('gallery-images')
        .download(record.storage_path)
      if (downloadError || !original) {
        showToast(downloadError?.message ?? 'Could not load this image.', 3000)
        return null
      }

      try {
        const source = new File([original], image.name, { type: record.mime_type ?? original.type })
        const sanitized = await stripImageMetadata(source)
        const extension = sanitized.type === 'image/png' ? 'png' : sanitized.type === 'image/webp' ? 'webp' : 'jpg'
        const safePath = buildUserStoragePath(user.id, extension)
        const { error: uploadError } = await supabase.storage
          .from('gallery-images')
          .upload(safePath, sanitized, { contentType: sanitized.type, cacheControl: '3600', upsert: false })
        if (uploadError) throw uploadError

        const nextToken = image.shareToken ?? crypto.randomUUID()
        const { data: signed, error: signedError } = await supabase.storage
          .from('gallery-images')
          .createSignedUrl(safePath, URL_LIFETIME_SECONDS)
        if (signedError || !signed?.signedUrl) {
          await supabase.storage.from('gallery-images').remove([safePath])
          throw new Error('The sanitized image could not be signed for viewing.')
        }

        const { error: updateError } = await supabase
          .from('images')
          .update({
            storage_path: safePath,
            size_bytes: sanitized.size,
            mime_type: sanitized.type,
            metadata_stripped: true,
            is_public: true,
            share_token: nextToken,
          })
          .eq('id', image.id)
          .eq('user_id', user.id)
        if (updateError) {
          await supabase.storage.from('gallery-images').remove([safePath])
          throw updateError
        }

        await supabase.storage.from('gallery-images').remove([record.storage_path])
        updated = {
          ...image,
          url: signed.signedUrl,
          size: sanitized.size,
          type: sanitized.type,
          isPublic: true,
          shareToken: nextToken,
          metadataStripped: true,
          storagePath: safePath,
        }
        setImages((current) => current.map((item) => item.id === image.id ? updated : item))
        setSelected((current) => current?.id === image.id ? updated : current)
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not remove private metadata from this image.', 3500)
        return null
      }
    }

    if (!updated.storagePath) {
      showToast('This image has no valid Storage path.', 3500)
      return null
    }

    const { data: verifiedSigned, error: verifyError } = await supabase.storage
      .from('gallery-images')
      .createSignedUrl(updated.storagePath, URL_LIFETIME_SECONDS)
    if (verifyError || !verifiedSigned?.signedUrl) {
      showToast('This image object is unavailable, so it cannot be shared.', 3500)
      return null
    }

    let token = updated.shareToken
    if (!updated.isPublic || !token) {
      token = crypto.randomUUID()
      const { error } = await supabase
        .from('images')
        .update({ is_public: true, share_token: token })
        .eq('id', image.id)
        .eq('user_id', user.id)

      if (error) {
        showToast(error.message, 3000)
        return null
      }

      updated = { ...updated, isPublic: true, shareToken: token }
      setImages((current) => current.map((item) => item.id === image.id ? updated : item))
      setSelected((current) => current?.id === image.id ? updated : current)
    }

    if (!token) {
      showToast('Could not create a valid share token.', 3000)
      return null
    }

    const shareUrl = new URL(window.location.href)
    shareUrl.search = ''
    shareUrl.hash = ''
    shareUrl.searchParams.set('share', token)
    return shareUrl.toString()
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not create the share link. Check your connection and try again.', 4000)
      return null
    }
  }

  async function shareImage(image: GalleryImage) {
    const url = await createShareLink(image)
    if (url) setShareDialog({ url, title: image.name })
  }

  async function sharePreparedLink() {
    if (!shareDialog) return
    if (typeof navigator.share !== 'function') {
      showToast('Your browser does not support the share sheet. Use Copy link instead.', 3500)
      return
    }

    try {
      await navigator.share({ title: shareDialog.title, text: `View ${shareDialog.title}`, url: shareDialog.url })
      setShareDialog(null)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      showToast('The share sheet could not be opened. You can still copy the link.', 3500)
    }
  }

  async function copyPreparedShareLink() {
    if (!shareDialog) return
    try {
      await copyTextToClipboard(shareDialog.url)
      setCopyFeedback({ imageId: selected?.id ?? '', url: shareDialog.url })
      setShareDialog(null)
      showToast('Image link copied successfully.', 2800)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not copy the image link.', 4500)
    }
  }

  async function revokeShare(image: GalleryImage) {
    if (!supabase || !user || !image.owned) return
    const { error } = await supabase
      .from('images')
      .update({ is_public: false, share_token: null })
      .eq('id', image.id)
      .eq('user_id', user.id)

    if (error) {
      showToast(error.message, 3000)
      return
    }

    const updated = { ...image, isPublic: false, shareToken: null }
    setImages((current) => current.map((item) => item.id === image.id ? updated : item))
    setSelected(updated)
    showToast('Share link revoked. Previously issued image URLs may remain valid for up to one hour.', 4500)
  }

  async function copyShareLink(image: GalleryImage) {
    const url = await createShareLink(image)
    if (url) setShareDialog({ url, title: image.name })
  }

  function deleteImage(id: string) {
    const image = images.find((item) => item.id === id)
    if (image) setDeleteTarget(image)
  }

  async function confirmDelete(id: string) {
    if (deleting) return
    const image = images.find((item) => item.id === id)
    if (!image) {
      setDeleteTarget(null)
      return
    }

    if (image.owned && (!supabase || !user)) {
      showToast('Sign in to delete this image from cloud storage.', 3000)
      setDeleteTarget(null)
      return
    }

    setDeleting(true)
    try {
      if (image.owned && supabase && user) {
        const { data, error: lookupError } = await supabase
          .from('images')
          .select('storage_path')
          .eq('id', id)
          .eq('user_id', user.id)
          .maybeSingle()

        if (lookupError) throw lookupError
        if (!data?.storage_path) throw new Error('This image could not be found in your cloud library. Refresh and try again.')

        // Remove the database record first so a failed storage cleanup cannot leave
        // a visible gallery item pointing to a file that has already been deleted.
        const { error: deleteError } = await supabase
          .from('images')
          .delete()
          .eq('id', id)
          .eq('user_id', user.id)
        if (deleteError) throw deleteError

        const { error: storageError } = await supabase.storage
          .from('gallery-images')
          .remove([data.storage_path])

        setImages((current) => current.filter((item) => item.id !== id))
        setDeleteTarget(null)
        setSelected((current) => current?.id === id ? null : current)
        await deleteImageThumbnail(`cloud:${user.id}:${id}`).catch(() => {})
        if (storageError) {
          showToast('Image removed from your gallery, but its stored file could not be cleaned up. Contact support if storage usage does not update.', 6500)
          return
        }
      } else {
        setImages((current) => current.filter((item) => item.id !== id))
        setDeleteTarget(null)
        setSelected((current) => current?.id === id ? null : current)
      }

      if (!image.owned) await deleteImageThumbnail(`local:${id}`).catch(() => {})
      showToast('Image deleted successfully.', 2600)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not delete this image. Please try again.', 4500)
    } finally {
      setDeleting(false)
    }
  }



  function beginRenameImage(image: GalleryImage) {
    if (!image.owned && image.cloud) return
    if (localSyncing && !image.cloud) {
      showToast('Wait for device images to finish syncing before renaming.', 3500)
      return
    }
    setImageNameDraft(image.name)
    setRenamingImageId(image.id)
  }

  async function saveImageName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || renamingImageId !== selected.id || renameSaving) return

    const nextName = imageNameDraft.trim().replace(/\s+/g, ' ')
    if (!nextName) {
      showToast('Enter a name for this image.', 3000)
      return
    }
    if (nextName.length > 100) {
      showToast('Image names must be 100 characters or fewer.', 3000)
      return
    }
    if (nextName === selected.name) {
      setRenamingImageId(null)
      return
    }

    setRenameSaving(true)
    try {
      if (selected.owned) {
        if (!supabase || !user) throw new Error('Sign in again to rename this cloud image.')
        const { error } = await supabase
          .from('images')
          .update({ name: nextName })
          .eq('id', selected.id)
          .eq('user_id', user.id)
        if (error) throw error
      } else {
        const updatedLocalImages = images.map((image) => image.id === selected.id ? { ...image, name: nextName } : image)
        await saveLocalImages(updatedLocalImages.filter((image) => !image.cloud))
      }

      const updated = { ...selected, name: nextName }
      setImages((current) => current.map((image) => image.id === selected.id ? updated : image))
      setSelected(updated)
      setRenamingImageId(null)
      showToast('Image name updated.', 2600)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not rename this image.', 4000)
    } finally {
      setRenameSaving(false)
    }
  }

  async function moveImageToCollection(image: GalleryImage, nextCollection: string) {
    if (image.collection === nextCollection) return
    if (supabase && user && image.owned) {
      if (!cloudCollections.includes(nextCollection)) {
        const { error: collectionError } = await supabase.from('collections').upsert(
          { user_id: user.id, name: nextCollection },
          { onConflict: 'user_id,name', ignoreDuplicates: true },
        )
        if (collectionError) {
          showToast(collectionError.message, 3000)
          return
        }
        setCloudCollections((current) => [...current, nextCollection])
      }
      const { error } = await supabase.from('images').update({ collection: nextCollection }).eq('id', image.id).eq('user_id', user.id)
      if (error) {
        showToast(error.message, 3000)
        return
      }
    }

    setImages((current) => current.map((item) => item.id === image.id ? { ...item, collection: nextCollection } : item))
    setSelected((current) => current?.id === image.id ? { ...current, collection: nextCollection } : current)
    if (!user || !supabase) {
      setLocalCollections((current) => current.includes(nextCollection) ? current : [...current, nextCollection])
    }
  }

  async function createCollection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = collectionName.trim()
    if (!name || ['All images', 'Favorites'].includes(name)) return
    const activeCollections = user && supabase ? cloudCollections : localCollections
    const duplicate = activeCollections.some((item) => item.toLowerCase() === name.toLowerCase())
    if (duplicate) {
      showToast('A collection with that name already exists.', 2600)
      return
    }

    if (supabase && user) {
      const { error } = await supabase.from('collections').insert({ user_id: user.id, name })
      if (error) {
        showToast(error.message, 3000)
        return
      }
      setCloudCollections((current) => [...current, name])
    } else {
      setLocalCollections((current) => [...current, name])
    }
    setCollection(name)
    setCollectionName('')
    setCollectionOpen(false)
    showToast(`Collection “${name}” created`, 2400)
  }

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) return

    setAuthBusy(true)
    try {
      const result = authMode === 'signup'
        ? await supabase.auth.signUp({ email: authEmail, password: authPassword })
        : await supabase.auth.signInWithPassword({ email: authEmail, password: authPassword })

      if (result.error) throw result.error
      showToast(authMode === 'signup' ? 'Account created — check your email to confirm' : 'Signed in', 3500)
      setAuthOpen(false)
      setAuthPassword('')
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Authentication failed.', 3500)
    } finally {
      setAuthBusy(false)
    }
  }

  async function signOut() {
    if (!supabase) return
    setSigningOut(true)
    try {
      const { error } = await supabase.auth.signOut({ scope: 'local' })
      if (error) throw error
      setSignoutConfirmOpen(false)
      setAccountMenuOpen(false)
      setAuthPassword('')
      showToast('Signed out here. Your cloud images remain in your account.', 3500)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not sign out.', 3500)
    } finally {
      setSigningOut(false)
    }
  }

  function showGalleryFromShareError() {
    window.history.replaceState({}, '', window.location.pathname)
    setShareFailed(false)
    setSelected(null)
  }

  function openUpload() {
    setUploadOpen(true)
  }

  async function downloadImage(image: GalleryImage) {
    try {
      let response = await fetch(image.url)
      if (!response.ok && image.cloud) {
        const refreshedUrl = await refreshPreview(image)
        if (refreshedUrl) response = await fetch(refreshedUrl)
      }
      if (!response.ok) throw new Error('The image could not be downloaded. The link may have expired or the image is unavailable.')
      const blobUrl = URL.createObjectURL(await response.blob())
      const anchor = document.createElement('a')
      anchor.href = blobUrl
      anchor.download = `${image.name || 'luma-image'}.${image.type.split('/')[1] || 'jpg'}`
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Download failed.', 3500)
    }
  }

  async function refreshPreview(image: GalleryImage): Promise<string | null> {
    if (!supabase || !image.cloud) return image.url

    if (image.owned && image.storagePath) {
      const { data, error } = await supabase.storage.from('gallery-images').createSignedUrl(image.storagePath, URL_LIFETIME_SECONDS)
      if (error || !data?.signedUrl) return null
      const refreshed = { ...image, url: data.signedUrl }
      setImages((current) => current.map((item) => item.id === image.id ? refreshed : item))
      setSelected(refreshed)
      return refreshed.url
    }

    if (image.shareToken) {
      const { data, error } = await supabase.functions.invoke('get-shared-image', { body: { token: image.shareToken } })
      if (error || !data?.url) return null
      const refreshed = { ...image, url: data.url }
      setSelected(refreshed)
      return refreshed.url
    }

    return null
  }

  function navigatePreview(direction: -1 | 1) {
    const nextIndex = selectedIndex + direction
    if (nextIndex >= 0 && nextIndex < filtered.length) setSelected(filtered[nextIndex])
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else if (lightboxRef.current) await lightboxRef.current.requestFullscreen()
    } catch {
      showToast('Fullscreen is unavailable in this browser.', 3000)
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button className="brand" aria-label="Luma home" onClick={() => setCollection('All images')}>
          <span className="brand-mark"><Grid2X2 size={17} /></span>
          <span>Luma</span>
        </button>

        <nav className="nav-list" aria-label="Gallery navigation">
          {collections.map((item) => (
            <button
              key={item}
              className={`nav-item ${collection === item ? 'active' : ''}`}
              title={item}
              aria-label={item}
              onClick={() => setCollection(item)}
            >
              {item === 'All images' ? <Grid2X2 size={18} /> : item === 'Favorites' ? <Heart size={18} /> : <span className="nav-dot" />}
              <span>{item}</span>
              {item !== 'Favorites' && <span className="nav-count">
                {item === 'All images' ? images.length : images.filter((image) => image.collection === item).length}
              </span>}
            </button>
          ))}
        </nav>

        <button className="new-collection" aria-label="Create new collection" title="New collection" onClick={() => setCollectionOpen(true)}>
          <FolderPlus size={16} /><span>New</span>
        </button>

        <div className="sidebar-footer">
          <div className="storage-menu-anchor" ref={storageMenuRef}>
            <button
              className={`storage-card ${storageMenuOpen ? 'active' : ''}`}
              type="button"
              aria-expanded={storageMenuOpen}
              aria-haspopup="true"
              aria-controls="storage-details-menu"
              onClick={() => setStorageMenuOpen((open) => !open)}
            >
              <span className="storage-card-copy"><strong>Library storage</strong><small>{localSyncing ? 'Syncing device images…' : `${images.filter((image) => image.cloud).length} synced · ${images.filter((image) => !image.cloud).length} on this device`}</small></span>
              <ChevronDown className="storage-chevron" size={16} />
            </button>
            {storageMenuOpen && (
              <section className="storage-menu" id="storage-details-menu" aria-label="Library storage details">
                <div className="storage-menu-heading"><span className="storage-menu-icon"><Grid2X2 size={15} /></span><div><strong>Your library</strong><small>{localSyncing ? 'Moving device images into your account' : user ? 'Private cloud workspace' : 'This browser’s workspace'}</small></div></div>
                <div className="storage-menu-stats">
                  <div><strong>{images.filter((image) => image.cloud).length}</strong><span>Cloud images</span></div>
                  <div><strong>{images.filter((image) => !image.cloud).length}</strong><span>Device images</span></div>
                </div>
                <p>{user ? 'Your cloud images are linked to your account. Device-only images stay in this browser until you move them to the cloud.' : 'Your images are stored in this browser. Sign in to use private cloud storage and access your library across devices.'}</p>
                {user ? (
                  <button type="button" className="storage-menu-action" onClick={() => { setStorageMenuOpen(false); navigate('/account') }}>Manage account <ChevronRight size={15} /></button>
                ) : isCloudConfigured ? (
                  <button type="button" className="storage-menu-action" onClick={() => { setStorageMenuOpen(false); setAuthOpen(true) }}>Sign in to sync <ChevronRight size={15} /></button>
                ) : <span className="storage-menu-unavailable">Cloud sync is not configured</span>}
              </section>
            )}
          </div>
          <div className="profile">
            <span className="avatar">{user?.email?.slice(0, 2).toUpperCase() ?? 'YOU'}</span>
            <span><strong>{user?.email ?? 'Personal gallery'}</strong><small>{user ? 'Synced workspace' : isCloudConfigured ? 'Cloud ready' : 'Local workspace'}</small></span>
          </div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <h1>{collection}</h1>
            <p>{filtered.length} {filtered.length === 1 ? 'image' : 'images'}</p>
          </div>
          <div className="top-actions">
            <ThemeToggle />
            <label className="search-box">
              <Search size={17} />
              <input aria-label="Search images" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search images" />
              {query && <button aria-label="Clear search" onClick={() => setQuery('')}><X size={15} /></button>}
            </label>
            {isCloudConfigured && (
              <div className="account-menu-anchor" ref={accountMenuRef}>
                <button
                  className={`icon-button account-button ${accountMenuOpen ? 'active' : ''}`}
                  aria-label={user ? 'Open account menu' : 'Sign in'}
                  aria-haspopup={user ? 'menu' : undefined}
                  aria-expanded={user ? accountMenuOpen : undefined}
                  onClick={() => user ? setAccountMenuOpen((open) => !open) : setAuthOpen(true)}
                >{user ? <span className="account-avatar">{user.email?.slice(0, 2).toUpperCase() ?? 'ME'}</span> : <UserRound size={18} />}</button>
                {user && accountMenuOpen && (
                  <div className="account-menu" role="menu" aria-label="Account menu">
                    <div className="account-menu-user">
                      <span className="account-avatar">{user.email?.slice(0, 2).toUpperCase() ?? 'ME'}</span>
                      <span><strong>{user.email}</strong><small>Private, synced library</small></span>
                    </div>
                    <div className="account-menu-divider" />
                    <button className="account-menu-settings" role="menuitem" onClick={() => { setAccountMenuOpen(false); navigate("/account") }}>
                      <UserRound size={16} /> Account settings
                    </button>
                    <p className="account-menu-note">Signing out removes this browser’s cloud session. Your account and uploaded images stay in Supabase.</p>
                    <button className="account-signout" role="menuitem" onClick={() => { setAccountMenuOpen(false); setSignoutConfirmOpen(true) }}>
                      <LogOut size={16} /> Sign out
                    </button>
                  </div>
                )}
              </div>
            )}
            <button className="upload-button" onClick={openUpload}><Upload size={17} /> Upload</button>
          </div>
        </header>

        {shareLoading ? (
          <section className="empty-state share-state" role="status">
            <LoaderCircle className="spin" size={28} />
            <p>Opening shared image…</p>
          </section>
        ) : shareFailed ? (
          <section className="empty-state share-state">
            <div className="empty-icon"><Link2 size={26} /></div>
            <h2>This share is unavailable</h2>
            <p>The link may have expired or been revoked by its owner.</p>
            <button className="upload-button" onClick={showGalleryFromShareError}>Back to gallery</button>
          </section>
        ) : (cloudLoading || (!localReady && !localFailed && images.length === 0)) ? (
          <section className="gallery-grid skeleton-grid" aria-label="Loading gallery">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((item) => (
              <div className="gallery-skeleton image-enter" style={{ animationDelay: `${item * 55}ms` }} key={item}>
                <div className="skeleton-shimmer" />
              </div>
            ))}
          </section>
        ) : filtered.length === 0 && images.length > 0 ? (
          <section className="empty-state">
            <div className="empty-icon"><Search size={28} /></div>
            <h2>{query.trim() ? 'No matching images' : collection === 'Favorites' ? 'No favorites yet' : 'This collection is empty'}</h2>
            <p>{query.trim() ? 'Try another name or clear the search.' : collection === 'Favorites' ? 'Tap the heart on an image to add it here.' : 'Uploads made while this collection is open will be added to it.'}</p>
            {query.trim() && <button className="upload-button" onClick={() => setQuery('')}>Clear search</button>}
          </section>
        ) : filtered.length === 0 ? (
          <section className="empty-state">
            <div className="empty-icon"><ImagePlus size={28} /></div>
            <h2>{user ? 'Your cloud gallery is ready' : 'Your gallery starts here'}</h2>
            <p>{user ? 'Upload images to keep them in your private cloud library.' : 'Add images to this browser for free. Sign in whenever you want to sync across devices.'}</p>
            <button className="upload-button" onClick={openUpload}><Upload size={17} /> {user ? 'Upload your first image' : 'Add your first images'}</button>
          </section>
        ) : (
          <section className="gallery-grid">
            {filtered.map((image, index) => (
              <GalleryCard
                key={image.owned && user ? `cloud:${user.id}:${image.id}` : `local:${image.id}`}
                image={image}
                index={index}
                thumbnailCacheKey={image.owned && user ? `cloud:${user.id}:${image.id}` : `local:${image.id}`}
                onOpen={setSelected}
                onFavorite={toggleFavorite}
              />
            ))}
          </section>
        )}
      </main>

      {uploadOpen && (
        <div className="modal-backdrop" onMouseDown={() => setUploadOpen(false)}>
          <section className="upload-modal" role="dialog" aria-modal="true" aria-labelledby="upload-title" onMouseDown={(event) => event.stopPropagation()}>
            <header><div><h2 id="upload-title">{user ? 'Upload to cloud' : 'Add images to your gallery'}</h2><p>{user ? 'Your private images sync across your devices.' : 'Images are stored only in this browser. Sign in to sync them across devices.'}</p></div><button type="button" aria-label="Close upload dialog" disabled={uploading} onClick={() => setUploadOpen(false)}><X size={18} /></button></header>
            <div
              role="button"
              tabIndex={uploading ? -1 : 0}
              aria-label="Choose images to upload or drop files here"
              aria-busy={uploading}
              className={`dropzone ${dragging ? 'dragging' : ''} ${uploading ? 'uploading' : ''}`}
              onKeyDown={(event) => {
                if (!uploading && (event.key === 'Enter' || event.key === ' ')) {
                  event.preventDefault()
                  fileInput.current?.click()
                }
              }}
              onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => { event.preventDefault(); setDragging(false); void addFiles(event.dataTransfer.files) }}
              onClick={() => { if (!uploading) fileInput.current?.click() }}
            >
              {uploading ? (
                <>
                  <div className="progress-ring" style={{ '--progress': `${uploadProgress * 3.6}deg` } as CSSProperties}>
                    <div className="progress-ring-inner">{uploadProgress}%</div>
                  </div>
                  <strong>Adding images...</strong>
                  <span>{uploadStatus || 'Preparing your images'}</span>
                </>
              ) : (
                <>
                  <div className="dropzone-icon"><ImagePlus size={28} /></div>
                  <strong>Drop images here</strong>
                  <span>or click to browse</span>
                  <span className="upload-hint">JPEG, PNG, or WebP · embedded location and camera data removed</span>
                  <span className="upload-hint">Images up to 50 MB per file</span><span className="upload-hint">{user ? 'Stored in your private cloud library' : 'Stored privately in this browser'}</span>
                </>
              )}
            </div>
            {uploadError && <p className="upload-error" role="alert">{uploadError}</p>}
            <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(event) => { const files = event.currentTarget.files; if (files) void addFiles(files); event.currentTarget.value = '' }} />
          </section>
        </div>
      )}

      {collectionOpen && (
        <div className="modal-backdrop" onMouseDown={() => setCollectionOpen(false)}>
          <section className="auth-modal collection-modal" role="dialog" aria-modal="true" aria-labelledby="collection-title" onMouseDown={(event) => event.stopPropagation()}>
            <header>
              <div><h2 id="collection-title">New collection</h2><p>Organize future uploads into a named group.</p></div>
              <button aria-label="Close" onClick={() => setCollectionOpen(false)}><X size={18} /></button>
            </header>
            <form onSubmit={createCollection}>
              <label>Collection name<input value={collectionName} onChange={(event) => setCollectionName(event.target.value)} maxLength={40} required autoFocus /></label>
              <button className="auth-submit" type="submit">Create collection</button>
            </form>
          </section>
        </div>
      )}

      {selected && (
        <div className="lightbox-backdrop premium-lightbox-backdrop" onMouseDown={() => setSelected(null)} onTouchStart={(event) => { event.currentTarget.dataset.touchStartX = String(event.touches[0]?.clientX ?? 0) }} onTouchEnd={(event) => {
          const startX = Number(event.currentTarget.dataset.touchStartX ?? 0)
          const distance = (event.changedTouches[0]?.clientX ?? startX) - startX
          if (Math.abs(distance) > 55) navigatePreview(distance < 0 ? 1 : -1)
        }}>
          <section ref={lightboxRef} className="lightbox premium-viewer" role="dialog" aria-modal="true" aria-label={`Preview ${selected.name}`} onMouseDown={(event) => event.stopPropagation()}>
            <header className="viewer-topbar">
              <div className="viewer-brand"><span className="viewer-brand-mark"><Grid2X2 size={16}/></span><span className="viewer-brand-copy"><strong>Luma</strong><small>IMAGE PREVIEW</small></span></div>
              <div className="viewer-file-heading"><strong title={selected.name}>{selected.name}</strong><span>{selectedIndex >= 0 ? `Image ${selectedIndex + 1} of ${filtered.length}` : 'Shared image'}</span></div>
              <div className="viewer-top-actions">{selected.owned && selected.isPublic && <span className="viewer-share-status"><i/> Public link active</span>}<button className="viewer-icon-button" aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} onClick={() => void toggleFullscreen()}>{isFullscreen ? <Minimize2 size={18}/> : <Maximize2 size={18}/>}</button><button className="viewer-icon-button" aria-label="Close preview" title="Close preview (Esc)" onClick={() => setSelected(null)}><X size={19}/></button></div>
            </header>
            <div className="preview-stage premium-preview-stage">
              {selectedIndex > 0 && <button className="viewer-nav viewer-prev" aria-label="Previous image" onClick={() => navigatePreview(-1)}><ChevronLeft size={21}/></button>}
              <PreviewImage key={`${selected.id}-${selected.url}`} image={selected} onRetry={() => refreshPreview(selected)} onDimensions={(width,height) => { if(width && height) setPreviewDimensions({imageId: selected.id, width, height}) }}/>
              {copyFeedback && selected?.id === copyFeedback.imageId && (
                <div className="preview-copy-confirmation" role="status" aria-live="polite">
                  <span className="preview-copy-confirmation-icon"><CheckCircle2 size={19}/></span>
                  <span className="preview-copy-confirmation-copy"><strong>Link copied</strong><small>{copyFeedback.url}</small></span>
                  <button type="button" aria-label="Dismiss copied link confirmation" onClick={() => setCopyFeedback(null)}><X size={16}/></button>
                </div>
              )}
              {selectedIndex >= 0 && selectedIndex < filtered.length - 1 && <button className="viewer-nav viewer-next" aria-label="Next image" onClick={() => navigatePreview(1)}><ChevronRight size={21}/></button>}
            </div>
            <footer className="viewer-inspector">
              <div className="viewer-image-info"><div className="viewer-image-icon"><ImagePlus size={18}/></div><div className="viewer-image-copy">
                {renamingImageId === selected.id ? (
                  <form className="viewer-rename-form" onSubmit={(event) => void saveImageName(event)}>
                    <input autoFocus aria-label="Image name" value={imageNameDraft} onChange={(event) => setImageNameDraft(event.target.value)} maxLength={100} disabled={renameSaving}/>
                    <button type="submit" aria-label="Save image name" title="Save name" disabled={renameSaving || !imageNameDraft.trim()}>{renameSaving ? <LoaderCircle className="spin" size={15}/> : <Check size={15}/>}</button>
                    <button type="button" aria-label="Cancel renaming" title="Cancel" disabled={renameSaving} onClick={() => setRenamingImageId(null)}><X size={15}/></button>
                  </form>
                ) : (
                  <div className="viewer-image-title-row">
                    <strong title={selected.name}>{selected.name}</strong>
                    {(selected.owned || !selected.cloud) && <button type="button" className="viewer-rename-trigger" aria-label="Rename image" title="Rename image" onClick={() => beginRenameImage(selected)}><Pencil size={14}/></button>}
                  </div>
                )}
                <span>{previewDimensions?.imageId === selected.id ? previewDimensions.width + ' × ' + previewDimensions.height + ' · ' : ''}{selected.size ? Math.round(selected.size / 1024) + ' KB' : 'Image'}</span>
              </div></div>
              {(selected.owned || !selected.cloud) && <label className="viewer-collection-control"><span>COLLECTION</span><select value={selected.collection} onChange={(event) => void moveImageToCollection(selected,event.target.value)}>{[...new Set(['Unsorted',...(user ? cloudCollections : localCollections),...images.map((image) => image.collection)])].map((name) => <option key={name} value={name}>{name}</option>)}</select></label>}
              <div className="viewer-action-group" aria-label="Image actions">
                <button className="viewer-action" onClick={() => void downloadImage(selected)} title="Download original"><Download size={17}/><span>Download</span></button>
                {(selected.owned || !selected.cloud) && <button className={`viewer-action ${selected.favorite ? 'is-favorite' : ''}`} onClick={() => void toggleFavorite(selected.id)} aria-pressed={selected.favorite}><Heart size={17} fill={selected.favorite ? 'currentColor' : 'none'}/><span>Favorite</span></button>}
                {!selected.cloud && <button className="viewer-action" onClick={() => void syncLocalImageToCloud(selected)}><Upload size={17}/><span>Save to cloud</span></button>}
                {selected.owned && <button className="viewer-action viewer-action-primary" onClick={() => void shareImage(selected)}><Share2 size={17}/><span>Share</span></button>}
                {selected.owned && <button className="viewer-action" onClick={() => void copyShareLink(selected)}><Link2 size={17}/><span>Copy link</span></button>}
                {selected.owned && selected.isPublic && <button className="viewer-action viewer-action-danger" onClick={() => void revokeShare(selected)}><X size={17}/><span>Revoke</span></button>}
                {(selected.owned || !selected.cloud) && <button className="viewer-action viewer-action-delete" onClick={() => void deleteImage(selected.id)}><Trash2 size={17}/><span>Delete</span></button>}
              </div>
            </footer>
          </section>
        </div>
      )}

      {shareDialog && (
        <div className="modal-backdrop premium-share-backdrop" onMouseDown={() => setShareDialog(null)}>
          <section className="share-modal premium-share-modal" role="dialog" aria-modal="true" aria-labelledby="share-dialog-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="share-modal-topline"><span className="share-modal-icon"><Share2 size={19} /></span><button type="button" className="viewer-icon-button share-close" aria-label="Close share dialog" onClick={() => setShareDialog(null)}><X size={18} /></button></div>
            <div className="share-modal-heading"><span>SHARE YOUR IMAGE</span><h2 id="share-dialog-title">A link worth sharing.</h2><p>Anyone with this link can view the image. Your original stays in your private library.</p></div>
            <div className="share-link-card"><label htmlFor="shareable-image-url">YOUR SHARE LINK</label><div className="share-link-field"><input id="shareable-image-url" type="url" readOnly value={shareDialog.url} onFocus={(event) => event.currentTarget.select()} /><button type="button" onClick={() => void copyPreparedShareLink()}><Link2 size={16} /> Copy</button></div></div>
            <div className="share-modal-actions"><button type="button" className="share-primary-action" onClick={() => void copyPreparedShareLink()}><Link2 size={17} /> Copy link</button>{typeof navigator.share === 'function' && <button type="button" className="share-secondary-action" onClick={() => void sharePreparedLink()}><Share2 size={17} /> Share with…</button>}</div>
            <div className="share-privacy-note"><CheckCircle2 size={16} /><span>Revoke access at any time from the image actions.</span></div>
          </section>
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          <Info size={17} />
          <span>{toast}</span>
        </div>
      )}

      {signoutConfirmOpen && (
        <div className="modal-backdrop" onMouseDown={() => { if (!signingOut) setSignoutConfirmOpen(false) }}>
          <section className="signout-modal" role="alertdialog" aria-modal="true" aria-labelledby="signout-title" aria-describedby="signout-description" onMouseDown={(event) => event.stopPropagation()}>
            <div className="signout-icon"><LogOut size={20} /></div>
            <h2 id="signout-title">Sign out of Luma?</h2>
            <p id="signout-description">This signs out only on this device. Your account, cloud images, collections, and active share settings stay saved.</p>
            <div className="signout-actions">
              <button className="signout-cancel" disabled={signingOut} onClick={() => setSignoutConfirmOpen(false)}>Stay signed in</button>
              <button className="signout-confirm" disabled={signingOut} onClick={() => void signOut()}>
                {signingOut ? <LoaderCircle className="spin" size={17} /> : <LogOut size={17} />}
                Sign out
              </button>
            </div>
          </section>
        </div>
      )}

      {authOpen && (
        <div className="modal-backdrop" onMouseDown={closeAuthModal}>
          <section className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-title" onMouseDown={(event) => event.stopPropagation()}>
            <header>
              <div>
                <h2 id="auth-title">{authMode === 'signup' ? 'Create account' : 'Welcome back'}</h2>
                <p>Sign in to upload and sync images across devices.</p>
              </div>
              <button aria-label="Close" onClick={closeAuthModal}><X size={18} /></button>
            </header>
            <form onSubmit={(event) => void submitAuth(event)}>
              <label>Email<input type="email" value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} required autoComplete="email" /></label>
              <label>Password
                <span className="password-field">
                  <input
                    type={authPasswordVisible ? 'text' : 'password'}
                    value={authPassword}
                    onChange={(event) => setAuthPassword(event.target.value)}
                    required
                    minLength={6}
                    autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    aria-label={authPasswordVisible ? 'Hide password' : 'Show password'}
                    aria-pressed={authPasswordVisible}
                    onClick={() => setAuthPasswordVisible((visible) => !visible)}
                  >
                    {authPasswordVisible ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </span>
              </label>
              <button className="auth-submit" disabled={authBusy} type="submit">
                {authBusy ? <LoaderCircle className="spin" size={18} /> : authMode === 'signup' ? 'Create account' : 'Sign in'}
              </button>
            </form>
            <button className="auth-switch" type="button" onClick={() => {
              setAuthPasswordVisible(false)
              setAuthMode((mode) => mode === 'signin' ? 'signup' : 'signin')
            }}>
              {authMode === 'signin' ? 'New here? Create an account' : 'Already have an account? Sign in'}
            </button>
          </section>
        </div>
      )}

      {deleteTarget && (
        <div className="modal-backdrop delete-confirm-backdrop" onMouseDown={() => { if (!deleting) setDeleteTarget(null) }}>
          <section className="delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-title" aria-describedby="delete-description" aria-busy={deleting} onMouseDown={(event) => event.stopPropagation()}>
            <div className="delete-dialog-top">
              <span className="delete-dialog-icon"><Trash2 size={20} /></span>
              <button type="button" className="delete-dialog-close" aria-label="Close delete confirmation" disabled={deleting} onClick={() => setDeleteTarget(null)}><X size={18} /></button>
            </div>
            <div className="delete-dialog-heading">
              <span className="delete-eyebrow">PERMANENT ACTION</span>
              <h2 id="delete-title">Delete this image?</h2>
              <p id="delete-description">You are about to remove this image from your {deleteTarget.owned ? 'cloud gallery and storage' : 'device gallery'}. This action cannot be undone.</p>
            </div>
            <div className="delete-file-card">
              <div className="delete-file-thumb">
                {deleteTarget.url ? <img src={deleteTarget.url} alt="" /> : <ImageOff size={22} />}
              </div>
              <div className="delete-file-details">
                <strong title={deleteTarget.name}>{deleteTarget.name}</strong>
                <span>{deleteTarget.type || 'Image'}{deleteTarget.size ? ` · ${deleteTarget.size >= 1024 * 1024 ? `${(deleteTarget.size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(deleteTarget.size / 1024))} KB`}` : ''}</span>
                <small>{deleteTarget.owned ? 'Cloud image · permanently deleted' : 'Stored on this device'}</small>
              </div>
            </div>
            <div className="delete-warning"><span><Trash2 size={15}/></span><p>Deleting this image cannot be reversed. Make sure you no longer need it.</p></div>
            <div className="delete-dialog-actions">
              <button type="button" className="delete-cancel-button" disabled={deleting} onClick={() => setDeleteTarget(null)}>Keep image</button>
              <button type="button" className="delete-confirm-button" disabled={deleting} onClick={() => void confirmDelete(deleteTarget.id)}>
                {deleting ? <><LoaderCircle className="spin" size={17}/> Deleting…</> : <><Trash2 size={17}/> Delete permanently</>}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}

function GalleryCard({ image, index, thumbnailCacheKey, onOpen, onFavorite }: {
  image: GalleryImage
  index: number
  thumbnailCacheKey: string
  onOpen: (image: GalleryImage) => void
  onFavorite: (id: string) => void
}) {
  const [loaded, setLoaded] = useState(false)
  const [thumbnailResolved, setThumbnailResolved] = useState(false)
  const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(null)
  const [corsEnabled, setCorsEnabled] = useState(true)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const thumbnailUrlRef = useRef<string | null>(null)
  const thumbnailGenerationStarted = useRef(false)
  const mountedRef = useRef(true)
  const cardRef = useRef<HTMLElement>(null)
  const failed = thumbnailResolved && (!image.url || failedUrl === image.url)

  useEffect(() => {
    let active = true
    let observer: IntersectionObserver | null = null
    mountedRef.current = true

    const resolveThumbnail = () => {
      void loadImageThumbnail(thumbnailCacheKey).then((thumbnail) => {
        if (!active) return
        if (thumbnail) {
          const objectUrl = URL.createObjectURL(thumbnail)
          thumbnailUrlRef.current = objectUrl
          setThumbnailUrl(objectUrl)
        }
        setThumbnailResolved(true)
      }).catch(() => {
        if (active) setThumbnailResolved(true)
      })
    }

    const card = cardRef.current
    if (!card || !('IntersectionObserver' in window)) {
      resolveThumbnail()
    } else {
      const nextObserver = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          nextObserver.disconnect()
          resolveThumbnail()
        }
      }, { rootMargin: '320px' })
      observer = nextObserver
      nextObserver.observe(card)
    }

    return () => {
      active = false
      observer?.disconnect()
      mountedRef.current = false
      if (thumbnailUrlRef.current) URL.revokeObjectURL(thumbnailUrlRef.current)
      thumbnailUrlRef.current = null
    }
  }, [thumbnailCacheKey])

  function handleImageLoad(event: SyntheticEvent<HTMLImageElement>) {
    setLoaded(true)
    if (thumbnailUrl || thumbnailGenerationStarted.current) return
    thumbnailGenerationStarted.current = true
    const loadedImage = event.currentTarget
    void createImageThumbnail(loadedImage, image.size).then(async (thumbnail) => {
      if (!thumbnail || !mountedRef.current || thumbnailUrlRef.current) return
      await saveImageThumbnail(thumbnailCacheKey, thumbnail).catch(() => {})
      if (!mountedRef.current || thumbnailUrlRef.current) return
      const objectUrl = URL.createObjectURL(thumbnail)
      thumbnailUrlRef.current = objectUrl
      setThumbnailUrl(objectUrl)
    })
  }

  function handleImageError() {
    if (thumbnailUrl) {
      if (thumbnailUrlRef.current === thumbnailUrl) {
        URL.revokeObjectURL(thumbnailUrl)
        thumbnailUrlRef.current = null
      }
      setThumbnailUrl(null)
      setLoaded(false)
      return
    }
    if (corsEnabled) {
      setCorsEnabled(false)
      setLoaded(false)
      return
    }
    setFailedUrl(image.url)
    setLoaded(true)
  }

  return (
    <article
      ref={cardRef}
      role="group"
      tabIndex={0}
      aria-label={`${image.name}. Press Enter or Space to preview.`}
      className={`gallery-card image-enter ${loaded ? 'is-loaded' : 'is-loading'}`}
      style={{ animationDelay: `${Math.min(index * 55, 330)}ms` }}
      onClick={() => onOpen(image)}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault()
          onOpen(image)
        }
      }}
    >
      {(!loaded || !thumbnailResolved) && !failed && <div className="image-skeleton" aria-label="Loading image"><div className="skeleton-shimmer" /></div>}
      {failed ? (
        <div className="image-load-error"><ImageOff size={20} /><span>Image unavailable</span><small>Open the preview to retry loading</small></div>
      ) : thumbnailResolved && (
        <img
          key={corsEnabled ? 'cors-enabled' : 'cors-disabled'}
          src={thumbnailUrl ?? image.url}
          alt={image.name}
          crossOrigin={corsEnabled ? 'anonymous' : undefined}
          loading={index < 4 ? 'eager' : 'lazy'}
          decoding="async"
          fetchPriority={index < 2 ? 'high' : 'auto'}
          onLoad={handleImageLoad}
          onError={handleImageError}
          className={loaded ? 'loaded' : ''}
        />
      )}
      <div className="card-overlay">
        <span>{image.name}</span>
        <button
          aria-label={image.favorite ? 'Remove from favorites' : 'Add to favorites'}
          onClick={(event) => { event.stopPropagation(); onFavorite(image.id) }}
          className={image.favorite ? 'favorite active' : 'favorite'}
        ><Heart size={16} fill={image.favorite ? 'currentColor' : 'none'} /></button>
      </div>
    </article>
  )
}

function PreviewImage({ image, onRetry, onDimensions }: { image: GalleryImage; onRetry: () => Promise<string | null>; onDimensions?: (width: number, height: number) => void }) {
  const [loaded, setLoaded] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const dragStart = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const failed = failedUrl === image.url
  const [retrying, setRetrying] = useState(false)
  const frameRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)

  function updateZoom(nextZoom: number) {
    const boundedZoom = Math.min(3, Math.max(1, Math.round(nextZoom * 4) / 4))
    setZoom(boundedZoom)
    if (boundedZoom === 1) setPan({ x: 0, y: 0 })
  }

  async function retryImage() {
    setRetrying(true)
    const refreshedUrl = await onRetry()
    setRetrying(false)
    if (refreshedUrl) setLoaded(false)
  }

  return (
    <div ref={frameRef} className={`preview-frame ${zoom > 1 ? 'is-zoomed' : ''}`} onWheel={(event) => {
      if (!loaded || failed) return
      event.preventDefault()
      updateZoom(zoom + (event.deltaY < 0 ? 0.25 : -0.25))
    }} onPointerDown={(event) => {
      if (zoom <= 1 || (event.target instanceof HTMLElement && event.target.closest('.preview-zoom-controls'))) return
      dragStart.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y }
      event.currentTarget.setPointerCapture(event.pointerId)
    }} onPointerMove={(event) => {
      if (!dragStart.current || !frameRef.current) return
      const frameWidth = frameRef.current.clientWidth
      const frameHeight = frameRef.current.clientHeight
      const image = imageRef.current
      const fitScale = image ? Math.min(frameWidth / image.naturalWidth, frameHeight / image.naturalHeight) : 1
      const renderedWidth = image ? image.naturalWidth * fitScale : frameWidth
      const renderedHeight = image ? image.naturalHeight * fitScale : frameHeight
      const maxX = Math.max(0, (renderedWidth * zoom - frameWidth) / 2)
      const maxY = Math.max(0, (renderedHeight * zoom - frameHeight) / 2)
      const nextX = dragStart.current.panX + event.clientX - dragStart.current.x
      const nextY = dragStart.current.panY + event.clientY - dragStart.current.y
      setPan({ x: Math.min(maxX, Math.max(-maxX, nextX)), y: Math.min(maxY, Math.max(-maxY, nextY)) })
    }} onPointerUp={() => { dragStart.current = null }} onPointerCancel={() => { dragStart.current = null }} onLostPointerCapture={() => { dragStart.current = null }}>
      {!loaded && !failed && <div className="preview-skeleton" aria-label="Loading preview"><div className="skeleton-shimmer" /></div>}
      {failed ? (
        <div className="preview-error"><ImageOff size={28} /><strong>Image unavailable</strong><span>The image link may have expired or the file could not be reached.</span><button onClick={() => void retryImage()} disabled={retrying}>{retrying ? <LoaderCircle className="spin" size={16} /> : 'Try again'}</button></div>
      ) : (
        <img
          ref={imageRef}
          src={image.url}
          alt={image.name}
          decoding="async"
          fetchPriority="high"
          onLoad={(event) => {
            setLoaded(true)
            onDimensions?.(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)
          }}
          onError={() => { setFailedUrl(image.url); setLoaded(true) }}
          className={`${loaded ? 'loaded' : ''} ${zoom > 1 ? 'zoomed' : ''}`}
          style={{ transform: `scale(${zoom}) translate(${pan.x / zoom}px, ${pan.y / zoom}px)` }}
          draggable={false}
        />
      )}
      {!failed && loaded && (
        <div className="preview-zoom-controls" aria-label="Image zoom controls" onPointerDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
          <button type="button" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 1} onClick={() => updateZoom(zoom - 0.25)}><ZoomOut size={17} /></button>
          <output aria-live="polite" aria-label={`Zoom level ${Math.round(zoom * 100)} percent`}>{Math.round(zoom * 100)}<small>%</small></output>
          <button type="button" aria-label="Zoom in" title="Zoom in" disabled={zoom >= 3} onClick={() => updateZoom(zoom + 0.25)}><ZoomIn size={17} /></button>
          <span className="preview-zoom-divider" aria-hidden="true" />
          <button type="button" aria-label="Reset zoom" title="Reset zoom" disabled={zoom === 1} onClick={() => updateZoom(1)}><RotateCcw size={15} /></button>
        </div>
      )}
    </div>
  )
}
