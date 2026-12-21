// Pedido Fácil — portal do lojista. Login, licença e todos os cadastros no banco (Supabase); ver dados.js
(function () {
  // ---------- utilidades ----------
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (p) => (typeof p === 'number' ? p : parseFloat(String(p).replace(/\./g, '').replace(',', '.')) || 0);
  const money = (v) => 'R$ ' + v.toFixed(2).replace('.', ',');
  const pad = (n) => String(n).padStart(2, '0');
  const fmtCode = (n) => String(n).padStart(4, '0');
  const upper = (s) => String(s).toLocaleUpperCase('pt-BR');
  // na visão do cliente: só a primeira letra maiúscula (X-SALADA → X-salada)
  const forClient = (s) => { const t = String(s).toLocaleLowerCase('pt-BR'); return t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1); };
  const digits = (v) => String(v).replace(/\D/g, '');
  const burgerSvg = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11a8 6 0 0 1 16 0z"/><path d="M3 14h18"/><path d="M5 17h14v1a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z"/></svg>`;
  const xSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  // preço inteligente: digita só números e os centavos se montam (3290 → 32,90)
  function maskPrice(v) {
    const d = digits(v).replace(/^0+/, '').slice(0, 9);
    if (!d) return '';
    return (parseInt(d, 10) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  const priceField = (v) => (v ? maskPrice(num(v).toFixed(2)) : '');
  function maskPhone(v) {
    const d = digits(v).slice(0, 11);
    if (d.length <= 2) return d.length ? '(' + d : '';
    if (d.length <= 6) return '(' + d.slice(0, 2) + ') ' + d.slice(2);
    if (d.length <= 10) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 6) + '-' + d.slice(6);
    return '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7);
  }
  function maskCnpj(v) {
    const d = digits(v).slice(0, 14);
    return d.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2');
  }
  function cnpjValido(v) {
    const d = digits(v);
    if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
    const calc = (len) => {
      const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
      const s = w.reduce((a, x, i) => a + x * +d[i], 0) % 11;
      return s < 2 ? 0 : 11 - s;
    };
    return calc(12) === +d[12] && calc(13) === +d[13];
  }
  // reduz a imagem para caber no armazenamento do navegador
  function shrinkImage(file, max, done, transparente) {
    const img = new Image();
    const reader = new FileReader();
    reader.onload = () => { img.src = reader.result; };
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      const ctx = c.getContext('2d');
      // o logo mantém o fundo transparente (ícone da aba); fotos ganham fundo branco
      if (!transparente) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
      ctx.drawImage(img, 0, 0, c.width, c.height);
      // WebP é bem menor que JPEG na mesma qualidade; navegador que não gera WebP devolve PNG, aí usa JPEG (ou PNG, se transparente)
      const w = c.toDataURL('image/webp', 0.8);
      done(w.startsWith('data:image/webp') ? w : transparente ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.82));
    };
    reader.readAsDataURL(file);
  }
  const upperInput = (id) => $(id).addEventListener('input', (e) => {
    const s = e.target.selectionStart, en = e.target.selectionEnd;
    e.target.value = upper(e.target.value);
    e.target.setSelectionRange(s, en);
  });
  const onMask = (id, fn) => $(id).addEventListener('input', (e) => { e.target.value = fn(e.target.value); });

  let toastTimer = null;
  function toast(msg, warn) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.toggle('warn', !!warn);
    t.hidden = false;
    clearTimeout(toastTimer);
    // erro fica mais tempo na tela (e some ao tocar)
    toastTimer = setTimeout(() => { t.hidden = true; }, warn ? 9000 : 3500);
  }

  // ---------- dados (banco) ----------
  // cópia na memória do que está no banco; persist() manda as alterações (dados.js)
  let db = { orderNo: 1, groups: [], categories: [], products: [], suggestions: [], tables: [], customers: [], stores: [], formas: [], activeTable: null };
  let conta = null;   // { id, nome, papel }
  function aviso(st, e) {
    const el = $('saveState');
    el.classList.toggle('erro', st === 'erro');
    el.textContent = st === 'salvando' ? 'Salvando…' : st === 'salvo' ? 'Tudo salvo' : 'Não salvou';
    if (st === 'erro') {
      toast((e && e.message ? e.message : 'Não foi possível salvar.') + ' A tela foi recarregada com o que está no banco.', true);
      recarregar();
    }
  }
  function persist() {
    if (!conta) return false;
    PFD.salvar(db, conta.id, aviso).catch(() => {});
    return true;
  }
  // próximo código livre (0001, 0002…)
  function nextCodigo() {
    const max = db.products.reduce((m, p) => (/^\d+$/.test(p.code) ? Math.max(m, +p.code) : m), 0);
    return fmtCode(max + 1);
  }

  const groupOf = (catId) => { const c = db.categories.find((x) => x.id === catId); return c ? db.groups.find((g) => g.id === c.group) : null; };
  // motivo de o produto não aparecer no cardápio (vazio = aparece)
  // canal: 'loja' ou 'delivery' (sem canal = vale para os dois, como na lista do portal)
  const sellsIn = (p, canal) => (canal === 'loja' ? p.sellLoja !== false : canal === 'delivery' ? p.sellDelivery !== false : true);
  // opt.table: tabela de preço usada; opt.ignorePrice: não exige preço (itens de sugestão têm preço próprio)
  function hiddenReason(p, canal, opt = {}) {
    const table = opt.table || db.activeTable;
    if (!p.active) return 'Inativo';
    if (canal && !sellsIn(p, canal)) return 'Não vende ' + (canal === 'loja' ? 'na loja' : 'no delivery');
    if (p.type === 'combo') {
      // o combo só some se alguma etapa obrigatória ficar sem opções disponíveis suficientes
      const empty = p.steps.find((s) => s.options.filter((o) => optAvailable(o, canal, table)).length < Math.max(1, s.min ?? 1) && (s.min ?? 1) > 0);
      return empty ? 'Oculto: etapa "' + empty.title + '" sem opções ativas suficientes' : '';
    }
    const c = db.categories.find((x) => x.id === p.cat);
    if (c && !c.active) return 'Oculto: categoria inativa';
    const g = groupOf(p.cat);
    if (g && !g.active) return 'Oculto: grupo inativo';
    if (p.solo === false) return '';   // só acompanhamento: pode ser R$ 0,00 e não aparece sozinho
    // sem preço na tabela não aparece para o cliente (delivery em branco usa o preço da loja)
    if (!opt.ignorePrice && !priceIn(table, p.code, canal || 'loja')) return 'Oculto: sem preço' + (canal === 'delivery' ? ' no delivery' : canal === 'loja' ? ' na loja' : '') + ' na tabela';
    return '';
  }
  // opção de combo disponível: produto visível (sem exigir preço da tabela) e com preço, da tabela ou promocional
  function optAvailable(o, canal, table) {
    const op = productBy(o.code);
    return !!op && !hiddenReason(op, canal, { table, ignorePrice: true }) && optPrice(o, table, canal || 'loja') > 0;
  }
  const switchBtn = (attrs, on, label) => `<button type="button" class="switch" role="switch" aria-checked="${on}" ${attrs} aria-label="${on ? 'Desativar' : 'Ativar'} ${esc(label)}"><span class="knob"></span><span class="sw-text">${on ? 'Ativo' : 'Inativo'}</span></button>`;
  // sugestões ativas que o produto oferece
  const sugHidden = (s, canal) => !s.active || (s.items || []).some((code) => { const x = productBy(code); return !x || hiddenReason(x, canal, { ignorePrice: true }); });
  const sugsOf = (p) => (p.sugs || []).map((id) => db.suggestions.find((s) => s.id === id)).filter((s) => s && !sugHidden(s, sim.canal));
  // selo de canal na lista: só aparece quando o produto não vende nos dois
  const channelBadge = (p) => (p.sellLoja === false && p.sellDelivery === false ? ' <span class="badge off">Não vende em nenhum canal</span>' : p.sellLoja === false ? ' <span class="badge ch">Só delivery</span>' : p.sellDelivery === false ? ' <span class="badge ch">Só loja</span>' : '');
  const sugItemsText = (s) => (s.items || []).map((code) => (productBy(code) || {}).name).filter(Boolean);
  function renderSugPicks() {
    $('fSugs').innerHTML = db.suggestions.length
      ? db.suggestions.map((s) => `<label class="sug-pick${s.active ? '' : ' off'}"><input type="checkbox" value="${s.id}" ${(form.sugs || []).includes(s.id) ? 'checked' : ''}><span>${esc(s.name)}<small class="sub">${esc(sugItemsText(s).join(' + '))}</small></span><b>+ ${money(s.price)}</b>${sugHidden(s) ? '<small>' + (s.active ? 'item indisponível' : 'inativa') + '</small>' : ''}</label>`).join('')
      : '<p class="muted">Nenhuma sugestão cadastrada. Cadastre em Sugestões, no menu.</p>';
  }
  const catName = (id) => (id === 'combo' ? 'Combos' : (db.categories.find((c) => c.id === id) || {}).name || 'Sem categoria');
  const tableById = (id) => db.tables.find((t) => t.id === id) || db.tables[0];
  // preço loja ou delivery; delivery em branco usa o preço da loja
  const CANAL = { loja: 'Loja', delivery: 'Delivery' };
  const priceIn = (tableId, code, canal) => {
    const t = tableById(tableId);
    if (canal === 'delivery' && t.delivery[code]) return t.delivery[code];
    return t.prices[code] || 0;
  };
  const productBy = (code) => db.products.find((p) => p.code === code);
  const commons = () => db.products.filter((p) => p.type === 'comum');
  // preço do item do combo: o definido nesta tabela (Tabelas de preço) > promocional do combo > preço do produto
  const optBase = (o, tableId, canal) => (o.promo ? num(o.price) : priceIn(tableId, o.code, canal));
  const optPrice = (o, tableId, canal) => {
    const c = (tableById(tableId).combo || {})[o.id];
    if (c && canal === 'delivery' && c.delivery) return c.delivery;
    if (c && c.loja) return c.loja;
    return optBase(o, tableId, canal);
  };
  // faixa de preço do combo: em cada etapa, as opções mais baratas no mínimo de escolhas e as mais caras no máximo
  function comboRange(p, tableId, canal) {
    let min = 0, max = 0;
    p.steps.forEach((s) => {
      const v = s.options.map((o) => optPrice(o, tableId, canal)).sort((a, b) => a - b);
      if (!v.length) return;
      const lo = Math.min(s.min ?? 1, v.length), hi = Math.min(s.max ?? 1, v.length);
      min += v.slice(0, lo).reduce((a, x) => a + x, 0);
      max += v.slice(v.length - hi).reduce((a, x) => a + x, 0);
    });
    return { min, max };
  }
  // texto da regra de escolha da etapa
  function stepRule(s) {
    const mn = s.min ?? 1, mx = s.max ?? 1;
    if (mn === 0) return mx === 1 ? 'Opcional, escolha até 1' : 'Opcional, escolha até ' + mx;
    if (mn === mx) return 'Escolha ' + mn;
    return 'Escolha de ' + mn + ' a ' + mx;
  }
  const rangeText = (r) => (r.min === r.max ? money(r.min) : money(r.min) + ' a ' + money(r.max));

  // ---------- navegação ----------
  const VIEWS = ['pedidos', 'lojas', 'formas', 'clientes', 'grupos', 'categorias', 'produtos', 'sugestoes', 'acomps', 'precos', 'planilha'];
  function show(view) {
    VIEWS.forEach((v) => { $('view-' + v).hidden = v !== view; });
    document.querySelectorAll('.sidenav [data-view]').forEach((b) => {
      const on = b.dataset.view === view;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    ['produtos', 'clientes', 'lojas', 'grupos', 'categorias', 'sugestoes', 'acomps'].forEach((v) => { $('view-' + v).dataset.mode = 'list'; });
    if (view === 'acomps') { acEditing = null; renderAcomps(); }
    if (view === 'produtos') { editing = null; form = blank(); fillForm(); renderList(); }
    if (view === 'precos') renderPrices();
    if (view === 'categorias') { tEditing = null; renderCats(); }
    if (view === 'grupos') { gEditing = null; renderGroups(); }
    if (view === 'sugestoes') { sEditing = null; renderSugs(); }
    if (view === 'clientes') { kEditing = null; cliStats = null; renderClientes(); fillCliente(null); }
    if (view === 'lojas') { lEditing = null; renderLojas(); }
    if (view === 'formas') renderFormas();
    if (view === 'pedidos') { pedFiltros(); carregarPedidos(); }
    vigiarPedidos(view === 'pedidos');
    window.scrollTo(0, 0);
  }
  document.querySelectorAll('.sidenav [data-view]').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
  function mode(view, m) { $('view-' + view).dataset.mode = m; window.scrollTo(0, 0); }
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => {
    const main = b.closest('main');
    main.dataset.mode = 'list';
    if (main.id === 'view-produtos') { editing = null; form = blank(); fillForm(); renderList(); }
    if (main.id === 'view-clientes') { kEditing = null; renderClientes(); }
    if (main.id === 'view-lojas') { lEditing = null; renderLojas(); }
    if (main.id === 'view-acomps') { acEditing = null; renderAcomps(); }
    marca(main.id.replace('view-', ''));
    if (main.id === 'view-pedidos') { pedAberto = null; carregarPedidos(true); }
    if (main.id === 'view-grupos') { gEditing = null; renderGroups(); }
    if (main.id === 'view-sugestoes') { sEditing = null; renderSugs(); }
    if (main.id === 'view-categorias') { tEditing = null; renderCats(); }
    window.scrollTo(0, 0);
  }));

  // ================= PRODUTOS =================
  let editing = null;
  let form = blank();
  let listFilter = 'todos';
  function blank() {
    return { active: true, sellLoja: true, sellDelivery: true, type: 'comum', code: '', name: '', desc: '', cat: db.categories[0] ? db.categories[0].id : null, feat: false, sugs: [], photo: '', ings: [], steps: [], solo: true, acomps: [] };
  }

  function priceSummary(p) {
    const t = db.activeTable;
    if (p.type === 'combo') {
      if (!p.steps.length) return '<b class="price-missing">sem etapas</b>';
      const missing = p.steps.some((s) => !s.options.length || s.options.some((o) => !optPrice(o, t)));
      const rl = comboRange(p, t, 'loja'), rd = comboRange(p, t, 'delivery');
      return 'Loja ' + rangeText(rl) + ' · Delivery ' + rangeText(rd) + (missing ? ' · <b class="price-missing">opção sem preço</b>' : '');
    }
    if (!priceIn(t, p.code)) return '<b class="price-missing">sem preço na tabela</b>';
    return 'Loja ' + money(priceIn(t, p.code, 'loja')) + ' · Delivery ' + money(priceIn(t, p.code, 'delivery'));
  }

  // filtro por grupo e busca por código, nome ou descrição
  const tiraAcento = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const grupoDe = (p) => (p.cat && p.cat !== 'combo' ? (groupOf(p.cat) || {}).id || '' : (p.type === 'combo' ? 'combo' : ''));
  function renderGroupFilter() {
    const atual = $('pGroup').value;
    const semCat = db.products.some((p) => p.type === 'combo' && (!p.cat || p.cat === 'combo'));
    $('pGroup').innerHTML = '<option value="">Todos os grupos</option>' + db.groups.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('') + (semCat ? '<option value="combo">Combos sem categoria</option>' : '');
    $('pGroup').value = [...$('pGroup').options].some((o) => o.value === atual) ? atual : '';
  }
  function renderList() {
    const ul = $('plist');
    renderGroupFilter();
    const g = $('pGroup').value, q = tiraAcento($('pSearch').value.trim());
    const items = db.products.map((p, i) => ({ p, i })).filter(({ p }) => (listFilter === 'todos' || p.type === listFilter)
      && (!g || grupoDe(p) === g)
      && (!q || tiraAcento(p.code + ' ' + p.name + ' ' + (p.desc || '')).includes(q)));
    const filtrando = listFilter !== 'todos' || g || q;
    $('pCount').textContent = filtrando && db.products.length ? items.length + (items.length === 1 ? ' produto encontrado' : ' produtos encontrados') + ' de ' + db.products.length : '';
    if (!items.length) {
      ul.innerHTML = `<li class="empty">${db.products.length ? 'Nenhum produto com esse filtro ou busca.' : 'Nenhum produto ainda. Clique em "+ Novo produto".'}</li>`;
      return;
    }
    const last = db.products.length - 1;
    ul.innerHTML = items.map(({ p, i }) => `
      <li class="pitem">
        <div class="arrows">
          <button type="button" data-act="up" data-i="${i}" aria-label="Subir ${esc(p.name)}" ${i === 0 ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg></button>
          <button type="button" data-act="down" data-i="${i}" aria-label="Descer ${esc(p.name)}" ${i === last ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
        </div>
        <span class="pos">${i + 1}</span>
        ${p.photo ? `<img class="thumb" src="${p.photo}" alt="">` : '<span class="thumb" aria-hidden="true"></span>'}
        <button type="button" class="pinfo" data-act="edit" data-i="${i}">
          <strong>${esc(p.name)}${p.type === 'combo' ? ' <span class="badge">Combo</span>' : ''}${hiddenReason(p) ? ` <span class="badge off">${hiddenReason(p)}</span>` : ''}${channelBadge(p)}${p.solo === false ? ' <span class="badge ch">Só acompanhamento</span>' : ''}</strong>
          <span>Cód. ${p.code} · ${p.type === 'combo' ? p.steps.length + ' etapas' + (p.cat && p.cat !== 'combo' ? ' · ' + esc(catName(p.cat)) : '') : esc(catName(p.cat)) + ' · ' + p.ings.length + ' itens na ficha'}<br>${esc(tableById(db.activeTable).name)}: ${priceSummary(p)}</span>
        </button>
        ${switchBtn(`data-act="active" data-i="${i}"`, p.active, p.name)}
        <button type="button" class="star" data-act="star" data-i="${i}" aria-pressed="${p.feat}" aria-label="Destaque ${esc(p.name)}"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg></button>
      </li>`).join('');
  }

  document.querySelector('.filter').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-filter]');
    if (!b) return;
    listFilter = b.dataset.filter;
    document.querySelectorAll('.filter button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    renderList();
  });

  $('plist').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const i = +b.dataset.i;
    const arr = db.products;
    if (b.dataset.act === 'up' && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
    if (b.dataset.act === 'down' && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
    if (b.dataset.act === 'star') arr[i].feat = !arr[i].feat;
    if (b.dataset.act === 'active') { arr[i].active = !arr[i].active; toast(arr[i].name + (arr[i].active ? ' ativado: aparece no cardápio' : ' desativado: some do cardápio'), !arr[i].active); }
    if (b.dataset.act === 'edit') { editing = arr[i].id; form = JSON.parse(JSON.stringify(arr[i])); fillForm(); mode('produtos', 'form'); }
    persist();
    renderList();
  });

  $('pGroup').addEventListener('change', renderList);
  $('pSearch').addEventListener('input', renderList);
  function setType(t) {
    form.type = t;
    document.querySelectorAll('.type-seg button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.type === t));
    $('pform').dataset.type = t;
    $('nameLabel').textContent = t === 'combo' ? 'Nome do combo' : 'Nome do produto';
    renderCatSelect();
    $('fName').placeholder = t === 'combo' ? 'Ex.: COMBO X-SALADA' : 'Ex.: X-BACON';
  }
  document.querySelector('.type-seg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-type]');
    if (!b || form.type === b.dataset.type) return;
    if (editing) { toast('Não dá para mudar o tipo de um produto já salvo. Cadastre um novo.', true); return; }
    // combo novo começa sem categoria (aparece em "Combos"); produto comum volta para a primeira categoria
    form.cat = b.dataset.type === 'combo' ? 'combo' : (db.categories[0] ? db.categories[0].id : null);
    setType(b.dataset.type);
    if (form.type === 'combo' && !form.steps.length) { form.steps.push({ title: '', min: 1, max: 1, options: [] }); renderSteps(); }
  });

  // combo pode ter categoria (aparece no grupo dela, com a foto do grupo) ou ficar sem (aparece no botão "Combos")
  function renderCatSelect() {
    const combo = form.type === 'combo';
    const opts = db.categories.map((c) => `<option value="${c.id}" ${c.id === form.cat ? 'selected' : ''}>${esc((groupOf(c.id) || {}).name ? groupOf(c.id).name + ' › ' : '')}${esc(c.name)}${c.active ? '' : ' (inativa)'}</option>`).join('');
    $('fCat').innerHTML = combo
      ? `<option value="" ${!form.cat || form.cat === 'combo' ? 'selected' : ''}>Sem categoria (aparece no botão "Combos")</option>` + opts
      : (db.categories.length ? opts : '<option value="">Cadastre uma categoria primeiro</option>');
  }
  function fillForm() {
    $('formTitle').textContent = editing ? (form.type === 'combo' ? 'Editar combo' : 'Editar produto') : 'Cadastrar produto';
    setType(form.type);
    document.querySelector('.type-seg').classList.toggle('locked', !!editing);
    $('fName').value = form.name;
    $('fDesc').value = form.desc;
    $('fCode').value = form.code;
    $('genCode').disabled = !!form.code;
    renderCatSelect();
    renderSugPicks();
    $('fFeat').checked = form.feat;
    $('fActive').checked = form.active !== false;
    $('fLoja').checked = form.sellLoja !== false;
    $('fDelivery').checked = form.sellDelivery !== false;
    $('delBtn').hidden = !editing;
    $('err').textContent = '';
    $('newIng').value = '';
    setPhoto(form.photo);
    renderIngs();
    renderSteps();
    $('fSoloBox').hidden = !db.acompOk || form.type === 'combo';
    $('fSolo').checked = form.solo !== false;
    form.acomps = (form.acomps || []).map((a) => ({ ...a }));
    renderFAcomps();
  }
  // ---------- acompanhamentos ligados ao produto (019) ----------
  function renderFAcomps() {
    $('fAcompsBox').hidden = !db.acompOk;
    if (!db.acompOk) return;
    const gs = db.acomps || [];
    if (!gs.length) { $('fAcomps').innerHTML = '<p class="muted">Nenhum grupo cadastrado. Cadastre em Acompanhamentos, no menu.</p>'; $('fAcAdd').hidden = true; return; }
    $('fAcAdd').hidden = false;
    $('fAcomps').innerHTML = (form.acomps || []).map((a, i) => `<div class="f-ac">
        <label>Grupo<select data-fac="grupo" data-i="${i}">${gs.map((g) => `<option value="${g.id}" ${g.id === a.grupo ? 'selected' : ''}>${esc(g.name)}${g.active ? '' : ' (inativo)'}</option>`).join('')}</select></label>
        <label>Como entra<select data-fac="tipo" data-i="${i}"><option value="gratis" ${a.tipo !== 'pago' ? 'selected' : ''}>Grátis</option><option value="pago" ${a.tipo === 'pago' ? 'selected' : ''}>Pago ("Deixe mais saboroso")</option></select></label>
        ${a.tipo === 'pago'
          ? `<label>No máximo<input data-fac="max" data-i="${i}" inputmode="numeric" placeholder="sem limite" value="${esc(a.max || '')}"></label>`
          : `<label>Quantos grátis<input data-fac="qtd" data-i="${i}" inputmode="numeric" placeholder="sem limite" value="${esc(a.qtd || '')}"></label>`}
        <button type="button" class="x" data-fac-del="${i}" aria-label="Tirar este grupo">${xSvg}</button>
      </div>`).join('') || '<p class="muted">Nenhum grupo ligado a este produto.</p>';
  }
  $('fAcAdd').addEventListener('click', () => {
    const gs = db.acomps || []; if (!gs.length) return;
    const usado = new Set((form.acomps || []).map((a) => a.grupo + '|' + a.tipo));
    const g = gs.find((x) => !usado.has(x.id + '|gratis')) || gs[0];
    form.acomps = (form.acomps || []).concat([{ grupo: g.id, tipo: usado.has(g.id + '|gratis') ? 'pago' : 'gratis', qtd: '', max: '' }]);
    renderFAcomps();
  });
  $('fAcomps').addEventListener('change', (e) => {
    const el = e.target.closest('[data-fac]'); if (!el) return;
    const a = form.acomps[+el.dataset.i]; a[el.dataset.fac] = el.value;
    if (el.dataset.fac === 'qtd' || el.dataset.fac === 'max') { const n = parseInt(el.value, 10); a[el.dataset.fac] = n > 0 ? String(Math.min(99, n)) : ''; el.value = a[el.dataset.fac]; }
    if (el.dataset.fac === 'tipo') renderFAcomps();
  });
  $('fAcomps').addEventListener('click', (e) => { const b = e.target.closest('[data-fac-del]'); if (b) { form.acomps.splice(+b.dataset.facDel, 1); renderFAcomps(); } });

  function setPhoto(src) {
    $('photoImg').hidden = !src;
    if (src) $('photoImg').src = src; else $('photoImg').removeAttribute('src');
    $('photoHint').hidden = !!src;
  }
  $('photoInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    shrinkImage(file, 600, (url) => { form.photo = url; setPhoto(url); });
    e.target.value = '';
  });

  upperInput('fName');

  // código sequencial: o lojista não digita, só gera
  $('genCode').addEventListener('click', () => {
    if (form.code) return;
    form.code = nextCodigo();
    persist();
    $('fCode').value = form.code;
    $('genCode').disabled = true;
    toast('Código ' + form.code + ' gerado');
  });

  // ----- ficha técnica (produto comum) -----
  function renderIngs() {
    $('ings').innerHTML = form.ings.map((g, i) => `
      <li class="ing">
        <span>${esc(g.name)}</span>
        <div class="seg" role="group" aria-label="${esc(g.name)}">
          <button type="button" data-ing="set" data-v="1" data-i="${i}" aria-pressed="${g.removable}">Cliente pode tirar</button>
          <button type="button" data-ing="set" data-v="0" data-i="${i}" aria-pressed="${!g.removable}">Cliente não pode tirar</button>
        </div>
        <button type="button" class="x" data-ing="del" data-i="${i}" aria-label="Excluir ${esc(g.name)}">${xSvg}</button>
      </li>`).join('');
  }
  $('ings').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ing]');
    if (!b) return;
    const i = +b.dataset.i;
    if (b.dataset.ing === 'set') form.ings[i].removable = b.dataset.v === '1';
    if (b.dataset.ing === 'del') form.ings.splice(i, 1);
    renderIngs();
  });
  // aceita um ingrediente ou uma lista (separada por vírgula, ponto e vírgula ou uma por linha)
  function addIngs(text, quiet) {
    const have = form.ings.map((g) => g.name.toLowerCase());
    let added = 0, dup = 0;
    String(text).split(/[\n\r,;]+/).map((s) => s.trim()).filter(Boolean).forEach((n) => {
      if (have.includes(n.toLowerCase())) { dup++; return; }
      have.push(n.toLowerCase());
      form.ings.push({ name: n, removable: true });
      added++;
    });
    renderIngs();
    if (quiet) return;
    if (added) toast(added === 1 ? 'Item adicionado à ficha técnica' : added + ' itens adicionados à ficha técnica');
    else if (dup) toast('Esse item já está na ficha técnica', true);
  }
  function addIng() {
    const n = $('newIng').value;
    if (!n.trim()) { toast('Digite um ingrediente para adicionar', true); $('newIng').focus(); return; }
    addIngs(n);
    $('newIng').value = '';
    $('newIng').focus();
  }
  $('addIng').addEventListener('click', addIng);
  $('newIng').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addIng(); } });
  $('newIng').addEventListener('paste', (e) => {
    const t = (e.clipboardData || window.clipboardData).getData('text');
    if (/[\n\r,;]/.test(t)) { e.preventDefault(); addIngs($('newIng').value + '\n' + t); $('newIng').value = ''; }
  });

  // ----- etapas do combo -----
  function productOptions() {
    const list = commons().slice().sort((a, b) => a.code.localeCompare(b.code));
    if (!list.length) return '<option value="">Cadastre produtos comuns primeiro</option>';
    return '<option value="">Escolha um produto…</option>' + list.map((p) => `<option value="${p.code}">${p.code} · ${esc(p.name)}</option>`).join('');
  }
  function renderSteps() {
    const t = db.activeTable;
    $('steps').innerHTML = form.steps.map((s, si) => `
      <div class="step">
        <div class="step-head">
          <span class="step-n">${si + 1}ª etapa</span>
          <label class="step-title"><span class="sr-only">Nome da ${si + 1}ª etapa</span>
            <input data-step-title="${si}" value="${esc(s.title)}" placeholder="Ex.: ${['Escolha o lanche', 'Escolha a batata', 'Escolha a bebida'][si] || 'Escolha'}" autocomplete="off">
          </label>
          <button type="button" class="x" data-step="del" data-si="${si}" aria-label="Excluir ${si + 1}ª etapa">${xSvg}</button>
        </div>
        <div class="step-rule">
          <label>Mínimo <input data-step-min="${si}" inputmode="numeric" maxlength="2" value="${s.min ?? 1}"></label>
          <label>Máximo <input data-step-max="${si}" inputmode="numeric" maxlength="2" value="${s.max ?? 1}"></label>
          <span class="rule-text" id="rule-${si}">${stepRule(s)}</span>
        </div>
        <ul class="ings">
          ${s.options.map((o, oi) => {
            const p = productBy(o.code);
            const tab = priceIn(t, o.code, 'loja');
            const hid = !p ? 'removido' : hiddenReason(p, undefined, { ignorePrice: true }) || (optPrice(o, t, 'loja') ? '' : 'Oculto: sem preço');
            return `<li class="citem">
              <span class="cname"><strong>${esc(p ? p.name : 'Produto removido')}${hid ? ` <span class="badge off">${hid === 'removido' ? 'Removido' : 'Não aparece: ' + hid.replace('Oculto: ', '').toLowerCase()}</span>` : ''}</strong>${tab ? `<small>Cód. ${o.code} · tabela: loja ${money(tab)} · delivery ${money(priceIn(t, o.code, 'delivery'))}</small>` : `<small class="bad">Cód. ${o.code} · sem preço na tabela</small>`}</span>
              <div class="seg price-seg" role="group" aria-label="Preço de ${esc(p ? p.name : '')}">
                <button type="button" data-opt="tab" data-pv="tab" data-si="${si}" data-oi="${oi}" aria-pressed="${!o.promo}">Preço da tabela</button>
                <button type="button" data-opt="promo" data-pv="promo" data-si="${si}" data-oi="${oi}" aria-pressed="${!!o.promo}">Preço promocional</button>
              </div>
              ${o.promo ? `<input class="promo" data-promo="${si}-${oi}" inputmode="numeric" placeholder="0,00" value="${priceField(o.price)}" aria-label="Preço promocional de ${esc(p ? p.name : '')}">` : ''}
              <button type="button" class="x" data-opt="del" data-si="${si}" data-oi="${oi}" aria-label="Tirar opção">${xSvg}</button>
            </li>`;
          }).join('')}
        </ul>
        <div class="add-ing">
          <label class="sr-only" for="pick-${si}">Opção para a ${si + 1}ª etapa</label>
          <select id="pick-${si}" data-pick="${si}">${productOptions()}</select>
          <button type="button" class="btn-dark" data-step="add" data-si="${si}">Adicionar opção</button>
        </div>
      </div>`).join('');
    renderComboTotal();
  }
  function renderComboTotal() {
    if (form.type !== 'combo') return;
    const filled = form.steps.filter((s) => s.options.length);
    if (!filled.length) { $('cTotal').innerHTML = '<span class="muted">Adicione as opções de cada etapa para ver o preço.</span>'; return; }
    const rl = comboRange(form, db.activeTable, 'loja'), rd = comboRange(form, db.activeTable, 'delivery');
    $('cTotal').innerHTML = `<span>Preço do combo (${esc(tableById(db.activeTable).name)})</span><strong>Loja ${rangeText(rl)}</strong><strong>Delivery ${rangeText(rd)}</strong><span class="muted">Depende das opções que o cliente escolher.</span>`;
  }
  $('addStep').addEventListener('click', () => {
    form.steps.push({ title: '', min: 1, max: 1, options: [] });
    renderSteps();
    const inp = document.querySelector(`[data-step-title="${form.steps.length - 1}"]`);
    if (inp) inp.focus();
  });
  $('steps').addEventListener('input', (e) => {
    const d = e.target.dataset;
    if (d.stepTitle !== undefined) form.steps[+d.stepTitle].title = e.target.value;
    if (d.stepMin !== undefined || d.stepMax !== undefined) {
      e.target.value = digits(e.target.value).slice(0, 2);
      const si = +(d.stepMin ?? d.stepMax), s = form.steps[si];
      if (e.target.value !== '') { if (d.stepMin !== undefined) s.min = +e.target.value; else s.max = +e.target.value; }
      $('rule-' + si).textContent = stepRule(s);
      renderComboTotal();
    }
    if (d.promo !== undefined) {
      const [si, oi] = d.promo.split('-').map(Number);
      e.target.value = maskPrice(e.target.value);
      form.steps[si].options[oi].price = e.target.value;
      renderComboTotal();
    }
  });
  $('steps').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-step], button[data-opt]');
    if (!b) return;
    const si = +b.dataset.si, oi = +b.dataset.oi;
    const s = form.steps[si];
    if (b.dataset.step === 'del') form.steps.splice(si, 1);
    if (b.dataset.step === 'add') {
      const code = document.querySelector(`[data-pick="${si}"]`).value;
      if (!code) { toast(commons().length ? 'Escolha um produto para adicionar' : 'Cadastre produtos comuns antes de montar o combo', true); return; }
      if (s.options.some((o) => o.code === code)) { toast('Esse produto já é opção nessa etapa', true); return; }
      s.options.push({ code, promo: false, price: '' });
      toast(productBy(code).name + ' adicionado à ' + (si + 1) + 'ª etapa');
    }
    if (b.dataset.opt === 'tab') s.options[oi].promo = false;
    if (b.dataset.opt === 'promo') {
      const o = s.options[oi];
      o.promo = true;
      if (!o.price && priceIn(db.activeTable, o.code)) o.price = priceField(priceIn(db.activeTable, o.code));
    }
    if (b.dataset.opt === 'del') s.options.splice(oi, 1);
    renderSteps();
    if (b.dataset.opt === 'promo') { const inp = document.querySelector(`[data-promo="${si}-${oi}"]`); if (inp) inp.focus(); }
  });

  // ----- salvar / excluir -----
  $('newBtn').addEventListener('click', () => { editing = null; form = blank(); fillForm(); mode('produtos', 'form'); $('genCode').focus(); });

  $('delBtn').addEventListener('click', () => {
    if (!editing) return;
    if (form.type === 'comum') {
      const used = db.products.find((p) => p.type === 'combo' && p.steps.some((s) => s.options.some((o) => o.code === form.code)));
      if (used) { toast('Esse produto é opção no combo ' + used.name + '. Tire ele do combo antes.', true); return; }
      const inSug = db.suggestions.find((s) => (s.items || []).includes(form.code));
      if (inSug) { toast('Esse produto está na sugestão ' + inSug.name + '. Tire ele da sugestão antes.', true); return; }
      db.tables.forEach((t) => { delete t.prices[form.code]; delete t.delivery[form.code]; });
    }
    db.products = db.products.filter((p) => p.id !== editing);
    editing = null; form = blank();
    persist(); fillForm(); renderList(); mode('produtos', 'list');
    toast('Excluído');
  });

  $('pform').addEventListener('submit', (e) => {
    e.preventDefault();
    if (form.type === 'comum' && $('newIng').value.trim()) { addIngs($('newIng').value, true); $('newIng').value = ''; }
    form.name = upper($('fName').value.trim());
    form.desc = $('fDesc').value.trim();
    form.feat = $('fFeat').checked;
    form.active = $('fActive').checked;
    form.sellLoja = $('fLoja').checked;
    form.sellDelivery = $('fDelivery').checked;
    form.solo = form.type === 'combo' || !db.acompOk ? true : $('fSolo').checked;
    const err = (m, el) => { $('err').textContent = m; if (el) el.focus(); };
    const dup = (form.acomps || []).map((a) => a.grupo + '|' + a.tipo).find((k, i, arr) => arr.indexOf(k) !== i);
    if (dup) return err('O mesmo grupo está ligado duas vezes do mesmo jeito (grátis ou pago). Tire um deles.', $('fAcomps'));
    if (!form.name) return err(form.type === 'combo' ? 'Dê um nome ao combo.' : 'Dê um nome ao produto.', $('fName'));
    if (!form.code) return err('Clique em "Gerar código".', $('genCode'));
    if (!form.sellLoja && !form.sellDelivery) return err('Marque onde o produto é vendido: loja, delivery ou os dois. Para tirar de tudo, desative o produto.', $('fLoja'));
    if (form.type === 'comum') {
      form.cat = $('fCat').value || null;
      if (!form.cat) return err('Escolha a categoria. Se não tiver nenhuma, cadastre em Categorias.', $('fCat'));
      form.sugs = [...document.querySelectorAll('#fSugs input:checked')].map((x) => x.value);
      form.steps = [];
    } else {
      form.cat = $('fCat').value || 'combo';
      form.sugs = [...document.querySelectorAll('#fSugs input:checked')].map((x) => x.value);
      form.ings = [];
      form.steps.forEach((s, i) => { s.title = s.title.trim() || ['Escolha o lanche', 'Escolha a batata', 'Escolha a bebida'][i] || 'Etapa ' + (i + 1); });
      if (!form.steps.length) return err('Adicione pelo menos uma etapa ao combo.', $('addStep'));
      const empty = form.steps.findIndex((s) => !s.options.length);
      if (empty >= 0) return err('A ' + (empty + 1) + 'ª etapa está sem opções.');
      for (let i = 0; i < form.steps.length; i++) {
        const s = form.steps[i], n = s.options.length;
        if (!(s.max >= 1)) return err('Na ' + (i + 1) + 'ª etapa, o máximo precisa ser pelo menos 1.', document.querySelector(`[data-step-max="${i}"]`));
        if (s.min > s.max) return err('Na ' + (i + 1) + 'ª etapa, o mínimo não pode ser maior que o máximo.', document.querySelector(`[data-step-min="${i}"]`));
        if (s.max > n) return err('Na ' + (i + 1) + 'ª etapa, o máximo (' + s.max + ') é maior que o número de opções (' + n + ').', document.querySelector(`[data-step-max="${i}"]`));
      }
      const promoZero = form.steps.some((s) => s.options.some((o) => o.promo && !num(o.price)));
      if (promoZero) return err('Tem preço promocional em branco. Preencha ou volte para o preço da tabela.');
    }
    if (editing) {
      db.products = db.products.map((p) => (p.id === editing ? { ...form, id: editing } : p));
    } else {
      editing = SB.uuid();
      db.products.push({ ...form, id: editing });
    }
    form.id = editing;
    const saved = persist();
    fillForm();
    $('err').textContent = saved ? '' : 'Não consegui salvar no navegador (foto grande demais?).';
    renderList();
    // item que só existe como acompanhamento não aparece sozinho: sem a prévia do cardápio
    if (form.solo === false) { toast(form.name + ' salvo (só como acompanhamento)'); return; }
    openModal();
    if (form.type === 'comum' && !priceIn(db.activeTable, form.code)) toast('Salvo. Falta o preço na tabela "' + tableById(db.activeTable).name + '".', true);
  });

  // ================= PRÉ-VISUALIZAÇÃO =================
  let sim = {};
  function current() { return db.products.find((p) => p.id === editing); }

  const sugsHtml = (p) => (sugsOf(p).length ? `
          <div class="ph-title">Que tal adicionar?</div>
          <div class="ph-ups">
            ${sugsOf(p).map((u) => `<label class="ph-up"><input type="checkbox" data-up="${u.id}" ${sim.ups.includes(u.id) ? 'checked' : ''}><span>${esc(u.name)}${sugItemsText(u).length ? `<small class="sub">${esc(sugItemsText(u).map(forClient).join(' + '))}</small>` : ''}</span><b>+ ${money(u.price)}</b></label>`).join('')}
          </div>` : '');

  function renderPhone() {
    const p = current();
    if (!p) return;
    const t = sim.table;
    let body = '', total = 0, priceLine = '';
    if (p.type === 'combo') {
      priceLine = `<div class="ph-price">${rangeText(comboRange(p, t, sim.canal))}</div>`;
      body = p.steps.map((s, si) => `
        <fieldset class="ph-step">
          <legend>${si + 1}. ${esc(s.title)} <small class="ph-rule">${stepRule(s)}${(sim.choice[si] || []).length ? ' · ' + (sim.choice[si] || []).length + ' escolhido' + ((sim.choice[si] || []).length > 1 ? 's' : '') : ''}</small></legend>
          ${s.options.map((o, oi) => {
            const op = productBy(o.code);
            if (!optAvailable(o, sim.canal, t)) return '';
            const v = optPrice(o, t, sim.canal);
            const picked = (sim.choice[si] || []).includes(oi);
            const full = !picked && (sim.choice[si] || []).length >= (s.max ?? 1) && (s.max ?? 1) > 1;
            // etapa obrigatória de 1 escolha usa botão de rádio; opcional usa caixinha para o cliente poder desmarcar
            const single = (s.max ?? 1) === 1 && (s.min ?? 1) >= 1;
            return `<label class="ph-up${full ? ' full' : ''}"><input type="${single ? 'radio' : 'checkbox'}" name="st${si}" data-choice="${si}" value="${oi}" ${picked ? 'checked' : ''} ${full ? 'disabled' : ''}><span>${esc(forClient(op ? op.name : '?'))}</span><b>${v ? money(v) : 'sem preço'}</b></label>`;
          }).join('')}
        </fieldset>`).join('') + sugsHtml(p);
      total = p.steps.reduce((a, s, si) => a + (sim.choice[si] || []).reduce((b, oi) => b + optPrice(s.options[oi], t, sim.canal), 0), 0)
        + sugsOf(p).filter((u) => sim.ups.includes(u.id)).reduce((a, u) => a + u.price, 0);
    } else {
      const base = priceIn(t, p.code, sim.canal);
      priceLine = base ? `<div class="ph-price">${money(base)}</div>` : '<div class="price-missing">Preço não definido nessa tabela</div>';
      const isLanche = true;
      const rem = p.ings.filter((g) => g.removable);
      body = (rem.length ? `
          <div class="ph-edit">
            <button type="button" class="ph-toggle" id="phToggle" aria-expanded="${sim.open}" aria-controls="phIngs">
              <span>Alterar itens do lanche${sim.removed.length ? `<small>${sim.removed.length === 1 ? '1 item retirado' : sim.removed.length + ' itens retirados'}</small>` : ''}</span>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            <ul class="ph-ings" id="phIngs" ${sim.open ? '' : 'hidden'}>
              ${rem.map((g) => {
                const off = sim.removed.includes(g.name);
                return `<li class="ph-ing${off ? ' off' : ''}"><span>${esc(g.name)}</span><button type="button" data-sim="${esc(g.name)}" aria-label="${off ? 'Voltar' : 'Tirar'} ${esc(g.name)}">${off ? '+' : '−'}</button></li>`;
              }).join('')}
            </ul>
          </div>` : '') + sugsHtml(p);
      total = base + sugsOf(p).filter((u) => sim.ups.includes(u.id)).reduce((a, u) => a + u.price, 0);
    }
    $('phone').innerHTML = `
      ${hiddenReason(p, sim.canal, { table: sim.table }) ? `<div class="ph-hidden">${hiddenReason(p, sim.canal, { table: sim.table })} — o cliente não vê este produto ${sim.canal === 'loja' ? 'na loja' : 'no delivery'}</div>` : ''}
      <div class="ph-img">
        ${p.feat ? '<span class="tag">Destaque</span>' : ''}
        ${p.photo ? `<img src="${p.photo}" alt="">` : burgerSvg(64)}
      </div>
      <div class="ph-body">
        <div class="seg ph-tab" role="group" aria-label="Tipo do pedido">
          ${Object.keys(CANAL).map((c) => `<button type="button" data-canal="${c}" aria-pressed="${sim.canal === c}">${CANAL[c]}</button>`).join('')}
        </div>
        <div>
          <div class="ph-name">${esc(forClient(p.name))}</div>
          ${p.desc ? `<div class="ph-desc">${esc(p.desc)}</div>` : ''}
          ${priceLine}
        </div>
        ${body}
        <button type="button" class="btn-primary" id="simBtn">Simular pedido · ${money(total)}</button>
      </div>`;
  }

  $('phone').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-sim]');
    if (b) {
      const n = b.dataset.sim;
      sim.removed = sim.removed.includes(n) ? sim.removed.filter((x) => x !== n) : sim.removed.concat([n]);
      clearCupom(); renderPhone();
      return;
    }
    const cb = e.target.closest('button[data-canal]');
    if (cb) { sim.canal = cb.dataset.canal; sim.choice = {}; clearCupom(); renderPhone(); return; }
    if (e.target.closest('#phToggle')) { sim.open = !sim.open; renderPhone(); $('phToggle').focus(); return; }
    if (e.target.closest('#simBtn')) makeCupom();
  });
  $('phone').addEventListener('change', (e) => {
    const d = e.target.dataset || {};
    if (d.up) sim.ups = e.target.checked ? sim.ups.concat([d.up]) : sim.ups.filter((x) => x !== d.up);
    if (d.choice !== undefined) {
      const si = +d.choice, oi = +e.target.value;
      if (e.target.type === 'radio') sim.choice[si] = [oi];
      else if (current().steps[si].max === 1) sim.choice[si] = e.target.checked ? [oi] : [];
      else sim.choice[si] = e.target.checked ? (sim.choice[si] || []).concat([oi]) : (sim.choice[si] || []).filter((x) => x !== oi);
    }
    clearCupom(); renderPhone();
  });
  $('simTable').addEventListener('change', (e) => {
    const v = e.target.value, id = v.slice(1);
    if (v[0] === 's') { sim.store = db.stores.find((s) => s.id === id); sim.table = tableById(sim.store.table).id; } else sim.table = id;
    sim.choice = {};
    clearCupom(); renderPhone();
  });

  function clearCupom() { $('cupom').hidden = true; $('cupomEmpty').hidden = false; }

  function makeCupom() {
    const p = current();
    if (!p) return;
    const t = sim.table;
    const W = 32;
    const center = (s) => ' '.repeat(Math.max(0, Math.floor((W - s.length) / 2))) + s;
    const right = (l, r) => l + ' '.repeat(Math.max(1, W - l.length - r.length)) + r;
    const d = new Date();
    const L = [
      center(upper(sim.store ? sim.store.fantasy : 'MINHA LOJA')),
      ...(sim.store && sim.store.code ? [center('LOJA ' + upper(sim.store.code))] : []),
      center('PEDIDO #' + String(db.orderNo).padStart(4, '0') + ' · SIMULAÇÃO'),
      center(pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())),
      center(upper(tableById(t).name) + ' · ' + upper(CANAL[sim.canal])),
      '-'.repeat(W)
    ];
    let total = 0;
    if (p.type === 'combo') {
      const miss = p.steps.findIndex((s, si) => (sim.choice[si] || []).length < (s.min ?? 1));
      if (miss >= 0) { const s = p.steps[miss]; toast('Etapa ' + (miss + 1) + ' (' + s.title + '): ' + stepRule(s).toLowerCase(), true); return; }
      const base = p.steps.reduce((a, s, si) => a + (sim.choice[si] || []).reduce((b, oi) => b + optPrice(s.options[oi], t, sim.canal), 0), 0);
      const ups = sugsOf(p).filter((u) => sim.ups.includes(u.id));
      total = base + ups.reduce((a, u) => a + u.price, 0);
      L.push(right('1x ' + p.name, money(base)));
      p.steps.forEach((s, si) => (sim.choice[si] || []).forEach((oi) => { const op = productBy(s.options[oi].code); L.push('   > ' + (op ? op.name : '?')); }));
      ups.forEach((u) => { L.push(right('   + ' + upper(u.name).slice(0, 20), money(u.price))); sugItemsText(u).forEach((n) => L.push('     > ' + n)); });
    } else {
      const base = priceIn(t, p.code, sim.canal);
      const ups = sugsOf(p).filter((u) => sim.ups.includes(u.id));
      total = base + ups.reduce((a, u) => a + u.price, 0);
      L.push(right('1x ' + p.name, money(base)));
      ups.forEach((u) => { L.push(right('   + ' + upper(u.name).slice(0, 20), money(u.price))); sugItemsText(u).forEach((n) => L.push('     > ' + n)); });
      if (sim.removed.length) {
        L.push('   OBS:');
        sim.removed.forEach((n) => L.push('   >> SEM ' + upper(n)));
      }
    }
    L.push('-'.repeat(W), right('TOTAL', money(total)), '', 'Pagamento: combinar no WhatsApp', 'Origem: cardápio digital');
    // itens retirados em negrito no cupom
    $('cupom').innerHTML = L.map((l) => (l.startsWith('   >> SEM ') ? '<b>' + esc(l) + '</b>' : esc(l))).join('\n');
    $('cupom').hidden = false;
    $('cupomEmpty').hidden = true;
  }

  let lastFocus = null;
  function openModal() {
    sim = { removed: [], ups: [], open: false, choice: {}, table: db.activeTable, store: null, canal: 'delivery' };
    // com lojas cadastradas, simula por loja (cada uma usa a sua tabela); sem lojas, por tabela
    if (db.stores.length) {
      sim.store = db.stores.find((s) => s.table === db.activeTable) || db.stores[0];
      sim.table = tableById(sim.store.table).id;
      $('simTableLabel').textContent = 'Simular na loja';
      $('simTable').innerHTML = db.stores.map((s) => `<option value="s${s.id}" ${s === sim.store ? 'selected' : ''}>${esc((s.code ? s.code + ' · ' : '') + s.fantasy)} (tabela ${esc(tableById(s.table).name)})</option>`).join('');
      $('simTableBox').hidden = db.stores.length < 2;
    } else {
      $('simTableLabel').textContent = 'Simular com a tabela';
      $('simTable').innerHTML = db.tables.map((t) => `<option value="t${t.id}" ${t.id === sim.table ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
      $('simTableBox').hidden = db.tables.length < 2;
    }
    clearCupom();
    renderPhone();
    lastFocus = document.activeElement;
    $('modal').hidden = false;
    $('closeModal').focus();
  }
  function closeModal() {
    $('modal').hidden = true;
    if (lastFocus) lastFocus.focus();
  }
  $('closeModal').addEventListener('click', closeModal);
  $('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });
  $('modal').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  // ================= GRUPOS =================
  let gEditing = null;
  let gPhoto = '';
  function renderGroups() {
    const ul = $('grpList');
    if (!db.groups.length) { ul.innerHTML = '<li class="empty">Nenhum grupo. Clique em "+ Novo grupo".</li>'; return; }
    const last = db.groups.length - 1;
    ul.innerHTML = db.groups.map((x, i) => {
      const cats = db.categories.filter((c) => c.group === x.id);
      return `<li class="pitem">
        <div class="arrows">
          <button type="button" data-grp="up" data-i="${i}" aria-label="Subir ${esc(x.name)}" ${i === 0 ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg></button>
          <button type="button" data-grp="down" data-i="${i}" aria-label="Descer ${esc(x.name)}" ${i === last ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
        </div>
        <span class="pos">${i + 1}</span>
        ${x.photo ? `<img class="thumb" src="${x.photo}" alt="">` : '<span class="thumb" aria-hidden="true"></span>'}
        <button type="button" class="pinfo" data-grp="edit" data-i="${i}">
          <strong>${esc(x.name)}${x.active ? '' : ' <span class="badge off">Inativo</span>'}</strong>
          <span>${cats.length ? cats.map((c) => esc(c.name)).join(', ') : 'Nenhuma categoria'}</span>
        </button>
        ${switchBtn(`data-grp="active" data-i="${i}"`, x.active, x.name)}
      </li>`;
    }).join('');
  }
  $('grpList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-grp]');
    if (!b) return;
    const i = +b.dataset.i, arr = db.groups, a = b.dataset.grp;
    if (a === 'up' && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
    if (a === 'down' && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
    if (a === 'active') { arr[i].active = !arr[i].active; toast('Grupo ' + arr[i].name + (arr[i].active ? ' ativado' : ' desativado: some do cardápio com tudo dentro dele'), !arr[i].active); }
    if (a === 'edit') { gEditing = arr[i].id; fillGroup(arr[i]); mode('grupos', 'form'); return; }
    persist(); renderGroups();
  });
  function setGPhoto(src) {
    gPhoto = src || '';
    $('gPhotoImg').hidden = !src;
    if (src) $('gPhotoImg').src = src; else $('gPhotoImg').removeAttribute('src');
    $('gPhotoHint').hidden = !!src;
    $('gPhotoDel').hidden = !src;
  }
  function fillGroup(g) {
    $('gName').value = g ? g.name : '';
    $('gDesc').value = g ? g.desc || '' : '';
    $('gActive').checked = g ? g.active : true;
    setGPhoto(g ? g.photo : '');
    $('grpFormTitle').textContent = gEditing ? 'Editar grupo' : 'Cadastrar grupo';
    $('gDel').hidden = !gEditing;
    $('gErr').textContent = '';
  }
  $('newGrp').addEventListener('click', () => { gEditing = null; fillGroup(null); mode('grupos', 'form'); $('gName').focus(); });
  $('gPhotoInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    shrinkImage(file, 600, setGPhoto);
    e.target.value = '';
  });
  $('gPhotoDel').addEventListener('click', () => setGPhoto(''));
  $('gDel').addEventListener('click', () => {
    if (!gEditing) return;
    const n = db.categories.filter((c) => c.group === gEditing).length;
    if (n) { toast('Esse grupo tem ' + (n === 1 ? '1 categoria' : n + ' categorias') + '. Mude as categorias de grupo antes, ou só desative o grupo.', true); return; }
    db.groups = db.groups.filter((g) => g.id !== gEditing);
    gEditing = null; persist(); renderGroups(); mode('grupos', 'list'); toast('Grupo excluído');
  });
  $('grpForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = { name: $('gName').value.trim(), desc: $('gDesc').value.trim(), active: $('gActive').checked, photo: gPhoto };
    if (!v.name) { $('gErr').textContent = 'Informe o nome do grupo.'; $('gName').focus(); return; }
    if (db.groups.some((g) => g.name.toLowerCase() === v.name.toLowerCase() && g.id !== gEditing)) { $('gErr').textContent = 'Já existe um grupo com esse nome.'; return; }
    if (gEditing) db.groups = db.groups.map((g) => (g.id === gEditing ? { ...g, ...v } : g));
    else { gEditing = SB.uuid(); db.groups.push({ ...v, id: gEditing }); }
    if (!persist()) { $('gErr').textContent = 'Não consegui salvar no navegador (foto grande demais?).'; return; }
    fillGroup(db.groups.find((g) => g.id === gEditing)); renderGroups();
    toast('Grupo ' + v.name + ' salvo');
  });

  // ================= CATEGORIAS =================
  let tEditing = null;
  function renderCats() {
    const ul = $('catList');
    if (!db.categories.length) { ul.innerHTML = '<li class="empty">Nenhuma categoria. Clique em "+ Nova categoria".</li>'; return; }
    const last = db.categories.length - 1;
    ul.innerHTML = db.categories.map((x, i) => {
      const n = db.products.filter((p) => p.cat === x.id).length;
      const g = db.groups.find((y) => y.id === x.group);
      return `<li class="pitem">
        <div class="arrows">
          <button type="button" data-cat="up" data-i="${i}" aria-label="Subir ${esc(x.name)}" ${i === 0 ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg></button>
          <button type="button" data-cat="down" data-i="${i}" aria-label="Descer ${esc(x.name)}" ${i === last ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
        </div>
        <span class="pos">${i + 1}</span>
        <button type="button" class="pinfo" data-cat="edit" data-i="${i}">
          <strong>${esc(x.name)}${x.active ? '' : ' <span class="badge off">Inativa</span>'}${x.active && g && !g.active ? ' <span class="badge off">Oculta: grupo inativo</span>' : ''}</strong>
          <span>Grupo ${esc(g ? g.name : 'sem grupo')} · ${n === 1 ? '1 produto' : n + ' produtos'}</span>
        </button>
        ${switchBtn(`data-cat="active" data-i="${i}"`, x.active, x.name)}
      </li>`;
    }).join('');
  }
  $('catList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cat]');
    if (!b) return;
    const i = +b.dataset.i, arr = db.categories, a = b.dataset.cat;
    if (a === 'up' && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
    if (a === 'down' && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
    if (a === 'active') { arr[i].active = !arr[i].active; toast('Categoria ' + arr[i].name + (arr[i].active ? ' ativada' : ' desativada: some do cardápio com os produtos dela'), !arr[i].active); }
    if (a === 'edit') { tEditing = arr[i].id; fillCat(arr[i]); mode('categorias', 'form'); return; }
    persist(); renderCats();
  });
  function fillCat(c) {
    $('tGroup').innerHTML = db.groups.length
      ? db.groups.map((g) => `<option value="${g.id}" ${c && c.group === g.id ? 'selected' : ''}>${esc(g.name)}${g.active ? '' : ' (inativo)'}</option>`).join('')
      : '<option value="">Cadastre um grupo primeiro</option>';
    $('tName').value = c ? c.name : '';
    $('tActive').checked = c ? c.active : true;
    $('catFormTitle').textContent = tEditing ? 'Editar categoria' : 'Cadastrar categoria';
    $('tDel').hidden = !tEditing;
    $('tErr').textContent = '';
  }
  $('newCat').addEventListener('click', () => { tEditing = null; fillCat(null); mode('categorias', 'form'); $('tName').focus(); });
  $('tDel').addEventListener('click', () => {
    if (!tEditing) return;
    const n = db.products.filter((p) => p.cat === tEditing).length;
    if (n) { toast('Essa categoria tem ' + (n === 1 ? '1 produto' : n + ' produtos') + '. Mude os produtos de categoria antes, ou só desative a categoria.', true); return; }
    db.categories = db.categories.filter((c) => c.id !== tEditing);
    tEditing = null; persist(); renderCats(); mode('categorias', 'list'); toast('Categoria excluída');
  });
  $('catForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = { name: $('tName').value.trim(), group: $('tGroup').value || null, active: $('tActive').checked };
    const err = (m, el) => { $('tErr').textContent = m; if (el) el.focus(); };
    if (!v.group) return err('Escolha o grupo. Se não tiver nenhum, cadastre em Grupos.', $('tGroup'));
    if (!v.name) return err('Informe o nome da categoria.', $('tName'));
    if (db.categories.some((c) => c.name.toLowerCase() === v.name.toLowerCase() && c.id !== tEditing)) return err('Já existe uma categoria com esse nome.', $('tName'));
    if (tEditing) db.categories = db.categories.map((c) => (c.id === tEditing ? { ...c, ...v } : c));
    else { tEditing = SB.uuid(); db.categories.push({ ...v, id: tEditing }); }
    persist(); fillCat(db.categories.find((c) => c.id === tEditing)); renderCats();
    toast('Categoria ' + v.name + ' salva');
  });

  // ================= SUGESTÕES =================
  let sEditing = null;
  onMask('sPrice', maskPrice);
  function renderSugs() {
    const ul = $('sugList');
    if (!db.suggestions.length) { ul.innerHTML = '<li class="empty">Nenhuma sugestão. Clique em "+ Nova sugestão".</li>'; return; }
    ul.innerHTML = db.suggestions.map((x, i) => {
      const n = db.products.filter((p) => (p.sugs || []).includes(x.id)).length;
      return `<li class="pitem">
        <button type="button" class="pinfo" data-sug="edit" data-i="${i}">
          <strong>${esc(x.name)}${x.active ? '' : ' <span class="badge off">Inativa</span>'}</strong>
          <span>${esc(sugItemsText(x).join(' + ') || 'sem itens')} · ${money(x.price)}<br>Oferecida em ${n === 1 ? '1 produto' : n + ' produtos'}${x.active && sugHidden(x) ? ' · <b class="price-missing">item indisponível</b>' : ''}</span>
        </button>
        ${switchBtn(`data-sug="active" data-i="${i}"`, x.active, x.name)}
      </li>`;
    }).join('');
  }
  $('sugList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-sug]');
    if (!b) return;
    const x = db.suggestions[+b.dataset.i];
    if (b.dataset.sug === 'active') { x.active = !x.active; persist(); renderSugs(); toast('Sugestão ' + x.name + (x.active ? ' ativada' : ' desativada: some de todos os produtos'), !x.active); return; }
    sEditing = x.id; fillSug(x); mode('sugestoes', 'form');
  });
  let sItems = [];
  function renderSugItems() {
    const t = db.activeTable;
    $('sItems').innerHTML = sItems.map((code, i) => {
      const x = productBy(code);
      const hid = x ? hiddenReason(x, undefined, { ignorePrice: true }) : 'Removido';
      return `<li class="citem">
        <span class="cname"><strong>${esc(x ? x.name : 'Produto removido')}${x && x.type === 'combo' ? ' <span class="badge">Combo</span>' : ''}${hid ? ` <span class="badge off">${esc(hid)}</span>` : ''}</strong><small>Cód. ${code}${x && x.type === 'comum' ? ' · tabela: loja ' + money(priceIn(t, code, 'loja')) : ''}</small></span>
        <button type="button" class="x" data-si-del="${i}" aria-label="Tirar ${esc(x ? x.name : code)}">${xSvg}</button>
      </li>`;
    }).join('');
    renderSugPick();
    renderSugRef();
  }
  // lista de produtos para escolher: filtro por grupo e busca por código, nome ou descrição
  const grupoDoProduto = (x) => (x.cat && x.cat !== 'combo' ? (groupOf(x.cat) || {}).id : (x.type === 'combo' ? 'combo' : ''));
  const semAcento = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function renderSugPick() {
    const gSel = $('sGroup').value;
    const temCombo = db.products.some((x) => x.type === 'combo' && (!x.cat || x.cat === 'combo'));
    $('sGroup').innerHTML = '<option value="">Todos os grupos</option>' + db.groups.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('') + (temCombo ? '<option value="combo">Combos sem categoria</option>' : '');
    $('sGroup').value = [...$('sGroup').options].some((o) => o.value === gSel) ? gSel : '';
    const g = $('sGroup').value;
    const q = semAcento($('sSearch').value.trim());
    const opts = db.products.filter((x) => !sItems.includes(x.code))
      .filter((x) => !g || grupoDoProduto(x) === g)
      .filter((x) => !q || semAcento(x.code + ' ' + x.name + ' ' + (x.desc || '')).includes(q))
      .sort((a, b) => a.code.localeCompare(b.code));
    const nomeGrupo = (x) => { const gid = grupoDoProduto(x); return gid === 'combo' ? 'Combos' : (db.groups.find((y) => y.id === gid) || {}).name || ''; };
    $('sPick').innerHTML = opts.length
      ? (opts.length > 1 ? `<option value="">Escolha um produto (${opts.length} encontrados)…</option>` : '') + opts.map((x) => `<option value="${x.code}">${x.code} · ${esc(x.name)}${x.type === 'combo' ? ' (combo)' : ''}${!g && nomeGrupo(x) ? ' — ' + esc(nomeGrupo(x)) : ''}</option>`).join('')
      : `<option value="">${q || g ? 'Nenhum produto encontrado' : 'Nenhum produto disponível'}</option>`;
  }
  $('sGroup').addEventListener('change', renderSugPick);
  $('sSearch').addEventListener('input', renderSugPick);
  $('sSearch').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if ($('sPick').value) $('sAdd').click(); else $('sPick').focus();
  });
  // referência: quanto os itens custariam separados (combos entram pelo menor preço)
  function renderSugRef() {
    const t = db.activeTable;
    const ref = sItems.reduce((a, code) => { const x = productBy(code); return a + (!x ? 0 : x.type === 'combo' ? comboRange(x, t, 'loja').min : priceIn(t, code, 'loja')); }, 0);
    const v = num($('sPrice').value);
    $('sRef').innerHTML = sItems.length ? `Separados, na tabela: ${money(ref)}${v && ref > v ? ` · <b class="save-txt">cliente economiza ${money(ref - v)}</b>` : ''}` : '';
  }
  $('sAdd').addEventListener('click', () => {
    const code = $('sPick').value;
    if (!code) { toast('Escolha um produto para adicionar', true); return; }
    sItems.push(code); $('sSearch').value = ''; renderSugItems(); toast(productBy(code).name + ' adicionado à sugestão'); $('sSearch').focus();
  });
  $('sItems').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-si-del]');
    if (b) { sItems.splice(+b.dataset.siDel, 1); renderSugItems(); }
  });
  $('sPrice').addEventListener('input', renderSugRef);
  function fillSug(s) {
    sItems = s ? (s.items || []).slice() : [];
    $('sSearch').value = ''; $('sGroup').value = '';
    renderSugItems();
    $('sName').value = s ? s.name : '';
    $('sPrice').value = s && s.price ? maskPrice(s.price.toFixed(2)) : '';
    $('sActive').checked = s ? s.active : true;
    $('sugFormTitle').textContent = sEditing ? 'Editar sugestão' : 'Cadastrar sugestão';
    $('sDel').hidden = !sEditing;
    $('sErr').textContent = '';
  }
  $('newSug').addEventListener('click', () => { sEditing = null; fillSug(null); mode('sugestoes', 'form'); $('sName').focus(); });
  $('sDel').addEventListener('click', async () => {
    if (!sEditing) return;
    const s = db.suggestions.find((x) => x.id === sEditing);
    const n = db.products.filter((p) => (p.sugs || []).includes(sEditing)).length;
    if (!(await confirma({ titulo: 'Excluir a sugestão ' + s.name + '?', texto: n ? 'Ela sai de ' + (n === 1 ? '1 produto' : n + ' produtos') + '.' : '', ok: 'Excluir', perigo: true }))) return;
    db.products.forEach((p) => { p.sugs = (p.sugs || []).filter((id) => id !== sEditing); });
    db.suggestions = db.suggestions.filter((x) => x.id !== sEditing);
    sEditing = null; persist(); renderSugs(); mode('sugestoes', 'list'); toast('Sugestão excluída');
  });
  $('sugForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = { name: $('sName').value.trim(), price: num($('sPrice').value), active: $('sActive').checked, items: sItems.slice() };
    const err = (m, el) => { $('sErr').textContent = m; if (el) el.focus(); };
    if (!v.name) return err('Informe o nome da sugestão.', $('sName'));
    if (!v.items.length) return err('Adicione pelo menos um item à sugestão.', $('sPick'));
    if (!v.price) return err('Informe o preço.', $('sPrice'));
    if (db.suggestions.some((s) => s.name.toLowerCase() === v.name.toLowerCase() && s.id !== sEditing)) return err('Já existe uma sugestão com esse nome.', $('sName'));
    if (sEditing) db.suggestions = db.suggestions.map((s) => (s.id === sEditing ? { ...s, ...v } : s));
    else { sEditing = SB.uuid(); db.suggestions.push({ ...v, id: sEditing }); }
    persist(); fillSug(db.suggestions.find((s) => s.id === sEditing)); renderSugs();
    toast('Sugestão ' + v.name + ' salva');
  });

  // ================= ACOMPANHAMENTOS (019) =================
  let acEditing = null, acItems = [];
  const acPreco = (code) => priceIn(db.activeTable, code, 'loja');
  function renderAcomps() {
    const ul = $('acList');
    if (!(db.acomps || []).length) { ul.innerHTML = '<li class="empty">Nenhum grupo. Clique em "+ Novo grupo". Ex.: "Coberturas" com granola, banana e leite em pó.</li>'; return; }
    ul.innerHTML = db.acomps.map((g, i) => {
      const n = db.products.filter((p) => (p.acomps || []).some((a) => a.grupo === g.id)).length;
      const onde = [g.mesa !== false && 'mesa', g.viagem !== false && 'viagem', g.delivery !== false && 'delivery'].filter(Boolean).join(', ');
      return `<li class="pitem">
        <button type="button" class="pinfo" data-ac="edit" data-i="${i}">
          <strong>${esc(g.name)}${g.active ? '' : ' <span class="badge off">Inativo</span>'}${g.pedido ? ' <span class="badge ch">Também no carrinho</span>' : ''}</strong>
          <span>${esc((g.items || []).map((c) => (productBy(c) || {}).name).filter(Boolean).join(', ') || 'sem itens')}<br>Em ${n === 1 ? '1 produto' : n + ' produtos'} · ${onde || 'nenhum lugar'}</span>
        </button>
        ${switchBtn(`data-ac="active" data-i="${i}"`, g.active, g.name)}
      </li>`;
    }).join('');
  }
  $('acList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ac]'); if (!b) return;
    const g = db.acomps[+b.dataset.i];
    if (b.dataset.ac === 'active') { g.active = !g.active; persist(); renderAcomps(); toast('Grupo ' + g.name + (g.active ? ' ativado' : ' desativado'), !g.active); return; }
    acEditing = g.id; fillAc(g); mode('acomps', 'form');
  });
  function renderAcItems() {
    $('acItems').innerHTML = acItems.map((code, i) => {
      const x = productBy(code);
      return `<li class="citem"><span class="cname"><strong>${esc(x ? x.name : 'Produto removido')}${x && x.solo === false ? ' <span class="badge ch">Só acompanhamento</span>' : ''}</strong><small>Cód. ${code} · tabela: ${acPreco(code) ? money(acPreco(code)) : 'R$ 0,00 (grátis)'}</small></span>
        <button type="button" class="x" data-aci-del="${i}" aria-label="Tirar ${esc(x ? x.name : code)}">${xSvg}</button></li>`;
    }).join('') || '<li class="muted">Nenhum item ainda.</li>';
    const q = semAcento($('acSearch').value.trim());
    const opts = db.products.filter((x) => x.type !== 'combo' && !acItems.includes(x.code))
      .filter((x) => !q || semAcento(x.code + ' ' + x.name).includes(q)).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    $('acPick').innerHTML = opts.length ? (opts.length > 1 ? `<option value="">Escolha um produto (${opts.length})…</option>` : '') + opts.map((x) => `<option value="${x.code}">${esc(x.name)}${x.solo === false ? ' (só acompanhamento)' : ''} · ${x.code}</option>`).join('') : '<option value="">Nenhum produto encontrado</option>';
  }
  $('acSearch').addEventListener('input', renderAcItems);
  $('acSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if ($('acPick').value) $('acAdd').click(); } });
  $('acAdd').addEventListener('click', () => {
    const code = $('acPick').value; if (!code) { toast('Escolha um produto para adicionar', true); return; }
    acItems.push(code); $('acSearch').value = ''; renderAcItems(); $('acSearch').focus();
  });
  $('acItems').addEventListener('click', (e) => { const b = e.target.closest('[data-aci-del]'); if (b) { acItems.splice(+b.dataset.aciDel, 1); renderAcItems(); } });
  function fillAc(g) {
    acItems = g ? (g.items || []).slice() : [];
    $('acSearch').value = '';
    $('acName').value = g ? g.name : '';
    $('acTitulo').value = g ? g.tituloPago || '' : '';
    $('acMesa').checked = !g || g.mesa !== false; $('acViagem').checked = !g || g.viagem !== false; $('acDelivery').checked = !g || g.delivery !== false;
    $('acPedido').checked = !!(g && g.pedido);
    $('acActive').checked = !g || g.active !== false;
    $('acFormTitle').textContent = acEditing ? 'Editar grupo de acompanhamentos' : 'Novo grupo de acompanhamentos';
    $('acDel').hidden = !acEditing; $('acErr').textContent = '';
    renderAcItems();
  }
  $('newAc').addEventListener('click', () => { acEditing = null; fillAc(null); mode('acomps', 'form'); $('acName').focus(); });
  $('acDel').addEventListener('click', async () => {
    if (!acEditing) return;
    const g = db.acomps.find((x) => x.id === acEditing);
    const n = db.products.filter((p) => (p.acomps || []).some((a) => a.grupo === acEditing)).length;
    if (!(await confirma({ titulo: 'Excluir o grupo ' + g.name + '?', texto: n ? 'Ele sai de ' + (n === 1 ? '1 produto' : n + ' produtos') + '. Os produtos dos itens continuam cadastrados.' : 'Os produtos dos itens continuam cadastrados.', ok: 'Excluir', perigo: true }))) return;
    db.products.forEach((p) => { p.acomps = (p.acomps || []).filter((a) => a.grupo !== acEditing); });
    db.acomps = db.acomps.filter((x) => x.id !== acEditing);
    acEditing = null; persist(); renderAcomps(); mode('acomps', 'list'); toast('Grupo excluído');
  });
  $('acForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = { name: $('acName').value.trim(), tituloPago: $('acTitulo').value.trim(), mesa: $('acMesa').checked, viagem: $('acViagem').checked,
      delivery: $('acDelivery').checked, pedido: $('acPedido').checked, active: $('acActive').checked, items: acItems.slice() };
    const err = (m, el) => { $('acErr').textContent = m; if (el) el.focus(); };
    if (!v.name) return err('Informe o nome do grupo.', $('acName'));
    if (!v.items.length) return err('Adicione pelo menos um item ao grupo.', $('acPick'));
    if (!v.mesa && !v.viagem && !v.delivery) return err('Marque onde o grupo aparece: mesa, viagem ou delivery.', $('acMesa'));
    if ((db.acomps || []).some((g) => g.name.toLowerCase() === v.name.toLowerCase() && g.id !== acEditing)) return err('Já existe um grupo com esse nome.', $('acName'));
    db.acomps = db.acomps || [];
    if (acEditing) db.acomps = db.acomps.map((g) => (g.id === acEditing ? { ...g, ...v } : g));
    else { acEditing = SB.uuid(); db.acomps.push({ ...v, id: acEditing }); }
    persist(); fillAc(db.acomps.find((g) => g.id === acEditing)); renderAcomps();
    toast('Grupo ' + v.name + ' salvo');
  });

  // ================= TABELAS DE PREÇO =================
  let tableFormMode = null; // 'new' | 'rename'
  const comboAbertos = new Set();
  function renderPrices() {
    $('tableSel').innerHTML = db.tables.map((t) => `<option value="${t.id}" ${t.id === db.activeTable ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
    $('delTable').disabled = db.tables.length < 2;
    const tbl = tableById(db.activeTable);
    tbl.combo = tbl.combo || {};
    const q = $('priceSearch').value.trim().toLowerCase();
    const achou = (p) => !q || p.code.includes(q) || p.name.toLowerCase().includes(q);
    const all = commons();
    const combos = db.products.filter((p) => p.type === 'combo');
    const rows = all.filter(achou).sort((a, b) => a.code.localeCompare(b.code));
    const crows = combos.filter((p) => achou(p) || p.steps.some((st) => st.options.some((o) => { const x = productBy(o.code); return x && achou(x); }))).sort((a, b) => a.code.localeCompare(b.code));
    if (!all.length && !combos.length) { $('priceRows').innerHTML = '<tr><td colspan="5" class="muted">Cadastre produtos para precificar.</td></tr>'; return; }
    if (!rows.length && !crows.length) { $('priceRows').innerHTML = '<tr><td colspan="5" class="muted">Nenhum produto encontrado.</td></tr>'; return; }
    let html = rows.map((p) => {
      const v = tbl.prices[p.code] || 0;
      const dv = tbl.delivery[p.code] || 0;
      return `<tr>
        <td class="code">${p.code}</td>
        <td>${esc(p.name)}</td>
        <td>${esc(catName(p.cat))}</td>
        <td class="num"><input data-code="${p.code}" data-canal="loja" inputmode="numeric" placeholder="0,00" value="${priceField(v)}" class="${v ? '' : 'missing'}" aria-label="Preço loja de ${esc(p.name)} na tabela ${esc(tbl.name)}"></td>
        <td class="num"><input data-code="${p.code}" data-canal="delivery" inputmode="numeric" placeholder="${v ? priceField(v) : '0,00'}" value="${priceField(dv)}" aria-label="Preço delivery de ${esc(p.name)} na tabela ${esc(tbl.name)}. Em branco usa o preço loja"></td>
      </tr>`;
    }).join('');
    if (crows.length) html += '<tr class="combo-head"><th colspan="5" scope="rowgroup">Combos</th></tr>';
    html += crows.map((p) => {
      const aberto = comboAbertos.has(p.id) || !!q;
      const nItens = p.steps.reduce((a, st) => a + st.options.length, 0);
      const rl = comboRange(p, tbl.id, 'loja'), rd = comboRange(p, tbl.id, 'delivery');
      const faixa = (r) => (r.min === r.max ? money(r.min) : money(r.min) + ' a ' + money(r.max));
      let h = `<tr class="combo-row">
        <td class="code">${p.code}</td>
        <td colspan="2"><strong>${esc(p.name)}</strong><br><small class="muted">O preço é a soma dos itens escolhidos</small><br>
          <button type="button" class="combo-toggle" data-cx="${p.id}" aria-expanded="${aberto}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>${aberto ? 'Esconder itens' : 'Ver itens e preços'} (${nItens})</button></td>
        <td class="num combo-sum">${rl.min ? faixa(rl) : '<span class="price-missing">sem preço</span>'}</td>
        <td class="num combo-sum">${rd.min ? faixa(rd) : '<span class="price-missing">sem preço</span>'}</td>
      </tr>`;
      if (!aberto) return h;
      p.steps.forEach((st) => {
        h += `<tr class="combo-step"><td></td><td colspan="4">${esc(st.title)} <small class="muted">· ${esc(stepRule(st))}</small></td></tr>`;
        st.options.forEach((o) => {
          const op = productBy(o.code);
          const c = tbl.combo[o.id] || {};
          const baseL = optBase(o, tbl.id, 'loja'), baseD = optBase(o, tbl.id, 'delivery');
          const origem = o.promo ? 'promocional do combo' : 'preço do produto';
          h += `<tr class="combo-opt">
            <td class="code">${esc(o.code)}</td>
            <td>${esc(op ? op.name : o.code)}</td>
            <td><small class="muted">Em branco: ${origem}${baseL ? ' (' + money(baseL) + ')' : ''}</small></td>
            ${o.id ? `<td class="num"><input data-opt="${o.id}" data-canal="loja" inputmode="numeric" placeholder="${baseL ? priceField(baseL) : '0,00'}" value="${priceField(c.loja || 0)}" class="${c.loja || baseL ? '' : 'missing'}" aria-label="Preço loja de ${esc(op ? op.name : o.code)} no ${esc(p.name)}, tabela ${esc(tbl.name)}"></td>
            <td class="num"><input data-opt="${o.id}" data-canal="delivery" inputmode="numeric" placeholder="${priceField(c.loja || baseD || 0) || '0,00'}" value="${priceField(c.delivery || 0)}" aria-label="Preço delivery de ${esc(op ? op.name : o.code)} no ${esc(p.name)}, tabela ${esc(tbl.name)}. Em branco usa o preço loja"></td>`
            : '<td colspan="2" class="muted">Salve o combo para dar preço</td>'}
          </tr>`;
        });
      });
      return h;
    }).join('');
    $('priceRows').innerHTML = html;
  }
  $('priceRows').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cx]');
    if (!b) return;
    const id = b.dataset.cx;
    if (comboAbertos.has(id)) comboAbertos.delete(id); else comboAbertos.add(id);
    renderPrices();
    const nb = document.querySelector(`#priceRows [data-cx="${id}"]`);
    if (nb) nb.focus();
  });
  // preço do item do combo nesta tabela
  $('priceRows').addEventListener('input', (e) => {
    const oid = e.target.dataset.opt;
    if (!oid) return;
    e.target.value = maskPrice(e.target.value);
    const v = num(e.target.value);
    const tbl = tableById(db.activeTable);
    tbl.combo = tbl.combo || {};
    const c = tbl.combo[oid] || {};
    if (v) c[e.target.dataset.canal] = v; else delete c[e.target.dataset.canal];
    if (c.loja || c.delivery) tbl.combo[oid] = c; else delete tbl.combo[oid];
    if (e.target.dataset.canal === 'loja') {
      const d = e.target.closest('tr').querySelector('[data-canal="delivery"]');
      if (d) d.placeholder = v ? priceField(v) : d.placeholder;
    }
    persist();
  });
  $('priceRows').addEventListener('change', (e) => {
    if (!e.target.dataset.opt) return;
    // atualiza a soma do combo sem perder o lugar na tela
    const y = window.scrollY;
    renderPrices();
    window.scrollTo(0, y);
    toast('Preço do item salvo em "' + tableById(db.activeTable).name + '"');
  });
  $('tableSel').addEventListener('change', (e) => { db.activeTable = e.target.value; persist(); closeTableForm(); renderPrices(); });
  $('priceSearch').addEventListener('input', renderPrices);
  $('priceRows').addEventListener('input', (e) => {
    const code = e.target.dataset.code;
    if (!code) return;
    e.target.value = maskPrice(e.target.value);
    const v = num(e.target.value);
    const tbl = tableById(db.activeTable);
    const map = e.target.dataset.canal === 'delivery' ? tbl.delivery : tbl.prices;
    if (v) map[code] = v; else delete map[code];
    if (e.target.dataset.canal === 'loja') {
      e.target.classList.toggle('missing', !v);
      const d = e.target.closest('tr').querySelector('[data-canal="delivery"]');
      if (d) d.placeholder = v ? priceField(v) : '0,00';
    }
    persist();
  });
  $('priceRows').addEventListener('change', (e) => {
    const code = e.target.dataset.code;
    if (!code) return;
    const name = tableById(db.activeTable).name;
    const canal = e.target.dataset.canal;
    if (canal === 'delivery') toast(num(e.target.value) ? 'Preço delivery do código ' + code + ' salvo em "' + name + '"' : 'Delivery do código ' + code + ' vai usar o preço loja');
    else toast(num(e.target.value) ? 'Preço loja do código ' + code + ' salvo em "' + name + '"' : 'Código ' + code + ' ficou sem preço em "' + name + '"', !num(e.target.value));
  });
  function openTableForm(m) {
    tableFormMode = m;
    $('newTableBox').hidden = false;
    $('ntLabel').textContent = m === 'new' ? 'Nome da nova tabela' : 'Novo nome da tabela';
    $('ntFromBox').hidden = m !== 'new';
    $('newTableOk').textContent = m === 'new' ? 'Criar tabela' : 'Salvar nome';
    $('newTableName').value = m === 'rename' ? tableById(db.activeTable).name : '';
    $('newTableFrom').innerHTML = '<option value="">Começar vazia</option>' + db.tables.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
    $('newTableName').focus();
  }
  function closeTableForm() { tableFormMode = null; $('newTableBox').hidden = true; }
  $('newTable').addEventListener('click', () => openTableForm('new'));
  $('renTable').addEventListener('click', () => openTableForm('rename'));
  $('newTableCancel').addEventListener('click', closeTableForm);
  $('newTableName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('newTableOk').click(); } });
  $('newTableOk').addEventListener('click', () => {
    const name = $('newTableName').value.trim();
    if (!name) { toast('Dê um nome para a tabela', true); $('newTableName').focus(); return; }
    if (db.tables.some((t) => t.name.toLowerCase() === name.toLowerCase() && !(tableFormMode === 'rename' && t.id === db.activeTable))) { toast('Já existe uma tabela com esse nome', true); return; }
    if (tableFormMode === 'new') {
      const from = $('newTableFrom').value;
      const t = { id: SB.uuid(), name, prices: from ? { ...tableById(from).prices } : {}, delivery: from ? { ...tableById(from).delivery } : {}, combo: from ? JSON.parse(JSON.stringify(tableById(from).combo || {})) : {} };
      db.tables.push(t);
      db.activeTable = t.id;
      toast('Tabela "' + name + '" criada');
    } else {
      tableById(db.activeTable).name = name;
      toast('Tabela renomeada');
    }
    persist(); closeTableForm(); renderPrices();
  });
  $('delTable').addEventListener('click', async () => {
    if (db.tables.length < 2) { toast('É preciso ter pelo menos uma tabela', true); return; }
    const t = tableById(db.activeTable);
    const usedBy = db.stores.find((s) => s.table === t.id);
    if (usedBy) { toast('A loja ' + (usedBy.code || usedBy.fantasy) + ' usa essa tabela. Troque a tabela da loja antes.', true); return; }
    if (!(await confirma({ titulo: 'Excluir a tabela "' + t.name + '"?', texto: 'Todos os preços dela serão apagados.', ok: 'Excluir tabela', perigo: true }))) return;
    db.tables = db.tables.filter((x) => x.id !== t.id);
    db.activeTable = db.tables[0].id;
    persist(); renderPrices();
    toast('Tabela "' + t.name + '" excluída');
  });

  // ================= CLIENTES =================
  let kEditing = null;
  const KF = { kPhone: 'phone', kName: 'name', kStreet: 'street', kNum: 'num', kHood: 'hood', kComp: 'comp', kRef: 'ref', kNote: 'note' };
  onMask('kPhone', maskPhone);
  onMask('cliSearch', (v) => (/^[\d()\s-]+$/.test(v) ? maskPhone(v) : v));
  // ---------- resumo de consumo de cada cliente (017) ----------
  let cliStats = null, cliStatsOk = true, cliCarregando = false;
  async function carregarCliStats() {
    if (!cliStatsOk || cliCarregando) return;
    cliCarregando = true;
    const dias = Number($('cliPer').value || 0);
    try {
      const r = await SB.rpc('clientes_resumo', { p_loja: $('cliLoja').value || null, p_de: dias ? new Date(Date.now() - dias * 864e5).toISOString() : null, p_ate: null });
      cliStats = new Map((r || []).map((x) => [x.id, x]));
    } catch (e) {
      if (e.status === 404) { cliStatsOk = false; cliStats = null; } else toast('Não consegui carregar o resumo dos clientes: ' + e.message, true);
    }
    cliCarregando = false;
    renderClientes();
  }
  const diasDesde = (d) => Math.floor((Date.now() - new Date(d).getTime()) / 864e5);
  const quando = (d) => { const n = diasDesde(d); return n <= 0 ? 'hoje' : n === 1 ? 'ontem' : 'há ' + n + ' dias'; };
  function clientesFiltrados() {
    const q = $('cliSearch').value.trim();
    const qd = digits(q), ql = q.toLowerCase();
    let list = db.customers.filter((k) => !q || (qd && digits(k.phone).includes(qd)) || (k.name || '').toLowerCase().includes(ql))
      .map((k) => ({ k, st: cliStats ? cliStats.get(k.id) : null }));
    if (!cliStats) return list;
    if ($('cliPromo').checked) list = list.filter((x) => x.st ? x.st.promo : x.k.promo);
    // com filtro de loja ou período, só quem comprou nele
    if ($('cliLoja').value || $('cliPer').value) list = list.filter((x) => x.st);
    const o = $('cliOrd').value, v = (x, c) => (x.st ? x.st[c] : null);
    const cmp = {
      total: (a, b) => (Number(v(b, 'total')) || 0) - (Number(v(a, 'total')) || 0),
      pedidos: (a, b) => (v(b, 'pedidos') || 0) - (v(a, 'pedidos') || 0) || (Number(v(b, 'total')) || 0) - (Number(v(a, 'total')) || 0),
      ultimo: (a, b) => new Date(v(b, 'ultimo') || 0) - new Date(v(a, 'ultimo') || 0),
      sumidos: (a, b) => (a.st ? 0 : 1) - (b.st ? 0 : 1) || new Date(v(a, 'ultimo') || 0) - new Date(v(b, 'ultimo') || 0),
      nome: (a, b) => String(a.k.name || '').localeCompare(String(b.k.name || ''), 'pt-BR')
    }[o];
    return cmp ? list.sort(cmp) : list;
  }
  function renderCliKpis(list) {
    const com = list.filter((x) => x.st);
    const tot = com.reduce((a, x) => a + Number(x.st.total), 0), peds = com.reduce((a, x) => a + x.st.pedidos, 0);
    $('cliKpis').innerHTML = `
      <div class="kpi"><span>Clientes</span><strong>${list.length}</strong><small>${com.length} com pedido${$('cliPer').value ? ' no período' : ''}</small></div>
      <div class="kpi"><span>Aceitaram promoções</span><strong>${list.filter((x) => (x.st ? x.st.promo : x.k.promo)).length}</strong><small>podem receber ofertas</small></div>
      <div class="kpi"><span>Gasto total</span><strong>${money(tot)}</strong><small>${peds} pedido(s)</small></div>
      <div class="kpi"><span>Ticket médio</span><strong>${money(peds ? tot / peds : 0)}</strong><small>por pedido</small></div>`;
  }
  function linhaStats(st) {
    if (!st) return '<span class="cli-sem">Sem pedidos' + ($('cliPer').value ? ' no período' : '') + '</span>';
    const onde = [['Mesa', st.mesa], ['Viagem', st.viagem], ['Delivery', st.delivery], ['Retirada', st.retirada]].filter(([, n]) => n).map(([t, n]) => t + ' ' + n).join(' · ');
    const top = (st.produtos || []).slice(0, 3).map((p) => Number(p.qtd) + 'x ' + esc(p.nome)).join(', ');
    return `<span class="cli-num"><b>${st.pedidos} pedido(s)</b> · ${money(Number(st.total))} · ticket ${money(Number(st.ticket))} · último ${quando(st.ultimo)}</span>
      ${top ? `<span class="cli-top">Mais pede: ${top}</span>` : ''}${onde ? `<span class="cli-onde">${onde}</span>` : ''}`;
  }
  function renderClientes() {
    const temSt = cliStatsOk && !!cliStats;
    $('cliFiltros').hidden = !cliStatsOk; $('cliKpis').hidden = !temSt; $('cliNota').hidden = !cliStatsOk;
    if ($('cliLoja').options.length !== db.stores.length + 1) {
      const atual = $('cliLoja').value;
      $('cliLoja').innerHTML = '<option value="">Todas as lojas</option>' + db.stores.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
      $('cliLoja').value = atual;
      $('cliLoja').closest('label').hidden = db.stores.length < 2;
    }
    if (cliStatsOk && !cliStats && !cliCarregando) carregarCliStats();
    const q = $('cliSearch').value.trim();
    const qd = digits(q);
    const rows = clientesFiltrados();
    const list = rows.map((x) => x.k);
    if (temSt) renderCliKpis(rows);
    if (temSt && db.customers.length && !rows.length) { $('cliList').innerHTML = '<li class="empty">Nenhum cliente com esses filtros.</li>'; return; }
    if (!db.customers.length && qd.length < 10) { $('cliList').innerHTML = '<li class="empty">Nenhum cliente cadastrado ainda. Digite o telefone na busca ou clique em "+ Novo cliente".</li>'; return; }
    if (!list.length) { $('cliList').innerHTML = `<li class="empty">Nenhum cliente com esse telefone.${qd.length >= 10 ? '<br><button type="button" class="btn-ghost" id="cliFromSearch" style="margin-top:10px">Cadastrar este telefone</button>' : ''}</li>`; return; }
    $('cliList').innerHTML = rows.map(({ k, st }, i) => `
      <li class="pitem${temSt ? ' cli-item' : ''}">
        ${temSt && st && ['total', 'pedidos'].includes($('cliOrd').value) ? `<span class="cli-pos" aria-label="Posição ${i + 1}">${i + 1}º</span>` : ''}
        <button type="button" class="pinfo" data-kid="${k.id}">
          <strong>${esc(k.name || 'Sem nome')}${(st ? st.promo : k.promo) ? ' <em class="cli-promo">Aceita promoções</em>' : ''}</strong>
          <span>${esc(k.phone)}${k.street ? ' · ' + esc(k.street) + (k.num ? ', ' + esc(k.num) : '') : ''}${k.hood ? ' · ' + esc(k.hood) : ''}</span>
          ${temSt ? linhaStats(st) : ''}
        </button>
      </li>`).join('');
  }
  ['cliLoja', 'cliPer'].forEach((id) => $(id).addEventListener('change', () => { cliStats = null; carregarCliStats(); }));
  ['cliOrd', 'cliPromo'].forEach((id) => $(id).addEventListener('change', renderClientes));
  // planilha do Excel (.xlsx) com a lista do jeito que está filtrada
  $('cliExport').addEventListener('click', () => {
    const rows = clientesFiltrados();
    const n2 = (v) => Math.round(Number(v || 0) * 100) / 100;
    const linhas = [['Nome', 'Telefone', 'Aceita promoções', 'Pedidos', 'Total gasto (R$)', 'Ticket médio (R$)', 'Último pedido', 'Mesa', 'Viagem', 'Delivery', 'Mais pede']]
      .concat(rows.map(({ k, st }) => [k.name || '', k.phone, (st ? st.promo : k.promo) ? 'Sim' : 'Não', st ? st.pedidos : 0, n2(st && st.total), n2(st && st.ticket),
        st ? new Date(st.ultimo).toLocaleDateString('pt-BR') : '', st ? st.mesa : 0, st ? st.viagem : 0, st ? st.delivery : 0,
        st ? (st.produtos || []).slice(0, 5).map((p) => Number(p.qtd) + 'x ' + p.nome).join(', ') : '']));
    downloadBlob('clientes-' + new Date().toISOString().slice(0, 10) + '.xlsx', Xlsx.write(linhas, 'Clientes'));
    toast(rows.length + ' cliente(s) exportado(s).');
  });
  function renderCliResumo(k) {
    const st = k && cliStats ? cliStats.get(k.id) : null;
    $('cliResumo').hidden = !st;
    if (!st) return;
    const onde = [['Mesa', st.mesa], ['Viagem', st.viagem], ['Delivery', st.delivery]].concat(st.retirada !== undefined ? [['Retirada', st.retirada]] : []);
    $('cliResumo').innerHTML = `
      <div class="kpis">
        <div class="kpi"><span>Pedidos</span><strong>${st.pedidos}</strong><small>desde ${new Date(st.primeiro).toLocaleDateString('pt-BR')}</small></div>
        <div class="kpi"><span>Gasto total</span><strong>${money(Number(st.total))}</strong><small>ticket ${money(Number(st.ticket))}</small></div>
        <div class="kpi"><span>Último pedido</span><strong>${quando(st.ultimo)}</strong><small>${new Date(st.ultimo).toLocaleDateString('pt-BR')}</small></div>
        <div class="kpi"><span>Promoções</span><strong>${st.promo ? 'Aceita' : 'Não aceitou'}</strong><small>${st.promo && st.promo_em ? 'desde ' + new Date(st.promo_em).toLocaleDateString('pt-BR') : 'não mande ofertas'}</small></div>
      </div>
      <div class="cli-det">
        <div><strong>O que mais pede</strong><ol>${(st.produtos || []).map((p) => `<li><span>${esc(p.nome)}</span><b>${Number(p.qtd)}x</b></li>`).join('')}</ol></div>
        <div><strong>Onde compra</strong><ul>${onde.map(([t, n]) => `<li><span>${t}</span><b>${n}</b></li>`).join('')}</ul></div>
      </div>
      <p class="muted small">${$('cliLoja').value || $('cliPer').value ? 'Conforme a loja e o período escolhidos na lista.' : 'Todas as lojas, desde o primeiro pedido.'} Pedidos cancelados não contam.</p>`;
  }
  function fillCliente(k) {
    Object.keys(KF).forEach((id) => { $(id).value = k ? k[KF[id]] || '' : ''; });
    $('cliFormTitle').textContent = kEditing ? 'Editar cliente' : 'Cadastrar cliente';
    renderCliResumo(k);
    $('kDel').hidden = !kEditing;
    $('kErr').textContent = '';
  }
  $('cliSearch').addEventListener('input', renderClientes);
  $('cliList').addEventListener('click', (e) => {
    if (e.target.closest('#cliFromSearch')) { kEditing = null; fillCliente(null); $('kPhone').value = maskPhone($('cliSearch').value); mode('clientes', 'form'); $('kName').focus(); return; }
    const b = e.target.closest('button[data-kid]');
    if (!b) return;
    const k = db.customers.find((x) => x.id === b.dataset.kid);
    kEditing = k.id; fillCliente(k); mode('clientes', 'form');
  });
  $('newCli').addEventListener('click', () => { kEditing = null; fillCliente(null); mode('clientes', 'form'); $('kPhone').focus(); });
  $('kDel').addEventListener('click', () => {
    if (!kEditing) return;
    db.customers = db.customers.filter((k) => k.id !== kEditing);
    kEditing = null; persist(); fillCliente(null); renderClientes(); mode('clientes', 'list'); toast('Cliente excluído');
  });
  $('cliForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = {};
    Object.keys(KF).forEach((id) => { v[KF[id]] = $(id).value.trim(); });
    if (digits(v.phone).length < 10) { $('kErr').textContent = 'Informe o telefone com DDD.'; $('kPhone').focus(); return; }
    const dup = db.customers.find((k) => digits(k.phone) === digits(v.phone) && k.id !== kEditing);
    if (dup) { $('kErr').textContent = 'Já existe um cliente com esse telefone: ' + (dup.name || dup.phone) + '.'; return; }
    if (kEditing) db.customers = db.customers.map((k) => (k.id === kEditing ? { ...k, ...v, id: kEditing } : k));
    else { kEditing = SB.uuid(); db.customers.push({ ...v, id: kEditing }); }
    persist(); fillCliente(db.customers.find((k) => k.id === kEditing)); renderClientes();
    toast('Cliente salvo');
  });

  // ================= DADOS DA LOJA =================
  // Loja nova vem do Pedido Fácil com licença; aqui o lojista edita os dados, horários, Pix, entrega e formas aceitas.
  let lEditing = null;
  let lLogo = '';
  let lForm = null;   // cópia da loja em edição
  const LF = { lCode: 'code', lFantasy: 'fantasy', lLegal: 'legal', lCnpj: 'cnpj', lPhone: 'phone', lStreet: 'street', lNum: 'num', lComp: 'comp', lHood: 'hood', lCity: 'city', lCep: 'cep',
    lSlug: 'slug', lPixChave: 'pixChave', lPixNome: 'pixNome', lPixCidade: 'pixCidade', lMinimo: 'minimo', lLat: 'lat', lLng: 'lng' };
  // número com ponto ou vírgula decimal (latitude, longitude, km): -23.55 e -23,55 valem o mesmo
  const dec = (v) => { const n = parseFloat(String(v ?? '').trim().replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
  const DIAS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
  const ST_LOJA = { teste: 'Em teste', ativa: 'Ativa', atrasada: 'Pagamento atrasado', bloqueada: 'Bloqueada', cancelada: 'Cancelada' };
  onMask('lPhone', maskPhone);
  onMask('lCnpj', maskCnpj);
  onMask('lMinimo', maskPrice);
  onMask('lbTaxa', maskPrice);
  onMask('lfTaxa', maskPrice);
  onMask('lCep', (v) => digits(v).slice(0, 8).replace(/^(\d{5})(\d)/, '$1-$2'));
  onMask('lSlug', (v) => v.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').slice(0, 60));
  $('lCode').addEventListener('input', (e) => { e.target.value = upper(e.target.value).replace(/[^A-Z0-9-]/g, ''); });
  const cardapioUrl = (slug, canal) => new URL('c/' + slug + '?canal=' + canal, location.href).href;
  const kdsUrl = (slug, chave) => new URL('k/' + slug + '?chave=' + chave, location.href).href;
  function renderRecebe() {
    $('lRecebeBox').classList.toggle('sem-009', !lForm.kdsOk);
    $('lKdsAviso').hidden = !!lForm.kdsOk;
    $('lRecKds').disabled = !lForm.kdsOk;
    $('lKdsBox').hidden = !lForm.kdsOk || !$('lRecKds').checked;
    const salvo = db.stores.find((x) => x.id === lEditing) || {};
    $('lKdsUrl').textContent = lForm.kdsChave ? kdsUrl(salvo.slug || lForm.slug, lForm.kdsChave) : '';
  }
  ['lRecWa', 'lRecKds'].forEach((id) => $(id).addEventListener('change', renderRecebe));
  $('lKdsCopy').addEventListener('click', () => {
    const url = $('lKdsUrl').textContent;
    (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(() => toast('Link do painel copiado'), () => toast(url));
  });
  $('lKdsOpen').addEventListener('click', () => {
    const salvo = db.stores.find((x) => x.id === lEditing) || {};
    if (!salvo.recebeKds || salvo.kdsChave !== lForm.kdsChave) { toast('Salve a loja antes de abrir o painel', true); return; }
    window.open($('lKdsUrl').textContent, '_blank', 'noopener');
  });
  $('lKdsNovo').addEventListener('click', async () => {
    if (!(await confirma({ titulo: 'Gerar um novo link para o painel?', texto: 'O link atual para de funcionar quando você salvar a loja, e o aparelho da cozinha vai precisar abrir o link novo.', ok: 'Gerar novo link', perigo: true }))) return;
    const b = crypto.getRandomValues(new Uint8Array(16));
    lForm.kdsChave = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    renderRecebe(); toast('Novo link gerado. Salve a loja para valer.');
  });
  function renderBrand() {
    const s = db.stores[0];
    $('storeName').textContent = !s ? (conta ? conta.nome : 'Minha loja') : db.stores.length > 1 ? s.fantasy + ' +' + (db.stores.length - 1) : s.fantasy;
    $('brandLogo').innerHTML = s && s.logo ? `<img src="${esc(s.logo)}" alt="">` : 'PF';
  }
  function renderLojas() {
    if (!db.stores.length) { $('lojaList').innerHTML = '<li class="empty">Nenhuma loja liberada. Digite abaixo a licença que você recebeu do Pedido Fácil.</li>'; return; }
    $('lojaList').innerHTML = db.stores.map((s) => `
      <li class="pitem">
        ${s.logo ? `<img class="thumb" src="${esc(s.logo)}" alt="">` : '<span class="thumb" aria-hidden="true"></span>'}
        <button type="button" class="pinfo" data-lid="${s.id}">
          <strong>${esc(s.code)} · ${esc(s.fantasy)}${s.closedNow ? ' <span class="badge off">Fechada agora</span>' : ''}${s.situacao && s.situacao !== 'ativa' ? ' <span class="badge ch">' + esc(ST_LOJA[s.situacao] || s.situacao) + '</span>' : ''}</strong>
          <span>${esc(s.legal || 'Nome oficial não informado')}${s.cnpj ? ' · CNPJ ' + esc(s.cnpj) : ''}<br>${esc(s.phone || 'sem WhatsApp')} · Tabela: ${esc(s.table ? tableById(s.table).name : 'nenhuma')}${!s.table ? ' <b class="price-missing">(sem tabela, o cardápio não abre)</b>' : ''}</span>
        </button>
      </li>`).join('');
  }
  function setLLogo(src) {
    lLogo = src || '';
    $('lLogoImg').hidden = !src;
    if (src) $('lLogoImg').src = src; else $('lLogoImg').removeAttribute('src');
    $('lLogoHint').hidden = !!src;
    $('lLogoDel').hidden = !src;
  }
  // horários: lista de intervalos { dia, abre, fecha }
  function renderHours() {
    $('lHoursBox').innerHTML = DIAS.map((nome, d) => {
      const ints = lForm.hours.map((h, i) => ({ ...h, i })).filter((h) => +h.dia === d);
      return `<div class="hrow"><strong>${nome}</strong>${ints.length ? ints.map((h) => `
        <span class="hint-int"><label class="sr-only" for="ha${h.i}">${nome}: abre</label><input type="time" id="ha${h.i}" data-hab="${h.i}" value="${h.abre}"> às
        <label class="sr-only" for="hf${h.i}">${nome}: fecha</label><input type="time" id="hf${h.i}" data-hfe="${h.i}" value="${h.fecha}">
        <button type="button" class="x" data-hdel="${h.i}" aria-label="Tirar horário de ${nome}">${xSvg}</button></span>`).join('') : '<span class="hint">Fechado</span>'}
        <button type="button" class="linkish small" data-hadd="${d}">+ horário</button>
        ${d > 0 && ints.length ? '' : ''}</div>`;
    }).join('') + '<button type="button" class="linkish small" id="hCopy">Copiar os horários de segunda para todos os dias</button>';
    renderHoursNow();
  }
  const minutos = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return h * 60 + m; };
  function abertaPeloHorario(hours, quando) {
    if (!hours.length) return true;
    const dia = quando.getDay(), t = quando.getHours() * 60 + quando.getMinutes(), ontem = (dia + 6) % 7;
    return hours.some((h) => {
      const a = minutos(h.abre), f = minutos(h.fecha);
      if (+h.dia === dia && a < f) return t >= a && t < f;
      if (+h.dia === dia && a >= f) return t >= a;          // vira a noite (ou 24 horas)
      if (+h.dia === ontem && a > f) return t < f;          // começou ontem
      return false;
    });
  }
  function renderHoursNow() {
    const agora = new Date();
    const hhmm = String(agora.getHours()).padStart(2, '0') + ':' + String(agora.getMinutes()).padStart(2, '0');
    const dentro = abertaPeloHorario(lForm.hours, agora);
    const fechar = $('lClosed').checked;
    const el = $('lHoursNow');
    el.className = 'hours-now ' + (dentro && !fechar ? 'on' : 'off');
    el.textContent = 'Agora (' + DIAS[agora.getDay()].toLowerCase() + ', ' + hhmm + '): ' +
      (fechar ? 'a loja está FECHADA porque "Fechar agora" está marcado.'
        : !lForm.hours.length ? 'sem horário cadastrado, a loja fica sempre ABERTA.'
        : dentro ? 'dentro do horário, a loja está ABERTA.'
        : 'fora do horário cadastrado, o cardápio mostra a loja FECHADA.') +
      (lForm.hours.length ? ' Lembre de salvar a loja depois de mudar os horários.' : '');
  }
  $('lClosed').addEventListener('change', renderHoursNow);
  // horários: ficam fechados para a tela não ficar enorme; a setinha abre e fecha
  $('lHorasVer').addEventListener('click', () => {
    const abrir = $('lHorasCorpo').hidden;
    $('lHorasCorpo').hidden = !abrir;
    $('lHorasVer').setAttribute('aria-expanded', String(abrir));
    $('lHorasVerTxt').textContent = abrir ? 'Esconder os horários' : 'Ver e mudar os horários';
  });
  $('lHoursBox').addEventListener('click', (e) => {
    const add = e.target.closest('[data-hadd]');
    if (add) { lForm.hours.push({ dia: +add.dataset.hadd, abre: '18:00', fecha: '23:00' }); renderHours(); return; }
    const del = e.target.closest('[data-hdel]');
    if (del) { lForm.hours.splice(+del.dataset.hdel, 1); renderHours(); return; }
    if (e.target.id === 'hCopy') {
      const seg = lForm.hours.filter((h) => +h.dia === 1);
      if (!seg.length) { toast('Cadastre primeiro o horário de segunda', true); return; }
      lForm.hours = [];
      for (let d = 0; d < 7; d++) seg.forEach((h) => lForm.hours.push({ dia: d, abre: h.abre, fecha: h.fecha }));
      renderHours(); toast('Horário de segunda copiado para todos os dias');
    }
  });
  $('lHoursBox').addEventListener('change', (e) => {
    const a = e.target.dataset.hab, f = e.target.dataset.hfe;
    if (a !== undefined) lForm.hours[+a].abre = e.target.value;
    if (f !== undefined) lForm.hours[+f].fecha = e.target.value;
    renderHoursNow();
  });
  // formas de pagamento aceitas nesta loja
  function renderFormasLoja() {
    const ativas = db.formas.filter((f) => f.active !== false);
    $('lFormas').innerHTML = '<span class="head">Forma</span><span class="head">Na loja</span><span class="head">Delivery</span>' + ativas.map((f) => {
      const v = lForm.formas[f.id] || {};
      return `<span>${esc(f.name)}</span>
        <label><input type="checkbox" data-fl="${f.id}" ${v.loja ? 'checked' : ''}><span class="sr-only">${esc(f.name)} na loja</span></label>
        <label><input type="checkbox" data-fd="${f.id}" ${v.delivery ? 'checked' : ''}><span class="sr-only">${esc(f.name)} no delivery</span></label>`;
    }).join('');
  }
  $('lFormas').addEventListener('change', (e) => {
    const id = e.target.dataset.fl || e.target.dataset.fd;
    if (!id) return;
    const v = lForm.formas[id] || (lForm.formas[id] = { loja: false, delivery: false });
    if (e.target.dataset.fl) v.loja = e.target.checked; else v.delivery = e.target.checked;
  });
  // entrega
  // ================= ENTREGA =================
  const ENT_INFO = {
    bairro: 'O cliente digita o CEP e a taxa vem do bairro dele. É o jeito mais preciso: não depende de localização por mapa.',
    distancia: 'A taxa é calculada pela distância em linha reta, do ponto da loja até o CEP do cliente. A localização do CEP é aproximada: se a taxa sair errada, prefira cobrar por bairro.',
    gratis: 'O cliente informa o endereço normalmente e não paga taxa de entrega.',
    retirada: 'O cliente não informa endereço e não paga taxa: ele manda o motoboy dele buscar o pedido na loja. No Painel de atendimento o pedido aparece como RETIRADA.'
  };
  const normB = (s) => ' ' + String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const ABREV_B = [[' jd ', ' jardim '], [' jdm ', ' jardim '], [' pq ', ' parque '], [' vl ', ' vila '], [' v ', ' vila '], [' sta ', ' santa '], [' sto ', ' santo '],
    [' res ', ' residencial '], [' cj ', ' conjunto '], [' conj ', ' conjunto '], [' chac ', ' chacara '], [' cid ', ' cidade '], [' n sra ', ' nossa senhora ']];
  const chaveB = (s) => { let t = normB(s); ABREV_B.forEach(([a, b]) => { if (a !== b) for (let i = 0; i < 20 && t.includes(a); i++) t = t.replace(a, b); }); return t.trim(); };
  const kmTxt = (n) => String(Math.round(Number(n) * 10) / 10).replace('.', ',') + ' km';
  function renderEntrega() {
    const por = $('lEntregaPor').value;
    const ok013 = !!lForm.bairrosOk;
    // 020: sem "Faz entrega", somem a forma de cobrar, o mapa, as faixas e os bairros
    const semEntrega = !!lForm.retiraOk && !$('lAtDel').checked;
    $('lEntregaPor').closest('label').hidden = semEntrega;
    $('lMinRetiradaBox').hidden = !lForm.retiraOk || !$('lFazRetirada').checked || !$('lAtDel').checked;
    $('lEntregaInfo').hidden = semEntrega;
    $('lEntregaInfo').textContent = ENT_INFO[por] || '';
    $('lEntAviso').hidden = ok013 || !['gratis', 'retirada'].includes(por);
    const comMapa = !semEntrega && (por === 'bairro' || por === 'distancia');
    $('lLocalBox').hidden = !comMapa;
    $('lFaixasBox').hidden = !comMapa;
    $('lFaixasBox').classList.toggle('dentro', por === 'bairro');
    $('lFaixasT').textContent = por === 'distancia' ? 'Faixas de distância (cobradas)' : 'Preço por distância';
    $('lFaixasHelp').textContent = por === 'distancia'
      ? 'A taxa cobrada é a da primeira faixa que cobre a distância. Passou da maior faixa, a loja não entrega. A distância é em linha reta (vista de cima), não pelo caminho das ruas: o percurso do motoboy costuma ser maior.'
      : 'Os bairros encontrados recebem a taxa da faixa da distância deles. Depois você pode mudar a taxa de um bairro na lista. A distância é em linha reta (vista de cima), não pelo caminho das ruas.';
    // por bairro, o preço por distância fica dentro de "Localizar bairros próximos"
    if (por === 'bairro') $('locFaixasSlot').appendChild($('lFaixasBox'));
    else $('lLocalBox').after($('lFaixasBox'));
    $('lBairrosBox').hidden = semEntrega || por !== 'bairro';
    $('lCombinar').checked = !!lForm.combinar; $('lCombinar').disabled = !ok013;
    renderBairros(); renderFaixas();
    if (comMapa) mapaLoja();
  }
  function renderFaixas() {
    $('lFaixas').innerHTML = lForm.faixas.length ? lForm.faixas.map((f, i) => `
      <li class="citem"><span class="cname"><strong>Até ${esc(f.km)} km</strong></span>
        <input class="promo" data-ftx="${i}" inputmode="numeric" value="${esc(f.taxa)}" aria-label="Taxa até ${esc(f.km)} km">
        <button type="button" class="x" data-fdel="${i}" aria-label="Tirar faixa até ${esc(f.km)} km">${xSvg}</button></li>`).join('')
      : `<li class="empty">${$('lEntregaPor').value === 'distancia' ? 'Nenhuma faixa cadastrada. Sem faixa, o cliente não consegue pedir delivery.' : 'Nenhuma faixa. Sem faixas, os bairros localizados vêm sem taxa sugerida.'}</li>`;
  }
  // bairros cadastrados agrupados por faixa de distância (0 a 3 km, 3 a 5 km...): cada grupo fica fechado
  // mostrando quantos bairros e a taxa; abre num toque. Buscando um nome, os grupos com resultado abrem sozinhos.
  const bgAbertos = new Set();
  function grupoBairro(b) {
    const fx = lForm.faixas.map((f) => dec(f.km)).filter((k) => k > 0).sort((x, y) => x - y);
    if (b.dist == null || b.dist === '' || isNaN(Number(b.dist))) return { k: 'zz', t: 'Cadastrados à mão (sem distância)' };
    const d = Number(b.dist);
    if (!fx.length) {   // sem faixas cadastradas: agrupa pela taxa (cada busca "de X a Y km" costuma vir com uma taxa)
      const t = dec(b.taxa);
      return isNaN(t) ? { k: 'x', t: 'Sem taxa' } : { k: 't' + String(Math.round(t * 100)).padStart(8, '0'), t: 'Taxa ' + money(t) };
    }
    const i = fx.findIndex((k) => d <= k);
    if (i < 0) return { k: 'y', t: 'Acima de ' + kmTxt(fx[fx.length - 1]) };
    return { k: 'f' + String(i).padStart(3, '0'), t: (i ? 'De ' + kmTxt(fx[i - 1]).replace(' km', '') + ' a ' : 'De 0 a ') + kmTxt(fx[i]) };
  }
  function linhaBairro(b, i, ok013) {
    return `
      <li class="citem brow ${b.ativo === false ? 'off' : ''}"><span class="cname"><strong>${esc(b.bairro)}</strong><small>${esc(b.cidade || '')}${b.dist != null && b.dist !== '' ? (b.cidade ? ' · ' : '') + '~' + kmTxt(b.dist) : ''}</small>
          ${(b.nomes || []).map((n) => `<span class="b-alias">também: ${esc(n.nome)} <button type="button" data-adel="${n.id}" data-ai="${i}" aria-label="Tirar o nome alternativo ${esc(n.nome)}">×</button></span>`).join('')}</span>
        <label class="mini-toggle"><input type="checkbox" data-bat="${i}" ${b.ativo !== false ? 'checked' : ''}> atende</label>
        <label class="b-campo">Taxa<input class="promo" data-btx="${i}" inputmode="numeric" value="${esc(b.taxa)}" aria-label="Taxa de entrega para ${esc(b.bairro)}"></label>
        ${ok013 ? `<label class="b-campo">Tempo (min)<input data-btp="${i}" inputmode="numeric" value="${esc(b.tempo || '')}" placeholder="—" aria-label="Tempo previsto em minutos para ${esc(b.bairro)}"></label>
        <label class="b-campo">Mínimo<input class="promo" data-bmn="${i}" inputmode="numeric" value="${esc(b.minimo || '')}" placeholder="—" aria-label="Pedido mínimo para ${esc(b.bairro)}"></label>` : ''}
        <button type="button" class="x" data-bdel="${i}" aria-label="Tirar bairro ${esc(b.bairro)}">${xSvg}</button></li>`;
  }
  function faixaKm(lista) {
    const d = lista.filter((b) => b.dist != null && b.dist !== '').map((b) => Number(b.dist)).filter((x) => b_ok(x));
    if (!d.length) return '';
    const mi = Math.min(...d), ma = Math.max(...d);
    return ' · ' + (mi === ma ? '~' + kmTxt(ma) : 'de ' + kmTxt(mi).replace(' km', '') + ' a ' + kmTxt(ma));
  }
  const b_ok = (x) => !isNaN(x) && x >= 0;
  function taxasTxt(lista) {
    const v = [...new Set(lista.map((b) => dec(b.taxa)).filter((x) => !isNaN(x)))].sort((x, y) => x - y);
    if (!v.length) return 'sem taxa';
    return v.length === 1 ? 'taxa ' + money(v[0]) : 'taxas de ' + money(v[0]) + ' a ' + money(v[v.length - 1]);
  }
  function renderBairros() {
    const ok013 = !!lForm.bairrosOk;
    const q = chaveB($('lbBusca').value);
    const vis = lForm.bairros.map((b, i) => [b, i]).filter(([b]) => !q || chaveB(b.bairro).includes(q) || (b.nomes || []).some((n) => chaveB(n.nome).includes(q)));
    $('lbConta').textContent = lForm.bairros.length ? (q ? vis.length + ' de ' : '') + lForm.bairros.length + ' bairro(s) · ' + lForm.bairros.filter((b) => b.ativo !== false).length + ' atendido(s)' : '';
    if (!lForm.bairros.length) { $('lBairros').innerHTML = '<li class="empty">Nenhum bairro cadastrado. Use "Localizar bairros próximos" ou adicione à mão.</li>'; return; }
    if (!vis.length) { $('lBairros').innerHTML = '<li class="empty">Nenhum bairro com esse nome.</li>'; return; }
    const grupos = new Map();
    vis.forEach(([b, i]) => { const g = grupoBairro(b); if (!grupos.has(g.k)) grupos.set(g.k, { ...g, itens: [] }); grupos.get(g.k).itens.push([b, i]); });
    $('lBairros').innerHTML = [...grupos.values()].sort((x, y) => (x.k < y.k ? -1 : 1)).map((g) => {
      const aberto = !!q || bgAbertos.has(g.k);
      const lista = g.itens.map(([b]) => b), at = lista.filter((b) => b.ativo !== false).length;
      return `<li class="bgrp${aberto ? ' aberto' : ''}">
        <button type="button" class="bgrp-cab" data-bgrp="${g.k}" aria-expanded="${aberto}">
          <span class="bgrp-seta" aria-hidden="true">▸</span>
          <span class="bgrp-t"><strong>${esc(g.t)}</strong><small>${lista.length} bairro(s)${at < lista.length ? ' · ' + at + ' atendido(s)' : ''} · ${taxasTxt(lista.filter((b) => b.ativo !== false).length ? lista.filter((b) => b.ativo !== false) : lista)}</small></span>
          <span class="bgrp-ver">${aberto ? 'Esconder' : 'Ver bairros'}</span>
        </button>
        ${aberto && !q ? `<div class="bgrp-tudo"><label class="b-campo">Mudar a taxa de todos deste grupo<input class="promo" data-bgtx="${g.k}" inputmode="numeric" placeholder="ex.: 10,00" aria-label="Nova taxa para todos os bairros de ${esc(g.t)}"></label><button type="button" class="btn-ghost" data-bgok="${g.k}">Aplicar</button></div>` : ''}
        ${aberto ? `<ul class="ings b-lista">${g.itens.map(([b, i]) => linhaBairro(b, i, ok013)).join('')}</ul>` : ''}
      </li>`;
    }).join('');
  }
  $('lBairros').addEventListener('click', (e) => {
    const c = e.target.closest('[data-bgrp]');
    if (c) { const k = c.dataset.bgrp; if (bgAbertos.has(k)) bgAbertos.delete(k); else bgAbertos.add(k); renderBairros(); return; }
    const ok = e.target.closest('[data-bgok]');
    if (ok) {
      const k = ok.dataset.bgok, inp = $('lBairros').querySelector(`[data-bgtx="${k}"]`), v = inp ? inp.value.trim() : '';
      if (!v) { toast('Digite a taxa para o grupo', true); if (inp) inp.focus(); return; }
      const alvo = lForm.bairros.filter((b) => grupoBairro(b).k === k);
      confirma({ titulo: 'Mudar a taxa de ' + alvo.length + ' bairro(s) para R$ ' + v + '?', texto: 'Todos os bairros deste grupo ficam com essa taxa. Vale depois de salvar a loja.', ok: 'Mudar taxas', voltar: 'Voltar' }).then((sim) => {
        if (!sim) return;
        alvo.forEach((b) => { b.taxa = v; });
        renderBairros(); toast('Taxa de ' + alvo.length + ' bairro(s) mudada para R$ ' + v + '. Salve a loja para valer.');
      });
    }
  });
  $('lBairros').addEventListener('input', (e) => { if (e.target.dataset.bgtx !== undefined) e.target.value = maskPrice(e.target.value); });
  $('lEntregaPor').addEventListener('change', renderEntrega);
  // 020: "Faz delivery" (entrega) e "Faz retirada" ligam o link do delivery; o mínimo na retirada fica na entrega
  ['lAtDel', 'lFazRetirada', 'lMinRetirada'].forEach((id) => $(id).addEventListener('change', () => {
    if (lForm.retiraOk) { lForm.fazEntrega = $('lAtDel').checked; lForm.fazRetirada = $('lFazRetirada').checked; }
    lForm.minRetirada = $('lMinRetirada').checked;
    renderEntrega();
  }));
  $('lCombinar').addEventListener('change', () => { lForm.combinar = $('lCombinar').checked; });
  $('lbBusca').addEventListener('input', renderBairros);
  $('lbAdd').addEventListener('click', () => {
    const bairro = $('lbNome').value.trim();
    if (!bairro) { toast('Digite o nome do bairro', true); $('lbNome').focus(); return; }
    const cid = $('lbCidade').value.trim() || lForm.city || '';
    if (lForm.bairros.some((b) => chaveB(b.bairro) === chaveB(bairro) && normB(b.cidade) === normB(cid))) { toast('Esse bairro já está na lista', true); return; }
    lForm.bairros.push({ id: SB.uuid(), bairro, cidade: cid, taxa: $('lbTaxa').value || '0,00', ativo: true, nomes: [] });
    lForm.bairros.sort((a, b) => a.bairro.localeCompare(b.bairro, 'pt-BR'));
    $('lbNome').value = ''; $('lbTaxa').value = '';
    renderBairros(); $('lbNome').focus();
  });
  $('lfAdd').addEventListener('click', () => {
    const km = dec($('lfKm').value);
    if (!(km > 0)) { toast('Digite até quantos km', true); $('lfKm').focus(); return; }
    if (lForm.faixas.some((f) => dec(f.km) === km)) { toast('Já existe faixa até ' + km + ' km', true); return; }
    lForm.faixas.push({ km: String(km).replace('.', ','), taxa: $('lfTaxa').value || '0,00' });
    lForm.faixas.sort((a, b) => dec(a.km) - dec(b.km));
    $('lfKm').value = ''; $('lfTaxa').value = '';
    renderFaixas(); $('lfKm').focus();
  });
  [['lbNome', 'lbAdd'], ['lbCidade', 'lbAdd'], ['lbTaxa', 'lbAdd'], ['lfKm', 'lfAdd'], ['lfTaxa', 'lfAdd']].forEach(([i, b]) => $(i).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $(b).click(); } }));
  ['lBairros', 'lFaixas'].forEach((box) => {
    $(box).addEventListener('input', (e) => {
      const d = e.target.dataset;
      if (d.btx !== undefined) { e.target.value = maskPrice(e.target.value); lForm.bairros[+d.btx].taxa = e.target.value; }
      if (d.bmn !== undefined) { e.target.value = e.target.value ? maskPrice(e.target.value) : ''; lForm.bairros[+d.bmn].minimo = e.target.value; }
      if (d.btp !== undefined) { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 3); lForm.bairros[+d.btp].tempo = e.target.value; }
      if (d.ftx !== undefined) { e.target.value = maskPrice(e.target.value); lForm.faixas[+d.ftx].taxa = e.target.value; }
    });
    $(box).addEventListener('change', (e) => { if (e.target.dataset.bat !== undefined) { lForm.bairros[+e.target.dataset.bat].ativo = e.target.checked; renderBairros(); } });
    $(box).addEventListener('click', async (e) => {
      const b = e.target.closest('[data-bdel]'); if (b) { lForm.bairros.splice(+b.dataset.bdel, 1); renderBairros(); }
      const f = e.target.closest('[data-fdel]'); if (f) { lForm.faixas.splice(+f.dataset.fdel, 1); renderFaixas(); }
      const a = e.target.closest('[data-adel]');
      if (a) {
        try { await SB.from('entrega_bairro_nomes').delete().eq('id', a.dataset.adel); } catch (ex) { toast(ex.message, true); return; }
        const bb = lForm.bairros[+a.dataset.ai]; bb.nomes = (bb.nomes || []).filter((n) => n.id !== a.dataset.adel);
        toast('Nome alternativo retirado'); renderBairros();
      }
    });
  });

  // ---------- mapa da loja (Leaflet + OpenStreetMap, carregado só quando precisa) ----------
  let leafletP = null, mapa = null, pino = null, camadaLoc = null;
  function leaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (!leafletP) leafletP = new Promise((res, rej) => {
      const sc = document.createElement('script');
      sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
      sc.onload = () => res(window.L); sc.onerror = () => { leafletP = null; rej(new Error('mapa indisponível')); };
      document.head.appendChild(sc);
    });
    return leafletP;
  }
  function pontoLoja() {
    const lat = dec($('lLat').value), lng = dec($('lLng').value);
    return $('lLat').value.trim() && $('lLng').value.trim() && !isNaN(lat) && !isNaN(lng) ? [lat, lng] : null;
  }
  async function mapaLoja() {
    let L;
    try { L = await leaflet(); } catch (e) { $('lMapaLoja').hidden = true; $('lLatLngBox').hidden = false; return; }
    $('lMapaLoja').hidden = false; $('lLatLngBox').hidden = true;
    const p = pontoLoja(), centro = p || [-23.5505, -46.6333], zoom = p ? 16 : 11;
    if (!mapa) {
      mapa = L.map('lMapaLoja', { scrollWheelZoom: false }).setView(centro, zoom);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; colaboradores do OpenStreetMap' }).addTo(mapa);
      pino = L.marker(centro, { draggable: true, title: 'Loja (arraste até a porta)' }).addTo(mapa);
      const marca = (ll) => { $('lLat').value = ll.lat.toFixed(6); $('lLng').value = ll.lng.toFixed(6); renderMapaLoja(); };
      pino.on('dragend', () => marca(pino.getLatLng()));
      mapa.on('click', (ev) => { pino.setLatLng(ev.latlng); marca(ev.latlng); });
    } else { pino.setLatLng(centro); mapa.setView(centro, zoom); }
    if (camadaLoc) { camadaLoc.remove(); camadaLoc = null; }
    setTimeout(() => mapa.invalidateSize(), 60);
  }
  ['lLat', 'lLng'].forEach((id) => $(id).addEventListener('change', () => { if (pino && pontoLoja()) { pino.setLatLng(pontoLoja()); mapa.setView(pontoLoja(), 16); } }));

  // ---------- localizar bairros próximos (Overpass / OpenStreetMap) ----------
  let achados = [];
  $('locRaio').addEventListener('change', () => { $('locOutroBox').hidden = $('locRaio').value !== 'outro'; });
  function distKm(a, b) {
    const R = 6371, r = (x) => x * Math.PI / 180;
    const dLa = r(b[0] - a[0]), dLo = r(b[1] - a[1]);
    const h = Math.sin(dLa / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function taxaSugerida(km) {
    const f = lForm.faixas.map((x) => ({ km: dec(x.km), taxa: x.taxa })).sort((a, b) => a.km - b.km).find((x) => x.km >= km);
    return f ? f.taxa : '';
  }
  // Base de bairros do IBGE (CNEFE, Censo 2022): arquivos em /bairros/t/<lat>_<lng>.json, quadradinhos de 0,05 grau,
  // com pontos (grade de ~110 m) de cada bairro em milésimos de grau. Bairro entra se tiver algum ponto dentro do raio.
  // Retorna null se não houver base para essa região (aí o portal usa o mapa OpenStreetMap).
  let munisIBGE = null;
  async function bairrosIBGE(p, km) {
    try {
      if (!munisIBGE) { const r = await fetch('/bairros/municipios.json', { cache: 'no-cache' }); munisIBGE = r.ok ? await r.json() : {}; }
      const T = 50, mg = km + 3;   // margem de ~3 km para achar o meio de bairros grandes
      const dLa = mg / 111, dLo = mg / (111 * Math.cos(p[0] * Math.PI / 180));
      const tiles = [];
      for (let a = Math.floor((p[0] - dLa) * 1000 / T); a <= Math.floor((p[0] + dLa) * 1000 / T); a++)
        for (let b = Math.floor((p[1] - dLo) * 1000 / T); b <= Math.floor((p[1] + dLo) * 1000 / T); b++) tiles.push(a + '_' + b);
      if (tiles.length > 400) return null;
      const lidos = await Promise.all(tiles.map((t) => fetch('/bairros/t/' + t + '.json').then((r) => (r.ok && /json/.test(r.headers.get('content-type') || '') ? r.json() : null)).catch(() => null)));
      // o quadradinho da loja precisa estar na base; senão a cidade ainda não foi preparada
      const tl = Math.floor(p[0] * 1000 / T) + '_' + Math.floor(p[1] * 1000 / T);
      if (!lidos[tiles.indexOf(tl)]) return null;
      const docs = lidos.filter(Boolean);
      const cidadeLoja = chaveB(String(lForm.city || '').split('/')[0]);
      const ufLoja = String(lForm.city || '').includes('/') ? '/' + String(lForm.city).split('/').pop().trim() : '';
      const nomesCid = new Set(Object.values(munisIBGE).map((m) => chaveB(m.nome)));
      const acc = new Map();
      docs.forEach((d) => Object.entries(d.m || {}).forEach(([mun, bs]) => Object.entries(bs).forEach(([nome, v]) => {
        const k = chaveB(nome);
        if (!k || k.length < 3 || /^[0-9 ]+$/.test(k) || nomesCid.has(k)) return;   // "0", nome da própria cidade: não é bairro
        if (/^(rua|avenida|av|travessa|tv|viela|estrada|rodovia|alameda|praca|largo) /.test(k)) return;   // nome de rua no lugar do bairro
        const cid = (munisIBGE[mun] && munisIBGE[mun].nome) || '';
        const outra = cid && chaveB(cid) !== cidadeLoja ? cid : '';
        const chave = (outra ? mun : 'L') + '|' + k;
        let o = acc.get(chave);
        if (o && nome.length > o.nome.length) o.nome = nome;   // "Jd Elisa" e "Jardim Elisa": fica o nome por extenso
        if (!o) { o = { nome, k, outra, cidade: outra ? cid + ufLoja : (lForm.city || ''), n: 0, sla: 0, slo: 0, perto: Infinity, rn: 0, rla: 0, rlo: 0 }; acc.set(chave, o); }
        for (let i = 0; i < v.length; i += 2) {
          const pt = [v[i] / 1000, v[i + 1] / 1000], d = distKm(p, pt);
          o.n++; o.sla += pt[0]; o.slo += pt[1];
          if (d < o.perto) o.perto = d;
          if (d <= km + 0.08) { o.rn++; o.rla += pt[0]; o.rlo += pt[1]; }
        }
      })));
      const out = [];
      acc.forEach((o, chave) => {
        if (o.n < 3) return;   // nome que aparece em 1 ou 2 pontos só (erro de digitação no censo)
        const meio = [o.sla / o.n, o.slo / o.n];
        out.push({ chave, k: o.k, nome: o.nome, outra: o.outra, cidade: o.cidade, noRaio: o.rn > 0,
          dist: Math.max(o.perto, distKm(p, meio)), centro: o.rn ? [o.rla / o.rn, o.rlo / o.rn] : meio, parcial: false });
      });
      return out.length ? out : null;
    } catch (e) { return null; }
  }
  $('locTaxa').addEventListener('input', (e) => { e.target.value = maskPrice(e.target.value); });
  $('locBuscar').addEventListener('click', async () => {
    const p = pontoLoja();
    if (!p) { toast('Localize primeiro a loja no mapa (pelo endereço)', true); $('lEndBusca').focus(); return; }
    const km = $('locRaio').value === 'outro' ? dec($('locOutro').value) : Number($('locRaio').value);
    if (!(km > 0 && km <= 30)) { toast('Informe um raio entre 0,5 e 30 km', true); $('locOutro').focus(); return; }
    const de = Number($('locDe').value || 0);
    if (de >= km) { toast('O "De" precisa ser menor que o "Até" (ex.: de 3 até 5 km)', true); $('locDe').focus(); return; }
    const r = Math.round(km * 1000), at = `(around:${r},${p[0]},${p[1]})`;
    // o que o mapa (OpenStreetMap) chama de bairro: pontos e áreas de bairro/vila/localidade e divisões da cidade.
    // (Loteamentos "landuse" ficaram de fora: no teste real trouxeram dezenas de vielas e condomínios que não são bairro do CEP.)
    const PL = '^(suburb|neighbourhood|quarter|hamlet|locality|village)$';
    const q = `[out:json][timeout:25];(node["place"~"${PL}"]${at};way["place"~"${PL}"]${at};relation["place"~"${PL}"]${at};relation["boundary"="administrative"]["admin_level"~"^(8|9|10)$"]${at};);out center tags;`;
    const taxaRaio = $('locTaxa').value.trim();
    const bt = $('locBuscar'); bt.disabled = true; bt.textContent = 'Buscando…';
    $('locMsg').textContent = 'Buscando bairros ' + (de ? 'de ' + kmTxt(de) + ' até ' : 'em até ') + kmTxt(km) + ' da loja… pode levar alguns segundos.';
    // o servidor gratuito principal às vezes fica fora: tenta os outros (alguns só trazem pontos de bairro)
    const soPontos = `[out:json][timeout:25];(node["place"~"${PL}"]${at};);out center tags;`;
    const MAILRU = 'https://maps.mail.ru/osm/tools/overpass/api/interpreter';
    const SERV = [['https://overpass-api.de/api/interpreter', q], [MAILRU, q], [MAILRU, q, 4000],
      ['https://overpass.private.coffee/api/interpreter', soPontos], ['https://overpass.kumi.systems/api/interpreter', soPontos]];
    const consulta = async (url, dados, ms) => {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms);
      try {
        const resp = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: dados }), signal: ctl.signal });
        const t = resp.ok ? await resp.text() : '';
        const x = t.trim().startsWith('{') ? JSON.parse(t) : null;
        return x && Array.isArray(x.elements) && !(x.remark && /error/i.test(x.remark)) ? x : null;
      } catch (e) { return null; } finally { clearTimeout(tm); }
    };
    // 1º: base de bairros do IBGE (Censo 2022) publicada junto com o site; se a cidade ainda não tiver base, usa o mapa
    const ib = await bairrosIBGE(p, km);
    let j = null;
    if (!ib) for (let n = 0; n < SERV.length && !j; n++) {
      if (n) $('locMsg').textContent = 'O servidor de mapas não respondeu. Tentando de novo (' + (n + 1) + ' de ' + SERV.length + ')…';
      if (SERV[n][2]) await new Promise((ok) => setTimeout(ok, SERV[n][2]));   // servidor ocupado: espera um pouco e tenta outra vez
      j = await consulta(SERV[n][0], SERV[n][1], 30000);
    }

    bt.disabled = false; bt.textContent = 'Buscar bairros';
    if (!ib && !j) { $('locMsg').textContent = 'Não foi possível buscar agora (o serviço gratuito pode estar ocupado). Tente de novo em alguns minutos ou cadastre os bairros à mão.'; return; }
    const cad = new Set(lForm.bairros.map((b) => chaveB(b.bairro)));
    // municípios que o raio alcança (admin_level 8): servem para apontar bairro de outra cidade
    const cidadeLoja = chaveB(String(lForm.city || '').split('/')[0]);
    const outrasCidades = ib ? [] : (j.elements || []).filter((el) => el.tags && el.tags.admin_level === '8' && el.tags.name)
      .map((el) => el.tags.name).filter((n) => chaveB(n) !== cidadeLoja);
    const porNome = new Map();
    if (ib) ib.forEach((v) => porNome.set(v.chave, v));
    else (j.elements || []).forEach((el) => {
      if (el.tags && el.tags.admin_level === '8') return;   // a cidade inteira não é bairro
      if (el.tags && el.tags.landuse && !el.tags.place && !el.tags.boundary) return;      // área residencial/condomínio não é bairro
      const nome = el.tags && (el.tags.name || el.tags['name:pt']); if (!nome) return;
      const c = el.type === 'node' ? [el.lat, el.lon] : el.center ? [el.center.lat, el.center.lon] : null; if (!c) return;
      const d = distKm(p, c);
      const k = chaveB(nome);
      const atual = porNome.get(k);
      if (!atual || d < atual.dist) porNome.set(k, { nome, dist: d, centro: c, parcial: el.type !== 'node' && d > km, cidade: (el.tags['addr:city'] || el.tags['is_in:city'] || '') });
    });
    // o bairro da própria loja (do endereço cadastrado) sempre entra, mesmo que o mapa não traga ou o centro dele fique longe
    const bLoja = String(lForm.hood || '').trim();
    if (bLoja && !de) { const kl = ib ? 'L|' + chaveB(bLoja) : chaveB(bLoja); const ja = porNome.get(kl); porNome.set(kl, { ...(ja || {}), nome: ja ? ja.nome : bLoja, dist: 0, parcial: false, daLoja: true, cidade: (ja && ja.cidade) || '' }); }
    // só entra bairro cujo centro fica dentro do raio (com folga de 300 m); bairro grande que só encosta no raio fica de fora
    const FOLGA = 0.3;
    const longe = ib ? 0 : [...porNome.values()].filter((v) => v.dist > km + FOLGA).length;
    // faixa: de X até Y km (a folga fica no fim da faixa; quem está na divisa entra na primeira busca)
    const perto = de ? [...porNome.values()].filter((v) => !v.daLoja && v.dist <= de).length : 0;
    achados = [...porNome.entries()].filter(([, v]) => v.daLoja || (v.dist > de && (ib ? v.noRaio : v.dist <= km + FOLGA))).map(([kk, v]) => {
      const k = v.k || (ib ? kk.split('|').pop() : kk);
      const outra = ib ? (v.outra || '') : outrasCidades.find((c) => chaveB(v.nome).includes(chaveB(c)) || (v.cidade && chaveB(v.cidade) === chaveB(c)));
      const t = taxaRaio || taxaSugerida(v.dist);
      return { ...v, k, ja: cad.has(k), outra: outra || '', taxa: t, sel: !cad.has(k) && !!t, parcial: false, alem: v.dist > km, parte: !!(ib && v.dist > km),
        cidade: outra ? outra + (String(lForm.city || '').includes('/') ? '/' + String(lForm.city).split('/').pop().trim() : '') : v.cidade || lForm.city || '' };
    }).sort((a, b) => a.dist - b.dist);
    if (!achados.length) { $('locRes').hidden = true; $('locMsg').textContent = 'Nenhum bairro encontrado nesse raio' + (ib ? '' : ' no OpenStreetMap') + '. Tente um raio maior ou cadastre à mão.'; return; }
    const marc = achados.filter((a) => a.sel).length, fora = achados.filter((a) => !a.ja && !a.taxa).length;
    $('locMsg').textContent = achados.length + ' bairro(s) encontrado(s)' + (ib ? ' (base de endereços do IBGE, Censo 2022)' : ' (mapa OpenStreetMap)') + '. ' + (ib && achados.some((a) => a.parte) ? 'Bairros grandes que só têm uma parte dentro do raio vieram com a taxa pela distância do meio do bairro. ' : '') + (perto ? perto + ' bairro(s) a menos de ' + kmTxt(de) + ' ficaram de fora (são da faixa anterior). ' : '') + (longe ? longe + ' bairro(s) grande(s) que só encostam no raio ficaram de fora. ' : '') + (achados.some((a) => a.outra) ? 'Alguns são de outra cidade (' + [...new Set(achados.filter((a) => a.outra).map((a) => a.outra))].join(', ') + '): estão no raio e vieram marcados, desmarque se não atender. ' : '') + (marc ? marc + ' já marcado(s) com a taxa ' + (taxaRaio ? 'de R$ ' + taxaRaio : 'da faixa') + ': é só salvar a loja. ' : '') + (fora ? fora + ' fica(m) fora das suas faixas e não foram marcados. ' : '') + 'Desmarque os que a loja não atende.';
    $('locRes').hidden = false; $('locFiltro').value = '';
    renderAchados();
    // mostra no mapa
    try {
      const L = await leaflet();
      if (camadaLoc) camadaLoc.remove();
      camadaLoc = L.layerGroup([L.circle(p, { radius: r, color: '#1D4ED8', weight: 1, fillOpacity: 0.06 })]
        .concat(achados.map((a) => L.circleMarker(a.centro, { radius: 5, color: a.ja ? '#16A34A' : '#F59E0B' }).bindTooltip(a.nome)))).addTo(mapa);
      mapa.fitBounds(L.circle(p, { radius: r }).addTo(mapa).getBounds()); 
    } catch (e) { /* sem mapa */ }
  });
  // procurar dentro dos resultados (lista grande): "marcar todos" vale só para o que está aparecendo
  const visivelLoc = (a) => { const q = chaveB($('locFiltro').value); return !q || chaveB(a.nome).includes(q); };
  function marcaTodosLoc() { const livres = achados.filter((a) => !a.ja && visivelLoc(a)); $('locTodos').checked = livres.length > 0 && livres.every((a) => a.sel); }
  function filtrarLoc() {
    let n = 0;
    $('locList').querySelectorAll('li[data-li]').forEach((li) => { const v = visivelLoc(achados[+li.dataset.li]); li.hidden = !v; if (v) n++; });
    const q = $('locFiltro').value.trim();
    $('locFiltroInfo').hidden = !q; $('locFiltroInfo').textContent = q ? (n ? n + ' de ' + achados.length + ' bairro(s)' : 'Nenhum bairro com esse nome nos resultados.') : '';
    marcaTodosLoc();
  }
  $('locFiltro').addEventListener('input', filtrarLoc);
  function renderAchados() {
    $('locList').innerHTML = achados.map((a, i) => `<li data-li="${i}" class="${a.ja ? 'ja' : ''}">
      <label class="loc-chk"><input type="checkbox" data-loc="${i}" ${a.sel ? 'checked' : ''} ${a.ja ? 'disabled' : ''} aria-label="Atender ${esc(a.nome)}"></label>
      <span class="loc-n"><strong>${esc(a.nome)}</strong><small>${a.outra ? '<b class="loc-outra">' + esc(a.cidade) + ' (outra cidade)</b>' : esc(a.cidade)}${a.daLoja ? '' : ' · ~' + kmTxt(a.dist)}${a.daLoja ? ' · bairro da loja' : a.parte ? ' · só uma parte fica no raio' : a.alem ? ' · um pouco além do raio' : ''}${a.ja ? ' · já cadastrado' : ''}</small></span>
      ${a.ja ? '' : `<label class="b-campo">Taxa<input class="promo" data-loctx="${i}" inputmode="numeric" value="${esc(a.taxa)}" placeholder="${a.taxa ? '' : 'fora das faixas'}"></label>`}
    </li>`).join('');
    filtrarLoc();
  }
  $('locList').addEventListener('change', (e) => { const i = e.target.dataset.loc; if (i !== undefined) { achados[+i].sel = e.target.checked; marcaTodosLoc(); } });
  $('locList').addEventListener('input', (e) => { const i = e.target.dataset.loctx; if (i !== undefined) { e.target.value = maskPrice(e.target.value); achados[+i].taxa = e.target.value; if (e.target.value && !achados[+i].sel) { achados[+i].sel = true; const c = $('locList').querySelector(`[data-loc="${i}"]`); if (c) c.checked = true; } } });
  $('locTodos').addEventListener('change', () => { achados.forEach((a) => { if (!a.ja && visivelLoc(a)) a.sel = $('locTodos').checked; }); renderAchados(); });
  // bairros marcados na busca entram na lista (pelo botão ou ao salvar a loja)
  function incluirAchados(silencioso) {
    const sel = achados.filter((a) => a.sel && !a.ja);
    if (!sel.length) { if (!silencioso) toast('Marque os bairros que a loja atende', true); return true; }
    const semTaxa = sel.filter((a) => !a.taxa);
    if (semTaxa.length) { toast('Informe a taxa de: ' + semTaxa.map((a) => a.nome).join(', '), true); return false; }
    sel.forEach((a) => { lForm.bairros.push({ id: SB.uuid(), bairro: a.nome, cidade: a.cidade, taxa: a.taxa, ativo: true, dist: Math.round(a.dist * 100) / 100, nomes: [] }); a.ja = true; a.sel = false; });
    lForm.bairros.sort((x, y) => x.bairro.localeCompare(y.bairro, 'pt-BR'));
    renderAchados(); renderBairros();
    if (!silencioso) toast(sel.length + ' bairro(s) adicionado(s) à lista. Salve a loja para valer.');
    return true;
  }
  $('locCadastrar').addEventListener('click', () => incluirAchados(false));

  // ---------- bairros procurados e não atendidos ----------
  let naoAt = [];
  async function carregarNaoAt() {
    $('lNaoAtBox').hidden = true;
    if (!lForm.bairrosOk || !lEditing) return;
    try { naoAt = await SB.from('bairros_procurados').select('*').eq('loja_id', lEditing).eq('resolvido', false).order('vezes', { ascending: false }); } catch (e) { return; }
    renderNaoAt();
  }
  function renderNaoAt() {
    $('lNaoAtBox').hidden = !naoAt.length;
    const salvo = db.stores.find((x) => x.id === lEditing) || { bairros: [] };
    const opts = (salvo.bairros || []).map((b) => `<option value="${b.id}">${esc(b.bairro)}${b.cidade ? ' · ' + esc(b.cidade) : ''}</option>`).join('');
    $('lNaoAt').innerHTML = naoAt.map((n, i) => `<li>
      <span class="loc-n"><strong>${esc(n.bairro)}</strong><small>${esc([n.cidade_uf, n.cep ? 'CEP ' + n.cep.replace(/^(\d{5})(\d{3})$/, '$1-$2') : ''].filter(Boolean).join(' · '))} · ${n.vezes} ${n.vezes === 1 ? 'vez' : 'vezes'} · última em ${new Date(n.ultima_em).toLocaleDateString('pt-BR')}</small></span>
      <span class="nao-acoes">
        ${opts ? `<label class="b-campo">É o mesmo que<select data-nmesmo="${i}"><option value="">Escolha…</option>${opts}</select></label><button type="button" class="btn-ghost small" data-nligar="${i}">Ligar</button>` : ''}
        <label class="b-campo">Taxa<input class="promo" data-ntx="${i}" inputmode="numeric" placeholder="R$"></label><button type="button" class="btn-ghost small" data-natender="${i}">Atender</button>
        <button type="button" class="linkish small" data-nign="${i}">Ignorar</button>
      </span></li>`).join('');
  }
  async function resolverNaoAt(i) {
    try { await SB.from('bairros_procurados').update({ resolvido: true }).eq('id', naoAt[i].id); } catch (e) { toast(e.message, true); return false; }
    naoAt.splice(i, 1); renderNaoAt(); return true;
  }
  $('lNaoAt').addEventListener('input', (e) => { if (e.target.dataset.ntx !== undefined) e.target.value = maskPrice(e.target.value); });
  $('lNaoAt').addEventListener('click', async (e) => {
    const lig = e.target.closest('[data-nligar]'), at = e.target.closest('[data-natender]'), ig = e.target.closest('[data-nign]');
    if (lig) {
      const i = +lig.dataset.nligar, n = naoAt[i];
      const bid = $('lNaoAt').querySelector(`[data-nmesmo="${i}"]`).value;
      if (!bid) { toast('Escolha o bairro cadastrado', true); return; }
      let row;
      try { [row] = await SB.from('entrega_bairro_nomes').insert({ loja_id: lEditing, bairro_id: bid, nome: n.bairro }); } catch (ex) { toast(ex.message, true); return; }
      [lForm.bairros, (db.stores.find((x) => x.id === lEditing) || { bairros: [] }).bairros].forEach((lista) => {
        const b = (lista || []).find((x) => x.id === bid); if (b) b.nomes = (b.nomes || []).concat([{ id: row ? row.id : '', nome: n.bairro }]);
      });
      await resolverNaoAt(i); renderBairros();
      toast('"' + n.bairro + '" agora é reconhecido como nome alternativo.');
    }
    if (at) {
      const i = +at.dataset.natender, n = naoAt[i];
      const tx = $('lNaoAt').querySelector(`[data-ntx="${i}"]`).value;
      if (!tx) { toast('Informe a taxa para esse bairro', true); return; }
      if (!lForm.bairros.some((b) => chaveB(b.bairro) === chaveB(n.bairro))) lForm.bairros.push({ id: SB.uuid(), bairro: n.bairro, cidade: n.cidade_uf || lForm.city || '', taxa: tx, ativo: true, nomes: [] });
      lForm.bairros.sort((x, y) => x.bairro.localeCompare(y.bairro, 'pt-BR'));
      await resolverNaoAt(i); renderBairros();
      toast(n.bairro + ' adicionado. Salve a loja para valer.');
    }
    if (ig) { const i = +ig.dataset.nign; if (await resolverNaoAt(i)) toast('Ignorado'); }
  });
  const mapaUrl = (lat, lng) => 'https://www.google.com/maps?q=' + lat + ',' + lng;
  function renderMapaLoja() {
    const lat = dec($('lLat').value), lng = dec($('lLng').value);
    const ok = lat !== null && lng !== null && !isNaN(lat) && !isNaN(lng) && $('lLat').value.trim() !== '' && $('lLng').value.trim() !== '';
    $('lMapa').hidden = !ok;
    if (ok) $('lMapa').href = mapaUrl(lat, lng);
  }
  ['lLat', 'lLng'].forEach((id) => $(id).addEventListener('input', renderMapaLoja));
  // ---------- localizar a loja pelo endereço completo (OpenStreetMap / Nominatim) ----------
  function enderecoLoja() {
    const cid = ($('lCity').value || '').replace(/\s*\/\s*/, ' - ');
    return [[$('lStreet').value.trim(), $('lNum').value.trim()].filter(Boolean).join(', '), $('lHood').value.trim(), cid.trim(), $('lCep').value.trim()].filter(Boolean).join(', ');
  }
  let endAchados = [];
  function usarPonto(r) {
    $('lLat').value = r.lat.toFixed(6); $('lLng').value = r.lng.toFixed(6);
    renderMapaLoja(); mapaLoja();
    $('lEndRes').hidden = true;
    $('lEndMsg').className = 'end-msg ' + (r.casa ? 'ok' : 'aviso');
    $('lEndMsg').textContent = (r.casa ? 'Achamos o número da loja (' + r.nome + ').' : 'Achamos a rua (' + r.nome + '), mas o mapa gratuito não tem o número: o alfinete ficou num ponto da rua. Arraste até a porta da loja.') + ' O endereço cadastrado da loja não muda: só a posição no mapa.';
  }
  $('lEndBuscar').addEventListener('click', async () => {
    const q = $('lEndBusca').value.trim() || enderecoLoja();
    if (!q || q.length < 8) { toast('Digite o endereço completo da loja', true); $('lEndBusca').focus(); return; }
    $('lEndBusca').value = q;
    const b = $('lEndBuscar'); b.disabled = true; b.textContent = 'Procurando…';
    $('lEndMsg').className = 'end-msg'; $('lEndMsg').textContent = 'Procurando o endereço…';
    // várias tentativas, da mais precisa para a mais aberta (o OpenStreetMap exige que todas as palavras batam;
    // bairro e CEP muitas vezes estão com outro nome ou nem estão lá, então saem das tentativas seguintes)
    const expande = (t) => t.replace(/\bR\.\s*/gi, 'Rua ').replace(/\bAv\.?\s+/gi, 'Avenida ').replace(/\bTv\.?\s+/gi, 'Travessa ').replace(/\bEstr\.?\s+/gi, 'Estrada ').replace(/\bPça\.?\s+|\bPc\.?\s+/gi, 'Praça ');
    const cidUf = ($('lCity').value || '').split('/').map((x) => x.trim());
    const rua = expande($('lStreet').value.trim()), num = $('lNum').value.trim();
    const texto = expande(q).replace(/\b\d{5}-?\d{3}\b/g, '').replace(/\s+-\s+/g, ', ').replace(/,\s*,/g, ',').replace(/[,\s]+$/, '').trim();
    const partes = texto.split(',').map((x) => x.trim()).filter(Boolean);
    const tentativas = [];
    if (rua && cidUf[0]) {
      if (num) tentativas.push({ street: num + ' ' + rua, city: cidUf[0], state: cidUf[1] || '' });
      tentativas.push({ street: rua, city: cidUf[0], state: cidUf[1] || '' });
    }
    tentativas.push({ q: texto });
    // sem número e sem bairro: rua + cidade + UF
    if (partes.length >= 3) tentativas.push({ q: [partes[0]].concat(partes.slice(-2)).join(', ') });
    let j = null, usada = null;
    for (let t = 0; t < tentativas.length; t++) {
      if (t) await new Promise((r) => setTimeout(r, 1100));   // regra do serviço: 1 consulta por segundo
      const prm = Object.assign({ format: 'jsonv2', countrycodes: 'br', limit: '5', addressdetails: '1' }, tentativas[t]);
      Object.keys(prm).forEach((k) => { if (prm[k] === '') delete prm[k]; });
      try {
        const r = await fetch('https://nominatim.openstreetmap.org/search?' + new URLSearchParams(prm), { headers: { Accept: 'application/json' } });
        j = r.ok ? await r.json() : null;
      } catch (e) { j = null; }
      if (!j) break;
      if (j.length) { usada = t; break; }
    }
    // último recurso: o ponto do CEP (aproximado)
    let peloCep = null;
    if (j && !j.length && digits($('lCep').value).length === 8 && window.GeoCep) {
      const g = await GeoCep.local(digits($('lCep').value), { rua, cidade: cidUf[0], uf: cidUf[1] });
      if (g) peloCep = { lat: g.lat, lng: g.lng, nome: 'ponto aproximado do CEP ' + $('lCep').value, casa: false, cep: true };
    }
    b.disabled = false; b.textContent = 'Localizar no mapa';
    if (!j && !peloCep) { $('lEndMsg').className = 'end-msg erro'; $('lEndMsg').textContent = 'Não foi possível procurar agora (o serviço gratuito pode estar ocupado). Tente de novo em alguns segundos, ou clique no mapa no lugar da loja.'; return; }
    endAchados = (j || []).filter((x) => isFinite(+x.lat) && isFinite(+x.lon)).map((x) => ({
      // mostra só rua e cidade: bairro e CEP do OpenStreetMap costumam ser diferentes dos Correios e confundem
      lat: +x.lat, lng: +x.lon,
      nome: x.address && (x.address.road || x.address.pedestrian) ? [x.address.road || x.address.pedestrian, x.address.house_number, x.address.city || x.address.town || x.address.village, x.address['ISO3166-2-lvl4'] ? x.address['ISO3166-2-lvl4'].replace('BR-', '') : ''].filter(Boolean).join(', ') : x.display_name,
      casa: !!(x.address && x.address.house_number) || x.type === 'house' || x.addresstype === 'building'
    }));
    if (!endAchados.length && peloCep) {
      usarPonto(peloCep);
      $('lEndMsg').className = 'end-msg aviso';
      $('lEndMsg').textContent = 'O endereço não está no OpenStreetMap, então usamos o ' + peloCep.nome + '. Ele pode ficar longe da loja: clique no mapa no lugar certo ou arraste o alfinete até a porta.';
      return;
    }
    if (!endAchados.length) {
      $('lEndMsg').className = 'end-msg erro';
      $('lEndMsg').textContent = 'Esse endereço não está no OpenStreetMap (o mapa gratuito não tem todas as ruas). Clique no mapa no lugar da loja, ou arraste o alfinete até lá; use o "+" para aproximar.';
      $('lEndRes').hidden = true; return;
    }
    if (endAchados.length === 1) { usarPonto(endAchados[0]); return; }
    $('lEndMsg').className = 'end-msg'; $('lEndMsg').textContent = 'Achamos mais de um lugar. Escolha o certo:';
    $('lEndRes').hidden = false;
    $('lEndRes').innerHTML = endAchados.map((r, i) => `<li><button type="button" data-end="${i}">${esc(r.nome)}${r.casa ? ' <span class="end-tag">número exato</span>' : ''}</button></li>`).join('');
  });
  $('lEndBusca').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('lEndBuscar').click(); } });
  $('lEndRes').addEventListener('click', (e) => { const b = e.target.closest('[data-end]'); if (b) usarPonto(endAchados[+b.dataset.end]); });
  $('lGeo').addEventListener('click', () => {
    if (!navigator.geolocation) { toast('Este navegador não informa a localização', true); return; }
    navigator.geolocation.getCurrentPosition((p) => {
      $('lLat').value = p.coords.latitude.toFixed(6); $('lLng').value = p.coords.longitude.toFixed(6); renderMapaLoja(); mapaLoja();
      toast('Localização preenchida. Use isto estando na loja.');
    }, () => toast('Não foi possível pegar a localização. Permita o acesso ou digite a latitude e longitude.', true), { enableHighAccuracy: true, timeout: 15000 });
  });
  // QR Codes do cardápio
  function renderQr() {
    const slug = lForm.slug;
    const ok = /^[a-z0-9]([a-z0-9-]{1,58}[a-z0-9])$/.test(slug || '');
    ['del', 'loja'].forEach((k) => {
      const url = ok ? cardapioUrl(slug, k === 'del' ? 'delivery' : 'viagem') : '';
      $(k === 'del' ? 'urlDel' : 'urlLoja').textContent = url || 'Link inválido';
      $(k === 'del' ? 'qrDel' : 'qrLoja').innerHTML = url ? QR.svg(url, { label: 'QR Code ' + (k === 'del' ? 'delivery' : 'para viagem') }) : '';
    });
    // mesas com QR Code próprio: a folha de impressão substitui o QR único da mesa
    const sv = db.stores.find((s) => s.id === lEditing) || {};
    // mesas (folha com um QR por mesa) e viagem (um QR no balcão) são independentes
    const porMesa = !!sv.atendOk && !!sv.atMesas && Number(sv.qtdMesas) > 0;
    $('qrMesasCard').hidden = !porMesa;
    $('qrLojaCard').hidden = !lForm.atViagem;
    if (porMesa) $('qrMesasS').textContent = 'São ' + sv.qtdMesas + ' mesas. Imprima a folha e cole cada QR na sua mesa. O cliente não digita a mesa.';
    const salvo = db.stores.find((s) => s.id === lEditing);
    $('qrNote').textContent = salvo && salvo.slug !== slug ? 'O link mudou: salve a loja para os QR Codes valerem.' :
      (!lForm.atMesas && !lForm.atViagem ? 'A loja não atende nas mesas nem vende para viagem: só o delivery recebe pedidos. ' : '') + (!lForm.fazDelivery ? 'A loja não faz delivery: o QR de delivery mostra o aviso.' : '');
  }
  $('lSlug').addEventListener('input', () => { lForm.slug = $('lSlug').value; renderQr(); });

  // ---------- atendimento: mesas, taxa de serviço, Painel de atendimento (script 012) ----------
  $('lVirada').innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${String(h).padStart(2, '0')}:00</option>`).join('');
  const atUrl = (slug, chave) => new URL('a/' + slug + '?chave=' + chave, location.href).href;
  function renderAtend() {
    $('lSalaoBox').hidden = !$('lAtLoja').checked;   // mesas: quantidade, taxa de serviço, pagamento na mesa
    $('lViagemPagBox').hidden = !$('lAtViagem').checked;
    $('lAtViagemBox').hidden = !lForm.viagemOk;
    $('lDelivPagBox').hidden = !($('lAtDel').checked || (lForm.retiraOk && $('lFazRetirada').checked));
    $('lTaxaPctBox').hidden = !$('lTaxaServ').checked;
    $('lAtBox').hidden = !lForm.atendOk;
    const salvo = db.stores.find((x) => x.id === lEditing) || {};
    $('lAtUrl').textContent = lForm.atendChave ? atUrl(salvo.slug || lForm.slug, lForm.atendChave) : '';
  }
  ['lAtLoja', 'lAtViagem', 'lAtDel', 'lFazRetirada', 'lTaxaServ'].forEach((id) => $(id).addEventListener('change', renderAtend));
  $('lAtCopy').addEventListener('click', () => {
    const url = $('lAtUrl').textContent;
    (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(() => toast('Link do atendimento copiado'), () => toast(url));
  });
  $('lAtOpen').addEventListener('click', () => {
    const salvo = db.stores.find((x) => x.id === lEditing) || {};
    if (salvo.atendChave !== lForm.atendChave) { toast('Salve a loja antes de abrir o painel', true); return; }
    window.open($('lAtUrl').textContent, '_blank', 'noopener');
  });
  $('lAtNovo').addEventListener('click', async () => {
    if (!(await confirma({ titulo: 'Gerar um novo link do Painel de atendimento?', texto: 'O link atual para de funcionar quando você salvar a loja. Os aparelhos do caixa e do balcão vão precisar abrir o link novo.', ok: 'Gerar novo link', perigo: true }))) return;
    const b = crypto.getRandomValues(new Uint8Array(16));
    lForm.atendChave = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    renderAtend(); toast('Novo link gerado. Salve a loja para valer.');
  });
  // folha com o QR Code de cada mesa
  $('lQrFolha').addEventListener('click', async () => {
    const sv = db.stores.find((x) => x.id === lEditing) || {};
    if (String(sv.qtdMesas) !== String($('lQtdMesas').value) || sv.slug !== lForm.slug) { toast('Salve a loja antes de imprimir os QR Codes', true); return; }
    let lista;
    try { lista = await SB.rpc('mesas_qr', { p_loja: sv.id }); } catch (e) { toast(e.message, true); return; }
    const w = window.open('', '_blank');
    if (!w) { toast('O navegador bloqueou a janela. Permita pop-ups para este site.', true); return; }
    const base = cardapioUrl(sv.slug, 'loja');
    const cards = lista.map((m) => {
      const url = base + '&mesa=' + m.mesa + '&k=' + m.chave;
      return `<div class="c"><div class="n">${esc(sv.fantasy || '')}</div>${QR.svg(url, { label: 'QR Code da mesa ' + m.mesa })}<div class="m">Mesa ${m.mesa}</div><div class="t">Aponte a câmera do celular para ver o cardápio e pedir</div></div>`;
    }).join('');
    w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>QR Codes das mesas · ${esc(sv.fantasy || '')}</title>
      <style>
        @page { size: A4; margin: 10mm; }
        body { margin: 0; font-family: Inter, Arial, sans-serif; color: #0F172A; }
        .bar { padding: 12px; display: flex; gap: 12px; align-items: center; background: #EFF6FF; }
        .bar button { font: inherit; font-weight: 700; padding: 10px 18px; border-radius: 10px; border: 0; background: #1D4ED8; color: #fff; cursor: pointer; }
        .g { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8mm; padding: 8mm; }
        .c { border: 1.5px dashed #94A3B8; border-radius: 6mm; padding: 6mm; text-align: center; break-inside: avoid; page-break-inside: avoid; }
        .c svg { width: 55mm; height: 55mm; }
        .n { font-weight: 700; font-size: 13pt; margin-bottom: 3mm; }
        .m { font-weight: 900; font-size: 28pt; margin-top: 2mm; }
        .t { font-size: 10pt; color: #475569; }
        @media print { .bar { display: none; } .g { padding: 0; } }
      </style></head><body><div class="bar"><button onclick="print()">Imprimir</button><span>${lista.length} mesas · recorte na linha tracejada e cole cada QR na sua mesa.</span></div><div class="g">${cards}</div></body></html>`);
    w.document.close();
  });
  $('lQrTrocar').addEventListener('click', async () => {
    if (!(await confirma({ titulo: 'Trocar os QR Codes de todas as mesas?', texto: 'Os QR Codes já impressos param de funcionar na hora. Você vai precisar imprimir e colar a folha nova em todas as mesas.', ok: 'Trocar QR Codes', perigo: true }))) return;
    try { await SB.rpc('trocar_qr_mesas', { p_loja: lEditing }); toast('QR Codes trocados. Imprima a folha nova.'); } catch (e) { toast(e.message, true); }
  });
  $('lLinkBox').addEventListener('click', (e) => {
    const c = e.target.closest('[data-copy]'), g = e.target.closest('[data-png]');
    const k = (c || g || {}).dataset;
    if (!k) return;
    const canal = (k.copy || k.png) === 'del' ? 'delivery' : 'viagem';
    const url = cardapioUrl(lForm.slug, canal);
    if (c) { (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(() => toast('Link copiado'), () => toast(url)); return; }
    const cv = QR.canvas(url, 900, { titulo: canal === 'delivery' ? 'Peça pelo delivery' : 'Peça para viagem', rodape: lForm.fantasy || '' });
    const a = document.createElement('a');
    a.download = 'qrcode-' + lForm.slug + '-' + (canal === 'delivery' ? 'delivery' : 'viagem') + '.png';
    a.href = cv.toDataURL('image/png');
    document.body.appendChild(a); a.click(); a.remove();
  });
  ['lAtLoja', 'lAtViagem', 'lAtDel', 'lFazRetirada'].forEach((id) => $(id).addEventListener('change', () => { lForm.atMesas = $('lAtLoja').checked; lForm.atViagem = $('lAtViagem').checked; lForm.fazDelivery = $('lAtDel').checked || (!!lForm.retiraOk && $('lFazRetirada').checked); renderQr(); }));

  function fillLoja(s) {
    lForm = JSON.parse(JSON.stringify(s));
    lForm.hours = lForm.hours || []; lForm.bairros = lForm.bairros || []; lForm.faixas = lForm.faixas || []; lForm.formas = lForm.formas || {};
    Object.keys(LF).forEach((id) => { $(id).value = lForm[LF[id]] || ''; });
    $('lTable').innerHTML = (lForm.table ? '' : '<option value="">Escolha a tabela</option>') + db.tables.map((t) => `<option value="${t.id}" ${lForm.table === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
    $('lPixTipo').value = lForm.pixTipo || '';
    $('lEntregaPor').value = lForm.entregaPor || 'bairro';
    // 020: entrega e retirada separadas; "o cliente manda buscar" vira "Faz retirada"
    const r020 = !!lForm.retiraOk;
    $('lFazRetiradaBox').hidden = !r020;
    $('lEntPorRet').hidden = r020; $('lEntPorRet').disabled = r020;
    if (r020 && $('lEntregaPor').value === 'retirada') $('lEntregaPor').value = 'bairro';
    $('lFazRetirada').checked = r020 && lForm.fazDelivery !== false && !!lForm.fazRetirada;
    $('lMinRetirada').checked = lForm.minRetirada !== false;
    $('lAtLoja').checked = !!lForm.atMesas;
    $('lAtViagem').checked = !!lForm.atViagem;
    document.querySelectorAll('input[name=lViagemPag]').forEach((r) => { r.checked = r.value === (lForm.viagemPag || 'antes'); });
    $('lAtDel').checked = lForm.fazDelivery !== false && (!lForm.retiraOk || lForm.fazEntrega !== false);   // 020: "Faz delivery" = faz entrega
    $('lClosed').checked = !!lForm.closedNow;
    document.querySelectorAll('input[name=lMesaPag]').forEach((r) => { r.checked = r.value === (lForm.mesaPag || 'final'); r.disabled = !lForm.mesaPagOk; });
    const at = !!lForm.atendOk;
    $('lAtendAviso').hidden = at;
    document.querySelectorAll('#lSalaoBox input:not([name=lMesaPag]), #lDelivPagBox input').forEach((x) => { x.disabled = !at; });
    document.querySelectorAll('input[name=lDelivPag]').forEach((r) => { r.checked = r.value === (lForm.delivPag || 'pix_antes'); });
    $('lQtdMesas').value = lForm.qtdMesas ?? 0;
    $('lAlerta').value = lForm.alertaMin ?? 30;
    $('lTaxaServ').checked = !!lForm.taxaServ;
    $('lTaxaPct').value = String(lForm.taxaPct ?? 10).replace('.', ',');
    $('lVirada').value = String(lForm.virada ?? 5);
    $('lVirada').disabled = !at;
    $('lRecWa').checked = lForm.recebeWa !== false;
    $('lRecKds').checked = !!lForm.recebeKds;
    setLLogo(lForm.logo);
    $('lojaFormTitle').textContent = 'Loja ' + lForm.code + (lForm.situacao && lForm.situacao !== 'ativa' ? ' · ' + (ST_LOJA[lForm.situacao] || lForm.situacao) : '');
    $('lErr').textContent = '';
    renderHours(); renderFormasLoja(); renderEntrega(); renderQr(); renderRecebe(); renderMapaLoja(); renderAtend();
    carregarNaoAt();
    guardaEstado();
    achados = []; $('locRes').hidden = true;
    $('lEndBusca').value = enderecoLoja(); $('lEndMsg').textContent = ''; $('lEndRes').hidden = true;
  }
  $('lojaList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-lid]');
    if (!b) return;
    const s = db.stores.find((x) => x.id === b.dataset.lid);
    lEditing = s.id; fillLoja(s); mode('lojas', 'form');
    marca('lojas/' + s.id);
  });
  $('lLogoInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    shrinkImage(file, 400, setLLogo, true);
    e.target.value = '';
  });
  $('lLogoDel').addEventListener('click', () => setLLogo(''));
  // ativar outra loja com licença
  async function ativarLicenca(lic, errEl) {
    try {
      const [r] = await SB.rpc('ativar_licenca', { p_licenca: lic });
      return r;
    } catch (ex) { errEl(ex.message); return null; }
  }
  $('licMoreBtn').addEventListener('click', async () => {
    const lic = $('licMore').value.trim();
    if (!lic) { toast('Digite a licença', true); $('licMore').focus(); return; }
    const r = await ativarLicenca(lic, (m) => toast(m, true));
    if (!r) return;
    $('licMore').value = '';
    toast('Loja ' + r.nome_fantasia + ' liberada');
    await recarregar();
    show('lojas');
  });
  // ---------- confirmação ao mudar opções que mudam como a loja trabalha ----------
  const nomeOpcao = (el) => {
    if (el.tagName === 'SELECT') return el.options[el.selectedIndex].text;
    const st = el.closest('label') && el.closest('label').querySelector('strong');
    return st ? st.textContent.trim() : '';
  };
  const CONFIRMAR = {
    lAtLoja: (el) => [el.checked ? 'Passar a atender nas mesas?' : 'Parar de atender nas mesas?', el.checked ? 'Cada mesa vai precisar do seu QR Code (imprima a folha depois de salvar).' : 'Os QR Codes das mesas deixam de aceitar pedidos.'],
    lAtViagem: (el) => [el.checked ? 'Passar a vender para viagem?' : 'Parar de vender para viagem?', el.checked ? 'Imprima o QR Code de viagem e deixe no balcão (depois de salvar).' : 'O QR Code de viagem deixa de aceitar pedidos.'],
    lViagemPag: (el) => ['Trocar o pagamento da viagem para "' + nomeOpcao(el) + '"?', 'Muda quando o pedido vai para a cozinha.'],
    lAtDel: (el) => [el.checked ? 'Passar a fazer delivery?' : 'Parar de fazer delivery?', el.checked ? '' : lForm.retiraOk && $('lFazRetirada').checked ? 'No link do delivery o cliente só vai poder retirar na loja.' : 'O cardápio de delivery deixa de aceitar pedidos.'],
    lClosed: (el) => [el.checked ? 'Fechar a loja agora?' : 'Reabrir a loja?', el.checked ? 'Os clientes não conseguem fazer pedidos até você desmarcar, mesmo dentro do horário.' : 'A loja volta a seguir o horário de funcionamento.'],
    lMesaPag: (el) => ['Trocar o pagamento na loja para "' + nomeOpcao(el) + '"?', 'Muda quando o pedido vai para a cozinha.'],
    lDelivPag: (el) => ['Trocar o pagamento no delivery para "' + nomeOpcao(el) + '"?', 'Muda quando o pedido vai para a cozinha.'],
    lEntregaPor: (el) => ['Trocar a forma de cobrar a entrega para "' + nomeOpcao(el) + '"?', 'Muda o que o cliente informa e quanto paga de entrega.'],
    lFazRetirada: (el) => [el.checked ? 'Passar a aceitar retirada na loja?' : 'Parar de aceitar retirada na loja?', el.checked ? 'No link do delivery o cliente vai poder escolher "Retira" e buscar o pedido na loja, sem taxa.' : 'O cliente deixa de ver a opção "Retira".'],
    lMinRetirada: (el) => [el.checked ? 'Cobrar o pedido mínimo também na retirada?' : 'Tirar o pedido mínimo da retirada?', el.checked ? 'Pedido de retirada abaixo do mínimo não poderá ser feito.' : 'O pedido mínimo passa a valer só para entrega.'],
    lTaxaServ: (el) => [el.checked ? 'Passar a cobrar taxa de serviço?' : 'Parar de cobrar a taxa de serviço?', 'Vale para os pedidos feitos nas mesas.'],
    lCombinar: (el) => [el.checked ? 'Aceitar pedidos de bairros não cadastrados?' : 'Parar de aceitar pedidos de bairros não cadastrados?', el.checked ? 'Você vai informar a taxa desses pedidos no Painel de atendimento.' : 'O cliente de bairro fora da lista vê que a loja não entrega no endereço dele.'],
    lRecWa: (el) => [el.checked ? 'Passar a receber os pedidos pelo WhatsApp?' : 'Parar de receber os pedidos pelo WhatsApp?', ''],
    lRecKds: (el) => [el.checked ? 'Passar a receber os pedidos no painel da cozinha?' : 'Parar de receber os pedidos no painel da cozinha?', '']
  };
  const chaveCampo = (el) => (el.type === 'radio' ? el.name : el.id);
  let estado = {};
  function valorCampo(el) {
    if (el.type === 'radio') { const c = document.querySelector(`input[name="${el.name}"]:checked`); return c ? c.value : ''; }
    return el.type === 'checkbox' ? el.checked : el.value;
  }
  function guardaEstado() {
    estado = {};
    Object.keys(CONFIRMAR).forEach((k) => { const el = $(k) || document.querySelector(`input[name="${k}"]`); if (el) estado[k] = valorCampo(el); });
  }
  let liberado = false;
  $('lojaForm').addEventListener('change', async (e) => {
    const el = e.target, k = chaveCampo(el);
    if (liberado) return;
    // caixinhas de listas: formas de pagamento aceitas e bairros atendidos
    const d = el.dataset || {};
    if (el.type === 'checkbox' && (d.fl !== undefined || d.fd !== undefined || d.bat !== undefined)) {
      e.stopImmediatePropagation();
      const novo = el.checked; el.checked = !novo;
      let titulo;
      if (d.bat !== undefined) { const b = lForm.bairros[+d.bat]; titulo = (novo ? 'Voltar a entregar no bairro ' : 'Parar de entregar no bairro ') + (b ? b.bairro : '') + '?'; }
      else { const f = db.formas.find((x) => x.id === (d.fl || d.fd)); titulo = (novo ? 'Aceitar ' : 'Parar de aceitar ') + (f ? f.name : 'essa forma de pagamento') + (d.fl !== undefined ? ' na loja?' : ' no delivery?'); }
      if (!(await confirma({ titulo, texto: 'A mudança só vale depois de salvar a loja.', ok: 'Sim, trocar', voltar: 'Não, manter' }))) return;
      el.checked = novo;
      liberado = true;
      try { el.dispatchEvent(new Event('change', { bubbles: true })); } finally { liberado = false; }
      return;
    }
    if (!CONFIRMAR[k]) return;
    e.stopImmediatePropagation();
    const novo = valorCampo(el);
    if (novo === estado[k]) return;
    // volta ao valor anterior enquanto pergunta
    const voltar = () => {
      if (el.type === 'checkbox') el.checked = estado[k];
      else if (el.type === 'radio') document.querySelectorAll(`input[name="${el.name}"]`).forEach((r) => { r.checked = r.value === estado[k]; });
      else el.value = estado[k];
    };
    const [titulo, texto] = CONFIRMAR[k](el);
    voltar();
    const ok = await confirma({ titulo, texto: (texto ? texto + ' ' : '') + 'A mudança só vale depois de salvar a loja.', ok: 'Sim, trocar', voltar: 'Não, manter' });
    if (!ok) return;
    if (el.type === 'checkbox') el.checked = novo;
    else if (el.type === 'radio') document.querySelectorAll(`input[name="${el.name}"]`).forEach((r) => { r.checked = r.value === novo; });
    else el.value = novo;
    estado[k] = novo;
    liberado = true;
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } finally { liberado = false; }
  }, true);

  $('lojaForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if ($('lEntregaPor').value === 'bairro' && !incluirAchados(true)) return;   // bairros marcados na busca entram ao salvar
    Object.keys(LF).forEach((id) => { lForm[LF[id]] = $(id).value.trim(); });
    lForm.table = $('lTable').value || null;
    lForm.logo = lLogo;
    lForm.pixTipo = $('lPixTipo').value;
    lForm.entregaPor = $('lEntregaPor').value;
    lForm.atMesas = $('lAtLoja').checked;
    lForm.atViagem = $('lAtViagem').checked && !!lForm.viagemOk;
    lForm.atendeLoja = lForm.atMesas || lForm.atViagem;
    lForm.fazDelivery = $('lAtDel').checked;
    if (lForm.retiraOk) {   // 020: o link do delivery fica ligado com entrega, retirada ou as duas
      lForm.fazEntrega = $('lAtDel').checked; lForm.fazRetirada = $('lFazRetirada').checked; lForm.minRetirada = $('lMinRetirada').checked;
      lForm.fazDelivery = lForm.fazEntrega || lForm.fazRetirada;
      if (!lForm.fazDelivery) lForm.fazEntrega = true;   // delivery desligado: o banco pede pelo menos uma das duas marcada
    }
    lForm.closedNow = $('lClosed').checked;
    const mp = document.querySelector('input[name=lMesaPag]:checked'); if (mp) lForm.mesaPag = mp.value;
    const vp = document.querySelector('input[name=lViagemPag]:checked'); if (vp) lForm.viagemPag = vp.value;
    lForm.modo = lForm.viagemOk ? 'mesa' : (lForm.atViagem && !lForm.atMesas ? 'comanda' : 'mesa');
    const dp = document.querySelector('input[name=lDelivPag]:checked'); if (dp) lForm.delivPag = dp.value;
    lForm.qtdMesas = $('lQtdMesas').value; lForm.alertaMin = $('lAlerta').value;
    lForm.taxaServ = $('lTaxaServ').checked; lForm.taxaPct = $('lTaxaPct').value; lForm.virada = $('lVirada').value;
    lForm.recebeWa = $('lRecWa').checked;
    lForm.recebeKds = $('lRecKds').checked;
    const v = lForm;
    const err = (m, el) => { $('lErr').textContent = m; if (el) el.focus(); };
    if (!v.code) return err('Informe o código da loja.', $('lCode'));
    const dup = db.stores.find((s) => s.code === v.code && s.id !== lEditing);
    if (dup) return err('Já existe uma loja com o código ' + v.code + ': ' + dup.fantasy + '.', $('lCode'));
    if (!v.fantasy) return err('Informe o nome fantasia, que é o que o cliente vê.', $('lFantasy'));
    if (!v.legal) return err('Informe o nome oficial (razão social).', $('lLegal'));
    if (v.cnpj && !cnpjValido(v.cnpj)) return err('CNPJ inválido. Confira ou deixe em branco.', $('lCnpj'));
    if (digits(v.phone).length < 10) return err('Informe o WhatsApp que recebe os pedidos.', $('lPhone'));
    // o link (slug) é gerado pelo banco a partir do nome da loja na primeira vez e não é editado aqui
    if (v.atendOk && v.atMesas && !(parseInt(v.qtdMesas, 10) > 0)) return err('Informe a quantidade de mesas da loja (ou desligue "Atende nas mesas").', $('lQtdMesas'));
    if (v.atendOk && v.taxaServ) { const pc = parseFloat(String(v.taxaPct).replace(',', '.')); if (!(pc > 0 && pc <= 30)) return err('Taxa de serviço: informe um percentual entre 0,1 e 30.', $('lTaxaPct')); }
    if (!v.recebeWa && !v.recebeKds) return err('Escolha como a loja recebe os pedidos: WhatsApp, painel da cozinha ou os dois.', $('lRecWa'));
    if (!v.table) return err('Escolha a tabela de preço da loja. Sem tabela, o cardápio não abre.', $('lTable'));
    const hBad = v.hours.find((h) => !h.abre || !h.fecha);
    if (hBad) return err('Preencha a hora de abrir e de fechar de ' + DIAS[hBad.dia] + '.');
    if (v.pixChave && !v.pixTipo) return err('Escolha o tipo da chave Pix.', $('lPixTipo'));
    if (v.pixChave && (!v.pixNome || !v.pixCidade)) return err('Para o QR Code do Pix, informe o nome de quem recebe e a cidade.', v.pixNome ? $('lPixCidade') : $('lPixNome'));
    const aceitaPix = db.formas.some((f) => f.tipo === 'pix' && f.active !== false && v.formas[f.id] && (v.formas[f.id].loja || v.formas[f.id].delivery));
    if (aceitaPix && !v.pixChave) return err('A loja aceita Pix: preencha a chave Pix.', $('lPixChave'));
    if ((v.lat === '') !== (v.lng === '') || (v.lat !== '' && !(Math.abs(dec(v.lat)) <= 90 && Math.abs(dec(v.lng)) <= 180))) return err('Latitude e longitude inválidas. Use, por exemplo, -23.550520 e -46.633308.', $('lLat'));
    if (v.lat !== '') { v.lat = String(v.lat).replace(',', '.'); v.lng = String(v.lng).replace(',', '.'); }
    if (v.fazDelivery && v.fazEntrega !== false && v.entregaPor === 'distancia' && v.lat === '') return err('Entrega por distância: informe a localização da loja.', $('lLat'));
    db.stores = db.stores.map((s) => (s.id === lEditing ? JSON.parse(JSON.stringify(v)) : s));
    persist();
    renderBrand(); renderLojas(); fillLoja(db.stores.find((s) => s.id === lEditing));
    toast('Loja ' + v.code + ' salva');
  });

  // ================= FORMAS DE PAGAMENTO =================
  const TIPO_FP = { pix: 'Pix', dinheiro: 'Dinheiro', credito: 'Crédito', debito: 'Débito', vale: 'Vale', outro: 'Outro' };
  function renderFormas() {
    $('fpList').innerHTML = db.formas.map((f) => {
      const usa = db.stores.filter((s) => s.formas[f.id] && (s.formas[f.id].loja || s.formas[f.id].delivery)).map((s) => s.code);
      return `<li class="pitem">
        <span class="pinfo"><strong>${esc(f.name)}${f.padrao ? ' <span class="badge ch">Padrão</span>' : ''}${f.active === false ? ' <span class="badge off">Desativada</span>' : ''}</strong>
          <span>Tipo: ${TIPO_FP[f.tipo] || f.tipo} · ${usa.length ? 'aceita nas lojas ' + esc(usa.join(', ')) : 'nenhuma loja aceita ainda'}</span></span>
        ${f.padrao ? '' : `<label class="mini-toggle"><input type="checkbox" data-fpat="${f.id}" ${f.active !== false ? "checked" : ""}> ativa</label>
        <button type="button" class="x" data-fpdel="${f.id}" aria-label="Excluir ${esc(f.name)}">${xSvg}</button>`}
      </li>`;
    }).join('');
  }
  $('fpAdd').addEventListener('click', () => {
    const name = $('fpName').value.trim();
    if (!name) { toast('Digite o nome da forma de pagamento', true); $('fpName').focus(); return; }
    if (db.formas.some((f) => f.name.toLowerCase() === name.toLowerCase())) { toast('Já existe uma forma com esse nome', true); return; }
    db.formas.push({ id: SB.uuid(), name, tipo: $('fpTipo').value, active: true, padrao: false, ordem: 100 });
    persist(); $('fpName').value = ''; renderFormas();
    toast(name + ' criada. Marque em Dados da loja onde ela é aceita.');
  });
  $('fpName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('fpAdd').click(); } });
  $('fpList').addEventListener('change', (e) => {
    const id = e.target.dataset.fpat; if (!id) return;
    db.formas.find((f) => f.id === id).active = e.target.checked;
    persist(); renderFormas();
  });
  $('fpList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-fpdel]'); if (!b) return;
    const f = db.formas.find((x) => x.id === b.dataset.fpdel);
    if (!(await confirma({ titulo: 'Excluir a forma de pagamento ' + f.name + '?', texto: 'Ela some de todas as lojas.', ok: 'Excluir', perigo: true }))) return;
    db.formas = db.formas.filter((x) => x.id !== f.id);
    db.stores.forEach((s) => { delete s.formas[f.id]; });
    persist(); renderFormas(); toast(f.name + ' excluída');
  });

  // ================= PEDIDOS =================
  const SIT_PED = { novo: 'Novo', confirmado: 'Confirmado', em_preparo: 'Em preparo', pronto: 'Pronto', saiu_entrega: 'Saiu para entrega', concluido: 'Concluído', cancelado: 'Cancelado' };
  let pedidos = [];
  let pedTimer = null;
  let pedAberto = null;
  function pedFiltros() {
    $('pedLoja').innerHTML = '<option value="">Todas as lojas</option>' + db.stores.map((s) => `<option value="${s.id}">${esc(s.code + ' · ' + s.fantasy)}</option>`).join('');
    if (!$('pedDe').value) { $('pedDe').value = hojeISO(); $('pedAte').value = hojeISO(); marcaPeriodo(); }
  }
  const hojeISO = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  async function carregarPedidos(silencioso) {
    let de = $('pedDe').value || hojeISO(), ate = $('pedAte').value || de;
    if (ate < de) { [de, ate] = [ate, de]; $('pedDe').value = de; $('pedAte').value = ate; }
    const ini = new Date(de + 'T00:00:00'), fim = new Date(new Date(ate + 'T00:00:00').getTime() + 86400000);
    let q = SB.from('pedidos').select('id,loja_id,numero,canal,mesa,situacao,cliente_nome,cliente_telefone,bairro,total,forma_pagamento_nome,troco,criado_em' + (tem010() ? ',aguarda_pagamento,pago_em,mesa_conta_id' : '') + (db.stores.some((x) => x.bairrosOk) ? ',retirada,taxa_status' : '') + (tem016() ? ',tipo_venda' : ''))
      .gte('criado_em', ini.toISOString()).lt('criado_em', fim.toISOString()).order('criado_em', { ascending: false });
    if ($('pedLoja').value) q = q.eq('loja_id', $('pedLoja').value);
    try { pedidos = await q; } catch (e) { if (!silencioso) toast(e.message, true); return; }
    $('pedNota').textContent = pedidos.length >= 1000 ? 'Mostrando os 1.000 pedidos mais recentes do período. Para ver todos, escolha um período menor.'
      : 'Quando o período inclui hoje, a lista atualiza sozinha a cada 30 segundos.';
    renderPedidos();
  }
  // períodos rápidos
  const isoDe = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  function periodo(k) {
    const h = new Date(); h.setHours(0, 0, 0, 0);
    const menos = (n) => { const d = new Date(h); d.setDate(d.getDate() - n); return d; };
    if (k === 'hoje') return [h, h];
    if (k === 'ontem') return [menos(1), menos(1)];
    if (k === '7') return [menos(6), h];
    if (k === '30') return [menos(29), h];
    if (k === 'mes') return [new Date(h.getFullYear(), h.getMonth(), 1), h];
    if (k === 'mespass') return [new Date(h.getFullYear(), h.getMonth() - 1, 1), new Date(h.getFullYear(), h.getMonth(), 0)];
    return [h, h];
  }
  function marcaPeriodo() {
    document.querySelectorAll('.chip-per').forEach((b) => {
      const [d, t] = periodo(b.dataset.per);
      const on = isoDe(d) === $('pedDe').value && isoDe(t) === $('pedAte').value;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
    });
  }
  document.querySelector('.periodos').addEventListener('click', (e) => {
    const b = e.target.closest('[data-per]'); if (!b) return;
    const [d, t] = periodo(b.dataset.per);
    $('pedDe').value = isoDe(d); $('pedAte').value = isoDe(t);
    marcaPeriodo(); carregarPedidos();
  });
  function renderPedidos() {
    const f = $('pedSit').value, ft = $('pedTipo').value;
    const doTipo = pedidos.filter((p) => !ft || tipoVenda(p) === ft);
    const ativos = doTipo.filter((p) => p.situacao !== 'cancelado');
    const soma = (rs) => rs.reduce((a, p) => a + Number(p.total), 0);
    const del = ativos.filter((p) => tipoVenda(p) === 'delivery'), mesa = ativos.filter((p) => tipoVenda(p) === 'mesa'), viagem = ativos.filter((p) => tipoVenda(p) === 'viagem');
    const retira = ativos.filter((p) => tipoVenda(p) === 'retirada');
    $('pedKpis').innerHTML = `
      <div class="kpi"><span>Pedidos no período</span><strong>${ativos.length}</strong><small>${money(soma(ativos))}</small></div>
      <div class="kpi"><span>Delivery</span><strong>${del.length}</strong><small>${money(soma(del))}</small></div>
      <div class="kpi"><span>Mesa</span><strong>${mesa.length}</strong><small>${money(soma(mesa))}</small></div>
      ${tem016() || viagem.length ? `<div class="kpi"><span>Viagem</span><strong>${viagem.length}</strong><small>${money(soma(viagem))}</small></div>` : ''}
      ${retira.length || db.stores.some((s) => s.fazRetirada) ? `<div class="kpi"><span>Retirada</span><strong>${retira.length}</strong><small>${money(soma(retira))}</small></div>` : ''}
      ${tem010() ? `<div class="kpi ${ativos.some((p) => p.aguarda_pagamento) ? 'alerta' : ''}"><span>Aguardando pagamento</span><strong>${ativos.filter((p) => p.aguarda_pagamento).length}</strong><small>${money(soma(ativos.filter((p) => p.aguarda_pagamento)))}</small></div>` : ''}
      <div class="kpi"><span>Ticket médio</span><strong>${money(ativos.length ? soma(ativos) / ativos.length : 0)}</strong><small>${doTipo.length - ativos.length} cancelado(s)</small></div>`;
    const list = doTipo.filter((p) => !f || (f === 'abertos' ? !['concluido', 'cancelado'].includes(p.situacao) : f === 'aguarda' ? p.aguarda_pagamento && p.situacao !== 'cancelado' : p.situacao === f));
    if (!list.length) { $('pedList').innerHTML = '<li class="empty">Nenhum pedido ' + (f ? 'nessa situação ' : '') + 'neste período.</li>'; return; }
    const variosDias = $('pedDe').value !== $('pedAte').value;
    const loja = (id) => (db.stores.find((s) => s.id === id) || {}).code || '';
    $('pedList').innerHTML = list.map((p) => {
      const h = new Date(p.criado_em);
      return `<li class="pitem"><button type="button" class="pinfo" data-pid="${p.id}">
        <strong>Nº ${p.numero} · ${rotuloVenda(p)} · ${money(Number(p.total))} <span class="ped-st ${p.situacao}">${SIT_PED[p.situacao]}</span>${p.aguarda_pagamento && p.situacao !== 'cancelado' ? ' <span class="ped-st aguarda">Aguardando pagamento</span>' : ''}${p.mesa_conta_id ? ' <span class="ped-st conta">Conta da mesa</span>' : ''}${['aguardando_loja', 'aguardando_cliente'].includes(p.taxa_status) && p.situacao !== 'cancelado' ? ' <span class="ped-st aguarda">Taxa a combinar</span>' : ''}</strong>
        <span>${variosDias ? pad(h.getDate()) + '/' + pad(h.getMonth() + 1) + ' ' : ''}${pad(h.getHours())}:${pad(h.getMinutes())} · ${esc(p.cliente_nome)}${p.cliente_telefone ? ' · ' + esc(maskPhone(p.cliente_telefone)) : ''}${p.bairro ? ' · ' + esc(p.bairro) : ''} · ${esc(p.forma_pagamento_nome)}${db.stores.length > 1 ? ' · Loja ' + esc(loja(p.loja_id)) : ''}</span>
      </button></li>`;
    }).join('');
  }
  // detalhe do pedido com aparência de cupom (o portal é só consulta; a baixa é no Painel de atendimento)
  async function abrirPedido(id) {
    pedAberto = id;
    const [p] = await SB.from('pedidos').select('*').eq('id', id);
    if (!p) return;
    const COLS = 'id,item_pai_id,nome,quantidade,preco_unitario,total,sem,escolhas,itens_sugestao,observacao,ordem';
    let itens;
    // item cancelado (015) não entra; acompanhamentos vêm do 019
    try { itens = (await SB.from('pedido_itens').select(COLS + ',cancelado_em,acomps').eq('pedido_id', id).order('ordem')).filter((i) => !i.cancelado_em); }
    catch (e) {
      try { itens = (await SB.from('pedido_itens').select(COLS + ',cancelado_em').eq('pedido_id', id).order('ordem')).filter((i) => !i.cancelado_em); }
      catch (e2) { itens = await SB.from('pedido_itens').select(COLS).eq('pedido_id', id).order('ordem'); }
    }
    const st = db.stores.find((s) => s.id === p.loja_id) || {};
    let ehComanda = false;
    if (p.mesa_conta_id) { try { const [mc] = await SB.from('mesa_contas').select('tipo').eq('id', p.mesa_conta_id); ehComanda = !!mc && mc.tipo === 'comanda'; } catch (e) { /* antes do 012 */ } }
    const tel = digits(p.cliente_telefone || '');
    const dt = new Date(p.criado_em);
    const quando = dt.toLocaleDateString('pt-BR') + ' ' + dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const linha = (a, b, cls) => `<div class="cp-l ${cls || ''}"><span>${a}</span><span>${b}</span></div>`;
    const pais = itens.filter((i) => !i.item_pai_id);
    const corpo = pais.map((i) => {
      let h = linha(esc(i.quantidade + 'x ' + i.nome), money(Number(i.total)), 'cp-item');
      if (i.sem && i.sem.length) h += `<div class="cp-sub cp-sem">SEM ${esc(i.sem.join(', '))}</div>`;
      const acG = (i.acomps || []).filter((a) => a.tipo === 'gratis');
      if (acG.length) h += `<div class="cp-sub">Com: ${esc(acG.map((a) => a.nome).join(', '))}</div>`;
      (i.acomps || []).filter((a) => a.tipo === 'pago').forEach((a) => { h += `<div class="cp-sub">+ ${esc(a.nome)} (${money(Number(a.preco))})</div>`; });
      (i.escolhas || []).forEach((e) => (e.opcoes || []).forEach((o) => {
        h += `<div class="cp-sub">› ${esc(o.nome)}${o.sem && o.sem.length ? ' (sem ' + esc(o.sem.join(', ')) + ')' : ''}</div>`;
      }));
      itens.filter((x) => x.item_pai_id === i.id).forEach((s) => {
        h += `<div class="cp-sub">+ ${esc(s.nome)}${s.itens_sugestao && s.itens_sugestao.length ? ' (' + esc(s.itens_sugestao.join(' + ')) + ')' : ''}</div>`;
      });
      if (i.observacao) h += `<div class="cp-sub">Obs.: ${esc(i.observacao)}</div>`;
      return h;
    }).join('');
    const sit = SIT_PED[p.situacao] + (p.aguarda_pagamento && p.situacao !== 'cancelado' ? ' · aguardando pagamento' : '');
    $('pedDetTitle').textContent = 'Pedido nº ' + p.numero;
    $('pedDet').innerHTML = `
      <div class="cupom ${p.situacao === 'cancelado' ? 'cancelado' : ''}">
        <div class="cp-c"><b>${esc(st.fantasy || '')}</b></div>
        ${st.street ? `<div class="cp-c cp-p">${esc([st.street + (st.num ? ', ' + st.num : ''), st.hood, st.city].filter(Boolean).join(' · '))}</div>` : ''}
        <div class="cp-hr"></div>
        <div class="cp-c"><b>PEDIDO Nº ${p.numero}</b></div>
        <div class="cp-c cp-grande">${tipoVenda(p) === 'viagem' ? 'PARA VIAGEM' : p.canal === 'loja' ? (ehComanda ? 'COMANDA ' : 'MESA ') + esc(p.mesa) : p.retirada ? 'RETIRADA' : 'DELIVERY'}</div>
        <div class="cp-c cp-p">${quando} · ${esc(sit)}</div>
        <div class="cp-hr"></div>
        ${corpo}
        <div class="cp-hr"></div>
        ${linha('Subtotal', money(Number(p.subtotal)))}
        ${Number(p.taxa_entrega) ? linha('Taxa de entrega', money(Number(p.taxa_entrega))) : ''}
        ${Number(p.taxa_servico || 0) ? linha('Taxa de serviço', money(Number(p.taxa_servico))) : ''}
        ${linha('<b>TOTAL</b>', '<b>' + money(Number(p.total)) + '</b>', 'cp-total')}
        ${linha('Pagamento', esc(p.forma_pagamento_nome || ''))}
        ${p.troco ? linha('Troco para ' + money(Number(p.pago_com)), money(Number(p.troco))) : ''}
        ${p.pago_em ? `<div class="cp-p">Pago · confirmado em ${new Date(p.pago_em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</div>` : ''}
        <div class="cp-hr"></div>
        <div><b>Cliente:</b> ${esc(p.cliente_nome)}${p.cliente_telefone ? ' · ' + esc(maskPhone(p.cliente_telefone)) : ''}</div>
        ${p.retirada ? `<div><b>Retirada:</b> o cliente busca na loja${p.retirada_por ? ' · quem vai retirar: ' + esc(p.retirada_por) : ''}</div>` : ''}
        ${p.canal === 'delivery' && !p.retirada ? `<div><b>Entrega:</b> ${esc([p.rua + ', ' + p.numero_endereco, p.complemento, p.bairro, p.cidade_uf].filter(Boolean).join(' · '))}${p.cep ? ' · CEP ' + esc(p.cep.replace(/^(\d{5})(\d{3})$/, '$1-$2')) : ''}</div>` : ''}
        ${p.referencia ? `<div><b>Referência:</b> ${esc(p.referencia)}</div>` : ''}
        ${p.distancia_km != null ? `<div><b>Distância:</b> ${String(Number(p.distancia_km).toFixed(1)).replace('.', ',')} km (linha reta)</div>` : ''}
        ${p.observacoes ? `<div><b>Obs. do pedido:</b> ${esc(p.observacoes)}</div>` : ''}
      </div>
      <div class="ped-actions cp-acoes">
        <button type="button" class="btn-ghost" id="pedPrint">Imprimir</button>
        ${tel.length >= 10 ? `<a class="btn-ghost" href="https://wa.me/55${tel}" target="_blank" rel="noopener">Abrir conversa no WhatsApp</a>` : ''}
        ${p.canal === 'delivery' && p.latitude != null ? `<a class="btn-ghost" href="https://www.google.com/maps?q=${p.latitude},${p.longitude}" target="_blank" rel="noopener">Ver no mapa</a>` : ''}
      </div>
      <p class="muted small-note">O portal é só para consulta. Para mudar a situação ou dar baixa, use o Painel de atendimento.</p>`;
    mode('pedidos', 'form');
  }
  $('pedList').addEventListener('click', (e) => { const b = e.target.closest('[data-pid]'); if (b) abrirPedido(b.dataset.pid).catch((ex) => toast(ex.message, true)); });
  $('pedDet').addEventListener('click', (e) => {
    if (e.target.id !== 'pedPrint') return;
    const w = window.open('', '_blank');
    if (!w) { toast('O navegador bloqueou a janela. Permita pop-ups para este site.', true); return; }
    const css = [...document.styleSheets].map((ss) => { try { return [...ss.cssRules].filter((r) => /\.cp-|\.cupom/.test(r.cssText)).map((r) => r.cssText).join('\n'); } catch (x) { return ''; } }).join('\n');
    w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc($('pedDetTitle').textContent)}</title><style>body{margin:0;padding:8px;font-family:Inter,Arial,sans-serif}@page{margin:4mm}${css}.cupom{box-shadow:none;margin:0}</style></head><body>${document.querySelector('#pedDet .cupom').outerHTML}<script>print()<\/script></body></html>`);
    w.document.close();
  });
  ['pedLoja', 'pedDe', 'pedAte'].forEach((id) => $(id).addEventListener('change', () => { marcaPeriodo(); carregarPedidos(); }));
  $('pedSit').addEventListener('change', renderPedidos);
  $('pedTipo').addEventListener('change', renderPedidos);
  $('pedReload').addEventListener('click', () => carregarPedidos().then(() => toast('Pedidos atualizados')));
  function vigiarPedidos(on) {
    clearInterval(pedTimer);
    if (on) pedTimer = setInterval(() => {
      if (document.hidden) return;
      if (!$('view-pedidos').hidden && $('view-pedidos').dataset.mode === 'list' && $('pedAte').value >= hojeISO()) carregarPedidos(true);
    }, 30000);
  }

  const tem010 = () => db.stores.some((s) => s.mesaPagOk);
  const tem016 = () => db.stores.some((s) => s.viagemOk);
  // tipo de venda: mesa, viagem ou delivery (antes do 016, pelo canal)
  const tipoVenda = (p) => p.tipo_venda || (p.canal === 'delivery' ? 'delivery' : 'mesa');
  const rotuloVenda = (p) => (tipoVenda(p) === 'viagem' ? 'VIAGEM' : p.canal === 'loja' ? 'MESA ' + esc(p.mesa) : p.retirada ? 'RETIRADA' : 'DELIVERY');

  // ---------- início ----------
  // ================= PLANILHA (exportar / importar produtos) =================
  // colunas iguais aos campos do cadastro; na ficha técnica, * no fim = cliente não pode tirar
  const COLS = ['codigo', 'nome', 'descricao', 'grupo', 'categoria', 'preco_loja', 'preco_delivery', 'ficha_tecnica', 'ativo', 'destaque', 'vende_loja', 'vende_delivery'];
  const priceCell = (v) => (v ? Math.round(v * 100) / 100 : '');
  function downloadBlob(name, blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function exportRows() {
    const t = tableById(db.activeTable);
    return [COLS].concat(commons().map((p) => {
      const c = db.categories.find((x) => x.id === p.cat);
      const g = c ? db.groups.find((x) => x.id === c.group) : null;
      return [p.code, p.name, p.desc, g ? g.name : '', c ? c.name : '', priceCell(t.prices[p.code] || 0), priceCell(t.delivery[p.code] || 0),
        p.ings.map((i) => i.name + (i.removable ? '' : '*')).join(' | '), p.active ? 'sim' : 'nao', p.feat ? 'sim' : 'nao', p.sellLoja !== false ? 'sim' : 'nao', p.sellDelivery !== false ? 'sim' : 'nao'];
    }));
  }
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  $('expBtn').addEventListener('click', () => {
    if (!commons().length) { toast('Ainda não há produtos comuns para exportar', true); return; }
    downloadBlob('produtos-' + today() + '.xlsx', Xlsx.write(exportRows(), 'Produtos'));
    toast('Planilha exportada com ' + commons().length + ' produtos (preços da tabela "' + tableById(db.activeTable).name + '")');
  });
  $('tplBtn').addEventListener('click', () => {
    downloadBlob('modelo-produtos.xlsx', Xlsx.write([COLS,
      ['', 'X-SALADA', 'Hambúrguer com salada', 'Lanches', 'Hambúrguer de carne', 20.9, 22.9, 'Pão* | Hambúrguer* | Queijo | Alface | Tomate | Maionese', 'sim', 'nao', 'sim', 'sim'],
      ['', 'SUCO DE LARANJA', '500 ml', 'Bebidas', 'Sucos', 9.9, '', '', 'sim', 'nao', 'sim', 'nao']], 'Produtos'));
    toast('Modelo baixado. Deixe o código em branco para produtos novos.');
  });

  // leitor de CSV (aceita ; ou , e campos entre aspas)
  function parseCsv(text) {
    text = text.replace(/^\uFEFF/, '');
    const first = text.split(/\r?\n/)[0] || '';
    const sep = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ',';
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === sep) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  }
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  function priceFromCsv(v) {
    const s = String(v || '').replace(/[R$\s]/g, '');
    if (!s) return 0;
    if (/^\d+\.\d{1,2}$/.test(s)) return parseFloat(s);
    return num(s);
  }
  const yes = (v, def) => { const s = norm(v); if (!s) return def; return ['sim', 's', 'yes', 'y', '1', 'true', 'ativo', 'x'].includes(s); };

  let pending = null;
  function analyze(rows) {
    const head = rows[0].map(norm);
    const idx = {}; COLS.forEach((c) => { idx[c] = head.indexOf(c); });
    if (idx.nome < 0) return { error: 'A planilha precisa ter a coluna "nome". Baixe o modelo para ver as colunas.' };
    const get = (r, c) => (idx[c] >= 0 ? String(r[idx[c]] || '').trim() : '');
    const items = [], errors = [];
    const seen = {};
    rows.slice(1).forEach((r, k) => {
      const line = k + 2;
      const code = get(r, 'codigo').replace(/\D/g, '') ? fmtCode(+get(r, 'codigo').replace(/\D/g, '')) : '';
      const name = upper(get(r, 'nome'));
      if (!name) { errors.push('Linha ' + line + ': sem nome'); return; }
      const existing = code ? productBy(code) : null;
      if (code && !existing) { errors.push('Linha ' + line + ': código ' + code + ' não existe. Deixe em branco para o sistema gerar.'); return; }
      if (existing && existing.type === 'combo') { errors.push('Linha ' + line + ': código ' + code + ' é um combo; combos são editados no portal'); return; }
      if (code && seen[code]) { errors.push('Linha ' + line + ': código ' + code + ' repetido na planilha'); return; }
      if (code) seen[code] = true;
      const catName2 = get(r, 'categoria');
      if (!catName2 && !existing) { errors.push('Linha ' + line + ': sem categoria'); return; }
      const ficha = get(r, 'ficha_tecnica');
      items.push({
        line, code, existing, name,
        desc: get(r, 'descricao'), group: get(r, 'grupo'), cat: catName2,
        loja: priceFromCsv(get(r, 'preco_loja')), delivery: priceFromCsv(get(r, 'preco_delivery')),
        ings: idx.ficha_tecnica >= 0 ? ficha.split(/\s*[|\n]\s*/).map((s) => s.trim()).filter(Boolean).map((s) => ({ name: s.replace(/\*$/, '').trim(), removable: !/\*$/.test(s) })) : null,
        active: yes(get(r, 'ativo'), existing ? existing.active : true),
        feat: yes(get(r, 'destaque'), existing ? existing.feat : false),
        sellLoja: yes(get(r, 'vende_loja'), existing ? existing.sellLoja !== false : true),
        sellDelivery: yes(get(r, 'vende_delivery'), existing ? existing.sellDelivery !== false : true)
      });
    });
    return { items, errors };
  }
  function showImport(res, fileName) {
    const box = $('impBox');
    box.hidden = false;
    if (res.error) { box.innerHTML = `<strong>Não deu para importar ${esc(fileName)}</strong><p class="error">${esc(res.error)}</p><button type="button" class="btn-ghost" data-imp="close">Fechar</button>`; return; }
    const novos = res.items.filter((i) => !i.existing).length, atual = res.items.length - novos;
    const semPreco = res.items.filter((i) => !i.loja && !(i.existing && priceIn(db.activeTable, i.existing.code, 'loja'))).length;
    box.innerHTML = `<strong>Planilha ${esc(fileName)}</strong>
      <p>${novos} ${novos === 1 ? 'produto novo' : 'produtos novos'} · ${atual} ${atual === 1 ? 'produto atualizado' : 'produtos atualizados'}${res.errors.length ? ' · <b class="price-missing">' + res.errors.length + ' linha' + (res.errors.length > 1 ? 's' : '') + ' com erro (não entram)</b>' : ''}</p>
      ${semPreco ? `<p class="muted">${semPreco} sem preço loja: vão ficar sem preço na tabela "${esc(tableById(db.activeTable).name)}".</p>` : ''}
      <p class="muted">Os preços vão para a tabela "${esc(tableById(db.activeTable).name)}". Grupos e categorias que não existirem serão criados.</p>
      ${res.errors.length ? `<ul class="imp-errors">${res.errors.slice(0, 30).map((e) => `<li>${esc(e)}</li>`).join('')}${res.errors.length > 30 ? '<li>…</li>' : ''}</ul>` : ''}
      <div class="row-gap">${res.items.length ? '<button type="button" class="btn-primary" data-imp="ok">Confirmar importação</button>' : ''}<button type="button" class="btn-ghost" data-imp="close">Cancelar</button></div>`;
  }
  $('impInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const isX = /\.xlsx$/i.test(file.name), isC = /\.csv$/i.test(file.name);
    if (!isX && !isC) { showImport({ error: 'Envie a planilha em .xlsx (Excel) ou .csv. Arquivos .xls antigos: abra no Excel e salve como .xlsx.' }, file.name); return; }
    const done = (rows) => {
      if (rows.length < 2) { showImport({ error: 'A planilha está vazia.' }, file.name); return; }
      pending = analyze(rows);
      showImport(pending, file.name);
    };
    const reader = new FileReader();
    reader.onload = async () => {
      try { done(isX ? await Xlsx.read(reader.result) : parseCsv(String(reader.result))); }
      catch (err) { showImport({ error: 'Não consegui ler a planilha: ' + err.message + '.' }, file.name); }
    };
    if (isX) reader.readAsArrayBuffer(file); else reader.readAsText(file, 'utf-8');
  });
  function findOrCreateCat(groupName, catName2) {
    let c = db.categories.find((x) => x.name.toLowerCase() === catName2.toLowerCase());
    if (c) return c.id;
    const gname = groupName || catName2;
    let g = db.groups.find((x) => x.name.toLowerCase() === gname.toLowerCase());
    if (!g) { g = { id: SB.uuid(), name: gname, desc: '', photo: '', active: true }; db.groups.push(g); }
    c = { id: SB.uuid(), name: catName2, group: g.id, active: true };
    db.categories.push(c);
    return c.id;
  }
  $('impBox').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-imp]');
    if (!b) return;
    if (b.dataset.imp === 'close') { $('impBox').hidden = true; pending = null; return; }
    if (!pending) return;
    const t = tableById(db.activeTable);
    let n = 0, u = 0;
    pending.items.forEach((it) => {
      const cat = it.cat ? findOrCreateCat(it.group, it.cat) : it.existing.cat;
      let p = it.existing;
      if (!p) {
        p = { id: SB.uuid(), type: 'comum', code: it.code && !db.products.some((x) => x.code === it.code) ? it.code : nextCodigo(), name: '', desc: '', cat, feat: false, active: true, sugs: [], photo: '', ings: [], steps: [] };
        db.products.push(p); n++;
      } else u++;
      Object.assign(p, { name: it.name, desc: it.desc || (it.existing ? p.desc : ''), cat, active: it.active, feat: it.feat, sellLoja: it.sellLoja, sellDelivery: it.sellDelivery });
      if (it.ings) p.ings = it.ings;
      if (it.loja) t.prices[p.code] = it.loja;
      if (it.delivery) t.delivery[p.code] = it.delivery; else if (it.loja) delete t.delivery[p.code];
    });
    persist();
    pending = null;
    $('impBox').hidden = true;
    toast('Importação concluída: ' + n + (n === 1 ? ' novo' : ' novos') + ', ' + u + (u === 1 ? ' atualizado' : ' atualizados'));
  });

  // ================= LOGIN, LICENÇA E CARGA =================
  let viewAtual = 'pedidos';
  function tela(qual) {
    $('loadingView').hidden = qual !== 'carregando';
    $('authView').hidden = !['login', 'cadastro', 'senha', 'licenca', 'bloqueado'].includes(qual);
    $('appView').hidden = qual !== 'app';
    $('loginForm').hidden = qual !== 'login';
    $('signupForm').hidden = qual !== 'cadastro';
    $('newPassForm').hidden = qual !== 'senha';
    $('licForm').hidden = qual !== 'licenca';
    $('blockedBox').hidden = qual !== 'bloqueado';
    if (qual !== 'app') vigiarPedidos(false);
  }
  const voltaPara = () => location.origin + location.pathname;
  async function carregarTudo() {
    db = await PFD.carregar();
    // sem tabela de preço, o portal cria a primeira
    if (!db.tables.length) {
      db.tables.push({ id: SB.uuid(), name: 'Tabela principal', prices: {}, delivery: {} });
      db.activeTable = db.tables[0].id;
    }
    // loja sem tabela usa a primeira (sem tabela o cardápio não abre)
    db.stores.forEach((st) => { if (!st.table) st.table = db.tables[0].id; });
    if (JSON.stringify([...PFD.linhas(db).lojas.values()]) !== JSON.stringify(PFD.prevLojas())) persist();
    PFD.garantirIcones(db).catch(() => {});   // logo antigo sem ícone do app: cria agora
    $('navAcomps').hidden = !db.acompOk;
  }
  async function recarregar() {
    try { await carregarTudo(); } catch (e) { toast(e.message, true); return; }
    setTimeout(() => { if ($('saveState').textContent === 'Não salvou') { $('saveState').textContent = ''; $('saveState').classList.remove('erro'); } }, 6000);
    renderBrand();
    show(viewAtual);
  }
  async function avisoParadas() {
    let paradas = [];
    try { paradas = await SB.rpc('minhas_lojas_paradas'); } catch (e) { paradas = []; }
    $('stopBanner').hidden = !paradas.length;
    $('stopBanner').innerHTML = paradas.map((x) => `<strong>Loja ${esc(x.codigo)} · ${esc(x.nome_fantasia)} parada</strong>${esc(x.motivo || '')}`).join('<br>') +
      (paradas.length ? '<br>O cardápio dessa loja não recebe pedidos. Fale com o Pedido Fácil para regularizar.' : '');
  }
  async function entrar() {
    tela('carregando');
    let acesso;
    try { [acesso] = await SB.rpc('meu_acesso'); } catch (e) { tela('login'); $('lgErr').textContent = e.message; return; }
    if (!acesso || acesso.situacao === 'precisa_licenca') { tela('licenca'); $('licInput').focus(); return; }
    if (acesso.situacao === 'bloqueado') { tela('bloqueado'); return; }
    if (acesso.papel === 'admin') { tela('bloqueado'); $('blockedMsg').textContent = 'Este login é do administrador do Pedido Fácil. Use a área de administração. Para testar o portal, crie outro usuário e ative uma licença.'; return; }
    conta = { id: acesso.conta_id, nome: acesso.conta_nome, papel: acesso.papel };
    try { await carregarTudo(); } catch (e) { tela('login'); $('lgErr').textContent = e.message; return; }
    $('whoami').textContent = ((SB.auth.user() && SB.auth.user().email) || '') + (conta.papel === 'funcionario' ? ' (funcionário)' : '');
    $('saveState').textContent = '';
    tela('app');
    renderBrand();
    avisoParadas();
    if (!telaDoEndereco()) show(db.stores.length ? 'pedidos' : 'lojas');
  }
  // lembra a tela aberta para recarregar no mesmo lugar
  const showOriginal = show;
  // a tela aberta fica no endereço (#produtos, #lojas/<id>), para o F5 voltar ao mesmo lugar
  const marca = (h) => { try { history.replaceState(null, '', location.pathname + location.search + '#' + h); } catch (e) { /* ignora */ } };
  show = function (v) { viewAtual = v; showOriginal(v); marca(v); };
  function telaDoEndereco() {
    const [v, id] = decodeURIComponent(location.hash.replace(/^#/, '')).split('/');
    if (!VIEWS.includes(v)) return false;
    show(v);
    if (v === 'lojas' && id) {
      const st = db.stores.find((x) => x.id === id);
      if (st) { lEditing = st.id; fillLoja(st); mode('lojas', 'form'); marca('lojas/' + st.id); }
    }
    return true;
  }

  $('toSignup').addEventListener('click', () => { tela('cadastro'); $('suEmail').value = $('lgEmail').value; $('suEmail').focus(); });
  $('toLogin').addEventListener('click', () => { tela('login'); $('lgEmail').focus(); });
  document.querySelectorAll('.auth-out').forEach((b) => b.addEventListener('click', async () => { await SB.auth.signOut(); conta = null; tela('login'); }));
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('lgErr').textContent = ''; $('authMsg').textContent = '';
    const email = $('lgEmail').value.trim(), senha = $('lgPass').value;
    if (!email || !senha) { $('lgErr').textContent = 'Informe e-mail e senha.'; return; }
    const b = $('loginForm').querySelector('button[type=submit]');
    b.disabled = true;
    try { await SB.auth.signIn(email, senha); $('lgPass').value = ''; await entrar(); }
    catch (ex) { $('lgErr').textContent = ex.message; }
    finally { b.disabled = false; }
  });
  $('lgForgot').addEventListener('click', async () => {
    const email = $('lgEmail').value.trim();
    $('lgErr').textContent = ''; $('authMsg').textContent = '';
    if (!email) { $('lgErr').textContent = 'Digite seu e-mail acima e clique de novo em "Esqueci minha senha".'; $('lgEmail').focus(); return; }
    try { await SB.auth.recover(email, voltaPara()); $('authMsg').textContent = 'Se o e-mail estiver cadastrado, chega uma mensagem com o link para criar uma nova senha. Confira também o spam.'; }
    catch (ex) { $('lgErr').textContent = ex.message; }
  });
  $('signupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('suEmail').value.trim(), a = $('suPass').value, b2 = $('suPass2').value;
    const err = (m) => { $('suErr').textContent = m; };
    err(''); $('authMsg').textContent = '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err('E-mail inválido.');
    if (a.length < 8) return err('A senha precisa ter pelo menos 8 caracteres.');
    if (a !== b2) return err('As duas senhas não são iguais.');
    const btn = $('signupForm').querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const r = await SB.auth.signUp(email, a, voltaPara());
      if (r.confirmar) { tela('login'); $('lgEmail').value = email; $('authMsg').textContent = 'Conta criada. Enviamos um e-mail para ' + email + ': clique no link para confirmar e depois entre aqui. Confira também o spam.'; }
      else await entrar();
    } catch (ex) { err(ex.message); }
    finally { btn.disabled = false; }
  });
  $('newPassForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const a = $('npPass').value, b2 = $('npPass2').value;
    if (a.length < 8) { $('npErr').textContent = 'A senha precisa ter pelo menos 8 caracteres.'; return; }
    if (a !== b2) { $('npErr').textContent = 'As duas senhas não são iguais.'; return; }
    try { await SB.auth.updatePassword(a); toast('Senha alterada'); await entrar(); }
    catch (ex) { $('npErr').textContent = ex.message; }
  });
  $('licInput').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase(); });
  $('licForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('licErr').textContent = '';
    const lic = $('licInput').value.trim();
    if (!lic) { $('licErr').textContent = 'Digite a licença.'; return; }
    const r = await ativarLicenca(lic, (m) => { $('licErr').textContent = m; });
    if (!r) return;
    toast('Loja ' + r.nome_fantasia + ' liberada');
    $('licInput').value = '';
    await entrar();
  });
  $('logout').addEventListener('click', async () => {
    await SB.auth.signOut();
    conta = null; db = { orderNo: 1, groups: [], categories: [], products: [], suggestions: [], tables: [], customers: [], stores: [], formas: [], activeTable: null };
    tela('login'); $('lgEmail').focus();
  });

  (async function iniciar() {
    if (!SB.configurado) { tela('login'); $('lgErr').textContent = 'Falta configurar o endereço e a chave do Supabase no arquivo config.js.'; return; }
    let tipo = null;
    try { tipo = await SB.auth.fromLink(); } catch (e) { tela('login'); $('lgErr').textContent = e.message; return; }
    if (tipo === 'recovery') { tela('senha'); $('npPass').focus(); return; }
    if (tipo === 'signup') toast('E-mail confirmado');
    if (SB.auth.session()) await entrar();
    else tela('login');
  })();
})();
