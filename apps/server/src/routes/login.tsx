import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { LanguageSwitch } from "~/components/AppShell";
import { Logo } from "~/components/icons";
import { ThemeSwitch } from "~/components/ThemeSwitch";
import { Button, cx, ErrorNote, Field, inputClass } from "~/components/ui";
import { authStatus, desktopLogin, login, setup } from "~/functions/auth.functions";
import { safeNext } from "~/lib/next";
import { type Search, searchString } from "~/lib/search";
import { useTitle } from "~/lib/title";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/login")({
  validateSearch: (s: Search): { next?: string } => ({ next: searchString(s.next) }),
  loader: () => authStatus(),
  component: Login,
});

/** The desktop window's token, from the address fragment (`#desktop=…`, never sent to the server). */
export const DESKTOP_HASH = "#desktop=";
const desktopToken = () => (window.location.hash.startsWith(DESKTOP_HASH) ? window.location.hash.slice(DESKTOP_HASH.length) : "");

/** The card of the login page: name, language and theme, then the content. */
function Card({ children, onSubmit }: { children: ReactNode; onSubmit?: (e: React.FormEvent) => void }) {
  const head = (
    <>
      <div className="flex items-center gap-2.5">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-fill">
          <Logo />
        </div>
        <div className="m-0 flex-grow font-display text-[22px] font-bold">namarr</div>
      </div>
      <div className="flex flex-wrap gap-2">
        <LanguageSwitch />
        <ThemeSwitch />
      </div>
    </>
  );
  const className = "flex w-full max-w-[380px] flex-col gap-4 rounded-[14px] border border-line bg-panel p-6";
  return (
    <main className="flex min-h-screen items-center justify-center bg-bg p-4">
      {onSubmit ? (
        <form className={className} onSubmit={onSubmit}>
          {head}
          {children}
        </form>
      ) : (
        <div className={className}>
          {head}
          {children}
        </div>
      )}
    </main>
  );
}

function Login() {
  const { next } = Route.useSearch();
  const status = Route.useLoaderData();
  const navigate = useNavigate();
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // The desktop window signs in with the token in its address, then drops it from the history
  const [auto, setAuto] = useState(status.desktop);
  useTitle(status.setup && !status.desktop ? m.login_setup() : m.login_title());
  useEffect(() => {
    if (!status.desktop) return;
    const fromWindow = desktopToken();
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    if (!fromWindow) return setAuto(false);
    desktopLogin({ data: { token: fromWindow } })
      .then(() => navigate({ href: safeNext(next), reloadDocument: true }))
      .catch((err) => {
        setError(err);
        setAuto(false);
      });
  }, [status.desktop, next, navigate]);

  if (status.desktop) {
    return (
      <Card>
        <p className="m-0 text-sm text-soft">{auto ? m.login_desktopSigningIn() : m.login_desktop()}</p>
        <ErrorNote error={error} />
      </Card>
    );
  }

  const isSetup = status.setup;
  if (isSetup && status.setupGuard === "proxy") {
    return (
      <Card>
        <h1 className="m-0 text-base font-semibold">{m.login_setup()}</h1>
        <p className="m-0 text-sm text-soft">{m.login_setupViaProxy()}</p>
      </Card>
    );
  }

  return (
    <Card
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const proof = status.setupGuard === "token" ? { token } : { code };
          if (isSetup) await setup({ data: { user, password, ...proof } });
          else await login({ data: { user, password } });
          await navigate({ href: safeNext(next), reloadDocument: true });
        } catch (err) {
          setError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-base font-semibold">{isSetup ? m.login_setup() : m.login_title()}</h1>
        {isSetup && <p className="m-0 text-[13px] text-muted">{m.login_setupHint()}</p>}
      </div>
      {isSetup && status.setupGuard === "code" && (
        <Field label={m.login_setupCode()} htmlFor="setup-code" hint={m.login_setupCodeHint()}>
          <input
            id="setup-code"
            name="setup-code"
            className={cx(inputClass, "font-mono")}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="XXXX-XXXX-XXXX"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
          />
        </Field>
      )}
      <Field label={m.login_userName()} htmlFor="user">
        <input
          id="user"
          name="username"
          className={inputClass}
          autoComplete="username"
          autoCapitalize="off"
          spellCheck={false}
          value={user}
          onChange={(e) => setUser(e.target.value)}
          required
        />
      </Field>
      <Field label={m.login_password()} htmlFor="password" hint={isSetup ? m.login_minLength() : undefined}>
        <input
          id="password"
          name="password"
          type="password"
          className={inputClass}
          autoComplete={isSetup ? "new-password" : "current-password"}
          minLength={isSetup ? 8 : undefined}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </Field>
      {isSetup && status.setupGuard === "token" && (
        <Field label={m.login_token()} htmlFor="token" hint={m.login_setupTokenHint()}>
          <input
            id="token"
            name="token"
            type="password"
            className={inputClass}
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            required
          />
        </Field>
      )}
      <ErrorNote error={error} />
      <Button type="submit" variant="accent" size="lg" disabled={busy}>
        {isSetup ? m.login_createUser() : m.login_submit()}
      </Button>
    </Card>
  );
}
