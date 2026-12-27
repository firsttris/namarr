import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { streamMediaFile } from "~/server/stream.server";

describe("streamMediaFile", () => {
  let dir = "";
  let file = "";

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-stream-"));
    file = path.join(dir, "sample.mp4");
    await fs.writeFile(file, "0123456789abcdefghij");
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("liefert die komplette Datei mit 200 und Accept-Ranges ohne Range-Header", async () => {
    const res = await streamMediaFile(file, new Request("http://localhost/api/library/files/1/stream"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe("20");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.text()).toBe("0123456789abcdefghij");
  });

  it("liefert bei Range-Header nur den angefragten Byte-Bereich mit 206", async () => {
    const res = await streamMediaFile(
      file,
      new Request("http://localhost/api/library/files/1/stream", { headers: { range: "bytes=4-9" } }),
    );
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 4-9/20");
    expect(res.headers.get("content-length")).toBe("6");
    expect(await res.text()).toBe("456789");
  });

  it("unterstützt offene Range-Enden und Suffix-Ranges", async () => {
    const open = await streamMediaFile(
      file,
      new Request("http://localhost/api/library/files/1/stream", { headers: { range: "bytes=15-" } }),
    );
    expect(open.status).toBe(206);
    expect(open.headers.get("content-range")).toBe("bytes 15-19/20");
    expect(await open.text()).toBe("fghij");

    const suffix = await streamMediaFile(
      file,
      new Request("http://localhost/api/library/files/1/stream", { headers: { range: "bytes=-4" } }),
    );
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("content-range")).toBe("bytes 16-19/20");
    expect(await suffix.text()).toBe("ghij");
  });

  it("antwortet bei ungültiger Range mit 416 und bei fehlender Datei mit 404", async () => {
    const badRange = await streamMediaFile(
      file,
      new Request("http://localhost/api/library/files/1/stream", { headers: { range: "bytes=50-60" } }),
    );
    expect(badRange.status).toBe(416);
    expect(badRange.headers.get("content-range")).toBe("bytes */20");

    const missing = await streamMediaFile(path.join(dir, "nope.mp4"), new Request("http://localhost/api/library/files/1/stream"));
    expect(missing.status).toBe(404);
  });

  it("liefert bei HEAD-Anfragen keinen Body", async () => {
    const res = await streamMediaFile(file, new Request("http://localhost/api/library/files/1/stream", { method: "HEAD" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("20");
    expect(await res.text()).toBe("");
  });
});
