import { and, asc, desc, eq, inArray, isNotNull, isNull, notInArray, or } from "drizzle-orm";
import { type AnyDb, CONVERT_LEFTOVERS, CONVERT_PAUSED } from "./repo.ts";
import { conversions, encodeSpeeds, operations, settings } from "./schema.ts";

export type Conversion = typeof conversions.$inferSelect;
export type NewConversion = typeof conversions.$inferInsert;
export type EncodeSpeed = typeof encodeSpeeds.$inferSelect;

export const listConversions = (db: AnyDb): Conversion[] => db.select().from(conversions).orderBy(asc(conversions.id)).all();

export const getConversion = (db: AnyDb, id: number): Conversion | undefined =>
  db.select().from(conversions).where(eq(conversions.id, id)).get();

/** Whether the file has a row that is not over, one with an exchange still to be settled included. */
export const isConversionOpen = (db: AnyDb, fileId: number): boolean =>
  Boolean(
    db
      .select({ id: conversions.id })
      .from(conversions)
      .where(and(eq(conversions.fileId, fileId), or(inArray(conversions.state, ["queued", "running"]), isNotNull(conversions.step))))
      .limit(1)
      .get(),
  );

export const addConversion = (db: AnyDb, values: NewConversion): Conversion => db.insert(conversions).values(values).returning().get();

export const setConversion = (db: AnyDb, id: number, values: Partial<NewConversion>): void =>
  void db.update(conversions).set(values).where(eq(conversions.id, id)).run();

export const nextConversion = (db: AnyDb): Conversion | undefined =>
  db.select().from(conversions).where(eq(conversions.state, "queued")).orderBy(asc(conversions.id)).limit(1).get();

/** Finished ones leave the list; those that wait, run or have an exchange to settle stay. */
export function removeConversions(db: AnyDb, ids: number[]): void {
  db.delete(conversions)
    .where(and(inArray(conversions.id, ids), notInArray(conversions.state, ["queued", "running"]), isNull(conversions.step)))
    .run();
}

const stored = <T>(db: AnyDb, key: string): T | undefined =>
  db.select().from(settings).where(eq(settings.key, key)).get()?.valueJson as T | undefined;

const store = (db: AnyDb, key: string, value: unknown): void =>
  void db
    .insert(settings)
    .values({ key, valueJson: value })
    .onConflictDoUpdate({ target: settings.key, set: { valueJson: value } })
    .run();

export const isConvertPaused = (db: AnyDb): boolean => stored<boolean>(db, CONVERT_PAUSED) === true;
export const setConvertPaused = (db: AnyDb, paused: boolean): void => store(db, CONVERT_PAUSED, paused);

/** Files next to which a conversion may have left something: until that is seen to be gone, however long. */
export const convertLeftovers = (db: AnyDb): string[] => stored<string[]>(db, CONVERT_LEFTOVERS) ?? [];
export const noteConvertLeftover = (db: AnyDb, file: string, there: boolean): void =>
  store(db, CONVERT_LEFTOVERS, [...convertLeftovers(db).filter((f) => f !== file), ...(there ? [file] : [])]);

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
