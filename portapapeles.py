# -*- coding: utf-8 -*-
"""
Copiar texto al portapapeles del sistema desde Python.

Dentro de la ventana de la app (WebView2) el portapapeles del navegador suele estar bloqueado, así que se copia desde aquí:
1) Windows, directo con la API (ctypes)  2) clip.exe  3) tkinter.   Devuelve True si algún método funcionó.
"""
import subprocess
import sys

CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002


def _con_ctypes(texto):
    import ctypes
    from ctypes import wintypes

    u32, k32 = ctypes.windll.user32, ctypes.windll.kernel32
    u32.OpenClipboard.argtypes, u32.OpenClipboard.restype = [wintypes.HWND], wintypes.BOOL
    u32.SetClipboardData.argtypes, u32.SetClipboardData.restype = [wintypes.UINT, wintypes.HANDLE], wintypes.HANDLE
    k32.GlobalAlloc.argtypes, k32.GlobalAlloc.restype = [wintypes.UINT, ctypes.c_size_t], wintypes.HGLOBAL
    k32.GlobalLock.argtypes, k32.GlobalLock.restype = [wintypes.HGLOBAL], wintypes.LPVOID
    k32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
    k32.GlobalFree.argtypes = [wintypes.HGLOBAL]
    datos = (texto + "\0").encode("utf-16-le")
    abierto = False
    for _ in range(10):                       # el portapapeles puede estar ocupado un instante
        if u32.OpenClipboard(None):
            abierto = True
            break
        import time
        time.sleep(0.05)
    if not abierto:
        return False
    try:
        u32.EmptyClipboard()
        h = k32.GlobalAlloc(GMEM_MOVEABLE, len(datos))
        if not h:
            return False
        p = k32.GlobalLock(h)
        if not p:
            k32.GlobalFree(h)
            return False
        ctypes.memmove(p, datos, len(datos))
        k32.GlobalUnlock(h)
        if not u32.SetClipboardData(CF_UNICODETEXT, h):
            k32.GlobalFree(h)
            return False
        return True                            # el sistema es ahora dueño de la memoria
    finally:
        u32.CloseClipboard()


def _con_clip_exe(texto):
    r = subprocess.run(["clip"], input=b"\xff\xfe" + texto.encode("utf-16-le"), timeout=5, capture_output=True,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return r.returncode == 0


def _con_tk(texto):
    import tkinter
    raiz = tkinter.Tk()
    raiz.withdraw()
    try:
        raiz.clipboard_clear()
        raiz.clipboard_append(texto)
        raiz.update()                          # se queda en el portapapeles tras cerrar
        return True
    finally:
        raiz.destroy()


def copiar(texto):
    texto = str(texto or "")
    if not texto or len(texto) > 10000:
        return False
    metodos = ((_con_ctypes, _con_clip_exe) if sys.platform == "win32" else ()) + (_con_tk,)
    for m in metodos:
        try:
            if m(texto):
                return True
        except Exception:
            continue
    return False
