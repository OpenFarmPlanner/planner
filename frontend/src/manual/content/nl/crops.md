Onder **Mijn gewassen** houd je de gewassen bij die je teelt, met hun belangrijkste eigenschappen: plantafstanden, teeltduur, opkweek, zaaihoeveelheid en opbrengsten. Teelten, teeltkalender, zaadbehoefte en plantgoedbehoefte rekenen met deze gegevens.

## Gewassen en rassen

1. Voeg een gewas toe met het pluspictogram of neem er een over uit de [gewassenbibliotheek](manual:crops#gewassenbibliotheek).
2. Selecteer een gewas in de lijst om de details te bekijken en te bewerken.
3. Voeg **rassen** toe aan een gewas. Wat je bij een ras niet invult, wordt van het gewas overgenomen.

Het menu van het gewas biedt meer acties, zoals versies, exporteren of verwijderen.

## Seizoensperioden

De perioden voor **opkweek**, **directe zaai** en **uitplanten** geven de gebruikelijke decaden of kalenderweken van het jaar aan. Ze dienen als planningshulp bij de teelten.

- De perioden voor de **Oogst** staan als laatste in het formulier. Heeft het de tabbladen **Eenmalige teelt** en **Blijvende teelt**, dan staan ze op het tabblad **Eenmalige teelt**.
- Je kunt een periode beperken tot één teeltomgeving: vollegrond, foliekas of kas. Teelten op percelen met die omgeving gebruiken dan deze perioden, andere teelten de algemene.
- De **oogstduur** telt de dagen van begin tot einde van de oogst van één teelt.

## Teeltmethoden

Teel je een gewas op verschillende manieren, bijvoorbeeld uien uit zaad en uit plantuien, voeg dan op de pagina van het gewas in de sectie **Teeltmethoden** met **Teeltmethode toevoegen** voor elke manier een methode toe.

- Elke methode heeft een naam, een **Teeltwijze** en eigen teeltduren, afstanden en seizoensperioden. Een leeg veld neemt de waarde van het gewas over, die grijs in het veld staat.
- Met **Bewerken** wijzig je een methode. In het menu ernaast kun je haar **Dupliceren**, bijvoorbeeld als uitgangspunt voor een vergelijkbare methode, verplaatsen of **Verwijderen**. Teelten met een verwijderde methode rekenen daarna weer met de waarden van het gewas.
- Rassen gebruiken de teeltmethoden van hun gewas; je bewerkt ze in het gewas.
- In een [teelt](manual:planting-plans) kies je de methode met welke waarden ze rekent.
- De sectie toont elke methode met haar waarden en haar perioden in het jaar.

## Vruchtwisseling en combinatieteelt

Onder **Vruchtwisselingseigenschappen** stel je de **plantenfamilie** en de **rotatiepauze** in. De keuzelijst omvat alle erkende vaatplantenfamilies: veelvoorkomende families staan bovenaan en je kunt zoeken op lokale of wetenschappelijke naam. De rotatiepauze is het aantal jaren zonder deze plantenfamilie op hetzelfde bed. Zonder eigen waarde geldt de standaardwaarde van de plantenfamilie; heeft een familie geen standaardwaarde, dan blijft de rotatiepauze leeg tot je zelf een waarde invult.

De planning gebruikt de goede en slechte buren van een gewas om de combinatieteelt op hetzelfde bed te controleren. Een buur kan verwijzen naar een specifiek gewas, een gemarkeerde **soortengroep** (bijvoorbeeld ‘Tomaat (alle gewassoorten)’ voor alle tomatensoorten), een volledige plantenfamilie of vrije tekst. Als meerdere regels op hetzelfde bed van toepassing zijn, gaat de specifiekere regel voor: specifiek gewas boven soortengroep boven plantenfamilie. Bij het importeren van spreadsheets wordt een buurnaam die overeenkomt met een gemarkeerde soortengroep direct aan die groep gekoppeld. Gemarkeerde soortengroepen worden niet aangeboden bij het publiceren van nieuwe bibliotheekvermeldingen. In de editor wordt een getypte naam pas gekoppeld wanneer je het veld verlaat, op Enter drukt of opslaat; onder een gekozen soortengroep zie je welke gewassoorten die omvat.

## Meerjarige gewassen

- Onder **Tijdplanning** staan de waarden voor **Eenmalige teelt** (inclusief seizoensgebonden oogstperioden) en **Blijvende teelt** op aparte tabbladen; bij een- en tweejarige gewassen zonder blijvende waarden en zonder blijvende standaard blijven de tabbladen verborgen. Van tabblad wisselen wijzigt de standaard niet: alleen **Als standaard gebruiken** bepaalt hoe nieuwe teelten worden gepland, terwijl bestaande teelten hun eigen planningstype houden en bij het opslaan beide sets waarden bewaard blijven. Rassen nemen de standaard van hun gewas over en kunnen na een eigen keuze weer terugkeren. In de gewassenbibliotheek leg je met **Als aanbeveling gebruiken** een **Aanbevolen planningstype** vast of verwijder je het weer; dit geldt als startwaarde bij het importeren. De **Levenscyclus** (eenjarig, tweejarig, meerjarig) is alleen botanische informatie.
- Eindigt een oogstperiode voordat hij begint, dan loopt hij door in het volgende jaar.
- De **jaren tot de eerste oogst** tellen vanaf het uitplanten. Nul of een leeg veld staat oogst vanaf de plantdatum toe.
- Plan bomen en struiken als losse planten in de [grafische weergave](manual:graphic).

## Taaksjablonen en terugkerende taken

Taken voor opkweek, zaaien, uitplanten en het begin van de oogst ontstaan automatisch uit de geplande datums van elke teelt. Maak daarvoor geen sjabloon aan, anders verschijnen ze dubbel.

Onder **Taaksjablonen** bij een gewas leg je losse of terugkerende verzorgingsstappen vast die voor elke teelt van dat gewas automatisch als afzonderlijke taken in het **Overzicht** ontstaan:

1. Kies **Sjabloon toevoegen** bij het gewas en vul een **Titel** en optioneel een beschrijving in.
2. Kies onder **Herhalen** tussen **Eenmalig**, **Elk jaar** (bij meerjarige gewassen of gewassen met meerjarige waarden) en **Elke … dagen**.
3. Kies de **Referentiegebeurtenis** (**Opkweek starten**, **Directe zaai**, **Uitplanten**, **Begin oogst** of **Einde oogst**) en de **Verschuiving in dagen** (negatieve waarden liggen vóór de gebeurtenis, positieve erna, van −3650 tot 3650 dagen). Bij **Elk jaar** kun je ook **Datum in het jaar** kiezen (dag en maand zonder verschuiving, bijv. voor wintersnoei).
4. Vul bij **Elke … dagen** het **Interval in dagen** in en kies onder **Herhalen tot** een vast **Aantal taken** (maximaal 1000 per sjabloon en teelt) of herhaling tot **Begin oogst** of **Einde oogst**.

Elke herhaling wordt als eigen taak aangemaakt in het seizoen van de vervaldatum en kan los worden afgevinkt of verplaatst. Bij meerjarige teelten volgen jaarlijkse sjablonen het oogstvenster van elk seizoen, de verjaardag of de gekozen datum in het jaar tot aan de rooidatum. Bij bestaande meerjarige teelten voegen jaarlijkse sjablonen en eenmalige sjablonen op het jaarlijkse oogstvenster geen achterstallige taken voor verlopen datums toe wanneer je een sjabloon aanmaakt, wijzigt of verwijdert of de teelt bijwerkt. Verwijder je een sjabloon later, dan blijven voltooide taken en handmatig gewijzigde datums behouden.

## Gewassenbibliotheek

De gewassenbibliotheek bevat gewassen die de gemeenschap bijhoudt en die elk project kan gebruiken.

- **Importeren**: neem een gewas als eigen kopie in je project over.
- **Uit bibliotheek overnemen**: verandert een geïmporteerd gewas in de bibliotheek, dan zie je dat bij je gewas en kies je welke waarden je overneemt.
- **Meerdere gewassen importeren**: selecteer meerdere gewassen in de bibliotheek en kies **Importeren**. Het voorbeeld toont eerst wat een beslissing vraagt (**Beoordelen**), daarna de gewassen die gereed zijn en de al gekoppelde. Rassen staan ingeklapt onder hun gewas. **Voor alle** bepaalt de actie; per rij kun je **Koppelen**, **Eenmalig importeren** of **Overslaan** kiezen. Met **Waarden kiezen** bepaal je welke waarden uit de bibliotheek komen en met **Terug naar voorselectie** maak je dat ongedaan.
- **Gewassoortcorrecties in de bibliotheek**: wijst de moderatie items aan een andere gewassoort toe (bijvoorbeeld als ‘Sla’ wordt gesplitst in ‘Kropsla’ en ‘Bindsla’), dan beslis je in de controle of je gekoppelde gewassen volgen, ook gewassen die je zelf hebt gepubliceerd; alleen een gewone vervanging zet ze automatisch om (zie hieronder). Je krijgt per project een melding; die opent **Gewassoortwijzigingen controleren**, net als de knop **Gewassoort controleren** bij een betrokken gewas. Kies per gewas de voorgestelde of een andere gewassoort, **Behouden** of **Later beslissen**; **Alle voorstellen toepassen** zet alle voorstellen in één keer. Het gewas kan daarbij een nieuwe naam krijgen, een ras erft daarna van het gewas van zijn nieuwe gewassoort (uit de bibliotheek overgenomen als je project het niet heeft) en een gewas neemt zijn rassen mee. Zouden te controleren rassen zonder hun gewas achterblijven, dan toont de controle welke waarden ze verliezen en beslis je ook over hen. **Toepassen** slaat eerst een herstelpunt op; **Ongedaan maken** in de melding daarna zet alles terug; zijn er sindsdien rassen toegevoegd of bewerkt waarvan de overgeërfde waarden daardoor kunnen veranderen, dan noemt een dialoog ze eerst ter bevestiging. Zolang die afwijkt van die van het item, neemt **Uit bibliotheek overnemen** geen nieuwe naam over. Vervangt de bibliotheek alleen een gewassoort door een andere, dan worden gekoppelde gewassen automatisch omgezet als hun hele groep zonder vraag kan volgen; hun naam blijft. De melding zegt dat, en een beheerder kan het in de versiegeschiedenis ongedaan maken. Met **Wijzigingen in de gewassenbibliotheek altijd eerst bevestigen** in de projectinstellingen (**Teeltplanning**) gaat ook dat eerst naar de controle. Heeft de moderatie het gekoppelde item daarbij uit de bibliotheek verwijderd, dan toont het gewas **Item vervangen** en noemt de tooltip de gewassoorten die het vervangen; open je het oude item in de gewassenbibliotheek, dan leiden knoppen naar de nieuwe items. Een samengevoegde of vervangen gewassoort wordt niet meer aangeboden als je de gewassoort van een nieuw gewas kiest; je gewassen behouden haar en je kunt nog steeds rassen aan zo’n gewas toevoegen.
- **Lokaal vastzetten**: eigen waarden kun je lokaal vastzetten. Updates overschrijven ze niet.
- **Meerdere gewassen bewerken**: in de meervoudige selectie onder **Mijn gewassen** selecteert of deselecteert het selectievakje in de selectiebalk alle zichtbare gewassen; een gewas zonder eigen algemene vermelding toont of zijn rassen geselecteerd zijn. **Uit bibliotheek overnemen** opent één compact bevestigingsvenster voor alle geselecteerde gewassen met openstaande updates. Veilige updates en ontbrekende waarden worden automatisch overgenomen, ook als een ras de waarde tot nu toe alleen van zijn gewas overnam; waarden die de bibliotheek nooit had, blijven ongewijzigd. Lokaal vastgezette waarden blijven beschermd en bij conflicten kies je een gezamenlijke strategie of beslis je afzonderlijk. **Verwijderen** en **Kleur van het gewas gebruiken** onder **Meer acties** werken ook op de selectie.
- **Delen**: **Delen met de bibliotheek** publiceert je eigen gewas of je verbeteringen. Afhankelijk van het soort wijziging verschijnt wat je deelt direct in de bibliotheek of na beoordeling door de moderatie (zie [Directe publicatie, beoordeling en bijdrageniveaus](manual:crops#directe-publicatie-beoordeling-en-bijdrageniveaus)). Je krijgt de beslissing als melding, met de feedback van de moderatie als die er is. De moderatie kan ook maar een deel van je waarden toepassen; de melding noemt dan wat wel en wat niet is toegepast. Alleen de groeitijd is verplicht om te publiceren (voor meerjarige gewassen volstaat het jaarlijkse oogstvenster); ontbreekt die, vul hem dan direct in het publicatiedialoog in; hij wordt bij het publiceren ook in je eigen gewas opgeslagen. Heeft de gewassoort al een vergelijkbare rasnaam (bijvoorbeeld “Nantaise 2” en “Nantaise 2/Milan”) of draagt het ras de naam van de gewassoort, dan wijst het publicatiedialoog erop: je kunt aan het bestaande item koppelen of optioneel uitleggen waarom je ras apart is. De hint blokkeert niets, maar de moderatie controleert het ras dan altijd.
- **Bijdragen**: wijkt een gekoppeld gewas af van zijn item, dan kies je met **Bijdragen aan bibliotheek** welke waarden je wilt delen. Je eigen afwijkende waarden zijn vooraf gekozen onder **Mijn gewas** om te delen (of onder **Alleen lokaal** wanneer ze niet gedeeld kunnen worden); kies je in plaats daarvan **Bibliotheek**, dan toont de samenvatting hoeveel eigen waarden worden vervangen. Alle andere waarden blijven alleen in je project. Waarden die een ras alleen van zijn gewas overneemt, worden niet als waarden van het ras gedeeld; de bibliotheek vult ze aan vanuit het algemene item. Bewerk je een gewas verder terwijl je voorstel nog in beoordeling is, dan werkt **Voorstel bijwerken** dat ene openstaande voorstel bij zonder duplicaten aan te maken, en ongewijzigde waarden worden niet ingediend.
- **Niet overgenomen waarden**: neemt de moderatie maar een deel van je bijdrage over of wijst ze die af, dan toont het gewas bijvoorbeeld **2 waarden niet overgenomen**. Een klik opent de vergelijking: algemene feedback van de moderatie staat eenmaal boven de lijst, terwijl opmerkingen voor een bepaald veld bij dat veld staan. **Alleen lokaal** is vooraf gekozen en behoudt je waarde; je kunt ook de waarde uit de bibliotheek nemen of die van jou met **Opnieuw voorstellen** nog eens indienen, waarbij **Bron vermelden (optioneel)** direct opent. Alleen jij en de projectbeheerders zien de feedback.
- **Taal van notities**: bij het importeren wordt de beschrijving in jouw taal overgenomen (anders Engels, anders een andere beschikbare taal) en op het gewas opgeslagen. Gewijzigde notities delen werkt precies die taalversie bij; eigen notities worden in jouw taal opgeslagen. Kwamen de notities als terugvaltaal uit een andere taal en deel je ze na bewerking, dan vraagt het synchronisatievenster of je ze als versie in jouw taal wilt toevoegen (voorgeselecteerd) of de bestaande taalversie wilt verbeteren.
- **Mijn bijdragen**: via de knop **Mijn bijdragen** bovenaan de gewassenbibliotheek (ook bereikbaar via bijdragemeldingen en de chip **Voorstel in beoordeling**) zie je al je eigen bijdragen met status, velddiff, beslissing per veld en feedback van de moderatie. Openstaande bijdragen kun je na bevestiging intrekken. Een item dat je zelf hebt gepubliceerd, trek je direct op de itempagina in via **Meer acties** → **Uit bibliotheek intrekken**; je kunt het later vanuit je gewas opnieuw publiceren. Wanneer een item uit de gewassenbibliotheek wordt ingetrokken, sluiten openstaande voorstellen daarvoor automatisch (eigen voorstellen als **Ingetrokken**, die van anderen als **Gesloten** met melding). Projectbeheerders kunnen daarnaast alleen-lezen overschakelen naar **Bijdragen uit dit project**; bijdragen die leden vanuit andere projecten hebben gedaan blijven privé. Met **Terug naar de gewassenbibliotheek** bovenaan de weergave ga je terug.
- **Bronnen & bescherming**: waarden met een bron, controle of bescherming tonen ernaast een klein statusicoon (boek voor opgegeven bron, vinkje voor gecontroleerd/gecureerd, slot voor beschermd); klikken of tikken opent de bron, status, opmerking en eventuele context. Beschermde waarden (ook waarden die een ras van de algemene soort overneemt) kunnen alleen via een beoordeeld wijzigingsvoorstel worden aangepast; een wijziging neemt nooit automatisch een oude bron over op een nieuwe waarde. Bij het publiceren, synchroniseren of koppelen met gedeelde waarden kun je onder **Bron vermelden (optioneel)** met één tik aangeven waar de waarden vandaan komen (eigen ervaring, literatuur / infoblad, zaadleverancier of overig) en eventueel een titel en link toevoegen; met **Bron voor bepaalde waarden toevoegen** geef je voor gekozen waarden een andere bron op. Je bron verschijnt zonder naam zolang je geen openbare naam hebt ingesteld; dit is vrijwillig, verandert niet of waarden direct worden gepubliceerd of worden gecontroleerd en blijft ongecontroleerd tot een moderator dit bevestigt.
- **Berichten over bijdragen**: heeft de moderatie vóór de beslissing meer informatie nodig, dan stelt ze een vraag; de bijdrage blijft open en houdt haar plaats in de lijst, en de rij toont **Vraag open**. Je krijgt de vraag met de tekst als melding en antwoordt onder **Mijn bijdragen** in de bijdrage met **Beantwoorden** (ook na een beslissing, zelfs zonder feedback). Het gesprek toont vragen, antwoorden en de feedback van de moderatie in chronologische volgorde; alleen jij en de moderatie zien het. Bij een deels goedgekeurde bijdrage staat de beslissing met de toegepaste en niet toegepaste velden altijd in het gesprek, ook zonder feedback. Een antwoord verandert status noch waarden. Berichten zijn platte tekst van maximaal 2000 tekens en kunnen niet worden bewerkt of verwijderd; na vijf berichten op rij antwoordt eerst de moderatie. Bij ingetrokken, gesloten of samengevoegde bijdragen is het gesprek alleen-lezen.

Alleen moderators kunnen bibliotheekitems rechtstreeks bewerken. Alle anderen dragen bij via hun eigen gewassen; de knop **Bewerken** blijft voor hen uitgeschakeld.

Elke wijziging in de bibliotheek wordt als versie opgeslagen. Herstelt iemand anders dan een moderator een versie, dan wacht dat op beoordeling door de moderatie. Onder **Discussies** praat je met anderen over een item.

> Het pictogram naast een gewas toont de status: nog niet gedeeld, actueel, nieuwere versie in de bibliotheek, afwijkend van de bibliotheek, waarden niet overgenomen of wacht op goedkeuring.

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

**Moderatie:** hoe je moderator wordt, bijdragen beoordeelt en de rol neerlegt, staat in [Gewassenbibliotheek modereren](manual:library-moderation).

## Gewassen importeren en exporteren

**Importeren/exporteren** wisselt gewassen uit als spreadsheet. Details staan in [Import en export](manual:import-and-export).
