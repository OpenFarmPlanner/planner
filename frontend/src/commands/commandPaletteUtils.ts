import { textContainsTerm, tokenizeSearchQuery } from '../search/searchText';
import type { CommandSpec } from './types';

/**
 * The global search's matching (docs/search.md): normalized query terms, each
 * of which has to occur in the label, the subtitle, an alias or the group.
 * Search-only results (settings, documentation) need a query.
 */
export function filterCommands(commands: CommandSpec[], query: string): CommandSpec[] {
  const terms = tokenizeSearchQuery(query);
  if (terms.length === 0) {
    return commands.filter((command) => !command.searchOnly);
  }

  return commands.filter((command) => {
    const fields = [command.label, command.subtitle, command.group, ...command.keywords];
    return terms.every((term) => fields.some((field) => textContainsTerm(field, term)));
  });
}

export interface CommandGroupWithOffset {
  group: string;
  commands: CommandSpec[];
  startIndex: number;
}

export function addGroupOffsets(groups: Array<{ group: string; commands: CommandSpec[] }>): CommandGroupWithOffset[] {
  return groups.reduce<CommandGroupWithOffset[]>((accumulator, group) => {
    const startIndex = accumulator.length === 0
      ? 0
      : accumulator[accumulator.length - 1].startIndex + accumulator[accumulator.length - 1].commands.length;

    accumulator.push({
      ...group,
      startIndex,
    });
    return accumulator;
  }, []);
}
