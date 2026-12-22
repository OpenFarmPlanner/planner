/**
 * Replaces every text node the way a browser's built-in translation does, so a
 * test can prove React still updates the page afterwards
 * (docs/i18n.md, "Browser translation"). `observe` keeps translating text added
 * later, as a real translator does; it runs asynchronously, and the returned
 * function stops it. Self-contained so Playwright can pass it to `page.evaluate`.
 */
export function translatePage(
  { root = document.body, observe = false }: { root?: Node; observe?: boolean } = {},
): () => void {
  const translate = (start: Node): void => {
    const nodes: Text[] = [];
    if (start.nodeType === Node.TEXT_NODE) nodes.push(start as Text);
    const walker = document.createTreeWalker(start, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    for (const node of nodes) {
      if (!node.data.trim() || !node.parentElement || node.parentElement.closest('style,script,font')) continue;
      const outer = document.createElement('font');
      const inner = document.createElement('font');
      inner.textContent = node.data;
      outer.append(inner);
      node.replaceWith(outer);
    }
  };
  translate(root);
  if (!observe) return () => {};
  const observer = new MutationObserver(records => {
    for (const record of records) record.addedNodes.forEach(node => { if (node.isConnected) translate(node); });
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}
