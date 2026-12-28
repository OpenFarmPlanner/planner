import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import eslintConfig from '../../eslint.config.js';

const rule = eslintConfig.find((entry) => entry.rules?.['no-restricted-syntax'])?.rules?.['no-restricted-syntax'];

const linter = new Linter();
const config: Parameters<Linter['verify']>[1][number] = {
  files: ['**/*.jsx'],
  languageOptions: {
    ecmaVersion: 2020,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
  rules: { 'no-restricted-syntax': rule },
};

const lint = (source: string) => linter.verify(source, [config], { filename: 'component.jsx' });

describe('conditional spinner icons in buttons (#2946)', () => {
  it.each([
    '<Button startIcon={saving ? <CircularProgress size={16} /> : undefined} />',
    '<Button startIcon={saving ? <CircularProgress size={16} /> : <AddIcon />} />',
    '<Button startIcon={!saving ? <AddIcon /> : <CircularProgress></CircularProgress>} />',
    '<Button endIcon={saving && <CircularProgress />} />',
    '<Button endIcon={saving && <Box><CircularProgress /></Box>} />',
  ])('rejects %s', (source) => {
    const messages = lint(source);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ ruleId: 'no-restricted-syntax', severity: 2 });
    expect(messages[0].message).toContain('loadingPosition="start"');
  });

  it.each([
    '<Button loading={saving} loadingPosition="start" loadingIndicator={<CircularProgress size={14} />} />',
    '<Button startIcon={open ? <ExpandLessIcon /> : <ExpandMoreIcon />} />',
    '<Chip icon={loading ? <CircularProgress size={14} /> : <CheckIcon />} />',
    '<div>{loading && <CircularProgress />}</div>',
  ])('allows %s', (source) => {
    expect(lint(source)).toEqual([]);
  });
});
