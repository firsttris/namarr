import { getSettings } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { REASONS, THRESHOLDS, UPGRADE_PAGE, UPGRADE_SORTS } from "~/lib/upgrade";
import { authed } from "./middleware";

const id = z.number().int().positive();
const language = z.string().regex(/^[a-z]{2,3}$/);
const downloadId = z.string().min(1).max(200);
const seenFile = z.object({ size: z.number(), mtime: z.number() });
const pick = z.object({
  itemId: id,
  seen: z.object({ old: seenFile.extend({ file: z.string().max(4000), inode: z.number() }).nullable(), source: seenFile }),
});

/** The language looked for, if none is chosen: that of the titles. */
const wantedOr = (chosen: string | undefined, settings: { language: string }) => chosen ?? settings.language.slice(0, 2).toLowerCase();

export const getUpgradeList = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(
    z.object({
      below: z.enum(THRESHOLDS).optional(),
      wanted: language.optional(),
      reason: z.enum(REASONS).optional(),
      q: z.string().max(200).optional(),
      order: z.enum(UPGRADE_SORTS).optional(),
      limit: z.number().int().min(1).max(100_000).optional(),
    }),
  )
  .handler(async ({ data, context: { rt } }) => {
    const wanted = wantedOr(data.wanted, getSettings(rt.db));
    return {
      ...rt.upgrade.list({ ...data, below: data.below ?? "1080p", wanted, limit: data.limit ?? UPGRADE_PAGE }),
      wanted,
      quasarrConfigured: rt.quasarr.isConfigured(),
      inspecting: rt.inspector.state.running,
      probeAvailable: await rt.tracks.available(),
    };
  });

/** Asked for when a season unfolds: thousands of episodes are not sent along with the list. */
export const getUpgradeEpisodes = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(
    z.object({
      titleId: id,
      season: z.number().int().min(0),
      below: z.enum(THRESHOLDS),
      wanted: language,
      reason: z.enum(REASONS).optional(),
    }),
  )
  .handler(async ({ data, context: { rt } }) => rt.upgrade.episodes(data));

export const getUpgradeArrivals = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ wanted: language.optional() }))
  .handler(async ({ data, context: { rt } }) => {
    // A finished download is only taken in once somebody asks Quasarr. What is here already is shown without waiting
    // for its answer; the page asks again while something loads.
    if (rt.quasarr.isConfigured()) void rt.quasarr.poll().catch((err) => rt.log.warn({ err }, "Quasarr poll failed"));
    return rt.upgrade.arrivals(wantedOr(data.wanted, getSettings(rt.db)));
  });

export const searchUpgradeFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({ titleId: id, season: z.number().int().min(0).optional(), episode: z.number().int().min(0).optional(), wanted: language }),
  )
  .handler(async ({ data, context: { rt } }) => rt.upgrade.search(data));

export const keepAsIsFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ titleId: id, season: z.number().int().min(0).nullable(), kept: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => {
    rt.upgrade.keep(data.titleId, data.season, data.kept);
    return { ok: true };
  });

export const replaceFilesFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ downloadId, wanted: language.optional(), picks: z.array(pick).min(1).max(1000) }))
  .handler(async ({ data, context: { rt } }) => {
    await rt.upgrade.replace(data.downloadId, wantedOr(data.wanted, getSettings(rt.db)), data.picks);
    return { ok: true };
  });

export const dismissArrivalFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ downloadId }))
  .handler(async ({ data, context: { rt } }) => {
    rt.upgrade.dismiss(data.downloadId);
    return { ok: true };
  });
