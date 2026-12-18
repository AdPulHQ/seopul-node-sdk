import {
  DEFAULT_CACHE_TTL_SECONDS,
  DEFAULT_MAX_CACHE_ENTRIES,
  DEFAULT_MAX_CACHE_ENTRY_BYTES,
} from './config.js';

export interface SeopulCacheOptions {
  maxEntries?: number;
  maxEntryBytes?: number;
  ttlSeconds?: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

function estimateByteSize(value: unknown): number {
  if (typeof value === 'string') {
    return Buffer.byteLength(value, 'utf8');
  }
  if (Buffer.isBuffer(value)) {
    return value.byteLength;
  }
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export class SeopulCache<T> {
  private readonly maxEntries: number;
  private readonly maxEntryBytes: number;
  private readonly ttlMs: number;
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private generation = 0;

  constructor(options: SeopulCacheOptions = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
    this.maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_CACHE_ENTRY_BYTES;
    this.ttlMs = (options.ttlSeconds ?? DEFAULT_CACHE_TTL_SECONDS) * 1000;
  }

  get(key: string): T | undefined {
    if (this.ttlMs <= 0) {
      return undefined;
    }

    const entry = this.store.get(key);
    if (!entry) {
      return undefined;
    }

    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }

    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): boolean {
    if (this.ttlMs <= 0 || this.maxEntries <= 0 || this.maxEntryBytes <= 0) {
      return false;
    }

    const byteSize = estimateByteSize(value);
    if (byteSize > this.maxEntryBytes) {
      return false;
    }

    if (this.store.has(key)) {
      this.store.delete(key);
    }

    while (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.store.delete(oldestKey);
    }

    this.store.set(key, {
      value,
      expiresAt: Date.now() + this.ttlMs,
    });
    return true;
  }

  async getOrLoad(
    key: string,
    loader: () => Promise<T>,
    shouldCache?: (value: T) => boolean,
  ): Promise<T> {
    const cached = this.get(key);
    if (cached !== undefined) {
      return cached;
    }

    const existing = this.inFlight.get(key);
    if (existing) {
      return existing;
    }

    const startGen = this.generation;
    const promise = (async () => {
      const value = await loader();
      if (
        this.generation === startGen &&
        this.ttlMs > 0 &&
        (!shouldCache || shouldCache(value))
      ) {
        this.set(key, value);
      }
      return value;
    })();

    this.inFlight.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    }
  }

  clear(): void {
    this.generation += 1;
    this.store.clear();
    this.inFlight.clear();
  }

  get size(): number {
    return this.store.size;
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }
}
