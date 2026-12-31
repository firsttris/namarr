import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authed } from "./middleware";

export const getIntroDb = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => rt.introdb.status());

/** Turning it on (again) downloads at once. */
export const setIntroDb = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => rt.introdb.setEnabled(data.enabled));
