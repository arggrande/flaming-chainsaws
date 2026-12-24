import { useRef, type MouseEvent, type RefObject } from 'react';

/** True when the pointer is on the dialog's backdrop, which reports the dialog itself as the target. */
function isOutside(e: MouseEvent<HTMLDialogElement>): boolean {
  if (e.target !== e.currentTarget) return false;
  const box = e.currentTarget.getBoundingClientRect();
  return e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
}

/**
 * Handlers that close a modal dialog on a click on the dimmed area around it. The press must start
 * there too, so selecting text and letting go outside the dialog does not close it.
 */
export function useBackdropClose(ref: RefObject<HTMLDialogElement | null>) {
  const pressedOutside = useRef(false);
  return {
    onMouseDown: (e: MouseEvent<HTMLDialogElement>) => {
      pressedOutside.current = isOutside(e);
    },
    onClick: (e: MouseEvent<HTMLDialogElement>) => {
      if (pressedOutside.current && isOutside(e)) ref.current?.close();
      pressedOutside.current = false;
    },
  };
}
