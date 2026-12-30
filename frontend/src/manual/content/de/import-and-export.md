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
2. Lade bei Bedarf eine Vorlage mit Beispielen herunter (**ODS**, **Excel**, **CSV** oder **JSON**) und passe sie in LibreOffice, Excel oder einem Texteditor an.
3. Wähle die Datei aus. Standorte, Parzellen und Beete dürfen in beliebiger Reihenfolge stehen; leere Standortbedingungen bleiben vererbt statt überschrieben. Dateien mit Anbauplänen und Projektexporte werden erkannt und mit einem Hinweis abgelehnt.
4. Die Vorschau zeigt Zielprojekt, wirksame Saison, neue Flächen, unverändert übersprungene Einträge sowie eventuelle Konflikte oder Fehler. Bestätige anschließend mit **Importieren**.

Bestehende unveränderte Flächen werden übersprungen; abweichende bestehende Flächen werden als Konflikt gemeldet und nicht überschrieben. Ein abgeschlossener Import lässt sich über den **Versionsverlauf** als einzelner Schritt rückgängig machen.

Ein neues Projekt bringt einen leeren Standort mit, der nach dem Projekt benannt ist. Bringt deine Datei eigene Standorte mit und hast du diesen Standort noch nie benutzt, zeigt die Vorschau ein Häkchen (standardmäßig gesetzt): „Der leere Standort ‚…‘ wird durch die Standorte aus der Datei ersetzt.“ Ohne Häkchen bleibt der Standort erhalten. Das Ersetzen gehört zum Import und wird mit ihm zusammen rückgängig gemacht.

## Anbaupläne exportieren und importieren

Auf der Seite **Anbauplanung** kannst du Anbaupläne der aktuellen Ansicht, der gesamten Saison oder aller Saisonen als **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** oder **JSON** exportieren und auch wieder importieren:

1. Wähle neben der Tabelle **Anbaupläne importieren** (oder auf der leeren Seite direkt die Import-Schaltfläche).
2. Lade bei Bedarf eine Vorlage mit Beispielen herunter (**ODS**, **Excel**, **CSV** oder **JSON**) und fülle sie in LibreOffice, Excel oder einem Texteditor aus. Spaltenköpfe werden in allen unterstützten Sprachen erkannt. Beete und Kulturen müssen im Projekt bereits angelegt sein. Die Beispielzeilen verwenden die Flächen und Kulturen der Vorlagen für Anbauflächen und Kulturen; ersetze sie durch deine eigenen Daten.
3. Wähle die Datei aus. Ohne Saisonangabe landen alle Zeilen in der aktiven Saison. Für mehrere Saisonen auf einmal nutzt du eine **Saison**-Spalte oder ein Tabellenblatt pro Saison (siehe unten). Noch fehlende Saisonen legt OpenFarmPlanner erst nach ausdrücklicher Bestätigung an. Importiere die **älteste Saison zuerst**. Dateien mit Anbauflächen und Projektexporte werden erkannt und mit einem Hinweis abgelehnt.
4. Unbekannte oder mehrdeutige Kulturen und Beete löst du direkt in der Vorschau auf (Ziel wählen oder Zeilen überspringen); jede Wahl gilt für alle Zeilen mit demselben Quellwert. Zeilen, denen nur diese Zuordnung fehlt, zählen als **Zuordnung offen**, nicht als Fehler, und werden erst nach der Zuordnung importiert. Fehler blockieren nur die jeweilige Zeile.

### Was die Datei braucht

- **Pro Zeile:** ein Beet (oder **Beet-ID**), eine Kultur (oder **Kultur-ID**) und mindestens ein Saat-/Pflanzdatum, geplant (**Geplantes Saat-/Pflanzdatum**) oder tatsächlich (**Tatsächliches Saat-/Pflanzdatum**). Standort, Parzelle, Sorte, Anbauart, Anbauverfahren, Fläche, Beetanteil, Erntedaten und Notizen sind optional. Bleiben **Fläche** und **Beetanteil** leer, übernimmt der Import die volle Fläche des Beets; hat das Beet keine hinterlegte Fläche, zeigt die Vorschau einen Hinweis.
- **Mehrere Saisonen, Variante 1:** eine **Saison**-Spalte mit der Saison in jeder Zeile.
- **Mehrere Saisonen, Variante 2:** in einer ODS- oder XLSX-Datei ein Tabellenblatt pro Saison, benannt nach der Saison, zum Beispiel `2025` oder `2025/26`. Der Blattname zählt nur, wenn die Datei keine Saisonspalte hat; Blätter mit anderem Namen landen in der aktiven Saison.
- **Saisonformat:** das Jahr (`2025`), die Bezeichnung einer vorhandenen Saison oder, bei Saisonen über den Jahreswechsel, `2025/26`, `2025-2026` oder `25/26`.
- **Datumsformat:** `2025-05-10`, `10.05.2025`, `10/05/2025` (Tag zuerst) oder echte Datumszellen. Anderer Datumstext wird als Zeilenfehler gemeldet.

### Welche Zeilen zur Historie werden

OpenFarmPlanner entscheidet das automatisch pro Zeile; eine Einstellung pro Saison oder Zeile gibt es nicht. Eine Zeile wird als Historie importiert, wenn mindestens eine dieser Bedingungen zutrifft:

1. Ihre Saison ist bereits vorbei.
2. Sie enthält nur Ist-Daten, ohne geplantes Saat-/Pflanzdatum.
3. Saat-/Pflanzdatum und Ernteende liegen beide in der Vergangenheit. Fehlt das Ernteende in der Datei, wird es aus Kultur- und Erntedauer der Kultur geschätzt.

Historie-Zeilen erzeugen **keine offenen Aufgaben** und **keinen Saatgut- oder Jungpflanzenbedarf**; Fruchtfolge- und Kapazitätshinweise bleiben dort rein informativ. Ihre geplanten Daten werden als **Ist-Daten** gespeichert (Aussaat, Pflanzung und Ernte) und gelten nicht mehr als Plandaten. In der Anbauplan-Tabelle siehst du sie deshalb in den Datumsansichten **Tatsächlich** und **Plan mit Ist**. In **Geplant** bleiben die Datumszellen solcher Zeilen leer, aber markiert; fahre mit der Maus darüber, fokussiere die Zelle oder halte sie gedrückt, um den erfassten Ist-Termin zu sehen. Auf dem Handy zeigt die Karte den Ist-Termin direkt. In der Importvorschau zeigt jede Saison an, wie viele ihrer neuen Zeilen als Historie importiert werden.

**Kulturen von vor der ersten Saison:** Eine Zeile nur mit Ist-Daten, deren Ist-Aussaat- oder Ist-Pflanztermin vor deiner ersten Saison liegt, wird der ersten Saison zugeordnet und behält ihren Termin. Als erste Saison zählt auch eine Saison, die derselbe Import anlegt; eine frühere Saison wird dafür nicht angelegt. Die Vorschau nennt die Saison und den Grund. Ist bei einer mehrjährigen Kultur die übliche Standzeit schon abgelaufen, sagt die Vorschau das ebenfalls; steht die Kultur noch, trag nach dem Import in den **Anbauplan-Details** ihr Räumungsdatum ein. Das Ergebnis entspricht einem Anbauplan, den du in der Tabelle mit seinem Ist-Termin anlegst. Zeilen mit einem geplanten Termin außerhalb ihrer Saison bleiben Fehler.

Doppelte Einträge (gleiche Saison, Kultur, Beet und Pflanz-/Saatdatum) werden übersprungen. Ein bestätigter Import lässt sich über den **Versionsverlauf** in einem Schritt rückgängig machen – einschließlich der dabei neu angelegten Saisonen.

## Kulturen exportieren

Unter **Kulturen → Import/Export** exportierst du die aktuelle Kultur oder alle Kulturen:

- **Excel**, **OpenDocument** oder **CSV (.zip)** für die Bearbeitung in einer Tabellenkalkulation.
- **JSON** für den verlustfreien Austausch von Kulturdaten zwischen Projekten.

## Kulturen importieren

1. Öffne **Kulturen → Import/Export** und wähle **Aus Datei importieren**.
2. Lade bei Bedarf die Vorlage herunter, ersetze die Beispielzeilen und fülle sie in LibreOffice, Excel oder einer anderen Tabellenkalkulation aus.
3. Wähle die Datei. Unterstützt werden OpenDocument (.ods), Excel (.xlsx), CSV (.csv oder .zip) und JSON. Ein Projektexport kann nicht importiert werden.
4. In der Vorschau siehst du, wie jeder Wert erkannt wurde. Starte dann den Import mit **Import starten**.

Doppelte Zeilen mit gleichem Namen und gleicher Sorte werden übersprungen; nur die erste Zeile zählt.

Nennt eine neue Zeile eine zusammengeführte oder ersetzte Kulturart, legt der Import die Kultur mit der Kulturart an, in die sie aufgegangen ist; die Vorschau zeigt dazu einen Hinweis.

Die eigenen **Anbauverfahren** einer Kultur stehen in einer eigenen Tabelle der Datei. Der Import ordnet sie über ihren Namen zu: Er ändert gleichnamige Verfahren, legt neue an und lässt Verfahren, die die Datei nicht nennt, unverändert.

## Alle deine Daten herunterladen

Unter **Kontoeinstellungen → Datenschutz & Datenexport** lädst du mit **Meine Daten herunterladen** eine Kopie deiner Konto-, Projekt- und Kulturbibliotheksdaten als JSON-Datei herunter.

## Programmierschnittstelle

OpenFarmPlanner hat eine dokumentierte API. Einen eigenen Zugangsschlüssel für Skripte, Automatisierung und KI-Agenten erstellst du unter **Kontoeinstellungen → API-Zugriff**.

Wie du KI-Assistenten wie Claude oder ChatGPT über MCP mit einem Projekt verbindest, steht unter [KI-Assistenten verbinden](manual:ai-assistants).
