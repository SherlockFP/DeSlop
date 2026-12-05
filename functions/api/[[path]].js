// Cloudflare Pages Function: keep the browser on the Pages origin while
// forwarding authenticated API requests to the separately hosted Python app.
export async function onRequest({ request, env }) {
  if (!env.BACKEND_ORIGIN) {
    return Response.json({ error: 'The audio service is not configured yet.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  let backend;
  try { backend = new URL(env.BACKEND_ORIGIN); } catch { return Response.json({ error: 'Invalid audio service configuration.' }, { status: 503 }); }
  if (backend.protocol !== 'https:' || backend.username || backend.password || backend.pathname !== '/' || backend.search || backend.hash) {
    return Response.json({ error: 'Invalid audio service configuration.' }, { status: 503 });
  }
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, backend.origin);
  try {
    const headers = new Headers(request.headers);
    headers.delete('host');
    const upstream = new Request(target, request);
    return await fetch(new Request(upstream, { headers, redirect: 'manual' }));
  } catch {
    return Response.json({ error: 'The audio service is unavailable.' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
