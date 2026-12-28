import type { Settings } from "@namarr/db/types";
import { useMutation } from "@tanstack/react-query";
import { testSubtitlesFn } from "~/functions/library.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import { SUBTITLE_LANGUAGES, subtitleLanguageOf } from "~/lib/subtitle-languages";
import * as m from "~/paraglide/messages";
import { Button, cx, Field, inputClass } from "./ui";

type Value = Settings["subtitles"];
type Props = { value: Value; titleLanguage: string; onChange: (value: Value) => void };

/** Account and languages for OpenSubtitles, with a button that signs in with them. */
export function SubtitleSettings({ value, titleLanguage, onChange }: Props) {
  const localize = useLocalize();
  const names = new Intl.DisplayNames(localeOf(), { type: "language" });
  // One that is not on the list (chosen by an earlier version) can be seen and taken off
  const languages = [...new Set([...SUBTITLE_LANGUAGES, ...value.languages])]
    .map((id) => ({ id, name: names.of(id) ?? id }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const test = useMutation({
    mutationFn: () => testSubtitlesFn({ data: value }).catch((e: Error) => ({ ok: false as const, reason: e.message })),
  });
  const set = (patch: Partial<Value>) => {
    test.reset();
    onChange({ ...value, ...patch });
  };
  const field = (id: string, label: string, key: "apiKey" | "user" | "password", hint?: string) => (
    <Field label={label} htmlFor={id} hint={hint}>
      <input
        id={id}
        type={key === "user" ? "text" : "password"}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        required={value.enabled || (key === "apiKey" && value.identify)}
        className={inputClass}
        value={value[key]}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </Field>
  );
  const name = m.providers_opensubtitles();
  const result = test.data;
  return (
    <>
      <p className="m-0 text-[13px] text-muted">{m.subtitles_intro()}</p>
      <label className="flex w-fit items-center gap-2 text-sm text-soft">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(e) =>
            set({ enabled: e.target.checked, ...(value.languages.length ? {} : { languages: [subtitleLanguageOf(titleLanguage)] }) })
          }
        />
        {m.subtitles_enable()}
      </label>
      <div>
        <label className="flex w-fit items-center gap-2 text-sm text-soft">
          <input
            type="checkbox"
            checked={value.adjust ?? false}
            aria-describedby="s-subtitle-adjust"
            onChange={(e) => set({ adjust: e.target.checked })}
          />
          {m.subtitles_adjust()}
        </label>
        <p id="s-subtitle-adjust" className="m-0 mt-1 text-[13px] text-muted">
          {m.subtitles_adjustHint()}
        </p>
      </div>
      <div>
        <label className="flex w-fit items-center gap-2 text-sm text-soft">
          <input
            type="checkbox"
            checked={value.identify ?? false}
            aria-describedby="s-subtitle-identify"
            onChange={(e) => set({ identify: e.target.checked })}
          />
          {m.subtitles_identify()}
        </label>
        <p id="s-subtitle-identify" className="m-0 mt-1 text-[13px] text-muted">
          {m.subtitles_identifyHint()}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {field("s-subtitle-key", m.subtitles_apiKey(), "apiKey")}
        {field("s-subtitle-user", m.subtitles_user(), "user", m.subtitles_userHint())}
        {field("s-subtitle-password", m.subtitles_password(), "password")}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          onClick={() => test.mutate()}
          disabled={!value.apiKey || !value.user || !value.password || test.isPending}
          aria-label={m.settings_testSourceOf({ name })}
        >
          {m.settings_testSource()}
        </Button>
        <span
          role="status"
          className={cx("min-w-0 text-[13px]", test.isPending || !result ? "text-muted" : result.ok ? "text-ok" : "text-danger")}
        >
          {test.isPending
            ? m.settings_testRunning({ name })
            : result &&
              (!result.ok
                ? localize(result.reason)
                : result.downloads === undefined
                  ? m.subtitles_testOk()
                  : m.subtitles_testDownloads({ n: result.downloads }))}
        </span>
      </div>
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="mb-2 p-0 text-[13px] font-medium text-soft">{m.subtitles_languages()}</legend>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3 lg:grid-cols-5">
          {languages.map(({ id, name }) => (
            <label key={id} className="flex min-h-8 items-center gap-2 text-[13px] text-soft pointer-coarse:min-h-11">
              <input
                type="checkbox"
                checked={value.languages.includes(id)}
                onChange={(e) => set({ languages: e.target.checked ? [...value.languages, id] : value.languages.filter((l) => l !== id) })}
              />
              {name}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}
