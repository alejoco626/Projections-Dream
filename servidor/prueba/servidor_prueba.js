'use strict';
/* Servidor HTTP local con la lógica REAL de Code.gs (para probar la app sin Google). Uso: node servidor_prueba.js <puerto> */
const http = require('http'), { crear } = require('./gas_mock');
const g = crear(); g.run('configurar()');
const temp = /Contraseña temporal: (\S+)/.exec(g.estado.logs.join('\n'))[1];
const puerto = +process.argv[2] || 8799;
http.createServer((req, res) => {
  if (req.url.startsWith('/__admin')) { // solo pruebas: avanzar el reloj, ver violaciones
    const u = new URL(req.url, 'http://x'); const s = +u.searchParams.get('avanzar') || 0; if (s) g.avanzar(s);
    res.end(JSON.stringify({ violaciones: g.estado.violaciones, temp })); return;
  }
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    if (req.method === 'GET') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ok: true, servicio: 'Proyecciones D&T' })); return; }
    const out = g.call(b || '{}'); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(out));
  });
}).listen(puerto, '127.0.0.1', () => console.log('listo ' + puerto + ' ' + temp));
