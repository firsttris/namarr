/**
 * The history: the list of all jobs and the list of all actions (operations), each filtered and counted in SQL, so
 * that thousands of jobs stay fast. What a job came to is told here once, for the list and for the downloads.
 */
import { and, desc, eq, inArray, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { type JobType, jobTypeOf } from "./job-type.ts";
import { OPEN } from "./repo.ts";
import type * as schema from "./schema.ts";
import { inbox, type JobKind, jobItems, jobs, operations } from "./schema.ts";

type AnyDb = BunSQLiteDatabase<typeof schema>;

/** A period as two instants: from `from` on, and before `to`. */
export type Period = { from?: Date; to?: Date };

/** `%` and `_` in what was typed are letters, not wildcards. */
const pattern = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;
/**
 * Whether the column contains the text, however either is written. `like` folds only A to Z, so the other capitals
 * the text can stand for (Ü, É) are lowered in the column first.
 */
function contains(column: SQL, text: string): SQL {
  const lower = text.toLowerCase();
  let folded = column;
  for (const c of new Set(lower)) {
    const upper = c.toUpperCase();
    if (c.charCodeAt(0) > 127 && upper !== c && upper.length === 1) folded = sql`replace(${folded}, ${upper}, ${c})`;
  }
  return sql`${folded} like ${pattern(lower)} escape '\\'`;
}
/** `#12`: the job with that number. */
const jobNumber = (search: string) => /^#(\d{1,15})$/.exec(search)?.[1];

// ---------- jobs ----------

export const JOB_STATES = ["review", "done", "failed"] as const;
export type JobStateFilter = (typeof JOB_STATES)[number];

/**
 * review: files wait in the inbox (whatever the status says); running; undone; failed: the job or some of its files;
 * cancelled; idle: a preview that was never run; done.
 */
export type JobOutcome = "review" | "running" | "undone" | "failed" | "cancelled" | "idle" | "done";

export type JobFilter = Period & { state?: JobStateFilter; type?: JobType; search?: string };

export type JobListRow = {
  id: number;
  kind: JobKind;
  type: JobType;
  status: string;
  outcome: JobOutcome;
  /** The recognised titles; else the folder or file. */
  name: string;
  createdAt: Date;
  /** All files of the job, renamed, failed and waiting in the inbox. */
  files: number;
  done: number;
  failed: number;
  waiting: number;
  progressDone: number;
  progressTotal: number;
  /** Why it failed: the job's error, else the errors of the failed files (the most frequent first). */
  reasons: { error: string; n: number }[];
};

export type JobList = { rows: JobListRow[]; total: number; counts: { all: number; review: number; done: number; failed: number } };

/** What an item is called: the recognised title, a film with its year, a series with its season. Null without a match. */
const label = sql`case
  when json_extract(i.match_json, '$.best.title') is null then null
  when json_extract(i.match_json, '$.best.kind') = 'series' and json_extract(i.match_json, '$.episodes[0].season') is not null
    then json_extract(i.match_json, '$.best.title') || ' S' || printf('%02d', json_extract(i.match_json, '$.episodes[0].season'))
  when json_extract(i.match_json, '$.best.kind') = 'movie' and json_extract(i.match_json, '$.best.year') is not null
    then json_extract(i.match_json, '$.best.title') || ' (' || json_extract(i.match_json, '$.best.year') || ')'
  else json_extract(i.match_json, '$.best.title') end`;

/** The last part of a path in SQL: what `rtrim` leaves of it without its slashes is the folder. */
const basename = (p: SQL) => sql`substr(${p}, length(rtrim(${p}, replace(${p}, '/', ''))) + 1)`;

/** Every job with what became of its files, as the table `j`. */
const jobTable = sql`
  with agg as (
    select i.job_id as job_id, count(*) as files,
      sum(i.state = 'done') as done,
      sum(i.state = 'failed') as failed,
      sum(i.state in ('parsed', 'matched', 'needs_review', 'ready') and i.excluded = 0) as open,
      count(b.job_item_id) as waiting
    from ${jobItems} i left join ${inbox} b on b.job_item_id = i.id
    group by i.job_id
  ),
  j as (
    select jobs.id as id, jobs.kind as kind, jobs.status as status, jobs.created_at as created_at,
      jobs.source_paths as source_paths, jobs.error as error,
      jobs.progress_done as progress_done, jobs.progress_total as progress_total,
      json_extract(jobs.config_json, '$.check') as check_dir,
      json_extract(jobs.config_json, '$.titleCheck') as title_check,
      coalesce(agg.files, 0) as files, coalesce(agg.done, 0) as done, coalesce(agg.failed, 0) as failed,
      coalesce(agg.open, 0) as open, coalesce(agg.waiting, 0) as waiting
    from ${jobs} left join agg on agg.job_id = jobs.id
  )`;

const outcome = sql`case
  when j.waiting > 0 then 'review'
  when j.status in ('pending', 'scanning', 'matching', 'previewing', 'executing') then 'running'
  when j.status = 'undone' then 'undone'
  when j.status = 'failed' or j.failed > 0 then 'failed'
  when j.status = 'cancelled' then 'cancelled'
  when j.status = 'ready' and j.done = 0 and j.check_dir is null then 'idle'
  else 'done' end`;

/** `jobTypeOf` in SQL, for filtering. */
const type = sql`case
  when j.check_dir is not null then 'check'
  when j.kind in ('quasarr', 'hook') then 'download'
  when j.kind = 'watch' then 'watch'
  else 'workbench' end`;

/** A job can be both: some files wait and others failed. */
const STATE_IS: Record<JobStateFilter, SQL> = {
  review: sql`j.waiting > 0`,
  done: sql`(${outcome}) = 'done'`,
  failed: sql`(j.status = 'failed' or j.failed > 0) and j.status <> 'undone'`,
};

/** The name of a job contains the text: a title, else (without any) the folder or file; a check: the folder. */
function named(search: string): SQL {
  const id = jobNumber(search);
  if (id) return sql`j.id = ${Number(id)}`;
  const titled = sql`exists (select 1 from ${jobItems} i where i.job_id = j.id and (${label}) is not null)`;
  const bySource = sql`exists (select 1 from json_each(j.source_paths) s where ${contains(basename(sql`s.value`), search)})`;
  return sql`case
    when j.check_dir is not null and j.title_check is null then ${contains(basename(sql`j.check_dir`), search)}
    when ${titled} then exists (select 1 from ${jobItems} i where i.job_id = j.id and ${contains(label, search)})
    else ${bySource} end`;
}

/** Everything but the state: what the numbers of the state buttons count. */
function jobWhere(filter: JobFilter): SQL[] {
  const where: SQL[] = [];
  if (filter.from) where.push(sql`j.created_at >= ${filter.from.getTime()}`);
  if (filter.to) where.push(sql`j.created_at < ${filter.to.getTime()}`);
  if (filter.type) where.push(sql`(${type}) = ${filter.type}`);
  if (filter.search?.trim()) where.push(named(filter.search.trim()));
  return where;
}

const whereOf = (parts: SQL[]) => (parts.length ? sql`where ${sql.join(parts, sql` and `)}` : sql``);

type RawJob = {
  id: number;
  kind: JobKind;
  status: string;
  outcome: JobOutcome;
  created_at: number;
  source_paths: string;
  check_dir: string | null;
  title_check: number | null;
  error: string | null;
  files: number;
  done: number;
  failed: number;
  waiting: number;
  open: number;
  progress_done: number;
  progress_total: number;
};

const columns = sql`j.*, (${outcome}) as outcome`;

const lastPart = (p: string) => p.replace(/\/+$/, "").split("/").at(-1) || p;

/** The names and failures of one page of jobs, in two queries whatever its size. */
function describe(db: AnyDb, raw: RawJob[]): JobListRow[] {
  if (!raw.length) return [];
  const ids = sql.join(
    raw.map((r) => sql`${r.id}`),
    sql`, `,
  );
  const titles = new Map<number, string[]>();
  for (const t of db.all<{ job_id: number; label: string }>(
    sql`select distinct i.job_id as job_id, (${label}) as label from ${jobItems} i
      where i.job_id in (${ids}) and (${label}) is not null order by 1, 2`,
  ))
    titles.set(t.job_id, [...(titles.get(t.job_id) ?? []), t.label]);
  const errors = new Map<number, { error: string; n: number }[]>();
  for (const e of db.all<{ job_id: number; error: string; n: number }>(
    sql`select i.job_id as job_id, i.error as error, count(*) as n from ${jobItems} i
      where i.job_id in (${ids}) and i.state = 'failed' and i.error is not null group by 1, 2 order by 1, 3 desc, 2`,
  ))
    errors.set(e.job_id, [...(errors.get(e.job_id) ?? []), { error: e.error, n: e.n }]);
  return raw.map((r) => {
    const paths = JSON.parse(r.source_paths) as string[];
    const found = r.check_dir !== null && r.title_check === null ? undefined : titles.get(r.id);
    const folder = r.check_dir !== null && r.title_check === null ? lastPart(r.check_dir) : undefined;
    const fallback = paths.length ? `${lastPart(paths[0]!)}${paths.length > 1 ? ` +${paths.length - 1}` : ""}` : "";
    return {
      id: r.id,
      kind: r.kind,
      type: jobTypeOf(r.kind, r.check_dir),
      status: r.status,
      outcome: r.outcome,
      name: folder ?? (found ? found.join(", ") : fallback),
      createdAt: new Date(r.created_at),
      files: r.files,
      done: r.done,
      failed: r.failed,
      waiting: r.waiting,
      progressDone: r.progress_done,
      progressTotal: r.progress_total,
      reasons: r.outcome === "failed" || r.failed > 0 ? (r.error ? [{ error: r.error, n: 1 }] : (errors.get(r.id) ?? [])) : [],
    };
  });
}

/** The newest jobs that match, with the numbers for the state buttons over all of them, not only these. */
export function listJobHistory(db: AnyDb, filter: JobFilter, limit: number): JobList {
  const base = jobWhere(filter);
  const [counts] = db.all<{ all: number; review: number; done: number; failed: number }>(
    sql`${jobTable} select count(*) as "all",
      coalesce(sum(${STATE_IS.review}), 0) as review,
      coalesce(sum(${STATE_IS.done}), 0) as done,
      coalesce(sum(${STATE_IS.failed}), 0) as failed
      from j ${whereOf(base)}`,
  ) as [{ all: number; review: number; done: number; failed: number }];
  const where = filter.state ? [...base, STATE_IS[filter.state]] : base;
  const raw = db.all<RawJob>(sql`${jobTable} select ${columns} from j ${whereOf(where)} order by j.id desc limit ${limit}`);
  return { rows: describe(db, raw), total: filter.state ? counts[filter.state] : counts.all, counts };
}

/** What became of these jobs, and whether nothing of them is left to do. */
export function jobOutcomes(db: AnyDb, ids: number[]): Map<number, { row: JobListRow; complete: boolean }> {
  if (!ids.length) return new Map();
  const list = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const raw = db.all<RawJob>(sql`${jobTable} select ${columns} from j where j.id in (${list})`);
  const open = new Map(raw.map((r) => [r.id, r.open]));
  return new Map(
    describe(db, raw).map((row) => [row.id, { row, complete: row.outcome === "done" && open.get(row.id) === 0 && row.failed === 0 }]),
  );
}

/** Which of these jobs have files waiting in the inbox. */
export const inboxJobIds = (db: AnyDb, ids: number[]): Set<number> =>
  new Set(
    ids.length
      ? db
          .selectDistinct({ id: jobItems.jobId })
          .from(inbox)
          .innerJoin(jobItems, eq(inbox.jobItemId, jobItems.id))
          .where(inArray(jobItems.jobId, ids))
          .all()
          .map((r) => r.id)
      : [],
  );

/** Why the files of a job failed, each reason once. */
export const jobFailures = (db: AnyDb, jobId: number): { error: string; n: number }[] =>
  db.all(
    sql`select i.error as error, count(*) as n from ${jobItems} i
      where i.job_id = ${jobId} and i.state = 'failed' and i.error is not null group by 1 order by 2 desc, 1`,
  );

// ---------- actions ----------

export const ACTION_STATES = ["done", "undone"] as const;
export type ActionStateFilter = (typeof ACTION_STATES)[number];

export type ActionFilter = Period & { state?: ActionStateFilter; action?: string; search?: string };

/** What is noted and not known to have happened is in no list. */
const happened = () => or(isNull(operations.undoneAt), ne(operations.undoneAt, OPEN))!;

/** Everything but the state. */
function actionWhere(filter: ActionFilter): SQL[] {
  const where: SQL[] = [happened()];
  if (filter.from) where.push(sql`${operations.executedAt} >= ${filter.from.getTime()}`);
  if (filter.to) where.push(sql`${operations.executedAt} < ${filter.to.getTime()}`);
  if (filter.action) where.push(eq(operations.action, filter.action));
  const search = filter.search?.trim();
  if (search) {
    const id = jobNumber(search);
    where.push(
      id
        ? eq(operations.jobId, Number(id))
        : or(contains(sql`${operations.fromPath}`, search), contains(sql`${operations.toPath}`, search))!,
    );
  }
  return where;
}

const stateWhere = (state: ActionStateFilter | undefined): SQL | undefined =>
  state === "done" ? isNull(operations.undoneAt) : state === "undone" ? sql`${operations.undoneAt} is not null` : undefined;

export function listActionHistory(db: AnyDb, filter: ActionFilter, limit: number) {
  const base = actionWhere(filter);
  const counts = db
    .select({
      all: sql<number>`count(*)`,
      done: sql<number>`coalesce(sum(${operations.undoneAt} is null), 0)`,
      undone: sql<number>`coalesce(sum(${operations.undoneAt} is not null), 0)`,
    })
    .from(operations)
    .where(and(...base))
    .get()!;
  const rows = db
    .select()
    .from(operations)
    .where(and(...base, stateWhere(filter.state)))
    .orderBy(desc(operations.id))
    .limit(limit)
    .all();
  /** The kinds of action that occur at all, whatever is filtered. */
  const actions = db
    .selectDistinct({ action: operations.action })
    .from(operations)
    .where(happened())
    .orderBy(operations.action)
    .all()
    .map((a) => a.action);
  // What undo needs of old tags can be large, and nobody who reads the list needs it
  return { rows: rows.map((r) => ({ ...r, tags: null })), total: filter.state ? counts[filter.state] : counts.all, counts, actions };
}

/** Every action the filter matches that is not undone yet, also beyond any page. */
export const undoableActions = (db: AnyDb, filter: ActionFilter): number[] =>
  db
    .select({ id: operations.id })
    .from(operations)
    .where(and(...actionWhere(filter), stateWhere(filter.state), isNull(operations.undoneAt)))
    .orderBy(desc(operations.id))
    .all()
    .map((o) => o.id);

/** These operations, as far as they are not undone, newest first. */
export function liveOperations(db: AnyDb, ids: number[]) {
  const out: (typeof operations.$inferSelect)[] = [];
  for (let i = 0; i < ids.length; i += 500)
    out.push(
      ...db
        .select()
        .from(operations)
        .where(and(inArray(operations.id, ids.slice(i, i + 500)), isNull(operations.undoneAt)))
        .all(),
    );
  return out.sort((a, b) => b.id - a.id);
}
