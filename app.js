// Pedido Fácil — portal do lojista (versão sem banco: dados no navegador via localStorage)
(function () {
  const KEY = 'pedidoFacil.v1';
  const CAT = { carne: 'Hambúrguer de carne', frango: 'Hambúrguer de frango', acomp: 'Acompanhamentos', bebida: 'Bebidas', doce: 'Sobremesas' };
  const UPS = [{ id: 'dupla', label: 'Carne dupla', short: 'CARNE DUPLA', price: 9 }, { id: 'combo', label: 'Virar combo: batata + refri', short: 'COMBO BATATA+REFRI', price: 15.9 }];

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (p) => parseFloat(String(p).replace(/\./g, '').replace(',', '.')) || 0;
  const money = (v) => 'R$ ' + v.toFixed(2).replace('.', ',');
  const pad = (n) => String(n).padStart(2, '0');
  const fmtCode = (n) => String(n).padStart(4, '0');
  // na visão do cliente: só a primeira letra maiúscula (X-SALADA → X-salada)
  const forClient = (s) => { const t = String(s).toLocaleLowerCase('pt-BR'); return t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1); };
  const burgerSvg = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11a8 6 0 0 1 16 0z"/><path d="M3 14h18"/><path d="M5 17h14v1a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z"/></svg>`;

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY));
      if (d && Array.isArray(d.products)) return d;
    } catch (e) { /* sem storage */ }
    return { store: 'Minha Lanchonete', nextId: 1, orderNo: 1, products: [] };
  }
  // garante o formato atual: código sequencial no produto, preço só na tabela de preço
  function migrate(d) {
    d.prices = d.prices || {};
    d.combos = d.combos || [];
    d.nextCode = d.nextCode || 1;
    d.products.forEach((p) => {
      p.name = String(p.name).toLocaleUpperCase('pt-BR');
      if (!p.code) p.code = fmtCode(d.nextCode++);
      if (p.price !== undefined) {
        if (num(p.price) && !d.prices[p.code]) d.prices[p.code] = num(p.price);
        delete p.price;
      }
    });
    return d;
  }
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(db)); return true; }
    catch (e) { return false; }
  }

  let db = migrate(load());
  persist();
  const priceOf = (code) => (db.prices[code] ? db.prices[code] : 0);
  const priceText = (code) => (priceOf(code) ? money(priceOf(code)) : 'Sem preço');
  let editing = null;
  let form = blank();
  let sim = { removed: [], ups: [], open: false };

  function blank() {
    return { code: '', name: '', desc: '', cat: 'carne', feat: false, ups: true, photo: '', ings: [] };
  }

  // ---------- lista ----------
  function renderList() {
    const ul = $('plist');
    if (!db.products.length) {
      ul.innerHTML = '<li class="empty">Nenhum produto ainda. Clique em "+ Novo produto".</li>';
      return;
    }
    ul.innerHTML = db.products.map((p, i) => `
      <li class="pitem${p.id === editing ? ' editing' : ''}">
        <div class="arrows">
          <button type="button" data-act="up" data-i="${i}" aria-label="Subir ${esc(p.name)}" ${i === 0 ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg></button>
          <button type="button" data-act="down" data-i="${i}" aria-label="Descer ${esc(p.name)}" ${i === db.products.length - 1 ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
        </div>
        <span class="pos">${i + 1}</span>
        ${p.photo ? `<img class="thumb" src="${p.photo}" alt="">` : '<span class="thumb" aria-hidden="true"></span>'}
        <button type="button" class="pinfo" data-act="edit" data-i="${i}">
          <strong>${esc(p.name)}</strong>
          <span>Cód. ${p.code} · ${CAT[p.cat]} · ${priceOf(p.code) ? money(priceOf(p.code)) : '<b class="price-missing">sem preço na tabela</b>'} · ${p.ings.length} itens na ficha</span>
        </button>
        <button type="button" class="star" data-act="star" data-i="${i}" aria-pressed="${p.feat}" aria-label="Destaque ${esc(p.name)}"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg></button>
      </li>`).join('');
  }

  $('plist').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const i = +b.dataset.i;
    const arr = db.products;
    if (b.dataset.act === 'up' && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
    if (b.dataset.act === 'down' && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
    if (b.dataset.act === 'star') arr[i].feat = !arr[i].feat;
    if (b.dataset.act === 'edit') { editing = arr[i].id; form = JSON.parse(JSON.stringify(arr[i])); fillForm(); mode('produtos', 'form'); }
    persist();
    renderList();
  });

  // ---------- formulário ----------
  function fillForm() {
    $('formTitle').textContent = editing ? 'Editar produto' : 'Cadastrar produto';
    $('fName').value = form.name;
    $('fDesc').value = form.desc;
    $('fCode').value = form.code;
    $('genCode').disabled = !!form.code;
    $('fCat').value = form.cat;
    $('fUps').checked = form.ups;
    $('fFeat').checked = form.feat;
    $('delBtn').hidden = !editing;
    $('err').textContent = '';
    setPhoto(form.photo);
    renderIngs();
  }

  function setPhoto(src) {
    $('photoImg').hidden = !src;
    if (src) $('photoImg').src = src; else $('photoImg').removeAttribute('src');
    $('photoHint').hidden = !!src;
  }

  function renderIngs() {
    $('ings').innerHTML = form.ings.map((g, i) => `
      <li class="ing">
        <span>${esc(g.name)}</span>
        <div class="seg" role="group" aria-label="${esc(g.name)}">
          <button type="button" data-ing="set" data-v="1" data-i="${i}" aria-pressed="${g.removable}">Cliente pode tirar</button>
          <button type="button" data-ing="set" data-v="0" data-i="${i}" aria-pressed="${!g.removable}">Cliente não pode tirar</button>
        </div>
        <button type="button" class="x" data-ing="del" data-i="${i}" aria-label="Excluir ${esc(g.name)}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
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
  let toastTimer = null;
  function toast(msg, warn) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.toggle('warn', !!warn);
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
  }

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
  $('newIng').addEventListener('paste', (e) => {
    const t = (e.clipboardData || window.clipboardData).getData('text');
    if (/[\n\r,;]/.test(t)) { e.preventDefault(); addIngs($('newIng').value + '\n' + t); $('newIng').value = ''; }
  });
  // preço inteligente: digita só números e os centavos se montam (3290 → 32,90)
  function maskPrice(v) {
    const d = String(v).replace(/\D/g, '').replace(/^0+/, '').slice(0, 9);
    if (!d) return '';
    const cents = parseInt(d, 10);
    return (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  // nome do produto sempre em maiúsculas
  $('fName').addEventListener('input', (e) => {
    const s = e.target.selectionStart, en = e.target.selectionEnd;
    e.target.value = e.target.value.toLocaleUpperCase('pt-BR');
    e.target.setSelectionRange(s, en);
  });

  // código sequencial: o lojista não digita, só gera
  $('genCode').addEventListener('click', () => {
    if (form.code) return;
    form.code = fmtCode(db.nextCode++);
    persist();
    $('fCode').value = form.code;
    $('genCode').disabled = true;
    toast('Código ' + form.code + ' gerado');
  });

  $('addIng').addEventListener('click', addIng);
  $('newIng').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addIng(); } });

  $('photoInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    shrinkImage(file, 600, (url) => { form.photo = url; setPhoto(url); });
    e.target.value = '';
  });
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

  $('newBtn').addEventListener('click', () => { editing = null; form = blank(); fillForm(); renderList(); mode('produtos', 'form'); $('fName').focus(); });

  $('delBtn').addEventListener('click', () => {
    if (!editing) return;
    const used = db.combos.find((c) => c.items.some((it) => it.code === form.code));
    if (used) { toast('Esse produto está no combo ' + used.name + '. Tire ele do combo antes.', true); return; }
    delete db.prices[form.code];
    db.products = db.products.filter((p) => p.id !== editing);
    editing = null; form = blank();
    persist(); fillForm(); renderList(); mode('produtos', 'list'); toast('Produto excluído');
  });

  $('pform').addEventListener('submit', (e) => {
    e.preventDefault();
    // se ficou ingrediente digitado sem clicar em "Adicionar à ficha técnica", entra na ficha ao salvar
    if ($('newIng').value.trim()) { addIngs($('newIng').value, true); $('newIng').value = ''; }
    form.name = $('fName').value.trim().toLocaleUpperCase('pt-BR');
    form.desc = $('fDesc').value.trim();
    form.cat = $('fCat').value;
    form.ups = $('fUps').checked;
    form.feat = $('fFeat').checked;
    if (!form.name) { $('err').textContent = 'Dê um nome ao produto.'; $('fName').focus(); return; }
    if (!form.code) { $('err').textContent = 'Clique em "Gerar código".'; $('genCode').focus(); return; }

    if (editing) {
      db.products = db.products.map((p) => (p.id === editing ? { ...form, id: editing } : p));
    } else {
      editing = db.nextId++;
      db.products.push({ ...form, id: editing });
    }
    form.id = editing;
    const saved = persist();
    $('err').textContent = saved ? '' : 'Não consegui salvar no navegador (foto grande demais?).';
    fillForm();
    renderList();
    openModal();
    if (!priceOf(form.code)) toast('Produto salvo. Falta definir o preço na Tabela de preço.', true);
  });

  // ---------- pop-up de pré-visualização ----------
  function current() { return db.products.find((p) => p.id === editing); }

  function renderPhone() {
    const p = current();
    if (!p) return;
    const isLanche = p.cat === 'carne' || p.cat === 'frango';
    const upSum = UPS.filter((u) => sim.ups.includes(u.id)).reduce((a, u) => a + u.price, 0);
    $('phone').innerHTML = `
      <div class="ph-img">
        ${p.feat ? '<span class="tag">Destaque</span>' : ''}
        ${p.photo ? `<img src="${p.photo}" alt="">` : burgerSvg(64)}
      </div>
      <div class="ph-body">
        <div>
          <div class="ph-name">${esc(forClient(p.name))}</div>
          ${p.desc ? `<div class="ph-desc">${esc(p.desc)}</div>` : ''}
          ${priceOf(p.code) ? `<div class="ph-price">${money(priceOf(p.code))}</div>` : '<div class="price-missing">Preço não definido na tabela</div>'}
        </div>
        ${p.ings.some((g) => g.removable) ? `
          <div class="ph-edit">
            <button type="button" class="ph-toggle" id="phToggle" aria-expanded="${sim.open}" aria-controls="phIngs">
              <span>Alterar itens do lanche${sim.removed.length ? `<small>${sim.removed.length === 1 ? '1 item retirado' : sim.removed.length + ' itens retirados'}</small>` : ''}</span>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            <ul class="ph-ings" id="phIngs" ${sim.open ? '' : 'hidden'}>
              ${p.ings.filter((g) => g.removable).map((g) => {
                const off = sim.removed.includes(g.name);
                return `<li class="ph-ing${off ? ' off' : ''}"><span>${esc(g.name)}</span>${g.removable ? `<button type="button" data-sim="${esc(g.name)}" aria-label="${off ? 'Voltar' : 'Tirar'} ${esc(g.name)}">${off ? '+' : '−'}</button>` : ''}</li>`;
              }).join('')}
            </ul>
          </div>` : ''}
        ${isLanche && p.ups ? `
          <div class="ph-title">Turbine seu lanche</div>
          <div class="ph-ups">
            ${UPS.map((u) => `<label class="ph-up"><input type="checkbox" data-up="${u.id}" ${sim.ups.includes(u.id) ? 'checked' : ''}><span>${u.label}</span><b>+ ${money(u.price)}</b></label>`).join('')}
          </div>` : ''}
        <button type="button" class="btn-primary" id="simBtn">Simular pedido · ${money(priceOf(p.code) + upSum)}</button>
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
    if (e.target.closest('#phToggle')) { sim.open = !sim.open; renderPhone(); $('phToggle').focus(); return; }
    if (e.target.closest('#simBtn')) makeCupom();
  });
  $('phone').addEventListener('change', (e) => {
    const id = e.target.dataset && e.target.dataset.up;
    if (!id) return;
    sim.ups = e.target.checked ? sim.ups.concat([id]) : sim.ups.filter((x) => x !== id);
    clearCupom(); renderPhone();
  });

  function clearCupom() { $('cupom').hidden = true; $('cupomEmpty').hidden = false; }

  function makeCupom() {
    const p = current();
    if (!p) return;
    const ups = UPS.filter((u) => sim.ups.includes(u.id));
    const total = priceOf(p.code) + ups.reduce((a, u) => a + u.price, 0);
    const d = new Date();
    const W = 32;
    const center = (t) => ' '.repeat(Math.max(0, Math.floor((W - t.length) / 2))) + t;
    const right = (l, r) => l + ' '.repeat(Math.max(1, W - l.length - r.length)) + r;
    const L = [
      center(db.store.toUpperCase()),
      center('PEDIDO #' + String(db.orderNo).padStart(4, '0') + ' · SIMULAÇÃO'),
      center(pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())),
      '-'.repeat(W),
      right('1x ' + p.name.toUpperCase(), money(priceOf(p.code)))
    ];
    ups.forEach((u) => L.push(right('   + ' + u.short, money(u.price))));
    if (sim.removed.length) {
      L.push('   OBS:');
      sim.removed.forEach((n) => L.push('   >> SEM ' + n.toUpperCase()));
    }
    L.push('-'.repeat(W), right('TOTAL', money(total)), '', 'Pagamento: combinar no WhatsApp', 'Origem: cardápio digital');
    // itens retirados em negrito no cupom
    $('cupom').innerHTML = L.map((l) => (l.startsWith('   >> SEM ') ? '<b>' + esc(l) + '</b>' : esc(l))).join('\n');
    $('cupom').hidden = false;
    $('cupomEmpty').hidden = true;
  }

  let lastFocus = null;
  function openModal() {
    sim = { removed: [], ups: [], open: false };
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

  // ---------- máscaras ----------
  const digits = (v) => String(v).replace(/\D/g, '');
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
  const onMask = (id, fn) => $(id).addEventListener('input', (e) => { e.target.value = fn(e.target.value); });
  onMask('kPhone', maskPhone); onMask('ePhone', maskPhone); onMask('eCnpj', maskCnpj);
  onMask('cliSearch', (v) => (/^[\d()\s-]+$/.test(v) ? maskPhone(v) : v));

  // ---------- dados da empresa ----------
  db.company = db.company || { name: db.store || '', phone: '', cnpj: '', legal: '', street: '', num: '', hood: '', city: '', hours: '', logo: '' };
  const EMP = { eName: 'name', ePhone: 'phone', eCnpj: 'cnpj', eLegal: 'legal', eStreet: 'street', eNum: 'num', eHood: 'hood', eCity: 'city', eHours: 'hours' };
  let empLogo = db.company.logo;
  function renderBrand() {
    $('storeName').textContent = db.company.name || 'Minha empresa';
    $('brandLogo').innerHTML = db.company.logo ? `<img src="${db.company.logo}" alt="">` : 'PF';
  }
  function fillEmpresa() {
    Object.keys(EMP).forEach((id) => { $(id).value = db.company[EMP[id]] || ''; });
    empLogo = db.company.logo;
    setLogo(empLogo);
    $('eErr').textContent = '';
  }
  function setLogo(src) {
    $('empLogoImg').hidden = !src;
    if (src) $('empLogoImg').src = src; else $('empLogoImg').removeAttribute('src');
    $('empLogoHint').hidden = !!src;
    $('eLogoDel').hidden = !src;
  }
  $('empLogoInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    shrinkImage(file, 400, (url) => { empLogo = url; setLogo(url); });
    e.target.value = '';
  });
  $('eLogoDel').addEventListener('click', () => { empLogo = ''; setLogo(''); });
  $('empForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = {};
    Object.keys(EMP).forEach((id) => { v[EMP[id]] = $(id).value.trim(); });
    if (!v.name) { $('eErr').textContent = 'Informe o nome da empresa.'; $('eName').focus(); return; }
    if (digits(v.phone).length < 10) { $('eErr').textContent = 'Informe o WhatsApp que recebe os pedidos.'; $('ePhone').focus(); return; }
    if (v.cnpj && !cnpjValido(v.cnpj)) { $('eErr').textContent = 'CNPJ inválido. Confira ou deixe em branco.'; $('eCnpj').focus(); return; }
    db.company = { ...v, logo: empLogo };
    db.store = v.name;
    const ok = persist();
    $('eErr').textContent = ok ? '' : 'Não consegui salvar no navegador (logo grande demais?).';
    renderBrand();
    if (ok) toast('Dados da empresa salvos');
  });

  // ---------- clientes ----------
  db.customers = db.customers || [];
  let kEditing = null;
  const KF = { kPhone: 'phone', kName: 'name', kStreet: 'street', kNum: 'num', kHood: 'hood', kComp: 'comp', kRef: 'ref', kNote: 'note' };
  function renderClientes() {
    const q = $('cliSearch').value.trim();
    const qd = digits(q), ql = q.toLowerCase();
    const list = db.customers.filter((k) => !q || (qd && digits(k.phone).includes(qd)) || k.name.toLowerCase().includes(ql));
    if (!db.customers.length && qd.length < 10) { $('cliList').innerHTML = '<li class="empty">Nenhum cliente cadastrado ainda. Digite o telefone na busca ou clique em "+ Novo cliente".</li>'; return; }
    if (!list.length) { $('cliList').innerHTML = `<li class="empty">Nenhum cliente com esse telefone.${qd.length >= 10 ? '<br><button type="button" class="btn-ghost" id="cliFromSearch" style="margin-top:10px">Cadastrar este telefone</button>' : ''}</li>`; return; }
    $('cliList').innerHTML = list.map((k) => `
      <li class="pitem${k.id === kEditing ? ' editing' : ''}">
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
    kEditing = k.id; fillCliente(k); renderClientes(); mode('clientes', 'form');
  });
  $('newCli').addEventListener('click', () => { kEditing = null; fillCliente(null); renderClientes(); mode('clientes', 'form'); $('kPhone').focus(); });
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

  // ---------- navegação ----------
  function mode(view, m) {
    $('view-' + view).dataset.mode = m;
    window.scrollTo(0, 0);
  }
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => {
    const main = b.closest('main');
    main.dataset.mode = 'list';
    if (main.id === 'view-produtos') { editing = null; form = blank(); fillForm(); renderList(); }
    if (main.id === 'view-combos') { cEditing = null; cForm = blankCombo(); renderCombos(); }
    if (main.id === 'view-clientes') { kEditing = null; renderClientes(); }
    window.scrollTo(0, 0);
  }));
  function show(view) {
    ['produtos', 'precos', 'combos', 'clientes', 'empresa'].forEach((v) => { $('view-' + v).hidden = v !== view; });
    document.querySelectorAll('.topnav [data-view]').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === view);
      if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    ['produtos', 'combos', 'clientes'].forEach((v) => { $('view-' + v).dataset.mode = 'list'; });
    if (view === 'produtos') { editing = null; form = blank(); fillForm(); renderList(); }
    if (view === 'precos') renderPrices();
    if (view === 'combos') { cEditing = null; cForm = blankCombo(); renderCombos(); renderComboForm(); }
    if (view === 'clientes') { kEditing = null; renderClientes(); fillCliente(null); }
    if (view === 'empresa') fillEmpresa();
  }
  document.querySelectorAll('.topnav [data-view]').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));

  // ---------- tabela de preço ----------
  function renderPrices() {
    const q = $('priceSearch').value.trim().toLowerCase();
    const rows = db.products.filter((p) => !q || p.code.includes(q) || p.name.toLowerCase().includes(q));
    if (!db.products.length) { $('priceRows').innerHTML = '<tr><td colspan="4" class="muted">Cadastre produtos para precificar.</td></tr>'; return; }
    if (!rows.length) { $('priceRows').innerHTML = '<tr><td colspan="4" class="muted">Nenhum produto encontrado.</td></tr>'; return; }
    rows.sort((a, b) => a.code.localeCompare(b.code));
    $('priceRows').innerHTML = rows.map((p) => {
      const v = priceOf(p.code);
      return `<tr>
        <td class="code">${p.code}</td>
        <td>${esc(p.name)}</td>
        <td>${CAT[p.cat]}</td>
        <td class="num"><input data-code="${p.code}" inputmode="numeric" placeholder="0,00" value="${v ? maskPrice(v.toFixed(2)) : ''}" class="${v ? '' : 'missing'}" aria-label="Preço de ${esc(p.name)}"></td>
      </tr>`;
    }).join('');
  }
  $('priceSearch').addEventListener('input', renderPrices);
  $('priceRows').addEventListener('input', (e) => {
    const code = e.target.dataset.code;
    if (!code) return;
    e.target.value = maskPrice(e.target.value);
    const v = num(e.target.value);
    if (v) db.prices[code] = v; else delete db.prices[code];
    e.target.classList.toggle('missing', !v);
    persist();
  });
  $('priceRows').addEventListener('change', (e) => {
    if (e.target.dataset.code) toast(num(e.target.value) ? 'Preço do código ' + e.target.dataset.code + ' salvo' : 'Produto ' + e.target.dataset.code + ' ficou sem preço', !num(e.target.value));
  });

  // ---------- combos ----------
  let cEditing = null;
  let cForm = blankCombo();
  function blankCombo() { return { code: '', name: '', desc: '', feat: false, items: [] }; }
  const productBy = (code) => db.products.find((p) => p.code === code);
  const itemPrice = (it) => (it.promo ? num(it.price) : priceOf(it.code));
  const comboTotal = (c) => c.items.reduce((a, it) => a + itemPrice(it), 0);
  const comboTable = (c) => c.items.reduce((a, it) => a + priceOf(it.code), 0);

  function renderCombos() {
    const ul = $('clist');
    if (!db.combos.length) { ul.innerHTML = '<li class="empty">Nenhum combo ainda. Clique em "+ Novo combo".</li>'; return; }
    ul.innerHTML = db.combos.map((c, i) => `
      <li class="pitem${c.id === cEditing ? ' editing' : ''}">
        <button type="button" class="pinfo" data-ci="${i}">
          <strong>${esc(c.name)}</strong>
          <span>Cód. ${c.code} · ${c.items.length} itens · ${money(comboTotal(c))}</span>
        </button>
      </li>`).join('');
  }
  $('clist').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ci]');
    if (!b) return;
    const c = db.combos[+b.dataset.ci];
    cEditing = c.id; cForm = JSON.parse(JSON.stringify(c));
    renderCombos(); renderComboForm(); mode('combos', 'form');
  });

  function renderComboForm() {
    $('comboFormTitle').textContent = cEditing ? 'Editar combo' : 'Montar combo';
    $('cName').value = cForm.name;
    $('cDesc').value = cForm.desc;
    $('cCode').value = cForm.code;
    $('genComboCode').disabled = !!cForm.code;
    $('cFeat').checked = cForm.feat;
    $('cDel').hidden = !cEditing;
    $('cErr').textContent = '';
    $('cPick').innerHTML = db.products.length
      ? db.products.slice().sort((a, b) => a.code.localeCompare(b.code)).map((p) => `<option value="${p.code}">${p.code} · ${esc(p.name)} (${priceText(p.code)})</option>`).join('')
      : '<option value="">Cadastre produtos primeiro</option>';
    renderComboItems();
  }

  function renderComboItems() {
    $('citems').innerHTML = cForm.items.map((it, i) => {
      const p = productBy(it.code);
      const tab = priceOf(it.code);
      return `<li class="citem">
        <span class="cname"><strong>${esc(p ? p.name : 'Produto removido')}</strong>${tab ? `<small>Cód. ${it.code} · tabela ${money(tab)}</small>` : `<small class="bad">Cód. ${it.code} · sem preço na tabela</small>`}</span>
        <div class="seg price-seg" role="group" aria-label="Preço de ${esc(p ? p.name : '')}">
          <button type="button" data-cit="tab" data-pv="tab" data-i="${i}" aria-pressed="${!it.promo}">Preço da tabela</button>
          <button type="button" data-cit="promo" data-pv="promo" data-i="${i}" aria-pressed="${!!it.promo}">Preço promocional</button>
        </div>
        ${it.promo ? `<input class="promo" data-ci-price="${i}" inputmode="numeric" placeholder="0,00" value="${it.price ? maskPrice(num(it.price).toFixed(2)) : ''}" aria-label="Preço promocional">` : ''}
        <button type="button" class="x" data-cit="del" data-i="${i}" aria-label="Tirar do combo"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </li>`;
    }).join('');
    renderComboTotal();
  }
  function renderComboTotal() {
    if (!cForm.items.length) { $('cTotal').innerHTML = '<span class="muted">Adicione os produtos que formam o combo.</span>'; return; }
    const total = comboTotal(cForm), tab = comboTable(cForm);
    $('cTotal').innerHTML = `<span>Total do combo</span><strong>${money(total)}</strong>${tab > total ? `<span class="save">Economia de ${money(tab - total)} sobre a tabela (${money(tab)})</span>` : ''}`;
  }

  $('cAdd').addEventListener('click', () => {
    const code = $('cPick').value;
    if (!code) { toast('Cadastre produtos antes de montar o combo', true); return; }
    cForm.items.push({ code, promo: false, price: '' });
    renderComboItems();
    toast(productBy(code).name + ' adicionado ao combo');
  });
  $('citems').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cit]');
    if (!b) return;
    const it = cForm.items[+b.dataset.i];
    if (b.dataset.cit === 'tab') it.promo = false;
    if (b.dataset.cit === 'promo') { it.promo = true; if (!it.price && priceOf(it.code)) it.price = maskPrice(priceOf(it.code).toFixed(2)); }
    if (b.dataset.cit === 'del') cForm.items.splice(+b.dataset.i, 1);
    renderComboItems();
    if (b.dataset.cit === 'promo') { const inp = document.querySelector(`[data-ci-price="${b.dataset.i}"]`); if (inp) inp.focus(); }
  });
  $('citems').addEventListener('input', (e) => {
    const i = e.target.dataset.ciPrice;
    if (i === undefined) return;
    e.target.value = maskPrice(e.target.value);
    cForm.items[+i].price = e.target.value;
    renderComboTotal();
  });
  $('cName').addEventListener('input', (e) => {
    const s = e.target.selectionStart, en = e.target.selectionEnd;
    e.target.value = e.target.value.toLocaleUpperCase('pt-BR');
    e.target.setSelectionRange(s, en);
  });
  $('genComboCode').addEventListener('click', () => {
    if (cForm.code) return;
    cForm.code = fmtCode(db.nextCode++);
    persist();
    $('cCode').value = cForm.code;
    $('genComboCode').disabled = true;
    toast('Código ' + cForm.code + ' gerado');
  });
  $('newCombo').addEventListener('click', () => { cEditing = null; cForm = blankCombo(); renderCombos(); renderComboForm(); mode('combos', 'form'); $('cName').focus(); });
  $('cDel').addEventListener('click', () => {
    if (!cEditing) return;
    db.combos = db.combos.filter((c) => c.id !== cEditing);
    cEditing = null; cForm = blankCombo();
    persist(); renderCombos(); renderComboForm(); mode('combos', 'list');
    toast('Combo excluído');
  });
  $('cform').addEventListener('submit', (e) => {
    e.preventDefault();
    cForm.name = $('cName').value.trim().toLocaleUpperCase('pt-BR');
    cForm.desc = $('cDesc').value.trim();
    cForm.feat = $('cFeat').checked;
    const err = (m, el) => { $('cErr').textContent = m; if (el) el.focus(); };
    if (!cForm.name) return err('Dê um nome ao combo.', $('cName'));
    if (!cForm.code) return err('Clique em "Gerar código".', $('genComboCode'));
    if (cForm.items.length < 2) return err('Um combo precisa de pelo menos 2 itens.', $('cPick'));
    const semPreco = cForm.items.find((it) => !itemPrice(it));
    if (semPreco) return err((productBy(semPreco.code) || {}).name + ' está sem preço. Use a tabela ou um preço promocional.');
    if (cEditing) db.combos = db.combos.map((c) => (c.id === cEditing ? { ...cForm, id: cEditing } : c));
    else { cEditing = db.nextId++; db.combos.push({ ...cForm, id: cEditing }); }
    cForm.id = cEditing;
    persist(); renderCombos(); renderComboForm();
    toast('Combo salvo · ' + money(comboTotal(cForm)));
  });

  renderBrand();
  fillForm();
  renderList();
})();
