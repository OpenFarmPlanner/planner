En **Mis cultivos** mantienes los cultivos que produces con sus propiedades principales: distancias, duraciones de cultivo, semillero, dosis de siembra y rendimientos. El plan de cultivos, el calendario de cultivos y las necesidades de semillas y de plantel calculan con estos datos.

## Cultivos y variedades

1. Añade un cultivo con el icono más o toma uno de la [biblioteca de cultivos](manual:crops#biblioteca-de-cultivos).
2. Selecciona un cultivo en la lista para ver y editar sus detalles.
3. Añade **variedades** a un cultivo. Lo que no introduces en una variedad se toma del cultivo.

El menú del cultivo ofrece más acciones, como versiones, exportación o eliminación.

## Periodos estacionales

Los periodos de **semillero**, **siembra directa** y **trasplante** indican las decenas del mes o las semanas habituales del año. Sirven como indicación al planificar las series.

- Puedes limitar un periodo a un entorno de cultivo: campo abierto, túnel o invernadero. Las series en parcelas con ese entorno usan entonces esos periodos; si no, los generales.
- La **duración de la cosecha** cuenta los días entre el inicio y el fin de la cosecha de una serie.

## Rotación y asociación de cultivos

En **Propiedades de rotación de cultivos** defines la **familia botánica** y la **pausa de rotación**. El selector incluye todas las familias aceptadas de plantas vasculares: las familias frecuentes aparecen primero y puedes buscar por nombre local o científico. La pausa de rotación es el número de años sin esa familia botánica en el mismo bancal. Sin valor propio, se aplica el valor predeterminado de la familia botánica; si una familia no tiene valor predeterminado, la pausa de rotación queda sin definir hasta que indiques tu propio valor.

La planificación usa los buenos y malos vecinos de un cultivo para comprobar la asociación de cultivos en el mismo bancal.

## Cultivos plurianuales

- El **Tipo de planificación** decide cómo se planifican las nuevas series de un cultivo: como **Cultivo de ciclo único** o como **Cultivo permanente**, que permanece varios años en el bancal. El **Ciclo de vida** (anual, bienal, perenne) es solo una información botánica. Si cambias el tipo de planificación, las series existentes conservan el suyo. La biblioteca de cultivos puede indicar un **Tipo de planificación recomendado**, que se usa como valor inicial al importar.
- Si un periodo de cosecha termina antes de empezar, continúa al año siguiente.
- El **plazo hasta la primera cosecha** cuenta desde el trasplante. Con 0 o un campo vacío, la cosecha es posible desde el trasplante.
- Planifica árboles y arbustos como plantas individuales en la vista [gráfica](manual:graphic).

## Plantillas de tareas y tareas recurrentes

En **Plantillas de tareas** dentro de un cultivo defines labores puntuales o periódicas que se generan automáticamente como tareas individuales en el **Resumen** para cada serie de ese cultivo:

1. Elige **Añadir plantilla** en el cultivo e introduce un **Título** y una descripción opcional.
2. Elige el **Evento de referencia** (**Iniciar el semillero**, **Siembra directa**, **Trasplantar**, **Iniciar la cosecha** o **Finalizar la cosecha**) y el **Desfase en días** (valores negativos antes del evento, positivos después, de −3650 a 3650 días).
3. Para trabajos repetitivos —como escardar o destallar cada semana— activa **Repetir**, indica el **Intervalo en días** y elige en **Repetir hasta** si generar un **Número de tareas** fijo (hasta 1000 por plantilla y serie) o repetir hasta **Iniciar la cosecha** o **Finalizar la cosecha**.

Cada repetición se crea como una tarea independiente que puedes marcar o reprogramar por separado. Si borras una plantilla más adelante, las tareas ya completadas y las fechas editadas manualmente se conservan.

## Biblioteca de cultivos

La biblioteca de cultivos contiene cultivos mantenidos por la comunidad que cualquier proyecto puede usar.

- **Importar**: llevar un cultivo a tu proyecto como copia propia.
- **Tomar de la biblioteca**: cuando un cultivo importado cambia en la biblioteca, lo ves en tu cultivo y decides qué valores adoptas.
- **Fijar**: puedes fijar localmente tus propios valores. Las actualizaciones no los sobrescriben.
- **Editar varios cultivos**: en el modo de selección múltiple de **Mis cultivos**, la casilla de la barra de selección selecciona o deselecciona todos los cultivos visibles; un cultivo sin entrada general propia muestra si sus variedades están seleccionadas. **Tomar de la biblioteca** abre un único diálogo de confirmación para todos los cultivos seleccionados con actualizaciones pendientes. Las actualizaciones seguras y los valores faltantes se aplican automáticamente, también cuando una variedad solo tomaba el valor de su cultivo; los valores que la biblioteca nunca tuvo no cambian. Los valores fijados localmente permanecen protegidos y, ante conflictos, puedes elegir una estrategia global o decidir individualmente. **Eliminar** y **Usar el color del cultivo** en **Más acciones** también actúan sobre la selección.
- **Compartir**: **Compartir en la biblioteca** publica tu propio cultivo o tus mejoras. Lo que compartes aparece en la biblioteca en cuanto un moderador lo aprueba. Recibes la decisión como notificación, con los comentarios de la moderación si los hay. La moderación también puede aplicar solo una parte de tus valores; la notificación indica entonces qué se aplicó y qué no. Solo la duración de crecimiento es obligatoria para publicar (en cultivos perennes basta la ventana anual de cosecha); si falta, introdúcela directamente en el diálogo de publicación; también se guarda en tu cultivo al publicar. Si la especie de cultivo ya tiene un nombre de variedad similar (por ejemplo «Nantaise 2» y «Nantaise 2/Milan») o la variedad lleva el nombre de la especie de cultivo, el diálogo de publicación lo indica: puedes vincularte a la ficha existente o explicar, opcionalmente, por qué tu variedad es distinta. La indicación no bloquea nada, pero la moderación siempre revisa entonces la variedad.
- **Contribuir**: cuando un cultivo vinculado difiere de su ficha, **Contribuir a la biblioteca** te permite elegir los valores que quieres compartir. Todos los demás valores se quedan solo en tu proyecto. Los valores que una variedad solo toma de su cultivo no se comparten como valores de la variedad; la biblioteca los completa a partir de la ficha general. Si sigues editando un cultivo mientras tu propuesta está en revisión, **Actualizar propuesta** actualiza esa única propuesta pendiente sin crear duplicados, y los valores sin cambios no se envían.
- **Mis contribuciones**: con el botón **Mis contribuciones** de la parte superior de la biblioteca de cultivos (también enlazada desde las notificaciones de contribución y la etiqueta **Propuesta en revisión**), ves todas tus contribuciones con su estado, diferencias de campos, decisión por campo y comentario de moderación. Puedes retirar las contribuciones pendientes tras confirmar. Al retirar una ficha de la biblioteca de cultivos, las propuestas pendientes asociadas se cierran automáticamente (las propias como **Retirada** y las de otras personas como **Cerrada** con notificación). Los administradores del proyecto pueden cambiar además a **Contribuciones de este proyecto** en modo de solo lectura; las contribuciones hechas desde otros proyectos siguen siendo privadas. El enlace **Volver a la biblioteca de cultivos** en la parte superior de la vista te devuelve.
- **Fuentes y protección**: los valores revisados y curados muestran directamente bajo el campo su fuente, estado y ámbito opcional. Los valores protegidos (incluidos los que una variedad hereda de la ficha general) solo pueden cambiarse mediante una propuesta revisada; al cambiar un valor nunca se traslada automáticamente una fuente anterior al nuevo valor. Al publicar, sincronizar o vincular compartiendo valores, puedes indicar con un toque, en **Indicar una fuente (opcional)**, de dónde proceden los valores (experiencia propia, literatura / ficha, proveedor de semillas u otra) y añadir un título y un enlace si quieres; con **Añadir una fuente para valores concretos** indicas otra fuente para los valores que elijas. Tu fuente aparece sin nombre mientras no hayas fijado un nombre público; hacerlo es opcional, nunca cambia si los valores se publican directamente o pasan a revisión y permanece sin revisar hasta que la moderación lo confirme. La moderación gestiona el estado, las fuentes y la protección por grupo de campos desde **Fuentes y protección** o durante la revisión de propuestas.
- **Aprobar en conjunto**: en la página de moderación, los moderadores filtran las contribuciones abiertas por persona, tipo, cultivo y fecha de envío, las seleccionan con las casillas (la casilla del encabezado selecciona todas las mostradas) y abren un resumen con **Aprobar contribuciones seleccionadas**. Se aprueban como máximo 50 a la vez y solo las contribuciones sin decisiones pendientes, cada una en el estado mostrado. Las contribuciones con conflictos, valores protegidos, otras propuestas abiertas o sin estado de partida quedan abiertas para revisarlas por separado. El resultado indica para cada contribución si se aprobó, se omitió o falló. La lista nombra cada contribución por la especie de cultivo en tu idioma; si el nombre guardado difiere, una línea pequeña **Original:** indica el nombre y el idioma. El filtro Cultivo agrupa las contribuciones de la misma especie sin importar el idioma.
- **Deshacer o reabrir un rechazo**: si rechazas una contribución por error en la revisión individual, al pulsar **Deshacer** en el aviso de confirmación justo después vuelve a quedar pendiente (incluido el borrador oculto de una ficha nueva) y se evita enviar una notificación de rechazo errónea. Cuando el aviso ya se haya cerrado, cambia la lista de contribuciones a **Rechazadas** y pulsa **Reabrir** para devolverla a **Pendientes** sin enviar una nueva notificación (si el aviso de rechazo aún no se leyó, se elimina en silencio).
- **Mensajes sobre contribuciones**: si la moderación necesita más información antes de decidir, usa **Hacer una pregunta** en el diálogo de revisión; la contribución sigue abierta y conserva su lugar en la lista, y su fila muestra **Pregunta pendiente**. Recibes la pregunta con su texto como notificación y la respondes en **Mis contribuciones**, dentro de la contribución, con **Responder** (también después de una decisión, incluso sin comentario). La conversación muestra preguntas, respuestas y el comentario de moderación en orden cronológico; solo tú y la moderación la veis. Una respuesta no cambia ni el estado ni los valores. Los mensajes son texto sin formato de 2000 caracteres como máximo y no se pueden editar ni eliminar; tras cinco mensajes seguidos, responde primero la moderación. En las contribuciones retiradas, cerradas o fusionadas, la conversación es de solo lectura. Los moderadores encuentran las contribuciones con respuesta marcadas con **Respuesta recibida** y en la vista **Respuestas nuevas**, donde responden, usan **Marcar como resuelto** o reabren una contribución rechazada con **Reabrir**. Las contribuciones con una pregunta pendiente o una respuesta nueva no se aprueban en conjunto.

Solo los moderadores pueden editar directamente las fichas de la biblioteca. Los demás contribuyen desde sus propios cultivos; el botón **Editar** queda desactivado para ellos.

Cada cambio en la biblioteca se guarda como versión. En **Debates** hablas con otras personas sobre una ficha.

> El icono junto a un cultivo muestra su estado: aún sin compartir, actualizado, versión más reciente en la biblioteca, distinto de la biblioteca o pendiente de aprobación.

## Importar y exportar cultivos

**Importación/Exportación** intercambia cultivos como hoja de cálculo. Los detalles están en [Importación y exportación](manual:import-and-export).
