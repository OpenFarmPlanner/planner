Si tu finca planificaba hasta ahora en hojas de cálculo, no hace falta volver a teclearlo todo. Con el ejemplo de **Huerta Bachwiese**, este capítulo muestra qué reunir antes, en qué orden importar y cómo se diferencian los tres flujos de importación. El paso a paso completo está en [Importar y exportar](manual:import-and-export).

## Qué reunir antes de migrar

Antes de su primera importación, Hanna recopila tres cosas de las hojas de cálculo de Huerta Bachwiese:

- **Lista de superficies:** emplazamientos, parcelas y bancales con ancho, largo y entorno de cultivo (aire libre, túnel, invernadero).
- **Lista de cultivos:** cultivos y variedades con marcos de plantación, duración del cultivo, duración de semillero y rendimientos esperados.
- **Temporadas anteriores:** planes de cultivo pasados (al menos de los últimos uno a tres años) para que la rotación y la comparación de temporadas funcionen desde el primer día.

## El orden correcto

Importa siempre tus datos en este orden:

1. **Primero las superficies de cultivo:** los bancales y parcelas deben existir antes de que las series apunten a ellos. Ver [Superficies de cultivo](manual:growing-areas).
2. **Después los cultivos:** importa cultivos habituales desde la [Biblioteca de cultivos](manual:crops#biblioteca-de-cultivos) o importa tu propia hoja mediante **Mis cultivos → Importar/Exportar**.
3. **Por último los planes de cultivo, empezando por la temporada más antigua:** importa primero la temporada más antigua (en Huerta Bachwiese: 2024, luego 2025 y después la temporada actual), o sube un solo archivo con columna de temporada. Así el control de rotación detecta desde el principio las familias de años anteriores.

## En qué se diferencian las tres importaciones

Los tres apartados ofrecen plantillas descargables y una vista previa antes de guardar, pero gestionan conflictos, duplicados y deshacer de forma deliberadamente distinta:

- **Superficies de cultivo ([Exportar e importar superficies de cultivo](manual:import-and-export#exportar-e-importar-superficies-de-cultivo)):** admite ODS, XLSX, CSV y JSON; emplazamientos, parcelas y bancales pueden venir en cualquier orden y las condiciones vacías se mantienen heredadas. La vista previa muestra proyecto destino, temporada efectiva, superficies nuevas, filas sin cambios omitidas y posibles conflictos o errores. Las superficies existentes con diferencias se marcan como conflicto y no se sobrescriben. Una importación confirmada se puede deshacer en un solo paso desde el **Historial de versiones**.
- **Cultivos ([Importar cultivos](manual:import-and-export#importar-cultivos)):** admite ODS, XLSX, CSV (`.csv` o `.zip`) y JSON. La vista previa muestra cómo se interpretó cada valor; confirmas con **Iniciar importación**. Las filas duplicadas con el mismo nombre y variedad se omiten (solo cuenta la primera fila). A diferencia de superficies y planes de cultivo, aquí no existe un deshacer en bloque de un paso; puedes editar o borrar cultivos concretos o revisar el [Historial de versiones](manual:projects-and-seasons#historial-de-versiones).
- **Planes de cultivo ([Exportar e importar planes de cultivo](manual:import-and-export#exportar-e-importar-planes-de-cultivo)):** admite ODS, XLSX, CSV y JSON con encabezados reconocidos en todos los idiomas soportados. Sin columna de temporada, todas las filas entran en la temporada activa; con columna de temporada, se agrupan por temporada y las temporadas que falten solo se crean tras tu confirmación explícita. Los cultivos y bancales desconocidos o ambiguos se resuelven en la vista previa por valor de origen (asignar destino u omitir); los errores solo bloquean la fila afectada. Las filas pasadas (temporadas pasadas o solo fechas reales) se importan como historial **sin tareas abiertas** ni **necesidad de semillas o plantones**. Los duplicados (misma temporada, cultivo, bancal y fecha de siembra/trasplante) se omiten. Una importación confirmada se puede deshacer en un solo paso desde el **Historial de versiones**, incluidas las temporadas creadas.

## Errores frecuentes

- **Nombres inconsistentes:** unifica antes variantes como «Zanahoria» y «Zanahorias» o «Bancal 1» y «B1», o asígnalas con cuidado en la vista previa al importar planes.
- **Anchos de bancal sin completar:** sin ancho registrado, la columna **Metros de bancal** queda vacía; incluye los anchos ya al importar superficies.
- **Importar la temporada actual antes que el historial:** trae también años anteriores; de lo contrario, [Rotación de cultivos y bancales adecuados](manual:planting-plans#rotacion-de-cultivos-y-bancales-adecuados) no verá las familias recientes.
- **Años pasados como plan activo:** importa años ya cerrados en su temporada pasada o con fechas reales para no generar tareas abiertas antiguas ni demanda de compra.
- **Saltarse la vista previa:** revisa siempre conflictos, filas omitidas y temporadas nuevas antes de confirmar.
