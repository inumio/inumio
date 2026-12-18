interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

let active = 0;
const waiters: Waiter[] = [];

function drain(max: number): void {
  if (active >= max) return;
  const next = waiters.shift();
  if (!next) return;
  clearTimeout(next.timer);
  active += 1;
  next.resolve();
}

/**
 * Cap concurrent engine calls. A waiter that cannot get a slot within the queue
 * window is refused rather than left hanging. Queue state is per process; a
 * restart clears it.
 */
export async function withEngineSlot<T>(
  maxInflight: number,
  waitMs: number,
  task: () => Promise<T>,
): Promise<T> {
  const max = Math.max(1, Math.trunc(maxInflight));
  if (active >= max) {
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error('the AI queue wait was exceeded'));
        }, Math.max(1, waitMs)),
      };
      waiters.push(waiter);
    });
  } else {
    active += 1;
  }
  try {
    return await task();
  } finally {
    active = Math.max(0, active - 1);
    drain(max);
  }
}
