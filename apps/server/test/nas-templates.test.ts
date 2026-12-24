// The templates for NAS systems (docker/{synology,truenas,unraid}, docs/nas.md) and the compose
// example are copied as they are: they must fit the image and the documented variables.
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { readEnv } from "~/server/env.server";
import { readUmask } from "~/server/privileges.server";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const IMAGE = "ghcr.io/firsttris/namarr:latest";
const documented = new Set(
  [...read("docs/installation.md").matchAll(/^\| (`[^|]+`) \|/gm)].flatMap((m) => m[1]!.match(/[A-Z_]{4,}/g) ?? []),
);

type Service = { image: string; container_name?: string; ports: string[]; volumes: string[]; environment: Record<string, unknown> };
const service = (file: string) => (parse(read(file)) as { services: { namarr: Service } }).services.namarr;

/** What the container gets, as strings like Docker passes them. */
const vars = (s: Service) => Object.fromEntries(Object.entries(s.environment).map(([k, v]) => [k, String(v)]));

describe.each(["docker/compose.example.yml", "docker/synology/compose.yml", "docker/truenas/compose.yml"])("%s", (file) => {
  it("startet das veröffentlichte Image, ohne dass man etwas erzeugen muss", () => {
    const s = service(file);
    expect(s.image).toBe(IMAGE);
    expect(s.ports).toEqual(["8420:8420"]);
    expect(s.volumes.map((v) => v.split(":")[1])).toEqual(["/config", "/data"]);
    for (const name of Object.keys(s.environment)) expect(documented).toContain(name);
    // No example value that would open anything
    expect(readEnv(vars(s)).token).toBeUndefined();
    expect(readEnv(vars(s)).warnings).toEqual([]);
  });
});

describe.each(["synology", "truenas"])("%s", (system) => {
  it("die Gruppe darf die umbenannten Dateien ändern, die Anleitung ist verlinkt", () => {
    const file = `docker/${system}/compose.yml`;
    // The log is found by this name (docs/nas.md, the setup page)
    expect(service(file).container_name).toBe("namarr");
    expect(readUmask(vars(service(file)))).toBe(0o002);
    expect(read(file)).toContain(`nas.html#${system}`);
    expect(read("docs/nas.md")).toContain(`(#${system})`);
  });
});

describe("unraid", () => {
  const xml = read("docker/unraid/namarr.xml");
  const tag = (name: string) => new RegExp(`<${name}>(.*)</${name}>`).exec(xml)?.[1];
  const configs = [...xml.matchAll(/<Config ([^>]*)>/g)].map(
    (m) => Object.fromEntries([...m[1]!.matchAll(/(\w+)="([^"]*)"/g)].map((a) => [a[1]!, a[2]!])) as Record<string, string>,
  );
  const targets = (type: string) => configs.filter((c) => c.Type === type).map((c) => c.Target);

  it("startet als nobody:users, und die Gruppe darf schreiben", () => {
    expect(tag("Repository")).toBe(IMAGE);
    expect(tag("Name")).toBe("namarr");
    expect(targets("Port")).toEqual(["8420"]);
    expect(targets("Path").sort()).toEqual(["/config", "/data"]);
    const values = Object.fromEntries(configs.filter((c) => c.Type === "Variable").map((c) => [c.Target, c.Default]));
    expect(values).toMatchObject({ PUID: "99", PGID: "100" });
    expect(readUmask(values)).toBe(0o002);
    for (const name of targets("Variable")) expect(documented).toContain(name);
    // Nothing to fill in before the first start
    expect(configs.filter((c) => c.Required === "true" && !c.Default)).toEqual([]);
  });
});

describe("UMASK", () => {
  it("oktal wie bei linuxserver.io, alles andere gilt nicht", () => {
    expect(readUmask({ UMASK: "002" })).toBe(0o002);
    expect(readUmask({ UMASK: "0027" })).toBe(0o027);
    expect(readUmask({ UMASK: "22" })).toBe(0o022);
    for (const UMASK of [undefined, "", "008", "-1", "0x2", "1777", "u=rwx"]) expect(readUmask({ UMASK }), UMASK).toBeUndefined();
  });

  it("der Server legt Dateien und Ordner danach an", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "namarr-umask-"));
    const code = `import { applyUmask } from ${JSON.stringify(path.join(root, "apps/server/src/server/privileges.server.ts"))};
      import * as fs from "node:fs";
      applyUmask();
      fs.mkdirSync("d");
      fs.writeFileSync("d/f", "");`;
    const run = Bun.spawnSync([process.execPath, "-e", code], { cwd: dir, env: { ...process.env, UMASK: "002" } });
    expect(run.stderr.toString()).toBe("");
    expect(statSync(path.join(dir, "d")).mode & 0o777).toBe(0o775);
    expect(statSync(path.join(dir, "d/f")).mode & 0o777).toBe(0o664);
    rmSync(dir, { recursive: true });
  });
});
