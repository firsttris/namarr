import { Database } from "bun:sqlite";
import * as path from "node:path";
import type { Page } from "@playwright/test";
import { shotsConfig } from "./screenshots-setup";

/**
 * Posters for the films and series of the README pictures. The demo catalog has none, and real ones belong
 * to the studios: these are drawn here, plain shapes that take nothing from the real posters.
 */
const svg = (from: string, to: string, shapes: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="684" height="1026" viewBox="0 0 200 300">
<defs><linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
<rect width="200" height="300" fill="url(#g)"/>${shapes}</svg>`;

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** By title and year, as the demo catalog has them */
const POSTERS: Record<string, string> = {
  // Waves under a low sun
  "Das Boot (1981)": svg(
    "#8fc7c4",
    "#12333f",
    `<circle cx="138" cy="112" r="30" fill="#f3e3b5"/>${range(5)
      .map((i) => {
        const y = 150 + i * 30;
        const x = i % 2 ? -50 : 0;
        return `<path d="M${x} ${y}q25-16 50 0t50 0 50 0 50 0 50 0V300H${x}Z" fill="#0d2c3a" fill-opacity="${0.3 + i * 0.12}"/>`;
      })
      .join("")}`,
  ),
  // Trunks in the mist
  "Dark (2017)": svg(
    "#d9b36c",
    "#2b2118",
    `<circle cx="100" cy="120" r="46" fill="#f4dca0" fill-opacity=".55"/>${[12, 42, 66, 128, 152, 184]
      .map((x, i) => `<rect x="${x - 5}" width="${7 + (i % 3) * 4}" height="300" fill="#1b140e" fill-opacity="${0.55 + (i % 2) * 0.3}"/>`)
      .join("")}`,
  ),
  // Dunes and a moon
  "Dune (2021)": svg(
    "#f6c983",
    "#a2482a",
    `<circle cx="62" cy="78" r="24" fill="#fdebc8"/>
<path d="M0 190q70-50 130-10t70 0V300H0Z" fill="#c96f3b"/><path d="M0 240q50-10 100-40t100 20V300H0Z" fill="#8f3f27"/><path d="M0 270q80 20 200-30V300H0Z" fill="#5a2419"/>`,
  ),
  "Dune: Part Two (2024)": svg(
    "#f0a26b",
    "#5b1f2a",
    `<circle cx="128" cy="84" r="34" fill="#fde0bd"/><circle cx="76" cy="52" r="11" fill="#fde0bd" fill-opacity=".7"/>
<path d="M0 210q60 10 110-30t90 10V300H0Z" fill="#a8452f"/><path d="M0 250q90-50 200 10V300H0Z" fill="#4a1722"/>`,
  ),
  // Hills and falling stars
  "Frieren (2023)": svg(
    "#39508f",
    "#b9a6dc",
    `${range(4)
      .map(
        (i) =>
          `<path d="M${50 + i * 42} ${34 + ((i * 37) % 60)}l-34 34" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-opacity=".8"/>`,
      )
      .join("")}
${range(14)
  .map((i) => `<circle cx="${(i * 61 + 17) % 200}" cy="${(i * 43 + 11) % 150}" r="${1 + (i % 3) * 0.5}" fill="#fff"/>`)
  .join("")}
<path d="M0 220q60-50 120-10t80-10V300H0Z" fill="#5d8f78"/><path d="M0 260q80-40 200 0V300H0Z" fill="#2f5b50"/>`,
  ),
  // Rings that lead inwards
  "The Matrix (1999)": svg(
    "#1d3d5c",
    "#0a1420",
    range(6)
      .map(
        (i) =>
          `<rect x="${20 + i * 14}" y="${70 + i * 14}" width="${160 - i * 28}" height="${160 - i * 28}" rx="6" fill="none" stroke="#7fc4f0" stroke-width="3" stroke-opacity="${0.25 + i * 0.14}" transform="rotate(${i * 9} 100 150)"/>`,
      )
      .join(""),
  ),
  // Sheets of paper
  "The Office (2001)": svg(
    "#e8d9bd",
    "#a98e63",
    range(4)
      .map(
        (i) =>
          `<rect x="${44 + i * 10}" y="${62 + i * 26}" width="92" height="118" rx="3" fill="#fffaf0" stroke="#7b6544" stroke-width="1.5" transform="rotate(${i * 7 - 12} 100 150)"/>`,
      )
      .join(""),
  ),
  "The Office (2005)": svg(
    "#a9cfe3",
    "#3c6a86",
    range(12)
      .map(
        (i) =>
          `<rect x="${32 + (i % 3) * 48}" y="${52 + Math.floor(i / 3) * 50}" width="40" height="40" rx="4" fill="${i === 7 ? "#f6c667" : "#f4fafd"}" fill-opacity="${i === 7 ? 1 : 0.75}"/>`,
      )
      .join(""),
  ),
  // One half above, one below
  "Severance (2022)": svg(
    "#cfe6df",
    "#5f9d93",
    `<path d="M40 142a60 60 0 0 1 120 0Z" fill="#1d4b4a"/><path d="M52 158a60 60 0 0 0 120 0Z" fill="#f4fbf8"/>`,
  ),
};

const HOST = "https://posters.example/";
const urlOf = (name: string) => `${HOST}${encodeURIComponent(name)}.svg`;

/** The browser gets the drawn posters; nothing goes out to the network. */
export const servePosters = (page: Page) =>
  page.route(`${HOST}**`, (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.slice(1, -".svg".length));
    return route.fulfill({ contentType: "image/svg+xml", body: POSTERS[name] });
  });

/** Writes the addresses where a real source's would be: into the matches of the jobs and the titles of the library. */
export function setPosters() {
  const db = new Database(path.join(shotsConfig, "namarr.sqlite"));
  db.run("PRAGMA busy_timeout = 5000");
  for (const name of Object.keys(POSTERS)) {
    const [, title, year] = /^(.+) \((\d+)\)$/.exec(name)!;
    db.query("UPDATE library_titles SET poster = ? WHERE title = ? AND year = ?").run(urlOf(name), title!, Number(year));
    db.query(
      `UPDATE job_items SET match_json = json_set(match_json, '$.best.poster', ?)
       WHERE match_json ->> '$.best.title' = ? AND match_json ->> '$.best.year' = ?`,
    ).run(urlOf(name), title!, Number(year));
  }
  db.close();
}
