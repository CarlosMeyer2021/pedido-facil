// Pedido Fácil — área de administração (só do dono do sistema).
// Por enquanto os dados ficam no navegador; com o Supabase, essa página passa a exigir login de administrador.
(function () {
  const KEY = 'pedidoFacil.admin.v1';
  const STATUS = { teste: 'Em teste', ativo: 'Ativo', atrasado: 'Pagamento atrasado', bloqueado: 'Bloqueado', cancelado: 'Cancelado' };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const digits = (v) => String(v).replace(/\D/g, '');
  const num = (p) => (typeof p === 'number' ? p : parseFloat(String(p).replace(/\./g, '').replace(',', '.')) || 0);
  const money = (v) => 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const upper = (s) => String(s).toLocaleUpperCase('pt-BR');
  const xSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  function maskPrice(v) {
    const d = digits(v).replace(/^0+/, '').slice(0, 9);
    if (!d) return '';
    return (parseInt(d, 10) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function maskPhone(v) {
    const d = digits(v).slice(0, 11);
    if (d.length <= 2) return d.length ? '(' + d : '';
    if (d.length <= 6) return '(' + d.slice(0, 2) + ') ' + d.slice(2);
    if (d.length <= 10) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 6) + '-' + d.slice(6);
    return '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7);
  }
  // CPF (11 dígitos) ou CNPJ (14 dígitos)
  function maskDoc(v) {
    const d = digits(v).slice(0, 14);
    if (d.length <= 11) return d.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1-$2');
    return d.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2');
  }
  function docValido(v) {
    const d = digits(v);
    if (/^(\d)\1+$/.test(d)) return false;
    if (d.length === 11) {
      const dv = (n) => { let s = 0; for (let i = 0; i < n; i++) s += +d[i] * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
      return dv(9) === +d[9] && dv(10) === +d[10];
    }
    if (d.length === 14) {
      const calc = (len) => {
        const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
        const s = w.reduce((a, x, i) => a + x * +d[i], 0) % 11;
        return s < 2 ? 0 : 11 - s;
      };
      return calc(12) === +d[12] && calc(13) === +d[13];
    }
    return false;
  }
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

  function load() {
    try { const d = JSON.parse(localStorage.getItem(KEY)); if (d && Array.isArray(d.contas)) return d; } catch (e) { /* sem storage */ }
    return { nextId: 1, contas: [] };
  }
  const db = load();
  function persist() { try { localStorage.setItem(KEY, JSON.stringify(db)); return true; } catch (e) { return false; } }

  const contaTotal = (c) => c.lojas.reduce((a, l) => a + num(l.price), 0);
  const today = () => new Date().toISOString().slice(0, 10);

  // ---------- lista ----------
  let filter = 'todos';
  function renderKpis() {
    const vivos = db.contas.filter((c) => c.status !== 'cancelado');
    const pagantes = db.contas.filter((c) => c.status === 'ativo' || c.status === 'atrasado');
    const mrr = pagantes.reduce((a, c) => a + contaTotal(c), 0);
    const atraso = db.contas.filter((c) => c.status === 'atrasado');
    const lojas = vivos.reduce((a, c) => a + c.lojas.length, 0);
    $('kpis').innerHTML = `
      <div class="kpi"><span>Clientes</span><strong>${vivos.length}</strong><small>${db.contas.filter((c) => c.status === 'teste').length} em teste</small></div>
      <div class="kpi"><span>Lojas</span><strong>${lojas}</strong><small>somando todos os clientes</small></div>
      <div class="kpi"><span>Receita mensal</span><strong>${money(mrr)}</strong><small>ativos e atrasados</small></div>
      <div class="kpi${atraso.length ? ' bad' : ''}"><span>Atrasados</span><strong>${atraso.length}</strong><small>${money(atraso.reduce((a, c) => a + contaTotal(c), 0))} em aberto por mês</small></div>`;
  }
  function renderContas() {
    renderKpis();
    const q = $('contaSearch').value.trim().toLowerCase();
    const qd = digits(q);
    const list = db.contas.filter((c) => (filter === 'todos' || c.status === filter) &&
      (!q || c.name.toLowerCase().includes(q) || (qd && (digits(c.doc).includes(qd) || digits(c.phone).includes(qd)))));
    if (!db.contas.length) { $('contaRows').innerHTML = '<tr><td colspan="5" class="muted">Nenhum cliente ainda. Clique em "+ Novo cliente".</td></tr>'; return; }
    if (!list.length) { $('contaRows').innerHTML = '<tr><td colspan="5" class="muted">Nenhum cliente nesse filtro.</td></tr>'; return; }
    $('contaRows').innerHTML = list.map((c) => {
      const over = c.limit && c.lojas.length > c.limit;
      return `<tr>
        <td><button type="button" class="linkish" data-cid="${c.id}">${esc(c.name)}</button><br><small class="muted">${esc(c.owner || '')}${c.owner && c.phone ? ' · ' : ''}${esc(c.phone || '')}</small></td>
        <td><span class="st st-${c.status}">${STATUS[c.status]}</span></td>
        <td class="num">${c.lojas.length}${c.limit ? ' de ' + c.limit : ''}${over ? ' <b class="price-missing">acima do plano</b>' : ''}</td>
        <td class="num">${money(contaTotal(c))}</td>
        <td>${c.due ? 'Dia ' + c.due : '—'}</td>
      </tr>`;
    }).join('');
  }
  $('contaSearch').addEventListener('input', renderContas);
  document.querySelector('.filter').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-st]');
    if (!b) return;
    filter = b.dataset.st;
    document.querySelectorAll('.filter button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    renderContas();
  });
  $('contaRows').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cid]');
    if (!b) return;
    editing = +b.dataset.cid;
    form = JSON.parse(JSON.stringify(db.contas.find((c) => c.id === editing)));
    fillForm(); setMode('form');
  });

  // ---------- formulário ----------
  let editing = null;
  let form = blank();
  function blank() { return { name: '', doc: '', owner: '', phone: '', email: '', status: 'teste', since: today(), due: '', limit: '', lojas: [], note: '' }; }
  const F = { aName: 'name', aDoc: 'doc', aOwner: 'owner', aPhone: 'phone', aEmail: 'email', aStatus: 'status', aSince: 'since', aDue: 'due', aLimit: 'limit', aNote: 'note' };
  function setMode(m) { $('view-contas').dataset.mode = m; window.scrollTo(0, 0); }
  function fillForm() {
    Object.keys(F).forEach((id) => { $(id).value = form[F[id]] || ''; });
    $('aStatus').value = form.status;
    $('contaFormTitle').textContent = editing ? 'Editar cliente' : 'Cadastrar cliente';
    $('aDel').hidden = !editing;
    $('aErr').textContent = '';
    renderLojas();
  }
  function renderLojas() {
    $('aLojas').innerHTML = form.lojas.map((l, i) => `
      <li class="citem">
        <span class="cname"><strong>${esc(l.code ? l.code + ' · ' : '')}${esc(l.name)}</strong><small>Mensalidade</small></span>
        <input class="promo" data-lp="${i}" inputmode="numeric" placeholder="0,00" value="${l.price ? maskPrice(num(l.price).toFixed(2)) : ''}" aria-label="Mensalidade da loja ${esc(l.name)}">
        <button type="button" class="x" data-ldel="${i}" aria-label="Tirar loja ${esc(l.name)}">${xSvg}</button>
      </li>`).join('');
    renderTotal();
  }
  function renderTotal() {
    const lim = parseInt(form.limit, 10) || 0;
    const over = lim && form.lojas.length > lim;
    $('aTotal').innerHTML = `<span>${form.lojas.length} ${form.lojas.length === 1 ? 'loja' : 'lojas'}${lim ? ' de ' + lim + ' do plano' : ''}</span><strong>${money(contaTotal(form))} por mês</strong>${over ? '<span class="price-missing">Acima do limite do plano</span>' : ''}`;
  }
  onMask('aPhone', maskPhone);
  onMask('aDoc', maskDoc);
  onMask('aDue', (v) => digits(v).slice(0, 2));
  onMask('aLimit', (v) => digits(v).slice(0, 3));
  onMask('aLojaPrice', maskPrice);
  $('aLojaCode').addEventListener('input', (e) => { e.target.value = upper(e.target.value).replace(/[^A-Z0-9-]/g, ''); });
  $('aLimit').addEventListener('input', () => { form.limit = $('aLimit').value; renderTotal(); });

  function addLoja() {
    const code = $('aLojaCode').value.trim();
    const name = $('aLojaName').value.trim();
    const price = $('aLojaPrice').value;
    if (!name) { toast('Digite o nome da loja', true); $('aLojaName').focus(); return; }
    if (code && form.lojas.some((l) => l.code === code)) { toast('Já existe uma loja com o código ' + code, true); $('aLojaCode').focus(); return; }
    form.lojas.push({ code, name, price });
    $('aLojaCode').value = ''; $('aLojaName').value = ''; $('aLojaPrice').value = '';
    renderLojas();
    toast('Loja adicionada');
    $('aLojaCode').focus();
  }
  $('aAddLoja').addEventListener('click', addLoja);
  ['aLojaCode', 'aLojaName', 'aLojaPrice'].forEach((id) => $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addLoja(); } }));
  $('aLojas').addEventListener('input', (e) => {
    const i = e.target.dataset.lp;
    if (i === undefined) return;
    e.target.value = maskPrice(e.target.value);
    form.lojas[+i].price = e.target.value;
    renderTotal();
  });
  $('aLojas').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ldel]');
    if (!b) return;
    form.lojas.splice(+b.dataset.ldel, 1);
    renderLojas();
  });

  $('newConta').addEventListener('click', () => { editing = null; form = blank(); fillForm(); setMode('form'); $('aName').focus(); });
  document.querySelector('[data-back]').addEventListener('click', () => { editing = null; setMode('list'); renderContas(); });
  $('aDel').addEventListener('click', () => {
    if (!editing) return;
    if (!window.confirm('Excluir o cliente ' + form.name + '? Se ele só parou de pagar, prefira marcar como Cancelado.')) return;
    db.contas = db.contas.filter((c) => c.id !== editing);
    editing = null; persist(); setMode('list'); renderContas(); toast('Cliente excluído');
  });
  $('contaForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if ($('aLojaName').value.trim()) addLoja();
    Object.keys(F).forEach((id) => { form[F[id]] = $(id).value.trim(); });
    const err = (m, el) => { $('aErr').textContent = m; if (el) el.focus(); };
    if (!form.name) return err('Informe o nome do cliente.', $('aName'));
    if (form.doc && !docValido(form.doc)) return err('CNPJ ou CPF inválido. Confira ou deixe em branco.', $('aDoc'));
    if (digits(form.phone).length < 10) return err('Informe o WhatsApp do cliente com DDD.', $('aPhone'));
    if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) return err('E-mail inválido.', $('aEmail'));
    if (form.due && (+form.due < 1 || +form.due > 31)) return err('Dia de vencimento deve ser de 1 a 31.', $('aDue'));
    if (editing) db.contas = db.contas.map((c) => (c.id === editing ? { ...form, id: editing } : c));
    else { editing = db.nextId++; db.contas.push({ ...form, id: editing }); }
    form.id = editing;
    persist(); fillForm(); renderContas();
    toast('Cliente salvo · ' + money(contaTotal(form)) + ' por mês');
  });

  // limpa o aviso de erro assim que o usuário corrige algum campo
  $('contaForm').addEventListener('input', () => { $('aErr').textContent = ''; });

  renderContas();
})();
