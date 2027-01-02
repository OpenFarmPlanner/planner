En odlingsplan anger vilken gröda som växer i vilken bädd och när. Under **Odlingsplanering** finns tre vyer som visar den aktiva säsongens odlingsplaner. Du kan arbeta i **Tabell**, **Kalender** och [Grafik](manual:graphic).

## Skapa en odlingsplan

1. Öppna **Odlingsplanering → Tabell** och lägg till en rad med plustecknet.
2. Välj gröda och sort.
3. Välj **odlingsmetod**. Alternativen är **Direktsådd**, **Utplantering av egna plantor** och **Utplantering av inköpta plantor**.
4. Ange planteringsdatum – vid direktsådd sådatum – och välj bädd.
5. Ange hur stor yta du använder eller hur många plantor du har. Det andra värdet beräknas utifrån avstånden.

På en gröda öppnar **Lägg till odlingsplan** den nya planen med grödan. Finns ingen säsong låter knappen på pekenheter dig först skapa den första säsongen.

Högerklicka för att kopiera en odlingsplan, till exempel för att så en ny omgång. Använd sökfältet och **Filter** för att hitta enskilda poster. Tyska omljud hittas även som ae, oe, ue (”Moehre” hittar ”Möhre”).

På telefonen förväljer formuläret för en ny odlingsplan **odlingsmetoden** när du väljer gröda. En metod som du själv väljer behålls när du byter gröda, om den nya grödan erbjuder den. Precis som i tabellen erbjuder formuläret bara grödans odlingsmetoder; en plans sparade metod står kvar, även om grödan inte längre erbjuder den, tills du ändrar den.

Varje odlingsplan har en egen **planeringstyp**, från början samma som grödans. Visa kolumnen **Planeringstyp** via **Kolumner** för att ändra typen eller filtrera efter den. På telefonen väljer du den i odlingsplanens formulär. Du kan bara ändra planeringstypen under den säsong då planen skapades och så länge ingen skörd har registrerats. När du väljer en gröda visar raden grödans planeringstyp. En typ som du själv väljer behålls tills du byter gröda.

Om grödan erbjuder [odlingssätt](manual:crops) väljer du ett under **Odlingsmetod**, i tabellen eller i planformuläret, till exempel ”Direktsådd · Frösådd lök”. Planen använder då odlingssättets odlingsmetod, tider, avstånd och odlingsperioder; beräknade datum räknas om, men skördedatum som du själv har angett behålls. En post med ”inget odlingssätt” använder grödans värden. Om du byter till en gröda som saknar odlingssättet tas det bort.

Om du byter gröda, odlingsmetod eller odlingssätt på en rad uppdateras sådatum, skördestart, skördens slut och antalet plantor eller ytan direkt. Av yta och antal plantor behålls det värde du angav senast och det andra beräknas. Omräknade celler markeras. Det som inte kan beräknas utan plantavstånd eller odlingstid lämnas tomt. **Esc** återställer alla värden. Odlingsplanens formulär räknar på samma sätt.

## Byta bädd

Även en odlingsplan som är placerad i en bädd i den grafiska vyn kan flyttas till en annan bädd i tabellen eller i formuläret. Får den oförändrade placeringen plats på samma position i den nya bädden och är den ledig där under perioden, följer den med. Är bädden för liten, saknar den längd och bredd eller är positionen upptagen, anger en dialogruta orsaken. **Flytta utan placering** byter bädd och tar bara bort placeringen; yta, rader och antal plantor behålls och bäddens yta kontrolleras som vanligt. Inget förskjuts, vrids eller skalas automatiskt. Enskilda plantor och ytor som ritats direkt på skiften eller odlingsplatser ändrar du i den [grafiska vyn](manual:graphic).

## Datum

- Sådatum, planteringsdatum och skördestart hör ihop. Ändrar du ett av dem följer de andra med.
- Om du själv drar upp plantor och har angett ett startdatum för förkultiveringen gäller det i första hand. Annars beräknas sådatumet utifrån planteringsdatumet och förkultiveringstiden.
- En direktsådd har bara ett datum, sådatumet. Det står under **Sådd**, och **Plantering** visar ”—”. Om bara en av de två kolumnerna visas är det den som visar datumet. Formuläret har bara fältet för sådatum.
- Om skörden ska börja en viss dag anger du den under **Skördestart**, i tabellen eller i odlingsplanens formulär. Planteringsdatumet beräknas utifrån tillväxttiden. Om du själv drar upp plantor beräknas sådatumet utifrån förkultiveringstiden. Skördens slut beräknas. Skördestarten är låst om tillväxttiden saknas, om skördestarten är fast eller om förkultivering, sådd eller plantering redan har registrerats. Om skördestarten är fast men skördens slut inte är det följer skördens slut den fasta skördestarten plus skördens längd. För fleråriga odlingar gäller de årliga skördemånaderna. Fasta skördedatum har ett hänglås i tabellen och i **Uppgifter om odlingsplanen** och flyttas inte med när du flyttar planteringsdatumet. **Beräkna igen** vid den låsta cellen (skördestart eller skördeslut), eller vid skördestarten i formuläret på telefonen, släpper datumet; i tabellen tar **Ångra** tillbaka det, i formuläret gäller ändringen först med **Spara**. Du kan också ändra eller ta bort datumen i **Uppgifter om odlingsplanen** under **Redigera skördedatum**.
- Odlingsplanen räknar med tillväxttiden för sin odlingsmetod. Inköpta plantor räknas som utplantering. Om grödan bara har en tillväxttid för den andra odlingsmetoden används den, och en upplysning vid skördestarten anger vilken som saknas. I tabellen är datumet då prickat understruket. När du anger den tillväxttid som saknas i [grödan](manual:crops) följer datumen i befintliga odlingsplaner med och upplysningen försvinner. Fasta skördedatum ligger kvar.
- Planteringsdatum ska ligga inom den aktiva säsongen. Om det planerade planterings- eller sådatumet för en ny odlingsplan hör till en annan befintlig säsong, eller till nästa som du inte har skapat än, erbjuds du att spara den där (och skapa säsongen). Sedan byter vyn till den säsongen. Med **Avbryt** ligger det du har skrivit in kvar.
- Medan du anger ett planerat så- eller planteringsdatum visar fältet den rekommenderade perioden, om grödan har en. Om du själv drar upp plantor visar sådden perioden för förkultivering och planteringen perioden för utplantering. Varningen kontrollerar båda datumen.
- Om ett så- eller planteringsdatum ligger utanför grödans rekommenderade perioder visar en orange varning vilken period som gäller. I första hand används perioderna för skiftets odlingsmiljö, annars de allmänna perioderna. Om ett odlingssätt används gäller dess perioder. Du kan ändå spara utan extra bekräftelse.

## Yta och antal plantor

Lämna ytan tom eller ange **max** för att använda bäddens återstående yta. Finns inget ledigt förklarar en dialogruta det. Den visar de odlingsplaner som upptar bädden, med deras datum. På en ny tabellrad föreslår valet av bädd den lediga ytan med antalet plantor. Förslaget följer bädd och datum tills du själv anger en yta eller ett antal plantor.

Utan angivna rader uppskattas antalet plantor utifrån ytan och avstånden (≈). Om du anger rader i detaljvyn blir antalet plantor lika med antalet rader × antalet plantor per rad.

> Tre rader på 5 m med 25 cm plantavstånd ger till exempel 3 × 20 = 60 plantor.

I radredigeraren kan du också ange ett fast antal i fältet **Plantor**, till exempel för ett inköpt parti plantor. Det senast inmatade värdet ligger alltid fast och det beräknade fältet markeras med **auto**. När du anger ett antal plantor anpassas radlängden först; om du sedan anger en radlängd anpassas plantavståndet (avrundat nedåt så att alla plantor får plats). Ändrar du därefter plantavståndet eller antalet rader anpassas radlängden igen; tömmer du **Plantor** beräknas antalet automatiskt från raderna igen. Radlängden och plantavståndet går då tillbaka till de värden du senast matade in, annars till dem som fanns när redigeraren öppnades. Om du redan har angett antalet plantor i tabellen behåller **Ange rader** det och föreslår minsta passande antal rader. Blir raderna längre än den uppmätta bädden visar fältet ett felmeddelande med det högsta antal plantor som får plats. Redan när du skriver visar en upplysning under **Upptagen yta** den lediga bäddytan om raderna behöver mer, och under **Radlängd** längden på den bäddsida som raderna följer om de är längre. Upplysningarna spärrar inte **Spara**. Får så många rader inte plats bredvid varandra i bädden med sitt avstånd, eller är en rad kortare än plantavståndet, varnar redigeraren; du kan ändå spara.

När du ändrar radantal, radlängd eller radavstånd i detaljerna följer det redigerbara fältet **Upptagen yta** formeln rader × radlängd × radavstånd (avrundat, högst bäddens uppmätta yta). Om remsan bredvid raderna är smalare än ett radavstånd räknas den sidan av bädden som full. Plantavståndet påverkar inte ytan; utan känt radavstånd lämnas ytan oförändrad. Ett värde som du skriver in själv (i radredigeraren eller i tabellen) sparas utan att någon avvikelsevarning visas tills radantal, radlängd eller radavstånd ändras igen. I radredigeraren markeras en beräknad yta med **auto**. Tömmer du fältet kommer ytan som beräknas från raderna tillbaka och följer dem igen; utan känt radavstånd återkommer planens tidigare yta. Rader och yta sparas tillsammans, och en förstoring kontrolleras mot bäddens lediga yta. Befintliga planer ändras aldrig automatiskt: om en äldre radplans yta avviker från regeln erbjuder ett neutralt meddelande en justering med ett klick utan att ändra rader, avstånd eller plantantal.

Visa kolumnen **Bäddmeter** (**Bäddfot** med amerikanska enheter) via **Kolumner**. Den visar ytan delad med bäddens bredd, alltså hur lång en helt utnyttjad bädd med den ytan skulle vara. Måttet anger varken den upptagna längden i en delvis utnyttjad bädd eller den sammanlagda radlängden. När du anger bäddmeter ändras ytan och antalet plantor. Beräkningen använder bäddens bredd på planteringsdagen. Om du inte har valt någon bädd används standardbredden i projektinställningarna (≈). Om den valda bädden saknar uppgift om bredd lämnas fältet tomt. Detsamma gäller om bredden är registrerad först från ett datum efter planteringsdagen. Då visar förklaringen det datumet.

Den skrivskyddade kolumnen **Rader** visas också via **Kolumner**. Den visar odlingsplanens antal rader. Utan rader står det ”—” med en förklaring. Rader anges i uppgifterna, eller i den grafiska vyn för placerade odlingsplaner.

Du kan även visa den skrivskyddade kolumnen **Förväntad skörd** via **Kolumner**. Den visar den beräknade mängden i grödans **Förvalda skördeenhet** (hela styck eller knippen via medelvikt, gram eller uns direkt, annars kg eller lb) och sorteras efter den beräknade mängden. Ettåriga och övriga icke-fleråriga planteringar visar hela planteringen även utan skördedatum; fleråriga visar prognosen för den aktiva säsongen. Ändringar av yta, bäddmeter, antal plantor, gröda eller planeringstyp uppdaterar värdet senast när raden sparas. När uppgifter som förväntad avkastning, avkastningsenhet, yta eller antal plantor saknas visas ingen mängd och hjälptexten (nåbar med tangentbord) anger orsaken. Samma mängd visas i **planens detaljer** på dator och mobil.

## Planerade och faktiska datum

Tabellen har tre datumvyer.

- **Planerade** visar de planerade datumen och låter dig ändra dem. Det är standardvyn.
- **Faktiska** visar registrerade datum. Fält där datum saknas är tomma.
- **Faktiska eller planerade** visar det faktiska datumet eller, om det saknas, det planerade datumet. För skördar visas den förväntade skördetiden utifrån de faktiska datumen.

Du kan ändra faktiska datum i vyerna **Faktiska** och **Faktiska eller planerade**. Tabellen kommer ihåg vilken vy du senast använde i den här webbläsaren. På telefonen öppnar du odlingsplanen för att registrera faktiska datum. I vyn **Planerade** är datumcellerna för importerade historikrader tomma men markerade. De har bara faktiska datum som visas i **Faktiska** och **Faktiska eller planerade**.

Om grödan redan är i jorden lägger du till en rad i **Faktiska** eller **Faktiska eller planerade** och anger det faktiska så- eller utplanteringsdatumet. Raden sparas utan planerat datum. Du kan lägga till fler faktiska datum senare. Om datumet ligger i en annan säsong får du välja säsong. Faktiska datum påverkar kalendern, beläggningen och avkastningsprognosen. De planerade datumen förblir oförändrade. Om datumen visar att det finns en konflikt med andra odlingsplaner sparas raden ändå och ett meddelande visas. Enbart förkultivering tar ännu ingen yta i anspråk.

Ett faktiskt datum kan inte ligga i framtiden. Om du anger ett sådant sparas ingenting. För förkultiveringsstart, sådatum och utplanteringsdatum erbjuder felmeddelandet **Använd som planerat datum**: datumet blir det planerade och tabellen byter till **Planerade**, så att även följande rader planeras. Du sparar sedan själv. Skördedatum har inte den knappen, eftersom den planerade skörden följer planteringsdatumet. Även odlingsplanens detaljer och importen avvisar faktiska datum i framtiden.

Om du i **Planerade** anger ett datum före säsongen som redan har infallit får du ett felmeddelande med frågan om grödan redan finns i bädden. **Använd som faktiskt datum** gör om datumet till ett faktiskt datum och tar bort det planerade. Raden är kvar i redigeringsläge tills du sparar den. Om odlingsplanen redan är sparad kan du ångra ändringen i ett steg. På telefonen finns samma knapp i formuläret.

Du kan också ange det faktiska planteringsdatumet för grödor som planterades före din första säsong, till exempel en björnbärshäck från 2006. Odlingsplanen hör då till den första säsongen och behåller sitt datum. Du behöver inte skapa en tidigare säsong. Om du lägger till planen under en senare säsong föreslås den första säsongen. Kalendern och grafikvyn visar planen från början av den valda säsongen. Den ger inte upphov till några uppgifter eller behov av utsäde eller plantor.

För fleråriga grödor föreslås ett röjningsdatum genom att **Produktiv livslängd** läggs till det faktiska planteringsdatumet. Åldern vid första skörd räknas från planteringen. Om det föreslagna röjningsdatumet ligger före säsongen visas en varningsikon bredvid grödan och planen tar ännu ingen yta i anspråk. Om grödan står kvar öppnar du **Uppgifter om odlingsplanen** och anger förväntat datum med **Redigera röjningsdatum**. Därefter fortsätter odlingen under senare säsonger som andra fleråriga odlingar.

## Växtföljd och lämpliga bäddar

När du väljer en bädd kontrolleras växtföljden. Du får ett meddelande om samma växtfamilj återkommer för tidigt i bädden. **Visa lämpliga bäddar** listar bäddar som är lediga under perioden och passar in i växtföljden. Grödor i samma familj som växer samtidigt i bädden ger inget meddelande för varandra. Om den ena följer först under den andras skördeperiod kontrolleras växtföljden ändå. Även fleråriga odlingar kontrolleras en gång, vid planteringen. För en senare gröda i samma familj räknas odlingsuppehållet från det år då den fleråriga odlingen ska röjas.

## Odlingskalender

Under **Odlingsplanering → Kalender** ser du dina odlingsplaner på en tidslinje. Där får du en överblick över beläggning, förkultivering, skördeperioder och överlappningar.

- Växla mellan vyerna för beläggning och förkultivering.
- Förkultiveringsvyn visar utplantering av egna plantor. Direktsådder och inköpta plantor har ingen förkultivering. Om en odlingsplan saknar planerat planteringsdatum eller förkultiveringstid visar en rad ovanför kalendern antalet och orsaken, till exempel ”3 odlingsplaner visas inte: 2 utan planerat planteringsdatum, 1 utan förkultiveringstid”. Välj en orsak för att komma till odlingsplanen eller grödan. Om det finns flera väljer du först i en lista. Enbart ett faktiskt datum räcker inte.
- Håll pekaren över en post för att se detaljer.
- Med **Flytta period** kan du dra en odlingsplan åt vänster eller höger. Alla faser flyttas tillsammans.
- Om den lediga ytan i bädden är för liten under den nya perioden får stapeln en röd ram och kalendern visar hur mycket yta som saknas. När du släpper stapeln kan du välja **Använd återstående yta** för att spara den nya perioden och den minskade ytan samtidigt. Välj **Avbryt** för att lämna odlingsplanen oförändrad. Du kan bara avbryta om ingen yta är ledig, om ytan bestäms av rader, grafikvyn eller enskilda plantor eller om datum, skördar eller bortfall redan har registrerats.
- Börjar en stapel med ett faktiskt datum markerar en streckad linje en avvikande planerad start. Är den faktiska starten senare går en streckad kontur från den planerade starten till stapeln. Stapelns verktygstips anger avvikelsen i dagar. En sådan stapel kan du inte flytta i kalendern. Ändra det faktiska datumet i tabellen.

## Anteckningar och foton

Med anteckningsikonen på raden sparar du observationer, foton och bilagor direkt i odlingsplanen. Om du tar bort ett foto kan du genast få tillbaka det med **Ångra** i meddelandet.

## Registrera skördar och bortfall direkt

Välj **Registrera skörd** eller **Registrera bortfall** i snabbmenyn för en sparad odlingsplan. Öppna menyn genom att högerklicka på raden eller välja de tre punkterna. På mobilen använder du kortets meny. Då öppnas dialogrutan för registrering direkt. Gröda, tilldelning och ett datum anpassat till säsongen är redan ifyllda. Du kan fortfarande ändra befintliga poster i uppgifterna om odlingsplanen eller under **Skördar**.
