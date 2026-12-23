import { execFile } from "node:child_process";
import { closeSync, constants, open, linkSync, lstatSync, openSync, renameSync, statSync, unlinkSync, utimesSync, writeSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { privatePipePrefix, removeIfPipe, removePrivatePipes } from "./state.js";
import type { MountOptions, SecretMount } from "./types.js";

const run = promisify(execFile);
const openAsync = promisify(open);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const errorCode = (err: unknown) => (err as NodeJS.ErrnoException).code;

/** Waiting for a reader holds one of libuv's four threads, which DNS lookups also need. */
export const MAX_PIPE_MOUNTS = 3;

const CHECK_INTERVAL_MS = 1000;
/** Pipes made ahead: a burst of readers shouldn't have to wait for `mkfifo` to start. */
const SPARE_PIPES = 8;

/**
 * Serves content through a named pipe at `path`.
 *
 * Every reader gets a pipe of its own: as soon as one opens the pipe, a fresh pipe is renamed over
 * the path and the content is written to the old, now unreachable, one. Reusing a single pipe
 * can't be made reliable: a writer that reopens it before the first reader has seen EOF sends that
 * reader the content twice. Readers that open it at practically the same moment can still end up
 * on one pipe, where one gets the content and the others an empty file; that's inherent to pipes,
 * and what the fuse backend is for.
 *
 * It also keeps file watchers quiet. The replacement carries the same mtime until the secrets
 * change, so a dev server that restarts when `.env` changes isn't restarted by its own reads.
 *
 * Each pipe has a second, private name (a hard link in `.vaultic/`) and is only ever opened through
 * that. So a regular file someone puts at `path` can never receive the secrets, and the blocked
 * open below can always be woken: Node can't exit while a thread is stuck in it, even if `path`
 * itself was deleted.
 */
export async function mountPipe(opts: MountOptions): Promise<SecretMount> {
  const { path: target, maxReads } = opts;
  const sameDevice = statSync(opts.stateDir).dev === statSync(path.dirname(target)).dev;
  const prefix = privatePipePrefix(opts.stateDir, target, sameDevice);
  const swapPath = `${prefix}swap`;

  let content = opts.content;
  let mtime = new Date();
  let reads = 0;
  let stopped = false;
  let failure: Error | null = null;
  let wakeFd: number | null = null;
  const serving = new Set<Promise<void>>();

  const spares: string[] = [];
  let made = 0;
  let refilling: Promise<void> | null = null;
  function refill(): Promise<void> {
    const paths = Array.from({ length: SPARE_PIPES }, () => `${prefix}${made++}`);
    refilling = run("mkfifo", ["-m", "600", ...paths])
      .then(() => void spares.push(...paths))
      .finally(() => (refilling = null));
    refilling.catch(() => {}); // surfaced where it's awaited, or by the next attempt
    return refilling;
  }
  // Watchers such as chokidar also treat atime <= mtime as a change, hence the later atime.
  const stamp = (p: string) => utimesSync(p, new Date(mtime.getTime() + 1000), mtime);

  await refill();
  let current = spares.shift()!;
  try {
    stamp(current);
    linkSync(current, target); // fails rather than overwrites
  } catch (err) {
    removePrivatePipes(prefix);
    throw err;
  }

  const isCurrent = () => {
    try {
      return lstatSync(target).ino === lstatSync(current).ino;
    } catch {
      return false;
    }
  };

  async function serve(fd: number): Promise<void> {
    const copy = Buffer.from(content);
    try {
      let offset = 0;
      while (offset < copy.length && !stopped) {
        try {
          offset += writeSync(fd, copy, offset);
        } catch (err) {
          if (errorCode(err) !== "EAGAIN") return; // EPIPE: the reader left
          await sleep(5);
        }
      }
    } finally {
      copy.fill(0);
      closeSync(fd);
    }
  }

  async function loop(): Promise<void> {
    while (!stopped) {
      if (spares.length === 0) await (refilling ?? refill());
      else if (spares.length <= SPARE_PIPES / 2 && !refilling) void refill();
      if (stopped) break;

      // Blocks until a reader arrives. From here to the rename nothing may be awaited: until then,
      // other readers end up on the same pipe.
      const waiter = await openAsync(current, constants.O_WRONLY);
      let fd: number;
      try {
        if (stopped) break;
        // A second, non-blocking writer: a reader that stalls mustn't tie up a thread.
        fd = openSync(current, constants.O_WRONLY | constants.O_NONBLOCK);
      } catch (err) {
        if (errorCode(err) === "ENXIO") continue; // the reader already left
        throw err;
      } finally {
        closeSync(waiter);
      }

      reads++;
      const served = current;
      if (maxReads !== null && reads >= maxReads) {
        if (isCurrent()) unlinkSync(target);
        removeIfPipe(served);
        await serve(fd);
        break;
      }
      const replacement = spares.shift()!;
      if (isCurrent()) {
        stamp(replacement);
        linkSync(replacement, swapPath);
        renameSync(swapPath, target);
      } else {
        failure = replacedError();
      }
      removeIfPipe(served);
      current = replacement;
      const job = serve(fd).finally(() => serving.delete(job));
      serving.add(job);
      if (failure) break;
    }
    await Promise.all(serving);
    if (failure) throw failure;
  }

  function replacedError(): Error {
    return new Error(`${target} was removed or replaced while it was mounted`);
  }

  function close(): void {
    if (stopped) return;
    stopped = true;
    clearInterval(checker);
    if (isCurrent()) unlinkSync(target);
    try {
      wakeFd = openSync(current, constants.O_RDONLY | constants.O_NONBLOCK);
    } catch {
      // out of reads: nothing is waiting
    }
    removePrivatePipes(prefix);
    content.fill(0);
  }

  const checker = setInterval(() => {
    if (stopped || isCurrent()) return;
    if (maxReads !== null && reads >= maxReads) return;
    failure = replacedError();
    close();
  }, CHECK_INTERVAL_MS);

  const done = loop().finally(async () => {
    close();
    await refilling?.catch(() => {});
    removePrivatePipes(prefix); // some may have been in the making
    if (wakeFd !== null) closeSync(wakeFd);
  });

  return {
    done,
    close,
    update(updated) {
      content.fill(0);
      content = updated;
      mtime = new Date();
      // Lets watchers see the change without waiting for the next read.
      if (!stopped && isCurrent()) stamp(target);
    },
  };
}
