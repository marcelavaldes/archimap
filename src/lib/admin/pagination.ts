/**
 * PostgREST caps an unbounded select at 1,000 rows, silently. Every admin read
 * that can span the full commune population has to page, so the walk lives
 * here once rather than being re-implemented per call site — an unpaginated
 * select is what scored the whole country against 3% of it (fixed in ee697cd).
 */

/** Read every row of a paginated PostgREST query by following .range() pages until exhausted. */
export async function fetchAllRows<T>(
  query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const PAGE = 1000;
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    if (!data?.length) break;
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return out;
}
