# Icono de bandeja de Windows

Añadido propio de este fork. Todo el código está en esta carpeta, y el arranque rápido en [`fast`](../fast).

## Qué hace

- Clic izquierdo: abre Pinokio. Clic derecho: menú.
- Por cada aplicación: abrir, iniciar, parar, actualizar y borrar (pide confirmación).
- **Seguir en segundo plano al cerrar la ventana**: activado de serie. Las aplicaciones en marcha no se paran.
- **Iniciar Pinokio con Windows**: desactivado de serie. Arranca oculto, solo con el icono.
- «Actualizar» ejecuta el `update.js` de la propia aplicación. Si no lo tiene, la opción sale desactivada.
- «Iniciar» ejecuta la entrada por defecto del menú de la aplicación. Si aún no está instalada, abre su página.

Los textos salen en español o en inglés según el idioma del sistema (`strings.js`).

## Cómo funciona

| Pieza | Qué es | Cuándo está |
| --- | --- | --- |
| `host/` (`pinokio-tray.exe`) | El icono, en Rust. Aparece al momento y pone en marcha el motor | Siempre |
| `engine.js` | El motor: el servidor de Pinokio y las aplicaciones. Lo ejecuta `Pinokio.exe` como Node, sin ventanas | Siempre |
| `window.js` | La ventana de siempre. `full.js` y `minimal.js` creen que arrancan `pinokiod`, pero se conectan al motor | Solo con la ventana abierta |

- Solo puede haber un icono: si se abre otro, ve que ya hay uno y se cierra. Pinokio se reinicia dentro del motor, sin tocar el icono.
- El icono y el motor se hablan por la entrada y la salida del motor; la ventana y el motor, por una tubería con nombre. Son mensajes JSON, uno por línea (`link.js`).
- Si el motor se cierra por un error, el icono avisa y lo vuelve a arrancar. Si falla nada más arrancar, no insiste y ofrece «Volver a intentarlo».
- Lo que el motor escribe antes de abrir los registros de Pinokio queda en `%APPDATA%\Pinokio\tray.log`.
- Sin `pinokio-tray.exe`, Pinokio funciona como el original.

## Traer los cambios del original

```
git remote add upstream https://github.com/pinokiocomputer/pinokio   # solo la primera vez
git fetch upstream
git merge upstream/main
npm install
node --test fast/fast.test.js tray/test/unit.test.js tray/test/contract.test.js
```

También vale el botón **Sync fork** de GitHub. No uses «Discard commits»: borraría este añadido.

En ficheros del original solo cambian cuatro líneas y el principio del `README.md`:

| Fichero | Línea | Para qué |
| --- | --- | --- |
| `main.js` | `require('./tray')`, la primera | Carga la bandeja |
| `package.json` | la de `tray/host/bin` en `build.extraResources` | Incluye el icono en el instalador |
| `package.json` | `build.publish[0].owner` | Las actualizaciones automáticas se buscan en este fork. Con el valor original, la siguiente versión oficial sustituiría a esta y el icono desaparecería |
| `.github/workflows/build.yml` | `if` de `create-release` | Apaga aquí la publicación del original, que necesita las claves de firma de su autor |

Si alguna da conflicto, acepta la versión del original y vuelve a poner esa línea.

`contract.test.js` comprueba que siguen existiendo las funciones de Pinokio que usa la bandeja. Si el original cambia alguna, el test dice cuál. Las llamadas a `pinokiod` están todas en `apps.js`; el arranque, en `engine.js`; los enganches con `full.js` y `minimal.js`, en `window.js`.

## Pruebas

- `node --test fast/fast.test.js tray/test/unit.test.js tray/test/contract.test.js`
- `node tray/test/e2e.js`, y también con `--minimal`. Arranca el motor y las ventanas de verdad con carpetas temporales, y hace de icono. Cierra antes tu Pinokio: usa el mismo puerto.
- `bash tray/host/build.sh` crea el icono. Necesita [Rust](https://rustup.rs). Después, `npm start` lo usa.
- `tray/test/check-installed.ps1` instala el instalador y maneja el icono como un usuario. Úsalo solo en un equipo de pruebas.

El workflow `Tray` hace todo esto en Windows, crea el instalador sin firmar, lo instala y comprueba que arranca.

## Publicar

Cada cambio en `main` pasa por el workflow `Tray`. Si todo funciona y la versión de `package.json` no está publicada, crea la publicación con el instalador, y los Pinokio ya instalados la ofrecen como actualización.

- Al fusionar una versión nueva del original, su número cambia y se publica sola.
- Para publicar un cambio propio entre dos versiones del original, sube el número de `version` en `package.json`.
- Si tras fusionar no aparece la publicación, lánzala a mano: en GitHub, **Actions**, **Tray**, **Run workflow**, con la rama `main`.
