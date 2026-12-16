// Pedido Fácil — conexão com o Supabase (login, tabelas, funções e fotos), sem biblioteca externa.
// A chave usada aqui é a pública (publishable): quem protege os dados são as regras de acesso (RLS) do banco.
(function () {
  const CFG = window.PF_CONFIG || {};
  const URL_ = String(CFG.url || '').replace(/\/+$/, '');
  const KEY = CFG.key || '';
  const SESS = 'pf.sessao.' + (CFG.app || 'app');

  // ---------- sessão (login) ----------
  let sess = null;
  try { sess = JSON.parse(localStorage.getItem(SESS)); } catch (e) { sess = null; }
  function saveSess(s) {
    sess = s;
    try { if (s) localStorage.setItem(SESS, JSON.stringify(s)); else localStorage.removeItem(SESS); } catch (e) { /* sem storage: fica só na memória */ }
  }
  function fromToken(t) {
    return {
      access_token: t.access_token,
      refresh_token: t.refresh_token,
      expires_at: t.expires_at || Math.floor(Date.now() / 1000) + (+t.expires_in || 3600),
      user: t.user || null
    };
  }

  class SbError extends Error {
    constructor(msg, status, code) { super(msg); this.status = status; this.code = code; }
  }
  // mensagens do Supabase em inglês que o lojista pode ver
  const TRADUZ = [
    [/invalid login credentials/i, 'E-mail ou senha incorretos.'],
    [/email not confirmed/i, 'Confirme seu e-mail antes de entrar. Procure a mensagem do Supabase na sua caixa de entrada (e no spam).'],
    [/user already registered/i, 'Este e-mail já tem cadastro. Use "Entrar" ou "Esqueci minha senha".'],
    [/password should be at least (\d+)/i, (m) => 'A senha precisa ter pelo menos ' + m[1] + ' caracteres.'],
    [/email rate limit|over_email_send_rate_limit/i, 'O sistema não conseguiu enviar o e-mail agora (limite de envios atingido). Fale com o Pedido Fácil.'],
    [/email address not authorized/i, 'O sistema ainda não está liberado para enviar e-mails para este endereço. Fale com o Pedido Fácil.'],
    [/rate limit|too many requests/i, 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.'],
    [/unable to validate email address|invalid format/i, 'E-mail inválido.'],
    [/jwt expired/i, 'Sua sessão expirou. Entre de novo.'],
    [/failed to fetch|networkerror|load failed/i, 'Sem conexão com o servidor. Confira a internet e tente de novo.'],
    [/row-level security|permission denied/i, 'Sem permissão para esta ação.'],
    [/duplicate key value.*produtos_conta_id_codigo/i, 'Já existe um produto com esse código.'],
    [/duplicate key value.*lojas_slug/i, 'Esse link já está em uso por outra loja. Escolha outro.'],
    [/duplicate key value.*lojas_conta_id_codigo|lojas_codigo/i, 'Já existe uma loja com esse código.'],
    [/duplicate key value.*tabelas_preco/i, 'Já existe uma tabela com esse nome.'],
    [/duplicate key value.*formas_pagamento_nome/i, 'Já existe uma forma de pagamento com esse nome.'],
    [/duplicate key value.*clientes_conta_id_telefone/i, 'Já existe um cliente com esse telefone.'],
    [/combo_precos/i, 'Falta rodar no banco o script 008 (preço dos itens do combo). Fale com o Pedido Fácil.'],
    [/duplicate key value/i, 'Esse registro já existe.'],
    [/violates foreign key constraint/i, 'Não dá para apagar: o registro está sendo usado em outro cadastro.'],
    [/lojas_slug_formato/i, 'O link precisa ter de 3 a 60 letras minúsculas, números ou hífen.']
  ];
  function traduz(msg) {
    msg = String(msg || 'Erro inesperado.');
    for (const [re, txt] of TRADUZ) {
      const m = msg.match(re);
      if (m) return typeof txt === 'function' ? txt(m) : txt;
    }
    return msg;
  }

  async function raw(method, path, opt) {
    opt = opt || {};
    const h = { apikey: KEY };
    if (opt.json !== undefined) h['Content-Type'] = 'application/json';
    if (opt.auth !== false && sess && sess.access_token) h.Authorization = 'Bearer ' + sess.access_token;
    Object.assign(h, opt.headers || {});
    let res;
    try {
      res = await fetch(URL_ + path, { method, headers: h, body: opt.json !== undefined ? JSON.stringify(opt.json) : opt.body });
    } catch (e) {
      throw new SbError(traduz(e.message), 0);
    }
    const text = await res.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
    if (!res.ok) {
      const d = data && typeof data === 'object' ? data : {};
      const msg = d.message || d.msg || d.error_description || d.error || (typeof data === 'string' && data) || ('Erro ' + res.status);
      throw new SbError(traduz(msg), res.status, d.code || d.error_code);
    }
    return data;
  }

  // renova o login antes de vencer
  let refreshing = null;
  async function ensureFresh() {
    if (!sess || !sess.refresh_token) return;
    if (sess.expires_at - 60 > Date.now() / 1000) return;
    if (!refreshing) {
      refreshing = raw('POST', '/auth/v1/token?grant_type=refresh_token', { json: { refresh_token: sess.refresh_token }, auth: false })
        .then((t) => saveSess(fromToken(t)))
        .catch((e) => { if (e.status >= 400 && e.status < 500) saveSess(null); throw e; })
        .finally(() => { refreshing = null; });
    }
    await refreshing;
  }
  async function call(method, path, opt) {
    await ensureFresh();
    try {
      return await raw(method, path, opt);
    } catch (e) {
      // token recusado: tenta renovar uma vez
      if (e.status === 401 && sess && sess.refresh_token) {
        sess.expires_at = 0;
        await ensureFresh();
        return raw(method, path, opt);
      }
      throw e;
    }
  }

  const auth = {
    session: () => sess,
    user: () => (sess && sess.user) || null,
    async signIn(email, password) {
      const t = await raw('POST', '/auth/v1/token?grant_type=password', { json: { email: String(email).trim(), password }, auth: false });
      saveSess(fromToken(t));
      return sess.user;
    },
    // cadastro: o Supabase manda um e-mail de confirmação que volta para redirectTo
    async signUp(email, password, redirectTo) {
      const q = redirectTo ? '?redirect_to=' + encodeURIComponent(redirectTo) : '';
      const r = await raw('POST', '/auth/v1/signup' + q, { json: { email: String(email).trim(), password }, auth: false });
      if (r && r.access_token) { saveSess(fromToken(r)); return { confirmar: false }; }
      return { confirmar: true };
    },
    async recover(email, redirectTo) {
      const q = redirectTo ? '?redirect_to=' + encodeURIComponent(redirectTo) : '';
      await raw('POST', '/auth/v1/recover' + q, { json: { email: String(email).trim() }, auth: false });
    },
    async updatePassword(password) {
      const u = await call('PUT', '/auth/v1/user', { json: { password } });
      if (sess) { sess.user = u; saveSess(sess); }
    },
    async signOut() {
      try { if (sess) await raw('POST', '/auth/v1/logout', { json: {} }); } catch (e) { /* sai mesmo assim */ }
      saveSess(null);
    },
    // volta do link do e-mail (confirmação de cadastro ou troca de senha): os dados vêm depois do # no endereço
    async fromLink() {
      const h = new URLSearchParams(location.hash.replace(/^#/, ''));
      if (h.get('error_description')) {
        history.replaceState(null, '', location.pathname + location.search);
        throw new SbError(h.get('error_description').replace(/\+/g, ' '), 400);
      }
      if (!h.get('access_token')) return null;
      const t = { access_token: h.get('access_token'), refresh_token: h.get('refresh_token'), expires_in: h.get('expires_in'), expires_at: +h.get('expires_at') || 0 };
      saveSess(fromToken(t));
      try { sess.user = await raw('GET', '/auth/v1/user'); saveSess(sess); } catch (e) { /* segue sem os dados do usuário */ }
      history.replaceState(null, '', location.pathname + location.search);
      return h.get('type') || 'login';
    }
  };

  // ---------- tabelas ----------
  const enc = (v) => encodeURIComponent(v === null ? 'null' : String(v));
  const inList = (arr) => '(' + arr.map((v) => '"' + String(v).replace(/"/g, '\\"') + '"').join(',') + ')';
  class Q {
    constructor(table) { this.t = table; this.f = []; this.m = 'GET'; this.cols = '*'; this.ord = []; this.lim = null; this.ret = true; }
    select(cols) { if (this.m === 'GET') this.cols = cols || '*'; else this.retCols = cols || '*'; return this; }
    eq(c, v) { this.f.push(c + '=eq.' + enc(v)); return this; }
    neq(c, v) { this.f.push(c + '=neq.' + enc(v)); return this; }
    gte(c, v) { this.f.push(c + '=gte.' + enc(v)); return this; }
    lte(c, v) { this.f.push(c + '=lte.' + enc(v)); return this; }
    lt(c, v) { this.f.push(c + '=lt.' + enc(v)); return this; }
    is(c, v) { this.f.push(c + '=is.' + enc(v)); return this; }
    in(c, arr) { this.f.push(c + '=in.' + encodeURIComponent(inList(arr))); return this; }
    order(c, o) { this.ord.push(c + '.' + (o && o.ascending === false ? 'desc' : 'asc')); return this; }
    limit(n) { this.lim = n; return this; }
    insert(rows) { this.m = 'POST'; this.body = rows; return this; }
    upsert(rows, o) { this.m = 'POST'; this.body = rows; this.onConflict = (o && o.onConflict) || null; this.merge = true; return this; }
    update(vals) { this.m = 'PATCH'; this.body = vals; return this; }
    delete() { this.m = 'DELETE'; return this; }
    url() {
      const p = [];
      if (this.m === 'GET') p.push('select=' + encodeURIComponent(this.cols));
      else p.push('select=' + encodeURIComponent(this.retCols || '*'));
      if (this.onConflict) p.push('on_conflict=' + encodeURIComponent(this.onConflict));
      p.push(...this.f);
      if (this.ord.length) p.push('order=' + this.ord.join(','));
      if (this.lim) p.push('limit=' + this.lim);
      return '/rest/v1/' + this.t + '?' + p.join('&');
    }
    run() {
      if ((this.m === 'PATCH' || this.m === 'DELETE') && !this.f.length) return Promise.reject(new SbError('Alteração sem filtro bloqueada.', 400));
      const prefer = [];
      if (this.m !== 'GET') prefer.push('return=representation');
      if (this.merge) prefer.push('resolution=merge-duplicates');
      return call(this.m, this.url(), { json: this.m === 'GET' || this.m === 'DELETE' ? undefined : this.body, headers: prefer.length ? { Prefer: prefer.join(',') } : {} })
        .then((d) => d || []);
    }
    then(ok, fail) { return this.run().then(ok, fail); }
    catch(fail) { return this.run().catch(fail); }
  }

  // ---------- fotos (Storage) ----------
  const storage = {
    publicUrl: (bucket, path) => URL_ + '/storage/v1/object/public/' + bucket + '/' + path.split('/').map(encodeURIComponent).join('/'),
    async upload(bucket, path, blob) {
      await call('POST', '/storage/v1/object/' + bucket + '/' + path.split('/').map(encodeURIComponent).join('/'),
        { body: blob, headers: { 'Content-Type': blob.type || 'application/octet-stream', 'cache-control': '31536000' } });
      return storage.publicUrl(bucket, path);
    },
    async remove(bucket, paths) {
      await call('DELETE', '/storage/v1/object/' + bucket, { json: { prefixes: paths } });
    }
  };

  // botão de olho em todo campo de senha: mostra ou esconde o que foi digitado
  function olhos() {
    const svgOlho = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
    const svgFechado = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6A17.3 17.3 0 0 0 2 12s3.5 7 10 7a9.9 9.9 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
    document.querySelectorAll('input[type=password]').forEach((inp) => {
      if (inp.parentNode.classList.contains('pw-wrap')) return;
      const w = document.createElement('span');
      w.className = 'pw-wrap';
      inp.parentNode.insertBefore(w, inp);
      w.appendChild(inp);
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'pw-eye';
      b.setAttribute('aria-label', 'Mostrar senha'); b.setAttribute('aria-pressed', 'false');
      b.innerHTML = svgOlho;
      b.addEventListener('click', () => {
        const ver = inp.type === 'password';
        inp.type = ver ? 'text' : 'password';
        b.innerHTML = ver ? svgFechado : svgOlho;
        b.setAttribute('aria-label', ver ? 'Esconder senha' : 'Mostrar senha');
        b.setAttribute('aria-pressed', String(ver));
        inp.focus();
      });
      w.appendChild(b);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', olhos); else olhos();

  window.SB = {
    configurado: !!(URL_ && KEY),
    auth,
    from: (t) => new Q(t),
    rpc: (fn, args) => call('POST', '/rest/v1/rpc/' + fn, { json: args || {} }),
    storage,
    traduz,
    uuid: () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (crypto.getRandomValues(new Uint8Array(1))[0] & 15);
      return (c === 'x' ? r : (r & 3) | 8).toString(16);
    }))
  };
})();
