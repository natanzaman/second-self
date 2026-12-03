/** db/<time>.ok: written only once the dump beside it (db/<time>.dump.age) is known to be whole. */
export function markerKey(dump: string): string {
  return dump.replace(/\.dump\.age$/, ".ok");
}
