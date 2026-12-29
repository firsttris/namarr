/**
 * The card of a file on the page of its title takes the focus, where the button that had it is gone: otherwise it
 * would fall to the top of the page.
 */
export const focusFile = (fileId: number) => {
  // Someone who moved on while a cancel or an undo took its time stays where they are
  if (document.activeElement && document.activeElement !== document.body) return;
  document.querySelector<HTMLElement>(`[data-file="${fileId}"]`)?.focus({ preventScroll: true });
};
