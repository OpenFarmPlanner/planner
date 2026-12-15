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
2. Se serve, scarica un modello con esempi (**ODS**, **XLSX**, **CSV** o **JSON**) e modificalo con LibreOffice, Excel o un editor di testo.
3. Scegli il file. Siti, appezzamenti e aiuole possono comparire in qualsiasi ordine; le condizioni del sito vuote restano ereditate.
4. L’anteprima mostra progetto di destinazione, stagione attiva, nuove superfici, voci invariate saltate ed eventuali conflitti o errori. Conferma con **Importa**.

Le superfici esistenti invariate vengono saltate; eventuali differenze vengono segnalate come conflitti senza sovrascrivere i dati. Un’importazione completata può essere annullata in un solo passaggio dalla **Cronologia del progetto**.

Un nuovo progetto include un sito vuoto con il nome del progetto. Se il file porta con sé dei siti propri e non hai mai usato quel sito, l’anteprima mostra una casella (selezionata per impostazione predefinita): «Il sito vuoto «…» verrà sostituito dai siti presenti nel file.» Deselezionala per mantenere il sito. La sostituzione fa parte dell’importazione e viene annullata insieme a essa.

## Esportare e importare piani di coltivazione

Nella pagina **Piani di coltivazione** puoi esportare la vista corrente, la stagione attiva o tutte le stagioni in **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** o **JSON**, e reimportarle:

1. Scegli **Importa piani di coltivazione** accanto alla tabella (o direttamente dallo stato vuoto).
2. Se serve, scarica un modello con esempi (**ODS**, **XLSX**, **CSV** o **JSON**) e modificalo in LibreOffice, Excel o un editor di testo. Le intestazioni sono riconosciute in tutte le lingue supportate.
3. Seleziona il file. Senza colonna stagione tutte le righe vanno nella stagione attiva; con la colonna stagione vengono raggruppate per stagione. Le stagioni mancanti vengono create solo dopo conferma esplicita.
4. Risolvi colture o aiuole sconosciute o ambigue direttamente nell’anteprima (scegli una destinazione o salta quelle righe); ogni scelta vale per tutte le righe con lo stesso valore di origine. Gli errori bloccano solo la singola riga.

Le righe storiche (stagioni passate o solo date effettive) vengono importate come storico: non generano **attività aperte** né **fabbisogno di sementi o piantine**, e gli avvisi di rotazione o capacità restano solo informativi. I duplicati (stessa stagione, coltura, aiuola e data di impianto) vengono saltati. Un’importazione confermata può essere annullata in un solo passaggio dalla **Cronologia del progetto**, incluse le stagioni create.

## Esportare colture

In **Colture → Importa/Esporta** esporti la coltura corrente o tutte le colture:

- **Excel**, **OpenDocument** o **CSV (.zip)** per modificarle in un foglio di calcolo.
- **JSON** per scambiare dati delle colture tra progetti senza perdite.

## Importare colture

1. Apri **Colture → Importa/Esporta** e scegli **Importa da file**.
2. Se serve, scarica il modello, sostituisci le righe di esempio e compilalo con LibreOffice, Excel o un altro foglio di calcolo.
3. Scegli il file. Sono supportati OpenDocument (.ods), Excel (.xlsx), CSV (.csv o .zip) e JSON.
4. L’anteprima mostra come è stato riconosciuto ogni valore. Poi avvia l’importazione con **Avvia importazione**.

Le righe doppie con lo stesso nome e la stessa varietà vengono saltate; conta solo la prima.

## Scaricare tutti i tuoi dati

In **Impostazioni account → Privacy ed esportazione dati**, **Scarica i miei dati** scarica una copia dei dati del tuo account, dei progetti e della biblioteca delle colture come file JSON.

## Interfaccia di programmazione

OpenFarmPlanner ha un’API documentata. Crea la tua chiave di accesso per script, automazioni e agenti di IA in **Impostazioni account → Accesso API**.

### Collegare client IA esterni tramite MCP

Puoi collegare client IA esterni compatibili (come ChatGPT, Claude o altri client MCP) a un singolo progetto tramite l’endpoint MCP remoto (`/api/mcp`). L’accesso usa OAuth 2.1 con consenso esplicito per un progetto e livello di permessi (**Lettura**, **Lettura e scrittura** o **Lettura, scrittura ed eliminazione**); i client compatibili possono anche usare un token API di progetto.

I dati del progetto selezionato vengono trasferiti al client IA esterno nei limiti dei permessi concessi. Puoi revocare subito qualsiasi connessione MCP o token API in **Impostazioni account → Accesso API** con **Revoca**.
