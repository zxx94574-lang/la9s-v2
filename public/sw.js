// 手机推送（0163）+ 12-22 起：把程序文件存在本机 —— 第二次打开不用再下载，换版本只下载变了的那几个。
// 存什么：/assets/ 下带指纹的文件（内容变了名字就变，存着不会旧）、图标、首页外壳。绝不存任何业务数据 / 接口回复。
// 首页外壳：先问服务器（保证改版后第一时间是新的），1.5 秒没回应才用本机那份 —— 网络差也打得开。
const C = 'la9s-app-v1';
const okAsset = (r) => r && r.ok && !/text\/html/i.test(r.headers.get('content-type') || '');   // 文件没了时网站会回首页的 HTML，那种不能存
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('la9s-app-') && k !== C) await caches.delete(k);
  await self.clients.claim();
})()));
const trim = async (c) => { const ks = (await c.keys()).filter((r) => new URL(r.url).pathname.startsWith('/assets/')); if (ks.length > 80) await Promise.all(ks.slice(0, ks.length - 60).map((k) => c.delete(k))); };
self.addEventListener('fetch', (e) => {
  const r = e.request; if (r.method !== 'GET') return;
  const u = new URL(r.url); if (u.origin !== self.location.origin) return;
  if (r.mode === 'navigate') {
    e.respondWith((async () => {
      const c = await caches.open(C);
      const net = fetch(r).then((x) => { if (x.ok && /text\/html/i.test(x.headers.get('content-type') || '')) c.put('/', x.clone()).catch(() => {}); return x; });
      const old = await c.match('/');
      if (!old) return net;
      return Promise.race([net.catch(() => old), new Promise((res) => setTimeout(() => res(old), 1500))]);
    })());
    return;
  }
  if (u.pathname.startsWith('/assets/')) {
    e.respondWith((async () => {
      const c = await caches.open(C); const hit = await c.match(r, { ignoreVary: true }); if (hit) return hit;
      const x = await fetch(r); if (okAsset(x)) e.waitUntil(c.put(r, x.clone()).then(() => trim(c)).catch(() => {}));
      return x;
    })());
    return;
  }
  if (/^\/(la9s-logo|icon-\d+)\.png$/.test(u.pathname)) {   // 图标：先用本机的，后台换新
    e.respondWith((async () => { const c = await caches.open(C); const hit = await c.match(r); const net = fetch(r).then((x) => { if (okAsset(x)) c.put(r, x.clone()).catch(() => {}); return x; }); if (hit) { e.waitUntil(net.catch(() => {})); return hit; } return net; })());
  }
});
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'LA&9S', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'LA&9S', { body: d.body || '', icon: '/icon-192.png', badge: '/icon-192.png', tag: d.tag, data: { url: d.url || '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if (new URL(c.url).origin === self.location.origin) { await c.focus(); try { await c.navigate(url); } catch { c.postMessage({ la9sGo: url }); } return; } }
    await self.clients.openWindow(url);
  })());
});
