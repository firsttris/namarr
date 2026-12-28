import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type Db, openDatabase, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readEnv } from "~/server/env.server";
import { type SampleDeps, SampleService, serveSample } from "~/server/sample.server";

/**
 * The sample service with stand-ins for ffmpeg and ffprobe: what it does with the files and processes, whatever
 * version of ffmpeg there is. The real ffmpeg is tried in packages/core and end to end.
 */

const PROBE = {
  format: { duration: "8", start_time: "0" },
  streams: [{ index: 0, codec_type: "video", codec_name: "h264", width: 160, height: 90, pix_fmt: "yuv420p" }],
  frames: [{ interlaced_frame: 0 }],
  packets: Array.from({ length: 10 }, (_, i) => ({ stream_index: 0, pts_time: `${2 + i / 25}`, size: "1000" })),
};

let tmp: string;
let db: Db;
let service: SampleService;
let file: number;
let other: number;
let mode: (m: "ok" | "hang" | "fail" | "change" | "big") => Promise<void>;
const log = { info: () => {}, warn: () => {}, error: () => {} };

const dir = () => path.join(tmp, "config", "samples");
const leftovers = async () => (await fs.readdir(dir(), { recursive: true }).catch(() => [])).filter((f) => String(f).includes("."));

function make(deps: Partial<SampleDeps> = {}) {
  return new SampleService({ db, log, ffmpeg: path.join(tmp, "ffmpeg"), ffprobe: path.join(tmp, "ffprobe"), dir: dir(), ...deps });
}

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-samples-")));
  await fs.writeFile(path.join(tmp, "probe.json"), JSON.stringify(PROBE));
  await fs.writeFile(path.join(tmp, "ffprobe"), `#!/bin/sh\ncat '${tmp}/probe.json'\n`, { mode: 0o755 });
  // Writes its last argument, hangs or fails, as `mode` says
  await fs.writeFile(
    path.join(tmp, "ffmpeg"),
    `#!/bin/sh
case "$2" in
  -encoders) echo " V..... libx265 H.265"; echo " V..... libsvtav1 AV1"; exit 0 ;;
  -filters) echo " .SC zscale V->V"; echo " .S. tonemap V->V"; exit 0 ;;
esac
for last; do :; done
out="\${last#file:}"
case "$(cat '${tmp}/mode')" in
  fail) echo "Conversion failed!" >&2; exit 1 ;;
  big) head -c 1000000 /dev/zero > "$out" ;;
  change) echo more >> '${tmp}/movies/Film.mkv'; echo converted > "$out" ;;
  hang) echo partial > "$out"; echo $$ > '${tmp}/pid'; exec sleep 30 ;;
  *) echo converted > "$out" ;;
esac
`,
    { mode: 0o755 },
  );
  mode = (m) => fs.writeFile(path.join(tmp, "mode"), m);
  await mode("ok");
  db = openDatabase(":memory:");
  const movies = path.join(tmp, "movies");
  await fs.mkdir(movies, { recursive: true });
  setSettings(db, { folders: [{ path: movies, name: "movies", kind: "movies" }] });
  const add = async (name: string, at = movies) => {
    const video = path.join(at, `${name}.mkv`);
    await fs.writeFile(video, "x".repeat(100_000));
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: name, kind: "movie", title: name, rootFolder: at });
    return upsertLibraryFile(db, { titleId: title.id, path: video, size: 100_000 }).id;
  };
  file = await add("Film");
  other = await add("Zweiter");
  service = make();
});

afterEach(async () => {
  service.stop();
  await fs.rm(tmp, { recursive: true, force: true });
});

const choice = { format: "h265", quality: "balanced" } as const;
const variant = async (id = file, s = service) => (await s.state(id)).session?.variants[0];
const settled = async (state: string, id = file, s = service) => {
  await expect.poll(async () => (await variant(id, s))?.state, { timeout: 4000 }).toBe(state);
};
const pid = async () => {
  let found = 0;
  await expect.poll(async () => (found = Number(await fs.readFile(path.join(tmp, "pid"), "utf8").catch(() => "")))).toBeGreaterThan(0);
  return found;
};
const running = (p: number) => {
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${p}/stat`, "utf8"));
  } catch {
    return false;
  }
};

describe.skipIf(process.platform === "win32")("Probe auf dem Server", () => {
  it("wandelt Szenen um, schätzt und gibt nur die Dateien dieser Probe heraus", async () => {
    await service.start(file, choice);
    await settled("done");
    const { session } = await service.state(file);
    expect(session!.scenes).toHaveLength(1);
    const made = session!.variants[0]!;
    expect(made.estimate!.size.low).toBeGreaterThan(0);
    const name = made.scenes![0]!.clip!;
    expect(service.file(session!.id, name)?.path).toContain(dir());
    expect(service.file(session!.id, session!.scenes[0]!.old!)).toBeDefined();
    for (const wrong of ["../namarr.sqlite", `../${session!.id}/${name}`, "s9-old.jpg", "", "."]) {
      expect(service.file(session!.id, wrong)).toBeUndefined();
    }
    expect(service.file("nobody", name)).toBeUndefined();
  });

  it("macht immer nur eine Probe auf einmal und sagt, welche läuft", async () => {
    await mode("hang");
    await service.start(file, choice);
    await expect(service.start(other, choice)).rejects.toThrow("sample_error_busy");
    expect((await service.state(other)).busy).toMatchObject({ name: "Film.mkv", fileId: file });
    await service.cancel(file);
  });

  it("beendet beim Abbrechen ffmpeg und räumt alles weg", async () => {
    await mode("hang");
    await service.start(file, choice);
    const ffmpeg = await pid();
    await service.cancel(file);
    await expect.poll(() => running(ffmpeg)).toBe(false);
    await expect.poll(leftovers).toEqual([]);
    expect((await service.state(file)).session).toBeUndefined();
    // Free for the next one
    await mode("ok");
    await service.start(other, choice);
    await settled("done", other);
  });

  it("sagt, woran es lag, und lässt nach einem Fehler nichts liegen", async () => {
    await mode("fail");
    await service.start(file, choice);
    await settled("failed");
    expect((await variant())!.error).toContain("Conversion failed!");
    expect(await leftovers()).toEqual([]);
  });

  it("bricht ab, wenn es zu lange dauert", async () => {
    await mode("hang");
    service = make({ timeLimitMs: 300 });
    await service.start(file, choice);
    await settled("failed");
    expect((await variant())!.error).toContain("sample_error_timeLimit");
    expect(await leftovers()).toEqual([]);
  });

  it("lässt beim Abbrechen, noch während die Datei angesehen wird, nichts als laufend stehen", async () => {
    await fs.writeFile(path.join(tmp, "ffprobe"), `#!/bin/sh\nsleep 0.2\ncat '${tmp}/probe.json'\n`, { mode: 0o755 });
    const started = service.start(file, choice);
    const refused = expect(started).rejects.toThrow();
    await service.cancel(file);
    await refused;
    expect((await service.state(file)).session).toBeUndefined();
    expect(service.active).toBe(false);
    expect(await leftovers()).toEqual([]);
  });

  it("hört auf, wenn die Dateien mehr Platz nehmen, als die Probe darf", async () => {
    await mode("big");
    service = make({ maxBytes: 500_000 });
    await service.start(file, choice);
    await settled("failed");
    expect((await variant())!.error).toContain("sample_error_tooLarge");
    expect(await leftovers()).toEqual([]);
  });

  it("räumt nach einem Neustart auf, und nach Ablauf der Zeit", async () => {
    const old = path.join(dir(), "0123456789abcdef0123456789abcdef");
    await fs.mkdir(old, { recursive: true });
    await fs.writeFile(path.join(old, "s0.mkv"), "left");
    let now = 1_000_000;
    service = make({ now: () => now });
    expect(await leftovers()).toEqual([]);

    await service.start(file, choice);
    await settled("done");
    now += 3600_000;
    service.sweep();
    expect((await service.state(file)).session).toBeDefined();
    now += 7 * 3600_000;
    service.sweep();
    expect((await service.state(file)).session).toBeUndefined();
    expect(await leftovers()).toEqual([]);
  });

  it("räumt beim Beenden auf", async () => {
    await mode("hang");
    await service.start(file, choice);
    const ffmpeg = await pid();
    service.stop();
    await expect.poll(() => running(ffmpeg)).toBe(false);
    expect(await leftovers()).toEqual([]);
  });

  it("fängt ohne genug freien Platz nicht an", async () => {
    service = make({ freeBytes: async () => 1000 });
    await expect(service.start(file, choice)).rejects.toThrow("sample_error_space");
    expect(await leftovers()).toEqual([]);
  });

  it("sagt schlicht, wenn ffmpeg fehlt, statt abzustürzen", async () => {
    service = make({ ffmpeg: path.join(tmp, "missing") });
    expect((await service.state(file)).can.ffmpeg).toBe(false);
    await expect(service.start(file, choice)).rejects.toThrow("sample_error_noFfmpeg");
  });

  it("liest keine Datei außerhalb der Bibliotheksordner", async () => {
    setSettings(db, { folders: [{ path: path.join(tmp, "elsewhere"), name: "x", kind: "movies" }] });
    await expect(service.start(file, choice)).rejects.toThrow();
    expect(await leftovers()).toEqual([]);
  });

  it("verwirft das Ergebnis, wenn sich die Datei währenddessen ändert", async () => {
    await mode("change");
    await service.start(file, choice);
    await settled("failed");
    expect((await variant())!.error).toContain("sample_error_changed");
    expect(await leftovers()).toEqual([]);
  });

  it("gibt Bilder und Szenen nur an Angemeldete heraus, zum Laden mit sprechendem Namen", async () => {
    await service.start(file, choice);
    await settled("done");
    const { session } = await service.state(file);
    const clip = session!.variants[0]!.scenes![0]!.clip!;
    const env = readEnv({ NAMARR_TOKEN: "a-token-long-enough-for-tests" });
    const rt = { db, env, samples: service };
    const get = (name: string, query = "", token = rt.env.token) =>
      serveSample(
        rt,
        new Request(`http://localhost/api/sample/${session!.id}/${name}${query}`, { headers: { authorization: `Bearer ${token}` } }),
        session!.id,
        name,
      );
    expect((await get(clip, "", "wrong")).status).toBe(401);
    expect((await get("..%2Fnamarr.sqlite")).status).toBe(404);
    const picture = await get(session!.scenes[0]!.old!);
    expect(picture.headers.get("content-type")).toBe("image/jpeg");
    expect(picture.headers.get("content-disposition")).toBeNull();
    const download = await get(clip, "?download");
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain(encodeURIComponent("Film - 1 H.265 balanced.mkv"));
  });

  it("sagt bei ungerader Bildgröße, dass H.265 das nicht kann, AV1 aber schon", async () => {
    const odd = { ...PROBE, streams: [{ ...PROBE.streams[0]!, width: 321, height: 181 }] };
    await fs.writeFile(path.join(tmp, "probe.json"), JSON.stringify(odd));
    await expect(service.start(file, choice)).rejects.toThrow("sample_error_oddSize");
    await service.start(file, { format: "av1", quality: "balanced" });
    await settled("done");
  });

  it("löscht im Ordner der Proben nur, was es selbst angelegt hat", async () => {
    service.stop();
    await fs.mkdir(dir(), { recursive: true });
    await fs.writeFile(path.join(dir(), "urlaub.mkv"), "mine");
    service = make();
    await service.start(file, choice);
    await settled("done");
    service.stop();
    await expect(fs.readFile(path.join(dir(), "urlaub.mkv"), "utf8")).resolves.toBe("mine");
  });

  it("folgt einem Ordner der Proben, der ein Verweis auf eine größere Platte ist, und lässt den Verweis stehen", async () => {
    service.stop();
    const disk = path.join(tmp, "disk");
    await fs.mkdir(path.join(disk, "0123456789abcdef0123456789abcdef"), { recursive: true });
    await fs.writeFile(path.join(disk, "0123456789abcdef0123456789abcdef", "s0.mkv"), "left");
    await fs.rm(dir(), { recursive: true, force: true });
    await fs.mkdir(path.dirname(dir()), { recursive: true });
    await fs.symlink(disk, dir());
    service = make();
    expect(await fs.readdir(disk)).toEqual([]);
    await service.start(file, choice);
    await settled("done");
    expect(await fs.readdir(disk)).toHaveLength(1);
    service.stop();
    expect((await fs.lstat(dir())).isSymbolicLink()).toBe(true);
    expect(await fs.readdir(disk)).toEqual([]);
  });

  it("probiert eine umbenannte Datei unter ihrem neuen Namen", async () => {
    // Looked at under the old name, as on opening the dialog
    await service.state(file);
    const [from, to] = [path.join(tmp, "movies", "Film.mkv"), path.join(tmp, "movies", "Film (2010).mkv")];
    await fs.rename(from, to);
    db.$client.query("UPDATE library_files SET path = ? WHERE id = ?").run(to, file);
    await service.start(file, choice);
    await settled("done");
  });

  it("hält eine Datei nicht für immer für beschädigt, wenn ffprobe nur einmal fehlte oder scheiterte", async () => {
    const probe = path.join(tmp, "ffprobe");
    await fs.rename(probe, `${probe}.away`);
    expect((await service.state(file)).refused).toBeDefined();
    await fs.rename(`${probe}.away`, probe);
    expect((await service.state(file)).refused).toBeUndefined();
  });

  it("behält das erste Ergebnis, wenn ein neuer Versuch derselben Wahl abgebrochen wird oder scheitert", async () => {
    await service.start(file, choice);
    await settled("done");
    const clip = async () => {
      const { session } = await service.state(file);
      return { session: session!, made: session!.variants[0]!, path: service.file(session!.id, session!.variants[0]!.scenes![0]!.clip) };
    };
    const first = await clip();
    await mode("hang");
    await service.start(file, choice);
    await pid();
    await service.cancel(file);
    const after = await clip();
    expect(after.made.state).toBe("done");
    expect(after.made.scenes).toEqual(first.made.scenes);
    await expect(fs.readFile(after.path!.path, "utf8")).resolves.toBe("converted\n");

    await mode("fail");
    await service.start(file, choice);
    await expect.poll(async () => (await variant())?.error).toContain("Conversion failed!");
    const kept = await clip();
    expect(kept.made.state).toBe("done");
    await expect(fs.readFile(kept.path!.path, "utf8")).resolves.toBe("converted\n");
  });

  it("lässt ffmpeg beim Schreiben nicht an den freien Rest der Platte", async () => {
    await mode("big");
    // Room to begin with: what the sample is expected to take and the spare
    service = make({ freeBytes: async () => 200 * 1024 ** 2 + 500_000 });
    await service.start(file, choice);
    await settled("failed");
    expect((await variant())!.error).toContain("sample_error_tooLarge");
    expect(await leftovers()).toEqual([]);
  });
});
