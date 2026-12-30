import { useMutation, useQuery } from "@tanstack/react-query";
import { getAcoustIdFn, testAcoustIdFn } from "~/functions/library.functions";
import { useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";
import { Button, cx, Field, inputClass } from "./ui";

type Keys = { apiKey: string; userKey: string };
type Props = { value: Keys; hasKey: boolean; hasUserKey: boolean; onChange: (value: Keys) => void };

/** The two keys AcoustID needs, with a button that asks it with them, and whether fpcalc is there. */
export function AcoustIdSettings({ value, hasKey, hasUserKey, onChange }: Props) {
  const localize = useLocalize();
  const { data: tools } = useQuery({ queryKey: ["acoustid"], queryFn: () => getAcoustIdFn() });
  const test = useMutation({
    mutationFn: () => testAcoustIdFn({ data: value }).catch((e: Error) => ({ ok: false as const, reason: e.message })),
  });
  const name = m.providers_acoustid();
  const result = test.data;
  // "-" takes a stored one out
  const isThere = (typed: string, stored: boolean) => (typed.trim() ? typed.trim() !== "-" : stored);
  const hasApp = isThere(value.apiKey, hasKey);
  const hasUser = isThere(value.userKey, hasUserKey);
  const onlyOne = hasApp !== hasUser;
  const field = (id: string, label: string, key: keyof Keys, stored: boolean, link: string, href: string) => (
    <Field
      label={label}
      htmlFor={id}
      hint={
        <>
          {stored && `${m.settings_omdbStored()} `}
          <a href={href} target="_blank" rel="noreferrer">
            {link}
          </a>
        </>
      }
    >
      <input
        id={id}
        type="password"
        autoComplete="off"
        className={inputClass}
        value={value[key]}
        onChange={(e) => {
          test.reset();
          onChange({ ...value, [key]: e.target.value });
        }}
      />
    </Field>
  );
  return (
    <div className="flex min-w-0 flex-col gap-3 border-t border-row pt-4">
      <h2 className="m-0 text-base font-semibold">{m.settings_acoustidTitle()}</h2>
      <p className="m-0 text-[13px] text-muted">{m.settings_acoustidIntro()}</p>
      {tools && !tools.fpcalc && (
        <p className={cx("m-0 text-[13px]", hasApp || hasUser ? "text-accent" : "text-muted")}>{m.settings_acoustidMissing()}</p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {field(
          "s-acoustid",
          m.settings_acoustidKey(),
          "apiKey",
          hasKey,
          m.settings_acoustidKeyLink(),
          "https://acoustid.org/new-application",
        )}
        {field(
          "s-acoustid-user",
          m.settings_acoustidUserKey(),
          "userKey",
          hasUserKey,
          m.settings_acoustidUserKeyLink(),
          "https://acoustid.org/api-key",
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          onClick={() => test.mutate()}
          disabled={!hasApp || !hasUser || test.isPending}
          aria-label={m.settings_testSourceOf({ name })}
        >
          {m.settings_testSource()}
        </Button>
        <span
          role="status"
          className={cx(
            "min-w-0 text-[13px]",
            onlyOne ? "text-accent" : test.isPending || !result ? "text-muted" : result.ok ? "text-ok" : "text-danger",
          )}
        >
          {onlyOne
            ? m.settings_acoustidBoth()
            : test.isPending
              ? m.settings_testRunning({ name })
              : result && (result.ok ? m.settings_testOk({ name }) : localize(result.reason))}
        </span>
      </div>
    </div>
  );
}
