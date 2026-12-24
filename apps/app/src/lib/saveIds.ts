/**
 * The client_uid for each try at saving a form. The same thing sent again, as
 * after a lost reply, goes under the same id, so it is kept once. A changed one
 * gets a new id: the earlier try may have been kept without its answer arriving.
 */
export function saveIds(newId: () => string): (body: object) => string {
  let last: { text: string; uid: string } | null = null;
  return (body) => {
    const text = JSON.stringify(body);
    if (last?.text !== text) last = { text, uid: newId() };
    return last.uid;
  };
}
