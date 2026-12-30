/** What several files of the website need: address, repository, languages, descriptions. */

export const SITE = "https://firsttris.github.io/namarr";
export const REPO = "https://github.com/firsttris/namarr";
export const IMAGE = "https://hub.docker.com/r/tristanteu/namarr";
export const DESCRIPTION =
  "The self-hosted renamer for movies, series, anime and music: FileBot-style media matching and ReNamer-style rules in one web UI. Every change starts as a preview and can be undone.";
const DESCRIPTION_DE =
  "Der selbst gehostete Umbenenner für Filme, Serien, Anime und Musik: Medienabgleich wie in FileBot und Regeln wie in ReNamer in einer Weboberfläche. Jede Änderung beginnt als Vorschau und lässt sich rückgängig machen.";
export const LANGUAGES = { en: "English", de: "Deutsch" };

const application = (home: string, lang: string, description: string) => ({
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "namarr",
  url: home,
  description,
  applicationCategory: "UtilitiesApplication",
  operatingSystem: "Linux, Docker, Podman",
  inLanguage: lang,
  isAccessibleForFree: true,
  license: "https://www.gnu.org/licenses/agpl-3.0.html",
  downloadUrl: IMAGE,
  installUrl: `${SITE}/installation.html`,
  offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" },
});

export const structuredData = {
  en: application(`${SITE}/`, "en", DESCRIPTION),
  de: application(`${SITE}/de/`, "de", DESCRIPTION_DE),
};
