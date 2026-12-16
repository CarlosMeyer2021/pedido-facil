-- =====================================================================
-- Pedido Fácil · 014 · Item pronto separado, pedir a conta e correção ao excluir bairro
-- Rode depois do 013.
--
-- Cozinha: cada item pode ser marcado como pronto (combo é um item só: sai completo).
--   Item pronto de mesa/comanda já aparece na Conferência e pode ser levado à mesa; o resto segue em preparo.
-- Mesa: o cliente pode "Pedir a conta" pelo celular; a mesa fica azul no mapa.
-- Comanda (balcão): o cliente acompanha o pedido no celular e é avisado quando fica pronto.
-- Correção: excluir um bairro (ou forma de pagamento, conta da mesa) usado em pedidos antigos dava
--   "No pedido só a situação pode ser alterada" e não gravava.
-- =====================================================================

alter table pedido_itens
  add column pronto_em   timestamptz,     -- a cozinha marcou este item como pronto
  add column entregue_em timestamptz;     -- o atendimento conferiu e entregou este item
alter table mesa_contas
  add column conta_pedida_em timestamptz; -- o cliente pediu a conta pelo celular
alter table pedidos
  add column chamado_em timestamptz;      -- comanda/balcão: o atendimento avisou o cliente que o pedido está pronto

-- ---------- correção: apagar um cadastro usado em pedidos antigos ----------
-- (o banco limpa a ligação do pedido com o cadastro apagado; isso não é "alterar o pedido")
create or replace function protege_pedido() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  a jsonb := to_jsonb(old) - 'situacao' - 'atualizado_em';
  b jsonb := to_jsonb(new) - 'situacao' - 'atualizado_em';
  k text;
begin
  if eh_admin() or current_setting('pf.sistema', true) = '1' then return new; end if;
  foreach k in array array['entrega_bairro_id', 'forma_pagamento_id', 'mesa_conta_id', 'cliente_id', 'tabela_preco_id'] loop
    if b -> k = 'null'::jsonb then a := a - k; b := b - k; end if;
  end loop;
  if a is distinct from b then
    raise exception 'No pedido só a situação pode ser alterada.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
revoke all on function protege_pedido() from public, anon, authenticated;

-- ---------- painel da cozinha e de atendimento: itens com "pronto" e "entregue" ----------
create or replace function kds_pedidos(p_slug text, p_chave text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l lojas;
begin
  l := kds_loja(p_slug, p_chave);
  if l.id is null then
    return jsonb_build_object('ok', false, 'motivo', 'Link do painel inválido ou painel desligado. Peça o link atualizado ao dono da loja.');
  end if;
  return jsonb_build_object(
    'ok', true,
    'loja', jsonb_build_object('nome', l.nome_fantasia, 'codigo', l.codigo, 'logo_url', l.logo_url),
    'agora', now(),
    'pedidos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'numero', p.numero, 'canal', p.canal, 'mesa', p.mesa, 'situacao', p.situacao,
        'retirada', p.retirada,
        'comanda', exists (select 1 from mesa_contas c where c.id = p.mesa_conta_id and c.tipo = 'comanda'),
        'criado_em', p.criado_em, 'atualizado_em', p.atualizado_em, 'cliente', p.cliente_nome, 'bairro', p.bairro,
        'observacoes', p.observacoes, 'pagamento', p.forma_pagamento_nome, 'total', p.total,
        'itens', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', i.id, 'pronto', i.pronto_em is not null, 'entregue', i.entregue_em is not null,
            'nome', i.nome, 'quantidade', i.quantidade, 'sem', to_jsonb(i.sem), 'escolhas', i.escolhas,
            'observacao', i.observacao, 'total', i.total,
            'sugestoes', coalesce((select jsonb_agg(jsonb_build_object('nome', s.nome, 'itens', to_jsonb(s.itens_sugestao)) order by s.ordem)
                                   from pedido_itens s where s.item_pai_id = i.id), '[]'::jsonb))
            order by i.ordem)
          from pedido_itens i where i.pedido_id = p.id and i.item_pai_id is null), '[]'::jsonb))
        order by p.criado_em)
      from pedidos p
      where p.loja_id = l.id and not p.aguarda_pagamento and p.criado_em >= inicio_do_dia(l.id)
        and p.taxa_status is distinct from 'aguardando_loja' and p.taxa_status is distinct from 'aguardando_cliente'), '[]'::jsonb));
end $$;
revoke all on function kds_pedidos(text, text) from public;
grant execute on function kds_pedidos(text, text) to anon, authenticated;

create or replace function atend_dados(p_slug text, p_chave text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l lojas; v_ini timestamptz;
begin
  l := atend_loja(p_slug, p_chave);
  if l.id is null then
    return jsonb_build_object('ok', false, 'motivo', 'Link do painel de atendimento inválido. Peça o link atualizado ao dono da loja.');
  end if;
  v_ini := inicio_do_dia(l.id);
  return jsonb_build_object(
    'ok', true, 'agora', now(), 'inicio_dia', v_ini,
    'loja', jsonb_build_object('nome', l.nome_fantasia, 'codigo', l.codigo, 'logo_url', l.logo_url,
      'modo', l.atendimento_modo, 'qtd_mesas', l.qtd_mesas, 'alerta_min', l.alerta_mesa_min,
      'mesa_pagamento', l.mesa_pagamento, 'delivery_pagamento', l.delivery_pagamento,
      'taxa_servico', case when l.taxa_servico_ativa then l.taxa_servico_pct end,
      'atende_na_loja', l.atende_na_loja, 'faz_delivery', l.faz_delivery, 'entrega_por', l.entrega_por),
    'formas', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'nome', f.nome, 'tipo', f.tipo) order by f.ordem, f.nome)
                        from formas_pagamento f join loja_formas_pagamento lf on lf.forma_id = f.id
                        where lf.loja_id = l.id and f.ativo and lf.na_loja), '[]'::jsonb),
    'contas', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'mesa', c.mesa, 'tipo', c.tipo, 'aberta_em', c.aberta_em, 'conta_pedida_em', c.conta_pedida_em)
                                         order by c.aberta_em)
                        from mesa_contas c where c.loja_id = l.id and c.fechada_em is null), '[]'::jsonb),
    'pedidos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'numero', p.numero, 'canal', p.canal, 'mesa', p.mesa, 'mesa_conta_id', p.mesa_conta_id,
        'situacao', p.situacao, 'aguarda_pagamento', p.aguarda_pagamento, 'pago_em', p.pago_em, 'conferido_em', p.conferido_em,
        'criado_em', p.criado_em, 'atualizado_em', p.atualizado_em,
        'cliente', p.cliente_nome, 'telefone', p.cliente_telefone,
        'endereco', case when p.canal = 'delivery' then concat_ws(', ', p.rua || ' ' || p.numero_endereco, p.complemento, p.bairro) end,
        'referencia', p.referencia, 'bairro', p.bairro, 'cidade_uf', p.cidade_uf, 'cep', p.cep,
        'taxa_status', p.taxa_status, 'chamado_em', p.chamado_em, 'retirada', p.retirada, 'retirada_por', p.retirada_por,
        'subtotal', p.subtotal, 'taxa_entrega', p.taxa_entrega, 'taxa_servico', p.taxa_servico, 'total', p.total,
        'pagamento', p.forma_pagamento_nome, 'pagamento_tipo', p.forma_pagamento_tipo, 'troco', p.troco, 'pago_com', p.pago_com,
        'observacoes', p.observacoes,
        'itens', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', i.id, 'pronto', i.pronto_em is not null, 'entregue', i.entregue_em is not null,
            'nome', i.nome, 'quantidade', i.quantidade, 'sem', to_jsonb(i.sem), 'escolhas', i.escolhas,
            'observacao', i.observacao, 'total', i.total,
            'sugestoes', coalesce((select jsonb_agg(jsonb_build_object('nome', s.nome, 'itens', to_jsonb(s.itens_sugestao)) order by s.ordem)
                                   from pedido_itens s where s.item_pai_id = i.id), '[]'::jsonb))
            order by i.ordem)
          from pedido_itens i where i.pedido_id = p.id and i.item_pai_id is null), '[]'::jsonb))
        order by p.criado_em)
      from pedidos p
      where p.loja_id = l.id
        and (p.criado_em >= v_ini
             or p.mesa_conta_id in (select c.id from mesa_contas c where c.loja_id = l.id and c.fechada_em is null))), '[]'::jsonb));
end $$;
revoke all on function atend_dados(text, text) from public;
grant execute on function atend_dados(text, text) to anon, authenticated;

-- acerta a situação do pedido pelos itens: algum pronto = em preparo; todos prontos = pronto
create or replace function situacao_pelos_itens(p_pedido uuid) returns void
language plpgsql security definer set search_path = public as $$
declare pd pedidos; v_tot int; v_pr int;
begin
  select * into pd from pedidos where id = p_pedido;
  select count(*), count(pronto_em) into v_tot, v_pr from pedido_itens where pedido_id = p_pedido and item_pai_id is null;
  perform set_config('pf.sistema', '1', true);
  if v_tot > 0 and v_pr = v_tot and pd.situacao in ('novo', 'confirmado', 'em_preparo') then
    update pedidos set situacao = 'pronto' where id = p_pedido;
  elsif v_pr < v_tot and pd.situacao = 'pronto' then
    update pedidos set situacao = 'em_preparo' where id = p_pedido;
  elsif v_pr > 0 and pd.situacao in ('novo', 'confirmado') then
    update pedidos set situacao = 'em_preparo' where id = p_pedido;
  end if;
  perform set_config('pf.sistema', '', true);
end $$;
revoke all on function situacao_pelos_itens(uuid) from public, anon, authenticated;

-- cozinha: marcar (ou desmarcar) um item como pronto
create or replace function kds_item(p_slug text, p_chave text, p_item uuid, p_pronto boolean) returns void
language plpgsql security definer set search_path = public as $$
declare l lojas; it pedido_itens; pd pedidos;
begin
  l := kds_loja(p_slug, p_chave);
  if l.id is null then raise exception 'Link do painel inválido ou painel desligado.'; end if;
  select i.* into it from pedido_itens i join pedidos p on p.id = i.pedido_id
  where i.id = p_item and p.loja_id = l.id and i.item_pai_id is null;
  if not found then raise exception 'Item não encontrado.'; end if;
  select * into pd from pedidos where id = it.pedido_id;
  if pd.situacao in ('cancelado', 'concluido', 'saiu_entrega') then raise exception 'Este pedido já foi finalizado.'; end if;
  if not p_pronto and it.entregue_em is not null then raise exception 'Este item já foi entregue.'; end if;
  update pedido_itens set pronto_em = case when p_pronto then coalesce(pronto_em, now()) end
  where id = p_item or item_pai_id = p_item;
  perform situacao_pelos_itens(it.pedido_id);
end $$;
revoke all on function kds_item(text, text, uuid, boolean) from public;
grant execute on function kds_item(text, text, uuid, boolean) to anon, authenticated;

-- cozinha: mudar a situação do pedido inteiro (pronto marca todos os itens)
create or replace function kds_situacao(p_slug text, p_chave text, p_pedido uuid, p_situacao situacao_pedido) returns void
language plpgsql security definer set search_path = public as $$
declare l lojas;
begin
  l := kds_loja(p_slug, p_chave);
  if l.id is null then raise exception 'Link do painel inválido ou painel desligado.'; end if;
  perform set_config('pf.sistema', '1', true);
  update pedidos set situacao = p_situacao where id = p_pedido and loja_id = l.id;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if p_situacao = 'pronto' then
    update pedido_itens set pronto_em = coalesce(pronto_em, now()) where pedido_id = p_pedido;
  elsif p_situacao in ('novo', 'confirmado', 'em_preparo') then
    update pedido_itens set pronto_em = null where pedido_id = p_pedido and entregue_em is null;
  end if;
  perform set_config('pf.sistema', '', true);
end $$;
revoke all on function kds_situacao(text, text, uuid, situacao_pedido) from public;
grant execute on function kds_situacao(text, text, uuid, situacao_pedido) to anon, authenticated;

-- ---------- atendimento: situação do pedido (com os itens) ----------
create or replace function atend_situacao(p_slug text, p_chave text, p_pedido uuid, p_situacao situacao_pedido) returns void
language plpgsql security definer set search_path = public as $$
declare l lojas; pd pedidos;
begin
  l := atend_loja(p_slug, p_chave);
  if l.id is null then raise exception 'Link do painel de atendimento inválido.'; end if;
  select * into pd from pedidos where id = p_pedido and loja_id = l.id;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  perform set_config('pf.sistema', '1', true);
  update pedidos set situacao = p_situacao,
    conferido_em = case when pd.situacao = 'pronto' and p_situacao in ('concluido', 'saiu_entrega') then now()
                        when p_situacao in ('novo', 'confirmado', 'em_preparo', 'pronto') then null
                        else conferido_em end
  where id = p_pedido;
  -- itens: saiu ou entregue = tudo entregue; voltou para a cozinha = o que não foi entregue deixa de estar pronto
  if p_situacao in ('concluido', 'saiu_entrega') then
    update pedido_itens set entregue_em = coalesce(entregue_em, now()), pronto_em = coalesce(pronto_em, now()) where pedido_id = p_pedido;
  elsif p_situacao in ('novo', 'confirmado', 'em_preparo') then
    update pedido_itens set pronto_em = null where pedido_id = p_pedido and entregue_em is null;
  end if;
  perform set_config('pf.sistema', '', true);
end $$;
revoke all on function atend_situacao(text, text, uuid, situacao_pedido) from public;
grant execute on function atend_situacao(text, text, uuid, situacao_pedido) to anon, authenticated;

-- atendimento: entregar na mesa os itens conferidos (o resto continua na cozinha)
create or replace function atend_entregar_itens(p_slug text, p_chave text, p_pedido uuid, p_itens uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare l lojas; pd pedidos; v_falta int;
begin
  l := atend_loja(p_slug, p_chave);
  if l.id is null then raise exception 'Link do painel de atendimento inválido.'; end if;
  select * into pd from pedidos where id = p_pedido and loja_id = l.id;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if pd.situacao in ('cancelado', 'concluido', 'saiu_entrega') then raise exception 'Este pedido já foi finalizado.'; end if;
  update pedido_itens set entregue_em = now()
  where pedido_id = p_pedido and entregue_em is null and pronto_em is not null
    and (id = any(p_itens) or item_pai_id = any(p_itens));
  select count(*) into v_falta from pedido_itens where pedido_id = p_pedido and item_pai_id is null and entregue_em is null;
  if v_falta = 0 then
    perform set_config('pf.sistema', '1', true);
    update pedidos set situacao = 'concluido', conferido_em = now() where id = p_pedido;
    perform set_config('pf.sistema', '', true);
  end if;
end $$;
revoke all on function atend_entregar_itens(text, text, uuid, uuid[]) from public;
grant execute on function atend_entregar_itens(text, text, uuid, uuid[]) to anon, authenticated;

-- ---------- comanda/balcão: avisar o cliente que o pedido está pronto ----------
create or replace function atend_chamar(p_slug text, p_chave text, p_pedido uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l lojas;
begin
  l := atend_loja(p_slug, p_chave);
  if l.id is null then raise exception 'Link do painel de atendimento inválido.'; end if;
  perform set_config('pf.sistema', '1', true);
  update pedidos set chamado_em = coalesce(chamado_em, now()) where id = p_pedido and loja_id = l.id and situacao not in ('cancelado', 'concluido');
  if not found then raise exception 'Pedido não encontrado.'; end if;
  perform set_config('pf.sistema', '', true);
end $$;
revoke all on function atend_chamar(text, text, uuid) from public;
grant execute on function atend_chamar(text, text, uuid) to anon, authenticated;

-- o cliente acompanha o pedido pelo celular (taxa a combinar e comanda pronta)
create or replace function pedido_acompanhar(p_slug text, p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('numero', p.numero, 'situacao', p.situacao, 'taxa_status', p.taxa_status,
    'subtotal', p.subtotal, 'taxa_entrega', p.taxa_entrega, 'total', p.total, 'troco', p.troco,
    'pagamento_tipo', p.forma_pagamento_tipo, 'chamado', p.chamado_em is not null, 'mesa', p.mesa, 'bairro', p.bairro, 'texto_whatsapp', p.texto_whatsapp)
  from pedidos p join lojas l on l.id = p.loja_id
  where l.slug = lower(trim(p_slug)) and p.token = coalesce(p_token, '') and length(coalesce(p_token, '')) >= 24;
$$;
revoke all on function pedido_acompanhar(text, text) from public;
grant execute on function pedido_acompanhar(text, text) to anon, authenticated;

-- ---------- pedir a conta ----------
create or replace function conta_mesa(p_slug text, p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'mesa', c.mesa, 'tipo', c.tipo, 'aberta', c.fechada_em is null, 'conta_pedida', c.conta_pedida_em is not null, 'aberta_em', c.aberta_em, 'fechada_em', c.fechada_em,
    'forma', c.forma_pagamento_nome,
    'subtotal', x.itens,
    'taxa_servico_pct', case when l.taxa_servico_ativa then l.taxa_servico_pct end,
    -- conta aberta: taxa calculada sobre os itens (cobrada ao fechar); "só depois de pago": já está em cada pedido
    'taxa_servico', case when c.fechada_em is not null then c.taxa_servico + x.serv_pedidos
                         when l.taxa_servico_ativa and l.mesa_pagamento = 'final' then round(x.itens * l.taxa_servico_pct / 100, 2)
                         else x.serv_pedidos end,
    'total', x.total + case when c.fechada_em is not null then c.taxa_servico
                            when l.taxa_servico_ativa and l.mesa_pagamento = 'final' then round(x.itens * l.taxa_servico_pct / 100, 2) else 0 end,
    'pedidos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'numero', p.numero, 'criado_em', p.criado_em, 'situacao', p.situacao, 'total', p.total, 'cliente', p.cliente_nome,
        'itens', (select coalesce(jsonb_agg(jsonb_build_object('nome', i.nome, 'quantidade', i.quantidade, 'total', i.total,
                                                                'sugestao', i.item_pai_id is not null) order by i.ordem), '[]'::jsonb)
                  from pedido_itens i where i.pedido_id = p.id)) order by p.criado_em)
      from pedidos p where p.mesa_conta_id = c.id), '[]'::jsonb))
  from mesa_contas c join lojas l on l.id = c.loja_id
  cross join lateral (select coalesce(sum(p.subtotal), 0) as itens, coalesce(sum(p.total), 0) as total, coalesce(sum(p.taxa_servico), 0) as serv_pedidos
                      from pedidos p where p.mesa_conta_id = c.id and p.situacao <> 'cancelado') x
  where l.slug = lower(trim(p_slug)) and c.token = p_token;
$$;
revoke all on function conta_mesa(text, text) from public;
grant execute on function conta_mesa(text, text) to anon, authenticated;

create or replace function conta_pedir(p_slug text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update mesa_contas c set conta_pedida_em = coalesce(c.conta_pedida_em, now())
  from lojas l
  where l.id = c.loja_id and l.slug = lower(trim(p_slug)) and c.token = coalesce(p_token, '') and c.fechada_em is null;
  if not found then raise exception 'Conta não encontrada ou já fechada.'; end if;
end $$;
revoke all on function conta_pedir(text, text) from public;
grant execute on function conta_pedir(text, text) to anon, authenticated;
