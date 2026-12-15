// Pedido Fácil — localização (latitude e longitude) de um CEP, sem custo
// 1) o que já está guardado no banco (cep_localizacoes, script 011)
// 2) AwesomeAPI (CEP com latitude e longitude; plano gratuito)
// 3) OpenStreetMap / Nominatim (gratuito; no máximo 1 consulta por segundo para o sistema todo)
// O que for achado fora é guardado no banco, para o mesmo CEP não ser consultado de novo.
(function () {
  const digits = (v) => String(v || '').replace(/\D/g, '');
  const valido = (lat, lng) => isFinite(lat) && isFinite(lng) && lat > -34.5 && lat < 5.9 && lng > -74.5 && lng < -28.5;
  async function pegar(url, ms) {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctl && setTimeout(() => ctl.abort(), ms || 7000);
    try {
      const r = await fetch(url, { signal: ctl ? ctl.signal : undefined, headers: { Accept: 'application/json' } });
      return r.ok ? await r.json() : null;
    } catch (e) { return null; } finally { if (t) clearTimeout(t); }
  }
  let ultimaOsm = 0;
  async function osm(params) {
    // respeita 1 consulta por segundo
    const espera = ultimaOsm + 1100 - Date.now();
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
    ultimaOsm = Date.now();
    const q = new URLSearchParams(Object.assign({ format: 'jsonv2', limit: '1', countrycodes: 'br' }, params));
    const j = await pegar('https://nominatim.openstreetmap.org/search?' + q.toString());
    const it = Array.isArray(j) && j[0];
    return it && valido(+it.lat, +it.lon) ? { lat: +(+it.lat).toFixed(6), lng: +(+it.lon).toFixed(6), fonte: 'osm' } : null;
  }

  // end (opcional): { rua, cidade, uf } — ajuda o OpenStreetMap quando a AwesomeAPI não responde
  async function local(cep, end) {
    cep = digits(cep);
    if (cep.length !== 8) return null;
    end = end || {};
    // 1) banco
    try {
      const g = await SB.rpc('cep_local', { p_cep: cep });
      if (g && valido(+g.lat, +g.lng)) return { lat: +g.lat, lng: +g.lng, fonte: g.fonte, guardado: true };
    } catch (e) { /* sem o script 011: segue para os serviços */ }
    // 2) AwesomeAPI
    let r = null;
    const a = await pegar('https://cep.awesomeapi.com.br/json/' + cep);
    if (a && valido(+a.lat, +a.lng)) r = { lat: +(+a.lat).toFixed(6), lng: +(+a.lng).toFixed(6), fonte: 'awesomeapi' };
    // 3) OpenStreetMap: pela rua e cidade; se não achar, pelo CEP
    if (!r && end.rua && end.cidade) r = await osm({ street: end.rua, city: end.cidade, state: end.uf || '', country: 'Brasil' });
    if (!r) r = await osm({ postalcode: cep.slice(0, 5) + '-' + cep.slice(5) });
    if (r) { try { await SB.rpc('guardar_cep_local', { p_cep: cep, p_lat: r.lat, p_lng: r.lng, p_fonte: r.fonte }); } catch (e) { /* sem o 011 */ } }
    return r;
  }
  window.GeoCep = { local };
})();
