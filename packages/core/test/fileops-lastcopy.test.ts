import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { expect, it } from "vitest";
import { executeOperation } from "../src/fileops/index.ts";

it("letzte Kopie bei einem Namen mit 255 Bytes: bleibt erhalten und die Meldung sagt wo", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-r2-"));
  const from = path.join(dir, "a.mkv");
  const to = path.join(dir, "lib", `${"A".repeat(251)}.mkv`);
  await fs.writeFile(from, "film");
  const onBytes = () => {
    fsSync.writeFileSync(to, "fremd");
    fsSync.rmSync(from, { force: true });
  };
  const r = await executeOperation({ from, to, action: "copy" }, { onBytes });
  const files = await fs.readdir(path.dirname(to));
  await fs.rm(dir, { recursive: true, force: true });
  expect(files.filter((f) => f.startsWith("."))).toEqual([]);
  expect((r as { error: string }).error).toContain("keptAs");
});
