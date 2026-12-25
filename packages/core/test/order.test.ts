import { expect, it } from "vitest";
import { orderMoves } from "../src/index.ts";

const run = (moves: [string, string][]) => orderMoves(moves, ([from, to]) => [{ from, to }]).map((m) => m[0]);

it("verschobene Nummern: zuerst die Datei, deren Name gebraucht wird", () => {
  expect(run([["1", "2"], ["2", "3"], ["3", "4"]])).toEqual(["3", "2", "1"]); // biome-ignore format: a table
  expect(run([["3", "2"], ["2", "1"], ["9", "8"]])).toEqual(["2", "3", "9"]); // biome-ignore format: a table
});

it("im Kreis: jede Datei kommt genau einmal", () => {
  expect(run([["0", "1"], ["1", "2"], ["2", "1"], ["7", "8"]]).sort()).toEqual(["0", "1", "2", "7"]); // biome-ignore format: a table
});

it("Groß und klein ist derselbe Name, wie auf vielen Laufwerken", () => {
  expect(run([["E01", "e02"], ["E02", "e03"]])).toEqual(["E02", "E01"]); // biome-ignore format: a table
});

it("eine lange Kette geht ohne Rekursion", () => {
  const chain = Array.from({ length: 50_000 }, (_, i): [string, string] => [String(i), String(i + 1)]);
  expect(run(chain)[0]).toBe("49999");
});
