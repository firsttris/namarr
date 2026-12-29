import { FORMATS, QUALITIES } from "@namarr/core/convert/options";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { id } from "~/lib/inputs";
import { authed } from "./middleware";

// Converting whole videos. Files are named by their library ID, never by a path.

const choice = z.object({ format: z.enum(FORMATS), quality: z.enum(QUALITIES) });
const files = choice.extend({ fileIds: z.array(id).min(1).max(1000) });

export const getConvertEstimatesFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ fileId: id }))
  .handler(({ data, context: { rt } }) => rt.convert.estimates(data.fileId));

export const listConvertFilesFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(files)
  .handler(({ data: { fileIds, format, quality }, context: { rt } }) => rt.convert.listed(fileIds, { format, quality }));

export const previewConvertFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(files)
  .handler(({ data: { fileIds, format, quality }, context: { rt } }) => rt.convert.preview(fileIds, { format, quality }));

export const convertFilesFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(files)
  .handler(({ data: { fileIds, format, quality }, context: { rt } }) => rt.convert.add(fileIds, { format, quality }));

export const listConversionsFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(({ context: { rt } }) => rt.convert.list());

export const pauseConversionsFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ paused: z.boolean() }))
  .handler(({ data, context: { rt } }) => (data.paused ? rt.convert.pause() : rt.convert.resume()));

export const cancelConversionsFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ ids: z.array(id).optional() }))
  .handler(({ data, context: { rt } }) => rt.convert.cancel(data.ids));

export const hideConversionsFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ ids: z.array(id) }))
  .handler(({ data, context: { rt } }) => rt.convert.hide(data.ids));
