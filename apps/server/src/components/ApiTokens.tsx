import type { TokenScope } from "@namarr/db";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { Button, ErrorNote, Field, inputClass, Select } from "~/components/ui";
import { addApiToken, getApiTokens, removeApiToken } from "~/functions/tokens.functions";
import { ago } from "~/lib/format";
import * as m from "~/paraglide/messages";

const KEY = ["api-tokens"];

/** Settings → API access: one token per program. A new token is on screen until the next one or until the page is left. */
export function ApiTokens() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<TokenScope>("jobs");
  const [copied, setCopied] = useState<number>();
  const [confirm, confirmDialog] = useConfirm();
  const tokens = useQuery({ queryKey: KEY, queryFn: () => getApiTokens() });
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const add = useMutation({
    mutationFn: () => addApiToken({ data: { name, scope } }),
    onSuccess: () => {
      setName("");
      return refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => removeApiToken({ data: { id } }),
    onSuccess: (_, id) => {
      // The token on screen is worth nothing any more
      if (add.data?.id === id) add.reset();
      return refresh();
    },
  });

  const scopeLabels = {
    jobs: m.settings_apiScopeJobs,
    lookup: m.settings_apiScopeLookup,
    library: m.settings_apiScopeLibrary,
    all: m.settings_apiScopeAll,
  };

  return (
    <>
      <h2 className="m-0 text-base font-semibold">{m.settings_api()}</h2>
      <p className="m-0 text-[13px] text-muted">{m.settings_apiHint()}</p>
      {tokens.data?.length === 0 && <p className="m-0 text-[13px] text-dim">{m.settings_apiNone()}</p>}
      {Boolean(tokens.data?.length) && (
        <ul className="m-0 flex list-none flex-col p-0">
          {tokens.data!.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-0 border-b border-solid border-row py-2">
              <span className="min-w-0 flex-grow basis-40 text-sm [overflow-wrap:anywhere]">{t.name}</span>
              <span className="text-xs text-muted">{scopeLabels[t.scope]()}</span>
              <span className="font-mono text-xs text-muted">{t.display}…</span>
              <span className="text-xs text-muted">
                {t.lastUsedAt ? m.settings_apiLastUsed({ ago: ago(t.lastUsedAt) }) : m.settings_apiNeverUsed()}
              </span>
              <Button
                size="sm"
                aria-label={m.folders_remove({ name: t.name })}
                disabled={remove.isPending}
                onClick={async () => {
                  const ok = await confirm({
                    title: m.settings_apiRemoveTitle({ name: t.name }),
                    body: m.settings_apiRemoveBody(),
                    confirm: m.common_remove(),
                  });
                  if (ok !== null) remove.mutate(t.id);
                }}
              >
                {m.common_remove()}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {add.data && (
        <div role="status" className="flex flex-col gap-2 rounded-lg border border-line-2 bg-panel-2 p-3">
          <div className="text-[13px]">{m.settings_apiCreated({ name: add.data.name })}</div>
          <div className="flex flex-wrap items-center gap-3">
            <code className="min-w-0 select-all font-mono text-[13px] text-strong [overflow-wrap:anywhere]">{add.data.token}</code>
            {/* Browsers have it only over https and on localhost; without it the token is selected by a click */}
            {navigator.clipboard && (
              <Button
                size="sm"
                onClick={() =>
                  navigator.clipboard.writeText(add.data.token).then(
                    () => setCopied(add.data.id),
                    () => {},
                  )
                }
              >
                {copied === add.data.id ? m.common_copied() : m.common_copy()}
              </Button>
            )}
          </div>
        </div>
      )}
      <form
        className="flex max-w-md flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <Field label={m.settings_apiName()} htmlFor="s-api-name">
          <input
            id="s-api-name"
            className={inputClass}
            autoComplete="off"
            maxLength={60}
            placeholder="qBittorrent"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </Field>
        <Field label={m.settings_apiScope()} htmlFor="s-api-scope" hint={m.settings_apiScopeHint()}>
          <Select id="s-api-scope" value={scope} onChange={(e) => setScope(e.target.value as TokenScope)}>
            <option value="jobs">{m.settings_apiScopeJobs()}</option>
            <option value="lookup">{m.settings_apiScopeLookup()}</option>
            <option value="library">{m.settings_apiScopeLibrary()}</option>
            <option value="all">{m.settings_apiScopeAll()}</option>
          </Select>
        </Field>
        <ErrorNote error={tokens.error ?? add.error ?? remove.error} />
        <div>
          <Button type="submit" variant="accent" disabled={add.isPending}>
            {m.settings_apiCreate()}
          </Button>
        </div>
      </form>
      {confirmDialog}
    </>
  );
}
