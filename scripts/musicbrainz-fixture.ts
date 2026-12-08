/**
 * Records MusicBrainz responses as test fixtures (the tests themselves never go online):
 *
 *   bun scripts/musicbrainz-fixture.ts search "release:\"The Wall\" AND artist:\"Pink Floyd\"" > search.json
 *   bun scripts/musicbrainz-fixture.ts release <mbid> > release.json
 *   bun scripts/musicbrainz-fixture.ts recording "recording:\"Come Together\" AND artist:\"The Beatles\"" > recording.json
 *
 * One request at a time, a second apart, with namarr's User-Agent, like the provider does.
 */
const [command, arg] = process.argv.slice(2);
const BASE = "https://musicbrainz.org/ws/2";
const AGENT = "namarr-fixture-recorder/0.1 ( https://github.com/firsttris/namarr )";

const url =
  command === "search"
    ? `${BASE}/release?query=${encodeURIComponent(arg ?? "")}&fmt=json&limit=25`
    : command === "recording"
      ? `${BASE}/recording?query=${encodeURIComponent(arg ?? "")}&fmt=json&limit=10`
      : command === "release"
        ? `${BASE}/release/${arg}?inc=artist-credits+recordings+release-groups&fmt=json`
        : undefined;
if (!url) {
  console.error("usage: musicbrainz-fixture.ts search <lucene query> | recording <lucene query> | release <mbid>");
  process.exit(2);
}

for (let attempt = 1; attempt <= 8; attempt++) {
  const res = await fetch(url, { headers: { "user-agent": AGENT, accept: "application/json" } });
  const text = await res.text();
  if (res.ok) {
    console.log(JSON.stringify(JSON.parse(text), null, 2));
    process.exit(0);
  }
  console.error(`attempt ${attempt}: HTTP ${res.status} ${text.slice(0, 80)}`);
  await new Promise((r) => setTimeout(r, 2000 * attempt));
}
process.exit(1);
