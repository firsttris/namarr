import { describe, expect, it } from "vitest";
import {
  type CleanupFilm,
  type CleanupVersion,
  cleanupSearch,
  DEFAULT_SORT,
  filterFilms,
  hiddenFrom,
  leftOut,
  nextSort,
  removeBatch,
  selectable,
  selection,
  shrinkBatch,
  sortFilms,
  sortingOf,
  sortParam,
  versionGroups,
  weakGenre,
  weakLines,
  yearParam,
  yearsOf,
} from "~/lib/cleanup";

const version = (id: number, over: Partial<CleanupVersion> = {}): CleanupVersion => ({
  id,
  files: [id],
  lines: 1080,
  quality: "1080p",
  codec: "H.264",
  rank: 52,
  old: true,
  size: 10e9,
  audio: ["de"],
  ...over,
});

let ids = 0;
const film = (title: string, over: Partial<CleanupFilm> = {}): CleanupFilm => {
  const id = ++ids;
  return { id, title, year: 2000, genres: ["Drama"], poster: null, mark: "m", versions: [version(id * 10)], ...over };
};

const titles = (films: CleanupFilm[]) => films.map((f) => f.title);
const sized = (title: string, rating: number | undefined, size: number, over: Partial<CleanupFilm> = {}) =>
  film(title, { rating, versions: [version(++ids * 10, { size })], ...over });

describe("Aufräumen: sortieren nach mehreren Spalten", () => {
  it("steht anfangs auf „schlecht bei IMDb“ und „groß“", () => {
    expect(DEFAULT_SORT).toEqual({ rating: "asc", size: "desc" });
  });

  it("zählt jede eingeschaltete Spalte gleich und nicht nacheinander", () => {
    const films = [
      sized("schlecht und klein", 2.0, 1e9),
      sized("mäßig und riesig", 4.0, 90e9),
      sized("gut und riesig", 8.5, 80e9),
      sized("gut und klein", 8.0, 2e9),
    ];
    // Plätze IMDb (schlecht zuerst): 1, ¾, ¼, ½; Größe (groß zuerst): ¼, 1, ¾, ½
    expect(titles(sortFilms(films, DEFAULT_SORT, "de"))).toEqual([
      "mäßig und riesig",
      "gut und klein",
      "schlecht und klein",
      "gut und riesig",
    ]);
  });

  it("bricht Gleichstand über die Größe", () => {
    const films = [sized("klein", 5, 1e9), sized("groß", 5, 9e9)];
    expect(titles(sortFilms(films, { rating: "asc" }, "de"))).toEqual(["groß", "klein"]);
  });

  it("stellt Filme ohne Wert in einer eingeschalteten Spalte ans Ende, in beide Richtungen", () => {
    const films = [sized("ohne", undefined, 90e9), sized("zwei", 2, 1e9), sized("neun", 9, 1e9)];
    expect(titles(sortFilms(films, { rating: "asc" }, "de"))).toEqual(["zwei", "neun", "ohne"]);
    expect(titles(sortFilms(films, { rating: "desc" }, "de"))).toEqual(["neun", "zwei", "ohne"]);
    expect(titles(sortFilms(films, { rating: "asc", size: "desc" }, "de")).at(-1)).toBe("ohne");
  });

  it("rechnet die Plätze nur unter den gefilterten Filmen", () => {
    const a = sized("a", 3, 10e9);
    const b = sized("b", 6, 40e9);
    const c = sized("c", 7, 20e9);
    expect(titles(sortFilms([a, b], DEFAULT_SORT, "de"))).toEqual(["b", "a"]);
    expect(titles(sortFilms([a, b, c], DEFAULT_SORT, "de"))).toEqual(["b", "a", "c"]);
  });

  it("sortiert Qualität schlechteste zuerst, unbekannt ans Ende", () => {
    const q = (title: string, rank: number | undefined) => film(title, { versions: [version(++ids * 10, { rank })] });
    const films = [q("uhd", 73), q("unbekannt", undefined), q("sd-av1", 14), q("sd", 10)];
    expect(titles(sortFilms(films, { quality: "asc" }, "de"))).toEqual(["sd", "sd-av1", "uhd", "unbekannt"]);
  });

  it("sortiert nach Metacritic", () => {
    const films = [film("a", { meta: 80 }), film("b", { meta: 12 })];
    expect(titles(sortFilms(films, { meta: "asc" }, "de"))).toEqual(["b", "a"]);
  });

  it("sortiert „Film“ von A bis Z in der Sprache der Seite, und zurück", () => {
    const films = [film("Zebra"), film("Äpfel"), film("Birne")];
    expect(titles(sortFilms(films, { name: "asc" }, "de"))).toEqual(["Äpfel", "Birne", "Zebra"]);
    expect(titles(sortFilms(films, { name: "desc" }, "de"))).toEqual(["Zebra", "Birne", "Äpfel"]);
  });

  it("ordnet ohne eingeschaltete Spalte nach Größe", () => {
    const films = [sized("klein", 1, 1e9), sized("groß", 9, 9e9)];
    expect(titles(sortFilms(films, {}, "de"))).toEqual(["groß", "klein"]);
  });
});

describe("Aufräumen: Klicks auf die Spalten", () => {
  it("schaltet an, dreht um und wieder aus, ohne die anderen zu verlieren", () => {
    const one = nextSort({ size: "desc" }, "rating");
    expect(one).toEqual({ size: "desc", rating: "asc" });
    const two = nextSort(one, "rating");
    expect(two).toEqual({ size: "desc", rating: "desc" });
    expect(nextSort(two, "rating")).toEqual({ size: "desc" });
  });

  it("beginnt bei Größe mit den größten, sonst mit den schlechtesten", () => {
    expect(nextSort({}, "size")).toEqual({ size: "desc" });
    expect(nextSort({}, "quality")).toEqual({ quality: "asc" });
    expect(nextSort({}, "meta")).toEqual({ meta: "asc" });
  });

  it("schaltet bei „Film“ die anderen aus und umgekehrt", () => {
    expect(nextSort(DEFAULT_SORT, "name")).toEqual({ name: "asc" });
    expect(nextSort({ name: "asc" }, "name")).toEqual({ name: "desc" });
    expect(nextSort({ name: "desc" }, "name")).toEqual({});
    expect(nextSort({ name: "asc" }, "rating")).toEqual({ rating: "asc" });
  });
});

describe("Aufräumen: Filter", () => {
  const all = [
    film("schwach", { weakFor: "Drama", year: 1999 }),
    film("doppelt", { duplicate: true, genres: ["Action"] }),
    film("fremd", { foreign: ["fr"] }),
    film("neu", { versions: [version(900, { codec: "H.265", old: false })] }),
    film("nie", { watch: "never" }),
    film("lange", { watch: "long", lastYear: 2019 }),
    film("behalten", { kept: true, weakFor: "Drama" }),
  ];
  const by = (f: Parameters<typeof filterFilms>[1]) => titles(filterFilms(all, f));

  it("zeigt ohne Filter alles außer Behaltenem", () => {
    expect(by({})).toEqual(["schwach", "doppelt", "fremd", "neu", "nie", "lange"]);
  });

  it("filtert nach Hinweis", () => {
    expect(by({ note: "weak" })).toEqual(["schwach"]);
    expect(by({ note: "duplicate" })).toEqual(["doppelt"]);
    expect(by({ note: "foreign" })).toEqual(["fremd"]);
    expect(by({ note: "old" })).toEqual(["schwach", "doppelt", "fremd", "nie", "lange"]);
    expect(by({ note: "never" })).toEqual(["nie"]);
    expect(by({ note: "long" })).toEqual(["lange"]);
    expect(by({ note: "kept" })).toEqual(["behalten"]);
  });

  it("verbindet Genre, Jahr und Hinweis", () => {
    expect(by({ genre: "Drama", years: [1999, 1999], note: "old" })).toEqual(["schwach"]);
    expect(by({ genre: "Action", note: "weak" })).toEqual([]);
    expect(by({ years: [1999, 1999] })).toEqual(["schwach"]);
  });

  it("nennt ein unbekanntes Format nicht alt", () => {
    expect(filterFilms([film("x", { versions: [version(1, { codec: undefined, old: false })] })], { note: "old" })).toEqual([]);
  });
});

describe("Aufräumen: schwach fürs Genre", () => {
  const rated = (genre: string, ratings: number[]) => ratings.map((rating) => ({ genres: [genre], rating }));

  it("nennt das schlechteste Zehntel eines Genres mit mindestens 20 Wertungen", () => {
    const bars = weakLines(
      rated(
        "Drama",
        Array.from({ length: 20 }, (_, i) => 4 + i * 0.2),
      ),
    );
    expect(weakGenre({ genres: ["Drama"], rating: 4.2 }, bars)).toBe("Drama");
    expect(weakGenre({ genres: ["Drama"], rating: 4.4 }, bars)).toBeUndefined();
  });

  it("sagt nichts bei zu wenigen Wertungen oder ohne Wertung", () => {
    expect(weakGenre({ genres: ["Drama"], rating: 1 }, weakLines(rated("Drama", Array(19).fill(7))))).toBeUndefined();
    expect(weakGenre({ genres: ["Drama"] }, weakLines(rated("Drama", Array(20).fill(7))))).toBeUndefined();
  });

  it("zählt das nachsichtigste Genre eines Films", () => {
    const bars = weakLines([
      ...rated(
        "Drama",
        Array.from({ length: 20 }, (_, i) => 6 + i * 0.1),
      ),
      ...rated(
        "Horror",
        Array.from({ length: 20 }, (_, i) => 3 + i * 0.1),
      ),
    ]);
    expect(weakGenre({ genres: ["Drama", "Horror"], rating: 4 }, bars)).toBeUndefined();
    expect(weakGenre({ genres: ["Drama", "Horror"], rating: 3 }, bars)).toBe("Horror");
  });
});

describe("Aufräumen: Fassungen eines Films", () => {
  const file = (id: number, over: Partial<Parameters<typeof versionGroups>[0][number]> = {}) => ({
    id,
    path: `/m/Film/${id}.mkv`,
    part: null,
    edition: null,
    quality: "1080p",
    codec: "H.264",
    ...over,
  });
  const ids2 = (groups: { id: number }[][]) => groups.map((g) => g.map((f) => f.id));

  it("hält jede Datei ohne Teilnummer für eine eigene Fassung", () => {
    expect(ids2(versionGroups([file(1), file(2)]))).toEqual([[1], [2]]);
  });

  it("fasst Teile (CD1, CD2) zu einer Fassung zusammen, auch zweimal im selben Ordner", () => {
    const parts = [
      file(1, { part: 1 }),
      file(2, { part: 2 }),
      file(3, { part: 1, quality: "480p" }),
      file(4, { part: 2, quality: "480p" }),
    ];
    expect(ids2(versionGroups(parts))).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(ids2(versionGroups([file(1, { part: 1 }), file(2, { part: 1 }), file(3, { part: 2 })]))).toEqual([[1, 3], [2]]);
  });
});

describe("Aufräumen: ankreuzen", () => {
  const two = film("zwei", { duplicate: true, versions: [version(1, { size: 30e9 }), version(2, { size: 5e9 })] });
  const fav = film("Favorit", { favorite: true });
  const recent = film("neulich", { recent: true });
  const plain = film("normal", { versions: [version(3, { size: 7e9 })] });
  const all = [two, fav, recent, plain];
  const ticks = (...ids: number[]) => new Set(ids);

  it("lässt Favoriten und vor Kurzem Angesehene bei „alle auswählen“ weg", () => {
    expect(titles(selectable(all))).toEqual(["zwei", "normal"]);
  });

  it("zählt nur ganz angekreuzte Filme als Film und alle angekreuzten Fassungen mit Größe", () => {
    const s = selection(all, ticks(1, 3));
    expect(titles(s.whole)).toEqual(["normal"]);
    expect(s.versions).toBe(2);
    expect(s.size).toBe(37e9);
    expect(titles(s.films)).toEqual(["zwei", "normal"]);
  });

  it("nennt den Film, von dem keine Fassung übrig bleibt", () => {
    expect(titles(selection(all, ticks(1, 2)).whole)).toEqual(["zwei"]);
  });

  it("zählt nichts, was nicht in der Liste steht", () => {
    expect(selection([plain], ticks(1, 3)).size).toBe(7e9);
  });
});

describe("Aufräumen: angekreuzt, aber gerade nicht zu sehen", () => {
  const a = film("zu sehen", { versions: [version(1, { size: 1e9 })] });
  const b = film("weggefiltert", { versions: [version(2, { size: 2e9 })] });

  it("zählt alle angekreuzten Filme und sagt, wie viele nicht in der Liste stehen", () => {
    const picked = selection([a, b], new Set([1, 2]));
    expect(picked.size).toBe(3e9);
    expect(hiddenFrom(picked.films, [a])).toBe(1);
    expect(hiddenFrom(picked.films, [a, b])).toBe(0);
  });
});

describe("Aufräumen: Filter und Sortierung in der Adresse", () => {
  it("lässt den Anfang aus der Adresse und liest alles andere zurück", () => {
    expect(sortParam(DEFAULT_SORT)).toBeUndefined();
    for (const sorting of [{}, { name: "desc" }, { meta: "asc", size: "desc" }] as const) {
      expect(sortingOf(sortParam(sorting))).toEqual(sorting);
    }
    expect(sortingOf(undefined)).toEqual(DEFAULT_SORT);
  });

  it("nimmt aus der Adresse nur, was es gibt", () => {
    expect(cleanupSearch({ genre: "Drama", year: "1999", note: "duplicate", sort: "size:desc" })).toEqual({
      genre: "Drama",
      year: "1999",
      note: "duplicate",
      sort: "size:desc",
    });
    expect(cleanupSearch({ note: "nonsense", year: "x" })).toEqual({ genre: undefined, year: undefined, note: undefined, sort: undefined });
    expect(sortingOf("size:sideways,nothing:asc,rating:asc")).toEqual({ rating: "asc" });
  });
});

describe("Aufräumen: mehr, als auf einmal geht", () => {
  const many = Array.from({ length: 130 }, (_, i) =>
    film(`F${i}`, { versions: [version(1000 + i, { size: 1e9, files: [1000 + i], savings: 1e8 })] }),
  );
  const picked = () => selection(many, new Set(many.map((f) => f.versions[0]!.id)));

  it("nimmt für „Weg damit“ die ersten 100 Filme und nennt nur deren Größe", () => {
    const batch = removeBatch(picked().chosen);
    expect(batch.films).toHaveLength(100);
    expect(batch.size).toBe(100e9);
    expect(batch.more).toBe(true);
  });

  it("nimmt fürs Verkleinern alle angehakten Dateien und lässt Wartende aus: der Dialog reiht in Portionen ein", () => {
    const big = Array.from({ length: 1100 }, (_, i) =>
      film(`G${i}`, { versions: [version(5000 + i, { size: 1e9, files: [5000 + i], savings: 1e8 })] }),
    );
    const chosen = selection(big, new Set(big.map((f) => f.versions[0]!.id))).chosen;
    const all = shrinkBatch(chosen);
    expect([all.fileIds.length, all.films, all.savings]).toEqual([1100, 1100, 1100e8]);
    for (const { versions } of chosen.slice(0, 100)) versions[0]!.queued = true;
    const rest = shrinkBatch(chosen);
    expect([rest.fileIds[0], rest.films]).toEqual([5100, 1000]);
  });
});

describe("Aufräumen: Teile eines Films in verschiedenen Formaten", () => {
  const part = (id: number, n: number, over: object = {}) => ({
    id,
    path: `/m/Film/${id}.mkv`,
    part: n,
    edition: null,
    quality: "480p",
    codec: "H.264",
    ...over,
  });

  it("sind eine Fassung, auch wenn sich Format oder Auflösung unterscheiden", () => {
    expect(versionGroups([part(1, 1), part(2, 2, { codec: "XviD" })])).toHaveLength(1);
    expect(versionGroups([part(1, 1), part(2, 2, { quality: "576p" })])).toHaveLength(1);
  });

  it("finden zuerst ihresgleichen", () => {
    const groups = versionGroups([part(1, 1), part(2, 2, { codec: "XviD" }), part(3, 1, { codec: "XviD" }), part(4, 2)]);
    expect(groups.map((g) => g.map((f) => f.id).sort())).toEqual([
      [1, 4],
      [2, 3],
    ]);
  });
});

describe("Aufräumen: Jahre und Zeiträume", () => {
  it("liest ein Jahr oder einen Zeitraum aus der Adresse, und nichts aus Leerem", () => {
    expect(yearsOf("1999")).toEqual([1999, 1999]);
    expect(yearsOf("2019-2012")).toEqual([2012, 2019]);
    for (const nothing of ["", "x", "1999-x", undefined]) expect(yearsOf(nothing)).toBeUndefined();
    expect(cleanupSearch({ year: "" }).year).toBeUndefined();
    expect(cleanupSearch({ year: 1999 }).year).toBe("1999");
    expect(yearParam([1999, 1999])).toBe("1999");
    expect(yearParam([2012, 2019])).toBe("2012-2019");
  });

  it("filtert den ganzen Zeitraum", () => {
    const films = [film("alt", { year: 2011 }), film("früh", { year: 2012 }), film("spät", { year: 2019 }), film("neu", { year: 2020 })];
    expect(titles(filterFilms(films, { years: [2012, 2019] }))).toEqual(["früh", "spät"]);
  });
});

describe("Aufräumen: was „alle auswählen“ liegen lässt", () => {
  const all = [
    film("Favorit", { favorite: true, fresh: true }),
    film("neulich", { recent: true }),
    film("unbekannt", { unsure: true }),
    film("ohne Datum", { undated: true }),
    film("neu", { fresh: true }),
    film("normal"),
  ];

  it("lässt Geschützte, Unbekanntes und Neues weg", () => {
    expect(titles(selectable(all))).toEqual(["normal"]);
  });

  it("zählt jeden Film einmal, mit dem wichtigsten Grund", () => {
    expect(leftOut(all)).toEqual([
      ["favorite", 1],
      ["recent", 1],
      ["unsure", 1],
      ["undated", 1],
      ["fresh", 1],
    ]);
    expect(leftOut([film("x")])).toEqual([]);
  });
});

describe("Aufräumen: schwach fürs Genre hat eine Grenze", () => {
  it("nennt nie einen Film ab 6,5 schwach", () => {
    const bars = weakLines(Array.from({ length: 20 }, (_, i) => ({ genres: ["Drama"], rating: 6 + i * 0.1 })));
    expect(weakGenre({ genres: ["Drama"], rating: 6.1 }, bars)).toBe("Drama");
    const high = weakLines(Array.from({ length: 20 }, (_, i) => ({ genres: ["Doku"], rating: 8 + i * 0.05 })));
    expect(weakGenre({ genres: ["Doku"], rating: 6.5 }, high)).toBeUndefined();
    expect(weakGenre({ genres: ["Doku"], rating: 6.4 }, high)).toBe("Doku");
  });
});

describe("Teile und Kopien", () => {
  const part = (path: string, part: number, quality: string) => ({ path, part, edition: null, quality, codec: "H.264" });
  const groups = (files: ReturnType<typeof part>[]) =>
    versionGroups(files)
      .map((g) => g.map((f) => f.path))
      .sort();

  it("einzelne CD2 in einem anderen Ordner zerreißt das vollständige Paar nicht", () => {
    expect(groups([part("/m/A/CD2.mkv", 2, "1080p"), part("/m/B/CD1.mkv", 1, "480p"), part("/m/B/CD2.mkv", 2, "480p")])).toEqual([
      ["/m/A/CD2.mkv"],
      ["/m/B/CD1.mkv", "/m/B/CD2.mkv"],
    ]);
  });

  it("einzelne CD2 im selben Ordner zerreißt das vollständige Paar nicht", () => {
    expect(groups([part("/m/a CD2.mkv", 2, "1080p"), part("/m/b CD1.mkv", 1, "480p"), part("/m/b CD2.mkv", 2, "480p")])).toEqual([
      ["/m/a CD2.mkv"],
      ["/m/b CD1.mkv", "/m/b CD2.mkv"],
    ]);
  });

  it("nennt den Dialog zum Verkleinern nach dem Film, der wirklich hineingeht", () => {
    const version = (id: number, queued?: true) => ({ id, files: [id], queued, old: true, size: 1, audio: [] });
    const chosen = [
      { film: { id: 1, title: "Wartet" }, versions: [version(1, true)] },
      { film: { id: 2, title: "Geht" }, versions: [version(2)] },
    ];
    expect(shrinkBatch(chosen as never).name).toBe("Geht");
  });
});

describe("Nur eine halbe Fassung bliebe", () => {
  const version = (id: number, incomplete?: true) => ({ id, files: [id], incomplete, old: true, size: 1, audio: [] });
  const film = { id: 1, title: "Teile", versions: [version(1), version(2, true)] };

  it("zählt, wenn die letzte ganze Fassung geht, als ohne ganze Fassung", () => {
    expect(selection([film as never], new Set([1])).halves.map((f) => f.title)).toEqual(["Teile"]);
    expect(selection([film as never], new Set([2])).halves).toEqual([]);
    expect(selection([film as never], new Set([1, 2])).halves).toEqual([]);
  });
});

describe("Beschädigt und halb", () => {
  it("zählt als ohne ganze Fassung, wenn nur beides bliebe", () => {
    const version = (id: number, over: object = {}) => ({ id, files: [id], old: true, size: 1, audio: [], ...over });
    const film = { id: 1, title: "Drei", versions: [version(1), version(2, { damaged: true }), version(3, { incomplete: true })] };
    expect(selection([film as never], new Set([1])).halves).toHaveLength(1);
  });
});
