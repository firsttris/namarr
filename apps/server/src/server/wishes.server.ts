/**
 * Downloads asked for in "could be better" wait to be compared. Watch folders and the download client's hook see
 * their files too: this says which of them to leave alone, and which only a person may set in motion.
 */
import { realpathOrName } from "@namarr/core";
import { allItems, type Db, getJob, type JobConfig, listQuasarrDownloads, type QuasarrDownloadRow } from "@namarr/db";

/** `hold`: the download or its comparison still has it. `ask`: it is a wish's, but nothing else would show it. */
export type WishClaim = { kind: "hold" } | { kind: "ask"; download: QuasarrDownloadRow };

const READING = ["pending", "scanning", "matching", "previewing", "executing"];
const under = (file: string, root: string) => file === root || file.startsWith(`${root}/`);

export async function wishClaims(db: Db, map: (p: string) => string = (p) => p): Promise<(file: string) => Promise<WishClaim | undefined>> {
  const wishes: {
    download: QuasarrDownloadRow;
    title: string;
    root?: string;
    /** Still to be compared, in the job that read them. */
    open: Set<string>;
    reading: boolean;
    read: boolean;
  }[] = [];
  for (const download of listQuasarrDownloads(db, { all: true })) {
    if (!download.wish) continue;
    const job = download.importedJobId ? getJob(db, download.importedJobId) : undefined;
    const reading = Boolean(job && READING.includes(job.status));
    const items = job ? allItems(db, job.id) : [];
    const left = items.filter((i) => i.state !== "done" && i.state !== "skipped");
    // Replaced, all of it: whatever arrives at this place later is an ordinary download
    if (!reading && !left.length && items.some((i) => i.state === "done")) continue;
    const root = download.outputPath ? map(download.outputPath).replace(/\/+$/, "") : "";
    wishes.push({
      download,
      title: download.title.toLowerCase(),
      root: root ? await realpathOrName(root) : undefined,
      open: new Set(await Promise.all(left.map((i) => realpathOrName(i.sourcePath)))),
      reading,
      read: Boolean(download.importedJobId),
    });
  }

  return async (file) => {
    if (!wishes.length) return undefined;
    const real = await realpathOrName(file);
    const names = real.split("/").map((n) => n.toLowerCase());
    names.push(names.at(-1)!.replace(/\.[a-z0-9]+$/, ""));
    let ask: QuasarrDownloadRow | undefined;
    for (const w of wishes) {
      const { download } = w;
      const dismissed = download.wish!.dismissed;
      if (w.open.has(real)) {
        if (!dismissed) return { kind: "hold" };
        ask = download;
        continue;
      }
      const inside = Boolean(w.root) && under(real, w.root!);
      if (!inside && !names.includes(w.title)) continue;
      // Being read right now: its job takes it
      if (w.reading) return { kind: "hold" };
      const failed = download.state === "failed" || download.state === "removed" || Boolean(download.error);
      // Still on its way: left for the import. The same release somewhere else is another download
      if (!w.read && !failed && !dismissed && (inside || !w.root)) return { kind: "hold" };
      ask = download;
    }
    return ask && { kind: "ask", download: ask };
  };
}

/** What namarr was told to look for: the matching goes by it. */
export function downloadHint(
  dl: QuasarrDownloadRow,
  title: { kind: "movie" | "series"; provider: string; externalId: string; title: string; year: number | null; imdbId: string | null },
): NonNullable<JobConfig["hint"]> {
  return {
    kind: title.kind,
    provider: title.provider as NonNullable<JobConfig["hint"]>["provider"],
    externalId: title.externalId,
    title: title.title,
    year: title.year ?? undefined,
    imdbId: title.imdbId ?? undefined,
    season: dl.season ?? undefined,
    episode: dl.episode ?? undefined,
    quasarrDownloadId: dl.id,
  };
}
