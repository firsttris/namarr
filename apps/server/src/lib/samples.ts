// Example files for the format editor, without a job.

export const SAMPLE_EPISODE = {
  original: "Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv",
  parsed: {
    kind: { value: "episode" as const, confidence: 0.95 },
    title: "Severance",
    season: 2,
    episodes: [1],
    release: { resolution: "1080p", videoCodec: "H.264", group: "GRP", languages: ["de", "en"] },
  },
  match: {
    best: {
      provider: "tmdb",
      id: "95396",
      kind: "series" as const,
      title: "Severance",
      year: 2022,
      details: { genres: ["Drama", "Mystery"], network: "Apple TV+" },
    },
    episodes: [{ season: 2, episode: 1, title: "Hallo, Frau Cobel" }],
    alternatives: [],
    confidence: 0.97,
    reasons: [],
  },
};

export const SAMPLE_MOVIE = {
  original: "Blade.Runner.1982.Final.Cut.German.DL.1080p.BluRay.mkv",
  parsed: {
    kind: { value: "movie" as const, confidence: 0.85 },
    title: "Blade Runner",
    year: 1982,
    episodes: [],
    edition: "Final Cut",
    release: { resolution: "1080p", source: "BluRay", languages: ["de", "en"] },
  },
  match: {
    best: {
      provider: "tmdb",
      id: "78",
      kind: "movie" as const,
      title: "Blade Runner",
      year: 1982,
      details: {
        collection: "Blade Runner Filmreihe",
        genres: ["Science Fiction", "Drama"],
        directors: ["Ridley Scott"],
        certification: "16",
      },
    },
    episodes: [],
    alternatives: [],
    confidence: 0.95,
    reasons: [],
  },
};

export const SAMPLE_ALBUM = {
  original: "03 - Midnight Drive.flac",
  parsed: {
    kind: { value: "track" as const, confidence: 0.9 },
    title: "Midnight Drive",
    episodes: [],
    release: { languages: [] },
    music: {
      folder: "The Sample Band - First Light (2019)",
      tags: { album: "First Light", artist: "The Sample Band", title: "Midnight Drive", track: 3, disc: 1 },
      names: {},
    },
  },
  match: {
    best: {
      provider: "musicbrainz",
      id: "5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01",
      kind: "album" as const,
      title: "First Light",
      year: 2019,
      artist: "The Sample Band",
      discCount: 2,
    },
    episodes: [],
    alternatives: [],
    confidence: 0.97,
    reasons: [],
    track: { position: 3, disc: 1, title: "Midnight Drive" },
  },
};
