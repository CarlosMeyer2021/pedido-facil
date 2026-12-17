-- =====================================================================
-- Pedido Fácil · 019 · Acompanhamentos
-- Rode depois do 018.
--
-- - Produto que não aparece sozinho no cardápio (granola, gelo, limão, maionese...): continua cadastrado, com preço,
--   para ser usado como acompanhamento e contar nos relatórios.
-- - Grupos de acompanhamentos (ex.: "Coberturas do açaí", "Gelo e limão"), com onde aparecem: mesa, viagem, delivery,
--   e se aparecem no carrinho para o pedido inteiro (sachês, talheres).
-- - Em cada produto: grupos grátis (com quantidade, ou sem limite) e grupos pagos ("Deixe mais saboroso"), com máximo.
-- - O banco confere tudo ao gravar o pedido (quantidade grátis, máximo, preço dos pagos).
-- Não apaga nem altera dados.
-- =====================================================================

alter table produtos add column if not exists vende_sozinho boolean not null default true;
alter table pedido_itens add column if not exists acomps jsonb;
alter table pedidos add column if not exists acomps jsonb;

create table if not exists acomp_grupos (
  id           uuid primary key default gen_random_uuid(),
  conta_id     uuid not null default minha_conta() references contas (id) on delete cascade,
  nome         text not null check (length(trim(nome)) > 0),
  titulo_pago  text,                                    -- título da parte paga para o cliente (ex.: "Deixe mais saboroso")
  na_mesa      boolean not null default true,
  na_viagem    boolean not null default true,
  no_delivery  boolean not null default true,
  no_pedido    boolean not null default false,          -- aparece no carrinho para o pedido inteiro (grátis)
  ativo        boolean not null default true,
  ordem        integer not null default 0,
  criado_em    timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create table if not exists acomp_itens (
  id          uuid primary key default gen_random_uuid(),
  conta_id    uuid not null default minha_conta() references contas (id) on delete cascade,
  grupo_id    uuid not null references acomp_grupos (id) on delete cascade,
  produto_id  uuid not null references produtos (id) on delete cascade,
  ordem       integer not null default 0,
  unique (grupo_id, produto_id)
);
create table if not exists produto_acomps (
  id          uuid primary key default gen_random_uuid(),
  conta_id    uuid not null default minha_conta() references contas (id) on delete cascade,
  produto_id  uuid not null references produtos (id) on delete cascade,
  grupo_id    uuid not null references acomp_grupos (id) on delete cascade,
  tipo        text not null check (tipo in ('gratis', 'pago')),
  qtd_gratis  integer check (qtd_gratis between 1 and 99),   -- grátis: quantos (vazio = sem limite)
  maximo      integer check (maximo between 1 and 99),       -- pago: no máximo quantos (vazio = sem limite)
  ordem       integer not null default 0,
  unique (produto_id, grupo_id, tipo)
);
create index if not exists acomp_itens_grupo_idx on acomp_itens (grupo_id);
create index if not exists produto_acomps_produto_idx on produto_acomps (produto_id);

drop trigger if exists acomp_grupos_conta on acomp_grupos;
create trigger acomp_grupos_conta before insert or update on acomp_grupos for each row execute function confere_conta();
drop trigger if exists acomp_grupos_atualizado on acomp_grupos;
create trigger acomp_grupos_atualizado before update on acomp_grupos for each row execute function marca_atualizado();
drop trigger if exists acomp_itens_conta on acomp_itens;
create trigger acomp_itens_conta before insert or update on acomp_itens for each row execute function confere_conta('grupo_id', 'acomp_grupos', 'produto_id', 'produtos');
drop trigger if exists produto_acomps_conta on produto_acomps;
create trigger produto_acomps_conta before insert or update on produto_acomps for each row execute function confere_conta('produto_id', 'produtos', 'grupo_id', 'acomp_grupos');

do $$
declare t text;
begin
  foreach t in array array['acomp_grupos', 'acomp_itens', 'produto_acomps'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_membros', t);
    execute format('create policy %I on %I for all to authenticated using (sou_membro(conta_id)) with check (sou_membro(conta_id))', t || '_membros', t);
  end loop;
end $$;

-- produto que não aparece sozinho fica fora da lista do cardápio (e não pode ser pedido sozinho)
create or replace function produto_visivel(p_produto uuid, p_tabela uuid, p_canal canal_venda) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select produto_ativo_no_canal(p.id, p_canal) and p.vende_sozinho and case
      when p.tipo = 'comum' then preco_produto(p_tabela, p.id, p_canal) > 0
      else exists (select 1 from combo_etapas e where e.produto_id = p.id)
       and not exists (
         select 1 from combo_etapas e
         where e.produto_id = p.id and e.minimo > 0
           and (select count(*) from combo_opcoes o where o.etapa_id = e.id and opcao_disponivel(o.id, p_tabela, p_canal)) < e.minimo)
    end
    from produtos p where p.id = p_produto), false);
$$;
revoke all on function produto_visivel(uuid, uuid, canal_venda) from public, anon;
grant execute on function produto_visivel(uuid, uuid, canal_venda) to authenticated;

-- acompanhamentos do cardápio (por loja e tipo de venda): grupos, itens com preço e o que cada produto aceita
create or replace function acomps_publico(p_slug text, p_canal text default 'delivery', p_tipo text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l lojas; canal canal_venda; v_tv text; tab uuid;
begin
  begin canal := coalesce(nullif(p_canal, ''), 'delivery')::canal_venda; exception when invalid_text_representation then return null; end;
  select * into l from lojas where slug = lower(trim(p_slug)) and loja_liberada(id);
  if not found then return null; end if;
  v_tv := case when canal = 'delivery' then 'delivery' when p_tipo = 'viagem' then 'viagem' else 'mesa' end;
  tab := l.tabela_preco_id;
  return jsonb_build_object(
    'grupos', coalesce((
      select jsonb_object_agg(g.id, jsonb_build_object('nome', g.nome, 'titulo_pago', g.titulo_pago, 'no_pedido', g.no_pedido,
               'itens', coalesce((select jsonb_agg(jsonb_build_object('produto_id', op.id, 'nome', op.nome, 'preco', preco_produto(tab, op.id, canal)) order by ai.ordem)
                                  from acomp_itens ai join produtos op on op.id = ai.produto_id
                                  where ai.grupo_id = g.id and produto_ativo_no_canal(op.id, canal)), '[]'::jsonb)))
      from acomp_grupos g
      where g.conta_id = l.conta_id and g.ativo
        and case v_tv when 'mesa' then g.na_mesa when 'viagem' then g.na_viagem else g.no_delivery end), '{}'::jsonb),
    'produtos', coalesce((
      select jsonb_object_agg(x.produto_id, x.lista) from (
        select pa.produto_id, jsonb_agg(jsonb_build_object('grupo_id', pa.grupo_id, 'tipo', pa.tipo, 'qtd_gratis', pa.qtd_gratis, 'maximo', pa.maximo)
                 order by pa.tipo, pa.ordem) as lista
        from produto_acomps pa join acomp_grupos g on g.id = pa.grupo_id
        where g.conta_id = l.conta_id and g.ativo
          and case v_tv when 'mesa' then g.na_mesa when 'viagem' then g.na_viagem else g.no_delivery end
        group by pa.produto_id) x), '{}'::jsonb));
end $$;
revoke all on function acomps_publico(text, text, text) from public;
grant execute on function acomps_publico(text, text, text) to anon, authenticated;

create or replace function texto_pedido_whatsapp(p_pedido uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  pd  pedidos;
  l   lojas;
  it  pedido_itens;
  sg  pedido_itens;
  esc jsonb;
  opj jsonb;
  t   text[] := '{}';
begin
  select * into pd from pedidos where id = p_pedido;
  select * into l from lojas where id = pd.loja_id;
  t := t || case when pd.tipo_venda = 'viagem' then '*🛍️ PARA VIAGEM*'
                 when pd.canal = 'loja' then
                   case when exists (select 1 from mesa_contas c where c.id = pd.mesa_conta_id and c.tipo = 'comanda')
                        then '*🍽️ COMANDA ' || upper(pd.mesa) || '*' else '*🍽️ MESA ' || upper(pd.mesa) || '*' end
                 when pd.retirada then '*🏃 RETIRADA (o cliente manda buscar)*' else '*🛵 DELIVERY*' end;
  t := t || ('*Pedido nº ' || pd.numero || '* · ' || l.nome_fantasia);
  t := t || to_char(pd.criado_em at time zone l.fuso, 'DD/MM/YYYY HH24:MI');
  t := array_append(t, '');
  for it in select * from pedido_itens where pedido_id = p_pedido and item_pai_id is null order by ordem loop
    t := t || ('*' || it.quantidade || 'x ' || it.nome || '* · ' || fmt_brl(it.total));
    if cardinality(it.sem) > 0 then
      t := t || ('   *SEM:* ' || upper(array_to_string(it.sem, ', ')));
    end if;
    -- acompanhamentos: grátis numa linha; os pagos um por linha, com o valor
    if exists (select 1 from jsonb_array_elements(coalesce(it.acomps, '[]')) a where a ->> 'tipo' = 'gratis') then
      t := t || ('   Com: ' || (select string_agg(a ->> 'nome', ', ') from jsonb_array_elements(it.acomps) a where a ->> 'tipo' = 'gratis'));
    end if;
    for esc in select * from jsonb_array_elements(coalesce(it.acomps, '[]')) a where a ->> 'tipo' = 'pago' loop
      t := t || ('   + ' || (esc ->> 'nome') || ' · ' || fmt_brl((esc ->> 'preco')::numeric * it.quantidade));
    end loop;
    for esc in select * from jsonb_array_elements(coalesce(it.escolhas, '[]')) loop
      for opj in select * from jsonb_array_elements(esc -> 'opcoes') loop
        t := t || ('   > ' || (opj ->> 'nome'));
        if jsonb_array_length(coalesce(opj -> 'sem', '[]')) > 0 then
          t := t || ('      *SEM:* ' || upper((select string_agg(v, ', ') from jsonb_array_elements_text(opj -> 'sem') x(v))));
        end if;
      end loop;
    end loop;
    for sg in select * from pedido_itens where item_pai_id = it.id order by ordem loop
      t := t || ('   + ' || sg.nome || ' · ' || fmt_brl(sg.total));
      if sg.itens_sugestao is not null and cardinality(sg.itens_sugestao) > 0 then
        t := t || ('      (' || array_to_string(sg.itens_sugestao, ' + ') || ')');
      end if;
    end loop;
    if it.observacao is not null then t := t || ('   Obs.: ' || it.observacao); end if;
  end loop;
  if jsonb_array_length(coalesce(pd.acomps, '[]')) > 0 then
    t := t || ('Mandar junto: ' || (select string_agg(a ->> 'nome', ', ') from jsonb_array_elements(pd.acomps) a));
  end if;
  t := array_append(t, '');
  t := t || ('Subtotal: ' || fmt_brl(pd.subtotal));
  if pd.canal = 'delivery' then
    t := t || case when pd.retirada then 'Retirada: sem taxa de entrega'
                   when pd.taxa_status = 'aguardando_loja' then 'Entrega: a combinar (a loja informa a taxa)'
                   else 'Entrega: ' || fmt_brl(pd.taxa_entrega) end;
  end if;
  if pd.taxa_servico > 0 then t := t || ('Taxa de serviço: ' || fmt_brl(pd.taxa_servico)); end if;
  t := t || ('*Total: ' || fmt_brl(pd.total) || '*');
  t := t || ('Pagamento: ' || pd.forma_pagamento_nome);
  if pd.forma_pagamento_tipo = 'dinheiro' then
    t := t || case when pd.pago_com is null then 'Sem troco'
                   else 'Troco para ' || fmt_brl(pd.pago_com) || ' · levar ' || fmt_brl(pd.troco) end;
  end if;
  t := array_append(t, '');
  t := t || ('Cliente: ' || pd.cliente_nome || coalesce(' · ' || pd.cliente_telefone, ''));
  if pd.retirada then
    if pd.retirada_por is not null then t := t || ('Quem vai retirar: ' || pd.retirada_por); end if;
  elsif pd.canal = 'delivery' then
    t := t || ('Endereço: ' || concat_ws(', ', pd.rua, pd.numero_endereco, pd.complemento, pd.bairro, pd.cidade_uf));
    if pd.referencia is not null then t := t || ('Referência: ' || pd.referencia); end if;
  end if;
  if pd.observacoes is not null then t := t || ('Observações: ' || pd.observacoes); end if;
  return array_to_string(t, E'\n');
end $$;
revoke all on function texto_pedido_whatsapp(uuid) from public, anon;

create or replace function criar_pedido(p_pedido jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  l          lojas;
  canal      canal_venda;
  tab        uuid;
  it         jsonb;
  esc        jsonb;
  opj        jsonb;
  p          produtos;
  e          combo_etapas;
  o          combo_opcoes;
  op         produtos;
  s          sugestoes;
  forma      formas_pagamento;
  v_qtd      int;
  v_base     numeric;
  v_sugs     numeric;
  v_sub      numeric := 0;
  v_taxa     numeric := 0;
  v_total    numeric;
  v_dist     numeric;
  v_troco    numeric;
  v_pago     numeric;
  v_sem      text[];
  v_escolhas jsonb;
  v_ops      jsonb;
  v_n        int;
  v_nome     text;
  v_tel      text;
  v_mesa     text;
  v_bairro   entrega_bairros;
  v_cli      uuid;
  v_ped      uuid;
  v_num      int;
  v_item     uuid;
  v_ordem    int := 0;
  v_linhas   jsonb := '[]'::jsonb;   -- itens já validados, gravados depois do pedido
  v_txt      text;
  r          jsonb;
  v_ac       jsonb;                   -- acompanhamentos escolhidos no item
  v_add      numeric;                 -- soma dos acompanhamentos pagos do item
  ga         record;
  v_acp      jsonb := '[]'::jsonb;    -- acompanhamentos do pedido inteiro (sachês, talheres...)
  v_final    boolean;                -- mesa com conta aberta: paga no final
  v_aguarda  boolean := false;       -- só vai para a cozinha depois de pago
  v_conta    mesa_contas;
  v_serv     numeric := 0;            -- taxa de serviço (mesa "só depois de pago": entra em cada pedido)
  v_i        int;
  v_combinar boolean := false;        -- bairro fora da lista: a loja informa a taxa depois
  v_retira   boolean := false;        -- o cliente manda buscar (sem endereço, sem taxa)
  v_tok      text;
  v_tipo     text;                    -- mesa | viagem | delivery
  v_balcao   boolean := false;        -- lançado pelo Painel de atendimento (caixa ou garçom)
  v_pago_agora boolean := false;      -- balcão: o caixa já recebeu
  v_promo    boolean := false;        -- cliente aceitou receber promoções
  end_       jsonb := coalesce(p_pedido -> 'endereco', '{}'::jsonb);
begin
  -- loja e canal
  begin
    canal := coalesce(nullif(p_pedido ->> 'canal', ''), 'delivery')::canal_venda;
  exception when invalid_text_representation then
    raise exception 'Canal inválido.';
  end;
  select * into l from lojas where slug = lower(trim(p_pedido ->> 'loja'));
  if not found or not loja_liberada(l.id) or l.tabela_preco_id is null then
    raise exception 'Cardápio indisponível no momento.';
  end if;
  v_balcao := l.atend_chave is not null and coalesce(p_pedido ->> 'balcao_chave', '') = l.atend_chave;
  v_tipo := case when canal = 'delivery' then 'delivery' when p_pedido ->> 'tipo' = 'viagem' then 'viagem' else 'mesa' end;
  if canal = 'delivery' and not l.faz_delivery then raise exception 'Esta loja não faz delivery.'; end if;
  if v_tipo = 'mesa' and not l.atende_mesas then raise exception 'Esta loja não recebe pedidos pela mesa.'; end if;
  if v_tipo = 'viagem' and not l.atende_viagem then raise exception 'Esta loja não vende para viagem pelo cardápio.'; end if;
  if not loja_aberta(l.id) then
    raise exception 'A loja está fechada agora.';
  end if;
  tab := l.tabela_preco_id;

  -- cliente
  v_nome := nullif(trim(p_pedido -> 'cliente' ->> 'nome'), '');
  v_tel  := nullif(regexp_replace(coalesce(p_pedido -> 'cliente' ->> 'telefone', ''), '\D', '', 'g'), '');
  v_mesa := nullif(trim(p_pedido ->> 'mesa'), '');
  if v_nome is null then raise exception 'Informe seu nome.'; end if;
  if v_tel is not null and v_tel !~ '^[0-9]{10,13}$' then raise exception 'Telefone inválido. Informe com DDD.'; end if;
  if canal = 'delivery' then
    if v_tel is null and not v_balcao then raise exception 'Informe seu telefone com DDD.'; end if;
    v_retira := l.entrega_por::text = 'retirada';
    if not v_retira and (nullif(trim(end_ ->> 'rua'), '') is null or nullif(trim(end_ ->> 'numero'), '') is null or nullif(trim(end_ ->> 'bairro'), '') is null) then
      raise exception 'Informe o endereço de entrega (rua, número e bairro).';
    end if;
  else
    if v_tipo = 'viagem' then
      v_mesa := null;                                   -- para viagem: só o número do pedido
    elsif coalesce(l.qtd_mesas, 0) > 0 then
      -- mesa vem do QR Code da própria mesa, com a chave dela (o cliente não digita); o painel lança sem chave
      if v_mesa is null or v_mesa !~ '^[0-9]{1,3}$' or v_mesa::int not between 1 and l.qtd_mesas
         or (not v_balcao and coalesce(p_pedido ->> 'mesa_chave', '') <> mesa_chave(l.id, v_mesa::int)) then
        raise exception 'Mesa não identificada. Leia de novo o QR Code que está na sua mesa.';
      end if;
      v_mesa := v_mesa::int::text;
    elsif v_mesa is null then
      raise exception 'Informe o número da mesa.';
    end if;
  end if;

  -- proteção simples contra robô: no máximo 5 pedidos do mesmo telefone na mesma loja em 10 minutos
  if v_tel is not null and (select count(*) from pedidos where loja_id = l.id and cliente_telefone = v_tel
                            and criado_em > now() - interval '10 minutes') >= 5 then
    raise exception 'Muitos pedidos seguidos. Aguarde alguns minutos.';
  end if;

  if coalesce(jsonb_typeof(p_pedido -> 'itens'), '') <> 'array' or jsonb_array_length(p_pedido -> 'itens') = 0 then
    raise exception 'O pedido está vazio.';
  end if;
  if jsonb_array_length(p_pedido -> 'itens') > 50 then raise exception 'Pedido com itens demais.'; end if;

  -- ===== itens: tudo conferido com o cardápio e preço do banco
  for it in select * from jsonb_array_elements(p_pedido -> 'itens') loop
    select * into p from produtos where id = (it ->> 'produto_id')::uuid and conta_id = l.conta_id;
    if not found or not produto_visivel(p.id, tab, canal) then
      raise exception 'Um item do pedido não está mais disponível. Atualize o cardápio.';
    end if;
    v_qtd := coalesce((it ->> 'quantidade')::int, 1);
    if v_qtd < 1 or v_qtd > 99 then raise exception 'Quantidade inválida em %.', p.nome; end if;

    v_sem := '{}'; v_escolhas := null;
    if p.tipo = 'comum' then
      v_base := preco_produto(tab, p.id, canal);
      select coalesce(array_agg(i.nome order by i.ordem), '{}') into v_sem
      from produto_ingredientes i
      where i.produto_id = p.id and i.pode_tirar
        and i.id in (select (v #>> '{}')::uuid from jsonb_array_elements(coalesce(it -> 'sem', '[]')) x(v));
      if (select count(*) from jsonb_array_elements(coalesce(it -> 'sem', '[]'))) <> coalesce(array_length(v_sem, 1), 0) then
        raise exception 'Ingrediente que não pode ser tirado em %.', p.nome;
      end if;
    else
      -- combo: soma das opções escolhidas, respeitando mínimo e máximo de cada etapa
      v_base := 0; v_escolhas := '[]'::jsonb;
      if exists (select 1 from jsonb_array_elements(coalesce(it -> 'escolhas', '[]')) x(v)
                 where not exists (select 1 from combo_etapas ce where ce.id = (v ->> 'etapa_id')::uuid and ce.produto_id = p.id)) then
        raise exception 'Escolha inválida no combo %.', p.nome;
      end if;
      for e in select * from combo_etapas where produto_id = p.id order by ordem loop
        select v into esc from jsonb_array_elements(coalesce(it -> 'escolhas', '[]')) x(v) where (v ->> 'etapa_id')::uuid = e.id limit 1;
        v_n := coalesce(jsonb_array_length(esc -> 'opcoes'), 0);
        if v_n < e.minimo or v_n > e.maximo then
          raise exception '%: %', p.nome || ' / ' || e.titulo,
            case when e.minimo = e.maximo then 'escolha ' || e.minimo
                 when e.minimo = 0 then 'escolha até ' || e.maximo
                 else 'escolha de ' || e.minimo || ' a ' || e.maximo end;
        end if;
        v_ops := '[]'::jsonb;
        for opj in select * from jsonb_array_elements(coalesce(esc -> 'opcoes', '[]')) loop
          select * into o from combo_opcoes where id = (opj ->> 'opcao_id')::uuid and etapa_id = e.id;
          if not found or not opcao_disponivel(o.id, tab, canal) then
            raise exception 'Uma opção do combo % não está mais disponível.', p.nome;
          end if;
          select * into op from produtos where id = o.produto_id;
          select coalesce(array_agg(i.nome order by i.ordem), '{}') into v_sem
          from produto_ingredientes i
          where i.produto_id = op.id and i.pode_tirar
            and i.id in (select (v #>> '{}')::uuid from jsonb_array_elements(coalesce(opj -> 'sem', '[]')) x(v));
          if (select count(*) from jsonb_array_elements(coalesce(opj -> 'sem', '[]'))) <> coalesce(array_length(v_sem, 1), 0) then
            raise exception 'Ingrediente que não pode ser tirado em %.', op.nome;
          end if;
          v_base := v_base + opcao_preco(o.id, tab, canal);
          v_ops := v_ops || jsonb_build_object('produto_id', op.id, 'nome', op.nome, 'preco', opcao_preco(o.id, tab, canal), 'sem', to_jsonb(v_sem));
        end loop;
        if jsonb_array_length(v_ops) > 0 then
          v_escolhas := v_escolhas || jsonb_build_object('etapa', e.titulo, 'opcoes', v_ops);
        end if;
      end loop;
      v_sem := '{}';
    end if;

    -- sugestões aceitas: só as que o produto oferece e que estão disponíveis
    v_sugs := 0;
    r := '[]'::jsonb;
    for s in select sg.* from sugestoes sg
             where sg.id in (select (v #>> '{}')::uuid from jsonb_array_elements(coalesce(it -> 'sugestoes', '[]')) x(v)) loop
      if not exists (select 1 from produto_sugestoes ps where ps.produto_id = p.id and ps.sugestao_id = s.id)
         or not sugestao_disponivel(s.id, tab, canal) then
        raise exception 'A sugestão % não está mais disponível.', s.nome;
      end if;
      v_sugs := v_sugs + s.preco;
      r := r || jsonb_build_object('sugestao_id', s.id, 'nome', s.nome, 'preco', s.preco,
                 'itens', (select to_jsonb(array_agg(ip.nome order by si.ordem)) from sugestao_itens si join produtos ip on ip.id = si.produto_id where si.sugestao_id = s.id));
    end loop;
    if jsonb_array_length(r) <> (select count(distinct v #>> '{}') from jsonb_array_elements(coalesce(it -> 'sugestoes', '[]')) x(v)) then
      raise exception 'Sugestão inválida em %.', p.nome;
    end if;

    -- acompanhamentos: só os grupos ligados ao produto, dentro da quantidade; os pagos somam no preço
    v_ac := '[]'::jsonb; v_add := 0;
    if jsonb_array_length(coalesce(it -> 'acomps', '[]')) > 40 then raise exception 'Acompanhamentos demais em %.', p.nome; end if;
    for ga in
      select pa.grupo_id, pa.tipo, pa.qtd_gratis, pa.maximo, g.nome, count(*) as n, count(distinct (v ->> 'produto_id')) as nd
      from jsonb_array_elements(coalesce(it -> 'acomps', '[]')) x(v)
      left join produto_acomps pa on pa.produto_id = p.id and pa.grupo_id = (v ->> 'grupo_id')::uuid and pa.tipo = v ->> 'tipo'
      left join acomp_grupos g on g.id = pa.grupo_id and g.ativo
        and case v_tipo when 'mesa' then g.na_mesa when 'viagem' then g.na_viagem else g.no_delivery end
      group by pa.grupo_id, pa.tipo, pa.qtd_gratis, pa.maximo, g.nome, g.id
      having true
    loop
      if ga.grupo_id is null or ga.nome is null then raise exception 'Um acompanhamento de % não está mais disponível. Atualize o cardápio.', p.nome; end if;
      if ga.n <> ga.nd then raise exception 'Acompanhamento repetido em %.', p.nome; end if;
      if ga.tipo = 'gratis' and ga.qtd_gratis is not null and ga.n > ga.qtd_gratis then
        raise exception '%: escolha até % acompanhamento(s) grátis em %.', p.nome, ga.qtd_gratis, ga.nome;
      end if;
      if ga.tipo = 'pago' and ga.maximo is not null and ga.n > ga.maximo then
        raise exception '%: escolha até % em %.', p.nome, ga.maximo, ga.nome;
      end if;
    end loop;
    for ga in
      select (v ->> 'grupo_id')::uuid as grupo_id, v ->> 'tipo' as tipo, ap.id, ap.nome,
             case when v ->> 'tipo' = 'pago' then preco_produto(tab, ap.id, canal) else 0 end as preco
      from jsonb_array_elements(coalesce(it -> 'acomps', '[]')) with ordinality x(v, n)
      left join acomp_itens ai on ai.grupo_id = (v ->> 'grupo_id')::uuid and ai.produto_id = (v ->> 'produto_id')::uuid
      left join produtos ap on ap.id = ai.produto_id and produto_ativo_no_canal(ap.id, canal)
      order by x.n
    loop
      if ga.id is null then raise exception 'Um acompanhamento de % não está mais disponível. Atualize o cardápio.', p.nome; end if;
      v_add := v_add + ga.preco;
      v_ac := v_ac || jsonb_build_object('grupo_id', ga.grupo_id, 'tipo', ga.tipo, 'produto_id', ga.id, 'nome', ga.nome, 'preco', ga.preco);
    end loop;
    v_base := v_base + v_add;

    v_sub := v_sub + (v_base + v_sugs) * v_qtd;
    v_linhas := v_linhas || jsonb_build_object(
      'produto', to_jsonb(p), 'quantidade', v_qtd, 'preco', v_base, 'sem', to_jsonb(v_sem), 'acomps', nullif(v_ac, '[]'::jsonb),
      'escolhas', v_escolhas, 'sugestoes', r, 'observacao', nullif(trim(it ->> 'observacao'), ''));
  end loop;

  -- acompanhamentos do pedido inteiro (grátis): só de grupos marcados "no pedido" para este tipo de venda
  for ga in
    select ap.id, ap.nome, gg.id as gid
    from jsonb_array_elements(coalesce(p_pedido -> 'acomps_pedido', '[]')) with ordinality x(v, n)
    left join produtos ap on ap.id = (v #>> '{}')::uuid and ap.conta_id = l.conta_id and produto_ativo_no_canal(ap.id, canal)
    left join lateral (select g.id from acomp_grupos g join acomp_itens ai on ai.grupo_id = g.id
                       where ai.produto_id = ap.id and g.conta_id = l.conta_id and g.ativo and g.no_pedido
                         and case v_tipo when 'mesa' then g.na_mesa when 'viagem' then g.na_viagem else g.no_delivery end limit 1) gg on true
    order by x.n
  loop
    if ga.gid is null then raise exception 'Um acompanhamento do pedido não está mais disponível. Atualize o cardápio.'; end if;
    v_acp := v_acp || jsonb_build_object('produto_id', ga.id, 'nome', ga.nome);
  end loop;

  -- ===== entrega
  if canal = 'delivery' then
    if l.pedido_minimo is not null and v_sub < l.pedido_minimo then
      raise exception 'Pedido mínimo para delivery: %.', fmt_brl(l.pedido_minimo);
    end if;
    if l.entrega_por::text = 'bairro' then
      select * into v_bairro from entrega_bairros
      where id = nullif(p_pedido ->> 'entrega_bairro_id', '')::uuid and loja_id = l.id and ativo;
      if found then
        v_taxa := v_bairro.taxa;
        if v_bairro.pedido_minimo is not null and v_sub < v_bairro.pedido_minimo then
          raise exception 'Pedido mínimo para o bairro %: %.', v_bairro.bairro, fmt_brl(v_bairro.pedido_minimo);
        end if;
      elsif (end_ ->> 'latitude') is not null and (end_ ->> 'longitude') is not null and l.latitude is not null and l.longitude is not null
            and exists (select 1 from entrega_faixas f where f.loja_id = l.id and f.ate_km >= distancia_km(l.latitude, l.longitude, (end_ ->> 'latitude')::numeric, (end_ ->> 'longitude')::numeric)) then
        -- bairro do CEP fora da lista (nome diferente): cobra pelo preço por distância e avisa a loja em "procurados"
        v_dist := distancia_km(l.latitude, l.longitude, (end_ ->> 'latitude')::numeric, (end_ ->> 'longitude')::numeric);
        select taxa into v_taxa from entrega_faixas where loja_id = l.id and ate_km >= v_dist order by ate_km limit 1;
        perform registrar_bairro_procurado(l.slug, end_ ->> 'bairro', end_ ->> 'cidade_uf', end_ ->> 'cep');
      elsif l.aceita_bairro_combinar and coalesce((p_pedido ->> 'taxa_a_combinar')::boolean, false) then
        v_combinar := true;          -- vai para a loja informar a taxa; só segue para a cozinha depois que o cliente confirmar
        v_taxa := 0;
        perform registrar_bairro_procurado(l.slug, end_ ->> 'bairro', end_ ->> 'cidade_uf', end_ ->> 'cep');
      else
        raise exception 'Infelizmente, ainda não realizamos entregas para o seu endereço.';
      end if;
    elsif l.entrega_por::text in ('gratis', 'retirada') then
      v_taxa := 0;
    else
      if l.latitude is null or l.longitude is null then raise exception 'A loja ainda não configurou a localização para calcular a entrega.'; end if;
      if (end_ ->> 'latitude') is null or (end_ ->> 'longitude') is null then raise exception 'Não foi possível localizar o endereço de entrega.'; end if;
      v_dist := distancia_km(l.latitude, l.longitude, (end_ ->> 'latitude')::numeric, (end_ ->> 'longitude')::numeric);
      select taxa into v_taxa from entrega_faixas where loja_id = l.id and ate_km >= v_dist order by ate_km limit 1;
      if not found then raise exception 'Endereço fora da área de entrega (% km).', replace(v_dist::text, '.', ','); end if;
    end if;
  end if;
  v_total := v_sub + v_taxa;
  if v_tipo = 'mesa' and l.taxa_servico_ativa and l.mesa_pagamento = 'antes' then
    v_serv := round(v_sub * l.taxa_servico_pct / 100, 2);
    v_total := v_total + v_serv;
  end if;

  -- ===== pagamento
  -- mesa com conta aberta: o cliente não escolhe a forma agora; paga tudo no final
  -- delivery: Pix espera a loja confirmar; dinheiro e cartão (pagos na entrega) vão direto para a cozinha
  -- mesa "só depois de pago": todo pedido espera a loja confirmar
  v_final := v_tipo = 'mesa' and l.mesa_pagamento = 'final';
  if not v_final then
  select f.* into forma from formas_pagamento f join loja_formas_pagamento lf on lf.forma_id = f.id
  where f.id = (p_pedido ->> 'forma_pagamento_id')::uuid and lf.loja_id = l.id and f.ativo
    and (case when canal = 'loja' then lf.na_loja else lf.no_delivery end);
  if not found then raise exception 'Escolha uma forma de pagamento disponível.'; end if;
  if forma.tipo = 'dinheiro' then
    v_pago := nullif(p_pedido ->> 'pago_com', '')::numeric;
    if v_pago is not null then
      if v_pago < v_total then raise exception 'O valor em dinheiro é menor que o total do pedido.'; end if;
      v_troco := v_pago - v_total;
    end if;
  end if;
  -- viagem: a loja escolhe se paga antes (só vai para a cozinha depois de pago) ou na retirada
  v_pago_agora := v_balcao and coalesce((p_pedido ->> 'pago_agora')::boolean, false);
  v_aguarda := not v_pago_agora and ((canal = 'delivery' and forma.tipo = 'pix' and l.delivery_pagamento = 'pix_antes')
               or v_tipo = 'mesa' or (v_tipo = 'viagem' and l.viagem_pagamento = 'antes'));
  end if;

  -- ===== cliente: cria ou atualiza pelo telefone, e guarda o endereço
  if v_tel is not null then
    v_promo := coalesce((p_pedido -> 'cliente' ->> 'aceita_promocoes')::boolean, false);
    insert into clientes (conta_id, telefone, nome, primeiro_pedido_em, ultimo_pedido_em, aceita_promocoes, promocoes_em)
    values (l.conta_id, v_tel, v_nome, now(), now(), v_promo, case when v_promo then now() end)
    on conflict (conta_id, telefone) do update set nome = excluded.nome, ultimo_pedido_em = now(),
      aceita_promocoes = clientes.aceita_promocoes or excluded.aceita_promocoes,
      promocoes_em = coalesce(clientes.promocoes_em, excluded.promocoes_em)
    returning id into v_cli;
    if canal = 'delivery' and not v_retira then
      update cliente_enderecos set usado_em = now(), cep = coalesce(nullif(end_ ->> 'cep', ''), cep),
             complemento = nullif(end_ ->> 'complemento', ''), referencia = nullif(end_ ->> 'referencia', ''),
             cidade_uf = coalesce(nullif(end_ ->> 'cidade_uf', ''), cidade_uf),
             latitude = coalesce((end_ ->> 'latitude')::numeric, latitude), longitude = coalesce((end_ ->> 'longitude')::numeric, longitude)
      where cliente_id = v_cli and lower(trim(rua)) = lower(trim(end_ ->> 'rua'))
        and lower(trim(coalesce(numero, ''))) = lower(trim(end_ ->> 'numero'))
        and lower(trim(coalesce(bairro, ''))) = lower(trim(end_ ->> 'bairro'));
      if not found then
        insert into cliente_enderecos (conta_id, cliente_id, cep, rua, numero, complemento, bairro, cidade_uf, referencia, latitude, longitude)
        values (l.conta_id, v_cli, nullif(end_ ->> 'cep', ''), trim(end_ ->> 'rua'), trim(end_ ->> 'numero'), nullif(end_ ->> 'complemento', ''),
                trim(end_ ->> 'bairro'), nullif(end_ ->> 'cidade_uf', ''), nullif(end_ ->> 'referencia', ''),
                (end_ ->> 'latitude')::numeric, (end_ ->> 'longitude')::numeric);
      end if;
    end if;
  end if;

  -- ===== grava
  -- todo pedido de mesa entra numa conta (mesa ou comanda); a conta só termina quando a loja fecha/libera
  -- todo pedido de mesa entra na conta da mesa; a conta só termina quando a loja fecha/libera (viagem não tem conta)
  if v_tipo = 'mesa' then
    insert into mesa_contas (conta_id, loja_id, mesa) values (l.conta_id, l.id, v_mesa)
    on conflict (loja_id, lower(mesa)) where fechada_em is null do nothing;
    select * into v_conta from mesa_contas where loja_id = l.id and lower(mesa) = lower(v_mesa) and fechada_em is null;
  end if;
  insert into pedido_sequencias (loja_id, ultimo) values (l.id, 1)
  on conflict (loja_id) do update set ultimo = pedido_sequencias.ultimo + 1
  returning ultimo into v_num;

  insert into pedidos (conta_id, loja_id, numero, canal, mesa, cliente_id, cliente_nome, cliente_telefone,
                       cep, rua, numero_endereco, complemento, bairro, cidade_uf, referencia, latitude, longitude,
                       distancia_km, entrega_bairro_id, subtotal, taxa_entrega, total,
                       forma_pagamento_id, forma_pagamento_nome, forma_pagamento_tipo, pago_com, troco,
                       observacoes, tabela_preco_id, aguarda_pagamento, mesa_conta_id, taxa_servico,
                       taxa_status, retirada, retirada_por, tipo_venda, aceita_promocoes, pago_em, acomps)
  values (l.conta_id, l.id, v_num, canal, case when canal = 'loja' then v_mesa end, v_cli, v_nome, v_tel,
          case when canal = 'delivery' then nullif(end_ ->> 'cep', '') end,
          case when canal = 'delivery' then trim(end_ ->> 'rua') end,
          case when canal = 'delivery' then trim(end_ ->> 'numero') end,
          case when canal = 'delivery' then nullif(end_ ->> 'complemento', '') end,
          case when canal = 'delivery' then trim(end_ ->> 'bairro') end,
          case when canal = 'delivery' then nullif(end_ ->> 'cidade_uf', '') end,
          case when canal = 'delivery' then nullif(end_ ->> 'referencia', '') end,
          case when canal = 'delivery' then (end_ ->> 'latitude')::numeric end,
          case when canal = 'delivery' then (end_ ->> 'longitude')::numeric end,
          v_dist, v_bairro.id, v_sub, v_taxa, v_total,
          forma.id, coalesce(forma.nome, 'Paga no final (conta da mesa)'), coalesce(forma.tipo, 'outro'), v_pago, v_troco,
          nullif(trim(p_pedido ->> 'observacoes'), ''), tab, v_aguarda, v_conta.id, v_serv,
          case when v_combinar then 'aguardando_loja' end, v_retira,
          case when v_retira then nullif(trim(p_pedido ->> 'retirada_por'), '') end, v_tipo, v_promo, case when v_pago_agora then now() end, nullif(v_acp, '[]'::jsonb))
  returning id, token into v_ped, v_tok;

  for it in select * from jsonb_array_elements(v_linhas) loop
    v_ordem := v_ordem + 1;
    insert into pedido_itens (conta_id, pedido_id, tipo, produto_id, codigo, nome, quantidade, preco_unitario, total,
                              sem, escolhas, observacao, ordem, acomps)
    values (l.conta_id, v_ped, it -> 'produto' ->> 'tipo', (it -> 'produto' ->> 'id')::uuid, it -> 'produto' ->> 'codigo',
            it -> 'produto' ->> 'nome', (it ->> 'quantidade')::int, (it ->> 'preco')::numeric,
            (it ->> 'preco')::numeric * (it ->> 'quantidade')::int,
            array(select jsonb_array_elements_text(it -> 'sem')), nullif(it -> 'escolhas', 'null'::jsonb), it ->> 'observacao', v_ordem,
            nullif(it -> 'acomps', 'null'::jsonb))
    returning id into v_item;
    for r in select * from jsonb_array_elements(it -> 'sugestoes') loop
      v_ordem := v_ordem + 1;
      insert into pedido_itens (conta_id, pedido_id, item_pai_id, tipo, sugestao_id, nome, quantidade, preco_unitario, total,
                                itens_sugestao, ordem)
      values (l.conta_id, v_ped, v_item, 'sugestao', (r ->> 'sugestao_id')::uuid, r ->> 'nome', (it ->> 'quantidade')::int,
              (r ->> 'preco')::numeric, (r ->> 'preco')::numeric * (it ->> 'quantidade')::int,
              array(select jsonb_array_elements_text(coalesce(r -> 'itens', '[]'))), v_ordem);
    end loop;
  end loop;

  v_txt := texto_pedido_whatsapp(v_ped);
  perform set_config('pf.sistema', '1', true);
  update pedidos set texto_whatsapp = v_txt where id = v_ped;
  perform set_config('pf.sistema', '', true);

  return jsonb_build_object(
    'pedido_id', v_ped, 'numero', v_num, 'canal', canal,
    'subtotal', v_sub, 'taxa_entrega', v_taxa, 'total', v_total, 'troco', v_troco,
    'whatsapp', case when length(l.whatsapp) <= 11 then '55' else '' end || l.whatsapp,   -- para https://wa.me/<numero>?text=
    'texto_whatsapp', v_txt,
    'aguarda_pagamento', v_aguarda, 'conta_aberta', v_final, 'conta_token', v_conta.token,
    'mesa', v_mesa, 'comanda', false, 'tipo', v_tipo, 'viagem', v_tipo = 'viagem', 'pago', v_pago_agora, 'taxa_servico', v_serv,
    'token', v_tok, 'taxa_a_combinar', v_combinar, 'retirada', v_retira);
end $$;
revoke all on function criar_pedido(jsonb) from public;
grant execute on function criar_pedido(jsonb) to anon, authenticated;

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
        'tipo_venda', p.tipo_venda, 'acomps', p.acomps,
        'criado_em', p.criado_em, 'atualizado_em', p.atualizado_em, 'cliente', p.cliente_nome, 'bairro', p.bairro,
        'observacoes', p.observacoes, 'pagamento', p.forma_pagamento_nome, 'total', p.total,
        'itens', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', i.id, 'pronto', i.pronto_em is not null, 'entregue', i.entregue_em is not null,
            'nome', i.nome, 'quantidade', i.quantidade, 'sem', to_jsonb(i.sem), 'escolhas', i.escolhas, 'acomps', i.acomps,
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
      'atende_na_loja', l.atende_na_loja, 'faz_delivery', l.faz_delivery, 'entrega_por', l.entrega_por,
      'atende_mesas', l.atende_mesas, 'atende_viagem', l.atende_viagem, 'viagem_pagamento', l.viagem_pagamento),
    'formas', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'nome', f.nome, 'tipo', f.tipo) order by f.ordem, f.nome)
                        from formas_pagamento f join loja_formas_pagamento lf on lf.forma_id = f.id
                        where lf.loja_id = l.id and f.ativo and lf.na_loja), '[]'::jsonb),
    'contas', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'mesa', c.mesa, 'tipo', c.tipo, 'aberta_em', c.aberta_em, 'conta_pedida_em', c.conta_pedida_em)
                                         order by c.aberta_em)
                        from mesa_contas c where c.loja_id = l.id and c.fechada_em is null), '[]'::jsonb),
    'pedidos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'numero', p.numero, 'canal', p.canal, 'tipo_venda', p.tipo_venda, 'acomps', p.acomps, 'mesa', p.mesa, 'mesa_conta_id', p.mesa_conta_id,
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
            'nome', i.nome, 'quantidade', i.quantidade, 'sem', to_jsonb(i.sem), 'escolhas', i.escolhas, 'acomps', i.acomps,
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
