# -*- coding: utf-8 -*-
"""
Cliente del servidor compartido (Google Apps Script, ver servidor/Code.gs).

Habla JSON por HTTPS. Nunca guarda la contraseña en disco: para entrar sin internet solo se conserva un hash lento
(PBKDF2) de la contraseña que ya funcionó en este equipo.
"""
import hashlib
import hmac
import json
import secrets
import socket
import urllib.error
import urllib.parse
import urllib.request

MAX_RESPUESTA = 30 * 1024 * 1024
VUELTAS_ACCESO = 200_000


class ErrorNube(Exception):
    def __init__(self, mensaje, codigo="error"):
        super().__init__(mensaje)
        self.mensaje = mensaje
        self.codigo = codigo


class SinConexion(ErrorNube):
    def __init__(self, mensaje="Sin conexión con el servidor."):
        super().__init__(mensaje, "sin_conexion")


def url_valida(url):
    """Solo https (o http en esta misma computadora, para pruebas)."""
    try:
        p = urllib.parse.urlparse((url or "").strip())
    except ValueError:
        return False
    if not p.netloc or any(c.isspace() for c in url):
        return False
    return p.scheme == "https" or (p.scheme == "http" and p.hostname in ("127.0.0.1", "localhost"))


class Nube:
    def __init__(self, url, abrir=None):
        if not url_valida(url):
            raise ErrorNube("La dirección del servidor no es válida (debe empezar con https://).", "url")
        self.url = url.strip()
        self._abrir = abrir or urllib.request.urlopen

    def llamar(self, accion, token=None, timeout=90, **datos):
        cuerpo = dict(datos, a=accion)
        if token:
            cuerpo["t"] = token
        crudo = None
        for intento in (1, 2):
            # Google Apps Script a veces tarda en «despertar» (primer uso o tras un rato sin uso): si se agota el tiempo
            # se reintenta una vez; todas las operaciones del servidor son idempotentes.
            req = urllib.request.Request(
                self.url, data=json.dumps(cuerpo, ensure_ascii=False).encode("utf-8"), method="POST",
                headers={"Content-Type": "text/plain;charset=utf-8", "Accept": "application/json",
                         "Connection": "close", "User-Agent": "Mozilla/5.0 (Proyecciones D&T)"})
            try:
                with self._abrir(req, timeout=timeout) as r:
                    crudo = r.read(MAX_RESPUESTA + 1)
                break
            except urllib.error.HTTPError as e:
                try:
                    crudo = e.read(MAX_RESPUESTA + 1)
                except Exception:
                    crudo = b""
                if not crudo.strip().startswith(b"{"):
                    raise ErrorNube("El servidor respondió con el código {}. Revisa la dirección y que esté publicado para "
                                    "«Cualquier persona».".format(e.code), "http")
                break
            except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, OSError) as e:
                motivo = getattr(e, "reason", e)
                agotado = isinstance(e, (socket.timeout, TimeoutError)) or isinstance(motivo, (socket.timeout, TimeoutError))
                if agotado and intento == 1:
                    continue
                if agotado:
                    raise SinConexion("Sin conexión con el servidor (tiempo de espera agotado). Revisa tu internet o "
                                      "intenta de nuevo en un momento.")
                raise SinConexion("Sin conexión con el servidor ({}).".format(motivo))
        if len(crudo) > MAX_RESPUESTA:
            raise ErrorNube("La respuesta del servidor es demasiado grande.", "grande")
        try:
            res = json.loads(crudo.decode("utf-8"))
            if not isinstance(res, dict):
                raise ValueError
        except ValueError:
            raise ErrorNube("La dirección no responde como el servidor de Proyecciones. Revisa que sea la dirección de la "
                            "«aplicación web» y que esté publicada para «Cualquier persona».", "respuesta")
        if res.get("error"):
            raise ErrorNube(str(res["error"]), str(res.get("codigo") or "error"))
        return res


# ------------------------------------------------------- acceso sin conexión (solo hash lento, nunca la clave)
def crear_acceso(clave):
    sal = secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac("sha256", clave.encode("utf-8"), bytes.fromhex(sal), VUELTAS_ACCESO).hex()
    return {"sal": sal, "hash": h, "vueltas": VUELTAS_ACCESO}


def verificar_acceso(clave, acceso):
    try:
        h = hashlib.pbkdf2_hmac("sha256", clave.encode("utf-8"), bytes.fromhex(acceso["sal"]), int(acceso["vueltas"])).hex()
        return hmac.compare_digest(h, acceso["hash"])
    except (KeyError, ValueError, TypeError):
        return False
