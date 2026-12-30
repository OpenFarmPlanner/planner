Du äger dina uppgifter. Du kan när som helst hämta dem som ett kalkylblad och importera grödor från kalkylblad.

## Exportera tabeller

På de flesta sidor finns knappen **Exportera tabell** bredvid tabellen.

1. Välj **Exportera tabell**.
2. Välj **Aktuell vy (filtrerad)** eller **Alla poster i tabellen**.
3. Välj formatet OpenDocument (.ods), Excel (.xlsx) eller CSV.

Du kan bland annat exportera odlingsplaner, odlingsytor, odlingsplatser, grödor, skördar, uppgifter, leverantörer samt utsädes- och plantbehov. Kolumnrubriker och datum följer appens språk. Filnamnet börjar med projektets namn och slutar med exportdatumet.

## Exportera och importera odlingsytor

På sidan **Odlingsytor** kan du exportera odlingsplatser, skiften och bäddar som **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** eller **JSON**. Så här importerar du dem igen.

1. Välj **Importera odlingsytor** bredvid tabellen eller i arbetsytans meny på telefonen.
2. Hämta vid behov en mall med exempel (**ODS**, **Excel**, **CSV** eller **JSON**) och redigera den i LibreOffice, Excel eller en textredigerare.
3. Välj filen. Rader med odlingsplatser, skiften och bäddar kan stå i valfri ordning. Om fälten för odlingsförhållanden är tomma ärvs värdena även fortsättningsvis. Filer med odlingsplaner och projektexporter känns igen och avvisas med en hänvisning.
4. Förhandsgranskningen visar målprojektet, vilken säsong som gäller, nya ytor, oförändrade poster som hoppas över samt eventuella konflikter och fel. Bekräfta med **Importera**.

Oförändrade befintliga ytor hoppas över. Befintliga ytor med avvikande uppgifter visas som konflikter och skrivs aldrig över. Du kan ångra en slutförd import i ett steg via **Versionshistorik**.

Ett nytt projekt har en tom odlingsplats med samma namn som projektet. Om filen innehåller egna odlingsplatser och du aldrig har använt den tomma odlingsplatsen visas en förvald kryssruta i förhandsgranskningen. Den anger att den tomma odlingsplatsen ersätts med odlingsplatserna från filen. Avmarkera rutan om du vill behålla odlingsplatsen. Ersättningen ingår i importen och ångras tillsammans med den.

## Exportera och importera odlingsplaner

På sidan **Odlingsplaner** kan du exportera den aktuella vyn, den aktiva säsongen eller alla säsonger som **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** eller **JSON**. Så här importerar du dem igen.

1. Välj **Importera odlingsplaner** bredvid tabellen eller direkt i den tomma vyn.
2. Hämta vid behov en mall med exempel (**ODS**, **Excel**, **CSV** eller **JSON**) och redigera den i LibreOffice, Excel eller en textredigerare. Kolumnrubriker känns igen på alla språk som gränssnittet stöder. Bäddar och grödor måste redan finnas i projektet. Exempelraderna använder ytorna och grödorna från mallarna för odlingsytor och grödor; ersätt dem med dina egna uppgifter.
3. Välj filen. Utan uppgifter om säsong hamnar alla rader i den aktiva säsongen. För att importera flera säsonger samtidigt använder du kolumnen **Säsong** eller ett blad per säsong (se nedan). Saknade säsonger skapas bara om du uttryckligen bekräftar det. Importera **den äldsta säsongen först**. Filer med odlingsytor och projektexporter känns igen och avvisas med en hänvisning.
4. Hantera okända eller tvetydiga grödor och bäddar direkt i förhandsgranskningen. Välj vad de ska motsvara eller hoppa över raderna. Varje val gäller alla rader med samma källvärde. Rader som bara saknar det här valet räknas som **Öppen tilldelning**, inte som fel, och importeras först när de har tilldelats. Ett radfel blockerar bara den berörda raden.

### Vad filen måste innehålla

- **Varje rad** behöver en bädd (eller **Bädd-ID**), en gröda (eller **Gröd-ID**) och minst ett datum för sådd eller plantering, antingen **Planerat så- eller planteringsdatum** eller **Faktiskt så- eller planteringsdatum**. Odlingsplats, skifte, sort, odlingsmetod, odlingssätt, yta, andel av bädden, skördedatum och anteckningar är valfria. Om **Yta** och **Andel av bädden** lämnas tomma använder importen bäddens hela yta; om bädden saknar angiven yta visar förhandsgranskningen ett meddelande.
- **Flera säsonger, alternativ 1**. Använd kolumnen **Säsong** och ange säsong på varje rad.
- **Flera säsonger, alternativ 2**. Använd ett blad per säsong i en ODS- eller XLSX-arbetsbok. Ge bladet samma namn som säsongen, till exempel `2025` eller `2025/26`. Bladnamnet används bara när filen saknar säsongskolumn. Blad med andra namn förs till den aktiva säsongen.
- **Säsongen** kan anges som årtal (`2025`), namnet på en befintlig säsong eller, för säsonger som sträcker sig över årsskiftet, `2025/26`, `2025-2026` eller `25/26`.
- **Datum** kan anges som `2025-05-10`, `10.05.2025`, `10/05/2025` (dagen först) eller i riktiga datumceller. Annan datumtext ger ett radfel.

### Vilka rader blir historik?

OpenFarmPlanner avgör detta automatiskt för varje rad. Det finns ingen inställning för enskilda säsonger eller rader. En rad importeras som historik om minst ett av följande villkor är uppfyllt.

1. Säsongen är redan slut.
2. Raden innehåller bara faktiska datum och saknar planerat så- eller planteringsdatum.
3. Både planteringsdatum och skördeslut har passerat. Om filen saknar skördeslut uppskattas det utifrån grödans tillväxttid och skördens längd.

Historikrader ger **inga öppna uppgifter** och **inget utsädes- eller plantbehov**. Meddelanden om växtföljd eller kapacitet visas bara som information. Planerade datum för sådd, utplantering och skörd sparas som **faktiska datum** och räknas därefter inte längre som planerade. I tabellen Odlingsplaner visas de därför i datumvyerna **Faktiska** och **Faktiska eller planerade**. I **Planerade** är datumcellerna tomma men markerade. Håll pekaren över en cell, ge den fokus eller håll fingret på den för att se det registrerade faktiska datumet. På telefonen visas det faktiska datumet direkt på plankortet. I förhandsgranskningen av importen ser du hur många nya rader som importeras som historik för varje säsong.

**Grödor från tiden före din första säsong**. Om en rad bara har faktiska datum och sådden eller planteringen skedde före den första säsongen förs raden till den första säsongen och behåller sitt datum. Även en säsong som skapas vid samma import kan räknas som den första. Ingen tidigare säsong skapas för en sådan rad. Förhandsgranskningen anger säsongen och orsaken. Där ser du också om en flerårig gröda har passerat sin normala produktiva livslängd. Om grödan fortfarande står kvar anger du röjningsdatum i **Uppgifter om odlingsplanen** efter importen. Det ger samma odlingsplan som om du registrerat raden med det faktiska datumet direkt i tabellen. Rader med planerade datum utanför sin säsong ger fortfarande fel.

Dubblettrader med samma säsong, gröda, bädd och planteringsdatum hoppas över. I **Versionshistorik** kan du ångra en bekräftad import i ett steg, inklusive alla säsonger som skapades vid importen.

## Exportera grödor

Under **Mina grödor → Import/export** kan du exportera den aktuella grödan eller alla grödor.

- Välj **Excel**, **OpenDocument** eller **CSV (.zip)** för redigering i ett kalkylprogram.
- Välj **JSON** för att överföra uppgifter om grödor mellan projekt utan informationsförlust.

## Importera grödor

1. Öppna **Mina grödor → Import/export** och välj **Importera från fil**.
2. Hämta vid behov mallen, ersätt exempelraderna och fyll i den med LibreOffice, Excel eller ett annat kalkylprogram.
3. Välj filen. OpenDocument (.ods), Excel (.xlsx), CSV (.csv eller .zip) och JSON stöds. En projektexport kan inte importeras.
4. Förhandsgranskningen visar hur varje värde tolkades. Välj sedan **Starta import**.

Dubblettrader med samma namn och sort hoppas över. Bara den första raden används.

Om en ny rad anger en växtart som har slagits ihop med en annan eller ersatts får grödan den nya växtarten vid importen. Du ser ett meddelande om det i förhandsgranskningen.

En grödas egna **Odlingssätt** ligger i en egen tabell i filen. Importen matchar dem efter namn: den ändrar odlingssätt med samma namn, lägger till nya och lämnar odlingssätt som inte nämns i filen oförändrade.

## Hämta alla dina uppgifter

Gå till **Kontoinställningar → Integritet och dataexport** och välj **Hämta mina uppgifter** för att hämta en kopia av dina uppgifter från kontot, projekten och grödbiblioteket som en JSON-fil.

## Programmeringsgränssnitt

OpenFarmPlanner har ett dokumenterat API. Under **Kontoinställningar → API-åtkomst** kan du skapa en egen åtkomstnyckel för skript, automatisering och AI-agenter.

I [Ansluta AI-assistenter](manual:ai-assistants) kan du läsa hur du ansluter AI-assistenter som Claude och ChatGPT till ett projekt via MCP.
