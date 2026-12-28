/** Critics' ratings in "Sort out": what they say together with the users' rating, and what they never do. */
import { describe, expect, it } from "vitest";
import { compareItems, DEFAULT_SORT, type Film, isClear, opinionOf, type Reason, reasonsOf } from "~/lib/sortout";
import { readItems } from "~/server/media-state.server";
import { FakeJellyfin, FakePlex } from "./fake-media";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const film = (rating: number | undefined, critics: Film["critics"], extra: Partial<Film> = {}): Film => ({
  rating: rating === undefined ? undefined : { rating, votes: 5000 },
  genres: [],
  files: [{ quality: "1080p", sidecars: null, media: null }],
  critics,
  ...extra,
});
const reasons = (f: Film, settings = DEFAULT_SORT) => reasonsOf(f, settings, new Map(), NOW);
const kinds = (f: Film) => reasons(f).map((r) => r.kind);

describe("Kritikerwertungen beim Aussortieren", () => {
  it("sagt, wenn Publikum und Kritik einen Film schwach finden", () => {
    const f = film(4.3, { percent: 12, metascore: 25 });
    expect(reasons(f)).toEqual([expect.objectContaining({ kind: "rating", critics: true })]);
    expect(opinionOf(f, DEFAULT_SORT)).toBe("weak");
  });

  it("verlangt, dass jede bekannte Kritikerwertung schwach ist", () => {
    expect(reasons(film(4.3, { percent: 12, metascore: 55 }))[0]).not.toHaveProperty("critics");
  });

  it("nennt schwache Kritik allein nur als Hinweis, nie als klaren Fall", () => {
    const got = reasons(film(6, { percent: 23 }));
    expect(got.map((r) => r.kind)).toEqual(["critics"]);
    expect(isClear(got)).toBe(false);
    // Poor picture beside it is no second reason
    const sd = reasons(film(6, { percent: 23 }, { files: [{ quality: "480p", sidecars: null, media: null }] }));
    expect(sd.map((r) => r.kind)).toEqual(["critics", "quality"]);
    expect(isClear(sd)).toBe(false);
  });

  it("führt nie einen Film mit guter Publikumswertung nur wegen der Kritik auf", () => {
    expect(kinds(film(6.5, { percent: 5, metascore: 5 }))).toEqual([]);
    expect(kinds(film(8.1, { percent: 5 }))).toEqual([]);
  });

  it("nimmt Unbekanntes nie als Grund", () => {
    expect(kinds(film(undefined, { percent: 5 }))).toEqual([]);
    expect(kinds(film(4, undefined))).toEqual(["rating"]);
    expect(kinds(film(6, {}))).toEqual([]);
    const fewVotes = film(6, { percent: 5 });
    fewVotes.rating!.votes = 10;
    expect(kinds(fewVotes)).toEqual([]);
    expect(opinionOf(fewVotes, DEFAULT_SORT)).toBeUndefined();
  });

  it("sagt, wenn die Meinungen weit auseinandergehen, in beide Richtungen", () => {
    expect(opinionOf(film(7.4, { percent: 30 }), DEFAULT_SORT)).toBe("differ");
    expect(opinionOf(film(4.2, { percent: 85, metascore: 75 }), DEFAULT_SORT)).toBe("differ");
    // One of them is near the users
    expect(opinionOf(film(7.4, { percent: 30, metascore: 65 }), DEFAULT_SORT)).toBeUndefined();
    expect(opinionOf(film(7, { percent: 55 }), DEFAULT_SORT)).toBeUndefined();
  });

  it("richtet sich nach den eingestellten Schwellen und lässt sich abschalten", () => {
    const f = film(6, { percent: 45 });
    expect(kinds(f)).toEqual([]);
    expect(reasons(f, { ...DEFAULT_SORT, criticBelow: 50 }).map((r) => r.kind)).toEqual(["critics"]);
    expect(reasons(film(6, { percent: 5 }), { ...DEFAULT_SORT, off: ["critics"] })).toEqual([]);
    // With "badly rated" switched off a weak rating is not a good one
    expect(reasons(film(4, { percent: 5 }), { ...DEFAULT_SORT, off: ["rating"] }).map((r) => r.kind)).toEqual(["critics"]);
  });

  it("stellt einig schwache Filme unter den Wertungsfällen nach vorn", () => {
    const item = (key: string, size: number, list: Reason[]) => ({ key, title: key, size, reasons: list });
    const plain = item("a", 9, [{ kind: "rating", rating: 4, votes: 5000 }]);
    const both = item("b", 1, [{ kind: "rating", rating: 4, votes: 5000, critics: true }]);
    const two = item("c", 1, [
      { kind: "rating", rating: 4, votes: 5000 },
      { kind: "never", since: 0 },
    ]);
    const order = (first: boolean) =>
      [plain, both, two]
        .sort(compareItems("reasons", first))
        .map((i) => i.key)
        .join("");
    expect(order(false)).toBe("cba");
    expect(order(true)).toBe("bca");
  });
});

describe("Kritikerwertungen der Medienserver", () => {
  it("liest bei Plex nur, was Plex als Rotten Tomatoes ausweist", async () => {
    const item = (ratingKey: string, ratingImage?: string) => ({ ratingKey, type: "movie" as const, rating: 2.3, ratingImage });
    const plex = new FakePlex([
      item("rotten", "rottentomatoes://image.rating.rotten"),
      item("ripe", "rottentomatoes://image.rating.ripe"),
      item("audience", "rottentomatoes://image.rating.spilled"),
      item("imdb", "imdb://image.rating"),
      item("nothing"),
    ]);
    const { items } = await readItems({ kind: "plex", url: "http://plex:32400", token: "t" }, ["1"], plex.fetch);
    expect([...items.values()].map((i) => [i.id, i.critic])).toEqual([
      ["rotten", { percent: 23, tomatoes: true }],
      ["ripe", { percent: 23, tomatoes: true }],
      ["audience", undefined],
      ["imdb", undefined],
      ["nothing", undefined],
    ]);
  });

  it("liest bei Jellyfin und Emby den Prozentwert, ohne ihn Rotten Tomatoes zu nennen", async () => {
    for (const kind of ["jellyfin", "emby"] as const) {
      const jellyfin = new FakeJellyfin([
        { id: "a", type: "Movie", critic: 23 },
        { id: "b", type: "Movie", critic: 230 },
        { id: "c", type: "Movie" },
      ]);
      const { items } = await readItems({ kind, url: "http://media:8096", token: "t" }, ["anna"], jellyfin.fetch);
      expect([...items.values()].map((i) => i.critic)).toEqual([{ percent: 23 }, undefined, undefined]);
    }
  });

  // Jellyfin's BaseNfoParser takes <criticrating> and <rating name="tomato…"> as they stand, whatever `max` says
  it("hält bei Jellyfin und Emby alles bis 10 und Kommazahlen für unbekannt: eine NFO-Datei kann anders zählen", async () => {
    const jellyfin = new FakeJellyfin([8.5, 9, 10, 57.5, 11].map((critic, n) => ({ id: `${n}`, type: "Movie" as const, critic })));
    const { items } = await readItems({ kind: "jellyfin", url: "http://media:8096", token: "t" }, ["anna"], jellyfin.fetch);
    expect([...items.values()].map((i) => i.critic?.percent)).toEqual([undefined, undefined, undefined, undefined, 11]);
  });
});
