import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AuthCard } from "~/components/AuthCard";
import { Button, ErrorNote } from "~/components/ui";
import { decideConnectRequest, inspectConnectRequest } from "~/functions/oauth.functions";
import { useTitle } from "~/lib/title";
import * as m from "~/paraglide/messages";

/** Where a chat program sends the browser to ask for access (OAuth authorization endpoint). */
export const Route = createFileRoute("/connect")({ component: Connect });

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function Connect() {
  useTitle(m.connect_title());
  // Only in the browser, and from its own address: the request has to reach the server exactly as the program wrote it
  const asked = useQuery({
    queryKey: ["connect"],
    queryFn: () => inspectConnectRequest({ data: { query: window.location.search } }),
    enabled: typeof window !== "undefined",
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const decide = useMutation({
    mutationFn: (approve: boolean) => decideConnectRequest({ data: { request: asked.data!.request, approve } }),
    onSuccess: ({ redirect }) => window.location.assign(redirect),
  });
  const error = asked.error ?? decide.error;
  const request = asked.data;
  // Any program on this computer can take such a sign-in: the host alone would not say so
  const local = request !== undefined && LOOPBACK.has(request.redirectHost);

  if (error)
    return (
      <AuthCard wide>
        <h1 className="m-0 text-base font-semibold">{m.connect_failed()}</h1>
        <ErrorNote error={error} />
      </AuthCard>
    );

  return (
    <AuthCard wide>
      {request && (
        <>
          <div className="flex flex-col gap-1">
            <h1 className="m-0 text-base font-semibold [overflow-wrap:anywhere]">{m.connect_heading({ client: request.clientName })}</h1>
            <p className="m-0 text-[13px] text-muted [overflow-wrap:anywhere]">
              {request.user !== undefined && `${m.connect_signedInAs({ user: request.user })} `}
              {local ? m.connect_backToLocal({ host: request.redirectHost }) : m.connect_backTo({ host: request.redirectHost })}
            </p>
            {local && <p className="m-0 text-[13px] text-strong">{m.connect_localWarning()}</p>}
          </div>
          <ul className="m-0 flex list-none flex-col p-0 text-sm">
            <Right title={m.connect_read()} detail={m.connect_readDetail()} />
            {request.canLoad && <Right title={m.connect_load()} detail={m.connect_loadDetail()} />}
            {request.canChange && <Right title={m.connect_change()} detail={m.connect_changeDetail()} />}
            <Right title={m.connect_noDelete()} />
          </ul>
          <div className="grid grid-cols-2 gap-3">
            {/* Stays off after the answer: the browser is on its way back */}
            <Button variant="accent" size="lg" disabled={!decide.isIdle} onClick={() => decide.mutate(true)}>
              {m.connect_allow()}
            </Button>
            <Button size="lg" disabled={!decide.isIdle} onClick={() => decide.mutate(false)}>
              {m.connect_deny()}
            </Button>
          </div>
          <p className="m-0 text-xs text-dim">{m.connect_hint()}</p>
        </>
      )}
    </AuthCard>
  );
}

function Right({ title, detail }: { title: string; detail?: string }) {
  return (
    <li className="flex flex-col border-0 border-b border-solid border-row py-2 last:border-b-0">
      <span>{title}</span>
      {detail && <span className="text-xs text-muted">{detail}</span>}
    </li>
  );
}
