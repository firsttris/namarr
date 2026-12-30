import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, HeadContent, Outlet, Scripts, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { AppShell } from "~/components/AppShell";
import { getUiLang } from "~/functions/i18n.functions";
import { LiveProvider } from "~/lib/events";
import { LangProvider, useLang } from "~/lib/i18n";
import { ThemeProvider, useTheme } from "~/lib/theme";
import { useTitle } from "~/lib/title";
import * as m from "~/paraglide/messages";
import styles from "~/styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "dark light" },
      { title: "namarr" },
    ],
    links: [
      { rel: "stylesheet", href: styles },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
    ],
  }),
  // The language for SSR; afterwards the provider's state leads.
  loader: () => getUiLang(),
  staleTime: Number.POSITIVE_INFINITY,
  component: RootComponent,
  notFoundComponent: NotFound,
});

function RootComponent() {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: false, retry: 1 } } }),
  );
  const { lang } = Route.useLoaderData();
  const bare = useRouterState({ select: (s) => s.location.pathname === "/login" || s.location.pathname === "/connect" });
  // Started again while signed in, the desktop window still carries its token in the address; the
  // login page reads it itself (it may mount after this)
  useEffect(() => {
    const { hash, pathname, search } = window.location;
    if (hash.startsWith("#desktop=") && pathname !== "/login") window.history.replaceState(window.history.state, "", pathname + search);
  }, []);
  return (
    <LangProvider initial={lang}>
      <Document>
        <QueryClientProvider client={queryClient}>
          {bare ? (
            <Outlet />
          ) : (
            <LiveProvider>
              <AppShell>
                <Outlet />
              </AppShell>
            </LiveProvider>
          )}
        </QueryClientProvider>
      </Document>
    </LangProvider>
  );
}

function NotFound() {
  useTitle(m.common_notFound());
  return <p className="text-muted">{m.common_notFound()}</p>;
}

function Document({ children }: { children: ReactNode }) {
  // The theme for SSR comes with the language; afterwards the provider's state leads.
  const { theme } = Route.useLoaderData();
  return (
    <ThemeProvider initial={theme}>
      <Html>{children}</Html>
    </ThemeProvider>
  );
}

const THEME_COLOR = { light: "#f4f5f7", dark: "#0d0f13" } as const;

function Html({ children }: { children: ReactNode }) {
  const { lang } = useLang();
  const { mode } = useTheme();
  return (
    <html lang={lang} data-theme={mode}>
      <head>
        <HeadContent />
        {/* The browser's own bar in the colour of the page (--color-bg); Auto follows the system. */}
        {mode === "auto" ? (
          <>
            <meta name="theme-color" content={THEME_COLOR.light} media="(prefers-color-scheme: light)" />
            <meta name="theme-color" content={THEME_COLOR.dark} media="(prefers-color-scheme: dark)" />
          </>
        ) : (
          <meta name="theme-color" content={THEME_COLOR[mode]} />
        )}
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
