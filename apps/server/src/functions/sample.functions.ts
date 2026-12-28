import { FORMATS, QUALITIES } from "@namarr/core/convert/options";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { id } from "~/lib/inputs";
import { authed } from "./middleware";

// Trying out what converting a video would do. Files are named by their library ID, never by a path.

const file = z.object({ fileId: id });

export const getSampleFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(file)
  .handler(({ data, context: { rt } }) => rt.samples.state(data.fileId));

export const startSampleFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(file.extend({ format: z.enum(FORMATS), quality: z.enum(QUALITIES) }))
  .handler(({ data: { fileId, format, quality }, context: { rt } }) => rt.samples.start(fileId, { format, quality }));

/** Stops what runs; results made before stay. */
export const cancelSampleFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(file)
  .handler(({ data, context: { rt } }) => rt.samples.cancel(data.fileId));

/** Stops and removes the temporary files. */
export const closeSampleFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(file)
  .handler(({ data, context: { rt } }) => rt.samples.close(data.fileId));
