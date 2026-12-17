-- =====================================================================
-- Pedido Fácil · 018 · Entrega por bairro com reserva por distância
-- Rode depois do 017.
--
-- Na entrega por bairro, quando o bairro do CEP do cliente não está na lista (muitas vezes o mesmo lugar com outro nome),
-- o pedido usa o preço por distância da loja (as faixas "até X km"). O bairro continua aparecendo em
-- "Bairros procurados e não atendidos" para a loja confirmar. Só fica "a combinar" ou "não entregamos" quem está
-- fora de todas as faixas. Não apaga nem altera dados.
-- =====================================================================

create or replace function taxa_entrega(p_slug text, p_lat numeric, p_lng numeric) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  l      lojas;
  v_dist numeric;
  v_taxa numeric;
  v_max  numeric;
begin
  select * into l from lojas where slug = lower(trim(p_slug)) and loja_liberada(id);
  -- por distância, ou por bairro quando o bairro do CEP não está na lista (usa as mesmas faixas)
  if not found or l.entrega_por::text not in ('distancia', 'bairro') then return jsonb_build_object('ok', false, 'motivo', 'indisponivel'); end if;
  if l.latitude is null or l.longitude is null then return jsonb_build_object('ok', false, 'motivo', 'loja_sem_local'); end if;
  if p_lat is null or p_lng is null then return jsonb_build_object('ok', false, 'motivo', 'sem_local'); end if;
  v_dist := distancia_km(l.latitude, l.longitude, p_lat, p_lng);
  select taxa into v_taxa from entrega_faixas where loja_id = l.id and ate_km >= v_dist order by ate_km limit 1;
  if not found then
    select max(ate_km) into v_max from entrega_faixas where loja_id = l.id;
    return jsonb_build_object('ok', false, 'motivo', 'fora', 'km', v_dist, 'max_km', v_max);
  end if;
  return jsonb_build_object('ok', true, 'km', v_dist, 'taxa', v_taxa);
end $$;
revoke all on function taxa_entrega(text, numeric, numeric) from public;
grant execute on function taxa_entrega(text, numeric, numeric) to anon, authenticated;

create or replace function entrega_publica(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'por', l.entrega_por, 'aceita_combinar', l.aceita_bairro_combinar,
    'por_distancia', l.latitude is not null and l.longitude is not null and exists (select 1 from entrega_faixas f where f.loja_id = l.id),
    'bairros', coalesce((select jsonb_agg(jsonb_build_object(
        'id', b.id, 'bairro', b.bairro, 'cidade_uf', b.cidade_uf, 'taxa', b.taxa, 'tempo_min', b.tempo_min, 'pedido_minimo', b.pedido_minimo,
        'nomes', coalesce((select jsonb_agg(n.nome) from entrega_bairro_nomes n where n.bairro_id = b.id), '[]'::jsonb))
        order by b.bairro)
      from entrega_bairros b where b.loja_id = l.id and b.ativo), '[]'::jsonb))
  from lojas l where l.slug = lower(trim(p_slug)) and loja_liberada(l.id);
$$;
revoke all on function entrega_publica(text) from public;
grant execute on function entrega_publica(text) to anon, authenticated;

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
