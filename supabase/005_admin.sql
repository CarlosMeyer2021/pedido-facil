-- =====================================================================
-- Pedido Fácil · 005 · Área do administrador
-- Rode depois do 004.
--  - Seus dados de pagamento (Pix) guardados no banco, não só no navegador
--  - Lançar as cobranças do mês de uma vez e marcar como paga (igual à tela "Pagamentos")
-- =====================================================================

-- ---------- configuração da plataforma (uma linha só) ----------
create table plataforma_config (
  id                  boolean primary key default true check (id),   -- garante uma linha só
  mensagem_pagamento  text,          -- o texto que vai na cobrança (ex.: "Pix (CNPJ): 00.000.000/0001-00 · Carlos Meyer")
  pix_chave           text,
  pix_nome            text,
  pix_cidade          text,
  whatsapp_suporte    text,          -- só números, com DDD
  atualizado_em       timestamptz not null default now()
);
insert into plataforma_config (id) values (true) on conflict do nothing;
create trigger plataforma_config_atualizado before update on plataforma_config
  for each row execute function marca_atualizado();

alter table plataforma_config enable row level security;
create policy plataforma_config_admin on plataforma_config for all to authenticated
  using (eh_admin()) with check (eh_admin());

-- o dono da loja lê só como pagar a mensalidade (para mostrar no portal, se quisermos)
create or replace function como_pagar_mensalidade()
returns table (mensagem_pagamento text, pix_chave text, pix_nome text, pix_cidade text, whatsapp_suporte text)
language sql stable security definer set search_path = public as $$
  select mensagem_pagamento, pix_chave, pix_nome, pix_cidade, whatsapp_suporte
  from plataforma_config
  where minha_conta() is not null or eh_admin();
$$;
revoke all on function como_pagar_mensalidade() from public, anon;
grant execute on function como_pagar_mensalidade() to authenticated;

-- ---------- lançar as cobranças do mês ----------
-- Cria uma cobrança para cada loja ativa, atrasada ou bloqueada que ainda não tem cobrança no mês.
-- Vencimento: dia de vencimento do cliente (mês curto usa o último dia; sem dia, dia 10).
-- Pode rodar quantas vezes quiser: não duplica. Devolve quantas criou.
create or replace function lancar_cobrancas_mes(p_mes date default current_date) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_ini date := date_trunc('month', p_mes)::date;
  v_n   integer;
begin
  if not eh_admin() then
    raise exception 'Somente o administrador lança cobranças.' using errcode = 'insufficient_privilege';
  end if;
  insert into cobrancas (conta_id, loja_id, competencia, valor, vencimento)
  select l.conta_id, l.id, v_ini, l.mensalidade,
         v_ini + (least(coalesce(c.dia_vencimento, 10),
                        extract(day from (v_ini + interval '1 month' - interval '1 day'))::int) - 1)
  from lojas l join contas c on c.id = l.conta_id
  where l.situacao in ('ativa', 'atrasada', 'bloqueada')
    and c.situacao not in ('teste', 'cancelado')
    and c.cliente_desde <= (v_ini + interval '1 month' - interval '1 day')::date
    and not exists (select 1 from cobrancas b where b.loja_id = l.id and b.competencia = v_ini);
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function lancar_cobrancas_mes(date) from public, anon;
grant execute on function lancar_cobrancas_mes(date) to authenticated;

-- ---------- marcar a mensalidade de uma loja como paga (ou desfazer) ----------
-- Se a cobrança do mês ainda não existe, cria já paga. Loja "atrasada" volta para "ativa".
-- p_desbloquear: true também tira a loja de "bloqueada".
create or replace function marcar_mensalidade_paga(
  p_loja uuid, p_mes date default current_date, p_pago_em date default current_date, p_desbloquear boolean default false
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_ini date := date_trunc('month', p_mes)::date;
  l     lojas;
  v_dia int;
begin
  if not eh_admin() then
    raise exception 'Somente o administrador marca pagamentos.' using errcode = 'insufficient_privilege';
  end if;
  select * into l from lojas where id = p_loja;
  if not found then raise exception 'Loja não encontrada.'; end if;
  select dia_vencimento into v_dia from contas where id = l.conta_id;

  insert into cobrancas (conta_id, loja_id, competencia, valor, vencimento, situacao, pago_em)
  values (l.conta_id, l.id, v_ini, l.mensalidade,
          v_ini + (least(coalesce(v_dia, 10), extract(day from (v_ini + interval '1 month' - interval '1 day'))::int) - 1),
          'paga', coalesce(p_pago_em, current_date))
  on conflict (loja_id, competencia) do update set situacao = 'paga', pago_em = excluded.pago_em;

  if l.situacao = 'atrasada' or (l.situacao = 'bloqueada' and p_desbloquear) then
    update lojas set situacao = 'ativa' where id = l.id;
  end if;
end $$;
revoke all on function marcar_mensalidade_paga(uuid, date, date, boolean) from public, anon;
grant execute on function marcar_mensalidade_paga(uuid, date, date, boolean) to authenticated;

create or replace function desfazer_mensalidade_paga(p_loja uuid, p_mes date) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not eh_admin() then
    raise exception 'Somente o administrador marca pagamentos.' using errcode = 'insufficient_privilege';
  end if;
  update cobrancas set situacao = 'aberta', pago_em = null
  where loja_id = p_loja and competencia = date_trunc('month', p_mes)::date;
end $$;
revoke all on function desfazer_mensalidade_paga(uuid, date) from public, anon;
grant execute on function desfazer_mensalidade_paga(uuid, date) to authenticated;
