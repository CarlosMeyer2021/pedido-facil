-- =====================================================================
-- Pedido Fácil · 017 · Tela Clientes do portal
-- Rode depois do 016.
--
-- Resumo de cada cliente (reconhecido pelo telefone) para a loja acertar descontos e promoções:
-- quantos pedidos fez, quanto gastou, ticket médio, último pedido, onde compra (mesa, viagem, delivery),
-- o que mais pede e se aceitou receber promoções.
-- Só leitura: não grava nem altera nada. Roda com o acesso de quem está logado (cada lojista vê só os seus clientes).
-- =====================================================================

create index if not exists pedido_itens_pedido_idx on pedido_itens (pedido_id);

-- p_loja nulo = todas as lojas da conta; p_de/p_ate nulos = todo o período.
-- Pedido cancelado não conta; item cancelado também não.
create or replace function clientes_resumo(p_loja uuid default null, p_de timestamptz default null, p_ate timestamptz default null)
returns jsonb
language sql stable set search_path = public as $$
  with peds as (
    select p.id, p.cliente_id, p.total, p.criado_em, coalesce(p.tipo_venda, case when p.canal = 'delivery' then 'delivery' else 'mesa' end) as tipo
    from pedidos p
    where p.cliente_id is not null and p.situacao <> 'cancelado'
      and (p_loja is null or p.loja_id = p_loja)
      and (p_de is null or p.criado_em >= p_de)
      and (p_ate is null or p.criado_em < p_ate)
  ),
  resumo as (
    select cliente_id, count(*) as pedidos, sum(total) as total, max(criado_em) as ultimo, min(criado_em) as primeiro,
           count(*) filter (where tipo = 'mesa') as mesa, count(*) filter (where tipo = 'viagem') as viagem,
           count(*) filter (where tipo = 'delivery') as delivery
    from peds group by cliente_id
  ),
  prods as (
    select pd.cliente_id, i.nome, sum(i.quantidade) as qtd,
           row_number() over (partition by pd.cliente_id order by sum(i.quantidade) desc, i.nome) as pos
    from peds pd join pedido_itens i on i.pedido_id = pd.id
    where i.item_pai_id is null and i.cancelado_em is null
    group by pd.cliente_id, i.nome
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'nome', c.nome, 'telefone', c.telefone,
      'promo', c.aceita_promocoes, 'promo_em', c.promocoes_em,
      'pedidos', r.pedidos, 'total', r.total, 'ticket', round(r.total / r.pedidos, 2),
      'ultimo', r.ultimo, 'primeiro', r.primeiro,
      'mesa', r.mesa, 'viagem', r.viagem, 'delivery', r.delivery,
      'produtos', coalesce((select jsonb_agg(jsonb_build_object('nome', x.nome, 'qtd', x.qtd) order by x.pos)
                            from prods x where x.cliente_id = c.id and x.pos <= 10), '[]'::jsonb)
    ) order by r.total desc), '[]'::jsonb)
  from resumo r join clientes c on c.id = r.cliente_id;
$$;
revoke all on function clientes_resumo(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function clientes_resumo(uuid, timestamptz, timestamptz) to authenticated;
