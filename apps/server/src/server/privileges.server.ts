import * as fs from "node:fs";
import * as path from "node:path";

export type Ids = { uid: number; gid: number };

/** PUID/PGID like linuxserver.io images; undefined when not set or not numeric. */
export function readIds(env: Record<string, string | undefined> = process.env): Ids | undefined {
  const uid = Number(env.PUID);
  const gid = Number(env.PGID ?? env.PUID);
  if (!env.PUID || !Number.isInteger(uid) || !Number.isInteger(gid) || uid < 0 || gid < 0) return undefined;
  return { uid, gid };
}

/**
 * Started as root (the Docker default): hand the config folder to PUID/PGID and continue as
 * that user, so files written to /data belong to the user and not to root.
 */
export function dropPrivileges(configDir: string, ids = readIds()): Ids | undefined {
  if (!ids || process.getuid?.() !== 0) return undefined;
  fs.mkdirSync(configDir, { recursive: true });
  for (const entry of [configDir, ...fs.readdirSync(configDir).map((f) => path.join(configDir, f))]) {
    fs.lchownSync(entry, ids.uid, ids.gid);
  }
  process.setgroups?.([ids.gid]);
  process.setgid?.(ids.gid);
  process.setuid?.(ids.uid);
  return ids;
}

/** UMASK like linuxserver.io images, octal: `002` lets the group change what namarr writes. */
export function readUmask(env: Record<string, string | undefined> = process.env): number | undefined {
  return /^0?[0-7]{1,3}$/.test(env.UMASK ?? "") ? Number.parseInt(env.UMASK!, 8) : undefined;
}

/** Applies UMASK to everything written from now on; false when it is set but cannot be read. */
export function applyUmask(env: Record<string, string | undefined> = process.env): boolean {
  const mask = readUmask(env);
  if (mask !== undefined) process.umask(mask);
  return mask !== undefined || !env.UMASK;
}
