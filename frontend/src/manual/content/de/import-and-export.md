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

Bestehende unveränderte Flächen werden übersprungen; abweichende bestehende Flächen werden als Konflikt gemeldet und nicht überschrieben. Ein abgeschlossener Import lässt sich über den **Projektverlauf** als einzelner Schritt rückgängig machen.

Ein neues Projekt bringt einen leeren Standort mit, der nach dem Projekt benannt ist. Bringt deine Datei eigene Standorte mit und hast du diesen Standort noch nie benutzt, zeigt die Vorschau ein Häkchen (standardmäßig gesetzt): „Der leere Standort ‚…‘ wird durch die Standorte aus der Datei ersetzt.“ Ohne Häkchen bleibt der Standort erhalten. Das Ersetzen gehört zum Import und wird mit ihm zusammen rückgängig gemacht.

## Anbaupläne exportieren und importieren

Auf der Seite **Anbauplanung** kannst du Anbaupläne der aktuellen Ansicht, der gesamten Saison oder aller Saisonen als **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** oder **JSON** exportieren und auch wieder importieren:

1. Wähle neben der Tabelle **Anbaupläne importieren** (oder auf der leeren Seite direkt die Import-Schaltfläche).
2. Lade bei Bedarf eine Vorlage mit Beispielen herunter (**ODS**, **XLSX**, **CSV** oder **JSON**) und fülle sie in LibreOffice, Excel oder einem Texteditor aus. Spaltenköpfe werden in allen unterstützten Sprachen erkannt.
3. Wähle die Datei aus. Fehlt eine Saisonspalte, landen alle Zeilen in der aktiven Saison; mit Saisonspalte werden die Zeilen pro Saison gruppiert. Noch fehlende Saisonen legt OpenFarmPlanner erst nach ausdrücklicher Bestätigung an.
4. Unbekannte oder mehrdeutige Kulturen und Beete löst du direkt in der Vorschau auf (Ziel wählen oder Zeilen überspringen); jede Wahl gilt für alle Zeilen mit demselben Quellwert. Fehler blockieren nur die jeweilige Zeile.

Vergangene Zeilen (vergangene Saisonen oder nur Ist-Daten) werden als Historie importiert: Sie erzeugen **keine offenen Aufgaben** und **keinen Saatgut- oder Jungpflanzenbedarf**; Fruchtfolge- und Kapazitätshinweise bleiben dort rein informativ. Doppelte Einträge (gleiche Saison, Kultur, Beet und Pflanz-/Saatdatum) werden übersprungen. Ein bestätigter Import lässt sich über den **Projektverlauf** in einem Schritt rückgängig machen – einschließlich der dabei neu angelegten Saisonen.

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

Daten des gewählten Projekts werden dabei im Umfang der freigegebenen Rechte an den verbundenen externen KI-Client übertragen. Bestehende MCP-Verbindungen und API-Tokens kannst du jederzeit unter **Kontoeinstellungen → API-Zugriff** mit **Widerrufen** sofort beenden.
