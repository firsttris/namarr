import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeOperation, partialOf, removePartial } from "../src/fileops/index.ts";

let dir: string;
let from: string;
let to: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-partial-"));
  from = path.join(dir, "a.mkv");
  to = path.join(dir, "library/A (2024).mkv");
  await fs.writeFile(from, "film");
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));
const library = () => fs.readdir(path.dirname(to));

describe("Kopie unter vorläufigem Namen", () => {
  it("der endgültige Name erscheint erst, wenn die Kopie vollständig ist", async () => {
    const seen: string[][] = [];
    const onBytes = () => seen.push(fsSync.readdirSync(path.dirname(to)));
    expect((await executeOperation({ from, to, action: "copy" }, { onBytes })).status).toBe("done");
    expect(seen.flat()).not.toContain(path.basename(to));
    // Hidden, and short enough for a target name that already uses all 255 bytes
    expect(seen[0]).toEqual([path.basename(partialOf(to))]);
    expect(partialOf(to)).toMatch(/\/\.namarr-[0-9a-f]+\.part$/);
    expect(await library()).toEqual(["A (2024).mkv"]);
  });

  it("ein Rest von einem Absturz stört den nächsten Versuch nicht", async () => {
    await fs.mkdir(path.dirname(to));
    await fs.writeFile(partialOf(to), "ein viel längerer alter Rest");
    expect((await executeOperation({ from, to, action: "copy" })).status).toBe("done");
    expect(await fs.readFile(to, "utf8")).toBe("film");
    expect(await library()).toEqual(["A (2024).mkv"]);
  });

  it("eine Datei, die währenddessen am Ziel auftaucht, wird nicht überschrieben", async () => {
    const onBytes = () => fsSync.writeFileSync(to, "fremd");
    expect((await executeOperation({ from, to, action: "copy" }, { onBytes })).status).toBe("failed");
    expect(await fs.readFile(to, "utf8")).toBe("fremd");
    expect(await fs.readFile(from, "utf8")).toBe("film");
    expect(await library()).toEqual(["A (2024).mkv"]);
  });

  it("taucht das Ziel auf und ist die Quelle weg, bleibt die letzte Kopie unter freiem Namen", async () => {
    const onBytes = () => {
      fsSync.writeFileSync(to, "fremd");
      fsSync.rmSync(from, { force: true });
    };
    expect((await executeOperation({ from, to, action: "copy" }, { onBytes })).status).toBe("failed");
    expect(await fs.readFile(to.replace(".mkv", " (1).mkv"), "utf8")).toBe("film");
    expect(await library()).toHaveLength(2);
  });

  it("aufräumen entfernt den Rest nur, solange die Quelle da ist", async () => {
    await fs.mkdir(path.dirname(to));
    await fs.writeFile(partialOf(to), "fi");
    await fs.rename(from, `${from}.weg`);
    expect(await removePartial(from, to)).toBe(false);
    await fs.rename(`${from}.weg`, from);
    expect(await removePartial(from, to)).toBe(true);
    expect(await library()).toEqual([]);
  });
});
