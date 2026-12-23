import { useRef, useState } from 'react';
import { focusFirstInvalidField } from '../utils/formValidation';

/**
 * Field errors that appear when an incomplete form is submitted (#2711).
 * `problems` maps each field to its error message, empty when the input is
 * fine. List the fields in visual order: the first invalid one gets focus.
 */
export function useSubmitFieldErrors<Field extends string>(problems: Record<Field, string>) {
  const [submitted, setSubmitted] = useState(false);
  const inputs = useRef<Partial<Record<Field, HTMLElement | null>>>({});
  const messageFor = (field: Field): string => (submitted ? problems[field] : '');
  return {
    messageFor,
    inputRefFor: (field: Field) => (element: HTMLElement | null): void => {
      inputs.current[field] = element;
    },
    /** Returns whether the form may be sent. */
    validate: (): boolean => {
      setSubmitted(true);
      const invalid = (Object.keys(problems) as Field[]).filter((field) => problems[field] !== '');
      // The whole field is scrolled into view, so its scroll margin clears a sticky top bar.
      focusFirstInvalidField(invalid.map((field) => {
        const input = inputs.current[field];
        return input && { focusTarget: input, scrollTarget: input.closest<HTMLElement>('.MuiFormControl-root') };
      }));
      return invalid.length === 0;
    },
    reset: (): void => setSubmitted(false),
  };
}
