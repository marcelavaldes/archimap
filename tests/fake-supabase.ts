/**
 * Minimal in-memory stand-in for the PostgREST query builder, enough for the
 * admin routes' actual call shapes:
 *
 *   from(t).select(cols).eq(c, v).single()
 *   from(t).update(payload).eq(c, v).select().single()
 *   from(t).select(cols).eq(c, v).order(col).range(from, to)
 *   from(t).upsert(rows, { onConflict })
 *
 * It exists so a direction flip can be exercised through the real route
 * handler and the resulting rows inspected, rather than asserting on mocks.
 */

export type Row = Record<string, unknown>;

export interface FakeDatabase {
  [table: string]: Row[];
}

export interface FakeStats {
  /** upsert() calls issued — the recompute batches, so 0 means nothing was rewritten. */
  upsertCalls: number;
  /** Rows passed to upsert() across all calls. */
  upsertedRows: number;
  /** update() calls issued against any table. */
  updateCalls: number;
}

interface Result {
  data: Row | Row[] | null;
  error: { message: string } | null;
}

type Op = 'select' | 'update' | 'upsert';

/** The unique key criterion_values upserts conflict on. */
const CONFLICT_KEYS: Record<string, string[]> = {
  criterion_values: ['commune_code', 'criterion_id'],
  criteria: ['id'],
};

function project(row: Row, columns: string[] | null): Row {
  if (!columns || columns.includes('*')) return { ...row };
  const out: Row = {};
  for (const c of columns) out[c] = row[c];
  return out;
}

export function createFakeSupabase(db: FakeDatabase, failUpsert?: (call: number) => string | null) {
  const stats: FakeStats = { upsertCalls: 0, upsertedRows: 0, updateCalls: 0 };

  function from(table: string) {
    const rows = (db[table] ??= []);

    let op: Op = 'select';
    let columns: string[] | null = null;
    let payload: Row | Row[] = {};
    const filters: [string, unknown][] = [];
    let orderBy: string | null = null;
    let bounds: [number, number] | null = null;
    let single = false;

    const matches = (row: Row) => filters.every(([c, v]) => row[c] === v);

    function run(): Result {
      if (op === 'upsert') {
        stats.upsertCalls += 1;
        const batch = payload as Row[];
        const failure = failUpsert?.(stats.upsertCalls) ?? null;
        if (failure) return { data: null, error: { message: failure } };

        const keys = CONFLICT_KEYS[table] ?? ['id'];
        for (const incoming of batch) {
          const existing = rows.find((r) => keys.every((k) => r[k] === incoming[k]));
          // PostgREST's ON CONFLICT DO UPDATE only touches the columns present
          // in the payload — columns the caller omitted survive on the row.
          if (existing) Object.assign(existing, incoming);
          else rows.push({ ...incoming });
        }
        stats.upsertedRows += batch.length;
        return { data: null, error: null };
      }

      if (op === 'update') {
        stats.updateCalls += 1;
        const hit = rows.filter(matches);
        for (const row of hit) Object.assign(row, payload as Row);
        if (single) {
          if (hit.length !== 1) {
            return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned' } };
          }
          return { data: project(hit[0], columns), error: null };
        }
        return { data: hit.map((r) => project(r, columns)), error: null };
      }

      let hit = rows.filter(matches);
      if (orderBy) hit = [...hit].sort((a, b) => String(a[orderBy!]).localeCompare(String(b[orderBy!])));
      if (bounds) hit = hit.slice(bounds[0], bounds[1] + 1);

      if (single) {
        if (hit.length !== 1) {
          return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned' } };
        }
        return { data: project(hit[0], columns), error: null };
      }
      return { data: hit.map((r) => project(r, columns)), error: null };
    }

    const builder = {
      select(cols?: string) {
        if (op !== 'update') op = 'select';
        columns = cols ? cols.split(',').map((c) => c.trim()) : null;
        return builder;
      },
      update(next: Row) {
        op = 'update';
        payload = next;
        return builder;
      },
      // The { onConflict } argument callers pass is ignored: the conflict
      // target is modelled by CONFLICT_KEYS above, per table.
      upsert(next: Row[]) {
        op = 'upsert';
        payload = next;
        return builder;
      },
      eq(column: string, value: unknown) {
        filters.push([column, value]);
        return builder;
      },
      order(column: string) {
        orderBy = column;
        return builder;
      },
      range(start: number, end: number) {
        bounds = [start, end];
        return builder;
      },
      single() {
        single = true;
        return builder;
      },
      then<TResult1 = Result, TResult2 = never>(
        onfulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
      ): PromiseLike<TResult1 | TResult2> {
        return Promise.resolve(run()).then(onfulfilled, onrejected);
      },
    };

    return builder;
  }

  return { from, stats };
}
