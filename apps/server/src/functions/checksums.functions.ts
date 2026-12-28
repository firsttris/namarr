import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authed } from "./middleware";

const id = z.number().int().positive();

/** What the nightly check covers, what the last night did, and what runs now. */
export const getChecksumsFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => ({
    ...rt.checksums.status(),
    /** The window is the server's time, which need not be the browser's. */
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    now: Date.now(),
  }));

export const checkTitleFilesFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id }))
  .handler(async ({ data, context: { rt } }) => {
    // It goes on by itself; progress comes over the events
    void rt.checksums.checkTitle(data.titleId);
    return { ok: true };
  });

export const cancelCheckFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => {
    rt.checksums.cancel();
    return { ok: true };
  });

export const acceptContentFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ fileId: id }))
  .handler(async ({ data, context: { rt } }) => {
    await rt.checksums.accept(data.fileId);
    return { ok: true };
  });

/** The player of the preview is open: the night waits. */
export const playingFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => {
    rt.checksums.playing();
    return { ok: true };
  });
