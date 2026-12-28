import { describe, expect, it } from "vitest";
import { type Claim, type ContentFile, type Judgement, judgeContent, type Trace } from "../src/content/judge.ts";

const SHOW = "series:1";
const ep = (season: number, episode: number, title = SHOW): Claim => ({ title, episodes: [`${season}x${episode}`] });
const movie = (id: number): Claim => ({ title: `movie:${id}`, episodes: [] });
const hash = (claim: Claim): Trace => ({ kind: "hash", claim, source: "hash" });
const inner = (claim: Claim, source = "inner"): Trace => ({ kind: "inner", claim, source });
const history = (claim: Claim, extra: Partial<Trace> = {}): Trace => ({ kind: "history", claim, source: "history", ...extra });
const file = (id: number, present: Claim, traces: Trace[] = [], extra: Partial<ContentFile> = {}): ContentFile => ({
  id,
  present,
  variant: "",
  checked: true,
  traces,
  ...extra,
});
/** Two seasons of ten. */
const order = [1, 2].flatMap((s) => Array.from({ length: 10 }, (_, i) => `${s}x${i + 1}`));
const judge = (files: ContentFile[]) => new Map(judgeContent(files, { title: SHOW, order }).map((r) => [r.id, r]));
const both = (claim: Claim) => [hash(claim), inner(claim)];
const one = (traces: Trace[], present = ep(1, 1), extra?: Partial<ContentFile>) => judge([file(1, present, traces, extra)]).get(1)!;
const short = (r: Judgement) => `${r.verdict} ${r.why} ${r.target?.episodes[0] ?? ""}`.trim();

describe("eine Datei für sich", () => {
  it("nichts spricht über sie: nicht zu sagen, nie 'passt'", () => {
    expect(one([])).toMatchObject({ verdict: "unknown", why: "silent" });
  });

  it("eine unabhängige Spur, die zum Namen passt: passt", () => {
    expect(one([hash(ep(1, 1))])).toMatchObject({ verdict: "fits" });
  });

  it("nur die Spur, aus der der Name entstand: keine zweite Meinung", () => {
    expect(one([history(ep(1, 1), { echo: true })])).toMatchObject({ verdict: "unknown", why: "echo" });
    // The title inside says the same as that earlier name: it is the same source
    expect(one([history(ep(1, 1), { echo: true }), inner(ep(1, 1), "history")])).toMatchObject({ why: "echo" });
  });

  it("zwei unabhängige, die sich einig sind: wahrscheinlich eine andere, vorab angehakt", () => {
    expect(one([hash(ep(1, 6)), inner(ep(1, 6))])).toMatchObject({ verdict: "other", level: "sure", target: ep(1, 6), ticked: true });
  });

  it("zwei, von denen eine aus der anderen stammt, sind eine: nur ein Hinweis", () => {
    expect(one([history(ep(1, 6)), inner(ep(1, 6), "history")])).toMatchObject({ verdict: "unknown", why: "hint", target: ep(1, 6) });
  });

  it("der Hash allein schlägt vor, ist aber nicht vorab angehakt; der innere Titel allein nur ein Hinweis", () => {
    expect(one([hash(ep(1, 6))])).toMatchObject({ verdict: "other", level: "one", ticked: false });
    expect(one([inner(ep(1, 6))])).toMatchObject({ verdict: "unknown", why: "hint" });
  });

  it("der Verlauf allein reicht, wenn namarr einen klaren Namen umbenannt hat", () => {
    expect(one([history(ep(1, 6), { solo: true })])).toMatchObject({ verdict: "other", why: "history", level: "sure" });
  });

  it("Widerspruch zwischen den Spuren: nicht zu sagen, auch wenn eine zum Namen passt", () => {
    expect(one([hash(ep(1, 1)), inner(ep(1, 6))])).toMatchObject({ verdict: "unknown", why: "contradiction" });
    expect(one([hash(ep(1, 5)), inner(ep(1, 6)), history(ep(1, 6))])).toMatchObject({ why: "contradiction" });
  });

  it("die Laufzeit allein beweist nichts, verhindert aber beide Urteile", () => {
    const never = { fitsTime: () => false };
    expect(one([hash(ep(1, 1))], ep(1, 1), never)).toMatchObject({ verdict: "unknown", why: "time" });
    expect(one([hash(ep(1, 6)), inner(ep(1, 6))], ep(1, 1), never)).toMatchObject({ verdict: "unknown", why: "time" });
  });

  it("Doppelfolge: der Hash kennt nur eine davon und widerspricht nicht", () => {
    const both = { title: SHOW, episodes: ["1x1", "1x2"] };
    expect(one([hash(ep(1, 2))], both)).toMatchObject({ verdict: "fits" });
    expect(one([inner(ep(1, 2))], both)).toMatchObject({ verdict: "unknown", why: "double" });
  });

  it("Doppelfolge ohne bekannte Laufzeit wird nie als einzelne vorgeschlagen", () => {
    const both = { title: SHOW, episodes: ["1x1", "1x2"] };
    expect(one([hash(ep(1, 5)), inner(ep(1, 5))], both)).toMatchObject({ verdict: "unknown", why: "double", target: ep(1, 5) });
    // With the running time, which fits, it is the file that says so
    expect(one([hash(ep(1, 5)), inner(ep(1, 5))], both, { fitsTime: () => true })).toMatchObject({ verdict: "other" });
  });

  it("eine andere Serie und ein anderer Film sind möglich", () => {
    expect(one([hash(ep(3, 2, "series:9")), inner(ep(3, 2, "series:9"))])).toMatchObject({
      verdict: "other",
      target: { title: "series:9" },
    });
    const [film] = judgeContent([file(1, movie(1), [hash(movie(2)), inner(movie(2))])]);
    expect(film).toMatchObject({ verdict: "other", target: movie(2), ticked: true });
  });
});

describe("die Staffel als Ganzes", () => {
  it("vertauschte Folgen hängen voneinander ab", () => {
    const r = judge([file(1, ep(1, 1), both(ep(1, 2))), file(2, ep(1, 2), both(ep(1, 1)))]);
    expect(r.get(1)).toMatchObject({ verdict: "other", needs: [2], ticked: true });
    expect(r.get(2)).toMatchObject({ verdict: "other", needs: [1] });
  });

  it("ein beliebiges Durcheinander braucht kein Muster", () => {
    const to = [3, 1, 2, 5, 4];
    const r = judge(to.map((t, i) => file(i + 1, ep(1, i + 1), both(ep(1, t)))));
    expect([...r.values()].map((x) => short(x))).toEqual(to.map((t) => `other evidence 1x${t}`));
    expect([...r.values()].every((x) => x.ticked)).toBe(true);
  });

  it("keine zwei Dateien für eine Folge: beide nicht zu sagen", () => {
    const r = judge([file(1, ep(1, 1), both(ep(1, 3))), file(2, ep(1, 2), both(ep(1, 3)))]);
    expect(r.get(1)).toMatchObject({ verdict: "unknown", why: "twice", target: ep(1, 3) });
    expect(r.get(2)).toMatchObject({ verdict: "unknown", why: "twice" });
  });

  it("Teile einer Folge sind keine zwei Dateien für sie", () => {
    const r = judge([file(1, ep(1, 1), both(ep(1, 3)), { variant: "1" }), file(2, ep(1, 1), both(ep(1, 3)), { variant: "2" })]);
    expect([...r.values()].map((x) => x.verdict)).toEqual(["other", "other"]);
  });

  it("wohin schon eine Datei gehört, die bleibt, geht keine andere, auch keine ungeprüfte", () => {
    const stays = judge([file(1, ep(1, 1), both(ep(1, 2))), file(2, ep(1, 2), [hash(ep(1, 2))])]);
    expect(stays.get(1)).toMatchObject({ verdict: "other", occupiedBy: [2], ticked: false });
    const unchecked = judge([file(1, ep(1, 1), both(ep(1, 2))), file(2, ep(1, 2), [], { checked: false })]);
    expect(unchecked.get(1)!.occupiedBy).toEqual([2]);
    // And with it, what waits for its place
    const chain = judge([file(1, ep(1, 1), both(ep(1, 2))), file(2, ep(1, 2), both(ep(1, 3))), file(3, ep(1, 3), [hash(ep(1, 3))])]);
    expect(chain.get(1)!.occupiedBy).toEqual([2]);
    expect(chain.get(2)!.occupiedBy).toEqual([3]);
  });
});

describe("zehn Folgen, um eins verschoben", () => {
  /** Files named E01–E10 that really are E02–E11; 11 is the first of the second season. */
  const season = (evidence: number[], traces = (c: Claim) => [hash(c)]) =>
    judge(
      Array.from({ length: 10 }, (_, i) => {
        const real = i === 9 ? ep(2, 1) : ep(1, i + 2);
        return file(i + 1, ep(1, i + 1), evidence.includes(i + 1) ? traces(real) : []);
      }),
    );
  const all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const verdicts = (r: Map<number, Judgement>) => [...r.values()].map((x) => (x.verdict === "other" ? x.level : x.why));

  it("ohne Belege: nichts", () => {
    expect(verdicts(season([]))).toEqual(all.map(() => "silent"));
  });

  it("ein Beleg ist kein Muster", () => {
    const r = season([5]);
    expect(verdicts(r)).toEqual(all.map((i) => (i === 5 ? "one" : "silent")));
    expect(r.get(5)!.occupiedBy).toEqual([6]);
  });

  it("drei Belege: ab der ersten belegten Datei vorgeschlagen, abgeleitet und nicht angehakt", () => {
    const r = season([3, 5, 8], both);
    // E10 would be the first of the second season, of which nothing is known
    expect(verdicts(r)).toEqual(["border", "border", "sure", "pattern", "sure", "pattern", "pattern", "sure", "pattern", "border"]);
    expect(r.get(4)).toMatchObject({ why: "pattern", target: ep(1, 5), shift: 1, ticked: false });
    // The last one stays where it is, so the chain before it cannot move
    expect(r.get(9)!.occupiedBy).toEqual([10]);
    expect(r.get(3)).toMatchObject({ occupiedBy: [4], ticked: false });
    // With evidence of its own it moves on, and the rest with it
    const moving = season([3, 5, 8, 10], both).get(3)!;
    expect([moving.needs, moving.occupiedBy]).toEqual([[4], undefined]);
  });

  it("alle doppelt belegt: alles angehakt, über die Staffelgrenze", () => {
    const r = season(all, both);
    expect(verdicts(r)).toEqual(all.map(() => "sure"));
    expect([...r.values()].every((x) => x.ticked)).toBe(true);
    expect(r.get(10)!.target).toEqual(ep(2, 1));
  });

  it("nur Hashes, auch von allen: eine Quelle, nichts ist angehakt", () => {
    const r = season(all);
    expect(verdicts(r)).toEqual(all.map(() => "one"));
    expect([...r.values()].some((x) => x.ticked)).toBe(false);
  });

  it("zwei Belege genügen für abgeleitete, bis zur Staffelgrenze", () => {
    expect(verdicts(season([1, 2]))).toEqual(["one", "one", ...all.slice(2, 9).map(() => "pattern"), "border"]);
  });

  it("jenseits der Staffelgrenze nur mit einem Beleg dort oder dorthin", () => {
    const files = [1, 2, 3].map((e) => file(e, ep(2, e)));
    const r = judge([...[1, 2].map((e) => file(e + 10, ep(1, e), [hash(ep(1, e + 1))])), ...files]);
    expect([1, 2, 3].map((e) => r.get(e)!.why)).toEqual(["border", "border", "border"]);
  });

  it("was nur zusammen geht, ist eine Gruppe, und angehakt nur ganz", () => {
    const r = judge([file(1, ep(1, 1), both(ep(1, 2))), file(2, ep(1, 2), [hash(ep(1, 1))]), file(3, ep(1, 7), both(ep(1, 8)))]);
    expect([1, 2, 3].map((i) => [r.get(i)!.group, r.get(i)!.ticked])).toEqual([
      [r.get(1)!.group, false],
      [r.get(1)!.group, false],
      [3, true],
    ]);
  });

  it("am Ende ohne freie Folge wird nichts überschrieben", () => {
    const r = new Map(
      judgeContent(
        all.map((i) => file(i, ep(1, i), i < 6 ? [hash(ep(1, i + 1))] : [])),
        { title: SHOW, order: order.slice(0, 10) },
      ).map((x) => [x.id, x]),
    );
    expect(r.get(10)).toMatchObject({ verdict: "unknown", why: "end" });
    expect(r.get(9)!.occupiedBy).toEqual([10]);
    expect([...r.values()].some((x) => x.ticked)).toBe(false);
  });

  it("der Versatz beginnt in der Mitte: davor passt alles oder bleibt offen", () => {
    const r = judge(all.map((i) => file(i, ep(1, i), i === 2 ? [hash(ep(1, 2))] : i === 6 || i === 8 ? [hash(ep(1, i + 1))] : [])));
    expect([3, 4, 5].map((i) => r.get(i)!.why)).toEqual(["border", "border", "border"]);
    expect(r.get(7)).toMatchObject({ why: "pattern", target: ep(1, 8) });
  });

  it("verschiedene Versätze in verschiedenen Abschnitten: die Lücke dazwischen bleibt offen", () => {
    const off: Record<number, number> = { 1: 1, 3: 1, 6: -1, 8: -1 };
    const r = judge(all.map((i) => file(i, ep(2, i), off[i] ? [hash(ep(2, i + off[i]))] : [])));
    expect(r.get(2)).toMatchObject({ why: "pattern", target: ep(2, 3) });
    expect(r.get(7)).toMatchObject({ why: "pattern", target: ep(2, 6) });
    expect([4, 5].map((i) => r.get(i)!.why)).toEqual(["border", "border"]);
  });

  it("ein Beleg dagegen: kein Raten über ihn hinweg", () => {
    const r = judge(all.map((i) => file(i, ep(1, i), i === 2 || i === 3 ? [hash(ep(1, i + 1))] : i === 6 ? [hash(ep(1, 6))] : [])));
    expect([4, 5, 7].map((i) => r.get(i)!.verdict)).toEqual(["unknown", "unknown", "unknown"]);
  });

  it("die Datei mit nur einem Titel darin, der zum Muster passt, bleibt abgeleitet", () => {
    const r = judge(all.map((i) => file(i, ep(1, i), i === 1 || i === 3 ? [hash(ep(1, i + 1))] : i === 2 ? [inner(ep(1, 3))] : [])));
    expect(r.get(2)).toMatchObject({ verdict: "other", level: "pattern", target: ep(1, 3) });
  });

  it("eine übrige Datei und eine freie Folge allein sind kein Vorschlag", () => {
    const r = judge([file(1, ep(1, 1), [hash(ep(1, 1))]), file(2, ep(1, 3))]);
    expect(r.get(2)).toMatchObject({ verdict: "unknown", target: undefined });
  });
});
