import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type MouseEvent, useEffect, useState } from "react";
import { browseFolder } from "~/functions/library.functions";
import * as m from "~/paraglide/messages";
import { FileIcon, FolderIcon } from "./icons";
import { Button, cx, ErrorNote } from "./ui";

type Props = {
  initial?: string;
  /** Choose the current folder; without it only files can be chosen (`onChooseFile`). */
  onChoose?: (path: string) => void;
  chooseLabel?: string;
  /** "all": the whole file system, folders only (for choosing the allowed folders themselves). */
  scope?: "allowed" | "all";
  /** Video files can be chosen too. */
  onChooseFile?: (path: string) => void;
  /** Which files `onChooseFile` takes; default: videos. */
  files?: "video" | "audio";
};

/** Server-side folder browser, limited to the allowed folders unless `scope` is "all". */
export function FolderBrowser({ initial, onChoose, chooseLabel, scope = "allowed", onChooseFile, files = "video" }: Props) {
  const [path, setPath] = useState<string | undefined>(initial);
  const q = useQuery({
    queryKey: ["browse", scope, path ?? ""],
    queryFn: () => browseFolder({ data: { path, scope } }),
    // A typed path that does not exist (yet): start at the top instead of showing an error.
    retry: false,
  });
  const missingInitial = q.isError && Boolean(path) && path === initial;
  useEffect(() => {
    if (missingInitial) setPath(undefined);
  }, [missingInitial]);
  const data = q.data;
  // By the second click of a double-click the list already shows the opened folder: it would hit a folder in there.
  const enter = (e: MouseEvent, to: string) => {
    if (e.detail < 2) setPath(to);
  };

  if (data && !data.path) {
    return (
      <div className="flex flex-col gap-2">
        <h3 className="m-0 text-[13px] font-medium text-muted">{m.folders_roots()}</h3>
        {data.roots.length === 0 && (
          <p className="m-0 text-sm text-muted">
            {m.folders_noRoots()}{" "}
            <Link to="/settings" search={{ tab: "folders" }}>
              {m.folders_setRoots()}
            </Link>
          </p>
        )}
        {data.roots.map((r) => (
          <button key={r} type="button" onClick={(e) => enter(e, r)} className={rowClass}>
            <FolderIcon /> <span className="min-w-0 font-mono [overflow-wrap:anywhere]">{r}</span>
          </button>
        ))}
      </div>
    );
  }

  const current = data?.path ?? path ?? "";
  // The allowed folder the path lies in: the part above it cannot be opened.
  const root = (data?.roots ?? [])
    .filter((r) => current === r || current.startsWith(r.endsWith("/") ? r : `${r}/`))
    .sort((a, b) => b.length - a.length)[0];
  const below = root ? current.slice(root.length).split("/").filter(Boolean) : [];
  const crumbs = root
    ? [
        { name: root, path: root },
        ...below.map((name, i) => ({ name, path: `${root.replace(/\/$/, "")}/${below.slice(0, i + 1).join("/")}` })),
      ]
    : [];

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {/* Every step of the path can be clicked; the first goes back to the list of folders. */}
        <nav aria-label={m.folders_path()} className="min-w-0 flex-grow basis-64" title={current}>
          <ol className="m-0 flex list-none flex-wrap items-center gap-x-1 p-0 font-mono text-[13px]">
            {scope !== "all" && (
              <li className="flex items-center gap-1">
                <button type="button" onClick={() => setPath(undefined)} className={crumbClass}>
                  {m.folders_roots()}
                </button>
                <span aria-hidden="true" className="text-faint">
                  /
                </span>
              </li>
            )}
            {crumbs.map((c, i) => (
              <li key={c.path} className="flex min-w-0 items-center gap-1">
                {i === crumbs.length - 1 ? (
                  <span aria-current="location" className="truncate px-1 text-ink">
                    {c.name}
                  </span>
                ) : (
                  <>
                    <button type="button" onClick={() => setPath(c.path)} className={crumbClass}>
                      {c.name}
                    </button>
                    <span aria-hidden="true" className="text-faint">
                      /
                    </span>
                  </>
                )}
              </li>
            ))}
            {!crumbs.length && <li className="truncate px-1 text-ink">{current}</li>}
          </ol>
        </nav>
        <Button size="sm" onClick={() => setPath(data?.parent ?? undefined)} disabled={!data || (scope === "all" && !data.parent)}>
          {m.folders_up()}
        </Button>
        {onChoose && (
          <Button size="sm" variant="accent" onClick={() => data?.path && onChoose(data.path)} disabled={!data?.path}>
            {chooseLabel ?? m.folders_choose()}
          </Button>
        )}
      </div>
      <ErrorNote error={missingInitial ? null : q.error} />
      {q.isFetching && !data && (
        <p role="status" className="m-0 text-sm text-muted">
          {m.folders_loading()}
        </p>
      )}
      <ul className="m-0 flex max-h-[420px] list-none flex-col overflow-auto overscroll-contain p-0" aria-label={m.folders_contents()}>
        {data?.entries.length === 0 && <li className="py-2 text-sm text-muted">{m.folders_empty()}</li>}
        {data?.entries.map((e) => (
          <li key={e.path}>
            {e.dir ? (
              <button type="button" onClick={(ev) => enter(ev, e.path)} className={rowClass}>
                <FolderIcon /> {e.name}
              </button>
            ) : onChooseFile && e[files] ? (
              <button type="button" onClick={() => onChooseFile(e.path)} className={rowClass}>
                <FileIcon /> {e.name}
              </button>
            ) : (
              <div className={cx(rowClass, "cursor-default", !e[files] && "text-faint")}>
                <FileIcon /> {e.name}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

const rowClass =
  "flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2 py-1.5 text-left text-[13px] text-soft hover:bg-hover hover:text-ink pointer-coarse:min-h-11";

const crumbClass =
  "min-h-6 cursor-pointer truncate rounded-md border-0 bg-transparent px-1 font-mono text-[13px] text-accent underline underline-offset-2 hover:bg-hover hover:text-accent-soft";
