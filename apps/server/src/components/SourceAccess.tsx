import type { SeriesProvider } from "@namarr/db/types";
import { useMutation } from "@tanstack/react-query";
import { testSourceFn } from "~/functions/library.functions";
import { pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import * as m from "~/paraglide/messages";
import { Button, cx, Field, inputClass } from "./ui";

/** What the user typed; empty fields keep what is stored. */
export type Access = { tmdbApiKey: string; tvdbApiKey: string; tvdbPin: string; anidbClient: string; anidbClientVersion: string };
/** What the server has stored, masked. */
export type StoredAccess = {
  tmdbApiKey?: string;
  hasTmdbKey: boolean;
  tvdbApiKey?: string;
  hasTvdbKey: boolean;
  tvdbPin?: string;
  demo: boolean;
};

type Props = { source: SeriesProvider; access: Access; stored: StoredAccess; onChange: (patch: Partial<Access>) => void };

/** The access fields of one metadata source, with a button that asks the source with them. */
export function SourceAccess({ source, access, stored, onChange }: Props) {
  const localize = useLocalize();
  const name = pickMsg(msgGroup.providers, source);
  const test = useMutation({
    mutationFn: () => testSourceFn({ data: { source, ...access } }).catch((e: Error) => ({ ok: false as const, reason: e.message })),
  });
  const set = (patch: Partial<Access>) => {
    test.reset();
    onChange(patch);
  };
  const secret = (id: string, label: string, key: "tmdbApiKey" | "tvdbApiKey" | "tvdbPin", hint?: string) => (
    <Field label={label} htmlFor={id} hint={hint}>
      <input
        id={id}
        type="password"
        autoComplete="off"
        className={inputClass}
        value={access[key]}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </Field>
  );
  const storedHint = (masked?: string) => m.settings_keyStored({ masked: masked ?? "" });
  const ready = {
    tmdb: Boolean(access.tmdbApiKey) || stored.hasTmdbKey || stored.demo,
    tvdb: Boolean(access.tvdbApiKey) || stored.hasTvdbKey,
    tvmaze: true,
    anidb: Boolean(access.anidbClient),
  }[source];

  return (
    <div role="group" aria-label={name} className="flex flex-col gap-3 rounded-[10px] border border-line-2 bg-panel-2 p-3.5">
      {source === "tmdb" &&
        secret(
          "s-key",
          m.settings_tmdbKey(),
          "tmdbApiKey",
          stored.hasTmdbKey ? storedHint(stored.tmdbApiKey) : stored.demo ? m.settings_keyDemo() : m.settings_keyHelp(),
        )}
      {source === "tvdb" && (
        <div className="grid gap-4 sm:grid-cols-2">
          {secret("s-tvdb", m.settings_tvdbKey(), "tvdbApiKey", stored.hasTvdbKey ? storedHint(stored.tvdbApiKey) : m.settings_tvdbHelp())}
          {secret("s-tvdb-pin", m.settings_tvdbPin(), "tvdbPin", stored.tvdbPin ? storedHint(stored.tvdbPin) : undefined)}
        </div>
      )}
      {source === "tvmaze" && <p className="m-0 text-[13px] text-muted">{m.settings_noKeyNeeded({ name })}</p>}
      {source === "anidb" && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={m.settings_anidbClient()} htmlFor="s-anidb" hint={m.settings_anidbHelp()}>
            <input
              id="s-anidb"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className={inputClass}
              value={access.anidbClient}
              onChange={(e) => set({ anidbClient: e.target.value })}
            />
          </Field>
          <Field label={m.settings_anidbClientVersion()} htmlFor="s-anidb-ver" hint={m.settings_anidbVersionHelp()}>
            <input
              id="s-anidb-ver"
              inputMode="numeric"
              autoComplete="off"
              className={inputClass}
              value={access.anidbClientVersion}
              onChange={(e) => set({ anidbClientVersion: e.target.value })}
            />
          </Field>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" onClick={() => test.mutate()} disabled={!ready || test.isPending} aria-label={m.settings_testSourceOf({ name })}>
          {m.settings_testSource()}
        </Button>
        <span
          role="status"
          className={cx("min-w-0 text-[13px]", test.isPending || !test.data ? "text-muted" : test.data.ok ? "text-ok" : "text-danger")}
        >
          {test.isPending
            ? m.settings_testRunning({ name })
            : test.data && (test.data.ok ? m.settings_testOk({ name }) : localize(test.data.reason))}
        </span>
      </div>
    </div>
  );
}
