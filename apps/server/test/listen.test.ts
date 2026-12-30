import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type MediaCandidate, type MusicProvider, msg } from "@namarr/core";
import { allItems, createWatchFolder, type Db, getJob, listInbox, openDatabase, setSettings } from "@namarr/db";
import { AcoustIdError, MusicOnlyProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localizeIn } from "~/lib/i18n";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { testAcoustId } from "~/server/source-test.server";

const KEYS = { acoustidApiKey: "app-key", acoustidUserKey: "user-key" };
const RELEASE: MediaCandidate = {
  provider: "musicbrainz",
  id: "c3",
  kind: "album",
  title: "Tha Carter III",
  artist: "Lil Wayne",
  trackCount: 1,
  tracks: [{ disc: 1, position: 1, title: "A Milli", lengthMs: 200_000, recordingId: "rec" }],
};
const music: MusicProvider = {
  name: "musicbrainz",
  searchAlbum: async () => [],
  searchTrack: async () => [],
  album: async () => RELEASE,
  releasesOf: async () => [{ ...RELEASE, tracks: undefined }],
};

let dir: string;
let db: Db;
let asked: string[];
let errors: unknown[];
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-listen-")));
  await fs.mkdir(path.join(dir, "in"));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: dir, name: "root", kind: "folder" }], ...KEYS });
  asked = [];
  errors = [];
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

type Answer = { recordingId: string; score: number }[] | undefined;

async function run(files: string[], identify: (file: string) => Promise<Answer>, watch = false) {
  for (const name of files) {
    await fs.mkdir(path.dirname(path.join(dir, "in", name)), { recursive: true });
    await fs.writeFile(path.join(dir, "in", name), name);
  }
  const jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new MusicOnlyProvider(music),
    log: { info: () => {}, error: (o) => void errors.push(o) },
    notify: async () => {},
    probe: async () => ({ audio: [], duration: 200, tags: {} }),
    acoustId: (access) => {
      expect(access).toMatchObject({ apiKey: "app-key", userKey: "user-key" });
      return {
        identify: async (file) => {
          asked.push(path.basename(file));
          return identify(file);
        },
      };
    },
  });
  const target = path.join(dir, "library");
  const folder = watch && createWatchFolder(db, { name: "Musik", path: path.join(dir, "in"), targets: { music: target }, options: {} });
  const job = await jobs.create({
    paths: [path.join(dir, "in")],
    config: { mode: "media", media: "music", preset: "jellyfin", action: "move", conflictPolicy: "skip", targets: { music: target } },
    ...(folder ? { kind: "watch" as const, watchFolderId: folder.id } : {}),
  });
  await jobs.idle();
  return { job: getJob(db, job.id)!, items: allItems(db, job.id) };
}

const found = async (): Promise<Answer> => [{ recordingId: "rec", score: 0.98 }];
const refuses = (code: "key" | "rate" | "unreachable" | "fingerprint") => async (): Promise<Answer> => {
  throw new AcoustIdError(code, msg("providers_acoustid_key"));
};
const singles = (n: number) => Array.from({ length: n }, (_, i) => `ordner${i}/qqq${i}.mp3`);

describe("AcoustID in einem Musik-Job", () => {
  it("ein nur am Klang erkannter Titel wartet im Posteingang, statt von allein zu laufen", async () => {
    const { items } = await run(["a/qqq.mp3"], found, true);
    expect(items[0]).toMatchObject({ state: "needs_review", matchJson: { best: { id: "c3" }, track: { title: "A Milli" } } });
    expect(localizeIn(listInbox(db)[0]!.reason, "de")).toBe("Nur am Klang erkannt (AcoustID) – bitte prüfen");
    expect(await fs.readdir(path.join(dir, "in/a"))).toEqual(["qqq.mp3"]);
  });

  it.each([{ acoustidApiKey: undefined }, { acoustidUserKey: undefined }])("ohne beide Keys ändert sich nichts: %o", async (missing) => {
    setSettings(db, missing);
    const { items } = await run(["a/qqq.mp3"], found);
    expect(asked).toEqual([]);
    expect(items[0]!.matchJson).toMatchObject({ reasons: [msg("matcher_reason_noMatch")] });
  });

  it("ohne fpcalc ändert sich nichts, und es wird nur einmal versucht", async () => {
    const { items } = await run(singles(6), async () => undefined);
    // Up to four folders are matched at the same time
    expect(asked.length).toBeLessThanOrEqual(4);
    expect(items.every((i) => i.matchJson?.reasons.join() === msg("matcher_reason_noMatch"))).toBe(true);
  });

  it.each(["key", "rate", "unreachable"] as const)(
    "lehnt AcoustID ab (%s), läuft der Job weiter und sagt es an jeder Datei",
    async (code) => {
      const { job, items } = await run(singles(8), refuses(code));
      expect(job.status).toBe("ready");
      expect(asked.length).toBeLessThanOrEqual(4);
      expect(items).toHaveLength(8);
      expect(items.every((i) => i.matchJson?.reasons[0] === msg("providers_acoustid_key"))).toBe(true);
      expect(errors).toHaveLength(1);
      expect(JSON.stringify(errors)).not.toMatch(/app-key|user-key/);
    },
  );

  it("eine unlesbare Datei hält die anderen nicht auf", async () => {
    const { items } = await run(singles(6), async (file) => (file.includes("qqq0") ? refuses("fingerprint")() : found()));
    expect(asked).toHaveLength(6);
    expect(items.map((i) => i.matchJson?.best?.id)).toEqual([undefined, "c3", "c3", "c3", "c3", "c3"]);
  });

  it("fragt nach höchstens 100 Dateien und sagt es an den übrigen", async () => {
    const { items } = await run(singles(103), async () => []);
    expect(asked).toHaveLength(100);
    expect(items.filter((i) => i.matchJson?.reasons[0] === msg("providers_acoustid_enough", { count: 100 }))).toHaveLength(3);
  });
});

describe("Keys prüfen", () => {
  const rt = (check: () => Promise<void>) => {
    const used: object[] = [];
    return {
      used,
      rt: {
        db,
        acoustId: (access: object) => {
          used.push(access);
          return { check };
        },
      } as unknown as Parameters<typeof testAcoustId>[0],
    };
  };

  it("nimmt für ein leeres Feld den gespeicherten Key", async () => {
    const { used, rt: runtime } = rt(async () => {});
    expect(await testAcoustId(runtime, { apiKey: " new ", userKey: "" })).toEqual({ ok: true });
    expect(used).toEqual([{ apiKey: "new", userKey: "user-key" }]);
  });

  it("sagt, was fehlt oder nicht angenommen wird", async () => {
    const { rt: runtime } = rt(refuses("key") as unknown as () => Promise<void>);
    expect(await testAcoustId(runtime, { apiKey: "", userKey: "" })).toEqual({ ok: false, reason: msg("providers_acoustid_key") });
    setSettings(db, { acoustidUserKey: undefined });
    expect(await testAcoustId(runtime, { apiKey: "x", userKey: "" })).toEqual({ ok: false, reason: msg("settings_acoustidBoth") });
  });
});
