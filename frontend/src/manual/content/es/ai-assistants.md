Con un asistente de IA como Claude o ChatGPT trabajas con tu proyecto en lenguaje corriente: preguntas por tus cultivos y series, le pides que te proponga bancales o que cree series planificadas. El asistente se conecta mediante el Model Context Protocol (MCP), un estándar abierto para este tipo de conexiones. OpenFarmPlanner no ejecuta ningún modelo de IA propio; el modelo pertenece al asistente que conectas.

## Qué puede hacer un asistente

- **Leer:** consultar y buscar los cultivos, la biblioteca de cultivos, las ubicaciones, parcelas, bancales, temporadas, series, tareas, proveedores y semillas de tu proyecto.
- **Comprobar:** proponer bancales adecuados con superficie libre y comprobar la rotación de cultivos y los periodos.
- **Modificar:** según los permisos, crear y editar cultivos, incorporar fichas de la biblioteca de cultivos, y crear y modificar series planificadas.

Una conexión vale para los proyectos que selecciones, cada uno con su propio permiso. Con varios proyectos conectados, el asistente indica el proyecto en cada solicitud; puede consultar cuáles están conectados. Puede leer los ajustes del proyecto (región, moneda, medidas predeterminadas de los bancales, patrón de temporada y reglas de las siembras escalonadas), pero no cambiarlos. Los miembros, las invitaciones, los ajustes de la cuenta y la administración del proyecto quedan cerrados para los asistentes.

## Conectar

La dirección del servidor está en **Ajustes de la cuenta → Acceso a la API**, junto a **URL del servidor MCP**, por ejemplo `https://openfarmplanner.org/api/mcp`.

1. Añade en tu asistente un conector personalizado con esta dirección. En Claude Code basta con este comando:

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. El asistente abre el inicio de sesión de OpenFarmPlanner. Inicia sesión si todavía no lo has hecho.
3. En **Seleccionar proyectos**, elige los proyectos y los **Permisos** de cada uno. **Lectura** viene preseleccionado; si solo tienes un proyecto, ya está seleccionado. Con **Añadir automáticamente los nuevos proyectos que cree**, los proyectos que crees más adelante se añaden con **Lectura**; los proyectos a los que te inviten, no.
4. Confirma con **Permitir acceso**. **Rechazar** cancela; en ese caso no se transfiere ningún dato.

Los programas que no admiten este inicio de sesión pueden usar en su lugar un token de API, que creas en la misma página.

## Permisos

| Permiso | Qué puede hacer el asistente |
| --- | --- |
| **Lectura** | Leer los datos del proyecto y realizar comprobaciones. No puede cambiar nada. |
| **Lectura y escritura** | Además, crear y editar cultivos, incorporar fichas de la biblioteca de cultivos, importar cultivos, y crear y modificar series planificadas. |
| **Lectura, escritura y eliminación** | Además, eliminar y restaurar cultivos. |

Elige el permiso más pequeño que baste para tus preguntas. Puedes cambiar los proyectos y los permisos más adelante sin volver a conectar el asistente (ver abajo).

### Series

Con **Lectura y escritura**, un asistente conectado puede crear series planificadas en temporadas existentes, como máximo 50 a la vez. Antes ve las mismas comprobaciones que tú al planificar: bancales adecuados con superficie libre, rotación de cultivos y periodos. Si un bancal está demasiado lleno, no se crea nada; los avisos de rotación o de periodo no bloquean. En las series planificadas puede cambiar el bancal, la fecha de plantación, las fechas de cosecha previstas, el tipo de cultivo, el método de cultivo, la superficie y las notas, siempre que la serie no haya cambiado desde que la leyó; la superficie del bancal se comprueba siempre. Las series con trabajos registrados, plantas individuales o una superficie dibujada las cambias tú. Un asistente no crea temporadas, fechas reales ni historial, y no elimina series. Cada llamada aparece en el **Historial de versiones** como una sola entrada con tu nombre y la conexión (por ejemplo «Por Martin a través de Claude») y puedes deshacerla allí en un solo paso.

### Cola de moderación

Si moderas la biblioteca de cultivos, al conectar también se ofrece **Leer la cola de moderación**. Esta opción está desactivada y se aplica a toda la conexión, sean cuales sean los permisos de sus proyectos. El asistente puede entonces listar y abrir las contribuciones pendientes para una revisión técnica: valores propuestos y actuales, fuentes, posibles duplicados y decisiones anteriores. No puede aprobar, rechazar ni fusionar nada; tú decides en la aplicación. No se transmiten nombres ni niveles de confianza de contribuyentes y moderadores, ni tampoco notas: los contribuyentes solo aparecen como «contributor_1», «contributor_2», etc., junto con su idioma configurado de forma explícita (o vacío si no hay ninguno guardado), y cuando existe una nota, el asistente te remite a la aplicación. Activas o desactivas este acceso en **Editar conexión**; termina en cuanto dejas de moderar.

Con el acceso a la cola activado, también puedes activar **Añadir sugerencias de decisión** (también en **Editar conexión**; si desactivas el acceso a la cola, esto también termina). El asistente puede entonces añadir una sugerencia a una contribución pendiente: aprobar, rechazar o dudosa, con un motivo breve y, opcionalmente, fuentes, una decisión por grupo de campos y un borrador de los comentarios. Cuando una sugerencia de aprobación omite al menos un grupo de campos, la aplicación la muestra como **Sugerencia de la IA: Aprobar en parte**; al aprobar en conjunto, las aprobaciones parciales, los rechazos y las sugerencias dudosas vigentes empiezan desmarcados. Una sugerencia nueva sustituye a la anterior. La sugerencia no cambia nada en la contribución ni envía notificaciones; quien la envió nunca la ve. Solo tú puedes aprobar o rechazar en la aplicación. Al usar una sugerencia de rechazo con **Usar la sugerencia de la IA**, todos los grupos de campos rechazables por separado pasan a **No aplicar** y **Rechazar** se convierte en el botón destacado; si vuelves a poner un grupo en **Aplicar**, se restablece el énfasis habitual. Si después decides en contra de la sugerencia aplicada y el borrador de los comentarios no ha cambiado, la aplicación pregunta antes (**Editar comentarios** o **Enviar de todos modos**). Si la sugerencia se actualizó mientras tanto, el primer clic muestra la nueva versión con un aviso y el segundo rellena el formulario. Tras una aprobación individual total o parcial en el navegador (no en aprobaciones en lote, paquetes de cambios confirmados, restauraciones de versión ni correcciones de especie), puedes deshacer la decisión durante 12 segundos con **Deshacer**; la notificación queda retenida hasta entonces y una aprobación deshecha deja de contar en las estadísticas de sugerencias.

### Preparar cambios en la biblioteca de cultivos (token de API)

Si moderas la biblioteca de cultivos, al crear un token de API con **Lectura y escritura** o más puedes activar **Preparar cambios en la biblioteca de cultivos**. Un token así necesita una fecha de caducidad dentro de 365 días como máximo (90 días vienen preseleccionados); vale hasta el final de ese día y una notificación en la aplicación te avisa siete días antes de que caduque. Una herramienta puede entonces editar fichas de la biblioteca, corregir la especie de cultivo de una ficha y leer sus **Versiones**. No se publica nada: todos los cambios de un token se reúnen en un paquete arriba en **Contribuciones a la biblioteca de cultivos**, y las respuestas a la herramienta indican que el cambio espera confirmación. Cualquier moderador, tú incluido, abre el paquete con **Revisar todo**, ve los valores antiguos y nuevos con sus fuentes, puede deseleccionar cambios sueltos y aplica el resto con **Confirmar todo**. Los cambios con conflicto, los cambios desfasados, los valores protegidos, revisados o curados y las preguntas abiertas se quedan en el paquete con su motivo, y decides sobre ellos uno a uno. **Descartar** retira los cambios restantes de tu propio paquete. En **Versiones** ves por qué token llegó un cambio, quién lo preparó y quién lo confirmó. Da el token solo a herramientas de confianza; deja de funcionar en cuanto dejas de moderar.

Con un token así, una herramienta también puede crear y editar **Cambios de especie de cultivo** como borrador, asignar sus fichas y leer la vista previa; en ella no ve los nombres de otros proyectos. **Aplicar**, **Deshacer** y **Descartar borrador** siguen estando solo en la aplicación.

## Desconectar

En **Ajustes de la cuenta → Acceso a la API**, **Conexiones MCP (OAuth)** muestra cada conexión con sus proyectos y permisos. **Editar** abre **Editar conexión**: allí cambias los proyectos, los permisos y si los proyectos nuevos se añaden automáticamente; **Guardar** se aplica desde la siguiente solicitud del asistente. Si concedes más que antes, ves el mismo aviso sobre la transferencia de datos que al conectar. **Revocar** termina una conexión de inmediato; después, el asistente ya no puede acceder a ninguno de sus proyectos. Si te retiran de un proyecto o lo abandonas, el acceso a ese proyecto termina automáticamente; los demás proyectos de la conexión siguen conectados.

## Protección de datos

Los datos de los proyectos seleccionados se transfieren al asistente conectado y a su proveedor dentro del permiso concedido para cada uno. Las direcciones de correo de los demás miembros del proyecto no se incluyen: los miembros aparecen solo con su nombre. El proveedor trata los datos según su propia política de privacidad; los detalles figuran en nuestra política de privacidad.

## Preguntas de ejemplo

- «¿Qué cultivos están en qué bancales en la temporada 2027?»
- «¿Qué bancales tienen todavía sitio para 200 plantas de lechuga en mayo?»
- «Comprueba la rotación si pongo patatas en el bancal 3.»
- «¿Hay remolacha en la biblioteca de cultivos? Incorpórala a mi proyecto.»
- «Crea tres series de rábanos con dos semanas de diferencia en la temporada 2027.»

## Detalles técnicos

La [documentación técnica de MCP](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) describe los puntos de conexión, el inicio de sesión y todas las herramientas.
