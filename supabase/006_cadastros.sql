-- =====================================================================
-- Pedido Fácil · 006 · Cadastros do portal do lojista
-- Rode depois do 005.
--
-- O cardápio (grupos, categorias, produtos, combos, sugestões, tabelas de preço),
-- as formas de pagamento e os clientes são da CONTA (valem para todas as lojas do cliente).
-- Cada LOJA tem: a tabela de preço que usa, horários, Pix, formas de pagamento aceitas
-- (marcando loja e/ou delivery) e a regra de entrega (por bairro ou por distância).
--
-- Quem pode mexer:
--   administrador (você): tudo
--   dono e funcionário da conta: cardápio, preços, formas de pagamento, clientes
--   só o dono: dados da loja, horários, Pix, formas aceitas por loja e entrega
-- O cliente final (sem login) não lê nenhuma tabela direto: só pela função do cardápio (script 007).
-- =====================================================================

create type canal_venda      as enum ('loja', 'delivery');
create type tipo_produto     as enum ('comum', 'combo');
create type tipo_pagamento   as enum ('pix', 'dinheiro', 'credito', 'debito', 'vale', 'outro');
create type entrega_por      as enum ('bairro', 'distancia');

-- ---------- apoio ----------
-- membro da conta: dono ou funcionário (conta bloqueada/cancelada já não volta em minha_conta())
create or replace function sou_membro(p_conta uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select eh_admin() or (p_conta is not null and p_conta = minha_conta());
$$;
create or replace function sou_dono_da(p_conta uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select eh_admin() or (p_conta is not null and p_conta = minha_conta() and sou_dono());
$$;

-- Garante que tudo o que um registro aponta é da mesma conta, e preenche conta_id sozinho.
-- Argumentos do gatilho: pares (coluna, tabela). Ex.: confere_conta('categoria_id', 'categorias').
-- Registro com conta_id vazio na tabela apontada (formas de pagamento padrão) vale para todos.
create or replace function confere_conta() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  i int; col text; tab text; v uuid; c uuid; achou boolean;
  j jsonb := to_jsonb(new);
begin
  for i in 0 .. (tg_nargs / 2 - 1) loop
    col := tg_argv[i * 2]; tab := tg_argv[i * 2 + 1];
    v := (j ->> col)::uuid;
    continue when v is null;
    execute format('select conta_id, true from %I where id = $1', tab) into c, achou using v;
    if achou is null then raise exception 'Registro não encontrado (%).', col; end if;
    continue when c is null;
    if new.conta_id is null then
      new.conta_id := c;
    elsif new.conta_id <> c then
      raise exception 'Não pode ligar registros de contas diferentes (%).', col using errcode = 'insufficient_privilege';
    end if;
    achou := null;
  end loop;
  if new.conta_id is null then raise exception 'Informe a conta.'; end if;
  return new;
end $$;

-- nome do produto sempre em maiúsculas
create or replace function nome_maiusculo() returns trigger language plpgsql as $$
begin
  new.nome := upper(trim(new.nome));
  return new;
end $$;

-- =====================================================================
-- CARDÁPIO (da conta)
-- =====================================================================
create table grupos (
  id          uuid primary key default gen_random_uuid(),
  conta_id    uuid not null default minha_conta() references contas (id) on delete cascade,
  nome        text not null check (length(trim(nome)) > 0),
  descricao   text,
  foto_url    text,
  ativo       boolean not null default true,
  ordem       integer not null default 0,
  criado_em   timestamptz not null default now()
);
create index grupos_conta_idx on grupos (conta_id);

create table categorias (
  id          uuid primary key default gen_random_uuid(),
  conta_id    uuid not null default minha_conta() references contas (id) on delete cascade,
  grupo_id    uuid not null references grupos (id) on delete restrict,
  nome        text not null check (length(trim(nome)) > 0),
  ativo       boolean not null default true,
  ordem       integer not null default 0,
  criado_em   timestamptz not null default now()
);
create index categorias_conta_idx on categorias (conta_id);
create index categorias_grupo_idx on categorias (grupo_id);

create table produtos (
  id              uuid primary key default gen_random_uuid(),
  conta_id        uuid not null default minha_conta() references contas (id) on delete cascade,
  tipo            tipo_produto not null default 'comum',
  codigo          text not null check (codigo ~ '^[A-Za-z0-9-]{1,20}$'),   -- o "Gerar código" do portal
  nome            text not null check (length(trim(nome)) > 0),            -- gravado em maiúsculas
  descricao       text,
  categoria_id    uuid references categorias (id) on delete set null,      -- combo não usa categoria
  foto_url        text,
  ativo           boolean not null default true,
  destaque        boolean not null default false,
  vende_loja      boolean not null default true,
  vende_delivery  boolean not null default true,
  ordem           integer not null default 0,
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now(),
  unique (conta_id, codigo)
);
create index produtos_conta_idx on produtos (conta_id);
create index produtos_categoria_idx on produtos (categoria_id);
create trigger produtos_maiusculo before insert or update of nome on produtos for each row execute function nome_maiusculo();
create trigger produtos_atualizado before update on produtos for each row execute function marca_atualizado();

-- ficha técnica: o que vai no lanche; pode_tirar = cliente pode tirar; os outros nem aparecem para ele
create table produto_ingredientes (
  id          uuid primary key default gen_random_uuid(),
  conta_id    uuid not null default minha_conta() references contas (id) on delete cascade,
  produto_id  uuid not null references produtos (id) on delete cascade,
  nome        text not null check (length(trim(nome)) > 0),
  pode_tirar  boolean not null default true,
  ordem       integer not null default 0
);
create index produto_ingredientes_produto_idx on produto_ingredientes (produto_id);

-- combos: etapas (ex.: "Escolha o lanche") com mínimo e máximo; mínimo 0 = opcional
create table combo_etapas (
  id          uuid primary key default gen_random_uuid(),
  conta_id    uuid not null default minha_conta() references contas (id) on delete cascade,
  produto_id  uuid not null references produtos (id) on delete cascade,     -- o combo
  titulo      text not null check (length(trim(titulo)) > 0),
  minimo      smallint not null default 1 check (minimo >= 0),
  maximo      smallint not null default 1 check (maximo >= 1),
  ordem       integer not null default 0,
  check (minimo <= maximo)
);
create index combo_etapas_produto_idx on combo_etapas (produto_id);

-- opções da etapa: um produto comum; preço da tabela ou promocional (preco_promocional preenchido)
create table combo_opcoes (
  id                 uuid primary key default gen_random_uuid(),
  conta_id           uuid not null default minha_conta() references contas (id) on delete cascade,
  etapa_id           uuid not null references combo_etapas (id) on delete cascade,
  produto_id         uuid not null references produtos (id) on delete cascade,
  preco_promocional  numeric(10, 2) check (preco_promocional >= 0),
  ordem              integer not null default 0,
  unique (etapa_id, produto_id)
);
create index combo_opcoes_etapa_idx on combo_opcoes (etapa_id);

-- sugestões: pacote com itens do cardápio (produto ou combo) e preço próprio
create table sugestoes (
  id          uuid primary key default gen_random_uuid(),
  conta_id    uuid not null default minha_conta() references contas (id) on delete cascade,
  nome        text not null check (length(trim(nome)) > 0),
  preco       numeric(10, 2) not null check (preco >= 0),
  ativo       boolean not null default true,
  ordem       integer not null default 0,
  criado_em   timestamptz not null default now()
);
create index sugestoes_conta_idx on sugestoes (conta_id);

create table sugestao_itens (
  id           uuid primary key default gen_random_uuid(),
  conta_id     uuid not null default minha_conta() references contas (id) on delete cascade,
  sugestao_id  uuid not null references sugestoes (id) on delete cascade,
  produto_id   uuid not null references produtos (id) on delete cascade,
  ordem        integer not null default 0
);
create index sugestao_itens_sugestao_idx on sugestao_itens (sugestao_id);

-- quais sugestões cada produto ou combo oferece
create table produto_sugestoes (
  conta_id     uuid not null default minha_conta() references contas (id) on delete cascade,
  produto_id   uuid not null references produtos (id) on delete cascade,
  sugestao_id  uuid not null references sugestoes (id) on delete cascade,
  ordem        integer not null default 0,
  primary key (produto_id, sugestao_id)
);

-- tabelas de preço (por loja/região) e o preço de cada produto: loja e delivery
create table tabelas_preco (
  id         uuid primary key default gen_random_uuid(),
  conta_id   uuid not null default minha_conta() references contas (id) on delete cascade,
  nome       text not null check (length(trim(nome)) > 0),
  criado_em  timestamptz not null default now(),
  unique (conta_id, nome)
);

-- sem preço (vazio ou 0) o produto não aparece; delivery vazio usa o preço da loja
create table precos (
  conta_id        uuid not null default minha_conta() references contas (id) on delete cascade,
  tabela_id       uuid not null references tabelas_preco (id) on delete cascade,
  produto_id      uuid not null references produtos (id) on delete cascade,
  preco_loja      numeric(10, 2) check (preco_loja >= 0),
  preco_delivery  numeric(10, 2) check (preco_delivery >= 0),
  primary key (tabela_id, produto_id)
);
create index precos_produto_idx on precos (produto_id);

-- =====================================================================
-- LOJA: link, tabela, endereço, horários, Pix, entrega
-- =====================================================================
alter table lojas
  add column slug               text,           -- o link do cardápio: seuapp.vercel.app/<slug>
  add column tabela_preco_id    uuid references tabelas_preco (id) on delete restrict,
  add column complemento        text,
  add column cep                text,
  add column latitude           numeric(9, 6),  -- usada na entrega por distância
  add column longitude          numeric(9, 6),
  add column fuso               text not null default 'America/Sao_Paulo',
  add column fechada_agora      boolean not null default false,  -- fechar na hora (feriado, imprevisto)
  add column atende_na_loja     boolean not null default true,   -- aceita pedido da mesa (QR da loja)
  add column faz_delivery       boolean not null default true,
  add column pix_chave          text,
  add column pix_tipo           text check (pix_tipo in ('cpf', 'cnpj', 'email', 'telefone', 'aleatoria')),
  add column pix_nome           text check (length(pix_nome) <= 25),    -- limite do QR Code Pix
  add column pix_cidade         text check (length(pix_cidade) <= 15),  -- limite do QR Code Pix
  add column entrega_por        entrega_por not null default 'bairro',
  add column pedido_minimo      numeric(10, 2) check (pedido_minimo >= 0);  -- vazio = sem mínimo (delivery)

-- link: letras minúsculas, números e hífen
create or replace function gerar_slug(p_texto text) returns text
language sql immutable as $$
  select trim(both '-' from regexp_replace(
           lower(translate(coalesce(p_texto, ''),
             'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ',
             'AAAAAEEEEIIIIOOOOOUUUUCNaaaaaeeeeiiiiooooouuuucn')),
           '[^a-z0-9]+', '-', 'g'));
$$;

create or replace function preenche_slug_loja() returns trigger
language plpgsql security definer set search_path = public as $$
declare base text; tentativa text; n int := 1;
begin
  if new.slug is null or trim(new.slug) = '' then
    base := left(gerar_slug(new.nome_fantasia), 40);
    if length(base) < 3 then base := 'loja-' || lower(new.codigo); end if;
    tentativa := base;
    while exists (select 1 from lojas where slug = tentativa and id <> new.id) loop
      n := n + 1; tentativa := base || '-' || n;
    end loop;
    new.slug := tentativa;
  else
    new.slug := gerar_slug(new.slug);
  end if;
  return new;
end $$;
create trigger lojas_slug before insert or update of slug on lojas for each row execute function preenche_slug_loja();

update lojas set slug = null where slug is null;   -- lojas que já existem ganham o link
alter table lojas alter column slug set not null;
alter table lojas add constraint lojas_slug_formato check (slug ~ '^[a-z0-9]([a-z0-9-]{1,58}[a-z0-9])$');
alter table lojas add constraint lojas_slug_un unique (slug);

-- tabela de preço da loja tem que ser da mesma conta
create trigger lojas_tabela_conta before insert or update of tabela_preco_id on lojas
  for each row execute function confere_conta('tabela_preco_id', 'tabelas_preco');

-- horários: vários por dia (ex.: almoço e jantar). dia_semana: 0 = domingo ... 6 = sábado.
-- fecha menor ou igual a abre = passa da meia-noite (ex.: 18:00 às 02:00). abre = fecha = 24 horas.
create table loja_horarios (
  id          uuid primary key default gen_random_uuid(),
  conta_id    uuid not null default minha_conta() references contas (id) on delete cascade,
  loja_id     uuid not null references lojas (id) on delete cascade,
  dia_semana  smallint not null check (dia_semana between 0 and 6),
  abre        time not null,
  fecha       time not null
);
create index loja_horarios_loja_idx on loja_horarios (loja_id);

-- loja aberta agora? Sem nenhum horário cadastrado = sempre aberta.
create or replace function loja_aberta(p_loja uuid, p_quando timestamptz default now()) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  l      lojas;
  local  timestamp;
  dow    int;
  t      time;
begin
  select * into l from lojas where id = p_loja;
  if not found or l.fechada_agora then return false; end if;
  if not exists (select 1 from loja_horarios where loja_id = p_loja) then return true; end if;
  local := p_quando at time zone l.fuso;
  dow := extract(dow from local)::int;
  t := local::time;
  return exists (
    select 1 from loja_horarios h
    where h.loja_id = p_loja and (
      (h.dia_semana = dow and h.abre < h.fecha and t >= h.abre and t < h.fecha)
      or (h.dia_semana = dow and h.abre >= h.fecha and t >= h.abre)              -- abriu hoje e vira a noite
      or (h.dia_semana = (dow + 6) % 7 and h.abre > h.fecha and t < h.fecha)     -- abriu ontem e ainda não fechou
    ));
end $$;

-- formas de pagamento: as padrão (conta_id vazio, valem para todos) + as que o lojista cria
create table formas_pagamento (
  id         uuid primary key default gen_random_uuid(),
  conta_id   uuid default minha_conta() references contas (id) on delete cascade,   -- vazio = padrão do sistema
  nome       text not null check (length(trim(nome)) > 0),
  tipo       tipo_pagamento not null default 'outro',   -- pix mostra QR/copia e cola; dinheiro pede o valor para troco
  ativo      boolean not null default true,
  ordem      integer not null default 100      -- as padrão vêm primeiro (1 a 5)
);
create unique index formas_pagamento_nome_un on formas_pagamento (coalesce(conta_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(trim(nome)));
insert into formas_pagamento (conta_id, nome, tipo, ordem) values
  (null, 'Pix', 'pix', 1),
  (null, 'Dinheiro', 'dinheiro', 2),
  (null, 'Cartão de crédito', 'credito', 3),
  (null, 'Cartão de débito', 'debito', 4),
  (null, 'Vale-refeição', 'vale', 5);

-- formas que cada loja aceita e onde (loja e/ou delivery). Desmarcou, some para o cliente.
create table loja_formas_pagamento (
  conta_id     uuid not null default minha_conta() references contas (id) on delete cascade,
  loja_id      uuid not null references lojas (id) on delete cascade,
  forma_id     uuid not null references formas_pagamento (id) on delete cascade,
  na_loja      boolean not null default true,
  no_delivery  boolean not null default true,
  primary key (loja_id, forma_id)
);

-- entrega por bairro: taxa de cada bairro atendido
create table entrega_bairros (
  id         uuid primary key default gen_random_uuid(),
  conta_id   uuid not null default minha_conta() references contas (id) on delete cascade,
  loja_id    uuid not null references lojas (id) on delete cascade,
  bairro     text not null check (length(trim(bairro)) > 0),
  cidade_uf  text,
  taxa       numeric(10, 2) not null default 0 check (taxa >= 0),
  ativo      boolean not null default true
);
create unique index entrega_bairros_un on entrega_bairros (loja_id, lower(trim(bairro)), lower(coalesce(trim(cidade_uf), '')));

-- entrega por distância: faixas "até X km, taxa Y". Passou da maior faixa, não entrega.
create table entrega_faixas (
  id        uuid primary key default gen_random_uuid(),
  conta_id  uuid not null default minha_conta() references contas (id) on delete cascade,
  loja_id   uuid not null references lojas (id) on delete cascade,
  ate_km    numeric(6, 2) not null check (ate_km > 0),
  taxa      numeric(10, 2) not null default 0 check (taxa >= 0),
  unique (loja_id, ate_km)
);

-- =====================================================================
-- CLIENTES (da conta): o pedido salva e atualiza sozinho pelo telefone
-- =====================================================================
create table clientes (
  id                uuid primary key default gen_random_uuid(),
  conta_id          uuid not null default minha_conta() references contas (id) on delete cascade,
  telefone          text not null check (telefone ~ '^[0-9]{10,13}$'),   -- só números, com DDD
  nome              text,
  observacoes       text,
  primeiro_pedido_em timestamptz,
  ultimo_pedido_em  timestamptz,
  criado_em         timestamptz not null default now(),
  atualizado_em     timestamptz not null default now(),
  unique (conta_id, telefone)
);
create trigger clientes_atualizado before update on clientes for each row execute function marca_atualizado();

create table cliente_enderecos (
  id           uuid primary key default gen_random_uuid(),
  conta_id     uuid not null default minha_conta() references contas (id) on delete cascade,
  cliente_id   uuid not null references clientes (id) on delete cascade,
  cep          text,
  rua          text not null,
  numero       text,
  complemento  text,
  bairro       text,
  cidade_uf    text,
  referencia   text,
  latitude     numeric(9, 6),
  longitude    numeric(9, 6),
  usado_em     timestamptz not null default now()
);
create index cliente_enderecos_cliente_idx on cliente_enderecos (cliente_id);

-- =====================================================================
-- conta certa em tudo (preenche conta_id e não deixa misturar contas)
-- =====================================================================
create trigger grupos_conta before insert or update on grupos for each row execute function confere_conta();
create trigger categorias_conta before insert or update on categorias for each row execute function confere_conta('grupo_id', 'grupos');
create trigger produtos_conta before insert or update on produtos for each row execute function confere_conta('categoria_id', 'categorias');
create trigger produto_ingredientes_conta before insert or update on produto_ingredientes for each row execute function confere_conta('produto_id', 'produtos');
create trigger combo_etapas_conta before insert or update on combo_etapas for each row execute function confere_conta('produto_id', 'produtos');
create trigger combo_opcoes_conta before insert or update on combo_opcoes for each row execute function confere_conta('etapa_id', 'combo_etapas', 'produto_id', 'produtos');
create trigger sugestoes_conta before insert or update on sugestoes for each row execute function confere_conta();
create trigger sugestao_itens_conta before insert or update on sugestao_itens for each row execute function confere_conta('sugestao_id', 'sugestoes', 'produto_id', 'produtos');
create trigger produto_sugestoes_conta before insert or update on produto_sugestoes for each row execute function confere_conta('produto_id', 'produtos', 'sugestao_id', 'sugestoes');
create trigger tabelas_preco_conta before insert or update on tabelas_preco for each row execute function confere_conta();
create trigger precos_conta before insert or update on precos for each row execute function confere_conta('tabela_id', 'tabelas_preco', 'produto_id', 'produtos');
create trigger loja_horarios_conta before insert or update on loja_horarios for each row execute function confere_conta('loja_id', 'lojas');
create trigger loja_formas_conta before insert or update on loja_formas_pagamento for each row execute function confere_conta('loja_id', 'lojas', 'forma_id', 'formas_pagamento');
create trigger entrega_bairros_conta before insert or update on entrega_bairros for each row execute function confere_conta('loja_id', 'lojas');
create trigger entrega_faixas_conta before insert or update on entrega_faixas for each row execute function confere_conta('loja_id', 'lojas');
create trigger clientes_conta before insert or update on clientes for each row execute function confere_conta();
create trigger cliente_enderecos_conta before insert or update on cliente_enderecos for each row execute function confere_conta('cliente_id', 'clientes');

-- regras de tipo: etapa só em combo; opção de combo é produto comum; ficha só em produto comum
create or replace function confere_tipos() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'combo_etapas' and (select tipo from produtos where id = new.produto_id) <> 'combo' then
    raise exception 'Etapas são só para produtos do tipo combo.';
  elsif tg_table_name = 'combo_opcoes' and (select tipo from produtos where id = new.produto_id) <> 'comum' then
    raise exception 'A opção do combo tem que ser um produto comum.';
  elsif tg_table_name = 'produto_ingredientes' and (select tipo from produtos where id = new.produto_id) <> 'comum' then
    raise exception 'Ficha técnica é só para produto comum.';
  end if;
  return new;
end $$;
create trigger combo_etapas_tipo before insert or update on combo_etapas for each row execute function confere_tipos();
create trigger combo_opcoes_tipo before insert or update on combo_opcoes for each row execute function confere_tipos();
create trigger produto_ingredientes_tipo before insert or update on produto_ingredientes for each row execute function confere_tipos();

-- não deixa apagar tabela de preço que alguma loja usa (vem do "on delete restrict"), com mensagem clara
create or replace function protege_tabela_em_uso() returns trigger
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  select string_agg(coalesce(codigo || ' · ', '') || nome_fantasia, ', ') into v from lojas where tabela_preco_id = old.id;
  if v is not null then raise exception 'Essa tabela é usada pela loja %. Troque a tabela da loja antes.', v; end if;
  return old;
end $$;
create trigger tabelas_preco_em_uso before delete on tabelas_preco for each row execute function protege_tabela_em_uso();

-- =====================================================================
-- REGRAS DE ACESSO (RLS)
-- =====================================================================
do $$
declare t text;
begin
  -- dono e funcionário
  foreach t in array array['grupos', 'categorias', 'produtos', 'produto_ingredientes', 'combo_etapas', 'combo_opcoes',
                           'sugestoes', 'sugestao_itens', 'produto_sugestoes', 'tabelas_preco', 'precos',
                           'clientes', 'cliente_enderecos'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I for all to authenticated using (sou_membro(conta_id)) with check (sou_membro(conta_id))', t || '_membros', t);
  end loop;
  -- só o dono (configuração da loja); o funcionário pode ver
  foreach t in array array['loja_horarios', 'loja_formas_pagamento', 'entrega_bairros', 'entrega_faixas'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I for select to authenticated using (sou_membro(conta_id))', t || '_ver', t);
    execute format('create policy %I on %I for insert to authenticated with check (sou_dono_da(conta_id))', t || '_dono_inserir', t);
    execute format('create policy %I on %I for update to authenticated using (sou_dono_da(conta_id)) with check (sou_dono_da(conta_id))', t || '_dono_editar', t);
    execute format('create policy %I on %I for delete to authenticated using (sou_dono_da(conta_id))', t || '_dono_excluir', t);
  end loop;
end $$;

-- formas de pagamento: todos veem as padrão; cada conta vê e mexe só nas suas
alter table formas_pagamento enable row level security;
create policy formas_ver on formas_pagamento for select to authenticated using (conta_id is null or sou_membro(conta_id));
create policy formas_membros on formas_pagamento for insert to authenticated with check (conta_id is not null and sou_membro(conta_id));
create policy formas_editar on formas_pagamento for update to authenticated using (conta_id is not null and sou_membro(conta_id)) with check (conta_id is not null and sou_membro(conta_id));
create policy formas_excluir on formas_pagamento for delete to authenticated using (conta_id is not null and sou_membro(conta_id));
create policy formas_admin on formas_pagamento for all to authenticated using (eh_admin()) with check (eh_admin());

-- o cliente final (anon) não lê tabela nenhuma: tudo passa pelas funções do script 007
-- (sem regra para anon = nada aparece)

-- =====================================================================
-- FOTOS (Supabase Storage): pasta "imagens", leitura pública,
-- cada conta grava só dentro da pasta com o id dela: imagens/<conta_id>/arquivo.jpg
-- =====================================================================
insert into storage.buckets (id, name, public) values ('imagens', 'imagens', true) on conflict (id) do nothing;

create policy imagens_gravar on storage.objects for insert to authenticated
  with check (bucket_id = 'imagens' and (eh_admin() or (storage.foldername(name))[1] = minha_conta()::text));
create policy imagens_alterar on storage.objects for update to authenticated
  using (bucket_id = 'imagens' and (eh_admin() or (storage.foldername(name))[1] = minha_conta()::text))
  with check (bucket_id = 'imagens' and (eh_admin() or (storage.foldername(name))[1] = minha_conta()::text));
create policy imagens_apagar on storage.objects for delete to authenticated
  using (bucket_id = 'imagens' and (eh_admin() or (storage.foldername(name))[1] = minha_conta()::text));

-- ---------- funções internas: ninguém chama direto pela API ----------
revoke all on function confere_conta() from public, anon, authenticated;
revoke all on function confere_tipos() from public, anon, authenticated;
revoke all on function protege_tabela_em_uso() from public, anon, authenticated;
revoke all on function preenche_slug_loja() from public, anon, authenticated;
revoke all on function loja_aberta(uuid, timestamptz) from public, anon;
revoke all on function sou_membro(uuid) from public, anon;
revoke all on function sou_dono_da(uuid) from public, anon;
grant execute on function loja_aberta(uuid, timestamptz) to authenticated;
grant execute on function sou_membro(uuid) to authenticated;     -- usada nas regras de acesso
grant execute on function sou_dono_da(uuid) to authenticated;
