# Servidor compartido (Google) — instalación paso a paso

Se hace **una sola vez**, con la cuenta de Google de la empresa que guardará los datos. Nadie más necesita abrir las hojas.

## 1. Crear la hoja «Base»
1. Entra a <https://sheets.google.com> con la cuenta de la empresa y crea una hoja en blanco.
2. Ponle de nombre **Proyecciones D&T – Base**.

## 2. Pegar el programa del servidor
1. En esa hoja: **Extensiones → Apps Script**.
2. Borra lo que haya en `Code.gs` y pega **todo** el contenido del archivo `Code.gs` de esta carpeta.
3. (Recomendado) A la izquierda, ⚙ **Configuración del proyecto → Mostrar el archivo de manifiesto «appsscript.json»**. Ábrelo, borra su contenido y pega el de `appsscript.json` de esta carpeta.
4. Guarda (icono del disquete).

## 3. Preparar la Base y crear al supervisor
1. Arriba, en el selector de funciones, elige **`configurar`** y pulsa **Ejecutar**.
2. Google pedirá permisos: **Revisar permisos → elige la cuenta → «Configuración avanzada» → «Ir a Proyecciones (no seguro)» → Permitir**. (Aparece «no seguro» porque el programa es tuyo y Google no lo ha revisado; es normal.)
3. Abre **Ver → Registros de ejecución**. Verás: `Usuario: supervisor   Contraseña temporal: xxxxxxxx`. **Anótala**: la app te pedirá cambiarla al entrar.

## 4. Publicar
1. **Implementar → Nueva implementación → ⚙ Aplicación web**.
2. *Ejecutar como*: **Yo**. *Quién tiene acceso*: **Cualquier persona**. (Es necesario para que la app llegue; sin usuario y contraseña no se puede hacer nada.)
3. **Implementar** y copia la **URL de la aplicación web** (termina en `/exec`).
4. Prueba: pega la URL en el navegador; debe mostrar `{"ok":true,"servicio":"Proyecciones D&T",...}`.

## 5. En la app
1. **Configuración → Trabajo compartido**: pega la URL → Guardar.
2. Cierra y abre la app: aparece «Entrar». Usuario `supervisor` y la contraseña temporal → crea tu contraseña.
3. **Hojas y usuarios**: crea a cada vendedor/a (se genera una contraseña temporal que les entregas) y pulsa **Crear libro del mes**.
4. Cada vendedor/a pega la **misma URL** en su app (Configuración → Trabajo compartido) y entra con su usuario.

## Cada mes
En **Hojas y usuarios → Crear libro del mes** (elige el mes). Se crea un libro nuevo con una hoja por vendedor/a. Mientras la hoja del mes no exista, los leads de las vendedoras quedan guardados en su equipo y se envían solos cuando la creas.

## Si cambias el programa del servidor más adelante
Pega el nuevo `Code.gs` → **Implementar → Administrar implementaciones → ✏ Editar → Versión: Nueva versión → Implementar**. La URL no cambia.

## Seguridad: qué hay y qué no
- Contraseñas guardadas con sal y hash (nunca en claro), bloqueo 15 min tras 5 intentos fallidos, sesiones de 6 horas, contraseña temporal que obliga a cambiarla.
- El servidor valida **quién escribe qué**: la vendedora solo sus leads; solo el supervisor cambia estados, metas, usuarios y hojas.
- Lo verificado (Exitosa/Perdida) ya no lo puede modificar ni borrar la vendedora.
- Todo lo recibido se valida y se guarda como texto plano (sin fórmulas). Hay una hoja **Bitacora** con accesos y cambios.
- Las hojas llevan protección de advertencia. **No compartas ni abras las hojas** con nadie más: con una sola cuenta de Google, esa protección avisa pero no impide a quien tenga acceso a la cuenta.
- Guarda bien el acceso a la cuenta de Google de la empresa: quien entre a ella ve todo.

## Usuarios y contraseñas olvidadas

- Los usuarios son correos de la empresa (`nombre@dreamtravel.com.gt`). En la app basta escribir la primera parte; al entrar también.
- El supervisor puede **reiniciar la contraseña** de cualquiera (incluido otro supervisor, o la propia) y **borrar** usuarios en «Hojas y usuarios». Los leads de un usuario borrado se conservan en las hojas de Google y su número de hoja nunca se reutiliza.
- Si el único supervisor olvida su contraseña: en Apps Script elige la función `reiniciarSupervisor` y pulsa Ejecutar; la contraseña temporal sale en «Registro de ejecución».
- Cada vez que cambies `Code.gs` hay que publicar de nuevo: Implementar → Administrar implementaciones → lápiz → Versión: «Nueva versión» → Implementar. La dirección no cambia.


## Webhook de Bitrix24 y dirección del servidor
- El webhook (y el campo de campaña) los fija el supervisor en Configuración; se guardan en las propiedades del script
  y cada sincronización los entrega a todos. Los vendedores no lo ven ni lo pueden cambiar.
- La dirección del servidor queda fija en cada equipo tras el primer ingreso; solo un supervisor con sesión abierta puede cambiarla.
- Requiere servidor versión 2: pega el nuevo Code.gs y crea una «Nueva versión» de la implementación.

## Si el script no queda «ligado» a la hoja
Si el proyecto de Apps Script es independiente (no abierto desde Extensiones → Apps Script de la hoja), guarda el identificador de la hoja
(lo que va entre `/d/` y `/edit` en su dirección) en la propiedad del script `id_base` (⚙ Configuración del proyecto → Propiedades del script).
