import type { Rule } from "@namarr/core/rules";
import { withIds, withoutIds } from "./rule-list";

/** File format for sharing a rule: YAML, without the UI's ids. Unchanged since it was called a rule set. */
export async function exportRules(rules: Rule[]): Promise<string> {
  // Loaded on use: YAML and zod are bigger than the rest of the page
  const { stringify: toYaml } = await import("yaml");
  return toYaml({ namarr: "rules/1", rules: withoutIds(rules) });
}

/** Accepts the export format or a bare list; YAML is a superset of JSON, so JSON works too. */
export async function importRules(text: string): Promise<Rule[]> {
  const [{ parse: parseYaml }, { rulesSchema }] = await Promise.all([import("yaml"), import("./schemas")]);
  const data = parseYaml(text) as unknown;
  const list = Array.isArray(data) ? data : (data as { rules?: unknown })?.rules;
  const parsed = rulesSchema.safeParse(list);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "invalid");
  return withIds(parsed.data as Rule[]);
}

export async function downloadRules(rules: Rule[]): Promise<void> {
  const url = URL.createObjectURL(new Blob([await exportRules(rules)], { type: "application/yaml" }));
  Object.assign(document.createElement("a"), { href: url, download: "namarr-rules.yaml" }).click();
  URL.revokeObjectURL(url);
}
