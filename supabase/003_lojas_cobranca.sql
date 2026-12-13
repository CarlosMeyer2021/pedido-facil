-- =====================================================================
-- Pedido Fácil · 003 · Situação e cobrança por loja
-- 1) Tira o "limite de lojas do plano": cada loja é criada pelo administrador e ganha a sua licença.
-- 2) Cada loja tem a sua situação (dá para bloquear só uma loja que não pagou).
-- 3) A cobrança passa a ser por loja.
-- 4) Tolerância: passou o vencimento + os dias de tolerância (data de corte) sem pagar, a loja trava sozinha.
-- Rodar depois do 002. SQL Editor > New query > colar tudo > Run.
-- =====================================================================

drop view if exists vw_contas_resumo;
drop trigger if exists lojas_limite on lojas;
drop function if exists confere_limite_lojas();
alter table contas drop column if exists limite_lojas;

-- loja nova continua só pelo administrador
create or replace function bloqueia_loja_nova() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if eh_admin() or current_setting('pf.sistema', true) = '1' then return new; end if;
  raise exception 'Lojas novas são liberadas pelo Pedido Fácil, com uma licença.' using errcode = 'insufficient_privilege';
end $$;
create trigger lojas_so_admin_cria before insert on lojas
  for each row execute function bloqueia_loja_nova();

-- ---------- cobrança por loja ----------
alter table cobrancas add column loja_id uuid references lojas (id) on delete cascade;
alter table cobrancas drop constraint if exists cobrancas_conta_id_competencia_key;
alter table cobrancas add constraint cobrancas_loja_competencia_un unique (loja_id, competencia);
alter table cobrancas add constraint cobrancas_loja_obrigatoria check (loja_id is not null) not valid;  -- vale para as novas
create index cobrancas_loja_idx on cobrancas (loja_id);

-- a cobrança fica sempre na conta da própria loja
create or replace function cobranca_conta_da_loja() returns trigger language plpgsql as $$
begin
  if new.loja_id is not null then
    select conta_id into new.conta_id from lojas where id = new.loja_id;
  end if;
  return new;
end $$;
create trigger cobrancas_conta before insert or update of loja_id on cobrancas
  for each row execute function cobranca_conta_da_loja();

-- ---------- situação por loja ----------
create type situacao_loja as enum ('teste', 'ativa', 'atrasada', 'bloqueada', 'cancelada');
alter table lojas add column situacao situacao_loja not null default 'ativa';
update lojas set situacao = 'cancelada' where not ativa;   -- o antigo "ativa = falso" vira cancelada

-- o lojista não muda a situação da loja
create or replace function protege_situacao_loja() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if eh_admin() or current_setting('pf.sistema', true) = '1' then return new; end if;
  if new.situacao is distinct from old.situacao then
    raise exception 'Somente o Pedido Fácil altera a situação da loja.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
create trigger lojas_protege_situacao before update on lojas
  for each row execute function protege_situacao_loja();

-- ---------- tolerância e data de corte ----------
-- você controla: padrão do cliente (ex.: bom pagador 10 dias, quem sempre atrasa 0) e, se quiser, um valor só para a loja
alter table contas add column dias_tolerancia smallint not null default 5 check (dias_tolerancia between 0 and 60);
alter table lojas  add column dias_tolerancia smallint check (dias_tolerancia between 0 and 60);  -- vazio = usa o do cliente

-- o lojista não muda a própria tolerância
create or replace function protege_tolerancia_loja() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if eh_admin() or current_setting('pf.sistema', true) = '1' then return new; end if;
  if new.dias_tolerancia is distinct from old.dias_tolerancia then
    raise exception 'Somente o Pedido Fácil altera a tolerância.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
create trigger lojas_protege_tolerancia before update on lojas
  for each row execute function protege_tolerancia_loja();

-- data de corte da loja: vencimento da cobrança mais antiga em aberto + tolerância (da loja ou, se vazia, do cliente)
create or replace function data_corte(p_loja uuid) returns date
language sql stable security definer set search_path = public as $$
  select min(b.vencimento) + coalesce(l.dias_tolerancia, c.dias_tolerancia)
  from cobrancas b join lojas l on l.id = b.loja_id join contas c on c.id = l.conta_id
  where b.loja_id = p_loja and b.situacao in ('aberta', 'atrasada')
  group by l.dias_tolerancia, c.dias_tolerancia;
$$;

-- loja funcionando: licença ativada, loja e conta não suspensas e sem cobrança vencida além da tolerância.
-- Não precisa de rotina agendada: a conta é feita na hora, com a data do dia.
create or replace function loja_liberada(p_loja uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from lojas l join contas c on c.id = l.conta_id
    where l.id = p_loja and l.ativa and l.licenca_ativada_em is not null
      and l.situacao not in ('bloqueada', 'cancelada')
      and c.situacao not in ('bloqueado', 'cancelado')
      and coalesce(data_corte(l.id) >= current_date, true)
  );
$$;

-- motivo de a loja não estar funcionando (vazio = funcionando); o portal mostra isso para o lojista
create or replace function motivo_loja_parada(p_loja uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when c.situacao in ('bloqueado', 'cancelado') then 'Conta suspensa'
    when l.situacao = 'cancelada' or not l.ativa then 'Loja cancelada'
    when l.situacao = 'bloqueada' then 'Loja bloqueada'
    when l.licenca_ativada_em is null then 'Licença não ativada'
    when data_corte(l.id) < current_date then 'Mensalidade em atraso desde ' || to_char(data_corte(l.id), 'DD/MM/YYYY')
    else ''
  end
  from lojas l join contas c on c.id = l.conta_id where l.id = p_loja;
$$;

-- lojas da conta que estão paradas, com o motivo (o lojista vê o aviso, mas não usa a loja)
create or replace function minhas_lojas_paradas()
returns table (loja_id uuid, codigo text, nome_fantasia text, motivo text, data_corte date)
language sql stable security definer set search_path = public as $$
  select l.id, l.codigo, l.nome_fantasia, motivo_loja_parada(l.id), data_corte(l.id)
  from lojas l
  where l.conta_id = (select u.conta_id from usuarios u where u.id = auth.uid())
    and l.licenca_ativada_em is not null
    and motivo_loja_parada(l.id) <> '';
$$;
revoke all on function minhas_lojas_paradas() from public, anon;
grant execute on function minhas_lojas_paradas() to authenticated;

drop policy if exists lojas_ver on lojas;
create policy lojas_ver on lojas for select to authenticated
  using (conta_id = minha_conta() and loja_liberada(id));
drop policy if exists lojas_dono_editar on lojas;
create policy lojas_dono_editar on lojas for update to authenticated
  using (sou_dono() and conta_id = minha_conta() and loja_liberada(id))
  with check (sou_dono() and conta_id = minha_conta());

-- ativar licença: recusa loja bloqueada, cancelada ou com mensalidade além da tolerância
create or replace function ativar_licenca(p_licenca text)
returns table (loja_id uuid, conta_id uuid, nome_fantasia text)
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_loja lojas%rowtype;
  v_sit situacao_conta;
  v_minha uuid;
begin
  if v_uid is null then
    raise exception 'Faça login antes de ativar a licença.' using errcode = 'insufficient_privilege';
  end if;
  select * into v_loja from lojas where licenca = upper(regexp_replace(trim(p_licenca), '\s', '', 'g'));
  if not found then
    raise exception 'Licença não encontrada. Confira o que foi digitado.' using errcode = 'no_data_found';
  end if;
  select situacao into v_sit from contas where id = v_loja.conta_id;
  if v_sit in ('bloqueado', 'cancelado') or not v_loja.ativa or v_loja.situacao in ('bloqueada', 'cancelada')
     or coalesce(data_corte(v_loja.id) < current_date, false) then
    raise exception 'Esta licença está suspensa. Fale com o Pedido Fácil.' using errcode = 'insufficient_privilege';
  end if;
  select u.conta_id into v_minha from usuarios u where u.id = v_uid;
  if found and v_minha is distinct from v_loja.conta_id then
    raise exception 'Seu usuário já está ligado a outra empresa.' using errcode = 'insufficient_privilege';
  end if;
  if not found then
    insert into usuarios (id, conta_id, papel) values (v_uid, v_loja.conta_id, 'dono');
  end if;
  perform set_config('pf.sistema', '1', true);
  update lojas set licenca_ativada_em = coalesce(licenca_ativada_em, now()),
                   licenca_ativada_por = coalesce(licenca_ativada_por, v_uid)
  where id = v_loja.id;
  perform set_config('pf.sistema', '', true);
  return query select v_loja.id, v_loja.conta_id, v_loja.nome_fantasia;
end $$;
revoke all on function ativar_licenca(text) from public, anon;
grant execute on function ativar_licenca(text) to authenticated;

-- segurança extra: nenhuma ativação de loja bloqueada ou cancelada, venha de onde vier
create or replace function confere_loja_para_ativar() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.licenca_ativada_em is not null and old.licenca_ativada_em is null and new.situacao in ('bloqueada', 'cancelada') then
    raise exception 'Esta loja está suspensa. Fale com o Pedido Fácil.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
create trigger lojas_confere_ativacao before update of licenca_ativada_em on lojas
  for each row execute function confere_loja_para_ativar();

-- resumo por loja para o administrador
create view vw_lojas_resumo with (security_invoker = on) as
select
  l.id, l.conta_id, c.nome as conta, l.codigo, l.nome_fantasia, l.situacao, l.mensalidade,
  l.licenca, l.licenca_ativada_em,
  loja_liberada(l.id) as funcionando,
  motivo_loja_parada(l.id) as motivo,
  coalesce(l.dias_tolerancia, c.dias_tolerancia) as dias_tolerancia,
  data_corte(l.id) as data_corte,
  (select max(b.competencia) from cobrancas b where b.loja_id = l.id and b.situacao = 'paga') as ultimo_mes_pago,
  (select count(*) from cobrancas b where b.loja_id = l.id and (b.situacao = 'atrasada' or (b.situacao = 'aberta' and b.vencimento < current_date))) as cobrancas_em_atraso
from lojas l join contas c on c.id = l.conta_id;

-- resumo do administrador por cliente: quantidade de lojas, licenças e valores
create view vw_contas_resumo with (security_invoker = on) as
select
  c.id, c.nome, c.documento, c.responsavel, c.whatsapp, c.email, c.situacao,
  c.cliente_desde, c.dia_vencimento, c.dias_tolerancia,
  count(l.id)                                                                as lojas,
  count(l.id) filter (where l.situacao in ('ativa', 'teste', 'atrasada'))    as lojas_em_uso,
  count(l.id) filter (where l.situacao = 'atrasada')                         as lojas_atrasadas,
  count(l.id) filter (where l.situacao = 'bloqueada')                        as lojas_bloqueadas,
  count(l.id) filter (where l.licenca_ativada_em is not null and not loja_liberada(l.id)) as lojas_paradas,
  count(l.id) filter (where l.licenca_ativada_em is not null)                as licencas_ativadas,
  coalesce(sum(l.mensalidade) filter (where l.situacao in ('ativa', 'atrasada')), 0) as mensal_total
from contas c
left join lojas l on l.conta_id = c.id
group by c.id;
