Ein Anbauplan legt fest, welche Kultur wann auf welchem Beet wächst. Du planst in drei Ansichten unter **Anbauplanung**: **Tabelle**, **Kalender** und [Grafik](manual:graphic). Angezeigt werden die Anbaupläne der aktiven Saison.

## Anbauplan anlegen

1. Öffne **Anbauplanung → Tabelle** und füge mit dem Plus-Symbol eine Zeile hinzu.
2. Wähle Kultur und Sorte.
3. Wähle die **Anbauart**: **Direktsaat**, **Pflanzung (eigene Anzucht)** oder **Pflanzung mit gekauften Pflanzen**.
4. Trage den Pflanztermin ein – bei Direktsaat den Aussaattermin – und wähle das Beet.
5. Gib die genutzte Fläche oder die Pflanzenanzahl ein. Der jeweils andere Wert wird aus den Pflanzabständen berechnet.

An einer Kultur öffnet **Anbauplan hinzufügen** den neuen Anbauplan mit dieser Kultur. Gibt es noch keine Saison, führt die Schaltfläche auf Touch-Geräten zuerst durch das Anlegen der ersten Saison.

Per Rechtsklick duplizierst du einen Anbauplan, zum Beispiel für eine Folgesaat. Über das Suchfeld und **Filter** findest du einzelne Einträge wieder. Umlaute findest du auch als ae, oe, ue („Moehre“ findet „Möhre“).

Auf dem Handy wählt das Formular eines neuen Anbauplans mit der Kultur auch deren **Anbauart** vor. Eine selbst gewählte Anbauart bleibt beim Kulturwechsel, wenn die neue Kultur sie anbietet. Zur Auswahl stehen dort wie in der Tabelle nur die Anbauarten der Kultur; die gespeicherte Anbauart eines Anbauplans bleibt, auch wenn die Kultur sie nicht mehr anbietet, bis du sie änderst.

Jeder Anbauplan hat seine eigene **Planungsart**, anfangs die seiner Kultur. Blende die Spalte **Planungsart** über **Spalten** ein, um sie zu ändern oder danach zu filtern; auf dem Handy wählst du sie im Formular des Anbauplans. Ändern kannst du sie nur in der Saison, in der der Anbauplan angelegt wurde, und solange keine Ernte erfasst ist. Wählst du eine Kultur, zeigt die Zeile deren Planungsart; eine selbst gewählte bleibt, bis du die Kultur wechselst.

Bietet die Kultur [Anbauverfahren](manual:crops) an, wählst du eines unter **Anbauart**, in der Tabelle oder im Formular des Anbauplans, zum Beispiel „Direktsaat · Säzwiebel“. Der Anbauplan übernimmt dessen Anbauart, Kulturdauern, Abstände und saisonale Zeiträume; berechnete Termine werden neu berechnet, eingetragene Erntetermine bleiben. Mit einem Eintrag „ohne Verfahren“ gelten die Werte der Kultur. Wechselst du zu einer Kultur, die das Verfahren nicht hat, wird es entfernt.

Wechselst du in einer Zeile die Kultur, die Anbauart oder das Anbauverfahren, passen sich Aussaattermin, Erntebeginn, Ernteende sowie Pflanzenanzahl oder Fläche sofort an. Von Fläche und Pflanzenanzahl bleibt der zuletzt eingegebene Wert, der andere wird berechnet; neu berechnete Zellen sind hervorgehoben. Was sich ohne Pflanzabstand oder Dauer nicht berechnen lässt, bleibt leer. **Esc** stellt alle Werte wieder her. Das Formular des Anbauplans rechnet genauso.

## Beet wechseln

Auch ein in der Grafik in einem Beet platzierter Anbauplan lässt sich in der Tabelle oder im Formular in ein anderes Beet verschieben. Passt die Platzierung unverändert an dieselbe Position im neuen Beet und ist sie dort im Zeitraum frei, wandert sie mit. Ist das Beet zu klein, hat es keine Länge und Breite oder ist die Position belegt, nennt ein Dialog den Grund. **Ohne Platzierung verschieben** wechselt das Beet und entfernt nur die Platzierung; Fläche, Reihen und Pflanzenzahl bleiben, und die Beetfläche wird wie gewohnt geprüft. Nichts wird automatisch verschoben, gedreht oder skaliert. Einzelpflanzen und direkt auf Parzellen oder Standorten gezeichnete Flächen änderst du in der [Grafik](manual:graphic).

## Termine

- Aussaattermin, Pflanztermin und Erntebeginn sind gekoppelt: Änderst du einen, werden die anderen mitgeführt.
- Bei eigener Anzucht hat ein ausdrücklich geplanter Anzuchtbeginn Vorrang. Sonst ergibt sich der Aussaattermin aus Pflanztermin und Anzuchtdauer.
- Eine Direktsaat hat nur ein Datum, den Aussaattermin. Er steht unter **Aussaat**, unter **Pflanzung** steht „—“. Ist nur eine der beiden Spalten eingeblendet, zeigt diese das Datum. Das Formular hat dafür nur das Feld für den Aussaattermin.
- Soll die Ernte an einem bestimmten Tag beginnen, trage ihn unter **Erntebeginn** ein, in der Tabelle oder im Formular des Anbauplans. Der Pflanztermin ergibt sich aus der Wachstumsdauer, bei eigener Anzucht der Aussaattermin aus der Anzuchtdauer. Das Ernteende wird berechnet. Der Erntebeginn ist gesperrt, wenn die Wachstumsdauer fehlt, der Erntebeginn fest eingetragen ist oder Anzucht, Aussaat oder Pflanzung schon erfasst ist. Ist der Erntebeginn fest und das Ernteende nicht, folgt das Ernteende dem festen Erntebeginn zuzüglich der Erntedauer. Bei Dauerkulturen gelten die jährlichen Erntemonate. Fest eingetragene Erntetermine sind in der Tabelle und in den **Anbauplan-Details** mit einem Schloss markiert und wandern nicht mit, wenn du die Pflanzung verschiebst. **Wieder berechnen** an der gesperrten Zelle (Erntebeginn oder Ernteende) oder beim Erntebeginn im Formular auf dem Telefon löst den Termin; in der Tabelle holt **Rückgängig** ihn zurück, im Formular gilt die Änderung erst mit **Speichern**. Ändern oder entfernen kannst du die Termine auch in den **Anbauplan-Details** unter **Erntetermine bearbeiten**.
- Der Anbauplan rechnet mit der Wachstumsdauer seiner Anbauart. Gekaufte Pflanzen zählen wie eine Pflanzung. Hat die Kultur nur für die andere Anbauart eine Wachstumsdauer, wird mit dieser gerechnet, und ein Hinweis am Erntebeginn nennt die fehlende. In der Tabelle ist das Datum dann gepunktet unterstrichen. Trägst du die fehlende Wachstumsdauer in der [Kultur](manual:crops) ein, rücken die Termine bestehender Anbaupläne nach und der Hinweis verschwindet. Feste Erntetermine bleiben.
- Pflanztermine liegen innerhalb der aktiven Saison. Gehört der geplante Pflanz- oder Aussaattermin eines neuen Anbauplans in eine andere vorhandene Saison oder in die nächste, die du noch nicht angelegt hast, wird angeboten, ihn dort zu speichern (und die Saison dafür anzulegen). Danach wechselt die Ansicht dorthin. Mit **Abbrechen** bleibt deine Eingabe offen.
- Während du einen geplanten Aussaat- oder Pflanztermin eingibst, steht am Feld der empfohlene Zeitraum, sofern die Kultur einen hat. Bei eigener Anzucht zeigt die Aussaat das Anzuchtfenster und die Pflanzung das Pflanzfenster. Die Warnung prüft beide Termine.
- Liegt ein Aussaat- oder Pflanztermin außerhalb der passenden saisonalen Zeiträume der Kultur (für die Anbauumgebung der Parzelle, sonst allgemein), erscheint eine orange Warnung mit dem empfohlenen Zeitraum. Mit einem Anbauverfahren gelten dessen Zeiträume. Speichern bleibt ohne zusätzliche Bestätigung möglich.

## Fläche und Pflanzenanzahl

Ein leeres Flächenfeld oder **max** verwendet die verfügbare Restfläche des Beets. Ist nichts mehr frei, erklärt das ein Dialog. Er nennt die Anbaupläne, die das Beet belegen, mit ihren Terminen. In einer neuen Tabellenzeile schlägt die Beetauswahl die freie Fläche samt Pflanzenanzahl vor. Der Vorschlag folgt Beet und Terminen, bis du selbst eine Fläche oder Pflanzenanzahl eingibst.

Ohne Reihen wird die Pflanzenanzahl aus Fläche und Pflanzabständen geschätzt (≈). Legst du in den Details Reihen fest, ergibt sie sich aus Reihenanzahl × Pflanzen pro Reihe.

> Beispiel: 3 Reihen à 5 m mit 25 cm Pflanzabstand ergeben 3 × 20 = 60 Pflanzen.

Du kannst im Reihen-Editor auch direkt eine feste Anzahl im Feld **Pflanzen** eingeben, etwa für eine bestellte Menge Jungpflanzen. Es gilt stets: Der zuletzt eingegebene Wert bleibt fest, der berechnete Wert trägt die Markierung **auto**. Gibst du eine Pflanzenanzahl ein, passt sich zuerst die Reihenlänge an (aufgerundet auf ganze Pflanzen pro Reihe); änderst du danach die Reihenlänge, passt sich der Pflanzabstand an (abgerundet auf ganze Millimeter, damit alle Pflanzen passen). Änderst du danach den Pflanzabstand oder die Reihenanzahl, folgt wieder die Reihenlänge; leerst du das Feld **Pflanzen**, wird die Anzahl wieder automatisch aus den Reihen berechnet. Reihenlänge und Pflanzabstand gehen dabei auf deine zuletzt eingegebenen Werte zurück, sonst auf die Werte beim Öffnen des Editors. Hast du die Pflanzenanzahl schon in der Tabelle eingetragen, übernimmt **Reihen festlegen** sie und schlägt die kleinste passende Reihenanzahl vor. Werden die Reihen länger als das gemessene Beet, nennt eine Meldung am Feld, wie viele Pflanzen höchstens passen. Schon beim Eingeben nennt ein Hinweis die freie Beetfläche unter **Belegte Fläche**, wenn die Reihen mehr brauchen, und unter **Reihenlänge** die Länge der Beetseite, entlang der die Reihen laufen, wenn sie länger sind. Diese Hinweise sperren **Speichern** nicht. Passen bei ihrem Abstand nicht so viele Reihen nebeneinander ins Beet oder ist eine Reihe kürzer als der Pflanzabstand, warnt der Editor; **Speichern** bleibt möglich.

Änderst du in den Details Reihenanzahl, Reihenlänge oder Reihenabstand, folgt das bearbeitbare Feld **Belegte Fläche** der Formel Reihen × Reihenlänge × Reihenabstand (gerundet, höchstens bis zur Beetfläche). Bleibt neben den Reihen ein Streifen schmaler als ein Reihenabstand, zählt diese Beetseite als voll belegt. Der Pflanzabstand beeinflusst die Fläche nicht; ohne bekannten Reihenabstand bleibt die Fläche unverändert. Ein manuell eingetragener Wert (im Reihen-Editor oder in der Tabelle) bleibt ohne Abweichungshinweis erhalten, bis sich Reihenanzahl, Reihenlänge oder Reihenabstand erneut ändert. Eine berechnete Fläche trägt im Reihen-Editor die Markierung **auto**. Leerst du das Feld, erscheint wieder die aus den Reihen berechnete Fläche und folgt ihnen wieder; ohne bekannten Reihenabstand kehrt die bisherige Fläche des Plans zurück. Reihen und Fläche werden gemeinsam gespeichert; eine Vergrößerung wird gegen die freie Beetfläche geprüft. Bestehende Pläne ändern sich nie von selbst: Weicht die gespeicherte Fläche eines älteren Reihenplans von dieser Regel ab, bietet ein neutraler Hinweis eine Anpassung per Klick an, ohne Reihen, Abstände oder Pflanzenanzahl zu ändern.

Die Spalte **Beetmeter** (**Beetfuß** bei US-amerikanischen Einheiten) blendest du über **Spalten** ein. Sie zeigt Fläche ÷ Beetbreite, also wie lang ein voll genutztes Beet mit dieser Fläche wäre – nicht die belegte Länge eines teilweise genutzten Beets und nicht die Reihenlänge. Gibst du Beetmeter ein, ändern sich Fläche und Pflanzenanzahl. Es gilt die Breite des Beets zum Pflanztermin; ohne Beet die Standard-Beetbreite aus den Projekteinstellungen (≈). Hat das Beet keine erfasste Breite, bleibt das Feld leer. Das gilt auch, wenn die Breite erst ab einem Datum nach dem Pflanztermin erfasst ist; der Hinweis nennt dieses Datum.

Die schreibgeschützte Spalte **Reihen** blendest du ebenfalls über **Spalten** ein. Sie zeigt die Reihenanzahl des Anbauplans. Ohne Reihen steht dort „—“ mit einem Hinweis. Reihen legst du in den Details fest, bei platzierten Anbauplänen in der Grafik.

Die schreibgeschützte Spalte **Erwartete Ernte** blendest du ebenfalls über **Spalten** ein. Sie zeigt die berechnete Erntemenge in der **Standard-Ernteeinheit** der Kultur (Stück oder Bund ganzzahlig über das Durchschnittsgewicht, Gramm oder Unzen direkt, sonst kg oder lb) und sortiert nach der berechneten Menge. Satzkulturen zeigen die Menge der gesamten Pflanzung auch ohne Erntetermine, Dauerkulturen die Prognose der aktiven Saison. Änderst du Fläche, Beetmeter, Pflanzenanzahl, Kultur oder Planungsart, aktualisiert sich der Wert spätestens beim Speichern. Fehlen Angaben wie erwarteter Ertrag, Ertragseinheit, Fläche oder Pflanzenanzahl, bleibt die Menge leer und der Hinweis (auch per Tastatur erreichbar) nennt den Grund. Denselben Wert siehst du in den **Anbauplan-Details** auf Desktop und Handy.

## Geplant und tatsächlich

Die Tabelle zeigt drei Datumsansichten:

- **Geplant**: Plantermine sehen und bearbeiten. Das ist die Standardansicht.
- **Tatsächlich**: Ist-Termine; fehlende Werte bleiben leer.
- **Plan mit Ist**: der Ist-Termin oder, wenn er fehlt, der Plantermin; bei der Ernte die voraussichtliche Ernte nach den Ist-Terminen.

In **Tatsächlich** und **Plan mit Ist** bearbeitest du Ist-Termine. Die Tabelle merkt sich die zuletzt gewählte Ansicht in diesem Browser. Auf dem Handy erfasst du Ist-Termine im geöffneten Anbauplan. In **Geplant** bleiben die Datumszellen importierter Historie-Zeilen leer, aber markiert: Sie haben nur Ist-Daten, die in **Tatsächlich** und **Plan mit Ist** stehen.

Steht eine Kultur schon auf der Fläche, legst du in **Tatsächlich** oder **Plan mit Ist** eine neue Zeile an und trägst den Ist-Aussaat- bzw. Ist-Pflanztermin ein. Die Zeile wird ohne Plantermin gespeichert; weitere Ist-Termine trägst du danach ein. Liegt der Termin in einer anderen Saison, wählst du die Saison. Ist-Termine verschieben Kalender, Belegung und Ertragsprognose, die Plantermine bleiben unverändert. Zeigen sie einen Konflikt mit anderen Anbauplänen, wird trotzdem gespeichert und ein Hinweis erscheint. Eine Anzucht allein belegt noch keine Fläche. Gibst du in **Geplant** einen Plantermin vor der Saison ein, der nicht in der Zukunft liegt, fragt der Fehlerhinweis, ob die Kultur schon im Beet steht. **Als Ist-Termin übernehmen** macht das Datum zum Ist-Termin und entfernt den Plantermin; die Zeile bleibt in Bearbeitung, gespeichert wird erst danach. Bei einem gespeicherten Anbauplan ist das ein Schritt, den du rückgängig machen kannst. Auf dem Handy bietet das Formular dieselbe Schaltfläche an.

Ein Ist-Termin kann nicht in der Zukunft liegen. Gibst du einen solchen ein, wird nichts gespeichert. Für Anzuchtbeginn, Aussaat- und Pflanztermin bietet der Fehlerhinweis **Als Plandatum übernehmen** an: Das Datum wird zum Plantermin und die Tabelle wechselt zu **Geplant**, damit auch die nächsten Zeilen geplant werden; speichern musst du danach selbst. Erntetermine haben diese Schaltfläche nicht, weil die geplante Ernte dem Pflanztermin folgt. Auch die Anbauplan-Details und der Import lehnen zukünftige Ist-Termine ab.

Das gilt auch für Kulturen, die schon vor deiner ersten Saison gepflanzt wurden, etwa eine Brombeerhecke von 2006: Trag den echten Ist-Termin ein. Der Anbauplan gehört zur ersten Saison, behält seinen Termin und braucht keine frühere Saison; legst du ihn in einer späteren Saison an, wird dir die erste Saison angeboten. Kalender und Grafik zeigen ihn ab Beginn der gewählten Saison, und er erzeugt weder Aufgaben noch Saatgut- oder Jungpflanzenbedarf. Bei mehrjährigen Kulturen wird das Räumungsdatum aus dem Ist-Pflanztermin und der **Standzeit** vorgeschlagen, das Ertragsalter zählt ab der Pflanzung. Liegt dieses Datum schon vor der Saison, erscheint neben der Kultur ein Warnsymbol, und der Anbauplan belegt die Fläche noch nicht. Steht die Kultur noch, öffne die **Anbauplan-Details** und trag unter **Räumungsdatum ändern** das voraussichtliche Räumungsdatum ein. In späteren Saisonen läuft sie dann wie andere mehrjährige Kulturen weiter.

## Fruchtfolge und passende Beete

Beim Zuordnen eines Beets wird die Fruchtfolge geprüft. Steht dieselbe Pflanzenfamilie zu früh wieder auf dem Beet, erscheint ein Hinweis. Mit **Passende Beete anzeigen** siehst du Beete, die im Zeitraum frei sind und zur Fruchtfolge passen. Kulturen derselben Familie, die gleichzeitig auf dem Beet wachsen, lösen untereinander keinen Hinweis aus. Folgt eine erst während der Erntephase der anderen, wird weiterhin geprüft. Auch eine Dauerkultur wird geprüft, und zwar einmal bei ihrer Pflanzung. Eine spätere Kultur derselben Familie zählt die Anbaupause ab dem Jahr des Räumungsdatums der Dauerkultur.

## Anbaukalender

**Anbauplanung → Kalender** zeigt deine Anbaupläne auf einer Zeitachse. So erkennst du Belegungen, Anzuchtphasen, Erntezeiträume und Überschneidungen.

- Wechsle zwischen der Belegungs- und der Anzuchtansicht.
- Die Anzuchtansicht zeigt Pflanzungen aus eigener Anzucht; Direktsaaten und gekaufte Jungpflanzen haben keine Anzucht. Fehlt einem Anbauplan der geplante Pflanztermin oder die Anzuchtdauer, nennt eine Zeile über dem Kalender Anzahl und Grund, etwa „3 Anbaupläne werden nicht angezeigt: 2 ohne geplanten Pflanztermin, 1 ohne Anzuchtdauer“. Ein Klick auf den Grund führt zum Anbauplan oder zur Kultur, bei mehreren zuerst zu einer Auswahl. Ein Ist-Termin allein genügt nicht.
- Fahre über einen Eintrag, um Details zu sehen.
- Mit **Zeitraum verschieben** ziehst du einen Anbauplan nach links oder rechts. Alle Phasen werden gemeinsam verschoben.
- Reicht die freie Beetfläche im neuen Zeitraum nicht, umrandet der Kalender den Balken rot und zeigt, wie viel Fläche fehlt. Nach dem Loslassen speicherst du mit **Restfläche übernehmen** den neuen Zeitraum und die verkleinerte Fläche gemeinsam; mit **Abbrechen** bleibt der Anbauplan unverändert. Ist keine Fläche frei, ergibt sich die Fläche aus Reihen, der Grafik oder Einzelpflanzen, oder sind schon Termine, Ernten oder Ausfälle erfasst, kannst du nur abbrechen.
- Beginnt ein Balken mit einem Ist-Termin, markiert eine gestrichelte Linie einen abweichenden Plantermin. Liegt der Ist-Termin später, reicht ein gestrichelter Rahmen vom Plantermin bis zum Balken. Der Hinweis zum Balken nennt die Abweichung in Tagen. Diesen Balken verschiebst du nicht im Kalender, sondern änderst den Ist-Termin in der Tabelle.

## Notizen und Fotos

Über das Notizsymbol einer Zeile hältst du Beobachtungen, Fotos und Anhänge direkt am Anbauplan fest. Löschst du ein Foto, kannst du es über **Rückgängig** in der Meldung direkt zurückholen.

## Ernten und Ausfälle direkt erfassen

Über das Aktionsmenü einer gespeicherten Zeile (Rechtsklick oder Dreipunktmenü) sowie im Kartenmenü auf dem Handy erreichst du **Ernte erfassen** und **Ausfall erfassen** direkt, ohne vorher die Anbauplan-Details zu öffnen. Kultur, Zuordnung und Saison-Datum werden passend vorbelegt; bestehende Einträge bearbeitest du weiterhin in den Details oder unter **Ernten**.
