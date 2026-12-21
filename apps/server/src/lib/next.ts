/** Only same-site paths: never redirect to another origin. */
export const safeNext = (next?: string) => (next?.startsWith("/") && !next.startsWith("//") ? next : "/");
