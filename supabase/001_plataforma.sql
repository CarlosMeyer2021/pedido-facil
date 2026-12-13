-- =====================================================================
-- Pedido Fácil · 001 · Plataforma (área do administrador)
-- Contas (clientes do Pedido Fácil), usuários, lojas e cobranças.
-- Rodar no Supabase: SQL Editor > New query > colar tudo > Run.
-- =====================================================================

-- ---------- tipos ----------
create type situacao_conta as enum ('teste', 'ativo', 'atrasado', 'bloqueado', 'cancelado');
create type papel_usuario as enum ('admin', 'dono', 'funcionario');
create type situacao_cobranca as enum ('aberta', 'paga', 'atrasada', 'cancelada');

-- ---------- contas: cada cliente que assina o Pedido Fácil ----------
create table contas (
  id              uuid primary key default gen_random_uuid(),
  nome            text not null check (length(trim(nome)) > 0),
  documento       text,                      -- CNPJ ou CPF, só números
  responsavel     text,
  whatsapp        text not null,             -- só números, com DDD
  email           text,                      -- e-mail de login do dono
  situacao        situacao_conta not null default 'teste',
  cliente_desde   date not null default current_date,
  dia_vencimento  smallint check (dia_vencimento between 1 and 31),
  limite_lojas    integer not null default 1 check (limite_lojas >= 1),
  observacoes     text,
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now()
);
create unique index contas_documento_un on contas (documento) where documento is not null and documento <> '';

-- ---------- usuários: liga o login (auth.users) a uma conta ----------
-- admin: você, sem conta (vê tudo). dono e funcionario: pertencem a uma conta.
create table usuarios (
  id         uuid primary key references auth.users (id) on delete cascade,
  conta_id   uuid references contas (id) on delete cascade,
  papel      papel_usuario not null default 'dono',
  nome       text,
  criado_em  timestamptz not null default now(),
  constraint usuario_conta_ok check ((papel = 'admin' and conta_id is null) or (papel <> 'admin' and conta_id is not null))
);
create index usuarios_conta_idx on usuarios (conta_id);

-- ---------- lojas ----------
create table lojas (
  id              uuid primary key default gen_random_uuid(),
  conta_id        uuid not null references contas (id) on delete cascade,
  codigo          text not null check (codigo ~ '^[A-Z0-9-]{1,10}$'),  -- escolhido pelo lojista, ex.: 001, SUL-02
  nome_fantasia   text not null,             -- o que o cliente final vê
  razao_social    text not null,             -- nome oficial
  cnpj            text,
  whatsapp        text not null,             -- recebe os pedidos
  endereco        text,
  numero          text,
  bairro          text,
  cidade_uf       text,
  horario         text,
  logo_url        text,                      -- arquivo no Storage
  mensalidade     numeric(10, 2) not null default 0 check (mensalidade >= 0),
  ativa           boolean not null default true,
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now(),
  unique (conta_id, codigo)
);
create index lojas_conta_idx on lojas (conta_id);

-- ---------- cobranças: uma por conta por mês ----------
create table cobrancas (
  id           uuid primary key default gen_random_uuid(),
  conta_id     uuid not null references contas (id) on delete cascade,
  competencia  date not null check (extract(day from competencia) = 1),  -- primeiro dia do mês
  valor        numeric(10, 2) not null check (valor >= 0),
  vencimento   date not null,
  pago_em      date,
  situacao     situacao_cobranca not null default 'aberta',
  observacoes  text,
  criado_em    timestamptz not null default now(),
  unique (conta_id, competencia)
);
create index cobrancas_conta_idx on cobrancas (conta_id);

-- ---------- funções de apoio às regras ----------
-- security definer: leem a tabela usuarios sem passar pelas próprias regras (evita laço)
create or replace function eh_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from usuarios where id = auth.uid() and papel = 'admin');
$$;

create or replace function minha_conta() returns uuid
language sql stable security definer set search_path = public as $$
  select conta_id from usuarios where id = auth.uid();
$$;

create or replace function sou_dono() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from usuarios where id = auth.uid() and papel = 'dono');
$$;

-- ---------- atualizado_em automático ----------
create or replace function marca_atualizado() returns trigger language plpgsql as $$
begin
  new.atualizado_em := now();
  return new;
end $$;
create trigger contas_atualizado before update on contas for each row execute function marca_atualizado();
create trigger lojas_atualizado before update on lojas for each row execute function marca_atualizado();

-- ---------- limite de lojas pelo plano ----------
-- o lojista não passa do limite; o administrador pode (e vê o aviso "acima do plano")
create or replace function confere_limite_lojas() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  limite integer;
  atuais integer;
begin
  if eh_admin() then return new; end if;
  if new.conta_id is distinct from minha_conta() then
    raise exception 'Sem permissão para esta conta.' using errcode = 'insufficient_privilege';
  end if;
  select limite_lojas into limite from contas where id = new.conta_id;
  select count(*) into atuais from lojas where conta_id = new.conta_id and ativa and id <> new.id;
  if new.ativa and atuais >= limite then
    raise exception 'Seu plano permite % loja(s). Fale com o Pedido Fácil para aumentar.', limite
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger lojas_limite before insert or update of ativa, conta_id on lojas
  for each row execute function confere_limite_lojas();

-- o lojista não muda a própria mensalidade nem troca a loja de conta
create or replace function protege_campos_loja() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if eh_admin() then return new; end if;
  if tg_op = 'INSERT' then
    new.mensalidade := 0;   -- quem define o valor é o administrador
  elsif new.mensalidade is distinct from old.mensalidade or new.conta_id is distinct from old.conta_id then
    raise exception 'Somente o Pedido Fácil altera a mensalidade ou a conta da loja.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
create trigger lojas_protege before insert or update on lojas
  for each row execute function protege_campos_loja();

-- ---------- regras de acesso (RLS) ----------
alter table contas    enable row level security;
alter table usuarios  enable row level security;
alter table lojas     enable row level security;
alter table cobrancas enable row level security;

-- contas: admin faz tudo; o lojista só vê a própria conta
create policy contas_admin on contas for all to authenticated using (eh_admin()) with check (eh_admin());
create policy contas_ver_propria on contas for select to authenticated using (id = minha_conta());

-- usuarios: admin faz tudo; cada um vê o próprio registro e o dono vê os da sua conta
create policy usuarios_admin on usuarios for all to authenticated using (eh_admin()) with check (eh_admin());
create policy usuarios_ver on usuarios for select to authenticated
  using (id = auth.uid() or (sou_dono() and conta_id = minha_conta()));

-- lojas: admin faz tudo; quem é da conta vê; o dono cadastra, edita e exclui as da sua conta
create policy lojas_admin on lojas for all to authenticated using (eh_admin()) with check (eh_admin());
create policy lojas_ver on lojas for select to authenticated using (conta_id = minha_conta());
create policy lojas_dono_inserir on lojas for insert to authenticated with check (sou_dono() and conta_id = minha_conta());
create policy lojas_dono_editar on lojas for update to authenticated
  using (sou_dono() and conta_id = minha_conta()) with check (sou_dono() and conta_id = minha_conta());
create policy lojas_dono_excluir on lojas for delete to authenticated using (sou_dono() and conta_id = minha_conta());

-- cobranças: admin faz tudo; o dono só vê as da sua conta
create policy cobrancas_admin on cobrancas for all to authenticated using (eh_admin()) with check (eh_admin());
create policy cobrancas_dono_ver on cobrancas for select to authenticated using (sou_dono() and conta_id = minha_conta());

-- ---------- resumo para o painel do administrador ----------
-- security_invoker: a view respeita as regras acima (lojista só enxerga a própria linha)
create view vw_contas_resumo with (security_invoker = on) as
select
  c.id, c.nome, c.documento, c.responsavel, c.whatsapp, c.email, c.situacao,
  c.cliente_desde, c.dia_vencimento, c.limite_lojas,
  count(l.id) filter (where l.ativa)                              as lojas_ativas,
  coalesce(sum(l.mensalidade) filter (where l.ativa), 0)          as mensal_total,
  count(l.id) filter (where l.ativa) > c.limite_lojas             as acima_do_plano
from contas c
left join lojas l on l.conta_id = c.id
group by c.id;

-- =====================================================================
-- DEPOIS DE RODAR: tornar você administrador
-- 1) Authentication > Users > Add user: crie o seu usuário (e-mail e senha).
-- 2) Copie o UID dele e rode (troque o UID):
--    insert into usuarios (id, papel, nome) values ('COLE-O-UID-AQUI', 'admin', 'Carlos');
-- =====================================================================
