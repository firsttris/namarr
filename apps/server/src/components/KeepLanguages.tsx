import { localeOf } from "~/lib/i18n";
import * as m from "~/paraglide/messages";

/**
 * Every language the core turns a code into (`CODES`, a test compares), and Hindi. As the tracks of a file name them;
 * one without a region stands for all of them. A list here, since the core's table does not come to the browser.
 */
const LANGUAGES =
  "ar bg ca cs da de el en es et fa fi fr he hi hr hu id is it ja ko lt lv ms nl no pl pt ro ru sk sl sr sv th tr uk vi zh".split(" ");

/** The languages whose audio tracks are never suggested for removal. */
export function KeepLanguages({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
  const names = new Intl.DisplayNames(localeOf(), { type: "language" });
  // One that is not on the list can be seen and taken off
  const languages = [...new Set([...LANGUAGES, ...value])]
    .map((id) => ({ id, name: names.of(id) ?? id }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0" aria-describedby="s-keep-hint">
      <legend className="mb-2 p-0 text-[13px] font-medium text-soft">{m.settings_keepLanguages()}</legend>
      <p id="s-keep-hint" className="m-0 mb-3 text-[13px] text-muted">
        {m.settings_keepHint()}
      </p>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3 lg:grid-cols-5">
        {languages.map(({ id, name }) => (
          <label key={id} className="flex min-h-8 items-center gap-2 text-[13px] text-soft pointer-coarse:min-h-11">
            <input
              type="checkbox"
              checked={value.includes(id)}
              onChange={(e) => onChange(e.target.checked ? [...value, id] : value.filter((l) => l !== id))}
            />
            {name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
