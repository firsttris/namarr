import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { Button, ErrorNote, Panel } from "~/components/ui";
import { getConnections, getConnectorState, removeConnection, saveConnectorSwitch } from "~/functions/oauth.functions";
import { ago } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import * as m from "~/paraglide/messages";

const STATE = ["connector-state"];
const CONNECTIONS = ["connector-connections"];

/**
 * Settings → API access: the switch for chat programs that sign in (OAuth), the address to enter there and who is
 * connected. Saves at once. Not shown where there is no such sign-in (desktop app, NAMARR_MCP=off).
 */
export function ClaudeConnector({ onShowAddress }: { onShowAddress: () => void }) {
  const qc = useQueryClient();
  const [confirm, confirmDialog] = useConfirm();
  const [copied, setCopied] = useState<string>();
  const state = useQuery({ queryKey: STATE, queryFn: () => getConnectorState() });
  const connections = useQuery({ queryKey: CONNECTIONS, queryFn: () => getConnections() });
  const refresh = () => Promise.all([STATE, CONNECTIONS].map((queryKey) => qc.invalidateQueries({ queryKey })));
  const toggle = useMutation({ mutationFn: (enabled: boolean) => saveConnectorSwitch({ data: { enabled } }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: number) => removeConnection({ data: { id } }), onSuccess: refresh });

  if (!state.data) return <ErrorNote error={state.error} />;
  const { enabled, problem, url } = state.data;
  if (problem === "desktop" || problem === "mcpOff") return null;
  const list = connections.data ?? [];

  return (
    <Panel className="flex flex-col gap-4 p-5">
      <h2 className="m-0 text-base font-semibold">{m.connector_title()}</h2>
      <p className="m-0 text-[13px] text-muted">{m.connector_intro()}</p>
      <label className="flex min-h-9 items-center gap-2 text-[13px] text-soft pointer-coarse:min-h-11">
        <input
          type="checkbox"
          className="h-4 w-4 flex-shrink-0"
          checked={toggle.isPending ? toggle.variables : enabled}
          disabled={toggle.isPending}
          onChange={async (e) => {
            const on = e.target.checked;
            if (!on && list.length) {
              const ok = await confirm({ title: m.connector_offTitle(), body: m.connector_offBody(), confirm: m.connector_off() });
              if (ok === null) return;
            }
            toggle.mutate(on);
          }}
        />
        {m.connector_switch()}
      </label>
      {enabled && problem === "noAddress" && (
        <p className="m-0 rounded-[10px] border border-btn-line bg-panel-2 px-4 py-3 text-[13px] text-muted">
          {m.connector_needsAddress()}{" "}
          <a
            href="/settings?tab=notifications"
            className="inline-flex items-center font-semibold pointer-coarse:min-h-11"
            onClick={(e) => {
              e.preventDefault();
              onShowAddress();
            }}
          >
            {m.connector_toAddress()}
          </a>
        </p>
      )}
      {enabled && url && (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-[13px]">{m.connector_add()}</p>
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line-2 bg-panel-2 p-3">
            <code className="min-w-0 select-all font-mono text-[13px] text-strong [overflow-wrap:anywhere]">{url}</code>
            {/* Browsers have it only over https and on localhost; without it the address is selected by a click */}
            {navigator.clipboard && (
              <Button
                size="sm"
                onClick={() =>
                  navigator.clipboard.writeText(url).then(
                    () => setCopied(url),
                    () => {},
                  )
                }
              >
                {copied === url ? m.common_copied() : m.common_copy()}
              </Button>
            )}
          </div>
        </div>
      )}
      {list.length > 0 && (
        <ul className="m-0 flex list-none flex-col p-0">
          {list.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-0 border-b border-solid border-row py-2">
              <span className="min-w-0 flex-grow basis-40 text-sm [overflow-wrap:anywhere]">{c.name}</span>
              <span className="text-xs text-muted">
                {m.connector_since({ date: new Date(c.connectedAt).toLocaleDateString(localeOf()) })}
              </span>
              <span className="text-xs text-muted">
                {c.lastUsedAt ? m.settings_apiLastUsed({ ago: ago(c.lastUsedAt) }) : m.settings_apiNeverUsed()}
              </span>
              <Button
                size="sm"
                className="ml-auto"
                aria-label={m.connector_disconnectName({ name: c.name })}
                disabled={remove.isPending}
                onClick={async () => {
                  const ok = await confirm({
                    title: m.connector_disconnectTitle({ name: c.name }),
                    body: m.connector_disconnectBody(),
                    confirm: m.connector_disconnect(),
                  });
                  if (ok !== null) remove.mutate(c.id);
                }}
              >
                {m.connector_disconnect()}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorNote error={connections.error ?? toggle.error ?? remove.error} />
      {confirmDialog}
    </Panel>
  );
}
