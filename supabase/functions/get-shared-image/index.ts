import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: corsHeaders })
  }

  try {
    const { token } = await request.json()
    if (typeof token !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)) {
      return Response.json({ error: 'Share not found' }, { status: 404, headers: corsHeaders })
    }

    const serviceClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    )

    const { data: image, error: queryError } = await serviceClient
      .from('images')
      .select('id,name,storage_path')
      .eq('share_token', token)
      .eq('is_public', true)
      .maybeSingle()

    if (queryError || !image) {
      return Response.json({ error: 'Share not found' }, { status: 404, headers: corsHeaders })
    }

    const { data: signed, error: signedError } = await serviceClient.storage
      .from('gallery-images')
      .createSignedUrl(image.storage_path, 60 * 60)
    if (signedError || !signed?.signedUrl) {
      return Response.json({ error: 'Image unavailable' }, { status: 404, headers: corsHeaders })
    }

    return Response.json({ id: image.id, name: image.name, url: signed.signedUrl }, { headers: corsHeaders })
  } catch {
    return Response.json({ error: 'Unable to load this share' }, { status: 400, headers: corsHeaders })
  }
})
