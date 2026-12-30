/** OMDb with the user's key: little is asked, what was asked is kept, and the key stays out of everything. */
import { type Db, getSettings, listOmdbRatings, openDatabase, setSettings } from "@namarr/db";
import { beforeEach, describe, expect, it } from "vitest";
import { OMDB_PER_DAY, OmdbRatings } from "~/server/omdb.server";

const DAY = 24 * 3600_000;
const KEY = "k3ysecre";

let db: Db;
let now: number;
let calls: URL[];
let logged: string;
let answer: (url: URL, signal: AbortSignal) => Response | Promise<Response>;
let omdb: OmdbRatings;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const found = (url: URL, tomatoes = "23%", metascore = "31") =>
  json({
    Response: "True",
    imdbID: url.searchParams.get("i"),
    Metascore: metascore,
    Ratings: [
      { Source: "Internet Movie Database", Value: "5.1/10" },
      ...(tomatoes === "N/A" ? [] : [{ Source: "Rotten Tomatoes", Value: tomatoes }]),
    ],
  });

const services = () =>
  new OmdbRatings({
    db,
    log: { info: (...a) => (logged += JSON.stringify(a)), error: (...a) => (logged += JSON.stringify(a)) },
    now: () => now,
    fetch: async (url, init) => {
      calls.push(new URL(url));
      return answer(new URL(url), init.signal!);
    },
  });

beforeEach(() => {
  db = openDatabase(":memory:");
  setSettings(db, { critics: { enabled: true }, omdbApiKey: KEY });
  now = Date.parse("2026-12-01T10:00:00Z");
  calls = [];
  logged = "";
  answer = (url) => found(url);
  omdb = services();
});

const films = (n: number, year = 2024) => Array.from({ length: n }, (_, i) => ({ imdbId: `tt${i + 1}`, year }));
const asked = () => calls.map((u) => u.searchParams.get("i"));

describe("Kritikerwertungen von OMDb", () => {
  it("fragt nur, wenn eingeschaltet und ein Schlüssel da ist", async () => {
    setSettings(db, { critics: { enabled: false } });
    await omdb.load(films(1));
    setSettings(db, { critics: { enabled: true }, omdbApiKey: undefined });
    await omdb.load(films(1));
    expect(calls).toEqual([]);
  });

  it("fragt über https nach der IMDb-ID, in der Reihenfolge der Filme", async () => {
    await omdb.load(films(2));
    expect(calls[0]!.protocol).toBe("https:");
    expect(calls[0]!.host).toBe("www.omdbapi.com");
    expect(asked()).toEqual(["tt1", "tt2"]);
    expect(listOmdbRatings(db)[0]).toMatchObject({ imdbId: "tt1", tomatoes: 23, metascore: 31 });
  });

  it("merkt sich auch, was OMDb nicht hat", async () => {
    answer = (url) =>
      url.searchParams.get("i") === "tt1" ? json({ Response: "False", Error: "Movie not found!" }) : found(url, "N/A", "N/A");
    await omdb.load(films(2));
    await omdb.load(films(2));
    expect(calls).toHaveLength(2);
    expect(listOmdbRatings(db).map((r) => [r.tomatoes, r.metascore])).toEqual([
      [null, null],
      [null, null],
    ]);
  });

  it("fragt nach 90 Tagen wieder, bei alten Filmen erst nach einem Jahr", async () => {
    const two = [
      { imdbId: "tt1", year: 2025 },
      { imdbId: "tt2", year: 1980 },
    ];
    await omdb.load(two);
    now += 91 * DAY;
    await omdb.load(two);
    expect(asked()).toEqual(["tt1", "tt2", "tt1"]);
    now += 280 * DAY;
    await omdb.load([two[1]!]);
    expect(asked().at(-1)).toBe("tt2");
  });

  it("bleibt unter dem Tageslimit und macht am nächsten Tag weiter, auch nach einem Neustart", async () => {
    expect(OMDB_PER_DAY).toBeLessThan(1000);
    const many = films(OMDB_PER_DAY + 5);
    await omdb.load(many);
    expect(calls).toHaveLength(OMDB_PER_DAY);
    omdb = services();
    await omdb.load(many);
    expect(calls).toHaveLength(OMDB_PER_DAY);
    expect(omdb.status(many)).toMatchObject({ loaded: OMDB_PER_DAY, wanted: OMDB_PER_DAY + 5, waiting: true });
    now += DAY;
    await omdb.load(many);
    expect(calls).toHaveLength(OMDB_PER_DAY + 5);
    expect(omdb.status(many)).toMatchObject({ loaded: OMDB_PER_DAY + 5, waiting: false, error: undefined });
  });

  it("hört bei einem abgelehnten Schlüssel auf, bis ein anderer eingetragen oder neu versucht wird", async () => {
    answer = () => json({ Response: "False", Error: "Invalid API key!" }, 401);
    await omdb.load(films(3));
    now += 2 * DAY;
    await omdb.load(films(3));
    expect(calls).toHaveLength(1);
    expect(getSettings(db).critics?.error).toContain("omdb_key");
    omdb.forget();
    answer = (url) => found(url);
    await omdb.load(films(3));
    expect(calls).toHaveLength(4);
    expect(getSettings(db).critics?.error).toBeUndefined();
  });

  it("hört beim erreichten Limit für diesen Tag auf", async () => {
    answer = () => json({ Response: "False", Error: "Request limit reached!" }, 401);
    await omdb.load(films(3));
    await omdb.load(films(3));
    expect(calls).toHaveLength(1);
    expect(getSettings(db).critics?.error).toContain("omdb_limit");
    expect(omdb.status(films(3))).toMatchObject({ waiting: true });
    now += DAY;
    answer = (url) => found(url);
    await omdb.load(films(3));
    expect(calls).toHaveLength(4);
  });

  it("versucht nach einem Fehler nicht sofort wieder und schreibt den Schlüssel nirgends hin", async () => {
    answer = () => {
      throw new Error(`no route to https://www.omdbapi.com/?apikey=${KEY}`);
    };
    await omdb.load(films(3));
    await omdb.load(films(3));
    expect(calls).toHaveLength(1);
    expect(logged).not.toContain(KEY);
    expect(JSON.stringify(getSettings(db).critics)).not.toContain(KEY);
    now += 2 * 3600_000;
    answer = () => new Response("", { status: 302, headers: { location: "http://elsewhere.example/" } });
    await omdb.load(films(3));
    expect(calls).toHaveLength(2);
    expect(getSettings(db).critics?.error).toContain("omdb_http");
  });

  it("lässt sich mitten in einer Anfrage abbrechen", async () => {
    let waiting!: () => void;
    const reached = new Promise<void>((resolve) => (waiting = resolve));
    answer = (_url, signal) =>
      new Promise((_resolve, reject) => {
        waiting();
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    const loading = omdb.load(films(3));
    await reached;
    omdb.cancel();
    await loading;
    expect(calls).toHaveLength(1);
    expect(omdb.busy).toBe(false);
    expect(getSettings(db).critics?.error).toBeUndefined();
  });

  it.each([
    ["dessen Abfrage bei OMDb immer scheitert", () => json({ Response: "False", Error: "Error getting data." })],
    ["den OMDb unter einer anderen ID führt", () => json({ Response: "True", imdbID: "tt999", Metascore: "50" })],
  ])("lässt die übrigen Filme nicht an einem Film hängen, %s", async (_, broken) => {
    answer = (url) => (url.searchParams.get("i") === "tt1" ? broken() : found(url));
    await omdb.load(films(3));
    expect(listOmdbRatings(db).map((r) => r.imdbId)).toEqual(expect.arrayContaining(["tt2", "tt3"]));
    // The film is not asked again right away
    await omdb.load(films(3));
    expect(asked()).toEqual(["tt1", "tt2", "tt3"]);
  });

  it("hört nach drei unverständlichen Antworten hintereinander auf und macht später bei den übrigen weiter", async () => {
    answer = (url) =>
      Number(url.searchParams.get("i")!.slice(2)) <= 3 ? json({ Response: "False", Error: "Error getting data." }) : found(url);
    await omdb.load(films(5));
    expect(asked()).toEqual(["tt1", "tt2", "tt3"]);
    expect(getSettings(db).critics?.error).toContain("omdb_http");
    now += 2 * 3600_000;
    await omdb.load(films(5));
    expect(asked().slice(3)).toEqual(["tt4", "tt5"]);
  });

  it("fragt mit einem neuen Schlüssel gleich, auch wenn das Limit des alten erreicht war", async () => {
    answer = () => json({ Response: "False", Error: "Request limit reached!" }, 401);
    await omdb.load(films(2));
    // As saveSettings does it
    setSettings(db, { omdbApiKey: "another1" });
    omdb.forget();
    answer = (url) => found(url);
    await omdb.load(films(2));
    expect(listOmdbRatings(db)).toHaveLength(2);
  });

  it("wartet nicht auf eine Uhrzeit, die nach dem Zurückstellen der Uhr in der Zukunft liegt", async () => {
    setSettings(db, { critics: { enabled: true, failedAt: now + 7 * DAY } });
    await omdb.load(films(1));
    expect(calls).toHaveLength(1);
  });

  it("lässt die übrigen Filme nicht an einem Film hängen, bei dem OMDb immer mit einem Fehler antwortet", async () => {
    answer = (url) => (url.searchParams.get("i") === "tt1" ? json({}, 500) : found(url));
    for (let hour = 0; hour < 48; hour++) {
      await omdb.load(films(3));
      now += 3600_000 + 1;
    }
    expect(listOmdbRatings(db)).toHaveLength(2);
  });
});

describe("Kritikerwertungen: ein einzelner Titel, beim Öffnen seiner Seite", () => {
  const one = { imdbId: "tt1", year: 2024 };

  it("fragt nach ihm, merkt sich die Antwort und fragt nicht noch einmal", async () => {
    expect(omdb.due(one)).toBe(true);
    await omdb.ask(one);
    expect(omdb.due(one)).toBe(false);
    await omdb.ask(one);
    expect(asked()).toEqual(["tt1"]);
    expect(listOmdbRatings(db)[0]).toMatchObject({ imdbId: "tt1", tomatoes: 23, metascore: 31 });
  });

  it("fragt nicht, wenn ausgeschaltet, ohne Schlüssel oder nach dem Tageslimit", async () => {
    for (const settings of [
      { critics: { enabled: false } },
      { critics: { enabled: true }, omdbApiKey: undefined },
      { critics: { enabled: true, day: "2026-12-01", used: OMDB_PER_DAY }, omdbApiKey: KEY },
      { critics: { enabled: true, rejected: true }, omdbApiKey: KEY },
    ]) {
      setSettings(db, settings);
      expect(omdb.due(one)).toBe(false);
      await omdb.ask(one);
    }
    expect(calls).toEqual([]);
  });

  it("zählt die Anfrage zum Tageslimit", async () => {
    await omdb.ask(one);
    expect(getSettings(db).critics?.used).toBe(1);
  });

  it("fragt neben einem laufenden Durchgang, ohne dass ein Titel zweimal gefragt wird", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    answer = async (url) => {
      await gate;
      return found(url);
    };
    const run = omdb.load(films(3));
    // The one the run is asking for right now, and one it has yet to reach
    const first = omdb.ask({ imdbId: "tt1", year: 2024 });
    const last = omdb.ask({ imdbId: "tt3", year: 2024 });
    release();
    await Promise.all([run, first, last]);
    expect(asked().sort()).toEqual(["tt1", "tt2", "tt3"]);
  });

  it("lässt stehen, ob beim letzten Durchgang etwas offen blieb", async () => {
    setSettings(db, { critics: { enabled: true, titlesPending: true } });
    await omdb.ask(one);
    expect(getSettings(db).critics?.titlesPending).toBe(true);
  });

  it("hält nach einem Fehler still, und nach dem Ausschalten bleibt nichts hängen", async () => {
    answer = () => json({}, 500);
    await omdb.ask(one);
    expect(getSettings(db).critics?.error).toContain("omdb_http");
    expect(omdb.due({ imdbId: "tt2", year: 2024 })).toBe(false);
  });
});
