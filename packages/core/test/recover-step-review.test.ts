import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { executeOperation, type OperationStep, recoverStep } from "../src/fileops/index.ts";

let dir: string;
const read = (file: string) => fs.readFile(file, "utf8").catch(() => undefined);
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-step-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

it.each(["neue Quelle", "xyz"])(
  "die alte Datei liegt beiseite, die Kopie hat ihren Namen, die Quelle ist jetzt eine andere (%s): die alte Datei geht nicht verloren",
  async (now) => {
    const [from, to] = [path.join(dir, "neu.mkv"), path.join(dir, "ziel.mkv")];
    await fs.writeFile(from, "neu");
    await fs.writeFile(to, "alt");
    let step: OperationStep | undefined;
    await executeOperation({ from, to, action: "copy" }, { conflict: "overwrite", onStep: (s) => (step = s) });
    await fs.writeFile(from, now);
    const record = await recoverStep(step!);
    // Either the history knows the backup or the old file is back in its place
    expect(record?.backup ? await read(record.backup) : await read(to)).toBe("alt");
  },
);
