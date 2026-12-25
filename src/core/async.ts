/**
 * Runs `work` one call at a time.
 *
 * Asking while it runs gets one more run after it, however many ask, and everybody who asked
 * is answered when that one ends. `work` must not reject.
 */
export function oneAtATime(work: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  let again = false;
  const run = async (): Promise<void> => {
    do {
      again = false;
      await work();
    } while (again);
    running = undefined;
  };
  return () => {
    if (running) again = true;
    else running = run();
    return running as Promise<void>;
  };
}
