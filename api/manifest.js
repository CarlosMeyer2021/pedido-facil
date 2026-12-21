// Pedido Fácil — manifesto do app (PWA) de cada loja, para o cliente instalar o delivery no celular.
// Endereço: /api/manifest?loja=<link-da-loja>. Usa só a chave pública do Supabase (a mesma do config.js).
const SUPA = 'https://qzqdwuqneakpmwmycqxr.supabase.co';
const KEY = 'sb_publishable_OXYlfW7pBrrQ5cHL47eguQ_1MIspway';

module.exports = async (req, res) => {
  const slug = String((req.query && req.query.loja) || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 60);
  let nome = 'Cardápio', logo = '';
  if (slug) {
    try {
      const r = await fetch(SUPA + '/rest/v1/rpc/cardapio_publico', {
        method: 'POST',
        headers: { apikey: KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_slug: slug, p_canal: 'delivery' })
      });
      if (r.ok) { const j = await r.json(); if (j && j.loja) { if (j.loja.nome) nome = j.loja.nome; logo = j.loja.logo_url || ''; } }
    } catch (e) { /* sem o nome, usa "Cardápio" */ }
  }
  // ícone com o logo da loja (gerado pelo portal ao salvar o logo); sem ele, o do Pedido Fácil
  let icons = [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
  ];
  if (logo) {
    const b = String(logo).split('?')[0].replace(/\.[a-z0-9]+$/i, '');
    try {
      const h = await fetch(b + '-icone-512.png', { method: 'HEAD' });
      if (h.ok) icons = [192, 512].map((px) => ({ src: b + '-icone-' + px + '.png', sizes: px + 'x' + px, type: 'image/png', purpose: 'any' }));
      // versão cheia: o celular (Android) usa no ícone redondo, com o logo ocupando tudo
      const hc = await fetch(b + '-icone-cheio-512.png', { method: 'HEAD' });
      if (h.ok && hc.ok) icons = icons.concat([192, 512].map((px) => ({ src: b + '-icone-cheio-' + px + '.png', sizes: px + 'x' + px, type: 'image/png', purpose: 'maskable' })));
    } catch (e) { /* fica o ícone padrão */ }
  }
  const base = '/c/' + slug;
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  // a Vercel guarda a resposta por 1 dia: o Supabase é consultado no máximo uma vez por dia por loja
  res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800');
  res.end(JSON.stringify({
    id: base,
    name: nome,
    short_name: nome.length > 14 ? nome.slice(0, 14).trim() : nome,
    description: 'Peça delivery de ' + nome,
    start_url: base + '?canal=delivery',
    scope: base,
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#1D4ED8',
    lang: 'pt-BR',
    icons
  }));
};
