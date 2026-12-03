import { RoutedLlm } from "./fake-extraction";

// Stand-ins that let a test hold a job mid-way through a model call.

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `check` holds, or `ms` passes; says which. */
export async function until(check: () => boolean, ms = 2000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await wait(10);
  }
  return check();
}

/** A language model whose extraction answers wait at a gate the test opens. */
export class GatedLlm extends RoutedLlm {
  private open!: () => void;
  gate = new Promise<void>((resolve) => (this.open = resolve));
  waiting = 0;

  release(): void {
    this.open();
  }

  override async json(request: { input: string; name?: string; instructions?: string; schema?: unknown }) {
    if (request.name === "extraction") {
      this.waiting += 1;
      await this.gate;
    }
    return super.json(request);
  }
}
