/**
 * Synchronous storage over an asynchronous phone store. The API client and the offline queue read and write
 * synchronously (as they do in the web app); this keeps a copy in memory, loaded once at start, and writes each
 * change through to the phone (SecureStore for the refresh token, AsyncStorage for the rest).
 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The async calls both SecureStore and AsyncStorage can be adapted to. */
export interface AsyncBackend {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export class HydratedStorage implements StorageLike {
  private readonly values = new Map<string, string>();
  /** Writes in order, so a set followed by a remove never lands the other way round. */
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly backend: AsyncBackend,
    private readonly onError: (err: unknown) => void = () => undefined,
  ) {}

  /** Loads the given keys from the phone; call once before the app reads anything. */
  async hydrate(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      try {
        const v = await this.backend.get(key);
        if (v !== null) this.values.set(key, v);
      } catch (err) {
        this.onError(err);
      }
    }
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
    this.enqueue(() => this.backend.set(key, value));
  }

  removeItem(key: string): void {
    this.values.delete(key);
    this.enqueue(() => this.backend.remove(key));
  }

  /** Resolves once every write so far has reached the phone (or failed). */
  flushed(): Promise<void> {
    return this.chain;
  }

  private enqueue(write: () => Promise<void>): void {
    this.chain = this.chain.then(write).catch((err: unknown) => this.onError(err));
  }
}

/** Storage held only in memory, for tests. */
export class MemoryStorage implements StorageLike {
  private readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
}
