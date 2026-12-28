import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyWithout } from "../src/tracks/copy.ts";
import { checkKept, readMatroska } from "../src/tracks/matroska.ts";
import { verifyCopy } from "../src/tracks/verify.ts";
import { build, type Model, model, seeded } from "./tracks-build.ts";

let dir: string;
const at = (name: string) => path.join(dir, name);
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-filter-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

/** Removes the tracks from the built file; returns the copy and what the check says about it. */
async function filtered(bytes: Buffer, gone: Set<number>, heir?: number) {
  await fs.writeFile(at("a.mkv"), bytes);
  await fs.rm(at("b.mkv"), { force: true });
  const m = await readMatroska(at("a.mkv"));
  const removed = m.tracks.filter((t) => gone.has(t.number));
  checkKept(m, removed);
  await copyWithout(at("a.mkv"), at("b.mkv"), m, { gone: removed, heir: m.tracks.find((t) => t.number === heir) });
  const uids = new Set(removed.map((t) => t.uid));
  const check = () => verifyCopy(at("a.mkv"), at("b.mkv"), { numbers: gone, uids, heir });
  return { copy: await fs.readFile(at("b.mkv")), wrong: await check(), check };
}

function choice(m: Model, seed: number) {
  const random = seeded(seed + 1000);
  const [, ...others] = m.tracks;
  const gone = new Set(others.filter(() => random() < 0.6).map((t) => t.number));
  if (!gone.size) gone.add(others[0]!.number);
  const heir = others.find((t) => !gone.has(t.number) && t.defaultFlag === 0 && random() < 0.7)?.number;
  return { gone, heir };
}

describe("Kopie ohne Spuren, zufällige Dateien", () => {
  it.each(Array.from({ length: 20 }, (_, i) => i * 25))(
    "25 ab Nummer %i: Byte für Byte die Datei ohne die Spuren",
    async (first) => {
      for (let seed = first; seed < first + 25; seed++) {
        const m = model(seed);
        const { gone, heir } = choice(m, seed);
        const { copy, wrong } = await filtered(build(m), gone, heir);
        expect({ seed, wrong, same: copy.equals(build(m, gone, heir)) }).toEqual({ seed, wrong: undefined, same: true });
      }
    },
    60_000,
  );

  it("ohne etwas zu entfernen kommt dieselbe Datei heraus", async () => {
    for (let seed = 0; seed < 50; seed++) {
      const bytes = build(model(seed));
      const { copy, wrong } = await filtered(bytes, new Set());
      expect({ seed, wrong, same: copy.equals(bytes) }).toEqual({ seed, wrong: undefined, same: true });
    }
  }, 60_000);
});

/** A file with a bit of everything, the same each time. */
const full = (): Model => ({
  tracks: [1, 2, 3].map((number) => ({ number, uid: BigInt(number * 1000), type: number === 1 ? 1 : 2, defaultFlag: 0, width: 8 })),
  clusters: [0, 1000].map((time) => ({
    time,
    crc: true,
    unknown: false,
    position: true,
    prevSize: true,
    width: 8,
    blocks: [1, 2, 3, 1].map((track, i) => ({ track, time: i * 10, flags: 0x80, payload: Buffer.alloc(40, track * 10 + i), width: 4 })),
  })),
  cues: [{ cluster: 0, block: 0 }, { cluster: 1, block: 3 }],
  tags: [{ tracks: [2], name: "A" }, { tracks: [3], name: "B" }, { tracks: [], name: "C" }],
  crc: false,
  segment: { unknown: false },
  cuesFirst: false,
  secondSeekHead: true,
  padding: 10,
  widths: 4,
  relative: true,
  numbered: true,
}); // biome-ignore format: a table

describe("Die Prüfung der Kopie", () => {
  /** The expected copy of a model that was changed, so that it differs in one thing from what it should be. */
  async function against(change: (m: Model) => void, gone = new Set([2])) {
    await fs.writeFile(at("a.mkv"), build(full()));
    const other = full();
    change(other);
    await fs.writeFile(at("b.mkv"), build(other, gone));
    return verifyCopy(at("a.mkv"), at("b.mkv"), { numbers: new Set([2]), uids: new Set(["2000"]) });
  }

  it("lässt die richtige Kopie durch", async () => {
    expect(await against(() => {})).toBeUndefined();
  });

  it.each<[string, (m: Model) => void]>([
    ["ein Block fehlt", (m) => m.clusters[0]!.blocks.splice(2, 1)],
    ["ein Byte im Bild ist anders", (m) => (m.clusters[1]!.blocks[0]!.payload[20] = 0)],
    ["die Zeit eines Blocks ist anders", (m) => m.clusters[0]!.blocks[2]!.time++],
    ["die Zeit eines Clusters ist anders", (m) => m.clusters[1]!.time++],
    ["ein Schlüsselbild ist keines mehr", (m) => (m.clusters[0]!.blocks[0]!.flags = 0)],
    ["zwei Blöcke sind vertauscht", (m) => m.clusters[0]!.blocks.splice(2, 2, m.clusters[0]!.blocks[3]!, m.clusters[0]!.blocks[2]!)],
    ["ein Eintrag im Index fehlt", (m) => m.cues.pop()],
    ["der Index zeigt auf einen anderen Block", (m) => (m.cues[1]!.block = 0)],
    ["ein Tag fehlt", (m) => m.tags.splice(1, 1)],
    ["die Standard-Markierung ist anders", (m) => (m.tracks[2]!.defaultFlag = 1)],
    [
      "eine Spur fehlt",
      (m) => {
        m.tracks.pop();
        m.tags.splice(1, 1);
      },
    ],
    ["die zweite Sprungtabelle fehlt", (m) => (m.secondSeekHead = false)],
  ])("merkt: %s", async (_, change) => {
    expect(await against(change)).toBeDefined();
  });

  it("merkt: die Spur ist noch da", async () => {
    expect(await against(() => {}, new Set())).toBeDefined();
  });

  it("merkt jedes gekippte Byte der Kopie", async () => {
    const { check, copy } = await filtered(build(full()), new Set([2]));
    const random = seeded(3);
    for (let i = 0; i < 300; i++) {
      const where = Math.floor(random() * copy.length);
      const damaged = Buffer.from(copy);
      damaged[where]! ^= 1 << Math.floor(random() * 8);
      await fs.writeFile(at("b.mkv"), damaged);
      expect({ where, noticed: (await check()) !== undefined }).toEqual({ where, noticed: true });
    }
  }, 60_000);
});

describe("Was die Kopie ablehnt", () => {
  const refused = async (bytes: Buffer, reason = "tracks_refused") => {
    await expect(filtered(bytes, new Set([2]))).rejects.toThrow(reason);
  };

  it("Müll zwischen den Elementen", async () => {
    const bytes = build(full());
    const cluster = bytes.indexOf(Buffer.from("1f43b675", "hex"), 100);
    await refused(Buffer.concat([bytes.subarray(0, cluster), Buffer.from([0, 0, 0]), bytes.subarray(cluster)]));
  });

  it("Müll hinter dem Segment und eine zweite Datei dahinter", async () => {
    await refused(Buffer.concat([build(full()), Buffer.alloc(16)]), "data after the segment");
  });

  it("eine abgeschnittene Datei", async () => {
    const bytes = build(full());
    await refused(bytes.subarray(0, bytes.length - 5), "tracks_refused_truncated");
  });

  it("ein Cluster, dessen Prüfsumme nicht stimmt, auch dort, wo etwas wegfällt", async () => {
    for (const track of [1, 2]) {
      const bytes = build(full());
      // The payload of the first block of that track
      bytes[bytes.indexOf(Buffer.alloc(40, track * 10 + (track - 1))) + 5]! ^= 1;
      await refused(bytes, "tracks_refused_unreadable");
    }
  });

  it("ein Block einer Spur, die es nicht gibt", async () => {
    const m = full();
    m.clusters[1]!.blocks[1]!.track = 9;
    m.cues = [];
    await refused(build(m));
  });
});
