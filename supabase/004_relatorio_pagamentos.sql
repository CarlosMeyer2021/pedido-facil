-- Pedido Fácil · 004 · Relatório de pagamentos do mês
-- Rode depois do 003. Não muda nenhuma tabela: só cria a função do relatório.
--
-- Uso (no SQL Editor ou pelo app):
--   select * from relatorio_pagamentos('2026-12-01');         -- dezembro de 2026
--   select * from relatorio_pagamentos();                     -- mês atual
--   select situacao_pagamento, count(*), sum(valor)
--     from relatorio_pagamentos() group by 1;                  -- totais
--
-- Uma linha por loja que paga mensalidade no mês (ativa, atrasada ou bloqueada),
-- mais qualquer loja que tenha cobrança lançada para o mês.
-- situacao_pagamento:
--   pago               cobrança marcada como paga
--   a_vencer           em aberto, vencimento ainda não chegou
--   vencido_tolerancia venceu, mas ainda está dentro dos dias de tolerância (loja funciona)
--   vencido_parado     venceu e passou da tolerância (loja parada por falta de pagamento)
--   sem_cobranca       a loja paga mensalidade, mas a cobrança do mês ainda não foi lançada
--   cancelada          cobrança do mês cancelada
-- A função respeita as regras de acesso: o administrador vê todos os clientes; o dono vê só as lojas dele.

create or replace function relatorio_pagamentos(p_mes date default current_date)
returns table (
  conta_id            uuid,
  conta               text,
  whatsapp            text,
  loja_id             uuid,
  loja_codigo         text,
  loja                text,
  situacao_loja       situacao_loja,
  valor               numeric,
  vencimento          date,
  pago_em             date,
  dias_tolerancia     int,
  data_corte          date,
  situacao_pagamento  text
)
language sql stable security invoker set search_path = public as $$
  with mes as (
    select date_trunc('month', coalesce(p_mes, current_date))::date as ini
  ), base as (
    select c.id as conta_id, c.nome as conta, c.whatsapp,
           l.id as loja_id, l.codigo as loja_codigo, l.nome_fantasia as loja, l.situacao as situacao_loja,
           b.id as cobranca_id, b.situacao as sit_cobranca, b.pago_em,
           coalesce(b.valor, l.mensalidade) as valor,
           coalesce(b.vencimento,
                    m.ini + (least(coalesce(c.dia_vencimento, 10),
                                   extract(day from (m.ini + interval '1 month' - interval '1 day'))::int) - 1)
           ) as vencimento,
           coalesce(l.dias_tolerancia, c.dias_tolerancia)::int as dias_tolerancia
    from mes m
    cross join lojas l
    join contas c on c.id = l.conta_id
    left join cobrancas b on b.loja_id = l.id and b.competencia = m.ini
    where b.id is not null
       or (l.situacao in ('ativa', 'atrasada', 'bloqueada') and c.situacao <> 'cancelado')
  )
  select conta_id, conta, whatsapp, loja_id, loja_codigo, loja, situacao_loja, valor, vencimento, pago_em,
         dias_tolerancia,
         vencimento + dias_tolerancia as data_corte,
         case
           when sit_cobranca = 'paga'              then 'pago'
           when sit_cobranca = 'cancelada'         then 'cancelada'
           when cobranca_id is null                then 'sem_cobranca'
           when current_date <= vencimento         then 'a_vencer'
           when current_date <= vencimento + dias_tolerancia then 'vencido_tolerancia'
           else 'vencido_parado'
         end as situacao_pagamento
  from base
  order by conta, loja_codigo;
$$;

revoke execute on function relatorio_pagamentos(date) from public, anon;
grant execute on function relatorio_pagamentos(date) to authenticated;
