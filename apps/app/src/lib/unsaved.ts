// Which forms on screen hold writing that is not saved. A form registers while
// it does (ui/confirm.ts), and whatever leads away from it asks first.

const held = new Set<symbol>();

/** Marks unsaved writing on screen; call what it returns once it is saved, put back or gone. */
export function holdUnsaved(): () => void {
  const mine = Symbol();
  held.add(mine);
  return () => void held.delete(mine);
}

/** Whether it is all right to go: at once when nothing is held, otherwise what `ask` answers. */
export async function mayLeave(ask: () => Promise<boolean>): Promise<boolean> {
  return held.size === 0 || ask();
}
