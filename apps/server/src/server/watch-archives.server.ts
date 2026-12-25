import * as fs from "node:fs/promises";
import { type ArchiveSet, archiveSets, isMainFile, signatureOf, type Unpacker } from "@namarr/core";
import { archiveSeen, type Db, type WatchFolder } from "@namarr/db";

/** A volume that is missing may still be on its way: said only after so long without a change. */
export const MISSING_AFTER_MS = 30 * 60_000;

type Deps = {
  db: Db;
  unpacker?: Pick<Unpacker, "list" | "available">;
  log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
};

type State = { size: number; changed: number; since: number };

/**
 * The archives of one watch folder. An archive counts as one file with all its volumes: it is ready once none of
 * them has changed for `stableSeconds`, none is missing, and no job has dealt with it. `look` is one round; as long as
 * it says that something is still open, the watch folder calls it again.
 */
export class ArchiveWatch {
  private readonly open = new Map<string, State>();
  /** Decided, with what they looked like then: one that changes is looked at again. */
  private readonly decided = new Map<string, Pick<State, "size" | "changed">>();
  private toolMissing = false;

  constructor(
    private readonly deps: Deps,
    private readonly folder: WatchFolder,
    private readonly listFiles: () => Promise<string[]>,
    private readonly found: (archive: string) => void,
    private readonly missingAfter = MISSING_AFTER_MS,
  ) {}

  /** Returns whether an archive still has to be waited for. */
  async look(stopped: () => boolean): Promise<boolean> {
    const { db, unpacker, log } = this.deps;
    const sets = archiveSets(await this.listFiles());
    const there = new Set(sets.map((s) => s.first));
    for (const map of [this.open, this.decided]) for (const first of map.keys()) if (!there.has(first)) map.delete(first);
    if (!sets.length || stopped()) return false;
    if (!unpacker || (await unpacker.available()) === "missing") {
      if (!this.toolMissing) log.error({ folder: this.folder.path }, "Archives are left alone: 7-Zip not found");
      this.toolMissing = true;
      // It may be installed any time
      return true;
    }
    // Some slack, as for single files
    const created = this.folder.createdAt.getTime() - 2_000;
    for (const set of sets) {
      const decided = this.decided.get(set.first);
      const now = await stateOf(set);
      if (stopped()) return false;
      if (!now || (decided && decided.size === now.size && decided.changed === now.changed)) continue;
      const before = this.open.get(set.first);
      if (!before || before.size !== now.size || before.changed !== now.changed) {
        const old = !before && !decided && now.changed < created;
        if (old || archiveSeen(db, set.first, await signatureOf(set).catch(() => ""))) this.decide(set, now);
        else this.open.set(set.first, { ...now, since: Date.now() });
        continue;
      }
      const quiet = Date.now() - before.since;
      if (quiet < this.folder.stableSeconds * 1000) continue;
      const verdict = await this.judge(set);
      if (stopped()) return false;
      if (verdict === "later" || (verdict === "wait" && quiet < this.missingAfter)) continue;
      this.decide(set, now);
      if (verdict !== "nothing") this.found(set.first);
    }
    return this.open.size > 0;
  }

  private decide(set: ArchiveSet, as: Pick<State, "size" | "changed">) {
    this.open.delete(set.first);
    this.decided.set(set.first, as);
  }

  /** `job`: there is something in it, or something the user should know. `later`: 7-Zip cannot read it yet. */
  private async judge(set: ArchiveSet): Promise<"job" | "wait" | "later" | "nothing"> {
    try {
      const files = await this.deps.unpacker!.list(set);
      this.toolMissing = false;
      return files.some((f) => isMainFile(f.path, this.folder.options.media)) ? "job" : "nothing";
    } catch (e) {
      const { problem } = e as { problem?: string };
      if (problem === "missing") return "wait";
      if (problem && problem !== "tool") return "job";
      if (problem) {
        if (!this.toolMissing) this.deps.log.error({ err: e, archive: set.first }, "Archives are left alone");
        this.toolMissing = true;
        return "later";
      }
      this.deps.log.error({ err: e, archive: set.first }, "Archive could not be read");
      return "nothing";
    }
  }
}

/** All volumes as one: any change of one changes it. undefined: one is gone meanwhile. */
async function stateOf(set: ArchiveSet): Promise<Pick<State, "size" | "changed"> | undefined> {
  try {
    const stats = await Promise.all(set.volumes.map((v) => fs.stat(v)));
    return { size: stats.reduce((sum, st) => sum + st.size, 0), changed: Math.max(...stats.map((st) => st.ctimeMs)) };
  } catch {
    return undefined;
  }
}
