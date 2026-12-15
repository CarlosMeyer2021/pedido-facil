-- =====================================================================
-- Pedido Fácil · 011 · Entrega por distância usando o CEP
-- Rode depois do 010.
--
-- O cliente digita o CEP; o cardápio acha a localização do CEP (serviços gratuitos) e a taxa
-- aparece antes de enviar o pedido. A localização de cada CEP fica guardada aqui, para o mesmo CEP
-- não ser consultado de novo fora (vale para todas as lojas).
-- Lojas novas passam a entregar por distância (km); as que já existem continuam como estão.
-- =====================================================================

create table cep_localizacoes (
  cep         text primary key check (cep ~ '^[0-9]{8}$'),
  latitude    numeric(9, 6) not null,
  longitude   numeric(9, 6) not null,
  fonte       text not null,                       -- de qual serviço veio (awesomeapi, osm)
  criado_em   timestamptz not null default now(),
  -- dentro do Brasil (com folga)
  check (latitude between -34.5 and 5.9 and longitude between -74.5 and -28.5)
);
alter table cep_localizacoes enable row level security;
create policy cep_localizacoes_admin on cep_localizacoes for all to authenticated using (eh_admin()) with check (eh_admin());
-- leitura e gravação só pelas funções abaixo

-- localização guardada de um CEP (ou nada)
create or replace function cep_local(p_cep text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('lat', latitude, 'lng', longitude, 'fonte', fonte)
  from cep_localizacoes where cep = regexp_replace(coalesce(p_cep, ''), '\D', '', 'g');
$$;
revoke all on function cep_local(text) from public;
grant execute on function cep_local(text) to anon, authenticated;

-- guarda a localização de um CEP na primeira vez que alguém a encontra (não sobrescreve)
create or replace function guardar_cep_local(p_cep text, p_lat numeric, p_lng numeric, p_fonte text) returns void
language plpgsql security definer set search_path = public as $$
declare v_cep text := regexp_replace(coalesce(p_cep, ''), '\D', '', 'g');
begin
  if v_cep !~ '^[0-9]{8}$' or p_lat is null or p_lng is null
     or p_lat not between -34.5 and 5.9 or p_lng not between -74.5 and -28.5 then
    return;
  end if;
  insert into cep_localizacoes (cep, latitude, longitude, fonte)
  values (v_cep, round(p_lat, 6), round(p_lng, 6), left(coalesce(nullif(trim(p_fonte), ''), 'cliente'), 20))
  on conflict (cep) do nothing;
end $$;
revoke all on function guardar_cep_local(text, numeric, numeric, text) from public;
grant execute on function guardar_cep_local(text, numeric, numeric, text) to anon, authenticated;

-- taxa de entrega por distância, para o cardápio mostrar antes de enviar (mesma regra do criar_pedido)
create or replace function taxa_entrega(p_slug text, p_lat numeric, p_lng numeric) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  l      lojas;
  v_dist numeric;
  v_taxa numeric;
  v_max  numeric;
begin
  select * into l from lojas where slug = lower(trim(p_slug)) and loja_liberada(id);
  if not found or l.entrega_por <> 'distancia' then return jsonb_build_object('ok', false, 'motivo', 'indisponivel'); end if;
  if l.latitude is null or l.longitude is null then return jsonb_build_object('ok', false, 'motivo', 'loja_sem_local'); end if;
  if p_lat is null or p_lng is null then return jsonb_build_object('ok', false, 'motivo', 'sem_local'); end if;
  v_dist := distancia_km(l.latitude, l.longitude, p_lat, p_lng);
  select taxa into v_taxa from entrega_faixas where loja_id = l.id and ate_km >= v_dist order by ate_km limit 1;
  if not found then
    select max(ate_km) into v_max from entrega_faixas where loja_id = l.id;
    return jsonb_build_object('ok', false, 'motivo', 'fora', 'km', v_dist, 'max_km', v_max);
  end if;
  return jsonb_build_object('ok', true, 'km', v_dist, 'taxa', v_taxa);
end $$;
revoke all on function taxa_entrega(text, numeric, numeric) from public;
grant execute on function taxa_entrega(text, numeric, numeric) to anon, authenticated;

-- lojas novas: entrega por distância
alter table lojas alter column entrega_por set default 'distancia';
