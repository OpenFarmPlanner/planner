## Progetti

Un progetto contiene tutti i dati di un’azienda: superfici, colture, serie, raccolte e fornitori. Puoi lavorare in più progetti.

- Con il selettore dei progetti nella barra superiore apri un altro progetto o ne crei uno con **Nuovo progetto**.
- Un progetto eliminato resta 30 giorni nel **Cestino** del selettore dei progetti e fino ad allora si può ripristinare.

### Unità di misura

In **Impostazioni progetto → Generale → Unità di misura** un amministratore sceglie **Metriche** (m, cm, m², kg) o **Statunitensi** (ft, in, ft², lb). La scelta vale per tutte le persone del progetto e cambia solo la visualizzazione e l’inserimento, nessun valore salvato. Un progetto creato con **Nuovo progetto** parte in unità metriche, o statunitensi se la lingua dell’app è **English (US)**. I file di importazione ed esportazione restano metrici. Questo manuale usa unità metriche.

## Lavorare in team

1. Apri il menu in alto a destra e scegli **Impostazioni progetto**.
2. In **Invita qualcuno** inserisci l’indirizzo e-mail, scegli il ruolo **Membro** o **Amministratore** e conferma con **Invita**.
3. La persona invitata riceve un’e-mail e si unisce al progetto.

Ogni persona del progetto ha il ruolo **Membro** o **Amministratore**; resta sempre almeno un amministratore. Le modifiche degli altri compaiono senza ricaricare la pagina. Con **Ruoli e permessi** nella sezione **Membri** puoi aprire il confronto in qualsiasi momento:

- **Membro:** visualizza, crea, modifica ed elimina i dati ordinari del progetto (superfici coltivate, colture, serie, raccolte, attività e fornitori), gestisce stagioni e modello di stagione, esporta i dati del progetto, consulta l’elenco dei membri e la cronologia delle versioni e annulla i propri spostamenti nella vista grafica.
- **Amministratore:** ha tutti i permessi di un membro e può inoltre modificare le impostazioni del progetto (nome, termini regionali, valuta predefinita, unità di misura, dimensioni predefinite delle aiuole, pianificazione colturale, biblioteca delle colture), invitare persone, revocare inviti, cambiare il ruolo di altri membri o rimuoverli, ripristinare versioni precedenti dalla cronologia ed eliminare o ripristinare il progetto entro 30 giorni.

Il ruolo **Amministratore** vale solo per quel progetto — non per l’amministrazione della piattaforma, la moderazione della biblioteca pubblica delle colture o i token API.

## Cronologia delle versioni

Ogni modifica viene salvata e resta tracciabile. **Apri cronologia delle versioni** nel menu in alto a destra (`Alt` + `V`) mostra chi ha cambiato cosa e quando, e ripristina stati precedenti.

## Stagioni

Le serie appartengono sempre a una stagione. Le stagioni regolari durano dodici mesi e iniziano il primo giorno del mese che imposti nel **modello di stagione**, ad esempio il 1° gennaio o il 1° ottobre.

- Il **selettore della stagione** nella barra superiore mostra la stagione attiva. Lì cambi stagione o crei quella successiva.
- Modifica il modello di stagione nelle **Impostazioni progetto**. La modifica vale solo per le stagioni create in seguito.
- Le date di trapianto di una serie rientrano nella sua stagione.

### Creare una nuova stagione

1. Apri il selettore della stagione e scegli la proposta **Crea stagione …**.
2. Attiva **Copia i piani colturali** se vuoi partire dalle serie della stagione precedente.
3. Conferma con **Crea**.

Se il modello non segue senza interruzioni l’ultima stagione, scegli se mantenere il vuoto o la sovrapposizione, creare una stagione di transizione o fissare tu l’inizio.

Se in precedenza è stata eliminata una stagione di questo periodo, **Crea** la ripristina con le sue serie. La finestra di dialogo ne indica il numero e **Copia i piani colturali** è inizialmente disattivato. Se lo attivi, le serie copiate si aggiungono.

### Copiare dati da una stagione precedente

**Copia dati** nel menu di una stagione copia le serie da una stagione precedente:

1. Scegli la **Stagione di origine**.
2. Facoltativo: **Usa le date effettive per pianificare**. Se manca una data effettiva, si usa la data pianificata precedente.
3. Controlla l’**Anteprima**. Mostra quante serie vengono aggiunte e quali non rientrano nella stagione di destinazione. Nell’anteprima puoi espandere le serie che perdono il posizionamento grafico: coltura, aiuole e, se cambiano, superficie e numero di piante. Lo stesso vale per l’anteprima mostrata quando crei una stagione. Le serie la cui superficie coltivata non è disponibile nella stagione di destinazione sono contate a parte.
4. In caso di conflitti di rotazione colturale scegli **Copia senza aiuola**, **Copia comunque nelle stesse aiuole** o **Non copiare**.

Le serie pluriennali proseguono e restano nella loro stagione originale. Nelle stagioni successive i dati di pianificazione restano in sola lettura (modificali nella stagione di origine), ma puoi aggiungere e modificare note e foto direttamente.

Quando la **rotazione delle parcelle** è attiva, gli appezzamenti di un gruppo possono avere un numero diverso di aiuole. Le aiuole vengono abbinate nell’ordine impostato; le serie delle aiuole in eccesso sono copiate senza aiuola (superficie invariata) e le piante singole presenti non vengono copiate. Le disposizioni grafiche vengono mantenute invariate quando tutte le parti entrano nell’aiuola di destinazione senza sovrapporsi.
