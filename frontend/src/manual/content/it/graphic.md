La vista grafica mostra le tue superfici coltivate come pianta in scala, così come si trovano sul terreno. La trovi in **Pianificazione colturale → Grafica**.

> La vista grafica è contrassegnata come **Beta** ed è ancora in sviluppo. È facoltativa: puoi pianificare tutte le colture nelle tabelle. Entrambe usano gli stessi dati; le posizioni non vengono mai aggiunte automaticamente.

## Scegliere sito e modalità

1. Se hai più siti, scegli il sito nella barra degli strumenti sopra il grafico. Un sito unico viene selezionato automaticamente.
2. Scegli la modalità:
   - **Pianificazione**: collocare piante nelle aiuole e posizionare le serie.
   - **Modifica superfici**: aggiungere, spostare e ruotare appezzamenti e aiuole e cambiarne le dimensioni.

Il pulsante del calendario imposta la **Data di riferimento delle colture**. Se oggi rientra nella stagione scelta, il grafico si apre su **Oggi**, altrimenti su **Intera stagione**. La tua scelta viene mantenuta.

## Selezionare

- Fai clic su un’aiuola, un appezzamento o una piantagione per vederne dettagli e attività nel pannello laterale. Sullo smartphone compaiono in un pannello in basso.
- Fai clic o tocca il nome di un appezzamento o di un’aiuola per selezionare quella superficie anche quando è completamente coperta da aiuole o piantagioni, oppure quando il nome dell’appezzamento compare all’esterno con una linea di richiamo. Inoltre, un collegamento nel pannello laterale (o nel pannello inferiore o nella barra degli strumenti su schermi stretti) porta da una piantagione o da un’aiuola selezionata direttamente alla superficie che la contiene.
- Spunta le attività direttamente nel pannello laterale. Le attività completate si spostano sotto in un gruppo richiudibile (chiuso per impostazione predefinita a ogni nuova selezione) e si possono riaprire togliendo la spunta; le attività completate si possono riaprire anche nelle pagine di dettaglio delle superfici coltivate.
- `Maiusc`, `Ctrl` o `⌘` + clic aggiunge oggetti alla selezione o li toglie.
- Traccia un rettangolo di selezione da uno spazio vuoto e, in **Modifica superfici**, anche dall’interno di un appezzamento non selezionato; con `Maiusc` si aggiunge alla selezione.
- Sul touchscreen tieni premuto un oggetto, scegli **Seleziona più elementi** e tocca altri oggetti. **Seleziona con un riquadro** si trova negli strumenti della mappa.

## Spostare la vista e zoomare

- **Spostare**: trascina con il tasto centrale del mouse, tenendo premuto `Spazio` o con lo strumento mano (`H`). Funziona anche sopra gli oggetti e mentre modifichi qualcosa. Sul touchscreen trascina con un dito.
- **Frecce**: con il focus nella grafica spostano una selezione spostabile, altrimenti la vista. `Ctrl` + freccia (`⌘` + freccia su Mac) sposta sempre la vista.
- **Zoom**: con la rotellina del mouse, il gesto di pizzicamento o i pulsanti di zoom. **Adatta l’intera vista** mostra tutto il sito.
- Ingrandisci per vedere le file e i punti di impianto previsti.

## Aggiungere piante

**Aggiungi piante** lavora nella superficie selezionata:

- **Singola** posiziona una pianta per clic, ad esempio un albero da frutto. Ogni pianta viene salvata appena la posizioni, come descritto sotto per file e aree (**Annulla** o **Fine**, nessun **Salva**); tutte le piante di una superficie coltivata finiscono nello stesso piano. Se più piani esistenti corrispondono a coltura e data, il pannello laterale chiede una sola volta, dopo la prima pianta, se si aggiunge a uno di essi o crea un nuovo piano; fino alla risposta la pianta resta non salvata, e la risposta vale per questa superficie coltivata durante la sessione. Se il salvataggio non riesce, la pianta resta visibile come non salvata, con **Riprova** e **Scarta**. **Annulla** rimuove esattamente l’ultima pianta posizionata e, per la prima di un nuovo piano, anche il piano; **Ripeti** la ripristina. Le piante singole si possono salvare solo se il sito ha lunghezza e larghezza; se mancano, il Grafico non posiziona alcuna pianta e lo segnala nel pannello laterale.
- **Fila** e **Area** richiedono due punti: trascina, oppure fai clic o tocca due volte. Senza selezione, disegnano nella superficie coltivata in cui inizi, che la vista grafica evidenzia e mostra come destinazione. Ogni fila o area viene salvata al rilascio: la prima crea il piano di coltura e ognuna delle successive nella stessa superficie coltivata vi si aggiunge. Iniziare in un’altra superficie coltivata crea un piano separato con la stessa coltura, la stessa data e le stesse impostazioni; tornando in una superficie, il suo piano prosegue. In alto nel pannello laterale ci sono il titolo («Aggiungi piante» e, dalla prima fila, la coltura) e, sul lato opposto, il pulsante che termina il disegno: **Annulla** finché in questa sessione non è stato disegnato nulla, poi **Fine**; anche premere due volte `Esc` lo termina (la prima volta scarta una fila o un’area iniziata). Le disposizioni salvate restano in entrambi i casi. Un breve **Salvato** accanto al riepilogo («3 file · 501 piante») conferma il salvataggio. Se non riesce, al suo posto compare un riquadro di errore che indica la disposizione non salvata, con **Riprova** e **Scarta**. Senza coltura compare solo l’indicazione «Scegli prima una coltura.». **Annulla** rimuove esattamente l’ultima fila o area disegnata e, per la prima, anche il piano creato; **Ripeti** la ripristina.
- Per continuare più tardi a disegnare in un piano salvato, seleziona la sua disposizione e scegli **Disegna un’altra fila** o **Disegna un’altra area**. Se il piano non può essere modificato (accesso in sola lettura, lavori registrati, numero massimo di disposizioni), l’azione ne indica il motivo.
- **Riempi tutta la superficie** pianta l’intera superficie.

Gli ortaggi disegnati come area in un’aiuola diventano una disposizione della coltura. Per le piante singole il punto indica la posizione del fusto e il cerchio trasparente il diametro della pianta.

Seleziona una disposizione della coltura salvata per modificarla direttamente: trascinala per spostarla, trascina le sue maniglie per ridimensionarla oppure inserisci valori esatti nel pannello laterale. La vista grafica salva al rilascio, con `Invio` o quando lasci i campi; `Esc` annulla i valori digitati e `Ctrl` + `Z` (`⌘` + `Z` su Mac) annulla una modifica salvata. **Valori colturali** resta visibile in alto nel pannello laterale e mostra come cambiano superficie, file, lunghezza totale delle file e numero di piante (attuale → nuovo); la vista grafica chiede conferma solo se sono già state registrate delle attività. In **Altre azioni** della disposizione selezionata trovi **Converti in piante singole** per convertire una disposizione a file quando serve.

Una serie che la vista grafica dispone automaticamente (**Disposizione automatica**) si seleziona e si modifica allo stesso modo. Selezionarla, fare zoom, cambiare data o ricaricare la pagina non salva nulla. La prima modifica completata (spostamento, ridimensionamento, valore inserito, file o direzione) ne fissa la posizione nella stessa serie e l’indicazione scompare. `Ctrl` + `Z` (`⌘` + `Z` su Mac) ripristina la disposizione automatica.

In una disposizione a file, l’ultimo valore inserito resta fisso e l’altro si adatta. Se inserisci il **Numero di file**, esattamente quel numero di file viene distribuito in modo uniforme sul rettangolo invariato e la **Distanza tra le file** viene calcolata (arrotondata leggermente per difetto; un margine inserito viene mantenuto). Se inserisci la **Distanza tra le file**, viene mantenuta esattamente e il numero di file deriva dalle dimensioni. Il campo calcolato riporta l’indicazione «auto». Quando ridimensioni la disposizione, anche con la tastiera o in **Posizione e dimensioni**, il valore fisso resta invariato: con una distanza fissa le file vengono aggiunte o rimosse, con un numero di file fisso le file si distanziano o si avvicinano. Svuota il numero di file per tornare al numero automatico. Se la distanza calcolata è inferiore a quella consigliata, compare un avviso, ma l’inserimento non viene bloccato.

## Spostare piante salvate

Trascina una pianta salvata per correggerne la posizione; sul touchscreen toccala prima. Se finisce in un’altra superficie coltivata, la serie viene divisa o la pianta si unisce a una serie corrispondente. La raccolta assegnata viene ripartita in base al numero di piante.

## Modificare le superfici

In modalità **Modifica superfici** aggiungi appezzamenti e aiuole, li sposti o ne cambi le dimensioni. Sposta un appezzamento dal bordo, dal suo nome o, se selezionato, dall’interno — anche trascinando da una delle sue aiuole (per spostare una singola aiuola in un appezzamento selezionato, fai prima clic sull’aiuola e poi trascinala). `Canc` verifica se puoi rimuovere la selezione.

- Quando crei un appezzamento o un’aiuola, inserisci lunghezza e larghezza oppure traccia un rettangolo direttamente nello spazio libero della superficie superiore (sul touchscreen tocca due angoli). La bozza resta nello spazio libero, aggiorna le misure in tempo reale nello stesso modulo, può essere spostata o ridimensionata con le maniglie e viene creata solo con **Salva**; `Esc` annulla.
- Se modifichi la lunghezza di un appezzamento, le aiuole lunghe uguali cambiano già durante il trascinamento. In un appezzamento più corto, le aiuole che sporgerebbero si spostano all’interno e vengono accorciate solo se non ci stanno più. `Esc` interrompe il trascinamento; `Ctrl` + `Z` (`⌘` + `Z` su Mac) ripristina insieme appezzamento, aiuole e serie. Cambiare la larghezza non modifica le aiuole. Dopo aver digitato e salvato una lunghezza o una larghezza, la scorciatoia funziona anche con il cursore ancora nel campo; finché non è salvata, annulla solo il testo digitato.
- Se un sito non ha ancora appezzamenti, la scheda sopra il grafico offre **Aggiungi appezzamento** e **Vai alle superfici coltivate**. Puoi anche pianificare direttamente nel sito senza appezzamenti.
- L’azzurro mostra lo spazio libero fuori dagli appezzamenti, il verde chiaro lo spazio libero negli appezzamenti fuori dalle aiuole.
- Gli appezzamenti senza dimensioni complete appaiono come segnaposto tratteggiati con bordo discontinuo e un’etichetta accanto al nome (non vengono segnalati come errori negli avvisi di disposizione). Una volta selezionati, **Inserisci dimensioni** nel pannello laterale apre direttamente l’editor delle dimensioni.
- Un avviso di disposizione segnala passaggi troppo stretti, un problema di disposizione sovrapposizioni o superfici fuori dal confine.
- Se una coltivazione già avviata o attività eseguite bloccano la modifica delle dimensioni nella stagione selezionata, la finestra spiega il motivo, indica il passo successivo (una stagione successiva valida, la creazione della prossima stagione o la registrazione della fine della raccolta o della data di fine coltivazione) e offre direttamente **Correggi le misure** con i valori inseriti.

## Registrare una perdita nella vista grafica

Per una pianta singola o una disposizione selezionata, **Registra perdita** è disponibile direttamente nel pannello laterale e nei menu contestuale e a tre punti. La perdita viene salvata sulla relativa serie per la stagione attiva senza eliminare i segnaposto né ridurre le quantità pianificate; con piante singole selezionate puoi applicare esplicitamente il loro numero come entità.

## Se il salvataggio non riesce

Se il salvataggio di una modifica nella vista grafica non riesce (disegno, spostamento, ridimensionamento, rimozione, dimensioni, distanza dei passaggi o stato di un’attività), la prima frase indica che cosa è interessato e la seconda riga spiega la causa e il passo successivo: nessuna connessione, tempo scaduto, errore del server, aggiornamento in corso, sessione scaduta, autorizzazioni mancanti o una voce che non esiste più. **Riprova** compare solo quando un nuovo tentativo può riuscire; in caso di autorizzazioni mancanti o di voce eliminata, il riquadro di errore durante il disegno offre solo **Scarta**. Dopo una risposta scaduta, il messaggio non sostiene che nulla sia stato salvato e riprovare il primo tracciato non crea mai una seconda serie.
