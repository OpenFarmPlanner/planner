Tus datos te pertenecen. Puedes descargarlos como hoja de cálculo en cualquier momento e importar cultivos desde hojas de cálculo.

## Exportar tablas

La mayoría de las páginas tienen el botón **Exportar tabla** junto a la tabla:

1. Elige **Exportar tabla**.
2. Elige el alcance: **Vista actual (filtrada)** o **Todos los registros de esta tabla**.
3. Elige el formato: OpenDocument (.ods), Excel (.xlsx) o CSV.

Puedes exportar, entre otros, el plan de cultivos, las superficies de cultivo, las ubicaciones, los cultivos, las cosechas, las tareas, los proveedores y las necesidades de semillas y de plantel. Los encabezados de columna y las fechas siguen el idioma de la aplicación. El nombre del archivo empieza con el nombre del proyecto y termina con la fecha de exportación.

## Exportar e importar superficies de cultivo

En la página **Superficies de cultivo** puedes exportar ubicaciones, parcelas y bancales en **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** o **JSON**, y volver a importarlos:

1. Elige **Importar superficies de cultivo** junto a la tabla (o en el menú del espacio de trabajo en el móvil).
2. Si lo necesitas, descarga una plantilla con ejemplos (**ODS**, **Excel**, **CSV** o **JSON**) y edítala en LibreOffice, Excel o un editor de texto.
3. Elige el archivo. Ubicaciones, parcelas y bancales pueden aparecer en cualquier orden; las condiciones de sitio vacías siguen heredándose. Los archivos de planes de cultivo y las exportaciones del proyecto se reconocen y se rechazan con una indicación.
4. La vista previa muestra el proyecto de destino, la temporada efectiva, las nuevas superficies, los registros sin cambios omitidos y cualquier conflicto o error. Confirma con **Importar**.

Las superficies existentes sin cambios se omiten; las diferencias se muestran como conflictos y nunca se sobrescriben. Una importación completada puede deshacerse en un solo paso desde el **Historial de versiones**.

Un proyecto nuevo trae una ubicación vacía con el nombre del proyecto. Si tu archivo trae sus propias ubicaciones y nunca has usado esa ubicación, la vista previa muestra una casilla (marcada por defecto): «La ubicación vacía «…» se sustituirá por las ubicaciones del archivo.» Desmárcala para conservar la ubicación. La sustitución forma parte de la importación y se deshace junto con ella.

## Exportar e importar planes de cultivo

En la página **Planes de cultivo** puedes exportar la vista actual, la temporada activa o todas las temporadas en **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** o **JSON**, y volver a importarlas:

1. Elige **Importar planes de cultivo** junto a la tabla (o directamente desde el estado vacío).
2. Si lo necesitas, descarga una plantilla con ejemplos (**ODS**, **Excel**, **CSV** o **JSON**) y edítala en LibreOffice, Excel o un editor de texto. Los encabezados se reconocen en todos los idiomas compatibles. Los bancales y los cultivos ya deben existir en el proyecto. Las filas de ejemplo usan las superficies y los cultivos de las plantillas de superficies y de cultivos; sustitúyelas por tus propios datos.
3. Elige el archivo. Sin indicación de temporada, todas las filas van a la temporada activa. Para importar varias temporadas a la vez, usa una columna **Temporada** o una hoja por temporada (véase más abajo). Las temporadas que faltan solo se crean tras tu confirmación explícita. Importa primero la **temporada más antigua**. Los archivos de superficies de cultivo y las exportaciones del proyecto se reconocen y se rechazan con una indicación.
4. Resuelve los cultivos o bancales desconocidos o ambiguos directamente en la vista previa (elige un destino u omite esas filas); cada elección se reutiliza en todas las filas con el mismo valor de origen. Las filas a las que solo les falta esta elección cuentan como **Asignación pendiente**, no como errores, y solo se importan una vez asignadas. Los errores solo bloquean su propia fila.

### Qué necesita el archivo

- **Por fila:** un bancal (o **ID bancal**), un cultivo (o **ID cultivo**) y al menos una fecha de siembra/trasplante, prevista (**Fecha prevista de siembra/trasplante**) o real (**Fecha real de siembra/trasplante**). Ubicación, parcela, variedad, tipo de cultivo, método de cultivo, superficie, porcentaje del bancal, fechas de cosecha y notas son opcionales. Si **Superficie** y **Parte del bancal** quedan vacíos, la importación usa la superficie completa del bancal; si el bancal no tiene una superficie definida, la vista previa muestra un aviso.
- **Varias temporadas, opción 1:** una columna **Temporada** con la temporada en cada fila.
- **Varias temporadas, opción 2:** en un libro ODS o XLSX, una hoja por temporada, con el nombre de la temporada, por ejemplo `2025` o `2025/26`. El nombre de la hoja solo cuenta si el archivo no tiene columna de temporada; las hojas con otro nombre van a la temporada activa.
- **Formato de temporada:** el año (`2025`), el nombre de una temporada existente o, para temporadas que cruzan el cambio de año, `2025/26`, `2025-2026` o `25/26`.
- **Formato de fecha:** `2025-05-10`, `10.05.2025`, `10/05/2025` (primero el día) o celdas de fecha reales. Cualquier otro texto de fecha se notifica como error de fila.

### Qué filas pasan a ser historial

OpenFarmPlanner lo decide automáticamente fila por fila; no hay ningún ajuste por temporada ni por fila. Una fila se importa como historial si se cumple al menos una de estas condiciones:

1. Su temporada ya ha terminado.
2. Solo tiene fechas reales, sin fecha prevista de siembra/trasplante.
3. La fecha de siembra/trasplante y el fin de la cosecha están ambos en el pasado. Si el archivo no indica el fin de la cosecha, se estima a partir de la duración de crecimiento y de cosecha del cultivo.

Las filas de historial no generan **tareas abiertas** ni **demanda de semillas o plantones**, y los avisos de rotación o capacidad son solo informativos. Sus fechas previstas se guardan como **fechas reales** (siembra, trasplante y cosecha) y dejan de ser fechas previstas. En la tabla de planes de cultivo las ves por eso en las vistas **Reales** y **Reales o previstas**. En **Previstas**, las celdas de fecha de esas filas quedan vacías pero marcadas; pasa el cursor por encima, enfócalas o mantén pulsado para ver la fecha real registrada. En el móvil, la tarjeta muestra la fecha real directamente. En la vista previa de la importación, cada temporada muestra cuántas de sus filas nuevas se importarán como historial.

**Cultivos anteriores a tu primera temporada:** una fila que solo tiene fechas reales y cuya fecha real de siembra o plantación es anterior a tu primera temporada se asigna a la primera temporada y conserva su fecha. Una temporada creada por la misma importación también cuenta como primera temporada; para esa fila no se crea ninguna temporada anterior. La vista previa indica la temporada y el motivo. Si un cultivo perenne ya ha superado su vida útil habitual, la vista previa también lo indica; si sigue en pie, introduce su fecha de fin del cultivo en **Detalles de la serie** después de importar. El resultado es la misma serie que obtienes al introducir la fila con su fecha real en la tabla. Las filas con una fecha prevista fuera de su temporada siguen siendo errores.

Los duplicados (misma temporada, cultivo, bancal y fecha de plantación) se omiten. Una importación confirmada se puede deshacer en un solo paso desde el **Historial de versiones**, incluidas las temporadas creadas.

## Exportar cultivos

En **Cultivos → Importación/Exportación** exportas el cultivo actual o todos los cultivos:

- **Excel**, **OpenDocument** o **CSV (.zip)** para editarlos en una hoja de cálculo.
- **JSON** para intercambiar datos de cultivo entre proyectos sin pérdidas.

## Importar cultivos

1. Abre **Cultivos → Importación/Exportación** y elige **Importar desde archivo**.
2. Si lo necesitas, descarga la plantilla, sustituye las filas de ejemplo y rellénala en LibreOffice, Excel u otra hoja de cálculo.
3. Elige el archivo. Se admiten OpenDocument (.ods), Excel (.xlsx), CSV (.csv o .zip) y JSON. Una exportación del proyecto no se puede importar.
4. La vista previa muestra cómo se ha reconocido cada valor. Después inicia la importación con **Iniciar importación**.

Las filas duplicadas con el mismo nombre y la misma variedad se omiten; solo cuenta la primera.

Si una fila nueva nombra una especie de cultivo fusionada o sustituida, la importación crea el cultivo con la especie de cultivo que la ha reemplazado; la vista previa lo indica con un aviso.

Los **Métodos de cultivo** propios de un cultivo están en una tabla aparte del archivo. La importación los asocia por su nombre: cambia los métodos con el mismo nombre, añade los nuevos y deja sin cambios los que el archivo no nombra.

## Descargar todos tus datos

En **Ajustes de la cuenta → Privacidad y exportación de datos**, **Descargar mis datos** descarga una copia de los datos de tu cuenta, tus proyectos y la biblioteca de cultivos como archivo JSON.

## Interfaz de programación

OpenFarmPlanner tiene una API documentada. Crea tu propia clave de acceso para scripts, automatización y agentes de IA en **Ajustes de la cuenta → Acceso a la API**.

Cómo conectar asistentes de IA como Claude o ChatGPT a un proyecto mediante MCP se explica en [Conectar asistentes de IA](manual:ai-assistants).
