# Luma Image Gallery

A responsive React image gallery with local persistence, search, collections, favorites, image preview, native sharing, upload drag-and-drop, and Supabase integration scaffolding.

## Run locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

## Cloud setup

1. Copy `.env.example` to `.env.local`.
2. Add your Supabase project URL and anon key.
3. Run `supabase.sql` in the Supabase SQL editor.
4. Restart the development server.

The app currently uses browser local storage for images so it works immediately. Supabase credentials enable the included typed client for the next stage of cloud auth and sync.
