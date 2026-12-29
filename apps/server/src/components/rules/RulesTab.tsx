import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { handOver } from "~/lib/rename-memory";
import { importRules } from "~/lib/rule-file";
import type { NamedRule } from "~/lib/rule-list";
import * as m from "~/paraglide/messages";
import { LinkButton } from "../rename/ui";
import { ErrorNote, Panel } from "../ui";
import { EXAMPLES, stepsOf } from "./preview";
import { RuleList } from "./RuleList";
import { useRules } from "./useRules";

/** What a rule makes of an example file, for the list. */
export const exampleOf = (rule: NamedRule) => {
  const sample = EXAMPLES.find((s) => (stepsOf([s], rule.steps).names?.at(-1)?.[0] ?? s.path.slice(1)) !== s.path.slice(1)) ?? EXAMPLES[0]!;
  const names = stepsOf([sample], rule.steps).names;
  return names ? `${names[0]![0]} → ${names.at(-1)![0]}` : "";
};

/** The tab "Regeln" under Formats: every rule, to open, import or start a new one. */
export function RulesTab() {
  const { list, loaded } = useRules();
  const navigate = useNavigate();
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<Error>();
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
