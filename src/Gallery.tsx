import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, FormEvent } from 'react'
import type { User } from '@supabase/supabase-js'
import { CheckCircle2, ChevronDown, Grid2X2, Heart, ImagePlus, Link2, LoaderCircle, Search, Share2, Trash2, Upload, UserRound, X } from 'lucide-react'
import './Gallery.css'
import { supabase, isCloudConfigured } from './lib/supabase'

type GalleryImage = {
  id: string
  name: string
  url: string
  size: number
  type: string
  createdAt: string
  favorite: boolean
  collection: string
}

const STORAGE_KEY = 'luma.gallery.images'

function readStoredImages(): GalleryImage[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
  } catch {
    return []
  }
}

export default function Gallery() {
  const [images, setImages] = useState<GalleryImage[]>(readStoredImages)
  const [query, setQuery] = useState('')
  const [collection, setCollection] = useState('All images')
  const [showFavorites, setShowFavorites] = useState(false)
  const [selected, setSelected] = useState<GalleryImage | null>(() => {
    const shareId = new URLSearchParams(window.location.search).get('share')
    if (!shareId) return null
    return readStoredImages().find((image) => image.id === shareId) ?? null
  })
  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [initialLoading, setInitialLoading] = useState(true)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [toast, setToast] = useState('')
  const [user, setUser] = useState<User | null>(null)
  const [authOpen, setAuthOpen] = useState(false)
  const [authEmail, setAuthEmail] = useState('')
  const [authPassword, setAuthPassword] = useState('')
  const [authBusy, setAuthBusy] = useState(false)
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin')
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setInitialLoading(false), 650)
    return () => window.clearTimeout(timer)
  }, [])

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(images))
  }, [images])

  useEffect(() => {
    if (!supabase) return

    void supabase.auth.getSession().then(({ data }) => setUser(data.session?.user ?? null))
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null)
    })

    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!isCloudConfigured || !supabase) return
    const client = supabase

    const loadCloudImages = async () => {
      const { data: publicData } = await client
        .from('images')
        .select('*')
        .eq('is_public', true)
        .order('created_at', { ascending: false })

      const publicImages = await Promise.all((publicData ?? []).map(async (row) => {
        const { data: signed } = await client.storage
          .from('gallery-images')
          .createSignedUrl(row.storage_path, 60 * 60)

        return {
          id: row.id,
          name: row.name,
          url: signed?.signedUrl ?? '',
          size: row.size_bytes,
          type: row.mime_type ?? 'image',
          createdAt: row.created_at,
          favorite: row.favorite,
          collection: row.collection,
        } as GalleryImage
      }))

      setImages((current) => {
        const cloudIds = new Set(publicImages.map((image) => image.id))
        const localOnly = current.filter((image) => !cloudIds.has(image.id))
        return [...publicImages.filter((image) => image.url), ...localOnly]
      })

      const shareId = new URLSearchParams(window.location.search).get('share')
      if (shareId) {
        setSelected(publicImages.find((image) => image.id === shareId) ?? null)
      }
    }

    void loadCloudImages()
  }, [])

  useEffect(() => {
    if (!supabase || !user) return
    const client = supabase

    const loadUserImages = async () => {
      const { data } = await client
        .from('images')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })

      const userImages = await Promise.all((data ?? []).map(async (row) => {
        const { data: signed } = await client.storage
          .from('gallery-images')
          .createSignedUrl(row.storage_path, 60 * 60)

        return {
          id: row.id,
          name: row.name,
          url: signed?.signedUrl ?? '',
          size: row.size_bytes,
          type: row.mime_type ?? 'image',
          createdAt: row.created_at,
          favorite: row.favorite,
          collection: row.collection,
        } as GalleryImage
      }))

      setImages((current) => {
        const ids = new Set(userImages.map((image) => image.id))
        return [...userImages.filter((image) => image.url), ...current.filter((image) => !ids.has(image.id))]
      })
    }

    void loadUserImages()
  }, [user])

  const collections = useMemo(() => {
    const names = Array.from(new Set(images.map((image) => image.collection).filter(Boolean)))
    return ['All images', 'Favorites', ...names]
  }, [images])

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return images.filter((image) => {
      const matchesQuery = !normalized || image.name.toLowerCase().includes(normalized)
      const matchesCollection = collection === 'All images' || collection === 'Favorites'
        ? true
        : image.collection === collection
      const matchesFavorite = collection !== 'Favorites' && !showFavorites || image.favorite
      return matchesQuery && matchesCollection && matchesFavorite
    })
  }, [images, query, collection, showFavorites])

  async function addFiles(files: FileList | File[]) {
    const accepted = Array.from(files).filter((file) => file.type.startsWith('image/'))
    if (!accepted.length) return

    if (supabase && user) {
      setUploading(true)
      setUploadProgress(4)
      try {
        const additions: GalleryImage[] = []

        for (let index = 0; index < accepted.length; index += 1) {
          const file = accepted[index]
          if (file.size > 10 * 1024 * 1024) {
            throw new Error('Please choose images smaller than 10 MB.')
          }

          const id = crypto.randomUUID()
          const extension = file.name.split('.').pop()?.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg'
          const storagePath = `${user.id}/${id}.${extension}`

          const { error: uploadError } = await supabase.storage
            .from('gallery-images')
            .upload(storagePath, file, { cacheControl: '3600', upsert: false })
          if (uploadError) throw uploadError

          const name = file.name.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ')
          const { error: insertError } = await supabase.from('images').insert({
            id,
            user_id: user.id,
            name,
            storage_path: storagePath,
            collection: 'Unsorted',
            favorite: false,
            size_bytes: file.size,
            mime_type: file.type,
            is_public: false,
          })
          if (insertError) throw insertError

          const { data: signed } = await supabase.storage
            .from('gallery-images')
            .createSignedUrl(storagePath, 60 * 60)

          additions.push({
            id,
            name,
            url: signed?.signedUrl ?? '',
            size: file.size,
            type: file.type,
            createdAt: new Date().toISOString(),
            favorite: false,
            collection: 'Unsorted',
          })
          setUploadProgress(Math.round(((index + 1) / accepted.length) * 100))
        }

        setImages((current) => [...additions.filter((image) => image.url), ...current])
        setToast(`${additions.length} ${additions.length === 1 ? 'image' : 'images'} uploaded`)
        window.setTimeout(() => setToast(''), 2600)
        window.setTimeout(() => {
          setUploading(false)
          setUploadOpen(false)
          setUploadProgress(0)
        }, 420)
      } catch (error) {
        setUploading(false)
        setUploadProgress(0)
        setToast(error instanceof Error ? error.message : 'Unable to upload image')
        window.setTimeout(() => setToast(''), 3000)
      }
      return
    }
  }

  async function shareImage(image: GalleryImage) {
    const url = `${window.location.origin}${window.location.pathname}?share=${image.id}`

    if (supabase && user) {
      const { error } = await supabase
        .from('images')
        .update({ is_public: true })
        .eq('id', image.id)
        .eq('user_id', user.id)

      if (error) {
        setToast(error.message)
        window.setTimeout(() => setToast(''), 3000)
        return
      }
    }

    try {
      if (navigator.share) await navigator.share({ title: image.name, url })
      else {
        await navigator.clipboard.writeText(url)
        setToast('Share link copied')
        window.setTimeout(() => setToast(''), 2600)
      }
    } catch {
      // Native share sheets can be dismissed without an error requiring action.
    }
  }

  async function deleteImage(id: string) {
    if (supabase && user) {
      const { data } = await supabase
        .from('images')
        .select('storage_path')
        .eq('id', id)
        .eq('user_id', user.id)
        .maybeSingle()

      if (data?.storage_path) {
        await supabase.storage.from('gallery-images').remove([data.storage_path])
      }
      await supabase.from('images').delete().eq('id', id).eq('user_id', user.id)
    }

    setImages((current) => current.filter((image) => image.id !== id))
    setSelected(null)
    setToast('Image deleted')
    window.setTimeout(() => setToast(''), 2400)
  }

  function toggleFavorite(id: string) {
    const target = images.find((image) => image.id === id)
    if (!target) return
    const nextFavorite = !target.favorite

    setImages((current) => current.map((image) => image.id === id ? { ...image, favorite: nextFavorite } : image))

    if (supabase && user) {
      void supabase.from('images').update({ favorite: nextFavorite }).eq('id', id).eq('user_id', user.id)
    }
  }

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) return

    setAuthBusy(true)
    const result = authMode === 'signup'
      ? await supabase.auth.signUp({ email: authEmail, password: authPassword })
      : await supabase.auth.signInWithPassword({ email: authEmail, password: authPassword })

    if (result.error) {
      setToast(result.error.message)
    } else {
      setToast(authMode === 'signup' ? 'Account created — check your email to confirm' : 'Signed in')
      setAuthOpen(false)
    }
    setAuthBusy(false)
  }

  async function signOut() {
    if (!supabase) return
    await supabase.auth.signOut()
    setToast('Signed out')
  }

  function openUpload() {
    if (isCloudConfigured && !user) {
      setAuthOpen(true)
      return
    }
    setUploadOpen(true)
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
              onClick={() => { setCollection(item); setShowFavorites(item === 'Favorites') }}
            >
              {item === 'All images' ? <Grid2X2 size={18} /> : item === 'Favorites' ? <Heart size={18} /> : <span className="nav-dot" />}
              <span>{item}</span>
              {item !== 'Favorites' && <span className="nav-count">
                {item === 'All images' ? images.length : images.filter((image) => image.collection === item).length}
              </span>}
            </button>
          ))}
        </nav>

        <button className="new-collection" onClick={() => {
          const name = window.prompt('Collection name')?.trim()
          if (name) setCollection(name)
        }}>+ New collection</button>

        <div className="sidebar-footer">
          <button className="storage-card">
            <span><strong>Local library</strong><small>{Math.max(images.length, 0)} {images.length === 1 ? 'image' : 'images'} stored</small></span>
            <ChevronDown size={16} />
          </button>
          <div className="profile">
            <span className="avatar">{user?.email?.slice(0, 2).toUpperCase() ?? 'YOU'}</span>
            <span><strong>{user?.email ?? 'Personal gallery'}</strong><small>{user ? 'Synced workspace' : isCloudConfigured ? 'Cloud ready' : 'Local workspace'}</small></span>
            {user && <button className="profile-signout" aria-label="Sign out" onClick={() => void signOut()}><X size={14} /></button>}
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
            <label className="search-box">
              <Search size={17} />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search images" />
              {query && <button aria-label="Clear search" onClick={() => setQuery('')}><X size={15} /></button>}
            </label>
            {isCloudConfigured && (
              <button
                className="icon-button account-button"
                aria-label={user ? 'Sign out' : 'Sign in'}
                onClick={() => user ? void signOut() : setAuthOpen(true)}
              ><UserRound size={18} /></button>
            )}
            <button className="upload-button" onClick={openUpload}><Upload size={17} /> Upload</button>
          </div>
        </header>

        {initialLoading ? (
          <section className="gallery-grid skeleton-grid" aria-label="Loading gallery">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((item) => (
              <div className="gallery-skeleton image-enter" style={{ animationDelay: `${item * 55}ms` }} key={item}>
                <div className="skeleton-shimmer" />
              </div>
            ))}
          </section>
        ) : filtered.length === 0 ? (
          <section className="empty-state">
            <div className="empty-icon"><ImagePlus size={28} /></div>
            <h2>Your gallery is ready</h2>
            <p>Upload images to organize, favorite, and share them.</p>
            <button className="upload-button" onClick={openUpload}><Upload size={17} /> Upload your first image</button>
          </section>
        ) : (
          <section className="gallery-grid">
            {filtered.map((image, index) => (
              <GalleryCard
                key={image.id}
                image={image}
                index={index}
                onOpen={setSelected}
                onFavorite={toggleFavorite}
              />
            ))}
          </section>
        )}
      </main>

      {uploadOpen && (
        <div className="modal-backdrop" onMouseDown={() => setUploadOpen(false)}>
          <section className="upload-modal" onMouseDown={(event) => event.stopPropagation()}>
            <header><div><h2>Upload images</h2><p>Add files to your local library</p></div><button onClick={() => setUploadOpen(false)}><X size={18} /></button></header>
            <div
              className={`dropzone ${dragging ? 'dragging' : ''} ${uploading ? 'uploading' : ''}`}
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
                  <span>{uploadProgress === 100 ? 'Finishing up' : 'Processing your files'}</span>
                </>
              ) : (
                <>
                  <div className="dropzone-icon"><ImagePlus size={28} /></div>
                  <strong>Drop images here</strong>
                  <span>or click to browse</span>
                </>
              )}
            </div>
            <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(event) => event.target.files && void addFiles(event.target.files)} />
          </section>
        </div>
      )}

      {selected && (
        <div className="lightbox-backdrop" onMouseDown={() => setSelected(null)}>
          <section className="lightbox" onMouseDown={(event) => event.stopPropagation()}>
            <button className="lightbox-close" onClick={() => setSelected(null)}><X size={20} /></button>
            <PreviewImage image={selected} />
            <div className="lightbox-details">
              <div><h2>{selected.name}</h2><p>{selected.type} · {Math.round(selected.size / 1024)} KB</p></div>
              <div className="detail-actions">
                <button onClick={() => toggleFavorite(selected.id)} className={selected.favorite ? 'active' : ''}><Heart size={17} fill={selected.favorite ? 'currentColor' : 'none'} /> Favorite</button>
                <button onClick={() => void shareImage(selected)}><Share2 size={17} /> Share</button>
                <button onClick={() => void navigator.clipboard?.writeText(`${window.location.origin}${window.location.pathname}?share=${selected.id}`)}><Link2 size={17} /> Copy link</button>
                <button className="delete" onClick={() => void deleteImage(selected.id)}><Trash2 size={17} /></button>
              </div>
            </div>
          </section>
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          <CheckCircle2 size={17} />
          <span>{toast}</span>
        </div>
      )}

      {authOpen && (
        <div className="modal-backdrop" onMouseDown={() => setAuthOpen(false)}>
          <section className="auth-modal" onMouseDown={(event) => event.stopPropagation()}>
            <header>
              <div>
                <h2>{authMode === 'signup' ? 'Create account' : 'Welcome back'}</h2>
                <p>Sign in to upload and sync images across devices.</p>
              </div>
              <button aria-label="Close" onClick={() => setAuthOpen(false)}><X size={18} /></button>
            </header>
            <form onSubmit={(event) => void submitAuth(event)}>
              <label>Email<input type="email" value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} required autoComplete="email" /></label>
              <label>Password<input type="password" value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} required minLength={6} autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'} /></label>
              <button className="auth-submit" disabled={authBusy} type="submit">
                {authBusy ? <LoaderCircle className="spin" size={18} /> : authMode === 'signup' ? 'Create account' : 'Sign in'}
              </button>
            </form>
            <button className="auth-switch" type="button" onClick={() => setAuthMode((mode) => mode === 'signin' ? 'signup' : 'signin')}>
              {authMode === 'signin' ? 'New here? Create an account' : 'Already have an account? Sign in'}
            </button>
          </section>
        </div>
      )}
    </div>
  )
}

function GalleryCard({ image, index, onOpen, onFavorite }: {
  image: GalleryImage
  index: number
  onOpen: (image: GalleryImage) => void
  onFavorite: (id: string) => void
}) {
  const [loaded, setLoaded] = useState(false)

  return (
    <article
      className={`gallery-card image-enter ${loaded ? 'is-loaded' : 'is-loading'}`}
      style={{ animationDelay: `${Math.min(index * 55, 330)}ms` }}
      onClick={() => onOpen(image)}
    >
      {!loaded && <div className="image-skeleton" aria-label="Loading image"><div className="skeleton-shimmer" /></div>}
      <img
        src={image.url}
        alt={image.name}
        onLoad={() => setLoaded(true)}
        onError={() => setLoaded(true)}
        className={loaded ? 'loaded' : ''}
      />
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

function PreviewImage({ image }: { image: GalleryImage }) {
  const [loaded, setLoaded] = useState(false)

  return (
    <div className="preview-frame">
      {!loaded && <div className="preview-skeleton"><LoaderCircle className="spin" size={30} /></div>}
      <img
        src={image.url}
        alt={image.name}
        onLoad={() => setLoaded(true)}
        onError={() => setLoaded(true)}
        className={loaded ? 'loaded' : ''}
      />
    </div>
  )
}
