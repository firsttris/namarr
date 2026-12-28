import { expect, it } from "vitest";
import { judgeContent, type Trace } from "../src/content/judge.ts";

const says = (kind: Trace["kind"]): Trace => ({ kind, claim: { title: "t", episodes: ["1x1"] }, source: kind });
const judge = (traces: Trace[]) =>
  judgeContent([{ id: 1, present: { title: "t", episodes: ["1x1", "1x2"] }, variant: "|", checked: true, traces }], {
    title: "t",
    order: ["1x1", "1x2", "1x3"],
  })[0];

it("Doppelfolge ohne Laufzeit, beide Spuren nennen eine Folge: nicht zu sagen, in welcher Reihenfolge sie auch kommen", () => {
  expect(judge([says("inner"), says("hash")])).toMatchObject({ why: "double", ticked: false });
  expect(judge([says("hash"), says("inner")])).toMatchObject({ why: "double", ticked: false });
});
