import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ErrorNote, StatusNote } from "~/components/ui";
import { checkTitleFiles, titleCheckState } from "~/functions/check.functions";
import { titleCheckText } from "~/lib/title-outcome";
import * as m from "~/paraglide/messages";

/** "Read files again" of one title. The server does it in the background; `done` is called when it has. */
export function useTitleFiles(titleId: number, done: () => void) {
  const qc = useQueryClient();
  const key = ["library", "titleCheck", titleId];
  // Only what was asked for here is told: an outcome of an earlier visit would pass for a new one
  const [asked, setAsked] = useState<number>();
  const query = useQuery({
    queryKey: key,
    queryFn: () => titleCheckState({ data: { titleId } }),
    refetchInterval: (q) => (q.state.data?.status === "running" ? 1000 : false),
  });
  const start = useMutation({
    mutationFn: () => checkTitleFiles({ data: { titleId } }),
    onSuccess: (state) => {
      qc.setQueryData(key, state);
      setAsked(titleId);
    },
  });
  const state = query.data;
  const running = state?.status === "running";
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) done();
    wasRunning.current = running;
    // Also one started before the page was loaded
    if (running) setAsked(titleId);
  }, [running, done, titleId]);
  return {
    busy: running || start.isPending,
    start: () => start.mutate(),
    /** Another action has something to say now. */
    clear: () => {
      start.reset();
      setAsked(undefined);
    },
    state: running || start.isPending ? ({ status: "running" } as const) : asked === titleId ? state : undefined,
    error: start.error,
  };
}

export function TitleFilesOutcome({ files }: { files: ReturnType<typeof useTitleFiles> }) {
  const { state } = files;
  return (
    <>
      {state && state.status !== "idle" && state.status !== "failed" && (
        <StatusNote>
          {state.status === "running"
            ? m.library_readingFiles()
            : state.status === "folderBusy"
              ? m.library_readFolderBusy()
              : titleCheckText(state.outcome)}
        </StatusNote>
      )}
      <ErrorNote error={state?.status === "failed" ? state.error : files.error} />
    </>
  );
}
