// your12nerves book uploader. Writes books into the R2 bucket for two callers:
// the GitHub job in samolae/your12nerves-covers (checked by its short-lived identity token), and
// the browser page at /tool, which is accepted only until OPEN_UNTIL and only for books linked from the blog.
const REPO = 'samolae/your12nerves-covers';
const AUD = 'your12nerves-books';
const ISS = 'https://token.actions.githubusercontent.com';
const OPEN_UNTIL = Date.UTC(2026, 11, 8, 0, 0);
const BLOG = 'https://your12nerves.blogspot.com';
const DRIVE_RE = /drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:.*&)?id=)([\w-]{20,})/;
const TOOL = __TOOL__;
let jwksCache = null, jwksAt = 0, feedCache = null, feedAt = 0;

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
  const jwk = keys.find(k => k.kid === head.kid);
  if (!jwk) throw new Error('kid');
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(s), new TextEncoder().encode(h + '.' + p))) throw new Error('signature');
  const now = Date.now() / 1000;
  if (claims.iss !== ISS || claims.aud !== AUD || claims.repository !== REPO || !(claims.exp > now) || (claims.nbf && claims.nbf > now + 60)) throw new Error('claims');
  return claims;
}
async function feed() {
  if (feedCache && Date.now() - feedAt < 600e3) return feedCache;
  const out = []; let start = 1;
  for (;;) {
    const d = await (await fetch(BLOG + '/feeds/posts/default?alt=json&max-results=150&start-index=' + start, { headers: { 'user-agent': 'Mozilla/5.0' } })).json();
    const es = d.feed.entry || [];
    for (const e of es) { const m = DRIVE_RE.exec((e.content || {}).$t || ''); if (m && !out.some(b => b.id === m[1])) out.push({ id: m[1], title: e.title.$t }); }
    if (es.length < 150) break; start += 150;
  }
  feedCache = out; feedAt = Date.now(); return out;
}
async function keys(env) { const out = []; let cursor; do { const r = await env.BOOKS.list({ cursor, limit: 1000 }); r.objects.forEach(o => out.push(o.key)); cursor = r.truncated ? r.cursor : null; } while (cursor); return out; }
const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'content-type': 'application/json' } });

export default {
  async fetch(req, env) {
    const u = new URL(req.url), q = u.searchParams, key = q.get('key') || '', path = u.pathname;
    if (path === '/tool') return new Response(TOOL, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    if (path === '/books') { const have = new Set(await keys(env)); return json((await feed()).map(b => ({ ...b, have: have.has(b.id + '.pdf') }))); }
    if (path === '/src') {
      const id = q.get('id') || '';
      if (!(await feed()).some(b => b.id === id)) return json({ error: 'ეს წიგნი ბლოგზე არ არის' }, 404);
      const r = await fetch('https://drive.usercontent.google.com/download?id=' + id + '&export=download&confirm=t', { headers: { 'user-agent': 'Mozilla/5.0' } });
      if (!r.ok || /text\/html/.test(r.headers.get('content-type') || '')) return json({ error: 'Drive-მა ფაილი არ მისცა (ჩამოტვირთვა ჩაკეტილია?)' }, 403);
      return new Response(r.body, { headers: { 'content-type': 'application/pdf', 'content-length': r.headers.get('content-length') || '' } });
    }
    const auth = req.headers.get('authorization');
    if (auth) { try { await verify(auth.replace(/^Bearer /, ''), await jwks()); } catch (e) { return json({ error: 'unauthorized', why: e.message }, 401); } }
    else {
      if (Date.now() > OPEN_UNTIL) return json({ error: 'გადატანის ფანჯარა დაიხურა' }, 401);
      if (path === '/list') return json(await keys(env));
      const id = key.replace(/\.pdf$/, '');
      if (!(await feed()).some(b => b.id === id)) return json({ error: 'ეს წიგნი ბლოგზე არ არის' }, 403);
      if (path === '/create' && await env.BOOKS.head(key)) return json({ error: 'უკვე R2-ზეა' }, 409);
    }
    if (key && !/^[\w-]{10,80}\.pdf$/.test(key)) return json({ error: 'bad key' }, 400);
    const opts = { httpMetadata: { contentType: 'application/pdf', cacheControl: 'public, max-age=31536000, immutable' } };
    switch (path) {
      case '/list': return json(await keys(env));
      case '/create': { const m = await env.BOOKS.createMultipartUpload(key, opts); return json({ uploadId: m.uploadId }); }
      case '/part': { const p = await env.BOOKS.resumeMultipartUpload(key, q.get('uploadId')).uploadPart(+q.get('n'), req.body); return json({ partNumber: p.partNumber, etag: p.etag }); }
      case '/complete': { const o = await env.BOOKS.resumeMultipartUpload(key, q.get('uploadId')).complete(await req.json()); return json({ key: o.key, size: o.size }); }
      case '/abort': { await env.BOOKS.resumeMultipartUpload(key, q.get('uploadId')).abort(); return json({ ok: true }); }
    }
    return json({ error: 'not found' }, 404);
  }
};
