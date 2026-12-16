-- =====================================================================
-- Pedido Fácil · 015 · Menos tráfego nos painéis (cozinha e atendimento)
-- Rode depois do 014.
--
-- Antes: o painel baixava todos os pedidos do dia a cada 5 segundos (num dia cheio, mais de 150 KB por vez).
-- Agora:
--   1. Cada loja tem um número de versão que sobe sozinho quando algo muda (pedido, item, conta da mesa, loja).
--      O painel só pergunta a versão (resposta minúscula) e baixa a lista apenas quando ela mudou.
--   2. A lista traz só os pedidos em andamento. Entregues e cancelados vêm à parte, só quando alguém abre essa aba.
-- As funções antigas (kds_pedidos, atend_dados) continuam funcionando, para quem ainda estiver com a página antiga aberta.
-- Também: cancelar um item do pedido (o que ainda não foi entregue). Pedido com item já entregue na mesa
--   não pode mais ser cancelado inteiro.
-- Corrige pedidos presos em "Prontos" que não apareciam na Conferência (marca os itens deles como prontos).
-- Não apaga nenhum dado.
-- =====================================================================

create table if not exists painel_versoes (
  loja_id   uuid primary key references lojas(id) on delete cascade,
  versao    bigint not null default 1,
  mudou_em  timestamptz not null default now()
);
alter table painel_versoes enable row level security;   -- sem políticas: só as funções abaixo leem

create or replace function painel_mudou(p_loja uuid) returns void
language sql security definer set search_path = public as $$
  insert into painel_versoes as v (loja_id) values (p_loja)
  on conflict (loja_id) do update set versao = v.versao + 1, mudou_em = now();
$$;
revoke all on function painel_mudou(uuid) from public, anon, authenticated;

create or replace function painel_mudou_trg() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_loja uuid;
begin
  if tg_table_name = 'pedido_itens' then
    select loja_id into v_loja from pedidos where id = coalesce(new.pedido_id, old.pedido_id);
  elsif tg_table_name = 'lojas' then
    v_loja := coalesce(new.id, old.id);
  else
    v_loja := case when tg_op = 'DELETE' then old.loja_id else new.loja_id end;
  end if;
  if v_loja is not null and (tg_op <> 'DELETE' or tg_table_name <> 'lojas') then perform painel_mudou(v_loja); end if;
  return null;
end $$;
revoke all on function painel_mudou_trg() from public, anon, authenticated;

drop trigger if exists painel_mudou on pedidos;
create trigger painel_mudou after insert or update or delete on pedidos for each row execute function painel_mudou_trg();
drop trigger if exists painel_mudou on pedido_itens;
create trigger painel_mudou after insert or update or delete on pedido_itens for each row execute function painel_mudou_trg();
drop trigger if exists painel_mudou on mesa_contas;
create trigger painel_mudou after insert or update or delete on mesa_contas for each row execute function painel_mudou_trg();
drop trigger if exists painel_mudou on lojas;
create trigger painel_mudou after update on lojas for each row execute function painel_mudou_trg();

-- versão atual da loja; o painel só baixa a lista quando ela muda. Link inválido devolve nulo.
create or replace function painel_versao(p_slug text, p_chave text) returns bigint
language plpgsql stable security definer set search_path = public as $$
declare l lojas;
begin
  l := kds_loja(p_slug, p_chave);
  if l.id is null then l := atend_loja(p_slug, p_chave); end if;
  if l.id is null then return null; end if;
  return coalesce((select versao from painel_versoes where loja_id = l.id), 0);
end $$;
revoke all on function painel_versao(text, text) from public;
grant execute on function painel_versao(text, text) to anon, authenticated;

-- cozinha: em andamento (p_historico = false) ou entregues e cancelados do dia (true)
create or replace function kds_lista(p_slug text, p_chave text, p_historico boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb; v bigint;
begin
  v := painel_versao(p_slug, p_chave);
  r := kds_pedidos(p_slug, p_chave);
  if not coalesce((r->>'ok')::boolean, false) then return r; end if;
  return jsonb_set(r, '{pedidos}', coalesce((
      select jsonb_agg(e order by n) from jsonb_array_elements(r->'pedidos') with ordinality t(e, n)
      where (e->>'situacao' in ('saiu_entrega', 'concluido', 'cancelado')) = coalesce(p_historico, false)), '[]'::jsonb))
    || jsonb_build_object('versao', v, 'historico', coalesce(p_historico, false));
end $$;
revoke all on function kds_lista(text, text, boolean) from public;
grant execute on function kds_lista(text, text, boolean) to anon, authenticated;

-- atendimento: em andamento + tudo das mesas/comandas abertas (p_historico = false),
-- ou delivery entregue e cancelado do dia (true). Sempre traz a contagem de entregues e cancelados.
create or replace function atend_lista(p_slug text, p_chave text, p_historico boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb; v bigint; abertas text[]; fim jsonb;
begin
  v := painel_versao(p_slug, p_chave);
  r := atend_dados(p_slug, p_chave);
  if not coalesce((r->>'ok')::boolean, false) then return r; end if;
  select coalesce(array_agg(c->>'id'), '{}') into abertas from jsonb_array_elements(r->'contas') c;
  select jsonb_build_object(
           'concluido', count(*) filter (where e->>'situacao' = 'concluido'),
           'cancelado', count(*) filter (where e->>'situacao' = 'cancelado'))
    into fim
    from jsonb_array_elements(r->'pedidos') e
    where e->>'canal' = 'delivery' and e->>'situacao' in ('concluido', 'cancelado');
  return jsonb_set(r, '{pedidos}', coalesce((
      select jsonb_agg(e order by n) from jsonb_array_elements(r->'pedidos') with ordinality t(e, n)
      where case when coalesce(p_historico, false)
                 then e->>'canal' = 'delivery' and e->>'situacao' in ('concluido', 'cancelado')
                 else e->>'situacao' not in ('concluido', 'cancelado') or coalesce(e->>'mesa_conta_id', '') = any(abertas) end), '[]'::jsonb))
    || jsonb_build_object('versao', v, 'historico', coalesce(p_historico, false), 'fim', fim);
end $$;
revoke all on function atend_lista(text, text, boolean) from public;
grant execute on function atend_lista(text, text, boolean) to anon, authenticated;

-- =====================================================================
-- Cancelar item (e não o pedido inteiro) quando parte já foi entregue na mesa
-- =====================================================================
alter table pedido_itens add column if not exists cancelado_em timestamptz;

-- pedido com item já entregue na mesa não pode ser cancelado inteiro: cancele só os itens que faltam
create or replace function pedido_sem_cancelar_entregue() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.situacao = 'cancelado' and old.situacao <> 'cancelado'
     and exists (select 1 from pedido_itens where pedido_id = new.id and entregue_em is not null and cancelado_em is null) then
    raise exception 'Parte deste pedido já foi entregue. Cancele só os itens que faltam, pelo Painel de atendimento (na mesa).';
  end if;
  return new;
end $$;
drop trigger if exists pedido_sem_cancelar_entregue on pedidos;
create trigger pedido_sem_cancelar_entregue before update of situacao on pedidos for each row execute function pedido_sem_cancelar_entregue();

create or replace function situacao_pelos_itens(p_pedido uuid) returns void
language plpgsql security definer set search_path = public as $$
declare pd pedidos; v_tot int; v_pr int;
begin
  select * into pd from pedidos where id = p_pedido;
  select count(*), count(pronto_em) into v_tot, v_pr from pedido_itens where pedido_id = p_pedido and item_pai_id is null and cancelado_em is null;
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
  if it.cancelado_em is not null then raise exception 'Este item foi cancelado.'; end if;
  if not p_pronto and it.entregue_em is not null then raise exception 'Este item já foi entregue.'; end if;
  update pedido_itens set pronto_em = case when p_pronto then coalesce(pronto_em, now()) end
  where id = p_item or item_pai_id = p_item;
  perform situacao_pelos_itens(it.pedido_id);
end $$;
revoke all on function kds_item(text, text, uuid, boolean) from public;
grant execute on function kds_item(text, text, uuid, boolean) to anon, authenticated;
create or replace function atend_entregar_itens(p_slug text, p_chave text, p_pedido uuid, p_itens uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare l lojas; pd pedidos; v_falta int;
begin
  l := atend_loja(p_slug, p_chave);
  if l.id is null then raise exception 'Link do painel de atendimento inválido.'; end if;
  select * into pd from pedidos where id = p_pedido and loja_id = l.id;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if pd.situacao in ('cancelado', 'concluido', 'saiu_entrega') then raise exception 'Este pedido já foi finalizado.'; end if;
  -- pedido inteiro "pronto" (ex.: marcado antes do item a item) conta todos os itens como prontos
  update pedido_itens set entregue_em = now(), pronto_em = coalesce(pronto_em, now())
  where pedido_id = p_pedido and entregue_em is null and (pronto_em is not null or pd.situacao = 'pronto') and cancelado_em is null
    and (id = any(p_itens) or item_pai_id = any(p_itens));
  select count(*) into v_falta from pedido_itens where pedido_id = p_pedido and item_pai_id is null and entregue_em is null and cancelado_em is null;
  if v_falta = 0 then
    perform set_config('pf.sistema', '1', true);
    update pedidos set situacao = 'concluido', conferido_em = now() where id = p_pedido;
    perform set_config('pf.sistema', '', true);
  end if;
end $$;
revoke all on function atend_entregar_itens(text, text, uuid, uuid[]) from public;
grant execute on function atend_entregar_itens(text, text, uuid, uuid[]) to anon, authenticated;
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
          from pedido_itens i where i.pedido_id = p.id and i.item_pai_id is null and i.cancelado_em is null), '[]'::jsonb))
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
            'id', i.id, 'cancelado', i.cancelado_em is not null, 'pronto', i.pronto_em is not null, 'entregue', i.entregue_em is not null,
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
                  from pedido_itens i where i.pedido_id = p.id and i.cancelado_em is null)) order by p.criado_em)
      from pedidos p where p.mesa_conta_id = c.id), '[]'::jsonb))
  from mesa_contas c join lojas l on l.id = c.loja_id
  cross join lateral (select coalesce(sum(p.subtotal), 0) as itens, coalesce(sum(p.total), 0) as total, coalesce(sum(p.taxa_servico), 0) as serv_pedidos
                      from pedidos p where p.mesa_conta_id = c.id and p.situacao <> 'cancelado') x
  where l.slug = lower(trim(p_slug)) and c.token = p_token;
$$;
revoke all on function conta_mesa(text, text) from public;
grant execute on function conta_mesa(text, text) to anon, authenticated;

-- corrige pedidos que ficaram "presos" em Prontos: marcados prontos antes do script 014, sem os itens prontos
update pedido_itens i set pronto_em = p.atualizado_em
from pedidos p
where p.id = i.pedido_id and p.situacao = 'pronto' and i.pronto_em is null and i.cancelado_em is null;

-- atendimento cancela um item que ainda não foi entregue; o valor sai do pedido (e da conta da mesa)
create or replace function atend_cancelar_item(p_slug text, p_chave text, p_item uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l lojas; it pedido_itens; pd pedidos; v_valor numeric; v_sub numeric; v_serv numeric; v_resta int;
begin
  l := atend_loja(p_slug, p_chave);
  if l.id is null then raise exception 'Link do painel de atendimento inválido.'; end if;
  select i.* into it from pedido_itens i join pedidos p on p.id = i.pedido_id
  where i.id = p_item and p.loja_id = l.id and i.item_pai_id is null;
  if not found then raise exception 'Item não encontrado.'; end if;
  if it.cancelado_em is not null then raise exception 'Este item já foi cancelado.'; end if;
  if it.entregue_em is not null then raise exception 'Este item já foi entregue e não pode ser cancelado.'; end if;
  select * into pd from pedidos where id = it.pedido_id;
  if pd.situacao in ('cancelado', 'concluido', 'saiu_entrega') then raise exception 'Este pedido já foi finalizado.'; end if;

  v_valor := it.total + coalesce((select sum(total) from pedido_itens where item_pai_id = it.id), 0);
  update pedido_itens set cancelado_em = now() where id = it.id or item_pai_id = it.id;
  v_sub := greatest(pd.subtotal - v_valor, 0);
  v_serv := case when pd.subtotal > 0 then round(pd.taxa_servico * v_sub / pd.subtotal, 2) else 0 end;
  select count(*) into v_resta from pedido_itens where pedido_id = pd.id and item_pai_id is null and cancelado_em is null;

  perform set_config('pf.sistema', '1', true);
  update pedidos set subtotal = v_sub, taxa_servico = v_serv, total = v_sub + taxa_entrega + v_serv,
    situacao = case when v_resta = 0 then 'cancelado' else situacao end
  where id = pd.id;
  perform set_config('pf.sistema', '', true);
  if v_resta > 0 then perform situacao_pelos_itens(pd.id); end if;
  -- se o que sobrou já foi todo entregue, o pedido termina
  if v_resta > 0 and not exists (select 1 from pedido_itens where pedido_id = pd.id and item_pai_id is null and cancelado_em is null and entregue_em is null) then
    perform set_config('pf.sistema', '1', true);
    update pedidos set situacao = 'concluido', conferido_em = coalesce(conferido_em, now()) where id = pd.id;
    perform set_config('pf.sistema', '', true);
  end if;
  return jsonb_build_object('valor', v_valor + (pd.taxa_servico - v_serv), 'pago', pd.pago_em is not null, 'pedido_cancelado', v_resta = 0);
end $$;
revoke all on function atend_cancelar_item(text, text, uuid) from public;
grant execute on function atend_cancelar_item(text, text, uuid) to anon, authenticated;

-- fechar a conta da mesa/comanda encerra os pedidos dela (nada fica preso em "Prontos" na cozinha)
create or replace function atend_fechar_conta(p_slug text, p_chave text, p_conta uuid, p_forma uuid, p_cobrar_taxa boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  l      lojas;
  c      mesa_contas;
  forma  formas_pagamento;
  v_pend numeric;    -- itens ainda não pagos
  v_tot  numeric;
  v_serv numeric := 0;
begin
  l := atend_loja(p_slug, p_chave);
  if l.id is null then raise exception 'Link do painel de atendimento inválido.'; end if;
  select * into c from mesa_contas where id = p_conta and loja_id = l.id for update;
  if not found then raise exception 'Conta não encontrada.'; end if;
  if c.fechada_em is not null then raise exception 'Esta conta já foi fechada.'; end if;
  if exists (select 1 from pedidos where mesa_conta_id = c.id and situacao <> 'cancelado' and aguarda_pagamento) then
    raise exception 'Há pedido desta mesa aguardando confirmação de pagamento.';
  end if;
  select coalesce(sum(subtotal), 0) into v_pend from pedidos where mesa_conta_id = c.id and situacao <> 'cancelado' and pago_em is null;
  if v_pend > 0 then
    select f.* into forma from formas_pagamento f join loja_formas_pagamento lf on lf.forma_id = f.id
    where f.id = p_forma and lf.loja_id = l.id and f.ativo and lf.na_loja;
    if not found then raise exception 'Escolha a forma de pagamento.'; end if;
    if coalesce(p_cobrar_taxa, true) and l.taxa_servico_ativa and l.mesa_pagamento = 'final' then
      v_serv := round(v_pend * l.taxa_servico_pct / 100, 2);
    end if;
  end if;
  select coalesce(sum(total), 0) into v_tot from pedidos where mesa_conta_id = c.id and situacao <> 'cancelado';
  update mesa_contas set fechada_em = now(), forma_pagamento_id = forma.id, forma_pagamento_nome = forma.nome,
                         taxa_servico = v_serv, total = v_tot + v_serv
  where id = c.id;
  if v_pend > 0 then
    perform set_config('pf.sistema', '1', true);
    update pedidos set forma_pagamento_id = forma.id, forma_pagamento_nome = forma.nome, forma_pagamento_tipo = forma.tipo,
                       pago_em = now(), aguarda_pagamento = false
    where mesa_conta_id = c.id and situacao <> 'cancelado' and pago_em is null;
    perform set_config('pf.sistema', '', true);
  end if;
  -- conta fechada = cliente pagou e levou: o que ainda estava pronto, na cozinha ou sem conferir é dado como entregue
  perform set_config('pf.sistema', '1', true);
  update pedido_itens set pronto_em = coalesce(pronto_em, now()), entregue_em = coalesce(entregue_em, now())
  where cancelado_em is null and entregue_em is null
    and pedido_id in (select id from pedidos where mesa_conta_id = c.id and situacao not in ('cancelado', 'concluido'));
  update pedidos set situacao = 'concluido', conferido_em = coalesce(conferido_em, now())
  where mesa_conta_id = c.id and situacao not in ('cancelado', 'concluido');
  perform set_config('pf.sistema', '', true);
  return jsonb_build_object('total', v_tot + v_serv, 'taxa_servico', v_serv, 'forma', forma.nome);
end $$;
revoke all on function atend_fechar_conta(text, text, uuid, uuid, boolean) from public;
grant execute on function atend_fechar_conta(text, text, uuid, uuid, boolean) to anon, authenticated;

-- corrige os que já ficaram presos: pedidos de contas já fechadas que não foram encerrados
do $$
begin
  perform set_config('pf.sistema', '1', true);
  update pedido_itens set pronto_em = coalesce(pronto_em, now()), entregue_em = coalesce(entregue_em, now())
  where cancelado_em is null and entregue_em is null
    and pedido_id in (select p.id from pedidos p join mesa_contas c on c.id = p.mesa_conta_id
                      where c.fechada_em is not null and p.situacao not in ('cancelado', 'concluido'));
  update pedidos p set situacao = 'concluido', conferido_em = coalesce(p.conferido_em, c.fechada_em)
  from mesa_contas c
  where c.id = p.mesa_conta_id and c.fechada_em is not null and p.situacao not in ('cancelado', 'concluido');
  perform set_config('pf.sistema', '', true);
end $$;
