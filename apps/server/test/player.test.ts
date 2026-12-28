import { openDatabase, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished } from "vitest";
import { LangProvider } from "~/lib/i18n";
import { androidIntent, deviceOf, linkFor, playlist, vlcIos } from "~/lib/player";
import { LibraryFiles } from "../src/components/LibraryFileCard.tsx";
import { getLocale, overwriteGetLocale } from "../src/paraglide/runtime.js";
import { EventBus } from "../src/server/events.server.ts";
import { LibraryService } from "../src/server/library.server.ts";

const url = "https://nas.example:8443/play/tok/Der%20Film%20%231%3B.mkv";

describe("Externer Player", () => {
  it("erkennt das Gerät, auch ein iPad, das sich als Mac ausgibt", () => {
    const at = (userAgent: string, platform = "", maxTouchPoints = 0) => deviceOf({ userAgent, platform, maxTouchPoints });
    expect(at("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140 Mobile")).toBe("android");
    expect(at("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)", "iPhone", 5)).toBe("ios");
    expect(at("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari", "MacIntel", 5)).toBe("ios");
    expect(at("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari", "MacIntel", 0)).toBe("desktop");
    expect(at("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Win32", 10)).toBe("desktop");
  });

  it("Android: ein Intent mit Titel und Ausweg, ohne oder mit VLC als Ziel", () => {
    const any = androidIntent(url, "Der Film; #1");
    expect(any).toBe(
      "intent://nas.example:8443/play/tok/Der%20Film%20%231%3B.mkv#Intent;scheme=https;action=android.intent.action.VIEW;type=video/*;" +
        "S.title=Der%20Film%3B%20%231;S.browser_fallback_url=https%3A%2F%2Fplay.google.com%2Fstore%2Fapps%2Fdetails%3Fid%3Dorg.videolan.vlc;end",
    );
    expect(androidIntent(url, "x", "org.videolan.vlc")).toContain(";package=org.videolan.vlc;");
  });

  it("iPhone und iPad: VLC bekommt die Adresse ganz kodiert", () => {
    const link = vlcIos(url);
    expect(link).toMatch(/^vlc-x-callback:\/\/x-callback-url\/stream\?url=https%3A%2F%2Fnas\.example/);
    // As VLC reads it: one decoding gives the address back
    expect(decodeURIComponent(link.split("url=")[1]!)).toBe(url);
  });

  it("Playlist: UTF-8, Titel ohne Zeilenumbrüche, Dauer in ganzen Sekunden oder -1", () => {
    expect(playlist(url, "Über\nalles\r, 1", 5400.6)).toBe(`#EXTM3U\n#EXTINF:5401,Über alles , 1\n${url}\n`);
    expect(playlist(url, "x", undefined)).toContain("#EXTINF:-1,x\n");
  });

  it("Adresse: die des Browsers; nur auf localhost die eingestellte öffentliche", () => {
    expect(linkFor("/play/t/a.mkv", "http://192.168.1.2:8420", "https://nas.example")).toBe("http://192.168.1.2:8420/play/t/a.mkv");
    expect(linkFor("/play/t/a.mkv", "http://localhost:8420", "https://nas.example/")).toBe("https://nas.example/play/t/a.mkv");
    expect(linkFor("/play/t/a.mkv", "http://127.0.0.1:8420", undefined)).toBe("http://127.0.0.1:8420/play/t/a.mkv");
    expect(linkFor("/play/t/a.mkv", "http://[::1]:8420", "no address")).toBe("http://[::1]:8420/play/t/a.mkv");
  });
});

/** WCAG 2.5.3: with speech control you say what you see. */
it("der Name jedes Knopfs einer Datei enthält seine sichtbare Beschriftung", () => {
  const before = getLocale;
  overwriteGetLocale(() => "de");
  onTestFinished(() => overwriteGetLocale(before));
  const db = openDatabase(":memory:");
  const id = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "Film", rootFolder: "/m" }).id;
  upsertLibraryFile(db, { titleId: id, path: "/m/Film.mkv", size: 1 });
  const library = new LibraryService({
    db,
    bus: new EventBus(),
    jobs: { create: async () => Promise.reject() },
    provider: () => undefined,
    log: { info() {}, warn() {}, error() {} },
  });
  const d = library.getTitleDetail(id)!;
  const no = () => {};
  const actions = {
    root: "/m",
    all: d.files,
    language: "de",
    filtered: {},
    tooShort: d.tooShort,
    probes: {},
    toggleProbe: no,
    play: no,
    external: no,
    archive: no,
    archiving: false,
    sidecars: () => null,
  };
  const props = { files: d.files, label: "Film", actions };
  const html = renderToStaticMarkup(createElement(LangProvider, { initial: "de" } as never, createElement(LibraryFiles, props as never)));
  const buttons = [...html.matchAll(/<button[^>]*aria-label="([^"]*)"[^>]*>([^<]*)</g)].map((x) => ({
    name: x[1]!,
    seen: x[2]!.replace(/[^\p{L} ]/gu, "").trim(),
  }));
  expect(buttons.length).toBeGreaterThan(1);
  expect(buttons.filter((b) => !b.name.toLowerCase().includes(b.seen.toLowerCase()))).toEqual([]);
});
