# Icono de bandeja de Windows

Añadido propio de este fork. Todo el código está en esta carpeta.

## Qué hace

- Clic izquierdo: abre Pinokio. Clic derecho: menú.
- Por cada aplicación: abrir, iniciar, parar, actualizar y borrar (pide confirmación).
- **Seguir en segundo plano al cerrar la ventana**: activado de serie. Las aplicaciones en marcha no se paran.
- **Iniciar Pinokio con Windows**: desactivado de serie. Arranca oculto, solo con el icono.
- «Actualizar» ejecuta el `update.js` de la propia aplicación. Si no lo tiene, la opción sale desactivada.
- «Iniciar» ejecuta la entrada por defecto del menú de la aplicación. Si aún no está instalada, abre su página.

Los textos salen en español o en inglés según el idioma del sistema (`strings.js`).

## Traer los cambios del original

```
git remote add upstream https://github.com/pinokiocomputer/pinokio   # solo la primera vez
git fetch upstream
git merge upstream/main
npm install
node --test tray/test/unit.test.js tray/test/contract.test.js
```

También vale el botón **Sync fork** de GitHub. No uses «Discard commits»: borraría este añadido.

En ficheros del original solo cambian tres líneas y el principio del `README.md`:

| Fichero | Línea | Para qué |
| --- | --- | --- |
| `main.js` | `require('./tray')`, la primera | Carga la bandeja |
| `package.json` | `build.publish[0].owner` | Las actualizaciones automáticas se buscan en este fork. Con el valor original, la siguiente versión oficial sustituiría a esta y el icono desaparecería |
| `.github/workflows/build.yml` | `if` de `create-release` | Apaga aquí la publicación del original, que necesita las claves de firma de su autor |

Si alguna da conflicto, acepta la versión del original y vuelve a poner esa línea.

`contract.test.js` comprueba que siguen existiendo las funciones de Pinokio que usa la bandeja. Si el original cambia alguna, el test dice cuál. Las llamadas a `pinokiod` están todas en `apps.js`; los enganches con `full.js` y `minimal.js`, en `index.js`. Si la bandeja falla al arrancar, Pinokio sigue funcionando sin ella.

## Pruebas

- `node --test tray/test/unit.test.js tray/test/contract.test.js`
- `bash tray/test/run-e2e.sh`, y también con `--tray-hidden` y `--minimal`. Arranca Pinokio de verdad con carpetas temporales. Cierra antes tu Pinokio: usa el mismo puerto.

El workflow `Tray` hace todo esto en Windows, crea el instalador sin firmar, lo instala y comprueba que arranca.

## Publicar

Cada cambio en `main` pasa por el workflow `Tray`. Si todo funciona y la versión de `package.json` no está publicada, crea la publicación con el instalador, y los Pinokio ya instalados la ofrecen como actualización.

- Al fusionar una versión nueva del original, su número cambia y se publica sola.
- Para publicar un cambio propio entre dos versiones del original, sube el número de `version` en `package.json`.
