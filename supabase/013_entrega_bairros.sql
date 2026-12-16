-- =====================================================================
-- Pedido Fácil · 013 · Entrega por bairro completa
-- Rode depois do 012.
--
-- Formas de cobrar a entrega: por bairro (padrão), por distância, grátis, ou o cliente manda buscar (retirada).
-- Bairro: tempo previsto, pedido mínimo e distância aproximada; nomes alternativos (o nome que vem do CEP).
-- Bairros procurados e não atendidos ficam registrados para a loja decidir.
-- Taxa a combinar: bairro fora da lista pode pedir; a loja informa a taxa no Painel de atendimento,
--   o cliente confirma o novo total e só então o pedido vai para a cozinha.
-- =====================================================================

alter type entrega_por add value if not exists 'gratis';
alter type entrega_por add value if not exists 'retirada';

alter table lojas
  add column aceita_bairro_combinar boolean not null default false;
alter table lojas alter column entrega_por set default 'bairro';

alter table entrega_bairros
  add column tempo_min      int check (tempo_min between 1 and 600),
  add column pedido_minimo  numeric(10, 2) check (pedido_minimo >= 0),
  add column distancia_km   numeric(6, 2) check (distancia_km >= 0);

-- nomes alternativos do bairro (ex.: o nome que vem do CEP é diferente do cadastrado)
create table entrega_bairro_nomes (
  id         uuid primary key default gen_random_uuid(),
  conta_id   uuid not null default minha_conta() references contas (id) on delete cascade,
  loja_id    uuid not null references lojas (id) on delete cascade,
  bairro_id  uuid not null references entrega_bairros (id) on delete cascade,
  nome       text not null check (length(trim(nome)) > 0)
);
create unique index entrega_bairro_nomes_un on entrega_bairro_nomes (loja_id, lower(trim(nome)));
alter table entrega_bairro_nomes enable row level security;
create policy entrega_bairro_nomes_membro on entrega_bairro_nomes for all to authenticated
  using (sou_membro(conta_id) or eh_admin()) with check (sou_membro(conta_id) or eh_admin());
create trigger entrega_bairro_nomes_conta before insert or update on entrega_bairro_nomes
  for each row execute function confere_conta('loja_id', 'lojas');

-- bairros que clientes procuraram e a loja não atende
create table bairros_procurados (
  id          uuid primary key default gen_random_uuid(),
  conta_id    uuid not null references contas (id) on delete cascade,
  loja_id     uuid not null references lojas (id) on delete cascade,
  bairro      text not null,
  cidade_uf   text,
  cep         text,
  vezes       int not null default 1,
  primeira_em timestamptz not null default now(),
  ultima_em   timestamptz not null default now(),
  resolvido   boolean not null default false
);
create unique index bairros_procurados_un on bairros_procurados (loja_id, lower(trim(bairro)), lower(coalesce(trim(cidade_uf), '')));
alter table bairros_procurados enable row level security;
create policy bairros_procurados_ver on bairros_procurados for select to authenticated using (sou_membro(conta_id) or eh_admin());
create policy bairros_procurados_mudar on bairros_procurados for update to authenticated
  using (sou_membro(conta_id) or eh_admin()) with check (sou_membro(conta_id) or eh_admin());
create policy bairros_procurados_apagar on bairros_procurados for delete to authenticated using (sou_membro(conta_id) or eh_admin());

alter table pedidos
  add column taxa_status   text check (taxa_status in ('aguardando_loja', 'aguardando_cliente', 'aceita', 'recusada')),
  add column retirada      boolean not null default false,
  add column retirada_por  text,
  add column token         text not null default replace(gen_random_uuid()::text, '-', '');   -- o cliente acompanha o pedido com ele
create index pedidos_token_idx on pedidos (token);

-- ---------- texto do pedido para o WhatsApp: retirada, taxa a combinar, comanda, taxa de serviço ----------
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
  t := t || case when pd.canal = 'loja' then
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

-- ---------- registrar bairro procurado (cardápio) ----------
create or replace function registrar_bairro_procurado(p_slug text, p_bairro text, p_cidade_uf text, p_cep text) returns void
language plpgsql security definer set search_path = public as $$
declare l lojas; v_b text := left(nullif(trim(p_bairro), ''), 80);
begin
  if v_b is null then return; end if;
  select * into l from lojas where slug = lower(trim(p_slug)) and loja_liberada(id);
  if not found then return; end if;
  insert into bairros_procurados (conta_id, loja_id, bairro, cidade_uf, cep)
  values (l.conta_id, l.id, v_b, left(nullif(trim(p_cidade_uf), ''), 60), left(regexp_replace(coalesce(p_cep, ''), '\D', '', 'g'), 8))
  on conflict (loja_id, lower(trim(bairro)), lower(coalesce(trim(cidade_uf), '')))
  do update set vezes = bairros_procurados.vezes + 1, ultima_em = now(), cep = coalesce(nullif(excluded.cep, ''), bairros_procurados.cep);
end $$;
revoke all on function registrar_bairro_procurado(text, text, text, text) from public;
grant execute on function registrar_bairro_procurado(text, text, text, text) to anon, authenticated;

-- ---------- o que o cardápio precisa saber da entrega ----------
create or replace function entrega_publica(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'por', l.entrega_por, 'aceita_combinar', l.aceita_bairro_combinar,
    'bairros', coalesce((select jsonb_agg(jsonb_build_object(
        'id', b.id, 'bairro', b.bairro, 'cidade_uf', b.cidade_uf, 'taxa', b.taxa, 'tempo_min', b.tempo_min, 'pedido_minimo', b.pedido_minimo,
        'nomes', coalesce((select jsonb_agg(n.nome) from entrega_bairro_nomes n where n.bairro_id = b.id), '[]'::jsonb))
        order by b.bairro)
      from entrega_bairros b where b.loja_id = l.id and b.ativo), '[]'::jsonb))
  from lojas l where l.slug = lower(trim(p_slug)) and loja_liberada(l.id);
$$;
revoke all on function entrega_publica(text) from public;
grant execute on function entrega_publica(text) to anon, authenticated;

-- ---------- criar pedido (regras do 012 + formas de entrega, taxa a combinar e retirada) ----------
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
  v_serv     numeric := 0;            -- taxa de serviço (mesa "só depois de pago": entra em cada pedido)
  v_i        int;
  v_combinar boolean := false;        -- bairro fora da lista: a loja informa a taxa depois
  v_retira   boolean := false;        -- o cliente manda buscar (sem endereço, sem taxa)
  v_tok      text;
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
    v_retira := l.entrega_por::text = 'retirada';
    if not v_retira and (nullif(trim(end_ ->> 'rua'), '') is null or nullif(trim(end_ ->> 'numero'), '') is null or nullif(trim(end_ ->> 'bairro'), '') is null) then
      raise exception 'Informe o endereço de entrega (rua, número e bairro).';
    end if;
  else
    if l.atendimento_modo = 'comanda' then
      v_mesa := null;                                   -- a comanda é numerada ao gravar
    elsif coalesce(l.qtd_mesas, 0) > 0 then
      -- mesa vem do QR Code da própria mesa, com a chave dela (o cliente não digita)
      if v_mesa is null or v_mesa !~ '^[0-9]{1,3}$' or v_mesa::int not between 1 and l.qtd_mesas
         or coalesce(p_pedido ->> 'mesa_chave', '') <> mesa_chave(l.id, v_mesa::int) then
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
    if l.entrega_por::text = 'bairro' then
      select * into v_bairro from entrega_bairros
      where id = nullif(p_pedido ->> 'entrega_bairro_id', '')::uuid and loja_id = l.id and ativo;
      if found then
        v_taxa := v_bairro.taxa;
        if v_bairro.pedido_minimo is not null and v_sub < v_bairro.pedido_minimo then
          raise exception 'Pedido mínimo para o bairro %: %.', v_bairro.bairro, fmt_brl(v_bairro.pedido_minimo);
        end if;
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
  if canal = 'loja' and l.taxa_servico_ativa and l.mesa_pagamento = 'antes' then
    v_serv := round(v_sub * l.taxa_servico_pct / 100, 2);
    v_total := v_total + v_serv;
  end if;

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
  v_aguarda := (canal = 'delivery' and forma.tipo = 'pix' and l.delivery_pagamento = 'pix_antes') or canal = 'loja';
  end if;

  -- ===== cliente: cria ou atualiza pelo telefone, e guarda o endereço
  if v_tel is not null then
    insert into clientes (conta_id, telefone, nome, primeiro_pedido_em, ultimo_pedido_em)
    values (l.conta_id, v_tel, v_nome, now(), now())
    on conflict (conta_id, telefone) do update set nome = excluded.nome, ultimo_pedido_em = now()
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
  if canal = 'loja' then
    if l.atendimento_modo = 'comanda' then
      -- o mesmo celular continua na mesma comanda enquanto ela estiver aberta
      select * into v_conta from mesa_contas
      where loja_id = l.id and tipo = 'comanda' and fechada_em is null and token = nullif(p_pedido ->> 'conta_token', '');
      if not found then
        for v_i in 1..20 loop
          insert into comanda_sequencias (loja_id, dia, ultimo) values (l.id, dia_operacional(l.id), 1)
          on conflict (loja_id) do update
            set ultimo = case when comanda_sequencias.dia = excluded.dia then comanda_sequencias.ultimo + 1 else 1 end,
                dia = excluded.dia
          returning ultimo::text into v_mesa;
          insert into mesa_contas (conta_id, loja_id, mesa, tipo) values (l.conta_id, l.id, v_mesa, 'comanda')
          on conflict (loja_id, lower(mesa)) where fechada_em is null do nothing
          returning * into v_conta;
          exit when v_conta.id is not null;
        end loop;
        if v_conta.id is null then raise exception 'Não foi possível abrir a comanda. Tente de novo.'; end if;
      end if;
      v_mesa := v_conta.mesa;
    else
      insert into mesa_contas (conta_id, loja_id, mesa) values (l.conta_id, l.id, v_mesa)
      on conflict (loja_id, lower(mesa)) where fechada_em is null do nothing;
      select * into v_conta from mesa_contas where loja_id = l.id and lower(mesa) = lower(v_mesa) and fechada_em is null;
    end if;
  end if;
  insert into pedido_sequencias (loja_id, ultimo) values (l.id, 1)
  on conflict (loja_id) do update set ultimo = pedido_sequencias.ultimo + 1
  returning ultimo into v_num;

  insert into pedidos (conta_id, loja_id, numero, canal, mesa, cliente_id, cliente_nome, cliente_telefone,
                       cep, rua, numero_endereco, complemento, bairro, cidade_uf, referencia, latitude, longitude,
                       distancia_km, entrega_bairro_id, subtotal, taxa_entrega, total,
                       forma_pagamento_id, forma_pagamento_nome, forma_pagamento_tipo, pago_com, troco,
                       observacoes, tabela_preco_id, aguarda_pagamento, mesa_conta_id, taxa_servico,
                       taxa_status, retirada, retirada_por)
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
          case when v_retira then nullif(trim(p_pedido ->> 'retirada_por'), '') end)
  returning id, token into v_ped, v_tok;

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
    'aguarda_pagamento', v_aguarda, 'conta_aberta', v_final, 'conta_token', v_conta.token,
    'mesa', v_mesa, 'comanda', canal = 'loja' and l.atendimento_modo = 'comanda', 'taxa_servico', v_serv,
    'token', v_tok, 'taxa_a_combinar', v_combinar, 'retirada', v_retira);
end $$;
revoke all on function criar_pedido(jsonb) from public;
grant execute on function criar_pedido(jsonb) to anon, authenticated;

-- ---------- painel da cozinha: pedido com taxa a combinar só entra depois de confirmado ----------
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

-- ---------- painel de atendimento: dados com bairro, taxa a combinar e retirada ----------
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
    'contas', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'mesa', c.mesa, 'tipo', c.tipo, 'aberta_em', c.aberta_em)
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
        'taxa_status', p.taxa_status, 'retirada', p.retirada, 'retirada_por', p.retirada_por,
        'subtotal', p.subtotal, 'taxa_entrega', p.taxa_entrega, 'taxa_servico', p.taxa_servico, 'total', p.total,
        'pagamento', p.forma_pagamento_nome, 'pagamento_tipo', p.forma_pagamento_tipo, 'troco', p.troco, 'pago_com', p.pago_com,
        'observacoes', p.observacoes,
        'itens', coalesce((
          select jsonb_agg(jsonb_build_object(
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

-- a loja informa a taxa de um pedido "a combinar" (e pode já cadastrar o bairro com essa taxa)
create or replace function atend_definir_taxa(p_slug text, p_chave text, p_pedido uuid, p_taxa numeric, p_salvar_bairro boolean) returns void
language plpgsql security definer set search_path = public as $$
declare l lojas; pd pedidos; v_tot numeric; v_b uuid;
begin
  l := atend_loja(p_slug, p_chave);
  if l.id is null then raise exception 'Link do painel de atendimento inválido.'; end if;
  select * into pd from pedidos where id = p_pedido and loja_id = l.id;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if pd.taxa_status is distinct from 'aguardando_loja' and pd.taxa_status is distinct from 'aguardando_cliente' then
    raise exception 'Este pedido não está esperando a taxa de entrega.';
  end if;
  if p_taxa is null or p_taxa < 0 or p_taxa > 999 then raise exception 'Informe uma taxa válida.'; end if;
  v_tot := pd.subtotal + round(p_taxa, 2) + pd.taxa_servico;
  perform set_config('pf.sistema', '1', true);
  update pedidos set taxa_entrega = round(p_taxa, 2), total = v_tot, taxa_status = 'aguardando_cliente',
    troco = case when pago_com is not null and pago_com >= v_tot then pago_com - v_tot end
  where id = p_pedido;
  update pedidos set texto_whatsapp = texto_pedido_whatsapp(p_pedido) where id = p_pedido;
  perform set_config('pf.sistema', '', true);
  if coalesce(p_salvar_bairro, false) and nullif(trim(pd.bairro), '') is not null then
    insert into entrega_bairros (conta_id, loja_id, bairro, cidade_uf, taxa)
    values (l.conta_id, l.id, trim(pd.bairro), nullif(trim(pd.cidade_uf), ''), round(p_taxa, 2))
    on conflict (loja_id, lower(trim(bairro)), lower(coalesce(trim(cidade_uf), ''))) do update set taxa = excluded.taxa, ativo = true
    returning id into v_b;
    update bairros_procurados set resolvido = true
    where loja_id = l.id and lower(trim(bairro)) = lower(trim(pd.bairro));
  end if;
end $$;
revoke all on function atend_definir_taxa(text, text, uuid, numeric, boolean) from public;
grant execute on function atend_definir_taxa(text, text, uuid, numeric, boolean) to anon, authenticated;

-- a loja recusa (não entrega nesse endereço): o pedido é cancelado
create or replace function atend_recusar_taxa(p_slug text, p_chave text, p_pedido uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l lojas;
begin
  l := atend_loja(p_slug, p_chave);
  if l.id is null then raise exception 'Link do painel de atendimento inválido.'; end if;
  perform set_config('pf.sistema', '1', true);
  update pedidos set taxa_status = 'recusada', situacao = 'cancelado'
  where id = p_pedido and loja_id = l.id and taxa_status in ('aguardando_loja', 'aguardando_cliente');
  if not found then raise exception 'Pedido não encontrado.'; end if;
  perform set_config('pf.sistema', '', true);
end $$;
revoke all on function atend_recusar_taxa(text, text, uuid) from public;
grant execute on function atend_recusar_taxa(text, text, uuid) to anon, authenticated;

-- ---------- cliente acompanha o pedido (taxa a combinar) ----------
create or replace function pedido_acompanhar(p_slug text, p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('numero', p.numero, 'situacao', p.situacao, 'taxa_status', p.taxa_status,
    'subtotal', p.subtotal, 'taxa_entrega', p.taxa_entrega, 'total', p.total, 'troco', p.troco,
    'pagamento_tipo', p.forma_pagamento_tipo, 'bairro', p.bairro, 'texto_whatsapp', p.texto_whatsapp)
  from pedidos p join lojas l on l.id = p.loja_id
  where l.slug = lower(trim(p_slug)) and p.token = coalesce(p_token, '') and length(coalesce(p_token, '')) >= 24;
$$;
revoke all on function pedido_acompanhar(text, text) from public;
grant execute on function pedido_acompanhar(text, text) to anon, authenticated;

-- cliente confirma (o pedido segue para a cozinha) ou cancela
create or replace function pedido_responder_taxa(p_slug text, p_token text, p_aceita boolean) returns void
language plpgsql security definer set search_path = public as $$
declare pd pedidos;
begin
  select p.* into pd from pedidos p join lojas l on l.id = p.loja_id
  where l.slug = lower(trim(p_slug)) and p.token = coalesce(p_token, '') and length(coalesce(p_token, '')) >= 24;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if pd.taxa_status is distinct from 'aguardando_cliente' then raise exception 'Este pedido não está esperando a sua confirmação.'; end if;
  perform set_config('pf.sistema', '1', true);
  if p_aceita then
    update pedidos set taxa_status = 'aceita' where id = pd.id;
  else
    update pedidos set taxa_status = 'recusada', situacao = 'cancelado' where id = pd.id;
  end if;
  perform set_config('pf.sistema', '', true);
end $$;
revoke all on function pedido_responder_taxa(text, text, boolean) from public;
grant execute on function pedido_responder_taxa(text, text, boolean) to anon, authenticated;
