Unter **Meine Kulturen** pflegst du die Kulturen, die du anbaust, mit ihren wichtigsten Eigenschaften: Abstände, Kulturdauer, Anzucht, Aussaatmenge und Erträge. Anbaupläne, Anbaukalender, Saatgut- und Jungpflanzenbedarf rechnen mit diesen Daten.

## Kulturen und Sorten

1. Füge mit dem Plus-Symbol eine Kultur hinzu oder übernimm eine aus der [Kulturbibliothek](manual:crops#kulturbibliothek).
2. Wähle eine Kultur in der Liste, um ihre Details zu sehen und zu bearbeiten.
3. Lege zu einer Kultur **Sorten** an. Was du bei einer Sorte nicht selbst einträgst, gilt wie bei der Kultur.

Über das Menü einer Kultur erreichst du weitere Aktionen wie Versionen, Export oder Löschen.

## Saisonale Zeiträume

Die Zeiträume für **Anzucht**, **Direktsaat** und **Pflanzung** geben die üblichen Monatsdrittel oder Kalenderwochen im Jahr an. Sie dienen als Planungshinweis in den Anbauplänen.

- Zeiträume für die **Ernte** stehen im Formular darunter. Hat es die Tabs **Satzkultur** und **Dauerkultur**, stehen sie im Tab **Satzkultur**.
- Einen Zeitraum kannst du auf eine Anbauumgebung beschränken: Freiland, Folientunnel oder Gewächshaus. Anbaupläne auf Parzellen mit dieser Anbauumgebung nutzen dann diese Zeiträume, sonst die allgemeinen.
- Die **Erntedauer** zählt die Tage vom Erntebeginn bis zum Ernteende eines Anbauplans.

## Anbauverfahren

Baust du eine Kultur auf verschiedene Arten an, etwa Zwiebeln als Saat- und als Steckzwiebeln, legst du auf der Seite der Kultur im Abschnitt **Anbauverfahren** mit **Anbauverfahren hinzufügen** je ein Verfahren an.

- Jedes Verfahren hat einen Namen, eine **Anbauart** und eigene Kulturdauern, Abstände und saisonale Zeiträume. Ein leeres Feld übernimmt den Wert der Kultur, der grau im Feld steht.
- Mit **Bearbeiten** änderst du ein Verfahren. Im Menü daneben kannst du es **Duplizieren**, etwa als Ausgangspunkt für ein ähnliches Verfahren, verschieben oder **Löschen**. Anbaupläne mit einem gelöschten Verfahren rechnen danach wieder mit den Werten der Kultur.
- Sorten übernehmen die Anbauverfahren ihrer Kultur; du bearbeitest sie in der Kultur.
- Im [Anbauplan](manual:planting-plans) wählst du das Verfahren, mit dessen Werten er rechnet.
- Der Abschnitt zeigt jedes Verfahren mit seinen Werten und seinen Zeiträumen im Jahr.

## Fruchtfolge und Mischkultur

Unter **Fruchtfolge-Eigenschaften** legst du die **Pflanzenfamilie** und die **Anbaupause** fest. Die Auswahl umfasst alle anerkannten Gefäßpflanzenfamilien – häufige Familien erscheinen zuerst, und du kannst nach lokalem oder wissenschaftlichem Namen suchen. Die Anbaupause ist die Zahl der Jahre ohne diese Pflanzenfamilie auf demselben Beet. Ohne eigenen Wert gilt der Standardwert der Pflanzenfamilie; hat eine Familie keinen Standardwert, bleibt die Anbaupause offen, bis du bei Bedarf einen eigenen Wert einträgst.

Gute und schlechte Nachbarn einer Kultur nutzt die Planung, um Mischkultur auf demselben Beet zu prüfen. Ein Nachbar kann auf eine einzelne Kultur, eine markierte **Sammelart** (zum Beispiel „Tomate (alle Kulturarten)“ für alle Tomatenarten), eine ganze Pflanzenfamilie oder freien Text verweisen. Treffen mehrere Regeln auf dasselbe Beet zu, gewinnt die genauere Angabe: einzelne Kultur vor Sammelart vor Pflanzenfamilie. Beim Tabellenimport ordnet ein Name, der einer markierten Sammelart entspricht, den Nachbarn direkt dieser Sammelart zu. Markierte Sammelarten dienen nur für Nachbarschaften und stehen beim Veröffentlichen neuer Bibliothekseinträge nicht direkt zur Auswahl. Im Editor wird ein eingetippter Name erst beim Verlassen des Feldes, mit Enter oder beim Speichern zugeordnet; unter einer gewählten Sammelart steht, welche Kulturarten sie umfasst.

## Mehrjährige Kulturen

- Unter **Zeitplanung** stehen die Angaben für **Satzkultur** (einschließlich saisonaler Erntefenster) und **Dauerkultur** in eigenen Tabs – bei ein- und zweijährigen Kulturen ohne Dauerkultur-Werte und ohne Dauerkultur-Standard bleiben die Tabs ausgeblendet. Ein Tab-Wechsel ändert den Standard nicht; erst **Als Standard verwenden** legt fest, wie neue Anbaupläne standardmäßig geplant werden, während bestehende Anbaupläne ihre eigene Planungsart behalten und beim Speichern beide Wertesätze erhalten bleiben. Sorten übernehmen den Standard ihrer Kultur und können nach einer eigenen Wahl wieder zu ihm zurückkehren. In der Kulturbibliothek legst du analog mit **Als Empfehlung verwenden** eine **Empfohlene Planungsart** fest oder entfernst sie wieder; sie gilt beim Import als Startwert. Die **Lebensdauer** (einjährig, zweijährig, mehrjährig) ist nur eine botanische Angabe.
- Liegt das Ende eines Erntefensters vor dem Beginn, reicht es ins nächste Jahr.
- Die **Jahre bis zur ersten Ernte** zählen ab dem Pflanzdatum. Bei 0 oder leerem Feld ist die Ernte ab der Pflanzung möglich.
- Bäume und Sträucher planst du als Einzelpflanzen in der [Grafik](manual:graphic).

## Aufgabenvorlagen und wiederkehrende Aufgaben

Unter **Aufgabenvorlagen** direkt an einer Kultur legst du Pflege- und Arbeitsgänge fest, die für alle Anbaupläne dieser Kultur automatisch als einzelne Aufgaben in der **Übersicht** entstehen:

1. Wähle bei der Kultur **Vorlage hinzufügen** und gib **Titel** sowie optional eine Beschreibung ein.
2. Wähle unter **Wiederholen** zwischen **Einmalig**, **Jedes Jahr** (bei mehrjährigen Kulturen oder Kulturen mit mehrjährigen Werten) und **Alle … Tage**.
3. Wähle das **Referenzereignis** (**Anzucht beginnen**, **Direktsaat**, **Pflanzen**, **Ernte beginnen** oder **Ernte abschließen**) und den **Abstand in Tagen** (negative Werte liegen vor dem Ereignis, positive danach, von −3650 bis 3650 Tagen). Bei **Jedes Jahr** steht zusätzlich **Datum im Jahr** (Tag und Monat ohne Abstand, z. B. für Winterschnitt) zur Verfügung.
4. Bei **Alle … Tage** trage das **Intervall in Tagen** ein und wähle unter **Wiederholen bis**, ob eine feste **Anzahl Aufgaben** (bis zu 1000 pro Vorlage und Anbauplan) entsteht oder die Serie bis **Ernte beginnen** bzw. **Ernte abschließen** läuft.

Jede Wiederholung wird als eigene Aufgabe in der Saison ihres Fälligkeitsdatums erzeugt und lässt sich unabhängig abhaken oder verschieben. Bei mehrjährigen Pflanzungen folgen jährliche Vorlagen dem jeweiligen Erntefenster, dem Jahrestag oder dem gewählten Datum im Jahr bis zum Räumungsdatum. Bei bestehenden mehrjährigen Pflanzungen legen jährliche Vorlagen sowie einmalige Vorlagen am jährlichen Erntefenster beim Anlegen, Ändern oder Löschen einer Vorlage und beim Aktualisieren des Plans keine überfälligen Aufgaben für vergangene Termine an. Löschst du eine Vorlage später, bleiben bereits erledigte Aufgaben und manuell geänderte Daten erhalten.

## Kulturbibliothek

Die Kulturbibliothek enthält gemeinschaftlich gepflegte Kulturen, die alle Projekte nutzen können.

- **Importieren**: Übernimm eine Kultur als eigene Kopie in dein Projekt.
- **Aus Bibliothek übernehmen**: Ändert sich eine importierte Kultur in der Bibliothek, siehst du das bei deiner Kultur und entscheidest, welche Werte du übernimmst.
- **Mehrere Kulturen importieren**: Wähle in der Kulturbibliothek mehrere Kulturen aus und wähle **Importieren**. Die Vorschau zeigt zuerst, was eine **Entscheidung** braucht (**Prüfen**), dann die bereiten und die bereits verknüpften Kulturen. Sorten stehen eingeklappt unter ihrer Kultur. **Für alle** legt die Aktion fest, pro Zeile kannst du **Verknüpfen**, **Einmalig importieren** oder **Überspringen** wählen. Mit **Werte auswählen** bestimmst du, welche Werte aus der Bibliothek übernommen werden, mit **Auf Vorauswahl zurücksetzen** nimmst du das zurück.
- **Kulturart-Korrekturen der Bibliothek**: Ordnet die Moderation Einträge einer anderen Kulturart zu (etwa wenn „Salat“ in „Kopfsalat“ und „Römersalat“ aufgeteilt wird), entscheidest du in der Prüfung, ob deine verknüpften Kulturen folgen, auch selbst veröffentlichte; nur ein reines Ersetzen stellt sie automatisch um (siehe unten). Du erhältst pro Projekt eine Benachrichtigung; sie öffnet **Kulturart-Änderungen prüfen**, ebenso die Schaltfläche **Kulturart prüfen** an einer betroffenen Kultur. Wähle pro Kultur die vorgeschlagene oder eine andere Kulturart, **Beibehalten** oder **Später entscheiden**; **Alle Vorschläge übernehmen** setzt alle Vorschläge auf einmal. Die Kultur kann dabei umbenannt werden, eine Sorte erbt danach von der Kultur ihrer neuen Kulturart (fehlt sie im Projekt, wird sie aus der Bibliothek übernommen) und eine Kultur nimmt ihre Sorten mit. Würden zu prüfende Sorten ohne ihre Kultur zurückbleiben, zeigt die Prüfung, welche Werte sie verlieren, und du entscheidest auch für sie. **Anwenden** speichert vorher einen Wiederherstellungspunkt; **Rückgängig** in der folgenden Meldung stellt alles wieder her; wurden seither Sorten angelegt oder bearbeitet, deren geerbte Werte sich dadurch ändern können, nennt ein Dialog sie vorher zur Bestätigung. Solange sie von der des Eintrags abweicht, übernimmt **Aus Bibliothek übernehmen** keinen neuen Namen. Ersetzt die Bibliothek eine Kulturart nur durch eine andere, werden verknüpfte Kulturen automatisch umgestellt, sofern ihre ganze Gruppe ohne Rückfrage folgen kann; ihr Name bleibt. Die Benachrichtigung sagt es, und ein Admin kann es im Versionsverlauf rückgängig machen. Mit **Änderungen der Kulturbibliothek immer zuerst bestätigen** in den Projekteinstellungen (**Anbauplanung**) kommt auch das zuerst in die Prüfung. Hat die Moderation den verknüpften Eintrag dabei aus der Bibliothek entfernt, zeigt die Kultur **Eintrag ersetzt** und der Hinweis nennt, in welche Kulturarten er aufgegangen ist; öffnest du den alten Eintrag in der Kulturbibliothek, führen Schaltflächen zu den neuen Einträgen. Eine zusammengeführte oder ersetzte Kulturart bieten die Auswahllisten für neue Kulturen nicht mehr an; deine Kulturen behalten sie, und neue Sorten einer solchen Kultur bleiben möglich.
- **Fixieren**: Eigene Werte kannst du lokal fixieren. Sie werden bei Updates nicht überschrieben.
- **Mehrere Kulturen bearbeiten**: In der Mehrfachauswahl unter **Meine Kulturen** wählt das Kontrollkästchen in der Auswahlleiste alle sichtbaren Kulturen aus oder ab; eine Kultur ohne eigenen allgemeinen Eintrag zeigt, ob ihre Sorten ausgewählt sind. **Aus Bibliothek übernehmen** öffnet einen kompakten Bestätigungsdialog für alle ausgewählten Kulturen mit offenen Updates. Sichere Änderungen und fehlende Werte werden direkt übernommen, auch wenn eine Sorte den Wert bisher nur von ihrer Kultur übernimmt; Werte, die es in der Bibliothek nie gab, bleiben unverändert. Lokal fixierte Werte bleiben geschützt und bei Konflikten entscheidest du gesammelt oder einzeln. **Löschen** und **Farbe der Kultur verwenden** unter **Weitere Aktionen** wirken ebenfalls auf die Auswahl.
- **Teilen**: Mit **In Bibliothek teilen** veröffentlichst du eine eigene Kultur oder deine Verbesserungen. Je nach Art der Änderung erscheinen geteilte Inhalte direkt in der Bibliothek oder nach Prüfung durch die Moderation (siehe [Direkte Veröffentlichung, Prüfung und Beitragsstufen](manual:crops#direkte-veroffentlichung-prufung-und-beitragsstufen)). Die Entscheidung erhältst du als Benachrichtigung, mit der Rückmeldung der Moderation, falls es eine gibt. Die Moderation kann auch nur einen Teil deiner Werte übernehmen; die Benachrichtigung nennt dann, was übernommen wurde und was nicht. Pflichtangabe für die Veröffentlichung ist nur die Wachstumsdauer (bei mehrjährigen Kulturen genügt das jährliche Erntefenster); fehlt sie, trägst du sie direkt im Veröffentlichungsdialog ein; sie wird beim Veröffentlichen auch in deiner Kultur gespeichert. Gibt es für die Kulturart schon einen ähnlichen Sortennamen (zum Beispiel „Nantaise 2“ und „Nantaise 2/Milan“) oder trägt die Sorte den Namen der Kulturart, weist der Veröffentlichungsdialog darauf hin: Du kannst dich mit dem bestehenden Eintrag verknüpfen oder optional erklären, warum deine Sorte eigenständig ist. Der Hinweis blockiert nichts, die Moderation prüft die Sorte dann aber immer.
- **Beitragen**: Weicht eine verknüpfte Kultur von ihrem Eintrag ab, wählst du mit **Zur Bibliothek beitragen** gezielt die Werte aus, die du teilen willst. Alle anderen Werte bleiben nur in deinem Projekt. Werte, die eine Sorte nur von ihrer Kultur übernimmt, werden nicht als Sortenwerte geteilt; die Bibliothek ergänzt sie aus dem allgemeinen Eintrag. Änderst du eine Kultur weiter, während schon ein eigener Vorschlag in Prüfung ist, aktualisierst du über **Vorschlag aktualisieren** genau diesen offenen Vorschlag, statt doppelte Einträge anzulegen; unveränderte Werte werden nicht eingereicht.
- **Sprache der Notizen**: Beim Importieren übernimmt OpenFarmPlanner die Beschreibung in deiner Sprache (sonst Englisch, sonst eine andere verfügbare Sprache) und speichert diese Sprache an der Kultur. Teile geänderte Notizen in derselben Sprache, um genau diese Fassung zu aktualisieren; eigene Notizen landen in deiner Sprache. Stammen die Notizen als Ersatz aus einer anderen Sprache und teilst du sie geändert, fragt der Abgleichdialog, ob du sie als Version in deiner Sprache hinzufügen (vorausgewählt) oder die bestehende Sprachfassung verbessern willst.
- **Meine Beiträge**: Über die Schaltfläche **Meine Beiträge** oben in der Kulturbibliothek (auch direkt über Beitragsbenachrichtigungen und den Chip **Vorschlag in Prüfung** erreichbar) siehst du alle eigenen Beiträge mit Status, Feld-Diff, Entscheidung pro Feld und Rückmeldung der Moderation. Offene Beiträge kannst du nach Bestätigung zurückziehen. Einen selbst veröffentlichten Eintrag ziehst du direkt auf der Eintragsseite über **Weitere Aktionen** → **Aus Bibliothek zurückziehen** zurück; du kannst ihn später aus deiner Kultur heraus wieder veröffentlichen. Wird ein Eintrag aus der Kulturbibliothek zurückgezogen, schließen sich offene Vorschläge dazu automatisch (eigene als **Zurückgezogen**, fremde als **Geschlossen** mit Benachrichtigung). Projekt-Admins können zusätzlich lesend auf **Beiträge aus diesem Projekt** umschalten; Beiträge aus anderen Projekten bleiben dabei privat. Mit **Zurück zur Kulturbibliothek** oben in der Ansicht kehrst du zurück.
- **Quellen & Schutz**: Werte mit Quelle, Prüfung oder Schutz zeigen daneben ein kleines Status-Symbol (Buch für angegebene Quelle, Häkchen für geprüft/kuratiert, Schloss für geschützt); ein Klick oder Tippen öffnet Quelle, Status, Notiz und ggf. Geltungsbereich. Geschützte Werte (auch solche, die eine Sorte von ihrer Kulturart übernimmt) können nur über einen geprüften Änderungsvorschlag geändert werden; beim Ändern wird eine alte Quelle nie automatisch auf einen neuen Wert übertragen. Beim Veröffentlichen, Abgleichen oder Verknüpfen kannst du unter **Quelle angeben (optional)** mit einem Fingertipp angeben, woher die Werte stammen (eigene Erfahrung, Literatur / Merkblatt, Saatgutanbieter oder andere), und bei Bedarf eine Bezeichnung und einen Link ergänzen; über **Quelle für bestimmte Werte hinzufügen** gibst du für ausgewählte Werte eine abweichende Quelle an. Deine Quelle erscheint ohne Namen, solange du keinen öffentlichen Namen festgelegt hast; die Angabe ist freiwillig, ändert nicht, ob Werte direkt veröffentlicht oder geprüft werden, und bleibt ungeprüft, bis die Moderation sie bestätigt.
- **Nachrichten zu Beiträgen**: Braucht die Moderation vor der Entscheidung mehr Informationen, stellt sie eine Rückfrage; der Beitrag bleibt dabei offen und behält seinen Platz in der Liste, die Zeile zeigt **Rückfrage offen**. Du erhältst die Rückfrage mit ihrem Text als Benachrichtigung und antwortest unter **Meine Beiträge** im Beitrag mit **Antworten** (auch nach einer Entscheidung, selbst ohne Rückmeldung). Der Verlauf zeigt Rückfragen, Antworten und die Rückmeldung der Moderation in zeitlicher Reihenfolge; nur du und die Moderation sehen ihn. Eine Antwort ändert weder Status noch Werte. Nachrichten sind reiner Text mit höchstens 2000 Zeichen und lassen sich nicht bearbeiten oder löschen; nach fünf Nachrichten hintereinander antwortet zuerst die Moderation. Bei zurückgezogenen, geschlossenen oder zusammengeführten Beiträgen ist der Verlauf nur noch lesbar.

Einträge direkt in der Bibliothek bearbeiten können nur Moderatoren. Alle anderen tragen über ihre eigenen Kulturen bei; der Knopf **Bearbeiten** bleibt für sie deaktiviert.

Jede Änderung in der Bibliothek wird als Version gespeichert. Unter **Diskussionen** tauschst du dich mit anderen über einen Eintrag aus.

> Das Symbol neben einer Kultur zeigt ihren Stand: noch nicht geteilt, aktuell, neuere Version in der Bibliothek, abweichend oder wartet auf Freigabe.

### Direkte Veröffentlichung, Prüfung und Beitragsstufen

Beiträge aus eigenen Kulturen werden pro zusammengehöriger Feldgruppe bewertet. Ein einzelner Beitrag kann sich daher aufteilen: Unkritische Teile erscheinen sofort in der Bibliothek, der Rest wartet gesammelt als ein Vorschlag auf Prüfung durch die Moderation.

**Für Beitragende – was direkt erscheint und was geprüft wird:**

- **Direkt veröffentlicht** (im Browser auf der Stufe **Standard**):
  - wirklich fehlende Werte in unkritischen Feldgruppen (etwa Abstände, Wachstums- und Erntedauer, Keimungs- und Stratifikationsangaben, Nährstoff-, Licht- und Wasserbedarf, Winterhärte, Saatguttyp, Stück- oder Bundgewicht sowie Tausendkorngewicht);
  - ein Sortenwert, der dem bereits von der allgemeinen Kultur geerbten Wert entspricht;
  - neue, eindeutige Sorten und neue allgemeine Einträge für anerkannte Kulturarten (auch wenn eine Sorte zusammen mit ihrem neuen allgemeinen Eintrag veröffentlicht wird);
  - Änderungen oder Entfernungen eigener Werte in unkritischen Feldgruppen an einem eigenen Eintrag, solange ihn noch niemand sonst nutzt (keine Verknüpfung aus einem anderen Projekt, keine Version oder angenommene Änderung anderer, keine geprüften oder kuratierten Werte und bei einem allgemeinen Eintrag keine veröffentlichte Sorte anderer).
- **Zuerst von der Moderation geprüft:**
  - Änderungen an bestehenden Werten auf genutzten Einträgen sowie Sortenwerte, die einen von der allgemeinen Kultur geerbten Wert überschreiben;
  - das Entfernen von Werten auf genutzten Einträgen;
  - geschützte Werte (einschließlich geerbter geschützter Werte);
  - Freitext, Pflanzengesundheit (Schädlinge und Krankheiten), gute und schlechte Nachbarn, Anbauarten, Lebensdauer sowie Mengen- und Ertragsangaben außerhalb der unkritischen Feldgruppen (zum Beispiel Ertrag oder Saatgutmenge);
  - noch nicht freigegebene (vorgeschlagene) Kulturarten, mögliche Dubletten oder mehrdeutige Sortennamen (etwa ein ähnlicher Name oder der Name der Kulturart);
  - Beiträge über ein API-Token oder einen angemeldeten KI-Assistenten. Eine Quellenangabe ändert nicht, ob Werte direkt veröffentlicht oder geprüft werden.
- **Status unter Meine Beiträge:** **Direkt veröffentlicht** (*Nicht von der Moderation geprüft*) steht sofort in der Bibliothek, kann aber nachträglich von der Moderation geprüft, zurückgenommen oder als neuer Eintrag entfernt werden. **Zurückgenommen** zeigt, dass die Moderation einen direkt veröffentlichten Beitrag rückgängig gemacht hat (spätere Änderungen anderer bleiben dabei erhalten); du erhältst dazu eine Benachrichtigung. **In Prüfung** wartet auf eine Entscheidung und lässt sich bis dahin zurückziehen. **Angenommen**, **Teilweise angenommen** und **Abgelehnt** zeigen die Entscheidung der Moderation samt eventueller Rückmeldung. **Zurückgezogen**, **Geschlossen** und **Zusammengeführt** stehen für von dir zurückgezogene, automatisch geschlossene oder mit einem anderen Eintrag zusammengeführte Vorschläge. Wurde ein Beitrag aufgeteilt, verweisen beide Teile aufeinander.

**Beitragsstufen:**

- **Standard**: die Voreinstellung für jedes Konto. Es gelten die oben beschriebenen Regeln.
- **Vertrauenswürdig**: wird ausschließlich manuell durch Moderatoren vergeben; es gibt keine automatische Hochstufung nach Alter, Aktivität oder Beitragszahl. Vertrauenswürdige Konten dürfen zusätzlich ungeschützte Werte direkt ändern, Anbauarten ergänzen und auf eigenen ungenutzten Einträgen eigene Werte entfernen. Geschützte Werte, Entfernungen auf genutzten Einträgen, Namens- oder Zuordnungsänderungen, mögliche Dubletten sowie vorgeschlagene Kulturarten bleiben auch für sie in Prüfung. Die Stufe **Vertrauenswürdig** verleiht keine Moderationsrechte und schaltet den direkten Knopf **Bearbeiten** nicht frei.
- **Eingeschränkte Stufen**: Moderatoren können für ein Konto festlegen, dass jeder Beitrag zuerst geprüft wird (**Prüfung erforderlich**), oder Beiträge zur Kulturbibliothek sperren (**Beiträge gesperrt**). Eigene Projekte, Importe und private Kulturen bleiben davon unberührt.

**Moderation:** Wie du Moderator wirst, Beiträge prüfst und die Rolle wieder abgibst, steht unter [Kulturbibliothek moderieren](manual:library-moderation).

## Kulturen importieren und exportieren

Mit **Import/Export** tauschst du Kulturen als Tabelle aus. Details findest du unter [Import und Export](manual:import-and-export).
