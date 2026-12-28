import { describe, expect, it } from "vitest";
import { readCues, retime, toVtt } from "../src/subsync/file.ts";
import { isSpoken, spokenCues } from "../src/subsync/signal.ts";

const bytes = (s: string, encoding: BufferEncoding = "utf8") => new Uint8Array(Buffer.from(s, encoding));
const shifted = (name: string, data: Uint8Array, offsetMs: number, scale = 1) => Buffer.from(retime(name, data, { offsetMs, scale })!);

const SRT =
  "1\r\n00:00:01,000 --> 00:00:02,500\r\nGrüße,\r\n<i>Welt</i>\r\n\r\n2\r\nkaputt --> nichts\r\n\r\n3\r\n01:02:03,004 --> 01:02:05,000 X1:10\r\nTschüss\r\n";

describe("Untertiteldateien: nur die Zeiten ändern sich", () => {
  it("SRT mit BOM, CRLF und einem kaputten Block bleibt bis auf die Zeiten Byte für Byte", () => {
    const data = bytes(`﻿${SRT}`);
    const out = shifted("a.srt", data, 2400);
    expect(out.toString("utf8")).toBe(
      `﻿${SRT}`
        .replace("00:00:01,000 --> 00:00:02,500", "00:00:03,400 --> 00:00:04,900")
        .replace("01:02:03,004 --> 01:02:05,000", "01:02:05,404 --> 01:02:07,400"),
    );
  });

  it("Windows-1252 bleibt Windows-1252, die Zeilen lesen sich trotzdem", () => {
    const data = bytes("1\n00:00:05,000 --> 00:00:06,000\nÄpfel für Ürsula\n", "latin1");
    const out = shifted("a.srt", data, -1000);
    expect([...out]).toEqual([...bytes("1\n00:00:04,000 --> 00:00:05,000\nÄpfel für Ürsula\n", "latin1")]);
    expect(readCues("a.srt", data)![0]!.text).toBe("Äpfel für Ürsula");
  });

  it("UTF-16 mit BOM bleibt UTF-16, in beiden Reihenfolgen", () => {
    const text = "1\r\n00:00:05,000 --> 00:00:06,000\r\nHallo 😀\r\n";
    const le = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
    expect(shifted("a.srt", le, 500).subarray(2).toString("utf16le")).toBe(text.replace("05,000", "05,500").replace("06,000", "06,500"));
    const be = Buffer.from(le).swap16();
    expect([...shifted("a.srt", be, 0)]).toEqual([...be]);
    expect(readCues("a.srt", le)![0]!.text).toBe("Hallo 😀");
  });

  it("wird nie negativ: was vor dem Anfang läge, steht bei 0", () => {
    const out = shifted("a.srt", bytes("1\n00:00:01,000 --> 00:00:02,000\na\n\n2\n00:00:09,000 --> 00:00:10,000\nb\n"), -5000);
    expect(out.toString()).toBe("1\n00:00:00,000 --> 00:00:00,000\na\n\n2\n00:00:04,000 --> 00:00:05,000\nb\n");
  });

  it("streckt mit einem Faktor", () => {
    const out = shifted("a.srt", bytes("1\n00:10:00,000 --> 00:10:01,000\na\n"), 0, 25 / 23.976);
    expect(out.toString()).toContain("00:10:25,626 --> 00:10:26,668");
  });

  it("WebVTT: ohne Stunden, mit Einstellungen, Karaoke-Zeiten; NOTE bleibt, wie sie ist", () => {
    const vtt = "WEBVTT\n\nNOTE\n00:01.000 --> 00:02.000\n\nintro\n59:59.500 --> 59:59.900 align:start\nHal<59:59.700>lo\n";
    expect(shifted("a.vtt", bytes(vtt), 1000).toString()).toBe(
      "WEBVTT\n\nNOTE\n00:01.000 --> 00:02.000\n\nintro\n01:00:00.500 --> 01:00:00.900 align:start\nHal<01:00:00.700>lo\n",
    );
  });

  it("ASS: nur Start und Ende der Events, Stile und Kommas im Text bleiben", () => {
    const ass =
      "[Script Info]\nTitle: x\n\n[V4+ Styles]\nFormat: Name, Fontname\nStyle: Default,Arial\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\i1}Ja, doch\\Nnein\nComment: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,Notiz\nDialogue: kaputt\n";
    expect(shifted("a.ass", bytes(ass), 1234).toString()).toBe(
      ass.replace("0:00:01.00,0:00:02.50", "0:00:02.23,0:00:03.73").replace("0:00:03.00,0:00:04.00", "0:00:04.23,0:00:05.23"),
    );
    expect(readCues("a.ass", bytes(ass))).toEqual([{ start: 1000, end: 2500, text: "Ja, doch nein" }]);
  });

  it("ohne Änderung dieselben Bytes; ohne Zeiten oder in fremdem Format nichts", () => {
    const data = bytes(SRT);
    expect(retime("a.srt", data, { offsetMs: 0, scale: 1 })).toBe(data);
    expect(retime("a.srt", bytes("nur Text"), { offsetMs: 1000, scale: 1 })).toBeUndefined();
    expect(retime("a.sub", data, { offsetMs: 1000, scale: 1 })).toBeUndefined();
  });

  it("zählt in ASS Schilder und Blitzer nicht als Gesprochenes, verschiebt sie aber mit", () => {
    const line = (end: string, text: string) => `Dialogue: 0,0:00:01.00,${end},Default,,0,0,0,,${text}`;
    const data = bytes(
      ["[Events]", line("0:00:03.00", "Hallo"), line("0:00:01.10", "Blitz"), line("0:00:03.00", "{\\pos(10,20)}Schild"), line("0:00:03.00", "{\\p1}m 0 0 l 9 9")].join("\n"), // biome-ignore format: one list
    );
    const cues = readCues("a.ass", data)!;
    expect(cues).toHaveLength(4);
    expect(spokenCues(cues).map((c) => c.text)).toEqual(["Hallo"]);
    expect(
      shifted("a.ass", data, 1000)
        .toString()
        .match(/0:00:02\.00/g),
    ).toHaveLength(4);
  });

  it("ASS, in dem jede Zeile einen Platz hat (aus Closed Captions gemacht), zählt als Gesprochenes", () => {
    const lines = Array.from(
      { length: 60 },
      (_, i) =>
        `Dialogue: 0,0:${String(i).padStart(2, "0")}:01.00,0:${String(i).padStart(2, "0")}:03.00,Default,,0,0,0,,{\\an7}{\\pos(38,268)}Satz ${i}`,
    );
    expect(spokenCues(readCues("a.ass", bytes(["[Events]", ...lines].join("\n")))!)).toHaveLength(60);
  });

  it("offene Klammern ohne Ende halten den Server nicht auf", () => {
    const data = (c: string) => bytes(`1\n00:00:01,000 --> 00:00:02,000\n${c.repeat(300_000)}\n`);
    for (const c of ["{", "<"]) {
      const start = performance.now();
      readCues("a.srt", data(c));
      expect(performance.now() - start).toBeLessThan(1000);
    }
    const start = performance.now();
    isSpoken("(".repeat(300_000));
    expect(performance.now() - start).toBeLessThan(1000);
  }, 200_000);

  it("gibt dem Player WebVTT ab dem Anfang des Streams", () => {
    const cues = readCues("a.srt", bytes("1\n00:01:00,000 --> 00:01:02,000\n<b>a & b</b>\n"))!;
    expect(toVtt(cues, { offsetMs: 1000, scale: 1 }, 30)).toBe("WEBVTT\n\n00:00:31.000 --> 00:00:33.000\na &amp; b\n");
  });
});
