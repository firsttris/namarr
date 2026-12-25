import { useQuery } from "@tanstack/react-query";
import { getUnpacker } from "~/functions/jobs.functions";
import * as m from "~/paraglide/messages";

/** "Unpack archives", with the reason next to it when 7-Zip is missing or cannot read RAR. */
export function UnpackSwitch({ id, checked, onChange }: { id: string; checked: boolean; onChange: (on: boolean) => void }) {
  const { data: tool } = useQuery({ queryKey: ["unpacker"], queryFn: () => getUnpacker(), staleTime: 60_000 });
  const missing = tool === "missing";
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label className="flex min-h-9 items-center gap-2 text-[13px] text-soft">
        {/* One that is on can always be turned off */}
        <input
          type="checkbox"
          checked={checked}
          disabled={missing && !checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby={`${id}-hint`}
        />
        {m.watch_unpack()}
      </label>
      <div id={`${id}-hint`} className="text-xs text-dim">
        {missing ? m.unpack_error_noTool() : tool === "noRar" ? m.unpack_error_noRar() : m.watch_unpackHint()}
      </div>
    </div>
  );
}
