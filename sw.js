// Pedido Fácil — service worker do cardápio (permite instalar o app e mostra um aviso quando estiver sem internet)
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;   // só as páginas; o resto vai direto para a internet
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sem internet</title>' +
    '<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;text-align:center;padding:24px">' +
    '<div><h1 style="font-size:22px">Sem internet</h1><p>Confira a conexão do celular e tente de novo.</p>' +
    '<button onclick="location.reload()" style="font:inherit;font-weight:700;padding:12px 22px;border-radius:12px;border:0;background:#1D4ED8;color:#fff">Tentar de novo</button></div>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
