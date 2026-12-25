import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { executeOperation, type OperationStep, recoverStep } from "../src/fileops/index.ts";

let dir: string;
let step: OperationStep;
const read = (file: string) => fs.readFile(file, "utf8").catch(() => undefined);
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-step-"));
  const [from, to] = [path.join(dir, "neu.mkv"), path.join(dir, "ziel.mkv")];
  step = { action: "move", from, to, size: 3, part: path.join(dir, ".x.part"), backup: `${to}.namarr-bak-1` };
  await fs.writeFile(from, "neu");
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

it("der Schritt wird gemeldet, bevor sich etwas ändert, und stimmt mit dem Ergebnis überein", async () => {
  await fs.writeFile(step.to, "alt");
  let noted: OperationStep | undefined;
  let before: string[] = [];
  const onStep = (s: OperationStep) => {
    noted = s;
    before = require("node:fs").readdirSync(dir).sort();
  };
  const result = await executeOperation({ from: step.from, to: step.to, action: "copy" }, { conflict: "overwrite", onStep });
  expect(before).toEqual(["neu.mkv", "ziel.mkv"]);
  expect(result).toMatchObject({ status: "done", record: { to: noted!.to, backup: noted!.backup, size: noted!.size } });
});

it("Absturz vor der ersten Änderung: alles bleibt", async () => {
  await fs.writeFile(step.to, "alt");
  expect(await recoverStep(step)).toBeUndefined();
  expect([await read(step.from), await read(step.to)]).toEqual(["neu", "alt"]);
});

it("die alte Datei liegt beiseite, die Kopie ist halb: zurück auf Anfang", async () => {
  await fs.writeFile(step.backup!, "alt");
  await fs.writeFile(step.part, "ne");
  expect(await recoverStep(step)).toBeUndefined();
  expect((await fs.readdir(dir)).sort()).toEqual(["neu.mkv", "ziel.mkv"]);
  expect(await read(step.to)).toBe("alt");
});

it("schon verschoben: der Eintrag fehlt nur noch, mit der Sicherung", async () => {
  await fs.writeFile(step.backup!, "alt");
  await fs.rename(step.from, step.to);
  expect(await recoverStep(step)).toMatchObject({ from: step.from, to: step.to, size: 3, backup: step.backup });
  expect(await read(step.to)).toBe("neu");
});

it("zwischen zwei Laufwerken verschoben, die Quelle ist noch da: bei gleichem Inhalt geht sie, sonst nie", async () => {
  await fs.writeFile(step.to, "neu");
  delete step.backup;
  expect(await recoverStep(step)).toBeDefined();
  expect(await read(step.from)).toBeUndefined();

  await fs.writeFile(step.from, "xyz");
  expect(await recoverStep(step)).toBeUndefined();
  expect([await read(step.from), await read(step.to)]).toEqual(["xyz", "neu"]);
});

it("beim Kopieren bleibt die Quelle, und eine Teilkopie ohne Quelle wird nicht gelöscht", async () => {
  await fs.writeFile(step.to, "neu");
  expect(await recoverStep({ ...step, action: "copy", backup: undefined })).toBeDefined();
  expect(await read(step.from)).toBe("neu");
  await fs.rm(step.from);
  await fs.rm(step.to);
  await fs.writeFile(step.part, "letzte Kopie");
  expect(await recoverStep(step)).toBeUndefined();
  expect(await read(step.part)).toBe("letzte Kopie");
});
