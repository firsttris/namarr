import { resolveInRoots } from "@namarr/core";
import { allowedRoots, getSettings, resolveFormats } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { albumDetail, albumFiles } from "~/server/music-overview.server";
import { authed } from "./middleware";

const id = z.number().int().positive();

export const getAlbumDetailFn = createServerFn({ method: "GET" })
  .middleware([authed])
  .validator(z.object({ albumId: id }))
  .handler(async ({ data, context: { rt } }) => albumDetail(rt.db, data.albumId));

export const setAlbumIgnoredFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ albumId: id, ignored: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => rt.music.setIgnored(data.albumId, data.ignored));

export const searchAlbumsFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ query: z.string().min(1).max(200) }))
  .handler(async ({ data, context: { rt } }) =>
    (await rt.music.search(data.query)).map((r) => ({
      id: r.id,
      title: r.title,
      artist: r.artist ?? null,
      year: r.year ?? null,
      tracks: r.trackCount ?? null,
      edition: r.edition ?? null,
    })),
  );

export const assignAlbumFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ albumId: id, releaseId: z.string().uuid() }))
  .handler(async ({ data, context: { rt } }) => ({ albumId: await rt.music.assign(data.albumId, data.releaseId) }));

/**
 * The shown albums on the rename page as music jobs, one per music folder, with the box ticked that fits. Nothing is
 * written by this: the job is a preview.
 */
export const renameAlbumsFn = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(
    z.object({ albumIds: z.array(id).min(1).max(100_000), tags: z.boolean(), cover: z.boolean(), root: z.string().max(4000).optional() }),
  )
  .handler(async ({ data, context: { rt } }) => {
    const settings = getSettings(rt.db);
    const groups = (await albumFiles(rt.db, data.albumIds)).filter((g) => !data.root || g.root === data.root);
    const [group] = groups;
    if (!group) throw new Error("No files");
    // One job: the shown albums of the first music folder, the others have their own button
    const root = await resolveInRoots(group.root, allowedRoots(settings));
    const formats = resolveFormats(settings, {});
    const job = await rt.jobs.create({
      paths: [root],
      kind: "manual",
      config: {
        mode: "media",
        media: "music",
        template: { movie: formats.movie.template, episode: formats.series.template, album: formats.album.template },
        formats: { movie: formats.movie.id, series: formats.series.id, album: formats.album.id },
        rules: [],
        action: "test",
        conflictPolicy: "skip",
        targets: { music: root },
        files: group.files,
        tags: data.tags || undefined,
        cover: data.cover || undefined,
      },
    });
    return { jobId: job.id };
  });
