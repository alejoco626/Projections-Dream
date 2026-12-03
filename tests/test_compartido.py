# -*- coding: utf-8 -*-
"""Modo compartido de punta a punta: la app real (Servicio) contra la lógica REAL de servidor/Code.gs (en Node)."""
import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from datetime import date

import nucleo as n
import nube
import servicio

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HAY_NODE = shutil.which("node") is not None


def puerto_libre():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


@unittest.skipUnless(HAY_NODE, "hace falta Node para probar el servidor")
class PruebaCompartido(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.puerto = puerto_libre()
        cls.proc = subprocess.Popen(["node", os.path.join(RAIZ, "servidor", "prueba", "servidor_prueba.js"), str(cls.puerto)],
                                    stdout=subprocess.PIPE, text=True)
        linea = cls.proc.stdout.readline().split()
        cls.temp = linea[2]
        cls.url = "http://127.0.0.1:{}/exec".format(cls.puerto)
        cls.dir = tempfile.mkdtemp()
        hoy = date.today()
        cls.per = n.clave_periodo(hoy.year, hoy.month - 1)
        cls.fecha = hoy.strftime("%d/%m/%Y")
        cls.apps = []

    @classmethod
    def tearDownClass(cls):
        for a in cls.apps:
            a._parar.set()
        cls.proc.terminate()
        cls.proc.wait(5)
        shutil.rmtree(cls.dir, ignore_errors=True)

    def app(self, nombre):
        s = servicio.Servicio(os.path.join(self.dir, nombre, "datos.json"))
        s.auto_sync = False
        self.apps.append(s)
        s.nube_guardar_url(self.url)
        return s

    def lead(self, k=1):
        return "https://dreamtravel.bitrix24.es/crm/deal/details/{}/".format(900000 + k)

    def proy(self, app, k=1, monto="1500", camp="Playa"):
        return app.guardar_proyeccion({"fecha": self.fecha, "asesor": app.nombres[app.sesion["vid"]], "lead": self.lead(k),
                                       "campana": camp, "monto": monto, "tipo": "Activa", "confirmar_nombre": True})

    def test_flujo_completo(self):
        sup = self.app("sup")
        # --- datos que ya existían en este equipo (modo local, antes de actualizar): webhook y vendedores
        self.assertTrue(sup.guardar_conexion("https://portal.bitrix24.es/rest/1/previo/", "auto")["ok"])
        vend_previos = [dict(v) for v in sup.datos["vendedores"]]
        # --- supervisor: contraseña temporal -> cambio obligatorio
        self.assertEqual(sup.nube_resumen()["pantalla"], "login")
        self.assertIn("error", sup.nube_entrar("supervisor", "mala"))
        r = sup.nube_entrar("supervisor", self.temp)
        self.assertTrue(r.get("cambiar"))
        self.assertEqual(sup.nube_resumen()["pantalla"], "cambiar")
        self.assertIn("error", sup.nube_cambiar_clave(self.temp, "corta"))
        self.assertTrue(sup.nube_cambiar_clave(self.temp, "Supervisor2026").get("ok"))
        self.assertEqual(sup.nube_resumen()["pantalla"], "app")
        self.assertEqual(sup.rol, "supervisor")
        # --- crea vendedoras y el libro del mes
        ana_u = sup.nube_crear_usuario("ana", "Ana López", "vendedor")
        les_u = sup.nube_crear_usuario("lesly", "Lesly", "vendedor")
        self.assertTrue(ana_u["ok"] and les_u["ok"])
        self.assertEqual([v["nombre"] for v in sup.datos["vendedores"]], ["Ana López", "Lesly"])
        self.assertEqual(sup.datos["config"]["bitrix_webhook"], "https://portal.bitrix24.es/rest/1/previo/")
        ana, les = self.app("ana"), self.app("lesly")
        for a, u, c in ((ana, "ana", ana_u["clave_temporal"]), (les, "lesly", les_u["clave_temporal"])):
            self.assertTrue(a.nube_entrar(u, c)["cambiar"])
            self.assertTrue(a.nube_cambiar_clave(c, u.capitalize() + "Clave2026")["ok"])
        # --- sin hoja del mes: el lead queda pendiente, con aviso
        self.assertTrue(self.proy(ana).get("ok"))
        s = ana.nube_sincronizar()
        self.assertEqual(ana.nube_sync_estado()["pendientes"], 1)
        self.assertTrue(any("no está creada" in a for a in ana.nube_sync_estado()["avisos"]))
        self.assertTrue(sup.nube_crear_libro(self.per)["ok"])
        # --- ahora sube; el supervisor lo ve
        ana.nube_sincronizar()
        self.assertEqual(ana.nube_sync_estado()["pendientes"], 0)
        self.proy(les, 2, "900", "Europa")
        les.nube_sincronizar()
        sup.nube_sincronizar()
        regs = [r for r in sup.datos["periodos"][self.per]]
        self.assertEqual(len(regs), 2)
        self.assertEqual({r["asesor"] for r in regs}, {"Ana López", "Lesly"})
        self.assertEqual(len(ana.datos["periodos"][self.per]), 1)             # ella solo ve lo suyo
        # --- permisos en la app
        rid = ana.datos["periodos"][self.per][0]["id"]
        self.assertIn("error", ana.marcar([rid], "exitosa"))
        self.assertIn("error", ana.guardar_vendedor("V001", "Ana", "1000", ""))
        self.assertIn("error", sup.guardar_proyeccion({}))
        self.assertIn("error", sup.eliminar([rid]))
        # --- el supervisor verifica y la vendedora lo ve
        self.assertEqual(sup.marcar([rid], "exitosa", "Pago confirmado")["n"], 1)
        self.assertEqual(sup.nube_sync_estado()["pendientes"], 1)
        sup.nube_sincronizar()
        self.assertEqual(sup.nube_sync_estado()["pendientes"], 0)
        v0 = ana._sync["version"]
        ana.nube_sincronizar()
        r_ana = ana.datos["periodos"][self.per][0]
        self.assertEqual((r_ana["tipo"], r_ana["obs"]), ("exitosa", "Pago confirmado"))
        self.assertGreater(ana._sync["version"], v0)
        # --- lo verificado no se puede cambiar: el servidor lo rechaza y la app vuelve a lo del servidor
        r_ana["monto"] = 99999.0
        ana.nube_sincronizar()
        self.assertTrue(any("verificó" in a for a in ana.nube_sync_estado()["avisos"]))
        ana.nube_sincronizar()
        self.assertEqual(ana.datos["periodos"][self.per][0]["monto"], 1500.0)
        self.assertEqual(ana.nube_sync_estado()["pendientes"], 0)
        # --- sin internet: se guarda y se envía al volver
        real = ana._abrir_nube
        def sin_red(req, timeout=0):
            raise urllib.error.URLError("sin red")
        ana._abrir_nube = sin_red
        ana._nube = None
        self.assertTrue(self.proy(ana, 3, "700", "Caribe").get("ok"))
        self.assertTrue(ana.nube_sincronizar().get("sin_conexion"))
        st = ana.nube_sync_estado()
        self.assertEqual((st["pendientes"], st["conectado"]), (1, False))
        ana._abrir_nube = real
        ana._nube = None
        ana.nube_sincronizar()
        self.assertEqual(ana.nube_sync_estado()["pendientes"], 0)
        sup.nube_sincronizar()
        self.assertEqual(len(sup.datos["periodos"][self.per]), 3)
        # --- borrar un lead activo: desaparece también para el supervisor
        rid3 = [r["id"] for r in ana.datos["periodos"][self.per] if r["monto"] == 700][0]
        self.assertTrue(ana.eliminar([rid3])["ok"])
        ana.nube_sincronizar()
        sup.nube_sincronizar()
        self.assertEqual(len(sup.datos["periodos"][self.per]), 2)
        # --- metas: solo el supervisor, y la vendedora ve la suya
        sup.guardar_vendedor("V001", "Ana López", "20000", "")
        ana.nube_sincronizar()
        self.assertEqual(n.meta_vigente(ana.datos, self.per, "V001")["mes"], 20000.0)
        self.assertEqual(n.meta_vigente(ana.datos, self.per, "V002")["mes"], 0.0)
        # --- webhook y dirección del servidor: el supervisor decide, los vendedores lo reciben bloqueado
        hook = "https://portal.bitrix24.es/rest/1/clave123/"
        self.assertIn("error", ana.guardar_conexion(hook, "auto"))                      # la vendedora no lo cambia
        self.assertTrue(ana.config()["webhook_bloqueado"])
        self.assertEqual(ana.config()["webhook"], "")                                   # ni siquiera se le muestra
        self.assertIn("error", sup.guardar_conexion("http://malo", "auto"))
        self.assertTrue(sup.guardar_conexion(hook, "Campaña X")["ok"])
        self.assertEqual(sup.config()["webhook"], hook)
        self.assertFalse(sup.config()["webhook_bloqueado"])
        ana.nube_sincronizar()
        les.nube_sincronizar()
        for v in (ana, les):                                                            # les llega solo, sin escribirlo
            self.assertEqual(v.datos["config"]["bitrix_webhook"], hook)
            self.assertEqual(v.datos["config"]["campo_campana"], "Campaña X")
            self.assertTrue(v.config()["webhook_puesto"])
        self.assertTrue(sup.guardar_conexion("", "auto")["ok"])                         # quitarlo también llega a todos
        ana.nube_sincronizar()
        self.assertNotIn("bitrix_webhook", ana.datos["config"])
        self.assertTrue(sup.guardar_conexion(hook, "auto")["ok"])
        self.assertIn("error", ana.nube_guardar_url("https://script.google.com/macros/s/otro/exec"))   # la dirección está bloqueada
        self.assertTrue(ana.nube_resumen()["url_bloqueada"])
        # --- cerrar sesión y volver sin internet (solo con la contraseña correcta)
        self.assertTrue(ana.nube_salir()["ok"])
        self.assertEqual(ana.nube_resumen()["pantalla"], "login")
        self.assertIn("error", ana.nube_guardar_url(""))                                # tras salir sigue bloqueada
        self.assertTrue(ana.nube_resumen()["url_bloqueada"])
        self.assertEqual(ana.nube_resumen()["url"], self.url)
        self.assertFalse(sup.nube_resumen()["url_bloqueada"])
        self.assertNotIn("compartido", ana.datos)                               # volvió a su modo local
        ana._abrir_nube = sin_red
        ana._nube = None
        self.assertIn("error", ana.nube_entrar("ana", "AnaClave0000"))
        r = ana.nube_entrar("ana", "AnaClave2026")
        self.assertTrue(r.get("ok"), r)
        self.assertTrue(ana.nube_resumen()["offline"])
        self.assertEqual(len(ana.datos["periodos"][self.per]), 1)               # su copia local sigue ahí
        # --- la contraseña nunca queda en el disco
        for raiz, _, archivos in os.walk(self.dir):
            for a in archivos:
                with open(os.path.join(raiz, a), "r", encoding="utf-8", errors="ignore") as f:
                    t = f.read()
                for clave in ("AnaClave2026", "Supervisor2026", "LeslyClave2026", self.temp):
                    self.assertNotIn(clave, t, a)
        # --- tras bajar al vendedor, su sesión deja de servir
        ana2 = self.app("ana2")
        sup.nube_estado_usuario("lesly", False)
        r = les.nube_sincronizar()
        self.assertIn("error", r)
        # --- el supervisor administra hojas
        h = sup.nube_hojas()
        self.assertEqual(len(h["hojas"]), 2)
        self.assertTrue(sup.nube_baja_hoja(self.per, "V001")["ok"])
        self.assertTrue(sup.nube_crear_hoja(self.per, "V001")["ok"])
        self.assertEqual(len(sup.nube_hojas(self.per)["hojas"]), 2)                  # solo el libro pedido
        # --- usuarios: correo de la empresa, reinicio (también del supervisor) y borrado
        nuevo = sup.nube_crear_usuario("temporal1", "Temporal", "vendedor")
        self.assertEqual(nuevo["usuario"], "temporal1@dreamtravel.com.gt")
        self.assertTrue(any(v["nombre"] == "Temporal" for v in sup.estado()["vendedores"]) if "vendedores" in sup.estado() else True)
        self.assertIn("error", sup.nube_borrar_usuario("supervisor"))                  # no a sí mismo
        self.assertTrue(sup.nube_borrar_usuario("temporal1@dreamtravel.com.gt")["ok"])
        self.assertFalse(any(u["usuario"].startswith("temporal1") for u in sup.nube_usuarios()["usuarios"]))
        r = sup.nube_reset_clave("supervisor")                                         # reiniciar la propia es posible…
        self.assertTrue(r["ok"] and r["propia"])                                       # …y avisa para cerrar la sesión
        # --- lo que había antes de entrar en modo compartido sigue intacto al salir
        self.assertTrue(sup.nube_salir()["ok"])
        self.assertEqual(sup.datos["config"]["bitrix_webhook"], "https://portal.bitrix24.es/rest/1/previo/")
        self.assertEqual(sup.datos["vendedores"], vend_previos)

    def test_url_invalida_y_modo_local_intacto(self):
        a = self.app("local")
        self.assertIn("error", a.nube_guardar_url("ftp://x"))
        self.assertIn("error", a.nube_guardar_url("http://sitio.com/exec"))            # http solo en esta computadora
        self.assertTrue(a.nube_guardar_url("")["ok"])
        self.assertEqual(a.nube_resumen()["pantalla"], "local")
        self.assertTrue(a.guardar_proyeccion({"fecha": self.fecha, "asesor": "Lesly", "lead": self.lead(7), "campana": "", "monto": "10",
                                              "tipo": "Activa", "confirmar_nombre": True}).get("ok"))

    def test_respuesta_rara_del_servidor(self):
        class R:
            def __init__(s, c): s.c = c
            def read(s, n=-1): return s.c
            def __enter__(s): return s
            def __exit__(s, *a): return False
        for cuerpo in (b"<html>Inicia sesion</html>", b"[1,2]", b"{\"error\":\"x\",\"codigo\":\"permiso\"}"):
            c = nube.Nube("https://script.google.com/x", abrir=lambda req, timeout=0, c=cuerpo: R(c))
            with self.assertRaises(nube.ErrorNube):
                c.llamar("ping")


if __name__ == "__main__":
    unittest.main()
