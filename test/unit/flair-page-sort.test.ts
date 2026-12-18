import { appendFileSync, mkdirSync, mkdtempSync, promises, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validatePageSortFileFactory } from "@pkcprotocol/pkc-js/page-sorts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import flairPageSort, {
  DEFAULT_SORT_NAME,
  FLAIRS_OPTION,
  LAYOUT_OPTION,
  ORDER_OPTION,
  flairScore,
  flairTexts,
  REFRESH_MS,
  resetSortData,
  sortData,
  splitFlairs,
  validatePageSortSettings
} from "../../src/index.js";
import type { SortDataEntry } from "../../src/index.js";
import { NOW, buildSettings, communityLog, reply, scored } from "./fixtures.js";

const MODS = "Removed by mods";
const ADMINS = "Removed by admins";
const FLAIRS = `${MODS},${ADMINS}`;

// Temp files go under the repository's .tmp/ (AGENTS.md), each test in its own directory
const TMP = join(import.meta.dirname, "..", "..", ".tmp");
const tempDir = (): string => {
  mkdirSync(TMP, { recursive: true });
  return mkdtempSync(join(TMP, "flair-sort-data-"));
};

const lines = (data: Record<string, SortDataEntry | null>): string =>
  Object.entries(data)
    .map((line) => `${JSON.stringify(line)}\n`)
    .join("");
const logText = (data: Record<string, SortDataEntry | null>, generation = "a"): string => `${JSON.stringify({ generation })}\n${lines(data)}`;

// Each test gets its own file: the package caches one map per path
const dataFile = (data: Record<string, SortDataEntry>): string => {
  const file = join(tempDir(), "data.jsonl");
  writeFileSync(file, logText(data));
  return file;
};

const sortOf = (options: Record<string, string>, log = communityLog().log) =>
  flairPageSort({ pageSortSettings: buildSettings({ [FLAIRS_OPTION]: FLAIRS, ...options }), log });
const score = (options: Record<string, string>, args: ReturnType<typeof scored>, replies = [] as ReturnType<typeof reply>[]) =>
  sortOf(options).score({ ...args, options: { [FLAIRS_OPTION]: FLAIRS, ...options }, replies });

beforeEach(resetSortData);

describe("the file", () => {
  it("passes pkc-js's own validation and declares flaired as its key, whatever the entry says", () => {
    expect(() => validatePageSortFileFactory(flairPageSort, { name: "@pkcprotocol/flair-page-sort", log: communityLog().log })).not.toThrow();
    expect(sortOf({})).toMatchObject({ sortName: DEFAULT_SORT_NAME, flat: false, requireReplies: true });
    // The entry's sortName is the owner's and pkc-js resolves it; the file's own key stays the default
    expect(flairPageSort({ pageSortSettings: { ...buildSettings({ [FLAIRS_OPTION]: FLAIRS }), sortName: "hot" }, log: communityLog().log }).sortName).toBe(DEFAULT_SORT_NAME);
    expect(sortOf({}).optionInputs?.map((input) => input.option)).not.toContain("sortName");
  });

  it("is a flat page without the replies when told so, and still needs them to count for hot", () => {
    expect(sortOf({ [LAYOUT_OPTION]: "flat" })).toMatchObject({ flat: true, requireReplies: false });
    expect(sortOf({ [LAYOUT_OPTION]: "flat", [ORDER_OPTION]: "hot" })).toMatchObject({ flat: true, requireReplies: true });
    expect(sortOf({ [LAYOUT_OPTION]: "tree", [ORDER_OPTION]: "best" })).toMatchObject({ flat: false, requireReplies: true });
  });
});

describe("validation", () => {
  const validate = (options: Record<string, string>) => () => validatePageSortSettings({ pageSortSettings: buildSettings(options) });

  it("needs at least one flair, nothing else", () => {
    expect(validate({ [FLAIRS_OPTION]: MODS })).not.toThrow();
    expect(validate({})).toThrow(/flairs/);
    expect(validate({ [FLAIRS_OPTION]: " , " })).toThrow(/flairs/);
    expect(validate({ [FLAIRS_OPTION]: Array.from({ length: 65 }, (_, i) => `f${i}`).join(",") })).toThrow(/maximum is 64/);
    expect(validate({ [FLAIRS_OPTION]: "x".repeat(129) })).toThrow(/maximum is 128/);
  });

  it("rejects an order, layout or weight that can't work", () => {
    expect(validate({ [FLAIRS_OPTION]: MODS, [ORDER_OPTION]: "busiest" })).toThrow(/order/);
    expect(validate({ [FLAIRS_OPTION]: MODS, [LAYOUT_OPTION]: "nested" })).toThrow(/layout/);
    expect(validate({ [FLAIRS_OPTION]: MODS, nativeWeight: "x" })).toThrow(/nativeWeight/);
    expect(validate({ [FLAIRS_OPTION]: MODS, [ORDER_OPTION]: "best", [LAYOUT_OPTION]: "flat", nativeWeight: "2.5" })).not.toThrow();
  });
});

describe("the filter", () => {
  it("keeps a comment that carries one of the flairs, set by a moderator or by the author", () => {
    expect(score({}, scored("QmA", { flairs: [MODS] }))).not.toBeNull();
    expect(score({}, scored("QmB", { flairs: ["Something else"] }))).toBeNull();
    expect(score({}, scored("QmC"))).toBeNull();
    const authorFlaired = scored("QmD");
    authorFlaired.comment = { ...authorFlaired.comment, flairs: [{ text: ADMINS }] };
    expect(score({}, authorFlaired)).not.toBeNull();
    // A moderator's flairs replace the author's
    const overridden = { ...authorFlaired, commentUpdate: { ...authorFlaired.commentUpdate, flairs: [{ text: "Nope" }] } };
    expect(score({}, overridden)).toBeNull();
    expect(flairTexts(overridden)).toEqual(["Nope"]);
  });

  it("on a tree page keeps a comment with a flaired reply anywhere under it, so the chain above a flaired reply stays", () => {
    expect(score({}, scored("QmPost"), [reply("QmMid"), reply("QmGone", { flairs: [MODS] })])).not.toBeNull();
    expect(score({}, scored("QmPost"), [reply("QmMid"), reply("QmOther", { flairs: ["Something else"] })])).toBeNull();
    // Replies the community itself removed still count as flaired: a tombstone keeps its flair
    expect(score({}, scored("QmPost"), [reply("QmGone", { flairs: [MODS], commentUpdate: { removed: true } })])).not.toBeNull();
  });

  it("on a flat page keeps only the flaired comments themselves", () => {
    const flat = { [LAYOUT_OPTION]: "flat" };
    expect(score(flat, scored("QmPost"), [reply("QmGone", { flairs: [MODS] })])).toBeNull();
    expect(score(flat, scored("QmGone", { flairs: [MODS] }))).not.toBeNull();
  });

  it("matches the flairs the options name, exact and trimmed", () => {
    expect(splitFlairs(" a , b,,c ")).toEqual(["a", "b", "c"]);
    expect(score({ [FLAIRS_OPTION]: ADMINS }, scored("QmA", { flairs: [MODS] }))).toBeNull();
    expect(score({ [FLAIRS_OPTION]: ` ${ADMINS} ` }, scored("QmA", { flairs: [ADMINS] }))).not.toBeNull();
    expect(score({}, scored("QmA", { flairs: ["removed by mods"] }))).toBeNull();
  });
});

describe("orders", () => {
  const file = () =>
    dataFile({
      QmPost: { score: 10, createdUtc: NOW - 86400, flairedAt: null },
      QmGonePost: { score: 10, createdUtc: NOW - 3 * 86400, flairedAt: NOW - 2 * 86400 },
      QmGoneReply: { score: 3, createdUtc: NOW - 7200, flairedAt: NOW - 3600 },
      QmOlderGoneReply: { score: 3, createdUtc: NOW - 7200, flairedAt: NOW - 5 * 86400 },
      QmBest: { score: 50, createdUtc: NOW - 100 }
    });

  it("flaired: most recently flaired first, the reply's flairing counting for the thread, the comment's own time without data", () => {
    const options = { sortDataPath: file() };
    const s = (args: ReturnType<typeof scored>, replies?: ReturnType<typeof reply>[]) => score(options, args, replies);
    expect(s(scored("QmPost"), [reply("QmUp"), reply("QmGoneReply", { flairs: [MODS] })])).toBe(NOW - 3600);
    expect(s(scored("QmGonePost", { flairs: [MODS] }), [reply("QmOlderGoneReply", { flairs: [MODS] })])).toBe(NOW - 2 * 86400);
    expect(s(scored("QmNative", { timestamp: NOW - 10, flairs: [MODS] }))).toBe(NOW - 10);
    // The data file is optional: without one every comment ranks by its own time
    expect(score({}, scored("QmGonePost", { timestamp: NOW - 5, flairs: [MODS] }))).toBe(NOW - 5);
  });

  it("new: creation time from the data file, else the comment's own", () => {
    const options = { sortDataPath: file(), [ORDER_OPTION]: "new" };
    expect(score(options, scored("QmGonePost", { flairs: [MODS] }))).toBe(NOW - 3 * 86400);
    expect(score(options, scored("QmNative", { timestamp: NOW - 10, flairs: [MODS] }))).toBe(NOW - 10);
  });

  it("hot: replies present under it, most recently flaired first among equals, votes playing no part", () => {
    const options = { sortDataPath: file(), [ORDER_OPTION]: "hot" };
    const removed = reply("QmGoneReply", { flairs: [MODS] });
    const present = (n: number) => Array.from({ length: n }, (_, i) => reply(`QmUp${i}`));
    const absent = [
      reply("QmR", { commentUpdate: { removed: true } }),
      reply("QmD", { commentUpdate: { edit: { deleted: true } } }),
      reply("QmP", { commentUpdate: { pendingApproval: true } }),
      reply("QmN", { commentUpdate: { approved: false } })
    ];
    const s = (replies: ReturnType<typeof reply>[], args = scored("QmPost")) => score(options, args, replies) as number;
    expect(s([removed, ...present(9), ...absent])).toBeCloseTo(10 + (NOW - 3600) / 1e10, 6);
    const older = s(present(11), scored("QmGonePost", { flairs: [MODS] }));
    expect(older).toBeGreaterThan(s([removed, ...present(9)]));
    const olderTie = s(present(10), scored("QmGonePost", { flairs: [MODS] }));
    expect(olderTie).toBeLessThan(s([removed, ...present(9)]));
    expect(olderTie).toBeGreaterThan(9);
    expect(s([removed], scored("QmPost", { votes: 500 }))).toBe(s([removed]));
    expect(score(options, scored("QmPost"), present(500))).toBeNull();
    expect(s(present(3), scored("QmNative", { timestamp: NOW - 10, flairs: [MODS] }))).toBeCloseTo(3 + (NOW - 10) / 1e10, 6);
  });

  it("best: the data file's score plus weighted native votes, older first among equals", () => {
    const options = { sortDataPath: file(), [ORDER_OPTION]: "best" };
    expect(score(options, scored("QmBest", { flairs: [MODS], votes: 2 }))).toBeCloseTo(52 - (NOW - 100) / 1e10, 12);
    expect(score({ ...options, nativeWeight: "3" }, scored("QmBest", { flairs: [MODS], votes: 2 }))).toBeCloseTo(56 - (NOW - 100) / 1e10, 12);
    expect(score(options, scored("QmNative", { flairs: [MODS], votes: -1 }))).toBeCloseTo(-1 - NOW / 1e10, 12);
    const a = score(options, scored("QmGoneReply", { flairs: [MODS] })) as number;
    const b = score(options, scored("QmOlderGoneReply", { flairs: [MODS] })) as number;
    expect(a).toBe(b); // same score, same creation time
  });
});

describe("flairScore for clients", () => {
  it("re-sorts from the published options and a walked reply tree, without a data file", () => {
    const options = { [FLAIRS_OPTION]: MODS, [ORDER_OPTION]: "hot" };
    const post = scored("QmPost", { timestamp: NOW - 50 });
    expect(flairScore(new Map(), { ...post, options, replies: [reply("QmA"), reply("QmGone", { flairs: [MODS] })] })).toBeCloseTo(2 + (NOW - 50) / 1e10, 6);
    expect(flairScore(new Map(), { ...post, options, replies: [reply("QmA")] })).toBeNull();
  });
});

describe("data file failures, reported through the log pkc-js passes", () => {
  const READ_FAILED = /^sortDataPath could not be read, the flaired and best orders fall back to timestamps and votes:/;
  const REFRESH_FAILED = /^sortDataPath refresh failed, keeping the last good data:/;
  const raw = (text: string): string => {
    const file = join(tempDir(), "data.jsonl");
    writeFileSync(file, text);
    return file;
  };
  const missing = (): string => join(tempDir(), "missing.jsonl");

  afterEach(() => void vi.useRealTimers());

  it("logs nothing when there is no file or the file is good", () => {
    const { log, lines } = communityLog();
    sortOf({}, log);
    sortOf({ sortDataPath: dataFile({ QmA: { score: 1 } }) }, log);
    expect(lines()).toEqual([]);
  });

  it.each([
    ["a missing file", missing, /ENOENT/],
    ["an empty file", () => raw(""), /must start with a header line/],
    ["a header that is not JSON", () => raw("{ not json\n"), /must start with a header line/],
    ["a header without a generation", () => raw('["QmA",{}]\n'), /must start with a header line/],
    ["the JSON object of before 0.2.0", () => raw(JSON.stringify({ QmA: { score: 1 } })), /must start with a header line/],
    ["that object over several lines", () => raw(JSON.stringify({ QmA: { score: 1 } }, null, 2)), /must start with a header line/],
    ["a line that is not JSON", () => raw(`${logText({ QmA: { score: 1 } })}{ not json\n`), /not JSON/],
    ["a line that is not an entry", () => raw(`${logText({})}["QmA", 5]\n`), /per line/]
  ])("logs %s at the first read, path and error included", (_, make, cause) => {
    const path = make();
    const { log, lines } = communityLog();
    sortOf({ sortDataPath: path }, log);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({ level: "error", msg: expect.stringMatching(READ_FAILED) });
    expect(lines()[0]?.msg).toMatch(cause);
    if (cause.source === "ENOENT") expect(lines()[0]?.msg).toContain(path);
  });

  it("tells a later factory call for a broken path, through its own log", () => {
    const path = missing();
    const first = communityLog("firstPublicKey");
    const second = communityLog("secondPublicKey");
    sortOf({ sortDataPath: path }, first.log);
    sortOf({ sortDataPath: path }, second.log);
    expect(first.lines()).toHaveLength(1);
    expect(second.lines()).toEqual([{ level: "error", msg: expect.stringMatching(READ_FAILED) }]);
  });

  it("logs a refresh failure once through the latest caller's log, keeps the last good data, and logs the recovery", async () => {
    // Only the refresh interval is faked: the file reads and vi.waitFor run on real time
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const path = dataFile({ QmPost: { flairedAt: NOW - 3600 } });
    const first = communityLog("firstPublicKey");
    const latest = communityLog("latestPublicKey");
    const options = { sortDataPath: path };
    const sort = sortOf(options, first.log);
    sortOf(options, latest.log);
    const flairedAt = () => sort.score({ ...scored("QmPost", { flairs: [MODS] }), options: { [FLAIRS_OPTION]: FLAIRS, ...options }, replies: [] });
    expect(flairedAt()).toBe(NOW - 3600);

    writeFileSync(path, "{ broken\n");
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await vi.waitFor(() => expect(latest.lines()).toHaveLength(1));
    expect(latest.lines()[0]).toMatchObject({ level: "error", msg: expect.stringMatching(REFRESH_FAILED) });
    expect(flairedAt()).toBe(NOW - 3600);

    // The same failure on the next tick is not repeated
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(latest.lines()).toHaveLength(1);

    // A different failure is
    writeFileSync(path, `${logText({}, "b")}{ broken\n`);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await vi.waitFor(() => expect(latest.lines()).toHaveLength(2));
    expect(latest.lines()[1]?.msg).toMatch(/not JSON/);

    writeFileSync(path, logText({ QmPost: { flairedAt: NOW - 60 } }, "c"));
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await vi.waitFor(() => expect(latest.lines()).toHaveLength(3));
    expect(latest.lines()[2]).toEqual({ level: "log", msg: "sortDataPath refresh succeeded again" });
    expect(flairedAt()).toBe(NOW - 60);
    expect(first.lines()).toEqual([]);
  });

  it("a refresh before any good read says the orders fall back, and its first success is not called a recovery", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const path = missing();
    const { log, lines } = communityLog();
    sortOf({ sortDataPath: path }, log);
    expect(lines()).toHaveLength(1);

    writeFileSync(path, "{ broken\n");
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await vi.waitFor(() => expect(lines()).toHaveLength(2));
    expect(lines()[1]).toMatchObject({ level: "error", msg: expect.stringMatching(/^sortDataPath refresh failed, the flaired and best orders fall back to timestamps and votes:/) });

    writeFileSync(path, logText({ QmPost: { flairedAt: NOW - 60 } }, "c"));
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await vi.waitFor(() => expect(lines()).toHaveLength(3));
    expect(lines()[2]).toEqual({ level: "log", msg: "sortDataPath refresh read the file, its data is in use now" });
  });

  it("tells a later factory call that a failing refresh is serving the last good data, not falling back", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const path = dataFile({ QmPost: { flairedAt: NOW - 3600 } });
    const first = communityLog("firstPublicKey");
    sortOf({ sortDataPath: path }, first.log);
    writeFileSync(path, "{ broken\n");
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await vi.waitFor(() => expect(first.lines()).toHaveLength(1));

    const later = communityLog("laterPublicKey");
    sortOf({ sortDataPath: path }, later.log);
    expect(later.lines()).toEqual([{ level: "error", msg: expect.stringMatching(/^sortDataPath refresh is failing, the last good data is in use:/) }]);
  });
});

describe("data file refresh", () => {
  // Only the refresh interval is faked: the file reads and vi.waitFor run on real time
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const tick = () => vi.advanceTimersByTimeAsync(REFRESH_MS);
  const open = (path: string) => {
    const { log, lines: logged } = communityLog();
    const data = sortData(path, log);
    return { data, logged, score: (cid: string) => data.map.get(cid)?.score };
  };
  // A tick that must change nothing: long enough for a read to have finished
  const settle = async () => {
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 50));
  };
  const big = (n: number): Record<string, SortDataEntry> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`Qm${i}`, { score: i, createdUtc: NOW }]));

  it("does not open a file that has not changed", async () => {
    const path = dataFile({ QmA: { score: 1 } });
    const { data } = open(path);
    const { map } = data;
    const opened = vi.spyOn(promises, "open");
    await settle();
    await settle();
    expect(opened).not.toHaveBeenCalled();
    expect(data.map).toBe(map);
  });

  it("applies appended lines: changed, new and dropped entries, the last line for a CID winning", async () => {
    const path = dataFile({ QmA: { score: 1 }, QmB: { score: 2 }, QmC: { score: 3 } });
    const { score, data, logged } = open(path);
    appendFileSync(path, lines({ QmA: { score: 10 } }) + lines({ QmA: { score: 11 }, QmB: null, QmD: { score: 4 } }));
    await tick();
    await vi.waitFor(() => expect(score("QmD")).toBe(4));
    expect(score("QmA")).toBe(11);
    expect(data.map.has("QmB")).toBe(false);
    expect(score("QmC")).toBe(3);
    expect(logged()).toEqual([]);
  });

  it("reads only the header and the appended lines of a large file, also when a copy replaced it", async () => {
    const path = dataFile(big(20_000));
    const { score } = open(path);
    const real = promises.open;
    let bytes = 0;
    vi.spyOn(promises, "open").mockImplementation(async (...args) => {
      const file = await real(...args);
      const read = file.read.bind(file) as (buffer: Buffer, offset: number, length: number, position: number) => Promise<{ bytesRead: number; buffer: Buffer }>;
      file.read = (async (buffer: Buffer, offset: number, length: number, position: number) => {
        const result = await read(buffer, offset, length, position);
        bytes += result.bytesRead;
        return result;
      }) as typeof file.read;
      return file;
    });
    const change = lines({ Qm7: { score: -7 } });
    // What rsync does: a new file under the same name, the same bytes and then some
    writeFileSync(`${path}.tmp`, logText(big(20_000)) + change);
    renameSync(`${path}.tmp`, path);
    await tick();
    await vi.waitFor(() => expect(score("Qm7")).toBe(-7));
    expect(bytes).toBe(1024 + change.length);
  });

  it("leaves a line without its newline until it is complete", async () => {
    const path = dataFile({ QmA: { score: 1 } });
    const { score, logged } = open(path);
    const line = lines({ QmA: { score: 2 } });
    appendFileSync(path, line.slice(0, 9));
    await settle();
    expect(score("QmA")).toBe(1);
    appendFileSync(path, line.slice(9));
    await tick();
    await vi.waitFor(() => expect(score("QmA")).toBe(2));
    expect(logged()).toEqual([]);
  });

  it("replaces everything when the generation changes, whatever the size", async () => {
    const path = dataFile({ QmA: { score: 1 }, QmB: { score: 2 } });
    const { score, data } = open(path);
    for (const [generation, next] of [["b", { QmB: { score: 20 } }], ["c", big(5000)]] as const) {
      writeFileSync(path, logText(next, generation));
      await tick();
      await vi.waitFor(() => expect(data.map.size).toBe(Object.keys(next).length));
    }
    expect(score("QmA")).toBeUndefined();
    expect(score("Qm4999")).toBe(4999);
  });

  it("serves the old data whole while a new generation is read, and lets other work run in between", async () => {
    const path = dataFile({ QmA: { score: 1 } });
    const { data } = open(path);
    writeFileSync(path, logText(big(50_000), "b"));
    const sizes = new Set<number>();
    let turns = 0;
    await tick();
    while (data.map.size === 1) {
      turns++;
      await new Promise((resolve) => setImmediate(resolve));
      sizes.add(data.map.size);
    }
    expect([...sizes]).toEqual([1, 50_000]);
    expect(turns).toBeGreaterThan(10);
  });

  it("keeps characters that fall across two reads", async () => {
    const cid = (i: number) => `Qm\u00e9\u{1f600}${i}`;
    const data = Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [cid(i), { score: i }]));
    const path = dataFile(data);
    const { data: cache, logged } = open(path);
    expect(cache.map.size).toBe(10_000);
    writeFileSync(path, logText({ ...data, QmLast: { score: 1 } }, "b"));
    await tick();
    await vi.waitFor(() => expect(cache.map.size).toBe(10_001));
    expect([...cache.map.keys()].every((key) => key === "QmLast" || key in data)).toBe(true);
    expect(logged()).toEqual([]);
  });

  it("applies nothing of an append that holds a broken line, and all of it once the file is whole again", async () => {
    const path = dataFile({ QmA: { score: 1 }, QmB: { score: 2 } });
    const { data, logged } = open(path);
    const before = new Map(data.map);
    const good = logText({ QmA: { score: 1 }, QmB: { score: 2 } }) + lines({ QmA: { score: 10 }, QmB: null });
    // The broken line lies past the first read, which applied on its own would have gone through
    const more = lines(big(5000));
    writeFileSync(path, `${good}${more}{ broken\n`);
    await tick();
    await vi.waitFor(() => expect(logged()).toHaveLength(1));
    expect(data.map).toEqual(before);
    writeFileSync(path, good + more);
    await tick();
    await vi.waitFor(() => expect(data.map.size).toBe(5001));
    expect(data.map.get("QmA")?.score).toBe(10);
  });

  it("notices a file renamed into place with the size and time of the one before", async () => {
    const path = dataFile({ QmA: { score: 1 } });
    utimesSync(path, NOW, NOW);
    const { score } = open(path);
    writeFileSync(`${path}.tmp`, logText({ QmA: { score: 2 } }, "b"));
    utimesSync(`${path}.tmp`, NOW, NOW);
    renameSync(`${path}.tmp`, path);
    await tick();
    await vi.waitFor(() => expect(score("QmA")).toBe(2));
  });

  it("reads a broken file once, and an unreadable one again even if it comes back unchanged", async () => {
    const path = dataFile({ QmA: { score: 1 } });
    const { score, logged } = open(path);
    appendFileSync(path, "{ broken\n");
    const opened = vi.spyOn(promises, "open");
    await tick();
    await vi.waitFor(() => expect(logged()).toHaveLength(1));
    await settle();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(score("QmA")).toBe(1);

    writeFileSync(path, logText({ QmA: { score: 2 } }, "b"));
    utimesSync(path, NOW, NOW);
    await tick();
    await vi.waitFor(() => expect(score("QmA")).toBe(2));
    renameSync(path, `${path}.away`);
    await tick();
    await vi.waitFor(() => expect(logged()).toHaveLength(3));
    renameSync(`${path}.away`, path);
    await tick();
    await vi.waitFor(() => expect(logged()).toHaveLength(4));
    expect(logged().map(({ level }) => level)).toEqual(["error", "log", "error", "log"]);
  });
});
