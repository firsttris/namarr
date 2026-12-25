import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, createWatchFolder, type Db, getSettings, openDatabase, setSettings, updateJob } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { approveInbox } from "~/server/commands.server";
import { readEnv } from "~/server/env.server";
import { EventBus } from "~/server/events.server";
import { createHookJob } from "~/server/hook.server";
import { JOB_BUSY, JobService } from "~/server/jobs.server";
import { afterExecution, checkNotification, notificationRequest, refreshRequest, summaryText } from "~/server/notify.server";
import type { Runtime } from "~/server/runtime.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let rt: Runtime;
const log = { info: () => {}, error: () => {} };
const touch = async (rel: string, c = rel) => {
  const f = path.join(tmp, rel);
  await fs.mkdir(path.dirname(f), { recursive: true });
  await fs.writeFile(f, c);
  return f;
};
const exists = (p: string) =>
  fs.stat(p).then(
    () => true,
    () => false,
  );
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-zz-")));
  db = openDatabase(":memory:");
  await fs.mkdir(path.join(tmp, "media"));
  await fs.mkdir(path.join(tmp, "dl"));
  setSettings(db, {
    folders: [
      { path: tmp, name: "root", kind: "folder" },
      { path: path.join(tmp, "media"), name: "tv", kind: "series", default: true },
    ],
  });
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log,
    notify: async () => {},
    notifyInbox: async () => {},
  });
  rt = { db, jobs, env: readEnv({}), log } as unknown as Runtime;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));
const REL = "Severance.S02E01.German.DL.1080p.WEB.h264-GRP";

it("Hook mit Watch-Ordner 'immer prüfen' benennt nichts ohne Freigabe um", async () => {
  createWatchFolder(db, { name: "Series", path: path.join(tmp, "dl"), targets: {}, autoThreshold: null });
  const src = await touch(`dl/${REL}/${REL}.mkv`);
  const job = await createHookJob(rt, { path: path.dirname(src), watchFolder: "Series" });
  await jobs.idle();
  expect({ still: await exists(src), always: job.config.alwaysReview, state: allItems(db, job.id)[0]!.state }).toEqual({
    still: true,
    always: true,
    state: "needs_review",
  });
});

it("Medienserver und Gotify unter einem Unterpfad", () => {
  expect(refreshRequest({ kind: "jellyfin", url: "https://nas.example/jellyfin", token: "t" }).url).toBe(
    "https://nas.example/jellyfin/Library/Refresh",
  );
});
it("Gotify unter einem Unterpfad", () => {
  expect(notificationRequest({ kind: "gotify", url: "https://nas.example/gotify/", token: "t" }, "x").url).toBe(
    "https://nas.example/gotify/message?token=t",
  );
});
it("Telegram: Thema einer Gruppe bleibt erhalten", () => {
  expect(
    JSON.parse(
      String(
        notificationRequest({ kind: "telegram", url: "https://api.telegram.org/botT/sendMessage?chat_id=1&message_thread_id=7" }, "x").init
          .body,
      ),
    ),
  ).toMatchObject({ message_thread_id: expect.anything() });
});
it("Discord nimmt höchstens 2000 Zeichen", () => {
  const source = Array.from(
    { length: 30 },
    (_, i) => `/data/downloads/tv/Severance.S02E${i}.German.DL.1080p.WEB.h264-GRP/severance.s02e${i}.mkv`,
  ).join(", ");
  const body = JSON.parse(
    String(
      notificationRequest({ kind: "discord", url: "https://d/x" }, summaryText({ jobId: 1, done: 30, failed: 0, skipped: 0, source })).init
        .body,
    ),
  );
  expect(body.content.length).toBeLessThanOrEqual(2000);
});

it("eine unlesbare Adresse hält weder die anderen Ziele auf noch wirft sie", async () => {
  const urls: string[] = [];
  const lines: unknown[] = [];
  const settings = {
    ...getSettings(db),
    libraryRefresh: [
      { kind: "jellyfin" as const, url: "nas:8096", token: "geheim" },
      { kind: "plex" as const, url: "http://plex:32400", token: "geheim" },
    ],
  };
  await afterExecution(
    settings,
    { jobId: 1, done: 1, failed: 0, skipped: 0, source: "x" },
    (...a) => lines.push(a),
    async (url) => {
      urls.push(url);
      // Bun's error carries the whole address
      throw Object.assign(new Error(`Unable to connect to ${url}`), { code: "ConnectionRefused", path: url });
    },
  );
  expect(urls).toEqual(["http://plex:32400/library/sections/all/refresh?X-Plex-Token=geheim"]);
  expect(lines).toHaveLength(2);
  expect(JSON.stringify(lines)).not.toContain("geheim");
});

it("aus dem Browser oder der Anleitung kopierte Adressen gehen weiter", () => {
  const refresh = (url: string) => refreshRequest({ kind: "jellyfin", url, token: "t" }).url;
  expect(refresh("http://jf:8096/web/index.html#/home")).toBe("http://jf:8096/Library/Refresh");
  expect(refresh("http://jf:8096/Library/Refresh")).toBe("http://jf:8096/Library/Refresh");
  expect(notificationRequest({ kind: "gotify", url: "http://g/message", token: "t" }, "x").url).toBe("http://g/message?token=t");
});

it("wirft die Benachrichtigung doch, läuft der Server weiter, und es steht im Protokoll", async () => {
  const errors: unknown[] = [];
  const own = new JobService({
    db,
    bus: new EventBus(),
    provider: () => new DemoProvider(),
    log: { info: () => {}, error: (o) => errors.push(o) },
    notify: async () => {
      throw new Error("kaputt");
    },
  });
  const src = await touch(`dl/${REL}/${REL}.mkv`);
  await createHookJob({ ...rt, jobs: own } as Runtime, { path: path.dirname(src) });
  await own.idle();
  await expect.poll(() => errors.length).toBe(1);
});

it("Testnachricht: gesendet, abgelehnt, unlesbare Adresse", async () => {
  const send = (url: string, status = 200) => checkNotification({ kind: "ntfy", url }, "de", async () => new Response("", { status }));
  expect(await send("https://ntfy.sh/x")).toEqual({ ok: true });
  expect(await send("https://ntfy.sh/x", 403)).toMatchObject({ ok: false });
  expect(await send("nas:80")).toMatchObject({ ok: false, reason: expect.stringContaining("badUrl") });
});

it("nach dem Rückgängigmachen lesen die Medienserver neu ein", async () => {
  const urls: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: (req) => {
      urls.push(new URL(req.url).pathname);
      return new Response();
    },
  });
  try {
    setSettings(db, { libraryRefresh: [{ kind: "jellyfin", url: `http://127.0.0.1:${server.port}`, token: "t" }] });
    const src = await touch(`dl/${REL}/${REL}.mkv`);
    const job = await createHookJob(rt, { path: path.dirname(src) });
    await jobs.idle();
    expect(urls).toEqual([]);
    await jobs.undo({ jobId: job.id });
    await expect.poll(() => urls).toEqual(["/Library/Refresh"]);
  } finally {
    await server.stop(true);
  }
});

it("Freigabe aller: ein laufender Job hält die anderen nicht auf und wird gemeldet", async () => {
  const make = async (name: string) => {
    const file = await touch(`dl/${name}/severance.204-205.720p.mkv`, name);
    const job = await createHookJob(rt, { path: path.dirname(file), review: true });
    await jobs.idle();
    return { file, job };
  };
  const a = await make("a");
  const b = await make("b");
  // It copies another of its files right now
  updateJob(db, b.job.id, { status: "executing" });
  await expect(approveInbox(rt, { minConfidence: 0 })).rejects.toThrow(JOB_BUSY);
  await jobs.idle();
  expect(await exists(a.file)).toBe(false);
  expect(allItems(db, b.job.id)[0]).toMatchObject({ state: "needs_review", approved: false });
});
