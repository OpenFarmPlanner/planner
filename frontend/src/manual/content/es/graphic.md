La vista gráfica muestra tus superficies de cultivo como plano a escala, tal como están en el terreno. La encuentras en **Planificación de cultivos → Gráfico**.

> La vista gráfica está marcada como **Beta** y sigue en desarrollo. Es opcional: puedes planificar todo tu cultivo en las tablas. Ambas usan los mismos datos; nunca se añaden posiciones automáticamente.

## Elegir ubicación y modo

1. Si tienes varias ubicaciones, elige la ubicación en la barra de herramientas sobre el gráfico. Si solo hay una, se selecciona automáticamente.
2. Elige el modo:
   - **Planificación**: colocar plantas en los bancales y situar las series.
   - **Editar superficies**: añadir, mover y girar parcelas y bancales y cambiar sus medidas.

El botón de calendario fija la **Fecha de referencia de los cultivos**. Si hoy está dentro de la temporada elegida, el gráfico se abre en **Hoy**; si no, en **Toda la temporada**. Tu elección se conserva.

## Seleccionar

- Haz clic en un bancal, una parcela o una plantación para ver sus detalles y tareas en el panel lateral. En el móvil aparecen en un panel en la parte inferior.
- Haz clic o toca el nombre de una parcela o un bancal para seleccionar esa superficie incluso si está cubierta por completo por bancales o plantaciones, o si el nombre de la parcela queda fuera con una línea de referencia. Además, un enlace en el panel lateral (o en el panel inferior o la barra de herramientas en pantallas estrechas) permite pasar directamente desde una plantación o un bancal seleccionado a la superficie que lo contiene.
- Marca las tareas directamente en el panel lateral. Las tareas completadas pasan debajo a un grupo desplegable (plegado de forma predeterminada al cambiar de selección) y pueden reabrirse desmarcando la casilla; las tareas completadas también se pueden reabrir en las páginas de detalle de las superficies de cultivo.
- `Mayús`, `Ctrl` o `⌘` + clic añade objetos a la selección o los quita.
- Dibuja un rectángulo de selección desde un espacio vacío y, en **Editar superficies**, también desde el interior de una parcela no seleccionada; con `Mayús` se añade a la selección.
- En pantallas táctiles, mantén pulsado un objeto, elige **Seleccionar varios** y toca otros objetos. **Seleccionar con un recuadro** está en las herramientas del plano.

## Mover la vista y hacer zoom

- **Mover**: arrastra con el botón central del ratón, manteniendo pulsado `Espacio` o con la herramienta mano (`H`). También funciona sobre objetos y mientras editas algo. En pantallas táctiles, arrastra con un dedo.
- **Flechas**: con el foco en el gráfico, mueven una selección desplazable; si no, la vista. `Ctrl` + flecha (`⌘` + flecha en Mac) mueve siempre la vista.
- **Zoom**: con la rueda del ratón, pellizcando o con los botones de zoom. **Ajustar a la vista completa** muestra toda la ubicación.
- Acerca el zoom para ver las filas y los puntos de plantación previstos.

## Añadir plantas

**Añadir plantas** trabaja en la superficie seleccionada:

- **Una a una** coloca una planta por clic, por ejemplo un frutal. Cada planta se guarda al colocarla, como se describe más abajo para filas y zonas (**Cancelar** o **Listo**, sin **Guardar**); todas las plantas de una superficie de cultivo van al mismo plan. Si varios planes existentes coinciden con el cultivo y la fecha, el panel lateral pregunta una sola vez tras la primera planta si se une a uno de ellos o crea un plan nuevo; hasta que respondas, la planta queda sin guardar, y la respuesta vale para esta superficie de cultivo durante la sesión. Si falla el guardado, la planta sigue visible como no guardada, con **Reintentar** y **Descartar**. **Deshacer** quita exactamente la última planta colocada y, en la primera de un plan nuevo, también el plan; **Rehacer** la restaura. Las plantas sueltas solo se pueden guardar si la ubicación tiene longitud y anchura; si faltan, el Gráfico no coloca ninguna planta y lo indica en el panel lateral.
- **Fila** y **Zona** necesitan dos puntos: arrastra, o haz clic o toca dos veces. Sin selección, dibujan en la superficie de cultivo donde empiezas, que la vista gráfica resalta y muestra como destino. Cada fila o zona se guarda al soltar: la primera crea el plan de cultivo y cada una de las siguientes en la misma superficie de cultivo se une a él. Empezar en otra superficie de cultivo crea un plan aparte con el mismo cultivo, la misma fecha y los mismos ajustes; al volver a una superficie continúa su plan. En la parte superior del panel lateral están el título («Añadir plantas» y, desde la primera fila, el cultivo) y, en el extremo opuesto, el botón que termina el dibujo: **Cancelar** mientras no se haya dibujado nada en esta sesión y **Listo** después; pulsar `Esc` dos veces también lo termina (la primera descarta una fila o zona empezada). Las disposiciones guardadas se conservan en ambos casos. Un breve **Guardado** junto al resumen («3 filas · 501 plantas») confirma el guardado. Si falla, lo sustituye un cuadro de error que nombra la disposición no guardada, con **Reintentar** y **Descartar**. Sin cultivo solo aparece la indicación «Elige primero un cultivo.». **Deshacer** quita exactamente la última fila o zona dibujada y, en la primera, también el plan creado; **Rehacer** la restaura.
- Para seguir dibujando más tarde en un plan guardado, selecciona su disposición y elige **Dibujar otra fila** o **Dibujar otra zona**. Si el plan no se puede cambiar (acceso de solo lectura, trabajos registrados, número máximo de disposiciones), la acción indica el motivo.
- **Llenar toda la superficie** planta toda la superficie.

Las hortalizas dibujadas como zona en un bancal se convierten en una disposición de la plantación. En las plantas individuales, el punto marca la posición del tronco y el círculo translúcido el diámetro de la planta.

Selecciona una disposición de la plantación guardada para cambiarla directamente: arrástrala para moverla, arrastra sus tiradores para cambiar su tamaño o introduce valores exactos en el panel lateral. La vista gráfica guarda al soltar, al pulsar `Intro` o al salir de los campos; `Esc` descarta los valores escritos y `Ctrl` + `Z` (`⌘` + `Z` en Mac) deshace un cambio guardado. **Valores de cultivo** permanece visible en la parte superior del panel lateral y muestra cómo cambian la superficie, las filas, la longitud total de las filas y el número de plantas (actual → nuevo); la vista gráfica solo pregunta antes si ya hay trabajos registrados. En **Más acciones** de la disposición seleccionada, **Convertir en plantas individuales** convierte una disposición en filas cuando lo necesites.

Una serie que la vista gráfica dispone automáticamente (**Distribución automática**) se selecciona y se cambia del mismo modo. Seleccionarlo, hacer zoom, cambiar la fecha o recargar la página no guarda nada. El primer cambio que termines (mover, cambiar el tamaño, un valor escrito, filas o dirección) fija su posición en la misma serie y la indicación desaparece. `Ctrl` + `Z` (`⌘` + `Z` en Mac) restablece la distribución automática.

En una disposición en filas, el último valor introducido queda fijo y el otro se adapta. Si introduces el **Número de filas**, exactamente ese número de filas se reparte de forma uniforme por el rectángulo sin cambios y se calcula la **Distancia entre filas** (redondeada ligeramente hacia abajo; un margen introducido se conserva). Si introduces la **Distancia entre filas**, se mantiene exactamente y el número de filas resulta del tamaño. El campo calculado lleva la marca «auto». Al cambiar el tamaño, también con el teclado o en **Posición y dimensiones**, se conserva el valor fijo: con una distancia fija se añaden o se quitan filas; con un número de filas fijo, las filas se separan o se juntan. Vacía el número de filas para volver al número automático. Si la distancia calculada es menor que la recomendada, aparece un aviso, pero la entrada no se bloquea.

## Mover plantas guardadas

Arrastra una planta guardada para corregir su posición; en pantallas táctiles, tócala primero. Si después queda en otra superficie de cultivo, la serie se divide o la planta se une a una serie adecuada. La cosecha asignada se reparte según el número de plantas.

## Editar superficies

En el modo **Editar superficies** añades parcelas y bancales, los mueves o cambias sus medidas. Mueve una parcela por su borde, por su nombre o, una vez seleccionada, desde dentro — también arrastrando desde uno de sus bancales (para mover un solo bancal dentro de una parcela seleccionada, haz clic primero en el bancal y luego arrástralo). `Supr` comprueba si se puede eliminar la selección.

- Al crear una parcela o un bancal, introduce el largo y el ancho o dibuja un rectángulo directamente en el espacio libre de la superficie superior (en pantallas táctiles, toca dos esquinas). El borrador permanece en el espacio libre, actualiza las medidas en directo en el mismo formulario, se puede mover o redimensionar con sus tiradores y solo se crea al pulsar **Guardar**; `Esc` cancela.
- Si cambias la longitud de una parcela, los bancales igual de largos cambian con ella ya al arrastrar. En una parcela más corta, los bancales que sobresaldrían se desplazan hacia dentro y solo se acortan si ya no caben. `Esc` cancela el arrastre y `Ctrl` + `Z` (`⌘` + `Z` en Mac) restaura juntos la parcela, los bancales y las series. Cambiar la anchura no modifica los bancales. Después de escribir una longitud o anchura ya guardada, el atajo también funciona con el cursor todavía en el campo; mientras no se haya guardado, solo deshace el texto escrito.
- Si una ubicación aún no tiene parcelas, la tarjeta sobre el gráfico ofrece **Añadir parcela** e **Ir a las superficies de cultivo**. También puedes planificar directamente en la ubicación sin parcelas.
- El azul claro muestra el espacio libre fuera de las parcelas; el verde claro, el espacio libre dentro de las parcelas fuera de los bancales.
- Las parcelas sin medidas completas se muestran como un marcador provisional rayado con borde discontinuo y una etiqueta junto al nombre (no cuentan como error en los avisos de distribución). Al seleccionarlas, **Introducir dimensiones** en el panel lateral abre directamente el editor de medidas.
- Un aviso de distribución señala pasillos demasiado estrechos; un problema de distribución, solapamientos o superficies fuera del límite.
- Cuando un cultivo iniciado o tareas ejecutadas bloquean un cambio de medidas en la temporada seleccionada, el diálogo explica el motivo, indica el siguiente paso (una temporada posterior válida, crear la próxima temporada o registrar el fin de cosecha o la fecha de fin del cultivo) y ofrece directamente **Corregir las medidas** con los valores introducidos.

## Registrar una pérdida en el gráfico

Para una planta individual o una disposición seleccionada, **Registrar pérdida** está disponible directamente en el panel lateral y en los menús contextual y de tres puntos. La pérdida se guarda en la serie correspondiente para la temporada activa sin borrar marcadores ni reducir cantidades planificadas; con plantas individuales seleccionadas puedes confirmar explícitamente su número como magnitud.

## Cuando falla el guardado

Si falla el guardado de un cambio en la vista gráfica (dibujar, mover, cambiar el tamaño, eliminar, dimensiones, espaciado de pasos o estado de una tarea), la primera frase indica qué se vio afectado y la segunda línea explica la causa y el siguiente paso: sin conexión, tiempo de espera agotado, error del servidor, actualización en curso, sesión caducada, falta de permisos o un registro que ya no existe. **Reintentar** solo aparece cuando un nuevo intento puede funcionar; si faltan permisos o el registro fue eliminado, el cuadro de error al dibujar ofrece solo **Descartar**. Tras agotar el tiempo de espera, el mensaje no afirma que no se guardara nada, y reintentar el primer trazo nunca crea una segunda serie.
