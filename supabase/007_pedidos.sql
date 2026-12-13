-- =====================================================================
-- Pedido Fácil · 007 · Cardápio público (PWA) e pedidos
-- Rode depois do 006.
--
-- O cliente final não faz login. O PWA usa só duas funções:
--   cardapio_publico('<link-da-loja>', 'delivery' | 'loja')  -> cardápio da loja, já filtrado
--   criar_pedido('{...}')                                     -> grava o pedido e devolve o texto do WhatsApp
-- Os QR Codes apontam para o mesmo link, mudando o canal:
--   Delivery: https://<app>.vercel.app/<link>?canal=delivery
--   Loja (mesa, QR único): https://<app>.vercel.app/<link>?canal=loja  (o cliente digita o número da mesa)
-- Os preços são sempre calculados aqui no banco: o que o PWA mandar de preço é ignorado.
-- =====================================================================

create type situacao_pedido as enum ('novo', 'confirmado', 'em_preparo', 'pronto', 'saiu_entrega', 'concluido', 'cancelado');

-- ---------- regras do cardápio (as mesmas do portal) ----------
-- preço do produto na tabela; delivery vazio usa o preço da loja; sem preço = 0
create or replace function preco_produto(p_tabela uuid, p_produto uuid, p_canal canal_venda) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case when p_canal = 'delivery' then coalesce(nullif(preco_delivery, 0), preco_loja) else preco_loja end
    from precos where tabela_id = p_tabela and produto_id = p_produto), 0);
$$;

-- produto ativo e vendido no canal; produto comum também precisa de categoria e grupo ativos
create or replace function produto_ativo_no_canal(p_produto uuid, p_canal canal_venda) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select p.ativo
       and (case when p_canal = 'loja' then p.vende_loja else p.vende_delivery end)
       and (p.tipo = 'combo' or coalesce((select c.ativo and g.ativo from categorias c join grupos g on g.id = c.grupo_id where c.id = p.categoria_id), true))
    from produtos p where p.id = p_produto), false);
$$;

create or replace function opcao_preco(p_opcao uuid, p_tabela uuid, p_canal canal_venda) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(o.preco_promocional, preco_produto(p_tabela, o.produto_id, p_canal)) from combo_opcoes o where o.id = p_opcao;
$$;

create or replace function opcao_disponivel(p_opcao uuid, p_tabela uuid, p_canal canal_venda) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select produto_ativo_no_canal(o.produto_id, p_canal) and opcao_preco(o.id, p_tabela, p_canal) > 0
                   from combo_opcoes o where o.id = p_opcao), false);
$$;

-- aparece para o cliente? comum: ativo no canal e com preço. combo: ativo no canal e toda etapa
-- obrigatória com opções disponíveis suficientes (sem preço próprio: o combo soma as opções)
create or replace function produto_visivel(p_produto uuid, p_tabela uuid, p_canal canal_venda) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select produto_ativo_no_canal(p.id, p_canal) and case
      when p.tipo = 'comum' then preco_produto(p_tabela, p.id, p_canal) > 0
      else exists (select 1 from combo_etapas e where e.produto_id = p.id)
       and not exists (
         select 1 from combo_etapas e
         where e.produto_id = p.id and e.minimo > 0
           and (select count(*) from combo_opcoes o where o.etapa_id = e.id and opcao_disponivel(o.id, p_tabela, p_canal)) < e.minimo)
    end
    from produtos p where p.id = p_produto), false);
$$;

-- sugestão aparece se estiver ativa e todos os itens disponíveis (o preço dos itens não importa: vale o da sugestão)
create or replace function sugestao_disponivel(p_sugestao uuid, p_tabela uuid, p_canal canal_venda) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select s.ativo and not exists (
      select 1 from sugestao_itens i join produtos p on p.id = i.produto_id
      where i.sugestao_id = s.id
        and not (case when p.tipo = 'combo' then produto_visivel(p.id, p_tabela, p_canal) else produto_ativo_no_canal(p.id, p_canal) end))
    from sugestoes s where s.id = p_sugestao), false);
$$;

-- valor em reais no padrão brasileiro: 1234.5 -> R$ 1.234,50 (não depende da configuração do servidor)
create or replace function fmt_brl(v numeric) returns text
language sql immutable as $$
  select 'R$ ' || translate(to_char(coalesce(v, 0), 'FM999,999,990.00'), ',.', '.,');
$$;

-- distância em linha reta (km) entre dois pontos
create or replace function distancia_km(lat1 numeric, lon1 numeric, lat2 numeric, lon2 numeric) returns numeric
language sql immutable as $$
  select round((6371 * 2 * asin(sqrt(
    power(sin(radians((lat2 - lat1)::float8) / 2), 2) +
    cos(radians(lat1::float8)) * cos(radians(lat2::float8)) * power(sin(radians((lon2 - lon1)::float8) / 2), 2))))::numeric, 2);
$$;

-- horários da semana em texto, para a tela de "loja fechada"
create or replace function horarios_da_semana(p_loja uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'dia_semana', d.dia,
           'dia', (array['Domingo','Segunda','Terça','Quarta','Quinta','Sexta','Sábado'])[d.dia + 1],
           'horarios', coalesce((select jsonb_agg(case when h.abre = h.fecha then '24 horas' else to_char(h.abre, 'HH24:MI') || ' às ' || to_char(h.fecha, 'HH24:MI') end order by h.abre)
                                 from loja_horarios h where h.loja_id = p_loja and h.dia_semana = d.dia), '[]'::jsonb),
           'fechado', not exists (select 1 from loja_horarios h where h.loja_id = p_loja and h.dia_semana = d.dia))
         order by d.dia), '[]'::jsonb)
  from generate_series(0, 6) as d(dia)
  where exists (select 1 from loja_horarios where loja_id = p_loja);
$$;

-- =====================================================================
-- CARDÁPIO PÚBLICO (o que o PWA mostra)
-- =====================================================================
create or replace function cardapio_publico(p_slug text, p_canal text default 'delivery') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  l      lojas;
  canal  canal_venda;
  tab    uuid;
begin
  begin
    canal := coalesce(nullif(p_canal, ''), 'delivery')::canal_venda;
  exception when invalid_text_representation then
    return jsonb_build_object('disponivel', false, 'motivo', 'Link inválido.');
  end;
  select * into l from lojas where slug = lower(trim(p_slug));
  -- loja sem licença, bloqueada ou com mensalidade vencida: o cliente final só vê "indisponível"
  if not found or not loja_liberada(l.id) then
    return jsonb_build_object('disponivel', false, 'motivo', 'Cardápio indisponível no momento.');
  end if;
  if (canal = 'loja' and not l.atende_na_loja) or (canal = 'delivery' and not l.faz_delivery) then
    return jsonb_build_object('disponivel', false,
      'motivo', case when canal = 'loja' then 'Esta loja não recebe pedidos pela mesa.' else 'Esta loja não faz delivery.' end);
  end if;
  tab := l.tabela_preco_id;
  if tab is null then
    return jsonb_build_object('disponivel', false, 'motivo', 'Cardápio indisponível no momento.');
  end if;

  return jsonb_build_object(
    'disponivel', true,
    'canal', canal,
    'loja', jsonb_build_object(
      'slug', l.slug, 'codigo', l.codigo, 'nome', l.nome_fantasia, 'logo_url', l.logo_url,
      'whatsapp', l.whatsapp,
      'endereco', nullif(concat_ws(', ', l.endereco, l.numero, l.complemento, l.bairro, l.cidade_uf), ''),
      'aberta', loja_aberta(l.id),
      'horarios', horarios_da_semana(l.id)),
    'entrega', case when canal = 'delivery' then jsonb_build_object(
      'por', l.entrega_por,
      'pedido_minimo', l.pedido_minimo,
      'bairros', case when l.entrega_por = 'bairro' then coalesce((
          select jsonb_agg(jsonb_build_object('id', b.id, 'bairro', b.bairro, 'cidade_uf', b.cidade_uf, 'taxa', b.taxa) order by b.bairro)
          from entrega_bairros b where b.loja_id = l.id and b.ativo), '[]'::jsonb) end,
      'faixas', case when l.entrega_por = 'distancia' then coalesce((
          select jsonb_agg(jsonb_build_object('ate_km', f.ate_km, 'taxa', f.taxa) order by f.ate_km)
          from entrega_faixas f where f.loja_id = l.id), '[]'::jsonb) end) end,
    'formas_pagamento', coalesce((
      select jsonb_agg(jsonb_build_object('id', f.id, 'nome', f.nome, 'tipo', f.tipo) order by f.ordem, f.nome)
      from loja_formas_pagamento lf join formas_pagamento f on f.id = lf.forma_id
      where lf.loja_id = l.id and f.ativo and (case when canal = 'loja' then lf.na_loja else lf.no_delivery end)), '[]'::jsonb),
    'pix', case when exists (
        select 1 from loja_formas_pagamento lf join formas_pagamento f on f.id = lf.forma_id
        where lf.loja_id = l.id and f.ativo and f.tipo = 'pix' and (case when canal = 'loja' then lf.na_loja else lf.no_delivery end))
        and l.pix_chave is not null
      then jsonb_build_object('chave', l.pix_chave, 'tipo', l.pix_tipo, 'nome', l.pix_nome, 'cidade', l.pix_cidade) end,
    'grupos', coalesce((
      select jsonb_agg(jsonb_build_object('id', g.id, 'nome', g.nome, 'descricao', g.descricao, 'foto_url', g.foto_url,
               'categorias', cats.lista) order by g.ordem, g.nome)
      from grupos g
      cross join lateral (
        select jsonb_agg(jsonb_build_object('id', c.id, 'nome', c.nome) order by c.ordem, c.nome) as lista
        from categorias c
        where c.grupo_id = g.id and c.ativo
          and exists (select 1 from produtos p where p.categoria_id = c.id and produto_visivel(p.id, tab, canal))) cats
      where g.conta_id = l.conta_id and g.ativo and cats.lista is not null), '[]'::jsonb),
    'produtos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'codigo', p.codigo, 'tipo', p.tipo, 'nome', p.nome, 'descricao', p.descricao,
               'foto_url', p.foto_url, 'destaque', p.destaque, 'categoria_id', p.categoria_id,
               'preco', case when p.tipo = 'comum' then preco_produto(tab, p.id, canal) end,
               -- só o que o cliente pode tirar (o resto nem aparece)
               'pode_tirar', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'nome', i.nome) order by i.ordem)
                                       from produto_ingredientes i where i.produto_id = p.id and i.pode_tirar), '[]'::jsonb),
               'etapas', case when p.tipo = 'combo' then (
                 select jsonb_agg(jsonb_build_object('id', e.id, 'titulo', e.titulo, 'minimo', e.minimo, 'maximo', e.maximo,
                          'opcoes', coalesce((
                            select jsonb_agg(jsonb_build_object('id', o.id, 'produto_id', op.id, 'nome', op.nome, 'descricao', op.descricao,
                                     'foto_url', op.foto_url, 'preco', opcao_preco(o.id, tab, canal),
                                     'pode_tirar', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'nome', i.nome) order by i.ordem)
                                                             from produto_ingredientes i where i.produto_id = op.id and i.pode_tirar), '[]'::jsonb))
                                     order by o.ordem)
                            from combo_opcoes o join produtos op on op.id = o.produto_id
                            where o.etapa_id = e.id and opcao_disponivel(o.id, tab, canal)), '[]'::jsonb))
                        order by e.ordem)
                 from combo_etapas e where e.produto_id = p.id) end,
               'sugestoes', coalesce((
                 select jsonb_agg(jsonb_build_object('id', s.id, 'nome', s.nome, 'preco', s.preco,
                          'itens', (select jsonb_agg(ip.nome order by si.ordem) from sugestao_itens si join produtos ip on ip.id = si.produto_id where si.sugestao_id = s.id))
                        order by ps.ordem)
                 from produto_sugestoes ps join sugestoes s on s.id = ps.sugestao_id
                 where ps.produto_id = p.id and sugestao_disponivel(s.id, tab, canal)), '[]'::jsonb))
             order by p.destaque desc, p.ordem, p.nome)
      from produtos p
      where p.conta_id = l.conta_id and produto_visivel(p.id, tab, canal)), '[]'::jsonb)
  );
end $$;
revoke all on function cardapio_publico(text, text) from public;
grant execute on function cardapio_publico(text, text) to anon, authenticated;

-- =====================================================================
-- PEDIDOS
-- =====================================================================
create table pedidos (
  id                    uuid primary key default gen_random_uuid(),
  conta_id              uuid not null references contas (id) on delete cascade,
  loja_id               uuid not null references lojas (id) on delete cascade,
  numero                integer not null,                    -- sequencial por loja
  canal                 canal_venda not null,
  mesa                  text,                                -- pedido feito na loja
  situacao              situacao_pedido not null default 'novo',
  cliente_id            uuid references clientes (id) on delete set null,
  cliente_nome          text not null,
  cliente_telefone      text,
  -- endereço de entrega (fica no pedido como foi digitado)
  cep                   text,
  rua                   text,
  numero_endereco       text,
  complemento           text,
  bairro                text,
  cidade_uf             text,
  referencia            text,
  latitude              numeric(9, 6),
  longitude             numeric(9, 6),
  distancia_km          numeric(6, 2),
  entrega_bairro_id     uuid references entrega_bairros (id) on delete set null,
  -- valores
  subtotal              numeric(10, 2) not null,
  taxa_entrega          numeric(10, 2) not null default 0,
  total                 numeric(10, 2) not null,
  forma_pagamento_id    uuid references formas_pagamento (id) on delete set null,
  forma_pagamento_nome  text not null,
  forma_pagamento_tipo  tipo_pagamento not null,
  pago_com              numeric(10, 2),                      -- dinheiro: quanto o cliente vai entregar
  troco                 numeric(10, 2),
  observacoes           text,
  tabela_preco_id       uuid references tabelas_preco (id) on delete set null,
  texto_whatsapp        text,                                -- a mensagem que foi para o WhatsApp
  criado_em             timestamptz not null default now(),
  atualizado_em         timestamptz not null default now(),
  unique (loja_id, numero),
  check (canal = 'delivery' or mesa is not null)
);
create index pedidos_conta_idx on pedidos (conta_id, criado_em desc);
create index pedidos_loja_idx on pedidos (loja_id, criado_em desc);
create index pedidos_cliente_idx on pedidos (cliente_id);
create trigger pedidos_atualizado before update on pedidos for each row execute function marca_atualizado();

-- itens: produto ou combo; sugestão aceita vem em linha própria ligada ao item (item_pai_id)
create table pedido_itens (
  id               uuid primary key default gen_random_uuid(),
  conta_id         uuid not null references contas (id) on delete cascade,
  pedido_id        uuid not null references pedidos (id) on delete cascade,
  item_pai_id      uuid references pedido_itens (id) on delete cascade,
  tipo             text not null check (tipo in ('comum', 'combo', 'sugestao')),
  produto_id       uuid references produtos (id) on delete set null,
  sugestao_id      uuid references sugestoes (id) on delete set null,
  codigo           text,
  nome             text not null,
  quantidade       integer not null check (quantidade between 1 and 99),
  preco_unitario   numeric(10, 2) not null,
  total            numeric(10, 2) not null,
  sem              text[] not null default '{}',     -- ingredientes que o cliente tirou
  escolhas         jsonb,                            -- combo: etapas, opções escolhidas, preço e o que tirou de cada uma
  itens_sugestao   text[],                           -- sugestão: os itens do pacote
  observacao       text,
  ordem            integer not null default 0
);
create index pedido_itens_pedido_idx on pedido_itens (pedido_id);

create table pedido_sequencias (
  loja_id  uuid primary key references lojas (id) on delete cascade,
  ultimo   integer not null default 0
);

-- o lojista acompanha os pedidos e muda só a situação (valores e itens não mudam)
create or replace function protege_pedido() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if eh_admin() or current_setting('pf.sistema', true) = '1' then return new; end if;
  if (to_jsonb(new) - 'situacao' - 'atualizado_em') is distinct from (to_jsonb(old) - 'situacao' - 'atualizado_em') then
    raise exception 'No pedido só a situação pode ser alterada.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
create trigger pedidos_protege before update on pedidos for each row execute function protege_pedido();

alter table pedidos enable row level security;
alter table pedido_itens enable row level security;
alter table pedido_sequencias enable row level security;
create policy pedidos_ver on pedidos for select to authenticated using (sou_membro(conta_id));
create policy pedidos_situacao on pedidos for update to authenticated using (sou_membro(conta_id)) with check (sou_membro(conta_id));
create policy pedidos_admin on pedidos for all to authenticated using (eh_admin()) with check (eh_admin());
create policy pedido_itens_ver on pedido_itens for select to authenticated using (sou_membro(conta_id));
create policy pedido_itens_admin on pedido_itens for all to authenticated using (eh_admin()) with check (eh_admin());
-- pedido_sequencias: só as funções do sistema usam (sem regra = ninguém lê direto)

-- ---------- criar pedido (chamado pelo PWA, sem login) ----------
-- Exemplo de p_pedido:
-- {
--   "loja": "lanchonete-centro", "canal": "delivery" | "loja", "mesa": "12",
--   "cliente": {"nome": "Ana", "telefone": "11988887777"},
--   "endereco": {"cep": "", "rua": "", "numero": "", "complemento": "", "bairro": "", "cidade_uf": "",
--                "referencia": "", "latitude": -23.5, "longitude": -46.6},
--   "entrega_bairro_id": "<id do bairro escolhido, quando a entrega é por bairro>",
--   "forma_pagamento_id": "<id>", "pago_com": 100.00,
--   "observacoes": "",
--   "itens": [
--     {"produto_id": "<id>", "quantidade": 1, "sem": ["<id do ingrediente>"], "sugestoes": ["<id da sugestão>"], "observacao": ""},
--     {"produto_id": "<id do combo>", "quantidade": 1,
--      "escolhas": [{"etapa_id": "<id>", "opcoes": [{"opcao_id": "<id>", "sem": ["<id>"]}]}]}
--   ]
-- }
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
  insert into pedido_sequencias (loja_id, ultimo) values (l.id, 1)
  on conflict (loja_id) do update set ultimo = pedido_sequencias.ultimo + 1
  returning ultimo into v_num;

  insert into pedidos (conta_id, loja_id, numero, canal, mesa, cliente_id, cliente_nome, cliente_telefone,
                       cep, rua, numero_endereco, complemento, bairro, cidade_uf, referencia, latitude, longitude,
                       distancia_km, entrega_bairro_id, subtotal, taxa_entrega, total,
                       forma_pagamento_id, forma_pagamento_nome, forma_pagamento_tipo, pago_com, troco,
                       observacoes, tabela_preco_id)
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
          forma.id, forma.nome, forma.tipo, v_pago, v_troco,
          nullif(trim(p_pedido ->> 'observacoes'), ''), tab)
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
    'texto_whatsapp', v_txt);
end $$;
revoke all on function criar_pedido(jsonb) from public;
grant execute on function criar_pedido(jsonb) to anon, authenticated;

-- ---------- texto do pedido para o WhatsApp (MESA ou DELIVERY no topo) ----------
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
  t := t || case when pd.canal = 'loja' then '*🍽️ MESA ' || upper(pd.mesa) || '*' else '*🛵 DELIVERY*' end;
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
    t := t || ('Entrega: ' || fmt_brl(pd.taxa_entrega));
  end if;
  t := t || ('*Total: ' || fmt_brl(pd.total) || '*');
  t := t || ('Pagamento: ' || pd.forma_pagamento_nome);
  if pd.forma_pagamento_tipo = 'dinheiro' then
    t := t || case when pd.pago_com is null then 'Sem troco'
                   else 'Troco para ' || fmt_brl(pd.pago_com) || ' · levar ' || fmt_brl(pd.troco) end;
  end if;
  t := array_append(t, '');
  t := t || ('Cliente: ' || pd.cliente_nome || coalesce(' · ' || pd.cliente_telefone, ''));
  if pd.canal = 'delivery' then
    t := t || ('Endereço: ' || concat_ws(', ', pd.rua, pd.numero_endereco, pd.complemento, pd.bairro, pd.cidade_uf));
    if pd.referencia is not null then t := t || ('Referência: ' || pd.referencia); end if;
  end if;
  if pd.observacoes is not null then t := t || ('Observações: ' || pd.observacoes); end if;
  return array_to_string(t, E'\n');
end $$;
revoke all on function texto_pedido_whatsapp(uuid) from public, anon;

-- ---------- relatório de vendas do lojista (por dia, loja e canal) ----------
create view vw_vendas_dia with (security_invoker = on) as
select p.conta_id, p.loja_id, l.codigo as loja_codigo, l.nome_fantasia as loja,
       (p.criado_em at time zone l.fuso)::date as dia, p.canal,
       count(*) as pedidos, sum(p.total) as total, sum(p.taxa_entrega) as taxas_entrega,
       round(avg(p.total), 2) as ticket_medio
from pedidos p join lojas l on l.id = p.loja_id
where p.situacao <> 'cancelado'
group by 1, 2, 3, 4, 5, 6;

-- ---------- funções internas: o PWA usa só cardapio_publico e criar_pedido ----------
revoke all on function preco_produto(uuid, uuid, canal_venda) from public, anon;
revoke all on function produto_ativo_no_canal(uuid, canal_venda) from public, anon;
revoke all on function opcao_preco(uuid, uuid, canal_venda) from public, anon;
revoke all on function opcao_disponivel(uuid, uuid, canal_venda) from public, anon;
revoke all on function produto_visivel(uuid, uuid, canal_venda) from public, anon;
revoke all on function sugestao_disponivel(uuid, uuid, canal_venda) from public, anon;
revoke all on function horarios_da_semana(uuid) from public, anon;
revoke all on function protege_pedido() from public, anon, authenticated;
-- o portal do lojista pode usar as regras para mostrar "Oculto: ..." igual ao cardápio
grant execute on function preco_produto(uuid, uuid, canal_venda) to authenticated;
grant execute on function produto_ativo_no_canal(uuid, canal_venda) to authenticated;
grant execute on function opcao_preco(uuid, uuid, canal_venda) to authenticated;
grant execute on function opcao_disponivel(uuid, uuid, canal_venda) to authenticated;
grant execute on function produto_visivel(uuid, uuid, canal_venda) to authenticated;
grant execute on function sugestao_disponivel(uuid, uuid, canal_venda) to authenticated;
grant execute on function horarios_da_semana(uuid) to authenticated;
