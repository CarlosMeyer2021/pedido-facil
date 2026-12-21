// Pedido Fácil — cardápio do cliente (PWA). Endereço: /c/<link-da-loja>?canal=delivery | loja
// Lê o cardápio pela função cardapio_publico e grava o pedido por criar_pedido (o banco confere e calcula os preços).
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (v) => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const digits = (v) => String(v || '').replace(/\D/g, '');
  const num = (v) => parseFloat(String(v || '').replace(/\./g, '').replace(',', '.')) || 0;
  // nome do produto vem em maiúsculas; o cliente vê só a primeira letra maiúscula
  const nice = (s) => { const t = String(s || '').toLocaleLowerCase('pt-BR'); return t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1); };
  function maskPrice(v) {
    const d = digits(v).replace(/^0+/, '').slice(0, 9);
    return d ? (parseInt(d, 10) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
  }
  function maskPhone(v) {
    const d = digits(v).slice(0, 11);
    if (d.length <= 2) return d.length ? '(' + d : '';
    if (d.length <= 6) return '(' + d.slice(0, 2) + ') ' + d.slice(2);
    if (d.length <= 10) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 6) + '-' + d.slice(6);
    return '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7);
  }
  let toastT = null;
  function toast(m) { const t = $('cToast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2500); }
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* sem storage */ } }
  };

  // ---------- endereço ----------
  const partes = location.pathname.split('/').filter(Boolean);
  const qs = new URLSearchParams(location.search);
  const slug = (partes[0] === 'c' && partes[1]) ? decodeURIComponent(partes[1]) : (qs.get('loja') || '');
  // canal=viagem: pedido para viagem no balcão (usa o cardápio e o preço da loja, sem mesa)
  const canalUrl = qs.get('canal');
  const canal = canalUrl === 'loja' || canalUrl === 'viagem' ? 'loja' : 'delivery';
  // balcao=<chave do Painel de atendimento>: o caixa ou o garçom lança o pedido pelo painel (016)
  const balcaoK = qs.get('balcao') || '';
  const balcao = !!balcaoK && canal === 'loja';
  const modoK = (canalUrl === 'viagem' ? 'viagem' : canal) + (balcao ? '.balcao' : '');
  const CART_KEY = 'pf.carrinho.' + slug + '.' + modoK;
  const ME_KEY = balcao ? 'pf.balcao.cliente' : 'pf.cliente';   // no balcão não aparecem os dados de outro cliente
  const DRAFT_KEY = 'pf.rascunho.' + slug + '.' + modoK;
  const ATIVO_KEY = 'pf.ativo.' + slug + '.' + modoK;     // última vez que o cliente mexeu no pedido
  const PARADO_MS = 2 * 60 * 60 * 1000;                     // depois disso, pergunta se continua
  const TEL_MS = 10 * 60 * 1000;                            // depois disso, esconde o fim do WhatsApp
  const ultimoUso = store.get(ATIVO_KEY) || 0;
  let conferirMesa = false;
  let telReal = '';                                         // número completo quando o campo mostra ****
  const marcaAtividade = () => store.set(ATIVO_KEY, Date.now());
  const CAMPOS = ['kNome', 'kMesa', 'kTel', 'kCep', 'kRua', 'kNum', 'kComp', 'kBairroTxt', 'kRef', 'kTroco', 'kObs'];

  let C = null;              // cardápio
  let P = {};                // produtos por id
  let grupoSel = null, catSel = null;
  let cart = balcao ? [] : (store.get(CART_KEY) || []);
  let recebe = { whatsapp: true, kds: false, mesaPag: null, modo: 'mesa', qtdMesas: 0, taxaPct: null, mesaOk: false, v016: false, atMesas: true, atViagem: false, viagemPag: 'antes' };   // 009, 010, 012 e 016
  // mesa vem do QR Code da própria mesa (?mesa=7&k=...), o cliente não digita
  const qsMesa = new URLSearchParams(location.search);
  const mesaQr = (qsMesa.get('mesa') || '').replace(/\D/g, ''), mesaK = qsMesa.get('k') || '';
  // viagem: pelo link de viagem, ou pelo link antigo da loja quando ela só vende para viagem (QR da comanda já impresso)
  const viagem = () => canal === 'loja' && recebe.v016 && (canalUrl === 'viagem' || (!mesaQr && recebe.atViagem && !recebe.atMesas));
  const comanda = () => canal === 'loja' && !recebe.v016 && recebe.modo === 'comanda';   // antes do 016
  const mesaFixa = () => canal === 'loja' && !viagem() && !comanda() && (recebe.v016 ? recebe.atMesas : recebe.modo === 'mesa') && recebe.qtdMesas > 0;
  const taxaServ = () => (canal === 'loja' && !viagem() && !comanda() && recebe.taxaPct ? Number(recebe.taxaPct) : 0);   // só mesa tem taxa de serviço
  const CONTA_KEY = 'pf.conta.' + slug;
  const ACOMP_KEY = 'pf.acomp.' + slug;
  const MEUPED_KEY = 'pf.meuped.' + slug;   // comanda: acompanhar até ficar pronto   // pedido com taxa a combinar esperando resposta
  let entPub = null, combinar = false;
  // ---------- entrega ou retirada no delivery (script 020) ----------
  // sem o 020 no banco: "o cliente manda buscar" (entrega_por = retirada) continua como antes
  const RECEBER_KEY = 'pf.receber.' + slug;
  let receber = store.get(RECEBER_KEY) === 'retirada' ? 'retirada' : 'entrega';
  const temCampo = (k) => !!entPub && typeof entPub === 'object' && k in entPub;
  const fazEntrega = () => canal === 'delivery' && (temCampo('faz_entrega') ? !!entPub.faz_entrega : ((C && C.entrega) || {}).por !== 'retirada');
  const fazRetirada = () => canal === 'delivery' && (temCampo('faz_retirada') ? !!entPub.faz_retirada : ((C && C.entrega) || {}).por === 'retirada');
  const ehRetira = () => fazRetirada() && (!fazEntrega() || receber === 'retirada');
  const minimoNaRetirada = () => !temCampo('retirada_minimo') || entPub.retirada_minimo !== false;
  const temTab = () => canal === 'delivery' && !balcao;     // menu de baixo: Cardápio, Pedidos, Perfil
  const contaAberta = () => canal === 'loja' && !viagem() && recebe.mesaPag === 'final';

  function off(msg) {
    $('cLoading').hidden = true; $('cBemVindo').hidden = true; $('cApp').hidden = true; $('cOff').hidden = false;
    $('cOffMsg').textContent = msg || 'Cardápio indisponível no momento.';
  }

  async function iniciar() {
    if (!slug) return off('Link inválido.');
    try {
      const [c, r] = await Promise.all([
        SB.rpc('cardapio_publico', { p_slug: slug, p_canal: canal }),
        SB.rpc('loja_recebe', { p_slug: slug, p_mesa: mesaQr || null, p_chave: mesaK || null })
          .catch(() => SB.rpc('loja_recebe', { p_slug: slug })).catch(() => null),   // antes do 012 / sem o 009: só WhatsApp
        canal === 'delivery' ? SB.rpc('entrega_publica', { p_slug: slug }).catch(() => null) : null   // script 013
      ]).then((x) => { entPub = x[2]; return x; });
      C = c;
      if (entPub && C && C.entrega) { C.entrega.bairros = entPub.bairros || C.entrega.bairros; C.entrega.aceitaCombinar = !!entPub.aceita_combinar; C.entrega.porDistancia = !!entPub.por_distancia; }
      if (r && typeof r === 'object') recebe = { whatsapp: r.whatsapp !== false, kds: !!r.kds, mesaPag: r.mesa_pagamento || null,
        modo: r.atendimento_modo || 'mesa', qtdMesas: Number(r.qtd_mesas || 0), taxaPct: r.taxa_servico, mesaOk: !!r.mesa_ok,
        v016: 'atende_viagem' in r, atMesas: r.atende_mesas !== false, atViagem: !!r.atende_viagem, viagemPag: r.viagem_pagamento || 'antes' };
      // pedido lançado pelo painel na mesa: o garçom não tem a chave do QR da mesa (o banco confere a chave do painel)
      if (balcao && mesaQr && Number(mesaQr) >= 1 && Number(mesaQr) <= recebe.qtdMesas) recebe.mesaOk = true;
      // acompanhamentos (script 019): por tipo de venda; sem o script, o cardápio segue sem eles
      if (C && C.disponivel !== false) {
        const tipoAc = canal === 'delivery' ? 'delivery' : viagem() ? 'viagem' : 'mesa';
        const a = await SB.rpc('acomps_publico', { p_slug: slug, p_canal: canal, p_tipo: tipoAc }).catch(() => null);
        C.acomps = a && a.grupos ? a : { grupos: {}, produtos: {} };
      }
    } catch (e) { return off(e.message); }
    if (!C || !C.disponivel) return off(C && C.motivo);
    P = {};
    C.produtos.forEach((p) => { P[p.id] = p; });
    // itens do carrinho que sumiram do cardápio saem
    cart = cart.filter((it) => P[it.produto_id]);
    document.title = C.loja.nome + ' · Cardápio';
    if (window.PFIcone) PFIcone(C.loja.logo_url);
    $('cName').textContent = C.loja.nome;
    // boas-vindas do app: mostra o nome e o logo e some 3 s depois de abrir (ou num toque)
    try { localStorage.setItem('pf.bvloja.' + slug, JSON.stringify({ n: C.loja.nome, l: C.loja.logo_url || '' })); } catch (e) { /* sem guardar */ }
    if (window.PF_BV && !$('cBemVindo').hidden) {
      $('cBvNome').textContent = C.loja.nome;
      const im = $('cBvLogo').querySelector('img');
      if (!C.loja.logo_url) $('cBvLogo').innerHTML = '';
      else if (!im || im.getAttribute('src') !== C.loja.logo_url) $('cBvLogo').innerHTML = `<img src="${esc(C.loja.logo_url)}" alt="">`;
      const sai = () => { $('cBemVindo').classList.add('saindo'); setTimeout(() => { $('cBemVindo').hidden = true; }, 350); };
      $('cBemVindo').addEventListener('click', sai, { once: true });
      setTimeout(sai, Math.max(0, 3000 - (Date.now() - window.PF_BV)));
    }
    $('cLogo').innerHTML = C.loja.logo_url ? `<img src="${esc(C.loja.logo_url)}" alt="">` : esc((C.loja.nome || 'PF').slice(0, 2).toUpperCase());
    $('cCanal').textContent = canal !== 'loja' ? 'Delivery' : viagem() ? 'Para viagem' : mesaFixa() ? (recebe.mesaOk ? 'Mesa ' + Number(mesaQr) : 'Pedido na mesa') : comanda() ? 'Pedido no balcão' : 'Pedido na mesa';
    if (balcao) iniciarBalcao();
    // QR de mesa inválido (ou o QR geral da loja numa loja com QR por mesa): avisa antes de montar o pedido
    $('cMesaQr').hidden = !(mesaFixa() && !recebe.mesaOk);
    $('cOpen').textContent = C.loja.aberta ? 'Aberto agora' : 'Fechado agora';
    $('cOpen').className = 'c-open ' + (C.loja.aberta ? 'on' : 'off');
    $('cClosed').hidden = C.loja.aberta;
    $('cNext').textContent = C.loja.aberta ? '' : proximaAbertura(C.loja.horarios || []);
    $('cHours').innerHTML = (C.loja.horarios || []).map((d) => `<li><b>${esc(d.dia)}</b> ${d.fechado ? 'Fechado' : esc(d.horarios.join(' e '))}</li>`).join('');
    $('cLoading').hidden = true; $('cApp').hidden = false;
    if (temTab()) { $('cTabBar').hidden = false; $('cApp').classList.add('com-tab'); document.body.classList.add('com-tab'); }
    renderRecebe();
    renderGrupos(); renderMenu(); renderCartBar();
    // pedido montado e parado há mais de 2 horas: pergunta em vez de apagar
    if (cart.length && ultimoUso && Date.now() - ultimoUso > PARADO_MS) {
      const n = cart.reduce((a, it) => a + it.quantidade, 0);
      $('rInfo').textContent = 'Ele tem ' + n + (n === 1 ? ' item' : ' itens') + ', no total de ' + money(subtotal()) + '. Quer continuar de onde parou ou começar de novo?';
      abrir('rSheet');
    }
    empurraozinho();
  }

  // quando abre de novo, pelo relógio do celular do cliente e os horários da semana
  function proximaAbertura(semana) {
    if (!semana.length) return 'A loja fechou por agora. Tente mais tarde.';
    const agora = new Date();
    const t = agora.getHours() * 60 + agora.getMinutes();
    const ini = (txt) => { if (txt === '24 horas') return 0; const [h, m] = txt.split(' às ')[0].split(':').map(Number); return h * 60 + m; };
    const fim = (txt) => { if (txt === '24 horas') return 1440; const [h, m] = txt.split(' às ')[1].split(':').map(Number); return h * 60 + m; };
    for (let k = 0; k < 7; k++) {
      const d = semana.find((x) => x.dia_semana === (agora.getDay() + k) % 7);
      if (!d || d.fechado) continue;
      const prox = d.horarios.map(ini).filter((m) => k > 0 || m > t).sort((a, b) => a - b)[0];
      if (prox === undefined) {
        // hoje, dentro do horário mas fechada: o estabelecimento fechou
        if (k === 0 && d.horarios.some((h) => { const a = ini(h), f = fim(h); return f > a ? t >= a && t < f : t >= a || t < f; })) return 'O estabelecimento fechou por agora. Tente mais tarde.';
        continue;
      }
      const hh = String(Math.floor(prox / 60)).padStart(2, '0') + ':' + String(prox % 60).padStart(2, '0');
      return 'Abre ' + (k === 0 ? 'hoje' : k === 1 ? 'amanhã' : (d.dia || '').toLowerCase()) + ' às ' + hh + '.';
    }
    return '';
  }

  // ---------- cardápio ----------
  function catsDoGrupo(g) { return g ? g.categorias.map((c) => c.id) : null; }
  // quantos itens do carrinho caem em cada grupo / categoria
  function contagem() {
    const g = {}, c = {}; let combos = 0, total = 0;
    const grupoDaCat = {};
    C.grupos.forEach((x) => x.categorias.forEach((k) => { grupoDaCat[k.id] = x.id; }));
    cart.forEach((it) => {
      const p = P[it.produto_id]; if (!p) return;
      total += it.quantidade;
      if (p.tipo === 'combo' && !p.categoria_id) combos += it.quantidade;
      if (p.categoria_id) { c[p.categoria_id] = (c[p.categoria_id] || 0) + it.quantidade; const gg = grupoDaCat[p.categoria_id]; if (gg) g[gg] = (g[gg] || 0) + it.quantidade; }
    });
    return { g, c, combos, total };
  }
  const selo = (n, nome) => (n ? `<span class="c-badge" aria-label="${n} ${nome ? 'de ' + esc(nome) + ' ' : ''}no carrinho">${n}</span>` : '');
  function renderGrupos() {
    const k = contagem();
    const grupos = C.grupos;
    // botão "Combos" só para combos sem categoria (os com categoria aparecem no grupo dela)
    const temCombo = C.produtos.some((p) => p.tipo === 'combo' && !p.categoria_id);
    const chips = [{ id: null, nome: 'Tudo', n: k.total }].concat(temCombo ? [{ id: 'combo', nome: 'Combos', n: k.combos }] : []).concat(grupos.map((g) => ({ ...g, n: k.g[g.id] || 0 })));
    const sl = $('cGroups').scrollLeft, sc = $('cCats').scrollLeft;
    $('cGroups').innerHTML = chips.map((g) => `<button type="button" data-g="${g.id || ''}" aria-pressed="${(grupoSel || '') === (g.id || '')}">${g.foto_url ? `<img src="${esc(g.foto_url)}" alt="">` : ''}<span>${esc(g.nome)}</span>${selo(g.n, g.nome)}</button>`).join('');
    // sempre uma linha só, um do lado do outro; o que não cabe arrasta para o lado (com setinha)
    $('cGroupsBox').classList.remove('wrap');
    const g = grupos.find((x) => x.id === grupoSel);
    $('cCatsBox').hidden = !g || g.categorias.length < 2;
    $('cCats').innerHTML = g ? g.categorias.map((c) => ({ ...c, n: k.c[c.id] || 0 })).map((c) => `<button type="button" data-cat="${c.id || ''}" aria-pressed="${(catSel || '') === (c.id || '')}">${esc(c.nome)}${selo(c.n, c.nome)}</button>`).join('') : '';
    $('cGroups').scrollLeft = sl; $('cCats').scrollLeft = sc;
    setas();
  }
  // setinhas: aparecem quando há grupos escondidos para um dos lados
  function setas() {
    ['cGroupsBox', 'cCatsBox'].forEach((id) => {
      const box = $(id), nav = box.querySelector('nav');
      const wrap = box.classList.contains('wrap') || box.hidden;
      const max = nav.scrollWidth - nav.clientWidth;
      box.querySelector('.c-arrow.left').hidden = wrap || nav.scrollLeft <= 4;
      box.querySelector('.c-arrow.right').hidden = wrap || nav.scrollLeft >= max - 4;
      box.classList.toggle('mais', !wrap && nav.scrollLeft < max - 4);
    });
  }
  ['cGroupsBox', 'cCatsBox'].forEach((id) => {
    const box = $(id), nav = box.querySelector('nav');
    nav.addEventListener('scroll', setas, { passive: true });
    box.addEventListener('click', (e) => {
      const a = e.target.closest('.c-arrow'); if (!a) return;
      nav.scrollBy({ left: +a.dataset.dir * nav.clientWidth * 0.7, behavior: 'smooth' });
    });
  });
  window.addEventListener('resize', setas);
  // na primeira visita, a fileira desliza um pouco e volta, uma vez só, para mostrar que dá para arrastar
  function empurraozinho() {
    const nav = $('cGroups');
    if ($('cGroupsBox').classList.contains('wrap') || nav.scrollWidth <= nav.clientWidth + 4) return;
    if (store.get('pf.dica.grupos')) return;
    store.set('pf.dica.grupos', 1);
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // só se o cliente ainda está no topo (não atrapalha a marcação do grupo durante a rolagem)
    const parado = () => !grupoSel && window.scrollY < 40;
    setTimeout(() => { if (parado()) nav.scrollTo({ left: Math.min(120, nav.scrollWidth - nav.clientWidth), behavior: 'smooth' }); }, 700);
    setTimeout(() => { if (parado()) nav.scrollTo({ left: 0, behavior: 'smooth' }); }, 1600);
  }
  // ---------- cardápio corrido: tocar no grupo rola até ele; rolar a página marca o grupo sozinho ----------
  let rolandoAte = 0;   // enquanto a página desliza até o grupo tocado, a marcação não pula pelos do meio
  function irParaSecao(sel) {
    const sec = sel ? $('cMenu').querySelector(sel) : null;
    const topo = sec ? sec.getBoundingClientRect().top + window.scrollY - document.querySelector('.c-filters').offsetHeight - 8 : $('cMenu').offsetTop - 140;
    rolandoAte = Date.now() + 900;
    window.scrollTo({ top: Math.max(0, topo), behavior: 'smooth' });
  }
  $('cGroups').addEventListener('click', (e) => {
    const b = e.target.closest('[data-g]'); if (!b) return;
    grupoSel = b.dataset.g || null; catSel = null; renderGrupos(); centraChip();
    irParaSecao(grupoSel ? `[data-sg="${grupoSel}"]` : null);
  });
  $('cCats').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    catSel = b.dataset.cat || null; renderGrupos();
    irParaSecao(catSel ? `[data-sc="${catSel}"]` : `[data-sg="${grupoSel}"]`);
  });
  // o grupo marcado fica visível na fileira (desliza para o lado se precisar)
  function centraChip() {
    ['cGroups', 'cCats'].forEach((id) => {
      const nav = $(id), b = nav.querySelector('[aria-pressed="true"]'); if (!b) return;
      const alvo = b.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2;
      nav.scrollTo({ left: Math.max(0, alvo), behavior: 'smooth' });
    });
  }
  let spyRaf = 0;
  function marcarPelaRolagem() {
    spyRaf = 0;
    if (!C || ($('cApp').dataset.view && $('cApp').dataset.view !== 'menu') || Date.now() < rolandoAte) return;
    const limite = document.querySelector('.c-filters').getBoundingClientRect().bottom + 12;
    let atual = null;
    const secs = [...$('cMenu').querySelectorAll('.c-sec')];
    secs.forEach((sec) => { if (sec.getBoundingClientRect().top <= limite) atual = sec; });
    // chegou no fim da página: o último grupo pode não alcançar o topo, então marca ele
    if (secs.length && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4 && window.scrollY > 0) atual = secs[secs.length - 1];
    const g = atual ? atual.dataset.sg || null : null, c = atual ? atual.dataset.sc || null : null;
    if (g === grupoSel && c === catSel) return;
    grupoSel = g; catSel = c;
    renderGrupos(); centraChip();
  }
  window.addEventListener('scroll', () => { if (!spyRaf) spyRaf = requestAnimationFrame(marcarPelaRolagem); }, { passive: true });
  // depois de deslizar até o grupo tocado, confere onde parou
  window.addEventListener('scrollend', () => { rolandoAte = 0; marcarPelaRolagem(); });
  const precoBase = (p) => (p.tipo === 'comum' ? Number(p.preco) : comboMin(p));
  function comboMin(p) {
    return (p.etapas || []).reduce((a, e) => {
      const precos = e.opcoes.map((o) => Number(o.preco)).sort((x, y) => x - y);
      return a + precos.slice(0, e.minimo).reduce((s, v) => s + v, 0);
    }, 0);
  }
  const noCarrinho = (id) => cart.filter((it) => it.produto_id === id).reduce((a, it) => a + it.quantidade, 0);
  function card(p) {
    const preco = p.tipo === 'combo' ? 'a partir de ' + money(comboMin(p)) : money(p.preco);
    const n = noCarrinho(p.id);
    return `<button type="button" class="c-item${n ? ' in-cart' : ''}" data-p="${p.id}"${n ? ` aria-label="${esc(nice(p.nome))}, ${n} no carrinho"` : ''}>
      <span class="c-item-txt">${n ? `<span class="c-incart"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>${n} no carrinho</span>` : ''}<strong>${esc(nice(p.nome))}</strong>${p.descricao ? `<small>${esc(p.descricao)}</small>` : ''}<b>${preco}</b></span>
      ${p.foto_url ? `<img src="${esc(p.foto_url)}" alt="" loading="lazy">` : ''}
    </button>`;
  }
  function renderMenu() {
    // sempre o cardápio inteiro, um grupo embaixo do outro; os chips de cima levam até cada um
    const lista = C.produtos;
    let html = '';
    const dest = lista.filter((p) => p.destaque);
    if (dest.length) html += section('Destaques', dest, null, '', '');
    const combos = lista.filter((p) => p.tipo === 'combo' && !p.destaque && !p.categoria_id);
    if (combos.length) html += section('Combos', combos, null, 'combo', '');
    C.grupos.forEach((g) => g.categorias.forEach((c) => { html += section(c.nome, lista.filter((p) => p.categoria_id === c.id && !p.destaque), g.nome, g.id, c.id); }));
    $('cMenu').innerHTML = html || '<p class="muted c-empty">Nada por aqui no momento.</p>';
  }
  function section(titulo, itens, sup, sg, sc) {
    if (!itens.length) return '';
    return `<section class="c-sec" data-sg="${esc(sg || '')}" data-sc="${esc(sc || '')}"><h2>${sup ? `<small>${esc(sup)}</small>` : ''}${esc(titulo)}</h2>${itens.map(card).join('')}</section>`;
  }

  // ---------- produto ----------
  let atual = null;  // { p, qtd, sem:Set, escolhas:{etapa:[{opcao_id, sem:Set}]}, sugs:Set }
  function abrir(sheet) { $(sheet).hidden = false; document.body.classList.add('c-lock'); }
  function fechar(sheet) { $(sheet).hidden = true; if ([...document.querySelectorAll('.c-sheet')].every((s) => s.hidden)) document.body.classList.remove('c-lock'); }
  document.querySelectorAll('.c-sheet').forEach((s) => s.addEventListener('click', (e) => { if (e.target === s || e.target.closest('[data-close]')) fechar(s.id); }));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') ['pSheet', 'kSheet'].forEach((id) => { if (!$(id).hidden) fechar(id); }); });

  $('cMenu').addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (b) abrirProduto(P[b.dataset.p]); });
  // acompanhamentos do produto: [{ grupo_id, tipo, qtd_gratis, maximo, g: { nome, titulo_pago, itens } }]
  const acompsDo = (p) => ((C.acomps || {}).produtos || {})[p.id] ? C.acomps.produtos[p.id]
    .map((l) => ({ ...l, g: C.acomps.grupos[l.grupo_id] })).filter((l) => l.g && l.g.itens.length) : [];
  const acK = (l) => l.grupo_id + '|' + l.tipo;
  // idx: editar o item que já está no carrinho (vem com as escolhas dele)
  function abrirProduto(p, idx) {
    const ed = idx !== undefined && idx !== null ? cart[idx] : null;
    atual = { p, qtd: ed ? ed.quantidade : 1, sem: new Set(ed ? ed.sem : []), escolhas: {}, sugs: new Set(ed ? ed.sugestoes : []), ac: {}, idx: ed ? idx : null };
    (p.etapas || []).forEach((e) => {
      atual.escolhas[e.id] = [];
      const es = ed && (ed.escolhas || []).find((x) => x.etapa_id === e.id);
      if (es) es.opcoes.forEach((x) => atual.escolhas[e.id].push({ opcao_id: x.opcao_id, sem: new Set(x.sem || []) }));
      // etapa com uma única opção obrigatória já vem marcada
      else if (!ed && e.minimo >= 1 && e.opcoes.length === 1) atual.escolhas[e.id].push({ opcao_id: e.opcoes[0].id, sem: new Set() });
    });
    if (ed) (ed.acomps || []).forEach((a) => { const k = a.grupo_id + '|' + a.tipo; (atual.ac[k] || (atual.ac[k] = [])).push(a.produto_id); });
    $('pImg').hidden = !p.foto_url; if (p.foto_url) $('pImg').src = p.foto_url;
    $('pName').textContent = nice(p.nome);
    $('pDesc').textContent = p.descricao || '';
    $('pObs').value = ed ? (ed.observacao || '') : ''; $('pErr').textContent = '';
    renderProduto();
    abrir('pSheet');
  }
  function semList(lista, set, prefix) {
    if (!lista || !lista.length) return '';
    return `<div class="c-rem">${lista.map((i) => `<button type="button" data-${prefix}="${i.id}" aria-pressed="${set.has(i.id)}">${set.has(i.id) ? 'Sem ' : ''}${esc(i.nome)}</button>`).join('')}</div>`;
  }
  // sugestão some se algum item dela já está no carrinho (avulso, dentro de combo ou de outra sugestão)
  // ou faz parte do combo que o cliente está montando (ex.: combo já tem batata: não oferece "batata + refri")
  const chave = (n) => String(n || '').trim().toUpperCase();
  function bloqueados(p) {
    const b = new Set([chave(p.nome)]);
    (p.etapas || []).forEach((e) => e.opcoes.forEach((o) => b.add(chave(o.nome))));
    cart.forEach((it, i) => {
      if (atual && i === atual.idx) return;   // editando: o próprio item não bloqueia as sugestões dele
      const x = P[it.produto_id]; if (!x) return;
      b.add(chave(x.nome));
      (it.escolhas || []).forEach((es) => {
        const e = (x.etapas || []).find((y) => y.id === es.etapa_id);
        es.opcoes.forEach((o) => { const op = e && e.opcoes.find((y) => y.id === o.opcao_id); if (op) b.add(chave(op.nome)); });
      });
      it.sugestoes.forEach((sid) => { const sg = x.sugestoes.find((y) => y.id === sid); if (sg) (sg.itens || []).forEach((n) => b.add(chave(n))); });
    });
    return b;
  }
  const sugsVisiveis = (p) => { const b = bloqueados(p); return p.sugestoes.filter((sg) => !(sg.itens || []).some((n) => b.has(chave(n)))); };
  function totalAtual() {
    const p = atual.p;
    let base = p.tipo === 'comum' ? Number(p.preco) : 0;
    (p.etapas || []).forEach((e) => atual.escolhas[e.id].forEach((x) => { const o = e.opcoes.find((y) => y.id === x.opcao_id); if (o) base += Number(o.preco); }));
    const sugs = p.sugestoes.filter((s) => atual.sugs.has(s.id)).reduce((a, s) => a + Number(s.preco), 0);
    acompsDo(p).filter((l) => l.tipo === 'pago').forEach((l) => (atual.ac[acK(l)] || []).forEach((pid) => { const it = l.g.itens.find((x) => x.produto_id === pid); if (it) base += Number(it.preco); }));
    return (base + sugs) * atual.qtd;
  }
  function renderProduto() {
    const p = atual.p;
    $('pPrice').textContent = p.tipo === 'comum' ? money(p.preco) : 'Monte o seu combo';
    $('pRemove').innerHTML = p.pode_tirar.length ? `<h3>Quer tirar algum ingrediente?</h3><p class="muted small">Toque para tirar.</p>${semList(p.pode_tirar, atual.sem, 'sem')}` : '';
    // acompanhamentos: grátis com limite (os outros ficam apagados ao chegar no limite); os pagos aparecem
    // depois que o cliente usa todos os grátis do mesmo grupo (ou sempre, se o grupo não tem grátis no produto)
    const ls = acompsDo(p);
    $('pAcomps').innerHTML = ls.map((l) => {
      const sel = atual.ac[acK(l)] || [];
      if (l.tipo === 'gratis') {
        const lim = l.qtd_gratis, cheio = lim && sel.length >= lim;
        return `<div class="c-ac"><h3>${esc(l.g.nome)} <small class="c-ac-regra${cheio ? ' cheio' : ''}">${lim ? `Escolha até ${lim} grátis · <b>${sel.length} de ${lim}</b>` : 'Grátis · escolha quantos quiser'}</small></h3>
          ${l.g.itens.map((it) => { const on = sel.includes(it.produto_id); const off = cheio && !on; return `<label class="c-ac-it${on ? ' on' : ''}${off ? ' off' : ''}"><input type="checkbox" data-ac="${acK(l)}" value="${it.produto_id}" ${on ? 'checked' : ''} ${off ? 'disabled' : ''}><span>${esc(nice(it.nome))}</span><b class="gratis">grátis</b></label>`; }).join('')}</div>`;
      }
      const gratis = ls.find((x) => x.tipo === 'gratis' && x.grupo_id === l.grupo_id);
      if (gratis && gratis.qtd_gratis && (atual.ac[acK(gratis)] || []).length < gratis.qtd_gratis && !sel.length) return '';
      const cheio = l.maximo && sel.length >= l.maximo;
      return `<div class="c-ac pago"><h3>${esc(l.g.titulo_pago || 'Deixe mais saboroso')} <small class="c-ac-regra">${esc(l.g.nome)}${l.maximo ? ' · até ' + l.maximo : ''}</small></h3>
        ${l.g.itens.map((it) => { const on = sel.includes(it.produto_id); const off = cheio && !on; return `<label class="c-ac-it${on ? ' on' : ''}${off ? ' off' : ''}"><input type="checkbox" data-ac="${acK(l)}" value="${it.produto_id}" ${on ? 'checked' : ''} ${off ? 'disabled' : ''}><span>${esc(nice(it.nome))}</span><b>${Number(it.preco) > 0 ? '+ ' + money(Number(it.preco)) : 'grátis'}</b></label>`; }).join('')}</div>`;
    }).join('');
    $('pSteps').innerHTML = (p.etapas || []).map((e) => {
      const esc_ = atual.escolhas[e.id];
      const regra = e.minimo === e.maximo ? 'Escolha ' + e.minimo : e.minimo === 0 ? 'Opcional · até ' + e.maximo : 'Escolha de ' + e.minimo + ' a ' + e.maximo;
      return `<div class="c-step"><h3>${esc(e.titulo)} <small>${regra}</small></h3>${e.opcoes.map((o) => {
        const sel = esc_.find((x) => x.opcao_id === o.id);
        return `<div class="c-opt${sel ? ' on' : ''}"><button type="button" class="c-opt-btn" data-op="${o.id}" data-et="${e.id}" aria-pressed="${!!sel}">
          <span>${esc(nice(o.nome))}</span><b>${money(o.preco)}</b></button>
          ${sel && o.pode_tirar.length ? `<div class="c-opt-rem"><small>Tirar de ${esc(nice(o.nome))}:</small>${semList(o.pode_tirar, sel.sem, 'osem')}</div>` : ''}</div>`;
      }).join('')}</div>`;
    }).join('');
    const sugs = sugsVisiveis(p);
    atual.sugs.forEach((id) => { if (!sugs.some((x) => x.id === id)) atual.sugs.delete(id); });
    $('pSugs').innerHTML = sugs.length ? `<h3>Aproveite também</h3>${sugs.map((s) => `<label class="c-sug"><input type="checkbox" data-sug="${s.id}" ${atual.sugs.has(s.id) ? 'checked' : ''}><span>${esc(s.nome)}<small>${esc((s.itens || []).map(nice).join(' + '))}</small></span><b>+ ${money(s.preco)}</b></label>`).join('')}` : '';
    $('pQty').textContent = atual.qtd;
    $('pAdd').textContent = (atual.idx !== null && atual.idx !== undefined ? 'Salvar · ' : 'Adicionar · ') + money(totalAtual());
  }
  $('pSheet').addEventListener('click', (e) => {
    if (!atual) return;
    const s = e.target.closest('[data-sem]');
    if (s) { const id = s.dataset.sem; atual.sem.has(id) ? atual.sem.delete(id) : atual.sem.add(id); renderProduto(); return; }
    const os = e.target.closest('[data-osem]');
    if (os) {
      const box = os.closest('.c-opt').querySelector('[data-op]');
      const sel = atual.escolhas[box.dataset.et].find((x) => x.opcao_id === box.dataset.op);
      const id = os.dataset.osem; sel.sem.has(id) ? sel.sem.delete(id) : sel.sem.add(id); renderProduto(); return;
    }
    const op = e.target.closest('[data-op]');
    if (op) {
      const et = atual.p.etapas.find((x) => x.id === op.dataset.et);
      const lst = atual.escolhas[et.id];
      const i = lst.findIndex((x) => x.opcao_id === op.dataset.op);
      if (i >= 0) lst.splice(i, 1);
      else if (et.maximo === 1) { lst.length = 0; lst.push({ opcao_id: op.dataset.op, sem: new Set() }); }
      else if (lst.length >= et.maximo) { toast('Máximo de ' + et.maximo + ' em ' + et.titulo); return; }
      else lst.push({ opcao_id: op.dataset.op, sem: new Set() });
      $('pErr').textContent = '';
      renderProduto(); return;
    }
  });
  $('pSheet').addEventListener('change', (e) => {
    const k = e.target.dataset.ac;
    if (k) {
      const lst = atual.ac[k] || (atual.ac[k] = []);
      const i = lst.indexOf(e.target.value);
      if (e.target.checked && i < 0) lst.push(e.target.value); else if (!e.target.checked && i >= 0) lst.splice(i, 1);
      // tirou um grátis: os pagos do mesmo grupo voltam a esperar (só se ainda não marcou nenhum)
      renderProduto(); return;
    }
    const id = e.target.dataset.sug; if (!id) return;
    e.target.checked ? atual.sugs.add(id) : atual.sugs.delete(id); renderProduto();
  });
  $('pMinus').addEventListener('click', () => { if (atual.qtd > 1) { atual.qtd--; renderProduto(); } });
  $('pPlus').addEventListener('click', () => { if (atual.qtd < 99) { atual.qtd++; renderProduto(); } });
  $('pAdd').addEventListener('click', () => {
    const p = atual.p;
    for (const e of p.etapas || []) {
      const n = atual.escolhas[e.id].length;
      if (n < e.minimo) { $('pErr').textContent = e.titulo + ': ' + (e.minimo === 1 ? 'escolha uma opção.' : 'escolha ' + e.minimo + ' opções.'); return; }
    }
    const novo = ({
      key: Date.now() + Math.random(),
      produto_id: p.id, quantidade: atual.qtd, observacao: $('pObs').value.trim() || undefined,
      sem: [...atual.sem], sugestoes: [...atual.sugs],
      acomps: Object.entries(atual.ac).flatMap(([k, ids]) => { const [grupo_id, tipo] = k.split('|'); return ids.map((produto_id) => ({ grupo_id, tipo, produto_id })); }),
      escolhas: (p.etapas || []).map((e) => ({ etapa_id: e.id, opcoes: atual.escolhas[e.id].map((x) => ({ opcao_id: x.opcao_id, sem: [...x.sem] })) })).filter((e) => e.opcoes.length)
    });
    const editando = atual.idx !== null && atual.idx !== undefined && cart[atual.idx];
    if (editando) { novo.key = cart[atual.idx].key; cart[atual.idx] = novo; } else cart.push(novo);
    salvarCart(); fechar('pSheet'); toast(editando ? nice(p.nome) + ' atualizado' : nice(p.nome) + ' no carrinho');
    if (!$('kSheet').hidden) renderCarrinho();
  });

  // ---------- carrinho ----------
  function salvarCart() { if (!balcao) store.set(CART_KEY, cart); marcaAtividade(); renderCartBar(); if (C) { renderGrupos(); renderMenu(); } }
  function linha(it) {
    const p = P[it.produto_id];
    let base = p.tipo === 'comum' ? Number(p.preco) : 0;
    const det = [];
    if (it.sem.length) det.push('Sem ' + it.sem.map((id) => (p.pode_tirar.find((x) => x.id === id) || {}).nome).filter(Boolean).join(', sem ').toLowerCase());
    (it.escolhas || []).forEach((esc_) => {
      const e = p.etapas.find((x) => x.id === esc_.etapa_id);
      esc_.opcoes.forEach((x) => {
        const o = e && e.opcoes.find((y) => y.id === x.opcao_id);
        if (!o) return;
        base += Number(o.preco);
        det.push(nice(o.nome) + (x.sem.length ? ' (sem ' + x.sem.map((id) => (o.pode_tirar.find((z) => z.id === id) || {}).nome).filter(Boolean).join(', ').toLowerCase() + ')' : ''));
      });
    });
    // acompanhamentos: grátis numa linha; pagos somam no preço
    const grupos = (C.acomps || {}).grupos || {}, nomeAc = (a) => { const g = grupos[a.grupo_id]; const x = g && g.itens.find((y) => y.produto_id === a.produto_id); return x; };
    const gr = (it.acomps || []).filter((a) => a.tipo === 'gratis').map(nomeAc).filter(Boolean);
    if (gr.length) det.push('Com ' + gr.map((x) => nice(x.nome)).join(', '));
    (it.acomps || []).filter((a) => a.tipo === 'pago').map(nomeAc).filter(Boolean).forEach((x) => { base += Number(x.preco); det.push('+ ' + nice(x.nome)); });
    let sugs = 0;
    it.sugestoes.forEach((id) => { const s = p.sugestoes.find((x) => x.id === id); if (s) { sugs += Number(s.preco); det.push('+ ' + s.nome); } });
    if (it.observacao) det.push('Obs.: ' + it.observacao);
    return { p, det, total: (base + sugs) * it.quantidade };
  }
  const subtotal = () => cart.reduce((a, it) => a + linha(it).total, 0);
  function renderCartBar() {
    const n = cart.reduce((a, it) => a + it.quantidade, 0);
    $('cCartBar').hidden = !n;
    $('cCartCount').textContent = n + (n === 1 ? ' item' : ' itens');
    $('cCartTotal').textContent = money(subtotal());
  }
  $('cCartBar').addEventListener('click', abrirCarrinho);
  function abrirCarrinho() {
    const me = store.get(ME_KEY) || {};
    if (!$('kNome').value) $('kNome').value = balcao ? (viagem() ? '' : 'Mesa ' + Number(mesaQr)) : me.nome || '';
    if (!$('kTel').value && !balcao) $('kTel').value = me.tel || '';
    if (!$('kRua').value) { $('kCep').value = me.cep || ''; cidadeUf = me.cidade_uf || ''; $('kRua').value = me.rua || ''; $('kNum').value = me.num || ''; $('kComp').value = me.comp || ''; $('kRef').value = me.ref || ''; $('kBairroTxt').value = me.bairro || ''; }
    $('kMesaBox').hidden = canal !== 'loja' || mesaFixa() || comanda() || viagem();
    if (mesaFixa() && recebe.mesaOk) $('kMesa').value = String(Number(mesaQr));
    $('kTelBox').querySelector('input').placeholder = '(11) 90000-0000';
    $('kTelBox').firstChild.textContent = canal === 'loja' || balcao ? 'WhatsApp (opcional)' : 'WhatsApp (com DDD)';
    $('kPromoTxt').hidden = canal !== 'loja';
    renderPromo();
    if (!balcao && me.promo && !$('kPromoBox').hidden) $('kPromo').checked = true;
    const ent = C.entrega || {};
    const retirada = ehRetira();
    renderRecebe();
    $('kRepAviso').hidden = true;
    // delivery: o endereço é o principal do Perfil; o formulário fica escondido e só guarda os dados para o pedido
    const doPerfil = canal === 'delivery' && !balcao;
    $('kEndBox').hidden = canal !== 'delivery' || retirada || doPerfil;
    $('kEntregaBox').hidden = !doPerfil || retirada;
    $('kRetBox').hidden = !retirada;
    fecharEndModal();
    const porBairro = canal === 'delivery' && !retirada && ent.por === 'bairro';
    $('kBairroSelBox').hidden = !porBairro;
    $('kBairroTxtBox').hidden = canal !== 'delivery' || (porBairro && !combinar);
    $('kBairroTxtT').textContent = porBairro && combinar ? 'Seu bairro' : 'Bairro';
    $('kGeoBox').hidden = !(canal === 'delivery' && ent.por === 'distancia');
    if (canal === 'delivery' && !retirada && ent.por === 'distancia' && !geo && digits($('kCep').value).length === 8) buscarCep(true);
    if (porBairro) {
      const antes = $('kBairroSel').value || me.bairro_id || '';
      $('kBairroSel').innerHTML = '<option value=""></option>' + (ent.bairros || []).map((b) => `<option value="${b.id}">${esc(b.bairro)}</option>`).join('');
      if ((ent.bairros || []).some((b) => b.id === antes)) $('kBairroSel').value = antes;
      renderBairro();
    }
    $('kPayConta').hidden = !contaAberta();
    $('kPay').hidden = contaAberta();
    // balcão: o caixa marca se já recebeu (viagem paga na retirada começa desmarcado)
    $('kPagoBox').hidden = !balcao || contaAberta();
    if (balcao && !$('kPagoBox').dataset.feito) { $('kPagoAgora').checked = !(viagem() && recebe.viagemPag === 'retirada'); $('kPagoBox').dataset.feito = '1'; }
    $('kPay').innerHTML = C.formas_pagamento.length
      ? C.formas_pagamento.map((f) => `<label class="c-radio"><input type="radio" name="kForma" value="${f.id}" data-tipo="${f.tipo}"><span>${esc(f.nome)}</span></label>`).join('')
      : '<p class="c-err">A loja ainda não configurou as formas de pagamento.</p>';
    // volta o que já tinha sido preenchido (mesa, forma de pagamento, troco, observações…)
    const r = balcao ? {} : (store.get(DRAFT_KEY) || {});
    CAMPOS.forEach((id) => { if (r[id] !== undefined && r[id] !== '') $(id).value = r[id]; });
    if (r.bairro && [...$('kBairroSel').options].some((o) => o.value === r.bairro)) $('kBairroSel').value = r.bairro;
    $('kSemTroco').checked = !!r.semTroco; $('kTroco').disabled = !!r.semTroco;
    const fr = r.forma && document.querySelector(`input[name=kForma][value="${r.forma}"]`);
    if (fr) fr.checked = true;
    marcaForma();
    // mesa: depois de um pedido parado, destaca para o cliente confirmar
    $('kMesaAviso').hidden = !(conferirMesa && canal === 'loja' && $('kMesa').value);
    $('kMesaBox').classList.toggle('c-conferir', !$('kMesaAviso').hidden);
    // delivery: nome, WhatsApp e promoções vêm do Perfil (o carrinho não mostra esses campos)
    const meP = store.get(ME_KEY) || {};
    const temDados = !!(meP.nome || '').trim() && digits(meP.tel || '').length >= 10;
    if (doPerfil && temDados) {
      $('kNome').value = meP.nome || ''; telReal = digits(meP.tel || ''); $('kTel').value = meP.tel || '';
      $('kPromo').checked = !!meP.promo;
    }
    // já tem nome e WhatsApp no Perfil: o carrinho não mostra esses campos; faltando, eles aparecem aqui
    $('kDadosBox').hidden = doPerfil && temDados;
    $('kDadosPerfil').hidden = true;
    marcaFalta([]);
    // WhatsApp digitado há mais de 10 minutos: mostra com os 4 últimos números escondidos
    const tel = telReal || digits($('kTel').value);
    if (!balcao && !telReal && tel.length >= 10 && Date.now() - ((store.get(ME_KEY) || {}).telEm || 0) > TEL_MS) telReal = tel;
    if (telReal) $('kTel').value = maskPhone(telReal).replace(/\d{4}$/, '****');
    $('kTelHint').hidden = !telReal;
    $('kErr').textContent = '';
    if (doPerfil && !retirada) aplicaPrincipal();
    renderCarrinho();
    $('kSend').textContent = !C.loja.aberta ? 'Loja fechada agora' : doPerfil ? 'Revisar pedido' : 'Fazer pedido';
    abrir('kSheet');
  }
  function taxaEntrega() {
    if (canal !== 'delivery') return 0;
    if (ehRetira()) return 0;
    const ent = C.entrega || {};
    if (ent.por === 'bairro') {
      const b = (ent.bairros || []).find((x) => x.id === $('kBairroSel').value);
      if (b) return Number(b.taxa);
      return porKm === true && kmRes && kmRes.ok ? Number(kmRes.taxa) : null;   // bairro fora da lista: preço por distância
    }
    if (ent.por === 'gratis' || ent.por === 'retirada') return 0;
    if (ent.por === 'distancia') return kmRes && kmRes.ok ? Number(kmRes.taxa) : null;
    return null;
  }
  // acompanhamentos do pedido inteiro (sachês, talheres...): grátis, marcados no carrinho
  const acPed = new Set();
  function renderAcPed() {
    const gs = Object.entries(((C || {}).acomps || {}).grupos || {}).filter(([, g]) => g.no_pedido && g.itens.length);
    $('kAcPed').hidden = !gs.length || !cart.length;
    $('kAcPed').innerHTML = gs.map(([, g]) => `<h3>${esc(g.nome)} <small>grátis, para o pedido</small></h3>${g.itens.map((it) => `<label class="c-ac-it${acPed.has(it.produto_id) ? ' on' : ''}"><input type="checkbox" data-acped value="${it.produto_id}" ${acPed.has(it.produto_id) ? 'checked' : ''}><span>${esc(nice(it.nome))}</span><b class="gratis">grátis</b></label>`).join('')}`).join('');
  }
  $('kAcPed').addEventListener('change', (e) => { if (!e.target.matches('[data-acped]')) return; e.target.checked ? acPed.add(e.target.value) : acPed.delete(e.target.value); renderAcPed(); });
  function renderCarrinho() {
    renderAcPed();
    if (!cart.length) { $('kItems').innerHTML = '<li class="muted">Seu carrinho está vazio.</li>'; }
    else $('kItems').innerHTML = cart.map((it, i) => {
      const l = linha(it);
      return `<li class="c-cart-it"><div><strong>${it.quantidade}x ${esc(nice(l.p.nome))}</strong>${l.det.map((d) => `<small>${esc(d)}</small>`).join('')}<button type="button" class="c-cart-ed" data-ke="${i}" aria-label="Editar ${esc(nice(l.p.nome))}">Editar</button></div>
        <div class="c-cart-r"><b>${money(l.total)}</b><span class="c-qty mini" role="group" aria-label="Quantidade de ${esc(nice(l.p.nome))}">
          <button type="button" data-km="${i}" aria-label="Diminuir">−</button><span>${it.quantidade}</span><button type="button" data-kp="${i}" aria-label="Aumentar">+</button></span></div></li>`;
    }).join('');
    const sub = subtotal(), tx = taxaEntrega();
    const ent = C.entrega || {};
    const ret = ehRetira();
    const bSel = canal === 'delivery' && !ret && ent.por === 'bairro' ? (ent.bairros || []).find((x) => x.id === $('kBairroSel').value) : null;
    const min = Math.max(canal === 'delivery' && ent.pedido_minimo && (!ret || minimoNaRetirada()) ? Number(ent.pedido_minimo) : 0, bSel && bSel.pedido_minimo ? Number(bSel.pedido_minimo) : 0);
    // taxa de serviço: na conta aberta é cobrada no fechamento; na mesa "só depois de pago" entra neste pedido
    const pct = taxaServ(), noPedido = pct && recebe.mesaPag === 'antes';
    const serv = noPedido ? Math.round(sub * pct) / 100 : 0;
    const pctTxt = String(pct).replace('.', ',') + '%';
    $('kSum').innerHTML = `<div><span>Subtotal</span><b>${money(sub)}</b></div>` +
      (canal === 'delivery' ? (ret ? '<div><span>Retirada na loja</span><b>sem taxa</b></div>' : `<div><span>Entrega</span><b>${tx === null ? (ent.por === 'distancia' ? 'informe o CEP' : combinar ? 'a combinar' : 'escolha o bairro') : ent.por === 'gratis' ? 'grátis' : money(tx)}</b></div>`) : '') +
      (noPedido ? `<div><span>Taxa de serviço (${pctTxt})</span><b>${money(serv)}</b></div>` : '') +
      `<div class="tot"><span>Total</span><b>${money(sub + (tx || 0) + serv)}${tx === null && canal === 'delivery' ? ' + entrega' : ''}</b></div>` +
      (pct && !noPedido ? `<p class="muted small">Taxa de serviço de ${pctTxt} cobrada no fechamento da conta.</p>` : '') +
      (min && sub < min ? `<p class="c-err">Pedido mínimo${ret ? '' : ' para delivery'}: ${money(min)}. Faltam ${money(min - sub)}.</p>` : '');
    $('kSend').disabled = !cart.length || !C.loja.aberta || (min && sub < min) || (mesaFixa() && !recebe.mesaOk);
    $('kSend').textContent = !C.loja.aberta ? 'Loja fechada agora' : canal === 'delivery' && !balcao ? 'Revisar pedido' : 'Fazer pedido';
    renderTroco();
    espelhaEntrega();
  }
  $('kItems').addEventListener('click', (e) => {
    const ed = e.target.closest('[data-ke]');
    if (ed) { const it = cart[+ed.dataset.ke]; if (it && P[it.produto_id]) abrirProduto(P[it.produto_id], +ed.dataset.ke); return; }
    const m = e.target.closest('[data-km]'), p = e.target.closest('[data-kp]');
    if (m) { const it = cart[+m.dataset.km]; it.quantidade--; if (it.quantidade < 1) cart.splice(+m.dataset.km, 1); }
    else if (p) { const it = cart[+p.dataset.kp]; if (it.quantidade < 99) it.quantidade++; }
    else return;
    salvarCart(); renderCarrinho();
  });
  $('kBairroSel').addEventListener('change', renderCarrinho);

  // ---------- CEP e bairro ----------
  // o cliente digita o CEP; o endereço vem do ViaCEP e o bairro é achado na lista da loja (com a taxa)
  let cidadeUf = '', bairroCep = '', cepStatus = '';
  const normal = (s) => ' ' + String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const ABREV = [[' jd ', ' jardim '], [' jdm ', ' jardim '], [' pq ', ' parque '], [' vl ', ' vila '], [' v ', ' vila '], [' sta ', ' santa '], [' sto ', ' santo '],
    [' res ', ' residencial '], [' cj ', ' conjunto '], [' conj ', ' conjunto '], [' chac ', ' chacara '], [' cid ', ' cidade '], [' n sra ', ' nossa senhora '], [' nsa sra ', ' nossa senhora ']];
  // troca as abreviações (cada uma uma vez por ocorrência; nunca repete sem fim)
  const chaveBairro = (s) => { let t = normal(s); ABREV.forEach(([a, b]) => { if (a !== b) for (let i = 0; i < 20 && t.includes(a); i++) t = t.replace(a, b); }); return t.trim(); };
  function acharBairro(nome, cidade) {
    const k = chaveBairro(nome); if (!k) return null;
    // nome cadastrado ou nome alternativo; com cidade, só bairros da mesma cidade (ou sem cidade informada)
    const c = normal(cidade);
    const lista = ((C.entrega || {}).bairros || []).filter((b) => (chaveBairro(b.bairro) === k || (b.nomes || []).some((n) => chaveBairro(n) === k))
      && (!b.cidade_uf || c.trim() === '' || normal(b.cidade_uf).includes(c)));
    return lista[0] || null;
  }
  const taxaTxt = (t) => (Number(t) > 0 ? 'Entrega ' + money(Number(t)) : 'Entrega grátis');
  function renderBairro() {
    if (canal !== 'delivery' || (C.entrega || {}).por !== 'bairro') return;
    const b = ((C.entrega || {}).bairros || []).find((x) => x.id === $('kBairroSel').value);
    const box = $('kBairroInfo');
    if (!b && porKm === 'buscando') {
      box.className = 'c-bairro-info'; box.innerHTML = '<span>Calculando a entrega para o seu endereço…</span>';
      return;
    }
    if (!b && porKm === true && kmRes && kmRes.ok) {
      box.className = 'c-bairro-info ok';
      box.innerHTML = `<span><small>Entrega para o seu endereço${bairroCep ? ' (' + esc(bairroCep) + ')' : ''}</small><b>${String(Number(kmRes.km).toFixed(1)).replace('.', ',')} km da loja</b></span><strong class="${Number(kmRes.taxa) > 0 ? '' : 'gratis'}">${taxaTxt(kmRes.taxa)}</strong>`;
      $('kBairroLista').textContent = 'Meu bairro tem outro nome: escolher na lista';
      return;
    }
    if (b) {
      box.className = 'c-bairro-info ok';
      box.innerHTML = `<span><small>Bairro</small><b>${esc(b.bairro)}</b>${b.tempo_min ? '<small>Entrega em cerca de ' + b.tempo_min + ' min</small>' : ''}</span><strong class="${Number(b.taxa) > 0 ? '' : 'gratis'}">${taxaTxt(b.taxa)}</strong>`;
      $('kBairroLista').textContent = 'Trocar bairro';
    } else if (combinar) {
      box.className = 'c-bairro-info aviso';
      box.innerHTML = `<span>${bairroCep ? 'O bairro <b>' + esc(bairroCep) + '</b> ainda não está na lista da loja.' : 'Seu bairro não está na lista da loja.'} Você pode pedir assim mesmo: <b>a loja informa a taxa de entrega</b> e você confirma o valor antes de o pedido ir para a cozinha.</span>`;
      $('kBairroLista').textContent = 'Escolher outro bairro na lista';
    } else if (cepStatus === 'fora') {
      box.className = 'c-bairro-info erro';
      box.innerHTML = `<span>Infelizmente, ainda não realizamos entregas para o seu endereço (${esc(bairroCep)}). Você pode consultar outro endereço.</span>`;
      $('kBairroLista').textContent = 'Meu bairro tem outro nome: escolher na lista';
    } else {
      box.className = 'c-bairro-info'; box.innerHTML = '';
      $('kBairroLista').textContent = 'Não sei meu CEP: escolher o bairro na lista';
    }
  }
  // sem o bairro na lista e fora das distâncias: taxa a combinar (se a loja aceita) ou "não entregamos"
  // (com taxa a combinar, a procura é registrada no pedido; sem ela, registra aqui — a loja vê em "Bairros procurados")
  function semBairro(cep) {
    if ((C.entrega || {}).aceitaCombinar) { entrarCombinar(bairroCep); return; }
    SB.rpc('registrar_bairro_procurado', { p_slug: slug, p_bairro: bairroCep, p_cidade_uf: cidadeUf || null, p_cep: cep }).catch(() => {});
    cepStatus = 'fora'; combinar = false; escolheBairro('');
  }
  let porKm = false;   // true: o bairro não está na lista, mas o endereço está dentro das distâncias da loja
  async function reservaKm(cep, end) {
    const seq = ++localSeq;
    porKm = 'buscando'; combinar = false; kmRes = null; geo = null; escolheBairro('');
    const g = await GeoCep.local(cep, { rua: end.logradouro, cidade: end.localidade, uf: end.uf });
    if (seq !== localSeq) return;
    if (g) {
      geo = { lat: g.lat, lng: g.lng }; kmFonte = g.fonte;
      try { kmRes = await SB.rpc('taxa_entrega', { p_slug: slug, p_lat: g.lat, p_lng: g.lng }); } catch (e) { kmRes = null; }
      if (seq !== localSeq) return;
    }
    if (kmRes && kmRes.ok) { porKm = true; cepStatus = 'ok'; escolheBairro(''); return; }
    porKm = false; kmRes = null;
    semBairro(cep);
  }
  function escolheBairro(id) { if (id) combinar = false; $('kBairroSel').value = id || ''; renderBairro(); atualizaBairroTxt(); renderCarrinho(); guardaRascunho(); }
  function atualizaBairroTxt() {
    const porBairro = canal === 'delivery' && (C.entrega || {}).por === 'bairro';
    $('kBairroTxtBox').hidden = canal !== 'delivery' || ehRetira() || (porBairro && !combinar);
    $('kBairroTxtT').textContent = porBairro && combinar ? 'Seu bairro' : 'Bairro';
  }
  function entrarCombinar(nome) {
    combinar = true; cepStatus = 'combinar';
    if (nome) $('kBairroTxt').value = nome;
    escolheBairro('');
  }
  let cepSeq = 0;
  async function buscarCep(silencioso) {
    const cep = digits($('kCep').value);
    if (cep.length !== 8) return;
    const seq = ++cepSeq;
    porKm = false; ++localSeq;
    $('kCepMsg').className = 'c-cep-msg'; $('kCepMsg').textContent = 'Buscando endereço…';
    let r = null;
    try {
      const resp = await fetch('https://viacep.com.br/ws/' + cep + '/json/');
      r = resp.ok ? await resp.json() : null;
    } catch (e) { r = null; }
    if (seq !== cepSeq) return;
    if (!r) { $('kCepMsg').className = 'c-cep-msg erro'; $('kCepMsg').textContent = 'Não foi possível buscar o CEP agora. Preencha o endereço e escolha o bairro na lista.'; return; }
    if (r.erro) { $('kCepMsg').className = 'c-cep-msg erro'; $('kCepMsg').textContent = 'CEP não encontrado. Confira os números ou escolha o bairro na lista.'; cepStatus = ''; escolheBairro(''); return; }
    $('kCepMsg').textContent = [r.localidade, r.uf].filter(Boolean).join(' / ');
    cidadeUf = [r.localidade, r.uf].filter(Boolean).join('/');
    if (r.logradouro) $('kRua').value = r.logradouro;
    bairroCep = r.bairro || '';
    $('kBairroTxt').value = bairroCep || $('kBairroTxt').value;
    if ((C.entrega || {}).por === 'distancia') localPorCep(cep, { rua: r.logradouro, cidade: r.localidade, uf: r.uf });
    if ((C.entrega || {}).por === 'bairro') {
      const b = acharBairro(bairroCep, r.localidade);
      cepStatus = b ? 'ok' : (bairroCep ? 'fora' : '');
      if (!bairroCep) { $('kCepMsg').className = 'c-cep-msg erro'; $('kCepMsg').textContent = 'Esse CEP não informa o bairro. Escolha o bairro na lista.'; }
      if (!b && bairroCep) {
        // bairro fora da lista (às vezes é o mesmo lugar com outro nome): tenta o preço por distância da loja
        if ((C.entrega || {}).porDistancia) { reservaKm(cep, r); guardaRascunho(); return; }
        semBairro(cep); return;
      }
      combinar = false;
      escolheBairro(b ? b.id : '');
    }
    guardaRascunho();
    if (!silencioso) { if (r.logradouro) $('kNum').focus(); else $('kRua').focus(); }
  }
  // ---------- entrega por distância: localização do CEP e taxa antes de enviar ----------
  let kmRes = null, kmFonte = '';
  function renderKm(estado) {
    const box = $('kKmInfo');
    if (estado === 'buscando') { box.className = 'c-bairro-info'; box.innerHTML = '<span>Calculando a entrega…</span>'; return; }
    if (!kmRes) { box.className = 'c-bairro-info'; box.innerHTML = estado ? `<span>${esc(estado)}</span>` : ''; return; }
    const km = (n) => String(Number(n).toFixed(1)).replace('.', ',') + ' km';
    if (kmRes.ok) {
      box.className = 'c-bairro-info ok';
      box.innerHTML = `<span><small>Distância até a loja</small><b>${km(kmRes.km)}</b><a class="c-mapa" href="https://www.google.com/maps?q=${geo.lat},${geo.lng}" target="_blank" rel="noopener">Conferir no mapa</a>${kmFonte === 'osm' ? '<small>Localização © OpenStreetMap</small>' : ''}</span><strong class="${Number(kmRes.taxa) > 0 ? '' : 'gratis'}">${taxaTxt(kmRes.taxa)}</strong>`;
    } else if (kmRes.motivo === 'fora') {
      box.className = 'c-bairro-info erro';
      box.innerHTML = `<span>Seu endereço fica a ${km(kmRes.km)} da loja. A loja entrega até ${km(kmRes.max_km || 0)}.</span>`;
    } else {
      box.className = 'c-bairro-info'; box.innerHTML = '<span>A taxa de entrega é calculada quando você enviar o pedido.</span>';
    }
  }
  async function calcularKm() {
    if (!geo) return;
    renderKm('buscando');
    try { kmRes = await SB.rpc('taxa_entrega', { p_slug: slug, p_lat: geo.lat, p_lng: geo.lng }); }
    catch (e) { kmRes = { ok: false, motivo: 'sem_011' }; }
    renderKm(); renderCarrinho();
  }
  let localSeq = 0;
  async function localPorCep(cep, end) {
    const seq = ++localSeq;
    geo = null; kmRes = null; renderKm('buscando'); renderCarrinho();
    const r = await GeoCep.local(cep, end);
    if (seq !== localSeq) return;
    if (!r) { renderKm('Não conseguimos localizar esse CEP. Toque em "usar a localização do celular" abaixo.'); return; }
    geo = { lat: r.lat, lng: r.lng }; kmFonte = r.fonte;
    await calcularKm();
  }
  $('kCep').addEventListener('input', (e) => {
    const d = digits(e.target.value).slice(0, 8);
    e.target.value = d.length > 5 ? d.slice(0, 5) + '-' + d.slice(5) : d;
    if (d.length === 8) buscarCep(); else { $('kCepMsg').textContent = ''; }
  });
  // lista de bairros com busca
  function renderListaBairros() {
    const q = chaveBairro($('bBusca').value);
    const lista = ((C.entrega || {}).bairros || []).slice().sort((a, b) => a.bairro.localeCompare(b.bairro, 'pt-BR'))
      .filter((b) => !q || chaveBairro(b.bairro).includes(q));
    const cidades = new Set(((C.entrega || {}).bairros || []).map((b) => (b.cidade_uf || '').trim()).filter(Boolean));
    $('bList').innerHTML = lista.length ? lista.map((b) => `<button type="button" role="listitem" class="c-bitem ${b.id === $('kBairroSel').value ? 'on' : ''}" data-bairro="${b.id}">
        <span><b>${esc(b.bairro)}</b>${cidades.size > 1 && b.cidade_uf ? `<small>${esc(b.cidade_uf)}</small>` : ''}</span></button>`).join('')
      : '<p class="muted small">Nenhum bairro com esse nome. A loja pode não entregar na sua região.</p>';
    if ((C.entrega || {}).aceitaCombinar) $('bList').innerHTML += '<button type="button" class="c-btn ghost full c-naolista" id="bNaoLista">Meu bairro não está na lista</button>';
  }
  $('kBairroLista').addEventListener('click', () => { $('bBusca').value = ''; renderListaBairros(); abrir('bSheet'); setTimeout(() => $('bBusca').focus(), 50); });
  $('bBusca').addEventListener('input', renderListaBairros);
  $('bList').addEventListener('click', (e) => {
    if (e.target.closest('#bNaoLista')) { fechar('bSheet'); entrarCombinar($('bBusca').value.trim() || $('kBairroTxt').value.trim()); setTimeout(() => $('kBairroTxt').focus(), 60); return; }
    const b = e.target.closest('[data-bairro]'); if (!b) return;
    // trocou para outro bairro: o endereço antigo não vale mais (rua, número e CEP são de outro lugar)
    const novo = ((C.entrega || {}).bairros || []).find((x) => x.id === b.dataset.bairro);
    const atual = chaveBairro($('kBairroTxt').value);
    const mesmo = !!novo && !!atual && (chaveBairro(novo.bairro) === atual || (novo.nomes || []).some((n) => chaveBairro(n) === atual));
    const trocou = !!novo && !!atual && !mesmo && ($('kRua').value.trim() || $('kNum').value.trim() || digits($('kCep').value));
    if (trocou) {
      ['kCep', 'kRua', 'kNum', 'kComp', 'kRef'].forEach((id) => { $(id).value = ''; });
      cidadeUf = ''; geo = null; kmRes = null; porKm = false; bairroCep = '';
      $('kCepMsg').className = 'c-cep-msg'; $('kCepMsg').textContent = 'Bairro trocado para ' + novo.bairro + ': informe a rua e o número do novo endereço.';
    }
    if (novo) $('kBairroTxt').value = novo.bairro;
    if (!trocou && /^Bairro trocado/.test($('kCepMsg').textContent)) $('kCepMsg').textContent = '';
    cepStatus = 'ok'; escolheBairro(b.dataset.bairro); fechar('bSheet');
    if (trocou) { renderEndSel(); setTimeout(() => $('kRua').focus(), 60); }
  });
  $('bClose').addEventListener('click', () => fechar('bSheet'));
  $('kTel').addEventListener('input', (e) => {
    e.target.value = maskPhone(e.target.value);
    const me = store.get(ME_KEY) || {}; me.telEm = Date.now(); store.set(ME_KEY, me);
  });
  // número escondido: se o cliente começar a digitar, o campo limpa e vale o número novo
  $('kTel').addEventListener('beforeinput', () => {
    if (!telReal) return;
    telReal = ''; $('kTel').value = ''; $('kTelHint').hidden = true;
  });
  $('kMesa').addEventListener('input', () => { conferirMesa = false; $('kMesaAviso').hidden = true; $('kMesaBox').classList.remove('c-conferir'); });
  $('rContinua').addEventListener('click', () => { conferirMesa = true; marcaAtividade(); fechar('rSheet'); });
  $('rNovo').addEventListener('click', () => {
    cart = [];
    const r = store.get(DRAFT_KEY) || {};
    store.set(DRAFT_KEY, { kNome: r.kNome || '', kTel: r.kTel || '' });   // nome e WhatsApp ficam; mesa, pagamento, troco e observações não
    ['kMesa', 'kTroco', 'kObs'].forEach((id) => { $(id).value = ''; });
    salvarCart(); fechar('rSheet'); toast('Pedido novo');
  });
  $('kTroco').addEventListener('input', (e) => { e.target.value = maskPrice(e.target.value); renderTroco(); });
  $('kSemTroco').addEventListener('change', () => { $('kTroco').disabled = $('kSemTroco').checked; renderTroco(); });
  function marcaForma() {
    const f = document.querySelector('input[name=kForma]:checked');
    // marca de verde a forma escolhida (também em navegadores sem :has)
    document.querySelectorAll('#kPay .c-radio').forEach((l) => l.classList.toggle('on', !!f && l.contains(f)));
    $('kTrocoBox').hidden = !f || f.dataset.tipo !== 'dinheiro';
    renderTroco();
  }
  $('kPay').addEventListener('change', marcaForma);
  function guardaRascunho() {
    marcaAtividade();
    const r = {};
    CAMPOS.forEach((id) => { r[id] = $(id).value; });
    if (telReal) r.kTel = maskPhone(telReal);
    r.bairro = $('kBairroSel').value;
    r.semTroco = $('kSemTroco').checked;
    const f = document.querySelector('input[name=kForma]:checked');
    r.forma = f ? f.value : '';
    if (!balcao) store.set(DRAFT_KEY, r);   // no balcão cada pedido começa limpo
  }
  $('kForm').addEventListener('input', guardaRascunho);
  $('kForm').addEventListener('change', guardaRascunho);
  function renderTroco() {
    const tx = taxaEntrega();
    const total = subtotal() + (tx || 0);
    const v = num($('kTroco').value);
    $('kTrocoMsg').textContent = $('kSemTroco').checked || !v ? '' : v < total ? 'O valor é menor que o total (' + money(total) + ').' : 'Troco: ' + money(v - total) + (tx === null && canal === 'delivery' ? ' (antes da taxa de entrega)' : '');
  }
  // localização para entrega por distância
  let geo = null;
  $('kGeo').addEventListener('click', () => {
    if (!navigator.geolocation) { $('kGeoMsg').textContent = 'Este celular não informa a localização.'; return; }
    $('kGeoMsg').textContent = 'Pegando sua localização…';
    navigator.geolocation.getCurrentPosition((p) => {
      geo = { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6) };
      $('kGeoMsg').textContent = 'Usando a localização do celular. Confira se você está no endereço de entrega.';
      kmFonte = 'gps'; localSeq++; calcularKm();
    }, () => { $('kGeoMsg').textContent = 'Não foi possível pegar a localização. Permita o acesso à localização e tente de novo.'; }, { enableHighAccuracy: true, timeout: 20000 });
  });

  $('kForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = (m, el) => {
      if (m) revisado = false;
      if (m && el && !$('kEntregaBox').hidden && $('kEndBox').contains(el)) { $('kErr').textContent = m + ' Confira o endereço de entrega no Perfil.'; return; }
      $('kErr').textContent = m; if (el) el.focus();
    };
    err('');
    if (!cart.length) return err('Seu carrinho está vazio.');
    const nome = $('kNome').value.trim(), tel = telReal || digits($('kTel').value);
    // todos os campos obrigatórios que faltam ficam em vermelho de uma vez (nome, WhatsApp, mesa, endereço, pagamento, troco)
    const falta = [];
    const retF = ehRetira(), fF = contaAberta() ? null : document.querySelector('input[name=kForma]:checked');
    if (!nome) falta.push(['kNome', 'seu nome']);
    if (canal === 'delivery' && tel.length < 10) falta.push(['kTel', 'WhatsApp com DDD']);
    if (canal === 'loja' && !mesaFixa() && !comanda() && !viagem() && !$('kMesa').value.trim()) falta.push(['kMesa', 'número da mesa']);
    if (canal === 'delivery' && !retF && !$('kEntregaBox').hidden && !(store.get(ENDS_KEY) || []).length) falta.push(['kEntregaBox', 'endereço de entrega']);
    if (!contaAberta() && C.formas_pagamento.length && !fF) falta.push(['kPay', 'forma de pagamento']);
    if (fF && fF.dataset.tipo === 'dinheiro' && !$('kSemTroco').checked && !num($('kTroco').value)) falta.push(['kTroco', 'valor para o troco']);
    marcaFalta(falta.map(([id]) => id));
    if (falta.length) {
      if (falta.some(([id]) => id === 'kNome' || id === 'kTel')) $('kDadosBox').hidden = false;
      const lista = falta.map(([, t]) => t);
      err('Falta preencher: ' + (lista.length > 1 ? lista.slice(0, -1).join(', ') + ' e ' + lista[lista.length - 1] : lista[0]) + '.');
      const el = $(falta[0][0]); el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const foco = el.matches('input') ? el : el.querySelector('input, button'); if (foco) setTimeout(() => foco.focus({ preventScroll: true }), 300);
      return;
    }
    if (!nome) return err('Informe seu nome.', $('kNome'));
    if (mesaFixa() && !recebe.mesaOk) return err('Mesa não identificada. Leia o QR Code que está na sua mesa.');
    if (canal === 'loja' && !mesaFixa() && !comanda() && !viagem() && !$('kMesa').value.trim()) return err('Informe o número da mesa.', $('kMesa'));
    if (canal === 'delivery' && tel.length < 10) return err('Informe seu WhatsApp com DDD.', $('kTel'));
    if (tel && tel.length < 10) return err('WhatsApp incompleto: informe com DDD.', $('kTel'));
    const ent = C.entrega || {};
    let bairro = $('kBairroTxt').value.trim();
    const ret = ehRetira();
    if (canal === 'delivery' && !ret) {
      if (ent.por === 'bairro') {
        const b = (ent.bairros || []).find((x) => x.id === $('kBairroSel').value);
        if (!b && combinar) { if (!bairro) return err('Digite o nome do seu bairro.', $('kBairroTxt')); }
        else if (!b && porKm === 'buscando') return err('Aguarde: estamos calculando a entrega para o seu endereço.', $('kCep'));
        else if (!b && porKm === true && kmRes && kmRes.ok) { bairro = bairro || bairroCep || ''; if (!bairro) return err('Digite o nome do seu bairro.', $('kBairroTxt')); }
        else if (!b) return err(cepStatus === 'fora' ? 'Infelizmente, ainda não realizamos entregas para o seu endereço. Se o seu bairro tem outro nome, escolha na lista.' : 'Informe o CEP ou escolha o bairro na lista.', digits($('kCep').value).length === 8 ? $('kBairroLista') : $('kCep'));
        else bairro = b.bairro;
      }
    }
    if (canal === 'delivery' && !ret) {
      if (!$('kRua').value.trim()) return err('Informe a rua.', $('kRua'));
      if (!$('kNum').value.trim()) return err('Informe o número.', $('kNum'));
      if (!bairro) return err('Informe o bairro.', $('kBairroTxt'));
      if (ent.por === 'distancia' && !geo) return err('Informe o CEP para calcular a entrega.', $('kCep'));
      if (ent.por === 'distancia' && kmRes && kmRes.motivo === 'fora') return err('Esse endereço fica fora da área de entrega da loja.', $('kCep'));
    }
    const f = contaAberta() ? null : document.querySelector('input[name=kForma]:checked');
    if (!f && !contaAberta()) return err('Escolha a forma de pagamento.');
    let pagoCom = null;
    if (f && f.dataset.tipo === 'dinheiro' && !$('kSemTroco').checked) {
      pagoCom = num($('kTroco').value);
      if (!pagoCom) return err('Informe com quanto vai pagar, ou marque "Não preciso de troco".', $('kTroco'));
    }
    const pedido = {
      loja: slug, canal, tipo: viagem() ? 'viagem' : undefined,
      mesa: canal === 'loja' && !viagem() ? (mesaFixa() ? String(Number(mesaQr)) : $('kMesa').value.trim()) : undefined,
      mesa_chave: mesaFixa() && !balcao ? mesaK : undefined, conta_token: comanda() ? (store.get(CONTA_KEY) || undefined) : undefined,
      balcao_chave: balcao ? balcaoK : undefined, pago_agora: balcao && !$('kPagoBox').hidden ? $('kPagoAgora').checked : undefined,
      cliente: { nome, telefone: tel || undefined, aceita_promocoes: tel && $('kPromo').checked ? true : undefined },
      receber: canal === 'delivery' ? (ret ? 'retirada' : 'entrega') : undefined,   // script 020
      retirada_por: canal === 'delivery' && ret ? ($('kRetPor').value.trim() || undefined) : undefined,
      taxa_a_combinar: canal === 'delivery' && !ret && ent.por === 'bairro' && combinar && !$('kBairroSel').value ? true : undefined,
      endereco: canal === 'delivery' && !ret ? { cep: digits($('kCep').value) || undefined, cidade_uf: cidadeUf || undefined, rua: $('kRua').value.trim(), numero: $('kNum').value.trim(), complemento: $('kComp').value.trim(), bairro, referencia: $('kRef').value.trim(), latitude: geo && geo.lat, longitude: geo && geo.lng } : undefined,
      entrega_bairro_id: canal === 'delivery' && !ret && ent.por === 'bairro' ? $('kBairroSel').value : undefined,
      forma_pagamento_id: f ? f.value : undefined, pago_com: pagoCom || undefined,
      observacoes: $('kObs').value.trim() || undefined,
      acomps_pedido: acPed.size ? [...acPed] : undefined,
      itens: cart.map((it) => ({ produto_id: it.produto_id, quantidade: it.quantidade, sem: it.sem, sugestoes: it.sugestoes, escolhas: it.escolhas, observacao: it.observacao, acomps: it.acomps && it.acomps.length ? it.acomps : undefined }))
    };
    // delivery e retira: mostra o resumo para o cliente conferir; só envia depois de confirmar
    if (canal === 'delivery' && !balcao && !revisado) { abrirRevisao(pedido, f, ret); return; }
    revisado = false;
    $('kSend').disabled = true; $('kSend').textContent = 'Enviando…';
    let r;
    try { r = await SB.rpc('criar_pedido', { p_pedido: pedido }); }
    catch (ex) {
      err(ex.message);
      $('kSend').disabled = false; $('kSend').textContent = canal === 'delivery' && !balcao ? 'Revisar pedido' : 'Fazer pedido';
      // item que saiu do cardápio: recarrega para o cliente ver o que mudou
      if (/não está mais disponível|Atualize o cardápio/i.test(ex.message)) { const keep = cart; await iniciar(); cart = keep.filter((it) => P[it.produto_id]); salvarCart(); renderCarrinho(); }
      return;
    }
    if (!balcao) {
      const meAntes = store.get(ME_KEY) || {};
      const end = { cep: $('kCep').value, cidade_uf: cidadeUf, rua: $('kRua').value.trim(), num: $('kNum').value.trim(), comp: $('kComp').value.trim(), ref: $('kRef').value.trim(), bairro: $('kBairroTxt').value.trim(), bairro_id: $('kBairroSel').value };
      // retirada não tem endereço: o endereço guardado continua o mesmo
      store.set(ME_KEY, { ...(canal === 'delivery' && ret ? meAntes : end), nome, tel: tel ? maskPhone(tel) : '', telEm: Date.now(), promo: !!meAntes.promo || ($('kPromo').checked && !$('kPromoBox').hidden) });
      if (canal === 'delivery' && !ret) guardaEndereco(end);
      if (canal === 'delivery' && r.token) guardaMeuPedido(r.token);
    }
    cart = []; acPed.clear(); salvarCart();
    if (balcao) { ['kNome', 'kTel'].forEach((id) => { $(id).value = ''; }); telReal = ''; $('kPromo').checked = false; delete $('kPagoBox').dataset.feito; }
    else store.set(DRAFT_KEY, { kNome: nome, kMesa: $('kMesa').value, kTel: tel ? maskPhone(tel) : '' });
    conferirMesa = false;
    ['kTroco', 'kObs'].forEach((id) => { $(id).value = ''; });
    $('kSemTroco').checked = false; $('kTroco').disabled = false;
    fechar('kSheet');
    if (balcao) { balcaoFeito(r, f ? f.dataset.tipo : null); return; }
    if (r.conta_token) { store.set(CONTA_KEY, r.conta_token); verConta(); }
    mostrarFeito(r, f ? f.dataset.tipo : null);
  });

  // ---------- pedido feito ----------
  function mostrarFeito(r, tipo) {
    $('dTitle').textContent = 'Pedido nº ' + r.numero + ' registrado';
    $('dTaxa').hidden = true; $('dStatus').hidden = true; clearInterval(acompT);
    $('dInfo').innerHTML = `Total: <b>${money(r.total)}</b>${Number(r.taxa_entrega) ? ' (entrega ' + money(r.taxa_entrega) + ')' : ''}${r.troco !== null && r.troco !== undefined ? ' · Troco: <b>' + money(r.troco) + '</b>' : ''}`;
    $('dWa').href = 'https://wa.me/' + r.whatsapp + '?text=' + encodeURIComponent(r.texto_whatsapp);
    // painel da cozinha: o pedido já chegou; WhatsApp só se a loja também recebe por lá
    // pagamento: Pix (e mesa "só depois de pago") esperam a loja confirmar; conta aberta paga no final
    $('dWa').hidden = !recebe.whatsapp;
    let m = '';
    if (r.comanda) m = `<span class="c-comanda">Sua comanda: <b>${esc(r.mesa)}</b></span>Guarde este número: a loja chama por ele. `;
    if (r.viagem) m = `<span class="c-comanda">Seu pedido: <b>nº ${esc(r.numero)}</b></span>Guarde este número: a loja chama por ele. `;
    if (r.conta_aberta) m += (r.comanda ? 'Pode continuar pedindo pela mesma comanda: você paga tudo no final. ' : '<b>Pedido na conta da mesa.</b> Pode continuar pedindo: você paga tudo no final. ');
    else if (r.aguarda_pagamento) m = '<b>Falta o pagamento.</b> ' + (tipo === 'pix' ? 'Pague com o Pix acima. ' : 'Pague no caixa ou com o atendente. ') + 'Seu pedido vai para a cozinha assim que a loja confirmar o pagamento. ';
    if (!recebe.kds) m += '<b>Último passo:</b> envie o pedido para a loja pelo WhatsApp.';
    else {
      if (!r.aguarda_pagamento) m += r.viagem ? '<b>Seu pedido já foi para a cozinha.</b>' + (recebe.viagemPag === 'retirada' ? ' Você paga na retirada.' : '') : canal === 'loja' ? (r.conta_aberta ? 'Ele já foi para a cozinha.' : '<b>Seu pedido já foi para a cozinha.</b> É só aguardar na mesa.') : '<b>Seu pedido já chegou na loja.</b>';
      if (recebe.whatsapp) m += ' Se quiser, envie também pelo WhatsApp.';
    }
    if (r.retirada) m = '<b>Pedido para retirar na loja' + (C.loja.endereco ? ' (' + esc(C.loja.endereco) + ')' : '') + '.</b> Acompanhe na aba Pedidos: lá aparece quando estiver pronto. ' + m;
    else if (canal === 'delivery' && temTab()) m += ' Acompanhe o pedido na aba Pedidos.';
    if ((r.comanda || r.viagem) && r.token) { store.set(MEUPED_KEY, { token: r.token, numero: r.numero, mesa: r.mesa }); acompanharComanda(); }
    $('dPasso').innerHTML = m.trim();
    $('dWa').textContent = recebe.kds ? 'Enviar também pelo WhatsApp' : 'Enviar pedido pelo WhatsApp';
    mostrarPix(tipo, r.total);
    if (r.taxa_a_combinar) {
      // a loja informa a taxa; Pix e WhatsApp só depois que o cliente confirmar o valor
      $('dPix').hidden = true; $('dWa').hidden = true;
      $('dPasso').innerHTML = '<b>Aguardando a loja informar a taxa de entrega.</b> Não feche esta tela: você confirma o valor aqui antes de o pedido ir para a cozinha.';
      acompanhar(r.token, tipo, r.whatsapp);
    }
    abrir('dSheet');
  }
  function mostrarPix(tipo, total) {
    const pix = tipo === 'pix' && C.pix ? brcode(C.pix, Number(total)) : '';
    $('dPix').hidden = !pix;
    if (pix) { $('dPixCode').value = pix; $('dPixQr').innerHTML = QR.svg(pix, { label: 'QR Code Pix' }); }
  }
  // ---------- taxa a combinar: o cliente acompanha e confirma ----------
  let acompT = null, acomp = null;
  async function acompanhar(token, tipo, whats) {
    acomp = { token, tipo, whats };
    store.set(ACOMP_KEY, acomp);
    clearInterval(acompT);
    const passo = async () => {
      let p;
      try { p = await SB.rpc('pedido_acompanhar', { p_slug: slug, p_token: token }); } catch (e) { return; }
      if (!p) return;
      const st = p.taxa_status + ':' + p.situacao + ':' + p.total;
      if (st === acomp.ultimo) return;     // nada mudou: não redesenha (não atrapalha o clique)
      acomp.ultimo = st;
      const box = $('dTaxa'); box.hidden = false;
      if (p.taxa_status === 'aguardando_loja') {
        box.className = 'c-taxa-comb'; box.innerHTML = '<span class="c-spin" aria-hidden="true"></span><span>A loja está vendo a taxa de entrega para <b>' + esc(p.bairro || 'o seu bairro') + '</b>…</span>';
      } else if (p.taxa_status === 'aguardando_cliente') {
        box.className = 'c-taxa-comb ok';
        box.innerHTML = `<p>Taxa de entrega: <b>${money(Number(p.taxa_entrega))}</b></p><p class="c-taxa-tot">Total do pedido: <b>${money(Number(p.total))}</b></p>
          ${p.troco != null ? '<p class="muted small">Troco: ' + money(Number(p.troco)) + '</p>' : ''}
          <div class="c-taxa-bt"><button type="button" class="c-btn ghost" id="dTaxaNao">Cancelar pedido</button><button type="button" class="c-btn" id="dTaxaOk">Confirmar pedido</button></div>`;
      } else if (p.taxa_status === 'aceita') {
        clearInterval(acompT); store.set(ACOMP_KEY, null);
        box.className = 'c-taxa-comb ok'; box.innerHTML = `<p><b>Pedido confirmado.</b> Total: ${money(Number(p.total))} (entrega ${money(Number(p.taxa_entrega))}).</p>`;
        $('dInfo').innerHTML = 'Total: <b>' + money(Number(p.total)) + '</b> (entrega ' + money(Number(p.taxa_entrega)) + ')';
        mostrarPix(tipo, p.total);
        $('dWa').hidden = !recebe.whatsapp;
        if (whats) $('dWa').href = 'https://wa.me/' + whats + '?text=' + encodeURIComponent(p.texto_whatsapp || '');
        $('dPasso').innerHTML = tipo === 'pix' && p.situacao !== 'cancelado' ? '<b>Pague com o Pix acima.</b> ' + (recebe.kds ? 'Assim que a loja confirmar o pagamento, seu pedido vai para a cozinha.' : '') : (recebe.kds ? '<b>Seu pedido já chegou na cozinha.</b>' : '<b>Último passo:</b> envie o pedido para a loja pelo WhatsApp.');
      } else {
        clearInterval(acompT); store.set(ACOMP_KEY, null);
        box.className = 'c-taxa-comb erro'; box.innerHTML = '<p>Infelizmente, a loja não realiza entregas para o seu endereço. <b>O pedido foi cancelado.</b></p>';
        $('dPasso').innerHTML = '';
      }
    };
    acomp.passo = passo;
    await passo();
    if (store.get(ACOMP_KEY)) acompT = setInterval(() => { if (!document.hidden) passo(); }, 4000);
  }
  $('dTaxa').addEventListener('click', async (e) => {
    const ok = e.target.closest('#dTaxaOk'), nao = e.target.closest('#dTaxaNao');
    if (!ok && !nao || !acomp) return;
    e.target.disabled = true;
    try { await SB.rpc('pedido_responder_taxa', { p_slug: slug, p_token: acomp.token, p_aceita: !!ok }); }
    catch (ex) { toast(ex.message, true); e.target.disabled = false; return; }
    if (acomp.passo) acomp.passo();
  });
  $('dPixCopy').addEventListener('click', () => {
    const v = $('dPixCode').value;
    (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(() => toast('Código Pix copiado'), () => { $('dPixCode').select(); toast('Selecione e copie o código'); });
  });
  $('dNew').addEventListener('click', () => { fechar('dSheet'); if (temTab()) irPara('menu'); window.scrollTo(0, 0); });

  // ---------- conta da mesa (conta aberta: paga no final) ----------
  let conta = null;
  async function verConta() {
    const tk = store.get(CONTA_KEY);
    if (!tk || canal !== 'loja' || balcao) { $('cContaBtn').hidden = true; return; }
    try { conta = await SB.rpc('conta_mesa', { p_slug: slug, p_token: tk }); } catch (e) { return; }
    // conta fechada (ou de outro dia): esquece, o próximo pedido abre uma nova
    if (!conta || !conta.aberta) { store.del ? store.del(CONTA_KEY) : store.set(CONTA_KEY, null); $('cContaBtn').hidden = true; if (!$('mSheet').hidden && conta) desenharConta(); return; }
    $('cContaBtn').hidden = false;
    $('cContaTxt').textContent = conta.tipo === 'comanda' ? 'Minha comanda' : 'Minha conta';
    $('cContaTot').textContent = money(Number(conta.total));
    if (!$('mSheet').hidden) desenharConta();
  }
  function desenharConta() {
    $('mTitle').textContent = (conta.tipo === 'comanda' ? 'Comanda ' : 'Conta da mesa ') + conta.mesa;
    const sv = Number(conta.taxa_servico || 0);
    $('mServ').hidden = !sv;
    if (sv) $('mServ').innerHTML = `<span>Itens</span><b>${money(Number(conta.subtotal))}</b><span>Taxa de serviço${conta.taxa_servico_pct ? ' (' + String(Number(conta.taxa_servico_pct)).replace('.', ',') + '%)' : ''}</span><b>${money(sv)}</b>`;
    $('mInfo').textContent = conta.aberta ? 'Aberta às ' + new Date(conta.aberta_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : 'Conta fechada' + (conta.forma ? ' · pago com ' + conta.forma : '') + '. Obrigado!';
    $('mList').innerHTML = conta.pedidos.map((p) => `<div class="c-conta-ped ${p.situacao === 'cancelado' ? 'cancelado' : ''}">
      <p><b>Pedido nº ${p.numero}</b> · ${esc(p.cliente)} · ${new Date(p.criado_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}${p.situacao === 'cancelado' ? ' · cancelado' : ''}<span>${money(Number(p.total))}</span></p>
      <ul>${p.itens.map((i) => `<li class="${i.sugestao ? 'sug' : ''}"><span>${i.sugestao ? '+ ' : i.quantidade + 'x '}${esc(i.nome)}</span><span>${money(Number(i.total))}</span></li>`).join('')}</ul>
    </div>`).join('');
    $('mTotal').textContent = money(Number(conta.total));
    $('mNota').hidden = !conta.aberta || conta.tipo === 'comanda';
    // pedir a conta (mesa)
    const pode = conta.aberta && conta.tipo !== 'comanda';
    $('mPedir').hidden = !pode || conta.conta_pedida;
    $('mPedida').hidden = !pode || !conta.conta_pedida;
  }
  $('cContaBtn').addEventListener('click', async () => { if (conta) desenharConta(); abrir('mSheet'); await verConta(); });
  $('mClose').addEventListener('click', () => fechar('mSheet'));
  $('mPedir').addEventListener('click', async () => {
    $('mPedir').disabled = true;
    try { await SB.rpc('conta_pedir', { p_slug: slug, p_token: store.get(CONTA_KEY) }); conta.conta_pedida = true; desenharConta(); }
    catch (e) { toast(e.message, true); }
    $('mPedir').disabled = false;
  });
  setInterval(() => { if (!document.hidden && store.get(CONTA_KEY)) verConta(); }, 30000);

  // ---------- Pix copia e cola (BR Code estático com valor) ----------
  const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 .\-]/g, '').toUpperCase().trim();
  function chavePix(p) {
    const c = String(p.chave || '').trim();
    if (p.tipo === 'telefone') { const d = digits(c); return '+' + (d.length <= 11 ? '55' + d : d); }
    if (p.tipo === 'cpf' || p.tipo === 'cnpj') return digits(c);
    if (p.tipo === 'email') return c.toLowerCase();
    return c;
  }
  function crc16(s) {
    let c = 0xffff;
    for (const b of new TextEncoder().encode(s)) {
      c ^= b << 8;
      for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    }
    return c.toString(16).toUpperCase().padStart(4, '0');
  }
  function brcode(pix, valor) {
    const f = (id, v) => id + String(v.length).padStart(2, '0') + v;
    const nome = semAcento(pix.nome).slice(0, 25) || 'LOJA';
    const cidade = semAcento(pix.cidade).slice(0, 15) || 'BRASIL';
    const s = f('00', '01') + f('26', f('00', 'br.gov.bcb.pix') + f('01', chavePix(pix))) + f('52', '0000') + f('53', '986') +
      f('54', valor.toFixed(2)) + f('58', 'BR') + f('59', nome) + f('60', cidade) + f('62', f('05', '***')) + '6304';
    return s + crc16(s);
  }
  window.__brcode = brcode; // usado nos testes

  // ---------- autorização para promoções: só aparece quando o cliente informa o WhatsApp ----------
  function renderPromo() {
    const tem = (telReal || digits($('kTel').value)).length >= 10 || /\*{4}$/.test($('kTel').value);
    $('kPromoBox').hidden = !tem;
    if (!tem) $('kPromo').checked = false;
  }
  $('kTel').addEventListener('input', renderPromo);

  // ---------- pedido lançado pelo Painel de atendimento (caixa ou garçom) ----------
  function iniciarBalcao() {
    document.title = 'Lançar pedido · ' + C.loja.nome;
    const bar = document.createElement('div');
    bar.className = 'c-balcao-bar';
    bar.innerHTML = `<span>Lançando pedido · ${viagem() ? 'Para viagem' : 'Mesa ' + esc(Number(mesaQr))}</span>${window.parent !== window ? '<button type="button" id="cBalcaoX">Fechar</button>' : ''}`;
    document.body.prepend(bar);
    const x = $('cBalcaoX'); if (x) x.addEventListener('click', () => window.parent.postMessage({ pf: 'balcao-fechar' }, location.origin));
    $('cInstalar').hidden = true;
  }
  function balcaoFeito(r, tipo) {
    if (window.parent !== window) window.parent.postMessage({ pf: 'balcao-lancado', numero: r.numero, total: r.total, aguarda: !!r.aguarda_pagamento }, location.origin);
    $('dTitle').textContent = 'Pedido nº ' + r.numero + ' lançado';
    $('dTaxa').hidden = true; $('dStatus').hidden = true; $('dWa').hidden = true;
    $('dInfo').innerHTML = `Total: <b>${money(r.total)}</b>${r.troco !== null && r.troco !== undefined ? ' · Troco: <b>' + money(r.troco) + '</b>' : ''}`;
    $('dPasso').innerHTML = r.conta_aberta ? 'Entrou na conta da mesa e já foi para a cozinha.' : r.aguarda_pagamento ? '<b>Aguardando pagamento.</b> Confirme no Painel de atendimento quando receber.' : 'Já foi para a cozinha.';
    mostrarPix(r.aguarda_pagamento ? tipo : null, r.total);   // Pix pendente: o cliente paga lendo o QR na tela do caixa
    abrir('dSheet');
  }

  // ---------- comanda (balcão): o cliente acompanha e é avisado quando fica pronto ----------
  let meuT = null, meuUlt = '';
  function avisoPronto() {
    try { if (navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 500]); } catch (e) { /* */ }
    try {
      const A = new (window.AudioContext || window.webkitAudioContext)(); const t0 = A.currentTime;
      [0, 0.3, 0.6].forEach((d) => { const o = A.createOscillator(), g = A.createGain(); o.frequency.value = 988; g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.4, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.25); o.connect(g).connect(A.destination); o.start(t0 + d); o.stop(t0 + d + 0.27); });
    } catch (e) { /* */ }
  }
  async function acompanharComanda() {
    const a = store.get(MEUPED_KEY);
    clearInterval(meuT);
    if (!a || !a.token || canal !== 'loja' || balcao) { $('cMeuPed').hidden = true; return; }
    const passo = async () => {
      let p; try { p = await SB.rpc('pedido_acompanhar', { p_slug: slug, p_token: a.token }); } catch (e) { return; }
      if (!p) return;
      const pronto = !!p.chamado && p.situacao !== 'concluido' && p.situacao !== 'cancelado';
      const fim = p.situacao === 'concluido' || p.situacao === 'cancelado';
      const st = fim ? (p.situacao === 'cancelado' ? 'Pedido cancelado' : 'Pedido retirado. Bom apetite!') : pronto ? 'PRONTO! Retire no balcão'
        : p.aguarda_pagamento ? 'Aguardando pagamento' : p.situacao === 'pronto' || p.situacao === 'em_preparo' ? 'Preparando…' : 'Na fila da cozinha';
      const html = `<span class="c-mp-n">Pedido nº ${p.numero}${p.mesa ? ' · Comanda ' + esc(p.mesa) : ''}</span><b class="c-mp-st">${st}</b>`;
      const entregue = p.situacao === 'concluido';
      ultimoPed = p;
      $('dStatus').className = 'c-meuped' + (pronto ? ' pronto' : '') + (entregue ? ' entregue' : '');
      $('dStatus').innerHTML = html + (pronto || fim ? '' : '<small>Deixe esta tela aberta: o celular avisa quando ficar pronto.</small>')
        + (entregue ? '<div class="c-comp-acoes"><button type="button" class="c-btn ghost" id="dCompVer">Ver comprovante</button><button type="button" class="c-btn" id="dCompBaixar">Baixar comprovante</button></div><div id="dComp" hidden></div>' : '');
      $('dStatus').hidden = false;
      $('cMeuPed').className = 'c-meuped-bar' + (pronto ? ' pronto' : '') + (entregue ? ' entregue' : '');
      $('cMeuPed').innerHTML = entregue ? `<span class="c-mp-n">Pedido nº ${p.numero} entregue</span><b class="c-mp-st">Ver comprovante</b>` : html;
      $('cMeuPed').hidden = fim && !entregue;
      if (pronto && meuUlt !== 'pronto') avisoPronto();
      meuUlt = pronto ? 'pronto' : st;
      if (fim) {
        clearInterval(meuT); store.set(MEUPED_KEY, null);
        // entregue: o comprovante fica disponível por 1 minuto e a tela volta para o cardápio
        if (entregue) setTimeout(() => { $('cMeuPed').hidden = true; if (!$('dSheet').hidden && !$('dStatus').hidden) fechar('dSheet'); $('dStatus').hidden = true; ultimoPed = null; }, 60000);
      }
    };
    await passo();
    meuT = setInterval(() => { if (!document.hidden) passo(); }, 5000);
  }
  // ---------- comprovante do pedido (não é documento fiscal) ----------
  let ultimoPed = null;
  function linhasComprovante(p) {
    const quando = new Date().toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const corpo = String(p.texto_whatsapp || '').replace(/[*_~]/g, '').split('\n').map((l) => l.trimEnd())
      .filter((l, i, a) => l || (a[i - 1] && a[i - 1] !== ''));
    return [C.loja.nome, 'COMPROVANTE DO PEDIDO', 'Não é documento fiscal', '', 'Pedido nº ' + p.numero + ' · ' + quando, 'Situação: entregue', '']
      .concat(corpo.length ? corpo : ['Total: ' + money(Number(p.total))]);
  }
  function baixarComprovante(p) {
    const lin = linhasComprovante(p), W = 640, pad = 36, lh = 30;
    const quebra = [];   // quebra linhas compridas
    const c = document.createElement('canvas'), g = c.getContext('2d');
    g.font = '22px ui-monospace, Menlo, Consolas, monospace';
    lin.forEach((l) => { let t = l; while (g.measureText(t).width > W - 2 * pad) { let k = t.length; while (k > 1 && g.measureText(t.slice(0, k)).width > W - 2 * pad) k--; const sp = t.lastIndexOf(' ', k); const corte = sp > 10 ? sp : k; quebra.push(t.slice(0, corte)); t = t.slice(corte).trimStart(); } quebra.push(t); });
    c.width = W; c.height = pad * 2 + quebra.length * lh;
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#0F172A'; g.textBaseline = 'top';
    quebra.forEach((l, i) => { g.font = (i < 2 ? 'bold 24px' : '22px') + ' ui-monospace, Menlo, Consolas, monospace'; g.fillText(l, pad, pad + i * lh); });
    c.toBlob((b) => {
      if (!b) return;
      const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'comprovante-pedido-' + p.numero + '.png';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      toast('Comprovante salvo no celular.');
    }, 'image/png');
  }
  $('dStatus').addEventListener('click', (e) => {
    if (!ultimoPed) return;
    if (e.target.closest('#dCompVer')) {
      const box = $('dComp'); box.hidden = !box.hidden;
      if (!box.hidden) box.innerHTML = '<pre class="c-comp">' + linhasComprovante(ultimoPed).map(esc).join('\n') + '</pre>';
      e.target.textContent = box.hidden ? 'Ver comprovante' : 'Esconder comprovante';
    }
    if (e.target.closest('#dCompBaixar')) baixarComprovante(ultimoPed);
  });
  $('cMeuPed').addEventListener('click', () => { $('dTitle').textContent = 'Seu pedido'; $('dPasso').innerHTML = ''; $('dInfo').innerHTML = ''; $('dPix').hidden = true; $('dWa').hidden = true; $('dTaxa').hidden = true; abrir('dSheet'); });

  // =====================================================================
  // 020: Delivery | Retira, menu de baixo, Meus pedidos (com repetir) e Perfil
  // =====================================================================
  function renderRecebe() {
    if (canal !== 'delivery' || !C) return;
    const duas = fazEntrega() && fazRetirada();
    const modo = ehRetira() ? 'retirada' : 'entrega';
    $('cCanal').textContent = modo === 'retirada' ? 'Retira na loja' : 'Delivery';
    $('cRecebe').hidden = !duas || balcao;
    $('kRecebe').hidden = !duas || balcao;
    document.querySelectorAll('[data-rec]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.rec === modo)));
    const end = C.loja && C.loja.endereco;
    $('cRecebeInfo').textContent = modo === 'retirada' ? 'Você retira na loja' + (end ? ': ' + end : '') + ' · sem taxa de entrega' : 'Entregamos no seu endereço · a taxa aparece no carrinho';
    $('kRetTxt').innerHTML = '<b>Você retira o pedido na loja' + (end ? ':</b> ' + esc(end) + '.' : '.</b>') + ' Não tem taxa de entrega.';
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rec]'); if (!b) return;
    receber = b.dataset.rec === 'retirada' ? 'retirada' : 'entrega';
    store.set(RECEBER_KEY, receber);
    renderRecebe();
    if (!$('kSheet').hidden) abrirCarrinho();   // mostra ou esconde o endereço e refaz a conta
  });

  // ---------- telas do menu de baixo ----------
  let view = 'menu', pedT = null;
  function irPara(v) {
    if (!temTab()) return;
    view = v;
    $('cApp').dataset.view = v;
    $('cPedidos').hidden = v !== 'pedidos';
    $('cPerfil').hidden = v !== 'perfil';
    document.querySelectorAll('#cTabBar [data-view]').forEach((b) => { if (b.dataset.view === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    window.scrollTo(0, 0);
    clearInterval(pedT);
    if (v === 'pedidos') {
      carregarPedidos();
      // pedido em andamento: atualiza a cada 5 segundos enquanto a tela está aberta
      pedT = setInterval(() => { if (!document.hidden && view === 'pedidos' && meusPeds.some(ativoPed)) carregarPedidos(true); }, 5000);
    }
    if (v === 'perfil') renderPerfil();
  }
  // o menu de baixo fica visível também com o carrinho (ou outra janela) aberto; tocar nele fecha a janela
  $('cTabBar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]'); if (!b) return;
    document.querySelectorAll('.c-sheet').forEach((s) => { if (!s.hidden) fechar(s.id); });
    irPara(b.dataset.view);
  });

  // ---------- meus pedidos: o celular guarda o código (token) de cada pedido ----------
  const PEDS_KEY = 'pf.meuspedidos.' + slug;
  function guardaMeuPedido(token) {
    const l = (store.get(PEDS_KEY) || []).filter((t) => t !== token);
    l.unshift(token);
    store.set(PEDS_KEY, l.slice(0, 30));
    $('cTabDot').hidden = false;
  }
  let meusPeds = [];
  const ativoPed = (p) => !['concluido', 'cancelado'].includes(p.situacao);
  const ehPedRetira = (p) => p.tipo_venda === 'retirada' || !!p.retirada;
  const ETAPAS = { entrega: ['Recebido', 'Em preparo', 'Saiu para entrega', 'Entregue'], retirada: ['Recebido', 'Em preparo', 'Pronto para retirar', 'Retirado'] };
  function passoPed(p, ret) {
    const s = p.situacao;
    if (s === 'em_preparo') return 1;
    if (s === 'pronto') return ret ? 2 : 1;   // delivery pronto: ainda não saiu
    if (s === 'saiu_entrega') return 2;
    if (s === 'concluido') return 4;
    return 0;
  }
  async function carregarPedidos(silencioso) {
    const toks = store.get(PEDS_KEY) || [];
    if (!toks.length) { meusPeds = []; $('cPedLista').innerHTML = '<p class="c-vazio">Você ainda não fez pedidos de delivery neste celular.<br>Os pedidos que você fizer aparecem aqui.</p>'; return; }
    if (!silencioso && !meusPeds.length) $('cPedLista').innerHTML = '<p class="c-vazio">Carregando seus pedidos…</p>';
    let r;
    try { r = await SB.rpc('meus_pedidos', { p_slug: slug, p_tokens: toks }); }
    catch (e) { if (!silencioso) $('cPedLista').innerHTML = '<p class="c-vazio">Não foi possível carregar seus pedidos agora. Tente de novo em instantes.</p>'; return; }
    meusPeds = Array.isArray(r) ? r : [];
    $('cTabDot').hidden = !meusPeds.some(ativoPed);
    if (view === 'pedidos') renderPedidos();
  }
  const ICO_REP = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 0 1 14-5.3L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-14 5.3L4 15"/><path d="M4 20v-5h5"/></svg>';
  function cardPed(p) {
    const ret = ehPedRetira(p), ativo = ativoPed(p);
    const d = new Date(p.criado_em);
    const quando = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' · ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const itens = (p.itens || []).map((i) => i.quantidade + '× ' + nice(i.nome) + (i.sem && i.sem.length ? ' (sem ' + i.sem.join(', ').toLowerCase() + ')' : '')).join(', ');
    const podeRep = (p.itens || []).length && p.itens.every((i) => i.carrinho && i.carrinho.produto_id);
    let meio;
    if (ativo) {
      const k = passoPed(p, ret);
      meio = `<ol class="c-etapas" aria-label="Andamento do pedido">${ETAPAS[ret ? 'retirada' : 'entrega'].map((n, i) => `<li class="${i < k ? 'feita' : i === k ? 'atual' : ''}">${n}${i === k ? '<span class="sr-only"> (agora)</span>' : ''}</li>`).join('')}</ol>`;
      if (['aguardando_loja', 'aguardando_cliente'].includes(p.taxa_status)) meio = '<p class="c-ped-aviso">Taxa de entrega a combinar com a loja.</p>' + meio;
      else if (p.aguarda_pagamento) meio = '<p class="c-ped-aviso">Aguardando a loja confirmar o pagamento.</p>' + meio;
    } else meio = `<p class="c-ped-fim ${p.situacao}">${p.situacao === 'cancelado' ? 'Pedido cancelado' : ret ? 'Retirado' : 'Entregue'}</p>`;
    return `<article class="c-ped${ativo ? ' ativo' : ''}">
      <div class="c-ped-top"><strong>Pedido nº ${esc(p.numero)}<span class="c-ped-tipo">${ret ? 'Retira' : 'Delivery'}</span></strong><span>${quando}</span></div>
      ${meio}
      <p class="c-ped-itens">${esc(itens)}</p>
      <div class="c-ped-rod"><b>${money(p.total)}</b>${podeRep ? `<button type="button" class="c-ped-rep" data-rep="${esc(p.token)}">${ICO_REP}Repetir pedido</button>` : ''}</div>
    </article>`;
  }
  function renderPedidos() {
    if (!meusPeds.length) { $('cPedLista').innerHTML = '<p class="c-vazio">Nenhum pedido encontrado.</p>'; return; }
    const at = meusPeds.filter(ativoPed), ant = meusPeds.filter((p) => !ativoPed(p));
    $('cPedLista').innerHTML = (at.length ? '<h3>Em andamento</h3>' + at.map(cardPed).join('') : '')
      + (ant.length ? '<h3>Anteriores</h3>' + ant.map(cardPed).join('') : '')
      + (ant.some((p) => !(p.itens || []).every((i) => i.carrinho)) ? '<p class="muted small">Pedidos antigos, feitos antes desta versão, não têm o botão "Repetir pedido".</p>' : '');
  }
  $('cPedLista').addEventListener('click', (e) => { const b = e.target.closest('[data-rep]'); if (b) repetir(b.dataset.rep); });

  // ---------- repetir: monta o carrinho com o pedido antigo, sem enviar ----------
  // confere cada item com o cardápio de hoje: o que saiu fica de fora, o que mudou é ajustado
  function itemDoCarrinho(c) {
    const p = c && P[c.produto_id];
    if (!p) return { fora: true };
    let mudou = false;
    const okId = (lista, id) => (lista || []).some((x) => x.id === id);
    const sem = (c.sem || []).filter((id) => okId(p.pode_tirar, id));
    if (sem.length !== (c.sem || []).length) mudou = true;
    const escolhas = [];
    for (const e of p.etapas || []) {
      const ant = (c.escolhas || []).find((x) => x.etapa_id === e.id);
      let ops = ((ant && ant.opcoes) || []).filter((x) => e.opcoes.some((o) => o.id === x.opcao_id)).map((x) => {
        const o = e.opcoes.find((y) => y.id === x.opcao_id);
        const s2 = (x.sem || []).filter((id) => okId(o.pode_tirar, id));
        if (s2.length !== (x.sem || []).length) mudou = true;
        return { opcao_id: x.opcao_id, sem: s2 };
      });
      if (ant && ops.length !== ant.opcoes.length) mudou = true;
      if (ops.length > e.maximo) { ops = ops.slice(0, e.maximo); mudou = true; }
      if (ops.length < e.minimo) return { fora: true };   // combo sem a opção obrigatória: o cliente monta de novo
      if (ops.length) escolhas.push({ etapa_id: e.id, opcoes: ops });
    }
    if ((c.escolhas || []).some((x) => !(p.etapas || []).some((e) => e.id === x.etapa_id))) mudou = true;
    const sugestoes = (c.sugestoes || []).filter((id) => okId(p.sugestoes, id));
    if (sugestoes.length !== (c.sugestoes || []).length) mudou = true;
    const ls = acompsDo(p), cont = {};
    const acomps = (c.acomps || []).filter((a) => {
      const l = ls.find((x) => x.grupo_id === a.grupo_id && x.tipo === a.tipo && x.g.itens.some((y) => y.produto_id === a.produto_id));
      if (!l) return false;
      const k = acK(l), lim = l.tipo === 'gratis' ? l.qtd_gratis : l.maximo;
      cont[k] = (cont[k] || 0) + 1;
      return !lim || cont[k] <= lim;
    });
    if (acomps.length !== (c.acomps || []).length) mudou = true;
    return { mudou, item: { key: Date.now() + Math.random(), produto_id: p.id, quantidade: Math.min(99, Math.max(1, Number(c.quantidade) || 1)),
      observacao: c.observacao || undefined, sem, sugestoes, acomps, escolhas } };
  }
  function repetir(token) {
    const ped = meusPeds.find((x) => x.token === token); if (!ped) return;
    let fora = 0, mudou = 0, n = 0;
    (ped.itens || []).forEach((i) => {
      const r = itemDoCarrinho(i.carrinho);
      if (r.fora) { fora++; return; }
      if (r.mudou) mudou++;
      cart.push(r.item); n++;
    });
    if (!n) { toast('Os itens desse pedido não estão mais no cardápio.'); return; }
    // mesmo jeito de receber do pedido antigo, se a loja ainda oferece
    if (fazEntrega() && fazRetirada()) { receber = ehPedRetira(ped) ? 'retirada' : 'entrega'; store.set(RECEBER_KEY, receber); }
    salvarCart();
    irPara('menu');
    abrirCarrinho();
    const av = ['<b>Itens do pedido nº ' + esc(ped.numero) + ' no carrinho.</b> Revise, edite ou adicione mais antes de enviar. Nada foi enviado ainda.'];
    if (fora) av.push(fora === 1 ? '1 item não está mais no cardápio e ficou de fora.' : fora + ' itens não estão mais no cardápio e ficaram de fora.');
    if (mudou) av.push('Algumas opções mudaram no cardápio: confira os itens.');
    $('kRepAviso').innerHTML = av.join(' ');
    $('kRepAviso').hidden = false;
    const corpo = $('kSheet').querySelector('.c-sheet-body'); if (corpo) corpo.scrollTop = 0;
  }

  // ---------- carrinho do delivery: endereço principal do Perfil e taxa calculada por ele ----------
  let voltarCarrinho = false;   // foi ao Perfil pelo carrinho: depois de salvar o endereço, volta
  function aplicaPrincipal() {
    const ends = store.get(ENDS_KEY) || [], e = ends[0];
    if (!e) {
      ['kCep', 'kRua', 'kNum', 'kComp', 'kRef', 'kBairroTxt'].forEach((id) => { $(id).value = ''; });
      $('kBairroSel').value = ''; geo = null; kmRes = null;
      $('kEntregaEnd').innerHTML = '<span class="muted">Nenhum endereço cadastrado.</span><button type="button" class="c-btn full" id="kCadEnd">Cadastrar endereço de entrega</button>';
      $('kTrocarEnd').hidden = true;
      return;
    }
    $('kTrocarEnd').hidden = false;
    $('kEntregaEnd').innerHTML = (e.nome ? `<span class="c-end-nome">${esc(e.nome)}</span>` : '') + `<b>${esc(textoEnd(e))}</b><small>${esc([e.bairro, e.cidade_uf].filter(Boolean).join(' · '))}${e.ref ? ' · ' + esc(e.ref) : ''}</small>`;
    const atual = { rua: $('kRua').value, num: $('kNum').value, bairro: $('kBairroTxt').value };
    if (chaveEnd(atual) !== chaveEnd(e) || $('kComp').value !== (e.comp || '') || $('kRef').value !== (e.ref || '')) usarEndereco(e);
    calculaEntrega();
  }
  // a taxa vem do endereço: bairro da lista da loja (pelo CEP ou pelo nome) ou distância pelo CEP
  function calculaEntrega() {
    const ent = C.entrega || {}, cep = digits($('kCep').value);
    if (ent.por === 'distancia') { if (!geo && cep.length === 8) buscarCep(true); return; }
    if (ent.por !== 'bairro' || $('kBairroSel').value || porKm === true || porKm === 'buscando' || combinar || cepStatus === 'fora') return;
    if (cep.length === 8) { buscarCep(true); return; }
    const b = acharBairro($('kBairroTxt').value, (cidadeUf || '').split('/')[0]);
    if (b) { cepStatus = 'ok'; escolheBairro(b.id); return; }
    bairroCep = $('kBairroTxt').value.trim();
    if (bairroCep) semBairro('');
  }
  // o quadro de entrega do carrinho mostra o mesmo que o formulário escondido calculou
  function espelhaEntrega() {
    if ($('kEntregaBox').hidden || !C) return;
    const ent = C.entrega || {}, box = $('kEntregaTaxa');
    const src = ent.por === 'bairro' ? $('kBairroInfo') : ent.por === 'distancia' ? $('kKmInfo') : null;
    if (!(store.get(ENDS_KEY) || []).length) { box.className = 'c-bairro-info'; box.innerHTML = ''; return; }
    if (src && src.innerHTML.trim()) { box.className = src.className; box.innerHTML = src.innerHTML; }
    else if (ent.por === 'gratis') { box.className = 'c-bairro-info ok'; box.innerHTML = '<span>Entrega</span><strong class="gratis">Entrega grátis</strong>'; }
    else if ($('kCepMsg').classList.contains('erro')) { box.className = 'c-bairro-info erro'; box.innerHTML = `<span>${esc($('kCepMsg').textContent.replace(/ ou escolha o bairro na lista\.?|\. Escolha o bairro na lista\.?| e escolha o bairro na lista\.?/, '.'))} Confira o endereço no Perfil.</span>`; }
    else if (ent.por === 'distancia' && digits($('kCep').value).length !== 8) { box.className = 'c-bairro-info aviso'; box.innerHTML = '<span>Para calcular a entrega, cadastre o CEP deste endereço no Perfil.</span>'; }
    else { box.className = 'c-bairro-info'; box.innerHTML = '<span>Calculando a entrega…</span>'; }
    // deu certo: a taxa já aparece no resumo do carrinho ("Entrega"); aqui só ficam avisos e problemas
    box.hidden = /\bok\b/.test(box.className);
  }
  $('kEntregaBox').addEventListener('click', (e) => {
    if (e.target.closest('#kCadEnd')) { voltarCarrinho = true; fechar('kSheet'); irPara('perfil'); abrirEndForm(null); }
  });
  // trocar endereço: janela com a lista dos endereços salvos; um toque escolhe
  function fecharEndModal() { if ($('kEndModal').hidden) return; $('kEndModal').hidden = true; $('kTrocarEnd').focus(); }
  $('kTrocarEnd').addEventListener('click', () => {
    renderEndSel(); $('kEndModal').hidden = false;
    const at = $('kEndSel').querySelector('[aria-pressed="true"]') || $('kEndSel').querySelector('button'); if (at) at.focus();
  });
  $('kEndFechar').addEventListener('click', fecharEndModal);
  $('kEndModal').addEventListener('click', (e) => { if (e.target === $('kEndModal')) fecharEndModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('kEndModal').hidden) { e.stopImmediatePropagation(); fecharEndModal(); } }, true);

  // ---------- resumo do pedido (delivery e retira): o cliente confere e confirma ----------
  let revisado = false;
  function abrirRevisao(pedido, f, ret) {
    const ent = C.entrega || {}, tx = taxaEntrega(), sub = subtotal();
    const itens = cart.map((it) => { const l = linha(it); return `<li><span>${it.quantidade}x ${esc(nice(l.p.nome))}${l.det.map((d) => `<small>${esc(d)}</small>`).join('')}</span><b>${money(l.total)}</b></li>`; }).join('');
    const e = (store.get(ENDS_KEY) || [])[0] || {};
    const onde = ret
      ? `<p><b>Retirada na loja</b>${C.loja.endereco ? '<br>' + esc(C.loja.endereco) : ''}</p>${pedido.retirada_por ? `<p>Quem vai retirar: ${esc(pedido.retirada_por)}</p>` : ''}`
      : `<p>${e.nome ? `<b>${esc(e.nome)}</b><br>` : ''}${esc(textoEnd(pedido.endereco ? { rua: pedido.endereco.rua, num: pedido.endereco.numero, comp: pedido.endereco.complemento } : e))}<br>${esc(pedido.endereco ? pedido.endereco.bairro : e.bairro || '')}${pedido.endereco && pedido.endereco.referencia ? ' · ' + esc(pedido.endereco.referencia) : ''}</p>`;
    const forma = f ? f.closest('label').textContent.trim() : '';
    const troco = pedido.pago_com ? `Troco para ${money(pedido.pago_com)} (levar ${money(pedido.pago_com - sub - (tx || 0))})` : f && f.dataset.tipo === 'dinheiro' ? 'Sem troco' : '';
    const entTxt = ret ? 'sem taxa' : tx === null ? (combinar ? 'a combinar com a loja' : '—') : ent.por === 'gratis' || Number(tx) === 0 ? 'grátis' : money(tx);
    $('vCorpo').innerHTML = `
      <section><h3>Itens</h3><ul>${itens}</ul></section>
      <section><h3>${ret ? 'Como receber' : 'Entregar em'}</h3>${onde}</section>
      <section><h3>Seus dados</h3><p>${esc(pedido.cliente.nome)}${pedido.cliente.telefone ? ' · ' + esc(maskPhone(pedido.cliente.telefone)) : ''}</p></section>
      <section><h3>Pagamento</h3><p>${esc(forma)}${troco ? '<br>' + esc(troco) : ''}</p>${pedido.observacoes ? `<p>Obs.: ${esc(pedido.observacoes)}</p>` : ''}</section>
      <section><div class="tot"><span>Subtotal</span><b>${money(sub)}</b></div><div class="tot"><span>${ret ? 'Retirada na loja' : 'Entrega'}</span><b>${entTxt}</b></div>
        <div class="tot grande"><span>Total</span><b>${money(sub + (tx || 0))}${tx === null && !ret ? ' + entrega' : ''}</b></div></section>`;
    abrir('vSheet');
    const corpo = $('vSheet').querySelector('.c-sheet-body'); if (corpo) corpo.scrollTop = 0;
  }
  $('vOk').addEventListener('click', () => { fechar('vSheet'); revisado = true; $('kForm').requestSubmit(); });
  $('vVoltar').addEventListener('click', () => fechar('vSheet'));

  // ---------- perfil: dados e endereços guardados neste celular ----------
  const ENDS_KEY = 'pf.enderecos';
  const chaveEnd = (e) => [e.rua, e.num, e.bairro].map((x) => String(x || '').trim().toLowerCase()).join('|');
  function guardaEndereco(e) {
    if (!e || !e.rua) return;
    const todos = store.get(ENDS_KEY) || [], ant = todos.find((x) => chaveEnd(x) === chaveEnd(e));
    const l = todos.filter((x) => chaveEnd(x) !== chaveEnd(e));
    l.unshift(ant && ant.nome && !e.nome ? { ...e, nome: ant.nome } : e);   // mantém o nome (Casa, Trabalho...)
    store.set(ENDS_KEY, l.slice(0, 5));
  }
  // primeira vez: o endereço que o celular já lembrava entra na lista
  if (!store.get(ENDS_KEY)) { const me0 = store.get(ME_KEY) || {}; if (me0.rua) guardaEndereco({ cep: me0.cep, cidade_uf: me0.cidade_uf, rua: me0.rua, num: me0.num, comp: me0.comp, ref: me0.ref, bairro: me0.bairro, bairro_id: me0.bairro_id }); }
  const textoEnd = (e) => [e.rua + (e.num ? ', ' + e.num : ''), e.comp].filter(Boolean).join(' · ');
  // carrinho: os endereços salvos aparecem para escolher com um toque (o escolhido vira o principal)
  function renderEndSel() {
    const ends = balcao || canal !== 'delivery' ? [] : (store.get(ENDS_KEY) || []);
    if (!ends.length) return;
    const atual = chaveEnd({ rua: $('kRua').value, num: $('kNum').value, bairro: $('kBairroTxt').value });
    $('kEndSel').innerHTML = ends.map((e, i) => `<button type="button" data-endsel="${i}" aria-pressed="${chaveEnd(e) === atual}"><span class="c-endsel-txt"><b>${esc(e.nome || textoEnd(e))}</b><small>${esc([e.nome ? textoEnd(e) : '', e.bairro].filter(Boolean).join(' · '))}</small></span>${chaveEnd(e) === atual ? '<span class="c-endsel-ok"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>Usando</span>' : ''}</button>`).join('')
      + '<button type="button" class="novo" data-endnovo>+ Novo endereço</button>';
  }
  $('kEndSel').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-endsel]'), n = e.target.closest('[data-endnovo]');
    if (n) { $('kEndModal').hidden = true; voltarCarrinho = true; fechar('kSheet'); irPara('perfil'); abrirEndForm(null); return; }
    if (!b) return;
    const ends = store.get(ENDS_KEY) || [], it = ends[+b.dataset.endsel]; if (!it) return;
    if (b.getAttribute('aria-pressed') === 'true') { fecharEndModal(); return; }   // já é o que está em uso
    const atual = ends.find((x) => chaveEnd(x) === chaveEnd({ rua: $('kRua').value, num: $('kNum').value, bairro: $('kBairroTxt').value })) || ends[0];
    if (!(await trocaOk(atual, it))) return;
    $('kEndModal').hidden = true;
    ends.splice(+b.dataset.endsel, 1); ends.unshift(it); store.set(ENDS_KEY, ends);
    usarEndereco(it);
    abrirCarrinho();   // refaz bairro, taxa e total com o endereço escolhido
  });
  function renderPerfil() {
    const me = store.get(ME_KEY) || {};
    $('fNome').value = me.nome || '';
    $('fTel').value = me.tel || '';
    $('fPromo').checked = !!me.promo;
    const ends = store.get(ENDS_KEY) || [];
    // endereço em cima, botões embaixo
    $('fEnds').innerHTML = ends.length ? ends.map((e, i) => `<li class="${i === 0 ? 'pri' : ''}">
        <button type="button" class="c-end-sel" data-usar="${i}" aria-pressed="${i === 0}" aria-label="${i === 0 ? 'Endereço principal: ' : 'Usar como principal: '}${esc(e.nome || textoEnd(e))}">
          <span class="c-end-radio" aria-hidden="true">${i === 0 ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>' : ''}</span>
          <span class="c-end-txt">${e.nome || i === 0 ? `<span class="c-end-topo">${e.nome ? `<span class="c-end-nome">${esc(e.nome)}</span>` : ''}${i === 0 ? '<span class="c-end-pri">Principal</span>' : ''}</span>` : ''}<b>${esc(textoEnd(e))}</b><small>${esc([e.bairro, e.cidade_uf].filter(Boolean).join(' · '))}</small></span>
        </button>
        <div class="c-end-acoes"><button type="button" data-editar="${i}" aria-label="Editar ${esc(e.nome || textoEnd(e))}">Editar</button><button type="button" class="apagar" data-apagar="${i}" aria-label="Apagar ${esc(e.nome || textoEnd(e))}">Apagar</button></div></li>`).join('')
      : '<li><span class="muted small">Nenhum endereço guardado ainda.</span></li>';
    const L = C.loja || {};
    const modos = [fazEntrega() ? 'entrega no seu endereço' : '', fazRetirada() ? 'retirada na loja' : ''].filter(Boolean).join(' e ');
    $('fSobre').innerHTML = `<p><b>${esc(L.nome || '')}</b> · <span class="c-open ${L.aberta ? 'on' : 'off'}">${L.aberta ? 'Aberto agora' : 'Fechado agora'}</span></p>`
      + (L.endereco ? `<p>${esc(L.endereco)}</p>` : '')
      + (modos ? `<p>Faz ${esc(modos)}.</p>` : '')
      + ((L.horarios || []).length ? `<ul>${L.horarios.map((d) => `<li><b>${esc(d.dia)}</b> ${d.fechado ? 'Fechado' : esc(d.horarios.join(' e '))}</li>`).join('')}</ul>` : '');
  }
  function usarEndereco(e) {
    $('kCep').value = e.cep || ''; cidadeUf = e.cidade_uf || ''; $('kRua').value = e.rua || ''; $('kNum').value = e.num || '';
    $('kComp').value = e.comp || ''; $('kRef').value = e.ref || ''; $('kBairroTxt').value = e.bairro || '';
    geo = null; kmRes = null; porKm = false; combinar = false; cepStatus = ''; bairroCep = ''; ++localSeq; ++cepSeq;
    $('kCepMsg').className = 'c-cep-msg'; $('kCepMsg').textContent = ''; $('kBairroInfo').innerHTML = ''; $('kKmInfo').innerHTML = '';
    $('kBairroSel').value = e.bairro_id && [...$('kBairroSel').options].some((o) => o.value === e.bairro_id) ? e.bairro_id : '';
    const me = store.get(ME_KEY) || {};
    store.set(ME_KEY, { ...me, cep: e.cep, cidade_uf: e.cidade_uf, rua: e.rua, num: e.num, comp: e.comp, ref: e.ref, bairro: e.bairro, bairro_id: e.bairro_id });
    const r = store.get(DRAFT_KEY) || {};
    store.set(DRAFT_KEY, { ...r, kCep: e.cep || '', kRua: e.rua || '', kNum: e.num || '', kComp: e.comp || '', kRef: e.ref || '', kBairroTxt: e.bairro || '', bairro: e.bairro_id || '' });
    if ((C.entrega || {}).por === 'bairro' && $('kBairroSel').options.length > 1) renderBairro();
  }
  // confirma antes de trocar o endereço de entrega: "trocar X por Y?"
  const nomeEnd = (e) => (e.nome ? e.nome + ' (' + textoEnd(e) + ')' : textoEnd(e));
  async function trocaOk(de, para) {
    if (!window.confirma) return true;
    return confirma({ titulo: 'Trocar o endereço de entrega?', texto: (de ? 'De: ' + nomeEnd(de) + '\nPara: ' : 'Para: ') + nomeEnd(para), ok: 'Trocar endereço', voltar: 'Voltar' });
  }
  $('fEnds').addEventListener('click', async (e) => {
    const u = e.target.closest('[data-usar]'), a = e.target.closest('[data-apagar]'), ed = e.target.closest('[data-editar]');
    const ends = store.get(ENDS_KEY) || [];
    if (ed) { abrirEndForm(+ed.dataset.editar); return; }
    if (u) {
      const it = ends[+u.dataset.usar]; if (!it || +u.dataset.usar === 0) return;
      if (!(await trocaOk(ends[0], it))) return;
      ends.splice(+u.dataset.usar, 1); ends.unshift(it); store.set(ENDS_KEY, ends);
      usarEndereco(it); renderPerfil(); toast('Endereço escolhido como principal');
      if (voltarCarrinho && cart.length) { voltarCarrinho = false; irPara('menu'); abrirCarrinho(); }
    } else if (a) {
      const i = +a.dataset.apagar;
      ends.splice(i, 1); store.set(ENDS_KEY, ends);
      if (i === 0 && ends[0]) usarEndereco(ends[0]);
      renderPerfil(); toast('Endereço apagado');
    }
  });
  // ---------- adicionar ou editar endereço no Perfil (o salvo vira o principal) ----------
  let endEdit = null;   // índice do endereço em edição; null = novo
  const FE = { feNome: 'nome', feCep: 'cep', feRua: 'rua', feNum: 'num', feComp: 'comp', feBairro: 'bairro', feRef: 'ref' };
  let feCidade = '';
  function abrirEndForm(i) {
    const e = i === null || i === undefined ? {} : ((store.get(ENDS_KEY) || [])[i] || {});
    endEdit = i === null || i === undefined ? null : i;
    Object.keys(FE).forEach((id) => { $(id).value = e[FE[id]] || ''; });
    feCidade = e.cidade_uf || '';
    $('fEndT').textContent = endEdit === null ? 'Novo endereço' : 'Editar endereço';
    $('feCepMsg').textContent = ''; $('feErr').textContent = '';
    $('fEndForm').hidden = false; $('fEndNovo').hidden = true;
    $(endEdit === null ? 'feCep' : 'feRua').focus();   // endereço novo começa pelo CEP, que preenche o resto
  }
  function fecharEndForm() { $('fEndForm').hidden = true; $('fEndNovo').hidden = false; endEdit = null; }
  $('fEndNovo').addEventListener('click', () => abrirEndForm(null));
  $('feCancelar').addEventListener('click', fecharEndForm);
  let feSeq = 0;
  $('feCep').addEventListener('input', async (e) => {
    const d = digits(e.target.value).slice(0, 8);
    e.target.value = d.length > 5 ? d.slice(0, 5) + '-' + d.slice(5) : d;
    if (d.length !== 8) return;
    const seq = ++feSeq;
    $('feCepMsg').textContent = 'Buscando endereço…';
    let r = null;
    try { const resp = await fetch('https://viacep.com.br/ws/' + d + '/json/'); r = resp.ok ? await resp.json() : null; } catch (ex) { r = null; }
    if (seq !== feSeq) return;
    if (!r || r.erro) { $('feCepMsg').textContent = r ? 'CEP não encontrado. Confira os números ou preencha o endereço.' : 'Não foi possível buscar o CEP agora. Preencha o endereço.'; return; }
    feCidade = [r.localidade, r.uf].filter(Boolean).join('/');
    $('feCepMsg').textContent = [r.localidade, r.uf].filter(Boolean).join(' / ');
    if (r.logradouro) $('feRua').value = r.logradouro;
    if (r.bairro) $('feBairro').value = r.bairro;
    (r.logradouro ? $('feNum') : $('feRua')).focus();
  });
  $('fEndForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = {}; Object.keys(FE).forEach((id) => { v[FE[id]] = $(id).value.trim(); });
    const err = (m, id) => { $('feErr').textContent = m; $(id).focus(); };
    if (!v.rua) return err('Informe a rua.', 'feRua');
    if (!v.num) return err('Informe o número.', 'feNum');
    if (!v.bairro) return err('Informe o bairro.', 'feBairro');
    if ((C.entrega || {}).por === 'distancia' && digits(v.cep).length !== 8) return err('Informe o CEP: esta loja calcula a entrega pela distância.', 'feCep');
    v.cidade_uf = feCidade;
    // entrega por bairro: liga ao bairro da lista da loja, se tiver
    const b = (C.entrega || {}).por === 'bairro' ? acharBairro(v.bairro, (feCidade || '').split('/')[0]) : null;
    v.bairro_id = b ? b.id : '';
    const ends = store.get(ENDS_KEY) || [];
    if (endEdit !== null && ends[endEdit]) ends.splice(endEdit, 1);
    const lista = [v].concat(ends.filter((x) => chaveEnd(x) !== chaveEnd(v))).slice(0, 5);
    store.set(ENDS_KEY, lista);
    usarEndereco(v);      // o endereço salvo agora vira o principal e já vai para o pedido
    fecharEndForm(); renderPerfil();
    toast('Endereço salvo como principal');
    if (voltarCarrinho && cart.length) { voltarCarrinho = false; irPara('menu'); abrirCarrinho(); }
  });
  $('fTel').addEventListener('input', (e) => { e.target.value = maskPhone(e.target.value); });
  ['fNome', 'fTel'].forEach((id) => $(id).addEventListener('input', () => { $(id).classList.remove('c-falta'); $(id).removeAttribute('aria-invalid'); if (!document.querySelector('#fPerfil .c-falta')) $('fErr').textContent = ''; }));
  // campos obrigatórios em vermelho: some assim que o cliente preenche
  const CAMPOS_FALTA = ['kNome', 'kTel', 'kMesa', 'kEntregaBox', 'kPay', 'kTroco'];
  function marcaFalta(ids) {
    CAMPOS_FALTA.forEach((id) => { const f = ids.includes(id); $(id).classList.toggle('c-falta', f); if (f) $(id).setAttribute('aria-invalid', 'true'); else $(id).removeAttribute('aria-invalid'); });
  }
  CAMPOS_FALTA.forEach((id) => ['input', 'change'].forEach((ev) => $(id).addEventListener(ev, () => { $(id).classList.remove('c-falta'); $(id).removeAttribute('aria-invalid'); })));
  $('kSemTroco').addEventListener('change', () => { $('kTroco').classList.remove('c-falta'); });
  $('kDadosIr').addEventListener('click', () => { voltarCarrinho = true; fechar('kSheet'); irPara('perfil'); setTimeout(() => $('fNome').focus(), 50); });
  $('fPerfil').addEventListener('submit', (e) => {
    e.preventDefault();
    const nome = $('fNome').value.trim(), tel = digits($('fTel').value);
    // nome e WhatsApp são obrigatórios: o que faltar fica em vermelho
    const falta = [];
    if (!nome) falta.push(['fNome', 'seu nome']);
    if (tel.length < 10) falta.push(['fTel', tel ? 'WhatsApp completo, com DDD' : 'WhatsApp com DDD']);
    ['fNome', 'fTel'].forEach((id) => { const f = falta.some(([x]) => x === id); $(id).classList.toggle('c-falta', f); if (f) $(id).setAttribute('aria-invalid', 'true'); else $(id).removeAttribute('aria-invalid'); });
    $('fErr').textContent = falta.length ? 'Falta preencher: ' + falta.map(([, t]) => t).join(' e ') + '.' : '';
    if (falta.length) { $(falta[0][0]).focus(); return; }
    const me = store.get(ME_KEY) || {};
    store.set(ME_KEY, { ...me, nome, tel: tel ? maskPhone(tel) : '', telEm: Date.now(), promo: $('fPromo').checked });
    // o carrinho passa a usar os dados novos
    $('kNome').value = nome; telReal = ''; $('kTel').value = tel ? maskPhone(tel) : ''; $('kTelHint').hidden = true;
    const r = store.get(DRAFT_KEY) || {};
    store.set(DRAFT_KEY, { ...r, kNome: nome, kTel: tel ? maskPhone(tel) : '' });
    toast('Dados salvos');
    if (voltarCarrinho && cart.length && nome && tel.length >= 10) { voltarCarrinho = false; irPara('menu'); abrirCarrinho(); }
  });
  // pedido em andamento: a bolinha laranja aparece no "Pedidos"
  if (temTab() && (store.get(PEDS_KEY) || []).length) setTimeout(() => carregarPedidos(true), 1500);

  // ---------- instalar o app (delivery) ----------
  let pedidoInstalar = null;
  const instalado = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const ehIos = /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios/i.test(navigator.userAgent);
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pedidoInstalar = e; if (canal === 'delivery' && !instalado()) $('cInstalar').hidden = false; });
  window.addEventListener('appinstalled', () => { $('cInstalar').hidden = true; toast('App instalado. Agora é só abrir pelo ícone da loja.'); });
  $('cInstalar').addEventListener('click', async () => {
    if (pedidoInstalar) { pedidoInstalar.prompt(); try { await pedidoInstalar.userChoice; } catch (e) { /* */ } pedidoInstalar = null; $('cInstalar').hidden = true; return; }
    abrir('iSheet');
  });
  ['iClose', 'iOk'].forEach((id) => $(id).addEventListener('click', () => fechar('iSheet')));
  if ('serviceWorker' in navigator && canal === 'delivery') navigator.serviceWorker.register('/sw.js').catch(() => {});

  iniciar().then(() => {
    if (C && C.loja && C.loja.nome) { const t = document.getElementById('pfAppTitle'); if (t) t.content = C.loja.nome; }
    if (canal === 'delivery' && ehIos && !instalado()) $('cInstalar').hidden = false;   // no iPhone não há o aviso automático
    acompanharComanda();
    verConta();
    // pedido com taxa a combinar ainda esperando: reabre o acompanhamento
    const a = store.get(ACOMP_KEY);
    if (a && a.token && canal === 'delivery') {
      $('dTitle').textContent = 'Seu pedido'; $('dInfo').innerHTML = ''; $('dPix').hidden = true; $('dWa').hidden = true;
      $('dPasso').innerHTML = '<b>Taxa de entrega a combinar.</b> Você confirma o valor aqui antes de o pedido ir para a cozinha.';
      acompanhar(a.token, a.tipo, a.whats); abrir('dSheet');
    }
  });
})();
