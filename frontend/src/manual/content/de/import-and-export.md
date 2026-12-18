Deine Daten gehören dir. Du kannst sie jederzeit als Tabelle herunterladen und Kulturen aus Tabellen importieren.

## Tabellen exportieren

Die meisten Seiten haben neben der Tabelle die Schaltfläche **Tabelle exportieren**:

1. Wähle **Tabelle exportieren**.
2. Wähle den Umfang: **Aktuelle Ansicht (gefiltert)** oder **Alle Datensätze dieser Tabelle**.
3. Wähle das Format: OpenDocument (.ods), Excel (.xlsx) oder CSV.

Exportieren kannst du unter anderem Anbaupläne, Anbauflächen, Standorte, Kulturen, Ernten, Aufgaben, Lieferanten sowie Saatgut- und Jungpflanzenbedarf. Spaltenköpfe und Datumsangaben folgen der Sprache der App. Die Datei beginnt mit dem Projektnamen und endet mit dem Exportdatum.

## Anbauflächen exportieren und importieren

Auf der Seite **Anbauflächen** kannst du Standorte, Parzellen und Beete als **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** oder **JSON** exportieren und auch wieder importieren:

1. Wähle neben der Tabelle (oder im mobilen Arbeitsbereichsmenü) **Anbauflächen importieren**.
2. Lade bei Bedarf eine Vorlage mit Beispielen herunter (**ODS**, **XLSX**, **CSV** oder **JSON**) und passe sie in LibreOffice, Excel oder einem Texteditor an.
3. Wähle die Datei aus. Standorte, Parzellen und Beete dürfen in beliebiger Reihenfolge stehen; leere Standortbedingungen bleiben vererbt statt überschrieben.
4. Die Vorschau zeigt Zielprojekt, wirksame Saison, neue Flächen, unverändert übersprungene Einträge sowie eventuelle Konflikte oder Fehler. Bestätige anschließend mit **Importieren**.

Bestehende unveränderte Flächen werden übersprungen; abweichende bestehende Flächen werden als Konflikt gemeldet und nicht überschrieben. Ein abgeschlossener Import lässt sich über den **Versionsverlauf** als einzelner Schritt rückgängig machen.

Ein neues Projekt bringt einen leeren Standort mit, der nach dem Projekt benannt ist. Bringt deine Datei eigene Standorte mit und hast du diesen Standort noch nie benutzt, zeigt die Vorschau ein Häkchen (standardmäßig gesetzt): „Der leere Standort ‚…‘ wird durch die Standorte aus der Datei ersetzt.“ Ohne Häkchen bleibt der Standort erhalten. Das Ersetzen gehört zum Import und wird mit ihm zusammen rückgängig gemacht.

## Anbaupläne exportieren und importieren

Auf der Seite **Anbauplanung** kannst du Anbaupläne der aktuellen Ansicht, der gesamten Saison oder aller Saisonen als **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** oder **JSON** exportieren und auch wieder importieren:

1. Wähle neben der Tabelle **Anbaupläne importieren** (oder auf der leeren Seite direkt die Import-Schaltfläche).
2. Lade bei Bedarf eine Vorlage mit Beispielen herunter (**ODS**, **XLSX**, **CSV** oder **JSON**) und fülle sie in LibreOffice, Excel oder einem Texteditor aus. Spaltenköpfe werden in allen unterstützten Sprachen erkannt.
3. Wähle die Datei aus. Ohne Saisonangabe landen alle Zeilen in der aktiven Saison. Für mehrere Saisonen auf einmal nutzt du eine **Saison**-Spalte oder ein Tabellenblatt pro Saison (siehe unten). Noch fehlende Saisonen legt OpenFarmPlanner erst nach ausdrücklicher Bestätigung an. Importiere die **älteste Saison zuerst**.
4. Unbekannte oder mehrdeutige Kulturen und Beete löst du direkt in der Vorschau auf (Ziel wählen oder Zeilen überspringen); jede Wahl gilt für alle Zeilen mit demselben Quellwert. Fehler blockieren nur die jeweilige Zeile.

### Was die Datei braucht

- **Pro Zeile:** ein Beet (oder **Beet-ID**), eine Kultur (oder **Kultur-ID**) und mindestens ein Saat-/Pflanzdatum, geplant (**Geplantes Saat-/Pflanzdatum**) oder tatsächlich (**Tatsächliches Saat-/Pflanzdatum**). Standort, Parzelle, Sorte, Anbauart, Fläche, Beetanteil, Erntedaten und Notizen sind optional.
- **Mehrere Saisonen, Variante 1:** eine **Saison**-Spalte mit der Saison in jeder Zeile.
- **Mehrere Saisonen, Variante 2:** in einer ODS- oder XLSX-Datei ein Tabellenblatt pro Saison, benannt nach der Saison, zum Beispiel `2025` oder `2025/26`. Der Blattname zählt nur, wenn die Datei keine Saisonspalte hat; Blätter mit anderem Namen landen in der aktiven Saison.
- **Saisonformat:** das Jahr (`2025`), die Bezeichnung einer vorhandenen Saison oder, bei Saisonen über den Jahreswechsel, `2025/26`, `2025-2026` oder `25/26`.
- **Datumsformat:** `2025-05-10`, `10.05.2025`, `10/05/2025` (Tag zuerst) oder echte Datumszellen. Anderer Datumstext wird als Zeilenfehler gemeldet.

### Welche Zeilen zur Historie werden

OpenFarmPlanner entscheidet das automatisch pro Zeile; eine Einstellung pro Saison oder Zeile gibt es nicht. Eine Zeile wird als Historie importiert, wenn mindestens eine dieser Bedingungen zutrifft:

1. Ihre Saison ist bereits vorbei.
2. Sie enthält nur Ist-Daten, ohne geplantes Saat-/Pflanzdatum.
3. Saat-/Pflanzdatum und Ernteende liegen beide in der Vergangenheit. Fehlt das Ernteende in der Datei, wird es aus Kultur- und Erntedauer der Kultur geschätzt.

Historie-Zeilen erzeugen **keine offenen Aufgaben** und **keinen Saatgut- oder Jungpflanzenbedarf**; Fruchtfolge- und Kapazitätshinweise bleiben dort rein informativ. Ihre geplanten Daten werden als **Ist-Daten** gespeichert (Aussaat, Pflanzung und Ernte) und gelten nicht mehr als Plandaten. In der Anbauplan-Tabelle siehst du sie deshalb in den Datumsansichten **Tatsächlich** und **Plan mit Ist**. In **Geplant** bleiben die Datumszellen solcher Zeilen leer, aber markiert; fahre mit der Maus darüber, fokussiere die Zelle oder halte sie gedrückt, um den erfassten Ist-Termin zu sehen. Auf dem Handy zeigt die Karte den Ist-Termin direkt. Die Importvorschau nennt diese Ansichten in ihrem Hinweis.

**Kulturen von vor der ersten Saison:** Eine Zeile nur mit Ist-Daten, deren Ist-Aussaat- oder Ist-Pflanztermin vor deiner ersten Saison liegt, wird der ersten Saison zugeordnet und behält ihren Termin. Als erste Saison zählt auch eine Saison, die derselbe Import anlegt; eine frühere Saison wird dafür nicht angelegt. Die Vorschau nennt die Saison und den Grund. Ist bei einer mehrjährigen Kultur die übliche Standzeit schon abgelaufen, sagt die Vorschau das ebenfalls; steht die Kultur noch, trag nach dem Import in den **Anbauplan-Details** ihr Räumungsdatum ein. Das Ergebnis entspricht einem Anbauplan, den du in der Tabelle mit seinem Ist-Termin anlegst. Zeilen mit einem geplanten Termin außerhalb ihrer Saison bleiben Fehler.

Doppelte Einträge (gleiche Saison, Kultur, Beet und Pflanz-/Saatdatum) werden übersprungen. Ein bestätigter Import lässt sich über den **Versionsverlauf** in einem Schritt rückgängig machen – einschließlich der dabei neu angelegten Saisonen.

## Kulturen exportieren

Unter **Kulturen → Import/Export** exportierst du die aktuelle Kultur oder alle Kulturen:

- **Excel**, **OpenDocument** oder **CSV (.zip)** für die Bearbeitung in einer Tabellenkalkulation.
- **JSON** für den verlustfreien Austausch von Kulturdaten zwischen Projekten.

## Kulturen importieren

1. Öffne **Kulturen → Import/Export** und wähle **Aus Datei importieren**.
2. Lade bei Bedarf die Vorlage herunter, ersetze die Beispielzeilen und fülle sie in LibreOffice, Excel oder einer anderen Tabellenkalkulation aus.
3. Wähle die Datei. Unterstützt werden OpenDocument (.ods), Excel (.xlsx), CSV (.csv oder .zip) und JSON.
4. In der Vorschau siehst du, wie jeder Wert erkannt wurde. Starte dann den Import mit **Import starten**.

Doppelte Zeilen mit gleichem Namen und gleicher Sorte werden übersprungen; nur die erste Zeile zählt.

## Alle deine Daten herunterladen

Unter **Kontoeinstellungen → Datenschutz & Datenexport** lädst du mit **Meine Daten herunterladen** eine Kopie deiner Konto-, Projekt- und Kulturbibliotheksdaten als JSON-Datei herunter.

## Programmierschnittstelle

OpenFarmPlanner hat eine dokumentierte API. Einen eigenen Zugangsschlüssel für Skripte, Automatisierung und KI-Agenten erstellst du unter **Kontoeinstellungen → API-Zugriff**.

### Externe KI-Clients über MCP verbinden

Kompatible externe KI-Clients (z. B. ChatGPT, Claude oder andere MCP-Clients) kannst du über den Remote-MCP-Endpunkt (`/api/mcp`) mit einem einzelnen Projekt verbinden. Die Anmeldung erfolgt per OAuth 2.1 mit ausdrücklicher Zustimmung für Projekt und Berechtigungsstufe (**Lesen**, **Lesen und schreiben** oder **Lesen, schreiben und löschen**); kompatible Clients können alternativ auch ein Projekt-API-Token nutzen.

Daten des gewählten Projekts werden dabei im Umfang der freigegebenen Rechte an den verbundenen externen KI-Client übertragen. Die E-Mail-Adressen anderer Projektmitglieder gehören nicht dazu: Mitglieder erscheinen dort nur mit ihrem Namen. Bestehende MCP-Verbindungen und API-Tokens kannst du jederzeit unter **Kontoeinstellungen → API-Zugriff** mit **Widerrufen** sofort beenden.

Mit **Lesen und schreiben** kann ein verbundener Client geplante Anbaupläne in bestehenden Saisonen anlegen, höchstens 50 auf einmal. Vorher sieht er dieselben Prüfungen wie du beim Planen: passende Beete mit freier Fläche, Fruchtfolge und Zeitfenster. Ist ein Beet zu voll, wird nichts angelegt; Hinweise zu Fruchtfolge oder Zeitfenster blockieren nicht. Bei geplanten Anbauplänen kann er Beet, Pflanzdatum, geplante Erntedaten, Anbauart, Fläche und Notizen ändern, wenn der Anbauplan seit dem Lesen unverändert ist; die Beetfläche wird dabei immer geprüft. Anbaupläne mit erfassten Arbeiten, Einzelpflanzen oder gezeichneter Fläche änderst du selbst. Saisonen, Ist-Daten und Historie legt ein Client nicht an, und Anbaupläne löscht er nicht. Jeder Aufruf erscheint im **Versionsverlauf** als ein Eintrag mit deinem Namen und der Verbindung (z. B. „Von Martin über Claude“) und lässt sich dort in einem Schritt rückgängig machen.
