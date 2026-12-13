// Pedido Fácil — portal do lojista (versão sem banco: dados no navegador via localStorage)
(function () {
  const KEY = 'pedidoFacil.v1';
  // categorias padrão, usadas só na primeira vez; depois o lojista cadastra as dele
  const DEFAULT_CATS = [['carne', 'Hambúrguer de carne'], ['frango', 'Hambúrguer de frango'], ['acomp', 'Acompanhamentos'], ['bebida', 'Bebidas'], ['doce', 'Sobremesas']];
  // sugestões que vinham fixas; viram as duas primeiras sugestões cadastradas
  const DEFAULT_SUGS = [['Carne dupla', 9], ['Virar combo: batata + refri', 15.9]];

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
  function shrinkImage(file, max, done) {
    const img = new Image();
    const reader = new FileReader();
    reader.onload = () => { img.src = reader.result; };
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      done(c.toDataURL('image/jpeg', 0.85));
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
    toastTimer = setTimeout(() => { t.hidden = true; }, 3000);
  }

  // ---------- dados ----------
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY));
      if (d && Array.isArray(d.products)) return d;
    } catch (e) { /* sem storage */ }
    return { nextId: 1, nextCode: 1, orderNo: 1, products: [] };
  }
  // atualiza dados salvos por versões anteriores do portal
  function migrate(d) {
    d.nextId = d.nextId || 1;
    d.nextCode = d.nextCode || 1;
    d.orderNo = d.orderNo || 1;
    d.customers = d.customers || [];
    d.stores = d.stores || [];
    if (!Array.isArray(d.categories)) {
      // categorias que vinham fixas no código viram categorias cadastradas
      const map = {};
      d.categories = DEFAULT_CATS.map(([slug, name]) => { const id = d.nextId++; map[slug] = id; return { id, name }; });
      d.products.forEach((p) => { if (map[p.cat]) p.cat = map[p.cat]; });
    }
    if (!Array.isArray(d.groups)) {
      // categorias que já existiam ganham um grupo: hambúrgueres vão para "Lanches", as outras viram grupo com o mesmo nome
      d.groups = [];
      const byName = {};
      d.categories.forEach((c) => {
        const gname = /hamb|lanche|burg/i.test(c.name) ? 'Lanches' : c.name;
        if (!byName[gname]) { byName[gname] = { id: d.nextId++, name: gname, desc: '', photo: '', active: true }; d.groups.push(byName[gname]); }
        c.group = byName[gname].id;
      });
    }
    if (!Array.isArray(d.suggestions)) {
      d.suggestions = DEFAULT_SUGS.map(([name, price]) => ({ id: d.nextId++, name, price, active: true }));
      const ids = d.suggestions.map((s) => s.id);
      d.products.forEach((p) => { p.sugs = p.type === 'comum' && p.ups !== false ? ids.slice() : []; delete p.ups; });
    }
    (d.suggestions || []).forEach((s) => { s.items = s.items || []; });
    d.products.forEach((p) => {
      p.sugs = p.sugs || [];
      (p.steps || []).forEach((s) => { if (s.min === undefined) s.min = 1; if (s.max === undefined) s.max = 1; });
    });
    d.categories.forEach((c) => { if (c.active === undefined) c.active = true; });
    d.products.forEach((p) => { if (p.active === undefined) p.active = true; });
    d.stores.forEach((s) => { if (s.active === undefined) s.active = true; });
    if (!Array.isArray(d.tables)) {
      const flat = {};
      Object.keys(d.prices || {}).forEach((k) => { if (/^\d+$/.test(k)) flat[k] = num(d.prices[k]); });
      d.tables = [{ id: d.nextId++, name: 'Tabela principal', prices: flat }];
    }
    delete d.prices;
    d.products.forEach((p) => {
      p.type = p.type || 'comum';
      p.name = upper(p.name);
      p.ings = p.ings || [];
      p.steps = p.steps || [];
      if (!p.code) p.code = fmtCode(d.nextCode++);
      if (p.price !== undefined) {
        if (num(p.price) && !d.tables[0].prices[p.code]) d.tables[0].prices[p.code] = num(p.price);
        delete p.price;
      }
    });
    // combos antigos (lista simples de itens) viram produtos do tipo combo, uma etapa por item
    (d.combos || []).forEach((c) => {
      d.products.push({
        id: c.id || d.nextId++, type: 'combo', code: c.code || fmtCode(d.nextCode++), name: upper(c.name), desc: c.desc || '', cat: 'combo',
        feat: !!c.feat, sugs: [], photo: '', ings: [],
        steps: (c.items || []).map((it, i) => ({ title: 'Etapa ' + (i + 1), options: [{ code: it.code, promo: !!it.promo, price: it.price || '' }] }))
      });
    });
    delete d.combos;
    d.tables.forEach((t) => { t.prices = t.prices || {}; t.delivery = t.delivery || {}; });
    if (!d.tables.some((t) => t.id === d.activeTable)) d.activeTable = d.tables[0].id;
    // dados da empresa (versão anterior) viram a primeira loja
    if (d.company) {
      const c = d.company;
      if (c.name || c.phone || c.cnpj) d.stores.push({ id: d.nextId++, code: '', fantasy: c.name || '', legal: c.legal || '', cnpj: c.cnpj || '', phone: c.phone || '', street: c.street || '', num: c.num || '', hood: c.hood || '', city: c.city || '', hours: c.hours || '', logo: c.logo || '', table: d.tables[0].id });
      delete d.company;
    }
    delete d.store;
    return d;
  }
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(db)); return true; } catch (e) { return false; }
  }

  let db = migrate(load());
  persist();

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
  const optPrice = (o, tableId, canal) => (o.promo ? num(o.price) : priceIn(tableId, o.code, canal));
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
  const VIEWS = ['lojas', 'clientes', 'grupos', 'categorias', 'produtos', 'sugestoes', 'precos', 'planilha'];
  function show(view) {
    VIEWS.forEach((v) => { $('view-' + v).hidden = v !== view; });
    document.querySelectorAll('.sidenav [data-view]').forEach((b) => {
      const on = b.dataset.view === view;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    ['produtos', 'clientes', 'lojas', 'grupos', 'categorias', 'sugestoes'].forEach((v) => { $('view-' + v).dataset.mode = 'list'; });
    if (view === 'produtos') { editing = null; form = blank(); fillForm(); renderList(); }
    if (view === 'precos') renderPrices();
    if (view === 'categorias') { tEditing = null; renderCats(); }
    if (view === 'grupos') { gEditing = null; renderGroups(); }
    if (view === 'sugestoes') { sEditing = null; renderSugs(); }
    if (view === 'clientes') { kEditing = null; renderClientes(); fillCliente(null); }
    if (view === 'lojas') { lEditing = null; renderLojas(); }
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
    return { active: true, sellLoja: true, sellDelivery: true, type: 'comum', code: '', name: '', desc: '', cat: db.categories[0] ? db.categories[0].id : null, feat: false, sugs: [], photo: '', ings: [], steps: [] };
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

  function renderList() {
    const ul = $('plist');
    const items = db.products.map((p, i) => ({ p, i })).filter(({ p }) => listFilter === 'todos' || p.type === listFilter);
    if (!items.length) {
      ul.innerHTML = `<li class="empty">${db.products.length ? 'Nada nesse filtro.' : 'Nenhum produto ainda. Clique em "+ Novo produto".'}</li>`;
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
          <strong>${esc(p.name)}${p.type === 'combo' ? ' <span class="badge">Combo</span>' : ''}${hiddenReason(p) ? ` <span class="badge off">${hiddenReason(p)}</span>` : ''}${channelBadge(p)}</strong>
          <span>Cód. ${p.code} · ${p.type === 'combo' ? p.steps.length + ' etapas' : esc(catName(p.cat)) + ' · ' + p.ings.length + ' itens na ficha'}<br>${esc(tableById(db.activeTable).name)}: ${priceSummary(p)}</span>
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

  function setType(t) {
    form.type = t;
    document.querySelectorAll('.type-seg button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.type === t));
    $('pform').dataset.type = t;
    $('nameLabel').textContent = t === 'combo' ? 'Nome do combo' : 'Nome do produto';
    $('fName').placeholder = t === 'combo' ? 'Ex.: COMBO X-SALADA' : 'Ex.: X-BACON';
  }
  document.querySelector('.type-seg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-type]');
    if (!b || form.type === b.dataset.type) return;
    if (editing) { toast('Não dá para mudar o tipo de um produto já salvo. Cadastre um novo.', true); return; }
    setType(b.dataset.type);
    if (form.type === 'combo' && !form.steps.length) { form.steps.push({ title: '', min: 1, max: 1, options: [] }); renderSteps(); }
  });

  function fillForm() {
    $('formTitle').textContent = editing ? (form.type === 'combo' ? 'Editar combo' : 'Editar produto') : 'Cadastrar produto';
    setType(form.type);
    document.querySelector('.type-seg').classList.toggle('locked', !!editing);
    $('fName').value = form.name;
    $('fDesc').value = form.desc;
    $('fCode').value = form.code;
    $('genCode').disabled = !!form.code;
    $('fCat').innerHTML = db.categories.length
      ? db.categories.map((c) => `<option value="${c.id}" ${c.id === form.cat ? 'selected' : ''}>${esc((groupOf(c.id) || {}).name ? groupOf(c.id).name + ' › ' : '')}${esc(c.name)}${c.active ? '' : ' (inativa)'}</option>`).join('')
      : '<option value="">Cadastre uma categoria primeiro</option>';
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
  }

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
    form.code = fmtCode(db.nextCode++);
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
    const err = (m, el) => { $('err').textContent = m; if (el) el.focus(); };
    if (!form.name) return err(form.type === 'combo' ? 'Dê um nome ao combo.' : 'Dê um nome ao produto.', $('fName'));
    if (!form.code) return err('Clique em "Gerar código".', $('genCode'));
    if (!form.sellLoja && !form.sellDelivery) return err('Marque onde o produto é vendido: loja, delivery ou os dois. Para tirar de tudo, desative o produto.', $('fLoja'));
    if (form.type === 'comum') {
      form.cat = +$('fCat').value || null;
      if (!form.cat) return err('Escolha a categoria. Se não tiver nenhuma, cadastre em Categorias.', $('fCat'));
      form.sugs = [...document.querySelectorAll('#fSugs input:checked')].map((x) => +x.value);
      form.steps = [];
    } else {
      form.cat = 'combo';
      form.sugs = [...document.querySelectorAll('#fSugs input:checked')].map((x) => +x.value);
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
      editing = db.nextId++;
      db.products.push({ ...form, id: editing });
    }
    form.id = editing;
    const saved = persist();
    fillForm();
    $('err').textContent = saved ? '' : 'Não consegui salvar no navegador (foto grande demais?).';
    renderList();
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
    if (d.up) sim.ups = e.target.checked ? sim.ups.concat([+d.up]) : sim.ups.filter((x) => x !== +d.up);
    if (d.choice !== undefined) {
      const si = +d.choice, oi = +e.target.value;
      if (e.target.type === 'radio') sim.choice[si] = [oi];
      else if (current().steps[si].max === 1) sim.choice[si] = e.target.checked ? [oi] : [];
      else sim.choice[si] = e.target.checked ? (sim.choice[si] || []).concat([oi]) : (sim.choice[si] || []).filter((x) => x !== oi);
    }
    clearCupom(); renderPhone();
  });
  $('simTable').addEventListener('change', (e) => {
    const v = e.target.value, id = +v.slice(1);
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
    else { gEditing = db.nextId++; db.groups.push({ ...v, id: gEditing }); }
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
    const v = { name: $('tName').value.trim(), group: +$('tGroup').value || null, active: $('tActive').checked };
    const err = (m, el) => { $('tErr').textContent = m; if (el) el.focus(); };
    if (!v.group) return err('Escolha o grupo. Se não tiver nenhum, cadastre em Grupos.', $('tGroup'));
    if (!v.name) return err('Informe o nome da categoria.', $('tName'));
    if (db.categories.some((c) => c.name.toLowerCase() === v.name.toLowerCase() && c.id !== tEditing)) return err('Já existe uma categoria com esse nome.', $('tName'));
    if (tEditing) db.categories = db.categories.map((c) => (c.id === tEditing ? { ...c, ...v } : c));
    else { tEditing = db.nextId++; db.categories.push({ ...v, id: tEditing }); }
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
    const opts = db.products.filter((x) => !sItems.includes(x.code)).sort((a, b) => a.code.localeCompare(b.code));
    $('sPick').innerHTML = opts.length ? '<option value="">Escolha um produto cadastrado…</option>' + opts.map((x) => `<option value="${x.code}">${x.code} · ${esc(x.name)}${x.type === 'combo' ? ' (combo)' : ''}</option>`).join('') : '<option value="">Nenhum produto disponível</option>';
    renderSugRef();
  }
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
    sItems.push(code); renderSugItems(); toast(productBy(code).name + ' adicionado à sugestão');
  });
  $('sItems').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-si-del]');
    if (b) { sItems.splice(+b.dataset.siDel, 1); renderSugItems(); }
  });
  $('sPrice').addEventListener('input', renderSugRef);
  function fillSug(s) {
    sItems = s ? (s.items || []).slice() : [];
    renderSugItems();
    $('sName').value = s ? s.name : '';
    $('sPrice').value = s && s.price ? maskPrice(s.price.toFixed(2)) : '';
    $('sActive').checked = s ? s.active : true;
    $('sugFormTitle').textContent = sEditing ? 'Editar sugestão' : 'Cadastrar sugestão';
    $('sDel').hidden = !sEditing;
    $('sErr').textContent = '';
  }
  $('newSug').addEventListener('click', () => { sEditing = null; fillSug(null); mode('sugestoes', 'form'); $('sName').focus(); });
  $('sDel').addEventListener('click', () => {
    if (!sEditing) return;
    const s = db.suggestions.find((x) => x.id === sEditing);
    const n = db.products.filter((p) => (p.sugs || []).includes(sEditing)).length;
    if (!window.confirm('Excluir a sugestão ' + s.name + '?' + (n ? ' Ela sai de ' + (n === 1 ? '1 produto' : n + ' produtos') + '.' : ''))) return;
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
    else { sEditing = db.nextId++; db.suggestions.push({ ...v, id: sEditing }); }
    persist(); fillSug(db.suggestions.find((s) => s.id === sEditing)); renderSugs();
    toast('Sugestão ' + v.name + ' salva');
  });

  // ================= TABELAS DE PREÇO =================
  let tableFormMode = null; // 'new' | 'rename'
  function renderPrices() {
    $('tableSel').innerHTML = db.tables.map((t) => `<option value="${t.id}" ${t.id === db.activeTable ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
    $('delTable').disabled = db.tables.length < 2;
    const tbl = tableById(db.activeTable);
    const q = $('priceSearch').value.trim().toLowerCase();
    const all = commons();
    const rows = all.filter((p) => !q || p.code.includes(q) || p.name.toLowerCase().includes(q)).sort((a, b) => a.code.localeCompare(b.code));
    if (!all.length) { $('priceRows').innerHTML = '<tr><td colspan="5" class="muted">Cadastre produtos para precificar.</td></tr>'; return; }
    if (!rows.length) { $('priceRows').innerHTML = '<tr><td colspan="5" class="muted">Nenhum produto encontrado.</td></tr>'; return; }
    $('priceRows').innerHTML = rows.map((p) => {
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
  }
  $('tableSel').addEventListener('change', (e) => { db.activeTable = +e.target.value; persist(); closeTableForm(); renderPrices(); });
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
      const t = { id: db.nextId++, name, prices: from ? { ...tableById(+from).prices } : {}, delivery: from ? { ...tableById(+from).delivery } : {} };
      db.tables.push(t);
      db.activeTable = t.id;
      toast('Tabela "' + name + '" criada');
    } else {
      tableById(db.activeTable).name = name;
      toast('Tabela renomeada');
    }
    persist(); closeTableForm(); renderPrices();
  });
  $('delTable').addEventListener('click', () => {
    if (db.tables.length < 2) { toast('É preciso ter pelo menos uma tabela', true); return; }
    const t = tableById(db.activeTable);
    const usedBy = db.stores.find((s) => s.table === t.id);
    if (usedBy) { toast('A loja ' + (usedBy.code || usedBy.fantasy) + ' usa essa tabela. Troque a tabela da loja antes.', true); return; }
    if (!window.confirm('Excluir a tabela "' + t.name + '" e todos os preços dela?')) return;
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
  function renderClientes() {
    const q = $('cliSearch').value.trim();
    const qd = digits(q), ql = q.toLowerCase();
    const list = db.customers.filter((k) => !q || (qd && digits(k.phone).includes(qd)) || (k.name || '').toLowerCase().includes(ql));
    if (!db.customers.length && qd.length < 10) { $('cliList').innerHTML = '<li class="empty">Nenhum cliente cadastrado ainda. Digite o telefone na busca ou clique em "+ Novo cliente".</li>'; return; }
    if (!list.length) { $('cliList').innerHTML = `<li class="empty">Nenhum cliente com esse telefone.${qd.length >= 10 ? '<br><button type="button" class="btn-ghost" id="cliFromSearch" style="margin-top:10px">Cadastrar este telefone</button>' : ''}</li>`; return; }
    $('cliList').innerHTML = list.map((k) => `
      <li class="pitem">
        <button type="button" class="pinfo" data-kid="${k.id}">
          <strong>${esc(k.name || 'Sem nome')}</strong>
          <span>${esc(k.phone)}${k.street ? ' · ' + esc(k.street) + (k.num ? ', ' + esc(k.num) : '') : ''}${k.hood ? ' · ' + esc(k.hood) : ''}</span>
        </button>
      </li>`).join('');
  }
  function fillCliente(k) {
    Object.keys(KF).forEach((id) => { $(id).value = k ? k[KF[id]] || '' : ''; });
    $('cliFormTitle').textContent = kEditing ? 'Editar cliente' : 'Cadastrar cliente';
    $('kDel').hidden = !kEditing;
    $('kErr').textContent = '';
  }
  $('cliSearch').addEventListener('input', renderClientes);
  $('cliList').addEventListener('click', (e) => {
    if (e.target.closest('#cliFromSearch')) { kEditing = null; fillCliente(null); $('kPhone').value = maskPhone($('cliSearch').value); mode('clientes', 'form'); $('kName').focus(); return; }
    const b = e.target.closest('button[data-kid]');
    if (!b) return;
    const k = db.customers.find((x) => x.id === +b.dataset.kid);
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
    if (kEditing) db.customers = db.customers.map((k) => (k.id === kEditing ? { ...v, id: kEditing } : k));
    else { kEditing = db.nextId++; db.customers.push({ ...v, id: kEditing }); }
    persist(); fillCliente(db.customers.find((k) => k.id === kEditing)); renderClientes();
    toast('Cliente salvo');
  });

  // ================= DADOS DA LOJA =================
  let lEditing = null;
  let lLogo = '';
  const LF = { lCode: 'code', lFantasy: 'fantasy', lLegal: 'legal', lCnpj: 'cnpj', lPhone: 'phone', lStreet: 'street', lNum: 'num', lHood: 'hood', lCity: 'city', lHours: 'hours' };
  onMask('lPhone', maskPhone);
  onMask('lCnpj', maskCnpj);
  $('lCode').addEventListener('input', (e) => { e.target.value = upper(e.target.value).replace(/[^A-Z0-9-]/g, ''); });
  function renderBrand() {
    const s = db.stores[0];
    $('storeName').textContent = !s ? 'Minha loja' : db.stores.length > 1 ? s.fantasy + ' +' + (db.stores.length - 1) : s.fantasy;
    $('brandLogo').innerHTML = s && s.logo ? `<img src="${s.logo}" alt="">` : 'PF';
  }
  function renderLojas() {
    if (!db.stores.length) { $('lojaList').innerHTML = '<li class="empty">Nenhuma loja cadastrada. Clique em "+ Nova loja".</li>'; return; }
    $('lojaList').innerHTML = db.stores.map((s) => `
      <li class="pitem">
        ${s.logo ? `<img class="thumb" src="${s.logo}" alt="">` : '<span class="thumb" aria-hidden="true"></span>'}
        <button type="button" class="pinfo" data-lid="${s.id}">
          <strong>${s.code ? esc(s.code) + ' · ' : '<b class="price-missing">sem código</b> · '}${esc(s.fantasy)}</strong>
          <span>${esc(s.legal || 'Nome oficial não informado')}${s.cnpj ? ' · CNPJ ' + esc(s.cnpj) : ''}<br>${esc(s.phone || 'sem WhatsApp')} · Tabela: ${esc(tableById(s.table).name)}</span>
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
  function fillLoja(s) {
    Object.keys(LF).forEach((id) => { $(id).value = s ? s[LF[id]] || '' : ''; });
    $('lTable').innerHTML = db.tables.map((t) => `<option value="${t.id}" ${(s ? s.table : db.activeTable) === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
    setLLogo(s ? s.logo : '');
    $('lojaFormTitle').textContent = lEditing ? 'Editar loja' : 'Cadastrar loja';
    $('lDel').hidden = !lEditing;
    $('lErr').textContent = '';
  }
  $('lojaList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-lid]');
    if (!b) return;
    const s = db.stores.find((x) => x.id === +b.dataset.lid);
    lEditing = s.id; fillLoja(s); mode('lojas', 'form');
  });
  $('newLoja').addEventListener('click', () => { lEditing = null; fillLoja(null); mode('lojas', 'form'); $('lCode').focus(); });
  $('lLogoInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    shrinkImage(file, 400, setLLogo);
    e.target.value = '';
  });
  $('lLogoDel').addEventListener('click', () => setLLogo(''));
  $('lDel').addEventListener('click', () => {
    if (!lEditing) return;
    const s = db.stores.find((x) => x.id === lEditing);
    if (!window.confirm('Excluir a loja ' + (s.code || s.fantasy) + '?')) return;
    db.stores = db.stores.filter((x) => x.id !== lEditing);
    lEditing = null; persist(); renderBrand(); renderLojas(); mode('lojas', 'list'); toast('Loja excluída');
  });
  $('lojaForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = {};
    Object.keys(LF).forEach((id) => { v[LF[id]] = $(id).value.trim(); });
    v.table = +$('lTable').value;
    v.logo = lLogo;
    const err = (m, el) => { $('lErr').textContent = m; if (el) el.focus(); };
    if (!v.code) return err('Informe o código da loja.', $('lCode'));
    const dup = db.stores.find((s) => s.code === v.code && s.id !== lEditing);
    if (dup) return err('Já existe uma loja com o código ' + v.code + ': ' + dup.fantasy + '.', $('lCode'));
    if (!v.fantasy) return err('Informe o nome fantasia, que é o que o cliente vê.', $('lFantasy'));
    if (!v.legal) return err('Informe o nome oficial (razão social).', $('lLegal'));
    if (v.cnpj && !cnpjValido(v.cnpj)) return err('CNPJ inválido. Confira ou deixe em branco.', $('lCnpj'));
    if (digits(v.phone).length < 10) return err('Informe o WhatsApp que recebe os pedidos.', $('lPhone'));
    if (lEditing) db.stores = db.stores.map((s) => (s.id === lEditing ? { ...v, id: lEditing } : s));
    else { lEditing = db.nextId++; db.stores.push({ ...v, id: lEditing }); }
    const ok = persist();
    if (!ok) return err('Não consegui salvar no navegador (logo grande demais?).');
    renderBrand(); renderLojas(); fillLoja(db.stores.find((s) => s.id === lEditing));
    toast('Loja ' + v.code + ' salva');
  });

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
    if (!g) { g = { id: db.nextId++, name: gname, desc: '', photo: '', active: true }; db.groups.push(g); }
    c = { id: db.nextId++, name: catName2, group: g.id, active: true };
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
        p = { id: db.nextId++, type: 'comum', code: fmtCode(db.nextCode++), name: '', desc: '', cat, feat: false, active: true, sugs: [], photo: '', ings: [], steps: [] };
        db.products.push(p); n++;
      } else u++;
      Object.assign(p, { name: it.name, desc: it.desc || (it.existing ? p.desc : ''), cat, active: it.active, feat: it.feat, sellLoja: it.sellLoja, sellDelivery: it.sellDelivery });
      if (it.ings) p.ings = it.ings;
      if (it.loja) t.prices[p.code] = it.loja;
      if (it.delivery) t.delivery[p.code] = it.delivery; else if (it.loja) delete t.delivery[p.code];
    });
    if (!persist()) { toast('Não consegui salvar no navegador', true); return; }
    pending = null;
    $('impBox').hidden = true;
    toast('Importação concluída: ' + n + (n === 1 ? ' novo' : ' novos') + ', ' + u + (u === 1 ? ' atualizado' : ' atualizados'));
  });

  renderBrand();
  // o portal abre no primeiro item do menu
  show('lojas');
})();
