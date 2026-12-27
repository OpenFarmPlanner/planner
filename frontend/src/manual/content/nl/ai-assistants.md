Met een AI-assistent zoals Claude of ChatGPT werk je in gewone taal met je project: je stelt vragen over gewassen en teelten, laat bedden voorstellen of laat geplande teelten aanmaken. De assistent maakt verbinding via het Model Context Protocol (MCP), een open standaard voor zulke verbindingen. OpenFarmPlanner draait zelf geen AI-model; het model hoort bij de assistent die je verbindt.

## Wat een assistent kan

- **Lezen:** de gewassen, gewassenbibliotheek, locaties, percelen, bedden, seizoenen, teelten, taken, leveranciers en het zaad van je project opvragen en doorzoeken.
- **Controleren:** geschikte bedden met vrije oppervlakte voorstellen en vruchtwisseling en perioden controleren.
- **Wijzigen:** afhankelijk van de rechten gewassen aanmaken en bewerken, items uit de gewassenbibliotheek overnemen en geplande teelten aanmaken en wijzigen.

Een verbinding geldt voor de projecten die je selecteert, elk met een eigen recht. Met meerdere verbonden projecten noemt de assistent bij elk verzoek het project; hij kan opvragen welke verbonden zijn. De projectinstellingen (regio, valuta, standaardmaten van de bedden, seizoenspatroon en regels voor opvolgteelten) kan hij lezen, maar niet wijzigen. Leden, uitnodigingen, accountinstellingen en het projectbeheer blijven gesloten voor assistenten.

## Verbinden

Het adres van de server staat onder **Accountinstellingen → API-toegang** bij **MCP-server-URL**, bijvoorbeeld `https://openfarmplanner.org/api/mcp`.

1. Voeg in je assistent een eigen connector met dit adres toe. In Claude Code volstaat deze opdracht:

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. De assistent opent de aanmelding van OpenFarmPlanner. Meld je aan als je dat nog niet bent.
3. Kies onder **Projecten selecteren** de projecten en per project de **Rechten**. **Lezen** is vooraf geselecteerd; heb je maar één project, dan is het al geselecteerd. Met **Nieuwe projecten die ik maak automatisch toevoegen** komen projecten die je later aanmaakt erbij met **Lezen**; projecten waarvoor je wordt uitgenodigd niet.
4. Bevestig met **Toegang toestaan**. **Weigeren** breekt af; er worden dan geen gegevens doorgestuurd.

Programma's zonder deze aanmelding kunnen in plaats daarvan een API-token gebruiken, dat je op dezelfde pagina aanmaakt.

## Rechten

| Recht | Wat de assistent mag |
| --- | --- |
| **Lezen** | De gegevens van het project lezen en controles uitvoeren. Hij kan niets wijzigen. |
| **Lezen en schrijven** | Daarnaast gewassen aanmaken en bewerken, items uit de gewassenbibliotheek overnemen, gewassen importeren en geplande teelten aanmaken en wijzigen. |
| **Lezen, schrijven en verwijderen** | Daarnaast gewassen verwijderen en herstellen. |

Kies het kleinste recht dat voor je vragen volstaat. Projecten en rechten kun je later wijzigen zonder de assistent opnieuw te verbinden (zie hieronder).

### Teelten

Met **Lezen en schrijven** kan een verbonden assistent geplande teelten in bestaande seizoenen aanmaken, maximaal 50 tegelijk. Daarvoor ziet hij dezelfde controles als jij bij het plannen: geschikte bedden met vrije oppervlakte, vruchtwisseling en perioden. Is een bed te vol, dan wordt niets aangemaakt; hints over vruchtwisseling of perioden blokkeren niet. Bij geplande teelten kan hij bed, plantdatum, geplande oogstdata, teeltwijze, teeltmethode, oppervlakte en notities wijzigen, zolang de teelt sinds het lezen niet is veranderd; de bedoppervlakte wordt altijd gecontroleerd. Teelten met geregistreerd werk, losse planten of een getekende oppervlakte wijzig je zelf. Een assistent maakt geen seizoenen, werkelijke data of geschiedenis aan en verwijdert geen teelten. Elke aanroep verschijnt in de **Versiegeschiedenis** als één item met je naam en de verbinding (bijvoorbeeld ‘Door Martin via Claude’) en is daar in één stap ongedaan te maken.

### Moderatiewachtrij

Modereer je de gewassenbibliotheek, dan biedt het verbinden ook **Moderatiewachtrij lezen** aan. Deze schakelaar staat uit en geldt voor de hele verbinding, ongeacht de rechten van haar projecten. De assistent kan dan openstaande bijdragen voor een inhoudelijke controle opsommen en openen: voorgestelde en huidige waarden, bronnen, mogelijke duplicaten en eerdere beslissingen. Goedkeuren, afwijzen of samenvoegen kan hij niet; dat beslis je in de app. Namen en vertrouwensniveaus van bijdragers en moderatoren worden niet doorgegeven, en notities evenmin: bijdragers verschijnen alleen als ‘contributor_1’, ‘contributor_2’ enzovoort samen met hun expliciete taalinstelling (of leeg als er geen is opgeslagen), en als er een notitie is, verwijst de assistent je naar de app. In **Verbinding bewerken** zet je de toegang aan of uit; die eindigt zodra je niet meer modereert.

Met toegang tot de wachtrij kun je ook **Beslissingssuggesties toevoegen** inschakelen (ook in **Verbinding bewerken**; schakel je de toegang tot de wachtrij uit, dan stopt ook dit). De assistent mag dan bij een openstaande bijdrage een suggestie toevoegen: goedkeuren, afwijzen of onduidelijk, met een korte reden en eventueel bronnen, een beslissing per veldgroep en een concept van de feedback. Laat een goedkeuringssuggestie minstens één veldgroep weg, dan toont de app haar als **AI-suggestie: Gedeeltelijk goedkeuren**; bij samen goedkeuren staan actuele gedeeltelijke goedkeuringen, afwijzingen en onduidelijke suggesties eerst uit. Een nieuwe suggestie vervangt de vorige. De suggestie verandert niets aan de bijdrage en stuurt geen melding; de indiener ziet haar nooit. Alleen jij kunt in de app goedkeuren of afwijzen. Neem je een afwijzingssuggestie over met **AI-suggestie overnemen**, dan gaan alle apart afwijsbare veldgroepen naar **Niet toepassen** en wordt **Afwijzen** de opvallende knop; zet je een veldgroep terug op **Toepassen**, dan komt de normale weergave terug. Beslis je daarna tegen de overgenomen suggestie terwijl het concept van de feedback ongewijzigd is, dan vraagt de app eerst om bevestiging (**Feedback bewerken** of **Toch verzenden**). Is de suggestie intussen vernieuwd, dan toont de eerste klik de nieuwe versie met een melding en vult de tweede klik het formulier. Na een enkelvoudige volledige of gedeeltelijke goedkeuring in de browser (niet bij bulkgoedkeuringen, bevestigde wijzigingspakketten, versieherstelpogingen of soortcorrecties) kun je de beslissing 12 seconden lang ongedaan maken met **Ongedaan maken**; de melding wordt tot dan vastgehouden en een teruggedraaide goedkeuring telt niet meer mee in de suggestiestatistieken.

### Wijzigingen aan de gewassenbibliotheek voorbereiden (API-token)

Modereer je de gewassenbibliotheek, dan kun je bij het maken van een API-token met **Lezen en schrijven** of meer **Wijzigingen aan de gewassenbibliotheek voorbereiden** inschakelen. Zo'n token heeft een vervaldatum over hoogstens 365 dagen nodig (90 dagen staan voorgeselecteerd); het werkt tot het einde van die dag en een melding in de app herinnert je er zeven dagen voor het verlopen aan. Een tool kan dan bibliotheekitems bewerken, de gewassoort van een item corrigeren en de **Versies** lezen. Er gaat niets live: alle wijzigingen van één token worden als pakket verzameld bovenaan **Bijdragen aan de gewassenbibliotheek**, en de antwoorden aan de tool zeggen dat de wijziging op bevestiging wacht. Elke moderator, jij ook, opent het pakket met **Alles beoordelen**, ziet oude en nieuwe waarden met hun bronnen, kan losse wijzigingen deselecteren en past de rest toe met **Alles bevestigen**. Wijzigingen met een conflict, verouderde wijzigingen, beschermde, gecontroleerde of gecureerde waarden en open vragen blijven met hun reden in het pakket, en daarover beslis je één voor één. Met **Verwerpen** trek je de overige wijzigingen van je eigen pakket in. Onder **Versies** zie je via welk token een wijziging binnenkwam, wie haar voorbereidde en wie haar bevestigde. Geef het token alleen aan tools die je vertrouwt; het werkt niet meer zodra je niet meer modereert.

Met zo'n token kan een tool ook **Gewassoortwijzigingen** als concept aanmaken en bewerken, hun items toewijzen en het voorbeeld lezen; de namen van andere projecten ziet hij daarin niet. **Uitvoeren**, **Ongedaan maken** en **Concept verwerpen** blijven in de app.

## Verbinding verbreken

Onder **Accountinstellingen → API-toegang** toont **MCP-verbindingen (OAuth)** elke verbinding met haar projecten en rechten. **Bewerken** opent **Verbinding bewerken**: daar wijzig je de projecten, de rechten en of nieuwe projecten automatisch worden toegevoegd; **Opslaan** geldt vanaf het volgende verzoek van de assistent. Geef je meer vrij dan voorheen, dan zie je dezelfde melding over de gegevensoverdracht als bij het verbinden. **Intrekken** beëindigt een verbinding direct; de assistent heeft daarna geen toegang meer tot haar projecten. Word je uit een project verwijderd of verlaat je het, dan eindigt de toegang tot dat project automatisch; de andere projecten van de verbinding blijven verbonden.

## Privacy

Gegevens uit de gekozen projecten worden binnen het per project verleende recht doorgestuurd naar de verbonden assistent en zijn aanbieder. De e-mailadressen van andere projectleden horen daar niet bij: leden verschijnen alleen met hun naam. De aanbieder verwerkt de gegevens volgens zijn eigen privacyverklaring; details staan in onze privacyverklaring.

## Voorbeeldvragen

- ‘Welke gewassen staan in het seizoen 2027 op welke bedden?’
- ‘Welke bedden hebben in mei nog plaats voor 200 slaplanten?’
- ‘Controleer de vruchtwisseling als ik aardappelen op bed 3 zet.’
- ‘Staat rode biet in de gewassenbibliotheek? Neem die over in mijn project.’
- ‘Maak in het seizoen 2027 drie teelten radijs aan met twee weken tussenruimte.’

## Technische details

De [technische MCP-documentatie](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) beschrijft de eindpunten, de aanmelding en alle tools.
