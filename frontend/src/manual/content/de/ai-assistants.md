Mit einem KI-Assistenten wie Claude oder ChatGPT arbeitest du in normaler Sprache mit deinem Projekt: Du fragst nach Kulturen und Anbauplänen, lässt dir Beete vorschlagen oder geplante Anbaupläne anlegen. Der Assistent verbindet sich über das Model Context Protocol (MCP), einen offenen Standard für solche Verbindungen. OpenFarmPlanner betreibt dabei kein eigenes KI-Modell; das Modell gehört zum Assistenten, den du verbindest.

## Was ein Assistent kann

- **Lesen:** Kulturen, Kulturbibliothek, Standorte, Parzellen, Beete, Saisonen, Anbaupläne, Aufgaben, Lieferanten und Saatgut deines Projekts abrufen und durchsuchen.
- **Prüfen:** passende Beete mit freier Fläche vorschlagen sowie Fruchtfolge und Zeitfenster prüfen.
- **Ändern:** je nach Berechtigung Kulturen anlegen und bearbeiten, Einträge aus der Kulturbibliothek übernehmen sowie geplante Anbaupläne anlegen und ändern.

Eine Verbindung gilt für die Projekte, die du auswählst, jedes mit eigener Berechtigung. Hast du mehrere Projekte verbunden, nennt der Assistent bei jeder Anfrage das Projekt; welche verbunden sind, kann er abfragen. Die Projekteinstellungen (Region, Währung, Standardmaße der Beete, Saisonmuster und Regeln für Folgesätze) kann er lesen, aber nicht ändern. Mitglieder, Einladungen, Kontoeinstellungen und die Projektverwaltung bleiben für Assistenten gesperrt.

## Verbinden

Die Adresse des Servers steht unter **Kontoeinstellungen → API-Zugriff** bei **MCP-Server-URL**, zum Beispiel `https://openfarmplanner.org/api/mcp`.

1. Füge in deinem Assistenten einen eigenen Connector mit dieser Adresse hinzu. In Claude Code genügt dieser Befehl:

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. Der Assistent öffnet die Anmeldung von OpenFarmPlanner. Melde dich an, falls du es noch nicht bist.
3. Wähle unter **Projekte auswählen** die Projekte und für jedes Projekt die **Berechtigungen**. Vorausgewählt ist **Lesen**; hast du nur ein Projekt, ist es bereits ausgewählt. Mit **Neue Projekte, die ich erstelle, automatisch hinzufügen** kommen Projekte, die du später anlegst, mit **Lesen** dazu; Projekte, zu denen du eingeladen wirst, nicht.
4. Bestätige mit **Zugriff erlauben**. Mit **Ablehnen** brichst du ab; dann werden keine Daten übertragen.

Programme ohne diese Anmeldung können stattdessen ein API-Token verwenden, das du auf derselben Seite erstellst.

## Berechtigungen

| Berechtigung | Was der Assistent darf |
| --- | --- |
| **Lesen** | Die Daten des Projekts lesen und Prüfungen ausführen. Er kann nichts ändern. |
| **Lesen und schreiben** | Zusätzlich Kulturen anlegen und bearbeiten, Einträge aus der Kulturbibliothek übernehmen, Kulturen importieren sowie geplante Anbaupläne anlegen und ändern. |
| **Lesen, schreiben und löschen** | Zusätzlich Kulturen löschen und wiederherstellen. |

Wähle die kleinste Berechtigung, die für deine Fragen reicht. Projekte und Berechtigungen kannst du später ändern, ohne den Assistenten neu zu verbinden (siehe unten).

### Anbaupläne

Mit **Lesen und schreiben** kann ein verbundener Assistent geplante Anbaupläne in bestehenden Saisonen anlegen, höchstens 50 auf einmal. Vorher sieht er dieselben Prüfungen wie du beim Planen: passende Beete mit freier Fläche, Fruchtfolge und Zeitfenster. Ist ein Beet zu voll, wird nichts angelegt; Hinweise zu Fruchtfolge oder Zeitfenster blockieren nicht. Bei geplanten Anbauplänen kann er Beet, Pflanzdatum, geplante Erntedaten, Anbauart, Anbauverfahren, Fläche und Notizen ändern, wenn der Anbauplan seit dem Lesen unverändert ist; die Beetfläche wird dabei immer geprüft. Anbaupläne mit erfassten Arbeiten, Einzelpflanzen oder gezeichneter Fläche änderst du selbst. Saisonen, Ist-Daten und Historie legt ein Assistent nicht an, und Anbaupläne löscht er nicht. Jeder Aufruf erscheint im **Versionsverlauf** als ein Eintrag mit deinem Namen und der Verbindung (z. B. „Von Martin über Claude“) und lässt sich dort in einem Schritt rückgängig machen.

### Moderationswarteschlange

Moderierst du die Kulturbibliothek, bietet dir das Verbinden zusätzlich **Moderationswarteschlange lesen** an. Der Schalter ist aus und gilt für die ganze Verbindung, unabhängig von der Berechtigung der Projekte. Der Assistent kann dann offene Beiträge für eine fachliche Prüfung auflisten und öffnen: vorgeschlagene und aktuelle Werte, Quellen, mögliche Dubletten und frühere Entscheidungen. Annehmen, ablehnen oder zusammenführen kann er nichts; das entscheidest du in der App. Namen und Vertrauensstufen von Beitragenden und Moderierenden werden nicht übertragen, Notizen ebenso wenig: Beitragende erscheinen nur als „contributor_1“, „contributor_2“ usw. zusammen mit ihrer ausdrücklichen Spracheinstellung (oder leer, wenn keine gespeichert ist), und gibt es eine Notiz, verweist der Assistent dich auf die App. In **Verbindung bearbeiten** schaltest du den Zugriff ein oder aus; er endet, sobald du nicht mehr moderierst.

Mit dem Zugriff auf die Warteschlange kannst du zusätzlich **Entscheidungsvorschläge eintragen** einschalten (auch in **Verbindung bearbeiten**; schaltest du den Zugriff auf die Warteschlange aus, endet auch dieser). Der Assistent darf dann zu einem offenen Beitrag einen Vorschlag hinterlegen: Annehmen, Ablehnen oder Unklar, mit kurzer Begründung und optional Quellen, einer Entscheidung pro Feldgruppe und einem Entwurf der Rückmeldung. Lässt ein Annahmevorschlag mindestens eine Feldgruppe aus, zeigt die App ihn als **KI-Vorschlag: Teilweise annehmen**; beim gesammelten Annehmen sind aktuelle Teilannahmen, Ablehnungen und unklare Vorschläge zunächst abgewählt. Ein neuer Vorschlag ersetzt den bisherigen. Der Vorschlag ändert nichts am Beitrag und löst keine Benachrichtigung aus; die einreichende Person sieht ihn nie. Annehmen und ablehnen kannst nur du in der App. Übernimmst du mit **KI-Vorschlag übernehmen** einen Ablehnungsvorschlag, werden alle einzeln ablehnbaren Feldgruppen auf **Nicht übernehmen** gesetzt und **Ablehnen** wird hervorgehoben; änderst du eine Feldgruppe wieder auf **Übernehmen**, gilt wieder die gewohnte Darstellung. Entscheidest du dich nach dem Übernehmen gegen den Vorschlag und ist der Entwurf der Rückmeldung unverändert, fragt die App vorher nach (**Rückmeldung bearbeiten** oder **Trotzdem senden**). Wurde der Vorschlag inzwischen erneuert, zeigt der erste Klick die neue Fassung mit einem Hinweis, und erst der zweite Klick übernimmt sie. Nach einer einzelnen ganzen oder teilweisen Freigabe im Browser (nicht bei Sammelbestätigungen, bestätigten Änderungspaketen, Versionswiederherstellungen oder Kulturartkorrekturen) kannst du die Entscheidung 12 Sekunden lang mit **Rückgängig** zurücknehmen; die Benachrichtigung wird so lange zurückgehalten, und eine zurückgenommene Freigabe fließt nicht in die Vorschlagsstatistik ein.

### Änderungen an der Kulturbibliothek vorbereiten (API-Token)

Moderierst du die Kulturbibliothek, kannst du beim Erstellen eines API-Tokens mit **Lesen und schreiben** oder mehr **Änderungen an der Kulturbibliothek vorbereiten** einschalten. Ein solches Token braucht ein Ablaufdatum in höchstens 365 Tagen (90 Tage sind vorausgewählt); es gilt bis zum Ende dieses Tages, und sieben Tage vor dem Ablauf erinnert dich eine Benachrichtigung in der App. Ein Werkzeug kann damit Bibliothekseinträge bearbeiten, die Kulturart eines Eintrags korrigieren und seine **Versionen** lesen. Live geht dabei nichts: Alle Änderungen eines Tokens landen gesammelt als Paket oben unter **Beiträge zur Kulturbibliothek**, und Antworten an das Werkzeug sagen, dass die Änderung auf Bestätigung wartet. Jede Person, die moderiert, auch du selbst, öffnet das Paket mit **Alle prüfen**, sieht alte und neue Werte mit ihren Quellen, kann einzelne Änderungen abwählen und übernimmt den Rest mit **Alle bestätigen**. Änderungen mit Konflikt, veraltete Änderungen, geschützte, geprüfte oder kuratierte Werte und offene Rückfragen bleiben mit Grund im Paket und entscheidest du einzeln. Mit **Verwerfen** ziehst du die übrigen Änderungen deines eigenen Pakets zurück. Unter **Versionen** siehst du, über welches Token, von wem vorbereitet und von wem bestätigt eine Änderung kam. Gib das Token nur Werkzeugen, denen du vertraust; es wirkt nicht mehr, sobald du nicht mehr moderierst.

Mit einem solchen Token kann ein Werkzeug auch **Kulturart-Änderungen** als Entwurf anlegen und bearbeiten, ihre Einträge zuordnen und die Vorschau lesen; die Namen anderer Projekte sieht es darin nicht. **Ausführen**, **Rückgängig machen** und **Entwurf verwerfen** bleiben in der App.

## Verbindung trennen

Unter **Kontoeinstellungen → API-Zugriff** siehst du bei **MCP-Verbindungen (OAuth)** jede Verbindung mit ihren Projekten und Berechtigungen. **Bearbeiten** öffnet **Verbindung bearbeiten**: Dort änderst du Projekte, Berechtigungen und die automatische Übernahme neuer Projekte; **Speichern** gilt ab der nächsten Anfrage des Assistenten. Gibst du mehr frei als bisher, siehst du denselben Hinweis zur Datenübertragung wie beim Verbinden. **Widerrufen** beendet eine Verbindung sofort; der Assistent kann danach auf keines ihrer Projekte mehr zugreifen. Wirst du aus einem Projekt entfernt oder verlässt du es, endet der Zugriff auf dieses Projekt automatisch; die anderen Projekte der Verbindung bleiben verbunden.

## Datenschutz

Daten der gewählten Projekte werden im Umfang der jeweils freigegebenen Berechtigung an den verbundenen Assistenten und seinen Anbieter übertragen. Die E-Mail-Adressen anderer Projektmitglieder gehören nicht dazu: Mitglieder erscheinen dort nur mit ihrem Namen. Der Anbieter verarbeitet die Daten nach seinen eigenen Datenschutzbestimmungen; Einzelheiten stehen in unserer Datenschutzerklärung.

## Beispielfragen

- „Welche Kulturen stehen in der Saison 2027 auf welchen Beeten?“
- „Welche Beete haben im Mai noch Platz für 200 Salatpflanzen?“
- „Prüfe die Fruchtfolge, wenn ich Kartoffeln auf Beet 3 setze.“
- „Gibt es Rote Bete in der Kulturbibliothek? Übernimm sie in mein Projekt.“
- „Lege in der Saison 2027 drei Sätze Radieschen im Abstand von zwei Wochen an.“

## Technische Details

Endpunkte, Anmeldung und alle Werkzeuge beschreibt die [technische MCP-Dokumentation](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md).
