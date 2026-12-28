import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  algorithmOf,
  type ChecksumOptions,
  checksumFile,
  type FileReader,
  isDiskError,
  judge,
  type Known,
  type PartialChecksum,
} from "../src/checksum/index.ts";

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-sum-"));
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const SEG = 4096;
const options: ChecksumOptions = { segment: SEG, chunk: 1024 };

async function file(bytes = 3 * SEG + 100) {
  const f = path.join(tmp, "film.mkv");
  await fs.writeFile(
    f,
    Uint8Array.from({ length: bytes }, (_, i) => (i * 31) % 251),
  );
  // A round time, so that it can be put back exactly
  await fs.utimes(f, 1_600_000_000, 1_600_000_000);
  return f;
}

/** A bit flips and nothing else: same size, same modification time, as bit rot does it. */
async function flip(f: string, at: number) {
  const st = await fs.stat(f);
  const handle = await fs.open(f, "r+");
  const byte = new Uint8Array(1);
  await handle.read(byte, 0, 1, at);
  byte[0] = byte[0]! ^ 1;
  await handle.write(byte, 0, 1, at);
  await handle.close();
  await fs.utimes(f, st.atimeMs / 1000, st.mtimeMs / 1000);
}

const sum = async (f: string, more: ChecksumOptions = {}) => {
  const r = await checksumFile(f, { ...options, ...more });
  if ("changed" in r) throw new Error("changed");
  return r;
};
const known = async (f: string): Promise<Known> => {
  const r = await sum(f);
  return { value: r.value, algorithm: algorithmOf(SEG), size: r.size, mtime: r.mtime, state: null, found: null };
};
const verdict = (k: Known | undefined, f: string, more: ChecksumOptions = {}) =>
  judge(
    k,
    algorithmOf(SEG),
    () => checksumFile(f, { ...options, ...more }),
    () => checksumFile(f, options),
  );

describe("Prüfsumme einer ganzen Datei", () => {
  it("merkt ein gekipptes Bit, auch wenn Größe und Zeit gleich sind", async () => {
    const f = await file();
    const before = await sum(f);
    await flip(f, 2 * SEG + 7);
    const after = await sum(f);
    expect(after.size).toBe(before.size);
    expect(after.mtime).toBe(before.mtime);
    expect(after.value).not.toBe(before.value);
  });

  it("liest nach einem Abbruch beim letzten ganzen Abschnitt weiter", async () => {
    const f = await file();
    const whole = await sum(f);
    let kept: PartialChecksum | undefined;
    let seen = 0;
    await expect(
      sum(f, {
        onSegment: (p) => {
          kept = p;
        },
        between: (n) => {
          seen += n;
          if (seen > 2 * SEG + 1024) throw new Error("stop");
        },
      }),
    ).rejects.toThrow("stop");
    expect(kept!.digests).toHaveLength(2);
    let read = 0;
    const rest = await sum(f, {
      resume: kept,
      between: (n) => {
        read += n;
      },
    });
    expect(rest).toMatchObject({ value: whole.value, resumed: true });
    expect(read).toBe(whole.size - 2 * SEG);
  });

  it("fängt von vorn an, wenn die Datei seit dem Abbruch eine andere ist", async () => {
    const f = await file();
    const { size, mtime, inode } = await sum(f);
    const resume = { size, mtime: mtime - 1, inode, algorithm: algorithmOf(SEG), digests: ["00"] };
    expect(await sum(f, { resume })).toMatchObject({ value: (await sum(f)).value, resumed: false });
  });

  it("sagt nichts über eine Datei, in die währenddessen geschrieben wird", async () => {
    const f = await file();
    let written = false;
    const result = await checksumFile(f, {
      ...options,
      between: async () => {
        if (written) return;
        written = true;
        await flip(f, 3 * SEG);
      },
    });
    expect(result).toEqual({ changed: true });
  });

  it("sagt nichts über eine Datei, die währenddessen gekürzt oder umbenannt wird", async () => {
    for (const change of [(f: string) => fs.truncate(f, 10), (f: string) => fs.rename(f, `${f}.x`)]) {
      const f = await file();
      let done = false;
      const result = await checksumFile(f, {
        ...options,
        between: async () => {
          if (done) return;
          done = true;
          await change(f);
        },
      });
      expect(result).toEqual({ changed: true });
    }
  });

  it("lässt die Ereignisschleife laufen", async () => {
    const f = await file(64 * 1024 * 1024);
    let longest = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 1);
    await checksumFile(f);
    clearInterval(timer);
    expect(longest).toBeLessThan(200);
  });
});

describe("Was eine Prüfung bedeutet", () => {
  it("die erste ist nur der Ausgangswert", async () => {
    expect((await verdict(undefined, await file())).kind).toBe("baseline");
  });

  it("unverändert ist in Ordnung", async () => {
    const f = await file();
    expect((await verdict(await known(f), f)).kind).toBe("ok");
  });

  it("gleiche Größe und Zeit, anderer Inhalt: beschädigt", async () => {
    const f = await file();
    const k = await known(f);
    await flip(f, 100);
    expect((await verdict(k, f)).kind).toBe("damaged");
  });

  it("andere Zeit oder Größe: jemand hat sie geändert, kein Alarm", async () => {
    const f = await file();
    const k = await known(f);
    await fs.appendFile(f, "tags");
    expect((await verdict(k, f)).kind).toBe("changed");
  });

  it("der alte Inhalt mit neuer Zeit (aus der Sicherung zurück) ist in Ordnung", async () => {
    const f = await file();
    const k = await known(f);
    await flip(f, 100);
    const read = await verdict(k, f);
    if (read.kind !== "damaged") throw new Error(read.kind);
    const damaged: Known = { ...k, state: "damaged", found: read.read.value };
    await flip(f, 100);
    await fs.utimes(f, 1_700_000_000, 1_700_000_000);
    expect((await verdict(damaged, f)).kind).toBe("ok");
  });

  it("stimmt die zweite Lesung mit dem alten Wert überein, war nur das Lesen wackelig", async () => {
    const f = await file();
    const k = await known(f);
    // A bad cable: the first reading gets one wrong byte, the file is fine
    const flaky = async (file: string): Promise<FileReader> => {
      const handle = await fs.open(file, "r");
      return {
        stat: () => handle.stat(),
        close: () => handle.close(),
        read: async (buffer, offset, length, position) => {
          const got = await handle.read(buffer, offset, length, position);
          if (position === 0) buffer[offset] = buffer[offset]! ^ 1;
          return got;
        },
      };
    };
    expect((await verdict(k, f, { open: flaky })).kind).toBe("unstable");
  });

  it("ein Lesefehler der Platte kommt als solcher an", async () => {
    const f = await file();
    const broken = async (file: string): Promise<FileReader> => {
      const handle = await fs.open(file, "r");
      return {
        stat: () => handle.stat(),
        close: () => handle.close(),
        read: () => Promise.reject(Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" })),
      };
    };
    const error = await verdict(await known(f), f, { open: broken }).catch((e) => e);
    expect(isDiskError(error)).toBe(true);
    expect(isDiskError(Object.assign(new Error(), { code: "ENOENT" }))).toBe(false);
  });
});
