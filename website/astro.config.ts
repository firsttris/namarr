// docs/ as a website at https://firsttris.github.io/namarr/; most of it comes from @speicherstadt/docs
// (Speicherstadt/bausteine). .github/workflows/docs.yml publishes it.
import { docsConfig } from "@speicherstadt/docs";
import { defineConfig } from "astro/config";
import { footer } from "./src/footer.ts";
import { icons } from "./src/icons.ts";
import { nav } from "./src/nav.ts";
import { DESCRIPTION, LANGUAGES, REPO, SITE, structuredData } from "./src/site.ts";

export default defineConfig(
  docsConfig({
    site: SITE,
    title: "namarr",
    description: DESCRIPTION,
    languages: LANGUAGES,
    // The amber of the app icon; darker on white, where it has to be readable as text
    accent: { light: "#995a14", dark: "#f0a14a" },
    repo: REPO,
    nav,
    icons,
    footer,
    files: ["*.png", "assets/icon.svg"],
    pictures: ["screenshot-*.png", "banner*.png"],
    previewImage: "social-preview.png",
    structuredData,
    starlight: { logo: { src: "../docs/assets/icon.svg" }, customCss: ["./src/styles/start.css"] },
  }),
);
