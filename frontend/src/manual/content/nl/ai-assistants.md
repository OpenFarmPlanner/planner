Met een AI-assistent zoals Claude of ChatGPT werk je in gewone taal met je project: je stelt vragen over gewassen en teelten, laat bedden voorstellen of laat geplande teelten aanmaken. De assistent maakt verbinding via het Model Context Protocol (MCP), een open standaard voor zulke verbindingen. OpenFarmPlanner draait zelf geen AI-model; het model hoort bij de assistent die je verbindt.

## Wat een assistent kan

- **Lezen:** de gewassen, gewassenbibliotheek, locaties, percelen, bedden, seizoenen, teelten, taken, leveranciers en het zaad van je project opvragen en doorzoeken.
- **Controleren:** geschikte bedden met vrije oppervlakte voorstellen en vruchtwisseling en perioden controleren.
- **Wijzigen:** afhankelijk van de rechten gewassen aanmaken en bewerken, items uit de gewassenbibliotheek overnemen en geplande teelten aanmaken en wijzigen.

Een verbinding geldt altijd voor precies één project. Leden, uitnodigingen, accountinstellingen en het projectbeheer blijven gesloten voor assistenten.

## Verbinden

Het adres van de server staat onder **Accountinstellingen → API-toegang** bij **MCP-server-URL**, bijvoorbeeld `https://openfarmplanner.org/api/mcp`.

1. Voeg in je assistent een eigen connector met dit adres toe. In Claude Code volstaat deze opdracht:

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. De assistent opent de aanmelding van OpenFarmPlanner. Meld je aan als je dat nog niet bent.
3. Kies het **Project** en de **Rechten**. **Lezen** is vooraf geselecteerd.
4. Bevestig met **Toegang toestaan**. **Weigeren** breekt af; er worden dan geen gegevens doorgestuurd.

Programma's zonder deze aanmelding kunnen in plaats daarvan een API-token gebruiken, dat je op dezelfde pagina aanmaakt.

## Rechten

| Recht | Wat de assistent mag |
| --- | --- |
| **Lezen** | De gegevens van het project lezen en controles uitvoeren. Hij kan niets wijzigen. |
| **Lezen en schrijven** | Daarnaast gewassen aanmaken en bewerken, items uit de gewassenbibliotheek overnemen, gewassen importeren en geplande teelten aanmaken en wijzigen. |
| **Lezen, schrijven en verwijderen** | Daarnaast gewassen verwijderen en herstellen. |

Kies het kleinste recht dat voor je vragen volstaat. Voor een ander recht trek je de verbinding in en verbind je de assistent opnieuw.

### Teelten

Met **Lezen en schrijven** kan een verbonden assistent geplande teelten in bestaande seizoenen aanmaken, maximaal 50 tegelijk. Daarvoor ziet hij dezelfde controles als jij bij het plannen: geschikte bedden met vrije oppervlakte, vruchtwisseling en perioden. Is een bed te vol, dan wordt niets aangemaakt; hints over vruchtwisseling of perioden blokkeren niet. Bij geplande teelten kan hij bed, plantdatum, geplande oogstdata, teeltwijze, oppervlakte en notities wijzigen, zolang de teelt sinds het lezen niet is veranderd; de bedoppervlakte wordt altijd gecontroleerd. Teelten met geregistreerd werk, losse planten of een getekende oppervlakte wijzig je zelf. Een assistent maakt geen seizoenen, werkelijke data of geschiedenis aan en verwijdert geen teelten. Elke aanroep verschijnt in de **Versiegeschiedenis** als één item met je naam en de verbinding (bijvoorbeeld ‘Door Martin via Claude’) en is daar in één stap ongedaan te maken.

## Verbinding verbreken

Onder **Accountinstellingen → API-toegang** toont **MCP-verbindingen (OAuth)** elke verbinding met haar project en recht. **Intrekken** beëindigt een verbinding direct; de assistent heeft daarna geen toegang meer tot het project. Word je uit een project verwijderd, dan eindigen je verbindingen met dat project automatisch.

## Privacy

Gegevens uit het gekozen project worden binnen het verleende recht doorgestuurd naar de verbonden assistent en zijn aanbieder. De e-mailadressen van andere projectleden horen daar niet bij: leden verschijnen alleen met hun naam. De aanbieder verwerkt de gegevens volgens zijn eigen privacyverklaring; details staan in onze privacyverklaring.

## Voorbeeldvragen

- ‘Welke gewassen staan in het seizoen 2027 op welke bedden?’
- ‘Welke bedden hebben in mei nog plaats voor 200 slaplanten?’
- ‘Controleer de vruchtwisseling als ik aardappelen op bed 3 zet.’
- ‘Staat rode biet in de gewassenbibliotheek? Neem die over in mijn project.’
- ‘Maak in het seizoen 2027 drie teelten radijs aan met twee weken tussenruimte.’

## Technische details

De [technische MCP-documentatie](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) beschrijft de eindpunten, de aanmelding en alle tools.
