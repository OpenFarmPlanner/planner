/**
 * The chapters of the public user manual (#2346) and their localized paths.
 *
 * Pure data, free of DOM/React/Vite imports like `seo/seoConfig.ts`, which
 * turns every entry into a public page. Chapter texts live as Markdown in
 * `content/<language>/<chapter>.md`; titles and descriptions in the `home`
 * namespace under `manual.chapters.<chapter>`.
 */

/** Chapters in reading order. `overview` is the manual's start page. */
export const MANUAL_CHAPTER_IDS = [
  'overview',
  'getting-started',
  'season-cycle',
  'moving-from-spreadsheets',
  'terms',
  'entry-by-role',
  'working-as-a-team',
  'projects-and-seasons',
  'growing-areas',
  'crops',
  'planting-plans',
  'graphic',
  'harvest-and-yield',
  'purchasing',
  'import-and-export',
  'ai-assistants',
  'library-moderation',
  'shortcuts-and-gestures',
  'faq',
] as const;

export type ManualChapterId = (typeof MANUAL_CHAPTER_IDS)[number];

/** The public page id of a manual chapter, as registered in `PUBLIC_PAGES`. */
export type ManualPageId = 'manual' | `manual-${Exclude<ManualChapterId, 'overview'>}`;

export const MANUAL_LANGUAGES = ['de', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'sv'] as const;
export type ManualLanguage = (typeof MANUAL_LANGUAGES)[number];

/** The manual's root path per language; chapters live one segment below it. */
export const MANUAL_ROOT_PATHS: Readonly<Record<ManualLanguage, string>> = {
  de: '/handbuch',
  en: '/en/manual',
  fr: '/fr/manuel',
  es: '/es/manual',
  it: '/it/manuale',
  pt: '/pt/manual',
  nl: '/nl/handleiding',
  sv: '/sv/handbok',
};

/** Chapter slugs per language: plain ASCII, lowercase, hyphen-separated. */
const CHAPTER_SLUGS: Readonly<Record<Exclude<ManualChapterId, 'overview'>, Readonly<Record<ManualLanguage, string>>>> = {
  'getting-started': {
    de: 'erste-schritte', en: 'getting-started', fr: 'premiers-pas', es: 'primeros-pasos',
    it: 'primi-passi', pt: 'primeiros-passos', nl: 'aan-de-slag', sv: 'kom-igang',
  },
  'season-cycle': {
    de: 'saisonkreislauf', en: 'season-cycle', fr: 'cycle-de-saison', es: 'ciclo-de-temporada',
    it: 'ciclo-stagionale', pt: 'ciclo-da-epoca', nl: 'seizoenscyclus', sv: 'sasongens-gang',
  },
  'moving-from-spreadsheets': {
    de: 'umzug-aus-tabellen', en: 'moving-from-spreadsheets', fr: 'migrer-depuis-des-tableurs', es: 'migrar-desde-hojas-de-calculo',
    it: 'passare-dai-fogli-di-calcolo', pt: 'migrar-de-folhas-de-calculo', nl: 'overstappen-van-spreadsheets', sv: 'fran-kalkylblad',
  },
  terms: {
    de: 'begriffe', en: 'terms', fr: 'termes', es: 'terminos-clave',
    it: 'termini-chiave', pt: 'termos-chave', nl: 'begrippen', sv: 'begrepp',
  },
  'entry-by-role': {
    de: 'einstieg-nach-aufgabenbereich', en: 'entry-by-role', fr: 'demarrer-par-role', es: 'empezar-por-funcion',
    it: 'iniziare-per-ruolo', pt: 'comecar-por-funcao', nl: 'starten-per-taakgebied', sv: 'efter-roll',
  },
  'working-as-a-team': {
    de: 'im-team-arbeiten', en: 'working-as-a-team', fr: 'travailler-en-equipe', es: 'trabajar-en-equipo',
    it: 'lavorare-in-squadra', pt: 'trabalhar-em-equipa', nl: 'samenwerken-in-een-team', sv: 'samarbete',
  },
  'projects-and-seasons': {
    de: 'projekte-und-saisonen', en: 'projects-and-seasons', fr: 'projets-et-saisons', es: 'proyectos-y-temporadas',
    it: 'progetti-e-stagioni', pt: 'projetos-e-epocas', nl: 'projecten-en-seizoenen', sv: 'projekt-och-sasonger',
  },
  'growing-areas': {
    de: 'anbauflaechen', en: 'growing-areas', fr: 'surfaces-de-culture', es: 'superficies-de-cultivo',
    it: 'superfici-coltivate', pt: 'areas-de-cultivo', nl: 'teeltoppervlakken', sv: 'odlingsytor',
  },
  crops: {
    de: 'kulturen', en: 'crops', fr: 'cultures', es: 'cultivos',
    it: 'colture', pt: 'culturas', nl: 'gewassen', sv: 'grodor',
  },
  'planting-plans': {
    de: 'anbauplaene', en: 'planting-plans', fr: 'plan-de-culture', es: 'plan-de-cultivos',
    it: 'piano-colturale', pt: 'plano-de-cultivo', nl: 'teeltplan', sv: 'odlingsplaner',
  },
  graphic: {
    de: 'grafik', en: 'graphic', fr: 'graphique', es: 'grafico',
    it: 'grafica', pt: 'grafico', nl: 'grafisch', sv: 'grafik',
  },
  'harvest-and-yield': {
    de: 'ernte-und-ertrag', en: 'harvest-and-yield', fr: 'recolte-et-rendement', es: 'cosecha-y-rendimiento',
    it: 'raccolta-e-resa', pt: 'colheita-e-rendimento', nl: 'oogst-en-opbrengst', sv: 'skord-och-avkastning',
  },
  purchasing: {
    de: 'beschaffung', en: 'purchasing', fr: 'approvisionnement', es: 'aprovisionamiento',
    it: 'approvvigionamento', pt: 'aprovisionamento', nl: 'inkoop', sv: 'inkop',
  },
  'import-and-export': {
    de: 'import-und-export', en: 'import-and-export', fr: 'import-et-export', es: 'importacion-y-exportacion',
    it: 'importazione-ed-esportazione', pt: 'importacao-e-exportacao', nl: 'import-en-export', sv: 'import-och-export',
  },
  'ai-assistants': {
    de: 'ki-assistenten', en: 'ai-assistants', fr: 'assistants-ia', es: 'asistentes-de-ia',
    it: 'assistenti-ia', pt: 'assistentes-de-ia', nl: 'ai-assistenten', sv: 'ai-assistenter',
  },
  'library-moderation': {
    de: 'kulturbibliothek-moderieren', en: 'moderating-the-crop-library', fr: 'moderer-la-bibliotheque-de-cultures', es: 'moderar-la-biblioteca-de-cultivos',
    it: 'moderare-la-biblioteca-delle-colture', pt: 'moderar-a-biblioteca-de-culturas', nl: 'gewassenbibliotheek-modereren', sv: 'moderera-grodbiblioteket',
  },
  'shortcuts-and-gestures': {
    de: 'tastenkuerzel-und-gesten', en: 'shortcuts-and-gestures', fr: 'raccourcis-et-gestes', es: 'atajos-y-gestos',
    it: 'scorciatoie-e-gesti', pt: 'atalhos-e-gestos', nl: 'sneltoetsen-en-gebaren', sv: 'kortkommandon-och-gester',
  },
  faq: {
    de: 'haeufige-fragen', en: 'faq', fr: 'questions-frequentes', es: 'preguntas-frecuentes',
    it: 'domande-frequenti', pt: 'perguntas-frequentes', nl: 'veelgestelde-vragen', sv: 'vanliga-fragor',
  },
};

/** The camelCase key of a chapter in the `home` namespace (`manual.chapters.<key>`). */
export function manualChapterKey(chapter: ManualChapterId): string {
  return chapter.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

export function manualPageId(chapter: ManualChapterId): ManualPageId {
  return chapter === 'overview' ? 'manual' : `manual-${chapter}`;
}

export function manualChapterFromPageId(pageId: string): ManualChapterId | null {
  if (pageId === 'manual') return 'overview';
  const chapter = pageId.startsWith('manual-') ? pageId.slice('manual-'.length) : '';
  return (MANUAL_CHAPTER_IDS as readonly string[]).includes(chapter) && chapter !== 'overview'
    ? chapter as ManualChapterId
    : null;
}

export function manualChapterPath(chapter: ManualChapterId, language: ManualLanguage): string {
  const root = MANUAL_ROOT_PATHS[language];
  return chapter === 'overview' ? root : `${root}/${CHAPTER_SLUGS[chapter][language]}`;
}

export function manualChapterPaths(chapter: ManualChapterId): Record<ManualLanguage, string> {
  return Object.fromEntries(
    MANUAL_LANGUAGES.map((language) => [language, manualChapterPath(chapter, language)]),
  ) as Record<ManualLanguage, string>;
}

/**
 * The chapter each page help (`?`) links to. Keys are the `HelpPageKey`s of
 * `components/help/PageHelp.tsx`; a test keeps both lists in step.
 */
export const PAGE_HELP_MANUAL_CHAPTERS = {
  dashboard: 'getting-started',
  locations: 'growing-areas',
  fields: 'growing-areas',
  beds: 'growing-areas',
  areas: 'growing-areas',
  crops: 'crops',
  cropLibrary: 'crops',
  moderation: 'library-moderation',
  plantingPlans: 'planting-plans',
  calendar: 'planting-plans',
  seedDemand: 'purchasing',
  youngPlantDemand: 'purchasing',
  suppliers: 'purchasing',
  graphical: 'graphic',
  yieldOverview: 'harvest-and-yield',
  projectSettings: 'projects-and-seasons',
} as const satisfies Record<string, ManualChapterId>;
