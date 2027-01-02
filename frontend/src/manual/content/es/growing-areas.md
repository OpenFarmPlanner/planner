Las superficies de tu finca se organizan en tres niveles:

- **Ubicación**: un lugar de tu finca, por ejemplo la propia finca o un terreno arrendado. Un proyecto tiene al menos una ubicación.
- **Parcela**: una parte de una ubicación, por ejemplo un campo o un túnel.
- **Bancal**: la superficie más pequeña en la que crecen los cultivos. Las series se asignan a bancales.

Todo está en **Superficies de cultivo**. La vista de lista muestra la estructura como árbol; la vista [gráfica](manual:graphic), como plano a escala. Ambas usan los mismos datos.

## Crear parcelas y bancales

1. Abre **Superficies de cultivo**.
2. Pasa el ratón sobre una ubicación o una parcela y elige el icono más para crear debajo una parcela o un bancal. En móvil, toca la ubicación o la parcela y selecciona **Añadir parcela** o **Añadir bancal** en el menú de tres puntos.
3. Introduce el nombre, el largo y el ancho directamente en la tabla.

### Varios bancales a la vez

En el menú contextual de una parcela, **Añadir varios bancales** crea de una vez bancales del mismo tamaño. **Duplicar parcela** copia una parcela junto con sus bancales.

### Más ubicaciones

Si cultivas en varios lugares, añádelos en **Ubicaciones** con dirección, coordenadas, tipo de suelo o descripción. Después asigna las parcelas a la ubicación correcta.

## Editar y quitar

- Edita las entradas directamente en la tabla.
- No hay un tamaño máximo fijo. Un bancal no puede ser más grande que su parcela ni una parcela más grande que su ubicación; si un tamaño no cabe, el mensaje indica la superficie del elemento superior.
- Cuando un cultivo iniciado o tareas ejecutadas bloquean un cambio de medidas en la temporada seleccionada, el diálogo explica el motivo y el siguiente paso (elegir una temporada posterior, crear la próxima temporada o registrar el fin de cosecha o la fecha de fin del cultivo). Si las medidas simplemente se introdujeron mal, puedes pasar directamente a **Corregir las medidas** en el mismo diálogo sin volver a escribir los valores.
- Si cambias la longitud de una parcela, los bancales igual de largos cambian con ella. Los bancales más cortos se quedan igual mientras quepan; si no, toman la nueva longitud. El mensaje indica el número de bancales y las longitudes. Tras alargarla, **Volver a … en los bancales** devuelve solo los bancales; tras acortarla, puedes deshacer todo junto. Si hay series que ya no caben, el diálogo muestra antes los nuevos valores y **Acortar todo a la vez** guarda en un solo paso. Los bancales sin longitud y anchura y los que cruzan la parcela no cambian.
- Si acortas un bancal y sus series ya no caben, el diálogo muestra los nuevos valores. **Acortar bancal y series** guarda todo en un solo paso: cada serie conserva su parte del bancal y las filas demasiado largas toman la nueva longitud. Puedes deshacer todo junto en el historial de versiones. Los cultivos colocados en el gráfico y los cultivos ya iniciados no se acortan.
- El icono **Crear una serie para este bancal** planifica directamente sobre un bancal.
- Renombrar, quitar y otras acciones están en el menú contextual del clic derecho.
- Al quitar una superficie, eliges si conservas sus entradas. Si las conservas, el trabajo registrado mantiene su superficie y las asignaciones solo previstas quedan libres.
- Quita en un solo paso varios bancales o varias parcelas de una misma ubicación: selecciónalos con `Mayús`, `Ctrl` o `⌘` + clic (en pantallas táctiles, mantén pulsado y elige **Seleccionar varios**) y elige **Quitar superficies**. Confirmas como mucho una vez, y **Deshacer** los restaura todos juntos.

## Entorno de cultivo y rotación

Define el entorno de cultivo de una parcela: **campo abierto**, **túnel** o **invernadero**. Activa la columna opcional **Entorno de cultivo** desde **Columnas** en la tabla o cámbialo en **Condiciones del lugar** en los detalles de la parcela. Los bancales muestran el entorno de cultivo de su parcela en solo lectura. Los cultivos pueden tener periodos propios para ese entorno, consulta [Cultivos](manual:crops#periodos-estacionales).

La rotación de cultivos se comprueba por bancal en cuanto asignas un bancal a una serie. Consulta [Plan de cultivos](manual:planting-plans#rotacion-de-cultivos-y-bancales-adecuados).
