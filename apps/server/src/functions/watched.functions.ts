import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { WATCHED_MODES } from "~/lib/watched";
import { authed } from "./middleware";

export const chooseWatched = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ users: z.array(z.string().max(300)).max(500), mode: z.enum(WATCHED_MODES) }))
  .handler(async ({ data, context: { rt } }) => rt.watched.choose(data.users, data.mode));
