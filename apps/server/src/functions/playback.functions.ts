import { inspectVideo, probeVerdict } from "@namarr/core";
import { getLibraryFileById } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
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
