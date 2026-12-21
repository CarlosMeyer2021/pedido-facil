// Pedido Fácil — ícone da aba e do celular com o logo da loja (cardápio, cozinha e atendimento).
// O portal gera, ao salvar o logo, um quadrado PNG ao lado dele: <logo>-icone-192.png e -512.png.
(function () {
  let feito = '';
  function troca(rel, href) {
    let l = document.querySelector('link[rel="' + rel + '"]');
    if (!l) { l = document.createElement('link'); l.rel = rel; document.head.appendChild(l); }
    l.href = href;
  }
  window.PFIcone = function (logo) {
    if (!logo || feito === logo) return;
    feito = logo;
    const base = String(logo).split('?')[0].replace(/\.[a-z0-9]+$/i, '');
    troca('icon', logo);                       // a aba usa o logo como ele é, com o fundo dele
    const t = new Image();                      // o ícone quadrado só entra se existir
    t.onload = () => {   // iPhone: prefere a versão cheia (o logo ocupa o ícone todo)
      const c = new Image();
      c.onload = () => troca('apple-touch-icon', base + '-icone-cheio-512.png');
      c.onerror = () => troca('apple-touch-icon', base + '-icone-512.png');
      c.src = base + '-icone-cheio-192.png';
    };   // a aba fica com o logo original (sem o fundo branco do ícone do app)
    t.src = base + '-icone-192.png';
  };
})();
