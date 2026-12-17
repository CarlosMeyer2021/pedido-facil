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
  let aba = 'cozinha';
  const FINAL = ['saiu_entrega', 'concluido', 'cancelado'];
  let temHistorico = false;  // banco com o script 010 manda entregues e cancelados do dia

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
  // ---------- economia de internet (script 015) ----------
  // a cada poucos segundos só pergunta a "versão" da loja (resposta minúscula); a lista só é baixada quando algo mudou.
  // sem movimento há um tempo, pergunta com menos frequência; qualquer mudança volta ao ritmo normal.
  let novo015 = true, versao = null, ultCheio = 0, ultMudanca = Date.now();
  async function lista(hist) {
    if (novo015) {
      try { return await SB.rpc('kds_lista', { p_slug: slug, p_chave: chave, p_historico: hist }); }
      catch (e) { if (e.status !== 404) throw e; novo015 = false; }
    }
    return SB.rpc('kds_pedidos', { p_slug: slug, p_chave: chave });
  }
  const espera = () => { const q = Date.now() - ultMudanca; return q < 180000 ? INTERVALO : q < 1200000 ? 10000 : 15000; };
  async function ciclo() {
    if (!document.hidden && slug && chave) {
      let mudou = true;
      if (novo015 && versao !== null && Date.now() - ultCheio < 600000) {
        try {
          const v = await SB.rpc('painel_versao', { p_slug: slug, p_chave: chave });
          mudou = v === null || Number(v) !== Number(versao);
          if (!mudou) { $('kConn').textContent = 'Atualizado às ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); $('kConn').className = 'k-conn on'; }
        } catch (e) { mudou = false; $('kConn').textContent = 'Sem conexão. Tentando de novo…'; $('kConn').className = 'k-conn off'; }
      }
      if (mudou) await buscar();
    }
    setTimeout(ciclo, espera());
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) buscar(); });

  async function buscar() {
    if (!slug || !chave) { msg('Link do painel incompleto. Copie o link do painel em Dados da loja, no portal.'); $('kConn').textContent = ''; return; }
    let r;
    try {
      r = await lista(false);
      // aba Entregues/Cancelados aberta: busca também o histórico (só nesse caso, para gastar menos internet)
      if (r && r.ok && novo015 && aba !== 'cozinha') { const h = await lista(true); if (h && h.ok) r.pedidos = r.pedidos.concat(h.pedidos); }
    } catch (e) {
      $('kConn').textContent = 'Sem conexão. Tentando de novo…';
      $('kConn').className = 'k-conn off';
      return;
    }
    if (!r || !r.ok) { msg((r && r.motivo) || 'Link do painel inválido.'); pedidos = []; desenhar(); $('kConn').textContent = ''; return; }
    msg('');
    if (r.versao !== undefined) { if (r.versao !== versao) ultMudanca = Date.now(); versao = r.versao; }
    ultCheio = Date.now();
    difRelogio = new Date(r.agora).getTime() - Date.now();
    $('kNome').textContent = r.loja.nome;
    $('kLogo').innerHTML = r.loja.logo_url ? `<img src="${esc(r.loja.logo_url)}" alt="">` : 'PF';
    document.title = 'Cozinha · ' + r.loja.nome;
    if (window.PFIcone) PFIcone(r.loja.logo_url);
    temHistorico = r.pedidos.some((p) => 'atualizado_em' in p) || temHistorico;
    const ativos = r.pedidos.filter((p) => !FINAL.includes(p.situacao));
    const novos = ativos.filter((p) => conhecidos && !conhecidos.has(p.id));
    conhecidos = new Set(ativos.map((p) => p.id));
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
  // cada item pode ser marcado como pronto (combo é um item só: sai completo) — script 014
  let pedAtual = null;
  function itemHtml(it) {
    const marcavel = it.id && pedAtual && ['novo', 'confirmado', 'em_preparo'].includes(pedAtual.situacao);
    let h = `<li class="${it.pronto ? 'pronto' : ''} ${it.entregue ? 'entregue' : ''}">`;
    if (marcavel) h += `<button type="button" class="k-item" data-item="${it.id}" data-pr="${it.pronto ? '0' : '1'}" aria-pressed="${!!it.pronto}" aria-label="${esc(it.nome)}: ${it.pronto ? 'pronto, tocar para desfazer' : 'marcar como pronto'}"><span class="k-chk" aria-hidden="true">${it.pronto ? '✓' : ''}</span><span class="k-item-t">`;
    else if (it.pronto) h += '<span class="k-item-t">';
    h += `<b>${it.quantidade}x ${esc(it.nome)}</b>${it.entregue ? ' <em class="k-ent">entregue</em>' : it.pronto && !marcavel ? '' : ''}`;
    if (it.sem && it.sem.length) h += `<span class="k-sem">SEM ${esc(it.sem.join(', ').toUpperCase())}</span>`;
    (it.escolhas || []).forEach((e) => (e.opcoes || []).forEach((o) => {
      h += `<span class="k-op">› ${esc(o.nome)}${o.sem && o.sem.length ? ` <em class="k-sem">SEM ${esc(o.sem.join(', ').toUpperCase())}</em>` : ''}</span>`;
    }));
    const gr = (it.acomps || []).filter((a) => a.tipo === 'gratis');
    if (gr.length) h += `<span class="k-op k-ac">COM: ${esc(gr.map((a) => a.nome).join(', '))}</span>`;
    (it.acomps || []).filter((a) => a.tipo === 'pago').forEach((a) => { h += `<span class="k-op k-ac">+ ${esc(a.nome)}</span>`; });
    (it.sugestoes || []).forEach((s) => { h += `<span class="k-op">+ ${esc(s.nome)}${s.itens && s.itens.length ? ' (' + esc(s.itens.join(' + ')) + ')' : ''}</span>`; });
    if (it.observacao) h += `<span class="k-obs">Obs.: ${esc(it.observacao)}</span>`;
    if (marcavel) h += '</span></button>'; else if (it.pronto) h += '</span>';
    return h + '</li>';
  }
  function acoes(p) {
    const b = (sit, txt, cls) => `<button type="button" class="k-btn ${cls || ''}" data-id="${p.id}" data-sit="${sit}">${txt}</button>`;
    const entregouParte = p.itens.some((i) => i.entregue);   // parte já foi para a mesa: só dá para cancelar item, no atendimento
    if (p.situacao === 'novo' || p.situacao === 'confirmado') return b('em_preparo', 'Começar preparo', 'go') + (entregouParte ? '' : b('cancelado', 'Cancelar', 'ghost'));
    if (p.situacao === 'em_preparo') return b('pronto', 'Pronto', 'ok') + b('novo', 'Voltar', 'ghost');
    // pronto: quem dá baixa é a conferência, no Painel de atendimento
    return '<span class="k-aguarda">Aguardando conferência</span>' + b('em_preparo', 'Voltar', 'ghost');
  }
  function desenhar(destaque) {
    destaque = destaque || [];
    const L = { lNovos: [], lPreparo: [], lProntos: [] };
    pedidos.filter((p) => !FINAL.includes(p.situacao)).forEach((p) => L[coluna(p.situacao)].push(p));
    Object.keys(L).forEach((id) => {
      $(id).innerHTML = L[id].length ? L[id].map((p) => {
        const m = minutos(p);
        const atraso = p.situacao === 'pronto' ? '' : m >= ATRASO_VERMELHO ? 'tarde' : m >= ATRASO_AMARELO ? 'atencao' : '';
        return `<article class="k-card ${atraso} ${destaque.includes(p.id) ? 'chegou' : ''}" aria-label="Pedido ${p.numero}">
          <header><strong class="k-canal ${p.tipo_venda === 'viagem' ? 'viagem' : p.canal}">${p.tipo_venda === 'viagem' ? 'VIAGEM' : p.canal === 'loja' ? (p.comanda ? 'COMANDA ' : 'MESA ') + esc(p.mesa) : p.retirada ? 'RETIRADA' : 'DELIVERY'}</strong><span class="k-num">Nº ${p.numero}</span><span class="k-tempo" data-t="${esc(p.criado_em)}">${m} min</span></header>
          <p class="k-cli">${esc(p.cliente)}${p.canal === 'delivery' && p.bairro ? ' · ' + esc(p.bairro) : ''}</p>
          <ul class="k-itens">${(pedAtual = p, p.itens.map(itemHtml).join(''))}</ul>
          ${p.acomps && p.acomps.length ? `<p class="k-acped">MANDAR JUNTO: ${esc(p.acomps.map((a) => a.nome).join(', '))}</p>` : ''}
          ${p.itens.some((i) => i.pronto) && p.situacao !== 'pronto' ? `<p class="k-parcial">${p.itens.filter((i) => i.pronto).length} de ${p.itens.length} item(ns) pronto(s)</p>` : ''}
          ${p.observacoes ? `<p class="k-obs pedido">Obs. do pedido: ${esc(p.observacoes)}</p>` : ''}
          <div class="k-acoes">${acoes(p)}</div>
        </article>`;
      }).join('') : '<p class="k-vazio">Nenhum pedido</p>';
    });
    $('cNovos').textContent = L.lNovos.length; $('cPreparo').textContent = L.lPreparo.length; $('cProntos').textContent = L.lProntos.length;
    desenharHistorico();
  }
  // abas Entregues e Cancelados: pedidos de hoje, o último no topo
  const hora = (t) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  function desenharHistorico() {
    const ent = pedidos.filter((p) => p.situacao === 'concluido' || p.situacao === 'saiu_entrega');
    const can = pedidos.filter((p) => p.situacao === 'cancelado');
    $('cEntregues').textContent = ent.length; $('cCancelados').textContent = can.length;
    if (aba === 'cozinha') return;
    const lista = (aba === 'entregues' ? ent : can).slice().sort((a, b) => new Date(b.atualizado_em || b.criado_em) - new Date(a.atualizado_em || a.criado_em));
    $('kHistNota').textContent = !temHistorico
      ? 'Para ver os pedidos entregues e cancelados aqui, falta atualizar o banco (script 010). Fale com o Pedido Fácil.'
      : (aba === 'entregues' ? 'Pedidos entregues hoje, do mais recente para o mais antigo.' : 'Pedidos cancelados hoje, do mais recente para o mais antigo.');
    $('lHist').innerHTML = lista.length ? lista.map((p) => {
      const quando = p.atualizado_em ? hora(p.atualizado_em) : '';
      const st = p.situacao === 'cancelado' ? 'Cancelado' + (quando ? ' às ' + quando : '') : (p.situacao === 'saiu_entrega' ? 'Saiu para entrega' : 'Entregue') + (quando ? ' às ' + quando : '');
      return `<article class="k-card hist ${p.situacao}" aria-label="Pedido ${p.numero}">
        <header><strong class="k-canal ${p.tipo_venda === 'viagem' ? 'viagem' : p.canal}">${p.tipo_venda === 'viagem' ? 'VIAGEM' : p.canal === 'loja' ? (p.comanda ? 'COMANDA ' : 'MESA ') + esc(p.mesa) : p.retirada ? 'RETIRADA' : 'DELIVERY'}</strong><span class="k-num">Nº ${p.numero}</span><span class="k-tempo">${esc(st)}</span></header>
        <p class="k-cli">${esc(p.cliente)}${p.canal === 'delivery' && p.bairro ? ' · ' + esc(p.bairro) : ''} · pedido às ${hora(p.criado_em)}</p>
        <ul class="k-itens">${(pedAtual = p, p.itens.map(itemHtml).join(''))}</ul>
        <div class="k-acoes">${p.situacao === 'cancelado'
          ? `<button type="button" class="k-btn ghost" data-id="${p.id}" data-sit="novo">Reabrir pedido</button>`
          : ''}</div>
      </article>`;
    }).join('') : `<p class="k-vazio">Nenhum pedido ${aba === 'entregues' ? 'entregue' : 'cancelado'} hoje</p>`;
  }
  document.querySelector('.k-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-aba]'); if (!b) return;
    aba = b.dataset.aba;
    document.querySelectorAll('.k-tab').forEach((t) => { const on = t === b; t.classList.toggle('on', on); t.setAttribute('aria-selected', on); });
    $('kBoard').hidden = aba !== 'cozinha';
    $('kHist').hidden = aba === 'cozinha';
    desenharHistorico();
    if (aba !== 'cozinha' && novo015) buscar();
  });
  $('lHist').addEventListener('click', (e) => { const b = e.target.closest('[data-sit]'); if (b) mudar(b.dataset.id, b.dataset.sit); });
  // tempo dos cartões anda a cada 30 segundos, sem esperar a próxima busca
  setInterval(() => {
    document.querySelectorAll('.k-tempo').forEach((el) => { el.textContent = minutos({ criado_em: el.dataset.t }) + ' min'; });
    $('kRelogio').textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }, 30000);
  $('kRelogio').textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

  $('kBoard').addEventListener('click', async (e) => {
    const bi = e.target.closest('[data-item]');
    if (bi) {
      if (bi.disabled) return;
      bi.disabled = true;
      // muda na tela na hora
      const pr = bi.dataset.pr === '1';
      pedidos.forEach((p) => p.itens.forEach((i) => { if (i.id === bi.dataset.item) i.pronto = pr; }));
      desenhar();
      try { await SB.rpc('kds_item', { p_slug: slug, p_chave: chave, p_item: bi.dataset.item, p_pronto: pr }); }
      catch (ex) { msg('Não foi possível marcar o item: ' + ex.message); }
      buscar();
      return;
    }
    const b = e.target.closest('[data-sit]'); if (b) mudar(b.dataset.id, b.dataset.sit);
  });
  async function mudar(id, sit) {
    if (ocupado.has(id)) return;
    const p = pedidos.find((x) => x.id === id);
    if (sit === 'cancelado' && !(await confirma({ titulo: 'Cancelar o pedido nº ' + (p ? p.numero : '') + '?', texto: (p ? (p.canal === 'loja' ? 'Mesa ' + p.mesa : 'Delivery') + ' · ' + p.cliente + '. ' : '') + 'Ele vai para a aba Cancelados e pode ser reaberto de lá.', ok: 'Cancelar pedido', voltar: 'Voltar', perigo: true }))) return;
    ocupado.add(id);
    // muda na tela na hora; se o banco recusar, volta na próxima busca
    if (p) { p.situacao = sit; p.atualizado_em = new Date(Date.now() + difRelogio).toISOString(); if (!temHistorico) pedidos = pedidos.filter((x) => !FINAL.includes(x.situacao)); desenhar(); }
    try {
      await SB.rpc('kds_situacao', { p_slug: slug, p_chave: chave, p_pedido: id, p_situacao: sit });
    } catch (ex) {
      msg('Não foi possível mudar o pedido: ' + ex.message);
    } finally {
      ocupado.delete(id);
      buscar();
    }
  }

  buscar().then(() => setTimeout(ciclo, espera()));
})();
