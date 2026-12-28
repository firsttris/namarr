import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authed } from "./middleware";

// Removing audio and subtitle tracks. Files are named by their library ID, never by a path.

const id = z.number().int().positive();
const MAX_FILES = 500;

export const previewTracks = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ fileIds: z.array(id).min(1).max(MAX_FILES) }))
  .handler(({ data, context: { rt } }) => rt.tracks.preview(data.fileIds));

export const removeTracksFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      files: z
        .array(z.object({ fileId: id, remove: z.array(z.number().int().min(0)).min(1).max(200), seen: z.string().length(64) }))
        .min(1)
        .max(MAX_FILES),
    }),
  )
  .handler(({ data, context: { rt } }) => rt.tracks.start(data.files));

export const listTrackTasks = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(({ context: { rt } }) => rt.tracks.list());

export const hideTracks = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ ids: z.array(id) }))
  .handler(({ data, context: { rt } }) => rt.tracks.hide(data.ids));

export const cancelTracks = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ ids: z.array(id).optional() }))
  .handler(({ data, context: { rt } }) => rt.tracks.cancel(data.ids));
