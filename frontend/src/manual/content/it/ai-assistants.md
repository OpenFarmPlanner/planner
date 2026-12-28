Con un assistente IA come Claude o ChatGPT lavori sul tuo progetto in linguaggio naturale: fai domande su colture e serie, ti fai proporre aiuole o gli fai creare serie pianificate. L’assistente si collega tramite il Model Context Protocol (MCP), uno standard aperto per questo tipo di collegamento. OpenFarmPlanner non esegue un proprio modello di IA; il modello appartiene all’assistente che colleghi.

## Cosa può fare un assistente

- **Leggere:** consultare e cercare colture, biblioteca delle colture, siti, appezzamenti, aiuole, stagioni, serie, attività, fornitori e sementi del tuo progetto.
- **Verificare:** proporre aiuole adatte con superficie libera e verificare rotazione colturale e periodi.
- **Modificare:** a seconda dei permessi, creare e modificare colture, riprendere voci della biblioteca delle colture e creare e modificare serie pianificate.

Un collegamento vale per i progetti che selezioni, ciascuno con il proprio permesso. Con più progetti collegati, l’assistente indica il progetto in ogni richiesta; può consultare quali sono collegati. Può leggere le impostazioni del progetto (regione, valuta, dimensioni predefinite delle aiuole, schema della stagione e regole delle successioni), ma non modificarle. Membri, inviti, impostazioni dell’account e amministrazione del progetto restano chiusi agli assistenti.

## Collegare

L’indirizzo del server si trova in **Impostazioni account → Accesso API** accanto a **URL del server MCP**, per esempio `https://openfarmplanner.org/api/mcp`.

1. Aggiungi nel tuo assistente un connettore personalizzato con questo indirizzo. In Claude Code basta questo comando:

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. L’assistente apre l’accesso a OpenFarmPlanner. Accedi, se non l’hai ancora fatto.
3. In **Seleziona i progetti**, scegli i progetti e i **Permessi** di ciascuno. **Lettura** è preselezionato; se hai un solo progetto, è già selezionato. Con **Aggiungi automaticamente i nuovi progetti che creo**, i progetti che crei in seguito vengono aggiunti con **Lettura**; i progetti a cui vieni invitato no.
4. Conferma con **Consenti accesso**. **Rifiuta** annulla; in questo caso non viene trasferito alcun dato.

I programmi che non supportano questo accesso possono usare invece un token API, che crei nella stessa pagina.

## Permessi

| Permesso | Cosa può fare l’assistente |
| --- | --- |
| **Lettura** | Leggere i dati del progetto ed eseguire verifiche. Non può modificare nulla. |
| **Lettura e scrittura** | Inoltre creare e modificare colture, riprendere voci della biblioteca delle colture, importare colture e creare e modificare serie pianificate. |
| **Lettura, scrittura ed eliminazione** | Inoltre eliminare e ripristinare colture. |

Scegli il permesso più ridotto che basta per le tue domande. Puoi modificare progetti e permessi in seguito senza collegare di nuovo l’assistente (vedi sotto).

### Serie

Con **Lettura e scrittura**, un assistente collegato può creare serie pianificate in stagioni esistenti, al massimo 50 alla volta. Prima vede gli stessi controlli che vedi tu durante la pianificazione: aiuole adatte con superficie libera, rotazione colturale e periodi. Se un’aiuola è troppo piena, non viene creato nulla; gli avvisi su rotazione o periodi non bloccano. Nelle serie pianificate può modificare aiuola, data di trapianto, date di raccolta previste, tipo di coltivazione, metodo di coltivazione, superficie e note, purché la serie non sia cambiata da quando l’ha letta; la superficie dell’aiuola viene sempre controllata. Le serie con lavori registrati, piante singole o una superficie disegnata le modifichi tu. Un assistente non crea stagioni, date effettive o cronologia e non elimina serie. Ogni chiamata compare nella **Cronologia delle versioni** come un’unica voce con il tuo nome e il collegamento (ad esempio «Di Martin tramite Claude») e lì puoi annullarla in un solo passaggio.

### Coda di moderazione

Se moderi la biblioteca delle colture, il collegamento offre anche **Leggere la coda di moderazione**. L’opzione è disattivata e vale per l’intero collegamento, indipendentemente dai permessi dei suoi progetti. L’assistente può allora elencare e aprire i contributi in sospeso per una verifica tecnica: valori proposti e attuali, fonti, possibili duplicati e decisioni precedenti. Non può approvare, rifiutare né unire nulla; decidi tu nell’app. Nomi e livelli di fiducia di chi contribuisce e di chi modera non vengono trasmessi, e nemmeno le note: chi contribuisce compare solo come «contributor_1», «contributor_2» e così via insieme alla lingua impostata esplicitamente (o vuota se non è salvata), e se esiste una nota l’assistente ti rimanda all’app. Attivi o disattivi l’accesso in **Modifica connessione**; termina non appena non moderi più.

Con l'accesso alla coda attivo puoi attivare anche **Aggiungere suggerimenti di decisione** (anche in **Modifica connessione**; se disattivi l'accesso alla coda, termina anche questo). L'assistente può quindi aggiungere un suggerimento a un contributo in sospeso: approva, rifiuta o incerto, con una breve motivazione e, se vuole, fonti, una decisione per gruppo di campi e una bozza del feedback. Quando un suggerimento di approvazione esclude almeno un gruppo di campi, l'app lo mostra come **Suggerimento dell'IA: Approva in parte**; nell'approvazione insieme, approvazioni parziali, rifiuti e suggerimenti incerti correnti partono deselezionati. Un nuovo suggerimento sostituisce il precedente. Il suggerimento non modifica il contributo e non invia notifiche; chi lo ha inviato non lo vede mai. Solo tu puoi approvare o rifiutare nell'app. Quando applichi un suggerimento di rifiuto con **Usa il suggerimento dell'IA**, tutti i gruppi di campi rifiutabili singolarmente passano a **Non applicare** e **Rifiuta** diventa il pulsante in evidenza; riportare un gruppo su **Applica** ripristina l'evidenziazione normale. Se poi decidi contro il suggerimento applicato mentre la bozza del feedback è invariata, l'app chiede conferma (**Modifica feedback** o **Invia comunque**). Se il suggerimento è stato aggiornato nel frattempo, il primo clic mostra la nuova versione con un avviso e il secondo compila il modulo. Dopo una singola approvazione totale o parziale nel browser (escluse approvazioni in blocco, pacchetti di modifiche confermati, ripristini di versione o correzioni di specie), puoi annullare la decisione per 12 secondi con **Annulla**; la notifica resta in sospeso fino ad allora e un’approvazione annullata viene esclusa dalle statistiche dei suggerimenti.

### Preparare modifiche alla biblioteca delle colture (token API)

Se moderi la biblioteca delle colture, creando un token API con **Lettura e scrittura** o più puoi attivare **Preparare modifiche alla biblioteca delle colture**. Un token del genere richiede una data di scadenza entro 365 giorni (90 giorni sono preselezionati); resta valido fino alla fine di quel giorno e una notifica nell'app ti avvisa sette giorni prima della scadenza. Uno strumento può allora modificare le voci della biblioteca, correggere la specie coltivata di una voce e leggerne le **Versioni**. Nulla viene pubblicato: tutte le modifiche di un token vengono raccolte in un pacchetto in cima a **Contributi alla biblioteca delle colture**, e le risposte allo strumento dicono che la modifica attende la conferma. Qualsiasi moderatore, tu compreso, apre il pacchetto con **Esamina tutto**, vede i valori vecchi e nuovi con le loro fonti, può deselezionare singole modifiche e applica il resto con **Conferma tutto**. Le modifiche in conflitto o superate, i valori protetti, verificati o curati e le domande aperte restano nel pacchetto con il loro motivo e le decidi una per una. **Scarta** ritira le modifiche rimaste del tuo pacchetto. Nelle **Versioni** vedi tramite quale token è arrivata una modifica, chi l'ha preparata e chi l'ha confermata. Affida il token solo a strumenti di cui ti fidi; smette di funzionare appena non moderi più.

Con un token di questo tipo uno strumento può anche creare e modificare in bozza le **Modifiche delle specie coltivate**, assegnarne le voci e leggerne l'anteprima, senza vedere i nomi degli altri progetti. **Applica**, **Annulla modifica** e **Scarta bozza** restano nell'app.

## Scollegare

In **Impostazioni account → Accesso API**, **Connessioni MCP (OAuth)** elenca ogni collegamento con i suoi progetti e permessi. **Modifica** apre **Modifica connessione**: lì cambi i progetti, i permessi e l’aggiunta automatica dei nuovi progetti; **Salva** vale dalla richiesta successiva dell’assistente. Se concedi più di prima, vedi lo stesso avviso sul trasferimento dei dati del collegamento iniziale. **Revoca** termina subito un collegamento; dopo, l’assistente non può più accedere a nessuno dei suoi progetti. Se vieni rimosso da un progetto o lo lasci, l’accesso a quel progetto termina automaticamente; gli altri progetti del collegamento restano collegati.

## Protezione dei dati

I dati dei progetti selezionati vengono trasferiti all’assistente collegato e al suo fornitore nei limiti del permesso concesso per ciascuno. Gli indirizzi e-mail degli altri membri del progetto non ne fanno parte: i membri compaiono solo con il loro nome. Il fornitore tratta i dati secondo la propria informativa sulla privacy; i dettagli sono nella nostra informativa sulla privacy.

## Domande di esempio

- «Quali colture si trovano su quali aiuole nella stagione 2027?»
- «Quali aiuole hanno ancora spazio per 200 piantine di lattuga a maggio?»
- «Verifica la rotazione se metto le patate sull’aiuola 3.»
- «Nella biblioteca delle colture c’è la barbabietola? Riprendila nel mio progetto.»
- «Crea tre serie di ravanelli a due settimane di distanza nella stagione 2027.»

## Dettagli tecnici

La [documentazione tecnica MCP](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) descrive gli endpoint, l’accesso e tutti gli strumenti.
