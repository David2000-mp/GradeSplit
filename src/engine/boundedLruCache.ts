/**
 * Byte-budgeted and entry-bounded true LRU cache.
 * Prevents unbounded multi-GB renderer RAM accumulation when browsing large 16-bit RAW sessions.
 */
export class BoundedLruCache<K, V> {
  private map = new Map<K, { value: V; bytes: number }>();
  private totalBytes = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number
  ) {}

  get size(): number {
    return this.map.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  has(key: K): boolean {
    return this.map.has(key);
  }

  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    // Promote to most-recently-used
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V, byteSize: number, protectedKey?: K): void {
    const clampedBytes = Math.max(0, Math.round(byteSize));
    const existing = this.map.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.map.delete(key);
    }

    this.map.set(key, { value, bytes: clampedBytes });
    this.totalBytes += clampedBytes;

    // Evict least-recently-used entries until within both entry count and byte budget
    for (const [oldestKey, oldestEntry] of this.map) {
      if (this.map.size <= this.maxEntries && this.totalBytes <= this.maxBytes) break;
      if (oldestKey === key || (protectedKey !== undefined && oldestKey === protectedKey)) {
        continue;
      }
      this.map.delete(oldestKey);
      this.totalBytes -= oldestEntry.bytes;
    }

    // If still over entry limit (only protectedKey left besides new key), keep at least current + protected
    if (this.map.size > this.maxEntries) {
      for (const [oldestKey, oldestEntry] of this.map) {
        if (this.map.size <= this.maxEntries) break;
        if (oldestKey === key) continue;
        this.map.delete(oldestKey);
        this.totalBytes -= oldestEntry.bytes;
      }
    }
  }

  delete(key: K): boolean {
    const existing = this.map.get(key);
    if (!existing) return false;
    this.totalBytes -= existing.bytes;
    return this.map.delete(key);
  }

  retainOnly(validKeys: Set<K>): void {
    for (const [k, entry] of this.map) {
      if (!validKeys.has(k)) {
        this.map.delete(k);
        this.totalBytes -= entry.bytes;
      }
    }
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }
}
