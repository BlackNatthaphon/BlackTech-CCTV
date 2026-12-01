// BlackTech-CCTV Worker: serves the PWA, reads the camera list from D1 and proxies the camera
// (go2rtc + PTZ API on the home computer) through cam-home.blacktech.digital.
//
// Security model
//  - The Worker's own hostname is behind Cloudflare Access (owner's email, one-time PIN).
//    The Worker also verifies the Access JWT itself and fails closed if Access is not set up,
//    so a missing/misconfigured Access app never exposes the camera.
//  - cam-home.blacktech.digital is behind its own Access app. The Worker reaches it with an
//    Access service token (secrets CAM_ACCESS_CLIENT_ID / CAM_ACCESS_CLIENT_SECRET).
//  - Only a small allowlist of go2rtc paths is proxied (viewing only). go2rtc's config/stream
//    editing API can run commands on the home computer, so it must never be reachable.

// go2rtc paths needed to watch a stream (same list as the cloudflared ingress rule).
export const GO2RTC_PATHS = new Set(['stream.html', 'video-stream.js', 'video-rtc.js', 'api/ws', 'api/frame.jpeg']);
const PTZ_DIRECTIONS = new Set(['left', 'right', 'up', 'down', 'stop']);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const user = await verifyAccess(request, env);
    if (!user.ok) return text(user.status, user.message);

    try {
      if (url.pathname === '/api/cameras') return await listCameras(env);
      if (url.pathname === '/api/me') return json({ email: user.email });
      if (url.pathname.startsWith('/api/ptz/')) return await proxyPtz(request, env, url);
      if (url.pathname.startsWith('/cam/')) return await proxyGo2rtc(request, env, url);
    } catch (err) {
      console.error(err);
      return text(502, 'ติดต่อเครื่องที่บ้านไม่ได้');
    }
    return env.ASSETS.fetch(request);
  },
};

async function listCameras(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, name, brand, stream_name, has_ptz, has_talk FROM cameras ORDER BY created_at',
  ).all();
  return json(results.map((c) => ({ ...c, has_ptz: !!c.has_ptz, has_talk: !!c.has_talk })));
}

/** /cam/<path> -> CAM_ORIGIN/<path>, viewing paths only (HTTP GET or WebSocket). */
async function proxyGo2rtc(request, env, url) {
  const path = url.pathname.slice('/cam/'.length);
  if (!GO2RTC_PATHS.has(path) || request.method !== 'GET') return text(404, 'Not found');
  const target = new URL(path + url.search, env.CAM_ORIGIN);
  return fetch(target, { method: 'GET', headers: upstreamHeaders(request, env) });
}

/** /api/ptz/status (GET) and /api/ptz/move (POST {direction}) -> CAM_ORIGIN/ptz/... */
async function proxyPtz(request, env, url) {
  const action = url.pathname.slice('/api/ptz/'.length);
  const headers = upstreamHeaders(request, env);
  headers.set('X-CCTV-Token', env.PTZ_TOKEN || '');

  if (action === 'status' && request.method === 'GET') {
    return fetch(new URL('ptz/status', env.CAM_ORIGIN), { headers });
  }
  if (action === 'move' && request.method === 'POST') {
    // CSRF guard: same-origin JSON only.
    if (request.headers.get('Origin') !== url.origin) return text(403, 'Bad origin');
    if (!(request.headers.get('Content-Type') || '').startsWith('application/json')) return text(415, 'JSON only');
    let body;
    try {
      body = await request.json();
    } catch {
      return text(400, 'Bad JSON');
    }
    if (!PTZ_DIRECTIONS.has(body?.direction)) return text(400, 'Bad direction');
    headers.set('Content-Type', 'application/json');
    return fetch(new URL('ptz/move', env.CAM_ORIGIN), {
      method: 'POST',
      headers,
      body: JSON.stringify({ direction: body.direction }),
    });
  }
  return text(404, 'Not found');
}

function upstreamHeaders(request, env) {
  const h = new Headers();
  // WebSocket upgrade must pass through; go2rtc rejects a foreign Origin, so none is sent.
  for (const name of ['Upgrade', 'Connection', 'Sec-WebSocket-Key', 'Sec-WebSocket-Version',
    'Sec-WebSocket-Extensions', 'Sec-WebSocket-Protocol', 'Accept', 'Range']) {
    const v = request.headers.get(name);
    if (v) h.set(name, v);
  }
  h.set('CF-Access-Client-Id', env.CAM_ACCESS_CLIENT_ID || '');
  h.set('CF-Access-Client-Secret', env.CAM_ACCESS_CLIENT_SECRET || '');
  return h;
}

// ---------------------------------------------------------------------------------------------
// Cloudflare Access JWT verification (RS256, keys from <team>.cloudflareaccess.com/cdn-cgi/access/certs)

let jwksCache = { at: 0, keys: null, team: '' };

export async function verifyAccess(request, env) {
  const team = (env.ACCESS_TEAM_DOMAIN || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const aud = env.ACCESS_AUD || '';
  if (!team || !aud) return { ok: false, status: 503, message: 'ยังไม่ได้ตั้ง Cloudflare Access (ACCESS_TEAM_DOMAIN / ACCESS_AUD)' };

  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return { ok: false, status: 403, message: 'Forbidden' };

  try {
    const [h64, p64, s64] = token.split('.');
    const header = JSON.parse(b64urlText(h64));
    const payload = JSON.parse(b64urlText(p64));
    if (header.alg !== 'RS256') throw new Error('alg');

    const keys = await getJwks(team);
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) throw new Error('kid');
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(s64),
      new TextEncoder().encode(`${h64}.${p64}`));
    if (!valid) throw new Error('sig');

    const now = Math.floor(Date.now() / 1000);
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(aud)) throw new Error('aud');
    if (payload.iss !== `https://${team}`) throw new Error('iss');
    if (typeof payload.exp !== 'number' || payload.exp < now) throw new Error('exp');
    if (typeof payload.nbf === 'number' && payload.nbf > now + 60) throw new Error('nbf');

    // Optional second check on top of the Access policy.
    const allowed = (env.ALLOWED_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const email = (payload.email || '').toLowerCase();
    if (allowed.length && !allowed.includes(email)) throw new Error('email');

    return { ok: true, email };
  } catch {
    return { ok: false, status: 403, message: 'Forbidden' };
  }
}

async function getJwks(team) {
  if (jwksCache.keys && jwksCache.team === team && Date.now() - jwksCache.at < 3600_000) return jwksCache.keys;
  const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error('certs');
  const { keys } = await r.json();
  jwksCache = { at: Date.now(), keys, team };
  return keys;
}

function b64urlBytes(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const b64urlText = (s) => new TextDecoder().decode(b64urlBytes(s));

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
const text = (status, body) => new Response(body, {
  status,
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
});
