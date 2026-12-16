Wenn dein Betrieb bisher mit Tabellenkalkulationen geplant hat, musst du nichts doppelt abtippen. Am Beispiel der fiktiven **Gärtnerei Bachwiese** zeigt dieses Kapitel, was du vorbereitest, in welcher Reihenfolge du importierst und worin sich die drei Importwege unterscheiden. Die genaue Schritt-für-Schritt-Bedienung steht unter [Import und Export](manual:import-and-export).

## Was du vor dem Umzug sammelst

Hanna trägt vor dem ersten Import drei Dinge aus den bestehenden Tabellen der Gärtnerei Bachwiese zusammen:

- **Flächenliste:** Standorte, Parzellen und Beete mit Breite, Länge und Anbauumgebung (Freiland, Folientunnel, Gewächshaus).
- **Kulturliste:** angebaute Kulturen und Sorten mit Pflanzabständen, Kulturdauer, Anzuchtdauer und erwarteten Erträgen.
- **Frühere Saisonen:** alte Anbaupläne (mindestens der letzten ein bis drei Jahre), damit Fruchtfolgehinweise und Saisonvergleiche sofort greifen.

## Die richtige Reihenfolge

Importiere deine Daten immer in dieser Reihenfolge:

1. **Zuerst Anbauflächen:** Beete und Parzellen müssen vorhanden sein, bevor Anbaupläne darauf verweisen können. Details siehe [Anbauflächen](manual:growing-areas).
2. **Danach Kulturen:** Übernimm häufige Kulturen aus der [Kulturbibliothek](manual:crops#kulturbibliothek) oder importiere deine betriebseigene Liste über **Kulturen → Import/Export**.
3. **Zuletzt Anbaupläne – älteste Saison zuerst:** Beginne mit der ältesten Saison (bei der Gärtnerei Bachwiese zuerst 2024, dann 2025, dann die aktuelle Saison), oder nutze eine gemeinsame Datei mit Saisonspalte. So sieht die Fruchtfolgeprüfung beim Planen der laufenden Saison sofort die Vorjahresbelegungen.

## Wie sich die drei Importe unterscheiden

Alle drei Bereiche bieten Vorlagen zum Herunterladen und eine Vorschau vor dem Speichern, verhalten sich bei Konflikten, Duplikaten und Rückgängigmachen aber bewusst unterschiedlich:

- **Anbauflächen ([Anbauflächen importieren](manual:import-and-export#anbauflachen-exportieren-und-importieren)):** Unterstützt ODS, XLSX, CSV und JSON; Standorte, Parzellen und Beete dürfen in beliebiger Reihenfolge stehen, und leere Standortbedingungen bleiben vererbt. Die Vorschau zeigt Zielprojekt, wirksame Saison, neue Flächen, unverändert übersprungene Einträge sowie Konflikte oder Fehler. Bestehende abweichende Flächen werden als Konflikt gemeldet und nicht überschrieben. Ein bestätigter Import lässt sich über den **Versionsverlauf** als einzelner Schritt rückgängig machen.
- **Kulturen ([Kulturen importieren](manual:import-and-export#kulturen-importieren)):** Unterstützt ODS, XLSX, CSV (`.csv` oder `.zip`) und JSON. Die Vorschau zeigt, wie jeder Wert erkannt wurde; du startest mit **Import starten**. Doppelte Zeilen mit gleichem Namen und gleicher Sorte werden übersprungen (nur die erste Zeile zählt). Anders als bei Anbauflächen und Anbauplänen gibt es hier kein gesammeltes Rückgängigmachen in einem Schritt; einzelne Kulturen bearbeitest oder löschst du anschließend direkt oder prüfst den [Versionsverlauf](manual:projects-and-seasons#versionsverlauf).
- **Anbaupläne ([Anbaupläne importieren](manual:import-and-export#anbauplane-exportieren-und-importieren)):** Unterstützt ODS, XLSX, CSV und JSON mit Spaltenköpfen in allen unterstützten Sprachen. Ohne Saisonspalte landen alle Zeilen in der aktiven Saison; mit Saisonspalte werden sie je Saison gruppiert, und fehlende Saisonen legt OpenFarmPlanner erst nach deiner ausdrücklichen Bestätigung an. Unbekannte oder mehrdeutige Kulturen und Beete löst du direkt in der Vorschau pro Quellwert auf (Ziel wählen oder überspringen); Fehler blockieren nur die betroffene Zeile. Vergangene Zeilen (vergangene Saisonen oder nur Ist-Daten) werden als Historie importiert – ohne offene Aufgaben und ohne Saatgut- oder Jungpflanzenbedarf. Doppelte Einträge (gleiche Saison, Kultur, Beet und Pflanz-/Saatdatum) werden übersprungen. Ein bestätigter Import lässt sich über den **Versionsverlauf** in einem Schritt rückgängig machen – einschließlich neu angelegter Saisonen.

## Typische Stolperfallen

- **Uneinheitliche Namen:** Schreibweisen wie „Karotte“ und „Karotten“ oder „Beet 1“ und „B1“ vorab vereinheitlichen – oder beim Anbauplan-Import in der Vorschau sauber zuordnen.
- **Fehlende Beetbreiten:** Ohne erfasste Beetbreite bleibt die Spalte **Beetmeter** leer; trage die Breiten direkt beim Flächenimport mit ein.
- **Aktuelle Saison vor der Historie importiert:** Vergangene Jahre immer mit importieren, sonst erkennt die [Fruchtfolgeprüfung](manual:planting-plans#fruchtfolge-und-passende-beete) Vorjahreskulturen nicht.
- **Alte Jahre als Plan statt Historie:** Importiere abgeschlossene Jahre in der jeweiligen vergangenen Saison oder mit Ist-Terminen, damit keine alten offenen Aufgaben oder Bestellmengen entstehen.
- **Vorschau überspringen:** Prüfe Konflikte, übersprungene Zeilen und neue Saisonen in der Vorschau immer kurz, bevor du bestätigst.
