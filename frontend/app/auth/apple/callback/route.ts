import {
  isRequestHttps,
  normalizeSetCookieForClient,
  resolveAuthProxyUpstream,
} from '../../../lib/authProxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function buildClientOrigin(req: Request): string {
  const proto = isRequestHttps(req.headers, req.url) ? 'https' : 'http';
  const host =
    (req.headers.get('x-forwarded-host') || req.headers.get('host') || '').split(',')[0]?.trim() ||
    new URL(req.url).host;
  return `${proto}://${host}`;
}

/**
 * Receives Apple's `response_mode=form_post` (`application/x-www-form-urlencoded`) callback,
 * forwards `{ idToken, state, user }` to backend `POST /auth/apple`, propagates the `HttpOnly`
 * session cookie onto the frontend origin, and redirects 303 to `/auth/callback?provider=apple`.
 */
export async function POST(req: Request) {
  const origin = buildClientOrigin(req);
  const clientIsHttps = isRequestHttps(req.headers, req.url);

  let idToken = '';
  let state = '';
  let userJson = '';
  let oauthError = '';

  try {
    const contentType = (req.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
      const json = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      idToken = String(json.id_token || json.idToken || '');
      state = String(json.state || '');
      userJson = typeof json.user === 'string' ? json.user : json.user ? JSON.stringify(json.user) : '';
      oauthError = String(json.error || '');
    } else {
      const raw = await req.text();
      const form = new URLSearchParams(raw);
      idToken = form.get('id_token') || '';
      state = form.get('state') || '';
      userJson = form.get('user') || '';
      oauthError = form.get('error') || '';
    }
  } catch {
    return Response.redirect(`${origin}/login?auth_error=apple_invalid_callback`, 303);
  }

  if (oauthError) {
    return Response.redirect(
      `${origin}/login?auth_error=${encodeURIComponent(oauthError === 'user_cancelled_authorize' ? 'apple_cancelled' : 'apple_failed')}`,
      303
    );
  }

  if (!idToken) {
    return Response.redirect(`${origin}/login?auth_error=apple_missing_token`, 303);
  }

  const upstreamOrigin = resolveAuthProxyUpstream();
  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(`${upstreamOrigin}/auth/apple`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-forwarded-proto': clientIsHttps ? 'https' : 'http',
        ...(req.headers.get('user-agent') ? { 'user-agent': req.headers.get('user-agent')! } : {}),
      },
      body: JSON.stringify({
        idToken,
        state,
        ...(userJson ? { user: userJson } : {}),
      }),
      cache: 'no-store',
    });
  } catch {
    return Response.redirect(`${origin}/login?auth_error=apple_service_unavailable`, 303);
  }

  if (!upstreamRes.ok) {
    return Response.redirect(`${origin}/login?auth_error=apple_failed`, 303);
  }

  const outHeaders = new Headers();
  outHeaders.set('Location', `${origin}/auth/callback?provider=apple`);
  outHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');

  const rawHeaders = upstreamRes.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies =
    typeof rawHeaders.getSetCookie === 'function'
      ? rawHeaders.getSetCookie()
      : upstreamRes.headers.get('set-cookie')
        ? [upstreamRes.headers.get('set-cookie')!]
        : [];

  for (const cookie of setCookies) {
    if (cookie) {
      outHeaders.append('Set-Cookie', normalizeSetCookieForClient(cookie, clientIsHttps));
    }
  }

  return new Response(null, { status: 303, headers: outHeaders });
}
