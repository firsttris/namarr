import { useNavigate } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { handOver } from "~/lib/rename-memory";
import { importRules } from "~/lib/rule-file";
import type { NamedRule } from "~/lib/rule-list";
import * as m from "~/paraglide/messages";
import { LinkButton } from "../rename/ui";
import { ErrorNote, Panel } from "../ui";
import { EXAMPLES, useRuleRuns } from "./preview";
import { RuleList } from "./RuleList";
import { useRules } from "./useRules";

/** The tab "Regeln" under Formats: every rule, to open, import or start a new one. */
export function RulesTab() {
  const { list, loaded } = useRules();
  const navigate = useNavigate();
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<Error>();
  // Each rule on every example; the list shows the first one it changes
  const jobs = useMemo(() => list.map((r) => ({ key: r.id, samples: EXAMPLES, steps: r.steps })), [list]);
  const runs = useRuleRuns(jobs);
  const exampleOf = (rule: NamedRule) => {
    const run = runs.get(rule.id);
    if (run?.slow) return m.rules_tooSlow();
    const names = run?.names;
    if (!names) return "";
    const i = Math.max(
      0,
      names[0]!.findIndex((name, i) => names.at(-1)![i] !== name),
    );
    return `${names[0]![i]} → ${names.at(-1)![i]}`;
  };
  const upload = async (chosen: File | undefined) => {
    if (!chosen) return;
    try {
      handOver({ name: chosen.name.replace(/\.(ya?ml|json)$/i, ""), steps: await importRules(await chosen.text()) });
      await navigate({ to: "/formats/rule", search: { imported: true } });
    } catch (e) {
      setError(new Error(m.rules_importError({ error: (e as Error).message })));
    }
  };
  return (
    <>
      <p className="m-0 text-[13px] text-muted">{m.rules_tabHint()}</p>
      <ErrorNote error={error} />
      {loaded && (
        <Panel aria-label={m.rules_title()} className="overflow-hidden">
          <RuleList
            list={list}
            preview={exampleOf}
            onOpen={(rule) => void navigate({ to: "/formats/rule", search: { id: rule.id } })}
            onNew={() => void navigate({ to: "/formats/rule", search: {} })}
            actions={
              <>
                <LinkButton className="px-2" onClick={() => file.current?.click()}>
                  {m.rules_importRules()}
                </LinkButton>
                <input
                  ref={file}
                  type="file"
                  accept=".yaml,.yml,.json"
                  aria-label={m.rules_importRules()}
                  className="hidden"
                  onChange={(e) => {
                    void upload(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </>
            }
          />
        </Panel>
      )}
    </>
  );
}
