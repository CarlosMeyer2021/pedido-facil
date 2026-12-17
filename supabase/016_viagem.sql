-- =====================================================================
-- Pedido Fácil · 016 · Venda para viagem (no lugar da comanda) e pedido lançado pelo atendimento
-- Rode depois do 015.
--
-- - Mesas e Viagem passam a ser opções independentes da loja (pode ter as duas).
--   Viagem: um único QR Code no balcão; o cliente recebe só o número do pedido; sem conta para fechar.
--   A loja escolhe se a viagem paga antes (só vai para a cozinha depois de pago) ou na retirada.
-- - Cada pedido guarda o tipo de venda (mesa, viagem ou delivery) para os relatórios.
-- - Telefone opcional na loja, com a autorização do cliente para receber promoções (guardada no cliente).
-- - O Painel de atendimento pode lançar pedido (caixa para viagem e garçom na mesa).
-- - Lojas que usavam Comanda passam a usar Viagem. Comandas que estiverem abertas continuam no painel até serem fechadas.
-- Não apaga nenhum dado.
-- =====================================================================


alter table pedidos
  add column if not exists tipo_venda       text check (tipo_venda in ('mesa', 'viagem', 'delivery')),
  add column if not exists aceita_promocoes boolean not null default false;

-- pedido da loja precisava de mesa; para viagem não tem mesa
alter table pedidos drop constraint if exists pedidos_check;
alter table pedidos add constraint pedidos_check check (canal = 'delivery' or mesa is not null or tipo_venda = 'viagem');

alter table clientes
  add column if not exists aceita_promocoes boolean not null default false,
  add column if not exists promocoes_em     timestamptz;

-- lojas: quem estava em Mesa continua com mesas; quem estava em Comanda passa para Viagem (mesmo jeito de pagar).
-- Só na primeira vez (quando as colunas ainda não existem); loja nova já nasce atendendo nas mesas, como antes.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'lojas' and column_name = 'atende_viagem') then
    alter table lojas
      add column atende_mesas     boolean not null default true,
      add column atende_viagem    boolean not null default false,
      add column viagem_pagamento text not null default 'antes' check (viagem_pagamento in ('antes', 'retirada'));
    update lojas set
      atende_mesas  = atende_na_loja and atendimento_modo <> 'comanda',
      atende_viagem = atende_na_loja and atendimento_modo = 'comanda',
      viagem_pagamento = case when atendimento_modo = 'comanda' and mesa_pagamento = 'final' then 'retirada' else 'antes' end,
      atendimento_modo = 'mesa';   -- a comanda deixa de existir (as abertas continuam no painel até fechar)
  end if;
end $$;

-- pedidos antigos: tipo de venda pelo canal e pela conta (comanda antiga conta como viagem)
do $$
begin
  perform set_config('pf.sistema', '1', true);
  update pedidos p set tipo_venda = case
      when p.canal = 'delivery' then 'delivery'
      when exists (select 1 from mesa_contas c where c.id = p.mesa_conta_id and c.tipo = 'comanda') then 'viagem'
      else 'mesa' end
  where p.tipo_venda is null;
  perform set_config('pf.sistema', '', true);
end $$;

-- pedido novo sem tipo (por segurança): pelo canal
create or replace function pedido_tipo_padrao() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.tipo_venda is null then new.tipo_venda := case when new.canal = 'delivery' then 'delivery' else 'mesa' end; end if;
  return new;
end $$;
drop trigger if exists pedido_tipo_padrao on pedidos;
create trigger pedido_tipo_padrao before insert on pedidos for each row execute function pedido_tipo_padrao();

-- viagem paga na retirada: ao entregar, fica como pago (roda depois do protege_pedido, pela ordem do nome)
create or replace function zz_viagem_pago() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.tipo_venda = 'viagem' and new.situacao = 'concluido' and new.pago_em is null then new.pago_em := now(); end if;
  return new;
end $$;
drop trigger if exists zz_viagem_pago on pedidos;
create trigger zz_viagem_pago before update of situacao on pedidos for each row execute function zz_viagem_pago();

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
                       taxa_status, retirada, retirada_por, tipo_venda, aceita_promocoes, pago_em)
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
          case when v_retira then nullif(trim(p_pedido ->> 'retirada_por'), '') end, v_tipo, v_promo, case when v_pago_agora then now() end)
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
    'mesa', v_mesa, 'comanda', false, 'tipo', v_tipo, 'viagem', v_tipo = 'viagem', 'pago', v_pago_agora, 'taxa_servico', v_serv,
    'token', v_tok, 'taxa_a_combinar', v_combinar, 'retirada', v_retira);
end $$;
revoke all on function criar_pedido(jsonb) from public;
grant execute on function criar_pedido(jsonb) to anon, authenticated;

create or replace function loja_recebe(p_slug text, p_mesa text default null, p_chave text default null) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('whatsapp', l.receber_whatsapp, 'kds', l.receber_kds, 'mesa_pagamento', l.mesa_pagamento,
    'atendimento_modo', l.atendimento_modo, 'qtd_mesas', l.qtd_mesas,
    'atende_mesas', l.atende_mesas, 'atende_viagem', l.atende_viagem, 'viagem_pagamento', l.viagem_pagamento,
    'taxa_servico', case when l.taxa_servico_ativa then l.taxa_servico_pct end,
    'mesa_ok', case when p_mesa ~ '^[0-9]{1,3}$' and p_mesa::int between 1 and l.qtd_mesas
                    then coalesce(p_chave, '') = mesa_chave(l.id, p_mesa::int) else false end)
  from lojas l where l.slug = lower(trim(p_slug)) and loja_liberada(l.id);
$$;
revoke all on function loja_recebe(text, text, text) from public;
grant execute on function loja_recebe(text, text, text) to anon, authenticated;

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
        'tipo_venda', p.tipo_venda,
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
        'id', p.id, 'numero', p.numero, 'canal', p.canal, 'tipo_venda', p.tipo_venda, 'mesa', p.mesa, 'mesa_conta_id', p.mesa_conta_id,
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

create or replace function atend_lista(p_slug text, p_chave text, p_historico boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb; v bigint; abertas text[]; fim jsonb;
begin
  v := painel_versao(p_slug, p_chave);
  r := atend_dados(p_slug, p_chave);
  if not coalesce((r->>'ok')::boolean, false) then return r; end if;
  select coalesce(array_agg(c->>'id'), '{}') into abertas from jsonb_array_elements(r->'contas') c;
  select jsonb_build_object(
           'concluido', count(*) filter (where e->>'situacao' = 'concluido' and e->>'canal' = 'delivery'),
           'cancelado', count(*) filter (where e->>'situacao' = 'cancelado' and e->>'canal' = 'delivery'),
           'viagem_concluido', count(*) filter (where e->>'situacao' = 'concluido' and e->>'tipo_venda' = 'viagem'),
           'viagem_cancelado', count(*) filter (where e->>'situacao' = 'cancelado' and e->>'tipo_venda' = 'viagem'))
    into fim
    from jsonb_array_elements(r->'pedidos') e
    where (e->>'canal' = 'delivery' or e->>'tipo_venda' = 'viagem') and e->>'situacao' in ('concluido', 'cancelado');
  return jsonb_set(r, '{pedidos}', coalesce((
      select jsonb_agg(e order by n) from jsonb_array_elements(r->'pedidos') with ordinality t(e, n)
      where case when coalesce(p_historico, false)
                 then (e->>'canal' = 'delivery' or e->>'tipo_venda' = 'viagem') and e->>'situacao' in ('concluido', 'cancelado')
                 else e->>'situacao' not in ('concluido', 'cancelado') or coalesce(e->>'mesa_conta_id', '') = any(abertas) end), '[]'::jsonb))
    || jsonb_build_object('versao', v, 'historico', coalesce(p_historico, false), 'fim', fim);
end $$;
revoke all on function atend_lista(text, text, boolean) from public;
grant execute on function atend_lista(text, text, boolean) to anon, authenticated;

create or replace function pedido_acompanhar(p_slug text, p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('numero', p.numero, 'situacao', p.situacao, 'taxa_status', p.taxa_status,
    'subtotal', p.subtotal, 'taxa_entrega', p.taxa_entrega, 'total', p.total, 'troco', p.troco,
    'pagamento_tipo', p.forma_pagamento_tipo, 'chamado', p.chamado_em is not null, 'mesa', p.mesa, 'tipo_venda', p.tipo_venda, 'aguarda_pagamento', p.aguarda_pagamento, 'pago', p.pago_em is not null, 'bairro', p.bairro, 'texto_whatsapp', p.texto_whatsapp)
  from pedidos p join lojas l on l.id = p.loja_id
  where l.slug = lower(trim(p_slug)) and p.token = coalesce(p_token, '') and length(coalesce(p_token, '')) >= 24;
$$;
revoke all on function pedido_acompanhar(text, text) from public;
grant execute on function pedido_acompanhar(text, text) to anon, authenticated;
