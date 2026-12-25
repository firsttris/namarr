import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { gunzipSync } from "node:zlib";
import { allItems, type Db, getItem, getJob, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { compressAnswer } from "~/server/static.server";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let tmp: string;
let db: Db;
let jobs: JobService;
let provider: DemoProvider;
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-together-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  provider = new DemoProvider();
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => provider,
    log: { info: () => {}, error: () => {} },
    notify: async () => {},
    notifyInbox: async () => {},
  });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const upper = [{ id: "u", type: "case", enabled: true, scope: "name", mode: "upper" }] as never;
async function rulesJob(dir: string, n: number) {
  await fs.mkdir(path.join(tmp, dir));
  for (let i = 0; i < n; i++) await fs.writeFile(path.join(tmp, dir, `f${String(i).padStart(3, "0")}.txt`), "x");
  const job = await jobs.create({
    paths: [path.join(tmp, dir)],
    config: { mode: "rules", rules: [], action: "rename", conflictPolicy: "skip" },
  });
  await jobs.idle();
  return job.id;
}

describe("Vorschau und Änderungen zugleich", () => {
  /** A film job whose next recompute with an ID template waits for the source; another tab edits meanwhile. */
  async function slowRecompute() {
    await fs.mkdir(path.join(tmp, "m"));
    await fs.writeFile(path.join(tmp, "m/The.Matrix.1999.1080p.mkv"), "x");
    const job = await jobs.create({
      paths: [path.join(tmp, "m")],
      config: { mode: "media", preset: "jellyfin", action: "rename", conflictPolicy: "skip" },
    });
    await jobs.idle();
    const item = allItems(db, job.id)[0]!;
    expect((item.matchJson as { best: { id: string } }).best.id).toBe("603");
    const details = provider.details.bind(provider);
    let first = true;
    provider.details = async (...a: Parameters<typeof details>) => {
      if (first) {
        first = false;
        await sleep(300);
      }
      return details(...a);
    };
    const slow = jobs.recompute(job.id, { template: { movie: "{n} [{imdb}]" } });
    await sleep(50);
    expect(first).toBe(false);
    return { slow, item, jobId: job.id };
  }
  it("ein von Hand gesetztes Ziel bleibt", async () => {
    const { slow, item } = await slowRecompute();
    const own = path.join(tmp, "m/eigenes.mkv");
    expect((await jobs.updateItem(item.id, { targetPath: own, approve: true })).targetPath).toBe(own);
    await slow;
    expect(getItem(db, item.id)).toMatchObject({ overrideTarget: own, targetPath: own });
  });
  it("eine abgewählte Datei bleibt übersprungen", async () => {
    const { slow, item } = await slowRecompute();
    expect((await jobs.updateItem(item.id, { excluded: true })).state).toBe("skipped");
    await slow;
    expect(getItem(db, item.id)).toMatchObject({ excluded: true, state: "skipped" });
  });
  it("ein von Hand gewählter Treffer bleibt", async () => {
    const { slow, item } = await slowRecompute();
    await jobs.updateItem(item.id, { match: { id: "438631", kind: "movie" }, approve: true });
    await slow;
    const now = getItem(db, item.id)!;
    expect({ id: (now.matchJson as { best: { id: string } }).best.id, target: path.basename(now.targetPath!) }).toEqual({
      id: "438631",
      target: "Dune [tt1160419].mkv",
    });
  });

  it("ein Lauf nimmt die Namen, die beim Klick zu sehen waren", async () => {
    const first = await rulesJob("a", 60);
    const id = await rulesJob("b", 60);
    await jobs.recompute(first, { rules: upper });
    await jobs.recompute(id, { rules: [{ id: "x", type: "replace", enabled: true, scope: "name", find: "f0", replace: "g0" }] as never });
    const shown = allItems(db, id)
      .map((i) => i.targetPath!)
      .sort();
    expect(shown[0]).toContain("g000");
    const busy = jobs.executeNow(first, { action: "rename" });
    // Another tab changes the rules, this one runs
    const late = jobs.recompute(id, { rules: upper }).catch(() => {});
    const run = jobs.executeNow(id, { action: "rename" });
    await Promise.all([busy, late, run]);
    const there = (await fs.readdir(path.join(tmp, "b"))).map((f) => path.join(tmp, "b", f)).sort();
    expect(there).toEqual(shown);
  });

  it("viele Änderungen zugleich enden und keine geht verloren", async () => {
    const id = await rulesJob("a", 30);
    await Promise.all([
      jobs.recompute(id, { rules: upper }),
      jobs.recompute(id, { targetRoot: tmp }),
      jobs.recompute(id, { mode: "rules" }),
    ]);
    expect(getJob(db, id)!.config).toMatchObject({ rules: upper, targetRoot: tmp });
    expect(allItems(db, id)[0]!.targetPath).toBe(path.join(tmp, "F000.txt"));
  });
});

describe("gzip mit langsamem Leser", () => {
  const req = new Request("http://x/", { headers: { "accept-encoding": "gzip" } });
  const big = (k: number) => {
    const part = new TextEncoder().encode(Array.from({ length: 4000 }, (_, i) => `${k}-${i}-${Math.sin(i * k + 1)}`).join());
    return {
      part,
      res: () =>
        new Response(
          new ReadableStream({
            start(c) {
              for (let i = 0; i < 30; i++) c.enqueue(part);
              c.close();
            },
          }),
          { headers: { "content-type": "application/json" } },
        ),
    };
  };
  it("viele zugleich, langsam gelesen: vollständig", async () => {
    await Promise.all(
      Array.from({ length: 20 }, async (_, k) => {
        const { part, res } = big(k);
        const out: Uint8Array[] = [];
        const reader = compressAnswer(req, res()).body!.getReader();
        for (let n = await reader.read(); !n.done; n = await reader.read()) {
          out.push(n.value);
          if (out.length % 10 === 0) await sleep(1);
        }
        expect(gunzipSync(Buffer.concat(out)).length).toBe(part.length * 30);
      }),
    );
  }, 40_000);
  it("über Bun.serve: ganze Antwort, Abbruch und leere Antwort", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: (r) =>
        compressAnswer(
          r,
          new URL(r.url).pathname === "/leer" ? new Response("", { headers: { "content-type": "application/json" } }) : big(3).res(),
        ),
    });
    try {
      const url = `http://127.0.0.1:${server.port}`;
      const stop = new AbortController();
      const cut = await fetch(url, { signal: stop.signal });
      await cut.body!.getReader().read();
      stop.abort();
      expect((await (await fetch(url)).arrayBuffer()).byteLength).toBe(big(3).part.length * 30);
      expect(await (await fetch(`${url}/leer`)).text()).toBe("");
    } finally {
      await server.stop(true);
    }
  }, 40_000);
});
