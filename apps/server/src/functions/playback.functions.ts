import { inspectVideo, probeVerdict } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import { allowedRoots, getLibraryFileById, getSettings } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { linkOwner } from "~/server/auth.server";
import { desktop } from "~/server/desktop.server";
import { openLocally } from "~/server/open-local.server";
import { mediaOf, type PlaybackPlan, playbackPlan } from "~/server/transcode.server";
import { authed } from "./middleware";

const fileId = z.number().int().positive();
const seconds = z.number().min(0).max(999_999);

/** Whether the preview plays the file as it is or with converted audio. */
export const playbackFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ fileId }))
  .handler(async ({ data, context: { rt } }): Promise<PlaybackPlan> => {
    const row = getLibraryFileById(rt.db, data.fileId);
    if (!row) throw new Error("File not found");
    const media = await mediaOf(row, (file) => inspectVideo(file, (f) => probeVerdict(f, rt.env.ffprobe)));
    return playbackPlan(media, await rt.transcoder.available());
  });

/** Before every (re)start of a converted stream: is there room, and where in the film will it begin. */
export const playbackPositionFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ fileId, start: seconds, after: seconds.optional(), viewer: z.string().regex(/^[\w-]{1,64}$/) }))
  .handler(async ({ data, context: { rt } }): Promise<{ busy: true } | { busy: false; start: number; position: number }> => {
    const row = getLibraryFileById(rt.db, data.fileId);
    if (!row) throw new Error("File not found");
    if (!rt.transcoder.hasRoom(data.viewer)) return { busy: true };
    return { busy: false, ...(await rt.transcoder.position(row.path, data.start, data.after)) };
  });

/** `local`: desktop mode, the file also opens on this computer. */
export type PlayerLink = { local: boolean; path: string; duration?: number; publicUrl?: string };

/** A link for an external player to one file of the library (see play-links.server.ts). */
export const playerLinkFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ fileId }))
  .handler(async ({ data, context: { rt } }): Promise<PlayerLink> => {
    const row = getLibraryFileById(rt.db, data.fileId);
    const settings = getSettings(rt.db);
    // Before anything is awaited: ends with the session or the token that asks
    const owner = linkOwner(rt, getRequest().headers);
    const path = row && (await rt.links.create(row, allowedRoots(settings), owner));
    if (!path) throw new Error(msg("player_error_noFile"));
    // The answer holds a secret: not to be compressed with what a client chose (BREACH), nor kept
    setResponseHeader("cache-control", "no-store");
    return { local: Boolean(desktop()), path, duration: row.media?.duration, publicUrl: settings.publicUrl };
  });

/** Desktop mode only: opens the file in the system's player. */
export const openInPlayerFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ fileId }))
  .handler(async ({ data, context: { rt } }) => {
    await openLocally(rt, data.fileId, getRequest().headers);
    return { ok: true };
  });
