import type { Nav } from "@speicherstadt/docs";

/**
 * The sidebar: file without .md, then its English and German name, also the title of a page without its own `title:`.
 * A new page in docs/ is added here.
 */
export const nav: Nav = [
  ["index", "Start", "Start"],
  ["overview", "Overview", "Übersicht"],
  ["installation", "Installation", "Installation"],
  ["nas", "On a NAS", "Auf einem NAS"],
  ["workbench", "Rename", "Umbenennen"],
  ["automation", "Automation", "Automatik"],
  ["library", "Library", "Mediathek"],
  ["metadata", "Metadata sources", "Metadatenquellen"],
  ["development", "Development", "Entwicklung"],
  ["contributing", "Contributing", "Mitwirken"],
];
