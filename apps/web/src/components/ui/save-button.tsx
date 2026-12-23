import { useState } from 'react';
import { Button, type ButtonProps } from './button';

/**
 * Submit button for a page made of separately saved sections. Amber marks the
 * section with changes waiting, so a resting page isn't a column of amber
 * buttons (DESIGN.md, the One Cut Rule). It can always be pressed.
 */
export function SaveButton({ dirty, ...props }: Omit<ButtonProps, 'variant' | 'type'> & { dirty: boolean }) {
  return <Button type="submit" variant={dirty ? 'primary' : 'outline'} {...props} />;
}

/** Whether a form's values differ from the ones it was first shown with. */
export function useChanged(values: unknown): boolean {
  const current = JSON.stringify(values);
  const [first] = useState(current);
  return current !== first;
}
