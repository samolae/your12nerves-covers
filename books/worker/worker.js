// your12nerves book uploader. Writes books into the R2 bucket for two callers:
// the GitHub job in samolae/your12nerves-covers (checked by its short-lived identity token), and
// the browser page at /tool, which is accepted only until OPEN_UNTIL and only for books linked from the blog.
const REPO = 'samolae/your12nerves-covers';
const AUD = 'your12nerves-books';
const ISS = 'https://token.actions.githubusercontent.com';
const OPEN_UNTIL = Date.UTC(2026, 11, 8, 0, 0);
const BLOG = 'https://your12nerves.blogspot.com';
const DRIVE_RE = /drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:.*&)?id=)([\w-]{20,})/;
const TOOL = "<!doctype html><html lang=\"ka\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>your12nerves - წიგნების გადატანა</title>\n<style>body{margin:0;background:#0b0b0b;color:#eee;font:15px/1.5 system-ui,sans-serif}main{max-width:820px;margin:0 auto;padding:28px 18px}h1{font-size:22px;margin:0 0 4px}p{color:#9a9a9a;margin:0 0 18px}\n#go{background:#fff;color:#000;border:0;border-radius:12px;padding:12px 20px;font:600 15px system-ui;cursor:pointer}#go:disabled{opacity:.4}\n#sum{margin:16px 0;color:#ccc}ol{padding:0;list-style:none;margin:0}li{display:grid;grid-template-columns:1fr auto;gap:12px;padding:9px 0;border-bottom:1px solid #222}li b{font-weight:400}li span{color:#888;font-size:13px;white-space:nowrap}\nli.ok span{color:#5bd38a}li.err span{color:#ff7a6e}li.run span{color:#ffd166}</style></head><body><main>\n<h1>წიგნების გადატანა R2-ზე</h1><p>გვერდი წიგნს Drive-იდან იღებს, სწრაფი კითხვისთვის ამზადებს და R2-ზე ტვირთავს. სანამ მუშაობს, ჩანართი ღია დატოვე.</p>\n<button id=\"go\" disabled>იტვირთება...</button><div id=\"sum\"></div><ol id=\"list\"></ol></main>\n<script src=\"https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js\"></script>\n<script>\nconst $ = s => document.querySelector(s), PART = 48 * 1024 * 1024;\nlet books = [];\nconst j = async (u, o) => { const r = await fetch(u, o); const t = await r.text(); let d; try { d = JSON.parse(t); } catch (e) { d = { error: t.slice(0, 120) }; } if (!r.ok) throw new Error(d.error || r.status); return d; };\nfunction row(b) { const li = document.createElement('li'); li.innerHTML = '<b></b><span></span>'; li.firstChild.textContent = b.title; b.li = li; set(b, b.have ? 'ok' : '', b.have ? 'უკვე R2-ზეა' : 'რიგში'); $('#list').appendChild(li); }\nfunction set(b, cls, msg) { b.li.className = cls; b.li.lastChild.textContent = msg; }\nasync function optimize(bytes) {\n  const { PDFDocument, PDFName, PDFNumber } = PDFLib;\n  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });\n  const ctx = doc.context, root = doc.catalog.lookup(PDFName.of('Pages')), rootRef = doc.catalog.get(PDFName.of('Pages'));\n  let level = doc.getPages().map(p => p.ref); const total = level.length;\n  while (level.length > 16) { const nxt = []; for (let i = 0; i < level.length; i += 16) { const g = level.slice(i, i + 16); const c = g.reduce((s, r) => { const n = ctx.lookup(r).get(PDFName.of('Count')); return s + (n ? n.asNumber() : 1); }, 0); const ref = ctx.register(ctx.obj({ Type: 'Pages', Kids: g, Count: c })); g.forEach(r => ctx.lookup(r).set(PDFName.of('Parent'), ref)); nxt.push(ref); } level = nxt; }\n  root.set(PDFName.of('Kids'), ctx.obj(level)); root.set(PDFName.of('Count'), PDFNumber.of(total)); level.forEach(r => ctx.lookup(r).set(PDFName.of('Parent'), rootRef));\n  return { bytes: await doc.save({ useObjectStreams: true, addDefaultPage: false, objectsPerTick: 400 }), pages: total };\n}\nasync function one(b) {\n  set(b, 'run', 'Drive-იდან მოაქვს...');\n  const r = await fetch('/src?id=' + encodeURIComponent(b.id));\n  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || ('Drive ' + r.status));\n  const total = +r.headers.get('content-length') || 0, rd = r.body.getReader(), chunks = []; let got = 0;\n  for (;;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); got += value.length; set(b, 'run', 'Drive-იდან მოაქვს... ' + Math.round(got / 1e6) + (total ? ' / ' + Math.round(total / 1e6) : '') + ' MB'); }\n  const raw = new Uint8Array(got); let o = 0; for (const c of chunks) { raw.set(c, o); o += c.length; } chunks.length = 0;\n  if (String.fromCharCode(...raw.subarray(0, 5)) !== '%PDF-') throw new Error('Drive-მა PDF არ მისცა (ჩამოტვირთვა ჩაკეტილია?)');\n  set(b, 'run', 'ამზადებს...');\n  let out, pages = '?';\n  try { const x = await optimize(raw); out = x.bytes; pages = x.pages; } catch (e) { console.warn(b.title, e); out = raw; pages = 'მოუმზადებელი'; }\n  const key = b.id + '.pdf', up = (await j('/create?key=' + key, { method: 'POST' })).uploadId, parts = [];\n  try {\n    for (let i = 0, n = 1; i < out.length; i += PART, n++) {\n      set(b, 'run', 'ტვირთავს R2-ზე... ' + Math.round(i / out.length * 100) + '%');\n      parts.push(await j('/part?key=' + key + '&uploadId=' + encodeURIComponent(up) + '&n=' + n, { method: 'PUT', body: out.subarray(i, i + PART) }));\n    }\n    await j('/complete?key=' + key + '&uploadId=' + encodeURIComponent(up), { method: 'POST', body: JSON.stringify(parts) });\n  } catch (e) { fetch('/abort?key=' + key + '&uploadId=' + encodeURIComponent(up), { method: 'POST' }); throw e; }\n  set(b, 'ok', 'მზადაა · ' + pages + ' გვ. · ' + Math.round(out.length / 1e6) + ' MB');\n}\nasync function run() {\n  $('#go').disabled = true; let ok = 0, bad = 0;\n  for (const b of books.filter(b => !b.have)) {\n    try { await one(b); b.have = true; ok++; } catch (e) { bad++; set(b, 'err', e.message); }\n    $('#sum').textContent = 'გადავიდა ' + ok + ', ვერ გადავიდა ' + bad;\n  }\n  $('#sum').textContent = 'დასრულდა: გადავიდა ' + ok + ', ვერ გადავიდა ' + bad + ' (R2-ზე სულ ' + books.filter(b => b.have).length + ' / ' + books.length + ')';\n  $('#go').textContent = 'კიდევ სცადე'; $('#go').disabled = false;\n}\n(async () => {\n  try { books = await j('/books'); } catch (e) { $('#sum').textContent = 'შეცდომა: ' + e.message; return; }\n  books.forEach(row);\n  const left = books.filter(b => !b.have).length;\n  $('#sum').textContent = books.length + ' წიგნი ბლოგზე, R2-ზე უკვე ' + (books.length - left);\n  $('#go').textContent = left ? 'დაიწყე (' + left + ')' : 'ყველა უკვე გადავიდა'; $('#go').disabled = !left;\n  $('#go').onclick = run;\n  if (/[?&]auto=1/.test(location.search) && left) run();\n})();\n</script></body></html>\n";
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
