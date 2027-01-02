import { fireEvent, screen } from '@testing-library/react';

/** Opens a closed optional section of the crop form by its heading. */
export function openCropFormSectionByTitle(title: string): void {
  const toggle = screen.getByRole('button', { name: title });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
}
