/**
 * Proyecciones de Vendedores — servidor compartido (Google Apps Script).
 *
 * Se pega UNA vez en la hoja de cálculo «Base» de la cuenta de la empresa (Extensiones > Apps Script)
 * y se publica como aplicación web. La app de escritorio le habla por HTTPS con usuario y contraseña;
 * nadie necesita abrir las hojas a mano.
 *
 * Qué guarda:
 *   Base (esta hoja)  : Usuarios, Libros, Metas, Bitacora
 *   Un libro por mes  : «Proyecciones D&T 2026-12», con una pestaña por vendedor (el nombre de la pestaña es su ID)
 *
 * Quién escribe qué (se valida AQUÍ, no solo en la app):
 *   Vendedor   : sus propios leads (fecha, lead, campaña, monto). Nunca el estado.
 *   Supervisor : el estado (Activa / Perdida / Exitosa) y la observación; crea usuarios, libros y pestañas.
 *
 * Seguridad básica: contraseñas con sal + hash (nunca en claro), bloqueo tras 5 intentos fallidos,
 * sesiones de 6 horas, cambio obligatorio de la contraseña temporal, validación de todo lo recibido,
 * celdas de texto plano (sin fórmulas), bitácora de cambios y bloqueo para que dos guardados no se crucen.
 */

const VERSION_SERVIDOR = 2;
const TZ = 'America/Guatemala';
const H_USUARIOS = 'Usuarios', H_LIBROS = 'Libros', H_METAS = 'Metas', H_BIT = 'Bitacora';
const COLS = ['id', 'fecha', 'asesor', 'lead', 'campana', 'monto', 'estado', 'obs', 'actualizado', 'autor'];
const ESTADOS = ['activa', 'perdida', 'exitosa'];
const CAB_USUARIOS = ['usuario', 'nombre', 'rol', 'vid', 'sal', 'hash', 'activo', 'cambiar', 'creado', 'ultimo'];
const MAX_INTENTOS = 5, BLOQUEO_SEG = 900, SESION_SEG = 21600, VUELTAS_HASH = 400, VUELTAS_LEGADO = 2000;
const MAX_OPS = 500, MAX_PERIODOS = 12;
const DOMINIO = '@dreamtravel.com.gt';

/* ------------------------------------------------------------------ entrada */
function doPost(e) {
  let res;
  try {
    const cuerpo = e && e.postData && e.postData.contents ? e.postData.contents : '';
    if (cuerpo.length > 2000000) throw err('La solicitud es demasiado grande.');
    const d = JSON.parse(cuerpo);
    res = despachar(d);
  } catch (ex) {
    res = ex && ex.esMio ? { error: ex.message, codigo: ex.codigo || 'error' } : { error: 'Error del servidor.', codigo: 'interno' };
    if (!(ex && ex.esMio)) { try { bitacora('-', 'error', String(ex && ex.message || ex).slice(0, 200)); } catch (x) {} }
  }
  return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, servicio: 'Proyecciones D&T', version: VERSION_SERVIDOR }))
    .setMimeType(ContentService.MimeType.JSON);
}

function err(msg, codigo) { const x = new Error(msg); x.esMio = true; x.codigo = codigo || 'error'; return x; }

const PUBLICAS = { ping: ping, login: login };
const CON_SESION = {
  logout: logout, cambiar_clave: cambiarClave, sync: sincronizar,
  admin_usuarios: adminUsuarios, admin_crear_usuario: adminCrearUsuario, admin_estado_usuario: adminEstadoUsuario,
  admin_reset_clave: adminResetClave, admin_hojas: adminHojas, admin_crear_libro: adminCrearLibro,
  admin_crear_hoja: adminCrearHoja, admin_baja_hoja: adminBajaHoja, admin_borrar_usuario: adminBorrarUsuario,
  admin_config: adminConfig,
};
const SOLO_SUPERVISOR = ['admin_usuarios', 'admin_crear_usuario', 'admin_estado_usuario', 'admin_reset_clave', 'admin_hojas',
  'admin_crear_libro', 'admin_crear_hoja', 'admin_baja_hoja', 'admin_borrar_usuario', 'admin_config'];
const ESCRIBEN = ['cambiar_clave', 'admin_crear_usuario', 'admin_estado_usuario', 'admin_reset_clave', 'admin_crear_libro',
  'admin_crear_hoja', 'admin_baja_hoja', 'admin_borrar_usuario', 'admin_config'];

function despachar(d) {
  if (!d || typeof d !== 'object' || typeof d.a !== 'string') throw err('Solicitud no válida.');
  if (PUBLICAS[d.a]) return PUBLICAS[d.a](d);
  const f = CON_SESION[d.a];
  if (!f) throw err('Acción desconocida.');
  const s = sesion(d);
  if (s.cambiar && d.a !== 'cambiar_clave' && d.a !== 'logout') throw err('Debes cambiar tu contraseña temporal antes de continuar.', 'cambiar');
  if (SOLO_SUPERVISOR.indexOf(d.a) >= 0 && s.rol !== 'supervisor') throw err('No tienes permiso para esta acción.', 'permiso');
  const escribe = ESCRIBEN.indexOf(d.a) >= 0 || (d.a === 'sync' && ((d.ops && d.ops.length) || (d.metas && d.metas.length)));
  if (!escribe) return f(d, s);
  const cerrojo = LockService.getScriptLock();
  cerrojo.waitLock(30000);
  try { return f(d, s); } finally { cerrojo.releaseLock(); }
}

/* ------------------------------------------------------------------ utilidades */
function ahora() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }
/* Hoja Base: la del script si está ligado a ella; si el proyecto es independiente, la que indique la propiedad del script «id_base». */
function base() {
  const id = PropertiesService.getScriptProperties().getProperty('id_base');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}
function norm(t) { return String(t == null ? '' : t).trim().toLowerCase(); }
function texto(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, max); }

function hex(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) { const b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i]; s += (b < 16 ? '0' : '') + b.toString(16); }
  return s;
}
/* Hash con sal e iteraciones. Los hashes nuevos se guardan como «400$…»; los antiguos (sin prefijo) usaban 2000 vueltas
   y se siguen aceptando: al entrar por primera vez se vuelven a guardar con el formato nuevo (más rápido). */
function hashClave(clave, sal, vueltas) {
  const n = vueltas || VUELTAS_HASH;
  let d = sal + '|' + clave;
  for (let i = 0; i < n; i++) d = hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, d + sal + clave));
  return n === VUELTAS_LEGADO ? d : n + '$' + d;
}
function vueltasDe(guardado) { const m = /^(\d+)\$/.exec(String(guardado)); return m ? parseInt(m[1], 10) : VUELTAS_LEGADO; }
function claveCorrecta(clave, sal, guardado) { return iguales(hashClave(clave, sal, vueltasDe(guardado)), String(guardado)); }
function iguales(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function aleatorio(n) {
  const alf = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const u = (Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  let s = '';
  for (let i = 0; i < n; i++) s += alf[parseInt(u.substr(i * 2, 2), 16) % alf.length];
  return s;
}
function claveValida(clave, usuario) {
  const c = String(clave || '');
  if (c.length < 8) return 'La contraseña debe tener al menos 8 caracteres.';
  if (c.length > 100) return 'La contraseña es demasiado larga.';
  if (!/[A-Za-z]/.test(c) || !/[0-9]/.test(c)) return 'La contraseña debe tener letras y números.';
  if (norm(c) === norm(usuario)) return 'La contraseña no puede ser igual al usuario.';
  return '';
}

function hoja(nombre, cab) {
  const b = base();
  let h = b.getSheetByName(nombre);
  if (!h) {
    h = b.insertSheet(nombre);
    h.getRange(1, 1, 1, cab.length).setValues([cab]);
    try { h.setFrozenRows(1); h.protect().setDescription('Solo la app escribe aquí').setWarningOnly(true); } catch (x) {}
  }
  return h;
}
/* Escribe una fila como TEXTO PLANO (nada se evalúa como fórmula aunque empiece con = + - @). Las columnas numéricas se indican. */
function escribir(h, fila, valores, numericas) {
  const rng = h.getRange(fila, 1, 1, valores.length);
  rng.setNumberFormat('@');
  (numericas || []).forEach(function (c) { h.getRange(fila, c, 1, 1).setNumberFormat('#,##0.00'); });
  rng.setValues([valores]);
}
function anexar(h, valores, numericas) { escribir(h, h.getLastRow() + 1, valores, numericas); }

function filas(h) {
  const v = h.getDataRange().getValues();
  return v.slice(1);
}

function bitacora(usuario, accion, detalle) {
  anexar(hoja(H_BIT, ['fecha', 'usuario', 'accion', 'detalle']), [ahora(), texto(usuario, 60), texto(accion, 40), texto(detalle, 300)]);
}

/* ------------------------------------------------------------------ usuarios y sesión */
/* La tabla de usuarios se guarda 5 minutos en la memoria de Google para no releer la hoja en cada petición.
   Todo cambio hecho por este script la suelta al instante (soltarUsuarios). */
const K_TABLA = 'tabla_usuarios';
function tablaUsuarios() {
  const c = CacheService.getScriptCache();
  const s = c.get(K_TABLA);
  if (s) { try { return JSON.parse(s); } catch (x) {} }
  const v = hoja(H_USUARIOS, CAB_USUARIOS).getDataRange().getValues();
  try { c.put(K_TABLA, JSON.stringify(v), 300); } catch (x) {}
  return v;
}
function soltarUsuarios() { CacheService.getScriptCache().remove(K_TABLA); }
function usuarios() { return tablaUsuarios().slice(1); }
function buscarUsuario(u) {
  const v = tablaUsuarios();
  for (let i = 1; i < v.length; i++) if (norm(v[i][0]) === norm(u)) return { fila: i + 1, v: v[i] };
  return null;
}
/* Los usuarios son correos @dreamtravel.com.gt; quien escribe solo la primera parte entra igual. */
function buscarUsuarioFlexible(u) {
  return buscarUsuario(u) || (u.indexOf('@') < 0 ? buscarUsuario(u + DOMINIO) : null);
}
function usuarioValido(u) { return /^[a-z0-9._-]{3,30}$/.test(u) || /^[a-z0-9._-]{2,30}@dreamtravel\.com\.gt$/.test(u); }
function ponerUsuario(fila, cambios, sinSoltar) {
  const h = hoja(H_USUARIOS, CAB_USUARIOS);
  Object.keys(cambios).forEach(function (k) { h.getRange(fila, CAB_USUARIOS.indexOf(k) + 1).setValue(cambios[k]); });
  if (!sinSoltar) soltarUsuarios();
}
function publico(v) {
  return { usuario: v[0], nombre: v[1], rol: v[2], vid: v[3], activo: v[6] === 'SI', cambiar: v[7] === 'SI', creado: v[8], ultimo: v[9] };
}

function ping() { return { ok: true, version: VERSION_SERVIDOR, hora: ahora() }; }

function login(d) {
  let u = norm(d.u);
  const p = String(d.p || '');
  if (!u || !p || u.length > 60 || p.length > 100) throw err('Escribe usuario y contraseña.');
  const cache = CacheService.getScriptCache();
  const kInt = 'ni_' + u.replace(/[^a-z0-9._-]/g, '_').slice(0, 60);
  const n = parseInt(cache.get(kInt) || '0', 10);
  if (n >= MAX_INTENTOS) { bitacora(u, 'login_bloqueado', ''); throw err('Cuenta bloqueada por intentos fallidos. Intenta de nuevo en 15 minutos.', 'bloqueo'); }
  const f = buscarUsuarioFlexible(u);
  let ok = false;
  if (f) { ok = f.v[6] === 'SI' && claveCorrecta(p, String(f.v[4]), f.v[5]); }
  else hashClave(p, 'sal-falsa');   // mismo tiempo de respuesta exista o no el usuario
  if (!ok) {
    cache.put(kInt, String(n + 1), BLOQUEO_SEG);
    bitacora(u, 'login_fallido', 'intento ' + (n + 1));
    throw err('Usuario o contraseña incorrectos.', 'credenciales');
  }
  cache.remove(kInt);
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  cache.put('t_' + token, f.v[0], SESION_SEG);
  // lo que sigue tarda (cada escritura en la hoja son ~1 s), así que solo se hace cuando hace falta
  if (vueltasDe(f.v[5]) !== VUELTAS_HASH) {              // hash antiguo: se vuelve a guardar con el formato rápido
    const sal2 = aleatorio(16);
    ponerUsuario(f.fila, { sal: sal2, hash: hashClave(p, sal2), ultimo: ahora() });
  } else {
    const ult = String(f.v[9] || '');
    const reciente = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(ult) && (Date.now() - Date.parse(ult.replace(' ', 'T') + '-06:00')) < 300000;
    if (!reciente) ponerUsuario(f.fila, { ultimo: ahora() }, true);
  }
  const pu = publico(f.v);
  return { ok: true, token: token, usuario: pu.usuario, nombre: pu.nombre, rol: pu.rol, vid: pu.vid, cambiar: pu.cambiar, expira_seg: SESION_SEG };
}

function sesion(d) {
  const t = String(d.t || '');
  if (!/^[a-f0-9]{64}$/.test(t)) throw err('Sesión no válida.', 'sesion');
  const u = CacheService.getScriptCache().get('t_' + t);
  if (!u) throw err('La sesión venció. Entra de nuevo.', 'sesion');
  const f = buscarUsuario(u);
  if (!f || f.v[6] !== 'SI') throw err('Tu usuario está dado de baja.', 'sesion');
  const pu = publico(f.v);
  pu.token = t;
  return pu;
}

function logout(d, s) {
  CacheService.getScriptCache().remove('t_' + s.token);
  return { ok: true };
}

function cambiarClave(d, s) {
  const f = buscarUsuario(s.usuario);
  if (!claveCorrecta(String(d.actual || ''), String(f.v[4]), f.v[5])) throw err('La contraseña actual no es correcta.');
  const m = claveValida(d.nueva, s.usuario);
  if (m) throw err(m);
  if (String(d.nueva) === String(d.actual)) throw err('La contraseña nueva debe ser distinta de la actual.');
  const sal = aleatorio(16);
  ponerUsuario(f.fila, { sal: sal, hash: hashClave(String(d.nueva), sal), cambiar: 'NO' });
  bitacora(s.usuario, 'cambio_clave', '');
  return { ok: true };
}

/* ------------------------------------------------------------------ administración (solo supervisor) */
function adminUsuarios() {
  const v = hoja(H_USUARIOS, CAB_USUARIOS).getDataRange().getValues().slice(1);     // lectura directa: aquí sí se quiere el «último acceso» al día
  return { ok: true, usuarios: v.filter(function (x) { return x[0]; }).map(publico) };
}

function siguienteVid() {
  let max = 0;
  usuarios().forEach(function (v) { const m = /^V(\d+)$/.exec(String(v[3])); if (m) max = Math.max(max, parseInt(m[1], 10)); });
  // el número nunca se reutiliza, ni aunque se borre el último usuario: la hoja de un ID viejo conserva sus leads
  const prop = PropertiesService.getScriptProperties();
  const sig = Math.max(max, parseInt(prop.getProperty('ultimo_vid') || '0', 10)) + 1;
  prop.setProperty('ultimo_vid', String(sig));
  return 'V' + ('000' + sig).slice(-3);
}

function adminCrearUsuario(d, s) {
  let u = norm(d.usuario);
  if (u.indexOf('@') < 0) u += DOMINIO;       // basta escribir la primera parte del correo
  const nombre = texto(d.nombre, 60).trim(), rol = d.rol === 'supervisor' ? 'supervisor' : 'vendedor';
  if (!usuarioValido(u)) throw err('El usuario debe ser un correo @dreamtravel.com.gt: letras, números, punto, guion o guion bajo (sin espacios ni tildes).');
  if (!nombre) throw err('Escribe el nombre.');
  if (buscarUsuario(u)) throw err('Ese usuario ya existe.');
  const temp = aleatorio(10) + '7';
  const sal = aleatorio(16);
  const vid = rol === 'vendedor' ? siguienteVid() : '';
  anexar(hoja(H_USUARIOS, CAB_USUARIOS), [u, nombre, rol, vid, sal, hashClave(temp, sal), 'SI', 'SI', ahora(), '']);
  soltarUsuarios();
  bitacora(s.usuario, 'usuario_creado', u + ' (' + rol + ')');
  return { ok: true, usuario: u, vid: vid, clave_temporal: temp };
}

function adminEstadoUsuario(d, s) {
  const f = buscarUsuarioFlexible(norm(d.usuario));
  if (!f) throw err('No existe ese usuario.');
  if (norm(f.v[0]) === norm(s.usuario)) throw err('No puedes darte de baja a ti mismo.');
  ponerUsuario(f.fila, { activo: d.activo ? 'SI' : 'NO' });
  bitacora(s.usuario, d.activo ? 'usuario_alta' : 'usuario_baja', norm(d.usuario));
  return { ok: true };
}

function adminResetClave(d, s) {
  const f = buscarUsuarioFlexible(norm(d.usuario));
  if (!f) throw err('No existe ese usuario.');
  const temp = aleatorio(10) + '7', sal = aleatorio(16);
  ponerUsuario(f.fila, { sal: sal, hash: hashClave(temp, sal), cambiar: 'SI' });
  CacheService.getScriptCache().remove('ni_' + norm(d.usuario).replace(/[^a-z0-9._-]/g, '_').slice(0, 60));
  bitacora(s.usuario, 'clave_reiniciada', norm(d.usuario));
  return { ok: true, clave_temporal: temp };
}

function adminBorrarUsuario(d, s) {
  const f = buscarUsuarioFlexible(norm(d.usuario));
  if (!f) throw err('No existe ese usuario.');
  if (norm(f.v[0]) === norm(s.usuario)) throw err('No puedes borrarte a ti mismo.');
  if (f.v[2] === 'supervisor' && f.v[6] === 'SI') {
    const otros = usuarios().filter(function (v) { return v[0] && v[2] === 'supervisor' && v[6] === 'SI' && norm(v[0]) !== norm(d.usuario); });
    if (!otros.length) throw err('Debe quedar al menos un supervisor activo.');
  }
  hoja(H_USUARIOS, CAB_USUARIOS).deleteRow(f.fila);
  soltarUsuarios();
  bitacora(s.usuario, 'usuario_borrado', norm(d.usuario) + ' (hoja ' + (f.v[3] || '-') + ' se conserva)');
  return { ok: true };
}

/* ------------------------------------------------------------------ libros y pestañas */
function periodoValido(p) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(p)); }

function libros() {
  const h = hoja(H_LIBROS, ['periodo', 'id_libro', 'url', 'creado']);
  const m = {};
  filas(h).forEach(function (v) { if (v[0]) m[String(v[0])] = { id: v[1], url: v[2] }; });
  return m;
}

function abrirLibro(periodo, crear) {
  const m = libros();
  if (m[periodo]) return SpreadsheetApp.openById(m[periodo].id);
  if (!crear) return null;
  const lib = SpreadsheetApp.create('Proyecciones D&T ' + periodo);
  try {
    const arch = DriveApp.getFileById(base().getId());
    const padres = arch.getParents();
    if (padres.hasNext()) DriveApp.getFileById(lib.getId()).moveTo(padres.next());
  } catch (x) {}
  anexar(hoja(H_LIBROS, ['periodo', 'id_libro', 'url', 'creado']), [periodo, lib.getId(), lib.getUrl(), ahora()]);
  return lib;
}

function pestana(lib, vid, crear) {
  let h = lib.getSheetByName(vid);
  if (!h && crear) {
    h = lib.insertSheet(vid);
    h.getRange(1, 1, 1, COLS.length).setValues([COLS]);
    try {
      h.setFrozenRows(1);
      h.getRange(1, 1, 2000, COLS.length).setNumberFormat('@');           // texto plano: nada se evalúa como fórmula
      h.getRange(1, 6, 2000, 1).setNumberFormat('#,##0.00');
      h.protect().setDescription('Solo la app escribe aquí').setWarningOnly(true);
    } catch (x) {}
  }
  return h;
}

function vendedoresActivos() {
  return usuarios().filter(function (v) { return v[0] && v[2] === 'vendedor' && v[6] === 'SI'; })
    .map(function (v) { return { vid: v[3], nombre: v[1], usuario: v[0] }; });
}

function adminCrearLibro(d, s) {
  if (!periodoValido(d.periodo)) throw err('Periodo no válido (aaaa-mm).');
  const lib = abrirLibro(d.periodo, true);
  const creadas = [];
  vendedoresActivos().forEach(function (v) {
    const ya = lib.getSheetByName(v.vid);
    const h = pestana(lib, v.vid, true);
    if (!ya) creadas.push(v.vid);
    else if (h.isSheetHidden && h.isSheetHidden()) { /* una pestaña dada de baja se reactiva solo con admin_crear_hoja */ }
  });
  limpiarSobrante(lib);
  bitacora(s.usuario, 'libro', d.periodo + ' pestañas nuevas: ' + creadas.length);
  return { ok: true, periodo: d.periodo, url: lib.getUrl(), creadas: creadas.length };
}

/* Un libro nuevo trae una hoja vacía («Hoja 1», «Sheet1»…, según el idioma de la cuenta): se quita cuando ya hay pestañas de vendedores. */
function limpiarSobrante(lib) {
  lib.getSheets().forEach(function (h) {
    if (!/^V\d{3,6}$/.test(h.getName()) && lib.getSheets().length > 1) { try { lib.deleteSheet(h); } catch (x) {} }
  });
}

function vendedorPorVid(vid) {
  const v = usuarios().filter(function (x) { return x[3] === vid && x[2] === 'vendedor'; })[0];
  return v ? { vid: v[3], nombre: v[1], activo: v[6] === 'SI' } : null;
}

function adminCrearHoja(d, s) {
  if (!periodoValido(d.periodo)) throw err('Periodo no válido (aaaa-mm).');
  const v = vendedorPorVid(String(d.vid));
  if (!v) throw err('No existe ese vendedor.');
  const lib = abrirLibro(d.periodo, true);
  const h = pestana(lib, v.vid, true);
  try { if (h.isSheetHidden()) h.showSheet(); } catch (x) {}
  limpiarSobrante(lib);
  bitacora(s.usuario, 'hoja_creada', d.periodo + ' ' + v.vid);
  return { ok: true };
}

function adminBajaHoja(d, s) {
  if (!periodoValido(d.periodo)) throw err('Periodo no válido (aaaa-mm).');
  const lib = abrirLibro(d.periodo, false);
  const h = lib && pestana(lib, String(d.vid), false);
  if (!h) throw err('Esa hoja no existe.');
  try { h.hideSheet(); } catch (x) { throw err('No se pudo dar de baja la hoja (debe quedar otra visible en el libro).'); }
  bitacora(s.usuario, 'hoja_baja', d.periodo + ' ' + d.vid);
  return { ok: true };
}

function oculta(h) { try { return h.isSheetHidden(); } catch (x) { return false; } }

function adminHojas(d) {
  const m = libros(), out = [];
  const solo = d && periodoValido(d.periodo) ? String(d.periodo) : null;     // con un periodo solo se abre ese libro (más rápido)
  Object.keys(m).sort().forEach(function (p) {
    if (solo && p !== solo) return;
    let lib = null;
    try { lib = SpreadsheetApp.openById(m[p].id); } catch (x) { return; }
    lib.getSheets().forEach(function (h) {
      if (/^V\d+$/.test(h.getName())) out.push({ periodo: p, vid: h.getName(), baja: oculta(h), filas: Math.max(0, h.getLastRow() - 1) });
    });
  });
  return { ok: true, libros: Object.keys(m).sort().map(function (p) { return { periodo: p, url: m[p].url }; }), hojas: out };
}

/* ------------------------------------------------------------------ sincronización */
function numero(v) { const x = Number(v); return isFinite(x) ? x : NaN; }

function validarFila(dd) {
  const f = texto(dd.fecha, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) throw err('Fecha no válida.');
  const monto = numero(dd.monto);
  if (!(monto >= 0 && monto <= 1e9)) throw err('Monto no válido.');
  const lead = texto(dd.lead, 500).trim();
  if (!lead) throw err('Falta el lead.');
  return { fecha: f, asesor: texto(dd.asesor, 60), lead: lead, campana: texto(dd.campana, 200), monto: Math.round(monto * 100) / 100 };
}

function buscarFila(h, id) {
  const v = h.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) if (String(v[i][0]) === id) return { fila: i + 1, v: v[i] };
  return null;
}

function aplicarOp(op, s, cache) {
  if (!op || typeof op !== 'object') throw err('Operación no válida.');
  const k = op.k, p = String(op.p || ''), vid = String(op.v || ''), id = String(op.id || '');
  if (!periodoValido(p)) throw err('Periodo no válido.');
  if (!/^[A-Za-z0-9]{6,20}$/.test(id)) throw err('ID no válido.');
  if (!/^V\d{3,6}$/.test(vid)) throw err('Vendedor no válido.');
  if (s.rol === 'vendedor' && (k === 'est' || vid !== s.vid)) throw err('No tienes permiso para esto.', 'permiso');
  if (s.rol === 'supervisor' && k === 'up') throw err('El supervisor no escribe los leads de los vendedores.', 'permiso');
  const clave = p + '|' + vid;
  if (!(clave in cache)) {
    const lib = abrirLibro(p, false);
    cache[clave] = lib ? pestana(lib, vid, false) || null : null;
  }
  const h = cache[clave];
  if (!h) { const e = err('La hoja de ' + p + ' todavía no está creada. Avisa al supervisor.', 'sin_hoja'); throw e; }
  if (oculta(h)) throw err('La hoja de ' + p + ' fue dada de baja.', 'hoja_baja');
  const ex = buscarFila(h, id);
  const t = ahora();
  if (k === 'up') {
    const dd = validarFila(op.d || {});
    if (ex) {
      if (ex.v[6] !== 'activa') { const e = err('El supervisor ya verificó este lead; no se puede modificar.', 'verificada'); e.descartar = true; throw e; }
      escribir(h, ex.fila, [id, dd.fecha, dd.asesor, dd.lead, dd.campana, dd.monto, 'activa', ex.v[7], t, s.usuario], [6]);
    } else {
      anexar(h, [id, dd.fecha, dd.asesor, dd.lead, dd.campana, dd.monto, 'activa', '', t, s.usuario], [6]);
    }
    return;
  }
  if (k === 'del') {
    if (!ex) return;
    if (s.rol === 'vendedor' && ex.v[6] !== 'activa') { const e = err('El supervisor ya verificó este lead; no se puede borrar.', 'verificada'); e.descartar = true; throw e; }
    h.deleteRow(ex.fila);
    return;
  }
  if (k === 'est') {
    if (!ex) throw err('Ese lead ya no existe en la hoja.', 'no_existe');
    const est = norm(op.estado);
    if (ESTADOS.indexOf(est) < 0) throw err('Estado no válido.');
    const rg = h.getRange(ex.fila, 7, 1, 4); rg.setNumberFormat('@'); rg.setValues([[est, texto(op.obs, 300), t, s.usuario]]);
    return;
  }
  throw err('Operación desconocida.');
}

function aplicarMetas(metas, s) {
  const h = hoja(H_METAS, ['vid', 'periodo', 'mes', 'sem']);
  const v = h.getDataRange().getValues();
  metas.forEach(function (m) {
    const vid = String(m.v || ''), p = String(m.p || '');
    if (!/^V\d{3,6}$/.test(vid) || !periodoValido(p)) throw err('Meta no válida.');
    const mes = numero(m.mes), sem = m.sem == null || m.sem === '' ? '' : numero(m.sem);
    if (!(mes >= 0 && mes <= 1e9) || (sem !== '' && !(sem >= 0 && sem <= 1e9))) throw err('Meta no válida.');
    let fila = 0;
    for (let i = 1; i < v.length; i++) if (String(v[i][0]) === vid && String(v[i][1]) === p) { fila = i + 1; break; }
    if (fila) h.getRange(fila, 1, 1, 4).setValues([[vid, p, mes, sem]]);
    else { h.appendRow([vid, p, mes, sem]); v.push([vid, p, mes, sem]); }  // vid y periodo ya validados: no pueden ser fórmulas
  });
  bitacora(s.usuario, 'metas', metas.length + ' cambios');
}

function sincronizar(d, s) {
  const ops = Array.isArray(d.ops) ? d.ops : [];
  if (ops.length > MAX_OPS) throw err('Demasiados cambios en una sola vez.');
  const resultados = [], cache = {};
  let cambios = 0;
  ops.forEach(function (op, i) {
    try { aplicarOp(op, s, cache); resultados.push({ i: i, ok: true }); cambios++; }
    catch (ex) {
      if (!ex.esMio) throw ex;
      resultados.push({ i: i, ok: false, motivo: ex.codigo, msg: ex.message, descartar: !!ex.descartar });
    }
  });
  if (cambios && s.rol === 'supervisor') bitacora(s.usuario, 'verificacion', cambios + ' cambios');
  if (Array.isArray(d.metas) && d.metas.length) {
    if (s.rol !== 'supervisor') throw err('Solo el supervisor cambia las metas.', 'permiso');
    aplicarMetas(d.metas, s);
  }
  // lectura
  const periodos = (Array.isArray(d.periodos) ? d.periodos : []).filter(periodoValido).slice(0, MAX_PERIODOS);
  const lectura = {}, hojasInfo = [];
  periodos.forEach(function (p) {
    const lib = abrirLibro(p, false);
    if (!lib) return;
    lib.getSheets().forEach(function (h) {
      const vid = h.getName();
      if (!/^V\d{3,6}$/.test(vid)) return;
      if (s.rol === 'vendedor' && vid !== s.vid) return;
      const baja = oculta(h);
      hojasInfo.push({ p: p, v: vid, baja: baja });
      if (baja) return;
      const v = h.getDataRange().getValues().slice(1).filter(function (r) { return r[0]; }).map(function (r) {
        return [String(r[0]), fechaIso(r[1]), String(r[2]), String(r[3]), String(r[4]), Number(r[5]) || 0, String(r[6] || 'activa'),
          String(r[7] || ''), String(r[8] || ''), String(r[9] || '')];
      });
      (lectura[p] = lectura[p] || {})[vid] = v;
    });
  });
  const todos = vendedoresActivos();
  const metasHoja = filas(hoja(H_METAS, ['vid', 'periodo', 'mes', 'sem'])).filter(function (r) { return r[0]; })
    .filter(function (r) { return s.rol === 'supervisor' || r[0] === s.vid; })
    .map(function (r) { return { v: String(r[0]), p: String(r[1]), mes: Number(r[2]) || 0, sem: r[3] === '' || r[3] == null ? null : Number(r[3]) }; });
  const libs = libros();
  return {
    ok: true, hora: ahora(), resultados: resultados, filas: lectura, hojas: hojasInfo, metas: metasHoja, config: leerConfig(),
    periodos_con_libro: Object.keys(libs).sort(),
    vendedores: (s.rol === 'supervisor' ? todos : todos.filter(function (v) { return v.vid === s.vid; })).map(function (v) { return { vid: v.vid, nombre: v.nombre }; }),
  };
}

/* Configuración común a todos (webhook de Bitrix24 y campo de la campaña). La fija el supervisor; cada sincronización la
   entrega a todos los usuarios, así que cambiarla una vez la cambia para todos. Se guarda en las propiedades del script. */
function leerConfig() {
  const p = PropertiesService.getScriptProperties();
  return { bitrix_webhook: p.getProperty('cfg_webhook') || '', campo_campana: p.getProperty('cfg_campo') || '' };
}
function adminConfig(d, s) {
  const w = String(d.bitrix_webhook == null ? '' : d.bitrix_webhook).trim();
  if (w && !/^https:\/\/[A-Za-z0-9.-]+\/rest\/\d+\/[^\/\s?#]+\/?$/.test(w)) throw err('El webhook no es válido. Debe verse así: https://tu-portal.bitrix24.es/rest/1/xxxxxxxx/');
  const campo = texto(d.campo_campana, 80).trim();
  const p = PropertiesService.getScriptProperties();
  p.setProperty('cfg_webhook', w ? w.replace(/\/?$/, '/') : '');
  p.setProperty('cfg_campo', campo);
  bitacora(s.usuario, 'config', w ? 'webhook actualizado' : 'webhook quitado');
  return { ok: true, config: leerConfig() };
}

function fechaIso(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return String(v || '').slice(0, 10);
}

/* ------------------------------------------------------------------ instalación (se ejecuta una vez a mano) */
/**
 * Prepara las pestañas de la Base y crea el usuario «supervisor» con una contraseña temporal
 * (la verás en Ver > Registros de ejecución). La app te obliga a cambiarla al entrar.
 */
function configurar() {
  hoja(H_USUARIOS, CAB_USUARIOS);
  hoja(H_LIBROS, ['periodo', 'id_libro', 'url', 'creado']);
  hoja(H_METAS, ['vid', 'periodo', 'mes', 'sem']);
  hoja(H_BIT, ['fecha', 'usuario', 'accion', 'detalle']);
  if (buscarUsuario('supervisor')) { Logger.log('Ya existe el usuario «supervisor». No se cambió nada.'); return; }
  const temp = aleatorio(10) + '7', sal = aleatorio(16);
  anexar(hoja(H_USUARIOS, CAB_USUARIOS), ['supervisor', 'Supervisor', 'supervisor', '', sal, hashClave(temp, sal), 'SI', 'SI', ahora(), '']);
  soltarUsuarios();
  const sobra = base().getSheetByName('Hoja 1') || base().getSheetByName('Sheet1');
  if (sobra && base().getSheets().length > 1) { try { base().deleteSheet(sobra); } catch (x) {} }
  Logger.log('Listo. Usuario: supervisor   Contraseña temporal: ' + temp + '   (la app te pedirá cambiarla)');
}

/**
 * Si el supervisor olvida su contraseña: elige esta función arriba (en lugar de «configurar») y pulsa Ejecutar.
 * Devuelve una contraseña temporal nueva en Ver > Registros de ejecución. Sirve para el usuario «supervisor»
 * o para el correo de supervisor que pongas en la primera línea.
 */
function reiniciarSupervisor() {
  const usuario = 'supervisor';          // cambia esto por el correo si tu supervisor tiene uno, por ejemplo 'ana@dreamtravel.com.gt'
  const f = buscarUsuario(usuario);
  if (!f) { Logger.log('No existe el usuario «' + usuario + '». Revisa la hoja Usuarios.'); return; }
  const temp = aleatorio(10) + '7', sal = aleatorio(16);
  ponerUsuario(f.fila, { sal: sal, hash: hashClave(temp, sal), cambiar: 'SI', activo: 'SI' });
  CacheService.getScriptCache().remove('ni_' + norm(usuario).replace(/[^a-z0-9._-]/g, '_').slice(0, 60));
  bitacora('manual', 'supervisor_reiniciado', usuario);
  Logger.log('Listo. Usuario: ' + usuario + '   Contraseña temporal: ' + temp + '   (la app te pedirá cambiarla)');
}
