import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createUser, openDatabase } from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  changeAccountPassword,
  hashPassword,
  hashSessionToken,
  isPublicPath,
  newSession,
  SESSION_COOKIE,
  signOut,
} from "~/server/auth.server";
import { readEnv } from "~/server/env.server";
import { LINK_IDLE_MS, LINK_LIMIT, LINK_MAX_MS, PlayLinks } from "~/server/play-links.server";

let dir = "";
let movies = "";
let file = "";
let clock = 0;
let links: PlayLinks;
/** What the library holds, by id. */
let library = new Map<number, string>();

const lookup = (id: number) => (library.has(id) ? { id, path: library.get(id)! } : undefined);

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-play-")));
  movies = path.join(dir, "movies");
  await fs.mkdir(movies);
  file = path.join(movies, "Der Film (2020) #1 ?100% ä.mkv");
  await fs.writeFile(file, "0123456789abcdefghij");
  await fs.writeFile(path.join(movies, "other.mkv"), "other");
  library = new Map([
    [1, file],
    [2, path.join(movies, "other.mkv")],
  ]);
  clock = 1_000_000;
  links = new PlayLinks(() => clock);
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const make = async (id = 1, session?: string) => (await links.create(lookup(id)!, [movies], session))!;
const ask = (url: string, init?: RequestInit, roots = [movies]) => links.serve(new Request(`http://nas:8420${url}`, init), lookup, roots);
const status = async (url: string, init?: RequestInit, roots?: string[]) => (await ask(url, init, roots)).status;

describe("Link für einen externen Player", () => {
  it("gilt ohne Anmeldung und nennt am Ende den Dateinamen, sicher kodiert", async () => {
    const url = await make();
    expect(url).toMatch(/^\/play\/[\w-]{43}\/Der%20Film%20\(2020\)%20%231%20%3F100%25%20%C3%A4\.mkv$/);
    expect(isPublicPath(url)).toBe(true);
    expect(["/play/x", "/play/a/b/c", "/play/a.b/c"].filter(isPublicPath)).toEqual([]);
    const res = await ask(url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/x-matroska");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.text()).toBe("0123456789abcdefghij");
  });

  it("liefert Teile (Range) und HEAD", async () => {
    const url = await make();
    const part = await ask(url, { headers: { range: "bytes=4-9" } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("456789");
    const head = await ask(url, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("20");
  });

  it("jeder Link ist ein anderer, und gespeichert ist nur ein Hash", async () => {
    const [a, b] = [await make(), await make()];
    expect(a).not.toBe(b);
    const kept = [...(links as unknown as { links: Map<string, unknown> }).links];
    expect(JSON.stringify(kept, (_, v) => (typeof v === "bigint" ? String(v) : v))).not.toContain(a.split("/")[2]);
  });

  it("antwortet immer gleich, ob falsch, abgelaufen oder verfälscht", async () => {
    const url = await make();
    const [, , token, name] = url.split("/");
    const flipped = `${token!.slice(0, -1)}${token!.endsWith("A") ? "B" : "A"}`;
    const wrong = [
      `/play/${flipped}/${name}`,
      `/play/${token}x/${name}`,
      `/play//${name}`,
      `/play/${token}`,
      `/play/${token}/${name}/more`,
      `/play/${token}/other.mkv`,
      `/play/${token}/..%2F..%2Fetc%2Fpasswd`,
      `/play/${token}/..%2Fmovies%2F${name}`,
      `/play/${token}/%2E%2E`,
      // Encoded twice
      `/play/${token}/${name!.replaceAll("%", "%25")}`,
      // Not to be decoded at all
      `/play/${token}/%E4%.mkv`,
    ];
    const seen = new Set<string>();
    for (const u of wrong) {
      const res = await ask(u);
      seen.add(JSON.stringify([res.status, [...res.headers], await res.text()]));
    }
    clock += LINK_MAX_MS + 1;
    const late = await ask(url);
    seen.add(JSON.stringify([late.status, [...late.headers], await late.text()]));
    expect([...seen]).toHaveLength(1);
    expect(late.status).toBe(404);
  });

  it("der Link des einen Films liefert nie den anderen", async () => {
    const [mine, other] = [await make(1), await make(2)];
    expect(await status(`/play/${mine.split("/")[2]}/other.mkv`)).toBe(404);
    expect(await status(`/play/${other.split("/")[2]}/${mine.split("/")[3]}`)).toBe(404);
  });

  it("nur GET und HEAD", async () => {
    const url = await make();
    for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
      const res = await ask(url, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
    }
  });

  it("läuft 12 Stunden nach der letzten Nutzung ab, spätestens 24 Stunden nach dem Erzeugen", async () => {
    const url = await make();
    clock += LINK_IDLE_MS - 1;
    expect(await status(url)).toBe(200);
    clock += LINK_IDLE_MS - 1;
    expect(await status(url)).toBe(200);
    clock += 3;
    expect(clock - 1_000_000).toBeGreaterThan(LINK_MAX_MS);
    expect(await status(url)).toBe(404);
    const idle = await make();
    clock += LINK_IDLE_MS + 1;
    expect(await status(idle)).toBe(404);
  });

  it("ist weg, sobald die Datei nicht mehr in der Bibliothek steht oder dort einen anderen Pfad hat", async () => {
    const url = await make();
    library.set(1, path.join(movies, "other.mkv"));
    expect(await status(url)).toBe(404);
    library.delete(1);
    expect(await status(url)).toBe(404);
  });

  it("liefert keine ausgetauschte Datei", async () => {
    const url = await make();
    await fs.writeFile(`${file}.new`, "another film, another size");
    await fs.rename(`${file}.new`, file);
    expect(await status(url)).toBe(404);
  });

  it("liefert nichts, wenn die Datei verschwunden oder ein Ordner ist", async () => {
    const url = await make();
    await fs.rm(file);
    expect(await status(url)).toBe(404);
    await fs.mkdir(file);
    expect(await status(url)).toBe(404);
  });

  it("nur innerhalb der erlaubten Ordner, auch wenn der Ordner später entfällt", async () => {
    const url = await make();
    expect(await status(url, undefined, [path.join(dir, "elsewhere")])).toBe(404);
    expect(await status(url, undefined, [])).toBe(404);
    expect(await links.create(lookup(1)!, [path.join(dir, "elsewhere")])).toBeUndefined();
  });

  it("folgt keinem Symlink aus den erlaubten Ordnern hinaus, auch keinem nachträglichen", async () => {
    const secret = path.join(dir, "secret.mkv");
    await fs.writeFile(secret, "0123456789abcdefghij");
    const url = await make();
    const before = await fs.stat(file);
    await fs.rm(file);
    await fs.symlink(secret, file);
    await fs.utimes(secret, before.atime, before.mtime);
    expect(await status(url)).toBe(404);
    expect(await links.create(lookup(1)!, [movies])).toBeUndefined();
  });

  it("bleibt in seiner Zahl begrenzt: der älteste weicht", async () => {
    const first = await make(2);
    for (let i = 0; i < LINK_LIMIT; i++) await make(2);
    expect(await status(first)).toBe(404);
    expect((links as unknown as { links: Map<string, unknown> }).links.size).toBe(LINK_LIMIT);
  });

  it("schreibt nichts ins Protokoll", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k));
    const out = vi.spyOn(process.stdout, "write");
    await status(await make());
    for (const spy of [...spies, out]) expect(JSON.stringify(spy.mock.calls)).not.toContain("/play/");
    vi.restoreAllMocks();
  });
});

describe("Link und Anmeldung", () => {
  const context = () => ({ env: readEnv({}), db: openDatabase(":memory:"), links });
  const cookie = (token: string) => new Headers({ cookie: `${SESSION_COOKIE}=${token}` });

  it("endet beim Abmelden des Browsers, der ihn gemacht hat", async () => {
    const ctx = context();
    const session = newSession(ctx.db);
    const [mine, others] = [await make(1, hashSessionToken(session)), await make(1, "another")];
    signOut(ctx, cookie(session));
    expect(await status(mine)).toBe(404);
    expect(await status(others)).toBe(200);
  });

  it("endet für alle, wenn das Passwort geändert wird", async () => {
    const ctx = context();
    createUser(ctx.db, "tristan", await hashPassword("geheim123"));
    const url = await make(1, "another");
    await changeAccountPassword(ctx, { current: "geheim123", next: "geheim456" }, { headers: new Headers(), desktop: false, delayMs: 0 });
    expect(await status(url)).toBe(404);
  });
});

describe("Link, der noch entsteht (die Platte läuft erst an)", () => {
  const context = () => ({ env: readEnv({}), db: openDatabase(":memory:"), links });
  const answer = async (url: string | undefined) => (url === undefined ? 404 : status(url));

  it("überlebt das Abmelden nicht", async () => {
    const ctx = context();
    const session = newSession(ctx.db);
    const pending = links.create(lookup(1)!, [movies], hashSessionToken(session));
    signOut(ctx, new Headers({ cookie: `${SESSION_COOKIE}=${session}` }));
    expect(await answer(await pending)).toBe(404);
  });

  it("überlebt eine Änderung des Passworts nicht", async () => {
    const ctx = context();
    createUser(ctx.db, "tristan", await hashPassword("geheim123"));
    // Someone with a stolen session keeps asking for links while the password is changed
    let done = false;
    const urls: (string | undefined)[] = [];
    const thief = (async () => {
      while (!done) urls.push(await links.create(lookup(1)!, [movies], "stolen"));
    })();
    await changeAccountPassword(ctx, { current: "geheim123", next: "geheim456" }, { headers: new Headers(), desktop: false, delayMs: 0 });
    done = true;
    await thief;
    expect(await Promise.all(urls.slice(-5).map(answer))).toEqual([404, 404, 404, 404, 404]);
  });

  it("ein anderer Browser bekommt seinen Link trotzdem", async () => {
    const pending = links.create(lookup(1)!, [movies], "mine");
    links.revokeSession("another");
    expect(await answer(await pending)).toBe(200);
  });
});

/** Handles this process has on files of the test, as the kernel lists them. */
async function openHandles(): Promise<number> {
  const all = await fs.readdir("/proc/self/fd");
  const targets = await Promise.all(all.map((fd) => fs.readlink(`/proc/self/fd/${fd}`).catch(() => "")));
  return targets.filter((t) => t.startsWith(dir)).length;
}

const settled = () => expect.poll(openHandles).toBe(0);

describe("Über die Leitung", () => {
  const SIZE = 64 * 1024 * 1024;
  let server: ReturnType<typeof Bun.serve>;
  let url = "";

  beforeEach(async () => {
    const big = new Uint8Array(SIZE);
    for (let i = 0; i < SIZE; i += 4096) big[i] = (i / 4096) % 251;
    await fs.writeFile(file, big);
    server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: (req) => links.serve(req, lookup, [movies]) });
    url = `${server.url.origin}${await make()}`;
  });
  afterEach(() => void server.stop(true));

  /** A player that reads the first bytes and then none, so the transfer stands. */
  async function stalled(range = "bytes=0-") {
    const reader = (await fetch(url, { headers: { range } })).body!.getReader();
    await reader.read();
    return reader;
  }

  it("liefert Bereiche Byte für Byte wie bisher, und schließt danach die Datei", async () => {
    const whole = await fs.readFile(file);
    for (const [range, from, to] of [
      ["bytes=0-", 0, SIZE],
      ["bytes=100-199", 100, 200],
      [`bytes=${SIZE - 5000}-`, SIZE - 5000, SIZE],
      ["bytes=-10", SIZE - 10, SIZE],
      ["bytes=524287-1048576", 524_287, 1_048_577],
    ] as const) {
      const res = await fetch(url, { headers: { range } });
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe(`bytes ${from}-${to - 1}/${SIZE}`);
      expect(Buffer.from(await res.arrayBuffer()).equals(whole.subarray(from, to))).toBe(true);
    }
    expect((await fetch(url, { headers: { range: `bytes=${SIZE}-` } })).status).toBe(416);
    expect((await fetch(url, { method: "HEAD" })).headers.get("content-length")).toBe(String(SIZE));
    await settled();
  });

  it("lässt bei vielen abgebrochenen Bereichen keine Datei offen", async () => {
    for (let round = 0; round < 5; round++) {
      await Promise.all(
        Array.from({ length: 20 }, async (_, i) => {
          const abort = new AbortController();
          const res = fetch(url, { headers: { range: `bytes=${i * 1000}-` }, signal: abort.signal });
          // Some before the answer, some in the middle of it
          if (i % 2) await res.then((r) => r.body!.getReader().read());
          abort.abort();
          await res.catch(() => {});
        }),
      );
    }
    await settled();
  });

  it("endet mit dem Link: was gerade läuft, bricht ab", async () => {
    const reader = await stalled();
    expect(await openHandles()).toBe(1);
    links.revokeAll();
    await settled();
    let got = 0;
    await expect(
      (async () => {
        for (let r = await reader.read(); !r.done; r = await reader.read()) got += r.value.length;
        if (got < SIZE - 1024 * 1024) throw new Error("cut off");
      })(),
    ).rejects.toThrow();
  });

  it("meldet, dass gelesen wird, und bei einem Lesefehler wird die Datei geschlossen", async () => {
    let signs = 0;
    links = new PlayLinks(Date.now, () => signs++);
    url = `${server.url.origin}${await make()}`;
    const reader = await stalled();
    expect(signs).toBeGreaterThan(0);
    // The file gets shorter under the player
    await fs.truncate(file, 10);
    await (async () => {
      while (!(await reader.read()).done);
    })().catch(() => {});
    await settled();
  });
});

it("ein anderer Ordner, der gerade nicht lesbar ist, hält den Player nicht auf", async () => {
  // Stands for a dead mount (ENOTCONN, EIO): realpath fails with something other than ENOENT
  const dead = path.join(dir, "dead");
  await fs.symlink(dead, dead);
  const url = await links.create(lookup(1)!, [dead, movies]);
  expect(await status(url!, undefined, [dead, movies])).toBe(200);
  expect(await links.create(lookup(1)!, [dead])).toBeUndefined();
  await settled();
});

it("liefert nichts von außerhalb, wenn die Datei zwischen Prüfen und Öffnen gegen einen Symlink getauscht wird", async () => {
  const secret = path.join(dir, "secret.txt");
  await fs.writeFile(secret, "SECRETSECRETSECRETSE");
  const url = await make();
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => links.serve(req, lookup, [movies]) });
  const good = `${file}.good`;
  await fs.link(file, good);
  const evil = path.join(movies, "evil");
  let done = false;
  const swapping = (async () => {
    while (!done) {
      await fs.symlink(secret, evil).catch(() => {});
      await fs.rename(evil, file);
      await fs.link(good, evil);
      await fs.rename(evil, file);
    }
  })();
  let leaks = 0;
  for (let i = 0; i < 200; i++) {
    const texts = await Promise.all(
      Array.from({ length: 16 }, () =>
        fetch(`${server.url.origin}${url}`)
          .then((r) => r.text())
          .catch(() => ""),
      ),
    );
    leaks += texts.filter((t) => t.includes("SECRET")).length;
  }
  done = true;
  await swapping;
  server.stop(true);
  expect(leaks).toBe(0);
  await settled();
}, 60_000);
