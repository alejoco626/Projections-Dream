/* Modo compartido: pantalla de acceso, indicador de sincronización y página «Hojas y usuarios» (solo supervisor). */
'use strict';
const Nube = {
  activo() { return !!(S.estado && S.estado.nube && S.estado.nube.activo); },
  rol() { return this.activo() ? S.estado.nube.rol : ''; },
};

/* ------------------------------------------------------------------ acceso (usuario y contraseña) */
const Acceso = {
  mostrar() {
    return new Promise((listo) => {
      const raiz = $('#acceso'); raiz.hidden = false; raiz.classList.remove('sale');
      const fin = async () => { S.estado = await API.estado(); raiz.classList.add('sale'); setTimeout(() => { raiz.hidden = true; vaciar(raiz); }, 220); listo(); };
      const pintar = () => (S.estado.nube.pantalla === 'cambiar' ? this.cambiar(raiz, fin) : this.entrar(raiz, fin));
      this._pintar = pintar; pintar();
    });
  },
  marco(titulo, sub, ...hijos) {
    return h('div', { class: 'acceso-card' },
      h('div', { class: 'acceso-logo', 'aria-hidden': 'true' }, h('svg', { viewBox: '0 0 40 40', width: 44, height: 44 }, h('rect', { width: 40, height: 40, rx: 11, fill: 'var(--azul)' }), h('path', { d: 'M9 28 L16 19 L21 23 L31 11', fill: 'none', stroke: '#fff', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }), h('circle', { cx: 31, cy: 11, r: 3, fill: '#E5A0AC' }))),
      h('h1', null, titulo), h('p', { class: 'muted', style: { margin: '0 0 18px' } }, sub), hijos);
  },
  clave(placeholder, etiqueta) {
    const inp = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder, 'aria-label': etiqueta });
    const ojo = h('button', { class: 'ojo', type: 'button', 'aria-label': 'Mostrar contraseña', onclick: () => { const ver = inp.type === 'password'; inp.type = ver ? 'text' : 'password'; ojo.classList.toggle('on', ver); } }, icono('M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', { width: 18, height: 18 }));
    return { inp, caja: h('div', { class: 'clave-caja' }, inp, ojo) };
  },
  entrar(raiz, fin) {
    const usu = h('input', { type: 'text', autocomplete: 'username', spellcheck: 'false', autocapitalize: 'none', placeholder: 'tu correo, ej. ana@dreamtravel.com.gt', 'aria-label': 'Usuario' });
    const c = this.clave('tu contraseña', 'Contraseña'); const err = h('div', { class: 'acceso-error', role: 'alert' });
    const btn = boton('Entrar', null, 'primario grande'); const campos = { usuario: usu, clave: c.inp };
    const enviar = enCurso(btn, async () => {
      err.textContent = ''; const r = await API.nube_entrar(usu.value, c.inp.value);
      if (r.error) { err.textContent = r.error; const e = campos[r.campo]; if (e) { e.classList.add('malo'); e.focus(); setTimeout(() => e.classList.remove('malo'), 1400); } c.inp.select(); return; }
      S.estado = await API.estado(); if (r.cambiar) return this._pintar(); fin();
    });
    btn.onclick = enviar;
    [usu, c.inp].forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') enviar(); }));
    const srv = h('input', { type: 'text', value: S.estado.nube.url, spellcheck: 'false', 'aria-label': 'Dirección del servidor' }); const cajaSrv = h('div', { class: 'acceso-srv', hidden: true }, h('label', { class: 'et' }, 'Dirección del servidor (la da el supervisor)'), srv,
      h('div', { class: 'hl', style: { marginTop: '8px' } }, boton('Guardar dirección', async () => { const x = await API.nube_guardar_url(srv.value); if (x.error) return toast(x.error, { err: true }); S.estado = await API.estado(); if (x.quitada) { raiz.hidden = true; location.reload(); return; } toast(x.conexion ? 'Servidor encontrado' : (x.aviso || 'No se pudo comprobar la conexión'), { err: !x.conexion }); }, 'chico')));
    vaciar(raiz).appendChild(this.marco('Entrar', 'Escribe el usuario y la contraseña que te dio el supervisor.',
      h('label', { class: 'et' }, 'Usuario'), usu, h('div', { style: { height: '12px' } }), h('label', { class: 'et' }, 'Contraseña'), c.caja, err, btn,
      h('button', { class: 'enlace-suave', type: 'button', onclick: () => { cajaSrv.hidden = !cajaSrv.hidden; } }, 'Dirección del servidor'), cajaSrv));
    setTimeout(() => usu.focus(), 60);
  },
  cambiar(raiz, fin) {
    const a = this.clave('contraseña nueva', 'Contraseña nueva'), b = this.clave('repite la contraseña', 'Repetir contraseña'); const err = h('div', { class: 'acceso-error', role: 'alert' }); const btn = boton('Guardar y entrar', null, 'primario grande');
    const enviar = enCurso(btn, async () => {
      err.textContent = ''; if (a.inp.value !== b.inp.value) { err.textContent = 'Las dos contraseñas no coinciden.'; b.inp.classList.add('malo'); setTimeout(() => b.inp.classList.remove('malo'), 1400); return; }
      const r = await API.nube_cambiar_clave(null, a.inp.value); if (r.error) { err.textContent = r.error; return; } fin();
    });
    btn.onclick = enviar; [a.inp, b.inp].forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') enviar(); }));
    vaciar(raiz).appendChild(this.marco('Crea tu contraseña', 'La contraseña temporal solo sirve para entrar esta primera vez. Elige una que solo tú conozcas.',
      h('label', { class: 'et' }, 'Contraseña nueva'), a.caja, h('div', { style: { height: '12px' } }), h('label', { class: 'et' }, 'Repítela'), b.caja,
      h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '10px 2px 0' } }, 'Mínimo 8 caracteres, con letras y números.'), err, btn));
    setTimeout(() => a.inp.focus(), 60);
  },
};

/* ------------------------------------------------------------------ usuario y sincronización en la barra lateral */
const Sync = {
  _ver: null, _avisos: '', _t: null,
  iniciar() {
    const caja = $('#usuario');
    if (!Nube.activo()) {       // modo local: avisa dónde se activa el trabajo compartido
      caja.hidden = false; vaciar(caja).append(h('div', { class: 'usuario-nombre' }, 'Modo local'), h('div', { class: 'usuario-rol' }, 'Solo en este equipo'),
        h('button', { class: 'sync-btn', type: 'button', onclick: () => app.ir('config') }, h('i', { class: 'sync-punto sin' }), h('span', { class: 'sync-txt' }, 'Activar trabajo compartido'))); return;
    }
    const n = S.estado.nube; caja.hidden = false;
    this.estadoEl = h('span', { class: 'sync-txt' }); this.punto = h('i', { class: 'sync-punto' });
    this.btnSync = h('button', { class: 'sync-btn', type: 'button', 'aria-label': 'Sincronizar ahora', title: 'Sincronizar ahora', onclick: () => this.ahora(true) }, this.punto, this.estadoEl);
    vaciar(caja).append(h('div', { class: 'usuario-nombre' }, n.nombre), h('div', { class: 'usuario-rol' }, n.rol === 'supervisor' ? 'Supervisor' : 'Vendedor/a'), this.btnSync,
      h('button', { class: 'salir', type: 'button', onclick: () => this.salir() }, 'Cerrar sesión'));
    clearInterval(this._t); this.sondear(); this._t = setInterval(() => this.sondear(), 5000);
  },
  async salir() {
    const r = await API.nube_sync_estado();
    const msg = r && r.pendientes ? `Tienes ${r.pendientes} cambio(s) sin enviar. Se intentarán enviar antes de cerrar y, si no hay internet, se conservan en este equipo.\n\n¿Cerrar la sesión?` : '¿Cerrar la sesión?';
    if (!(await confirmar(msg, { titulo: 'Cerrar sesión', si: 'Cerrar sesión' }))) return;
    clearInterval(this._t); await API.nube_salir(); location.reload();
  },
  async ahora(manual) {
    if (this.btnSync) this.btnSync.classList.add('girando'); const r = await API.nube_sincronizar();
    if (manual && r && r.error) toast(r.error, { err: true });
    await this.sondear(true); if (this.btnSync) setTimeout(() => this.btnSync.classList.remove('girando'), 400);
  },
  async sondear(forzar) {
    if (!Nube.activo()) return; const r = await API.nube_sync_estado(); if (!r || !r.activo) return;
    const hora = r.ultima ? r.ultima.slice(11, 16) : null;
    let tx, cl = 'ok';
    if (r.ocupado) { tx = 'Sincronizando…'; cl = 'trabajo'; }
    else if (r.conectado === false) { tx = r.pendientes ? `Sin conexión · ${r.pendientes} pendiente(s)` : 'Sin conexión'; cl = 'sin'; }
    else if (r.error) { tx = 'No se pudo sincronizar'; cl = 'sin'; }
    else if (r.pendientes) { tx = `${r.pendientes} por enviar`; cl = 'trabajo'; }
    else tx = hora ? 'Sincronizado ' + hora : 'Sincronizado';
    this.estadoEl.textContent = tx; this.punto.className = 'sync-punto ' + cl; this.btnSync.title = r.error || 'Sincronizar ahora';
    const av = (r.avisos || []).join('\n'); if (av && av !== this._avisos) toast(r.avisos[0], { err: true, ms: 7000 }); this._avisos = av;
    if (this._ver !== null && r.version !== this._ver && !$('#modales').children.length && !forzar) { await refrescarEstado(); await app.actualizarPagina(); }
    else if (this._ver !== null && r.version !== this._ver && forzar) { await refrescarEstado(); await app.actualizarPagina(); }
    this._ver = r.version;
  },
};

/* ------------------------------------------------------------------ Hojas y usuarios (supervisor) */
/* Copia al portapapeles: primero desde Python (portapapeles del sistema), que es lo que sí funciona dentro de la ventana de
   escritorio; si no, con el navegador. Devuelve true si se copió. */
async function copiarTexto(texto) {
  try { const r = await API.copiar_texto(texto); if (r && r.ok) return true; } catch (e) { /* se prueba con el navegador */ }
  try { if (navigator.clipboard) { await navigator.clipboard.writeText(texto); return true; } } catch (e) { /* siguiente */ }
  const t = h('textarea', { readonly: true, style: { position: 'fixed', left: '-9999px', top: '0', opacity: '0' } }, texto);
  document.body.appendChild(t); t.focus(); t.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  t.remove(); return ok;
}
function claveTemporal(titulo, texto, usuario, clave) {
  const filaDato = (et, v) => h('div', { class: 'cred-fila' }, h('span', { class: 'cred-et' }, et), h('span', { class: 'clave-temp cred-val', onclick: (e) => { const r = document.createRange(); r.selectNodeContents(e.currentTarget); const sl = getSelection(); sl.removeAllRanges(); sl.addRange(r); } }, v));
  const credenciales = `Usuario: ${usuario}\nContraseña temporal: ${clave}`;
  return modal({ titulo, ancho: 520, cuerpo: [h('p', null, texto), filaDato('Usuario', usuario), filaDato('Contraseña', clave), h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Se muestra una sola vez. La persona tendrá que cambiar la contraseña al entrar.')],
    botones: [{ texto: 'Copiar usuario y contraseña', fn: async () => { toast((await copiarTexto(credenciales)) ? 'Copiado: usuario y contraseña' : 'No se pudo copiar; selecciona el texto y cópialo con Ctrl+C.', { err: false }); } }, { texto: 'Listo', tipo: 'primario', valor: true }] });
}
const mesLargo = (p) => { const [a, m] = p.split('-'); return S.estado.meses[+m - 1] + ' ' + a; };

const HojasPag = {
  id: 'hojas', titulo: 'Hojas y usuarios', skeleton: 'tabla',
  montar() {
    this.per = null;
    this.tU = Tabla({ multi: false, alto: 300, vacio: 'Todavía no hay usuarios.', onSel: (s) => this.selU(s), id: (f) => f.usuario,
      cols: [{ id: 'usuario', t: 'Usuario' }, { id: 'nombre', t: 'Nombre' }, { id: 'rol', t: 'Rol', render: (f) => (f.rol === 'supervisor' ? 'Supervisor' : 'Vendedor/a') }, { id: 'vid', t: 'ID hoja', cls: 'c', render: (f) => f.vid || '—' },
        { id: 'activo', t: 'Estado', render: (f) => h('span', { class: 'etq ' + (f.activo ? 'exitosa' : 'perdida') }, f.activo ? 'Activo' : 'De baja') }, { id: 'ultimo', t: 'Último acceso', cls: 'c', render: (f) => f.ultimo || 'Nunca' }] });
    this.bu = { nuevo: boton('Nuevo usuario', () => this.nuevoUsuario(), 'primario'), reset: boton('Reiniciar contraseña', () => this.reset()), baja: boton('Dar de baja', () => this.alternar(), 'rojo'), borrar: boton('Borrar usuario', () => this.borrar(), 'rojo') };
    this.tH = Tabla({ multi: false, alto: 300, vacio: 'Este mes todavía no tiene hojas. Pulsa «Crear libro del mes».', onSel: (s) => this.selH(s), id: (f) => f.vid,
      cols: [{ id: 'nombre', t: 'Vendedor/a', render: (f) => f.nombre }, { id: 'vid', t: 'Hoja', cls: 'c' }, { id: 'filas', t: 'Leads', cls: 'c' }, { id: 'baja', t: 'Estado', render: (f) => h('span', { class: 'etq ' + (f.baja ? 'perdida' : 'exitosa') }, f.baja ? 'De baja' : 'Activa') }] });
    this.selPer = h('select', { 'aria-label': 'Periodo' }); this.selPer.addEventListener('change', async () => { this.per = this.selPer.value; this.tH.set([]); const hj = await API.nube_hojas(this.per); if (hj.error) return avisar(hj.error); this.hojas = hj.hojas; this.pintarHojas(); });
    this.bh = { libro: boton('Crear libro del mes', () => this.crearLibro(), 'primario'), baja: boton('Dar de baja la hoja', () => this.bajaHoja(), 'rojo'), alta: boton('Reactivar hoja', () => this.altaHoja()) };
    this.cU = cab('Hojas y usuarios', 'Quién puede entrar y qué hojas existen cada mes', []);
    this.selU([]); this.selH([]);
    return h('div', { class: 'pag' }, this.cU.el,
      h('div', { class: 'card seccion' }, h('h2', null, 'Usuarios'), h('p', { class: 'ayuda' }, 'Cada vendedor/a entra con su usuario y contraseña y solo ve sus propios leads. Tú ves todo y verificas.'), h('div', { class: 'card tabla-caja', style: { boxShadow: 'none' } }, this.tU.el), h('div', { class: 'hl', style: { marginTop: '12px' } }, this.bu.nuevo, this.bu.reset, this.bu.baja, this.bu.borrar)),
      h('div', { class: 'card seccion' }, h('h2', null, 'Hojas de cada mes'), h('p', { class: 'ayuda' }, 'Cada mes se crea un libro nuevo en Google con una hoja por vendedor/a, para que no se acumulen los datos. Una hoja dada de baja deja de recibir leads, pero conserva lo que tenía.'),
        h('div', { class: 'hl', style: { marginBottom: '12px' } }, h('div', { style: { width: '220px' } }, this.selPer), this.bh.libro, this.bh.baja, this.bh.alta), h('div', { class: 'card tabla-caja', style: { boxShadow: 'none' } }, this.tH.el)));
  },
  selU(s) { if (!this.bu) return; const f = s.length ? this.tU.filas.find((x) => x.usuario === s[0]) : null; this.bu.reset.disabled = !f; this.bu.borrar.disabled = !f || f.usuario === S.estado.nube.usuario; this.bu.baja.disabled = !f || f.usuario === S.estado.nube.usuario; this.bu.baja.textContent = f && !f.activo ? 'Dar de alta' : 'Dar de baja'; this.bu.baja.className = 'btn ' + (f && !f.activo ? '' : 'rojo'); },
  selH(s) { if (!this.bh) return; const f = s.length ? this.tH.filas.find((x) => x.vid === s[0]) : null; this.bh.baja.disabled = !f || f.baja; this.bh.alta.disabled = !f || !f.baja; },
  async actualizar() {
    const hoy = new Date(); const actual = `${S.estado.vista.anio}-${String(S.estado.vista.mes_principal + 1).padStart(2, '0')}`;
    const per0 = this.per || actual;     // solo se piden las hojas del mes elegido: abrir todos los libros de Google es lo que más tarda
    const [u, hj] = await Promise.all([API.nube_usuarios(), API.nube_hojas(per0)]); if (u.error) return avisar(u.error); if (hj.error) return avisar(hj.error);
    this.users = u.usuarios; this.hojas = hj.hojas; this.libros = hj.libros.map((l) => l.periodo);
    this.tU.set(u.usuarios.map((x) => Object.assign({}, x, { ultimo: x.ultimo ? x.ultimo.slice(0, 16) : '' })));
    const pers = new Set(this.libros); pers.add(actual);
    pers.add(`${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}`);
    const lista = [...pers].sort().reverse(); if (!this.per || !lista.includes(this.per)) this.per = lista.includes(actual) ? actual : lista[0];
    vaciar(this.selPer).append(...lista.map((p) => h('option', { value: p }, mesLargo(p) + (this.libros.includes(p) ? '' : ' (sin crear)')))); this.selPer.value = this.per;
    this.cU.sub.textContent = `${u.usuarios.filter((x) => x.activo).length} usuario(s) activo(s) · ${this.libros.length} libro(s)`;
    this.pintarHojas();
  },
  pintarHojas() {
    const nombre = (vid) => { const x = (this.users || []).find((y) => y.vid === vid); return x ? x.nombre : vid; };
    const filas = (this.hojas || []).filter((x) => x.periodo === this.per).map((x) => ({ vid: x.vid, nombre: nombre(x.vid), filas: x.filas, baja: x.baja }));
    this.tH.set(filas); this.bh.libro.textContent = this.libros.includes(this.per) ? 'Crear hojas que faltan' : 'Crear libro del mes';
  },
  async nuevoUsuario() {
    const usu = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'ej. ana.lopez', 'aria-label': 'Usuario (antes de la arroba)' }), nom = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Nombre que verá el equipo', 'aria-label': 'Nombre' });
    const rol = selectEl([{ id: 'vendedor', label: 'Vendedor/a' }, { id: 'supervisor', label: 'Supervisor' }], 'vendedor', () => {}, { 'aria-label': 'Rol' });
    const campos = { usuario: usu, nombre: nom };
    modal({ titulo: 'Nuevo usuario', cuerpo: h('div', { class: 'fila-campos' }, h('div', null, h('label', { class: 'et' }, 'Usuario (correo de la empresa)'), h('div', { class: 'correo-caja' }, usu, h('span', { class: 'correo-dom' }, '@dreamtravel.com.gt'))), h('div', null, h('label', { class: 'et' }, 'Nombre'), nom), h('div', null, h('label', { class: 'et' }, 'Rol'), rol)),
      botones: [{ texto: 'Cancelar', valor: false }, { texto: 'Crear', tipo: 'primario', fn: async (cerrar) => {
        const r = await API.nube_crear_usuario(usu.value.trim().split('@')[0], nom.value, rol.value || 'vendedor'); if (r.error) { toast(r.error, { err: true }); const e = campos[r.campo]; if (e) e.focus(); return; }
        cerrar(true); await cambio(); await claveTemporal('Usuario creado', `Entrega estos datos a ${nom.value.trim()}:`, r.usuario, r.clave_temporal); } }] });
  },
  async reset() { const u = this.tU.sel[0]; if (!u) return; if (!(await confirmar(`¿Reiniciar la contraseña de «${u}»?\n\nLa actual deja de servir y se le pedirá crear una nueva al entrar.`, { titulo: 'Reiniciar contraseña', si: 'Reiniciar' }))) return;
    const r = await trabajar(this.bu.reset, () => API.nube_reset_clave(u)); if (r.error) return avisar(r.error); await claveTemporal('Contraseña reiniciada', `Nueva contraseña temporal de ${u}:`, u, r.clave_temporal);
    if (r.propia) { toast('Reiniciaste tu propia contraseña: vuelve a entrar.'); await API.nube_salir(); location.reload(); } },
  async alternar() { const u = this.tU.sel[0]; const f = this.tU.filas.find((x) => x.usuario === u); if (!f) return;
    if (f.activo && !(await confirmar(`¿Dar de baja a «${f.usuario}»?\n\nNo podrá entrar y su sesión se cierra al instante. Sus datos se conservan.`, { titulo: 'Dar de baja', si: 'Dar de baja', peligro: true }))) return;
    await trabajar(this.bu.baja, async () => { const r = await API.nube_estado_usuario(u, !f.activo); if (r.error) return avisar(r.error); await cambio(); toast(f.activo ? 'Usuario dado de baja' : 'Usuario dado de alta'); }); },
  async borrar() { const u = this.tU.sel[0]; const f = this.tU.filas.find((x) => x.usuario === u); if (!f) return;
    if (!(await confirmar(`¿Borrar a «${f.usuario}»?\n\nSe elimina el usuario y ya no podrá entrar. Los leads que ya registró se conservan en las hojas de Google. Esto no se puede deshacer; si solo quieres impedirle el acceso por un tiempo, usa «Dar de baja».`, { titulo: 'Borrar usuario', si: 'Borrar', peligro: true }))) return;
    await trabajar(this.bu.borrar, async () => { const r = await API.nube_borrar_usuario(u); if (r.error) return avisar(r.error); await cambio(); toast('Usuario borrado'); }); },
  async crearLibro() { if (!(await confirmar(`Se creará (si no existe) el libro de ${mesLargo(this.per)} con una hoja para cada vendedor/a activo/a.\n\nPuede tardar unos segundos.`, { titulo: 'Crear libro del mes', si: 'Crear' }))) return;
    await trabajar(this.bh.libro, async () => { const r = await API.nube_crear_libro(this.per); if (r.error) return avisar(r.error); await cambio(); toast(r.creadas ? `Hojas creadas: ${r.creadas}` : 'No faltaba ninguna hoja'); }); },
  async bajaHoja() { const v = this.tH.sel[0]; const f = this.tH.filas.find((x) => x.vid === v); if (!f) return;
    if (!(await confirmar(`¿Dar de baja la hoja de ${f.nombre} en ${mesLargo(this.per)}?\n\nDeja de recibir leads; lo que tiene se conserva.`, { titulo: 'Dar de baja la hoja', si: 'Dar de baja', peligro: true }))) return;
    await trabajar(this.bh.baja, async () => { const r = await API.nube_baja_hoja(this.per, v); if (r.error) return avisar(r.error); await cambio(); toast('Hoja dada de baja'); }); },
  async altaHoja() { const v = this.tH.sel[0]; if (!v) return; await trabajar(this.bh.alta, async () => { const r = await API.nube_crear_hoja(this.per, v); if (r.error) return avisar(r.error); await cambio(); toast('Hoja reactivada'); }); },
};
PAGINAS.hojas = HojasPag;
