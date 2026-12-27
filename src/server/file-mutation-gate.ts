import fs from 'node:fs';

export interface FileMutationGateOptions {
  /** Called when a deletion queued behind a snapshot fence cannot be applied. */
  onDeleteError?: (error: unknown, file: string) => void;
}

/**
 * Coordinates the short file-mutation fence used by the online backup snapshot
 * hook.
 *
 * Upload files are write-once: the application writes a new random name, records
 * it in SQLite, and removes an old file only after the row that named it is gone.
 * A snapshot can therefore freeze the upload tree while SQLite takes an online
 * backup: new file writes wait for the fence, and file deletions are queued until
 * it ends. The logical point is the SQLite snapshot; every file a row in that
 * snapshot can name was already present and cannot be removed inside the fence.
 *
 * This gate is deliberately not a general reentrant mutex. A writer must release
 * the token returned by acquireWrite() before acquiring it again.
 */
export class FileMutationGate {
  private fencePending = false;
  private fenceActive = false;
  private activeWriters = 0;
  private fenceWaiter: (() => void) | undefined;
  private readonly waitingWriters: Array<() => void> = [];
  private readonly deferredDeletes = new Set<string>();
  private readonly onDeleteError: (error: unknown, file: string) => void;

  constructor(options: FileMutationGateOptions = {}) {
    this.onDeleteError = options.onDeleteError ?? ((error, file) => {
      console.error(`could not remove ${file} after a snapshot`, error);
    });
  }

  isFenced(): boolean {
    return this.fencePending || this.fenceActive;
  }

  /**
   * Wait for active file writes to finish, then stop new writes and queue
   * deletions. Exactly one snapshot fence may be active at a time.
   */
  async beginFence(): Promise<void> {
    if (this.fencePending || this.fenceActive) {
      throw new Error('a file-mutation fence is already active');
    }
    this.fencePending = true;
    if (this.activeWriters > 0) {
      await new Promise<void>((resolve) => {
        this.fenceWaiter = resolve;
      });
    }
    this.fencePending = false;
    this.fenceActive = true;
  }

  /** Release the fence, apply deferred deletions, and let queued writers resume. */
  endFence(): void {
    if (!this.fenceActive) throw new Error('no file-mutation fence is active');
    this.fenceActive = false;
    const pending = [...this.deferredDeletes];
    this.deferredDeletes.clear();
    for (const file of pending) {
      try {
        fs.rmSync(file, { force: true });
      } catch (error) {
        this.onDeleteError(error, file);
      }
    }
    const waiters = this.waitingWriters.splice(0);
    for (const wake of waiters) wake();
  }

  /**
   * Hold the file-write side of the fence while a new upload-like file is written.
   * The caller must call the returned function exactly once; it is safe to call it
   * more than once.
   */
  async acquireWrite(): Promise<() => void> {
    while (this.fencePending || this.fenceActive) {
      await new Promise<void>((resolve) => {
        this.waitingWriters.push(resolve);
      });
    }
    this.activeWriters += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeWriters -= 1;
      if (this.activeWriters === 0 && this.fencePending && this.fenceWaiter) {
        const wake = this.fenceWaiter;
        this.fenceWaiter = undefined;
        wake();
      }
    };
  }

  /**
   * Delete a file now, or queue it if a snapshot fence is pending or active.
   * Callers keep their existing error-handling policy when no fence is active.
   */
  deleteFile(file: string): void {
    if (this.fencePending || this.fenceActive) {
      this.deferredDeletes.add(file);
      return;
    }
    fs.rmSync(file, { force: true });
  }
}
