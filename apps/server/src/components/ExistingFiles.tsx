import type { WatchFolder } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { countExisting, previewExisting } from "~/functions/library.functions";
import * as m from "~/paraglide/messages";
import { XIcon } from "./icons";
import { Button, ErrorNote, StatusNote } from "./ui";

const keyOf = (id?: number) => ["watchExisting", id];

/** How many files lay in a new watch folder already; 0 once the note about them was closed. */
export const useExisting = (id?: number) =>
  useQuery({
    queryKey: keyOf(id),
    queryFn: () => countExisting({ data: { id: id! } }),
    enabled: id !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
  });

type Props = { folder: Pick<WatchFolder, "id" | "name"> /** The preview is the next step here. */; primary?: boolean };

/** After a watch folder was created: what already lies there is left alone, unless the user wants a preview of it. */
export function ExistingFiles({ folder, primary }: Props) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const count = useExisting(folder.id);
  const preview = useMutation({
    mutationFn: () => previewExisting({ data: { id: folder.id } }),
    onSuccess: ({ jobId }) => navigate({ to: "/rename", search: { job: jobId } }),
  });
  if (!count.data) return null;
  return (
    <>
      <StatusNote>
        <span className="min-w-0 flex-grow basis-60">{m.watch_existing({ n: count.data, name: folder.name })}</span>
        <Button
          size={primary ? "md" : "sm"}
          variant={primary ? "accent" : undefined}
          onClick={() => preview.mutate()}
          disabled={preview.isPending}
        >
          {m.workbench_createPreview()}
        </Button>
        <Button
          size="sm"
          aria-label={m.common_close()}
          className="border-0 bg-transparent !px-2 pointer-coarse:w-11"
          onClick={() => qc.setQueryData(keyOf(folder.id), 0)}
        >
          <XIcon />
        </Button>
      </StatusNote>
      <ErrorNote error={preview.error} />
    </>
  );
}
