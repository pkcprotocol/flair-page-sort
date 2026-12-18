import { closeSync, fstatSync, openSync, readSync, promises as fs, type Stats } from "node:fs";
import type { PageSortLog, SortDataEntry } from "./types.js";

/** The private option naming the data file: a header line, then one `["<cid>", { score, createdUtc, flairedAt }]` per line. */
export const SORT_DATA_PATH_OPTION = "sortDataPath";
/** How much one native vote counts against one unit of the file's `score`, a number, default 1. */
export const NATIVE_WEIGHT_OPTION = "nativeWeight";

export const REFRESH_MS = 60_000;

/** Bytes read and parsed at a time. The background refresh awaits each read, so the event loop runs in between. */
const CHUNK_BYTES = 64 * 1024;
/** The header line has to end within this many bytes. */
const MAX_HEADER_BYTES = 1024;
const NEWLINE = 0x0a;

export type SortDataMap = ReadonlyMap<string, SortDataEntry>;

/** How far a file was read: appended lines continue from `offset` as long as the file is still of this `generation`. */
interface Position {
  generation: string;
  /** Just after the last complete line that was applied. */
  offset: number;
}

/** Tells a file from an earlier read of it. The inode gives away one renamed into place with the same size and time. */
interface FileVersion {
  ino: number;
  mtimeMs: number;
  size: number;
}

const versionOf = ({ ino, mtimeMs, size }: Stats): FileVersion => ({ ino, mtimeMs, size });
const sameVersion = (a: FileVersion, b: FileVersion): boolean => a.ino === b.ino && a.mtimeMs === b.mtimeMs && a.size === b.size;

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

interface FileCache extends Cache {
  map: Map<string, SortDataEntry>;
  position: Position | undefined;
  /** The file as last read, its content good or not. Unset after a failed read, so that one is always retried. */
  seen: FileVersion | undefined;
  refreshing: boolean;
}

const caches = new Map<string, FileCache>();

const READ_FAILED = `${SORT_DATA_PATH_OPTION} could not be read, the flaired and best orders fall back to timestamps and votes:`;

const NO_HEADER = 'the data file must start with a header line { "generation": "<id>" } (a single JSON object keyed by CID is the format before 0.2.0)';

/** The content is wrong, as opposed to the file being unreadable: reading the same bytes again can't help. */
class SortDataFormatError extends TypeError {
  override name = "SortDataFormatError";
}

const parseLine = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch (error) {
    throw new SortDataFormatError(`the data file holds a line that is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** The position after the header, from the first bytes of the file. */
const parseHeader = (start: Buffer): Position => {
  const end = start.indexOf(NEWLINE);
  if (end === -1) throw new SortDataFormatError(NO_HEADER);
  let header: unknown;
  try {
    header = JSON.parse(start.toString("utf8", 0, end));
  } catch {
    // no header either
  }
  const generation = header && typeof header === "object" && "generation" in header ? header.generation : undefined;
  if (typeof generation !== "string" || !generation) throw new SortDataFormatError(NO_HEADER);
  return { generation, offset: end + 1 };
};

/** Takes one entry, or null for a CID to drop. */
type TakeEntry = (cid: string, entry: SortDataEntry | null) => void;

const intoMap =
  (map: Map<string, SortDataEntry>): TakeEntry =>
  (cid, entry) => {
    if (entry === null) map.delete(cid);
    else map.set(cid, entry);
  };

const readLine = (line: string, take: TakeEntry): void => {
  if (!line) return;
  const parsed = parseLine(line);
  const [cid, entry] = Array.isArray(parsed) ? (parsed as unknown[]) : [];
  if (typeof cid !== "string" || typeof entry !== "object" || Array.isArray(entry))
    throw new SortDataFormatError('the data file must hold one ["<cid>", { ... }] (or null for an entry to drop) per line');
  take(cid, entry as SortDataEntry | null);
};

/**
 * Hands on the entries of consecutive chunks, moving `position` past each complete line. A last line without its
 * newline is still being written: it is left for the next read.
 */
const lineReader = (position: Position, take: TakeEntry): ((chunk: Buffer) => void) => {
  let rest: Buffer = Buffer.alloc(0);
  return (chunk) => {
    const bytes = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    const end = bytes.lastIndexOf(NEWLINE) + 1;
    for (const line of bytes.toString("utf8", 0, end).split("\n")) readLine(line, take);
    position.offset += end;
    rest = Buffer.from(bytes.subarray(end));
  };
};

/** The whole file in one go, for the factory: the first pages must not be built before the data is there. */
const loadSync = (cache: FileCache, path: string): void => {
  const fd = openSync(path, "r");
  try {
    const version = versionOf(fstatSync(fd));
    const { size } = version;
    const read = (from: number, length: number): Buffer => {
      const buffer = Buffer.allocUnsafe(length);
      return buffer.subarray(0, readSync(fd, buffer, 0, length, from));
    };
    const start = read(0, MAX_HEADER_BYTES);
    cache.seen = version;
    const map = new Map<string, SortDataEntry>();
    const position = parseHeader(start);
    const readChunk = lineReader(position, intoMap(map));
    for (let at = position.offset; at < size; ) {
      const chunk = read(at, Math.min(CHUNK_BYTES, size - at));
      if (!chunk.length) break;
      readChunk(chunk);
      at += chunk.length;
    }
    cache.map = map;
    cache.position = position;
  } finally {
    closeSync(fd);
  }
};

/**
 * Reads what changed since the last read: nothing when the file is the same, the appended lines when it grew, all of
 * it when its generation changed. Returns whether the file was read.
 */
const readChanges = async (cache: FileCache, path: string): Promise<boolean> => {
  if (cache.seen && sameVersion(cache.seen, versionOf(await fs.stat(path)))) return false;
  const file = await fs.open(path, "r");
  try {
    const version = versionOf(await file.stat());
    const { size } = version;
    const read = async (from: number, length: number): Promise<Buffer> => {
      const { buffer, bytesRead } = await file.read(Buffer.allocUnsafe(length), 0, length, from);
      return buffer.subarray(0, bytesRead);
    };
    const start = await read(0, MAX_HEADER_BYTES);
    cache.seen = version;
    const header = parseHeader(start);
    const known = cache.position;
    const appended = known?.generation === header.generation && size >= known.offset;
    const position = appended ? { ...known } : header;
    // Nothing reaches the sorts before the whole read went through: a new generation is built aside and swapped in,
    // appended entries are held back, so a broken line among them leaves the last good data as it was
    const map = new Map<string, SortDataEntry>();
    const changes: Parameters<TakeEntry>[] = [];
    const readChunk = lineReader(position, appended ? (...change) => void changes.push(change) : intoMap(map));
    for (let at = position.offset; at < size; ) {
      const chunk = await read(at, Math.min(CHUNK_BYTES, size - at));
      if (!chunk.length) break;
      readChunk(chunk);
      at += chunk.length;
    }
    if (appended) for (const change of changes) intoMap(cache.map)(...change);
    else cache.map = map;
    cache.position = position;
    return true;
  } finally {
    await file.close();
  }
};

const sameError = (a: unknown, b: unknown): boolean =>
  a instanceof Error && b instanceof Error ? a.name === b.name && a.message === b.message : a === b;

const report = (cache: FileCache, error: unknown): void => {
  // Read before it is set, so a success can tell a recovery from a first load
  const wasLoaded = cache.loaded;
  if (error === undefined) {
    cache.loaded = true;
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

const refresh = async (cache: FileCache, path: string): Promise<void> => {
  // A read slower than the interval is left to finish
  if (cache.refreshing) return;
  cache.refreshing = true;
  try {
    if (await readChanges(cache, path)) report(cache, undefined);
  } catch (error) {
    if (!(error instanceof SortDataFormatError)) cache.seen = undefined;
    report(cache, error);
  } finally {
    cache.refreshing = false;
  }
};

/**
 * The map for one file, shared by every entry that reads it. `score` is sync and gets no database, so the file is
 * read once when the factory runs and checked in the background every `REFRESH_MS`, where only the lines appended
 * since are read; a missing or broken file leaves the last good map (empty to begin with). No path means no data: the filter still works, the orders fall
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
  const cache: FileCache = {
    map: new Map(),
    log,
    loaded: false,
    error: undefined,
    timer: undefined,
    position: undefined,
    seen: undefined,
    refreshing: false
  };
  try {
    loadSync(cache, path);
    cache.loaded = true;
  } catch (error) {
    // stays empty until the file is good
    if (!(error instanceof SortDataFormatError)) cache.seen = undefined;
    cache.error = error;
    log.error(READ_FAILED, error);
  }
  cache.timer = setInterval(() => void refresh(cache, path), REFRESH_MS);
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
