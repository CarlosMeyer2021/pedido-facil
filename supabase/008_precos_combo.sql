-- =====================================================================
-- Pedido Fácil · 008 · Preço dos itens do combo em cada tabela de preço
-- Rode depois do 007.
--
-- Na tela "Tabelas de preço", cada combo abre e mostra os itens de cada etapa;
-- o lojista define o preço de cada item naquela tabela (loja e delivery).
-- Preço de um item do combo, nesta ordem:
--   1) o preço dele no combo, nesta tabela (delivery vazio usa o da loja)
--   2) o preço promocional marcado no cadastro do combo
--   3) o preço do próprio produto na tabela
-- =====================================================================

create table combo_precos (
  conta_id        uuid not null default minha_conta() references contas (id) on delete cascade,
  tabela_id       uuid not null references tabelas_preco (id) on delete cascade,
  opcao_id        uuid not null references combo_opcoes (id) on delete cascade,
  preco_loja      numeric(10, 2) check (preco_loja >= 0),
  preco_delivery  numeric(10, 2) check (preco_delivery >= 0),
  primary key (tabela_id, opcao_id)
);
create index combo_precos_opcao_idx on combo_precos (opcao_id);

create trigger combo_precos_conta before insert or update on combo_precos
  for each row execute function confere_conta('tabela_id', 'tabelas_preco', 'opcao_id', 'combo_opcoes');

alter table combo_precos enable row level security;
create policy combo_precos_membros on combo_precos for all to authenticated
  using (sou_membro(conta_id)) with check (sou_membro(conta_id));

-- preço do item do combo (usado pelo cardápio e pelo pedido)
create or replace function opcao_preco(p_opcao uuid, p_tabela uuid, p_canal canal_venda) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select case when p_canal = 'delivery' then coalesce(nullif(cp.preco_delivery, 0), nullif(cp.preco_loja, 0))
                 else nullif(cp.preco_loja, 0) end
     from combo_precos cp where cp.tabela_id = p_tabela and cp.opcao_id = p_opcao),
    o.preco_promocional,
    preco_produto(p_tabela, o.produto_id, p_canal))
  from combo_opcoes o where o.id = p_opcao;
$$;
revoke all on function opcao_preco(uuid, uuid, canal_venda) from public, anon;
grant execute on function opcao_preco(uuid, uuid, canal_venda) to authenticated;
