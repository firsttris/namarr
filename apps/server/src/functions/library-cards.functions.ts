import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { albumCards, titleCards } from "~/server/library-cards.server";
import { authed } from "./middleware";

const ids = z.object({ ids: z.array(z.number().int().positive()).min(1).max(60) });

export const getTitleCardsFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(ids)
  .handler(async ({ data, context: { rt } }) => titleCards(rt.db, data.ids));

export const getAlbumCardsFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(ids)
  .handler(async ({ data, context: { rt } }) => albumCards(rt.db, data.ids));
