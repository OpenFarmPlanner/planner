Una serie stabilisce quale coltura cresce in quale aiuola e quando. Pianifichi in tre viste di **Pianificazione colturale**: **Tabella**, **Calendario** e [Grafica](manual:graphic). Mostrano le serie della stagione attiva.

## Creare una serie

1. Apri **Pianificazione colturale → Tabella** e aggiungi una riga con l’icona più.
2. Scegli coltura e varietà.
3. Scegli il **tipo di coltivazione**: **Semina diretta**, **Trapianto di piantine autoprodotte** o **Trapianto di piantine acquistate**.
4. Inserisci la data di trapianto (per la semina diretta, la data di semina) e scegli l’aiuola.
5. Inserisci la superficie usata o il numero di piante. L’altro valore viene calcolato dalle distanze.

Su una coltura, **Aggiungi serie** apre la nuova serie con quella coltura. Senza una stagione, sui dispositivi touch il pulsante fa prima creare la prima stagione.

Con il clic destro duplichi una serie, ad esempio per una semina scalare. Il campo di ricerca e **Filtra** ritrovano ogni voce. Le vocali tedesche con dieresi si trovano anche come ae, oe, ue («Moehre» trova «Möhre»).

Sul telefono, il modulo di una nuova serie preseleziona il **tipo di coltivazione** insieme alla coltura. Il tipo che scegli tu resta quando cambi coltura, se la nuova coltura lo offre. Come nella tabella, il modulo offre solo i tipi di coltivazione della coltura; il tipo salvato di una serie resta, anche se la coltura non lo offre più, finché non lo cambi.

Ogni serie ha il proprio **Tipo di pianificazione**, inizialmente quello della sua coltura. Mostra la colonna **Tipo di pianificazione** da **Colonne** per modificarlo o filtrare; sul telefono lo scegli nel modulo della serie. Puoi modificarlo solo nella stagione in cui è stata creata la serie e finché non sono registrati raccolti. Quando scegli una coltura, la riga mostra il suo tipo di pianificazione; quello che scegli tu resta finché non cambi coltura.

Se la coltura offre [metodi di coltivazione](manual:crops), scegline uno in **Tipo di coltivazione**, nella tabella o nel modulo della serie, ad esempio «Semina diretta · Cipolla da seme». La serie usa allora il tipo di coltivazione, le durate, le distanze e i periodi stagionali del metodo; le date calcolate vengono ricalcolate, le date di raccolta inserite restano. Una voce «senza metodo» usa i valori della coltura. Se passi a una coltura che non ha il metodo, questo viene rimosso.

Se in una riga cambi la coltura, il tipo di coltivazione o il metodo di coltivazione, la data di semina, l’inizio e la fine della raccolta e il numero di piante o la superficie si aggiornano subito. Tra superficie e numero di piante resta l’ultimo valore inserito e l’altro viene calcolato; le celle ricalcolate sono evidenziate. Ciò che non si può calcolare senza distanza o durata resta vuoto. **Esc** ripristina tutti i valori. Il modulo della serie calcola allo stesso modo.

## Cambiare aiuola

Anche una serie posizionata in un’aiuola nella vista grafica può essere spostata in un’altra aiuola nella tabella o nel modulo. Se il posizionamento, invariato, sta nella stessa posizione della nuova aiuola ed è libero lì per il periodo, la segue. Se l’aiuola è troppo piccola, non ha lunghezza e larghezza o la posizione è occupata, una finestra di dialogo indica il motivo. **Sposta senza posizionamento** cambia l’aiuola e rimuove solo il posizionamento; superficie, file e numero di piante restano, e la superficie dell’aiuola viene controllata come sempre. Nulla viene spostato, ruotato o ridimensionato automaticamente. Le piante singole e le superfici disegnate direttamente su appezzamenti o sedi si modificano nella [vista grafica](manual:graphic).

## Date

- La data di semina, quella di trapianto e l’inizio della raccolta sono collegati: se ne cambi uno, gli altri seguono.
- Con piantine autoprodotte ha la precedenza un inizio del vivaio indicato espressamente. Altrimenti la data di semina deriva dalla data di trapianto e dalla durata in vivaio.
- Una semina diretta ha una sola data, quella di semina. È indicata in **Semina**, mentre **Trapianto** mostra «—». Se è visibile solo una delle due colonne, è quella a mostrare la data. Il modulo ha solo il campo della data di semina.
- Se la raccolta deve iniziare in un giorno preciso, inseriscilo in **Inizio della raccolta**, nella tabella o nel modulo della serie. La data di trapianto deriva dalla durata della coltura e, con piantine autoprodotte, quella di semina dalla durata in vivaio. La fine della raccolta viene calcolata. L’inizio della raccolta è bloccato se manca la durata della coltura, se l’inizio della raccolta è fisso o se vivaio, semina o trapianto sono già registrati. Se l’inizio della raccolta è fisso e la fine della raccolta no, la fine della raccolta segue l’inizio fisso più la durata della raccolta. Per le colture permanenti valgono i mesi di raccolta annuali. Le date di raccolta fisse hanno un lucchetto nella tabella e in **Dettagli della serie** e non si spostano quando cambi la data di trapianto. **Ricalcola** sulla cella bloccata (inizio o fine della raccolta), o all’inizio della raccolta nel modulo sul telefono, libera la data; nella tabella **Annulla operazione** la ripristina, nel modulo la modifica vale solo con **Salva**. Puoi modificare o rimuovere le date anche in **Dettagli della serie**, alla voce **Modifica date di raccolta**.
- La serie usa la durata della coltura del suo tipo di coltivazione. Le piantine acquistate contano come trapianto. Se la coltura ha una durata solo per l’altro tipo di coltivazione, il calcolo usa quella e una nota all’inizio della raccolta indica quella mancante. Nella tabella la data ha allora una sottolineatura punteggiata. Se inserisci la durata mancante nella [coltura](manual:crops), le date delle serie esistenti si adeguano e la nota scompare. Le date di raccolta fisse restano.
- Le date di trapianto rientrano nella stagione attiva. Se la data prevista di trapianto o semina di una nuova serie appartiene a un’altra stagione esistente, o alla prossima che non hai ancora creato, ti viene proposto di salvarla lì (creando la stagione). Poi la vista passa a quella stagione. Con **Annulla** i dati inseriti restano aperti.
- Mentre inserisci una data di semina o di trapianto pianificata, il campo mostra il periodo consigliato, se la coltura ne ha uno. Con piantine autoprodotte, la semina mostra il periodo di vivaio e il trapianto quello di trapianto. L’avviso controlla entrambe le date.
- Se una data di semina o di trapianto cade fuori dai periodi stagionali applicabili della coltura (per l’ambiente di coltivazione dell’appezzamento, altrimenti quelli generali), compare un avviso arancione con il periodo consigliato. Con un metodo di coltivazione valgono i suoi periodi. Il salvataggio resta possibile senza ulteriori conferme.

## Superficie e numero di piante

Una superficie vuota o **max** usa la superficie ancora libera dell’aiuola. Se non resta nulla di libero, una finestra di dialogo lo segnala. Indica le serie che occupano l’aiuola, con le loro date. In una nuova riga della tabella, la scelta di un’aiuola propone la superficie libera con il numero di piante. La proposta segue aiuola e date finché non inserisci tu una superficie o un numero di piante.

Senza file, il numero di piante viene stimato dalla superficie e dalle distanze (≈). Se imposti le file nei dettagli, è il numero di file × piante per fila.

> Esempio: 3 file da 5 m con 25 cm di distanza sulla fila danno 3 × 20 = 60 piante.

Nell’editor delle file puoi anche inserire un totale fisso nel campo **Piante**, ad esempio per una partita di piantine acquistate. L’ultimo valore inserito resta sempre fisso e il campo calcolato porta il contrassegno **auto**. Inserendo un numero di piante si adatta prima la lunghezza della fila; modificando poi la lunghezza si adatta la distanza sulla fila (arrotondata per difetto perché entrino tutte le piante). Se in seguito cambi la distanza sulla fila o il numero di file, si adatta di nuovo la lunghezza; svuotando **Piante**, il numero torna a essere calcolato dalle file. La lunghezza delle file e la distanza sulla fila tornano allora agli ultimi valori inseriti da te, altrimenti a quelli presenti all’apertura dell’editor. Se avevi già inserito il numero di piante nella tabella, **Imposta file** lo mantiene e propone il numero minimo di file necessario. Se le file superano la lunghezza misurata dell’aiuola, un errore sul campo indica il massimo numero di piante che entrano. Mentre scrivi, un’indicazione sotto **Superficie occupata** riporta la superficie libera dell’aiuola se le file ne richiedono di più, e una sotto **Lunghezza della fila** riporta la lunghezza del lato dell’aiuola lungo cui corrono le file se sono più lunghe. Queste indicazioni non bloccano **Salva**. Se con la loro distanza così tante file non entrano affiancate nell’aiuola, o una fila è più corta della distanza sulla fila, l’editor avvisa; si può comunque salvare.

Quando modifichi il numero di file, la lunghezza o la distanza tra le file nei dettagli, il campo modificabile **Superficie occupata** segue la formula file × lunghezza × distanza tra le file (arrotondata, fino al massimo alla superficie misurata dell’aiuola). Se la fascia rimasta accanto alle file è più stretta di una distanza tra le file, quel lato dell’aiuola conta come pieno. La distanza sulla fila non influisce sulla superficie; senza una distanza tra le file nota la superficie resta invariata. Un valore inserito manualmente (nell’editor delle file o nella tabella) viene ricordato senza mostrare alcun avviso di scostamento finché numero di file, lunghezza o distanza tra le file non cambiano di nuovo. Nell’editor delle file una superficie calcolata porta il contrassegno **auto**. Svuotando il campo torna la superficie calcolata dalle file, che le segue di nuovo; senza una distanza tra le file nota torna la superficie precedente del piano. File e superficie vengono salvate insieme e un aumento viene verificato rispetto alla superficie libera dell’aiuola. I piani esistenti non cambiano mai da soli: se la superficie salvata di un piano con file precedente differisce da questa regola, un avviso neutro consente di adattarla con un clic senza cambiare file, distanze né numero di piante.

Mostra la colonna **Metri di aiuola** (**Piedi di aiuola** con unità statunitensi) da **Colonne**. Indica superficie ÷ larghezza dell’aiuola, cioè la lunghezza di un’aiuola usata per intero con questa superficie: non è la lunghezza occupata di un’aiuola usata in parte né la lunghezza totale delle file. Se inserisci i metri di aiuola, cambiano la superficie e il numero di piante. Vale la larghezza dell’aiuola alla data di trapianto; senza aiuola, la larghezza predefinita aiuola delle impostazioni progetto (≈). Se l’aiuola non ha una larghezza registrata, il campo resta vuoto. Lo stesso vale se la larghezza è registrata solo da una data successiva a quella di trapianto; il suggerimento indica quella data.

Anche la colonna di sola lettura **File** si mostra da **Colonne**. Indica il numero di file della serie. Senza file mostra «—» con una spiegazione. Le file si impostano nei dettagli o, per le serie posizionate, nella vista grafica.

Puoi anche mostrare la colonna di sola lettura **Raccolta attesa** da **Colonne**. Mostra la quantità calcolata nell’**Unità di raccolta predefinita** della coltura (pezzi o mazzi interi tramite il peso medio, grammi o once direttamente, altrimenti kg o lb) e si ordina per la quantità calcolata. Le colture non perenni mostrano l’intera piantagione anche senza date di raccolta; le perenni mostrano la proiezione della stagione attiva. Le modifiche a superficie, metri di aiuola, numero di piante, coltura o tipo di pianificazione aggiornano il valore al salvataggio della riga. Se mancano dati come resa prevista, unità di resa, superficie o numero di piante, non compare alcuna quantità e il suggerimento (raggiungibile da tastiera) indica il motivo. Lo stesso valore è visibile nei **dettagli della serie** su desktop e telefono.

## Date pianificate ed effettive

La tabella ha tre viste delle date:

- **Pianificate**: vedere e modificare le date pianificate. È la vista predefinita.
- **Effettive**: date effettive; i valori mancanti restano vuoti.
- **Effettive o pianificate**: la data effettiva o, se manca, quella pianificata; per le raccolte, la raccolta stimata in base alle date effettive.

In **Effettive** e **Effettive o pianificate** modifichi le date effettive. La tabella ricorda l’ultima vista in questo browser. Sullo smartphone registri le date effettive nella serie aperta. In **Pianificate** le celle data delle righe di storico importate restano vuote ma evidenziate: hanno solo date effettive, visibili in **Effettive** e **Effettive o pianificate**.

Se una coltura è già a dimora, aggiungi una riga in **Effettive** o **Effettive o pianificate** e inserisci la data effettiva di semina o di trapianto. La riga viene salvata senza data pianificata; le altre date effettive le registri dopo. Se la data cade in un’altra stagione, scegli la stagione. Le date effettive spostano calendario, occupazione e previsione di resa; le date pianificate restano invariate. Se mostrano un conflitto con altre serie, la riga viene salvata comunque e compare un avviso. Il vivaio da solo non occupa ancora superficie. Se in **Pianificate** inserisci una data pianificata precedente alla stagione e non futura, l’avviso di errore chiede se la coltura è già nell’aiuola. **Usa come data effettiva** trasforma la data in data effettiva e rimuove la data pianificata; la riga resta in modifica e viene salvata solo dopo. Per un piano di coltivazione salvato è un unico passaggio che puoi annullare. Sul telefono il modulo offre lo stesso pulsante.

Una data effettiva non può essere nel futuro. Se ne inserisci una, non viene salvato nulla. Per l’avvio in vivaio, la semina e il trapianto l’avviso di errore offre **Usa come data prevista**: la data diventa quella pianificata e la tabella passa a **Pianificate**, così anche le righe successive vengono pianificate; il salvataggio resta a te. Le date di raccolta non hanno questo pulsante, perché la raccolta prevista segue la data di trapianto. Anche i dettagli del piano di coltivazione e l’importazione rifiutano date effettive future.

Vale anche per le colture messe a dimora prima della tua prima stagione, per esempio una siepe di more del 2006: inserisci la vera data effettiva. La serie appartiene alla prima stagione, mantiene la sua data e non richiede nessuna stagione precedente; se la aggiungi in una stagione successiva, ti viene proposta la prima stagione. Il calendario e la Grafica la mostrano dall’inizio della stagione selezionata, e non genera attività né fabbisogno di sementi o piantine. Per le colture perenni, la data di fine coltivazione viene proposta dalla data effettiva di trapianto più la **Durata produttiva**, e l’età produttiva conta dal trapianto. Se quella data precede già la stagione, accanto alla coltura compare un’icona di avviso e la serie non occupa ancora la superficie. Se la coltura è ancora in campo, apri **Dettagli della serie** e inserisci la data prevista con **Modifica la data di fine coltivazione**. Nelle stagioni successive prosegue poi come le altre colture perenni.

## Rotazione colturale e aiuole adatte

Quando assegni un’aiuola viene verificata la rotazione colturale. Se la stessa famiglia botanica torna troppo presto nell’aiuola, compare un avviso. **Mostra aiuole adatte** elenca le aiuole libere nel periodo e compatibili con la rotazione. Le colture della stessa famiglia che crescono nell’aiuola nello stesso periodo non generano avvisi tra loro. Se una segue l’altra solo durante la fase di raccolta, la verifica resta attiva. Anche una coltura permanente viene verificata, una sola volta, al momento dell’impianto. Una coltura successiva della stessa famiglia conta l’intervallo di rotazione dall’anno della data di fine coltivazione della coltura permanente.

## Calendario colturale

**Pianificazione colturale → Calendario** mostra le tue serie su una linea del tempo. Ti aiuta a vedere occupazione, fasi di vivaio, periodi di raccolta e sovrapposizioni.

- Passa dalla vista di occupazione a quella del vivaio.
- La vista del vivaio mostra i trapianti di piantine autoprodotte; le semine dirette e le piantine acquistate non hanno una fase di vivaio. Se a una serie manca la data di trapianto pianificata o la durata in vivaio, una riga sopra il calendario indica il numero e il motivo, ad esempio «3 serie non sono mostrate: 2 senza data di trapianto pianificata, 1 senza durata in vivaio». Seleziona un motivo per arrivare alla serie o alla coltura; se sono più di una, scegli prima da un elenco. Una data effettiva da sola non basta.
- Passa il puntatore su una voce per vederne i dettagli.
- **Sposta periodo** trascina una serie a sinistra o a destra. Tutte le fasi si spostano insieme.
- Se la superficie libera dell’aiuola non basta nel nuovo periodo, il calendario contorna la barra in rosso e indica quanta superficie manca. Quando la rilasci, **Usa superficie rimanente** salva insieme il nuovo periodo e la superficie ridotta; **Annulla** lascia la serie invariata. Se non c’è superficie libera, se la superficie deriva da file, dalla Grafica o da piante singole, oppure se sono già registrate date, raccolte o perdite, puoi solo annullare.
- Se una barra inizia con una data effettiva, una linea tratteggiata indica un inizio pianificato diverso. Se l’inizio effettivo è successivo, un contorno tratteggiato va dall’inizio pianificato alla barra. Il suggerimento della barra indica la differenza in giorni. Questa barra non si sposta nel calendario: modifica la data effettiva nella tabella.

## Note e foto

L’icona delle note di una riga conserva osservazioni, foto e allegati direttamente sulla serie. Se elimini una foto, **Annulla operazione** nel messaggio la recupera subito.

## Registrare direttamente raccolte e perdite

Dal menu azioni di una riga salvata (clic destro o menu a tre punti) e dal menu delle schede su mobile, **Registra raccolta** e **Registra perdita** aprono direttamente la finestra di registrazione senza passare dai dettagli della serie. Coltura, assegnazione e data della stagione sono precompilate; le registrazioni esistenti si modificano nei dettagli o in **Raccolte**.
