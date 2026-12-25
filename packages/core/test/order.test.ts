import { expect, it } from "vitest";
import { orderMoves } from "../src/index.ts";

const run = (moves: [string, string][]) => {
  const { ordered, stuck } = orderMoves(moves, ([from, to]) => [{ from, to }]);
  return { order: ordered.map((m) => m[0]), stuck: [...stuck].map((m) => m[0]).sort() };
};

it("verschobene Nummern: zuerst die Datei, deren Name gebraucht wird", () => {
  expect(run([["1", "2"], ["2", "3"], ["3", "4"]])).toEqual({ order: ["3", "2", "1"], stuck: [] }); // biome-ignore format: a table
  expect(run([["3", "2"], ["2", "1"], ["9", "8"]])).toEqual({ order: ["2", "3", "9"], stuck: [] }); // biome-ignore format: a table
});

it("im Kreis getauschte Namen und was dahinter hängt gelten als unlösbar, der Rest nicht", () => {
  expect(run([["0", "1"], ["1", "2"], ["2", "1"], ["7", "8"]]).stuck).toEqual(["0", "1", "2"]); // biome-ignore format: a table
});

it("wer seinen Namen behält, steht niemandem im Weg; eine lange Kette geht ohne Rekursion", () => {
  expect(run([["1", "1"], ["2", "1"]]).stuck).toEqual([]); // biome-ignore format: a table
  const chain = Array.from({ length: 50_000 }, (_, i): [string, string] => [String(i), String(i + 1)]);
  expect(run(chain).order[0]).toBe("49999");
});
