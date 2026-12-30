import type { Footer } from "@speicherstadt/docs";
import { IMAGE, REPO } from "./site.ts";

export const footer: Footer = {
  claim: {
    en: "The self-hosted renamer for movies, series, anime and music.",
    de: "Der selbst gehostete Umbenenner für Filme, Serien, Anime und Musik.",
  },
  columns: [
    {
      title: { en: "Project", de: "Projekt" },
      links: [
        { label: { en: "Source code on GitHub", de: "Quellcode auf GitHub" }, href: REPO },
        { label: { en: "Image on Docker Hub", de: "Image auf Docker Hub" }, href: IMAGE },
      ],
    },
  ],
  legal: {
    text: {
      en: "License AGPL-3.0 · Metadata from TMDB, TheTVDB, TVmaze and AniDB.",
      de: "Lizenz AGPL-3.0 · Metadaten von TMDB, TheTVDB, TVmaze und AniDB.",
    },
    links: [],
    note: {
      en: "This project is not affiliated with any of them.",
      de: "Dieses Projekt steht mit keinem davon in Verbindung.",
    },
  },
};
