# Luma Image Gallery

A responsive image gallery with local persistence, private Supabase uploads, image search, collections, favorites, and revocable share links. Images are re-encoded in the browser before storage to remove embedded EXIF metadata.

## Run locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

## Supabase setup

1. Copy `.env.example` to `.env.local`.
2. Add your Supabase project URL and anon key.
3. Run `supabase.sql` in the Supabase SQL editor. This keeps the bucket private, removes anonymous table access, adds per-user collections and share tokens, revokes older public links, and turns off shares that point at files their user does not own. Owners can create fresh links from the updated app. Re-running the SQL does not revoke valid token-based links.
4. Install the Supabase CLI and link this folder to your project with `supabase link`.
5. Deploy the token lookup function:

	```bash
	supabase functions deploy get-shared-image
	```

6. In Vercel, open **Project → Settings → Environment Variables** and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for the environments you deploy (Production, Preview, and Development as needed), then redeploy. For Netlify deployments, set the same variables under **Site configuration → Environment variables**.

For local development, put those same two values in `.env.local` and restart Vite. `.env.example` contains placeholders only. The deployed Supabase Edge Function receives its server-side `SUPABASE_SERVICE_ROLE_KEY` from Supabase's function runtime; do not copy it into `.env.local`, Netlify, any `VITE_` variable, or frontend code. The function uses it only to issue a short-lived URL for a valid share token. Share tokens are revocable; URLs already issued may work for up to one hour after revocation.

All new image uploads require Supabase configuration and a signed-in account; they are stored in the private Supabase Storage bucket and indexed in the `images` table. The app does not create new local-only uploads. Images saved locally by earlier versions remain on that device and are marked as device-only in the preview; use **Save to cloud** to upload one, then the local copy is removed after the cloud upload succeeds. Signing out clears this device's session and cached cloud images from the UI; it does not delete the account, images, collections, or shares stored in Supabase.
