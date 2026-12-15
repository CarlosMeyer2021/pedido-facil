// Pedido Fácil — janela de confirmação (no lugar do confirm() do navegador)
// Uso: if (!(await confirma({ titulo: 'Cancelar o pedido nº 7?', texto: '...', ok: 'Cancelar pedido', voltar: 'Voltar', perigo: true }))) return;
(function () {
  const css = `
.pf-dlg { position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; padding: 20px; background: rgba(15, 23, 42, .55); animation: pfDlgIn .15s ease-out; }
.pf-dlg-box { width: min(420px, 100%); background: #fff; color: #0F172A; border-radius: 18px; padding: 22px 22px 18px; box-shadow: 0 24px 60px rgba(15, 23, 42, .35); font-family: Inter, system-ui, sans-serif; }
.pf-dlg-ico { width: 48px; height: 48px; border-radius: 50%; display: grid; place-items: center; margin-bottom: 12px; background: #DBEAFE; color: #1D4ED8; }
.pf-dlg.perigo .pf-dlg-ico { background: #FEE2E2; color: #B91C1C; }
.pf-dlg h2 { margin: 0 0 6px; font-size: 20px; line-height: 1.25; font-weight: 800; }
.pf-dlg p { margin: 0; color: #475569; font-size: 15px; line-height: 1.45; }
.pf-dlg-acoes { display: flex; gap: 10px; margin-top: 20px; flex-wrap: wrap-reverse; }
.pf-dlg-acoes button { flex: 1 1 140px; min-height: 50px; border-radius: 12px; font: inherit; font-weight: 700; font-size: 16px; cursor: pointer; }
.pf-dlg-voltar { background: #fff; color: #334155; border: 1.5px solid #CBD5E1; }
.pf-dlg-ok { background: #1D4ED8; color: #fff; border: 0; }
.pf-dlg.perigo .pf-dlg-ok { background: #DC2626; }
.pf-dlg button:focus-visible { outline: 3px solid #FBBF24; outline-offset: 2px; }
@keyframes pfDlgIn { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .pf-dlg { animation: none; } }`;
  let estilo = false;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icoAviso = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>';
  const icoPergunta = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8 12l3 3 5-6"/></svg>';

  window.confirma = function (o) {
    o = typeof o === 'string' ? { titulo: o } : (o || {});
    if (!estilo) { const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); estilo = true; }
    const antes = document.activeElement;
    const d = document.createElement('div');
    d.className = 'pf-dlg' + (o.perigo ? ' perigo' : '');
    d.innerHTML = `<div class="pf-dlg-box" role="alertdialog" aria-modal="true" aria-labelledby="pfDlgT" ${o.texto ? 'aria-describedby="pfDlgX"' : ''}>
      <div class="pf-dlg-ico">${o.perigo ? icoAviso : icoPergunta}</div>
      <h2 id="pfDlgT">${esc(o.titulo || 'Confirmar?')}</h2>
      ${o.texto ? `<p id="pfDlgX">${esc(o.texto)}</p>` : ''}
      <div class="pf-dlg-acoes">
        <button type="button" class="pf-dlg-voltar">${esc(o.voltar || 'Voltar')}</button>
        <button type="button" class="pf-dlg-ok">${esc(o.ok || 'Confirmar')}</button>
      </div>
    </div>`;
    document.body.appendChild(d);
    const ok = d.querySelector('.pf-dlg-ok'), voltar = d.querySelector('.pf-dlg-voltar');
    // em ação de perigo o foco começa no "Voltar", para um Enter sem querer não apagar nada
    (o.perigo ? voltar : ok).focus();
    return new Promise((res) => {
      const fim = (v) => { d.remove(); document.removeEventListener('keydown', tecla, true); if (antes && antes.focus) antes.focus(); res(v); };
      const tecla = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); fim(false); }
        else if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === ok ? voltar : ok).focus(); }
      };
      document.addEventListener('keydown', tecla, true);
      ok.addEventListener('click', () => fim(true));
      voltar.addEventListener('click', () => fim(false));
      d.addEventListener('click', (e) => { if (e.target === d) fim(false); });
    });
  };
})();
