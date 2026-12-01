import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';
import worker from '../src/worker.js';

const TEAM = 'blacktest.cloudflareaccess.com';
const AUD = 'aud-123';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(payload, kid = 'k1') {
  const head = b64({ alg: 'RS256', kid });
  const body = b64(payload);
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}
const now = () => Math.floor(Date.now() / 1000);
const goodToken = () => jwt({ aud: [AUD], iss: `https://${TEAM}`, exp: now() + 600, email: 'Owner@Example.com' });

const env = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD: AUD,
  ALLOWED_EMAILS: 'owner@example.com',
  CAM_ORIGIN: 'https://cam-home.example.com',
  CAM_ACCESS_CLIENT_ID: 'cid',
  CAM_ACCESS_CLIENT_SECRET: 'csecret',
  PTZ_TOKEN: 'ptz-token',
  ASSETS: { fetch: async () => new Response('asset') },
  DB: {
    prepare: () => ({
      all: async () => ({ results: [{ id: 'c301-1', name: 'C301', brand: 'xiaomi', stream_name: 'c301', has_ptz: 1, has_talk: 0 }] }),
    }),
  },
};

let upstream;
beforeEach(() => {
  upstream = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url === `https://${TEAM}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
    upstream.push({ url, init });
    return new Response('upstream');
  };
});

const req = (path, { token = goodToken(), ...init } = {}) => {
  const headers = new Headers(init.headers);
  if (token) headers.set('Cf-Access-Jwt-Assertion', token);
  return new Request('https://blackcam.example.com' + path, { ...init, headers });
};

test('fails closed when Access is not configured', async () => {
  const r = await worker.fetch(req('/'), { ...env, ACCESS_AUD: '' });
  assert.equal(r.status, 503);
});

test('rejects missing, forged, expired, wrong-aud and wrong-email tokens', async () => {
  const bad = [
    null,
    goodToken().slice(0, -4) + 'AAAA',
    jwt({ aud: [AUD], iss: `https://${TEAM}`, exp: now() - 10, email: 'owner@example.com' }),
    jwt({ aud: ['other'], iss: `https://${TEAM}`, exp: now() + 600, email: 'owner@example.com' }),
    jwt({ aud: [AUD], iss: `https://${TEAM}`, exp: now() + 600, email: 'stranger@example.com' }),
    jwt({ aud: [AUD], iss: 'https://evil.cloudflareaccess.com', exp: now() + 600, email: 'owner@example.com' }),
  ];
  for (const token of bad) {
    const r = await worker.fetch(req('/', { token }), env);
    assert.equal(r.status, 403);
  }
  assert.equal(upstream.length, 0);
});

test('serves assets and camera list to the owner', async () => {
  assert.equal(await (await worker.fetch(req('/'), env)).text(), 'asset');
  const cams = await (await worker.fetch(req('/api/cameras'), env)).json();
  assert.deepEqual(cams[0], { id: 'c301-1', name: 'C301', brand: 'xiaomi', stream_name: 'c301', has_ptz: true, has_talk: false });
});

test('proxies only go2rtc viewing paths, with the service token and no Origin', async () => {
  const r = await worker.fetch(req('/cam/api/ws?src=c301', {
    headers: { Upgrade: 'websocket', Origin: 'https://blackcam.example.com', Cookie: 'CF_Authorization=x' },
  }), env);
  assert.equal(await r.text(), 'upstream');
  const { url, init } = upstream[0];
  assert.equal(url, 'https://cam-home.example.com/api/ws?src=c301');
  assert.equal(init.headers.get('CF-Access-Client-Id'), 'cid');
  assert.equal(init.headers.get('CF-Access-Client-Secret'), 'csecret');
  assert.equal(init.headers.get('Upgrade'), 'websocket');
  assert.equal(init.headers.get('Origin'), null);
  assert.equal(init.headers.get('Cookie'), null);

  for (const path of ['/cam/api/config', '/cam/api/streams?src=x&dst=exec:calc', '/cam/', '/cam/../api/config']) {
    const res = await worker.fetch(req(path), env);
    assert.notEqual(await res.text(), 'upstream', path);
  }
  const put = await worker.fetch(req('/cam/stream.html', { method: 'PUT' }), env);
  assert.equal(put.status, 404);
  assert.equal(upstream.length, 1);
});

test('PTZ move: same-origin JSON with a known direction only', async () => {
  const ok = await worker.fetch(req('/api/ptz/move', {
    method: 'POST', body: '{"direction":"left"}',
    headers: { Origin: 'https://blackcam.example.com', 'Content-Type': 'application/json' },
  }), env);
  assert.equal(await ok.text(), 'upstream');
  assert.equal(upstream[0].url, 'https://cam-home.example.com/ptz/move');
  assert.equal(upstream[0].init.headers.get('X-BlackCam-Token'), 'ptz-token');
  assert.equal(upstream[0].init.body, '{"direction":"left"}');

  const csrf = await worker.fetch(req('/api/ptz/move', {
    method: 'POST', body: '{"direction":"left"}',
    headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
  }), env);
  assert.equal(csrf.status, 403);
  const badDir = await worker.fetch(req('/api/ptz/move', {
    method: 'POST', body: '{"direction":"spin"}',
    headers: { Origin: 'https://blackcam.example.com', 'Content-Type': 'application/json' },
  }), env);
  assert.equal(badDir.status, 400);
  assert.equal(upstream.length, 1);
});
