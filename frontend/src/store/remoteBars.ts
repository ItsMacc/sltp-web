// remoteBars.ts — one ticker's bars, pulled out of the published bundle with
// HTTP Range reads.
//
// A bundle opens with a JSON header that names every symbol's run, and the
// columns are stored in raw blocks. So a chart needs the header (a few hundred
// kilobytes) plus the six small column runs of its own ticker — about 1-2MB in
// total — instead of the whole 210MB file. That is the difference between a
// chart that opens on a phone over cellular and one that downloads for ten
// minutes and then runs the device out of storage.
//
// The returned object answers the same two calls a local File does (`size`
// and `slice().arrayBuffer()`), so `flat.ts` reads it with no second parser.
// The versioned URL (`?v=`) makes every range immutable at the edge and in the
// browser cache, so a repeat read of one header is answered from disk.

import type { ByteSource } from './flat';
import { getManifest, resolveFileUrl } from './sync';

/** Attempts for one range before the read is called a failure. */
const RANGE_ATTEMPTS = 3;

/** Waits between attempts, growing: a lost packet is not a broken bucket. */
const RETRY_WAIT_MS = [300, 900];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Inclusive start, exclusive end — the shape `Blob.slice` uses. */
async function fetchRange(url: string, start: number, end: number): Promise<ArrayBuffer> {
  if (end <= start) return new ArrayBuffer(0);
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= RANGE_ATTEMPTS; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { Range: `bytes=${start}-${end - 1}` },
      });
      if (res.status !== 206) {
        throw new Error(`Range read failed (${res.status}) for ${start}-${end - 1}`);
      }
      const buffer = await res.arrayBuffer();
      // A short body is the failure mode that used to hide as a blank chart.
      if (buffer.byteLength !== end - start) {
        throw new Error(`Range read was short (${buffer.byteLength} of ${end - start} bytes)`);
      }
      return buffer;
    } catch (error) {
      lastError = error;
      const wait = RETRY_WAIT_MS[attempt - 1];
      if (attempt < RANGE_ATTEMPTS && wait) await sleep(wait);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Range read failed');
}

/** One source per bundle for the current dataset version. */
const sources = new Map<string, ByteSource>();
let sourceVersion: string | null = null;

/**
 * A bundle read over the network. Resolves once, then every `slice()` of it
 * costs one Range request. The object is cached per key, so the parsed header
 * and the browser's own cache are reused across charts in a session.
 */
export async function bundleSource(key: string): Promise<ByteSource> {
  const manifest = getManifest();
  if (!manifest) throw new Error('The market manifest is not loaded yet');
  if (sourceVersion !== manifest.version) {
    sourceVersion = manifest.version;
    sources.clear();
  }
  const known = sources.get(key);
  if (known) return known;

  const entry = manifest.files.find((file) => file.key === key);
  if (!entry) throw new Error(`Unknown market file: ${key}`);
  const url = await resolveFileUrl(key);
  const size = entry.bytes;

  const source: ByteSource = {
    size,
    slice(start: number, end = size) {
      const from = Math.max(0, Math.floor(start));
      const to = Math.min(size, Math.ceil(end));
      return { arrayBuffer: () => fetchRange(url, from, to) };
    },
  };
  sources.set(key, source);
  return source;
}
