// Pedido Fácil — painel da cozinha (KDS). Endereço: /k/<link-da-loja>?chave=<chave-secreta>
// Busca os pedidos a cada 5 segundos (função kds_pedidos) e muda a situação pela função kds_situacao.
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const partes = location.pathname.split('/').filter(Boolean);
  const qs = new URLSearchParams(location.search);
  const slug = (partes[0] === 'k' && partes[1]) ? decodeURIComponent(partes[1]) : (qs.get('loja') || '');
  const chave = qs.get('chave') || '';
  const INTERVALO = 5000;
  const ATRASO_AMARELO = 10, ATRASO_VERMELHO = 20;   // minutos

  let pedidos = [];
  let conhecidos = null;     // ids já vistos (para tocar o som só no que é novo)
  let difRelogio = 0;        // relógio do servidor menos o deste aparelho
  let audio = null;
  let ocupado = new Set();   // pedidos com clique em andamento

  function msg(t) { $('kMsg').hidden = !t; $('kMsg').textContent = t || ''; }

  // ---------- som de pedido novo ----------
  function bip() {
    if (!audio) return;
    const t0 = audio.currentTime;
    [0, 0.25, 0.5].forEach((d, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'sine'; o.frequency.value = i === 2 ? 1175 : 880;
      g.gain.setValueAtTime(0.0001, t0 + d);
      g.gain.exponentialRampToValueAtTime(0.4, t0 + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.2);
      o.connect(g).connect(audio.destination);
      o.start(t0 + d); o.stop(t0 + d + 0.22);
    });
  }
  // tela acesa enquanto o painel estiver aberto
  let trava = null;
  async function manterAcesa() {
    try { if ('wakeLock' in navigator && !trava) { trava = await navigator.wakeLock.request('screen'); trava.addEventListener('release', () => { trava = null; }); } } catch (e) { /* aparelho não permite */ }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { manterAcesa(); buscar(); } });

  $('kGo').addEventListener('click', () => {
    try { audio = new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch (e) { audio = null; }
    manterAcesa();
    $('kStart').hidden = true;
    bip();
  });

  // ---------- dados ----------
  async function buscar() {
    if (!slug || !chave) { msg('Link do painel incompleto. Copie o link do painel em Dados da loja, no portal.'); $('kConn').textContent = ''; return; }
    let r;
    try {
      r = await SB.rpc('kds_pedidos', { p_slug: slug, p_chave: chave });
    } catch (e) {
      $('kConn').textContent = 'Sem conexão. Tentando de novo…';
      $('kConn').className = 'k-conn off';
      return;
    }
    if (!r || !r.ok) { msg((r && r.motivo) || 'Link do painel inválido.'); pedidos = []; desenhar(); $('kConn').textContent = ''; return; }
    msg('');
    difRelogio = new Date(r.agora).getTime() - Date.now();
    $('kNome').textContent = r.loja.nome;
    $('kLogo').innerHTML = r.loja.logo_url ? `<img src="${esc(r.loja.logo_url)}" alt="">` : 'PF';
    document.title = 'Cozinha · ' + r.loja.nome;
    const novos = r.pedidos.filter((p) => conhecidos && !conhecidos.has(p.id));
    conhecidos = new Set(r.pedidos.map((p) => p.id));
    pedidos = r.pedidos;
    desenhar(novos.map((p) => p.id));
    if (novos.length) bip();
    const h = new Date();
    $('kConn').textContent = 'Atualizado às ' + h.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    $('kConn').className = 'k-conn on';
  }

  // ---------- desenho ----------
  const coluna = (s) => (s === 'novo' || s === 'confirmado' ? 'lNovos' : s === 'em_preparo' ? 'lPreparo' : 'lProntos');
  const minutos = (p) => Math.max(0, Math.floor((Date.now() + difRelogio - new Date(p.criado_em).getTime()) / 60000));
  function itemHtml(it) {
    let h = `<li><b>${it.quantidade}x ${esc(it.nome)}</b>`;
    if (it.sem && it.sem.length) h += `<span class="k-sem">SEM ${esc(it.sem.join(', ').toUpperCase())}</span>`;
    (it.escolhas || []).forEach((e) => (e.opcoes || []).forEach((o) => {
      h += `<span class="k-op">› ${esc(o.nome)}${o.sem && o.sem.length ? ` <em class="k-sem">SEM ${esc(o.sem.join(', ').toUpperCase())}</em>` : ''}</span>`;
    }));
    (it.sugestoes || []).forEach((s) => { h += `<span class="k-op">+ ${esc(s.nome)}${s.itens && s.itens.length ? ' (' + esc(s.itens.join(' + ')) + ')' : ''}</span>`; });
    if (it.observacao) h += `<span class="k-obs">Obs.: ${esc(it.observacao)}</span>`;
    return h + '</li>';
  }
  function acoes(p) {
    const b = (sit, txt, cls) => `<button type="button" class="k-btn ${cls || ''}" data-id="${p.id}" data-sit="${sit}">${txt}</button>`;
    if (p.situacao === 'novo' || p.situacao === 'confirmado') return b('em_preparo', 'Começar preparo', 'go') + b('cancelado', 'Cancelar', 'ghost');
    if (p.situacao === 'em_preparo') return b('pronto', 'Pronto', 'ok') + b('novo', 'Voltar', 'ghost');
    return (p.canal === 'delivery' ? b('saiu_entrega', 'Saiu para entrega', 'ok') : b('concluido', 'Entregue', 'ok')) + b('em_preparo', 'Voltar', 'ghost');
  }
  function desenhar(destaque) {
    destaque = destaque || [];
    const L = { lNovos: [], lPreparo: [], lProntos: [] };
    pedidos.forEach((p) => L[coluna(p.situacao)].push(p));
    Object.keys(L).forEach((id) => {
      $(id).innerHTML = L[id].length ? L[id].map((p) => {
        const m = minutos(p);
        const atraso = p.situacao === 'pronto' ? '' : m >= ATRASO_VERMELHO ? 'tarde' : m >= ATRASO_AMARELO ? 'atencao' : '';
        return `<article class="k-card ${atraso} ${destaque.includes(p.id) ? 'chegou' : ''}" aria-label="Pedido ${p.numero}">
          <header><strong class="k-canal ${p.canal}">${p.canal === 'loja' ? 'MESA ' + esc(p.mesa) : 'DELIVERY'}</strong><span class="k-num">Nº ${p.numero}</span><span class="k-tempo" data-t="${esc(p.criado_em)}">${m} min</span></header>
          <p class="k-cli">${esc(p.cliente)}${p.canal === 'delivery' && p.bairro ? ' · ' + esc(p.bairro) : ''}</p>
          <ul class="k-itens">${p.itens.map(itemHtml).join('')}</ul>
          ${p.observacoes ? `<p class="k-obs pedido">Obs. do pedido: ${esc(p.observacoes)}</p>` : ''}
          <div class="k-acoes">${acoes(p)}</div>
        </article>`;
      }).join('') : '<p class="k-vazio">Nenhum pedido</p>';
    });
    $('cNovos').textContent = L.lNovos.length; $('cPreparo').textContent = L.lPreparo.length; $('cProntos').textContent = L.lProntos.length;
  }
  // tempo dos cartões anda a cada 30 segundos, sem esperar a próxima busca
  setInterval(() => {
    document.querySelectorAll('.k-tempo').forEach((el) => { el.textContent = minutos({ criado_em: el.dataset.t }) + ' min'; });
    $('kRelogio').textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }, 30000);
  $('kRelogio').textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

  $('kBoard').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sit]');
    if (!b) return;
    const id = b.dataset.id, sit = b.dataset.sit;
    if (ocupado.has(id)) return;
    const p = pedidos.find((x) => x.id === id);
    if (sit === 'cancelado' && !window.confirm('Cancelar o pedido nº ' + (p ? p.numero : '') + '?')) return;
    ocupado.add(id);
    // muda na tela na hora; se o banco recusar, volta na próxima busca
    if (p) { p.situacao = sit; pedidos = pedidos.filter((x) => !['concluido', 'saiu_entrega', 'cancelado'].includes(x.situacao)); desenhar(); }
    try {
      await SB.rpc('kds_situacao', { p_slug: slug, p_chave: chave, p_pedido: id, p_situacao: sit });
    } catch (ex) {
      msg('Não foi possível mudar o pedido: ' + ex.message);
    } finally {
      ocupado.delete(id);
      buscar();
    }
  });

  buscar();
  setInterval(() => { if (!document.hidden) buscar(); }, INTERVALO);
})();
