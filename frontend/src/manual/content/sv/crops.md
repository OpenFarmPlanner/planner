Under **Mina grödor** anger du vilka grödor du odlar, hur tätt de ska stå, hur lång tid de behöver för att växa och hur de ska förkultiveras. Här anger du också utsädesmängd och avkastning. Uppgifterna används i odlingsplanerna och odlingskalendern och vid beräkning av behovet av utsäde och småplantor.

## Grödor och sorter

1. Lägg till en gröda med plustecknet eller hämta en från [grödbiblioteket](manual:crops#grodbiblioteket).
2. Välj en gröda i listan för att visa och redigera uppgifterna om den.
3. Lägg till **sorter** för grödan. När du inte anger ett eget värde för en sort används grödans värde. Har en sort egna odlingsmetoder återställer **Använd grödans värde** under **Odlingsmetod** grödans; sorten följer då även senare ändringar.

Formuläret visar först de värden som planeringen räknar med: namn, sort, odlingsmetod, tider, avstånd, skörd och utsädesbehov. Resten följer i avsnitt som **Fler uppgifter** eller **Groning**. Ett avsnitt är stängt så länge det saknar värden; färgen som en gröda får automatiskt räknas inte.

I grödans meny kan du bland annat visa tidigare versioner, exportera grödan eller ta bort den.

## Perioder under odlingssäsongen

Perioderna för **förkultivering**, **direktsådd** och **utplantering** visar när på året du brukar utföra de här momenten. Du kan ange veckonummer eller dela in månaderna i tredjedelar. Perioderna ger vägledning när du gör odlingsplaner.

- Tidsfönster för **Skörd** finns under **Omgångsodling** om formuläret har flikarna **Omgångsodling** och **Flerårig odling**, annars sist i avsnittet **Odlingsperioder under säsongen**.
- Du kan begränsa en period till en viss odlingsmiljö, till exempel friland, plasttunnel eller växthus. Då används perioden i odlingsplaner för skiften med den miljön. I övriga fall används de allmänna perioderna.
- **Tillväxttiden** är antalet dagar till skördestart: från sådden i bädden vid direktsådd, från planteringsdatumet vid utplantering. Om en gröda har båda odlingsmetoderna finns ett fält för varje i formuläret. Även poster i grödbiblioteket har båda värdena.
- **Skördens längd** är antalet dagar från skördestart till skördeslut för en odlingsplan.

## Odlingssätt

Om du odlar en gröda på olika sätt, till exempel lök från frö och från sättlök, lägger du till ett odlingssätt för varje på grödans sida under **Odlingssätt** med **Lägg till odlingssätt**.

- Varje odlingssätt har ett namn, en **Odlingsmetod** och egna tider, avstånd och odlingsperioder. Ett tomt fält tar grödans värde, som visas i grått i fältet.
- **Redigera** ändrar ett odlingssätt. I menyn bredvid kan du **Duplicera** det, till exempel som utgångspunkt för ett liknande sätt, flytta det eller **Ta bort** det. Odlingsplaner med ett borttaget odlingssätt använder sedan grödans värden igen.
- Sorter använder grödans odlingssätt; du redigerar dem i grödan.
- I en [odlingsplan](manual:planting-plans) väljer du det odlingssätt vars värden planen ska använda.
- Avsnittet visar varje odlingssätt med sina värden och sina odlingsperioder under året.

## Växtföljd och samodling

Under **Uppgifter för växtföljden** anger du **Växtfamilj** och **Odlingsuppehåll**. Listan omfattar alla vedertagna familjer av kärlväxter. De vanligaste visas först. Du kan söka på både svenska och vetenskapliga namn. Odlingsuppehållet anger hur många år som ska gå utan att du odlar någon växt i samma familj på bädden. Om du inte anger ett eget värde används familjens standardvärde. Saknar familjen standardvärde lämnas odlingsuppehållet tomt tills du själv anger det.

När du planerar samodling kontrolleras vilka grödor som trivs eller inte trivs intill varandra på samma bädd. Du kan ange en viss gröda, en **artgrupp** (till exempel ”Tomat (alla växtarter)” för samtliga tomatarter), en hel växtfamilj eller ett namn i fritext som granne. När flera regler gäller för samma bädd har den mest specifika företräde. En gröda går före en artgrupp, som i sin tur går före en växtfamilj.

Om namnet på en granne i ett kalkylblad motsvarar en artgrupp kopplas grannen direkt till gruppen vid import. Du kan inte välja en artgrupp när du publicerar en ny post i biblioteket. Moderatorerna anger vilka växtarter som ska räknas som artgrupper när de modererar växtarter. Innan de tar bort en sådan markering kan de förhandsgranska och dela upp de samodlingsrelationer som beror på gruppen. I redigeraren matchas ett inskrivet namn först när du lämnar fältet, trycker på Enter eller sparar. Under en vald artgrupp ser du vilka växtarter den omfattar.

## Fleråriga grödor

- Under **Tider** har **Omgångsodling** och **Flerårig odling** var sin flik. I den första ingår även skördeperioder under säsongen. För ett- och tvååriga grödor döljs flikarna om det saknas värden för flerårig odling och flerårig odling inte är förvald.
- Du ändrar bara förvalet för nya odlingsplaner genom att välja **Använd som standard**. Du kan växla fritt mellan flikarna. När du sparar behålls värdena på båda flikarna och befintliga odlingsplaner behåller sin planeringstyp. Sorterna ärver grödans förval. Du kan göra ett eget val för en sort och senare återgå till grödans förval.
- I grödbiblioteket kan du med **Använd som rekommendation** ange eller ta bort en **Rekommenderad planeringstyp**. Rekommendationen används som utgångsvärde vid import. **Livscykel** (ettårig, tvåårig eller flerårig) är en rent botanisk uppgift.
- Om skördeperiodens slutdatum infaller tidigare på året än startdatumet fortsätter perioden in på nästa år.
- **År till första skörd** räknas från planteringen. Om du anger noll eller lämnar fältet tomt kan skörden börja redan på planteringsdagen.
- Planera träd och buskar som enskilda plantor i [grafikvyn](manual:graphic).

## Uppgiftsmallar och återkommande uppgifter

Uppgifter för förkultivering, sådd, utplantering och skördestart skapas automatiskt från de planerade datumen i varje odlingsplan. Lägg inte upp mallar för dem, annars visas de dubbelt.

Under **Uppgiftsmallar** på grödan anger du vilka skötselåtgärder du vill utföra en gång eller regelbundet. För varje odlingsplan för grödan skapas då automatiskt enskilda uppgifter i **Översikt**.

1. Välj **Lägg till mall** på grödan. Ange en **Rubrik** och eventuellt en beskrivning.
2. Under **Upprepa** väljer du **En gång**, **Varje år** (tillgängligt för fleråriga grödor eller grödor med fleråriga värden) eller **Var … dag**.
3. Välj **Referenshändelse** (**Börja förkultivera**, **Direktsådd**, **Plantera ut**, **Börja skörda** eller **Avsluta skörden**) och **Förskjutning i dagar** från −3650 till 3650. Negativa värden anger dagar före händelsen och positiva värden dagar efter. Med **Varje år** kan du även välja **Datum på året** (dag och månad utan förskjutning, t.ex. för vinterbeskärning).
4. Med **Var … dag** anger du **Intervall i dagar** och väljer under **Upprepa till** om du vill ange ett fast **Antal uppgifter** (högst 1 000 per mall och odlingsplan) eller välja **Börja skörda** eller **Avsluta skörden** som slutpunkt.

Varje tillfälle blir en egen uppgift i den säsong som omfattar förfallodatumet, och du kan bocka av eller flytta den oberoende av de andra. För fleråriga odlingar följer årliga mallar varje säsongs skördeperiod, årsdagen eller det valda datumet på året fram till röjningsdatumet. För befintliga fleråriga odlingar lägger årliga mallar och engångsmallar kopplade till den årliga skördeperioden inte till förfallna uppgifter för passerade datum när du skapar, ändrar eller tar bort en mall eller uppdaterar planen. Om du tar bort mallen behålls slutförda uppgifter och datum som du har ändrat manuellt.

## Grödbiblioteket

Alla projekt kan använda grödorna i grödbiblioteket. Användarna hjälps åt att hålla uppgifterna aktuella.

- **Sök**: importdialogen och grödbiblioteket hittar samma grödor, även via andra namn, växtfamilj eller EPPO-kod. Accenter spelar ingen roll (”rube” hittar ”Rübe”). **Öppna grödbiblioteket** tar med söktexten. Om en gröda matchar bara via ett annat namn visas det på raden (”Synonym: …”).
- **Importera** en gröda för att få en egen kopia i projektet. En import med sorter sparas i ett svep: om något misslyckas importeras ingenting. Sorter som publiceras senare läggs inte till automatiskt.
- **Hämta från biblioteket** visas när en importerad gröda har ändrats i biblioteket. Du väljer vilka värden du vill hämta.
- **Importera flera grödor.** Markera flera grödor i grödbiblioteket och välj **Importera**. Förhandsgranskningen visar först vad som kräver ett beslut (**Beslut behövs**), sedan klara grödor och redan kopplade grödor. Sorter är hopfällda under sin gröda. **För alla** anger standardåtgärden; på varje rad kan du välja **Koppla**, **Importera en gång** eller **Hoppa över**. Med **Ändra värden** väljer du vilka värden som ska hämtas från biblioteket, och **Återställ till förval** ångrar det valet.
- **Rättelser av växtarter i biblioteket.** Om moderatorerna flyttar poster till en annan växtart, till exempel när de delar upp ”Sallat” i ”Huvudsallat” och ”Romansallat”, avgör du vid granskningen om även dina kopplade grödor ska byta växtart. Det gäller också grödor som du själv har publicerat. Bara när en växtart ersätts av en annan kan bytet ske automatiskt (se nedan). Du får en avisering per projekt. Öppna **Granska ändringar av växtarter** via aviseringen eller välj **Granska växtart** på en berörd gröda. För varje gröda kan du välja den föreslagna växtarten eller en annan art. Välj **Behåll** för att behålla nuvarande art eller **Bestäm senare** för att vänta med beslutet. Med **Tillämpa alla förslag** väljer du alla förslag på en gång. Du kan samtidigt byta namn på grödan. När du flyttar en gröda följer sorterna med. En sort som byter växtart ärver värden från den nya artens gröda. Om grödan saknas i projektet hämtas den från biblioteket. Om några av sorterna du granskar skulle bli kvar utan sin gröda ser du vilka värden de förlorar och får ta ställning även till dem. När du väljer **Tillämpa** skapas först en återställningspunkt. Välj **Ångra** i meddelandet som visas för att återställa allt; om sorter har lagts till eller redigerats sedan dess och deras ärvda värden kan ändras, listar en dialogruta dem så att du kan bekräfta först. Så länge växtarten skiljer sig från bibliotekspostens hämtas inget nytt namn med **Hämta från biblioteket**.
- **Automatiskt byte av växtart.** När biblioteket ersätter en växtart med en annan byter kopplade grödor växtart automatiskt om alla projektets grödor av den aktuella arten kan flyttas utan att du behöver göra några val. Grödorna behåller sina namn. Du får en avisering om bytet och en administratör kan ångra det i versionshistoriken. För att även sådana byten ska granskas i förväg kan en projektadministratör aktivera **Bekräfta alltid ändringar i grödbiblioteket först** under **Odlingsplanering** i projektinställningarna.
- **Ersatta poster.** Om moderatorerna samtidigt tar bort den kopplade posten ur biblioteket visas **Posten har ersatts** på grödan. I hjälptexten ser du vilka växtarter posten har flyttats till. I den gamla posten i grödbiblioteket finns knappar som leder till de nya posterna. När du lägger till en ny gröda kan du inte längre välja en växtart som har slagits ihop med en annan eller ersatts. Befintliga grödor kan behålla växtarten och du kan fortfarande lägga till sorter under dem.
- **Lås egna värden lokalt** om du vill förhindra att de skrivs över vid uppdateringar.
- **Redigera flera grödor.** När du väljer flera grödor under **Mina grödor** kan du markera eller avmarkera alla synliga grödor med kryssrutan i markeringsfältet. För en gröda utan egen allmän post ser du om sorterna är markerade. **Hämta från biblioteket** öppnar en gemensam bekräftelseruta för alla markerade grödor med väntande uppdateringar. Säkra uppdateringar tillämpas och saknade värden fylls i automatiskt, även när en sort hittills bara har ärvt värdet från grödan. Värden som aldrig funnits i biblioteket ändras inte. Lokalt låsta värden förblir skyddade. Vid konflikter kan du göra ett gemensamt val eller avgöra varje fall för sig. Innan du uppdaterar visar rutan hur många grödor som ändras med ditt val; resultatet anger behållna egna värden och varje överhoppad gröda med orsaken. Även **Ta bort** och **Använd grödans allmänna färg** under **Fler åtgärder** gäller hela urvalet.
- **Dela i biblioteket** publicerar din egen gröda eller dina förbättringar. Beroende på vad du ändrar visas uppgifterna direkt eller efter granskning (se [Direktpublicering, granskning och bidragsnivåer](manual:crops#direktpublicering-granskning-och-bidragsnivaer)). Du får en avisering om beslutet med moderatorns eventuella kommentarer. Om moderatorn bara godtar vissa värden visar aviseringen vilka som godtagits och vilka som avvisats. Du behöver bara ange tillväxttiden för att publicera. För fleråriga grödor räcker den årliga skördeperioden. Om uppgiften saknas kan du fylla i den i publiceringsrutan. Den sparas då också på grödan. Du får en upplysning om växtarten redan har en sort med liknande namn (till exempel ”Nantaise 2” och ”Nantaise 2/Milan”) eller om sorten har samma namn som växtarten. Du kan koppla sorten till den befintliga posten eller förklara vad som skiljer din sort från den andra. Du kan gå vidare utan att göra något av detta, men moderatorerna granskar då alltid sorten.
- **Bidra till biblioteket** låter dig välja vilka värden du vill dela när en kopplad gröda skiljer sig från biblioteksposten. Dina egna avvikande värden är förvalda under **Min gröda** för delning (eller under **Endast lokalt** om de inte kan delas). Om du i stället väljer **Bibliotek** visar sammanfattningen hur många egna värden som ersätts. Alla andra värden stannar i projektet. Värden som en sort bara ärver från grödan delas inte som egna sortvärden. Biblioteket hämtar dem från den allmänna posten. Om du fortsätter redigera grödan medan förslaget granskas kan du välja **Uppdatera förslag** för att ändra det öppna förslaget utan att skapa dubbletter. Oförändrade värden skickas inte in. Du bekräftar med **Bidra**, eller med **Tillämpa** när inget delas. I ändrade anteckningar är borttagna ord överstrukna under **Bibliotek** och nya ord understrukna under **Min gröda**; den förkortade texten börjar vid den första ändringen. Anteckningar på olika språk och till stor del omskrivna texter markeras inte.
- **Värden som inte godkänts.** Om moderatorerna bara godkänner en del av ditt bidrag eller avslår det visar grödan till exempel **2 värden inte godkända**. Klicka för att öppna jämförelsen: en allmän återkoppling från moderator visas en gång ovanför listan, medan kommentarer som gäller ett enskilt fält står vid det fältet. **Endast lokalt** är förvalt och behåller ditt värde. Du kan också använda bibliotekets värde eller skicka in ditt värde på nytt med **Föreslå igen**, vilket öppnar **Ange en källa (valfritt)** direkt. Bara du och projektets administratörer ser återkopplingen.
- **Språk för anteckningar.** Vid import kopieras anteckningarna på ditt språk (annars engelska eller ett annat tillgängligt språk) och språket sparas på grödan. När du delar ändrade anteckningar uppdateras samma språkversion. Egna anteckningar sparas på ditt språk. Om anteckningarna kom från ett reservspråk och du delar dem efter att ha ändrat dem frågar synkroniseringsdialogen om du vill lägga till dem som en version på ditt språk eller förbättra den befintliga språkversionen. Om större delen av den inlästa texten finns kvar är förbättring av den befintliga språkversionen förvald; annars tillägg på ditt språk.
- **Mina bidrag** högst upp i grödbiblioteket visar dina bidrag, deras status, ändringar och beslut för varje fält samt moderatorernas kommentarer. Du kommer också dit från aviseringar om bidrag och från **Förslaget granskas**. Du kan dra tillbaka väntande bidrag efter att ha bekräftat ditt val. Om du vill dra tillbaka en post som du själv har publicerat öppnar du posten i grödbiblioteket och väljer **Fler åtgärder → Dra tillbaka från biblioteket**. Du kan publicera den igen från din gröda. När en post dras tillbaka avslutas öppna förslag automatiskt. Dina egna får statusen **Tillbakadraget**. Andras får statusen **Stängt** och de som lämnat förslagen får en avisering. Projektadministratörer kan även växla till den skrivskyddade vyn **Bidrag från det här projektet**. Medlemmarnas bidrag från andra projekt förblir privata. Välj **Tillbaka till grödbiblioteket** högst upp för att gå tillbaka.
- **Källor och skydd.** Bredvid ett värde som har en källa, en granskningsstatus eller ett skydd visas en liten symbol. En bok anger att det finns en källa, ett verifieringsmärke att värdet har granskats eller kvalitetssäkrats och ett lås att värdet är skyddat. Tryck på symbolen för att se källan, statusen, en anteckning och eventuell information om när värdet gäller. Skyddade värden kan bara ändras genom ett granskat ändringsförslag. Det gäller även skyddade värden som en sort ärver från grödans allmänna post. När ett värde ändras följer varken en gammal källa eller ett tidigare verifieringsmärke med automatiskt. När du publicerar, synkroniserar eller kopplar en gröda och delar värden kan du under **Ange en källa (valfritt)** välja egen erfarenhet, litteratur eller faktablad, utsädesleverantör eller annan källa. Du kan också lägga till titel och länk. Med **Lägg till en källa för vissa värden** kan du ange en annan källa för utvalda värden. Källan visas utan ditt namn tills du anger ett offentligt namn. Det är frivilligt att ange källa. Det påverkar inte om värden publiceras direkt eller granskas först. Själva källan räknas som ogranskad tills en moderator har bekräftat den.
- **Meddelanden om bidrag.** Om moderatorerna behöver mer information inför ett beslut ställer de en fråga. Bidraget förblir öppet, behåller sin plats i listan och märks med **Obesvarad fråga**. Du får frågan i en avisering. Öppna bidraget under **Mina bidrag** och välj **Svara**. Du kan även svara efter ett beslut, också om det saknar kommentar. Bara du och moderatorerna ser samtalet, där frågor, svar och moderatorernas kommentarer visas i tidsordning. För ett delvis godkänt bidrag finns beslutet, med de tillämpade och inte tillämpade fälten, alltid med i samtalet, även utan kommentar. Ett svar ändrar varken status eller värden. Meddelanden skrivs i vanlig text, får innehålla högst 2 000 tecken och kan varken ändras eller tas bort. Efter fem meddelanden i följd behöver du invänta svar från moderatorerna. För tillbakadragna, stängda eller sammanslagna bidrag kan du endast läsa samtalet. Ett oskickat svar går aldrig förlorat utan fråga: **Avbryt** under fältet, **Stäng** och **Öppna i grödbiblioteket** frågar först, och ett klick utanför dialogrutan lämnar den öppen.

Bara moderatorer kan redigera biblioteksposter direkt. Övriga användare bidrar via sina egna grödor och för dem är knappen **Redigera** inaktiverad.

Varje ändring i biblioteket sparas som en version. När anteckningarna har ändrats visar versionen varje ändrat språk för sig, med den gamla och den nya texten. Om någon annan än en moderator återställer en version väntar återställningen på moderatorernas granskning. Under **Diskussioner** kan du prata med andra om en post.

> Symbolen bredvid en gröda visar om grödan ännu inte har delats, är aktuell, har en nyare version i biblioteket, skiljer sig från biblioteket, har värden som inte godkänts eller väntar på godkännande.

### Direktpublicering, granskning och bidragsnivåer

När du bidrar med uppgifter från egna grödor behandlas fält som hör ihop som en grupp. Ett bidrag kan därför delas upp automatiskt. Delar med låg risk visas direkt i biblioteket. Övriga värden samlas i ett förslag som väntar på att moderatorerna ska granska det.

**För dig som bidrar**

- **Direktpublicerat** gäller i webbläsaren på nivån **Standard** för följande uppgifter.
  - Värden som faktiskt saknas i fältgrupper med låg risk. Hit hör till exempel avstånd, tillväxttid, skördens längd, uppgifter om groning och stratifiering, behov av näring, ljus och vatten, vinterhärdighet, utsädestyp, styck- eller knippevikt och tusenkornvikt.
  - Ett sortvärde som är detsamma som värdet sorten redan ärver från grödans allmänna post.
  - Nya sorter utan konflikter och nya allmänna poster för godkända växtarter. Det gäller även när en sort och dess nya allmänna post publiceras tillsammans.
  - Ändring eller borttagning av dina egna värden i fältgrupper med låg risk på en post som du själv publicerat och som ingen annan är beroende av. Posten får inte vara kopplad till något annat projekt. Ingen annan får ha reviderat den eller fått en ändring godkänd. Den får inte ha granskade eller kvalitetssäkrade värden. För en allmän post får det inte heller finnas någon sort som publicerats från ett annat konto.
- **Moderatorerna granskar följande bidrag före publicering.**
  - Ändringar av befintliga värden på poster som andra använder samt sortvärden som ersätter ett ärvt värde från den allmänna posten.
  - Borttagning av värden på poster som andra använder.
  - Skyddade värden, även sådana som ärvts.
  - Fritext, växtskydd (skadegörare och sjukdomar), bra och dåliga grannar, odlingsmetoder, livscykel och mängder utanför lågriskgrupperna, till exempel avkastning eller utsädesmängd.
  - Föreslagna växtarter som ännu inte godkänts, möjliga dubbletter och tvetydiga sortnamn, exempelvis snarlika namn eller en sort med samma namn som växtarten.
  - Bidrag som skickas via en API-token eller en angiven AI-assistent. Om du anger en källa påverkar det inte om värdena publiceras direkt eller granskas först.
- **Status under Mina bidrag.** Ett bidrag med statusen **Direktpublicerat** (*Inte granskat av moderatorerna*) visas i biblioteket omedelbart. Moderatorerna kan senare granska, ångra eller ta bort det. **Ångrat** betyder att en moderator har ångrat ett direktpublicerat bidrag. Andras senare ändringar behålls och du får en avisering. **Väntar på granskning** innebär att du kan dra tillbaka bidraget tills beslut har fattats. **Godkänt**, **Delvis godkänt** och **Avvisat** visar beslutet tillsammans med eventuella kommentarer. **Tillbakadraget** betyder att du har dragit tillbaka förslaget, **Stängt** att det avslutats automatiskt och **Sammanslaget** att det slagits ihop med en annan post. Om ett bidrag delas i två delar länkar de till varandra.

**Bidragsnivåer**

- **Standard** är utgångsnivån för alla konton. Då gäller reglerna ovan.
- **Betrodd** tilldelas bara manuellt av en moderator. Kontots ålder, aktivitet och antal bidrag höjer aldrig nivån automatiskt. Betrodda konton kan dessutom ändra oskyddade värden direkt, lägga till odlingsmetoder och ta bort egna värden från egna poster som ingen annan använder. Skyddade värden, borttagningar på poster som används, namn- eller identitetsändringar, möjliga dubbletter och föreslagna växtarter granskas fortfarande. Nivån **Betrodd** ger inga moderatorbehörigheter och aktiverar inte knappen **Redigera** i biblioteket.
- **Begränsade nivåer.** Moderatorerna kan kräva förhandsgranskning av alla bidrag från ett konto (**Granskning krävs**) eller blockera bidrag till grödbiblioteket (**Bidrag blockerade**). Dina egna projekt, importer och privata grödor påverkas inte.

**Moderering:** hur du blir moderator, granskar bidrag och avsäger dig rollen står i [Moderera grödbiblioteket](manual:library-moderation).

## Importera och exportera grödor

Med **Import/export** kan du utbyta uppgifter om grödor via ett kalkylblad. Läs mer i [Import och export](manual:import-and-export).
