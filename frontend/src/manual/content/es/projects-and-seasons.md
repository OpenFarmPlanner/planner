## Proyectos

Un proyecto contiene todos los datos de una finca: superficies, cultivos, series, cosechas y proveedores. Puedes trabajar en varios proyectos.

- Con el selector de proyectos de la barra superior abres otro proyecto o creas uno con **Nuevo proyecto**.
- Un proyecto eliminado permanece 30 días en la **Papelera** del selector de proyectos y se puede restaurar hasta entonces.

### Unidades

En **Ajustes del proyecto → General → Unidades**, un administrador elige **Métricas** (m, cm, m², kg) o **Estadounidenses** (ft, in, ft², lb). La elección vale para todas las personas del proyecto y solo cambia cómo se muestran e introducen los valores, ningún valor guardado. Un proyecto creado con **Nuevo proyecto** empieza en unidades métricas, o en estadounidenses si el idioma de la aplicación es **English (US)**. Los archivos de importación y exportación siguen siendo métricos. Este manual usa unidades métricas.

## Trabajar en equipo

1. Abre el menú de arriba a la derecha y elige **Ajustes del proyecto**.
2. En **Invitar a una persona**, introduce la dirección de correo, elige el rol **Miembro** o **Administrador** y confirma con **Invitar**.
3. La persona invitada recibe un correo y se une al proyecto.

Cada persona del proyecto tiene el rol **Miembro** o **Administrador**; siempre queda al menos un administrador. Los cambios de los demás aparecen sin recargar la página. En **Roles y permisos**, dentro de **Miembros**, puedes abrir la comparación en cualquier momento:

- **Miembro:** ve, crea, edita y elimina los datos habituales del proyecto (superficies de cultivo, cultivos, series, cosechas, tareas y proveedores), gestiona temporadas y el patrón de temporada, exporta los datos del proyecto, consulta la lista de miembros y el historial de versiones, y deshace sus propios desplazamientos en la vista gráfica.
- **Administrador:** tiene todos los permisos de un miembro y además puede editar los ajustes del proyecto (nombre, términos regionales, moneda predeterminada, unidades, medidas predeterminadas de los bancales, planificación de cultivos, biblioteca de cultivos), invitar a personas, revocar invitaciones, cambiar el rol de otros miembros o quitarlos, restaurar versiones anteriores en el historial, y eliminar o restaurar el proyecto en un plazo de 30 días.

El rol **Administrador** solo se aplica a ese proyecto — no a la administración de la plataforma, la moderación de la biblioteca pública de cultivos ni los tokens de API.

## Historial de versiones

Cada cambio se guarda y queda registrado. **Abrir el historial de versiones** en el menú de arriba a la derecha (`Alt` + `V`) muestra quién cambió qué y cuándo, y restaura estados anteriores.

## Temporadas

Las series pertenecen siempre a una temporada. Las temporadas regulares duran doce meses y empiezan el primer día del mes que fijas en el **patrón de temporada**, por ejemplo el 1 de enero o el 1 de octubre.

- El **selector de temporada** de la barra superior muestra la temporada activa. Allí cambias de temporada o creas la siguiente.
- Cambia el patrón de temporada en los **Ajustes del proyecto**. El cambio solo afecta a las temporadas creadas después.
- Las fechas de trasplante de una serie quedan dentro de su temporada.

### Crear una temporada nueva

1. Abre el selector de temporada y elige la sugerencia **Crear la temporada …**.
2. Activa **Copiar los planes de cultivo** si quieres partir de las series de la temporada anterior.
3. Confirma con **Crear**.

Si el patrón no enlaza sin huecos con la última temporada, elige si mantienes el hueco o el solapamiento, creas una temporada de transición o fijas tú el inicio.

Si antes se eliminó una temporada de este periodo, **Crear** la restaura con sus series. El diálogo indica cuántas son y **Copiar los planes de cultivo** aparece desactivado. Si lo activas, las series copiadas se añaden a ellas.

### Copiar datos de una temporada anterior

**Copiar datos** en el menú de una temporada copia series de una temporada anterior:

1. Elige la **Temporada de origen**.
2. Opcional: **Usar las fechas reales para planificar**. Si falta una fecha real, se usa la fecha prevista anterior.
3. Revisa la **Vista previa**. Muestra cuántas series se añaden y cuáles no caben en la temporada de destino. En la vista previa puedes desplegar las series que pierden su ubicación gráfica: cultivo, bancales y, si cambian, superficie y número de plantas. Lo mismo ocurre en la vista previa al crear una temporada. Las series cuya superficie de cultivo no está disponible en la temporada de destino se cuentan aparte.
4. Si hay conflictos de rotación de cultivos, elige **Copiar sin bancal**, **Copiar igualmente en los mismos bancales** o **No copiar**.

Las series plurianuales continúan y se quedan en su temporada original. En temporadas posteriores sus datos de planificación siguen siendo de solo lectura (edítalos en la temporada de origen), pero puedes añadir y editar notas y fotos directamente.

Con la **rotación de parcelas** activada, las parcelas de un grupo pueden tener distinto número de bancales. Los bancales se asignan en el orden configurado; los planes de los bancales sobrantes se copian sin bancal (superficie sin cambios) y las plantaciones individuales en ellos no se copian. Las disposiciones gráficas se trasladan sin cambios cuando todas sus partes caben en el bancal de destino sin solaparse.
