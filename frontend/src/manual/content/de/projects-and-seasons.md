## Projekte

Ein Projekt enthält alle Daten eines Betriebs: Flächen, Kulturen, Anbaupläne, Ernten und Lieferanten. Du kannst in mehreren Projekten arbeiten.

- Über den Projektwechsel in der Kopfzeile öffnest du ein anderes Projekt oder legst mit **Neues Projekt** eines an.
- Ein gelöschtes Projekt liegt 30 Tage im **Papierkorb** des Projektwechsels und lässt sich bis dahin wiederherstellen.

### Einheiten

Unter **Projekteinstellungen → Allgemein → Einheiten** wählt ein Admin **Metrisch** (m, cm, m², kg) oder **US-amerikanisch** (ft, in, ft², lb). Die Auswahl gilt für alle im Projekt und ändert nur Anzeige und Eingabe, keinen gespeicherten Wert. Ein mit **Neues Projekt** angelegtes Projekt startet metrisch, bei der App-Sprache **English (US)** mit US-amerikanischen Einheiten. Import- und Exportdateien bleiben metrisch. Dieses Handbuch nennt metrische Einheiten.

## Im Team arbeiten

1. Öffne das Menü oben rechts und wähle **Projekteinstellungen**.
2. Gib unter **Person einladen** die E-Mail-Adresse ein, wähle die Rolle **Mitglied** oder **Admin** und bestätige mit **Einladen**.
3. Die eingeladene Person erhält eine E-Mail und tritt dem Projekt bei.

Jede Person im Projekt hat die Rolle **Mitglied** oder **Admin**; mindestens ein Admin bleibt immer erhalten. Änderungen anderer erscheinen ohne Neuladen. Über **Rollen und Rechte** im Bereich **Mitglieder** kannst du den Vergleich jederzeit öffnen:

- **Mitglied:** Sieht, legt an, bearbeitet und löscht reguläre Projektdaten (Anbauflächen, Kulturen, Anbaupläne, Ernten, Aufgaben und Lieferanten), verwaltet Saisonen und das Saison-Muster, exportiert Projektdaten, sieht die Mitgliederliste und den Versionsverlauf und macht eigene Verschiebungen in der Grafik rückgängig.
- **Admin:** Hat alle Rechte eines Mitglieds und kann zusätzlich Projekteinstellungen bearbeiten (Name, regionale Begriffe, Standardwährung, Einheiten, Standardmaße für Beete, Anbauplanung, Kulturbibliothek), Personen einladen, Einladungen widerrufen, Rollen anderer Mitglieder ändern oder sie entfernen, frühere Projektstände im Versionsverlauf wiederherstellen sowie das Projekt löschen und innerhalb von 30 Tagen wiederherstellen.

Die Rolle **Admin** gilt nur für das jeweilige Projekt – nicht für Plattform-Administration, die Moderation der öffentlichen Kulturbibliothek oder API-Tokens.

## Versionsverlauf

Jede Änderung wird gespeichert und bleibt nachvollziehbar. Über **Versionsverlauf öffnen** im Menü oben rechts (`Alt` + `V`) siehst du, wer wann was geändert hat, und stellst frühere Stände wieder her.

## Saisonen

Anbaupläne gehören immer zu einer Saison. Reguläre Saisonen dauern zwölf Monate und beginnen am Ersten des Monats, den du im **Saison-Muster** festlegst, zum Beispiel am 1. Januar oder am 1. Oktober.

- Die **Saisonauswahl** in der Kopfzeile zeigt die aktive Saison. Dort wechselst du sie oder legst die nächste an.
- Das Saison-Muster änderst du in den **Projekteinstellungen**. Die Änderung gilt nur für künftig angelegte Saisonen.
- Pflanztermine eines Anbauplans liegen innerhalb seiner Saison.

### Neue Saison anlegen

1. Öffne die Saisonauswahl und wähle den Vorschlag **Saison … anlegen**.
2. Aktiviere **Anbaupläne übernehmen**, wenn du die Planung der Vorsaison als Ausgangspunkt nutzen möchtest.
3. Bestätige mit **Anlegen**.

Passt das Muster nicht nahtlos an die letzte Saison an, wählst du, ob du Lücke oder Überlappung übernimmst, eine Übergangssaison anlegst oder den Beginn selbst festlegst.

Wurde eine Saison für diesen Zeitraum früher gelöscht, stellt **Anlegen** sie mit ihren Anbauplänen wieder her. Der Dialog nennt die Anzahl, und **Anbaupläne übernehmen** ist zunächst ausgeschaltet. Schaltest du es ein, kommen die kopierten Anbaupläne zusätzlich dazu.

### Daten aus einer früheren Saison übernehmen

Über **Daten übernehmen** im Menü einer Saison kopierst du Anbaupläne aus einer früheren Saison:

1. Wähle die **Ausgangssaison**.
2. Optional: **Ist-Termine als Plantermine verwenden**. Fehlt ein Ist-Termin, gilt der bisherige Plantermin.
3. Prüfe die **Vorschau**. Sie zeigt, wie viele Anbaupläne neu dazukommen und welche nicht in die Zielsaison passen. Anbaupläne, die ihre grafische Platzierung verlieren, kannst du in der Vorschau aufklappen: Kultur, Beete und, falls sie sich ändern, Fläche und Pflanzenzahl. Das gilt auch für die Vorschau beim Anlegen einer Saison. Pläne, deren Anbaufläche in der Zielsaison nicht verfügbar ist, werden gesondert gezählt.
4. Gibt es Fruchtfolgekonflikte, wähle: **Ohne Beet übernehmen**, **Trotzdem auf dieselben Beete übernehmen** oder **Nicht übernehmen**.

Mehrjährige Anbaupläne laufen weiter und bleiben in ihrer ursprünglichen Saison. In späteren Saisonen bleiben ihre Planungsdaten schreibgeschützt (bearbeite sie in der Ursprungssaison), Notizen und Fotos kannst du aber direkt ergänzen.

Bei aktivierter **Parzellenrotation** dürfen die Parzellen einer Gruppe auch unterschiedlich viele Beete haben. Die Beete werden in der eingestellten Reihenfolge zugeordnet; Anbaupläne überzähliger Beete werden ohne Beet (mit unveränderter Fläche) kopiert, Einzelpflanzungen darauf werden nicht übernommen. Grafische Anordnungen wandern unverändert mit, wenn sie samt allen Teilen ins Zielbeet passen und sich dort nicht mit anderen Anbauplänen überschneiden.
