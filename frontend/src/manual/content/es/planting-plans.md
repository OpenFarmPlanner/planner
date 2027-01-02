Una serie define qué cultivo crece en qué bancal y cuándo. Planificas en tres vistas de **Planificación de cultivos**: **Tabla**, **Calendario** y [Gráfico](manual:graphic). Muestran las series de la temporada activa.

## Crear una serie

1. Abre **Planificación de cultivos → Tabla** y añade una fila con el icono más.
2. Elige el cultivo y la variedad.
3. Elige el **tipo de cultivo**: **Siembra directa**, **Trasplante (plantel propio)** o **Trasplante de plantel comprado**.
4. Introduce la fecha de trasplante (en siembra directa, la fecha de siembra) y elige el bancal.
5. Introduce la superficie ocupada o el número de plantas. El otro valor se calcula a partir de las distancias.

En un cultivo, **Añadir serie** abre la nueva serie con ese cultivo. Si aún no hay temporada, en dispositivos táctiles el botón te lleva primero a crear la primera temporada.

Con el clic derecho duplicas una serie, por ejemplo para una siembra escalonada. El campo de búsqueda y **Filtrar** encuentran de nuevo cada entrada. Las vocales con diéresis alemanas también se encuentran como ae, oe, ue («Moehre» encuentra «Möhre»).

En el móvil, el formulario de una serie nueva preselecciona el **tipo de cultivo** junto con el cultivo. El tipo que elijas tú se mantiene al cambiar de cultivo, si el nuevo cultivo lo ofrece. Como en la tabla, el formulario solo ofrece los tipos de cultivo del cultivo; el tipo guardado de una serie se mantiene, aunque el cultivo ya no lo ofrezca, hasta que lo cambies.

Cada serie tiene su propio **Tipo de planificación**, al principio el de su cultivo. Muestra la columna **Tipo de planificación** desde **Columnas** para cambiarlo o filtrar por él; en el móvil lo eliges en el formulario de la serie. Solo puedes cambiarlo en la temporada en la que se creó la serie y mientras no haya cosechas registradas. Al elegir un cultivo, la fila muestra su tipo de planificación; el que elijas tú se mantiene hasta que cambies de cultivo.

Si el cultivo ofrece [métodos de cultivo](manual:crops), elige uno en **Tipo de cultivo**, en la tabla o en el formulario de la serie, por ejemplo «Siembra directa · Cebolla de siembra». La serie usa entonces el tipo de cultivo, las duraciones, las distancias y los periodos estacionales del método; las fechas calculadas se recalculan y las fechas de cosecha que introdujiste se mantienen. Una entrada «sin método» usa los valores del cultivo. Si cambias a un cultivo que no tiene el método, se quita.

Si cambias en una fila el cultivo, el tipo de cultivo o el método de cultivo, la fecha de siembra, el inicio y el fin de cosecha y el número de plantas o la superficie se actualizan al momento. De la superficie y el número de plantas se mantiene el último valor introducido y el otro se calcula; las celdas recalculadas aparecen resaltadas. Lo que no puede calcularse sin distancia o duración queda vacío. **Esc** restaura todos los valores. El formulario de la serie calcula igual.

## Cambiar de bancal

Una serie colocada en un bancal en la vista gráfica también se puede mover a otro bancal en la tabla o en el formulario. Si la colocación, sin cambios, cabe en la misma posición del nuevo bancal y allí está libre durante el periodo, lo acompaña. Si el bancal es demasiado pequeño, no tiene largo ni ancho o la posición está ocupada, un cuadro de diálogo indica el motivo. **Mover sin colocación** cambia el bancal y quita solo la colocación; se conservan la superficie, las filas y el número de plantas, y la superficie del bancal se comprueba como siempre. Nada se desplaza, gira ni escala automáticamente. Las plantas individuales y las superficies dibujadas directamente en parcelas o ubicaciones se cambian en la [vista gráfica](manual:graphic).

## Fechas

- La fecha de siembra, la de trasplante y el inicio de cosecha están vinculados: si cambias uno, los demás lo siguen.
- Con plantel propio, tiene prioridad un inicio de semillero indicado expresamente. Si no, la fecha de siembra resulta de la fecha de trasplante y la duración en semillero.
- Una siembra directa tiene una sola fecha, la de siembra. Figura en **Siembra**, y **Trasplante** muestra «—». Si solo se ve una de las dos columnas, esa muestra la fecha. El formulario solo tiene el campo de la fecha de siembra.
- Si la cosecha debe empezar un día concreto, introdúcelo en **Inicio de cosecha**, en la tabla o en el formulario de la serie. La fecha de trasplante resulta de la duración del cultivo y, con plantel propio, la de siembra de la duración en semillero. El fin de cosecha se calcula. El inicio de cosecha está bloqueado si falta la duración del cultivo, si el inicio de cosecha es fijo o si el semillero, la siembra o el trasplante ya están registrados. Si el inicio de cosecha es fijo y el fin de cosecha no lo es, el fin de cosecha sigue el inicio fijo más la duración de la cosecha. En los cultivos permanentes se aplican los meses anuales de cosecha. Las fechas de cosecha fijas llevan un candado en la tabla y en **Detalles de la serie** y no se mueven cuando cambias la fecha de plantación. **Volver a calcular** en la celda bloqueada (inicio o fin de cosecha), o en el inicio de cosecha del formulario en el teléfono, libera la fecha; en la tabla **Deshacer** la recupera, en el formulario el cambio solo se aplica con **Guardar**. También puedes cambiar o quitar las fechas en **Detalles de la serie**, en **Editar fechas de cosecha**.
- La serie usa la duración del cultivo de su tipo de cultivo. El plantel comprado cuenta como trasplante. Si el cultivo solo tiene la duración para el otro tipo de cultivo, se calcula con esa, y un aviso en el inicio de cosecha indica cuál falta. En la tabla, la fecha aparece entonces con un subrayado de puntos. Si introduces la duración que falta en el [cultivo](manual:crops), las fechas de las series existentes se ajustan y el aviso desaparece. Las fechas de cosecha fijas se mantienen.
- Las fechas de trasplante quedan dentro de la temporada activa. Si la fecha prevista de trasplante o siembra de una serie nueva corresponde a otra temporada existente, o a la siguiente que aún no has creado, se te ofrece guardarla allí (y crear la temporada). Después la vista cambia a esa temporada. Con **Cancelar**, lo introducido sigue abierto.
- Mientras introduces una fecha prevista de siembra o trasplante, el campo muestra el periodo recomendado, si el cultivo tiene uno. Con plantel propio, la siembra muestra el periodo de semillero y el trasplante el de trasplante. La advertencia comprueba ambas fechas.
- Si una fecha de siembra o trasplante queda fuera de los periodos estacionales aplicables del cultivo (para el entorno de cultivo de la parcela, o en su defecto los generales), aparece una advertencia naranja con el periodo recomendado. Con un método de cultivo se aplican sus periodos. Puedes guardar igualmente sin confirmación adicional.

## Superficie y número de plantas

Una superficie vacía o **max** usa la superficie que aún queda libre en el bancal. Si no queda superficie libre, un diálogo lo indica. Nombra las series que ocupan el bancal, con sus fechas. En una fila nueva de la tabla, al elegir un bancal se propone la superficie libre con su número de plantas. La propuesta sigue al bancal y a las fechas hasta que introduces tú una superficie o un número de plantas.

Sin filas, el número de plantas se estima a partir de la superficie y las distancias (≈). Si defines filas en los detalles, es el número de filas × plantas por fila.

> Ejemplo: 3 filas de 5 m con 25 cm de distancia entre plantas dan 3 × 20 = 60 plantas.

En el editor de filas también puedes introducir un total fijo en el campo **Plantas**, por ejemplo para un lote de plantel comprado. El último valor introducido queda siempre fijo y el campo calculado lleva la marca **auto**. Al introducir un número de plantas se adapta primero la longitud de fila; si después cambias la longitud de fila, se adapta la distancia entre plantas (redondeada hacia abajo para que quepan todas). Si luego cambias la distancia entre plantas o el número de filas, vuelve a adaptarse la longitud; al vaciar **Plantas**, el número vuelve a calcularse automáticamente desde las filas. La longitud de fila y la distancia entre plantas recuperan entonces los últimos valores que introdujiste o, si no, los que había al abrir el editor. Si ya introdujiste el número de plantas en la tabla, **Definir filas** lo conserva y sugiere el menor número de filas necesario. Si las filas superan la longitud medida del bancal, un aviso en el campo indica cuántas plantas caben como máximo. Mientras escribes, un aviso bajo **Superficie ocupada** indica la superficie libre del bancal si las filas necesitan más, y otro bajo **Longitud de fila** indica la longitud del lado del bancal a lo largo del que van las filas si son más largas. Estos avisos no bloquean **Guardar**. Si con su distancia no caben tantas filas una al lado de otra en el bancal, o una fila es más corta que la distancia entre plantas, el editor te avisa; aun así puedes guardar.

Cuando cambias el número de filas, la longitud o la distancia entre filas en los detalles, el campo editable **Superficie ocupada** sigue la fórmula filas × longitud × distancia entre filas (redondeada, como máximo la superficie medida del bancal). Si la franja que queda junto a las filas es más estrecha que una distancia entre filas, ese lado del bancal cuenta como ocupado por completo. La distancia entre plantas no afecta a la superficie; sin una distancia entre filas conocida, la superficie no cambia. Un valor escrito manualmente (en el editor de filas o en la tabla) se conserva sin mostrar aviso de discrepancia hasta que vuelvan a cambiar el número de filas, la longitud o la distancia entre filas. En el editor de filas, una superficie calculada lleva la marca **auto**. Al vaciar el campo vuelve la superficie calculada a partir de las filas, que las sigue de nuevo; sin una distancia entre filas conocida, vuelve la superficie anterior del plan. Las filas y la superficie se guardan juntas y un aumento se comprueba frente al espacio libre del bancal. Los planes existentes nunca cambian por sí solos: si la superficie guardada de un plan con filas anterior difiere de esta regla, un aviso neutro permite ajustarla con un clic sin cambiar las filas, las distancias ni el número de plantas.

Muestra la columna **Metros de bancal** (**Pies de bancal** con unidades estadounidenses) desde **Columnas**. Indica superficie ÷ anchura del bancal, es decir, la longitud de un bancal usado por completo con esta superficie; no es la longitud ocupada de un bancal usado en parte ni la longitud total de filas. Si introduces metros de bancal, cambian la superficie y el número de plantas. Se aplica la anchura del bancal en la fecha de trasplante; sin bancal, la anchura predeterminada del bancal de los ajustes del proyecto (≈). Si el bancal no tiene anchura registrada, el campo queda vacío. Lo mismo ocurre si la anchura solo está registrada a partir de una fecha posterior a la de trasplante; la indicación muestra esa fecha.

La columna de solo lectura **Filas** también se muestra desde **Columnas**. Indica el número de filas de la serie. Sin filas aparece «—» con una explicación. Las filas se definen en los detalles o, en las series colocadas, en la vista gráfica.

También puedes mostrar la columna de solo lectura **Cosecha esperada** desde **Columnas**. Muestra la cantidad calculada en la **Unidad de cosecha predeterminada** del cultivo (piezas o manojos enteros según el peso medio, gramos u onzas directamente; si no, kg o lb) y se ordena según la cantidad calculada. Los cultivos no perennes muestran la plantación completa aunque aún no haya fechas de cosecha; los perennes muestran la proyección de la temporada activa. Los cambios en superficie, metros de bancal, número de plantas, cultivo o tipo de planificación actualizan el valor al guardar la fila. Cuando faltan datos como el rendimiento previsto, la unidad de rendimiento, la superficie o el número de plantas, no se muestra ninguna cantidad y la ayuda emergente (accesible con el teclado) indica el motivo. La misma cantidad aparece en los **detalles de la serie** en ordenador y móvil.

## Fechas previstas y reales

La tabla tiene tres vistas de fechas:

- **Previstas**: ver y editar las fechas previstas. Es la vista predeterminada.
- **Reales**: fechas reales; los valores que faltan quedan en blanco.
- **Reales o previstas**: la fecha real o, si falta, la prevista; en las cosechas, la cosecha estimada según las fechas reales.

En **Reales** y **Reales o previstas** editas las fechas reales. La tabla recuerda la última vista en este navegador. En el móvil, registras las fechas reales en la serie abierta. En **Previstas**, las celdas de fecha de las filas de historial importadas quedan vacías pero marcadas: solo tienen fechas reales, visibles en **Reales** y **Reales o previstas**.

Si un cultivo ya está en el terreno, añade una fila en **Reales** o **Reales o previstas** e introduce la fecha real de siembra o de trasplante. La fila se guarda sin fecha prevista; después registras las demás fechas reales. Si la fecha está en otra temporada, eliges la temporada. Las fechas reales mueven el calendario, la ocupación y la previsión de rendimiento; las fechas previstas no cambian. Si muestran un conflicto con otras series, la fila se guarda igualmente y aparece un aviso. Un semillero por sí solo todavía no ocupa superficie. Si introduces en **Previstas** una fecha prevista anterior a la temporada que no esté en el futuro, el aviso de error pregunta si el cultivo ya está en el bancal. **Registrar como fecha real** convierte la fecha en fecha real y elimina la fecha prevista; la fila sigue en edición y solo se guarda después. En un plan de cultivo guardado es un único paso que puedes deshacer. En el móvil, el formulario ofrece el mismo botón.

Una fecha real no puede estar en el futuro. Si introduces una, no se guarda nada. Para el inicio del semillero, la siembra y el trasplante, el aviso de error ofrece **Registrar como fecha prevista**: la fecha pasa a ser la prevista y la tabla cambia a **Previstas**, para que las filas siguientes también se planifiquen; guardar queda en tus manos. Las fechas de cosecha no tienen este botón, porque la cosecha prevista sigue a la fecha de trasplante. Los detalles del plan de cultivo y la importación también rechazan fechas reales futuras.

Esto también sirve para cultivos plantados antes de tu primera temporada, por ejemplo un seto de zarzamoras de 2006: introduce la fecha real verdadera. La serie pertenece a la primera temporada, conserva su fecha y no necesita ninguna temporada anterior; si la añades en una temporada posterior, se te ofrece la primera temporada. El calendario y el Gráfico la muestran desde el inicio de la temporada seleccionada, y no genera tareas ni demanda de semillas o plantones. En los cultivos perennes, la fecha de fin del cultivo se propone a partir de la fecha real de plantación más la **Vida útil del cultivo**, y la edad productiva cuenta desde la plantación. Si esa fecha ya es anterior a la temporada, aparece un icono de aviso junto al cultivo y la serie todavía no ocupa la superficie. Si el cultivo sigue en pie, abre **Detalles de la serie** e introduce la fecha prevista con **Editar la fecha de fin del cultivo**. En las temporadas siguientes continúa entonces como los demás cultivos perennes.

## Rotación de cultivos y bancales adecuados

Al asignar un bancal se comprueba la rotación de cultivos. Si la misma familia botánica vuelve demasiado pronto al bancal, aparece un aviso. **Mostrar bancales adecuados** lista los bancales libres en el periodo que encajan con la rotación. Los cultivos de la misma familia que crecen a la vez en el bancal no provocan avisos entre sí. Si uno sigue al otro solo durante su fase de cosecha, se sigue comprobando. Un cultivo permanente también se comprueba, una sola vez, al plantarlo. Un cultivo posterior de la misma familia cuenta su pausa de rotación desde el año de la fecha de fin del cultivo permanente.

## Calendario de cultivos

**Planificación de cultivos → Calendario** muestra tus series en una línea de tiempo. Te ayuda a ver la ocupación, las fases de semillero, los periodos de cosecha y los solapamientos.

- Cambia entre la vista de ocupación y la de semillero.
- La vista de semillero muestra los trasplantes de plantel propio; las siembras directas y el plantel comprado no tienen semillero. Si a una serie le falta la fecha de plantación prevista o la duración en semillero, una línea sobre el calendario indica el número y el motivo, por ejemplo «3 series no se muestran: 2 sin fecha de plantación prevista, 1 sin duración en semillero». Pulsa un motivo para ir a la serie o al cultivo; si hay varios, eliges primero en una lista. Una fecha real no basta.
- Pasa el ratón sobre una entrada para ver sus detalles.
- **Mover periodo** arrastra una serie a la izquierda o a la derecha. Todas las fases se mueven juntas.
- Si la superficie libre del bancal no basta en el nuevo periodo, el calendario rodea la barra en rojo e indica cuánta superficie falta. Al soltarla, **Usar la superficie restante** guarda juntos el nuevo periodo y la superficie reducida; **Cancelar** deja la serie sin cambios. Si no queda superficie libre, si la superficie resulta de filas, del Gráfico o de plantas individuales, o si ya hay fechas, cosechas o pérdidas registradas, solo puedes cancelar.
- Si una barra empieza con una fecha real, una línea discontinua marca un inicio previsto distinto. Si el inicio real es posterior, un contorno discontinuo va del inicio previsto a la barra. La información de la barra indica la diferencia en días. Esa barra no se mueve en el calendario: cambia la fecha real en la tabla.

## Notas y fotos

El icono de notas de una fila guarda observaciones, fotos y adjuntos directamente en la serie. Si eliminas una foto, **Deshacer** en el mensaje la recupera al momento.

## Registrar cosechas y pérdidas directamente

Desde el menú de acciones de una fila guardada (clic derecho o menú de tres puntos) y desde el menú de tarjetas en móvil, **Registrar cosecha** y **Registrar pérdida** abren el diálogo de registro directamente sin pasar por los detalles de la serie. El cultivo, la asignación y la fecha de la temporada se preseleccionan; los registros existentes siguen editándose en los detalles o en **Cosechas**.
