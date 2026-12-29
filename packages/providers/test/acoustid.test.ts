import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AcoustId, type AcoustIdOptions, fingerprint } from "../src/acoustid.ts";

// Hand-made answers in the form of https://acoustid.org/webservice, nothing was recorded from the service
const MB1 = "00000000-0000-0000-0000-000000000001";
const MB2 = "00000000-0000-0000-0000-000000000002";

const can = (command: string, ...args: string[]) => {
  try {
    execFileSync(command, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const hasFpcalc = can("fpcalc", "-version") && can("ffmpeg", "-version");

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-acoustid-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

/** A stand-in for fpcalc: notes its arguments, one a line, and does what `body` says. */
async function fpcalcThat(body: string) {
  const script = path.join(dir, "fpcalc.sh");
  await fs.writeFile(script, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${dir}/args'\n${body}\n`, { mode: 0o755 });
  return script;
}
const GOOD = `echo '{"duration": 215.47, "fingerprint": "AQAAfake"}'`;

function service(reply: () => Response, options: Partial<AcoustIdOptions> = {}) {
  const calls: { url: string; method?: string; form: URLSearchParams; agent: string | null }[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method,
      form: new URLSearchParams(String(init?.body)),
      agent: new Headers(init?.headers).get("user-agent"),
    });
    return reply();
  }) as typeof fetch;
  return { acoustid: new AcoustId({ apiKey: "my-key", fetch: fetchImpl, minTimeMs: 0, version: "1.2.3", ...options }), calls };
}
const ok = (results: unknown[]) => () => Response.json({ status: "ok", results });

describe("fpcalc", () => {
  it("gibt den Dateinamen als eigenes Argument weiter, was immer darin steht", async () => {
    const file = path.join(dir, "-a $(touch nope) 'b\" ;.mp3");
    await fs.writeFile(file, "x");
    expect(await fingerprint(file, { fpcalc: await fpcalcThat(GOOD) })).toEqual({ duration: 215, fingerprint: "AQAAfake" });
    expect((await fs.readFile(path.join(dir, "args"), "utf8")).split("\n")).toEqual(["-json", "-length", "120", "--", file, ""]);
  });

  it("antwortet leer, wenn das Programm nicht da ist", async () => {
    expect(await fingerprint("x.mp3", { fpcalc: path.join(dir, "missing") })).toBeUndefined();
  });

  it.each([
    ["mit einem Fehler endet", "exit 2"],
    ["kein JSON schreibt", "echo nonsense"],
    ["keinen Fingerabdruck schreibt", `echo '{"duration": 3}'`],
    ["nicht fertig wird", "exec sleep 30"],
  ])("meldet es, wenn das Programm %s", async (_, body) => {
    await expect(fingerprint("x.mp3", { fpcalc: await fpcalcThat(body), timeoutMs: 500 })).rejects.toMatchObject({
      code: "fingerprint",
    });
  });

  it.skipIf(!hasFpcalc)("liest mit dem echten fpcalc eine erzeugte Datei", async () => {
    const file = path.join(dir, "tone.flac");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=440:d=8", file]);
    expect(await fingerprint(file)).toMatchObject({ duration: 8, fingerprint: expect.stringMatching(/^[\w-]{10,}$/) });
  });
});

describe("AcoustID", () => {
  it("schickt Schlüssel, Dauer und Fingerabdruck per POST und nennt die Aufnahmen mit Wert", async () => {
    const { acoustid, calls } = service(
      ok([
        { id: "a", score: 0.4, recordings: [{ id: MB1 }, { id: MB2 }] },
        { id: "b", score: 0.97, recordings: [{ id: MB1 }] },
        { id: "c", score: 0.9 },
      ]),
    );
    expect(await acoustid.lookup({ duration: 215, fingerprint: "AQAAfake" })).toEqual([
      { recordingId: MB1, score: 0.97 },
      { recordingId: MB2, score: 0.4 },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "https://api.acoustid.org/v2/lookup", method: "POST" });
    expect(Object.fromEntries(calls[0]!.form)).toEqual({
      client: "my-key",
      duration: "215",
      fingerprint: "AQAAfake",
      meta: "recordingids",
      format: "json",
    });
    expect(calls[0]!.agent).toBe("namarr/1.2.3 ( https://github.com/firsttris/namarr )");
  });

  it("tut ohne Schlüssel nichts, auch fpcalc nicht", async () => {
    const { acoustid, calls } = service(ok([]), { apiKey: "", fpcalc: await fpcalcThat(GOOD) });
    expect(await acoustid.identify("x.mp3")).toBeUndefined();
    expect(calls).toEqual([]);
    await expect(fs.access(path.join(dir, "args"))).rejects.toThrow();
  });

  it("fragt ohne fpcalc nicht nach", async () => {
    const { acoustid, calls } = service(ok([]), { fpcalc: path.join(dir, "missing") });
    expect(await acoustid.identify("x.mp3")).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("verbindet beides", async () => {
    const { acoustid } = service(ok([{ id: "a", score: 1, recordings: [{ id: MB2 }] }]), { fpcalc: await fpcalcThat(GOOD) });
    expect(await acoustid.identify("x.mp3")).toEqual([{ recordingId: MB2, score: 1 }]);
  });

  it.each([
    ["einen falschen Schlüssel", 400, { status: "error", error: { code: 4, message: "invalid API key" } }, "key"],
    ["zu viele Anfragen", 429, { status: "error", error: { code: 14, message: "rate limit" } }, "rate"],
    ["einen Fehler des Dienstes", 500, { status: "error", error: { code: 5, message: "internal" } }, "http"],
    ["eine Antwort ohne Ergebnisse", 200, { status: "ok" }, "answer"],
  ])("meldet %s, ohne den Schlüssel zu nennen", async (_, status, body, code) => {
    const { acoustid } = service(() => Response.json(body, { status }));
    await expect(acoustid.lookup({ duration: 1, fingerprint: "x" })).rejects.toMatchObject({
      code,
      message: expect.not.stringContaining("my-key"),
    });
  });

  it("nimmt nur IDs, die welche sind, und Werte zwischen 0 und 1", async () => {
    const { acoustid } = service(
      ok([
        { id: "a", score: 7, recordings: [{ id: MB1 }] },
        { id: "b", score: 0.5, recordings: [{ id: "../x" }, {}, { id: MB2 }] },
      ]),
    );
    expect(await acoustid.lookup({ duration: 1, fingerprint: "x" })).toEqual([{ recordingId: MB2, score: 0.5 }]);
  });

  it("hält die drei Anfragen pro Sekunde auch über mehrere Aufrufer ein", async () => {
    const times: number[] = [];
    const reply = () => {
      times.push(Date.now());
      return ok([])();
    };
    const one = service(reply, { minTimeMs: undefined }).acoustid;
    const two = service(reply, { minTimeMs: undefined }).acoustid;
    await Promise.all([one, two, one].map((a) => a.lookup({ duration: 1, fingerprint: "x" })));
    expect(times[2]! - times[0]!).toBeGreaterThanOrEqual(660);
  });
});
