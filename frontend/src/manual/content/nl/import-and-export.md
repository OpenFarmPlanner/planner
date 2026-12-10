Je gegevens zijn van jou. Je kunt ze altijd als spreadsheet downloaden en gewassen uit spreadsheets importeren.

## Tabellen exporteren

De meeste pagina's hebben naast de tabel een knop **Tabel exporteren**:

1. Kies **Tabel exporteren**.
2. Kies de omvang: **Huidige weergave (gefilterd)** of **Alle records in deze tabel**.
3. Kies het formaat: OpenDocument (.ods), Excel (.xlsx) of CSV.

Je kunt onder meer teelten, teeltoppervlakken, locaties, gewassen, oogsten, taken, leveranciers en de zaad- en plantgoedbehoefte exporteren. Kolomkoppen en datums volgen de taal van de app. De bestandsnaam begint met de projectnaam en eindigt met de exportdatum.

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
