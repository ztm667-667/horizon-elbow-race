/*
 * 识别引擎缓存：/ocr/ 下的文件一律 cache-first。
 * 首次识别时边下载边写入缓存，之后（包括超过 HTTP 的 10 分钟缓存期）直接命中本地缓存。
 * 只要 ocr/ 下的文件有变化，就必须同时把 CACHE_VERSION 加一，否则用户会一直用旧引擎。
 */
const CACHE_VERSION = 'v2';
const CACHE_NAME = `horizon-ocr-${CACHE_VERSION}`;
// 页面可能部署在域名的子路径下（GitHub Pages 是 /horizon-elbow-race/），
// 所以前缀要从 sw.js 自己的地址推出来，不能写死成 /ocr/。
const OCR_PREFIX = new URL('./ocr/', self.location.href).pathname;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter(name => name.startsWith('horizon-ocr-') && name !== CACHE_NAME)
        .map(name => caches.delete(name)),
    );
    await self.clients.claim();
  })());
});

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.status === 200) {
    // 不等待写缓存：大文件（wasm 14.8 MB）写入较慢，等它会拖住响应；
    // 写失败（配额、流被取消）也不能影响这次请求本身。
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(OCR_PREFIX)) return;
  event.respondWith(cacheFirst(request));
});
