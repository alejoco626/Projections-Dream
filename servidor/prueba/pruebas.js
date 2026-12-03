'use strict';
const assert = require('assert'), { crear } = require('./gas_mock');
const g = crear(); const { call } = g;
let n = 0; const ok = (nombre, f) => { f(); n++; console.log('OK  ' + nombre); };
g.run('configurar()');
const temp0 = /Contraseña temporal: (\S+)/.exec(g.estado.logs.join('\n'))[1];

ok('configurar crea el supervisor con clave temporal que NO está en claro en la hoja', () => {
  const u = g.base.getSheetByName('Usuarios').filas[1];
  assert.strictEqual(u[0], 'supervisor'); assert.ok(!JSON.stringify(g.base.filas || []).includes(temp0));
  assert.ok(!JSON.stringify(g.base.getSheetByName('Usuarios').filas).includes(temp0));
});
ok('configurar dos veces no cambia nada', () => { g.run('configurar()'); assert.strictEqual(g.base.getSheetByName('Usuarios').filas.length, 2); });
ok('login con clave mala falla; con temporal pide cambio', () => {
  assert.strictEqual(call({ a: 'login', u: 'supervisor', p: 'mala' }).codigo, 'credenciales');
  const r = call({ a: 'login', u: 'Supervisor', p: temp0 }); assert.ok(r.ok && r.cambiar && r.rol === 'supervisor');
  assert.strictEqual(call({ a: 'sync', t: r.token, periodos: [] }).codigo, 'cambiar');
  assert.strictEqual(call({ a: 'cambiar_clave', t: r.token, actual: temp0, nueva: 'corta' }).error.includes('8'), true);
  assert.strictEqual(call({ a: 'cambiar_clave', t: r.token, actual: temp0, nueva: 'soloLetrasAqui' }).error.includes('números'), true);
  assert.ok(call({ a: 'cambiar_clave', t: r.token, actual: temp0, nueva: 'Supervisor2026' }).ok);
  assert.ok(call({ a: 'sync', t: r.token, periodos: [] }).ok);
});
const sup = () => call({ a: 'login', u: 'supervisor', p: 'Supervisor2026' }).token;
let T = sup();
let ana, lesly;
ok('el supervisor crea vendedores con clave temporal y vid', () => {
  ana = call({ a: 'admin_crear_usuario', t: T, usuario: 'ana', nombre: 'Ana López', rol: 'vendedor' });
  lesly = call({ a: 'admin_crear_usuario', t: T, usuario: 'lesly@dreamtravel.com.gt', nombre: 'Lesly', rol: 'vendedor' });
  assert.ok(ana.ok && ana.vid === 'V001' && lesly.vid === 'V002' && ana.clave_temporal.length >= 10);
  assert.ok(call({ a: 'admin_crear_usuario', t: T, usuario: 'ana', nombre: 'x', rol: 'vendedor' }).error.includes('existe'));
  assert.ok(call({ a: 'admin_crear_usuario', t: T, usuario: 'a b', nombre: 'x', rol: 'vendedor' }).error);
});
let TA, TL;
ok('el vendedor cambia su clave temporal y entra', () => {
  const r = call({ a: 'login', u: 'ana', p: ana.clave_temporal }); assert.ok(r.cambiar && r.vid === 'V001');
  assert.ok(call({ a: 'cambiar_clave', t: r.token, actual: ana.clave_temporal, nueva: 'AnaClave2026' }).ok);
  TA = call({ a: 'login', u: 'ana', p: 'AnaClave2026' }).token;
  const l = call({ a: 'login', u: 'lesly', p: lesly.clave_temporal });
  call({ a: 'cambiar_clave', t: l.token, actual: lesly.clave_temporal, nueva: 'LeslyClave2026' });
  TL = call({ a: 'login', u: 'lesly', p: 'LeslyClave2026' }).token;
  assert.ok(TA && TL);
});
ok('un vendedor no puede usar acciones de administración', () => {
  for (const a of ['admin_usuarios', 'admin_hojas', 'admin_crear_libro']) assert.strictEqual(call({ a, t: TA, periodo: '2026-12' }).codigo, 'permiso');
});
const fila = (id, extra) => Object.assign({ k: 'up', p: '2026-12', v: 'V001', id, d: { fecha: '2026-12-02', asesor: 'Ana', lead: 'https://x.bitrix24.es/crm/deal/details/1/', campana: 'Playa', monto: 1500 } }, extra || {});
ok('sin hoja creada, el vendedor recibe sin_hoja (y no se pierde nada)', () => {
  const r = call({ a: 'sync', t: TA, ops: [fila('aaaaaa0001')], periodos: ['2026-12'] });
  assert.strictEqual(r.resultados[0].ok, false); assert.strictEqual(r.resultados[0].motivo, 'sin_hoja');
});
ok('el supervisor crea el libro del mes con una pestaña por vendedor', () => {
  const r = call({ a: 'admin_crear_libro', t: T, periodo: '2026-12' }); assert.ok(r.ok && r.creadas === 2);
  assert.strictEqual(call({ a: 'admin_crear_libro', t: T, periodo: '2026-12' }).creadas, 0);
  const h = call({ a: 'admin_hojas', t: T }); assert.strictEqual(h.hojas.length, 2);
  assert.ok(call({ a: 'admin_crear_libro', t: T, periodo: '2026-13' }).error);
});
ok('el vendedor sube sus leads y los lee de vuelta', () => {
  const r = call({ a: 'sync', t: TA, ops: [fila('aaaaaa0001'), fila('aaaaaa0002', { d: { fecha: '2026-12-03', asesor: 'Ana', lead: 'https://x/2', campana: 'Europa', monto: 2000.5 } })], periodos: ['2026-12'] });
  assert.ok(r.resultados.every((x) => x.ok));
  const f = r.filas['2026-12']['V001']; assert.strictEqual(f.length, 2); assert.strictEqual(f[0][6], 'activa'); assert.strictEqual(f[1][5], 2000.5);
  assert.strictEqual(Object.keys(r.filas['2026-12']).length, 1);            // solo ve lo suyo
  assert.deepStrictEqual(r.vendedores.map((v) => v.vid), ['V001']);
});
ok('subir dos veces lo mismo no duplica (idempotente)', () => {
  const r = call({ a: 'sync', t: TA, ops: [fila('aaaaaa0001')], periodos: ['2026-12'] });
  assert.strictEqual(r.filas['2026-12']['V001'].length, 2);
});
ok('un vendedor no escribe en la hoja de otro ni cambia estados', () => {
  assert.strictEqual(call({ a: 'sync', t: TA, ops: [fila('bbbbbb0001', { v: 'V002' })] }).resultados[0].motivo, 'permiso');
  assert.strictEqual(call({ a: 'sync', t: TA, ops: [{ k: 'est', p: '2026-12', v: 'V001', id: 'aaaaaa0001', estado: 'exitosa' }] }).resultados[0].motivo, 'permiso');
});
ok('el supervisor ve todo, pero no escribe leads de vendedores', () => {
  call({ a: 'sync', t: TL, ops: [fila('cccccc0001', { v: 'V002', d: { fecha: '2026-12-04', asesor: 'Lesly', lead: 'https://x/3', campana: '', monto: 900 } })] });
  const r = call({ a: 'sync', t: T, ops: [], periodos: ['2026-12'] });
  assert.strictEqual(Object.keys(r.filas['2026-12']).length, 2); assert.strictEqual(r.vendedores.length, 2);
  assert.strictEqual(call({ a: 'sync', t: T, ops: [fila('dddddd0001')] }).resultados[0].motivo, 'permiso');
});
ok('el supervisor verifica (estado + observación) y el vendedor lo ve', () => {
  const r = call({ a: 'sync', t: T, ops: [{ k: 'est', p: '2026-12', v: 'V001', id: 'aaaaaa0001', estado: 'exitosa', obs: 'Pago confirmado' }, { k: 'est', p: '2026-12', v: 'V001', id: 'aaaaaa0002', estado: 'perdida', obs: '' }] });
  assert.ok(r.resultados.every((x) => x.ok));
  const f = call({ a: 'sync', t: TA, ops: [], periodos: ['2026-12'] }).filas['2026-12']['V001'];
  assert.strictEqual(f[0][6], 'exitosa'); assert.strictEqual(f[0][7], 'Pago confirmado'); assert.strictEqual(f[1][6], 'perdida'); assert.strictEqual(f[0][9], 'supervisor');
  assert.ok(call({ a: 'sync', t: T, ops: [{ k: 'est', p: '2026-12', v: 'V001', id: 'aaaaaa0001', estado: 'rara' }] }).resultados[0].msg.includes('Estado'));
});
ok('lo verificado ya no se modifica ni se borra por el vendedor (descartar)', () => {
  const r = call({ a: 'sync', t: TA, ops: [fila('aaaaaa0001', { d: { fecha: '2026-12-02', asesor: 'Ana', lead: 'https://x/1', campana: '', monto: 9999 } }), { k: 'del', p: '2026-12', v: 'V001', id: 'aaaaaa0002' }] });
  assert.ok(r.resultados.every((x) => !x.ok && x.motivo === 'verificada' && x.descartar));
  assert.strictEqual(r.filas && 1, 1);
});
ok('un vendedor sí borra un lead activo; borrar dos veces no falla', () => {
  call({ a: 'sync', t: TA, ops: [fila('aaaaaa0003')] });
  const b = { k: 'del', p: '2026-12', v: 'V001', id: 'aaaaaa0003' };
  assert.ok(call({ a: 'sync', t: TA, ops: [b] }).resultados[0].ok); assert.ok(call({ a: 'sync', t: TA, ops: [b] }).resultados[0].ok);
});
ok('validación de datos: fecha, monto y lead', () => {
  const bad = (d) => call({ a: 'sync', t: TA, ops: [fila('eeeeee0001', { d: Object.assign({ fecha: '2026-12-02', lead: 'x', monto: 1 }, d) })] }).resultados[0];
  assert.ok(!bad({ fecha: '02/12/2026' }).ok); assert.ok(!bad({ monto: -5 }).ok); assert.ok(!bad({ monto: 'abc' }).ok); assert.ok(!bad({ lead: '   ' }).ok);
  assert.ok(!call({ a: 'sync', t: TA, ops: [fila('x')] }).resultados[0].ok);                         // id corto
  assert.ok(!call({ a: 'sync', t: TA, ops: [Object.assign(fila('ffffff0001'), { p: '2026-99' })] }).resultados[0].ok);
});
ok('texto que parece fórmula se guarda como texto plano', () => {
  call({ a: 'sync', t: TA, ops: [fila('gggggg0001', { d: { fecha: '2026-12-05', asesor: '=HYPERLINK("x")', lead: '=1+1', campana: '@SUM(A1)', monto: 5 } })] });
  assert.deepStrictEqual(g.estado.violaciones, []);
  const f = call({ a: 'sync', t: TA, periodos: ['2026-12'] }).filas['2026-12']['V001'].find((x) => x[0] === 'gggggg0001'); assert.strictEqual(f[3], '=1+1');
});
ok('metas: solo el supervisor las cambia; el vendedor solo ve las suyas', () => {
  assert.strictEqual(call({ a: 'sync', t: TA, metas: [{ v: 'V001', p: '2026-12', mes: 1000 }] }).codigo, 'permiso');
  call({ a: 'sync', t: T, metas: [{ v: 'V001', p: '2026-12', mes: 20000, sem: null }, { v: 'V002', p: '2026-12', mes: 18000, sem: 5000 }] });
  call({ a: 'sync', t: T, metas: [{ v: 'V001', p: '2026-12', mes: 21000, sem: null }] });
  const r = call({ a: 'sync', t: TA, periodos: [] }); assert.deepStrictEqual(r.metas, [{ v: 'V001', p: '2026-12', mes: 21000, sem: null }]);
  assert.strictEqual(call({ a: 'sync', t: T, periodos: [] }).metas.length, 2);
  assert.ok(call({ a: 'sync', t: T, metas: [{ v: 'V001', p: 'x', mes: 1 }] }).error);
});
ok('bloqueo tras 5 intentos fallidos y se libera con el tiempo', () => {
  for (let i = 0; i < 5; i++) call({ a: 'login', u: 'lesly', p: 'mal' + i });
  assert.strictEqual(call({ a: 'login', u: 'lesly', p: 'LeslyClave2026' }).codigo, 'bloqueo');
  g.avanzar(901); assert.ok(call({ a: 'login', u: 'lesly', p: 'LeslyClave2026' }).ok);
});
ok('el mensaje es igual para usuario inexistente y contraseña mala', () => {
  assert.strictEqual(call({ a: 'login', u: 'nadie', p: 'cualquiera1' }).error, call({ a: 'login', u: 'ana', p: 'cualquiera1' }).error);
});
ok('la sesión vence a las 6 horas', () => {
  const t = call({ a: 'login', u: 'ana', p: 'AnaClave2026' }).token; g.avanzar(6 * 3600 + 5);
  assert.strictEqual(call({ a: 'sync', t, periodos: [] }).codigo, 'sesion');
  assert.strictEqual(call({ a: 'sync', t: 'zz', periodos: [] }).codigo, 'sesion');
  assert.strictEqual(call({ a: 'sync', periodos: [] }).codigo, 'sesion');
  TA = call({ a: 'login', u: 'ana', p: 'AnaClave2026' }).token; T = sup(); TL = call({ a: 'login', u: 'lesly', p: 'LeslyClave2026' }).token;
});
ok('dar de baja a un usuario corta su sesión al instante; reiniciar clave obliga a cambiarla', () => {
  assert.ok(call({ a: 'admin_estado_usuario', t: T, usuario: 'lesly@dreamtravel.com.gt', activo: false }).ok);
  assert.strictEqual(call({ a: 'sync', t: TL, periodos: [] }).codigo, 'sesion');
  assert.strictEqual(call({ a: 'login', u: 'lesly', p: 'LeslyClave2026' }).codigo, 'credenciales');
  call({ a: 'admin_estado_usuario', t: T, usuario: 'lesly@dreamtravel.com.gt', activo: true });
  const rr = call({ a: 'admin_reset_clave', t: T, usuario: 'lesly@dreamtravel.com.gt' }); assert.ok(rr.clave_temporal);
  const l = call({ a: 'login', u: 'lesly', p: rr.clave_temporal }); assert.ok(l.cambiar);
  assert.ok(call({ a: 'admin_estado_usuario', t: T, usuario: 'supervisor', activo: false }).error.includes('ti mismo'));
});
ok('el usuario es un correo @dreamtravel.com.gt y se puede entrar escribiendo solo la primera parte', () => {
  assert.strictEqual(ana.usuario, 'ana@dreamtravel.com.gt');
  assert.ok(call({ a: 'login', u: 'ana', p: 'AnaClave2026' }).usuario === 'ana@dreamtravel.com.gt');
  assert.ok(call({ a: 'login', u: 'ANA@DreamTravel.com.gt', p: 'AnaClave2026' }).ok);
  assert.ok(call({ a: 'admin_crear_usuario', t: T, usuario: 'x@gmail.com', nombre: 'x', rol: 'vendedor' }).error.includes('dreamtravel'));
});
ok('borrar usuario: no a sí mismo, no al último supervisor, y su número de hoja nunca se reutiliza', () => {
  assert.ok(call({ a: 'admin_borrar_usuario', t: T, usuario: 'supervisor' }).error.includes('ti mismo'));
  assert.strictEqual(call({ a: 'admin_borrar_usuario', t: TA, usuario: 'lesly' }).codigo, 'permiso');
  const z = call({ a: 'admin_crear_usuario', t: T, usuario: 'zeta', nombre: 'Zeta', rol: 'vendedor' }); assert.ok(z.ok);
  const tz = call({ a: 'login', u: 'zeta', p: z.clave_temporal }).token;
  assert.ok(call({ a: 'admin_borrar_usuario', t: T, usuario: 'zeta@dreamtravel.com.gt' }).ok);
  assert.strictEqual(call({ a: 'sync', t: tz, periodos: [] }).codigo, 'sesion');
  assert.strictEqual(call({ a: 'login', u: 'zeta', p: z.clave_temporal }).codigo, 'credenciales');
  const w = call({ a: 'admin_crear_usuario', t: T, usuario: 'wilma', nombre: 'Wilma', rol: 'vendedor' }); assert.ok(w.vid !== z.vid);
  assert.ok(call({ a: 'admin_borrar_usuario', t: T, usuario: 'wilma' }).ok);
  assert.ok(call({ a: 'admin_borrar_usuario', t: T, usuario: 'nadie' }).error);
  assert.ok(!g.base.getSheetByName('Usuarios').filas.some((f) => f[0] === 'wilma@dreamtravel.com.gt'));
});
ok('reiniciar la clave del supervisor (también la propia) y recuperarla desde el editor', () => {
  const r = call({ a: 'admin_reset_clave', t: T, usuario: 'supervisor' }); assert.ok(r.ok && r.clave_temporal);
  assert.ok(call({ a: 'login', u: 'supervisor', p: r.clave_temporal }).cambiar);
  g.run('reiniciarSupervisor()'); const t2 = /Contraseña temporal: (\S+)/g; let m, ult; while ((m = t2.exec(g.estado.logs.join('\n')))) ult = m[1];
  const l = call({ a: 'login', u: 'supervisor', p: ult }); assert.ok(l.ok && l.cambiar);
  assert.ok(call({ a: 'cambiar_clave', t: l.token, actual: ult, nueva: 'Supervisor2026' }).ok); T = sup();
});
ok('admin_hojas con periodo solo abre ese libro', () => {
  const r = call({ a: 'admin_hojas', t: T, periodo: '2026-12' }); assert.ok(r.ok && r.hojas.every((h) => h.periodo === '2026-12') && r.libros.length >= 1);
  assert.deepStrictEqual(call({ a: 'admin_hojas', t: T, periodo: '2001-01' }).hojas, []);
});
ok('un hash antiguo (2000 vueltas) sigue sirviendo y se renueva al entrar', () => {
  const h = g.base.getSheetByName('Usuarios'); const fila = h.filas.findIndex((f) => f[0] === 'ana@dreamtravel.com.gt');
  g.run("(function(){ const sal='salvieja12345678'; const hs = hashClave('AnaClave2026', sal, 2000); const h = base().getSheetByName('Usuarios'); const v = h.getDataRange().getValues(); for (let i=1;i<v.length;i++) if (v[i][0]==='ana@dreamtravel.com.gt') { h.getRange(i+1,5).setValue(sal); h.getRange(i+1,6).setValue(hs); } soltarUsuarios(); })()");
  assert.ok(!/^\d+\$/.test(h.filas[fila][5]));
  assert.ok(call({ a: 'login', u: 'ana', p: 'AnaClave2026' }).ok);
  assert.ok(/^400\$/.test(h.filas[fila][5]));
  assert.strictEqual(call({ a: 'login', u: 'ana', p: 'mala12345' }).codigo, 'credenciales');
  assert.ok(call({ a: 'login', u: 'ana', p: 'AnaClave2026' }).ok);
  TA = call({ a: 'login', u: 'ana', p: 'AnaClave2026' }).token;
});
ok('dar de baja una hoja la oculta y bloquea escribir; reactivarla la devuelve', () => {
  assert.ok(call({ a: 'admin_baja_hoja', t: T, periodo: '2026-12', vid: 'V001' }).ok);
  assert.strictEqual(call({ a: 'sync', t: TA, ops: [fila('iiiiii0001')], periodos: ['2026-12'] }).resultados[0].motivo, 'hoja_baja');
  assert.strictEqual(call({ a: 'sync', t: TA, periodos: ['2026-12'] }).filas['2026-12'], undefined);
  assert.ok(call({ a: 'admin_hojas', t: T }).hojas.find((h) => h.vid === 'V001').baja);
  assert.ok(call({ a: 'admin_crear_hoja', t: T, periodo: '2026-12', vid: 'V001' }).ok);
  assert.ok(call({ a: 'sync', t: TA, ops: [fila('iiiiii0001')] }).resultados[0].ok);
});
ok('el webhook lo fija solo el supervisor y llega a todos al sincronizar', () => {
  assert.deepStrictEqual(call({ a: 'sync', t: TA, periodos: [] }).config, { bitrix_webhook: '', campo_campana: '' });
  assert.strictEqual(call({ a: 'admin_config', t: TA, bitrix_webhook: 'https://p.bitrix24.es/rest/1/abc/' }).codigo, 'permiso');
  assert.ok(call({ a: 'admin_config', t: T, bitrix_webhook: 'http://p.bitrix24.es/rest/1/abc/' }).error);
  assert.ok(call({ a: 'admin_config', t: T, bitrix_webhook: 'https://evil.com/otra/cosa' }).error);
  assert.ok(call({ a: 'admin_config', t: T, bitrix_webhook: 'https://p.bitrix24.es/rest/1/abc', campo_campana: 'Mi campo' }).ok);
  for (const t of [TA, T]) assert.deepStrictEqual(call({ a: 'sync', t, periodos: [] }).config, { bitrix_webhook: 'https://p.bitrix24.es/rest/1/abc/', campo_campana: 'Mi campo' });
  assert.ok(!JSON.stringify(g.base.getSheetByName('Bitacora').filas).includes('abc'));
  assert.ok(call({ a: 'admin_config', t: T, bitrix_webhook: '' }).ok);
  assert.strictEqual(call({ a: 'sync', t: TA, periodos: [] }).config.bitrix_webhook, '');
});
ok('acciones raras: json roto, acción desconocida, cuerpo enorme', () => {
  assert.ok(call('esto no es json').error); assert.ok(call({ a: 'borrar_todo' }).error); assert.ok(call({}).error);
  assert.ok(call('{"a":"ping"}').ok);
  assert.ok(call({ a: 'sync', t: TA, ops: new Array(501).fill(fila('hhhhhh0001')) }).error);
});
ok('la bitácora registra accesos y cambios', () => {
  const b = g.base.getSheetByName('Bitacora').filas.map((f) => f[2]); for (const a of ['login_fallido', 'login_bloqueado', 'usuario_creado', 'libro', 'verificacion', 'metas', 'clave_reiniciada', 'config']) assert.ok(b.includes(a), a);
  assert.ok(!JSON.stringify(g.base.getSheetByName('Bitacora').filas).includes('AnaClave2026'));
});
console.log(n + ' pruebas del servidor OK');
