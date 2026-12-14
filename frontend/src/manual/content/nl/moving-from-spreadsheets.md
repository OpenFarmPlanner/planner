Als je bedrijf tot nu toe in spreadsheets plande, hoef je niet alles opnieuw over te typen. Aan de hand van **Tuinderij Bachwiese** laat dit hoofdstuk zien wat je vooraf verzamelt, in welke volgorde je importeert en hoe de drie importstromen van elkaar verschillen. De stap-voor-stap uitleg staat onder [Importeren en exporteren](manual:import-and-export).

## Wat je vooraf verzamelt

Vóór de eerste import legt Hanna drie dingen klaar uit de bestaande spreadsheets van Tuinderij Bachwiese:

- **Oppervlaktelijst:** locaties, percelen en bedden met breedte, lengte en teeltomgeving (vollegrond, tunnel, kas).
- **Gewassenlijst:** gewassen en rassen met plantafstanden, teeltduur, opkweekduur en verwachte opbrengsten.
- **Eerdere seizoenen:** oude teeltplannen (minimaal van de laatste één tot drie jaar), zodat vruchtwisselingscontroles en seizoensvergelijkingen direct werken.

## De juiste volgorde

Importeer je gegevens altijd in deze volgorde:

1. **Eerst teeltoppervlakken:** bedden en percelen moeten bestaan voordat teelten ernaar kunnen verwijzen. Zie [Teeltoppervlakken](manual:growing-areas).
2. **Daarna gewassen:** neem veelgebruikte gewassen over uit de [Gewassenbibliotheek](manual:crops#gewassenbibliotheek) of importeer je eigen tabel via **Mijn gewassen → Importeren/Exporteren**.
3. **Als laatste teeltplannen — oudste seizoen eerst:** begin met het oudste seizoen (bij Tuinderij Bachwiese eerst 2024, dan 2025 en daarna het huidige seizoen), of gebruik één bestand met een seizoenskolom. Zo ziet de vruchtwisselingscontrole meteen de voorgaande jaren bij het plannen.

## Hoe de drie imports verschillen

Alle drie onderdelen bieden sjablonen om te downloaden en een voorbeeldweergave vóór het opslaan, maar gaan bewust verschillend om met conflicten, duplicaten en ongedaan maken:

- **Teeltoppervlakken ([Teeltoppervlakken exporteren en importeren](manual:import-and-export#teeltoppervlakken-exporteren-en-importeren)):** ondersteunt ODS, XLSX, CSV en JSON; locaties, percelen en bedden mogen in willekeurige volgorde staan en lege standplaatsgegevens blijven overgeërfd. Het voorbeeld toont doelproject, effectief seizoen, nieuwe oppervlakken, ongewijzigd overgeslagen rijen en eventuele conflicten of fouten. Bestaande afwijkende oppervlakken worden als conflict gemeld en nooit overschreven. Een bevestigde import maak je in één stap ongedaan via de **Projectgeschiedenis**.
- **Gewassen ([Gewassen importeren](manual:import-and-export#gewassen-importeren)):** ondersteunt ODS, XLSX, CSV (`.csv` of `.zip`) en JSON. Het voorbeeld toont hoe elke waarde is herkend; je bevestigt met **Import starten**. Dubbele rijen met dezelfde naam en hetzelfde ras worden overgeslagen (alleen de eerste rij telt). Anders dan bij teeltoppervlakken en teeltplannen is er geen gezamenlijk ongedaan maken in één stap; afzonderlijke gewassen bewerk of verwijder je achteraf of je raadpleegt de [Versiegeschiedenis](manual:projects-and-seasons#versiegeschiedenis).
- **Teeltplannen ([Teeltplannen exporteren en importeren](manual:import-and-export#teeltplannen-exporteren-en-importeren)):** ondersteunt ODS, XLSX, CSV en JSON met kolomkoppen in alle ondersteunde talen. Zonder seizoenskolom komen alle rijen in het actieve seizoen; met seizoenskolom worden ze per seizoen gegroepeerd en maakt OpenFarmPlanner ontbrekende seizoenen pas na je uitdrukkelijke bevestiging aan. Onbekende of dubbelzinnige gewassen en bedden los je per bronwaarde direct in het voorbeeld op (koppelen of overslaan); fouten blokkeren alleen de betreffende rij. Verleden rijen (afgelopen seizoenen of alleen werkelijke datums) worden als historie geïmporteerd **zonder open taken** en **zonder zaad- of plantgoedbehoefte**. Dubbele vermeldingen (zelfde seizoen, gewas, bed en plant-/zaaidatum) worden overgeslagen. Een bevestigde import maak je in één stap ongedaan via de **Projectgeschiedenis**, inclusief nieuw aangemaakte seizoenen.

## Veelvoorkomende valkuilen

- **Inconsistente namen:** trek schrijfwijzen als ‘Wortel’ en ‘Wortels’ of ‘Bed 1’ en ‘B1’ vooraf gelijk — of koppel ze netjes in de voorbeeldweergave bij het importeren van teeltplannen.
- **Ontbrekende bedbreedtes:** zonder ingevulde bedbreedte blijft de kolom **Bedmeters** leeg; neem de breedtes direct mee bij het importeren van oppervlakken.
- **Huidige seizoen vóór de historie geïmporteerd:** importeer ook voorgaande jaren, anders herkent [Vruchtwisseling en geschikte bedden](manual:planting-plans#vruchtwisseling-en-geschikte-bedden) recente families niet.
- **Oude jaren als actief plan ingevoerd:** importeer afgesloten jaren in hun verleden seizoen of met werkelijke datums zodat er geen oude open taken of inkoopbehoeften ontstaan.
- **Voorbeeldweergave overslaan:** controleer conflicten, overgeslagen rijen en nieuwe seizoenen altijd even voordat je bevestigt.
