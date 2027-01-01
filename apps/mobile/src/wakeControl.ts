type WakeActions = { keepAwake(): Promise<void>; allowSleep(): Promise<void> };

/** Keep the last requested state across route changes and late native replies. */
export function createWakeControl(actions: WakeActions) {
  let desired = false;
  let held: boolean | null = false;
  let flight = Promise.resolve();

  function reconcile() {
    const result = flight.then(async () => {
      const target = desired;
      if (target === held) return;
      try {
        if (target) await actions.keepAwake();
        else await actions.allowSleep();
        held = target;
      } catch (error) {
        held = null;
        throw error;
      }
    });
    flight = result.catch(() => undefined);
    return result;
  }

  return {
    request(active: boolean) {
      desired = active;
      return reconcile();
    },
    resume() {
      // A resumed OS window can have lost its flag. Failed releases also need a retry.
      if (desired) held = null;
      return reconcile();
    },
  };
}
