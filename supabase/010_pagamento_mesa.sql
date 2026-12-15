-- =====================================================================
-- Pedido Fácil · 010 · Pagamento antes da cozinha e conta aberta da mesa
-- Rode depois do 009.
--
-- Delivery: pedido em Pix só vai para a cozinha depois que a loja confirma o pagamento no portal.
--           Dinheiro e cartão são pagos na entrega e vão direto para a cozinha.
-- Mesa: cada loja escolhe
--   'final' (conta aberta): o pedido vai direto para a cozinha e soma na conta da mesa;
--                           a loja fecha a conta no portal e registra como foi pago.
--   'antes' (só depois de pago): todo pedido da mesa espera a loja confirmar o pagamento.
-- =====================================================================

alter table lojas add column mesa_pagamento text not null default 'final'
  check (mesa_pagamento in ('final', 'antes'));

create table mesa_contas (
  id                    uuid primary key default gen_random_uuid(),
  conta_id              uuid not null references contas (id) on delete cascade,
  loja_id               uuid not null references lojas (id) on delete cascade,
  mesa                  text not null,
  token                 text not null unique default replace(gen_random_uuid()::text, '-', ''),   -- o celular do cliente vê a conta com ele
  aberta_em             timestamptz not null default now(),
  fechada_em            timestamptz,
  forma_pagamento_id    uuid references formas_pagamento (id) on delete set null,
  forma_pagamento_nome  text,
  total                 numeric(10, 2)
);
-- uma conta aberta por mesa em cada loja
create unique index mesa_contas_aberta on mesa_contas (loja_id, lower(mesa)) where fechada_em is null;
create index mesa_contas_loja_idx on mesa_contas (loja_id, aberta_em desc);
alter table mesa_contas enable row level security;
create policy mesa_contas_ver on mesa_contas for select to authenticated using (sou_membro(conta_id));
create policy mesa_contas_admin on mesa_contas for all to authenticated using (eh_admin()) with check (eh_admin());
-- abrir e fechar conta: só pelas funções abaixo

alter table pedidos
  add column aguarda_pagamento  boolean not null default false,   -- não aparece no painel até a loja confirmar
  add column pago_em            timestamptz,
  add column mesa_conta_id      uuid references mesa_contas (id) on delete set null;
create index pedidos_mesa_conta_idx on pedidos (mesa_conta_id);


-- ---------- criar pedido (mesma regra do 007, com pagamento e conta da mesa) ----------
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
  v_final    boolean;                -- mesa com conta aberta: paga no final
  v_aguarda  boolean := false;       -- só vai para a cozinha depois de pago
  v_conta    mesa_contas;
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
  if (canal = 'loja' and not l.atende_na_loja) or (canal = 'delivery' and not l.faz_delivery) then
    raise exception '%', case when canal = 'loja' then 'Esta loja não recebe pedidos pela mesa.' else 'Esta loja não faz delivery.' end;
  end if;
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
    if v_tel is null then raise exception 'Informe seu telefone com DDD.'; end if;
    if nullif(trim(end_ ->> 'rua'), '') is null or nullif(trim(end_ ->> 'numero'), '') is null or nullif(trim(end_ ->> 'bairro'), '') is null then
      raise exception 'Informe o endereço de entrega (rua, número e bairro).';
    end if;
  else
    if v_mesa is null then raise exception 'Informe o número da mesa.'; end if;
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

    v_sub := v_sub + (v_base + v_sugs) * v_qtd;
    v_linhas := v_linhas || jsonb_build_object(
      'produto', to_jsonb(p), 'quantidade', v_qtd, 'preco', v_base, 'sem', to_jsonb(v_sem),
      'escolhas', v_escolhas, 'sugestoes', r, 'observacao', nullif(trim(it ->> 'observacao'), ''));
  end loop;

  -- ===== entrega
  if canal = 'delivery' then
    if l.pedido_minimo is not null and v_sub < l.pedido_minimo then
      raise exception 'Pedido mínimo para delivery: %.', fmt_brl(l.pedido_minimo);
    end if;
    if l.entrega_por = 'bairro' then
      select * into v_bairro from entrega_bairros
      where id = (p_pedido ->> 'entrega_bairro_id')::uuid and loja_id = l.id and ativo;
      if not found then raise exception 'Escolha um bairro atendido pela loja.'; end if;
      v_taxa := v_bairro.taxa;
    else
      if l.latitude is null or l.longitude is null then raise exception 'A loja ainda não configurou a localização para calcular a entrega.'; end if;
      if (end_ ->> 'latitude') is null or (end_ ->> 'longitude') is null then raise exception 'Não foi possível localizar o endereço de entrega.'; end if;
      v_dist := distancia_km(l.latitude, l.longitude, (end_ ->> 'latitude')::numeric, (end_ ->> 'longitude')::numeric);
      select taxa into v_taxa from entrega_faixas where loja_id = l.id and ate_km >= v_dist order by ate_km limit 1;
      if not found then raise exception 'Endereço fora da área de entrega (% km).', replace(v_dist::text, '.', ','); end if;
    end if;
  end if;
  v_total := v_sub + v_taxa;

  -- ===== pagamento
  -- mesa com conta aberta: o cliente não escolhe a forma agora; paga tudo no final
  -- delivery: Pix espera a loja confirmar; dinheiro e cartão (pagos na entrega) vão direto para a cozinha
  -- mesa "só depois de pago": todo pedido espera a loja confirmar
  v_final := canal = 'loja' and l.mesa_pagamento = 'final';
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
  v_aguarda := (canal = 'delivery' and forma.tipo = 'pix') or canal = 'loja';
  end if;

  -- ===== cliente: cria ou atualiza pelo telefone, e guarda o endereço
  if v_tel is not null then
    insert into clientes (conta_id, telefone, nome, primeiro_pedido_em, ultimo_pedido_em)
    values (l.conta_id, v_tel, v_nome, now(), now())
    on conflict (conta_id, telefone) do update set nome = excluded.nome, ultimo_pedido_em = now()
    returning id into v_cli;
    if canal = 'delivery' then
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
  if v_final then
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
                       observacoes, tabela_preco_id, aguarda_pagamento, mesa_conta_id)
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
          nullif(trim(p_pedido ->> 'observacoes'), ''), tab, v_aguarda, v_conta.id)
  returning id into v_ped;

  for it in select * from jsonb_array_elements(v_linhas) loop
    v_ordem := v_ordem + 1;
    insert into pedido_itens (conta_id, pedido_id, tipo, produto_id, codigo, nome, quantidade, preco_unitario, total,
                              sem, escolhas, observacao, ordem)
    values (l.conta_id, v_ped, it -> 'produto' ->> 'tipo', (it -> 'produto' ->> 'id')::uuid, it -> 'produto' ->> 'codigo',
            it -> 'produto' ->> 'nome', (it ->> 'quantidade')::int, (it ->> 'preco')::numeric,
            (it ->> 'preco')::numeric * (it ->> 'quantidade')::int,
            array(select jsonb_array_elements_text(it -> 'sem')), nullif(it -> 'escolhas', 'null'::jsonb), it ->> 'observacao', v_ordem)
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
    'aguarda_pagamento', v_aguarda, 'conta_aberta', v_final, 'conta_token', v_conta.token);
end $$;
revoke all on function criar_pedido(jsonb) from public;
grant execute on function criar_pedido(jsonb) to anon, authenticated;

-- ---------- como a loja recebe os pedidos e como a mesa paga (o cardápio usa) ----------
create or replace function loja_recebe(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('whatsapp', l.receber_whatsapp, 'kds', l.receber_kds, 'mesa_pagamento', l.mesa_pagamento)
  from lojas l where l.slug = lower(trim(p_slug)) and loja_liberada(l.id);
$$;
revoke all on function loja_recebe(text) from public;
grant execute on function loja_recebe(text) to anon, authenticated;

-- ---------- painel da cozinha: pedido esperando pagamento não aparece ----------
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
        'criado_em', p.criado_em, 'atualizado_em', p.atualizado_em, 'cliente', p.cliente_nome, 'bairro', p.bairro,
        'observacoes', p.observacoes, 'pagamento', p.forma_pagamento_nome, 'total', p.total,
        'itens', coalesce((
          select jsonb_agg(jsonb_build_object(
            'nome', i.nome, 'quantidade', i.quantidade, 'sem', to_jsonb(i.sem), 'escolhas', i.escolhas,
            'observacao', i.observacao,
            'sugestoes', coalesce((select jsonb_agg(jsonb_build_object('nome', s.nome, 'itens', to_jsonb(s.itens_sugestao)) order by s.ordem)
                                   from pedido_itens s where s.item_pai_id = i.id), '[]'::jsonb))
            order by i.ordem)
          from pedido_itens i where i.pedido_id = p.id and i.item_pai_id is null), '[]'::jsonb))
        order by p.criado_em)
      from pedidos p
      -- em andamento: últimas 24 horas; entregues e cancelados: os de hoje (abas do painel)
      where p.loja_id = l.id and not p.aguarda_pagamento
        and ((p.situacao in ('novo', 'confirmado', 'em_preparo', 'pronto') and p.criado_em > now() - interval '24 hours')
          or (p.situacao in ('saiu_entrega', 'concluido', 'cancelado')
              and p.criado_em >= (date_trunc('day', now() at time zone l.fuso) at time zone l.fuso)))), '[]'::jsonb));
end $$;
revoke all on function kds_pedidos(text, text) from public;
grant execute on function kds_pedidos(text, text) to anon, authenticated;

-- ---------- portal: confirmar o pagamento (o pedido vai para a cozinha) ----------
create or replace function confirmar_pagamento(p_pedido uuid) returns void
language plpgsql security definer set search_path = public as $$
declare pd pedidos;
begin
  select * into pd from pedidos where id = p_pedido;
  if not found or not (sou_membro(pd.conta_id) or eh_admin()) then raise exception 'Pedido não encontrado.'; end if;
  if pd.situacao = 'cancelado' then raise exception 'Este pedido foi cancelado.'; end if;
  perform set_config('pf.sistema', '1', true);
  update pedidos set aguarda_pagamento = false, pago_em = coalesce(pago_em, now()) where id = p_pedido;
  perform set_config('pf.sistema', '', true);
end $$;
revoke all on function confirmar_pagamento(uuid) from public, anon;
grant execute on function confirmar_pagamento(uuid) to authenticated;

-- ---------- portal: fechar a conta da mesa ----------
create or replace function fechar_conta_mesa(p_conta uuid, p_forma uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c     mesa_contas;
  forma formas_pagamento;
  v_tot numeric;
begin
  select * into c from mesa_contas where id = p_conta for update;
  if not found or not (sou_membro(c.conta_id) or eh_admin()) then raise exception 'Conta não encontrada.'; end if;
  if c.fechada_em is not null then raise exception 'Esta conta já foi fechada.'; end if;
  select f.* into forma from formas_pagamento f join loja_formas_pagamento lf on lf.forma_id = f.id
  where f.id = p_forma and lf.loja_id = c.loja_id and f.ativo and lf.na_loja;
  if not found then raise exception 'Escolha uma forma de pagamento aceita na loja.'; end if;
  select coalesce(sum(total), 0) into v_tot from pedidos where mesa_conta_id = c.id and situacao <> 'cancelado';
  update mesa_contas set fechada_em = now(), forma_pagamento_id = forma.id, forma_pagamento_nome = forma.nome, total = v_tot
  where id = c.id;
  perform set_config('pf.sistema', '1', true);
  update pedidos set forma_pagamento_id = forma.id, forma_pagamento_nome = forma.nome, forma_pagamento_tipo = forma.tipo,
                     pago_em = now(), aguarda_pagamento = false
  where mesa_conta_id = c.id and situacao <> 'cancelado';
  perform set_config('pf.sistema', '', true);
  return jsonb_build_object('total', v_tot, 'forma', forma.nome);
end $$;
revoke all on function fechar_conta_mesa(uuid, uuid) from public, anon;
grant execute on function fechar_conta_mesa(uuid, uuid) to authenticated;

-- ---------- cardápio: o cliente vê a conta da mesa pelo celular (com o token que recebeu ao pedir) ----------
create or replace function conta_mesa(p_slug text, p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'mesa', c.mesa, 'aberta', c.fechada_em is null, 'aberta_em', c.aberta_em, 'fechada_em', c.fechada_em,
    'forma', c.forma_pagamento_nome,
    'total', coalesce((select sum(p.total) from pedidos p where p.mesa_conta_id = c.id and p.situacao <> 'cancelado'), 0),
    'pedidos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'numero', p.numero, 'criado_em', p.criado_em, 'situacao', p.situacao, 'total', p.total, 'cliente', p.cliente_nome,
        'itens', (select coalesce(jsonb_agg(jsonb_build_object('nome', i.nome, 'quantidade', i.quantidade, 'total', i.total,
                                                                'sugestao', i.item_pai_id is not null) order by i.ordem), '[]'::jsonb)
                  from pedido_itens i where i.pedido_id = p.id)) order by p.criado_em)
      from pedidos p where p.mesa_conta_id = c.id), '[]'::jsonb))
  from mesa_contas c join lojas l on l.id = c.loja_id
  where l.slug = lower(trim(p_slug)) and c.token = p_token;
$$;
revoke all on function conta_mesa(text, text) from public;
grant execute on function conta_mesa(text, text) to anon, authenticated;
