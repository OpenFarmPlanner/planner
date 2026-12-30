import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import noHardcodedStyleValuesRule from './eslint-rules/no-hardcoded-style-values.js'
import noHardcodedUiStringsRule from './eslint-rules/no-hardcoded-ui-strings.js'

const themeTokenPlugin = {
  rules: {
    'no-hardcoded-style-values': noHardcodedStyleValuesRule,
  },
};

const i18nPlugin = {
  rules: {
    'no-hardcoded-ui-strings': noHardcodedUiStringsRule,
  },
};

// A spinner that appears in a button's icon slot crashes React on pages
// translated by the browser (docs/i18n.md, "Browser translation").
const conditionalSpinnerIcon = {
  selector: 'JSXAttribute[name.name=/^(startIcon|endIcon)$/] :matches(ConditionalExpression, LogicalExpression) JSXOpeningElement[name.name="CircularProgress"]',
  message: 'Use the Button props `loading` and `loadingPosition="start"` instead of a conditional spinner icon - it crashes on pages translated by the browser.',
};

const useDateFormatHelper = 'Format calendar dates with utils/dateFormat (numbers only, in the notation of the UI language).';
const localeDateFormatting = [
  'Property[key.name=/^(dateStyle|timeStyle)$/]',
  'CallExpression[callee.property.name="toLocaleDateString"]',
  'CallExpression[callee.property.name="toLocaleString"][callee.object.callee.name="Date"]',
].map((selector) => ({ selector, message: useDateFormatHelper }));

export default defineConfig([
  // ESLint 10 no longer implicitly skips every dotfolder/build-cache
  // directory the way earlier versions did — `.vite`'s prebundled deps
  // (@mui_material.js etc.) started getting linted as plain JS and failing
  // with "rule not found" errors for rules this config never enables.
  // List every local build/tooling output explicitly instead of relying on
  // implicit defaults that can change across major versions.
  globalIgnores(['dist', 'dist-staging', 'dist-ssr', '.vite', 'coverage', 'mutation-report']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: { 'theme-tokens': themeTokenPlugin, i18n: i18nPlugin },
    rules: {
      // Kept at `warn` deliberately, so that `quality.sh` can treat every
      // remaining ESLint error as a build failure (see scripts/quality.sh).
      //
      // This rule arrived with eslint-plugin-react-hooks 7 and fires on
      // patterns this app cannot express any other way: loading data on
      // mount, consuming a `?create=1` / `?planId=` deep link and then
      // rewriting the URL, and restoring sidebar or column state from
      // localStorage. All three legitimately need an effect — none of them
      // can run during render — so promoting this to an error would mean
      // roughly twenty inline `eslint-disable` comments, which trains
      // everyone (people and coding agents alike) to reach for a suppression
      // instead of thinking.
      //
      // The genuine findings behind it — derived state that was being pushed
      // into state from an effect — were fixed rather than silenced. Revisit
      // this if the project adopts a data-fetching library, which would
      // remove most of what is left.
      'react-hooks/set-state-in-effect': 'warn',

      // Tooltips must go through AppTooltip so they hide themselves while a
      // context menu is open (see components/contextMenu/contextMenuOpenState.ts).
      // MUI's Tooltip has no idea about app context menus and would cover them.
      'no-restricted-imports': ['error', {
        paths: [
          {
            name: '@mui/material',
            importNames: ['Tooltip'],
            message: "Use AppTooltip from 'components/AppTooltip' instead - it hides tooltips while a context menu is open.",
          },
          {
            name: '@mui/material/Tooltip',
            message: "Use AppTooltip from 'components/AppTooltip' instead - it hides tooltips while a context menu is open.",
          },
        ],
      }],

      'no-restricted-syntax': ['error', conditionalSpinnerIcon],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/**/__tests__/**',
      'src/gantt-chart/**',
      'src/theme.ts',
      // Provider logo colours are part of the vendors' brand artwork.
      'src/components/auth/providerIcons.tsx',
    ],
    rules: {
      // Tests, the theme definition, and vendored Gantt sources are excluded
      // because literals are data or are authoritative there. Maintained UI
      // code has no remaining findings, so regressions fail lint immediately.
      'theme-tokens/no-hardcoded-style-values': 'error',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/__tests__/**', 'src/gantt-chart/**'],
    rules: {
      'i18n/no-hardcoded-ui-strings': 'error',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/__tests__/**', 'src/utils/dateFormat.ts'],
    rules: {
      // Calendar dates are numbers in the notation of the UI language
      // (docs/i18n.md, "Formatting").
      'no-restricted-syntax': ['error', conditionalSpinnerIcon, ...localeDateFormatting],
    },
  },
  {
    // AppTooltip is the one place allowed to build on MUI's Tooltip.
    files: ['src/components/AppTooltip.tsx'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
  {
    // Vendored from react-modern-gantt (see src/gantt-chart/README.md), which
    // was linted under its own, more lenient rule set. Keep that leniency
    // scoped to this directory instead of rewriting its switch statements.
    // The react-hooks entries are here for the same reason: they are the
    // React Compiler rules that arrived with eslint-plugin-react-hooks 7 and
    // fire on the library's existing code, which this repository does not
    // maintain.
    files: ['src/gantt-chart/**/*.{ts,tsx}'],
    rules: {
      'no-case-declarations': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'react-hooks/purity': 'warn',
      'react-hooks/refs': 'warn',
    },
  },
])
