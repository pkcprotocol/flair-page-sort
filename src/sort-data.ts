import { readFileSync, promises as fs } from "node:fs";
import type { PageSortLog, SortDataEntry } from "./types.js";

/** The private option naming the JSON data file: `{ "<cid>": { score, createdUtc, flairedAt } }`. */
export const SORT_DATA_PATH_OPTION = "sortDataPath";
/** How much one native vote counts against one unit of the file's `score`, a number, default 1. */
export const NATIVE_WEIGHT_OPTION = "nativeWeight";

export const REFRESH_MS = 60_000;

export type SortDataMap = ReadonlyMap<string, SortDataEntry>;

interface Cache {
  map: SortDataMap;
  /** The `log` of the latest factory call for this path: the background refresh reports through it. */
  log: PageSortLog;
  /** Whether any read has succeeded: a failure after one keeps that data, a failure before one leaves no data. */
  loaded: boolean;
  /** The last read's failure, cleared by the next read that succeeds. */
  error: unknown;
  timer: ReturnType<typeof setInterval> | undefined;
}

const caches = new Map<string, Cache>();

const READ_FAILED = `${SORT_DATA_PATH_OPTION} could not be read, the flaired and best orders fall back to timestamps and votes:`;

const parse = (text: string): SortDataMap => {
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new TypeError("the data file must hold a JSON object keyed by comment CID");
  return new Map(Object.entries(data as Record<string, SortDataEntry>));
};

const sameError = (a: unknown, b: unknown): boolean =>
  a instanceof Error && b instanceof Error ? a.name === b.name && a.message === b.message : a === b;

const refresh = (cache: Cache, text: string | undefined, error: unknown): void => {
  // Read before parse sets it, so a success can tell a recovery from a first load
  const wasLoaded = cache.loaded;
  if (text !== undefined) {
    try {
      cache.map = parse(text);
      cache.loaded = true;
    } catch (parseError) {
      error = parseError;
    }
  }
  if (error === undefined) {
    if (cache.error !== undefined)
      cache.log(wasLoaded ? `${SORT_DATA_PATH_OPTION} refresh succeeded again` : `${SORT_DATA_PATH_OPTION} refresh read the file, its data is in use now`);
    cache.error = undefined;
    return;
  }
  if (cache.error === undefined || !sameError(cache.error, error))
    cache.log.error(
      wasLoaded
        ? `${SORT_DATA_PATH_OPTION} refresh failed, keeping the last good data:`
        : `${SORT_DATA_PATH_OPTION} refresh failed, the flaired and best orders fall back to timestamps and votes:`,
      error
    );
  cache.error = error;
};

/**
 * The map for one file, shared by every entry that reads it. `score` is sync and gets no database, so the file is
 * read once when the factory runs and refreshed in the background every `REFRESH_MS`; a missing or broken file
 * leaves the last good map (empty to begin with). No path means no data: the filter still works, the orders fall
 * back to timestamps and votes.
 *
 * Failures go to the `log` pkc-js passed the factory, never to a logger of this package's own. The cache is shared,
 * so the refresh reports through the latest caller's `log`, once when the file breaks and once when it recovers; a
 * factory call that finds the file broken reports it through its own `log`.
 */
export function sortData(path: string | undefined, log: PageSortLog): Cache {
  if (!path) return { map: new Map(), log, loaded: false, error: undefined, timer: undefined };
  const cached = caches.get(path);
  if (cached) {
    cached.log = log;
    if (cached.error !== undefined)
      log.error(cached.loaded ? `${SORT_DATA_PATH_OPTION} refresh is failing, the last good data is in use:` : READ_FAILED, cached.error);
    return cached;
  }
  const cache: Cache = { map: new Map(), log, loaded: false, error: undefined, timer: undefined };
  try {
    cache.map = parse(readFileSync(path, "utf8"));
    cache.loaded = true;
  } catch (error) {
    // stays empty until the file appears
    cache.error = error;
    log.error(READ_FAILED, error);
  }
  cache.timer = setInterval(() => {
    fs.readFile(path, "utf8").then(
      (text) => refresh(cache, text, undefined),
      (error: unknown) => refresh(cache, undefined, error)
    );
  }, REFRESH_MS);
  cache.timer.unref();
  caches.set(path, cache);
  return cache;
}

/** For tests: forget every cached file, so a path can be re-read from scratch. */
export const resetSortData = (): void => {
  for (const cache of caches.values()) clearInterval(cache.timer);
  caches.clear();
};

export const nativeWeightOf = (options: Record<string, string> | undefined): number => {
  const weight = Number(options?.[NATIVE_WEIGHT_OPTION] ?? "1");
  return Number.isFinite(weight) ? weight : 1;
};

export const nativeVotes = (commentUpdate: { upvoteCount?: number | undefined; downvoteCount?: number | undefined }): number =>
  (commentUpdate.upvoteCount ?? 0) - (commentUpdate.downvoteCount ?? 0);
