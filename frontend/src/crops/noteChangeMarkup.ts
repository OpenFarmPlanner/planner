/**
 * Marks changed words in rendered Markdown. It works on the parsed element
 * tree, never on Markdown or HTML strings, so links, lists and emphasis stay
 * intact and nothing in a note can turn into markup.
 */

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { TEXT_CHANGE_LABEL_CLASS, type TextChangeKind, type TextChangeLabels } from '../components/text/textChangeMarks';
import type { TextRange } from '../utils/textComparison';

export interface NoteChangeMarkup {
  kind: TextChangeKind;
  /** Character ranges in the visible text, see `readVisibleText`. */
  ranges: readonly TextRange[];
  /** Offset of the first change, marked for measuring whether it is visible. */
  anchor: number | null;
  /** Offset the shortened text starts at; `0` keeps everything. */
  excerptStart: number;
  labels: TextChangeLabels & { omitted: string };
}

interface TreeNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: TreeNode[];
}

interface Segment {
  node: TreeNode;
  parent: TreeNode;
  start: number;
}

const BLOCK_TAGS = new Set([
  'blockquote', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'li', 'ol', 'p', 'pre', 'section',
  'table', 'td', 'th', 'tr', 'ul',
]);
/** Elements a shortened text never starts inside of. */
const WHOLE_TAGS = new Set(['a', 'code', 'del', 'em', 'ins', 'pre', 'strong', 'sup', 'tr']);
const EXCERPT_TAG = 'data-excerpt-start';

/** Text nodes in reading order; raw HTML is shown as text by `react-markdown`. */
function readSegments(tree: TreeNode): { segments: Segment[]; text: string } {
  const segments: Segment[] = [];
  let text = '';
  const separate = () => {
    if (text && !text.endsWith('\n')) text += '\n';
  };
  const visit = (node: TreeNode, parent: TreeNode) => {
    if (node.type === 'text' || node.type === 'raw') {
      segments.push({ node, parent, start: text.length });
      text += node.value ?? '';
      return;
    }
    const block = BLOCK_TAGS.has(node.tagName ?? '');
    if (block) separate();
    node.children?.forEach((child) => visit(child, node));
    if (block) separate();
  };
  tree.children?.forEach((child) => visit(child, tree));
  return { segments, text };
}

/**
 * The text a reader sees for `markdown`, as the offsets of the marks count it.
 * Parses with the same extension as `RichTextViewer`.
 */
export function readVisibleText(markdown: string): string {
  let visible = '';
  const capture = () => (tree: TreeNode) => {
    visible = readSegments(tree).text;
  };
  // `ReactMarkdown` is synchronous and free of hooks; only the parsed tree is needed.
  ReactMarkdown({ children: markdown.trim(), remarkPlugins: [remarkGfm], rehypePlugins: [capture] });
  return visible;
}

const element = (tagName: string, properties: Record<string, unknown>, value?: string): TreeNode => ({
  type: 'element',
  tagName,
  properties,
  children: value === undefined ? [] : [{ type: 'text', value }],
});

const label = (value: string): TreeNode => element('span', { className: [TEXT_CHANGE_LABEL_CLASS] }, value);

function markedNode(text: string, { kind, labels }: NoteChangeMarkup): TreeNode {
  return {
    ...element(kind === 'added' ? 'ins' : 'del', { dataChange: kind }),
    children: [label(`${labels.start} `), { type: 'text', value: text }, label(` ${labels.end}`)],
  };
}

function markSegments(tree: TreeNode, markup: NoteChangeMarkup): void {
  const { segments } = readSegments(tree);
  // Markers never go into the line breaks between list items or table rows.
  const content = segments.filter(({ node }) => node.value?.trim());
  const holder = (offset: number) => content.find(({ node, start }) => offset < start + (node.value?.length ?? 0))
    ?? content[content.length - 1];
  const markers = [
    ...(markup.anchor === null ? [] : [{ offset: markup.anchor, node: element('span', { dataChangeAnchor: true }) }]),
    ...(markup.excerptStart > 0 ? [{ offset: markup.excerptStart, node: element('span', { [EXCERPT_TAG]: true }) }] : []),
  ].map((marker) => ({ ...marker, segment: holder(marker.offset) }));

  content.forEach((segment) => {
    const { node, parent, start } = segment;
    const value = node.value ?? '';
    const local = (offset: number) => Math.min(Math.max(offset - start, 0), value.length);
    const ranges = markup.ranges
      .map((range) => ({ start: local(range.start), end: local(range.end) }))
      .filter((range) => value.slice(range.start, range.end).trim());
    const inserts = markers
      .filter((marker) => marker.segment === segment)
      .map((marker) => ({ at: local(marker.offset), node: marker.node }));
    if (ranges.length === 0 && inserts.length === 0) return;

    const cuts = [...new Set([
      0, value.length, ...ranges.flatMap((range) => [range.start, range.end]), ...inserts.map((insert) => insert.at),
    ])].sort((a, b) => a - b);
    const parts: TreeNode[] = [];
    cuts.forEach((from, index) => {
      parts.push(...inserts.filter((insert) => insert.at === from).map((insert) => insert.node));
      const to = cuts[index + 1];
      if (to === undefined) return;
      const piece = value.slice(from, to);
      const marked = ranges.some((range) => range.start <= from && to <= range.end);
      parts.push(marked ? markedNode(piece, markup) : { type: 'text', value: piece });
    });
    const siblings = parent.children ?? [];
    siblings.splice(siblings.indexOf(node), 1, ...parts);
  });
}

function findPath(node: TreeNode, matches: (candidate: TreeNode) => boolean): TreeNode[] | null {
  if (matches(node)) return [node];
  for (const child of node.children ?? []) {
    const path = findPath(child, matches);
    if (path) return [node, ...path];
  }
  return null;
}

const upToWholeElement = (path: TreeNode[]): TreeNode[] => {
  const whole = path.findIndex((node) => WHOLE_TAGS.has(node.tagName ?? ''));
  return whole < 0 ? path : path.slice(0, whole + 1);
};

/** Drops everything before the excerpt marker and says that text is left out. */
function cutBeforeExcerpt(tree: TreeNode, omitted: string): void {
  const markerPath = findPath(tree, (node) => Boolean(node.properties?.[EXCERPT_TAG]));
  if (!markerPath) return;
  const path = upToWholeElement(markerPath);
  path.slice(1).forEach((node, depth) => {
    const parent = path[depth];
    const siblings = parent.children ?? [];
    const before = siblings.slice(0, siblings.indexOf(node));
    // A table row keeps its cells, so that columns do not shift.
    if (parent.tagName === 'tr') return;
    if (parent.tagName === 'ol') {
      const skipped = before.filter((sibling) => sibling.tagName === 'li').length;
      parent.properties = { ...parent.properties, start: Number(parent.properties?.start ?? 1) + skipped };
    }
    parent.children = siblings.slice(before.length);
  });
  const textPath = findPath(tree, (node) => (node.type === 'text' || node.type === 'raw') && Boolean(node.value?.trim()));
  if (!textPath) return;
  const whole = textPath.findIndex((node) => node.tagName !== 'tr' && WHOLE_TAGS.has(node.tagName ?? ''));
  const at = whole < 0 ? textPath.length - 1 : whole;
  const siblings = textPath[at - 1].children ?? [];
  siblings.splice(
    siblings.indexOf(textPath[at]), 0,
    element('span', { ariaHidden: 'true' }, '… '),
    label(`${omitted} `),
  );
}

export function noteChangePlugin(markup: NoteChangeMarkup): () => (tree: TreeNode) => void {
  return () => (tree) => {
    markSegments(tree, markup);
    cutBeforeExcerpt(tree, markup.labels.omitted);
  };
}
