import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { restoreInterrupted } from "../src/fileops/index.ts";

let dir: string;
let from: string;
let to: string;
const bak = (n: number | string) => `${to}.namarr-bak-${n}`;
const never = () => false;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-restore-"));
  [from, to] = [path.join(dir, "neu.mkv"), path.join(dir, "ziel.mkv")];
  await fs.writeFile(from, "neu");
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

it("legt die zuletzt beiseite geschobene Datei zurück", async () => {
  await fs.writeFile(bak(9), "älter");
  await fs.writeFile(bak(10), "alt");
  expect(await restoreInterrupted(from, to, never)).toBe(bak(10));
  expect(await fs.readFile(to, "utf8")).toBe("alt");
  expect(await fs.readFile(bak(9), "utf8")).toBe("älter");
});

it("überschreibt nichts: der Platz ist belegt", async () => {
  await fs.writeFile(bak(1), "alt");
  await fs.writeFile(to, "fertig");
  expect(await restoreInterrupted(from, to, never)).toBeUndefined();
  expect(await fs.readFile(to, "utf8")).toBe("fertig");
  expect(await fs.readFile(bak(1), "utf8")).toBe("alt");
});

it("lässt eine Sicherung aus dem Verlauf, fremde Namen und den Fall ohne Quelle in Ruhe", async () => {
  await fs.writeFile(bak(1), "im Verlauf");
  await fs.writeFile(bak("notiz"), "vom Nutzer");
  expect(await restoreInterrupted(from, to, (b) => b === bak(1))).toBeUndefined();
  await fs.rm(from);
  expect(await restoreInterrupted(from, to, never)).toBeUndefined();
  expect((await fs.readdir(dir)).sort()).toEqual([path.basename(bak(1)), path.basename(bak("notiz"))].sort());
});

it("ohne Zielordner: nichts zu tun, kein Fehler", async () => {
  expect(await restoreInterrupted(from, path.join(dir, "fehlt/ziel.mkv"), never)).toBeUndefined();
});
