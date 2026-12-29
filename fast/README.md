# Arranque rápido

Añadido propio de este fork. Pinokio tarda en arrancar en Windows sobre todo porque repite preguntas lentas cada vez. Este módulo las responde antes, sin tocar el código de `pinokiod`: cambia esas funciones desde fuera justo antes de arrancar.

| Espera del original | Qué se hace aquí |
| --- | --- |
| Preguntar a Windows por la tarjeta gráfica y el resto del equipo, dos veces | Se guarda la respuesta. Se vuelve a preguntar a los 30 segundos de arrancar, ya sin hacer esperar a nadie |
| Preguntar por las conexiones de red | Se guarda mientras las direcciones sean las mismas |
| Recorrer cuatro veces toda la carpeta de Visual Studio | Se miran directamente las carpetas donde siempre está |
| Abrir una consola para leer un valor del registro | Se lee sin consola |

Las respuestas se guardan en `~/.pinokio/startup-cache.json`. Si cambia la tarjeta gráfica, su controlador, el procesador, la memoria, Windows o la versión de Pinokio, no se usan y se pregunta de nuevo. Se puede borrar el fichero sin perder nada.

El primer arranque después de instalar tarda más, porque aún no hay nada guardado.

Si el original cambia alguna de estas funciones, esa parte vuelve a funcionar como en el original y las demás siguen ayudando. `node --test fast/fast.test.js` lo comprueba, y compara las carpetas de Visual Studio con las que encuentra el original.
