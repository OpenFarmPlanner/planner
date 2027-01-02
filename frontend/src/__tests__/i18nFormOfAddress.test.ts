/**
 * French addresses the user with "vous", Portuguese in the polite third person
 * (docs/i18n-glossary.md, "Form of address"). Of the imperatives, only verbs
 * that start instructions in the app are listed: elsewhere the same form
 * describes something ("Copia os valores…", "Indica a área…").
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SOURCE_DIR = path.resolve(__dirname, '..');

const anyOf = (words: string): RegExp => new RegExp(`(?<!\\p{L})(?:${words})(?!\\p{L})`, 'u');

const INFORMAL = {
  fr: {
    words: anyOf('[Tt]u|[Tt]oi|[Tt]on|[Tt]a|[Tt]es|[Tt]e'),
    imperatives: anyOf('Choisis|Clique|Consulte|Indique|Réessaie|Saisis|Sélectionne|Vérifie'),
  },
  pt: {
    words: anyOf('[Tt]u|[Tt]i|[Tt]eus?|[Tt]uas?|[Vv]ocê|[Dd]eves|[Pp]odes|[Pp]recisas|[Qq]ueres|[Tt]ens'),
    imperatives: anyOf('Atualiza|Confirma|Escolhe|Fecha|Indica|Introduz|Recarrega|Revê|Seleciona|Tenta|Verifica'),
  },
} as const;

function findMatches(directory: string, pattern: RegExp): string[] {
  return fs.readdirSync(path.join(SOURCE_DIR, directory)).flatMap((file) => (
    fs.readFileSync(path.join(SOURCE_DIR, directory, file), 'utf8').split('\n').flatMap((line, index) => {
      const match = pattern.exec(line.replace(/^\s*"[\w.]+":\s*/, ''));
      return match ? [`${file}:${index + 1} ${match[0]}`] : [];
    })
  ));
}

describe.each(['fr', 'pt'] as const)('form of address in %s', (code) => {
  it.each([`i18n/locales/${code}`, `manual/content/${code}`])('has no informal words in %s', (directory) => {
    expect(findMatches(directory, INFORMAL[code].words)).toEqual([]);
  });

  it('has no informal instructions in the app', () => {
    expect(findMatches(`i18n/locales/${code}`, INFORMAL[code].imperatives)).toEqual([]);
  });
});
