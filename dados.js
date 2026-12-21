// Pedido Fácil — portal do lojista: leitura e gravação no banco (Supabase).
// As telas trabalham numa cópia dos dados na memória (o mesmo formato de antes).
// A cada alteração, salvar() compara com o que já está no banco e envia só o que mudou.
(function () {
  const num = (v) => (v === null || v === undefined || v === '' ? 0 : typeof v === 'number' ? v : parseFloat(String(v).replace(/\./g, '').replace(',', '.')) || 0);
  const priceTxt = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const digits = (v) => String(v || '').replace(/\D/g, '');
  const hhmm = (t) => String(t || '').slice(0, 5);
  const byOrdem = (a, b) => (a.ordem || 0) - (b.ordem || 0);

  // ---------- banco -> memória ----------
  async function carregar() {
    const T = ['grupos', 'categorias', 'produtos', 'produto_ingredientes', 'combo_etapas', 'combo_opcoes', 'sugestoes', 'sugestao_itens',
      'produto_sugestoes', 'tabelas_preco', 'precos', 'clientes', 'cliente_enderecos', 'lojas', 'loja_horarios', 'formas_pagamento',
      'loja_formas_pagamento', 'entrega_bairros', 'entrega_faixas', 'combo_precos'];
    // combo_precos vem do script 008; se ainda não foi rodado no banco, o portal abre do mesmo jeito
    const res = await Promise.all(T.map((t) => (t === 'combo_precos' ? SB.from(t).select('*').catch(() => []) : SB.from(t).select('*'))));
    const R = {};
    T.forEach((t, i) => { R[t] = res[i]; });
    // nomes alternativos dos bairros (script 013); sem ele, segue sem
    R.entrega_bairro_nomes = await SB.from('entrega_bairro_nomes').select('*').catch(() => []);
    // acompanhamentos (script 019); sem ele, o portal abre do mesmo jeito
    let acompOk = true;
    const [ag, ai, pa] = await Promise.all(['acomp_grupos', 'acomp_itens', 'produto_acomps'].map((t) => SB.from(t).select('*').catch(() => { acompOk = false; return []; })));
    R.acomp_grupos = ag; R.acomp_itens = ai; R.produto_acomps = pa;
    const codeOf = {};
    R.produtos.forEach((p) => { codeOf[p.id] = p.codigo; });

    const db = { orderNo: 1, acompOk };
    db.acomps = R.acomp_grupos.sort(byOrdem).map((g) => ({
      id: g.id, name: g.nome, tituloPago: g.titulo_pago || '', mesa: g.na_mesa, viagem: g.na_viagem, delivery: g.no_delivery, pedido: g.no_pedido, active: g.ativo,
      items: R.acomp_itens.filter((i) => i.grupo_id === g.id).sort(byOrdem).map((i) => codeOf[i.produto_id]).filter(Boolean)
    }));
    db.groups = R.grupos.sort(byOrdem).map((g) => ({ id: g.id, name: g.nome, desc: g.descricao || '', photo: g.foto_url || '', active: g.ativo }));
    db.categories = R.categorias.sort(byOrdem).map((c) => ({ id: c.id, name: c.nome, group: c.grupo_id, active: c.ativo }));
    db.suggestions = R.sugestoes.sort(byOrdem).map((s) => ({
      id: s.id, name: s.nome, price: Number(s.preco), active: s.ativo,
      items: R.sugestao_itens.filter((i) => i.sugestao_id === s.id).sort(byOrdem).map((i) => codeOf[i.produto_id]).filter(Boolean)
    }));
    db.products = R.produtos.sort(byOrdem).map((p) => ({
      id: p.id, type: p.tipo, code: p.codigo, name: p.nome, desc: p.descricao || '',
      cat: p.tipo === 'combo' ? (p.categoria_id || 'combo') : p.categoria_id, feat: p.destaque, photo: p.foto_url || '',
      active: p.ativo, sellLoja: p.vende_loja, sellDelivery: p.vende_delivery,
      ings: R.produto_ingredientes.filter((i) => i.produto_id === p.id).sort(byOrdem).map((i) => ({ id: i.id, name: i.nome, removable: i.pode_tirar })),
      steps: R.combo_etapas.filter((e) => e.produto_id === p.id).sort(byOrdem).map((e) => ({
        id: e.id, title: e.titulo, min: e.minimo, max: e.maximo,
        options: R.combo_opcoes.filter((o) => o.etapa_id === e.id).sort(byOrdem).map((o) => ({
          id: o.id, code: codeOf[o.produto_id], promo: o.preco_promocional !== null, price: o.preco_promocional !== null ? priceTxt(o.preco_promocional) : ''
        })).filter((o) => o.code)
      })),
      sugs: R.produto_sugestoes.filter((x) => x.produto_id === p.id).sort(byOrdem).map((x) => x.sugestao_id),
      solo: p.vende_sozinho !== false,
      acomps: R.produto_acomps.filter((x) => x.produto_id === p.id).sort(byOrdem).map((x) => ({ grupo: x.grupo_id, tipo: x.tipo, qtd: x.qtd_gratis || '', max: x.maximo || '' }))
    }));
    db.tables = R.tabelas_preco.sort((a, b) => String(a.criado_em).localeCompare(String(b.criado_em))).map((t) => {
      const prices = {}, delivery = {};
      R.precos.filter((x) => x.tabela_id === t.id).forEach((x) => {
        const c = codeOf[x.produto_id];
        if (!c) return;
        if (x.preco_loja !== null && Number(x.preco_loja)) prices[c] = Number(x.preco_loja);
        if (x.preco_delivery !== null && Number(x.preco_delivery)) delivery[c] = Number(x.preco_delivery);
      });
      // preço dos itens de combo nesta tabela: { [id da opção]: { loja, delivery } }
      const combo = {};
      R.combo_precos.filter((x) => x.tabela_id === t.id).forEach((x) => {
        const v = {};
        if (x.preco_loja !== null && Number(x.preco_loja)) v.loja = Number(x.preco_loja);
        if (x.preco_delivery !== null && Number(x.preco_delivery)) v.delivery = Number(x.preco_delivery);
        if (v.loja || v.delivery) combo[x.opcao_id] = v;
      });
      return { id: t.id, name: t.nome, prices, delivery, combo };
    });
    db.customers = R.clientes.sort((a, b) => String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR')).map((c) => {
      const e = R.cliente_enderecos.filter((x) => x.cliente_id === c.id).sort((a, b) => String(b.usado_em).localeCompare(String(a.usado_em)))[0];
      return {
        id: c.id, phone: maskPhone(c.telefone), name: c.nome || '', note: c.observacoes || '',
        addrId: e ? e.id : null, street: e ? e.rua : '', num: e ? e.numero || '' : '', hood: e ? e.bairro || '' : '',
        comp: e ? e.complemento || '' : '', ref: e ? e.referencia || '' : '',
        lastOrder: c.ultimo_pedido_em || null, promo: !!c.aceita_promocoes
      };
    });
    db.formas = R.formas_pagamento.sort((a, b) => (a.ordem - b.ordem) || a.nome.localeCompare(b.nome, 'pt-BR'))
      .map((f) => ({ id: f.id, name: f.nome, tipo: f.tipo, active: f.ativo, padrao: f.conta_id === null, ordem: f.ordem }));
    db.stores = R.lojas.sort((a, b) => String(a.codigo).localeCompare(String(b.codigo), 'pt-BR', { numeric: true })).map((l) => {
      const formas = {};
      R.loja_formas_pagamento.filter((x) => x.loja_id === l.id).forEach((x) => { formas[x.forma_id] = { loja: x.na_loja, delivery: x.no_delivery }; });
      return {
        id: l.id, code: l.codigo, fantasy: l.nome_fantasia, legal: l.razao_social || '', cnpj: l.cnpj || '', phone: maskPhone(l.whatsapp),
        street: l.endereco || '', num: l.numero || '', comp: l.complemento || '', cep: l.cep || '', hood: l.bairro || '', city: l.cidade_uf || '',
        logo: l.logo_url || '', table: l.tabela_preco_id, slug: l.slug,
        lat: l.latitude === null ? '' : String(l.latitude), lng: l.longitude === null ? '' : String(l.longitude),
        closedNow: l.fechada_agora, atendeLoja: l.atende_na_loja, fazDelivery: l.faz_delivery,
        pixChave: l.pix_chave || '', pixTipo: l.pix_tipo || '', pixNome: l.pix_nome || '', pixCidade: l.pix_cidade || '',
        entregaPor: l.entrega_por, minimo: l.pedido_minimo === null ? '' : priceTxt(l.pedido_minimo),
        retiraOk: 'faz_retirada' in l, fazEntrega: 'faz_retirada' in l ? !!l.faz_entrega : l.entrega_por !== 'retirada',
        fazRetirada: 'faz_retirada' in l ? !!l.faz_retirada : l.entrega_por === 'retirada', minRetirada: l.retirada_pedido_minimo !== false,   // script 020
        hours: R.loja_horarios.filter((h) => h.loja_id === l.id).sort((a, b) => a.dia_semana - b.dia_semana || String(a.abre).localeCompare(String(b.abre)))
          .map((h) => ({ dia: h.dia_semana, abre: hhmm(h.abre), fecha: hhmm(h.fecha) })),
        bairros: R.entrega_bairros.filter((b) => b.loja_id === l.id).sort((a, b) => a.bairro.localeCompare(b.bairro, 'pt-BR'))
          .map((b) => ({ id: b.id, bairro: b.bairro, cidade: b.cidade_uf || '', taxa: priceTxt(b.taxa), ativo: b.ativo,
            // script 013: tempo, mínimo, distância e nomes alternativos
            tempo: b.tempo_min ?? '', minimo: b.pedido_minimo == null ? '' : priceTxt(b.pedido_minimo), dist: b.distancia_km ?? null,
            nomes: (R.entrega_bairro_nomes || []).filter((n) => n.bairro_id === b.id).map((n) => ({ id: n.id, nome: n.nome })) })),
        bairrosOk: 'aceita_bairro_combinar' in l, combinar: !!l.aceita_bairro_combinar,
        faixas: R.entrega_faixas.filter((f) => f.loja_id === l.id).sort((a, b) => a.ate_km - b.ate_km).map((f) => ({ km: String(f.ate_km).replace('.', ','), taxa: priceTxt(f.taxa) })),
        formas, licenca: l.licenca, situacao: l.situacao,
        // como recebe os pedidos e painel da cozinha (script 009; antes dele, só WhatsApp)
        mesaPagOk: 'mesa_pagamento' in l, mesaPag: l.mesa_pagamento || 'final',
        // atendimento (script 012)
        atendOk: 'atend_chave' in l, atendChave: l.atend_chave || '', modo: l.atendimento_modo || 'mesa',
        // mesas e viagem independentes (script 016); antes dele, a comanda fazia o papel da viagem
        viagemOk: 'atende_viagem' in l,
        atMesas: 'atende_viagem' in l ? !!l.atende_mesas : l.atende_na_loja !== false && l.atendimento_modo !== 'comanda',
        atViagem: 'atende_viagem' in l ? !!l.atende_viagem : l.atende_na_loja !== false && l.atendimento_modo === 'comanda',
        viagemPag: l.viagem_pagamento || 'antes',
        qtdMesas: l.qtd_mesas ?? 0, taxaServ: !!l.taxa_servico_ativa, taxaPct: l.taxa_servico_pct ?? 10,
        alertaMin: l.alerta_mesa_min ?? 30, virada: l.virada_hora ?? 5, delivPag: l.delivery_pagamento || 'pix_antes',
        kdsOk: 'receber_kds' in l, recebeWa: l.receber_whatsapp !== false, recebeKds: !!l.receber_kds, kdsChave: l.kds_chave || ''
      };
    });
    db.activeTable = db.tables[0] ? db.tables[0].id : null;
    prev = linhas(db);
    return db;
  }
  function maskPhone(v) {
    const d = digits(v).slice(-11);
    if (d.length === 11) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7);
    if (d.length === 10) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 6) + '-' + d.slice(6);
    return d;
  }

  // ---------- memória -> linhas das tabelas ----------
  // tipo: 'id' (chave = id), 'pk' (chave composta, upsert), 'grupo' (troca todas as linhas do "pai" quando algo muda)
  const TABS = [
    { t: 'grupos', k: 'id' },
    { t: 'categorias', k: 'id' },
    { t: 'produtos', k: 'id' },
    { t: 'produto_ingredientes', k: 'id' },
    { t: 'combo_etapas', k: 'id' },
    { t: 'combo_opcoes', k: 'id' },
    { t: 'sugestoes', k: 'id' },
    { t: 'sugestao_itens', k: 'grupo', pai: 'sugestao_id' },
    { t: 'produto_sugestoes', k: 'pk', cols: ['produto_id', 'sugestao_id'] },
    { t: 'acomp_grupos', k: 'id' },
    { t: 'acomp_itens', k: 'grupo', pai: 'grupo_id' },
    { t: 'produto_acomps', k: 'grupo', pai: 'produto_id' },
    { t: 'tabelas_preco', k: 'id' },
    { t: 'precos', k: 'pk', cols: ['tabela_id', 'produto_id'] },
    { t: 'combo_precos', k: 'pk', cols: ['tabela_id', 'opcao_id'] },
    { t: 'formas_pagamento', k: 'id' },
    { t: 'clientes', k: 'id' },
    { t: 'cliente_enderecos', k: 'id', semApagar: true },
    { t: 'lojas', k: 'id', soAtualiza: true },
    { t: 'loja_horarios', k: 'grupo', pai: 'loja_id' },
    { t: 'loja_formas_pagamento', k: 'pk', cols: ['loja_id', 'forma_id'] },
    { t: 'entrega_bairros', k: 'id' },
    { t: 'entrega_faixas', k: 'grupo', pai: 'loja_id' }
  ];
  const novoId = () => SB.uuid();
  function linhas(db) {
    const L = {};
    TABS.forEach((x) => { L[x.t] = new Map(); });
    const add = (t, row, key) => { L[t].set(key || row.id, row); };
    const idOf = {};
    db.products.forEach((p) => { if (!p.id) p.id = novoId(); idOf[p.code] = p.id; });
    db.groups.forEach((g, i) => { if (!g.id) g.id = novoId(); add('grupos', { id: g.id, nome: g.name, descricao: g.desc || null, foto_url: g.photo || null, ativo: g.active !== false, ordem: i }); });
    db.categories.forEach((c, i) => add('categorias', { id: c.id, grupo_id: c.group, nome: c.name, ativo: c.active !== false, ordem: i }));
    db.products.forEach((p, i) => {
      add('produtos', {
        id: p.id, tipo: p.type, codigo: p.code, nome: p.name, descricao: p.desc || null,
        categoria_id: p.cat === 'combo' || !p.cat ? null : p.cat, foto_url: p.photo || null,
        ativo: p.active !== false, destaque: !!p.feat, vende_loja: p.sellLoja !== false, vende_delivery: p.sellDelivery !== false, ordem: i,
        ...(db.acompOk ? { vende_sozinho: p.solo !== false } : {})
      });
      if (db.acompOk) (p.acomps || []).forEach((a, j) => add('produto_acomps', {
        produto_id: p.id, grupo_id: a.grupo, tipo: a.tipo === 'pago' ? 'pago' : 'gratis',
        qtd_gratis: a.tipo === 'pago' ? null : (parseInt(a.qtd, 10) > 0 ? parseInt(a.qtd, 10) : null),
        maximo: a.tipo === 'pago' && parseInt(a.max, 10) > 0 ? parseInt(a.max, 10) : null, ordem: j
      }, p.id + '|' + j));
      if (p.type !== 'combo') (p.ings || []).forEach((g, j) => { if (!g.id) g.id = novoId(); add('produto_ingredientes', { id: g.id, produto_id: p.id, nome: g.name, pode_tirar: g.removable !== false, ordem: j }); });
      if (p.type === 'combo') (p.steps || []).forEach((s, j) => {
        if (!s.id) s.id = novoId();
        add('combo_etapas', { id: s.id, produto_id: p.id, titulo: s.title, minimo: +s.min || 0, maximo: Math.max(1, +s.max || 1), ordem: j });
        (s.options || []).forEach((o, k) => {
          if (!o.id) o.id = novoId();
          if (!idOf[o.code]) return;
          add('combo_opcoes', { id: o.id, etapa_id: s.id, produto_id: idOf[o.code], preco_promocional: o.promo && o.price !== '' ? num(o.price) : null, ordem: k });
        });
      });
      (p.sugs || []).forEach((sid, j) => add('produto_sugestoes', { produto_id: p.id, sugestao_id: sid, ordem: j }, p.id + '|' + sid));
    });
    if (db.acompOk) (db.acomps || []).forEach((g, i) => {
      if (!g.id) g.id = novoId();
      add('acomp_grupos', { id: g.id, nome: g.name, titulo_pago: g.tituloPago || null, na_mesa: g.mesa !== false, na_viagem: g.viagem !== false,
        no_delivery: g.delivery !== false, no_pedido: !!g.pedido, ativo: g.active !== false, ordem: i });
      (g.items || []).forEach((code, j) => { if (idOf[code]) add('acomp_itens', { grupo_id: g.id, produto_id: idOf[code], ordem: j }, g.id + '|' + j); });
    });
    const opcoes = new Set([...L.combo_opcoes.keys()]);
    db.suggestions.forEach((s, i) => {
      if (!s.id) s.id = novoId();
      add('sugestoes', { id: s.id, nome: s.name, preco: num(s.price), ativo: s.active !== false, ordem: i });
      (s.items || []).forEach((code, j) => { if (idOf[code]) add('sugestao_itens', { sugestao_id: s.id, produto_id: idOf[code], ordem: j }, s.id + '|' + j); });
    });
    db.tables.forEach((t) => {
      if (!t.id) t.id = novoId();
      add('tabelas_preco', { id: t.id, nome: t.name });
      const codes = new Set([...Object.keys(t.prices || {}), ...Object.keys(t.delivery || {})]);
      codes.forEach((c) => {
        if (!idOf[c]) return;
        const pl = num((t.prices || {})[c]), pd = num((t.delivery || {})[c]);
        if (!pl && !pd) return;
        add('precos', { tabela_id: t.id, produto_id: idOf[c], preco_loja: pl || null, preco_delivery: pd || null }, t.id + '|' + idOf[c]);
      });
      Object.keys(t.combo || {}).forEach((oid) => {
        if (!opcoes.has(oid)) return;   // item que saiu do combo
        const v = t.combo[oid], pl = num(v.loja), pd = num(v.delivery);
        if (!pl && !pd) return;
        add('combo_precos', { tabela_id: t.id, opcao_id: oid, preco_loja: pl || null, preco_delivery: pd || null }, t.id + '|' + oid);
      });
    });
    (db.formas || []).filter((f) => !f.padrao).forEach((f) => { if (!f.id) f.id = novoId(); add('formas_pagamento', { id: f.id, nome: f.name, tipo: f.tipo, ativo: f.active !== false, ordem: f.ordem ?? 100 }); });
    db.customers.forEach((c) => {
      if (!c.id) c.id = novoId();
      add('clientes', { id: c.id, telefone: digits(c.phone), nome: c.name || null, observacoes: c.note || null });
      if (c.street) {
        if (!c.addrId) c.addrId = novoId();
        add('cliente_enderecos', { id: c.addrId, cliente_id: c.id, rua: c.street, numero: c.num || null, bairro: c.hood || null, complemento: c.comp || null, referencia: c.ref || null });
      }
    });
    db.stores.forEach((s) => {
      add('lojas', {
        id: s.id, codigo: s.code, nome_fantasia: s.fantasy, razao_social: s.legal, cnpj: s.cnpj || null, whatsapp: digits(s.phone),
        endereco: s.street || null, numero: s.num || null, complemento: s.comp || null, cep: s.cep || null, bairro: s.hood || null, cidade_uf: s.city || null,
        logo_url: s.logo || null, tabela_preco_id: s.table || null, slug: s.slug,
        latitude: s.lat === '' || s.lat === null || s.lat === undefined ? null : Number(String(s.lat).replace(',', '.')),
        longitude: s.lng === '' || s.lng === null || s.lng === undefined ? null : Number(String(s.lng).replace(',', '.')),
        fechada_agora: !!s.closedNow, atende_na_loja: s.atMesas !== undefined ? !!(s.atMesas || s.atViagem) : s.atendeLoja !== false,
        ...(s.viagemOk ? { atende_mesas: !!s.atMesas, atende_viagem: !!s.atViagem, viagem_pagamento: s.viagemPag === 'retirada' ? 'retirada' : 'antes' } : {}), faz_delivery: s.fazDelivery !== false,
        pix_chave: s.pixChave || null, pix_tipo: s.pixTipo || null, pix_nome: s.pixNome || null, pix_cidade: s.pixCidade || null,
        entrega_por: s.entregaPor || 'bairro',
        ...(s.retiraOk ? { faz_entrega: s.fazEntrega !== false, faz_retirada: !!s.fazRetirada, retirada_pedido_minimo: s.minRetirada !== false } : {}), ...(s.bairrosOk ? { aceita_bairro_combinar: !!s.combinar } : {}), pedido_minimo: s.minimo === '' || s.minimo === null || s.minimo === undefined ? null : num(s.minimo),
        ...(s.mesaPagOk ? { mesa_pagamento: s.mesaPag === 'antes' ? 'antes' : 'final' } : {}),
        ...(s.atendOk ? {
          atend_chave: s.atendChave, atendimento_modo: s.modo === 'comanda' ? 'comanda' : 'mesa',
          qtd_mesas: Math.max(0, Math.min(300, parseInt(s.qtdMesas, 10) || 0)),
          taxa_servico_ativa: !!s.taxaServ && !!s.atMesas, taxa_servico_pct: Math.max(0, Math.min(30, parseFloat(String(s.taxaPct ?? '').replace(',', '.')) || 0)),
          alerta_mesa_min: Math.max(5, Math.min(600, parseInt(s.alertaMin, 10) || 30)),
          virada_hora: Math.max(0, Math.min(23, parseInt(s.virada, 10) || 0)),
          delivery_pagamento: s.delivPag === 'direto' ? 'direto' : 'pix_antes'
        } : {}),
        ...(s.kdsOk ? { receber_whatsapp: s.recebeWa !== false, receber_kds: !!s.recebeKds, kds_chave: s.kdsChave } : {})
      });
      (s.hours || []).forEach((h, j) => add('loja_horarios', { loja_id: s.id, dia_semana: +h.dia, abre: h.abre, fecha: h.fecha }, s.id + '|' + j));
      Object.keys(s.formas || {}).forEach((fid) => {
        const f = s.formas[fid];
        if (f.loja || f.delivery) add('loja_formas_pagamento', { loja_id: s.id, forma_id: fid, na_loja: !!f.loja, no_delivery: !!f.delivery }, s.id + '|' + fid);
      });
      (s.bairros || []).forEach((b) => {
        if (!b.id) b.id = novoId();
        add('entrega_bairros', Object.assign({ id: b.id, loja_id: s.id, bairro: b.bairro, cidade_uf: b.cidade || null, taxa: num(b.taxa), ativo: b.ativo !== false },
          s.bairrosOk ? { tempo_min: parseInt(b.tempo, 10) > 0 ? parseInt(b.tempo, 10) : null, pedido_minimo: b.minimo === '' || b.minimo == null ? null : num(b.minimo),
            distancia_km: b.dist == null || b.dist === '' ? null : Math.round(Number(b.dist) * 100) / 100 } : {}));
      });
      (s.faixas || []).forEach((f, j) => add('entrega_faixas', { loja_id: s.id, ate_km: parseFloat(String(f.km).replace(',', '.')) || 0, taxa: num(f.taxa) }, s.id + '|' + j));
    });
    return L;
  }

  // ---------- ícone do app da loja: o logo num quadrado (192 e 512 px, PNG), salvo ao lado do logo ----------
  // nome fixo: <logo sem extensão>-icone-512.png (o manifesto do app e o cardápio acham pelo endereço do logo)
  const caminhoIcone = (caminhoLogo, px, cheio) => caminhoLogo.replace(/\.[a-z0-9]+$/i, '') + '-icone-' + (cheio ? 'cheio-' : '') + px + '.png';
  // cheio = true: o logo ocupa o ícone inteiro (o celular recorta em círculo, sem borda branca em volta)
  function iconeQuadrado(src, px, cheio) {
    return new Promise((ok, falha) => {
      const img = new Image();
      if (!String(src).startsWith('data:')) img.crossOrigin = 'anonymous';
      img.onload = () => {
        const c = document.createElement('canvas'); c.width = c.height = px;
        const g = c.getContext('2d');
        let fundo = '#ffffff';
        if (cheio) {   // fundo com a cor do canto do logo, para emendar se o logo não for quadrado
          try {
            const t = document.createElement('canvas'); t.width = t.height = 4; const tg = t.getContext('2d');
            tg.drawImage(img, 0, 0, img.width * 0.04 || 1, img.height * 0.04 || 1, 0, 0, 4, 4);
            const d = tg.getImageData(1, 1, 1, 1).data;
            if (d[3] > 200) fundo = 'rgb(' + d[0] + ',' + d[1] + ',' + d[2] + ')';
          } catch (e) { /* fica branco */ }
        }
        g.fillStyle = fundo; g.fillRect(0, 0, px, px);
        const m = cheio ? 0 : px * 0.1, lado = px - 2 * m;
        const k = cheio ? Math.max(lado / img.width, lado / img.height) : Math.min(lado / img.width, lado / img.height);   // cheio: cobre o quadrado; normal: margem para o celular não cortar
        const w = img.width * k, h = img.height * k;
        g.drawImage(img, (px - w) / 2, (px - h) / 2, w, h);
        try { c.toBlob((b) => (b ? ok(b) : falha(new Error('sem imagem'))), 'image/png'); } catch (e) { falha(e); }
      };
      img.onerror = () => falha(new Error('logo não carregou'));
      img.src = src;
    });
  }
  async function subirIcones(src, caminhoLogo) {
    for (const cheio of [false, true]) for (const px of [192, 512]) {
      try { await SB.storage.upload('imagens', caminhoIcone(caminhoLogo, px, cheio), await iconeQuadrado(src, px, cheio)); } catch (e) { /* sem ícone, o app usa o do Pedido Fácil */ }
    }
  }
  // lojas com logo de antes desta versão: cria o ícone que falta (uma vez)
  async function garantirIcones(db) {
    for (const s of db.stores) {
      const m = /\/storage\/v1\/object\/public\/imagens\/(.+)$/.exec(s.logo || '');
      if (!m) continue;
      const caminho = decodeURIComponent(m[1]);
      try {
        const r = await fetch(SB.storage.publicUrl('imagens', caminhoIcone(caminho, 512, true)), { method: 'HEAD' });   // versão cheia (dez/2026)
        if (r.ok) continue;
      } catch (e) { continue; }
      await subirIcones(s.logo, caminho);
    }
  }

  // ---------- fotos: imagem nova (data:...) sobe para o Storage antes de salvar ----------
  async function subirFotos(db, contaId) {
    const alvos = [];
    db.groups.forEach((g) => alvos.push([g, 'photo']));
    db.products.forEach((p) => alvos.push([p, 'photo']));
    db.stores.forEach((s) => alvos.push([s, 'logo']));
    for (const [obj, campo] of alvos) {
      const v = obj[campo];
      if (!v || !String(v).startsWith('data:')) continue;
      const blob = await (await fetch(v)).blob();
      const ext = blob.type === 'image/webp' ? '.webp' : blob.type === 'image/png' ? '.png' : '.jpg';
      const caminho = contaId + '/' + SB.uuid() + ext;
      obj[campo] = await SB.storage.upload('imagens', caminho, blob);
      if (campo === 'logo') await subirIcones(v, caminho);   // ícone do app da loja
    }
  }

  // ---------- gravação: só o que mudou ----------
  let prev = null;
  const J = (o) => JSON.stringify(o);
  async function enviar(db, contaId) {
    await subirFotos(db, contaId);
    const now = linhas(db);
    const ops = { up: [], del: [] };
    TABS.forEach((x) => {
      const a = prev[x.t], b = now[x.t];
      if (x.k === 'grupo') {
        const pais = new Set([...[...a.values()].map((r) => r[x.pai]), ...[...b.values()].map((r) => r[x.pai])]);
        pais.forEach((pai) => {
          const ra = [...a.values()].filter((r) => r[x.pai] === pai), rb = [...b.values()].filter((r) => r[x.pai] === pai);
          if (J(ra) !== J(rb)) ops.up.push({ x, pai, rows: rb, grupo: true });
        });
        return;
      }
      const mud = [...b.entries()].filter(([k, r]) => !a.has(k) || J(a.get(k)) !== J(r)).map(([, r]) => r);
      if (mud.length) ops.up.push({ x, rows: mud });
      if (!x.semApagar && !x.soAtualiza) {
        const sai = [...a.keys()].filter((k) => !b.has(k));
        if (sai.length) ops.del.push({ x, keys: sai, rows: sai.map((k) => a.get(k)) });
      }
    });
    // o banco devolve as linhas gravadas; se vier menos do que foi mandado, a gravação foi recusada sem erro
    const confere = (t, mandou, voltou) => {
      if ((voltou || []).length < mandou) {
        const e = new Error('O banco não gravou as alterações (' + t.replace(/_/g, ' ') + '). Saia e entre de novo; se continuar, fale com o Pedido Fácil.');
        e.tabela = t;
        throw e;
      }
    };
    for (const op of ops.up) {
      const { x } = op;
      if (op.grupo) {
        await SB.from(x.t).delete().eq(x.pai, op.pai);
        if (op.rows.length) confere(x.t, op.rows.length, await SB.from(x.t).insert(op.rows));
      } else if (x.soAtualiza) {
        for (const r of op.rows) { const { id, ...v } = r; confere(x.t, 1, await SB.from(x.t).update(v).eq('id', id)); }
      } else if (x.k === 'pk') {
        confere(x.t, op.rows.length, await SB.from(x.t).upsert(op.rows, { onConflict: x.cols.join(',') }));
      } else {
        confere(x.t, op.rows.length, await SB.from(x.t).upsert(op.rows, { onConflict: 'id' }));
      }
    }
    for (const op of ops.del.reverse()) {
      const { x } = op;
      if (x.k === 'pk') {
        for (const r of op.rows) await SB.from(x.t).delete().eq(x.cols[0], r[x.cols[0]]).eq(x.cols[1], r[x.cols[1]]);
      } else {
        for (let i = 0; i < op.keys.length; i += 100) await SB.from(x.t).delete().in('id', op.keys.slice(i, i + 100));
      }
    }
    prev = now;
    return ops.up.length + ops.del.length;
  }

  // fila: uma gravação de cada vez, sempre com o estado mais novo
  let fila = Promise.resolve();
  let pendente = false;
  function salvar(db, contaId, aviso) {
    if (pendente) return fila;
    pendente = true;
    aviso && aviso('salvando');
    fila = fila.then(async () => {
      pendente = false;
      try {
        await enviar(db, contaId);
        aviso && aviso('salvo');
      } catch (e) {
        aviso && aviso('erro', e);
        throw e;
      }
    });
    return fila;
  }

  window.PFD = { carregar, salvar, linhas, garantirIcones, prevLojas: () => [...prev.lojas.values()] };
})();
