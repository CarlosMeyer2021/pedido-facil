// Pedido Fácil — manifesto do app (PWA) de cada loja, para o cliente instalar o delivery no celular.
// Endereço: /api/manifest?loja=<link-da-loja>. Usa só a chave pública do Supabase (a mesma do config.js).
const SUPA = 'https://qzqdwuqneakpmwmycqxr.supabase.co';
const KEY = 'sb_publishable_OXYlfW7pBrrQ5cHL47eguQ_1MIspway';

module.exports = async (req, res) => {
  const slug = String((req.query && req.query.loja) || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 60);
  let nome = 'Cardápio';
  if (slug) {
    try {
      const r = await fetch(SUPA + '/rest/v1/rpc/cardapio_publico', {
        method: 'POST',
        headers: { apikey: KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_slug: slug, p_canal: 'delivery' })
      });
      if (r.ok) { const j = await r.json(); if (j && j.loja && j.loja.nome) nome = j.loja.nome; }
    } catch (e) { /* sem o nome, usa "Cardápio" */ }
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
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
    ]
  }));
};
