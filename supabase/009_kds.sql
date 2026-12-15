-- =====================================================================
-- Pedido Fácil · 009 · Painel da cozinha (KDS) e como a loja recebe os pedidos
-- Rode depois do 008.
--
-- Cada loja escolhe receber os pedidos pelo WhatsApp, pelo painel da cozinha ou pelos dois.
-- O painel abre por um link próprio, como os links de delivery e mesa:
--   https://<app>.vercel.app/k/<link-da-loja>?chave=<chave-secreta>
-- A chave secreta protege os pedidos (nome, telefone e endereço dos clientes).
-- O dono gera uma chave nova no portal quando quiser; a antiga para de funcionar na hora.
-- =====================================================================

alter table lojas
  add column receber_whatsapp  boolean not null default true,
  add column receber_kds       boolean not null default false,
  add column kds_chave         text not null default replace(gen_random_uuid()::text, '-', '');

alter table lojas add constraint lojas_recebe_algum check (receber_whatsapp or receber_kds);
alter table lojas add constraint lojas_kds_chave_formato check (kds_chave ~ '^[a-f0-9]{24,64}$');

-- como a loja recebe os pedidos (o cardápio usa para mostrar ou não o botão do WhatsApp)
create or replace function loja_recebe(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('whatsapp', l.receber_whatsapp, 'kds', l.receber_kds)
  from lojas l where l.slug = lower(trim(p_slug)) and loja_liberada(l.id);
$$;
revoke all on function loja_recebe(text) from public;
grant execute on function loja_recebe(text) to anon, authenticated;

-- confere link + chave do painel; devolve a loja ou nada
create or replace function kds_loja(p_slug text, p_chave text) returns lojas
language sql stable security definer set search_path = public as $$
  select l.* from lojas l
  where l.slug = lower(trim(p_slug)) and l.kds_chave = lower(trim(p_chave))
    and l.receber_kds and loja_liberada(l.id);
$$;
revoke all on function kds_loja(text, text) from public, anon, authenticated;

-- pedidos do painel: os que ainda estão na cozinha (novo, confirmado, em preparo, pronto) das últimas 24 horas
create or replace function kds_pedidos(p_slug text, p_chave text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l lojas;
begin
  l := kds_loja(p_slug, p_chave);
  if l.id is null then
    return jsonb_build_object('ok', false, 'motivo', 'Link do painel inválido ou painel desligado. Peça o link atualizado ao dono da loja.');
  end if;
  return jsonb_build_object(
    'ok', true,
    'loja', jsonb_build_object('nome', l.nome_fantasia, 'codigo', l.codigo, 'logo_url', l.logo_url),
    'agora', now(),
    'pedidos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'numero', p.numero, 'canal', p.canal, 'mesa', p.mesa, 'situacao', p.situacao,
        'criado_em', p.criado_em, 'cliente', p.cliente_nome, 'bairro', p.bairro,
        'observacoes', p.observacoes, 'pagamento', p.forma_pagamento_nome, 'total', p.total,
        'itens', coalesce((
          select jsonb_agg(jsonb_build_object(
            'nome', i.nome, 'quantidade', i.quantidade, 'sem', to_jsonb(i.sem), 'escolhas', i.escolhas,
            'observacao', i.observacao,
            'sugestoes', coalesce((select jsonb_agg(jsonb_build_object('nome', s.nome, 'itens', to_jsonb(s.itens_sugestao)) order by s.ordem)
                                   from pedido_itens s where s.item_pai_id = i.id), '[]'::jsonb))
            order by i.ordem)
          from pedido_itens i where i.pedido_id = p.id and i.item_pai_id is null), '[]'::jsonb))
        order by p.criado_em)
      from pedidos p
      where p.loja_id = l.id and p.situacao in ('novo', 'confirmado', 'em_preparo', 'pronto')
        and p.criado_em > now() - interval '24 hours'), '[]'::jsonb));
end $$;
revoke all on function kds_pedidos(text, text) from public;
grant execute on function kds_pedidos(text, text) to anon, authenticated;

-- painel muda a situação: em preparo, pronto, saiu para entrega, concluído ou cancelado
create or replace function kds_situacao(p_slug text, p_chave text, p_pedido uuid, p_situacao situacao_pedido) returns void
language plpgsql security definer set search_path = public as $$
declare l lojas;
begin
  l := kds_loja(p_slug, p_chave);
  if l.id is null then raise exception 'Link do painel inválido ou painel desligado.'; end if;
  perform set_config('pf.sistema', '1', true);
  update pedidos set situacao = p_situacao where id = p_pedido and loja_id = l.id;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  perform set_config('pf.sistema', '', true);
end $$;
revoke all on function kds_situacao(text, text, uuid, situacao_pedido) from public;
grant execute on function kds_situacao(text, text, uuid, situacao_pedido) to anon, authenticated;
