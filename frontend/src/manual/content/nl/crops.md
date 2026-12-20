Onder **Mijn gewassen** houd je de gewassen bij die je teelt, met hun belangrijkste eigenschappen: plantafstanden, teeltduur, opkweek, zaaihoeveelheid en opbrengsten. Teelten, teeltkalender, zaadbehoefte en plantgoedbehoefte rekenen met deze gegevens.

## Gewassen en rassen

1. Voeg een gewas toe met het pluspictogram of neem er een over uit de [gewassenbibliotheek](manual:crops#gewassenbibliotheek).
2. Selecteer een gewas in de lijst om de details te bekijken en te bewerken.
3. Voeg **rassen** toe aan een gewas. Wat je bij een ras niet invult, wordt van het gewas overgenomen.

Het menu van het gewas biedt meer acties, zoals versies, exporteren of verwijderen.

## Seizoensperioden

De perioden voor **opkweek**, **directe zaai** en **uitplanten** geven de gebruikelijke decaden of kalenderweken van het jaar aan. Ze dienen als planningshulp bij de teelten.

- Je kunt een periode beperken tot één teeltomgeving: vollegrond, foliekas of kas. Teelten op percelen met die omgeving gebruiken dan deze perioden, andere teelten de algemene.
- De **oogstduur** telt de dagen van begin tot einde van de oogst van één teelt.

## Vruchtwisseling en combinatieteelt

Onder **Vruchtwisselingseigenschappen** stel je de **plantenfamilie** en de **rotatiepauze** in. De keuzelijst omvat alle erkende vaatplantenfamilies: veelvoorkomende families staan bovenaan en je kunt zoeken op lokale of wetenschappelijke naam. De rotatiepauze is het aantal jaren zonder deze plantenfamilie op hetzelfde bed. Zonder eigen waarde geldt de standaardwaarde van de plantenfamilie; heeft een familie geen standaardwaarde, dan blijft de rotatiepauze leeg tot je zelf een waarde invult.

De planning gebruikt de goede en slechte buren van een gewas om de combinatieteelt op hetzelfde bed te controleren. Een buur kan verwijzen naar een specifiek gewas, een gemarkeerde **soortengroep** (bijvoorbeeld ‘Tomaat (alle gewassoorten)’ voor alle tomatensoorten), een volledige plantenfamilie of vrije tekst. Als meerdere regels op hetzelfde bed van toepassing zijn, gaat de specifiekere regel voor: specifiek gewas boven soortengroep boven plantenfamilie. Bij het importeren van spreadsheets wordt een buurnaam die overeenkomt met een gemarkeerde soortengroep direct aan die groep gekoppeld. Gemarkeerde soortengroepen worden niet aangeboden bij het publiceren van nieuwe bibliotheekvermeldingen; moderatoren beheren de markering (inclusief voorvertoning en opsplitsing van afhankelijke relaties bij het verwijderen) in het gewassoortenbeheer.

## Meerjarige gewassen

- Onder **Tijdplanning** staan de waarden voor **Eenmalige teelt** (inclusief seizoensgebonden oogstperioden) en **Blijvende teelt** op aparte tabbladen; bij een- en tweejarige gewassen zonder blijvende waarden en zonder blijvende standaard blijven de tabbladen verborgen. Van tabblad wisselen wijzigt de standaard niet: alleen **Als standaard gebruiken** bepaalt hoe nieuwe teelten worden gepland, terwijl bestaande teelten hun eigen planningstype houden en bij het opslaan beide sets waarden bewaard blijven. Rassen nemen de standaard van hun gewas over en kunnen na een eigen keuze weer terugkeren. In de gewassenbibliotheek leg je met **Als aanbeveling gebruiken** een **Aanbevolen planningstype** vast of verwijder je het weer; dit geldt als startwaarde bij het importeren. De **Levenscyclus** (eenjarig, tweejarig, meerjarig) is alleen botanische informatie.
- Eindigt een oogstperiode voordat hij begint, dan loopt hij door in het volgende jaar.
- De **jaren tot de eerste oogst** tellen vanaf het uitplanten. Nul of een leeg veld staat oogst vanaf de plantdatum toe.
- Plan bomen en struiken als losse planten in de [grafische weergave](manual:graphic).

## Taaksjablonen en terugkerende taken

Onder **Taaksjablonen** bij een gewas leg je losse of terugkerende verzorgingsstappen vast die voor elke teelt van dat gewas automatisch als afzonderlijke taken in het **Overzicht** ontstaan:

1. Kies **Sjabloon toevoegen** bij het gewas en vul een **Titel** en optioneel een beschrijving in.
2. Kies de **Referentiegebeurtenis** (**Opkweek starten**, **Directe zaai**, **Uitplanten**, **Begin oogst** of **Einde oogst**) en de **Verschuiving in dagen** (negatieve waarden liggen vóór de gebeurtenis, positieve erna, van −3650 tot 3650 dagen).
3. Schakel voor herhalend werk — zoals wekelijks schoffelen of dieven — **Herhalen** in, vul het **Interval in dagen** in en kies onder **Herhalen tot** een vast **Aantal taken** (maximaal 1000 per sjabloon en teelt) of herhaling tot **Begin oogst** of **Einde oogst**.

Elke herhaling wordt als eigen taak aangemaakt en kan los worden afgevinkt of verplaatst. Verwijder je een sjabloon later, dan blijven voltooide taken en handmatig gewijzigde datums behouden.

## Gewassenbibliotheek

De gewassenbibliotheek bevat gewassen die de gemeenschap bijhoudt en die elk project kan gebruiken.

- **Importeren**: neem een gewas als eigen kopie in je project over.
- **Uit bibliotheek overnemen**: verandert een geïmporteerd gewas in de bibliotheek, dan zie je dat bij je gewas en kies je welke waarden je overneemt.
- **Lokaal vastzetten**: eigen waarden kun je lokaal vastzetten. Updates overschrijven ze niet.
- **Meerdere gewassen bewerken**: in de meervoudige selectie onder **Mijn gewassen** selecteert of deselecteert het selectievakje in de selectiebalk alle zichtbare gewassen; een gewas zonder eigen algemene vermelding toont of zijn rassen geselecteerd zijn. **Uit bibliotheek overnemen** opent één compact bevestigingsvenster voor alle geselecteerde gewassen met openstaande updates. Veilige updates en ontbrekende waarden worden automatisch overgenomen, ook als een ras de waarde tot nu toe alleen van zijn gewas overnam; waarden die de bibliotheek nooit had, blijven ongewijzigd. Lokaal vastgezette waarden blijven beschermd en bij conflicten kies je een gezamenlijke strategie of beslis je afzonderlijk. **Verwijderen** en **Kleur van het gewas gebruiken** onder **Meer acties** werken ook op de selectie.
- **Delen**: **Delen met de bibliotheek** publiceert je eigen gewas of je verbeteringen. Afhankelijk van het soort wijziging verschijnt wat je deelt direct in de bibliotheek of na beoordeling door de moderatie (zie [Directe publicatie, beoordeling en bijdrageniveaus](manual:crops#directe-publicatie-beoordeling-en-bijdrageniveaus)). Je krijgt de beslissing als melding, met de feedback van de moderatie als die er is. De moderatie kan ook maar een deel van je waarden toepassen; de melding noemt dan wat wel en wat niet is toegepast. Alleen de groeitijd is verplicht om te publiceren (voor meerjarige gewassen volstaat het jaarlijkse oogstvenster); ontbreekt die, vul hem dan direct in het publicatiedialoog in; hij wordt bij het publiceren ook in je eigen gewas opgeslagen. Heeft de gewassoort al een vergelijkbare rasnaam (bijvoorbeeld “Nantaise 2” en “Nantaise 2/Milan”) of draagt het ras de naam van de gewassoort, dan wijst het publicatiedialoog erop: je kunt aan het bestaande item koppelen of optioneel uitleggen waarom je ras apart is. De hint blokkeert niets, maar de moderatie controleert het ras dan altijd.
- **Bijdragen**: wijkt een gekoppeld gewas af van zijn item, dan kies je met **Bijdragen aan bibliotheek** welke waarden je wilt delen. Alle andere waarden blijven alleen in je project. Waarden die een ras alleen van zijn gewas overneemt, worden niet als waarden van het ras gedeeld; de bibliotheek vult ze aan vanuit het algemene item. Bewerk je een gewas verder terwijl je voorstel nog in beoordeling is, dan werkt **Voorstel bijwerken** dat ene openstaande voorstel bij zonder duplicaten aan te maken, en ongewijzigde waarden worden niet ingediend.
- **Mijn bijdragen**: via de knop **Mijn bijdragen** bovenaan de gewassenbibliotheek (ook bereikbaar via bijdragemeldingen en de chip **Voorstel in beoordeling**) zie je al je eigen bijdragen met status, velddiff, beslissing per veld en feedback van de moderatie. Openstaande bijdragen kun je na bevestiging intrekken. Een item dat je zelf hebt gepubliceerd, trek je direct op de itempagina in via **Meer acties** → **Uit bibliotheek intrekken**; je kunt het later vanuit je gewas opnieuw publiceren. Wanneer een item uit de gewassenbibliotheek wordt ingetrokken, sluiten openstaande voorstellen daarvoor automatisch (eigen voorstellen als **Ingetrokken**, die van anderen als **Gesloten** met melding). Projectbeheerders kunnen daarnaast alleen-lezen overschakelen naar **Bijdragen uit dit project**; bijdragen die leden vanuit andere projecten hebben gedaan blijven privé. Met **Terug naar de gewassenbibliotheek** bovenaan de weergave ga je terug.
- **Bronnen & bescherming**: waarden met een bron, controle of bescherming tonen ernaast een klein statusicoon (boek voor opgegeven bron, vinkje voor gecontroleerd/gecureerd, slot voor beschermd); klikken of tikken opent de bron, status, opmerking en eventuele context. Beschermde waarden (ook waarden die een ras van de algemene soort overneemt) kunnen alleen via een beoordeeld wijzigingsvoorstel worden aangepast; een wijziging neemt nooit automatisch een oude bron over op een nieuwe waarde. Bij het publiceren, synchroniseren of koppelen met gedeelde waarden kun je onder **Bron vermelden (optioneel)** met één tik aangeven waar de waarden vandaan komen (eigen ervaring, literatuur / infoblad, zaadleverancier of overig) en eventueel een titel en link toevoegen; met **Bron voor bepaalde waarden toevoegen** geef je voor gekozen waarden een andere bron op. Je bron verschijnt zonder naam zolang je geen openbare naam hebt ingesteld; dit is vrijwillig, verandert niet of waarden direct worden gepubliceerd of worden gecontroleerd en blijft ongecontroleerd tot een moderator dit bevestigt. Moderators beheren status, bronnen en bescherming per veldgroep via **Bronnen & bescherming** of tijdens het beoordelen van voorstellen.
- **Samen goedkeuren**: op de moderatiepagina filteren moderators openstaande bijdragen op persoon, soort, gewas en indieningsdatum, selecteren ze met de selectievakjes (het vakje in de kop selecteert alle getoonde) en openen een samenvatting met **geselecteerde bijdragen goedkeuren**. Er worden maximaal 50 tegelijk goedgekeurd en alleen bijdragen zonder openstaande beslissing, elk in de getoonde staat. Bijdragen met conflicten, beschermde waarden, andere openstaande voorstellen of zonder uitgangssituatie blijven open voor afzonderlijke beoordeling. Het resultaat vermeldt per bijdrage of die is goedgekeurd, overgeslagen of mislukt. De lijst noemt elke bijdrage bij de gewassoort in jouw taal; wijkt de opgeslagen naam af, dan staat er een kleine regel **Origineel:** met naam en taal onder. Het filter Gewas groepeert bijdragen van dezelfde soort over talen heen.
- **Afwijzing ongedaan maken of heropenen**: wijs je tijdens de afzonderlijke beoordeling per ongeluk een bijdrage af, dan zet **Ongedaan maken** in de melding direct daarna de bijdrage (inclusief het verborgen concept van een nieuw item) weer open en voorkomt een misleidende afwijzingsmelding. Zodra die melding is verdwenen, schakel je de lijst met bijdragen om naar **Afgewezen** en zet je de bijdrage met **Heropenen** terug naar **Openstaand** zonder een nieuwe melding te sturen (een nog ongelezen afwijzingsmelding wordt stil verwijderd).
- **Berichten over bijdragen**: heeft de moderatie vóór de beslissing meer informatie nodig, dan gebruikt ze **Vraag stellen** in het beoordelingsvenster; de bijdrage blijft open en houdt haar plaats in de lijst, en de rij toont **Vraag open**. Je krijgt de vraag met de tekst als melding en antwoordt onder **Mijn bijdragen** in de bijdrage met **Beantwoorden** (ook na een beslissing, zelfs zonder feedback). Het gesprek toont vragen, antwoorden en de feedback van de moderatie in chronologische volgorde; alleen jij en de moderatie zien het. Een antwoord verandert status noch waarden. Berichten zijn platte tekst van maximaal 2000 tekens en kunnen niet worden bewerkt of verwijderd; na vijf berichten op rij antwoordt eerst de moderatie. Bij ingetrokken, gesloten of samengevoegde bijdragen is het gesprek alleen-lezen. Moderators vinden bijdragen met een antwoord gemarkeerd met **Antwoord ontvangen** en in de weergave **Nieuwe antwoorden**, waar ze antwoorden, **Markeren als afgehandeld** gebruiken of een afgewezen bijdrage heropenen met **Heropenen**. Bijdragen met een open vraag of een nieuw antwoord worden niet samen goedgekeurd.

Alleen moderators kunnen bibliotheekitems rechtstreeks bewerken. Alle anderen dragen bij via hun eigen gewassen; de knop **Bewerken** blijft voor hen uitgeschakeld.

Elke wijziging in de bibliotheek wordt als versie opgeslagen. Onder **Discussies** praat je met anderen over een item.

> Het pictogram naast een gewas toont de status: nog niet gedeeld, actueel, nieuwere versie in de bibliotheek, afwijkend van de bibliotheek of wacht op goedkeuring.

### Directe publicatie, beoordeling en bijdrageniveaus

Bijdragen vanuit je eigen gewassen worden per samenhangende veldgroep beoordeeld. Eén bijdrage kan daarom automatisch worden opgesplitst: onkritische onderdelen verschijnen meteen in de bibliotheek, terwijl de overige waarden gebundeld in één voorstel wachten op beoordeling door de moderatie.

**Voor bijdragers — wat direct verschijnt en wat eerst wordt beoordeeld:**

- **Direct gepubliceerd** (in de browser op het niveau **Standaard**):
  - echt ontbrekende waarden in veldgroepen met laag risico (zoals afstanden, groei- en oogstduur, kiem- en stratificatiegegevens, voedings-, licht- en waterbehoefte, winterhardheid, zaadtype, stuk- of bosgewicht en duizendkorrelgewicht);
  - een raswaarde die gelijk is aan de waarde die het ras al van het algemene gewas overneemt;
  - nieuwe, eenduidige rassen en nieuwe algemene vermeldingen voor officiële gewassoorten (inclusief een ras dat samen met zijn nieuwe algemene vermelding wordt gepubliceerd);
  - wijzigingen of verwijderingen van eigen waarden in veldgroepen met laag risico op een eigen gepubliceerd item zolang niemand anders ervan afhankelijk is (geen koppeling uit een ander project, geen versie of goedgekeurde wijziging van een ander account, geen gecontroleerde of gecureerde waarden en bij een algemeen item geen gepubliceerd ras van een ander account).
- **Eerst beoordeeld door de moderatie:**
  - wijzigingen van bestaande waarden op gebruikte items en raswaarden die een overgenomen waarde van het algemene gewas overschrijven;
  - het verwijderen van waarden op gebruikte items;
  - beschermde waarden (inclusief overgenomen beschermde waarden);
  - vrije tekst, plantgezondheid (plagen en ziekten), goede en slechte buren, teeltwijzen, levenscyclus en hoeveelheden buiten de groepen met laag risico (zoals opbrengst of zaadhoeveelheid);
  - voorgestelde (nog niet goedgekeurde) gewassoorten, mogelijke duplicaten of dubbelzinnige rasnamen (zoals een vergelijkbare naam of de naam van de gewassoort);
  - bijdragen via een API-token of een aangemelde AI-assistent. Het vermelden van een bron verandert niet of waarden direct worden gepubliceerd of worden beoordeeld.
- **Statussen onder Mijn bijdragen:** **Direct gepubliceerd** (*Niet beoordeeld door de moderatie*) staat meteen in de bibliotheek, maar moderators kunnen de bijdrage achteraf controleren, terugdraaien of de vermelding verwijderen. **Teruggedraaid** laat zien dat de moderatie een direct gepubliceerde bijdrage heeft teruggedraaid (latere wijzigingen van anderen blijven behouden); je krijgt hiervan een melding. **In beoordeling** wacht op een beslissing en kan tot die tijd worden ingetrokken. **Goedgekeurd**, **Deels goedgekeurd** en **Afgewezen** tonen de beslissing van de moderatie met eventuele feedback. **Ingetrokken**, **Gesloten** en **Samengevoegd** staan voor zelf ingetrokken, automatisch gesloten of met een ander item samengevoegde voorstellen. Als een bijdrage is opgesplitst, verwijzen beide delen naar elkaar.

**Bijdrageniveaus:**

- **Standaard**: de standaardinstelling voor elk account. De bovenstaande regels zijn van toepassing.
- **Vertrouwd**: wordt uitsluitend handmatig door moderators toegekend; er is geen automatische promotie op basis van accountleeftijd, activiteit of aantal bijdragen. Accounts met het niveau **Vertrouwd** mogen daarnaast onbeschermde waarden direct wijzigen, teeltwijzen toevoegen en eigen waarden verwijderen op eigen ongebruikte items. Beschermde waarden, verwijderingen op gebruikte items, naams- of identiteitswijzigingen, mogelijke duplicaten en voorgestelde gewassoorten blijven ook voor hen in beoordeling. Het niveau **Vertrouwd** geeft nooit moderatierechten en schakelt de directe knop **Bewerken** niet in.
- **Beperkte niveaus**: moderators kunnen instellen dat elke bijdrage van een account vooraf wordt beoordeeld (**Beoordeling verplicht**) of bijdragen aan de gewassenbibliotheek blokkeren (**Bijdragen geblokkeerd**). Je eigen projecten, imports en privégewassen blijven onaangetast.

**Voor moderators:**

Op de moderatiepagina (**Gewassenbibliotheek modereren**, alleen in de browser — nooit via API-tokens) beheren moderators direct gepubliceerde bijdragen en bijdrageniveaus:

- **Direct gepubliceerd (recent overzicht):** toont bijdragen die zonder voorafgaande beoordeling zijn gepubliceerd, filterbaar op status, bekeken-status, soort, gewas of ras, bijdrager, periode en openstaande meldingen. Met **Gezien** leg je alleen vast dat een moderator een rij heeft bekeken — dit is geen goedkeuring en geen inhoudelijke controle.
- **Een direct gepubliceerde bijdrage terugdraaien:** **Terugdraaien** opent eerst een voorvertoning. Bij wijzigingen worden alleen veldgroepen die nog de bijgedragen waarde tonen teruggezet op hun vorige waarde en bron; later gewijzigde groepen blijven onaangeroerd en worden als conflict getoond. Een direct gepubliceerde nieuwe vermelding kan met **Vermelding verwijderen** uit de bibliotheek worden verwijderd (gekoppelde projectgewassen blijven als eigen gewassen bestaan), zolang er geen latere versies, gepubliceerde rassen of openstaande gekoppelde voorstellen van afhangen. De bijdrager ontvangt een melding.
- **Bijdrageniveau wijzigen:** via **Niveau beheren** bij een bijdrage of in de lijst **Bijdrageniveaus** onder **Bijdrageregels** (die alle accounts met een ander niveau dan **Standaard** toont) open je het venster **Bijdrageniveau** van een account. Kies het nieuwe niveau, vul een zakelijke, bijdragegerelateerde **Reden** in (alleen zichtbaar voor de moderatie, zonder privégegevens) en bevestig met **Niveau opslaan**; met **Reden vervangen** werk je alleen de toelichting bij. De wijziging geldt vanaf de volgende bijdrage. Je kunt je eigen niveau niet wijzigen, en voor een andere moderator of beheerder is een bibliotheekbeheerder nodig. Vervangen beslissingen en redenen worden uiterlijk zes maanden daarna verwijderd.
- **Noodschakelaar onder Bijdrageregels:** met de schakelaar **Directe publicatie voor standaardaccounts** pauzeer je directe publicatie met opgave van een reden (**Pauzeren**). Vanaf dat moment wacht elke bijdrage van standaardaccounts op beoordeling; al gepubliceerde items blijven staan, terwijl accounts met het niveau **Vertrouwd** en moderators gewoon doorgaan. Met **Hervatten** (eveneens met reden) schakel je directe publicatie weer in.

## Gewassen importeren en exporteren

**Importeren/exporteren** wisselt gewassen uit als spreadsheet. Details staan in [Import en export](manual:import-and-export).
