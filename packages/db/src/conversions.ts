import { and, asc, desc, eq, inArray, notInArray } from "drizzle-orm";
import type { AnyDb } from "./repo.ts";
import { conversions, encodeSpeeds, operations, settings } from "./schema.ts";

export type Conversion = typeof conversions.$inferSelect;
export type NewConversion = typeof conversions.$inferInsert;
export type EncodeSpeed = typeof encodeSpeeds.$inferSelect;

export const listConversions = (db: AnyDb): Conversion[] => db.select().from(conversions).orderBy(asc(conversions.id)).all();

export const getConversion = (db: AnyDb, id: number): Conversion | undefined =>
  db.select().from(conversions).where(eq(conversions.id, id)).get();

export const addConversion = (db: AnyDb, values: NewConversion): Conversion => db.insert(conversions).values(values).returning().get();

export const setConversion = (db: AnyDb, id: number, values: Partial<NewConversion>): void =>
  void db.update(conversions).set(values).where(eq(conversions.id, id)).run();

export const nextConversion = (db: AnyDb): Conversion | undefined =>
  db.select().from(conversions).where(eq(conversions.state, "queued")).orderBy(asc(conversions.id)).limit(1).get();

/** Finished ones leave the list; those that wait or run stay. */
export function removeConversions(db: AnyDb, ids: number[]): void {
  db.delete(conversions)
    .where(and(inArray(conversions.id, ids), notInArray(conversions.state, ["queued", "running"])))
    .run();
}

export type ConvertSchedule = { paused: boolean; night: { enabled: boolean; from: string; to: string } };

const SCHEDULE = "convertSchedule";
const UNSET: ConvertSchedule = { paused: false, night: { enabled: false, from: "23:00", to: "07:00" } };

export const getConvertSchedule = (db: AnyDb): ConvertSchedule => ({
  ...UNSET,
  ...(db.select().from(settings).where(eq(settings.key, SCHEDULE)).get()?.valueJson as Partial<ConvertSchedule> | undefined),
});

export function setConvertSchedule(db: AnyDb, values: Partial<ConvertSchedule>): void {
  const next = { ...getConvertSchedule(db), ...values };
  db.insert(settings)
    .values({ key: SCHEDULE, valueJson: next })
    .onConflictDoUpdate({ target: settings.key, set: { valueJson: next } })
    .run();
}

export const listEncodeSpeeds = (db: AnyDb): EncodeSpeed[] => db.select().from(encodeSpeeds).all();

export function saveEncodeSpeed(db: AnyDb, values: typeof encodeSpeeds.$inferInsert): void {
  db.insert(encodeSpeeds)
    .values(values)
    .onConflictDoUpdate({
      target: [encodeSpeeds.format, encodeSpeeds.quality, encodeSpeeds.resolution],
      set: { pixelsPerSecond: values.pixelsPerSecond, source: values.source, updatedAt: new Date() },
    })
    .run();
}

/** The history entry of the last conversion of the file of that name. */
export const conversionOperation = (db: AnyDb, fromPath: string) =>
  db
    .select({ id: operations.id, backupPath: operations.backupPath, undoneAt: operations.undoneAt })
    .from(operations)
    .where(and(eq(operations.action, "convert"), eq(operations.fromPath, fromPath)))
    .orderBy(desc(operations.id))
    .limit(1)
    .get();
