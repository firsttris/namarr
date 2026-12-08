import { readFileSync } from "node:fs";
import { MusicBrainzProvider } from "../src/index.ts";

/** Replays responses recorded from musicbrainz.org (scripts/musicbrainz-fixture.ts); no live API in tests. */
function recorded(routes: Record<string, string>) {
  const calls: { url: string; at: number; agent: string | null }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${url.pathname}${url.search}`;
    calls.push({ url: key, at: Date.now(), agent: new Headers(init?.headers).get("user-agent") });
    const route = Object.entries(routes).find(([prefix]) => key.startsWith(prefix));
    if (!route) return new Response("{}", { status: 404 });
    if (typeof route[1] === "number") return new Response("{}", { status: route[1], headers: { "retry-after": "0" } });
    const body = readFileSync(new URL(`./fixtures/musicbrainz/${route[1]}.json`, import.meta.url), "utf8");
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

export const WALL = "9d14c055-4c82-44c7-bf12-e3741ee86e84";
export const AWESOME_MIX = "6ef1aa4d-8e7b-4075-bdfa-d7110ec1e80a";
export const NEVERMIND_1996 = "9dce399d-3ec7-34a4-97d0-b4bac54e5f08";

export const routes = {
  "/ws/2/release?query=release%3A%22The%20Wall%22%20AND%20artist%3A%22Pink%20Floyd%22": "search_the_wall",
  "/ws/2/release?query=release%3A%22Awesome%20Mix%20Vol.%201%22": "search_awesome_mix",
  "/ws/2/release?query=release%3A%22Nevermind%22": "search_nevermind",
  "/ws/2/recording?query=recording%3A%22Come%20Together%22": "recording_come_together",
  [`/ws/2/release/${WALL}`]: "release_9d14c055_the_wall",
  [`/ws/2/release/${AWESOME_MIX}`]: "release_6ef1aa4d_awesome_mix",
  [`/ws/2/release/${NEVERMIND_1996}`]: "release_9dce399d_nevermind_1996",
  "/ws/2/release/bcc627eb-1fc6-4b4c-a9d7-40161d3da800": "release_bcc627eb_nevermind_2013",
  "/ws/2/release/0fb1bdd3-1443-4569-943f-fc69c6424f99": "release_0fb1bdd3_nevermind_2009",
  "/ws/2/release/af67f638-b9ff-4b76-9135-f9588ccdd281": "release_af67f638_nevermind_30th",
};

export function musicbrainz(
  extra: Partial<ConstructorParameters<typeof MusicBrainzProvider>[0]> = {},
  table: Record<string, string> = routes,
) {
  const r = recorded(table);
  const provider = new MusicBrainzProvider({
    fetch: r.fetchImpl,
    baseUrl: "https://mb.test/ws/2",
    minTimeMs: 0,
    version: "0.1.11",
    ...extra,
  });
  return { provider, calls: r.calls };
}
