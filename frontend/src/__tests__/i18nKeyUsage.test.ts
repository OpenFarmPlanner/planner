/**
 * Pre-release CI guard for translation key usage (#2833).
 *
 * `i18nKeyParity.test.ts` ensures every supported language defines the same
 * keys as the German reference bundle (`de`). This suite closes the remaining
 * gap:
 * 1. Every statically resolvable translation key in `frontend/src` (`t('…')`,
 *    `i18n.t('…')`, `getFixedT(…)('…')`, `<Trans i18nKey="…" />`, label-map
 *    objects, `namespace:key` forms, plural base keys, statically resolvable
 *    template prefixes/ternaries) must exist in the German reference bundle.
 * 2. Backend-driven dynamic field-label families (public-crop comparison/update
 *    fields and crop history fields) are pinned through the shared fixture
 *    `tests/fixtures/i18n_field_labels.json` so adding a backend field without
 *    a frontend label fails CI before release.
 * 3. Core enum-driven dynamic key families are checked directly against `de`.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { TFunction } from 'i18next';
import * as ts from '@typescript/native/ast';
import { API } from '@typescript/native/sync';
import { afterAll, describe, expect, it } from 'vitest';

import fieldLabelFixture from '../../../tests/fixtures/i18n_field_labels.json';
import type { CropLossCause, CropLossType, CropLossUnit } from '../api/types';
import {
  getPublicCropComparisonFieldLabel,
  getPublicCropFormUnitFieldLabel,
} from '../crop-library/components/publicCropLibrary/formatters';
import {
  GERMINATION_LIGHT_REQUIREMENTS,
  GERMINATION_NUMBER_FIELDS,
  GERMINATION_TYPES,
  TEMPERATURE_REQUIREMENTS,
} from '../crops/germination';
import { HISTORY_FIELD_LABEL_KEYS } from '../crops/historyFieldLabels';
import {
  PLANNING_TYPES,
  SITE_HEALTH_CHOICES,
  SITE_HEALTH_FIELDS,
} from '../crops/siteHealth';
import {
  TIMING_WINDOW_DECADES,
  TIMING_WINDOW_KINDS,
} from '../crops/timingWindows';
import { HARVEST_UNITS } from '../harvests/harvestDisplay';
import i18n from '../i18n/config';
import { getCropFieldLabel } from '../pages/cropsHistoryUtils';
import { PUBLIC_PAGES } from '../seo/seoConfig';
import { testMeasurements } from './helpers/measurements';

const SRC_DIR = path.resolve(__dirname, '..');
const DE_LOCALES_DIR = path.resolve(__dirname, '../i18n/locales/de');
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

type ReferenceBundle = Map<string, Set<string>>;

interface MissingKeyFinding {
  file: string;
  line: number;
  key: string;
  namespaces: readonly string[] | 'ANY';
  source: string;
}

interface AllowlistEntry {
  issue: `#${number}`;
  reason: string;
}

/**
 * Explicit allowlist for any large pre-existing missing-key gap that cannot be
 * fixed in the current PR. Every entry must link an open tracking issue; stale
 * entries fail the test so fixed keys are removed promptly.
 */
const MISSING_KEY_ALLOWLIST: Readonly<Record<string, AllowlistEntry>> = {};

function loadGermanReferenceBundle(): ReferenceBundle {
  const bundle: ReferenceBundle = new Map();
  for (const file of fs.readdirSync(DE_LOCALES_DIR)) {
    if (!file.endsWith('.json')) continue;
    const namespace = file.replace(/\.json$/, '');
    const raw = JSON.parse(fs.readFileSync(path.join(DE_LOCALES_DIR, file), 'utf8')) as unknown;
    const keys = new Set<string>();
    const walk = (value: unknown, prefix: string): void => {
      if (Array.isArray(value)) {
        if (prefix) keys.add(prefix);
        value.forEach((entry, index) => walk(entry, prefix ? `${prefix}.${index}` : `${index}`));
      } else if (value !== null && typeof value === 'object') {
        if (prefix) keys.add(prefix);
        for (const [prop, entry] of Object.entries(value)) {
          walk(entry, prefix ? `${prefix}.${prop}` : prop);
        }
      } else if (prefix) {
        keys.add(prefix);
        if (PLURAL_SUFFIX.test(prefix)) {
          keys.add(prefix.replace(PLURAL_SUFFIX, ''));
        }
      }
    };
    walk(raw, '');
    bundle.set(namespace, keys);
  }
  return bundle;
}

function hasBundleKey(
  bundle: ReferenceBundle,
  nsList: readonly string[] | null,
  rawKey: string,
): boolean {
  if (rawKey.includes(':')) {
    const colon = rawKey.indexOf(':');
    const ns = rawKey.slice(0, colon);
    const key = rawKey.slice(colon + 1);
    return bundle.get(ns)?.has(key) ?? false;
  }
  const candidates = nsList ?? [...bundle.keys()];
  return candidates.some((ns) => bundle.get(ns)?.has(rawKey) ?? false);
}

// TypeScript 7 parses in its native compiler process, so every parse is a round
// trip: one API session serves the whole suite, no file is parsed twice, and
// every parsed tree is released once it has been read.
const typescriptApi = new API({ cwd: SRC_DIR });
afterAll(() => typescriptApi.close());

function parseSource(fileName: string, code: string) {
  return typescriptApi.createSourceFile(path.resolve(SRC_DIR, fileName), code, {
    scriptKind: fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  });
}

// Text pre-filters that spare the parser round trip for files which cannot
// contribute. They must stay supersets of what the AST passes react to; any
// `\u` escape could spell one of these names, so such files are always parsed.
//
// A finding needs a `t(…)`/`i18n.t(…)` call, a translator obtained through
// `getFixedT` or a `TFunction` parameter (which may have any name), or an
// `i18nKey` attribute. `useTranslation` only binds a property called `t`.
const MAY_USE_TRANSLATIONS = /\bt\b|getFixedT|TFunction|i18nKey|\\u/;

function mayUseTranslations(code: string): boolean {
  return MAY_USE_TRANSLATIONS.test(code);
}

// A namespace constant needs a literal equal to a namespace name. Any backslash
// could be an escape inside that literal.
function namespaceLiteralPattern(bundle: ReferenceBundle): RegExp {
  return new RegExp(`(['"\`])(?:${[...bundle.keys()].join('|')})\\1|\\\\`);
}

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['__tests__', 'gantt-chart', 'locales'].includes(entry.name)) continue;
      walkSourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function unwrapExpr(node: ts.Expression | undefined): ts.Expression | undefined {
  let cur = node;
  while (
    cur
    && (
      ts.isAsExpression(cur)
      || ts.isSatisfiesExpression(cur)
      || ts.isParenthesizedExpression(cur)
      || ts.isNonNullExpression(cur)
    )
  ) {
    cur = cur.expression;
  }
  return cur;
}

function extractStringArrayOrString(
  node: ts.Expression | undefined,
  nsConsts?: ReadonlyMap<string, readonly string[]>,
): readonly string[] | null {
  const n = unwrapExpr(node);
  if (!n) return null;
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return [n.text];
  if (ts.isArrayLiteralExpression(n)) {
    const values: string[] = [];
    for (const el of n.elements) {
      const u = unwrapExpr(el);
      if (u && (ts.isStringLiteral(u) || ts.isNoSubstitutionTemplateLiteral(u))) {
        values.push(u.text);
      }
    }
    return values.length === n.elements.length && values.length > 0 ? values : null;
  }
  if (ts.isIdentifier(n) && nsConsts?.has(n.text)) {
    return nsConsts.get(n.text) ?? null;
  }
  return null;
}

function getNsFromOptions(
  arg: ts.Expression | undefined,
  nsConsts: ReadonlyMap<string, readonly string[]>,
): readonly string[] | null {
  const n = unwrapExpr(arg);
  if (!n || !ts.isObjectLiteralExpression(n)) return null;
  for (const prop of n.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'ns') {
      return extractStringArrayOrString(prop.initializer, nsConsts);
    }
  }
  return null;
}

function hasDefaultValueOption(arg: ts.Expression | undefined): boolean {
  const n = unwrapExpr(arg);
  if (!n) return false;
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return true;
  if (ts.isObjectLiteralExpression(n)) {
    return n.properties.some(
      (prop) => ts.isPropertyAssignment(prop)
        && ts.isIdentifier(prop.name)
        && (prop.name.text === 'defaultValue' || prop.name.text.startsWith('defaultValue_')),
    );
  }
  return false;
}

function isFunctionLike(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return (
    ts.isFunctionDeclaration(node)
    || ts.isFunctionExpression(node)
    || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node)
  );
}

interface ScopeFrame {
  translators: Map<string, readonly string[] | null>;
  constStrings: Map<string, readonly string[]>;
  constObjects: Map<string, readonly { value: string; line: number }[]>;
}

function lookupInScopes<T>(scopes: readonly ScopeFrame[], pick: (frame: ScopeFrame) => Map<string, T>, name: string): T | undefined {
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    const map = pick(scopes[i]);
    if (map.has(name)) return map.get(name);
  }
  return undefined;
}

function resolveStaticStrings(
  expr: ts.Expression | undefined,
  scopes: readonly ScopeFrame[],
): readonly string[] | null {
  const n = unwrapExpr(expr);
  if (!n) return null;
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return [n.text];
  if (ts.isIdentifier(n)) {
    return lookupInScopes(scopes, (frame) => frame.constStrings, n.text) ?? null;
  }
  if (ts.isConditionalExpression(n)) {
    const whenTrue = resolveStaticStrings(n.whenTrue, scopes);
    const whenFalse = resolveStaticStrings(n.whenFalse, scopes);
    if (whenTrue && whenFalse) return [...whenTrue, ...whenFalse];
    return null;
  }
  if (ts.isTemplateExpression(n)) {
    let acc: string[] = [n.head.text];
    for (const span of n.templateSpans) {
      const parts = resolveStaticStrings(span.expression, scopes);
      if (!parts) return null;
      const next: string[] = [];
      for (const prefix of acc) {
        for (const part of parts) {
          next.push(prefix + part + span.literal.text);
        }
      }
      acc = next;
      if (acc.length > 64) return null;
    }
    return acc;
  }
  return null;
}

function collectNamespaceConstants(
  sf: ts.SourceFile,
  bundle: ReferenceBundle,
  result: Map<string, readonly string[]>,
): void {
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const arr = extractStringArrayOrString(decl.initializer);
      if (arr && arr.every((ns) => bundle.has(ns))) {
        result.set(decl.name.text, arr);
      }
    }
  }
}

function scanSourceForMissingTranslationKeys(
  fileLabel: string,
  code: string,
  bundle: ReferenceBundle,
  exportedNsConsts: ReadonlyMap<string, readonly string[]>,
): MissingKeyFinding[] {
  const retained = parseSource(fileLabel, code);
  try {
    return scanSourceFile(retained.sourceFile, fileLabel, bundle, exportedNsConsts);
  } finally {
    retained.dispose();
  }
}

/**
 * Parses each relevant file once. Scanning starts only after all files were
 * read, because it needs the namespace constants of the whole tree.
 */
function scanFilesForMissingTranslationKeys(
  files: readonly string[],
  bundle: ReferenceBundle,
): MissingKeyFinding[] {
  const mayDeclareNamespace = namespaceLiteralPattern(bundle);
  const exportedNsConsts = new Map<string, readonly string[]>();
  const toScan: { label: string; retained: ReturnType<typeof parseSource> }[] = [];
  try {
    for (const file of files) {
      const code = fs.readFileSync(file, 'utf8');
      const declares = mayDeclareNamespace.test(code);
      const uses = mayUseTranslations(code);
      if (!declares && !uses) continue;

      const retained = parseSource(file, code);
      if (declares) collectNamespaceConstants(retained.sourceFile, bundle, exportedNsConsts);
      if (uses) {
        toScan.push({ label: path.relative(SRC_DIR, file), retained });
      } else {
        retained.dispose();
      }
    }
    return toScan.flatMap(({ label, retained }) => (
      scanSourceFile(retained.sourceFile, label, bundle, exportedNsConsts)
    ));
  } finally {
    for (const { retained } of toScan) retained.dispose();
  }
}

function scanSourceFile(
  sf: ts.SourceFile,
  fileLabel: string,
  bundle: ReferenceBundle,
  exportedNsConsts: ReadonlyMap<string, readonly string[]>,
): MissingKeyFinding[] {
  const findings: MissingKeyFinding[] = [];
  const nsConsts = new Map<string, readonly string[]>(exportedNsConsts);
  const checkedMaps = new Set<string>();

  const createFrame = (): ScopeFrame => ({
    translators: new Map(),
    constStrings: new Map(),
    constObjects: new Map(),
  });

  const scopes: ScopeFrame[] = [createFrame()];

  const registerParams = (params: readonly ts.ParameterDeclaration[], frame: ScopeFrame): void => {
    for (const param of params) {
      if (ts.isIdentifier(param.name)) {
        if (
          param.type
          && ts.isTypeReferenceNode(param.type)
          && ts.isIdentifier(param.type.typeName)
          && param.type.typeName.text === 'TFunction'
        ) {
          const ta = param.type.typeArguments?.[0];
          if (ta && ts.isLiteralTypeNode(ta) && ts.isStringLiteral(ta.literal)) {
            frame.translators.set(param.name.text, [ta.literal.text]);
          } else if (ta && ts.isTupleTypeNode(ta)) {
            const ns = ta.elements
              .map((el) => (ts.isLiteralTypeNode(el) && ts.isStringLiteral(el.literal) ? el.literal.text : null))
              .filter((value): value is string => value !== null);
            frame.translators.set(param.name.text, ns.length > 0 ? ns : null);
          } else {
            frame.translators.set(param.name.text, null);
          }
        } else if (param.name.text === 't') {
          frame.translators.set('t', null);
        }
      } else if (ts.isObjectBindingPattern(param.name)) {
        for (const el of param.name.elements) {
          if (el.name && ts.isIdentifier(el.name) && el.name.text === 't') {
            frame.translators.set('t', null);
          }
        }
      }
    }
  };

  const registerLocalDecls = (container: ts.Node, frame: ScopeFrame): void => {
    const scan = (node: ts.Node): void => {
      if (node !== container && isFunctionLike(node)) return;
      if (ts.isVariableDeclaration(node) && node.initializer) {
        const init = unwrapExpr(node.initializer);
        if (init && ts.isCallExpression(init)) {
          const expr = init.expression;
          const callee = ts.isIdentifier(expr)
            ? expr.text
            : ts.isPropertyAccessExpression(expr)
              ? expr.name.text
              : '';
          if (callee === 'useTranslation') {
            const ns = extractStringArrayOrString(init.arguments[0], nsConsts) ?? ['common'];
            if (ts.isObjectBindingPattern(node.name)) {
              for (const el of node.name.elements) {
                const propName = el.propertyName && ts.isIdentifier(el.propertyName)
                  ? el.propertyName.text
                  : el.name && ts.isIdentifier(el.name)
                    ? el.name.text
                    : '';
                if (propName === 't' && el.name && ts.isIdentifier(el.name)) {
                  frame.translators.set(el.name.text, ns);
                }
              }
            }
          } else if (callee === 'getFixedT' && ts.isIdentifier(node.name)) {
            const ns = extractStringArrayOrString(init.arguments[1], nsConsts) ?? ['common'];
            frame.translators.set(node.name.text, ns);
          }
        } else if (ts.isIdentifier(node.name) && init) {
          const nsArr = extractStringArrayOrString(init, nsConsts);
          if (nsArr && nsArr.every((ns) => bundle.has(ns))) {
            nsConsts.set(node.name.text, nsArr);
          }
          if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
            frame.constStrings.set(node.name.text, [init.text]);
          } else if (ts.isConditionalExpression(init)) {
            const vals = resolveStaticStrings(init, scopes);
            if (vals) frame.constStrings.set(node.name.text, vals);
          } else if (ts.isObjectLiteralExpression(init)) {
            const entries: { value: string; line: number }[] = [];
            for (const prop of init.properties) {
              if (!ts.isPropertyAssignment(prop)) continue;
              const val = unwrapExpr(prop.initializer);
              if (val && (ts.isStringLiteral(val) || ts.isNoSubstitutionTemplateLiteral(val))) {
                entries.push({
                  value: val.text,
                  line: sf.getLineAndCharacterOfPosition(val.getStart(sf)).line + 1,
                });
              }
            }
            if (entries.length > 0) {
              frame.constObjects.set(node.name.text, entries);
            }
          }
        }
      }
      node.forEachChild(scan);
    };
    scan(container);
  };

  registerLocalDecls(sf, scopes[0]);

  const visit = (node: ts.Node): void => {
    let pushed = false;
    if (isFunctionLike(node)) {
      const frame = createFrame();
      registerParams(node.parameters, frame);
      scopes.push(frame);
      if (node.body) registerLocalDecls(node.body, frame);
      pushed = true;
    }

    if (ts.isCallExpression(node)) {
      let fnName: string | null = null;
      let boundNs: readonly string[] | null | undefined;
      if (ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        const found = lookupInScopes(scopes, (frame) => frame.translators, name);
        if (found !== undefined) {
          fnName = name;
          boundNs = found;
        }
      } else if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 't') {
        const obj = node.expression.expression;
        if (ts.isIdentifier(obj) && (obj.text === 'i18n' || obj.text === 'i18next')) {
          fnName = 'i18n.t';
          boundNs = ['common'];
        }
      }

      if (fnName && node.arguments.length >= 1) {
        const arg0 = node.arguments[0];
        const optNs = getNsFromOptions(node.arguments[1], nsConsts);
        const nsList = optNs ?? boundNs ?? null;
        const hasDef = hasDefaultValueOption(node.arguments[1]);
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

        const recordIfMissing = (key: string, reportLine = line, source = fnName): void => {
          if (!key || hasDef) return;
          if (!hasBundleKey(bundle, nsList, key)) {
            findings.push({
              file: fileLabel,
              line: reportLine,
              key,
              namespaces: nsList ?? 'ANY',
              source,
            });
          }
        };

        const inspectExpr = (expr: ts.Expression): void => {
          const u = unwrapExpr(expr);
          if (!u) return;
          if (ts.isStringLiteral(u) || ts.isNoSubstitutionTemplateLiteral(u)) {
            recordIfMissing(u.text);
          } else if (ts.isTemplateExpression(u)) {
            const resolved = resolveStaticStrings(u, scopes);
            if (resolved) {
              for (const str of resolved) recordIfMissing(str);
            }
          } else if (ts.isArrayLiteralExpression(u)) {
            const items = u.elements
              .map((el) => unwrapExpr(el))
              .filter((el): el is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => (
                Boolean(el && (ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el)))
              ))
              .map((el) => el.text);
            if (items.length === u.elements.length && items.length > 0 && !hasDef) {
              if (!items.some((item) => hasBundleKey(bundle, nsList, item))) {
                findings.push({
                  file: fileLabel,
                  line,
                  key: items.join(' | '),
                  namespaces: nsList ?? 'ANY',
                  source: fnName,
                });
              }
            }
          } else if (ts.isConditionalExpression(u)) {
            inspectExpr(u.whenTrue);
            inspectExpr(u.whenFalse);
          } else if (
            ts.isBinaryExpression(u)
            && (
              u.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
              || u.operatorToken.kind === ts.SyntaxKind.BarBarToken
            )
          ) {
            inspectExpr(u.left);
            inspectExpr(u.right);
          } else if (ts.isElementAccessExpression(u) && ts.isIdentifier(u.expression)) {
            const mapName = u.expression.text;
            const entries = lookupInScopes(scopes, (frame) => frame.constObjects, mapName);
            const cacheKey = `${mapName}:${JSON.stringify(nsList)}`;
            if (entries && !checkedMaps.has(cacheKey)) {
              checkedMaps.add(cacheKey);
              for (const entry of entries) {
                recordIfMissing(entry.value, entry.line, `${fnName}(${mapName}[…])`);
              }
            }
          }
        };

        inspectExpr(arg0);
      }
    }

    if (ts.isJsxOpeningLikeElement(node)) {
      let i18nKeyAttr: ts.JsxAttribute | undefined;
      let nsAttr: ts.JsxAttribute | undefined;
      for (const attr of node.attributes.properties) {
        if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name)) continue;
        if (attr.name.text === 'i18nKey') i18nKeyAttr = attr;
        if (attr.name.text === 'ns') nsAttr = attr;
      }
      if (i18nKeyAttr?.initializer) {
        let keyStr: string | null = null;
        if (ts.isStringLiteral(i18nKeyAttr.initializer)) {
          keyStr = i18nKeyAttr.initializer.text;
        } else if (
          ts.isJsxExpression(i18nKeyAttr.initializer)
          && i18nKeyAttr.initializer.expression
          && ts.isStringLiteral(i18nKeyAttr.initializer.expression)
        ) {
          keyStr = i18nKeyAttr.initializer.expression.text;
        }
        let nsList: readonly string[] | null = lookupInScopes(scopes, (frame) => frame.translators, 't') ?? ['common'];
        if (nsAttr?.initializer) {
          if (ts.isStringLiteral(nsAttr.initializer)) {
            nsList = [nsAttr.initializer.text];
          } else if (ts.isJsxExpression(nsAttr.initializer) && nsAttr.initializer.expression) {
            nsList = extractStringArrayOrString(nsAttr.initializer.expression, nsConsts) ?? nsList;
          }
        }
        if (keyStr && !hasBundleKey(bundle, nsList, keyStr)) {
          const line = sf.getLineAndCharacterOfPosition(i18nKeyAttr.getStart(sf)).line + 1;
          findings.push({
            file: fileLabel,
            line,
            key: keyStr,
            namespaces: nsList ?? 'ANY',
            source: '<Trans>',
          });
        }
      }
    }

    node.forEachChild(visit);
    if (pushed) scopes.pop();
  };

  visit(sf);
  return findings;
}

const referenceBundle = loadGermanReferenceBundle();

describe('static translation key scanner', () => {
  it('catches missing literal, namespaced, Trans, and label-map keys while accepting plural bases and explicit fallbacks', () => {
    const sample = `
      const LABELS = { ok: 'actions.save', broken: 'actions.doesNotExist' } as const;
      export function Sample({ kind }: { kind: keyof typeof LABELS }) {
        const { t } = useTranslation('common');
        const { t: tPlans } = useTranslation('plantingPlans');
        t('actions.save');
        t('actions.retry');
        t('crops:missing.namespaced');
        t('actions.optional', { defaultValue: 'Fallback' });
        tPlans('search.count', { count: 2 });
        t(LABELS[kind]);
        return <Trans i18nKey="missing.transKey" ns="common" />;
      }
    `;
    const findings = scanSourceForMissingTranslationKeys('Sample.tsx', sample, referenceBundle, new Map());
    expect(findings.map((finding) => finding.key)).toEqual([
      'actions.retry',
      'crops:missing.namespaced',
      'actions.doesNotExist',
      'missing.transKey',
    ]);
  });

  it.each([
    ["const { t } = useTranslation(); t('missing.key');"],
    ["i18n?.t ('missing.key')"],
    ["function f(t) { t?.('missing.key'); }"],
    ["const { t: tx } = useTranslation(); tx('missing.key');"],
    ["const tx = i18n.getFixedT('de'); tx('missing.key');"],
    ["function f(tx: TFunction) { tx('missing.key'); }"],
    ["const x = <Trans i18nKey=\"missing.key\" />;"],
    ["function f(\\u0074) { \\u0074('missing.key'); }"],
  ])('does not pre-filter away %s', (sample) => {
    expect(mayUseTranslations(sample)).toBe(true);
    expect(
      scanSourceForMissingTranslationKeys('Sample.tsx', sample, referenceBundle, new Map()),
    ).toHaveLength(1);
  });

  it('pre-filters namespace constants by their literal', () => {
    const pattern = namespaceLiteralPattern(referenceBundle);
    for (const sample of ["'crops'", '["common"]', '`crops`', "'cro\\x70s'"]) {
      expect(pattern.test(`export const NS = ${sample};`), sample).toBe(true);
    }
  });

  it('verifies every statically resolvable key in frontend/src exists in the German reference bundle', () => {
    const allFindings = scanFilesForMissingTranslationKeys(
      walkSourceFiles(SRC_DIR),
      referenceBundle,
    );

    const allowlistKeys = new Set(Object.keys(MISSING_KEY_ALLOWLIST));
    const observedAllowlisted = new Set<string>();
    const unexpected: string[] = [];

    for (const finding of allFindings) {
      const id = `${finding.file}:${finding.key}`;
      if (allowlistKeys.has(id)) {
        observedAllowlisted.add(id);
      } else {
        const nsInfo = Array.isArray(finding.namespaces) ? finding.namespaces.join(',') : finding.namespaces;
        unexpected.push(`${finding.file}:${finding.line} [${finding.source}, ns=${nsInfo}] "${finding.key}"`);
      }
    }

    const staleAllowlist = [...allowlistKeys].filter((entry) => !observedAllowlisted.has(entry));
    expect(unexpected, 'missing translation keys found in frontend/src').toEqual([]);
    expect(staleAllowlist, 'remove fixed entries from MISSING_KEY_ALLOWLIST').toEqual([]);
  });
});

describe('backend-driven field-label parity (shared fixture)', () => {
  const tDeCrops = i18n.getFixedT('de', 'crops') as TFunction<'crops'>;

  it('resolves every public-crop editable, copy, and compared field in tests/fixtures/i18n_field_labels.json', () => {
    const fields = [
      ...new Set([
        ...fieldLabelFixture.public_crop_editable_fields,
        ...fieldLabelFixture.crop_copy_fields,
        ...fieldLabelFixture.public_crop_extra_compared_fields,
      ]),
    ].sort();

    for (const field of fields) {
      for (const resolver of [getPublicCropComparisonFieldLabel, getPublicCropFormUnitFieldLabel]) {
        const calledKeys: string[] = [];
        const trackedT = ((key: string, options?: Record<string, unknown>) => {
          calledKeys.push(key);
          return tDeCrops(key, options);
        }) as TFunction;

        const label = resolver(field, trackedT, testMeasurements());
        expect(calledKeys, `public-crop field "${field}" must resolve via an explicit i18n key`).toHaveLength(1);
        expect(
          hasBundleKey(referenceBundle, ['crops'], calledKeys[0]),
          `missing de key "${calledKeys[0]}" for public-crop field "${field}"`,
        ).toBe(true);
        expect(label.trim().length, `empty label for "${field}"`).toBeGreaterThan(0);
      }
    }
  });

  it('maps every user-facing crop history and crop-loss field in tests/fixtures/i18n_field_labels.json', () => {
    const requiredHistoryFields = [
      ...new Set([
        ...fieldLabelFixture.crop_history_fields,
        ...fieldLabelFixture.crop_history_virtual_fields,
        ...fieldLabelFixture.crop_loss_history_fields,
      ]),
    ].sort();

    const fallbackLabel = tDeCrops('history.fieldLabels.fallback');
    for (const field of requiredHistoryFields) {
      const mappedKey = HISTORY_FIELD_LABEL_KEYS[field];
      expect(mappedKey, `missing HISTORY_FIELD_LABEL_KEYS entry for backend history field "${field}"`).toBeTruthy();
      expect(
        hasBundleKey(referenceBundle, ['crops'], mappedKey),
        `missing de key "${mappedKey}" for history field "${field}"`,
      ).toBe(true);
      expect(getCropFieldLabel(field, tDeCrops, testMeasurements())).not.toBe(fallbackLabel);
    }

    for (const [field, key] of Object.entries(HISTORY_FIELD_LABEL_KEYS)) {
      expect(
        hasBundleKey(referenceBundle, ['crops'], key),
        `HISTORY_FIELD_LABEL_KEYS.${field} points to missing de key "${key}"`,
      ).toBe(true);
    }
  });
});

describe('dynamic translation key families against German reference bundle', () => {
  it('covers site health, germination, timing windows, harvests, crop losses, plant health, and public SEO pages', () => {
    const missing: string[] = [];
    const check = (ns: string, key: string): void => {
      if (!hasBundleKey(referenceBundle, [ns], key)) {
        missing.push(`${ns}:${key}`);
      }
    };

    for (const field of SITE_HEALTH_FIELDS) {
      check('crops', `siteHealth.fields.${field}`);
    }
    for (const field of ['life_cycle', 'planning_type', 'recommended_planning_type', 'standing_time_years']) {
      check('crops', `siteHealth.fields.${field}`);
    }
    for (const [field, values] of Object.entries(SITE_HEALTH_CHOICES)) {
      for (const value of values) check('crops', `siteHealth.values.${field}.${value}`);
    }
    for (const planningType of PLANNING_TYPES) {
      check('crops', `siteHealth.values.planning_type.${planningType}`);
      check('plantingPlans', `planningTypes.${planningType}`);
    }

    for (const field of [
      ...GERMINATION_NUMBER_FIELDS,
      'germination_temperature_requirement',
      'germination_light_requirement',
      'germination_types',
      'germination_pretreatment',
    ]) {
      check('crops', `germination.fields.${field}`);
    }
    for (const value of TEMPERATURE_REQUIREMENTS) {
      check('crops', `germination.values.germination_temperature_requirement.${value}`);
    }
    for (const value of GERMINATION_LIGHT_REQUIREMENTS) {
      check('crops', `germination.values.germination_light_requirement.${value}`);
    }
    for (const value of GERMINATION_TYPES) {
      check('crops', `germination.types.${value}`);
    }

    for (const kind of TIMING_WINDOW_KINDS) {
      check('crops', `timingWindows.kinds.${kind}`);
    }
    for (const decade of TIMING_WINDOW_DECADES) {
      check('crops', `timingWindows.decades.${decade}`);
    }

    for (const kind of ['pest', 'pathogen', 'disease', 'group'] as const) {
      check('crops', `plantHealthCatalogue.kinds.${kind}`);
    }
    for (const status of ['proposed', 'published', 'rejected', 'archived'] as const) {
      check('crops', `plantHealthCatalogue.statuses.${status}`);
    }

    for (const unit of HARVEST_UNITS) {
      check('harvests', `units.${unit}`);
      check('crops', `form.harvestUnits.${unit}`);
    }

    for (const unit of ['lb', 'oz']) check('harvests', `units.${unit}`);

    const cropLossTypes: readonly CropLossType[] = ['partial', 'total'];
    for (const type of cropLossTypes) check('plantingPlans', `cropLosses.types.${type}`);
    const cropLossCauses: readonly CropLossCause[] = ['frost', 'drought', 'waterlogging', 'pests', 'disease', 'other'];
    for (const cause of cropLossCauses) {
      check('plantingPlans', `cropLosses.causes.${cause}`);
    }
    const cropLossUnits: readonly CropLossUnit[] = ['plants', 'percent', 'sqm'];
    for (const unit of cropLossUnits) {
      check('plantingPlans', `cropLosses.units.${unit}`);
    }
    for (const status of ['conflict', 'accepted', 'hint', 'info', 'ok']) {
      check('plantingPlans', `rotation.status.${status}`);
    }

    for (const page of PUBLIC_PAGES) {
      check('home', page.titleKey);
      check('home', page.descriptionKey);
    }

    expect(missing).toEqual([]);
  });
});
