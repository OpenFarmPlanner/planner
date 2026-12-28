En **Mis cultivos** mantienes los cultivos que produces con sus propiedades principales: distancias, duraciones de cultivo, semillero, dosis de siembra y rendimientos. El plan de cultivos, el calendario de cultivos y las necesidades de semillas y de plantel calculan con estos datos.

## Cultivos y variedades

1. Añade un cultivo con el icono más o toma uno de la [biblioteca de cultivos](manual:crops#biblioteca-de-cultivos).
2. Selecciona un cultivo en la lista para ver y editar sus detalles.
3. Añade **variedades** a un cultivo. Lo que no introduces en una variedad se toma del cultivo.

El menú del cultivo ofrece más acciones, como versiones, exportación o eliminación.

## Periodos estacionales

Los periodos de **semillero**, **siembra directa** y **trasplante** indican las decenas del mes o las semanas habituales del año. Sirven como indicación al planificar las series.

- Los periodos de **Cosecha** aparecen al final en el formulario. Si tiene las pestañas **Cultivo de ciclo único** y **Cultivo permanente**, están en la pestaña **Cultivo de ciclo único**.
- Puedes limitar un periodo a un entorno de cultivo: campo abierto, túnel o invernadero. Las series en parcelas con ese entorno usan entonces esos periodos; si no, los generales.
- La **duración de la cosecha** cuenta los días entre el inicio y el fin de la cosecha de una serie.

## Métodos de cultivo

Si cultivas un cultivo de varias maneras, por ejemplo cebollas de semilla y de bulbillo, añade un método para cada una en la página del cultivo, en la sección **Métodos de cultivo**, con **Añadir método de cultivo**.

- Cada método tiene un nombre, un **Tipo de cultivo** y sus propias duraciones, distancias y periodos estacionales. Un campo vacío toma el valor del cultivo, que se muestra en gris en el campo.
- Con **Editar** cambias un método. En el menú de al lado puedes **Duplicar** el método, por ejemplo como punto de partida para otro parecido, moverlo o **Eliminar**lo. Las series con un método eliminado vuelven a usar los valores del cultivo.
- Las variedades usan los métodos de cultivo de su cultivo; los editas en el cultivo.
- En una [serie](manual:planting-plans) eliges el método cuyos valores usa.
- La sección muestra cada método con sus valores y sus periodos en el año.

## Rotación y asociación de cultivos

En **Propiedades de rotación de cultivos** defines la **familia botánica** y la **pausa de rotación**. El selector incluye todas las familias aceptadas de plantas vasculares: las familias frecuentes aparecen primero y puedes buscar por nombre local o científico. La pausa de rotación es el número de años sin esa familia botánica en el mismo bancal. Sin valor propio, se aplica el valor predeterminado de la familia botánica; si una familia no tiene valor predeterminado, la pausa de rotación queda sin definir hasta que indiques tu propio valor.

La planificación usa los buenos y malos vecinos de un cultivo para comprobar la asociación de cultivos en el mismo bancal. Un vecino puede apuntar a un cultivo concreto, a un **grupo de especies** marcado (por ejemplo, «Tomate (todas las especies de cultivo)» para todas las especies de tomate), a una familia botánica completa o a texto libre. Cuando coinciden varias reglas en el mismo bancal, prevalece la más específica: cultivo concreto sobre grupo de especies y este sobre familia botánica. En la importación de hojas de cálculo, un nombre que coincide con un grupo de especies marcado se asigna directamente a ese grupo. Los grupos de especies marcados no se ofrecen al publicar nuevas entradas de la biblioteca. En el editor, un nombre escrito solo se asigna al salir del campo, pulsar Intro o guardar; bajo un grupo de especies seleccionado se indican las especies de cultivo que incluye.

## Cultivos plurianuales

- En **Planificación temporal**, los valores de **Cultivo de ciclo único** (incluidos los periodos estacionales de cosecha) y de **Cultivo permanente** aparecen en pestañas separadas; en cultivos anuales y bienales sin valores permanentes ni valor predeterminado permanente, las pestañas permanecen ocultas. Cambiar de pestaña no cambia el valor predeterminado: solo **Usar como predeterminado** decide cómo se planifican las nuevas series, mientras las series existentes conservan su propio tipo y al guardar se mantienen los valores de ambas pestañas. Las variedades heredan el predeterminado de su cultivo y pueden volver a él tras elegir uno propio. En la biblioteca de cultivos, **Usar como recomendación** fija o quita el **Tipo de planificación recomendado**, usado como valor inicial al importar. El **Ciclo de vida** (anual, bienal, perenne) es solo una información botánica.
- Si un periodo de cosecha termina antes de empezar, continúa al año siguiente.
- El **plazo hasta la primera cosecha** cuenta desde el trasplante. Con 0 o un campo vacío, la cosecha es posible desde el trasplante.
- Planifica árboles y arbustos como plantas individuales en la vista [gráfica](manual:graphic).

## Plantillas de tareas y tareas recurrentes

En **Plantillas de tareas** dentro de un cultivo defines labores puntuales o periódicas que se generan automáticamente como tareas individuales en el **Resumen** para cada serie de ese cultivo:

1. Elige **Añadir plantilla** en el cultivo e introduce un **Título** y una descripción opcional.
2. En **Repetir**, elige **Una vez**, **Cada año** (en cultivos plurianuales o con valores plurianuales) o **Cada … días**.
3. Elige el **Evento de referencia** (**Iniciar el semillero**, **Siembra directa**, **Trasplantar**, **Iniciar la cosecha** o **Finalizar la cosecha**) y el **Desfase en días** (valores negativos antes del evento, positivos después, de −3650 a 3650 días). Con **Cada año** también puedes elegir **Fecha del año** (día y mes sin desfase, p. ej., para la poda de invierno).
4. Con **Cada … días**, indica el **Intervalo en días** y elige en **Repetir hasta** si generar un **Número de tareas** fijo (hasta 1000 por plantilla y serie) o repetir hasta **Iniciar la cosecha** o **Finalizar la cosecha**.

Cada repetición se crea como una tarea independiente en la temporada de su vencimiento y puedes marcarla o reprogramarla por separado. En plantaciones plurianuales, las plantillas anuales siguen la ventana de cosecha de cada temporada, el aniversario o la fecha elegida del año hasta la fecha de retirada. En plantaciones plurianuales existentes, las plantillas anuales y las plantillas «Una vez» en la ventana anual de cosecha no añaden tareas vencidas para fechas pasadas al crear, editar o borrar una plantilla ni al actualizar la serie. Si borras una plantilla más adelante, las tareas ya completadas y las fechas editadas manualmente se conservan.

## Biblioteca de cultivos

La biblioteca de cultivos contiene cultivos mantenidos por la comunidad que cualquier proyecto puede usar.

- **Importar**: llevar un cultivo a tu proyecto como copia propia.
- **Tomar de la biblioteca**: cuando un cultivo importado cambia en la biblioteca, lo ves en tu cultivo y decides qué valores adoptas.
- **Importar varios cultivos**: selecciona varios cultivos en la biblioteca y elige **Importar**. La vista previa muestra primero lo que requiere una decisión (**Revisar**), después los cultivos listos y los ya vinculados. Las variedades aparecen plegadas bajo su cultivo. **Para todos** fija la acción; en cada fila puedes elegir **Vincular**, **Importar una sola vez** u **Omitir**. **Elegir valores** determina qué valores se toman de la biblioteca y **Restablecer la preselección** lo deshace.
- **Correcciones de especie de cultivo en la biblioteca**: cuando la moderación pasa fichas a otra especie de cultivo (por ejemplo, cuando «Lechuga» se divide en «Lechuga de cogollo» y «Lechuga romana»), decides en la revisión si tus cultivos vinculados la siguen, también los que has publicado; solo una simple sustitución los cambia automáticamente (ver más abajo). Recibes una notificación por proyecto; abre **Revisar cambios de especie de cultivo**, igual que el botón **Revisar especie de cultivo** en un cultivo afectado. Para cada cultivo elige la especie de cultivo sugerida u otra, **Mantener** o **Decidir más tarde**; **Aplicar todas las sugerencias** marca todas las sugerencias a la vez. El cultivo puede cambiar de nombre al mismo tiempo, una variedad hereda después del cultivo de su nueva especie de cultivo (tomado de la biblioteca si tu proyecto no lo tiene) y un cultivo se lleva sus variedades. Si quedaran variedades por revisar sin su cultivo, la revisión muestra qué valores pierden y decides también sobre ellas. **Aplicar** guarda antes un punto de restauración; **Deshacer** en el mensaje siguiente lo restablece todo; si desde entonces se añadieron o editaron variedades cuyos valores heredados pueden cambiar así, un diálogo las indica antes para que lo confirmes. Mientras sea distinta de la de la ficha, **Tomar de la biblioteca** no adopta un nombre nuevo. Cuando la biblioteca solo sustituye una especie de cultivo por otra, los cultivos vinculados se cambian automáticamente si todo su grupo puede seguirla sin preguntar; su nombre se mantiene. La notificación lo indica y un administrador puede deshacerlo en el historial de versiones. Con **Confirmar siempre primero los cambios de la biblioteca de cultivos** en los ajustes del proyecto (**Planificación de cultivos**), también esto pasa primero por la revisión. Si la moderación ha retirado de la biblioteca la ficha vinculada, el cultivo muestra **Ficha sustituida** y la indicación nombra las especies de cultivo que la sustituyen; si abres la ficha antigua en la biblioteca de cultivos, unos botones llevan a las fichas nuevas. Una especie de cultivo fusionada o sustituida ya no se ofrece al elegir la especie de un cultivo nuevo; tus cultivos la conservan y aún puedes añadir variedades a ese cultivo.
- **Fijar**: puedes fijar localmente tus propios valores. Las actualizaciones no los sobrescriben.
- **Editar varios cultivos**: en el modo de selección múltiple de **Mis cultivos**, la casilla de la barra de selección selecciona o deselecciona todos los cultivos visibles; un cultivo sin entrada general propia muestra si sus variedades están seleccionadas. **Tomar de la biblioteca** abre un único diálogo de confirmación para todos los cultivos seleccionados con actualizaciones pendientes. Las actualizaciones seguras y los valores faltantes se aplican automáticamente, también cuando una variedad solo tomaba el valor de su cultivo; los valores que la biblioteca nunca tuvo no cambian. Los valores fijados localmente permanecen protegidos y, ante conflictos, puedes elegir una estrategia global o decidir individualmente. **Eliminar** y **Usar el color del cultivo** en **Más acciones** también actúan sobre la selección.
- **Compartir**: **Compartir en la biblioteca** publica tu propio cultivo o tus mejoras. Según el tipo de cambio, lo que compartes aparece directamente en la biblioteca o tras la revisión de la moderación (consulta [Publicación directa, revisión y niveles de contribución](manual:crops#publicacion-directa-revision-y-niveles-de-contribucion)). Recibes la decisión como notificación, con los comentarios de la moderación si los hay. La moderación también puede aplicar solo una parte de tus valores; la notificación indica entonces qué se aplicó y qué no. Solo la duración de crecimiento es obligatoria para publicar (en cultivos perennes basta la ventana anual de cosecha); si falta, introdúcela directamente en el diálogo de publicación; también se guarda en tu cultivo al publicar. Si la especie de cultivo ya tiene un nombre de variedad similar (por ejemplo «Nantaise 2» y «Nantaise 2/Milan») o la variedad lleva el nombre de la especie de cultivo, el diálogo de publicación lo indica: puedes vincularte a la ficha existente o explicar, opcionalmente, por qué tu variedad es distinta. La indicación no bloquea nada, pero la moderación siempre revisa entonces la variedad.
- **Contribuir**: cuando un cultivo vinculado difiere de su ficha, **Contribuir a la biblioteca** te permite elegir los valores que quieres compartir. Todos los demás valores se quedan solo en tu proyecto. Los valores que una variedad solo toma de su cultivo no se comparten como valores de la variedad; la biblioteca los completa a partir de la ficha general. Si sigues editando un cultivo mientras tu propuesta está en revisión, **Actualizar propuesta** actualiza esa única propuesta pendiente sin crear duplicados, y los valores sin cambios no se envían.
- **Idioma de las notas**: al importar se copia la descripción en tu idioma (si no existe, en inglés o en otro idioma disponible) y ese idioma se guarda en el cultivo. Al compartir notas modificadas se actualiza esa misma versión; las notas propias se guardan en tu idioma. Si las notas procedían de otro idioma de respaldo y las compartes tras editarlas, el diálogo de sincronización pregunta si añadirlas como versión en tu idioma (preseleccionado) o mejorar la versión existente.
- **Mis contribuciones**: con el botón **Mis contribuciones** de la parte superior de la biblioteca de cultivos (también enlazada desde las notificaciones de contribución y la etiqueta **Propuesta en revisión**), ves todas tus contribuciones con su estado, diferencias de campos, decisión por campo y comentario de moderación. Puedes retirar las contribuciones pendientes tras confirmar. Para retirar una ficha que hayas publicado tú, ábrela en la biblioteca de cultivos y elige **Más acciones** → **Retirar de la biblioteca**; podrás volver a publicarla más adelante desde tu cultivo. Al retirar una ficha de la biblioteca de cultivos, las propuestas pendientes asociadas se cierran automáticamente (las propias como **Retirada** y las de otras personas como **Cerrada** con notificación). Los administradores del proyecto pueden cambiar además a **Contribuciones de este proyecto** en modo de solo lectura; las contribuciones hechas desde otros proyectos siguen siendo privadas. El enlace **Volver a la biblioteca de cultivos** en la parte superior de la vista te devuelve.
- **Fuentes y protección**: los valores con fuente, revisión o protección muestran un pequeño icono de estado junto al valor (libro para fuente indicada, distintivo de verificación para revisado/curado, candado para protegido); al hacer clic o tocar se abren la fuente, el estado, la nota y el ámbito opcional. Los valores protegidos (incluidos los que una variedad hereda de la ficha general) solo pueden cambiarse mediante una propuesta revisada; al cambiar un valor nunca se traslada automáticamente una fuente anterior al nuevo valor. Al publicar, sincronizar o vincular compartiendo valores, puedes indicar con un toque, en **Indicar una fuente (opcional)**, de dónde proceden los valores (experiencia propia, literatura / ficha, proveedor de semillas u otra) y añadir un título y un enlace si quieres; con **Añadir una fuente para valores concretos** indicas otra fuente para los valores que elijas. Tu fuente aparece sin nombre mientras no hayas fijado un nombre público; hacerlo es opcional, nunca cambia si los valores se publican directamente o pasan a revisión y permanece sin revisar hasta que la moderación lo confirme.
- **Mensajes sobre contribuciones**: si la moderación necesita más información antes de decidir, te hace una pregunta; la contribución sigue abierta y conserva su lugar en la lista, y su fila muestra **Pregunta pendiente**. Recibes la pregunta con su texto como notificación y la respondes en **Mis contribuciones**, dentro de la contribución, con **Responder** (también después de una decisión, incluso sin comentario). La conversación muestra preguntas, respuestas y el comentario de moderación en orden cronológico; solo tú y la moderación la veis. Una respuesta no cambia ni el estado ni los valores. Los mensajes son texto sin formato de 2000 caracteres como máximo y no se pueden editar ni eliminar; tras cinco mensajes seguidos, responde primero la moderación. En las contribuciones retiradas, cerradas o fusionadas, la conversación es de solo lectura.

Solo los moderadores pueden editar directamente las fichas de la biblioteca. Los demás contribuyen desde sus propios cultivos; el botón **Editar** queda desactivado para ellos.

Cada cambio en la biblioteca se guarda como versión. En **Debates** hablas con otras personas sobre una ficha.

> El icono junto a un cultivo muestra su estado: aún sin compartir, actualizado, versión más reciente en la biblioteca, distinto de la biblioteca o pendiente de aprobación.

### Publicación directa, revisión y niveles de contribución

Las contribuciones desde tus propios cultivos se evalúan por grupo coherente de campos. Una sola contribución puede dividirse automáticamente: las partes sin riesgo aparecen al momento en la biblioteca, mientras el resto espera reunido en una única propuesta para que la moderación lo revise.

**Para quienes contribuyen: qué se publica directamente y qué se revisa primero:**

- **Publicada directamente** (en el navegador con el nivel **Estándar**):
  - valores realmente faltantes en grupos de campos de bajo riesgo (como distancias, duración del cultivo y de la cosecha, datos de germinación y estratificación, necesidades de nutrientes, exposición solar y necesidad de agua, resistencia al frío, tipo de semilla, peso por pieza o manojo y peso de mil semillas);
  - un valor de variedad igual al que ya hereda de la ficha general;
  - nuevas variedades sin conflictos y nuevas fichas generales para especies de cultivo oficiales (incluida una variedad publicada junto con su nueva ficha general);
  - cambios o eliminaciones de tus propios valores en grupos de bajo riesgo en una ficha propia mientras nadie más dependa de ella (sin vínculos desde otros proyectos, sin versiones ni cambios aprobados de otras personas, sin valores revisados o curados y, en una ficha general, sin variedades publicadas por otra cuenta).
- **Revisada primero por la moderación:**
  - cambios en valores existentes de fichas usadas por otras personas, así como valores de variedad que sobrescriben un valor heredado de la ficha general;
  - eliminación de valores en fichas usadas por otras personas;
  - valores protegidos (incluidos los valores protegidos heredados);
  - texto libre, sanidad vegetal (plagas y enfermedades), buenos y malos vecinos, tipos de cultivo, ciclo de vida y cantidades fuera de los grupos de bajo riesgo (por ejemplo rendimiento o cantidad de semillas);
  - especies de cultivo propuestas (aún no aprobadas), posibles duplicados o nombres de variedad ambiguos (como un nombre similar o el nombre de la especie de cultivo);
  - contribuciones enviadas mediante un token de API o un asistente de IA declarado. Indicar una fuente no cambia si los valores se publican directamente o pasan a revisión.
- **Estados en Mis contribuciones:** **Publicada directamente** (*No revisada por la moderación*) es visible al instante en la biblioteca, pero la moderación puede revisarla, revertirla o retirar la ficha más adelante. **Revertida** indica que la moderación deshizo una contribución publicada directamente (los cambios posteriores de otras personas se conservan); recibes una notificación cuando ocurre. **En revisión** espera una decisión y puede retirarse hasta entonces. **Aprobada**, **Aprobada parcialmente** y **Rechazada** muestran la decisión de la moderación junto con sus comentarios, si los hay. **Retirada**, **Cerrada** y **Fusionada** corresponden a propuestas retiradas por ti, cerradas automáticamente o fusionadas con otra ficha. Cuando una contribución se divide, ambas partes se enlazan entre sí.

**Niveles de contribución:**

- **Estándar**: el valor predeterminado para todas las cuentas. Se aplican las reglas anteriores.
- **De confianza**: solo la concede manualmente un moderador; no existe promoción automática por antigüedad, actividad ni número de contribuciones. Las cuentas **De confianza** pueden además modificar directamente valores no protegidos, añadir tipos de cultivo y eliminar sus propios valores en fichas propias sin uso. Los valores protegidos, las eliminaciones en fichas usadas, los cambios de nombre o identidad, los posibles duplicados y las especies de cultivo propuestas siguen pasando por revisión. El nivel **De confianza** nunca otorga permisos de moderación ni habilita el botón **Editar**.
- **Niveles restringidos**: los moderadores pueden exigir revisión previa para todas las contribuciones de una cuenta (**Revisión obligatoria**) o bloquear sus contribuciones a la biblioteca (**Contribuciones bloqueadas**). Tus proyectos, importaciones y cultivos privados nunca se ven afectados.

**Moderación:** cómo ser moderador, revisar contribuciones y dejar el rol se explica en [Moderar la biblioteca de cultivos](manual:library-moderation).

## Importar y exportar cultivos

**Importación/Exportación** intercambia cultivos como hoja de cálculo. Los detalles están en [Importación y exportación](manual:import-and-export).
