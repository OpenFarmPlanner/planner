Se finora la tua azienda ha pianificato con fogli di calcolo, non devi reinserire tutto a mano. Con l’esempio di **Orto Bachwiese**, questo capitolo mostra cosa preparare prima, in quale ordine importare e in cosa differiscono i tre flussi di importazione. Le istruzioni passo per passo sono in [Importazione ed esportazione](manual:import-and-export).

## Cosa raccogliere prima del passaggio

Prima della prima importazione, Hanna raccoglie tre elementi dai fogli di calcolo di Orto Bachwiese:

- **Elenco superfici:** siti, parcelle e aiuole con larghezza, lunghezza e ambiente di coltivazione (pieno campo, tunnel, serra).
- **Elenco colture:** colture e varietà con sesti d’impianto, durata colturale, durata di vivaio e rese attese.
- **Stagioni precedenti:** vecchi piani colturali (almeno degli ultimi uno-tre anni) così che i controlli di rotazione e il confronto stagionale funzionino subito.

## L’ordine corretto

Importa sempre i dati in quest’ordine:

1. **Prima le superfici coltivate:** aiuole e parcelle devono esistere prima che le serie vi facciano riferimento. Vedi [Superfici coltivate](manual:growing-areas).
2. **Poi le colture:** importa le colture comuni dalla [Biblioteca delle colture](manual:crops#biblioteca-delle-colture) o carica il tuo foglio da **Le mie colture → Importa/Esporta**.
3. **Infine i piani colturali — dalla stagione più vecchia alla più recente:** parti dalla stagione più vecchia (per Orto Bachwiese: prima 2024, poi 2025, poi la stagione attuale) oppure usa un solo file con la colonna stagione. Così la rotazione riconosce subito le famiglie degli anni precedenti.

## Come differiscono le tre importazioni

Tutti e tre gli ambiti offrono modelli scaricabili e un’anteprima prima del salvataggio, ma gestiscono conflitti, duplicati e annullamento in modo volutamente diverso:

- **Superfici coltivate ([Esportare e importare superfici coltivate](manual:import-and-export#esportare-e-importare-superfici-coltivate)):** supporta ODS, XLSX, CSV e JSON; siti, parcelle e aiuole possono stare in qualsiasi ordine e le condizioni vuote restano ereditate. L’anteprima mostra progetto di destinazione, stagione effettiva, nuove superfici, righe invariate saltate ed eventuali conflitti o errori. Le superfici esistenti con differenze vengono segnalate come conflitto e non sovrascritte. Un’importazione confermata si annulla in un solo passaggio dalla **Cronologia delle versioni**.
- **Colture ([Importare colture](manual:import-and-export#importare-colture)):** supporta ODS, XLSX, CSV (`.csv` o `.zip`) e JSON. L’anteprima mostra come ogni valore è stato riconosciuto; confermi con **Avvia importazione**. Le righe duplicate con stesso nome e varietà vengono saltate (conta solo la prima riga). A differenza di superfici e piani colturali, non esiste un annullamento cumulativo in un solo passaggio; puoi modificare o eliminare singole colture o consultare la [Cronologia delle versioni](manual:projects-and-seasons#cronologia-delle-versioni).
- **Piani colturali ([Esportare e importare piani di coltivazione](manual:import-and-export#esportare-e-importare-piani-di-coltivazione)):** supporta ODS, XLSX, CSV e JSON con intestazioni riconosciute in tutte le lingue supportate. Senza colonna stagione tutte le righe finiscono nella stagione attiva; con colonna stagione vengono raggruppate per stagione e le stagioni mancanti vengono create solo dopo conferma esplicita. Colture e aiuole sconosciute o ambigue si risolvono nell’anteprima per valore sorgente (abbina o salta); gli errori bloccano solo la singola riga. Le righe passate (stagioni concluse o sole date effettive) entrano come storico **senza attività aperte** né **fabbisogno di sementi o piantine**. I duplicati (stessa stagione, coltura, aiuola e data di semina/trapianto) vengono saltati. Un’importazione confermata si annulla in un solo passaggio dalla **Cronologia delle versioni**, incluse le nuove stagioni create.

## Insidie comuni

- **Nomi incoerenti:** uniforma prima grafie come «Carota» e «Carote» oppure «Aiuola 1» e «A1», oppure abbinale con attenzione nell’anteprima dei piani colturali.
- **Larghezze delle aiuole mancanti:** senza larghezza registrata la colonna **Metri di aiuola** resta vuota; inserisci le larghezze già nell’importazione delle superfici.
- **Stagione corrente importata prima dello storico:** importa anche gli anni passati, altrimenti [Rotazione colturale e aiuole adatte](manual:planting-plans#rotazione-colturale-e-aiuole-adatte) non rileva le famiglie recenti.
- **Anni passati caricati come piano attivo:** importa gli anni conclusi nella loro stagione passata o con date effettive per evitare vecchie attività aperte o fabbisogni d’acquisto.
- **Saltare l’anteprima:** controlla sempre conflitti, righe saltate e nuove stagioni prima di confermare.
