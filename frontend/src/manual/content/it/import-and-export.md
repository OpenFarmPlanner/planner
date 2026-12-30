I tuoi dati ti appartengono. Puoi scaricarli in qualsiasi momento come foglio di calcolo e importare colture da fogli di calcolo.

## Esportare tabelle

La maggior parte delle pagine ha il pulsante **Esporta tabella** accanto alla tabella:

1. Scegli **Esporta tabella**.
2. Scegli l’ambito: **Vista corrente (filtrata)** o **Tutti i record della tabella**.
3. Scegli il formato: OpenDocument (.ods), Excel (.xlsx) o CSV.

Puoi esportare, tra l’altro, il piano colturale, le superfici coltivate, i siti, le colture, le raccolte, le attività, i fornitori e i fabbisogni di sementi e di piantine. Intestazioni di colonna e date seguono la lingua dell’app. Il nome del file inizia con il nome del progetto e finisce con la data di esportazione.

## Esportare e importare superfici coltivate

Nella pagina **Superfici coltivate** puoi esportare siti, appezzamenti e aiuole in **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** o **JSON**, e reimportarli:

1. Scegli **Importa superfici coltivate** accanto alla tabella (o nel menu dell’area di lavoro su mobile).
2. Se serve, scarica un modello con esempi (**ODS**, **Excel**, **CSV** o **JSON**) e modificalo con LibreOffice, Excel o un editor di testo.
3. Scegli il file. Siti, appezzamenti e aiuole possono comparire in qualsiasi ordine; le condizioni del sito vuote restano ereditate. I file di piani colturali e le esportazioni del progetto vengono riconosciuti e rifiutati con un’indicazione.
4. L’anteprima mostra progetto di destinazione, stagione attiva, nuove superfici, voci invariate saltate ed eventuali conflitti o errori. Conferma con **Importa**.

Le superfici esistenti invariate vengono saltate; eventuali differenze vengono segnalate come conflitti senza sovrascrivere i dati. Un’importazione completata può essere annullata in un solo passaggio dalla **Cronologia delle versioni**.

Un nuovo progetto include un sito vuoto con il nome del progetto. Se il file porta con sé dei siti propri e non hai mai usato quel sito, l’anteprima mostra una casella (selezionata per impostazione predefinita): «Il sito vuoto «…» verrà sostituito dai siti presenti nel file.» Deselezionala per mantenere il sito. La sostituzione fa parte dell’importazione e viene annullata insieme a essa.

## Esportare e importare piani di coltivazione

Nella pagina **Piani di coltivazione** puoi esportare la vista corrente, la stagione attiva o tutte le stagioni in **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** o **JSON**, e reimportarle:

1. Scegli **Importa piani di coltivazione** accanto alla tabella (o direttamente dallo stato vuoto).
2. Se serve, scarica un modello con esempi (**ODS**, **Excel**, **CSV** o **JSON**) e modificalo in LibreOffice, Excel o un editor di testo. Le intestazioni sono riconosciute in tutte le lingue supportate. Aiuole e colture devono già esistere nel progetto. Le righe di esempio usano le superfici e le colture dei modelli di superfici e colture; sostituiscile con i tuoi dati.
3. Scegli il file. Senza indicazione di stagione, tutte le righe vanno nella stagione attiva. Per importare più stagioni insieme usa una colonna **Stagione** o un foglio per stagione (vedi sotto). Le stagioni mancanti vengono create solo dopo la tua conferma esplicita. Importa per prima la **stagione più vecchia**. I file di superfici coltivate e le esportazioni del progetto vengono riconosciuti e rifiutati con un’indicazione.
4. Risolvi colture o aiuole sconosciute o ambigue direttamente nell’anteprima (scegli una destinazione o salta quelle righe); ogni scelta vale per tutte le righe con lo stesso valore di origine. Le righe a cui manca solo questa scelta contano come **Assegnazione in sospeso**, non come errori, e vengono importate solo dopo l’assegnazione. Gli errori bloccano solo la singola riga.

### Cosa serve nel file

- **Per riga:** un’aiuola (o **ID aiuola**), una coltura (o **ID coltura**) e almeno una data di semina/trapianto, prevista (**Data prevista di semina/trapianto**) o effettiva (**Data effettiva di semina/trapianto**). Sito, appezzamento, varietà, tipo di coltivazione, metodo di coltivazione, superficie, quota dell’aiuola, date di raccolta e note sono facoltativi. Se **Superficie** e **Quota aiuola** restano vuoti, l’importazione usa la superficie completa dell’aiuola; se l’aiuola non ha una superficie configurata, l’anteprima mostra un avviso.
- **Più stagioni, opzione 1:** una colonna **Stagione** con la stagione in ogni riga.
- **Più stagioni, opzione 2:** in una cartella di lavoro ODS o XLSX, un foglio per stagione, chiamato come la stagione, per esempio `2025` o `2025/26`. Il nome del foglio conta solo se il file non ha una colonna della stagione; i fogli con un altro nome vanno nella stagione attiva.
- **Formato della stagione:** l’anno (`2025`), il nome di una stagione esistente oppure, per le stagioni a cavallo del nuovo anno, `2025/26`, `2025-2026` o `25/26`.
- **Formato della data:** `2025-05-10`, `10.05.2025`, `10/05/2025` (prima il giorno) o vere celle data. Qualsiasi altro testo di data viene segnalato come errore di riga.

### Quali righe diventano storico

OpenFarmPlanner lo decide automaticamente riga per riga; non esiste un’impostazione per stagione o per riga. Una riga viene importata come storico se vale almeno una di queste condizioni:

1. La sua stagione è già terminata.
2. Contiene solo date effettive, senza data prevista di semina/trapianto.
3. La data di semina/trapianto e la fine della raccolta sono entrambe nel passato. Se il file non indica la fine della raccolta, viene stimata dalla durata di crescita e di raccolta della coltura.

Le righe di storico non generano **attività aperte** né **fabbisogno di sementi o piantine**, e gli avvisi di rotazione o capacità restano solo informativi. Le loro date pianificate vengono salvate come **date effettive** (semina, trapianto e raccolta) e non sono più date pianificate. Nella tabella dei piani di coltivazione le vedi quindi nelle viste **Effettive** e **Effettive o pianificate**. In **Pianificate** le celle data di queste righe restano vuote ma evidenziate; passaci sopra con il mouse, dai loro il focus o tieni premuto per vedere la data effettiva registrata. Sul telefono la scheda mostra direttamente la data effettiva. Nell’anteprima dell’importazione, ogni stagione mostra quante delle sue nuove righe verranno importate come storico.

**Colture precedenti alla prima stagione:** una riga con sole date effettive, la cui data effettiva di semina o di trapianto precede la tua prima stagione, viene assegnata alla prima stagione e mantiene la sua data. Conta come prima stagione anche una stagione creata dalla stessa importazione; per una riga del genere non viene creata nessuna stagione precedente. L’anteprima indica la stagione e il motivo. Se una coltura perenne ha già superato la durata produttiva abituale, l’anteprima lo segnala; se è ancora in campo, inserisci la data di fine coltivazione in **Dettagli della serie** dopo l’importazione. Il risultato è la stessa serie che ottieni inserendo la riga con la sua data effettiva nella tabella. Le righe con una data pianificata fuori dalla loro stagione restano errori.

I duplicati (stessa stagione, coltura, aiuola e data di impianto) vengono saltati. Un’importazione confermata può essere annullata in un solo passaggio dalla **Cronologia delle versioni**, incluse le stagioni create.

## Esportare colture

In **Colture → Importa/Esporta** esporti la coltura corrente o tutte le colture:

- **Excel**, **OpenDocument** o **CSV (.zip)** per modificarle in un foglio di calcolo.
- **JSON** per scambiare dati delle colture tra progetti senza perdite.

## Importare colture

1. Apri **Colture → Importa/Esporta** e scegli **Importa da file**.
2. Se serve, scarica il modello, sostituisci le righe di esempio e compilalo con LibreOffice, Excel o un altro foglio di calcolo.
3. Scegli il file. Sono supportati OpenDocument (.ods), Excel (.xlsx), CSV (.csv o .zip) e JSON. Un’esportazione del progetto non può essere importata.
4. L’anteprima mostra come è stato riconosciuto ogni valore. Poi avvia l’importazione con **Avvia importazione**.

Le righe doppie con lo stesso nome e la stessa varietà vengono saltate; conta solo la prima.

Se una nuova riga nomina una specie coltivata unita o sostituita, l’importazione crea la coltura con la specie coltivata che l’ha ripresa; l’anteprima lo segnala con un avviso.

I **Metodi di coltivazione** propri di una coltura si trovano in una tabella a parte del file. L’importazione li abbina per nome: modifica i metodi con lo stesso nome, aggiunge quelli nuovi e lascia invariati quelli che il file non nomina.

## Scaricare tutti i tuoi dati

In **Impostazioni account → Privacy ed esportazione dati**, **Scarica i miei dati** scarica una copia dei dati del tuo account, dei progetti e della biblioteca delle colture come file JSON.

## Interfaccia di programmazione

OpenFarmPlanner ha un’API documentata. Crea la tua chiave di accesso per script, automazioni e agenti di IA in **Impostazioni account → Accesso API**.

Come collegare assistenti IA come Claude o ChatGPT a un progetto tramite MCP è spiegato in [Collegare assistenti IA](manual:ai-assistants).
