/**
 * Numbers that pages and the server share. Not in `inputs.ts`: that would bring zod (about 85 kB) to every page.
 */

/** Inbox entries from this confidence on are approved together (start page, inbox). */
export const AUTO_APPROVE = 0.8;

/** Groups, and files of an opened group, the inbox shows before "Mehr anzeigen". */
export const INBOX_PAGE = 50;

/** How long replaced files are kept, to choose from; none: until deleted by hand. */
export const BACKUP_DAYS = [30, 90, 180, 365] as const;

/** Operations per page of the history. */
/** The longest search of the history: a whole path fits. */
export const HISTORY_SEARCH_MAX = 1000;
/** The most rows the history loads. */
export const HISTORY_MAX = 10_000;
export const HISTORY_PAGE = 200;
