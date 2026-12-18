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

Ongewijzigde bestaande oppervlakken worden overgeslagen; afwijkingen worden als conflict gemeld en niet overschreven. Een voltooide import kan als één stap ongedaan worden gemaakt via de **Versiegeschiedenis**.

Een nieuw project bevat een lege locatie met de naam van het project. Brengt je bestand eigen locaties mee en heb je die locatie nog nooit gebruikt, dan toont het voorbeeld een selectievakje (standaard aangevinkt): ‘De lege locatie ‘…’ wordt vervangen door de locaties uit het bestand.’ Vink het uit om de locatie te behouden. Het vervangen hoort bij de import en wordt samen met de import ongedaan gemaakt.

## Teeltplannen exporteren en importeren

Op de pagina **Teeltplannen** kun je de huidige weergave, het actieve seizoen of alle seizoenen exporteren als **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** of **JSON**, en weer importeren:

1. Kies **Teeltplannen importeren** naast de tabel (of direct op de lege pagina).
2. Download indien nodig een sjabloon met voorbeelden (**ODS**, **XLSX**, **CSV** of **JSON**) en bewerk dit in LibreOffice, Excel of een teksteditor. Kolomkoppen worden in alle ondersteunde talen herkend.
3. Kies het bestand. Zonder seizoensaanduiding komen alle rijen in het actieve seizoen. Wil je meerdere seizoenen tegelijk importeren, gebruik dan een kolom **Seizoen** of een tabblad per seizoen (zie hieronder). Ontbrekende seizoenen worden pas aangemaakt na je uitdrukkelijke bevestiging. Importeer het **oudste seizoen eerst**.
4. Los onbekende of dubbelzinnige gewassen en bedden direct in het voorbeeld op (doel kiezen of rijen overslaan); elke keuze geldt voor alle rijen met dezelfde bronwaarde. Fouten blokkeren alleen hun eigen rij.

### Wat het bestand nodig heeft

- **Per rij:** een bed (of **Bed-ID**), een gewas (of **Gewas-ID**) en minstens één zaai-/plantdatum, gepland (**Geplande zaai-/plantdatum**) of werkelijk (**Werkelijke zaai-/plantdatum**). Locatie, perceel, variëteit, teeltwijze, oppervlakte, bedaandeel, oogstdatums en notities zijn optioneel.
- **Meerdere seizoenen, optie 1:** een kolom **Seizoen** met het seizoen in elke rij.
- **Meerdere seizoenen, optie 2:** in een ODS- of XLSX-werkmap één tabblad per seizoen, genoemd naar het seizoen, bijvoorbeeld `2025` of `2025/26`. De tabbladnaam telt alleen mee als het bestand geen seizoenskolom heeft; tabbladen met een andere naam gaan naar het actieve seizoen.
- **Seizoensnotatie:** het jaar (`2025`), de naam van een bestaand seizoen of, voor seizoenen over de jaarwisseling, `2025/26`, `2025-2026` of `25/26`.
- **Datumnotatie:** `2025-05-10`, `10.05.2025`, `10/05/2025` (eerst de dag) of echte datumcellen. Andere datumtekst wordt als rijfout gemeld.

### Welke rijen historie worden

OpenFarmPlanner bepaalt dit automatisch per rij; er is geen instelling per seizoen of rij. Een rij wordt als historie geïmporteerd als minstens één van deze voorwaarden geldt:

1. Het seizoen is al voorbij.
2. De rij bevat alleen werkelijke datums, zonder geplande zaai-/plantdatum.
3. De zaai-/plantdatum en het einde van de oogst liggen allebei in het verleden. Staat het einde van de oogst niet in het bestand, dan wordt het geschat uit de groei- en oogstduur van het gewas.

Historierijen maken **geen open taken** en **geen zaaizaad- of plantgoedbehoefte** aan, en vruchtwisselings- of capaciteitsmeldingen blijven informatief. Hun geplande datums worden opgeslagen als **werkelijke datums** (zaaien, uitplanten en oogst) en zijn dan geen geplande datums meer. In de tabel met teeltplannen zie je ze daarom in de weergaven **Werkelijk** en **Werkelijk of gepland**. In **Gepland** blijven de datumcellen van zulke rijen leeg maar gemarkeerd; beweeg erover, zet er de focus op of druk lang om de vastgelegde werkelijke datum te zien. Op een telefoon toont de kaart de werkelijke datum direct. Het voorbeeld bij de import noemt deze weergaven in de melding.

**Gewassen van vóór je eerste seizoen:** een rij met alleen werkelijke datums, waarvan de werkelijke zaai- of plantdatum vóór je eerste seizoen ligt, wordt aan het eerste seizoen toegewezen en behoudt haar datum. Een seizoen dat dezelfde import aanmaakt, telt ook als eerste seizoen; voor zo'n rij wordt geen eerder seizoen aangemaakt. Het voorbeeld noemt het seizoen en de reden. Is de gebruikelijke productieve levensduur van een meerjarig gewas al voorbij, dan meldt het voorbeeld dat ook; staat het gewas er nog, vul dan na het importeren de einddatum van de teelt in bij **Teeltdetails**. Het resultaat is dezelfde teelt als wanneer je de rij met haar werkelijke datum in de tabel invoert. Rijen met een geplande datum buiten hun seizoen blijven fouten.

Dubbele rijen (zelfde seizoen, gewas, bed en plantdatum) worden overgeslagen. Een bevestigde import kan in één stap ongedaan worden gemaakt via de **Versiegeschiedenis**, inclusief de nieuw aangemaakte seizoenen.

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

Gegevens uit het gekozen project worden binnen de verleende rechten doorgestuurd naar de verbonden externe AI-client. De e-mailadressen van andere projectleden horen daar niet bij: leden verschijnen alleen met hun naam. Je kunt elke MCP-verbinding of elk API-token direct intrekken onder **Accountinstellingen → API-toegang** via **Intrekken**.

Met **Lezen en schrijven** kan een verbonden client geplande teelten in bestaande seizoenen aanmaken, maximaal 50 tegelijk. Daarvoor ziet hij dezelfde controles als jij bij het plannen: geschikte bedden met vrije oppervlakte, vruchtwisseling en perioden. Is een bed te vol, dan wordt niets aangemaakt; hints over vruchtwisseling of perioden blokkeren niet. Bij geplande teelten kan hij bed, plantdatum, geplande oogstdata, teeltwijze, oppervlakte en notities wijzigen, zolang de teelt sinds het lezen niet is veranderd; de bedoppervlakte wordt altijd gecontroleerd. Teelten met geregistreerd werk, losse planten of een getekende oppervlakte wijzig je zelf. Een client maakt geen seizoenen, werkelijke data of geschiedenis aan en verwijdert geen teelten. Elke aanroep verschijnt in de **Versiegeschiedenis** als één item met je naam en de verbinding (bijvoorbeeld ‘Door Martin via Claude’) en is daar in één stap ongedaan te maken.
