import { describe, expect, it } from "vitest";
import { applyRules, isRunawayPattern, type Rule, RuleError } from "../src/rules/index.ts";

const replace = (find: string): Rule => ({ type: "replace", find, replace: "", regex: true });

describe("Regeln: ein Suchmuster, das nicht fertig wird", () => {
  it.each(["(a+)+$", "(a*)*b", "(.*)*x", "([a-z]+)*!", "(\\w+\\s?)+$", "((ab)*)+", "(?:\\d+)+x", "(a|a)*b"])("lehnt %s ab", (find) => {
    expect(isRunawayPattern(find)).toBe(true);
    const started = performance.now();
    expect(() => applyRules([{ path: `/${"a".repeat(60)}!.jpg` }], [replace(find)])).toThrow(RuleError);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it.each(["\\d+", "(\\d+_)+x", "(ab|cd)*", "IMG_(\\d{8})", "[(a+)+]", "(a+b)+", "^(.+) - (.+)$", "(S\\d+)?E\\d+", "\\(a+\\)+"])(
    "nimmt %s an",
    (find) => {
      expect(isRunawayPattern(find)).toBe(false);
    },
  );

  it("auch beim Abschneiden", () => {
    expect(() => applyRules([{ path: "/a.jpg" }], [{ type: "cutAfter", pattern: "(a+)+", regex: true }])).toThrow(/rules_error_slowRegex/);
  });
});
