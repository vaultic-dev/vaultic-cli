import type { ExportFormat } from "../formats.js";

export const MOUNT_FORMATS = ["dotenv", "json", "yaml", "shell"] as const satisfies readonly ExportFormat[];
export type MountFormat = (typeof MOUNT_FORMATS)[number];

export const MOUNT_BACKENDS = ["pipe", "fuse"] as const;
export type MountBackend = (typeof MOUNT_BACKENDS)[number];

/** One path being served from memory. Backends never write `content` to disk. */
export interface SecretMount {
  /** Swaps in newly fetched content; readers already being served keep the old version. */
  update(content: Buffer): void;
  /** Removes the mount. Synchronous and safe to call twice, so it can run in an `exit` handler. */
  close(): void;
  /** Settles once the mount is gone: closed, out of reads, or (rejected) broken. */
  readonly done: Promise<void>;
}

export interface MountOptions {
  /** Absolute path the application reads. */
  path: string;
  content: Buffer;
  /** The mount disappears after this many opens. */
  maxReads: number | null;
  /** Directory for the backend's own bookkeeping (`.vaultic/`). */
  stateDir: string;
}
