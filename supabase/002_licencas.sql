-- =====================================================================
-- Pedido Fácil · 002 · Licenças
-- Cada loja tem uma licença (ex.: PF-7K3M-Q9TX-2HWD) gerada pelo administrador.
-- O lojista faz login e digita a licença; sem licença válida, não usa o portal.
-- Rodar depois do 001. SQL Editor > New query > colar tudo > Run.
-- =====================================================================

-- ---------- gerador de licença ----------
-- 12 caracteres de um alfabeto sem letras/números parecidos (sem 0, O, 1, I, L), a partir de bytes aleatórios fortes
create or replace function gerar_licenca() returns text
language plpgsql volatile as $$
declare
  alfabeto constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  bytes bytea := uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid());
  s text := '';
  i int;
begin
  for i in 0..11 loop
    s := s || substr(alfabeto, (get_byte(bytes, i) % length(alfabeto)) + 1, 1);
  end loop;
  return 'PF-' || substr(s, 1, 4) || '-' || substr(s, 5, 4) || '-' || substr(s, 9, 4);
end $$;

-- ---------- licença na loja ----------
alter table lojas add column licenca text;
update lojas set licenca = gerar_licenca() where licenca is null;
alter table lojas alter column licenca set not null;
alter table lojas alter column licenca set default gerar_licenca();
alter table lojas add constraint lojas_licenca_un unique (licenca);
alter table lojas add column licenca_ativada_em timestamptz;
alter table lojas add column licenca_ativada_por uuid references auth.users (id) on delete set null;

-- ---------- conta bloqueada ou cancelada perde o acesso ----------
-- minha_conta() deixa de devolver a conta, e todas as regras de acesso (RLS) passam a esconder tudo
create or replace function minha_conta() returns uuid
language sql stable security definer set search_path = public as $$
  select u.conta_id
  from usuarios u
  join contas c on c.id = u.conta_id
  where u.id = auth.uid() and c.situacao not in ('bloqueado', 'cancelado');
$$;

-- ---------- lojas passam a ser criadas só pelo administrador (cada uma com sua licença) ----------
drop policy if exists lojas_dono_inserir on lojas;
drop policy if exists lojas_dono_excluir on lojas;

-- o lojista não muda licença, mensalidade nem conta da loja
create or replace function protege_campos_loja() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- eh_admin(): você; pf.sistema: alteração feita por uma função do próprio sistema (ex.: ativar_licenca)
  if eh_admin() or current_setting('pf.sistema', true) = '1' then return new; end if;
  if tg_op = 'INSERT' then
    raise exception 'Lojas novas são liberadas pelo Pedido Fácil, com uma licença.' using errcode = 'insufficient_privilege';
  end if;
  if new.mensalidade is distinct from old.mensalidade
     or new.conta_id is distinct from old.conta_id
     or new.licenca is distinct from old.licenca
     or new.licenca_ativada_em is distinct from old.licenca_ativada_em
     or new.licenca_ativada_por is distinct from old.licenca_ativada_por then
    raise exception 'Somente o Pedido Fácil altera licença, mensalidade ou conta da loja.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

-- ---------- ativar licença (o lojista chama depois do login) ----------
-- liga o usuário à conta da loja (como dono) e marca a licença como ativada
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
  if v_sit in ('bloqueado', 'cancelado') then
    raise exception 'Esta licença está suspensa. Fale com o Pedido Fácil.' using errcode = 'insufficient_privilege';
  end if;
  if not v_loja.ativa then
    raise exception 'Esta loja está desativada. Fale com o Pedido Fácil.' using errcode = 'insufficient_privilege';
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

-- ---------- situação do acesso (o portal chama logo depois do login) ----------
-- precisa_licenca: usuário ainda não ativou nenhuma licença
-- bloqueado: conta suspensa ou cancelada
-- liberado: pode usar o portal
create or replace function meu_acesso()
returns table (situacao text, conta_id uuid, conta_nome text, papel papel_usuario)
language sql stable security definer set search_path = public as $$
  select
    case
      when u.id is null then 'precisa_licenca'
      when u.papel = 'admin' then 'liberado'
      when c.situacao in ('bloqueado', 'cancelado') then 'bloqueado'
      else 'liberado'
    end,
    c.id, c.nome, u.papel
  from (select auth.uid() as uid) me
  left join usuarios u on u.id = me.uid
  left join contas c on c.id = u.conta_id
  where me.uid is not null;
$$;
revoke all on function meu_acesso() from public, anon;
grant execute on function meu_acesso() to authenticated;

-- ---------- nova licença (administrador): invalida a antiga ----------
create or replace function nova_licenca(p_loja uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  if not eh_admin() then
    raise exception 'Somente o administrador gera licenças.' using errcode = 'insufficient_privilege';
  end if;
  v := gerar_licenca();
  update lojas set licenca = v, licenca_ativada_em = null, licenca_ativada_por = null where id = p_loja;
  if not found then raise exception 'Loja não encontrada.'; end if;
  return v;
end $$;
revoke all on function nova_licenca(uuid) from public, anon;
grant execute on function nova_licenca(uuid) to authenticated;

-- resumo do administrador com licenças ativadas
drop view if exists vw_contas_resumo;
create view vw_contas_resumo with (security_invoker = on) as
select
  c.id, c.nome, c.documento, c.responsavel, c.whatsapp, c.email, c.situacao,
  c.cliente_desde, c.dia_vencimento, c.limite_lojas,
  count(l.id) filter (where l.ativa)                                     as lojas_ativas,
  count(l.id) filter (where l.ativa and l.licenca_ativada_em is not null) as licencas_ativadas,
  coalesce(sum(l.mensalidade) filter (where l.ativa), 0)                 as mensal_total,
  count(l.id) filter (where l.ativa) > c.limite_lojas                    as acima_do_plano
from contas c
left join lojas l on l.conta_id = c.id
group by c.id;

-- ---------- loja só funciona com licença ativada ----------
-- sem licença ativada (ou loja/conta suspensa): não aparece no portal do lojista e o cardápio não aceita pedidos.
-- O cardápio público e os pedidos (próximos scripts) usam loja_liberada() nas regras de acesso.
create or replace function loja_liberada(p_loja uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from lojas l join contas c on c.id = l.conta_id
    where l.id = p_loja and l.ativa and l.licenca_ativada_em is not null
      and c.situacao not in ('bloqueado', 'cancelado')
  );
$$;
grant execute on function loja_liberada(uuid) to anon, authenticated;

-- o lojista só enxerga e edita as lojas com licença ativada
drop policy if exists lojas_ver on lojas;
create policy lojas_ver on lojas for select to authenticated
  using (conta_id = minha_conta() and licenca_ativada_em is not null);
drop policy if exists lojas_dono_editar on lojas;
create policy lojas_dono_editar on lojas for update to authenticated
  using (sou_dono() and conta_id = minha_conta() and licenca_ativada_em is not null)
  with check (sou_dono() and conta_id = minha_conta());

-- loja nova só pelo administrador: a mensagem certa aparece antes da conferência do plano
create or replace function confere_limite_lojas() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  limite integer;
  atuais integer;
begin
  if eh_admin() or current_setting('pf.sistema', true) = '1' then return new; end if;
  if tg_op = 'INSERT' then
    raise exception 'Lojas novas são liberadas pelo Pedido Fácil, com uma licença.' using errcode = 'insufficient_privilege';
  end if;
  if new.conta_id is distinct from minha_conta() then
    raise exception 'Sem permissão para esta conta.' using errcode = 'insufficient_privilege';
  end if;
  select limite_lojas into limite from contas where id = new.conta_id;
  select count(*) into atuais from lojas where conta_id = new.conta_id and ativa and id <> new.id;
  if new.ativa and atuais >= limite then
    raise exception 'Seu plano permite % loja(s). Fale com o Pedido Fácil para aumentar.', limite using errcode = 'check_violation';
  end if;
  return new;
end $$;
