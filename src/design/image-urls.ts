import { t } from "../i18n";

// Image views resolve blob URLs, but native canvas and clipboard APIs need
// encoded image bytes. Callers keep their URL lease until this read completes.
export async function resolveBlobImageSource(source: string): Promise<string> {
  if (!source.startsWith("blob:")) return source;
  const response = await fetch(source);
  if (!response.ok) throw new Error(`Image readback failed (${response.status})`);
  const blob = await response.blob();
  const mediaType = /^image\/[a-z0-9.+-]+$/i.test(blob.type) ? blob.type : "image/png";
  return `data:${mediaType};base64,${Buffer.from(await blob.arrayBuffer()).toString("base64")}`;
}

export interface ImageUrlLease {
  readonly source: string;
  retain(): ImageUrlLease;
  release(): void;
}

interface ImageUrlCacheOptions<T> {
  maxBytes: number;
  maxEntries: number;
  sizeOf(value: T): number;
  createUrl(value: T): string;
  revokeUrl(source: string): void;
}

interface ImageUrlEntry {
  source: string;
  bytes: number;
  leases: number;
  retain: boolean;
}

interface PendingImageUrl {
  result: Promise<ImageUrlEntry>;
  reservation: { leases: number };
}

export function createImageUrlCache<T>(options: ImageUrlCacheOptions<T>) {
  const entries = new Map<string, ImageUrlEntry>();
  const pending = new Map<string, PendingImageUrl>();
  let totalBytes = 0;

  const touch = (key: string, entry: ImageUrlEntry) => {
    entries.delete(key);
    entries.set(key, entry);
  };

  const evict = (incomingBytes: number, incomingEntries = 1) => {
    for (const [key, entry] of entries) {
      if (totalBytes + incomingBytes <= options.maxBytes && entries.size + incomingEntries <= options.maxEntries) break;
      if (entry.leases > 0) continue;
      entries.delete(key);
      totalBytes -= entry.bytes;
      options.revokeUrl(entry.source);
    }
    return totalBytes + incomingBytes <= options.maxBytes && entries.size + incomingEntries <= options.maxEntries;
  };

  const acquire = async (key: string, load: () => Promise<T>, retain = true): Promise<ImageUrlLease> => {
    let entry = entries.get(key);
    if (entry) {
      entry.leases += 1;
      touch(key, entry);
      return lease(key, entry);
    }

    let request = pending.get(key);
    if (request) {
      request.reservation.leases += 1;
    } else {
      const reservation = { leases: 1 };
      const result = Promise.resolve().then(load).then((value) => {
        const bytes = options.sizeOf(value);
        if (!Number.isFinite(bytes) || bytes <= 0 || bytes > options.maxBytes || !evict(bytes)) {
          throw new Error(t("design.imageCacheFull"));
        }
        const created: ImageUrlEntry = { source: options.createUrl(value), bytes, leases: reservation.leases, retain };
        totalBytes += bytes;
        entries.set(key, created);
        return created;
      }).finally(() => {
        pending.delete(key);
      });
      request = { result, reservation };
      pending.set(key, request);
    }
    entry = await request.result;
    touch(key, entry);
    return lease(key, entry);
  };

  const lease = (key: string, entry: ImageUrlEntry): ImageUrlLease => {
    let released = false;
    return {
      source: entry.source,
      retain() {
        if (released) throw new Error("Cannot retain a released image URL");
        entry.leases += 1;
        touch(key, entry);
        return lease(key, entry);
      },
      release() {
        if (released) return;
        released = true;
        entry.leases = Math.max(0, entry.leases - 1);
        if (entries.get(key) !== entry) return;
        if (!entry.retain && entry.leases === 0) {
          entries.delete(key);
          totalBytes -= entry.bytes;
          options.revokeUrl(entry.source);
        } else touch(key, entry);
      },
    };
  };

  return { acquire };
}
