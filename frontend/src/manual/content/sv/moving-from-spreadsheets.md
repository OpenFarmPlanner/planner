Om du hittills har planerat odlingen i kalkylblad behöver du inte skriva in allt för hand igen. Med den fiktiva handelsträdgården **Bachwiese Market Garden** som exempel visar vi vilka uppgifter du behöver samla in, i vilken ordning du ska importera dem och hur de tre importerna skiljer sig åt. Stegvisa anvisningar finns i [Import och export](manual:import-and-export).

## Samla in uppgifter före övergången

Inför den första importen hämtar Hanna tre slags uppgifter ur de kalkylblad som redan finns på Bachwiese Market Garden.

- **Odlingsytor** – Odlingsplatser, skiften och bäddar med bredd, längd och odlingsmiljö (friland, plasttunnel eller växthus).
- **Grödor** – Grödor och sorter med plant- och radavstånd, tillväxttid, förkultiveringstid och förväntad avkastning.
- **Tidigare säsonger** – Odlingsplaner åtminstone för de senaste ett till tre åren så att det genast går att kontrollera växtföljden och jämföra säsonger.

## Rätt ordning

Importera alltid uppgifterna i följande ordning.

1. **Börja med odlingsytorna.** Bäddar och skiften måste finnas innan du kan hänvisa till dem i odlingsplanerna. Se [Odlingsytor](manual:growing-areas).
2. **Fortsätt med grödorna.** Importera vanliga grödor från [grödbiblioteket](manual:crops#grodbiblioteket) eller ditt eget kalkylblad via **Mina grödor → Import/export**.
3. **Avsluta med odlingsplanerna och ta den äldsta säsongen först.** På Bachwiese Market Garden börjar Hanna med 2024, fortsätter med 2025 och tar sedan den aktuella säsongen. Du kan också ladda upp en enda fil med en säsongskolumn. Då kan programmet ta hänsyn till tidigare år när det kontrollerar växtföljden för den aktiva säsongen.

## Så skiljer sig de tre importerna åt

För alla tre importerna kan du hämta mallar och förhandsgranska uppgifterna innan du sparar. Hur konflikter och dubbletter hanteras och hur du kan ångra importen beror på vilka uppgifter du importerar.

- **Odlingsytor** – Du kan importera ODS, XLSX, CSV och JSON. Odlingsplatser, skiften och bäddar kan stå i valfri ordning. Om du lämnar uppgifter om förhållandena på växtplatsen tomma ärvs värdena även i fortsättningen. I förhandsgranskningen visas vilket projekt importen gäller, från vilken säsong den gäller, nya ytor, oförändrade rader som hoppas över och eventuella konflikter eller fel. Om uppgifterna för en befintlig yta avviker visas en konflikt. Ytan skrivs aldrig över. Du kan ångra en bekräftad import i ett steg via **Versionshistorik**. Se [Exportera och importera odlingsytor](manual:import-and-export#exportera-och-importera-odlingsytor).
- **Grödor** – Se [Importera grödor](manual:import-and-export#importera-grodor). Du kan importera ODS, XLSX, CSV (`.csv` eller `.zip`) och JSON. Kontrollera hur varje värde har tolkats i förhandsgranskningen och bekräfta med **Starta import**. Om flera rader har samma grödnamn och sort används bara den första. Du kan inte ångra hela grödimporten i ett steg. Du kan i efterhand ändra eller ta bort enskilda grödor eller granska [versionshistoriken](manual:projects-and-seasons#versionshistorik).
- **Odlingsplaner** – Du kan importera ODS, XLSX, CSV och JSON. Programmet känner igen kolumnrubriker på alla språk som det stöder. Utan en säsongskolumn hamnar alla rader i den aktiva säsongen. Med en säsongskolumn grupperas raderna efter säsong. Säsonger som saknas skapas först när du uttryckligen har bekräftat det. Om en gröda eller bädd är okänd eller tvetydig väljer du direkt i förhandsgranskningen vad varje värde i filen ska motsvara eller om det ska hoppas över. Ett fel hindrar bara importen av den berörda raden. Rader från tidigare säsonger och rader med enbart faktiska datum importeras som historik. De skapar **inga öppna uppgifter** och **inget utsädes- eller plantbehov**. Dubbletter med samma säsong, gröda, bädd och planterings- eller sådatum hoppas över. Du kan ångra hela den bekräftade importen i ett steg via **Versionshistorik**, även de säsonger som skapades vid importen. Se [Exportera och importera odlingsplaner](manual:import-and-export#exportera-och-importera-odlingsplaner).

## Vanliga fallgropar

- **Olika namn på samma sak.** Använd samma namn överallt om du till exempel har både ”Morot” och ”Morötter” eller ”Bädd 1” och ”B1”. Du kan också koppla namnen till rätt gröda eller bädd när du förhandsgranskar importen av odlingsplaner.
- **Bäddbredd saknas.** Om bäddens bredd saknas förblir kolumnen **Bäddmeter** tom. Ta med bredderna när du importerar odlingsytorna.
- **Den aktuella säsongen importeras före tidigare år.** Importera även de tidigare säsongerna så att [Växtföljd och lämpliga bäddar](manual:planting-plans#vaxtfoljd-och-lampliga-baddar) kan varna om du nyligen har odlat växter ur samma familj.
- **Tidigare år läggs in som aktiva planer.** Importera avslutade år till rätt säsong eller ange faktiska datum. Då slipper du gamla öppna uppgifter och inköpsbehov.
- **Förhandsgranskningen hoppas över.** Kontrollera alltid konflikter, överhoppade rader och nya säsonger innan du bekräftar importen.
