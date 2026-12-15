Je gegevens zijn van jou. Je kunt ze altijd als spreadsheet downloaden en gewassen uit spreadsheets importeren.

## Tabellen exporteren

De meeste pagina's hebben naast de tabel een knop **Tabel exporteren**:

1. Kies **Tabel exporteren**.
2. Kies de omvang: **Huidige weergave (gefilterd)** of **Alle records in deze tabel**.
3. Kies het formaat: OpenDocument (.ods), Excel (.xlsx) of CSV.

Je kunt onder meer teelten, teeltoppervlakken, locaties, gewassen, oogsten, taken, leveranciers en de zaad- en plantgoedbehoefte exporteren. Kolomkoppen en datums volgen de taal van de app. De bestandsnaam begint met de projectnaam en eindigt met de exportdatum.

## Teeltoppervlakken exporteren en importeren

Op de pagina **Teeltoppervlakken** kun je locaties, percelen en bedden exporteren als **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** of **JSON** en ze ook weer importeren:

1. Kies **Teeltoppervlakken importeren** naast de tabel (of in het werkruimtemenu op mobiel).
2. Download zo nodig een sjabloon met voorbeelden (**ODS**, **XLSX**, **CSV** of **JSON**) en bewerk dit in LibreOffice, Excel of een teksteditor.
3. Kies het bestand. Locaties, percelen en bedden mogen in willekeurige volgorde staan; lege standplaatsomstandigheden blijven overgeërfd.
4. Het voorbeeld toont het doelproject, het actieve seizoen, nieuwe oppervlakken, ongewijzigd overgeslagen items en eventuele conflicten of fouten. Bevestig daarna met **Importeren**.

Ongewijzigde bestaande oppervlakken worden overgeslagen; afwijkingen worden als conflict gemeld en niet overschreven. Een voltooide import kan als één stap ongedaan worden gemaakt via de **Projectgeschiedenis**.

Een nieuw project bevat een lege locatie met de naam van het project. Brengt je bestand eigen locaties mee en heb je die locatie nog nooit gebruikt, dan toont het voorbeeld een selectievakje (standaard aangevinkt): ‘De lege locatie ‘…’ wordt vervangen door de locaties uit het bestand.’ Vink het uit om de locatie te behouden. Het vervangen hoort bij de import en wordt samen met de import ongedaan gemaakt.

## Teeltplannen exporteren en importeren

Op de pagina **Teeltplannen** kun je de huidige weergave, het actieve seizoen of alle seizoenen exporteren als **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** of **JSON**, en weer importeren:

1. Kies **Teeltplannen importeren** naast de tabel (of direct op de lege pagina).
2. Download indien nodig een sjabloon met voorbeelden (**ODS**, **XLSX**, **CSV** of **JSON**) en bewerk dit in LibreOffice, Excel of een teksteditor. Kolomkoppen worden in alle ondersteunde talen herkend.
3. Kies het bestand. Zonder seizoenkolom gaan alle rijen naar het actieve seizoen; met seizoenkolom worden ze per seizoen gegroepeerd. Ontbrekende seizoenen worden pas aangemaakt na uitdrukkelijke bevestiging.
4. Los onbekende of dubbelzinnige gewassen en bedden direct in het voorbeeld op (doel kiezen of rijen overslaan); elke keuze geldt voor alle rijen met dezelfde bronwaarde. Fouten blokkeren alleen hun eigen rij.

Historische rijen (afgelopen seizoenen of alleen werkelijke datums) worden als historie geïmporteerd: ze maken **geen open taken** en **geen zaaizaad- of plantgoedbehoefte** aan, en vruchtwisselings- of capaciteitsmeldingen blijven informatief. Dubbele rijen (zelfde seizoen, gewas, bed en plantdatum) worden overgeslagen. Een bevestigde import kan in één stap ongedaan worden gemaakt via de **Projectgeschiedenis**, inclusief de nieuw aangemaakte seizoenen.

## Gewassen exporteren

Onder **Gewassen → Importeren/exporteren** exporteer je het huidige gewas of alle gewassen:

- **Excel**, **OpenDocument** of **CSV (.zip)** om in een spreadsheet te bewerken.
- **JSON** om gewasgegevens zonder verlies tussen projecten uit te wisselen.

## Gewassen importeren

1. Open **Gewassen → Importeren/exporteren** en kies **Uit bestand importeren**.
2. Download zo nodig de sjabloon, vervang de voorbeeldrijen en vul hem in met LibreOffice, Excel of een ander spreadsheetprogramma.
3. Kies het bestand. OpenDocument (.ods), Excel (.xlsx), CSV (.csv of .zip) en JSON worden ondersteund.
4. Het voorbeeld toont hoe elke waarde is herkend. Start daarna de import met **Import starten**.

Dubbele rijen met dezelfde naam en hetzelfde ras worden overgeslagen; alleen de eerste rij telt.

## Al je gegevens downloaden

Onder **Accountinstellingen → Privacy en gegevensexport** downloadt **Mijn gegevens downloaden** een kopie van je account-, project- en gewassenbibliotheekgegevens als JSON-bestand.

## Programmeerinterface

OpenFarmPlanner heeft een gedocumenteerde API. Maak onder **Accountinstellingen → API-toegang** je eigen toegangssleutel voor scripts, automatisering en AI-agents.

### Externe AI-clients verbinden via MCP

Je kunt compatibele externe AI-clients (zoals ChatGPT, Claude of andere MCP-clients) via het remote MCP-eindpunt (`/api/mcp`) met één project verbinden. Aanmelden gebeurt met OAuth 2.1 en expliciete toestemming voor één project en rechtenniveau (**Lezen**, **Lezen en schrijven** of **Lezen, schrijven en verwijderen**); compatibele clients kunnen ook een project-API-token gebruiken.

Gegevens uit het gekozen project worden binnen de verleende rechten doorgestuurd naar de verbonden externe AI-client. Je kunt elke MCP-verbinding of elk API-token direct intrekken onder **Accountinstellingen → API-toegang** via **Intrekken**.
