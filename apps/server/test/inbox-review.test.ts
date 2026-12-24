import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, type Db, getItem, inboxGroups, type JobConfig, listInbox, openDatabase, setSettings } from "@namarr/db";
import { DemoMusicProvider, DemoProvider, MusicOnlyProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as commands from "~/server/commands.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import type { Runtime } from "~/server/runtime.server";

type Deps = ConstructorParameters<typeof JobService>[0];
let tmp: string;
let db: Db;
let jobs: JobService;
const rt = () => ({ db, jobs }) as unknown as Runtime;
const service = (deps: Partial<Deps> = {}) =>
  new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log: { info: () => {}, error: () => {} },
    notify: async () => {},
    notifyInbox: async () => {},
    ...deps,
  });
const exists = (p: string) =>
  fs.access(p).then(
    () => true,
    () => false,
  );
const gate = () => {
  let open = () => {};
  const passed = new Promise<void>((r) => {
    open = r;
  });
  return { open, passed };
};

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-inbox-review-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  jobs = service();
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

/** One watch job over `source`; its files wait in the inbox. */
async function waiting(source: string, files: string[], extra: Partial<JobConfig> = {}) {
  for (const f of files) {
    await fs.mkdir(path.dirname(path.join(tmp, f)), { recursive: true });
    await fs.writeFile(path.join(tmp, f), f);
  }
  const config: JobConfig = {
    mode: "media",
    preset: "jellyfin",
    action: "move",
    conflictPolicy: "skip",
    targetRoot: path.join(tmp, "media"),
    alwaysReview: true,
    ...extra,
  };
  const job = await jobs.create({ paths: [path.join(tmp, source)], config, kind: "watch" });
  await jobs.idle();
  return allItems(db, job.id);
}
const ep = (show: string, code: string) => `${show}.${code}.German.DL.1080p.WEB.h264-GRP.mkv`;

describe("Eingang: Sammelaktionen neben laufenden Jobs", () => {
  it("als ignoriert gemeldet wird nur, was auch liegen bleibt: der zweite Job startet, während der erste noch rechnet", async () => {
    const many = await waiting(
      "one",
      Array.from({ length: 400 }, (_, i) => `one/${ep("Dark", `S01E${String(i + 1).padStart(3, "0")}`)}`),
    );
    const [single] = await waiting("two", [`two/${ep("Severance", "S02E03")}`]);
    // approveInbox approves every job first and then runs one after another
    await jobs.approve([single!.id]);

    const ignoring = jobs.ignore([many[0]!.id, single!.id], true).catch(() => "refused" as const);
    await jobs.executeNow(single!.jobId, { itemIds: [single!.id] });
    const result = await ignoring;

    const moved = !(await exists(single!.sourcePath));
    // Moved: then it was not ignored. Ignored: then it is still there.
    expect({ moved, ignored: result !== "refused" && result === 2, excluded: getItem(db, single!.id)!.excluded }).toEqual(
      moved ? { moved, ignored: false, excluded: false } : { moved, ignored: true, excluded: true },
    );
  });

  it("ein ignorierter Titel kommt durch die Wiederholung der Quelle nicht zurück", async () => {
    let down = true;
    class Source extends DemoProvider {
      override async searchSeries(...a: Parameters<DemoProvider["searchSeries"]>) {
        if (down) throw new Error("fetch failed");
        return super.searchSeries(...a);
      }
    }
    jobs = service({ provider: () => new Source() });
    const files = Array.from({ length: 300 }, (_, i) => `one/${ep("Dark", `S01E${String(i + 1).padStart(3, "0")}`)}`);
    const items = await waiting("one", files);
    down = false;
    const ignored = items[0]!;
    await Promise.all([jobs.ignore([ignored.id], true), jobs.retryUnavailable()]);
    await jobs.idle();
    expect(getItem(db, ignored.id)).toMatchObject({ excluded: true, state: "skipped" });
    expect(listInbox(db, 1000).map((e) => e.item.id)).not.toContain(ignored.id);
  });
});

describe("Eingang: zuordnen", () => {
  it("eine inzwischen ignorierte Datei bleibt ignoriert und steht nicht unfreigebbar im Eingang", async () => {
    const [first, second] = await waiting("one", [`one/${ep("Sevrnc", "S02E01")}`, `one/${ep("Sevrnc", "S02E02")}`]);
    await commands.ignoreInbox(rt(), { itemIds: [first!.id] });
    const [found] = await new DemoProvider().searchSeries("Severance");
    // A second tab still shows both files
    await commands.assignInbox(rt(), { itemIds: [first!.id, second!.id], match: { id: found!.id, kind: "series" } });
    expect(listInbox(db).map((e) => e.item.id)).toEqual([second!.id]);
  });

  it("Album für zwei Ordner: was währenddessen freigegeben wurde, kommt nicht in den Eingang zurück", async () => {
    const second = gate();
    const asked = gate();
    let calls = 0;
    class Slow extends DemoMusicProvider {
      override async album(id: string) {
        // The first folder has its answer, the second one waits for the source.
        if (assigning && ++calls === 2) {
          asked.open();
          await second.passed;
        }
        return super.album(id);
      }
    }
    let assigning = false;
    jobs = service({ provider: () => new MusicOnlyProvider(new Slow()), probe: async () => undefined });
    const items = await waiting("music", ["music/Nobody - Foo A/01 - Opening.flac", "music/Nobody - Foo B/02 - Morning Run.flac"], {
      media: "music",
    });
    expect(listInbox(db)).toHaveLength(2);
    assigning = true;
    const run = commands
      .assignInbox(rt(), {
        itemIds: items.map((i) => i.id),
        match: { id: "5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01", kind: "album" },
      })
      .catch(() => {});
    const waitedTwice = await Promise.race([asked.passed.then(() => true), run.then(() => false)]);
    if (waitedTwice) {
      expect(await commands.approveInbox(rt(), { itemIds: [items[0]!.id] })).toEqual({ approved: 1, done: 1 });
      second.open();
      await run;
      expect(getItem(db, items[0]!.id)!.state).toBe("done");
      expect(listInbox(db).map((e) => e.item.id)).toEqual([items[1]!.id]);
    }
  });
});

describe("Eingang: Gruppen von Musik", () => {
  const music = (tags: Record<string, Record<string, string>>) => {
    jobs = service({
      provider: () => new MusicOnlyProvider(new DemoMusicProvider()),
      probe: async (file) => ({ audio: [{ codec: "flac" }], duration: 100, tags: tags[path.basename(file)] ?? {} }) as never,
    });
  };

  it("einzelne Stücke direkt im Downloadordner sind kein gemeinsames Album", async () => {
    music({
      "a.flac": { artist: "Nobody One", title: "Alpha", album: "Alpha Single" },
      "b.flac": { artist: "Nobody Two", title: "Beta", album: "Beta Single" },
    });
    await waiting("dl/a.flac", ["dl/a.flac"], { media: "music" });
    await waiting("dl/b.flac", ["dl/b.flac"], { media: "music" });
    const { total, groups } = inboxGroups(db, 0.8);
    expect(total).toBe(2);
    expect(groups.map((g) => g.itemIds.length)).toEqual([1, 1]);
  });

  it("ein Albumordner bleibt eine Gruppe, auch wenn jedes Stück ein anderes Jahr im Tag hat", async () => {
    music({
      "01 - Alpha.flac": { artist: "Nobody One", title: "Alpha", album: "Zzyzx Hits", date: "1991" },
      "02 - Beta.flac": { artist: "Nobody Two", title: "Beta", album: "Zzyzx Hits", date: "1997" },
    });
    await waiting("dl", ["dl/Zzyzx Hits/01 - Alpha.flac", "dl/Zzyzx Hits/02 - Beta.flac"], { media: "music" });
    const { total, groups } = inboxGroups(db, 0.8);
    expect(total).toBe(2);
    expect(groups.map((g) => g.itemIds.length)).toEqual([2]);
  });
});
