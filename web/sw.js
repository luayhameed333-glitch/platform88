/* منصة الأستاذ الرقمية — عامل الخدمة (Service Worker)
 * يخزّن ملفات المنصة على الجهاز حتى تفتح بدون إنترنت، ويجيب التحديثات من GitHub
 * بالاعتماد على version.json (بصمة كل ملف)، فينزّل الملفات المتغيرة فقط ويتأكد من سلامتها.
 */
'use strict';
const META = 'p88-meta';
const BASE = self.registration.scope; // ينتهي بـ /
let CUR = null; // {id, v}
let busy = null;

async function readMeta() {
  if (CUR) return CUR;
  try { const c = await caches.open(META); const r = await c.match('meta'); CUR = r ? await r.json() : null; } catch (e) { CUR = null; }
  return CUR;
}
async function writeMeta(m) {
  const c = await caches.open(META);
  await c.put('meta', new Response(JSON.stringify(m), { headers: { 'Content-Type': 'application/json' } }));
  CUR = m;
}
async function fetchVersion() {
  const r = await fetch(BASE + 'version.json?t=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error('version ' + r.status);
  const v = await r.json();
  if (!v || !v.id || !v.files) throw new Error('version bad');
  return v;
}
async function sha256(buf) {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function getFile(path, hash) {
  const url = new URL(path, BASE).href;
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url + '?v=' + hash.slice(0, 12) + (i ? '-' + Date.now() : ''), { cache: 'no-store' });
    if (!r.ok) throw new Error(path + ' ' + r.status);
    const buf = await r.arrayBuffer();
    if (await sha256(buf) === hash) {
      return new Response(buf, { headers: { 'Content-Type': r.headers.get('Content-Type') || 'application/octet-stream' } });
    }
    await new Promise(ok => setTimeout(ok, 1500 * (i + 1)));
  }
  throw new Error('hash ' + path);
}
async function installVersion(v, old) {
  const name = 'p88-' + v.id;
  const c = await caches.open(name);
  const oc = old && old.v && (await caches.has('p88-' + old.id)) ? await caches.open('p88-' + old.id) : null;
  const paths = Object.keys(v.files).filter(p => p !== 'version.json');
  let i = 0;
  const next = async () => {
    while (i < paths.length) {
      const p = paths[i++], url = new URL(p, BASE).href, h = v.files[p];
      if (await c.match(url)) continue;
      if (oc && old.v.files[p] === h) { const r = await oc.match(url); if (r) { await c.put(url, r); continue; } }
      await c.put(url, await getFile(p, h));
    }
  };
  await Promise.all([next(), next(), next()]);
  return name;
}
async function cleanup(keep) {
  for (const k of await caches.keys()) if (k.startsWith('p88-') && k !== META && k !== keep) await caches.delete(k);
}
async function update() {
  if (busy) return busy;
  busy = (async () => {
    const v = await fetchVersion();
    const m = await readMeta();
    if (m && m.id === v.id && (await caches.has('p88-' + v.id))) return false;
    await installVersion(v, m);
    await writeMeta({ id: v.id, v, t: Date.now() });
    await cleanup('p88-' + v.id);
    return !!m; // أول تثبيت مو "تحديث"
  })().finally(() => { busy = null; });
  return busy;
}

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(update().catch(() => {}));
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => { await self.clients.claim(); const m = await readMeta(); if (m) await cleanup('p88-' + m.id); })());
});
self.addEventListener('message', e => {
  const d = e.data;
  if (d === 'skipWaiting' || (d && d.type === 'SKIP_WAITING')) { self.skipWaiting(); return; }
  if (d && d.t === 'p88-check') {
    e.waitUntil(update().then(async changed => {
      const m = await readMeta();
      const all = await self.clients.matchAll({ includeUncontrolled: true });
      all.forEach(c => c.postMessage({ t: changed ? 'p88-updated' : 'p88-current', id: m && m.id }));
    }).catch(() => {}));
  }
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(BASE)) return;
  const rel = url.pathname.slice(new URL(BASE).pathname.length);
  if (rel === 'version.json') return;
  e.respondWith((async () => {
    const m = await readMeta();
    if (m) {
      const c = await caches.open('p88-' + m.id);
      const key = (req.mode === 'navigate' || rel === '' || rel === 'index.html') ? BASE + 'index.html' : BASE + rel;
      const hit = await c.match(key);
      if (hit) return hit;
    }
    try { return await fetch(req); }
    catch (err) {
      if (req.mode === 'navigate' && m) { const c = await caches.open('p88-' + m.id); const r = await c.match(BASE + 'index.html'); if (r) return r; }
      throw err;
    }
  })());
});
