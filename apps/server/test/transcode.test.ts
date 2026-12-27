import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type Db, getLibraryFileById, openDatabase, setFileMedia, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Route } from "~/routes/api/library.files.$fileId.stream";
import { readEnv } from "~/server/env.server";
import { conversionArgs, mediaOf, parsePosition, parseStart, playbackPlan, positionArgs, Transcoder } from "~/server/transcode.server";

let dir = "";
let warnings: unknown[] = [];
const log = { warn: (o: unknown) => void warnings.push(o) } as never;

/** A stand-in for ffmpeg: a shell script that notes each call (pid) and then does `body`. */
async function fakeFfmpeg(body: string, name = "ffmpeg"): Promise<string> {
  const file = path.join(dir, name);
  await fs.writeFile(file, `#!/bin/sh\necho $$ >> '${dir}/calls'\n${body}\n`, { mode: 0o755 });
  return file;
}
const pids = async () => (await fs.readFile(path.join(dir, "calls"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(Number);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Writes something, then stays like a long conversion. */
const ENDLESS = "printf MP4DATA\nexec sleep 30";

const request = (t: Transcoder, opts: { viewer?: string; signal?: AbortSignal } = {}) =>
  t.stream("/media/Film.mkv", { start: 0, hevc: false, viewer: opts.viewer, signal: opts.signal ?? new AbortController().signal });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-transcode-"));
  warnings = [];
});
afterEach(async () => {
  for (const pid of await pids()) if (alive(pid)) process.kill(pid, "SIGKILL");
  await fs.rm(dir, { recursive: true, force: true });
});

describe("Welche Tonspur umgewandelt wird", () => {
  const media = (codec: string) => ({ audio: [{ codec }], duration: 90, videoCodec: "H.264" });

  it("lässt die Codecs, die Browser abspielen, unverändert", () => {
    for (const codec of ["aac", "mp3", "opus", "flac", "vorbis"]) expect(playbackPlan(media(codec), true)).toEqual({ convert: false });
  });

  it("wandelt alle anderen um", () => {
    for (const codec of ["ac3", "eac3", "dts", "truehd", "pcm_s24le", "mp2"]) {
      expect(playbackPlan(media(codec), true)).toEqual({ convert: true, codec, duration: 90 });
    }
  });

  it("richtet sich nach der ersten Tonspur, die auch umgewandelt würde", () => {
    const two = { ...media("aac"), audio: [{ codec: "aac" }, { codec: "dts" }] };
    expect(playbackPlan(two, true)).toEqual({ convert: false });
  });

  it("bleibt ohne ffmpeg, Laufzeit oder Bildspur bei der Datei und nennt die stumme Spur", () => {
    expect(playbackPlan(media("dts"), false)).toEqual({ convert: false, silent: "dts" });
    expect(playbackPlan({ ...media("dts"), duration: undefined }, true)).toEqual({ convert: false, silent: "dts" });
    expect(playbackPlan({ ...media("dts"), videoCodec: undefined }, true)).toEqual({ convert: false, silent: "dts" });
  });

  it("spielt die Datei ab, wenn nichts über sie bekannt ist", () => {
    expect(playbackPlan(undefined, true)).toEqual({ convert: false });
    expect(playbackPlan({ audio: [], duration: 90, videoCodec: "H.264" }, true)).toEqual({ convert: false });
  });
});

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return process.platform === "linux";
  } catch {
    return false;
  }
})();

// With the real ffmpeg, where there is one
describe.skipIf(!hasFfmpeg)("Speicher der Umwandlung", () => {
  /** About 260 MB of noise in 6 s, a keyframe every `gop` pictures, with AC3 sound. */
  const film = (gop: number) => {
    const file = path.join(dir, "film.mkv");
    const picture = "color=gray:size=1280x720:rate=25,noise=alls=100:allf=t";
    execFileSync("ffmpeg", [
      ...["-v", "error", "-f", "lavfi", "-i", picture, "-f", "lavfi", "-i", "sine=r=48000", "-t", "6"],
      ...["-c:v", "libx264", "-preset", "ultrafast", "-qp", "8", "-g", String(gop), "-sc_threshold", "0", "-c:a", "ac3", file],
    ]);
    return file;
  };
  /** Peak memory in MB of an ffmpeg whose viewer reads nothing after the first bytes. */
  const peak = async (file: string) => {
    const t = new Transcoder(await fakeFfmpeg('exec ffmpeg "$@"', "real-ffmpeg"), log);
    const res = await t.stream(file, { start: 0, hevc: false, signal: new AbortController().signal });
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 1000));
    const status = await fs.readFile(`/proc/${(await pids())[0]}/status`, "utf8");
    await res.body?.cancel();
    return Number(/VmHWM:\s+(\d+)/.exec(status)?.[1]) / 1024;
  };

  it("bleibt klein bei einem Film mit üblichen Schlüsselbildern", async () => {
    expect(await peak(film(25))).toBeLessThan(200);
  }, 60_000);

  it("hält eine präparierte Datei mit nur einem Schlüsselbild nicht ganz im Speicher", async () => {
    expect(await peak(film(99_999))).toBeLessThan(200);
  }, 60_000);
});

describe.skipIf(!hasFfmpeg)("Zeitanzeige nach einem Sprung", () => {
  it.each(["mkv", "mp4", "ts"])("zeigt die Zeit im Film, an der das umgewandelte Bild wirklich steht (%s)", async (ext) => {
    const film = path.join(dir, `Film.${ext}`);
    // Keyframes only every two seconds
    const source =
      "-v error -f lavfi -i testsrc2=s=160x90:r=25:d=20 -f lavfi -i sine=d=20 -c:v libx264 -g 50 -sc_threshold 0 -bf 0 -c:a ac3";
    execFileSync("ffmpeg", [...source.split(" "), film]);
    const t = new Transcoder("ffmpeg", log);
    const { start, position } = await t.position(film, 7.1);
    const res = await t.stream(film, { start, hevc: false, signal: new AbortController().signal });
    const out = path.join(dir, "out.mp4");
    await fs.writeFile(out, Buffer.from(await res.arrayBuffer()));
    // The last picture of the film stands at 19.96; the player shows `position` + the time in the stream
    const args = ["-v", "error", "-copyts", "-i", out, "-map", "0:v:0", "-c", "copy", "-f", "framecrc", "-"];
    const lines = execFileSync("ffmpeg", args).toString();
    const [, num, den] = /^#tb 0: (\d+)\/(\d+)/m.exec(lines)!;
    const last = Math.max(...[...lines.matchAll(/^0,\s*-?\d+,\s*(-?\d+),/gm)].map((m) => (Number(m[1]) * Number(num)) / Number(den)));
    expect(Math.abs(position + last - 19.96)).toBeLessThan(0.25);
  });
});

describe("Aufruf von ffmpeg", () => {
  it("nimmt die erste Bild- und die erste Tonspur", () => {
    const args = conversionArgs("/media/a.mkv", 0, false);
    expect(args.filter((_, i) => args[i - 1] === "-map")).toEqual(["0:V:0", "0:a:0"]);
  });

  it("liest den Beginn aus der Spur, die zuerst einsetzt", () => {
    expect(parsePosition("#tb 0: 1/1000\n#tb 1: 1/90000\n1, 540000, 540000, 3134, 418, 0x1\n0, 8000, 8000, 40, 89, 0x2\n")).toBe(6);
  });

  it("begrenzt, was ffmpeg im Speicher sammelt, auch ohne Schlüsselbilder und ohne Ton", () => {
    const args = conversionArgs("/media/a.mkv", 0, false);
    expect(Number(args[args.indexOf("-frag_size") + 1])).toBeLessThanOrEqual(16_000_000);
    expect(Number(args[args.indexOf("-max_interleave_delta") + 1])).toBeLessThanOrEqual(1_000_000);
  });

  it("kopiert das Bild, wandelt nur eine Tonspur in AAC um und hält Ton und Bild beieinander", () => {
    const args = conversionArgs("/media/-i.mkv", 12.5, false);
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    expect(value("-c:v")).toBe("copy");
    expect(value("-c:a")).toBe("aac");
    expect(value("-ac")).toBe("2");
    expect(value("-ss")).toBe("12.500");
    expect(args.indexOf("-noaccurate_seek")).toBeLessThan(args.indexOf("-i"));
    expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
    expect(args.filter((a) => a === "-map")).toHaveLength(2);
    expect(args).toContain("-sn");
    expect(args).toContain("-dn");
    expect(args).not.toContain("-tag:v");
    expect(args.at(-1)).toBe("pipe:1");
  });

  it("gibt den Pfad nur als Datei weiter, nie als Option oder Adresse", () => {
    for (const file of ["-y.mkv", "http://example.org/x.mkv", "concat:a|b"]) {
      const args = conversionArgs(file, 0, false);
      expect(args[args.indexOf("-i") + 1]).toBe(`file:${file}`);
      expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe("file");
      expect(args).not.toContain(file);
    }
  });

  it("kennzeichnet HEVC als hvc1", () => {
    const args = conversionArgs("/media/a.mkv", 0, true);
    expect(args[args.indexOf("-tag:v") + 1]).toBe("hvc1");
  });

  it("fragt den Startpunkt mit demselben Sprung ab wie die Umwandlung", () => {
    const stream = conversionArgs("/media/a.mkv", 7, false);
    const probe = positionArgs("/media/a.mkv", 7);
    const input = stream.slice(0, stream.indexOf("-i") + 2);
    expect(probe.join(" ")).toContain(input.join(" "));
  });

  it("liest die Zeit des ersten Bildes aus der framecrc-Ausgabe", () => {
    expect(parsePosition("#software: x\n#tb 0: 1/1000\n#media_type 0: video\n0,       7405,       7485,       40,  89, 0xf52f2878\n")).toBe(
      7.485,
    );
    expect(parsePosition("#tb 0: 1/90000\n0, -7200, 0, 3600, 832, 0xe8b019df, S=1, 1\n")).toBe(0);
    expect(parsePosition("")).toBeUndefined();
  });

  it("nimmt nur eine schlichte Zahl als Startpunkt an", () => {
    expect(parseStart(null)).toBe(0);
    expect(parseStart("90.5")).toBe(90.5);
    for (const bad of ["", "-1", "1e9", "abc", "1:30", "NaN", "Infinity", "1.", "9999999", "5 -i x"])
      expect(parseStart(bad)).toBeUndefined();
  });
});

describe("Umwandlung als Prozess", () => {
  it("bleibt beim letzten Schlüsselbild, wenn dahinter keines mehr kommt", async () => {
    // Nothing from 40 s on
    const body =
      'while [ "$1" != -ss ]; do shift; done\n[ "$(echo "$2" | cut -d. -f1)" -lt 40 ] && printf "#tb 0: 1/1\\n0, 0, 20, 1, 1, 0x0\\n"; exit 0';
    const t = new Transcoder(await fakeFfmpeg(body), log);
    expect(await t.position("/media/a.mkv", 30, 25)).toEqual({ start: 35, position: 20 });
  });

  it("startet kein ffmpeg für eine Anfrage, die schon abgebrochen ist", async () => {
    const t = new Transcoder(await fakeFfmpeg("printf MP4DATA"), log);
    await request(t, { signal: AbortSignal.abort() });
    expect(t.active).toBe(0);
    expect(await pids()).toEqual([]);
  });

  it("reicht die Ausgabe von ffmpeg durch und gibt den Platz danach frei", async () => {
    const t = new Transcoder(await fakeFfmpeg("printf MP4DATA"), log, 1);
    const res = await request(t);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(await res.text()).toBe("MP4DATA");
    expect(t.active).toBe(0);
    expect(warnings).toEqual([]);
  });

  it("antwortet ohne ffmpeg mit 503", async () => {
    const t = new Transcoder(path.join(dir, "gibt-es-nicht"), log);
    expect((await request(t)).status).toBe(503);
    expect(await t.available()).toBe(false);
    expect(t.active).toBe(0);
  });

  it("antwortet mit 500 und protokolliert, was ffmpeg sagt, wenn es gleich scheitert", async () => {
    const t = new Transcoder(await fakeFfmpeg("echo 'Invalid data found' >&2\nexit 1"), log);
    const res = await request(t);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("Invalid data");
    expect(warnings).toMatchObject([{ code: 1, stderr: "Invalid data found\n" }]);
    expect(t.active).toBe(0);
  });

  it("bricht die Antwort ab, wenn ffmpeg mittendrin scheitert", async () => {
    const t = new Transcoder(await fakeFfmpeg("printf MP4DATA\nsleep 0.2\nexit 1"), log);
    const res = await request(t);
    await expect(res.text()).rejects.toThrow();
    expect(warnings).toHaveLength(1);
  });

  it("beendet ffmpeg, wenn die Verbindung abbricht", async () => {
    const t = new Transcoder(await fakeFfmpeg(ENDLESS), log);
    const gone = new AbortController();
    const res = await request(t, { signal: gone.signal });
    const [pid] = await pids();
    expect(alive(pid!)).toBe(true);
    gone.abort();
    await expect.poll(() => alive(pid!)).toBe(false);
    expect(t.active).toBe(0);
    expect(warnings).toEqual([]);
    await res.body?.cancel().catch(() => {});
  });

  it("beendet ffmpeg, wenn die Antwort verworfen wird", async () => {
    const t = new Transcoder(await fakeFfmpeg(ENDLESS), log);
    const res = await request(t);
    await res.body!.cancel();
    const [pid] = await pids();
    await expect.poll(() => alive(pid!)).toBe(false);
    expect(t.active).toBe(0);
  });

  it("beendet ffmpeg, wenn die Verbindung schon vor der ersten Ausgabe abbricht", async () => {
    const t = new Transcoder(await fakeFfmpeg("exec sleep 30"), log);
    const gone = new AbortController();
    const res = request(t, { signal: gone.signal });
    await expect.poll(pids).toHaveLength(1);
    gone.abort();
    await res;
    const [pid] = await pids();
    await expect.poll(() => alive(pid!)).toBe(false);
    expect(t.active).toBe(0);
  });

  it("lässt ffmpeg nur so weit schreiben, wie gelesen wird", async () => {
    const t = new Transcoder(await fakeFfmpeg(`while :; do head -c 1048576 /dev/zero || exit; echo . >> '${dir}/written'; done`), log);
    const res = await request(t);
    await new Promise((r) => setTimeout(r, 700));
    const written = (await fs.readFile(path.join(dir, "written"), "utf8").catch(() => "")).length / 2;
    expect(written).toBeLessThan(16);
    await res.body!.cancel();
  });

  it("begrenzt die gleichzeitigen Umwandlungen mit einer klaren Antwort", async () => {
    const t = new Transcoder(await fakeFfmpeg(ENDLESS), log, 2);
    const a = await request(t, { viewer: "a" });
    await request(t, { viewer: "b" });
    expect(t.hasRoom("c")).toBe(false);
    const third = await request(t, { viewer: "c" });
    expect(third.status).toBe(429);
    expect(await third.text()).toContain("Too many conversions");
    expect(await pids()).toHaveLength(2);
    await a.body!.cancel();
    expect(t.hasRoom("c")).toBe(true);
    t.stop();
  });

  it("ersetzt beim Sprung die laufende Umwandlung desselben Fensters", async () => {
    const t = new Transcoder(await fakeFfmpeg(ENDLESS), log, 1);
    await request(t, { viewer: "a" });
    expect(t.hasRoom("a")).toBe(true);
    const next = await request(t, { viewer: "a" });
    expect(next.status).toBe(200);
    const [first, second] = await pids();
    await expect.poll(() => alive(first!)).toBe(false);
    expect(alive(second!)).toBe(true);
    expect(t.active).toBe(1);
    t.stop();
  });

  it("beendet beim Herunterfahren alles und beginnt nichts mehr", async () => {
    const t = new Transcoder(await fakeFfmpeg(ENDLESS), log);
    await request(t, { viewer: "a" });
    await request(t, { viewer: "b" });
    t.stop();
    const running = await pids();
    await expect.poll(() => running.some(alive)).toBe(false);
    expect((await request(t)).status).toBe(503);
    expect(await pids()).toHaveLength(2);
  });

  it("sucht beim Sprung nach vorn ein Schlüsselbild hinter der bisherigen Stelle", async () => {
    // Keyframes every 20 seconds
    const t = new Transcoder(
      await fakeFfmpeg(
        "while [ \"$1\" != -ss ]; do shift; done\nat=$(echo $2 | cut -d. -f1)\nprintf '#tb 0: 1/1\\n0, 0, %s, 1, 1, 0x0\\n' $((at / 20 * 20))",
      ),
      log,
    );
    expect(await t.position("/media/a.mkv", 30)).toEqual({ start: 30, position: 20 });
    expect(await t.position("/media/a.mkv", 30, 20)).toEqual({ start: 45, position: 40 });
    expect(await t.position("/media/a.mkv", 0)).toEqual({ start: 0, position: 0 });
  });

  it("gibt nur Startpunkte zurück, die die Route auch annimmt", async () => {
    const t = new Transcoder(await fakeFfmpeg("exit 1"), log);
    // What the player's time line yields: the time of a playing video has many decimals
    const { start } = await t.position("/media/a.mkv", 109.287593);
    expect(parseStart(String(start))).toBe(109.288);
  });

  it("nimmt den gewünschten Punkt, wenn sich das Schlüsselbild nicht ermitteln lässt", async () => {
    const t = new Transcoder(await fakeFfmpeg("exit 1"), log);
    expect(await t.position("/media/a.mkv", 30)).toEqual({ start: 30, position: 30 });
  });
});

describe("Route des Video-Streams", () => {
  const KEY = Symbol.for("namarr.runtime");
  const holder = globalThis as { [KEY]?: unknown };
  const TOKEN = "t".repeat(32);
  let db: Db;
  let id = 0;
  let transcoder: Transcoder;

  beforeEach(async () => {
    db = openDatabase(":memory:");
    const file = path.join(dir, "Film.mkv");
    await fs.writeFile(file, "0123456789");
    const stat = await fs.stat(file);
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "Film", rootFolder: dir });
    const row = upsertLibraryFile(db, { titleId: title.id, path: file, size: stat.size });
    id = row.id;
    const media = { size: stat.size, mtime: Math.round(stat.mtimeMs), videoCodec: "H.264", audio: [{ codec: "dts" }], subtitles: [] };
    setFileMedia(db, row, media, []);
    transcoder = new Transcoder(await fakeFfmpeg("printf MP4DATA"), log);
    // No ffprobe: the route must not need one for a file it has looked into
    holder[KEY] = { db, env: readEnv({ NAMARR_TOKEN: TOKEN, NAMARR_FFPROBE: path.join(dir, "no-ffprobe") }), transcoder };
  });
  afterEach(() => {
    delete holder[KEY];
    db.$client.close();
  });

  const call = (query: string, init: RequestInit & { anonymous?: boolean } = {}, fileId: number | string = id) => {
    const handlers = (Route.options.server as { handlers: Record<string, (ctx: unknown) => Promise<Response>> }).handlers;
    const headers = { ...(init.headers as Record<string, string>), ...(!init.anonymous && { authorization: `Bearer ${TOKEN}` }) };
    const req = new Request(`http://localhost/api/library/files/${fileId}/stream${query}`, { ...init, headers });
    return handlers[req.method]!({ request: req, params: { fileId: String(fileId) } });
  };

  it("lehnt Anfragen ohne Anmeldung ab, ohne ffmpeg zu starten", async () => {
    expect((await call("?audio=aac", { anonymous: true })).status).toBe(401);
    expect(await pids()).toEqual([]);
  });

  it("wandelt mit ?audio=aac um, sonst kommt die Datei selbst", async () => {
    expect(await (await call("?audio=aac&start=3&viewer=abc")).text()).toBe("MP4DATA");
    expect(await (await call("")).text()).toBe("0123456789");
    expect(await pids()).toHaveLength(1);
  });

  it("kennzeichnet HEVC aus der Bibliothek beim Umwandeln als hvc1", async () => {
    const row = getLibraryFileById(db, id)!;
    setFileMedia(db, row, { ...row.media!, videoCodec: "H.265" }, []);
    await fakeFfmpeg('echo "$*"');
    expect(await (await call("?audio=aac")).text()).toContain("-tag:v hvc1");
  });

  it("setzt einen abgebrochenen Stream nicht fort: das wäre ein neuer von vorn", async () => {
    expect((await call("?audio=aac", { headers: { range: "bytes=445552-" } })).status).toBe(409);
    expect(await pids()).toEqual([]);
    expect((await call("?audio=aac", { headers: { range: "bytes=0-" } })).status).toBe(200);
  });

  it("startet bei HEAD kein ffmpeg", async () => {
    const res = await call("?audio=aac", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(await pids()).toEqual([]);
  });

  it("lehnt ungültige Startwerte und Parameter ab", async () => {
    for (const query of ["?audio=aac&start=-5", "?audio=aac&start=abc", "?audio=aac&start=", "?audio=ac3", "?audio=aac&viewer=a/b"]) {
      expect((await call(query)).status, query).toBe(400);
    }
    expect(await pids()).toEqual([]);
  });

  it("antwortet für unbekannte oder verschwundene Dateien mit 404", async () => {
    expect((await call("?audio=aac", {}, 999)).status).toBe(404);
    await fs.rm(path.join(dir, "Film.mkv"));
    expect((await call("?audio=aac")).status).toBe(404);
    expect(await pids()).toEqual([]);
  });

  it("sieht nur dann neu in die Datei, wenn sie sich geändert hat", async () => {
    const stored = { size: 10, mtime: 0, audio: [], subtitles: [] };
    const file = path.join(dir, "Film.mkv");
    const fresh = { ...stored, size: 11 };
    const mtime = Math.round((await fs.stat(file)).mtimeMs);
    expect(await mediaOf({ path: file, media: { ...stored, mtime } }, async () => fresh)).toEqual({ ...stored, mtime });
    expect(await mediaOf({ path: file, media: stored }, async () => fresh)).toBe(fresh);
  });

  it("sieht neu in eine Datei, die bei gleicher Zeit eine andere Größe hat", async () => {
    const file = path.join(dir, "Film.mkv");
    await fs.writeFile(file, "0123456789");
    const fresh = { size: 10, mtime: Math.round((await fs.stat(file)).mtimeMs), audio: [], subtitles: [] };
    expect(await mediaOf({ path: file, media: { ...fresh, size: 9 } }, async () => fresh)).toBe(fresh);
  });
});
