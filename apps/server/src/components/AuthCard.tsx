import type { ReactNode } from "react";
import { LanguageSwitch } from "~/components/AppShell";
import { Logo } from "~/components/icons";
import { ThemeSwitch } from "~/components/ThemeSwitch";
import { cx } from "~/components/ui";

/** The card of the pages without the app around them (login, connecting a chat program): name, language and theme, then the content. */
export function AuthCard({
  children,
  onSubmit,
  wide = false,
}: {
  children: ReactNode;
  onSubmit?: (e: React.FormEvent) => void;
  wide?: boolean;
}) {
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
  const className = cx(
    "flex w-full flex-col gap-4 rounded-[14px] border border-line bg-panel p-6",
    wide ? "max-w-[440px]" : "max-w-[380px]",
  );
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
