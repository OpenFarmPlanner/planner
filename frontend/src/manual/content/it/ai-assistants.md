Con un assistente IA come Claude o ChatGPT lavori sul tuo progetto in linguaggio naturale: fai domande su colture e serie, ti fai proporre aiuole o gli fai creare serie pianificate. L’assistente si collega tramite il Model Context Protocol (MCP), uno standard aperto per questo tipo di collegamento. OpenFarmPlanner non esegue un proprio modello di IA; il modello appartiene all’assistente che colleghi.

## Cosa può fare un assistente

- **Leggere:** consultare e cercare colture, biblioteca delle colture, siti, appezzamenti, aiuole, stagioni, serie, attività, fornitori e sementi del tuo progetto.
- **Verificare:** proporre aiuole adatte con superficie libera e verificare rotazione colturale e periodi.
- **Modificare:** a seconda dei permessi, creare e modificare colture, riprendere voci della biblioteca delle colture e creare e modificare serie pianificate.

Un collegamento vale sempre per un solo progetto. Membri, inviti, impostazioni dell’account e amministrazione del progetto restano chiusi agli assistenti.

## Collegare

L’indirizzo del server si trova in **Impostazioni account → Accesso API** accanto a **URL del server MCP**, per esempio `https://openfarmplanner.org/api/mcp`.

1. Aggiungi nel tuo assistente un connettore personalizzato con questo indirizzo. In Claude Code basta questo comando:

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. L’assistente apre l’accesso a OpenFarmPlanner. Accedi, se non l’hai ancora fatto.
3. Scegli il **Progetto** e i **Permessi**. **Lettura** è preselezionato.
4. Conferma con **Consenti accesso**. **Rifiuta** annulla; in questo caso non viene trasferito alcun dato.

I programmi che non supportano questo accesso possono usare invece un token API, che crei nella stessa pagina.

## Permessi

| Permesso | Cosa può fare l’assistente |
| --- | --- |
| **Lettura** | Leggere i dati del progetto ed eseguire verifiche. Non può modificare nulla. |
| **Lettura e scrittura** | Inoltre creare e modificare colture, riprendere voci della biblioteca delle colture, importare colture e creare e modificare serie pianificate. |
| **Lettura, scrittura ed eliminazione** | Inoltre eliminare e ripristinare colture. |

Scegli il permesso più ridotto che basta per le tue domande. Per un permesso diverso, revoca il collegamento e collega di nuovo l’assistente.

### Serie

Con **Lettura e scrittura**, un assistente collegato può creare serie pianificate in stagioni esistenti, al massimo 50 alla volta. Prima vede gli stessi controlli che vedi tu durante la pianificazione: aiuole adatte con superficie libera, rotazione colturale e periodi. Se un’aiuola è troppo piena, non viene creato nulla; gli avvisi su rotazione o periodi non bloccano. Nelle serie pianificate può modificare aiuola, data di trapianto, date di raccolta previste, tipo di coltivazione, superficie e note, purché la serie non sia cambiata da quando l’ha letta; la superficie dell’aiuola viene sempre controllata. Le serie con lavori registrati, piante singole o una superficie disegnata le modifichi tu. Un assistente non crea stagioni, date effettive o cronologia e non elimina serie. Ogni chiamata compare nella **Cronologia delle versioni** come un’unica voce con il tuo nome e il collegamento (ad esempio «Di Martin tramite Claude») e lì puoi annullarla in un solo passaggio.

## Scollegare

In **Impostazioni account → Accesso API**, **Connessioni MCP (OAuth)** elenca ogni collegamento con il suo progetto e il suo permesso. **Revoca** termina subito un collegamento; dopo, l’assistente non può più accedere al progetto. Se vieni rimosso da un progetto, i tuoi collegamenti a quel progetto terminano automaticamente.

## Protezione dei dati

I dati del progetto selezionato vengono trasferiti all’assistente collegato e al suo fornitore nei limiti del permesso concesso. Gli indirizzi e-mail degli altri membri del progetto non ne fanno parte: i membri compaiono solo con il loro nome. Il fornitore tratta i dati secondo la propria informativa sulla privacy; i dettagli sono nella nostra informativa sulla privacy.

## Domande di esempio

- «Quali colture si trovano su quali aiuole nella stagione 2027?»
- «Quali aiuole hanno ancora spazio per 200 piantine di lattuga a maggio?»
- «Verifica la rotazione se metto le patate sull’aiuola 3.»
- «Nella biblioteca delle colture c’è la barbabietola? Riprendila nel mio progetto.»
- «Crea tre serie di ravanelli a due settimane di distanza nella stagione 2027.»

## Dettagli tecnici

La [documentazione tecnica MCP](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) descrive gli endpoint, l’accesso e tutti gli strumenti.
