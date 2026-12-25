import * as os from "node:os";
import * as path from "node:path";
import { allItems, type Db, failInterruptedJobs, getJob, openDatabase, setSettings, updateJob } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { expect, it, vi } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

const dead = vi.hoisted(() => ({ below: undefined as string | undefined }));
// A hard NFS mount whose server is away: calls below it never return
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const hang =
    <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
    (...a: A): Promise<R> =>
      dead.below && String(a[0]).startsWith(dead.below) ? new Promise<R>(() => {}) : fn(...a);
  const mocked = { ...real, lstat: hang(real.lstat as never), stat: hang(real.stat as never), readdir: hang(real.readdir as never) };
  return { ...mocked, default: mocked };
});

it("die Bibliothek liegt auf einem toten Netzlaufwerk: der Start wartet nicht für immer darauf, andere Jobs laufen weiter", {
  timeout: 20_000,
}, async () => {
  const fs = await import("node:fs/promises");
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review-")));
  const db: Db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  const log = { info: () => {}, error: () => {} };
  const service = () =>
    new JobService({
      db,
      bus: new EventBus(),
      provider: () => new DemoProvider(),
      log,
      notify: async () => {},
      notifyInbox: async () => {},
    });
  const make = async (n: number, kind: "manual" | "watch") => {
    const dir = path.join(tmp, `dl/${n}`);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `Severance.S02E0${n}.German.DL.1080p.WEB.h264-GRP.mkv`), "x");
    const jobs = service();
    const job = await jobs.create({
      paths: [dir],
      config: {
        mode: "media",
        preset: "jellyfin",
        action: "move",
        conflictPolicy: "skip",
        targetRoot: path.join(tmp, `media${n}`),
        autoThreshold: 0.9,
      },
    });
    await jobs.idle();
    updateJob(db, job.id, { status: "executing", kind });
    return job;
  };
  await make(1, "manual");
  const healthy = await make(2, "watch");
  expect(allItems(db, healthy.id)).toHaveLength(1);
  dead.below = path.join(tmp, "media1");
  await fs.mkdir(path.join(tmp, "media2"));
  const jobs = service();
  // runtime() starts the watch folders only after this has settled
  const settled = await Promise.race([
    jobs.resume(failInterruptedJobs(db)).then(() => true),
    new Promise<false>((r) => setTimeout(r, 10_000, false)),
  ]);
  dead.below = undefined;
  await jobs.idle();
  expect({ settled, healthy: getJob(db, healthy.id)!.status }).toEqual({ settled: true, healthy: "done" });
  await fs.rm(tmp, { recursive: true, force: true });
});
