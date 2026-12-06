// your12nerves book uploader: lets the GitHub job in samolae/your12nerves-covers write books into the R2 bucket.
// No stored keys: every request carries a short-lived GitHub Actions identity token, checked here.
const REPO = 'samolae/your12nerves-covers';
const AUD = 'your12nerves-books';
const ISS = 'https://token.actions.githubusercontent.com';
let jwksCache = null, jwksAt = 0;

function b64u(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }
const txt = b => new TextDecoder().decode(b);

async function jwks() {
  if (!jwksCache || Date.now() - jwksAt > 3600e3) { jwksCache = (await (await fetch(ISS + '/.well-known/jwks')).json()).keys; jwksAt = Date.now(); }
  return jwksCache;
}

async function verify(token, keys) {
  const [h, p, s] = (token || '').split('.');
  if (!s) throw new Error('no token');
  const head = JSON.parse(txt(b64u(h))), claims = JSON.parse(txt(b64u(p)));
  if (head.alg !== 'RS256') throw new Error('alg');
  let jwk = keys.find(k => k.kid === head.kid);
  if (!jwk) throw new Error('kid');
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(s), new TextEncoder().encode(h + '.' + p));
  if (!ok) throw new Error('signature');
  const now = Date.now() / 1000;
  if (claims.iss !== ISS || claims.aud !== AUD || claims.repository !== REPO || !(claims.exp > now) || (claims.nbf && claims.nbf > now + 60)) throw new Error('claims');
  return claims;
}

const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'content-type': 'application/json' } });

export default {
  async fetch(req, env) {
    const u = new URL(req.url), q = u.searchParams, key = q.get('key') || '';
    try { await verify((req.headers.get('authorization') || '').replace(/^Bearer /, ''), await jwks()); }
    catch (e) { return json({ error: 'unauthorized', why: e.message }, 401); }
    if (key && !/^[\w-]{10,80}\.pdf$/.test(key)) return json({ error: 'bad key' }, 400);
    const opts = { httpMetadata: { contentType: 'application/pdf', cacheControl: 'public, max-age=31536000, immutable' } };
    switch (u.pathname) {
      case '/list': {
        const out = []; let cursor;
        do { const r = await env.BOOKS.list({ cursor, limit: 1000 }); r.objects.forEach(o => out.push(o.key)); cursor = r.truncated ? r.cursor : null; } while (cursor);
        return json(out);
      }
      case '/create': { const m = await env.BOOKS.createMultipartUpload(key, opts); return json({ uploadId: m.uploadId }); }
      case '/part': {
        const m = env.BOOKS.resumeMultipartUpload(key, q.get('uploadId'));
        const p = await m.uploadPart(+q.get('n'), req.body);
        return json({ partNumber: p.partNumber, etag: p.etag });
      }
      case '/complete': {
        const m = env.BOOKS.resumeMultipartUpload(key, q.get('uploadId'));
        const o = await m.complete(await req.json());
        return json({ key: o.key, size: o.size });
      }
      case '/abort': { await env.BOOKS.resumeMultipartUpload(key, q.get('uploadId')).abort(); return json({ ok: true }); }
    }
    return json({ error: 'not found' }, 404);
  }
};
