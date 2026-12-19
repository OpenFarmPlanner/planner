Con un asistente de IA como Claude o ChatGPT trabajas con tu proyecto en lenguaje corriente: preguntas por tus cultivos y series, le pides que te proponga bancales o que cree series planificadas. El asistente se conecta mediante el Model Context Protocol (MCP), un estándar abierto para este tipo de conexiones. OpenFarmPlanner no ejecuta ningún modelo de IA propio; el modelo pertenece al asistente que conectas.

## Qué puede hacer un asistente

- **Leer:** consultar y buscar los cultivos, la biblioteca de cultivos, las ubicaciones, parcelas, bancales, temporadas, series, tareas, proveedores y semillas de tu proyecto.
- **Comprobar:** proponer bancales adecuados con superficie libre y comprobar la rotación de cultivos y los periodos.
- **Modificar:** según los permisos, crear y editar cultivos, incorporar fichas de la biblioteca de cultivos, y crear y modificar series planificadas.

Una conexión vale siempre para un solo proyecto. Los miembros, las invitaciones, los ajustes de la cuenta y la administración del proyecto quedan cerrados para los asistentes.

## Conectar

La dirección del servidor está en **Ajustes de la cuenta → Acceso a la API**, junto a **URL del servidor MCP**, por ejemplo `https://openfarmplanner.org/api/mcp`.

1. Añade en tu asistente un conector personalizado con esta dirección. En Claude Code basta con este comando:

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. El asistente abre el inicio de sesión de OpenFarmPlanner. Inicia sesión si todavía no lo has hecho.
3. Elige el **Proyecto** y los **Permisos**. **Lectura** viene preseleccionado.
4. Confirma con **Permitir acceso**. **Rechazar** cancela; en ese caso no se transfiere ningún dato.

Los programas que no admiten este inicio de sesión pueden usar en su lugar un token de API, que creas en la misma página.

## Permisos

| Permiso | Qué puede hacer el asistente |
| --- | --- |
| **Lectura** | Leer los datos del proyecto y realizar comprobaciones. No puede cambiar nada. |
| **Lectura y escritura** | Además, crear y editar cultivos, incorporar fichas de la biblioteca de cultivos, importar cultivos, y crear y modificar series planificadas. |
| **Lectura, escritura y eliminación** | Además, eliminar y restaurar cultivos. |

Elige el permiso más pequeño que baste para tus preguntas. Para cambiar de permiso, revoca la conexión y vuelve a conectar el asistente.

### Series

Con **Lectura y escritura**, un asistente conectado puede crear series planificadas en temporadas existentes, como máximo 50 a la vez. Antes ve las mismas comprobaciones que tú al planificar: bancales adecuados con superficie libre, rotación de cultivos y periodos. Si un bancal está demasiado lleno, no se crea nada; los avisos de rotación o de periodo no bloquean. En las series planificadas puede cambiar el bancal, la fecha de plantación, las fechas de cosecha previstas, el tipo de cultivo, la superficie y las notas, siempre que la serie no haya cambiado desde que la leyó; la superficie del bancal se comprueba siempre. Las series con trabajos registrados, plantas individuales o una superficie dibujada las cambias tú. Un asistente no crea temporadas, fechas reales ni historial, y no elimina series. Cada llamada aparece en el **Historial de versiones** como una sola entrada con tu nombre y la conexión (por ejemplo «Por Martin a través de Claude») y puedes deshacerla allí en un solo paso.

## Desconectar

En **Ajustes de la cuenta → Acceso a la API**, **Conexiones MCP (OAuth)** muestra cada conexión con su proyecto y su permiso. **Revocar** termina una conexión de inmediato; después, el asistente ya no puede acceder al proyecto. Si te retiran de un proyecto, tus conexiones a ese proyecto terminan automáticamente.

## Protección de datos

Los datos del proyecto seleccionado se transfieren al asistente conectado y a su proveedor dentro del permiso concedido. Las direcciones de correo de los demás miembros del proyecto no se incluyen: los miembros aparecen solo con su nombre. El proveedor trata los datos según su propia política de privacidad; los detalles figuran en nuestra política de privacidad.

## Preguntas de ejemplo

- «¿Qué cultivos están en qué bancales en la temporada 2027?»
- «¿Qué bancales tienen todavía sitio para 200 plantas de lechuga en mayo?»
- «Comprueba la rotación si pongo patatas en el bancal 3.»
- «¿Hay remolacha en la biblioteca de cultivos? Incorpórala a mi proyecto.»
- «Crea tres series de rábanos con dos semanas de diferencia en la temporada 2027.»

## Detalles técnicos

La [documentación técnica de MCP](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) describe los puntos de conexión, el inicio de sesión y todas las herramientas.
