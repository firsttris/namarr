import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One call of the file system fails once, before or after doing its work, while a file gets a new one of another name. */

const fault = vi.hoisted(() => ({ at: 0, calls: 0, after: false, noLinks: false }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const wrap =
    <A extends unknown[], R>(name: string, call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (name === "link" && fault.noLinks) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      if (++fault.calls !== fault.at) return call(...args);
      if (fault.after) await call(...args);
      throw Object.assign(new Error("EIO"), { code: "EIO" });
    };
  return {
    ...real,
    link: wrap("link", real.link),
    rename: wrap("rename", real.rename),
    rm: wrap("rm", real.rm),
    unlink: wrap("unlink", real.unlink),
    lstat: wrap("lstat", real.lstat),
    stat: wrap("stat", real.stat),
  };
});

const fs = await import("node:fs/promises");
const { recoverReplace, replaceFile } = await import("../src/fileops/index.ts");

let dir: string;
beforeEach(async () => {
  Object.assign(fault, { at: 0, calls: 0, after: false, noLinks: false });
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-faults-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")("Ein einzelner Fehler beim Tausch mit neuem Namen", () => {
  for (const noLinks of [false, true]) {
    for (const after of [false, true]) {
      it(`${noLinks ? "ohne" : "mit"} Hardlinks, ${after ? "nach" : "vor"} der Tat: fertig im Verlauf oder wie vorher`, async () => {
        for (let k = 1; k <= 20; k++) {
          Object.assign(fault, { at: 0, calls: 0, after, noLinks });
          const at = path.join(dir, `${k}`);
          await fs.mkdir(at);
          const [file, to, part] = ["F.mp4", "F.mkv", ".x.part"].map((n) => path.join(at, n)) as [string, string, string];
          await fs.writeFile(file, "the old one");
          await fs.writeFile(part, "new");
          let step: Parameters<typeof recoverReplace>[0] | undefined;
          Object.assign(fault, { at: k, calls: 0 });
          const done = await replaceFile(file, part, { to, now: () => 1, onStep: (s) => (step = s) }).catch(() => undefined);
          fault.at = 0;
          const record = done ?? (step ? (await recoverReplace(step)).record : undefined);
          const left = (await fs.readdir(at)).filter((n) => n !== ".x.part").sort();
          if (record) expect({ k, left }).toEqual({ k, left: ["F.mkv", "F.mp4.namarr-bak-1"] });
          else expect({ k, left }).toEqual({ k, left: ["F.mp4"] });
        }
      });
    }
  }
});
