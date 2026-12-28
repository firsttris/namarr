import { SERIES_PROVIDERS } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { WATCHED_MODES } from "~/lib/watched";
import { authed } from "./middleware";

export const chooseWatched = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ users: z.array(z.string().max(300)).max(500), mode: z.enum(WATCHED_MODES) }))
  .handler(async ({ data, context: { rt } }) => rt.watched.choose(data.users, data.mode));

export const getKept = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) =>
    rt.watched.kept().map(({ provider, kind, externalId, season, title }) => ({ provider, kind, externalId, season, title })),
  );

export const unkeepWatched = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({
      provider: z.enum(SERIES_PROVIDERS),
      kind: z.enum(["movie", "series"]),
      externalId: z.string().max(100),
      season: z.number().int().min(-1),
    }),
  )
  .handler(async ({ data, context: { rt } }) => rt.watched.unkeep(data));
