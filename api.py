# -*- coding: utf-8 -*-
"""
Puente entre la ventana web y el Servicio.

pywebview deja llamar desde JavaScript a los metodos publicos de este objeto. Cada llamada corre en su
propio hilo para que leer Bitrix24 o descargar una actualizacion no congele la ventana. Si hay un error
se devuelve como {"error": "..."} en lugar de lanzar la excepcion.
"""
import traceback

import servicio

# Metodos del Servicio que la pagina puede llamar (lista cerrada: nada mas queda expuesto).
PUBLICOS = (
    "estado", "fijar_vista", "fijar_tema", "panel", "campanas", "embudos", "historial", "marcar", "actualizar_estados_bitrix", "verificar_estado_bitrix", "estados_aviso", "eliminar",
    "deshacer", "regresar", "regresos", "restaurar_regresos", "ingreso", "leer_bitrix", "guardar_proyeccion",
    "editar_registro", "guardar_borrador", "vendedores_metas", "guardar_vendedor", "datos_vendedor",
    "eliminar_vendedor", "guardar_reporte", "reportes", "reporte_guardado", "eliminar_reporte", "descargar_pdf",
    "abrir_ruta", "abrir_url", "copiar_texto", "abrir_carpeta", "config", "cambiar_grafica", "guardar_conexion", "probar_conexion",
    "vaciar_periodo", "borrar_todo", "cuenta_periodo", "imp_plantilla", "imp_elegir", "imp_vista", "imp_aplicar",
    "exp_info", "exp_vista", "exp_exportar", "novedades_pendientes", "buscar_actualizacion",
    "descargar_actualizacion", "progreso_actualizacion", "instalar_actualizacion",
    "nube_guardar_url", "nube_entrar", "nube_cambiar_clave", "nube_salir", "nube_sincronizar", "nube_sync_estado",
    "nube_usuarios", "nube_crear_usuario", "nube_estado_usuario", "nube_reset_clave", "nube_hojas", "nube_crear_libro",
    "nube_crear_hoja", "nube_baja_hoja", "nube_borrar_usuario",
)

# Llamadas lentas (red): no toman el candado general para no congelar al resto de la ventana.
SIN_CANDADO = {"leer_bitrix", "actualizar_estados_bitrix", "verificar_estado_bitrix", "probar_conexion", "buscar_actualizacion", "descargar_actualizacion", "progreso_actualizacion",
               "instalar_actualizacion", "nube_guardar_url", "nube_entrar", "nube_cambiar_clave", "nube_salir",
               "nube_sincronizar", "nube_sync_estado", "nube_usuarios", "nube_crear_usuario", "nube_estado_usuario",
               "nube_reset_clave", "nube_hojas", "nube_crear_libro", "nube_crear_hoja", "nube_baja_hoja", "nube_borrar_usuario"}


class Api:
    """Lo que ve la página: UN solo método público, invocar(nombre, args).

    Antes cada método del Servicio se exponía por separado; según la versión de pywebview eso podía fallar
    («window.pywebview.api[metodo] is not a function»). Un único método real es lo más compatible, y la lista
    cerrada PUBLICOS se sigue aplicando aquí dentro."""

    def __init__(self, svc, salir=None):
        self._svc = svc
        self._salir = salir
        self._metodos = {nombre: self._envolver(nombre) for nombre in PUBLICOS}

    def _envolver(self, nombre):
        metodo = getattr(self._svc, nombre)

        def llamar(*args, **kw):
            try:
                if nombre == "instalar_actualizacion":
                    return metodo(salir=self._salir)
                if nombre in SIN_CANDADO:
                    return metodo(*args, **kw)
                with self._svc._lock:     # la sincronización en segundo plano mezcla datos bajo este mismo candado
                    return metodo(*args, **kw)
            except Exception as e:           # nunca dejar caer la pagina por un error de Python
                traceback.print_exc()
                return {"error": "Error inesperado: {}".format(e)}
        return llamar

    def invocar(self, nombre, args=None):
        if nombre not in self._metodos:
            return {"error": "Metodo no permitido: {}".format(nombre)}
        return self._metodos[nombre](*(args if isinstance(args, (list, tuple)) else []))


def llamar_por_nombre(api, nombre, args):
    """Usado por el servidor de desarrollo y las pruebas: misma lista cerrada que la ventana real."""
    return api.invocar(nombre, args)
