import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import PageHelp from '../components/help/PageHelp';
import { manualChapterPath } from '../manual/manualChapters';
import { UsCustomaryProject } from './helpers/unitSystem';

describe('PageHelp', () => {
  it('renders compact planting plans help without structured sections', async () => {
    render(<PageHelp pageKey="plantingPlans" />);

    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));

    expect(await screen.findByText('Hier planst du, welche Kultur wann auf welchem Beet angebaut wird.')).toBeInTheDocument();
    expect(screen.getByText('Einträge können direkt in der Tabelle erstellt und bearbeitet werden.', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Mit „Passende Beete anzeigen“ siehst du Beete, die im Zeitraum frei sind und zur Fruchtfolge passen.', { exact: false })).toBeInTheDocument();

    expect(screen.queryByText('Bedienung')).not.toBeInTheDocument();
    expect(screen.queryByText('Zusammenhang mit anderen Seiten')).not.toBeInTheDocument();
    expect(screen.queryByText('Symbole und Bedienelemente')).not.toBeInTheDocument();
    expect(screen.queryByText('Anbauplan hinzufügen')).not.toBeInTheDocument();
    expect(screen.queryByText(/•/)).not.toBeInTheDocument();
  });

  it('renders compact dashboard help without structured sections', async () => {
    render(<PageHelp pageKey="dashboard" />);

    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));

    expect(await screen.findByText(/Die Aufgabenübersicht zeigt gespeicherte Aufgaben der aktiven Saison/)).toBeInTheDocument();
    expect(screen.getByText(/über das Kartenmenü änderst du den Status auch mit der Tastatur/)).toBeInTheDocument();
    expect(screen.queryByText('Bedienung')).not.toBeInTheDocument();
    expect(screen.queryByText('Hinweis')).not.toBeInTheDocument();
    expect(screen.queryByText(/•/)).not.toBeInTheDocument();
  });

  it('renders compact areas list help without obsolete symbol guidance', async () => {
    render(<PageHelp pageKey="areas" />);

    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));

    expect(await screen.findByText('Hier verwaltest du die Flächenstruktur deines Betriebs – vom Standort über Parzellen bis zu einzelnen Beeten.')).toBeInTheDocument();
    expect(screen.getByText('Neue Standorte, Parzellen und Beete können über das', { exact: false })).toBeInTheDocument();
    expect(screen.getByTestId('AddIcon')).toBeInTheDocument();
    expect(screen.getByText('hinzugefügt werden, das beim Überfahren eines Elements mit der Maus erscheint.', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Einträge können direkt in der Tabelle bearbeitet werden. Über das', { exact: false })).toBeInTheDocument();
    expect(screen.getByTestId('AgricultureIcon')).toBeInTheDocument();
    expect(screen.getByText('Weitere Aktionen wie Umbenennen oder Entfernen findest du im Kontextmenü per Rechtsklick.', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Beim Behalten bleiben erfasste Arbeiten ihrer Fläche zugeordnet, reine Planungen werden frei.', { exact: false })).toBeInTheDocument();
    expect(screen.queryByText('Bedienung')).not.toBeInTheDocument();
    expect(screen.queryByText('Zusammenhang mit anderen Seiten')).not.toBeInTheDocument();
    expect(screen.queryByText('Symbole und Bedienelemente')).not.toBeInTheDocument();
    expect(screen.queryByText(/•/)).not.toBeInTheDocument();
  });

  it('renders graphical fields help for the location selector and editing action above the drawing', async () => {
    render(<PageHelp pageKey="graphical" />);

    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));

    expect(await screen.findByText('Wähle den Standort in der Werkzeugleiste über der Grafik.', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('In „Anbauplanung“ planst du Pflanzen, mit „Flächen bearbeiten“ änderst du seine Anordnung.', { exact: false }))
      .toBeInTheDocument();
    expect(screen.getByText('Modus „Flächen bearbeiten“: Flächen hinzufügen, verschieben und ändern')).toBeInTheDocument();
    // The save status and the layout warning replace the former Save button and Layout check (#1993).
    expect(screen.getByTestId('CloudDoneOutlinedIcon')).toBeInTheDocument();
    expect(screen.getByTestId('WarningAmberIcon')).toBeInTheDocument();
    expect(screen.getByTestId('EditOutlinedIcon')).toBeInTheDocument();
    // The stem/canopy explanation moved here from the individual-plant panel (#1575).
    expect(screen.getByText('Der Punkt zeigt die Stammposition. Der durchscheinende Kreis zeigt den Pflanzendurchmesser.'))
      .toBeInTheDocument();
    expect(screen.queryByText('Modus')).not.toBeInTheDocument();
    expect(screen.queryByText('Ansicht')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bearbeiten' })).not.toBeInTheDocument();
  });

  it('renders crops help with vertical more-actions icon and without separate delete symbol', async () => {
    render(<PageHelp pageKey="crops" />);

    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));

    expect(await screen.findByText('Weitere Aktionen öffnen')).toBeInTheDocument();
    expect(screen.getAllByTestId('MoreVertIcon').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/^•\s*Über\s+erreichst du weitere Aktionen/)).toBeInTheDocument();
    expect(screen.getByText('erreichst du weitere Aktionen wie Versionen, Export oder das Löschen der ausgewählten Kultur.', { exact: false })).toBeInTheDocument();
    expect(screen.queryByText(/⋯/)).not.toBeInTheDocument();
    expect(screen.queryByText('Kultur entfernen')).not.toBeInTheDocument();
    expect(screen.queryByText('Kulturbibliothek öffnen')).not.toBeInTheDocument();
    expect(screen.queryByTestId('PublicIcon')).not.toBeInTheDocument();
    expect(screen.getByText('Entspricht dem aktuellen Stand in der Kulturbibliothek')).toBeInTheDocument();
    expect(screen.getAllByTestId('crop-library-status-circle')).toHaveLength(5);
    expect(screen.getByTestId('PushPinIcon')).toBeInTheDocument();
  });

  it.each(['crops', 'cropLibrary'] as const)('describes perennial harvest timing in %s page help', async pageKey => {
    render(<PageHelp pageKey={pageKey} />);
    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));

    expect(await screen.findByText('Mehrjährige Kulturen')).toBeInTheDocument();
    expect(screen.getByText(/reicht das Erntefenster ins nächste Jahr/)).toBeInTheDocument();
    expect(screen.getByText(/Jahre bis zur ersten Ernte zählen ab dem Pflanzdatum/)).toBeInTheDocument();
  });

  it('renders compact calendar help without controls or icon guidance', async () => {
    render(<PageHelp pageKey="calendar" />);

    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));

    expect(await screen.findByText('Der Anbaukalender visualisiert die zeitliche Planung deiner Anbaupläne. So erkennst du Belegungen, Anzuchtphasen, Erntezeiträume und mögliche Überschneidungen.')).toBeInTheDocument();
    expect(screen.getByText('Fahre über Einträge, um weitere Details anzuzeigen.')).toBeInTheDocument();

    expect(screen.queryByText('Bedienung')).not.toBeInTheDocument();
    expect(screen.queryByText('Zusammenhang mit anderen Seiten')).not.toBeInTheDocument();
    expect(screen.queryByText('Symbole und Bedienelemente')).not.toBeInTheDocument();
    expect(screen.queryByText('Zwischen Ansichten wechseln')).not.toBeInTheDocument();
    expect(screen.queryByText(/Drag & Drop/)).not.toBeInTheDocument();
    expect(screen.queryByText(/•/)).not.toBeInTheDocument();
  });

  it('renders compact seed demand help without supplier or package control guidance', async () => {
    render(<PageHelp pageKey="seedDemand" />);

    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));

    expect(await screen.findByText(/Hier siehst du, wie viel Saatgut du für die Anbaupläne der aktiven Saison brauchst/)).toBeInTheDocument();
    expect(screen.getByText(/Korn\/Pflanze/)).toBeInTheDocument();
    expect(screen.getByText(/die Anzuchtansicht zeigt nur die eigene Anzucht/)).toBeInTheDocument();

    expect(screen.queryByText('Bedienung')).not.toBeInTheDocument();
    expect(screen.queryByText('Zusammenhang mit anderen Seiten')).not.toBeInTheDocument();
    expect(screen.queryByText('Symbole und Bedienelemente')).not.toBeInTheDocument();
    expect(screen.queryByText('Lieferant pro Kultur festlegen')).not.toBeInTheDocument();
    expect(screen.queryByText('Empfohlene Packungskombinationen prüfen')).not.toBeInTheDocument();
    expect(screen.queryByText(/•/)).not.toBeInTheDocument();
  });

  it('keeps seed demand help aligned across all 7 locales for workflows and rate units (#1098)', async () => {
    const expectations: Record<string, RegExp[]> = {
      de: [/Direktsaat/, /eigener Anzucht/, /Jungpflanzenbedarf/, /g\/m²/, /Korn\/lfm/, /Korn\/Pflanze/, /Anzuchtansicht zeigt nur/],
      en: [/direct sowing/, /raise yourself/, /young plant demand/, /g\/m²/, /seeds\/running m/, /seeds\/plant/, /propagation view shows only/],
      fr: [/semis direct/, /autoproduits/, /besoin en plants/, /g\/m²/, /graines\/m linéaire/, /graines\/plant/, /vue Pépinière ne concerne que/],
      es: [/siembra directa/, /plantel propio/, /necesidad de plantel/, /g\/m²/, /semillas\/m lineal/, /semillas\/planta/, /vista Semillero muestra solo/],
      it: [/semina diretta/, /autoprodotte/, /fabbisogno di piantine/, /g\/m²/, /semi\/m lineare/, /semi\/pianta/, /vista vivaio mostra solo/],
      nl: [/directe zaai/, /zelf opkweekt/, /plantgoedbehoefte/, /g\/m²/, /zaden\/strekkende m/, /zaden\/plant/, /opkweekweergave toont alleen/],
      pt: [/sementeira direta/, /viveiro próprio/, /plantas de viveiro/, /g\/m²/, /sementes\/m linear/, /sementes\/planta/, /vista de viveiro mostra apenas/],
    };

    for (const [lang, patterns] of Object.entries(expectations)) {
      const bundle = await import(`../i18n/locales/${lang}/help.json`);
      const { intro, seedsPerRunningMeter } = bundle.default.pages.seedDemand;
      const text = intro.replace('{{weightPerArea}}', 'g/m²').replace('{{seedsPerRow}}', seedsPerRunningMeter);
      for (const pattern of patterns) {
        expect(text, `${lang} missing ${pattern}`).toMatch(pattern);
      }
    }
  });

  it('names US customary seed rates in the seed demand help of such a project (#3231)', async () => {
    render(<UsCustomaryProject><PageHelp pageKey="seedDemand" /></UsCustomaryProject>);
    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));
    const intro = await screen.findByText(/oz\/100 ft²/);
    expect(intro).toHaveTextContent('Korn/ft');
    expect(intro).not.toHaveTextContent('m²');
  });

  it('explains bed metres and the plant count in the units of the project (#3231)', async () => {
    const { unmount } = render(<PageHelp pageKey="plantingPlans" />);
    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));
    expect(await screen.findByText(/3 Reihen à 5 m mit 25 cm Abstand ergeben 15 m Reihen und 3 × 20 = 60 Pflanzen/)).toBeInTheDocument();
    expect(screen.getByText(/„Beetmeter“.*sonst kg/)).toBeInTheDocument();
    unmount();

    render(<UsCustomaryProject><PageHelp pageKey="plantingPlans" /></UsCustomaryProject>);
    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));
    expect(await screen.findByText(/3 Reihen à 20 ft mit 12 in Abstand ergeben 60 ft Reihen und 3 × 20 = 60 Pflanzen/)).toBeInTheDocument();
    expect(screen.getByText(/„Beetfuß“.*sonst lb/)).toBeInTheDocument();
  });

  it('renders compact suppliers help without icon guidance', async () => {
    render(<PageHelp pageKey="suppliers" />);

    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));

    expect(await screen.findByText('Hier verwaltest du deine Lieferanten.')).toBeInTheDocument();
    expect(screen.getByText('Lieferanten können in Kulturen hinterlegt werden, um kulturspezifische Artikel- und Verpackungsinformationen zu erfassen.')).toBeInTheDocument();

    expect(screen.queryByText('Bedienung')).not.toBeInTheDocument();
    expect(screen.queryByText('Symbole und Bedienelemente')).not.toBeInTheDocument();
    expect(screen.queryByText('Lieferanten hinzufügen')).not.toBeInTheDocument();
    expect(screen.queryByText('Lieferantendaten ändern')).not.toBeInTheDocument();
    expect(screen.queryByText('Lieferanten entfernen')).not.toBeInTheDocument();
    expect(screen.queryByText(/•/)).not.toBeInTheDocument();
  });

  it('links to the matching user manual chapter in a new tab', async () => {
    render(<PageHelp pageKey="seedDemand" />);

    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));

    const link = await screen.findByRole('link', { name: 'Mehr dazu im Handbuch' });
    expect(link).toHaveAttribute('href', manualChapterPath('purchasing', 'de'));
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('explains the key moderation terms and links to the moderator guide (#3214)', async () => {
    render(<PageHelp pageKey="moderation" />);

    fireEvent.click(screen.getByRole('button', { name: 'Hilfe anzeigen' }));

    for (const term of [/Kulturart: eine Pflanze/, /Synonym: ein anderer Name/, /Sorte: eine Variante/, /Beitragsstufe: legt fest/]) {
      expect(await screen.findByText(term)).toBeInTheDocument();
    }
    expect(screen.getByRole('link', { name: 'Mehr dazu im Handbuch' }))
      .toHaveAttribute('href', manualChapterPath('library-moderation', 'de'));
  });
});
