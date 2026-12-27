import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { addDays } from "~/lib/calendar";
import { libraryCalendar } from "~/server/library-calendar.server";
import { authed } from "./middleware";

const day = z.iso.date();

/** The days a month view shows: six weeks at most. */
export const getLibraryCalendar = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ from: day, to: day }).refine((r) => r.from <= r.to && r.to <= addDays(r.from, 41)))
  .handler(async ({ data, context: { rt } }) => libraryCalendar(rt.db, data.from, data.to));
