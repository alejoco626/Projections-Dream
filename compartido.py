# -*- coding: utf-8 -*-
"""
Modo compartido: vendedoras y supervisor trabajan sobre las mismas hojas de Google (servidor/Code.gs).

Idea central: la app siempre trabaja con una COPIA LOCAL (un archivo por usuario en la carpeta «compartido») y la
sincroniza por DIFERENCIAS. Para cada registro se recuerda el «hash» de lo último que el servidor tiene
(datos["compartido"]["synced"]); lo que difiere es lo pendiente por subir. Así:
  - sin internet todo sigue funcionando y lo pendiente se sube solo al volver (la copia pendiente ES el archivo local);
  - subir dos veces lo mismo no duplica nada;
  - importar, editar o borrar no necesitan avisar a nadie: la diferencia se detecta sola.

Quién es dueño de qué (el servidor lo vuelve a validar, esto solo evita errores y mensajes tardíos):
  vendedora  : fecha, lead, campaña y monto de SUS registros. El estado (Activa / Perdida / Exitosa) y la observación vienen del servidor.
  supervisor : el estado y la observación de todos. No escribe leads de las vendedoras.
"""
import hashlib
import json
import os
import re
import threading
from datetime import date

import nube
import nucleo as n
from nube import ErrorNube, SinConexion

INTERVALO_SEG = 60
LOTE = 200
DOMINIO_USUARIOS = "@dreamtravel.com.gt"
VETO = {
    "vendedor": {"marcar": "Solo el supervisor verifica el estado de los leads.",
                 "guardar_vendedor": "Solo el supervisor cambia las metas.",
                 "eliminar_vendedor": "Los vendedores los administra el supervisor.",
                 "guardar_conexion": "El webhook de Bitrix24 lo administra el supervisor y se aplica a todos.",
                 "vaciar_periodo": "No disponible en modo compartido.", "borrar_todo": "No disponible en modo compartido."},
    "supervisor": {"guardar_proyeccion": "Los leads los cargan las vendedoras; tú solo verificas.",
                   "imp_aplicar": "Los leads los cargan las vendedoras; tú solo verificas.",
                   "eliminar": "El supervisor no borra leads: cámbiales el estado o devuélvelos a Seguimiento.",
                   "deshacer": "No disponible para el supervisor en modo compartido.",
                   "restaurar_regresos": "No disponible para el supervisor en modo compartido.",
                   "eliminar_vendedor": "Los vendedores se administran en «Hojas y usuarios».",
                   "vaciar_periodo": "No disponible en modo compartido.", "borrar_todo": "No disponible en modo compartido."},
}


def _h(*partes):
    return hashlib.sha1(json.dumps(partes, ensure_ascii=False).encode("utf-8")).hexdigest()[:16]


def h_datos(r):
    return _h(r.get("fecha"), r.get("lead"), r.get("campana") or "", round(float(r.get("monto") or 0), 2))


def h_est(r):
    return _h(r.get("tipo"), r.get("obs") or "")


def _seguro(texto):
    return re.sub(r"[^a-z0-9._-]", "_", (texto or "").lower())[:40] or "usuario"


class Compartido:
    """Mezclado en Servicio. Usa self.datos, self.almacen, self._lock, self._guardado, etc."""

    def _cmp_init(self):
        self.sesion = None
        self._clave_mem = None
        self._local = None            # (almacen, datos, guardado) del modo local mientras se trabaja en compartido
        self._nube = None
        self._sync = {"ultima": None, "error": None, "avisos": [], "version": 0, "ocupado": False, "conectado": None}
        self._sync_lock = threading.Lock()
        self._forzar = set()
        self._parar = threading.Event()
        self._despertar = threading.Event()
        self._hilo = None
        self._en_sync = False
        self._config_pendiente = False
        self._abrir_nube = None       # las pruebas pueden poner aquí otro "urlopen"
        self.auto_sync = True

    # ----------------------------------------------------------------- ayudas
    @property
    def modo_compartido(self):
        return bool(self.sesion and self._local)

    @property
    def rol(self):
        return self.sesion["rol"] if self.modo_compartido else None

    def _cfg_local(self):
        return (self._local[1] if self._local else self.datos)["config"]

    def _url(self):
        return (self._cfg_local().get("nube_url") or "").strip()

    def _veto(self, accion):
        if not self.modo_compartido:
            return None
        msg = VETO.get(self.rol, {}).get(accion)
        return {"error": msg, "titulo": "No disponible"} if msg else None

    def _ruta_cmp(self, usuario, ext):
        base = os.path.dirname((self._local[0] if self._local else self.almacen).ruta)
        carpeta = os.path.join(base, "compartido")
        os.makedirs(carpeta, exist_ok=True)
        return os.path.join(carpeta, _seguro(usuario) + ext)

    def _err_nube(self, e):
        return {"error": e.mensaje, "codigo": e.codigo}

    def _cliente(self):
        if self._nube is None or self._nube.url != self._url():
            self._nube = nube.Nube(self._url(), abrir=self._abrir_nube)
        return self._nube

    # ------------------------------------------------------------------ estado para la interfaz
    def nube_resumen(self):
        s = self.sesion
        pantalla = "local"
        if self._url():
            pantalla = "login"
            if s and s.get("cambiar"):
                pantalla = "cambiar"
            elif s and self._local:
                pantalla = "app"
        return {"url": self._url(), "url_bloqueada": self._url_bloqueada(), "pantalla": pantalla, "activo": pantalla == "app",
                "usuario": s["usuario"] if s else "", "nombre": s["nombre"] if s else "", "rol": s["rol"] if s else "",
                "vid": s["vid"] if s else "", "offline": bool(s and s.get("offline")),
                "sync": self.nube_sync_estado() if pantalla == "app" else None}

    def _url_bloqueada(self):
        """Tras entrar una vez, la dirección del servidor queda fija en este equipo: solo un supervisor con sesión la cambia."""
        return bool(self._cfg_local().get("nube_url_fija")) and self.rol != "supervisor"

    def nube_sync_estado(self):
        if not self.modo_compartido:
            return {"activo": False}
        try:
            with self._lock:
                pend = len(self._ops_pendientes()[0])
        except Exception:
            pend = 0
        e = self._sync
        return {"activo": True, "pendientes": pend, "ultima": e["ultima"], "error": e["error"], "avisos": list(e["avisos"]),
                "version": e["version"], "ocupado": e["ocupado"], "conectado": e["conectado"]}

    # ------------------------------------------------------------------ configuración, entrada y salida
    def nube_guardar_url(self, url):
        if self.modo_compartido:
            if self.rol != "supervisor":
                return {"error": "La dirección del servidor está bloqueada. Solo el supervisor puede cambiarla."}
            pass
        elif self._url_bloqueada():
            return {"error": "La dirección del servidor está bloqueada en este equipo. Inicia sesión como supervisor para cambiarla."}
        url = (url or "").strip()
        if url and not nube.url_valida(url):
            return {"error": "La dirección no es válida. Debe empezar con https:// (es la «URL de la aplicación web» de Google).",
                    "campo": "url"}
        if self.modo_compartido:
            self.nube_salir()                      # el supervisor cambia de servidor: se cierra su sesión y vuelve a entrar
        cfg = self.datos["config"]
        if not url:
            cfg.pop("nube_url", None)
            cfg.pop("nube_url_fija", None)
            self.guardar_todo()
            return {"ok": True, "quitada": True}
        if url != (cfg.get("nube_url") or ""):
            cfg.pop("nube_url_fija", None)
        cfg["nube_url"] = url
        self.guardar_todo()
        self._nube = None
        try:
            self._cliente().llamar("ping", timeout=40)
            return {"ok": True, "conexion": True}
        except ErrorNube as e:
            return {"ok": True, "conexion": False, "aviso": e.mensaje}

    def nube_entrar(self, usuario, clave):
        u = (usuario or "").strip().lower()
        if not self._url():
            return {"error": "Primero escribe la dirección del servidor en Configuración."}
        if not u or not clave:
            return {"error": "Escribe tu usuario y tu contraseña.", "campo": "usuario" if not u else "clave"}
        if self.modo_compartido:
            return {"error": "Ya hay una sesión abierta."}
        try:
            r = self._cliente().llamar("login", u=u, p=clave, timeout=60)
            ses = {"usuario": r["usuario"], "nombre": r["nombre"], "rol": r["rol"], "vid": r.get("vid") or "",
                   "token": r["token"], "offline": False, "cambiar": bool(r.get("cambiar"))}
        except SinConexion:
            acc = self._leer_acceso(u) or (self._leer_acceso(u + DOMINIO_USUARIOS) if "@" not in u else None)
            if not acc or acc.get("url") != self._url():
                return {"error": "Sin conexión con el servidor. La primera vez que entras en este equipo necesitas internet."}
            if not nube.verificar_acceso(clave, acc["acceso"]):
                return {"error": "Usuario o contraseña incorrectos.", "campo": "clave"}
            ses = {"usuario": acc["usuario"], "nombre": acc["nombre"], "rol": acc["rol"], "vid": acc["vid"], "token": None,
                   "offline": True, "cambiar": False}
        except ErrorNube as e:
            return self._err_nube(e)
        self.sesion = ses
        self._clave_mem = clave
        if not ses["offline"]:
            self._cfg_local()["nube_url_fija"] = True     # a partir de aquí solo el supervisor puede cambiar la dirección
        if ses["cambiar"]:
            return {"ok": True, "cambiar": True}
        return self._abrir_sesion(clave)

    def nube_cambiar_clave(self, actual, nueva):
        if not self.sesion:
            return {"error": "No hay sesión abierta."}
        actual = actual or self._clave_mem or ""          # la pantalla de acceso no la pide otra vez: es la que acaba de escribir
        try:
            self._cliente().llamar("cambiar_clave", token=self.sesion["token"], actual=actual, nueva=nueva or "", timeout=60)
        except ErrorNube as e:
            if e.codigo == "sesion":
                self.sesion = None
            return self._err_nube(e)
        self._clave_mem = nueva
        if self.sesion.get("cambiar"):
            self.sesion["cambiar"] = False
            return self._abrir_sesion(nueva)
        self._guardar_acceso(nueva)
        return {"ok": True}

    def nube_salir(self):
        if not self.sesion:
            return {"ok": True}
        if self.modo_compartido:
            self._parar.set()
            try:
                self.nube_sincronizar()
            except Exception:
                pass
            with self._lock:
                self.guardar_todo()
                try:
                    self._cliente().llamar("logout", token=self.sesion.get("token"), timeout=10) if self.sesion.get("token") else None
                except Exception:
                    pass
                self.almacen, self.datos, self._guardado = self._local
                self._local = None
                self.papelera = None
                self._imp = None
                self.semana = self.semana_defecto()
        self.sesion = None
        self._clave_mem = None
        self._sync.update(ultima=None, error=None, avisos=[], conectado=None, ocupado=False)
        self._forzar.clear()
        return {"ok": True}

    def _abrir_sesion(self, clave):
        """Carga la copia local de este usuario, sube/baja cambios y arranca la sincronización automática."""
        with self._lock:
            self.guardar_todo()
            ses = self.sesion
            ruta = self._ruta_cmp(ses["usuario"], ".json")
            existia = os.path.exists(ruta)
            alm = n.Almacen(ruta)
            datos, aviso = alm.cargar()
            cmp_ = datos.get("compartido") if isinstance(datos.get("compartido"), dict) else {}
            if not existia or cmp_.get("url") != self._url() or cmp_.get("usuario") != ses["usuario"]:
                datos["vendedores"], datos["periodos"], datos["metas"] = [], {}, {}
                cmp_ = {}
            cmp_.update(url=self._url(), usuario=ses["usuario"])
            cmp_.setdefault("synced", {})
            datos["compartido"] = cmp_
            for k, v in self.datos["config"].items():            # webhook de Bitrix, tema, gráficas… vienen del modo local
                if k != "borrador":
                    datos["config"].setdefault(k, v)
            alm.respaldar()
            self._local = (self.almacen, self.datos, self._guardado)
            self.almacen, self.datos = alm, datos
            self._guardado = self._serializar()
            self.papelera, self._imp = None, None
            self.aviso_carga = aviso
            self.semana = self.semana_defecto()
            self._forzar.clear()
        self._guardar_acceso(clave)
        if self.auto_sync:
            # La pantalla se abre al instante con la copia local; la primera sincronización (lo que más tarda: abre los libros
            # de Google) corre aparte y la pantalla se refresca sola cuando termina.
            threading.Thread(target=self.nube_sincronizar, daemon=True).start()
            res = {"ok": True, "en_fondo": True}
        else:
            res = self.nube_sincronizar()
        self._arrancar_hilo()
        return {"ok": True, "sync": res}

    # ------------------------------------------------------------------ acceso sin conexión
    def _leer_acceso(self, usuario):
        try:
            with open(self._ruta_cmp(usuario, ".acceso.json"), "r", encoding="utf-8") as f:
                a = json.load(f)
            return a if isinstance(a, dict) and a.get("usuario") == usuario else None
        except (OSError, ValueError):
            return None

    def _guardar_acceso(self, clave):
        s = self.sesion
        if not s or s.get("offline"):
            return
        a = {"usuario": s["usuario"], "nombre": s["nombre"], "rol": s["rol"], "vid": s["vid"], "url": self._url(),
             "acceso": nube.crear_acceso(clave)}
        try:
            with open(self._ruta_cmp(s["usuario"], ".acceso.json"), "w", encoding="utf-8") as f:
                json.dump(a, f)
        except OSError:
            pass

    # ------------------------------------------------------------------ llamadas con sesión
    def _login_silencioso(self):
        s = self.sesion
        if not self._clave_mem:
            raise ErrorNube("La sesión venció. Cierra la sesión y entra de nuevo.", "sesion")
        try:
            r = self._cliente().llamar("login", u=s["usuario"], p=self._clave_mem, timeout=60)
        except ErrorNube as e:
            if e.codigo == "credenciales":
                raise ErrorNube("Tu contraseña cambió. Cierra la sesión y entra de nuevo.", "sesion")
            raise
        if r.get("cambiar"):
            raise ErrorNube("Tu contraseña fue reiniciada. Cierra la sesión y entra de nuevo.", "sesion")
        s["token"], s["offline"] = r["token"], False

    def _llamar(self, accion, **datos):
        s = self.sesion
        if not s:
            raise ErrorNube("No hay sesión abierta.", "sesion")
        for intento in (0, 1):
            if not s.get("token"):
                self._login_silencioso()
            try:
                return self._cliente().llamar(accion, token=s["token"], **datos)
            except ErrorNube as e:
                if e.codigo == "sesion" and intento == 0:
                    s["token"] = None
                    continue
                raise

    def _admin(self, accion, **datos):
        if not self.modo_compartido or self.rol != "supervisor":
            return {"error": "Solo el supervisor puede hacer esto."}
        try:
            return self._llamar(accion, **datos)
        except ErrorNube as e:
            return self._err_nube(e)

    def nube_usuarios(self):
        return self._admin("admin_usuarios")

    def nube_crear_usuario(self, usuario, nombre, rol):
        r = self._admin("admin_crear_usuario", usuario=usuario, nombre=nombre, rol=rol)
        if r.get("ok"):
            self.nube_sincronizar(esperar=True)
        return r

    def nube_estado_usuario(self, usuario, activo):
        r = self._admin("admin_estado_usuario", usuario=usuario, activo=bool(activo))
        if r.get("ok"):
            self.nube_sincronizar(esperar=True)
        return r

    def nube_reset_clave(self, usuario):
        r = self._admin("admin_reset_clave", usuario=usuario)
        if r.get("ok") and self.sesion:
            propio = (usuario or "").strip().lower() in (self.sesion["usuario"], self.sesion["usuario"].split("@")[0])
            if propio:           # al reiniciar la suya, la sesión actual ya no sirve: la pantalla debe cerrar sesión
                r["propia"] = True
        return r

    def nube_borrar_usuario(self, usuario):
        r = self._admin("admin_borrar_usuario", usuario=usuario)
        if r.get("ok"):
            self.nube_sincronizar(esperar=True)
        return r

    def nube_hojas(self, periodo=None):
        return self._admin("admin_hojas", periodo=periodo) if periodo else self._admin("admin_hojas")

    def nube_crear_libro(self, periodo):
        r = self._admin("admin_crear_libro", periodo=periodo)
        if r.get("ok"):
            self.nube_sincronizar(esperar=True)
        return r

    def nube_crear_hoja(self, periodo, vid):
        r = self._admin("admin_crear_hoja", periodo=periodo, vid=vid)
        if r.get("ok"):
            self.nube_sincronizar(esperar=True)
        return r

    def nube_baja_hoja(self, periodo, vid):
        r = self._admin("admin_baja_hoja", periodo=periodo, vid=vid)
        if r.get("ok"):
            self.nube_sincronizar(esperar=True)
        return r

    def _guardar_metas_nube(self, vid, mes, sem):
        try:
            self._llamar("sync", ops=[], periodos=[], metas=[{"v": vid, "p": self.clave(), "mes": mes, "sem": sem}])
        except ErrorNube as e:
            return self._err_nube(e)
        self.nube_sincronizar()
        return {"ok": True, "id": vid}

    # ------------------------------------------------------------------ diferencias pendientes
    def _ops_pendientes(self):
        """([(clave, operación, hash)], …) con lo que el servidor aún no tiene. Llamar con self._lock tomado."""
        s, cmp_ = self.sesion, self.datos["compartido"]
        synced, ops, vistos = cmp_["synced"], [], set()
        for per, regs in self.datos["periodos"].items():
            for r in regs:
                key = per + "|" + r["id"]
                vistos.add(key)
                if s["rol"] == "vendedor":
                    if r["vend"] != s["vid"]:
                        continue
                    h = h_datos(r)
                    if synced.get(key, {}).get("h") != h:
                        ops.append((key, {"k": "up", "p": per, "v": r["vend"], "id": r["id"],
                                          "d": {"fecha": r["fecha"], "asesor": r.get("asesor") or self.nombre(r["vend"]),
                                                "lead": r["lead"], "campana": r.get("campana") or "", "monto": r["monto"]}}, h))
                elif key in synced:
                    h = h_est(r)
                    if synced[key]["h"] != h:
                        ops.append((key, {"k": "est", "p": per, "v": r["vend"], "id": r["id"], "estado": r["tipo"],
                                          "obs": r.get("obs") or ""}, h))
        for key, info in synced.items():
            if key not in vistos:
                per, rid = key.split("|", 1)
                ops.append((key, {"k": "del", "p": per, "v": info["v"], "id": rid}, None))
        return ops, vistos

    def _periodos_a_leer(self, ops):
        hoy = date.today()
        ant = (hoy.year - 1, 12) if hoy.month == 1 else (hoy.year, hoy.month - 1)
        pers = {n.clave_periodo(hoy.year, hoy.month - 1), n.clave_periodo(ant[0], ant[1] - 1)}
        pers.update(self.claves())
        pers.update(op["p"] for _, op, _ in ops)
        return sorted(pers, reverse=True)[:12]

    # ------------------------------------------------------------------ sincronizar
    def nube_sincronizar(self, esperar=False):
        """esperar=True: tras una acción del supervisor se espera a que acabe la sincronización en curso (si la hay) para
        que la pantalla vea enseguida lo recién creado, en vez de saltarse la sincronización."""
        if not self.modo_compartido:
            return {"error": "No hay sesión compartida abierta."}
        if not self._sync_lock.acquire(blocking=bool(esperar), timeout=90 if esperar else -1):
            return {"ok": True, "ocupado": True}
        self._sync["ocupado"] = True
        try:
            with self._lock:
                ops, _ = self._ops_pendientes()
                pers = self._periodos_a_leer(ops)
            resp, hechos = None, []
            lotes = [ops[i:i + LOTE] for i in range(0, len(ops), LOTE)] or [[]]
            for i, lote in enumerate(lotes):
                ultimo = i == len(lotes) - 1
                resp = self._llamar("sync", ops=[o for _, o, _ in lote], periodos=pers if ultimo else [], timeout=120)
                hechos.append((lote, resp.get("resultados") or []))
            with self._lock:
                avisos = self._aplicar_resultados(hechos)
                cambio = self._aplicar_lectura(resp, pers)
                self._sync.update(ultima=resp.get("hora"), error=None, conectado=True, avisos=avisos)
                if cambio:
                    self._sync["version"] += 1
                self._en_sync = True
                try:
                    self.guardar_todo()
                finally:
                    self._en_sync = False
            if self._config_pendiente and self.rol == "supervisor":      # primera vez: el webhook que ya tenía pasa al servidor
                self._config_pendiente = False
                cfg = self.datos["config"]
                self._llamar("admin_config", bitrix_webhook=cfg.get("bitrix_webhook", ""), campo_campana=cfg.get("campo_campana", ""), timeout=60)
            return {"ok": True, "subidos": sum(1 for _, rs in hechos for r in rs if r.get("ok")), "cambio": cambio}
        except SinConexion as e:
            self._sync.update(error="Sin conexión: tus cambios se guardan y se enviarán al volver.", conectado=False)
            return {"ok": True, "sin_conexion": True, "aviso": e.mensaje}
        except ErrorNube as e:
            self._sync.update(error=e.mensaje)
            return self._err_nube(e)
        finally:
            self._sync["ocupado"] = False
            self._sync_lock.release()

    def _aplicar_resultados(self, hechos):
        synced, avisos = self.datos["compartido"]["synced"], []
        for lote, resultados in hechos:
            for r in resultados:
                if not 0 <= r.get("i", -1) < len(lote):
                    continue
                key, op, h = lote[r["i"]]
                if r.get("ok"):
                    if op["k"] == "del":
                        synced.pop(key, None)
                    else:
                        synced[key] = {"h": h, "v": op["v"]}
                else:
                    if r.get("descartar"):
                        self._forzar.add(key)
                    msg = r.get("msg") or "No se pudo guardar un cambio."
                    if msg not in avisos:
                        avisos.append(msg)
        return avisos[:5]

    def _aplicar_lectura(self, resp, pers):
        """Mezcla lo que dice el servidor con la copia local. Devuelve True si algo cambió."""
        antes = self._serializar()
        s, cmp_ = self.sesion, self.datos["compartido"]
        synced = cmp_["synced"]
        # vendedores (el servidor manda; se conserva el color de cada uno)
        viejos = {v["id"]: v for v in self.datos["vendedores"]}
        nuevos = []
        for i, v in enumerate(resp.get("vendedores") or []):
            nuevos.append({"id": v["vid"], "nombre": n.canon_vendedor(v["nombre"]),
                           "ci": viejos[v["vid"]]["ci"] if v["vid"] in viejos else i})
        self.datos["vendedores"] = nuevos
        nombres = {v["id"]: v["nombre"] for v in nuevos}
        # metas
        metas = {}
        for m in resp.get("metas") or []:
            metas.setdefault(m["p"], {})[m["v"]] = {"mes": float(m["mes"]), "sem": m["sem"]}
        self.datos["metas"] = metas
        # hojas
        for per, por_vend in (resp.get("filas") or {}).items():
            lista = self.datos["periodos"].setdefault(per, [])
            for vid, filas in por_vend.items():
                self._mezclar_hoja(lista, per, vid, filas, nombres.get(vid, ""), synced, s["rol"])
            if not lista:
                self.datos["periodos"].pop(per, None)
        self._forzar.clear()
        self._aplicar_config(resp.get("config"))
        return self._serializar() != antes

    def _aplicar_config(self, srv):
        """El webhook y el campo de campaña los manda el servidor: lo que fija el supervisor llega a todos al sincronizar."""
        if not isinstance(srv, dict):
            return
        cfg = self.datos["config"]
        if srv.get("bitrix_webhook"):
            cfg["bitrix_webhook"] = srv["bitrix_webhook"]
            cfg["campo_campana"] = srv.get("campo_campana") or "auto"
        elif self.rol == "vendedor":
            cfg.pop("bitrix_webhook", None)            # el supervisor lo quitó: se quita para todos
        elif cfg.get("bitrix_webhook"):
            self._config_pendiente = True              # el servidor aún no la tiene: el supervisor sube la suya

    def nube_guardar_config(self, webhook, campo):
        """Solo el supervisor: guarda el webhook en el servidor (queda para todos) y en su copia."""
        if self.rol != "supervisor":
            return {"error": "El webhook de Bitrix24 lo administra el supervisor y se aplica a todos.", "titulo": "No disponible"}
        try:
            self._llamar("admin_config", bitrix_webhook=webhook or "", campo_campana=campo or "", timeout=60)
        except SinConexion:
            return {"error": "Sin conexión con el servidor: el webhook se comparte con todos al guardarlo, inténtalo con internet."}
        except ErrorNube as e:
            return self._err_nube(e)
        return {"ok": True}

    def _mezclar_hoja(self, lista, per, vid, filas, nombre, synced, rol):
        srv = {f[0]: f for f in filas}
        locales = {r["id"]: r for r in lista if r["vend"] == vid}
        for rid, f in srv.items():
            key = per + "|" + rid
            d = {"fecha": f[1], "lead": f[3], "campana": n.canon_campana(f[4]), "monto": float(f[5])}
            estado, obs, autor = f[6] if f[6] in n.TIPOS_ORDEN else "activa", f[7], f[9]
            r = locales.get(rid)
            if r is None:
                if key in synced:                    # la borré aquí y todavía no se sube: no revivirla
                    continue
                r = {"id": rid, "vend": vid, "asesor": nombre}
                lista.append(r)
                r.update(d, tipo=estado, obs=obs, autor=autor)
                synced[key] = {"h": h_datos(r) if rol == "vendedor" else h_est(r), "v": vid}
                continue
            forzar = key in self._forzar
            if rol == "vendedor":
                if forzar or synced.get(key, {}).get("h") == h_datos(r):
                    r.update(d)
                    synced[key] = {"h": h_datos(r), "v": vid}
                r.update(tipo=estado, obs=obs, autor=autor)       # el veredicto siempre viene del servidor
            else:
                r.update(d)
                if forzar or synced.get(key, {}).get("h") == h_est(r) or key not in synced:
                    r.update(tipo=estado, obs=obs)
                    synced[key] = {"h": h_est(r), "v": vid}
                r["autor"] = autor
            r["asesor"] = nombre or r.get("asesor", "")
        for rid, r in locales.items():                # borrados en el servidor
            key = per + "|" + rid
            if rid not in srv and key in synced:
                cambio_local = (h_datos(r) if rol == "vendedor" else h_est(r)) != synced[key]["h"]
                if not cambio_local:
                    lista.remove(r)
                    synced.pop(key, None)

    # ------------------------------------------------------------------ sincronización automática
    def _arrancar_hilo(self):
        self._parar.clear()
        if not self.auto_sync:
            return
        if self._hilo and self._hilo.is_alive():
            return
        self._hilo = threading.Thread(target=self._bucle_sync, daemon=True, name="sync-compartido")
        self._hilo.start()

    def _bucle_sync(self):
        while not self._parar.is_set():
            despertado = self._despertar.wait(INTERVALO_SEG)
            if self._parar.is_set():
                break
            if despertado:
                self._despertar.clear()
                if self._parar.wait(1.5):               # espera un poco por si siguen llegando cambios
                    break
            try:
                if self.modo_compartido:
                    self.nube_sincronizar()
            except Exception:
                pass
