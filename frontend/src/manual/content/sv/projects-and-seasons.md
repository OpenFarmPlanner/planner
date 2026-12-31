## Projekt

Ett projekt samlar alla uppgifter om en gård, från odlingsytor, grödor och odlingsplaner till skördar och leverantörer. Du kan arbeta i flera projekt.

- Använd projektväljaren i det övre fältet för att öppna ett annat projekt eller skapa ett med **Nytt projekt**.
- När du tar bort ett projekt ligger det kvar i projektväljarens **Papperskorg** i 30 dagar. Under den tiden kan du återställa det.

### Enheter

Under **Projektinställningar → Allmänt → Enheter** väljer en administratör **Metriska** (m, cm, m², kg) eller **Amerikanska** (fot, tum, fot², lb). Valet gäller för alla i projektet och ändrar bara hur värden visas och anges, inga sparade värden. Ett projekt som du skapar med **Nytt projekt** börjar med metriska enheter, eller med amerikanska om appens språk är **English (US)**. Import- och exportfiler är alltid metriska. Den här handboken använder metriska enheter.

## Samarbeta i ett projekt

1. Öppna menyn uppe till höger och välj **Projektinställningar**.
2. Under **Bjud in någon** anger du e-postadressen, väljer rollen **Medlem** eller **Administratör** och bekräftar med **Bjud in**.
3. Den inbjudna personen får ett mejl och går med i projektet.

Alla i projektet har rollen **Medlem** eller **Administratör**. Det finns alltid minst en administratör. Andras ändringar visas utan att du behöver läsa in sidan på nytt. Du kan när som helst jämföra rollerna genom att välja **Roller och behörigheter** under **Medlemmar**.

- En **medlem** kan visa, skapa, ändra och ta bort vanliga projektuppgifter (odlingsytor, grödor, odlingsplaner, skördar, uppgifter och leverantörer), hantera säsonger och säsongsmönstret, exportera projektdata, se medlemslistan och versionshistoriken och ångra egna förflyttningar i grafikvyn.
- En **administratör** har alla medlemsbehörigheter och kan dessutom ändra projektinställningarna (namn, regionala termer, standardvaluta, enheter, standardmått för bäddar, odlingsplanering och grödbibliotek), bjuda in personer, återkalla inbjudningar, ändra andra medlemmars roller eller ta bort medlemmar, återställa äldre projektversioner från versionshistoriken, ta bort projektet och återställa det inom 30 dagar.

Rollen **Administratör** gäller bara för det aktuella projektet. Den ger inga behörigheter för administration av plattformen, moderering av det offentliga grödbiblioteket eller API-token.

## Versionshistorik

Alla ändringar sparas och går att spåra. Välj **Öppna versionshistoriken** i menyn uppe till höger (`Alt` + `V`) för att se vem som ändrade vad och när eller återställa tidigare versioner.

## Säsonger

En odlingsplan hör alltid till en säsong. Vanliga säsonger varar i tolv månader och börjar den första dagen i den månad du anger i **säsongsmönstret**, till exempel den 1 januari eller 1 oktober.

- I **säsongsväljaren** i det övre fältet ser du vilken säsong som är aktiv. Där byter du säsong eller skapar nästa säsong.
- Ändra säsongsmönstret i **Projektinställningar**. Ändringen gäller bara för säsonger som skapas därefter.
- Planteringsdatumen i en odlingsplan ska ligga inom planens säsong.

### Skapa en ny säsong

1. Öppna säsongsväljaren och välj förslaget **Skapa säsong …**.
2. Aktivera **Kopiera odlingsplaner** om du vill utgå från föregående säsongs planer.
3. Bekräfta med **Skapa**.

Om säsongen enligt mönstret inte tar vid direkt efter den senaste säsongen kan du behålla luckan eller överlappningen, skapa en övergångssäsong eller välja startdatum själv.

Om en säsong för den här perioden har tagits bort tidigare återställer **Skapa** den med dess odlingsplaner. Dialogrutan anger antalet och **Kopiera odlingsplaner** är då avmarkerat. Markerar du det läggs de kopierade planerna till.

### Kopiera uppgifter från en tidigare säsong

Med **Kopiera säsongsdata** i säsongens meny kopierar du odlingsplaner från en tidigare säsong.

1. Välj säsong under **Kopiera från säsong**.
2. Om du vill kan du välja **Använd faktiska datum som planerade datum**. Om ett faktiskt datum saknas används det tidigare planerade datumet.
3. Välj **Förhandsgranska**. Den visar hur många odlingsplaner som läggs till och vilka som inte ryms inom målsäsongen. I förhandsgranskningen kan du fälla ut de odlingsplaner som förlorar sin grafiska placering: gröda, bäddar och, om de ändras, yta och antal plantor. Det gäller även förhandsgranskningen när du skapar en säsong. Odlingsplaner vars odlingsyta inte är tillgänglig i målsäsongen räknas separat.
4. Vid konflikter i växtföljden väljer du **Kopiera utan bädd**, **Kopiera till samma bäddar ändå** eller **Kopiera inte**.

Fleråriga odlingsplaner fortsätter att gälla och hör fortfarande till sin ursprungliga säsong. Under senare säsonger är planeringsuppgifterna skrivskyddade (ändra dem i den ursprungliga säsongen), men du kan lägga till och redigera anteckningar och foton direkt.

När **skiftesrotation** är aktiverad får skiften i en grupp ha olika antal bäddar. Bäddarna kopplas i den inställda ordningen; planer från överskjutande bäddar kopieras utan bädd (med oförändrad yta) och enskilda planteringar på dem kopieras inte. Grafiska utformningar flyttas oförändrade när alla delar får plats i målbädden utan att överlappa andra planer.
