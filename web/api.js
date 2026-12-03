/* Llamadas al programa (Python). En la ventana real usa pywebview (un solo método: invocar); en el servidor de pruebas, fetch. */
const API = (() => {
  let lista = null;
  const hayPuente = () => !!(window.pywebview && window.pywebview.api && typeof window.pywebview.api.invocar === 'function');
  function esperar() {
    if (lista) return lista;
    lista = new Promise(async (ok) => {
      // Servidor de desarrollo: responde en /__dev. En la ventana real (pywebview) no existe.
      try { const r = await fetch('/__dev', { cache: 'no-store' }); if (r.ok && (await r.text()) === 'dev') return ok('dev'); } catch (e) {}
      if (hayPuente()) return ok('real');
      window.addEventListener('pywebviewready', () => ok('real'), { once: true });
      const t0 = Date.now();
      const iv = setInterval(() => { if (hayPuente()) { clearInterval(iv); ok('real'); } else if (Date.now() - t0 > 20000) { clearInterval(iv); ok('nada'); } }, 40);
    });
    return lista;
  }
  function diagnostico() {
    const p = window.pywebview;
    return 'pywebview ' + (p ? 'cargado' : 'NO cargado') + (p && p.api ? ', funciones: [' + Object.keys(p.api).slice(0, 8).join(', ') + ']' : ', sin api') + ', página ' + location.protocol;
  }
  async function llamar(metodo, args) {
    const modo = await esperar();
    try {
      if (modo === 'real') return await window.pywebview.api.invocar(metodo, args);
      if (modo === 'dev') { const r = await fetch('/__api/' + metodo, { method: 'POST', body: JSON.stringify(args) }); return await r.json(); }
      return { error: 'No se pudo comunicar con el programa (la ventana no ofreció su puente). ' + diagnostico() };
    } catch (e) {
      return { error: 'No se pudo comunicar con el programa: ' + e + '. ' + diagnostico() };
    }
  }
  return new Proxy({}, { get: (_, m) => (...a) => llamar(m, a) });
})();
