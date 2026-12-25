export const ROWS_PER_PAGE = 10

/** One page of the rows that match; a page that no longer exists becomes the last one. */
export function pageOf(ids: readonly string[], filter: string, wanted: number, textOf: (id: string) => string = (id) => id): { shown: string[]; page: number; pages: number; total: number } {
  const query = filter.trim().toLowerCase()
  const matching = ids.filter((id) => textOf(id).toLowerCase().includes(query))
  const pages = Math.max(1, Math.ceil(matching.length / ROWS_PER_PAGE))
  const page = Math.min(Math.max(0, wanted), pages - 1)
  return { shown: matching.slice(page * ROWS_PER_PAGE, (page + 1) * ROWS_PER_PAGE), page, pages, total: matching.length }
}
