import { msg } from "@namarr/core/i18n";
import { describe, expect, it } from "vitest";
import { friendlyError } from "~/server/friendly-error.server";

describe("Umbenennen: warum eine Datei nicht ging", () => {
  const file = { from: "/downloads/a.mkv", to: "/movies/A/A.mkv" };

  it("eine volle Platte nennt den Ordner und was zu tun ist", () => {
    expect(friendlyError("ENOSPC: no space left on device, write", file, ["/downloads", "/movies"])).toBe(
      msg("jobs_error_diskFull", { folder: "/movies" }),
    );
  });

  it("eine verschwundene Quelle wird beim Namen genannt", () => {
    expect(friendlyError("ENOENT: no such file or directory, stat '/downloads/a.mkv'", file, ["/movies"])).toBe(
      msg("jobs_error_sourceGone", { file: "a.mkv" }),
    );
  });

  it("alles andere bleibt, wie es ist, auch ein fehlendes Ziel", () => {
    expect(friendlyError("ENOENT: no such file or directory, open '/movies/A/A.mkv'", file, ["/movies"])).toContain("ENOENT");
    expect(friendlyError("EACCES: permission denied", file, [])).toBe("EACCES: permission denied");
  });
});
