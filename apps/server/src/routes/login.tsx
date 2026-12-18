import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { LanguageSwitch } from "~/components/AppShell";
import { Logo } from "~/components/icons";
import { ThemeSwitch } from "~/components/ThemeSwitch";
import { Button, ErrorNote, inputClass } from "~/components/ui";
import { authStatus, login } from "~/functions/auth.functions";
import { type Search, searchString } from "~/lib/search";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/login")({
  validateSearch: (s: Search): { next?: string } => ({ next: searchString(s.next) }),
  loader: () => authStatus(),
  component: Login,
});

/** The desktop window's token, from the address fragment (`#desktop=…`, never sent to the server). */
export const DESKTOP_HASH = "#desktop=";
const desktopToken = () => (window.location.hash.startsWith(DESKTOP_HASH) ? window.location.hash.slice(DESKTOP_HASH.length) : "");

/** Only same-site paths: never redirect to another origin. */
const safeNext = (next?: string) => (next?.startsWith("/") && !next.startsWith("//") ? next : "/");

function Login() {
  const { next } = Route.useSearch();
  const status = Route.useLoaderData();
  const navigate = useNavigate();
  const [token, setToken] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // The desktop window signs in with the token in its address, then drops it from the history
  const [auto, setAuto] = useState(status.desktop);
  useEffect(() => {
    if (!status.desktop) return;
    const fromWindow = desktopToken();
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    if (!fromWindow) return setAuto(false);
    login({ data: { token: fromWindow } })
      .then(() => navigate({ href: safeNext(next), reloadDocument: true }))
      .catch((err) => {
        setError(err);
        setAuto(false);
      });
  }, [status.desktop, next, navigate]);
  if (status.desktop) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg p-4">
        <div className="flex w-[420px] flex-col gap-4 rounded-[14px] border border-line bg-panel p-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent">
              <Logo />
            </div>
            <h1 className="m-0 flex-grow font-display text-[22px] font-bold">namarr</h1>
            <LanguageSwitch />
          </div>
          <p className="m-0 text-sm text-soft">{auto ? m.login_desktopSigningIn() : m.login_desktop()}</p>
          <ErrorNote error={error} />
        </div>
      </main>
    );
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-bg p-4">
      <form
        className="flex w-[360px] flex-col gap-4 rounded-[14px] border border-line bg-panel p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await login({ data: { token } });
            await navigate({ href: safeNext(next), reloadDocument: true });
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-fill">
            <Logo />
          </div>
          <h1 className="m-0 flex-grow font-display text-[22px] font-bold">namarr</h1>
        </div>
        <div className="flex gap-2">
          <LanguageSwitch />
          <ThemeSwitch />
        </div>
        <label htmlFor="token" className="text-[13px] text-muted">
          {m.login_token()}
        </label>
        <input
          id="token"
          type="password"
          autoComplete="current-password"
          className={inputClass}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          required
        />
        <ErrorNote error={error} />
        <Button type="submit" variant="accent" size="lg" disabled={busy}>
          {m.login_submit()}
        </Button>
      </form>
    </main>
  );
}
