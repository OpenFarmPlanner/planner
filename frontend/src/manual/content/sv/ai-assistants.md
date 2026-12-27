Med en AI-assistent som Claude eller ChatGPT kan du arbeta med projektet på vanligt språk. Du kan ställa frågor om grödor och odlingsplaner, be om förslag på bäddar eller låta assistenten lägga in nya odlingar i planeringen. Assistenten ansluter via Model Context Protocol (MCP), en öppen standard för sådana anslutningar. AI-modellen tillhör assistenten du ansluter. OpenFarmPlanner kör ingen egen AI-modell.

## Vad en assistent kan göra

- **Läsa** – hämta och söka bland projektets grödor, poster i grödbiblioteket, odlingsplatser, skiften, bäddar, säsonger, odlingsplaner, uppgifter, leverantörer och utsäde.
- **Kontrollera** – föreslå lämpliga bäddar med ledig yta och kontrollera växtföljd och odlingsperioder.
- **Ändra** – beroende på behörigheterna skapa och redigera grödor, hämta in poster från grödbiblioteket samt skapa och ändra odlingsplaner som fortfarande är på planeringsstadiet.

En anslutning gäller för de projekt du väljer, med separata behörigheter för varje projekt. Om du ansluter flera projekt anger assistenten projekt i varje begäran. Den kan ta reda på vilka projekt som är anslutna. Den kan läsa projektinställningarna (region, valuta, standardmått för bäddar, säsongsmönster och regler för odlingsomgångar), men kan inte ändra dem. Assistenten har ingen åtkomst till medlemslistan, inbjudningar, kontoinställningar eller projektadministration.

## Ansluta

Serveradressen finns under **Kontoinställningar → API-åtkomst** vid **MCP-serverns webbadress**, till exempel `https://openfarmplanner.org/api/mcp`.

1. Lägg till en egen anslutning med den här adressen i assistenten. I Claude Code räcker det att köra följande kommando.

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. Assistenten öppnar inloggningssidan för OpenFarmPlanner. Logga in om du inte redan är inloggad.
3. Under **Välj projekt** väljer du projekt och anger **Behörigheter** för vart och ett. **Läsa** är förvalt. Om du bara har ett projekt är det redan valt. Med **Lägg automatiskt till nya projekt som jag skapar** får assistenten behörigheten **Läsa** för projekt som du skapar senare. Projekt som du bjuds in till läggs inte till.
4. Bekräfta med **Tillåt åtkomst**. Om du väljer **Neka** avbryts anslutningen och inga uppgifter överförs.

Program som saknar stöd för den här inloggningen kan i stället använda en API-token som du skapar på samma sida.

## Behörigheter

| Behörighet | Vad assistenten får göra |
| --- | --- |
| **Läsa** | Läsa projektets uppgifter och utföra kontroller. Den kan inte ändra något. |
| **Läsa och skriva** | Dessutom skapa och redigera grödor, hämta in poster från grödbiblioteket, importera grödor samt skapa och ändra odlingsplaner som fortfarande är på planeringsstadiet. |
| **Läsa, skriva och ta bort** | Dessutom ta bort och återställa grödor. |

Välj den lägsta behörighet som räcker för dina frågor. Du kan ändra projekt och behörigheter senare utan att ansluta assistenten på nytt (se nedan).

### Odlingsplaner

Med **Läsa och skriva** kan en ansluten assistent skapa upp till 50 odlingsplaner åt gången i befintliga säsonger. Innan dess ser den samma kontroller som du när du planerar. Den ser lämpliga bäddar med ledig yta, växtföljd och odlingsperioder. Om det saknas plats i en bädd skapas ingenting. Meddelanden om växtföljd eller tidpunkter hindrar däremot inte att planen skapas.

Så länge odlingen är på planeringsstadiet kan assistenten ändra bädd, planteringsdatum, planerade skördedatum, odlingsmetod, odlingssätt, yta och anteckningar. Det förutsätter att planen inte har ändrats sedan assistenten läste den. Bäddens yta kontrolleras alltid. Planer med registrerat arbete, enskilda plantor eller en inritad yta får du själv ändra. Assistenten kan varken skapa säsonger, faktiska datum eller historik eller ta bort odlingsplaner. Varje anrop visas som en post i **Versionshistorik** med ditt namn och anslutningen (till exempel ”Av Martin via Claude”). Där kan du ångra det i ett steg.

### Modereringskö

Om du modererar grödbiblioteket kan du också välja **Läs modereringskön** när du ansluter assistenten. Alternativet är avstängt från början och gäller hela anslutningen, oavsett behörigheterna i de enskilda projekten. Om du aktiverar det kan assistenten lista och öppna väntande bidrag för att granska föreslagna och nuvarande värden, källor, möjliga dubbletter och tidigare beslut. Den kan inte godkänna, avslå eller slå ihop något. Det är du som fattar besluten i appen.

Namn och förtroendenivåer för bidragsgivare och moderatorer överförs inte. Detsamma gäller anteckningar. Bidragsgivare visas bara som ”contributor_1”, ”contributor_2” och så vidare tillsammans med sin uttryckliga språkinställning (eller tom om ingen är sparad). Om det finns en anteckning hänvisar assistenten dig till appen. Du kan slå på eller av åtkomsten under **Redigera anslutning**. Åtkomsten upphör så snart du inte längre är moderator.

När assistenten har åtkomst till kön kan du även aktivera **Lägg till beslutsförslag** under **Redigera anslutning**. Assistenten kan då föreslå att du godkänner eller avvisar ett väntande bidrag eller ange att det är oklart hur du bör besluta. Förslaget innehåller en kort motivering och kan även innehålla källor, ett beslut per fältgrupp och ett utkast till återkoppling. Om ett godkännandeförslag utelämnar minst en fältgrupp visas det som **AI-förslag: Godkänn delvis**; vid massgodkännande är aktuella delvisa godkännanden, avslag och oklara förslag avmarkerade från början. Ett nytt förslag ersätter det tidigare. Bidraget ändras inte och ingen avisering skickas. Bidragsgivaren ser aldrig förslaget. Bara du kan godkänna eller avvisa bidraget i appen. När du använder ett förslag om att avvisa med **Använd AI-förslag** sätts alla fältgrupper som kan avvisas var för sig till **Tillämpa inte** och **Avvisa** blir den framhävda knappen; ändrar du tillbaka en fältgrupp till **Tillämpa** återställs den vanliga betoningen. Om du sedan beslutar emot det ifyllda förslaget medan utkastet till återkoppling är oförändrat frågar appen först (**Redigera återkoppling** eller **Skicka ändå**). Om förslaget har uppdaterats under tiden visar första klicket den nya versionen med ett meddelande och andra klicket fyller i formuläret. Efter ett enskilt helt eller delvis godkännande i webbläsaren (inte vid massgodkännanden, bekräftade ändringspaket, versionsåterställningar eller artkorrigeringar) kan du ångra beslutet i 12 sekunder med **Ångra**; aviseringen hålls kvar tills dess och ett ångrat godkännande räknas inte längre i förslagsstatistiken. Om du stänger av åtkomsten till kön stängs även den här funktionen av.

### Förbered ändringar i grödbiblioteket (API-token)

Om du modererar grödbiblioteket kan du aktivera **Förbered ändringar i grödbiblioteket** när du skapar en API-token med behörigheten **Läsa och skriva** eller högre. Under **Slutdatum** väljer du ett datum högst 365 dagar framåt i tiden (90 dagar är förvalt). Din token gäller till slutet av den dagen och en avisering i appen påminner dig sju dagar innan den går ut. Ett verktyg kan sedan redigera biblioteksposter, rätta växtarten för en post och läsa postens **Versioner**. Ingenting publiceras direkt: alla ändringar från en och samma token samlas som ett paket högst upp i **Bidrag till grödbiblioteket**, och svaren till verktyget anger att ändringen väntar på bekräftelse. Vilken moderator som helst, inklusive du själv, öppnar paketet med **Granska alla**, ser gamla och nya värden med sina källor, kan avmarkera enskilda ändringar och tillämpar resten med **Bekräfta alla**. Ändringar med konflikter, inaktuella ändringar, skyddade, granskade eller kvalitetssäkrade värden och öppna frågor blir kvar i paketet med sin orsak, och du beslutar om dem en och en. **Kassera** drar tillbaka de återstående ändringarna i ditt eget paket. **Versioner** visar vilken token en ändring kom via, vem som förberedde den och vem som bekräftade den. Ge token bara till verktyg som du litar på. Den slutar fungera så snart du inte längre är moderator.

Med en sådan token kan verktyget också skapa utkast under **Ändringar av växtarter**, redigera dina utkast, ange hur posterna ska fördelas och läsa förhandsgranskningen. Där ser verktyget inte namnen på andra projekt. **Tillämpa**, **Ångra ändring** och **Förkasta utkast** är bara tillgängliga i appen.

## Koppla från

Under **Kontoinställningar → API-åtkomst** visar **MCP-anslutningar (OAuth)** alla anslutningar med tillhörande projekt och behörigheter. Välj **Redigera** för att öppna **Redigera anslutning**. Där kan du ändra projekt, behörigheter och om nya projekt ska läggas till automatiskt. När du väljer **Spara** gäller ändringarna från och med assistentens nästa begäran. Om du utökar behörigheterna visas samma meddelande om dataöverföring som när du anslöt assistenten. **Återkalla** avslutar anslutningen omedelbart och assistenten förlorar åtkomsten till samtliga projekt i anslutningen. Om du tas bort från eller lämnar ett projekt upphör åtkomsten till det projektet automatiskt. Övriga projekt förblir anslutna.

## Integritet

Uppgifter från de valda projekten överförs till den anslutna assistenten och dess leverantör inom ramen för de behörigheter du har gett för varje projekt. Andra projektmedlemmar visas bara med namn. Deras e-postadresser överförs inte. Leverantören behandlar uppgifterna enligt sin egen integritetspolicy. Du hittar mer information i vår integritetspolicy.

## Exempel på frågor

- ”Vilka grödor växer i vilka bäddar under säsongen 2027?”
- ”I vilka bäddar finns det fortfarande plats för 200 sallatsplantor i maj?”
- ”Kontrollera växtföljden om jag sätter potatis i bädd 3.”
- ”Finns det rödbetor i grödbiblioteket? Lägg till dem i mitt projekt.”
- ”Lägg in tre omgångar rädisor med två veckors mellanrum under säsongen 2027.”

## Tekniska detaljer

I den [tekniska dokumentationen för MCP](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) beskrivs slutpunkterna, inloggningen och alla verktyg.
