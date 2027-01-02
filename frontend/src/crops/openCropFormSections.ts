/**
 * Opens every closed crop-form section holding one of `elements`, so the
 * element can be focused. Returns whether a section had to be opened.
 */
export function openCropFormSections(elements: Iterable<Element | null | undefined>): boolean {
  const sections = new Set(Array.from(elements, (element) => element?.closest('[data-crop-form-section]')));
  let opened = false;
  sections.forEach((section) => {
    const toggle = section?.querySelector<HTMLElement>('[data-crop-form-section-toggle][aria-expanded="false"]');
    if (toggle) {
      toggle.click();
      opened = true;
    }
  });
  return opened;
}
