// Can Arda Yetiş
/**
 * Run `body` while a fault is active. The fault is cleared in `finally`, so a failed
 * traffic call or an exception cannot leave the outage on (review stage 1 finding 3).
 * Returns the onset and resolution times of the fault.
 */
export async function withFault(
  enable: () => Promise<void>,
  disable: () => Promise<void>,
  body: () => Promise<void>,
): Promise<{ onset: Date; resolved: Date }> {
  await enable();
  const onset = new Date();
  try {
    await body();
  } finally {
    await disable();
  }
  return { onset, resolved: new Date() };
}
