// Pedido Fácil — Painel de atendimento. Endereço: /a/<link-da-loja>?chave=<chave-secreta>
// Mapa de mesas, delivery, conferência (expedição) e acompanhamento da cozinha. Busca tudo a cada 5 segundos (atend_dados).
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (v) => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const partes = location.pathname.split('/').filter(Boolean);
  const qs = new URLSearchParams(location.search);
  const slug = (partes[0] === 'a' && partes[1]) ? decodeURIComponent(partes[1]) : (qs.get('loja') || '');
  const chave = qs.get('chave') || '';
  const INTERVALO = 5000;
  const SIT = { novo: 'Novo', confirmado: 'Confirmado', em_preparo: 'Em preparo', pronto: 'Pronto', saiu_entrega: 'Saiu para entrega', concluido: 'Entregue', cancelado: 'Cancelado' };
  const COZINHA = ['novo', 'confirmado', 'em_preparo', 'pronto'];

  let D = null;            // último retorno do banco
  let difRelogio = 0;
  let aba = 'mesas';
  let mesaAberta = null;   // id da conta aberta no detalhe (ou 'livre:<n>')
  const conferidos = new Map();   // pedido → Set de itens marcados
  const fechar = { forma: '', taxa: true };   // escolhas no fechamento da conta aberta
  let vistos = null;       // pedidos já vistos (para o som)
  let audio = null;

  const agora = () => Date.now() + difRelogio;
  const minutos = (t) => Math.max(0, Math.floor((agora() - new Date(t).getTime()) / 60000));
  const tempo = (m) => (m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0'));
  const hora = (t) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const fone = (t) => { const d = String(t || '').replace(/\D/g, ''); return d.length >= 10 ? '(' + d.slice(0, 2) + ') ' + d.slice(2, -4) + '-' + d.slice(-4) : d; };
  // viagem (016): balcão, sem mesa; antes do 016 a comanda fazia esse papel
  const ehViagem = (p) => p.tipo_venda === 'viagem' || (!p.tipo_venda && p.canal === 'loja' && modo() === 'comanda');
  const rotulo = (p) => (p.canal === 'delivery' ? (p.retirada ? 'RETIRADA' : 'DELIVERY') : ehViagem(p) ? (p.tipo_venda ? 'VIAGEM' : 'COMANDA ' + esc(p.mesa)) : 'MESA ' + esc(p.mesa));
  const classe = (p) => (ehViagem(p) ? 'viagem' : p.canal);
  const taxaPend = (p) => (p.taxa_status === 'aguardando_loja' || p.taxa_status === 'aguardando_cliente') && p.situacao !== 'cancelado';
  const taxaIn = {};   // taxa digitada por pedido (não some na atualização)
  const modo = () => (D && D.loja.modo) || 'mesa';

  function msg(t) { $('aMsg').hidden = !t; $('aMsg').textContent = t || ''; }
  let toastT = null;
  function toast(t, erro) { const el = $('aToast'); el.textContent = t; el.className = 'a-toast' + (erro ? ' erro' : ''); el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 3500); }

  // ---------- som e tela acesa ----------
  function bip() {
    if (!audio) return;
    const t0 = audio.currentTime;
    [0, 0.22].forEach((d, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'sine'; o.frequency.value = i ? 1046 : 784;
      g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.35, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.2);
      o.connect(g).connect(audio.destination); o.start(t0 + d); o.stop(t0 + d + 0.22);
    });
  }
  let trava = null;
  async function manterAcesa() { try { if ('wakeLock' in navigator && !trava) { trava = await navigator.wakeLock.request('screen'); trava.addEventListener('release', () => { trava = null; }); } } catch (e) { /* aparelho não permite */ } }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { manterAcesa(); buscar(); } });
  $('aGo').addEventListener('click', () => {
    try { audio = new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch (e) { audio = null; }
    manterAcesa(); $('aStart').hidden = true; bip();
  });

  // ---------- dados ----------
  // ---------- economia de internet (script 015) ----------
  // só pergunta a "versão" da loja a cada poucos segundos e baixa a lista quando algo mudou;
  // entregues e cancelados do dia só vêm quando alguém pede para ver.
  let novo015 = true, versao = null, ultCheio = 0, ultMudanca = Date.now(), verFim = false;
  async function lista(hist) {
    if (novo015) {
      try { return await SB.rpc('atend_lista', { p_slug: slug, p_chave: chave, p_historico: hist }); }
      catch (e) { if (e.status !== 404) throw e; novo015 = false; }
    }
    return SB.rpc('atend_dados', { p_slug: slug, p_chave: chave });
  }
  const espera = () => { const q = Date.now() - ultMudanca; return q < 180000 ? INTERVALO : q < 1200000 ? 10000 : 15000; };
  async function ciclo() {
    if (!document.hidden && slug && chave) {
      let mudou = true;
      if (novo015 && versao !== null && Date.now() - ultCheio < 600000) {
        try {
          const v = await SB.rpc('painel_versao', { p_slug: slug, p_chave: chave });
          mudou = v === null || Number(v) !== Number(versao);
          if (!mudou) { $('aConn').textContent = 'Atualizado às ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); $('aConn').className = 'a-conn on'; }
        } catch (e) { mudou = false; $('aConn').textContent = 'Sem conexão. Tentando de novo…'; $('aConn').className = 'a-conn off'; }
      }
      if (mudou) await buscar();
    }
    setTimeout(ciclo, espera());
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) buscar(); });

  async function buscar() {
    if (!slug || !chave) { msg('Link do painel incompleto. Copie o link do Painel de atendimento em Dados da loja, no portal.'); $('aConn').textContent = ''; return; }
    let r;
    try {
      r = await lista(false);
      if (r && r.ok && novo015 && verFim) { const h = await lista(true); if (h && h.ok) r.pedidos = r.pedidos.concat(h.pedidos); }
    }
    catch (e) { $('aConn').textContent = 'Sem conexão. Tentando de novo…'; $('aConn').className = 'a-conn off'; return; }
    if (!r || !r.ok) { msg((r && r.motivo) || 'Link do painel inválido.'); D = null; desenhar(); $('aConn').textContent = ''; return; }
    msg('');
    // itens cancelados saem da conta e da conferência; ficam só riscados no detalhe da mesa
    r.pedidos.forEach((p) => { const its = p.itens || []; p.cancelados = its.filter((i) => i.cancelado); p.itens = its.filter((i) => !i.cancelado); });
    if (r.versao !== undefined) { if (r.versao !== versao) ultMudanca = Date.now(); versao = r.versao; }
    ultCheio = Date.now();
    difRelogio = new Date(r.agora).getTime() - Date.now();
    // som: delivery novo ou pedido que ficou pronto (para conferir)
    const chaves = new Set(r.pedidos.map((p) => p.id + ':' + (p.situacao === 'pronto' ? 'p' : '') + (p.itens || []).filter((i) => i.pronto && !i.entregue).length)
      .concat(r.contas.filter((c) => c.conta_pedida_em).map((c) => 'conta:' + c.id)));
    if (vistos) {
      const antes = [...vistos].map((k) => k.split(':')[0]);
      const novo = r.pedidos.some((p) => ((p.canal === 'delivery' || p.tipo_venda === 'viagem') && !antes.includes(p.id) && p.situacao !== 'cancelado'))
        || [...chaves].some((k) => !vistos.has(k) && (k.startsWith('conta:') || /:(p\d*|[1-9]\d*)$/.test(k)));
      if (novo) bip();
    }
    vistos = chaves;
    D = r;
    $('aNome').textContent = r.loja.nome;
    $('aLogo').innerHTML = r.loja.logo_url ? `<img src="${esc(r.loja.logo_url)}" alt="">` : 'PF';
    document.title = 'Atendimento · ' + r.loja.nome;
    if (window.PFIcone) PFIcone(r.loja.logo_url);
    desenhar();
    $('aConn').textContent = 'Atualizado às ' + new Date().toLocaleTimeString('pt-BR');
    $('aConn').className = 'a-conn on';
  }

  // ---------- itens (mesmo formato do painel da cozinha) ----------
  // conferência por item (script 014): na mesa/comanda, cada item pronto já pode ser entregue
  const porItem = (p) => p.canal === 'loja' && !ehViagem(p) && p.itens.length && p.itens[0].id !== undefined;
  const ehComanda = ehViagem;   // viagem e comanda antiga: o cliente é avisado no celular e retira no balcão
  const paraConferir = (p) => {
    if (!porItem(p)) return p.itens.map((it, i) => [it, i]);
    const prontos = p.itens.map((it, i) => [it, i]).filter(([it]) => it.pronto && !it.entregue);
    // pedido inteiro pronto sem os itens marcados (marcado antes do item a item): confere tudo o que falta
    return prontos.length || p.situacao !== 'pronto' ? prontos : p.itens.map((it, i) => [it, i]).filter(([it]) => !it.entregue);
  };
  function emConferencia(p) {
    if (p.aguarda_pagamento || taxaPend(p) || ['cancelado', 'concluido', 'saiu_entrega'].includes(p.situacao)) return false;
    return porItem(p) ? paraConferir(p).length > 0 : p.situacao === 'pronto';
  }
  function itensHtml(p, conferir, cancelar) {
    const podeCancelar = cancelar && !['cancelado', 'concluido', 'saiu_entrega'].includes(p.situacao) && p.itens.length && p.itens[0].id !== undefined;
    const xit = (it) => (podeCancelar && !it.entregue ? `<button type="button" class="a-xit" data-acao="cancitem" data-id="${p.id}" data-item="${it.id}" aria-label="Cancelar ${esc(it.nome)}">Cancelar item</button>` : '');
    const risc = !conferir && p.cancelados && p.cancelados.length ? p.cancelados.map((it) => `<li class="a-cancel-it"><s>${it.quantidade}x ${esc(it.nome)}</s><small>cancelado</small></li>`).join('') : '';
    const marc = conferidos.get(p.id) || new Set();
    const lista = conferir ? paraConferir(p).map(([, i]) => i) : null;
    return '<ul class="a-itens">' + p.itens.map((it, i) => {
      if (lista && !lista.includes(i)) return '';
      if (!conferir && it.entregue) return `<li class="a-entregue"><b>${it.quantidade}x ${esc(it.nome)}</b><small>entregue</small></li>`;
      if (!conferir && it.pronto) return `<li class="a-pronto-it"><b>${it.quantidade}x ${esc(it.nome)}</b><small>pronto, aguardando conferência</small>${xit(it)}</li>`;
      let h = `<b>${it.quantidade}x ${esc(it.nome)}</b>`;
      if (it.sem && it.sem.length) h += `<span class="a-sem">SEM ${esc(it.sem.join(', ').toUpperCase())}</span>`;
      (it.escolhas || []).forEach((e) => (e.opcoes || []).forEach((o) => { h += `<span class="a-op">› ${esc(o.nome)}${o.sem && o.sem.length ? ` <em class="a-sem">SEM ${esc(o.sem.join(', ').toUpperCase())}</em>` : ''}</span>`; }));
      const gr = (it.acomps || []).filter((x) => x.tipo === 'gratis');
      if (gr.length) h += `<span class="a-op">Com: ${esc(gr.map((x) => x.nome).join(', '))}</span>`;
      (it.acomps || []).filter((x) => x.tipo === 'pago').forEach((x) => { h += `<span class="a-op">+ ${esc(x.nome)}</span>`; });
      (it.sugestoes || []).forEach((s) => { h += `<span class="a-op">+ ${esc(s.nome)}${s.itens && s.itens.length ? ' (' + esc(s.itens.join(' + ')) + ')' : ''}</span>`; });
      if (it.observacao) h += `<span class="a-obs">Obs.: ${esc(it.observacao)}</span>`;
      if (!conferir) return `<li>${h}${xit(it)}</li>`;
      const ok = marc.has(i);
      return `<li><button type="button" class="a-chk ${ok ? 'on' : ''}" data-chk="${p.id}" data-i="${i}" aria-pressed="${ok}"><span class="a-box" aria-hidden="true">${ok ? '✓' : ''}</span><span class="a-chk-t">${h}</span></button></li>`;
    }).join('') + risc + '</ul>' + (!conferir && p.acomps && p.acomps.length ? `<p class="a-acped">Mandar junto: ${esc(p.acomps.map((x) => x.nome).join(', '))}</p>` : '');
  }
  const chip = (p) => (taxaPend(p) ? '<span class="a-sit aguarda">Taxa a combinar</span>'
    : `<span class="a-sit ${p.aguarda_pagamento && p.situacao !== 'cancelado' ? 'aguarda' : p.situacao}">${p.aguarda_pagamento && p.situacao !== 'cancelado' ? 'Aguardando pagamento' : SIT[p.situacao]}</span>`);
  const btn = (acao, id, txt, cls, extra) => `<button type="button" class="a-btn ${cls || ''}" data-acao="${acao}" data-id="${id}" ${extra || ''}>${txt}</button>`;

  // ---------- mesas ----------
  function contasComPedidos() {
    return D.contas.map((c) => {
      const peds = D.pedidos.filter((p) => p.mesa_conta_id === c.id);
      const ativos = peds.filter((p) => p.situacao !== 'cancelado');
      const ultimo = peds.reduce((m, p) => (new Date(p.criado_em) > m ? new Date(p.criado_em) : m), new Date(c.aberta_em));
      return {
        ...c, peds, ativos, ultimo,
        cozinha: ativos.some((p) => COZINHA.includes(p.situacao) && !p.aguarda_pagamento),
        aguarda: ativos.some((p) => p.aguarda_pagamento),
        conta: !!c.conta_pedida_em,
        total: ativos.reduce((a, p) => a + Number(p.total), 0),
        pendente: ativos.filter((p) => !p.pago_em).reduce((a, p) => a + Number(p.subtotal), 0)
      };
    });
  }
  function desenharMesas() {
    const L = D.loja, contas = contasComPedidos();
    const alerta = Number(L.alerta_min || 30);
    const cor = (c) => (!c ? 'livre' : c.conta ? 'conta' : minutos(c.ultimo) >= alerta ? 'alerta' : 'ocupada');
    const tile = (n, c) => {
      const st = cor(c);
      const nome = ((c && c.tipo === 'comanda') || (!c && L.modo === 'comanda') ? 'Comanda ' : 'Mesa ') + esc(n);
      return `<button type="button" class="a-mesa ${st}" data-mesa="${c ? c.id : 'livre:' + esc(n)}" aria-label="${nome}, ${st === 'livre' ? 'livre' : 'ocupada'}">
        <span class="a-mesa-n">${esc(n)}</span>
        ${c ? `<span class="a-mesa-i">${c.conta ? '<span title="Pediu a conta" aria-label="Pediu a conta">💵</span>' : ''}${c.cozinha ? '<span title="Pedido na cozinha" aria-label="Pedido na cozinha">🍳</span>' : ''}${c.aguarda ? '<span class="a-pagar" title="Aguardando pagamento">$</span>' : ''}</span>
          <span class="a-mesa-t">${st === 'conta' ? 'Pediu a conta há ' + tempo(minutos(c.conta_pedida_em)) : tempo(minutos(c.aberta_em)) + (st === 'alerta' ? ' · sem pedir há ' + tempo(minutos(c.ultimo)) : '')}</span>
          <span class="a-mesa-v">${money(c.total)}</span>` : '<span class="a-mesa-t">Livre</span>'}
      </button>`;
    };
    let html = '';
    if (L.modo === 'comanda') {
      html = contas.length ? contas.map((c) => tile(c.mesa, c)).join('') : '<p class="a-vazio">Nenhuma comanda aberta.</p>';
    } else {
      const mesas = contas.filter((c) => c.tipo !== 'comanda');
      const porMesa = new Map(mesas.map((c) => [String(c.mesa), c]));
      const comMesas = L.atende_mesas !== false;
      if (comMesas) for (let n = 1; n <= Number(L.qtd_mesas || 0); n++) html += tile(n, porMesa.get(String(n)));
      // contas de mesas fora da numeração (pedidos antigos, mesa digitada)
      mesas.filter((c) => !comMesas || !(Number(c.mesa) >= 1 && Number(c.mesa) <= Number(L.qtd_mesas || 0))).forEach((c) => { html += tile(c.mesa, c); });
      // comandas abertas antes da troca para viagem: continuam aqui até serem fechadas
      const coms = contas.filter((c) => c.tipo === 'comanda');
      if (coms.length) html += `<p class="a-sep">Comandas abertas (antes da venda para viagem)</p>` + coms.map((c) => tile(c.mesa, c)).join('');
      if (!html) html = comMesas ? '<p class="a-vazio">A loja ainda não informou a quantidade de mesas. Configure em Dados da loja, no portal.</p>' : '<p class="a-vazio">A loja não atende nas mesas.</p>';
    }
    $('aMapa').innerHTML = html;
    $('aLegenda').innerHTML = `<span><i class="livre"></i>Livre</span><span><i class="ocupada"></i>Ocupada</span><span><i class="alerta"></i>Sem pedir há ${alerta} min ou mais</span><span><i class="conta"></i>💵 Pediu a conta</span><span>🍳 Pedido na cozinha</span><span><b class="a-pagar">$</b> Aguardando pagamento</span>`;
    $('tMesasT').textContent = L.modo === 'comanda' ? 'Comandas' : 'Mesas';
    $('cMesas').textContent = contas.length;
    if (mesaAberta) desenharDetalheMesa();
  }
  function desenharDetalheMesa() {
    const L = D.loja;
    const c = contasComPedidos().find((x) => x.id === mesaAberta);
    if (!c) {
      const n = String(mesaAberta).startsWith('livre:') ? mesaAberta.slice(6) : '';
      if (!n) { fecharModal(); return; }
      $('mMesaT').textContent = 'Mesa ' + n;
      $('mMesaBody').innerHTML = lancarBtn(n) + '<p class="a-vazio">Mesa livre. Quando o cliente fizer o pedido pelo QR Code da mesa (ou você lançar), ela aparece ocupada.</p>';
      return;
    }
    $('mMesaT').textContent = (c.tipo === 'comanda' ? 'Comanda ' : 'Mesa ') + c.mesa + ' · aberta às ' + hora(c.aberta_em);
    const pctAtiva = L.taxa_servico && L.mesa_pagamento === 'final';
    const serv = pctAtiva && fechar.taxa ? Math.round(c.pendente * Number(L.taxa_servico)) / 100 : 0;
    const pctTxt = String(Number(L.taxa_servico || 0)).replace('.', ',') + '%';
    const peds = c.peds.map((p) => `<article class="a-ped ${p.situacao === 'cancelado' ? 'cancelado' : ''}">
        <header><strong>Nº ${p.numero}</strong><span>${hora(p.criado_em)} · ${esc(p.cliente)}</span>${chip(p)}<b class="a-ped-v">${money(p.total)}</b></header>
        ${itensHtml(p, false, true)}
        <div class="a-acoes">
          ${p.aguarda_pagamento && p.situacao !== 'cancelado' ? btn('pagar', p.id, 'Confirmar pagamento (' + esc(p.pagamento) + ')', 'ok') : ''}
          ${['novo', 'confirmado'].includes(p.situacao) || (p.aguarda_pagamento && p.situacao !== 'cancelado') ? btn('cancelar', p.id, 'Cancelar pedido', 'ghost') : ''}
        </div>
      </article>`).join('');
    const pend = c.pendente > 0;
    $('mMesaBody').innerHTML = (c.tipo !== 'comanda' ? lancarBtn(c.mesa) : '') + (c.conta ? `<p class="a-conta-ped">💵 O cliente pediu a conta às ${hora(c.conta_pedida_em)}.</p>` : '') + peds + `
      <div class="a-fecha">
        ${linhaV('Itens', money(c.ativos.reduce((a, p) => a + Number(p.subtotal), 0)))}
        ${c.ativos.some((p) => Number(p.taxa_servico)) ? linhaV('Taxa de serviço (já nos pedidos)', money(c.ativos.reduce((a, p) => a + Number(p.taxa_servico || 0), 0))) : ''}
        ${pctAtiva && pend ? `<label class="a-taxa"><input type="checkbox" id="fTaxa" ${fechar.taxa ? 'checked' : ''}> Cobrar taxa de serviço (${pctTxt}) <b>${money(serv)}</b></label>` : ''}
        ${linhaV('<b>Total</b>', '<b>' + money(c.total + serv) + '</b>', 'tot')}
        ${pend ? `<label class="a-forma">Pago com <select id="fForma"><option value="">Escolha…</option>${D.formas.map((f) => `<option value="${f.id}" ${fechar.forma === f.id ? 'selected' : ''}>${esc(f.nome)}</option>`).join('')}</select></label>` : ''}
        ${c.aguarda ? '<p class="a-aviso">Há pedido aguardando confirmação de pagamento. Confirme antes de fechar.</p>' : ''}
        <button type="button" class="a-btn ok big" data-acao="fechar" data-id="${c.id}" ${c.aguarda ? 'disabled' : ''}>${pend ? 'Fechar conta' : 'Liberar mesa'}</button>
      </div>`;
  }
  // garçom lança pedido na mesa (cliente que não usa o celular): abre o cardápio da mesa dentro do painel
  const lancarBtn = (n) => (Number(n) >= 1 && Number(n) <= Number(D.loja.qtd_mesas || 0) && D.loja.atende_viagem !== undefined
    ? `<button type="button" class="a-btn ok a-lancar" data-acao="lancarmesa" data-mesa-n="${esc(n)}">＋ Adicionar item na mesa ${esc(n)}</button>` : '');
  const linhaV = (a, b, cls) => `<p class="a-linha ${cls || ''}"><span>${a}</span><span>${b}</span></p>`;
  function abrirModal(id) { mesaAberta = id; fechar.forma = ''; fechar.taxa = true; desenharDetalheMesa(); $('mMesa').hidden = false; setTimeout(() => $('mMesaX').focus(), 30); }
  function fecharModal() { mesaAberta = null; $('mMesa').hidden = true; }
  $('aMapa').addEventListener('click', (e) => { const b = e.target.closest('[data-mesa]'); if (b) abrirModal(b.dataset.mesa); });
  $('mMesaX').addEventListener('click', fecharModal);
  $('mMesa').addEventListener('click', (e) => { if (e.target.id === 'mMesa') fecharModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('mMesa').hidden && !document.querySelector('.pf-dlg')) fecharModal(); });
  $('mMesaBody').addEventListener('change', (e) => {
    if (e.target.id === 'fForma') fechar.forma = e.target.value;
    if (e.target.id === 'fTaxa') { fechar.taxa = e.target.checked; desenharDetalheMesa(); }
  });

  // ---------- delivery ----------
  function desenharDelivery() {
    const ds = D.pedidos.filter((p) => p.canal === 'delivery').sort((a, b) => new Date(a.criado_em) - new Date(b.criado_em));
    const grupos = [
      ['Taxa a definir', ds.filter((p) => p.taxa_status === 'aguardando_loja' && p.situacao !== 'cancelado'), 'taxa'],
      ['Aguardando o cliente confirmar a taxa', ds.filter((p) => p.taxa_status === 'aguardando_cliente' && p.situacao !== 'cancelado'), 'taxacli'],
      ['Aguardando pagamento', ds.filter((p) => !taxaPend(p) && p.aguarda_pagamento && p.situacao !== 'cancelado'), 'aguarda'],
      ['Na cozinha', ds.filter((p) => !taxaPend(p) && !p.aguarda_pagamento && ['novo', 'confirmado', 'em_preparo'].includes(p.situacao)), 'cozinha'],
      ['Pronto · confira na aba Conferência', ds.filter((p) => !p.aguarda_pagamento && p.situacao === 'pronto'), 'pronto'],
      ['Saiu para entrega', ds.filter((p) => p.situacao === 'saiu_entrega'), 'saiu'],
      ['Entregues hoje', ds.filter((p) => p.situacao === 'concluido').reverse(), 'fim'],
      ['Cancelados hoje', ds.filter((p) => p.situacao === 'cancelado').reverse(), 'fim']
    ];
    const card = (p, g) => `<article class="a-ped del">
        <header><strong>Nº ${p.numero}</strong><span>${hora(p.criado_em)} · há ${tempo(minutos(p.criado_em))}</span>${chip(p)}<b class="a-ped-v">${money(p.total)}</b></header>
        <p class="a-cli"><b>${esc(p.cliente)}</b>${p.telefone ? ' · ' + esc(fone(p.telefone)) : ''}<br>${p.retirada ? '<b>RETIRADA</b>: o cliente busca na loja' + (p.retirada_por ? ' · quem vai retirar: ' + esc(p.retirada_por) : '') : esc(p.endereco || '') + (p.cidade_uf ? ' · ' + esc(p.cidade_uf) : '')}${p.referencia ? ' · ' + esc(p.referencia) : ''}</p>
        ${g === 'taxa' ? `<div class="a-taxa-def"><p>O bairro <b>${esc(p.bairro || '')}</b> não está na lista. Informe a taxa de entrega: o cliente confirma o valor antes de o pedido ir para a cozinha.</p>
          <label>Taxa de entrega R$ <input inputmode="decimal" data-taxa="${p.id}" value="${esc(taxaIn[p.id] || '')}" placeholder="0,00" autocomplete="off"></label>
          <label class="a-taxa-salvar"><input type="checkbox" data-salvar="${p.id}" checked> Salvar o bairro ${esc(p.bairro || '')} com essa taxa</label></div>` : ''}
        ${g === 'taxacli' ? `<p class="a-aviso">Taxa informada: ${money(p.taxa_entrega)}. Esperando o cliente confirmar o total de ${money(p.total)} na tela do pedido.</p>
          <div class="a-taxa-def"><label>Mudar a taxa para R$ <input inputmode="decimal" data-taxa="${p.id}" value="${esc(taxaIn[p.id] || '')}" placeholder="${String(Number(p.taxa_entrega).toFixed(2)).replace('.', ',')}" autocomplete="off"></label></div>` : ''}
        <p class="a-pag">${esc(p.pagamento || '')}${p.troco ? ' · troco ' + money(p.troco) + ' (para ' + money(p.pago_com) + ')' : ''}${Number(p.taxa_entrega) ? ' · entrega ' + money(p.taxa_entrega) : ''}</p>
        ${g === 'fim' ? '' : itensHtml(p, false)}
        <div class="a-acoes">
          ${g === 'taxa' ? btn('deftaxa', p.id, 'Enviar taxa ao cliente', 'ok') + btn('recusartaxa', p.id, 'Não entregamos', 'ghost') : ''}
          ${g === 'taxacli' ? btn('deftaxa2', p.id, 'Enviar nova taxa', 'ghost') + btn('recusartaxa', p.id, 'Cancelar', 'ghost') : ''}
          ${(g === 'taxa' || g === 'taxacli') && String(p.telefone || '').replace(/\D/g, '').length >= 10 ? `<a class="a-btn ghost" target="_blank" rel="noopener" href="https://wa.me/55${String(p.telefone).replace(/\D/g, '')}?text=${encodeURIComponent(g === 'taxa' ? 'Olá, ' + p.cliente + '! Recebemos o seu pedido nº ' + p.numero + '. Estamos vendo a taxa de entrega para o bairro ' + (p.bairro || '') + '.' : 'Olá, ' + p.cliente + '! A taxa de entrega do seu pedido nº ' + p.numero + ' é ' + money(p.taxa_entrega) + ' e o total fica ' + money(p.total) + '. Confirme na tela do pedido para irmos para a cozinha.')}">WhatsApp do cliente</a>` : ''}
          ${g === 'aguarda' ? btn('pagar', p.id, 'Confirmar pagamento', 'ok') + btn('cancelar', p.id, 'Cancelar', 'ghost') : ''}
          ${g === 'cozinha' ? btn('cancelar', p.id, 'Cancelar', 'ghost') : ''}
          ${g === 'saiu' ? btn('entregue', p.id, 'Entregue', 'ok') : ''}
        </div>
      </article>`;
    const fimQtd = (t, n) => (D.fim ? (t.startsWith('Entregues') ? D.fim.concluido : D.fim.cancelado) : n);
    $('aDel').innerHTML = grupos.map(([t, lista, g]) => {
      if (g === 'fim' && D.fim && !verFim) {   // recolhido: só a contagem (economiza internet)
        const n = fimQtd(t, 0);
        return n ? `<section class="a-grupo fim"><h2>${t} <span>${n}</span> <button type="button" class="a-btn ghost a-verfim" data-acao="verfim">Mostrar</button></h2></section>` : '';
      }
      if (g === 'fim' && !lista.length) return '';
      return `<section class="a-grupo ${g}"><h2>${t} <span>${lista.length}</span>${g === 'fim' && D.fim ? ' <button type="button" class="a-btn ghost a-verfim" data-acao="verfim">Esconder</button>' : ''}</h2>${lista.length ? `<div class="a-grid">${lista.map((p) => card(p, g)).join('')}</div>` : '<p class="a-vazio">Nenhum</p>'}</section>`;
    }).join('');
    $('cDelivery').textContent = ds.filter((p) => !['concluido', 'cancelado'].includes(p.situacao)).length;
    $('cDelivery').classList.toggle('alerta', ds.some((p) => p.taxa_status === 'aguardando_loja' && p.situacao !== 'cancelado'));
  }

  // ---------- viagem (016) ----------
  function desenharViagem() {
    const vs = D.pedidos.filter((p) => ehViagem(p) && p.tipo_venda).sort((a, b) => new Date(a.criado_em) - new Date(b.criado_em));
    const grupos = [
      ['Aguardando pagamento', vs.filter((p) => p.aguarda_pagamento && p.situacao !== 'cancelado'), 'aguarda'],
      ['Na cozinha', vs.filter((p) => !p.aguarda_pagamento && ['novo', 'confirmado', 'em_preparo'].includes(p.situacao)), 'cozinha'],
      ['Pronto · confira na aba Conferência', vs.filter((p) => !p.aguarda_pagamento && p.situacao === 'pronto'), 'pronto'],
      ['Entregues hoje', vs.filter((p) => p.situacao === 'concluido').reverse(), 'fim'],
      ['Cancelados hoje', vs.filter((p) => p.situacao === 'cancelado').reverse(), 'fim']
    ];
    const card = (p, g) => `<article class="a-ped del">
        <header><strong>Nº ${p.numero}</strong><span>${hora(p.criado_em)} · há ${tempo(minutos(p.criado_em))}</span>${chip(p)}<b class="a-ped-v">${money(p.total)}</b></header>
        <p class="a-cli"><b>${esc(p.cliente)}</b>${p.telefone ? ' · ' + esc(fone(p.telefone)) : ''}</p>
        <p class="a-pag">${esc(p.pagamento || '')}${p.pago_em ? ' · pago' : g !== 'aguarda' && g !== 'fim' ? ' · paga na retirada' : ''}${p.troco ? ' · troco ' + money(p.troco) + ' (para ' + money(p.pago_com) + ')' : ''}</p>
        ${g === 'fim' ? '' : itensHtml(p, false, g !== 'pronto')}
        <div class="a-acoes">
          ${g === 'aguarda' ? btn('pagar', p.id, 'Confirmar pagamento', 'ok') + btn('cancelar', p.id, 'Cancelar', 'ghost') : ''}
          ${g === 'cozinha' && ['novo', 'confirmado'].includes(p.situacao) ? btn('cancelar', p.id, 'Cancelar', 'ghost') : ''}
        </div>
      </article>`;
    const fq = (t) => (D.fim ? (t.startsWith('Entregues') ? D.fim.viagem_concluido : D.fim.viagem_cancelado) : 0);
    $('aVia').innerHTML = grupos.map(([t, lista, g]) => {
      if (g === 'fim' && D.fim && !verFim) {
        const n = fq(t) || 0;
        return n ? `<section class="a-grupo fim"><h2>${t} <span>${n}</span> <button type="button" class="a-btn ghost a-verfim" data-acao="verfim">Mostrar</button></h2></section>` : '';
      }
      if (g === 'fim' && !lista.length) return '';
      return `<section class="a-grupo ${g}"><h2>${t} <span>${lista.length}</span>${g === 'fim' && D.fim ? ' <button type="button" class="a-btn ghost a-verfim" data-acao="verfim">Esconder</button>' : ''}</h2>${lista.length ? `<div class="a-grid">${lista.map((p) => card(p, g)).join('')}</div>` : '<p class="a-vazio">Nenhum</p>'}</section>`;
    }).join('');
    $('cViagem').textContent = vs.filter((p) => !['concluido', 'cancelado'].includes(p.situacao)).length;
    $('cViagem').classList.toggle('alerta', vs.some((p) => p.aguarda_pagamento && p.situacao !== 'cancelado'));
  }
  // abas que a loja usa (mesas e viagem são opções independentes)
  function mostrarAbas() {
    const L = D.loja;
    if (L.atende_viagem === undefined) { $('tViagem').hidden = true; $('aNovoVia').hidden = true; return; }   // antes do 016
    const temViagem = L.atende_viagem || D.pedidos.some((p) => p.tipo_venda === 'viagem');
    const temMesas = L.atende_mesas || D.contas.length > 0;
    $('tViagem').hidden = !temViagem; $('aNovoVia').hidden = !L.atende_viagem;
    $('tMesas').hidden = !temMesas;
    $('tDelivery').hidden = !L.faz_delivery && !D.pedidos.some((p) => p.canal === 'delivery');
    const atual = document.querySelector(`.a-tab[data-aba="${aba}"]`);
    if (atual && atual.hidden) { const prim = [...document.querySelectorAll('.a-tab')].find((t) => !t.hidden); if (prim) prim.click(); }
  }

  // ---------- lançar pedido pelo painel (caixa: viagem; garçom: mesa) ----------
  function abrirLanc(mesa) {
    const u = '/c/' + encodeURIComponent(slug) + (mesa ? '?canal=loja&mesa=' + encodeURIComponent(mesa) : '?canal=viagem') + '&balcao=' + encodeURIComponent(chave);
    $('mLancT').textContent = mesa ? 'Adicionar item na mesa ' + mesa : 'Novo pedido para viagem';
    $('mLancF').src = u;
    $('mLanc').hidden = false;
  }
  function fecharLanc() { $('mLanc').hidden = true; $('mLancF').src = 'about:blank'; }
  $('mLancX').addEventListener('click', fecharLanc);
  $('aNovoVia').addEventListener('click', () => abrirLanc(null));
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data || !e.data.pf) return;
    if (e.data.pf === 'balcao-fechar') fecharLanc();
    if (e.data.pf === 'balcao-lancado') { toast('Pedido nº ' + e.data.numero + ' lançado' + (e.data.aguarda ? ': aguardando pagamento.' : '.')); buscar(); }
  });

  // ---------- conferência ----------
  function desenharConferencia() {
    const prontos = D.pedidos.filter(emConferencia).sort((a, b) => new Date(a.atualizado_em) - new Date(b.atualizado_em));
    $('aConf').innerHTML = prontos.length ? prontos.map((p) => {
      const marc = conferidos.get(p.id) || new Set();
      const conf = paraConferir(p);
      const tudo = conf.every(([, i]) => marc.has(i));
      const faltam = conf.filter(([, i]) => !marc.has(i)).length;
      const naCozinha = porItem(p) ? p.itens.filter((it) => !it.pronto && !it.entregue) : [];
      const parcial = porItem(p) && naCozinha.length > 0;
      return `<article class="a-ped conf" aria-label="Pedido ${p.numero}">
        <header><strong class="a-rot ${classe(p)}">${rotulo(p)}</strong><span>Nº ${p.numero} · ${esc(p.cliente)}</span><span class="a-pronto">pronto há ${tempo(minutos(p.atualizado_em))}</span></header>
        ${p.canal === 'delivery' ? `<p class="a-cli">${p.retirada ? 'Retirada' + (p.retirada_por ? ': ' + esc(p.retirada_por) : '') : esc(p.endereco || '')}</p>` : ''}
        ${conf.length > 1 ? `<button type="button" class="a-todos" data-todos="${p.id}">${tudo ? 'Desmarcar todos' : 'Marcar todos (' + conf.length + ')'}</button>` : ''}
        ${itensHtml(p, true)}
        ${parcial ? `<p class="a-cozinha-ainda">Ainda na cozinha: ${naCozinha.map((it) => it.quantidade + 'x ' + esc(it.nome)).join(', ')}</p>` : ''}
        ${p.observacoes ? `<p class="a-obs">Obs. do pedido: ${esc(p.observacoes)}</p>` : ''}
        <div class="a-acoes">
          ${parcial ? '' : btn('voltar', p.id, 'Voltar para a cozinha', 'ghost')}
          ${ehComanda(p)
            ? (p.chamado_em
              ? btn('entregar', p.id, !p.pago_em ? 'Cliente retirou e pagou (' + esc(p.pagamento || '') + ')' : 'Cliente retirou', 'ok grow') + '<span class="a-chamado">Cliente avisado às ' + hora(p.chamado_em) + '</span>'
              : btn('chamar', p.id, 'Pronto: avisar o cliente (' + (p.tipo_venda ? 'pedido nº ' + p.numero : 'comanda ' + esc(p.mesa)) + ')', 'ok grow', tudo ? '' : 'disabled title="Marque todos os itens"'))
            : porItem(p)
            ? btn('entregaritens', p.id, (parcial ? 'Entregar ' + conf.length + ' item(ns) na ' : 'Entregue na ') + (modo() === 'comanda' ? 'comanda ' : 'mesa ') + esc(p.mesa), 'ok grow', tudo ? '' : 'disabled title="Marque todos os itens"')
            : btn(p.canal === 'delivery' && !p.retirada ? 'despachar' : 'entregar', p.id, p.retirada ? 'Entregue ao cliente' : p.canal === 'delivery' ? 'Despachar' : 'Entregue na ' + (modo() === 'comanda' ? 'comanda ' : 'mesa ') + esc(p.mesa), 'ok grow', tudo ? '' : 'disabled title="Marque todos os itens"')}
        </div>
        ${tudo ? '' : `<p class="a-falta">Marque os ${faltam} item(ns) que faltam conferir.</p>`}
      </article>`;
    }).join('') : '<p class="a-vazio">Nenhum pedido pronto para conferir.</p>';
    $('cConf').textContent = prontos.length;
    $('cConf').classList.toggle('alerta', prontos.length > 0);
  }
  $('aDel').addEventListener('input', (e) => { const id = e.target.dataset.taxa; if (id) taxaIn[id] = e.target.value; });
  $('aConf').addEventListener('click', (e) => {
    const t = e.target.closest('[data-todos]');
    if (t) {
      const p = ped(t.dataset.todos); if (!p) return;
      const idx = paraConferir(p).map(([, i]) => i), s = conferidos.get(p.id) || new Set();
      const todos = idx.every((i) => s.has(i));
      conferidos.set(p.id, todos ? new Set() : new Set(idx));
      desenharConferencia();
      const nb = document.querySelector(`[data-todos="${p.id}"]`); if (nb) nb.focus();
      return;
    }
    const b = e.target.closest('[data-chk]'); if (!b) return;
    const id = b.dataset.chk, i = Number(b.dataset.i);
    const s = conferidos.get(id) || new Set();
    if (s.has(i)) s.delete(i); else s.add(i);
    conferidos.set(id, s);
    desenharConferencia();
    const nb = document.querySelector(`[data-chk="${id}"][data-i="${i}"]`); if (nb) nb.focus();
  });

  // ---------- cozinha (só acompanhar) ----------
  function desenharCozinha() {
    const ps = D.pedidos.filter((p) => COZINHA.includes(p.situacao) && !p.aguarda_pagamento && !taxaPend(p));
    const col = (t, cls, lista) => `<section class="a-col"><h2 class="${cls}">${t} <span>${lista.length}</span></h2>${lista.length ? lista.map((p) => `<article class="a-ped mini">
        <header><strong class="a-rot ${classe(p)}">${rotulo(p)}</strong><span>Nº ${p.numero}</span><span class="a-pronto">${tempo(minutos(p.criado_em))}</span></header>
        ${itensHtml(p, false)}</article>`).join('') : '<p class="a-vazio">Nenhum</p>'}</section>`;
    $('aCoz').innerHTML = col('Novos', 'novo', ps.filter((p) => p.situacao === 'novo' || p.situacao === 'confirmado'))
      + col('Em preparo', 'preparo', ps.filter((p) => p.situacao === 'em_preparo'))
      + col('Prontos', 'pronto', ps.filter((p) => p.situacao === 'pronto'));
    $('cCozinha').textContent = ps.length;
  }

  function desenhar() {
    if (!D) { ['aMapa', 'aDel', 'aVia', 'aConf', 'aCoz'].forEach((id) => { $(id).innerHTML = ''; }); return; }
    // conferências de pedidos que já saíram da lista
    const prontos = new Set(D.pedidos.filter(emConferencia).map((p) => p.id));
    [...conferidos.keys()].forEach((k) => { if (!prontos.has(k)) conferidos.delete(k); });
    const digitando = $('aDel').contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
    mostrarAbas(); desenharMesas(); if (!digitando) desenharDelivery(); desenharViagem(); desenharConferencia(); desenharCozinha();
  }

  // ---------- abas ----------
  document.querySelector('.a-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-aba]'); if (!b) return;
    aba = b.dataset.aba;
    document.querySelectorAll('.a-tab').forEach((t) => { const on = t === b; t.classList.toggle('on', on); t.setAttribute('aria-selected', on); });
    $('abaMesas').hidden = aba !== 'mesas'; $('abaDelivery').hidden = aba !== 'delivery'; $('abaViagem').hidden = aba !== 'viagem';
    $('abaConferencia').hidden = aba !== 'conferencia'; $('abaCozinha').hidden = aba !== 'cozinha';
  });

  // ---------- ações ----------
  const ped = (id) => D && D.pedidos.find((p) => p.id === id);
  async function rpc(nome, args, ok) {
    try { await SB.rpc(nome, Object.assign({ p_slug: slug, p_chave: chave }, args)); if (ok) toast(ok); }
    catch (e) { toast(e.message, true); }
    await buscar();
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-acao]'); if (!b || b.disabled) return;
    const id = b.dataset.id, acao = b.dataset.acao, p = ped(id);
    const nome = p ? 'nº ' + p.numero : '';
    if (acao === 'pagar') {
      if (!(await confirma({ titulo: 'Confirmar o pagamento do pedido ' + nome + '?', texto: (p ? 'Valor: ' + money(p.total) + (p.pagamento ? ' · ' + p.pagamento : '') + '. ' : '') + 'Depois de confirmar, o pedido vai para a cozinha.', ok: 'Confirmar pagamento' }))) return;
      b.disabled = true; return rpc('atend_confirmar_pagamento', { p_pedido: id }, 'Pagamento confirmado. Pedido enviado para a cozinha.');
    }
    if (acao === 'cancelar') {
      if (!(await confirma({ titulo: 'Cancelar o pedido ' + nome + '?', texto: p ? rotulo(p).replace(/<[^>]+>/g, '') + ' · ' + p.cliente + ' · ' + money(p.total) : '', ok: 'Cancelar pedido', voltar: 'Voltar', perigo: true }))) return;
      b.disabled = true; return rpc('atend_situacao', { p_pedido: id, p_situacao: 'cancelado' }, 'Pedido cancelado.');
    }
    if (acao === 'voltar') {
      if (!(await confirma({ titulo: 'Voltar o pedido ' + nome + ' para a cozinha?', texto: 'Use quando faltar item ou algo estiver errado. Ele volta para "Em preparo" no painel da cozinha.', ok: 'Voltar para a cozinha' }))) return;
      b.disabled = true; conferidos.delete(id); return rpc('atend_situacao', { p_pedido: id, p_situacao: 'em_preparo' }, 'Pedido voltou para a cozinha.');
    }
    if (acao === 'deftaxa' || acao === 'deftaxa2') {
      const v = taxaIn[id];
      const tx = parseFloat(String(v || '').replace(/\./g, '').replace(',', '.'));
      if (!(tx >= 0)) { toast('Informe a taxa de entrega', true); const i = document.querySelector(`[data-taxa="${id}"]`); if (i) i.focus(); return; }
      const sv = document.querySelector(`[data-salvar="${id}"]`);
      b.disabled = true;
      delete taxaIn[id];
      return rpc('atend_definir_taxa', { p_pedido: id, p_taxa: tx, p_salvar_bairro: acao === 'deftaxa' && !!(sv && sv.checked) }, 'Taxa enviada. Esperando o cliente confirmar.');
    }
    if (acao === 'recusartaxa') {
      if (!(await confirma({ titulo: 'Não entregar no bairro ' + (p ? p.bairro || '' : '') + '?', texto: 'O pedido ' + nome + ' é cancelado e o cliente vê que a loja não entrega no endereço dele.', ok: 'Cancelar pedido', voltar: 'Voltar', perigo: true }))) return;
      b.disabled = true; return rpc('atend_recusar_taxa', { p_pedido: id }, 'Pedido cancelado.');
    }
    if (acao === 'cancitem') {
      const it = p && p.itens.find((x) => x.id === b.dataset.item); if (!it) return;
      if (!(await confirma({ titulo: 'Cancelar ' + it.quantidade + 'x ' + it.nome + '?', texto: 'Sai do pedido ' + nome + (p.canal === 'loja' && !ehViagem(p) ? ' e da conta da mesa ' + p.mesa : '') + '. Se a cozinha ainda não fez, ele some do painel da cozinha.', ok: 'Cancelar item', voltar: 'Voltar', perigo: true }))) return;
      b.disabled = true;
      try {
        const r = await SB.rpc('atend_cancelar_item', { p_slug: slug, p_chave: chave, p_item: it.id });
        toast(r && r.pago ? 'Item cancelado. Este pedido já estava pago: devolva ' + money(r.valor) + ' ao cliente.' : 'Item cancelado. ' + money(r ? r.valor : 0) + ' saiu da conta.' + (r && r.pedido_cancelado ? ' Era o único item: o pedido foi cancelado.' : ''));
      } catch (ex) { toast(ex.message, true); b.disabled = false; }
      await buscar();
      if (!$('mMesa').hidden) desenharDetalheMesa();
      return;
    }
    if (acao === 'lancarmesa') { abrirLanc(b.dataset.mesaN); return; }
    if (acao === 'verfim') { verFim = !verFim; b.disabled = true; await buscar(); return; }
    if (acao === 'chamar') {
      b.disabled = true;
      return rpc('atend_chamar', { p_pedido: id }, 'Cliente do pedido ' + nome + ' avisado no celular.');
    }
    if (acao === 'entregaritens') {
      const marc = conferidos.get(id) || new Set();
      const ids = p ? paraConferir(p).filter(([, i]) => marc.has(i)).map(([it]) => it.id) : [];
      b.disabled = true; conferidos.delete(id);
      return rpc('atend_entregar_itens', { p_pedido: id, p_itens: ids }, ids.length + ' item(ns) entregue(s) na ' + (modo() === 'comanda' ? 'comanda ' : 'mesa ') + (p ? p.mesa : '') + '.');
    }
    if (acao === 'entregar') { b.disabled = true; return rpc('atend_situacao', { p_pedido: id, p_situacao: 'concluido' }, 'Pedido ' + nome + ' entregue.'); }
    if (acao === 'despachar') { b.disabled = true; return rpc('atend_situacao', { p_pedido: id, p_situacao: 'saiu_entrega' }, 'Pedido ' + nome + ' saiu para entrega.'); }
    if (acao === 'entregue') { b.disabled = true; return rpc('atend_situacao', { p_pedido: id, p_situacao: 'concluido' }, 'Pedido ' + nome + ' entregue.'); }
    if (acao === 'fechar') {
      const c = contasComPedidos().find((x) => x.id === id); if (!c) return;
      const L = D.loja, pend = c.pendente > 0;
      if (pend && !fechar.forma) { toast('Escolha como foi pago', true); const s = $('fForma'); if (s) s.focus(); return; }
      const serv = L.taxa_servico && L.mesa_pagamento === 'final' && fechar.taxa && pend ? Math.round(c.pendente * Number(L.taxa_servico)) / 100 : 0;
      const forma = pend ? (D.formas.find((f) => f.id === fechar.forma) || {}).nome : '';
      const nomeM = (c.tipo === 'comanda' ? 'comanda ' : 'mesa ') + c.mesa;
      const abertos = c.peds.filter((x) => !['cancelado', 'concluido'].includes(x.situacao)).length;
      const avisoAb = abertos ? ' ' + abertos + ' pedido(s) ainda não conferido(s) ou na cozinha serão dados como entregues.' : '';
      if (!(await confirma({ titulo: (pend ? 'Fechar a conta da ' : 'Liberar a ') + nomeM + '?', texto: (pend ? 'Total ' + money(c.total + serv) + (serv ? ' (com taxa de serviço de ' + money(serv) + ')' : '') + ', pago com ' + forma + '. A mesa fica livre.' : 'Todos os pedidos já foram pagos. A mesa fica livre.') + avisoAb, ok: pend ? 'Fechar conta' : 'Liberar mesa' }))) return;
      b.disabled = true;
      try {
        await SB.rpc('atend_fechar_conta', { p_slug: slug, p_chave: chave, p_conta: id, p_forma: fechar.forma || null, p_cobrar_taxa: !!fechar.taxa });
        toast((pend ? 'Conta da ' : '') + nomeM + (pend ? ' fechada.' : ' liberada.'));
        fecharModal();
      } catch (ex) { toast(ex.message, true); b.disabled = false; }
      await buscar();
    }
  });

  // relógio e tempos andando sem esperar a busca
  function relogio() { $('aRelogio').textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); }
  relogio(); setInterval(relogio, 15000);
  buscar().then(() => setTimeout(ciclo, espera()));
})();
