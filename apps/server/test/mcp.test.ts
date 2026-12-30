import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Unpacker } from "@namarr/core";
import { type Db, openDatabase, setSettings } from "@namarr/db";
import { AcoustId, DemoProvider, MemoryCache } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readEnv } from "~/server/env.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { handleMcp, serveMcp } from "~/server/mcp.server";
import { PlayLinks } from "~/server/play-links.server";
import type { Runtime } from "~/server/runtime.server";

let tmp: string;
let db: Db;
let rt: Runtime;

let logged: unknown[] = [];
const log = { info: () => {}, warn: () => {}, error: (o: unknown) => void logged.push(o) };
const tv = () => path.join(tmp, "downloads/tv");
const media = () => path.join(tmp, "media/tv");
const episode = "Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv";
const exists = (p: string) =>
  fs.access(p).then(
    () => true,
    () => false,
  );

function runtimeWith(env: Record<string, string> = {}): Runtime {
  const bus = new EventBus();
  const provider = () => new DemoProvider();
  const jobs = new JobService({ db, bus, provider, log, notify: async () => {} });
  return {
    env: readEnv(env),
    db,
    bus,
    cache: new MemoryCache(),
    jobs,
    library: undefined as never,
    introdb: undefined as never,
    music: undefined as never,
    content: undefined as never,
    intro: undefined as never,
    nfo: undefined as never,
    samples: undefined as never,
    convert: undefined as never,
    inspector: undefined as never,
    titleChecks: undefined as never,
    tracks: undefined as never,
    subsync: undefined as never,
    checksums: undefined as never,
    watched: undefined as never,
    themes: undefined as never,
    cleanup: undefined as never,
    omdb: undefined as never,
    quasarr: undefined as never,
    upgrade: undefined as never,
    unpacker: new Unpacker(),
    links: new PlayLinks(),
    transcoder: {} as Runtime["transcoder"],
    watch: undefined as never,
    subtitles: undefined as never,
    subtitleSource: undefined as never,
    acoustId: (access) => new AcoustId(access),
    provider,
    log: log as never,
    startedAt: new Date(),
    preparedUndos: new Map(),
  };
}

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-mcp-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  await fs.mkdir(tv(), { recursive: true });
  await fs.writeFile(path.join(tv(), episode), "x");
  await fs.mkdir(media(), { recursive: true });
  logged = [];
  rt = runtimeWith();
});

afterEach(async () => {
  await rt.jobs.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});

type ToolInfo = {
  name: string;
  inputSchema: { type: string; required?: string[]; properties: Record<string, unknown> };
  annotations: Record<string, boolean>;
};
type RpcResult = { protocolVersion?: string; instructions?: string; tools?: ToolInfo[]; isError?: boolean; content?: { text: string }[] };

let nextId = 1;
// Streamable HTTP: a client accepts JSON and a stream (namarr always answers with JSON).
const ACCEPT = "application/json, text/event-stream";
const request = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://namarr:8420/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: ACCEPT, host: "namarr:8420", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const post = (body: unknown, headers: Record<string, string> = {}) => handleMcp(rt, request(body, headers));
async function rpc(method: string, params?: unknown) {
  const res = await post({ jsonrpc: "2.0", id: nextId++, method, params });
  expect(res.status).toBe(200);
  return (await res.json()) as { result: RpcResult; error?: { code: number; message: string } };
}
/** A result as JSON; an error as the text the model reads. */
async function call(name: string, args: object = {}) {
  const { result } = await rpc("tools/call", { name, arguments: args });
  const text = result.content![0]!.text;
  const isError = Boolean(result.isError);
  return { isError, data: isError ? text : JSON.parse(text) };
}

describe("MCP: Protokoll", () => {
  it("initialize nennt Version, Tools und Anleitung", async () => {
    const { result } = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    expect(result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "namarr" } });
    expect(result.instructions).toMatch(/create_job/);
    // Unknown: the newest with initialize (the SDK's), the client decides. The SDK checks the params
    // (capabilities and clientInfo are required by the spec), so they are sent in full.
    const hello = { capabilities: {}, clientInfo: { name: "t", version: "1" } };
    expect((await rpc("initialize", { protocolVersion: "1999-01-01", ...hello })).result.protocolVersion).toBe("2025-11-25");
    // Older clients down to 2024-10-07 (the SDK's list).
    expect((await rpc("initialize", { protocolVersion: "2024-10-07", ...hello })).result.protocolVersion).toBe("2024-10-07");
  });

  it("2026-07-28 ohne initialize: server/discover und tools/call", async () => {
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    const modern = async (method: string, params: object, headers: Record<string, string> = {}) => {
      const res = await post(
        { jsonrpc: "2.0", id: nextId++, method, params: { ...params, _meta: meta } },
        { "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...headers },
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/application\/json/);
      return ((await res.json()) as { result: RpcResult & { supportedVersions?: string[] } }).result;
    };
    const discover = await modern("server/discover", {});
    expect(discover.supportedVersions).toContain("2026-07-28");
    expect(discover.instructions).toMatch(/create_job/);
    const job = await modern("tools/call", { name: "get_job", arguments: { jobId: 999 } }, { "mcp-name": "get_job" });
    expect(job).toMatchObject({ isError: true, content: [{ text: "Job not found" }] });
  });

  it("Notifications ohne Antwort, unbekannte Methoden als JSON-RPC-Fehler", async () => {
    expect((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await rpc("resources/list")).error).toMatchObject({ code: -32601 });
    expect((await rpc("ping")).result).toEqual({});
    expect((await post("{kaputt")).status).toBe(400);
    // Batches were part of 2025-03-26, which the SDK speaks: answered now instead of refused.
    expect((await post([{ jsonrpc: "2.0", id: 1, method: "ping" }])).status).toBe(200);
  });

  it("nur POST mit JSON, keine fremde Origin", async () => {
    const req = (init: RequestInit) => handleMcp(rt, new Request("http://namarr:8420/api/mcp", init));
    expect((await req({ method: "GET" })).status).toBe(405);
    expect((await req({ method: "POST", headers: { "content-type": "text/plain", accept: ACCEPT }, body: "{}" })).status).toBe(415);
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    expect((await post(ping, { origin: "http://evil.example" })).status).toBe(403);
    expect((await post(ping, { origin: "null" })).status).toBe(403);
    expect((await post(ping, { origin: "http://namarr:8420" })).status).toBe(200);
    // Media types are case-insensitive.
    expect((await post(ping, { "content-type": "Application/JSON; charset=utf-8" })).status).toBe(200);
    // Streamable HTTP: the client accepts JSON and a stream (the SDK insists, as the spec says).
    expect((await post(ping, { accept: "application/json" })).status).toBe(406);
  });

  it("Origin exakt: Schema, Host und Port müssen stimmen", async () => {
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    for (const origin of ["https://namarr:8420", "http://namarr:8421", "http://namarr", "http://namarr.evil:8420"])
      expect((await post(ping, { origin })).status, origin).toBe(403);
    // Behind a trusted HTTPS proxy the browser sends https.
    expect((await post(ping, { origin: "https://namarr:8420", "x-namarr-https": "1" })).status).toBe(200);
    // The public address from the settings.
    expect((await post(ping, { origin: "https://namarr.example.de" })).status).toBe(403);
    setSettings(db, { publicUrl: "https://namarr.example.de/" });
    expect((await post(ping, { origin: "https://namarr.example.de" })).status).toBe(200);
    expect((await post(ping, { origin: "http://namarr.example.de" })).status).toBe(403);
  });

  it("ohne Anmeldung abgelehnt; mit NAMARR_TOKEN dabei; NAMARR_MCP=off ist aus", async () => {
    rt = runtimeWith({ NAMARR_TOKEN: "geheim-geheim-geheim" });
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    const none = await serveMcp(rt, request(ping));
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toMatch(/Bearer/);
    expect((await serveMcp(rt, request(ping, { authorization: "Bearer falsch" }))).status).toBe(401);
    const ok = await serveMcp(rt, request(ping, { authorization: "Bearer geheim-geheim-geheim" }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ id: 1, result: {} });
    rt = runtimeWith({ NAMARR_TOKEN: "geheim-geheim-geheim", NAMARR_MCP: "off" });
    expect((await serveMcp(rt, request(ping, { authorization: "Bearer geheim-geheim-geheim" }))).status).toBe(404);
  });

  it("tools/list mit JSON-Schema und Hinweisen; readonly lässt Dateiänderungen weg", async () => {
    const { result } = await rpc("tools/list");
    const tools = result.tools!;
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["get_overview", "create_job", "list_job_items", "execute_job", "undo", "approve_inbox"]));
    const create = tools.find((t) => t.name === "create_job")!;
    expect(create.inputSchema).toMatchObject({ type: "object", required: ["paths"] });
    expect(create.inputSchema.properties.action).toBeUndefined();
    expect(tools.find((t) => t.name === "undo")!.annotations).toMatchObject({ destructiveHint: true });

    rt = runtimeWith({ NAMARR_MCP: "readonly" });
    const readonly = (await rpc("tools/list")).result.tools!.map((t) => t.name);
    expect(readonly).toContain("create_job");
    expect(readonly).not.toContain("execute_job");
    expect(readonly).not.toContain("undo");
    expect((await rpc("tools/call", { name: "undo", arguments: { jobId: 1 } })).error).toMatchObject({ code: -32602 });
  });

  it("Namen, Beschreibungen und Hinweise wie bisher", async () => {
    const tools = (await rpc("tools/list")).result.tools!;
    const named = (n: string) => tools.find((t) => t.name === n)! as ToolInfo & { title: string; description: string };
    expect(named("get_overview")).toMatchObject({
      title: "Overview",
      description: expect.stringMatching(/^Start here\./),
      annotations: { title: "Overview", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    });
    expect(named("create_job").annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
    expect(named("execute_job").annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: false });
    expect(tools).toHaveLength(27);
  });

  it("Anmeldung vor jedem Pfad: GET, DELETE, server/discover und Batches", async () => {
    rt = runtimeWith({ NAMARR_TOKEN: "geheim-geheim-geheim" });
    const at = (method: string, headers: Record<string, string> = {}, body?: unknown) =>
      serveMcp(
        rt,
        new Request("http://namarr:8420/api/mcp", {
          method,
          headers: { "content-type": "application/json", accept: ACCEPT, ...headers },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
    expect((await at("GET")).status).toBe(401);
    expect((await at("DELETE")).status).toBe(401);
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    const discover = { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: meta } };
    expect((await at("POST", { "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" }, discover)).status).toBe(401);
    expect((await at("POST", {}, [{ jsonrpc: "2.0", id: 1, method: "tools/list" }])).status).toBe(401);
  });

  it("readonly gilt auch in Batches und mit 2026-07-28", async () => {
    rt = runtimeWith({ NAMARR_MCP: "readonly" });
    const callOf = (id: number, name: string, args: object) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const batch = await post([callOf(1, "undo", { jobId: 1 }), callOf(2, "execute_job", { jobId: 1, action: "move" })]);
    const answers = (await batch.json()) as { error?: { code: number } }[];
    expect(answers.map((a) => a.error?.code)).toEqual([-32602, -32602]);
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    const modern = await post(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "approve_inbox", arguments: { minConfidence: 0 }, _meta: meta } },
      { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "approve_inbox" },
    );
    expect(((await modern.json()) as { error?: { code: number } }).error).toMatchObject({ code: -32602 });
  });

  it("Körper über 4 MiB abgelehnt, JSON auch für 2026-07-28 Pflicht", async () => {
    const big = { jsonrpc: "2.0", id: 1, method: "ping", params: { x: "a".repeat(5 * 1024 * 1024) } };
    expect((await post(big)).status).toBe(413);
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    const simple = new Request("http://namarr:8420/api/mcp", {
      method: "POST",
      headers: { "content-type": "text/plain", accept: ACCEPT },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_job", arguments: { jobId: 1 }, _meta: meta },
      }),
    });
    expect((await handleMcp(rt, simple)).status).toBe(415);
  });

  it("NAMARR_MCP: on, readonly, off; Unbekanntes schaltet ab", () => {
    expect(readEnv({}).mcp).toBe("on");
    expect(readEnv({ NAMARR_MCP: "ReadOnly" }).mcp).toBe("readonly");
    const typo = readEnv({ NAMARR_MCP: "of" });
    expect(typo.mcp).toBe("off");
    expect(typo.warnings).toEqual([expect.stringContaining("NAMARR_MCP")]);
  });
});

describe("MCP: Tools", () => {
  it("Vorschau, Ausführen, Rückgängig: wie in der Werkbank", async () => {
    const overview = await call("get_overview");
    expect(overview.data.folders).toEqual([{ path: tmp, name: "root", kind: "folder" }]);
    expect(overview.data.formats.series.default).toBe("jellyfin");

    const browse = await call("browse_folder", { path: tv() });
    expect(browse.data.entries).toEqual([expect.objectContaining({ name: episode, video: true })]);

    const preview = await call("create_job", { paths: [tv()], targetRoot: media() });
    expect(preview.isError).toBe(false);
    expect(preview.data.job).toMatchObject({ status: "ready", action: "test", busy: false });
    const [item] = preview.data.items;
    const target = path.join(media(), "Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv");
    expect(item).toMatchObject({ state: "ready", target, match: { title: "Severance", kind: "series" } });
    expect(item.episodes).toEqual(["S02E01 Hallo, Frau Cobel"]);
    // A preview moves nothing.
    expect(await exists(path.join(tv(), episode))).toBe(true);
    expect(await exists(target)).toBe(false);

    const run = await call("execute_job", { jobId: preview.data.job.jobId, action: "move" });
    expect(run.data.job.status).toBe("done");
    expect(await exists(target)).toBe(true);
    expect(await exists(path.join(tv(), episode))).toBe(false);

    const history = await call("list_history");
    expect(history.data).toEqual([expect.objectContaining({ action: "move", to: target, undoneAt: null })]);

    const undone = await call("undo", { jobId: preview.data.job.jobId });
    expect(undone.isError).toBe(false);
    expect(await exists(path.join(tv(), episode))).toBe(true);
    expect(await exists(target)).toBe(false);
  });

  it("Fehler kommen als Tool-Ergebnis zurück, lesbar fürs Modell", async () => {
    const bad = await call("create_job", { paths: [] });
    expect(bad.isError).toBe(true);
    expect(bad.data).toMatch(/paths/);
    const outside = await call("create_job", { paths: ["/etc"] });
    expect(outside.isError).toBe(true);
    expect(outside.data).toBe("Path is outside the allowed root paths: /etc");
    expect(await call("get_job", { jobId: 999 })).toEqual({ isError: true, data: "Job not found" });
    expect((await call("approve_inbox", {})).data).toMatch(/itemIds or minConfidence/);
  });

  it("ein Ordner, den es nicht gibt, ist ein Fehler, den das Modell korrigieren kann", async () => {
    // Before the SDK the model read the file system's message; "Internal error" leaves it no way to fix the path.
    const missing = path.join(tmp, "downloads/tvv");
    expect(await call("browse_folder", { path: missing })).toEqual({ isError: true, data: `Folder does not exist: ${missing}` });
    const file = path.join(tv(), episode);
    expect(await call("browse_folder", { path: file })).toEqual({ isError: true, data: `Folder does not exist: ${file}` });
    expect(logged).toEqual([]);
  });

  it("interne Fehler erreichen das Modell nicht, nur das Log", async () => {
    rt.jobs.cancel = () => {
      throw new Error("SQLITE_ERROR: no such table: jobs (/config/namarr.db)");
    };
    expect(await call("cancel_job", { jobId: 1 })).toEqual({ isError: true, data: "Internal error" });
    expect(logged).toEqual([
      expect.objectContaining({ tool: "cancel_job", err: expect.objectContaining({ message: expect.stringMatching(/SQLITE/) }) }),
    ]);
  });

  it("Korrektur per search_metadata und update_item", async () => {
    const { data } = await call("create_job", { paths: [tv()], targetRoot: media() });
    const found = await call("search_metadata", { q: "Severance", kind: "series" });
    expect(found.data[0]).toMatchObject({ title: "Severance", kind: "series" });
    const fixed = await call("update_item", { itemId: data.items[0].itemId, excluded: true });
    expect(fixed.data).toMatchObject({ excluded: true, state: "skipped" });
  });
});
