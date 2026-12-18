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
2. Si lo necesitas, descarga una plantilla con ejemplos (**ODS**, **XLSX**, **CSV** o **JSON**) y edítala en LibreOffice, Excel o un editor de texto.
3. Elige el archivo. Ubicaciones, parcelas y bancales pueden aparecer en cualquier orden; las condiciones de sitio vacías siguen heredándose.
4. La vista previa muestra el proyecto de destino, la temporada efectiva, las nuevas superficies, los registros sin cambios omitidos y cualquier conflicto o error. Confirma con **Importar**.

Las superficies existentes sin cambios se omiten; las diferencias se muestran como conflictos y nunca se sobrescriben. Una importación completada puede deshacerse en un solo paso desde el **Historial de versiones**.

Un proyecto nuevo trae una ubicación vacía con el nombre del proyecto. Si tu archivo trae sus propias ubicaciones y nunca has usado esa ubicación, la vista previa muestra una casilla (marcada por defecto): «La ubicación vacía «…» se sustituirá por las ubicaciones del archivo.» Desmárcala para conservar la ubicación. La sustitución forma parte de la importación y se deshace junto con ella.

## Exportar e importar planes de cultivo

En la página **Planes de cultivo** puedes exportar la vista actual, la temporada activa o todas las temporadas en **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** o **JSON**, y volver a importarlas:

1. Elige **Importar planes de cultivo** junto a la tabla (o directamente desde el estado vacío).
2. Si lo necesitas, descarga una plantilla con ejemplos (**ODS**, **XLSX**, **CSV** o **JSON**) y edítala en LibreOffice, Excel o un editor de texto. Los encabezados se reconocen en todos los idiomas compatibles.
3. Elige el archivo. Sin indicación de temporada, todas las filas van a la temporada activa. Para importar varias temporadas a la vez, usa una columna **Temporada** o una hoja por temporada (véase más abajo). Las temporadas que faltan solo se crean tras tu confirmación explícita. Importa primero la **temporada más antigua**.
4. Resuelve los cultivos o bancales desconocidos o ambiguos directamente en la vista previa (elige un destino u omite esas filas); cada elección se reutiliza en todas las filas con el mismo valor de origen. Los errores solo bloquean su propia fila.

### Qué necesita el archivo

- **Por fila:** un bancal (o **ID bancal**), un cultivo (o **ID cultivo**) y al menos una fecha de siembra/trasplante, prevista (**Fecha prevista de siembra/trasplante**) o real (**Fecha real de siembra/trasplante**). Ubicación, parcela, variedad, tipo de cultivo, superficie, porcentaje del bancal, fechas de cosecha y notas son opcionales.
- **Varias temporadas, opción 1:** una columna **Temporada** con la temporada en cada fila.
- **Varias temporadas, opción 2:** en un libro ODS o XLSX, una hoja por temporada, con el nombre de la temporada, por ejemplo `2025` o `2025/26`. El nombre de la hoja solo cuenta si el archivo no tiene columna de temporada; las hojas con otro nombre van a la temporada activa.
- **Formato de temporada:** el año (`2025`), el nombre de una temporada existente o, para temporadas que cruzan el cambio de año, `2025/26`, `2025-2026` o `25/26`.
- **Formato de fecha:** `2025-05-10`, `10.05.2025`, `10/05/2025` (primero el día) o celdas de fecha reales. Cualquier otro texto de fecha se notifica como error de fila.

### Qué filas pasan a ser historial

OpenFarmPlanner lo decide automáticamente fila por fila; no hay ningún ajuste por temporada ni por fila. Una fila se importa como historial si se cumple al menos una de estas condiciones:

1. Su temporada ya ha terminado.
2. Solo tiene fechas reales, sin fecha prevista de siembra/trasplante.
3. La fecha de siembra/trasplante y el fin de la cosecha están ambos en el pasado. Si el archivo no indica el fin de la cosecha, se estima a partir de la duración de crecimiento y de cosecha del cultivo.

Las filas de historial no generan **tareas abiertas** ni **demanda de semillas o plantones**, y los avisos de rotación o capacidad son solo informativos. Sus fechas previstas se guardan como **fechas reales** (siembra, trasplante y cosecha) y dejan de ser fechas previstas. En la tabla de planes de cultivo las ves por eso en las vistas **Reales** y **Reales o previstas**. En **Previstas**, las celdas de fecha de esas filas quedan vacías pero marcadas; pasa el cursor por encima, enfócalas o mantén pulsado para ver la fecha real registrada. En el móvil, la tarjeta muestra la fecha real directamente. La vista previa de la importación nombra estas vistas en su aviso.

**Cultivos anteriores a tu primera temporada:** una fila que solo tiene fechas reales y cuya fecha real de siembra o plantación es anterior a tu primera temporada se asigna a la primera temporada y conserva su fecha. Una temporada creada por la misma importación también cuenta como primera temporada; para esa fila no se crea ninguna temporada anterior. La vista previa indica la temporada y el motivo. Si un cultivo perenne ya ha superado su vida útil habitual, la vista previa también lo indica; si sigue en pie, introduce su fecha de fin del cultivo en **Detalles de la serie** después de importar. El resultado es la misma serie que obtienes al introducir la fila con su fecha real en la tabla. Las filas con una fecha prevista fuera de su temporada siguen siendo errores.

Los duplicados (misma temporada, cultivo, bancal y fecha de plantación) se omiten. Una importación confirmada se puede deshacer en un solo paso desde el **Historial de versiones**, incluidas las temporadas creadas.

## Exportar cultivos

En **Cultivos → Importación/Exportación** exportas el cultivo actual o todos los cultivos:

- **Excel**, **OpenDocument** o **CSV (.zip)** para editarlos en una hoja de cálculo.
- **JSON** para intercambiar datos de cultivo entre proyectos sin pérdidas.

## Importar cultivos

1. Abre **Cultivos → Importación/Exportación** y elige **Importar desde archivo**.
2. Si lo necesitas, descarga la plantilla, sustituye las filas de ejemplo y rellénala en LibreOffice, Excel u otra hoja de cálculo.
3. Elige el archivo. Se admiten OpenDocument (.ods), Excel (.xlsx), CSV (.csv o .zip) y JSON.
4. La vista previa muestra cómo se ha reconocido cada valor. Después inicia la importación con **Iniciar importación**.

Las filas duplicadas con el mismo nombre y la misma variedad se omiten; solo cuenta la primera.

## Descargar todos tus datos

En **Ajustes de la cuenta → Privacidad y exportación de datos**, **Descargar mis datos** descarga una copia de los datos de tu cuenta, tus proyectos y la biblioteca de cultivos como archivo JSON.

## Interfaz de programación

OpenFarmPlanner tiene una API documentada. Crea tu propia clave de acceso para scripts, automatización y agentes de IA en **Ajustes de la cuenta → Acceso a la API**.

### Conectar clientes de IA externos mediante MCP

Puedes conectar clientes de IA externos compatibles (como ChatGPT, Claude u otros clientes MCP) a un único proyecto a través del punto de conexión MCP remoto (`/api/mcp`). El acceso usa OAuth 2.1 con consentimiento explícito para un proyecto y nivel de permisos (**Lectura**, **Lectura y escritura** o **Lectura, escritura y eliminación**); los clientes compatibles también pueden usar un token de API de proyecto.

Los datos del proyecto seleccionado se transfieren al cliente de IA externo dentro de los permisos concedidos. Las direcciones de correo de los demás miembros del proyecto no se incluyen: los miembros aparecen solo con su nombre. Puedes cancelar de inmediato cualquier conexión MCP o token de API en **Ajustes de la cuenta → Acceso a la API** con **Revocar**.

Con **Lectura y escritura**, un cliente conectado puede crear series planificadas en temporadas existentes, como máximo 50 a la vez. Antes ve las mismas comprobaciones que tú al planificar: bancales adecuados con superficie libre, rotación de cultivos y periodos. Si un bancal está demasiado lleno, no se crea nada; los avisos de rotación o de periodo no bloquean. En las series planificadas puede cambiar el bancal, la fecha de plantación, las fechas de cosecha previstas, el tipo de cultivo, la superficie y las notas, siempre que la serie no haya cambiado desde que la leyó; la superficie del bancal se comprueba siempre. Las series con trabajos registrados, plantas individuales o una superficie dibujada las cambias tú. Un cliente no crea temporadas, fechas reales ni historial, y no elimina series. Cada llamada aparece en el **Historial de versiones** como una sola entrada con tu nombre y la conexión (por ejemplo «Por Martin a través de Claude») y puedes deshacerla allí en un solo paso.
