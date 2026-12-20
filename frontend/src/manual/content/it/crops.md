In **Le mie colture** gestisci le colture che produci con le loro proprietà principali: distanze, durate colturali, vivaio, dose di semina e rese. Il piano colturale, il calendario colturale e i fabbisogni di sementi e di piantine calcolano con questi dati.

## Colture e varietà

1. Aggiungi una coltura con l’icona più o prendine una dalla [biblioteca delle colture](manual:crops#biblioteca-delle-colture).
2. Seleziona una coltura nell’elenco per vederne e modificarne i dettagli.
3. Aggiungi **varietà** a una coltura. Ciò che non inserisci per una varietà viene preso dalla coltura.

Il menu della coltura offre altre azioni, come versioni, esportazione o eliminazione.

## Periodi stagionali

I periodi di **vivaio**, **semina diretta** e **trapianto** indicano le decadi del mese o le settimane abituali dell’anno. Servono da indicazione per la pianificazione delle serie.

- Puoi limitare un periodo a un ambiente di coltivazione: pieno campo, tunnel o serra. Le serie sugli appezzamenti con quell’ambiente usano allora questi periodi, altrimenti quelli generali.
- La **durata della raccolta** conta i giorni dall’inizio alla fine della raccolta di una serie.

## Rotazione colturale e consociazione

In **Proprietà della rotazione colturale** imposti la **famiglia botanica** e l’**intervallo di rotazione**. Il selettore comprende tutte le famiglie accettate di piante vascolari: le famiglie comuni appaiono per prime e puoi cercare per nome locale o scientifico. L’intervallo di rotazione è il numero di anni senza quella famiglia botanica sulla stessa aiuola. Senza un valore proprio vale quello predefinito della famiglia botanica; se una famiglia non ha un valore predefinito, l’intervallo resta non definito finché non inserisci un valore tuo.

La pianificazione usa i buoni e cattivi vicini di una coltura per verificare la consociazione sulla stessa aiuola. Un vicino può indicare una coltura specifica, un **gruppo di specie** contrassegnato (per esempio «Pomodoro (tutte le specie coltivate)» per tutte le specie di pomodoro), un’intera famiglia botanica o testo libero. Quando più regole si applicano alla stessa aiuola prevale la più specifica: coltura specifica rispetto a gruppo di specie rispetto a famiglia botanica. Nell’importazione da foglio di calcolo, un nome che corrisponde a un gruppo di specie contrassegnato viene collegato direttamente a quel gruppo. I gruppi di specie contrassegnati non sono proposti per pubblicare nuove voci della biblioteca; i moderatori gestiscono il contrassegno (con anteprima e suddivisione delle consociazioni dipendenti prima della rimozione) nella gestione delle specie coltivate.

## Colture pluriennali

- In **Pianificazione temporale**, i valori di **Coltura a ciclo unico** (inclusi i periodi stagionali di raccolta) e di **Coltura permanente** compaiono in schede separate; per le colture annuali e biennali senza valori permanenti né predefinito permanente, le schede restano nascoste. Cambiare scheda non modifica il valore predefinito: solo **Usa come predefinito** stabilisce come vengono pianificate le nuove serie, mentre le serie esistenti mantengono il proprio tipo e il salvataggio conserva i valori di entrambe le schede. Le varietà ereditano il predefinito della loro coltura e possono tornarvi dopo una scelta propria. Nella biblioteca delle colture, **Usa come consiglio** imposta o rimuove il **Tipo di pianificazione consigliato**, usato come valore iniziale all’importazione. Il **Ciclo di vita** (annuale, biennale, perenne) è solo un’informazione botanica.
- Se un periodo di raccolta finisce prima di iniziare, prosegue nell’anno successivo.
- Il **ritardo fino alla prima raccolta** si conta dal trapianto. Con 0 o un campo vuoto la raccolta è possibile dal trapianto.
- Pianifica alberi e arbusti come piante singole nella vista [grafica](manual:graphic).

## Modelli di attività e attività ricorrenti

In **Modelli di attività** su una coltura definisci lavori singoli o periodici che vengono creati automaticamente come attività individuali nella **Panoramica** per ogni serie di quella coltura:

1. Scegli **Aggiungi modello** sulla coltura e inserisci un **Titolo** e una descrizione facoltativa.
2. Scegli l’**Evento di riferimento** (**Avvio del vivaio**, **Semina diretta**, **Trapianto**, **Avvia raccolta** o **Termina raccolta**) e lo **Scostamento in giorni** (valori negativi prima dell’evento, positivi dopo, da −3650 a 3650 giorni).
3. Per lavori ripetitivi — come sarchiatura o sfemminellatura settimanale — attiva **Ripeti**, inserisci l’**Intervallo in giorni** e scegli in **Ripeti fino a** se generare un **Numero di attività** fisso (fino a 1000 per modello e serie) oppure ripetere fino a **Avvia raccolta** o **Termina raccolta**.

Ogni ripetizione viene creata come attività separata che puoi spuntare o spostare indipendentemente. Se elimini un modello in seguito, le attività già completate e le date modificate manualmente vengono mantenute.

## Biblioteca delle colture

La biblioteca delle colture contiene colture curate dalla comunità che tutti i progetti possono usare.

- **Importare**: portare una coltura nel tuo progetto come copia propria.
- **Prendere dalla biblioteca**: quando una coltura importata cambia nella biblioteca, lo vedi sulla tua coltura e decidi quali valori adottare.
- **Fissare**: puoi fissare localmente i tuoi valori. Gli aggiornamenti non li sovrascrivono.
- **Modificare più colture**: nella selezione multipla di **Le mie colture**, la casella nella barra di selezione seleziona o deseleziona tutte le colture visibili; una coltura senza una propria voce generale mostra se le sue varietà sono selezionate. **Prendi dalla biblioteca** apre un’unica finestra di conferma per tutte le colture selezionate con aggiornamenti disponibili. Gli aggiornamenti sicuri e i valori mancanti vengono applicati automaticamente, anche quando una varietà finora acquisiva il valore solo dalla sua coltura; i valori che la biblioteca non ha mai avuto restano invariati. I valori fissati localmente restano protetti e in caso di conflitto scegli una strategia collettiva o decidi singolarmente. **Elimina** e **Usa il colore della coltura** in **Altre azioni** agiscono anch’essi sulla selezione.
- **Condividere**: **Condividi nella biblioteca** pubblica la tua coltura o i tuoi miglioramenti. A seconda del tipo di modifica, ciò che condividi compare direttamente nella biblioteca oppure dopo la revisione della moderazione (vedi [Pubblicazione diretta, esame e livelli di contributo](manual:crops#pubblicazione-diretta-esame-e-livelli-di-contributo)). Ricevi la decisione come notifica, con il feedback della moderazione se presente. La moderazione può anche applicare solo una parte dei tuoi valori; la notifica indica allora cosa è stato applicato e cosa no. Per pubblicare è obbligatoria solo la durata di crescita (per le colture perenni basta la finestra annuale di raccolta); se manca, inseriscila direttamente nella finestra di pubblicazione; viene salvata anche nella tua coltura al momento della pubblicazione. Se la specie coltivata ha già un nome di varietà simile (per esempio «Nantaise 2» e «Nantaise 2/Milan») o la varietà porta il nome della specie coltivata, la finestra di pubblicazione lo segnala: puoi collegarti alla voce esistente o spiegare, facoltativamente, perché la tua varietà è distinta. Il suggerimento non blocca nulla, ma la moderazione verifica sempre la varietà.
- **Contribuire**: quando una coltura collegata differisce dalla sua voce, **Contribuisci alla biblioteca** ti permette di scegliere i valori da condividere. Tutti gli altri valori restano solo nel tuo progetto. I valori che una varietà acquisisce soltanto dalla sua coltura non vengono condivisi come valori della varietà; la biblioteca li completa dalla voce generale. Se continui a modificare una coltura mentre la tua proposta è in esame, **Aggiorna proposta** aggiorna quell’unica proposta aperta senza creare duplicati, e i valori invariati non vengono inviati.
- **I miei contributi**: con il pulsante **I miei contributi** in alto nella biblioteca delle colture (raggiungibile anche dalle notifiche sui contributi e dal badge **Proposta in esame**), vedi tutti i tuoi contributi con stato, differenze tra i campi, decisione per campo e feedback della moderazione. Puoi ritirare i contributi in attesa previa conferma. Per ritirare una voce pubblicata da te, aprila nella biblioteca delle colture e scegli **Altre azioni** → **Ritira dalla biblioteca**; potrai ripubblicarla in seguito dalla tua coltura. Quando una voce viene ritirata dalla biblioteca delle colture, le proposte in attesa collegate si chiudono automaticamente (le proprie come **Ritirato**, quelle di altri come **Chiuso** con notifica). Gli amministratori di progetto possono inoltre passare in sola lettura a **Contributi di questo progetto**; i contributi inviati da altri progetti restano privati. Con **Torna alla biblioteca delle colture** in alto nella vista torni indietro.
- **Fonti e protezione**: i valori con fonte, verifica o protezione mostrano accanto una piccola icona di stato (libro per fonte indicata, badge verificato per verificato/curato, lucchetto per protetto); un clic o un tocco apre fonte, stato, nota e l’eventuale ambito. I valori protetti (inclusi quelli ereditati da una varietà dalla scheda generale) possono essere modificati solo tramite una proposta soggetta a revisione; una modifica non trasferisce mai automaticamente una vecchia fonte a un nuovo valore. Quando pubblichi, sincronizzi o colleghi condividendo valori, puoi indicare con un tocco, in **Indica una fonte (facoltativo)**, da dove provengono i valori (esperienza propria, letteratura / scheda, fornitore di sementi o altro) e aggiungere se vuoi un titolo e un link; con **Aggiungi una fonte per valori specifici** indichi un’altra fonte per i valori scelti. La tua fonte compare senza nome finché non imposti un nome pubblico; l’indicazione è facoltativa, non cambia se i valori vengono pubblicati direttamente o sottoposti a revisione e resta non verificata finché un moderatore non la conferma. I moderatori gestiscono stato, fonti e protezione per gruppo di campi tramite **Fonti e protezione** o direttamente durante la revisione delle proposte.
- **Approva insieme**: nella pagina di moderazione i moderatori filtrano i contributi aperti per persona, tipo, coltura e data di invio, li selezionano con le caselle (la casella nell’intestazione seleziona tutti quelli mostrati) e aprono un riepilogo con **Approva contributi selezionati**. Se ne approvano al massimo 50 alla volta e solo i contributi senza decisioni in sospeso, ciascuno nello stato mostrato. I contributi con conflitti, valori protetti, altre proposte aperte o senza stato di partenza restano aperti per l’esame singolo. Il risultato indica per ogni contributo se è stato approvato, saltato o non riuscito. L'elenco indica ogni contributo con la specie di coltura nella tua lingua; se il nome memorizzato è diverso, una riga piccola **Originale:** riporta nome e lingua. Il filtro Coltura raggruppa i contributi della stessa specie in tutte le lingue.
- **Annulla o riapri un rifiuto**: se rifiuti un contributo per errore durante la revisione singola, cliccando subito su **Annulla** nel banner di conferma il contributo (inclusa la bozza nascosta di una nuova scheda) torna in attesa ed evita una notifica di rifiuto fuorviante. Se il banner si è già chiuso, passa l’elenco dei contributi su **Rifiutati** e scegli **Riapri** per riportare il contributo **In attesa** senza inviare una nuova notifica (l’eventuale notifica di rifiuto ancora non letta viene rimossa silenziosamente).
- **Messaggi sui contributi**: se la moderazione ha bisogno di più informazioni prima di decidere, usa **Fai una domanda** nella finestra di esame; il contributo resta aperto e mantiene il suo posto nell’elenco, e la sua riga mostra **Domanda aperta**. Ricevi la domanda con il suo testo come notifica e rispondi in **I miei contributi**, nel contributo, con **Rispondi** (anche dopo una decisione, persino senza feedback). La conversazione mostra domande, risposte e il feedback della moderazione in ordine cronologico; solo tu e la moderazione la vedete. Una risposta non cambia né lo stato né i valori. I messaggi sono testo semplice di al massimo 2000 caratteri e non si possono modificare né eliminare; dopo cinque messaggi di fila risponde prima la moderazione. Per i contributi ritirati, chiusi o uniti la conversazione è di sola lettura. I moderatori trovano i contributi con una risposta contrassegnati da **Risposta ricevuta** e nella vista **Nuove risposte**, dove rispondono, usano **Segna come gestito** o riaprono un contributo rifiutato con **Riapri**. I contributi con una domanda aperta o una nuova risposta non vengono approvati insieme.

Solo i moderatori possono modificare direttamente le voci della biblioteca. Gli altri contribuiscono dalle proprie colture; per loro il pulsante **Modifica** resta disattivato.

Ogni modifica nella biblioteca viene salvata come versione. In **Discussioni** parli con altri di una voce.

> L’icona accanto a una coltura ne mostra lo stato: non ancora condivisa, aggiornata, versione più recente nella biblioteca, diversa dalla biblioteca o in attesa di approvazione.

### Pubblicazione diretta, esame e livelli di contributo

I contributi inviati dalle tue colture vengono valutati per gruppo coerente di campi. Un singolo contributo può quindi dividersi automaticamente: le parti a basso rischio compaiono subito nella biblioteca, mentre i restanti valori restano riuniti in un’unica proposta in attesa di revisione da parte della moderazione.

**Per chi contribuisce — cosa viene pubblicato direttamente e cosa viene esaminato prima:**

- **Pubblicato direttamente** (nel browser al livello **Standard**):
  - valori effettivamente mancanti nei gruppi di campi a basso rischio (come distanze, durata della coltura e della raccolta, dati di germinazione e stratificazione, fabbisogno nutritivo, esposizione alla luce e fabbisogno idrico, resistenza al freddo, tipo di sementi, peso del pezzo o del mazzo e peso di mille semi);
  - un valore di varietà uguale a quello già ereditato dalla voce generale della coltura;
  - nuove varietà senza conflitti e nuove voci generali per specie coltivate ufficiali (inclusa una varietà pubblicata insieme alla sua nuova voce generale);
  - modifiche o rimozioni dei tuoi valori nei gruppi a basso rischio su una tua voce pubblicata finché nessun altro vi fa affidamento (nessun collegamento da altri progetti, nessuna versione o modifica approvata da altri account, nessun valore verificato o curato e, per una voce generale, nessuna varietà pubblicata da un altro account).
- **Esaminato prima dalla moderazione:**
  - modifiche a valori esistenti su voci usate da altri e valori di varietà che sovrascrivono un valore ereditato dalla voce generale;
  - rimozione di valori su voci usate da altri;
  - valori protetti (inclusi i valori protetti ereditati);
  - testo libero, salute delle piante (parassiti e malattie), buoni e cattivi vicini, tipi di coltivazione, ciclo di vita e quantità fuori dai gruppi a basso rischio (ad esempio resa o quantità di sementi);
  - specie coltivate proposte (non ancora approvate), possibili duplicati o nomi di varietà ambigui (come un nome simile o il nome della specie coltivata);
  - contributi inviati tramite un token API o un assistente IA dichiarato. Indicare una fonte non cambia se i valori vengono pubblicati direttamente o sottoposti a revisione.
- **Stati in I miei contributi:** **Pubblicato direttamente** (*Non esaminato dalla moderazione*) è subito visibile nella biblioteca, ma la moderazione può esaminarlo, annullarlo o rimuovere la voce in seguito. **Annullato** indica che la moderazione ha annullato un contributo pubblicato direttamente (le modifiche successive di altri restano intatte); in quel caso ricevi una notifica. **In esame** attende una decisione e può essere ritirato fino ad allora. **Approvato**, **Parzialmente approvato** e **Respinto** mostrano la decisione della moderazione insieme all’eventuale feedback. **Ritirato**, **Chiuso** e **Unito** indicano proposte ritirate da te, chiuse automaticamente o unite a un’altra voce. Quando un contributo viene diviso, le due parti rimandano l’una all’altra.

**Livelli di contributo:**

- **Standard**: il livello predefinito per ogni account. Valgono le regole descritte sopra.
- **Affidabile**: assegnato solo manualmente dai moderatori; non esiste alcuna promozione automatica in base all’età dell’account, all’attività o al numero di contributi. Gli account **Affidabile** possono inoltre modificare direttamente valori non protetti, aggiungere tipi di coltivazione e rimuovere i propri valori sulle proprie voci non utilizzate. Valori protetti, rimozioni su voci usate, cambi di nome o identità, possibili duplicati e specie coltivate proposte restano in esame. Il livello **Affidabile** non conferisce mai diritti di moderazione e non abilita il pulsante **Modifica**.
- **Livelli limitati**: i moderatori possono richiedere l’esame preventivo per ogni contributo di un account (**Esame obbligatorio**) oppure bloccare i contributi alla biblioteca (**Contributi bloccati**). I tuoi progetti, le importazioni e le colture private non ne risentono.

**Per i moderatori:**

Nella pagina di moderazione (**Modera biblioteca delle colture**, solo nel browser — mai tramite token API), i moderatori gestiscono i contributi pubblicati direttamente e i livelli di contributo:

- **Pubblicati direttamente (elenco recente):** mostra i contributi pubblicati senza esame preventivo, filtrabili per stato, stato di lettura, tipo, coltura o varietà, persona che ha contribuito, intervallo di date e segnalazioni aperte. Contrassegnare le righe come **Visto** registra solo che un moderatore le ha guardate; non è un’approvazione né una verifica.
- **Annullare un contributo pubblicato direttamente:** **Annulla** apre prima un’anteprima. Per le modifiche, solo i gruppi di campi che mostrano ancora il valore contribuito tornano al valore e alla fonte precedenti; i gruppi modificati in seguito restano invariati e vengono mostrati come conflitti. Una nuova voce pubblicata direttamente può essere rimossa con **Rimuovi voce** (le colture di progetto collegate restano colture proprie), purché non ne dipendano versioni successive, varietà pubblicate o proposte abbinate in sospeso. Chi ha contribuito riceve una notifica.
- **Cambiare il livello di contributo:** tramite **Gestisci livello** su un contributo oppure nell’elenco **Livelli di contributo** sotto **Regole dei contributi** (che mostra tutti gli account con un livello diverso da **Standard**), apri la finestra **Livello di contributo** di un account. Scegli il nuovo livello, inserisci un **Motivo** oggettivo relativo ai contributi (visibile solo alla moderazione, senza dati privati) e conferma con **Salva livello**; **Sostituisci motivo** aggiorna solo la motivazione senza cambiare il livello. La modifica ha effetto dal contributo successivo. Non puoi cambiare il tuo stesso livello e modificare quello di un altro moderatore o amministratore richiede un amministratore della biblioteca. Le decisioni e i motivi sostituiti vengono eliminati al più tardi sei mesi dopo la sostituzione.
- **Interruttore di emergenza sotto Regole dei contributi:** l’interruttore **Pubblicazione diretta per gli account standard** consente di sospendere la pubblicazione diretta indicando un motivo (**Sospendi**). Da quel momento ogni contributo degli account standard attende l’esame; le voci già pubblicate restano online e gli account **Affidabile** e i moderatori continuano come di consueto. Usa **Riprendi** (anch’esso con un motivo) per riattivare la pubblicazione diretta.

## Importare ed esportare colture

**Importa/Esporta** scambia colture come foglio di calcolo. I dettagli sono in [Importazione ed esportazione](manual:import-and-export).
