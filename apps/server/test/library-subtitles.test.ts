import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  type Db,
  listOperations,
  openDatabase,
  type SubtitleSettings,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider, type Subtitle, SubtitleError, type SubtitleTitle } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiTokenOwner, newApiToken } from "~/server/auth.server";
import { readEnv } from "~/server/env.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { fetchSubtitle, subtitleInput } from "~/server/library-api.server";
import { PlayLinks } from "~/server/play-links.server";
import { SubtitleService } from "~/server/subtitles.server";

const SRT = "1\n00:00:01,000 --> 00:00:02,000\nHallo\n";
const ACCESS: SubtitleSettings = { enabled: false, languages: [], apiKey: "key", user: "ich", password: "pw" };

let dir: string;
let db: Db;
let jobs: JobService;
let links: PlayLinks;
let subtitles: SubtitleService;
let video: string;
let fileId: number;
let titleId: number;
let asked: string[];
let added: number[];
let found: Subtitle[];
let download: () => Promise<{ bytes: Uint8Array; remaining?: number; resetAt?: number }>;

const sub = (fileId: number): Subtitle => ({
  fileId,
  language: "en",
  hash: false,
  machine: false,
  hearingImpaired: false,
  trusted: false,
  downloads: 0,
});
const client = {
  byHash: async (_hash: string, languages: string[], _title: SubtitleTitle) => {
    asked.push(`hash ${languages}`);
    return [];
  },
  byId: async (title: SubtitleTitle, language: string) => {
    asked.push(`id ${JSON.stringify(title)} ${language}`);
    return found;
  },
  download: async (id: number) => {
    asked.push(`download ${id}`);
    return download();
  },
  check: async () => ({}),
};

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-fetch-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: dir, name: "movies", kind: "folder" }], subtitles: ACCESS });
  video = path.join(dir, "Film.mkv");
  await fs.writeFile(video, Buffer.alloc(200_000, 1));
  const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "603", kind: "movie", title: "Film", rootFolder: dir });
  titleId = title.id;
  fileId = upsertLibraryFile(db, { titleId, path: video, size: 200_000 }).id;
  asked = [];
  added = [];
  found = [sub(1)];
  download = async () => ({ bytes: new TextEncoder().encode(SRT), remaining: 5 });
  const bus = new EventBus();
  const log = { info: () => {}, error: () => {} };
  const provider = () => new DemoProvider();
  jobs = new JobService({ db, bus, provider, log, notify: async () => {}, notifyInbox: async () => {} });
  links = new PlayLinks();
  subtitles = new SubtitleService({
    db,
    bus,
    provider,
    log,
    client: () => client,
    inFileQueue: (work) => jobs.inFileQueue(work),
    refresh: async () => {},
    added: (id) => added.push(id),
  });
});
afterEach(async () => {
  await jobs.idle();
  await fs.rm(dir, { recursive: true, force: true });
});

const rt = () => ({ db, env: readEnv({ NAMARR_TOKEN: "from-env" }), links, subtitles });
const headers = new Headers({ authorization: "Bearer from-env" });
const ask = (language = "en", id = fileId, by = headers) => fetchSubtitle(rt(), by, id, language);
const answer = async (response: Response) => [response.status, await response.json()] as [number, Record<string, string>];
const served = (url: string) => links.serve(new Request(`http://nas:8420${url}`), () => ({ id: fileId, path: video }), [dir]);

describe("Mediathek: Untertitel auf Wunsch", () => {
  it("lädt ihn neben das Video, verlinkt ihn und schreibt den Verlauf", async () => {
    const response = await ask();
    expect(response.headers.get("cache-control")).toBe("no-store");
    const [status, body] = await answer(response);
    expect([status, body.language]).toEqual([200, "en"]);
    expect(decodeURIComponent(body.url!.split("/").at(-1)!)).toBe("Film.en.srt");
    expect(await (await served(body.url!)).text()).toBe(SRT);
    expect(asked).toEqual(["hash en", 'id {"tmdb":"603"} en', "download 1"]);
    expect(listOperations(db)).toMatchObject([{ action: "download", jobId: null, toPath: path.join(dir, "Film.en.srt") }]);
    expect(added).toEqual([titleId]);
    // The history takes it back like any other
    await jobs.undo({ operationIds: [listOperations(db)[0]!.id], only: true });
    expect(await fs.readdir(dir)).toEqual(["Film.mkv"]);
  });

  it("zweimal zugleich wird einmal geladen", async () => {
    const both = await Promise.all([ask(), ask()]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(asked.filter((a) => a.startsWith("download"))).toHaveLength(1);
    expect(listOperations(db)).toHaveLength(1);
  });

  it("was schon da ist, wird nur verlinkt und nie ersetzt, auch ohne Zugang", async () => {
    setSettings(db, { subtitles: { ...ACCESS, apiKey: "" } });
    await fs.writeFile(path.join(dir, "Film.en.forced.srt"), "forced");
    await fs.writeFile(path.join(dir, "Film.en.sdh.srt"), "meins");
    const [status, body] = await answer(await ask());
    expect(status).toBe(200);
    expect(await (await served(body.url!)).text()).toBe("meins");
    expect(asked).toEqual([]);
    expect(await answer(await ask("de"))).toMatchObject([409, { error: "not-set-up" }]);
  });

  it("nur im Video oder als VobSub: kein Link", async () => {
    await fs.writeFile(path.join(dir, "Film.en.idx"), "i");
    await fs.writeFile(path.join(dir, "Film.en.sub"), "s");
    expect(await answer(await ask())).toEqual([200, { language: "en", url: null }]);
  });

  it("die Fehler sind zu unterscheiden", async () => {
    found = [];
    expect(await answer(await ask())).toMatchObject([404, { error: "none-found", message: "OpenSubtitles has none that fits" }]);
    found = [sub(1)];
    download = async () => {
      throw new SubtitleError("down", "service");
    };
    expect(await answer(await ask())).toMatchObject([502, { error: "unavailable" }]);
    download = async () => {
      throw new SubtitleError("no", "access");
    };
    expect(await answer(await ask())).toMatchObject([502, { error: "access-refused" }]);
    expect(await answer(await ask("en", 999))).toMatchObject([404, { error: "not-found" }]);
    const resetAt = Date.now() + 3600_000;
    download = async () => {
      throw new SubtitleError("limit", "limit", resetAt);
    };
    const limited = await ask();
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(3000);
    expect(await answer(limited)).toMatchObject([429, { error: "daily-limit", retryAt: new Date(resetAt).toISOString() }]);
    // Until then the source is not asked again
    asked = [];
    expect((await ask()).status).toBe(429);
    expect(asked).toEqual([]);
    await fs.rm(video);
    expect(await answer(await ask())).toMatchObject([404, { error: "file-missing" }]);
    expect(listOperations(db)).toEqual([]);
  });

  it("dauert es zu lange, geht die Arbeit weiter und die nächste Frage bekommt ihn", async () => {
    let release = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    download = async () => {
      await slow;
      return { bytes: new TextEncoder().encode(SRT) };
    };
    expect(await answer(await fetchSubtitle(rt(), headers, fileId, "en", 20))).toMatchObject([504, { error: "timeout" }]);
    const next = ask();
    release();
    expect((await next).status).toBe(200);
    expect(asked.filter((a) => a.startsWith("download"))).toHaveLength(1);
  });

  it("ein Token, das währenddessen entfernt wird, bekommt keinen Link", async () => {
    const token = newApiToken(db, "tv", "library");
    const pending = ask("en", fileId, new Headers({ authorization: `Bearer ${token.token}` }));
    links.revokeSession(apiTokenOwner(token.id));
    expect(await answer(await pending)).toMatchObject([200, { url: null }]);
  });

  it("nur Sprachen, die OpenSubtitles so schreibt", () => {
    expect(subtitleInput.safeParse({ language: "pt-br" }).success).toBe(true);
    for (const body of [{ language: "xx" }, { language: "EN" }, { language: "de", force: true }, {}])
      expect(subtitleInput.safeParse(body).success).toBe(false);
  });
});
