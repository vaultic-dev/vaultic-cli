import { z } from 'zod';
import { PermissionSchema } from './permissions.js';

// ---------- Folders inside environments (docs/features/14-folders.md) ----------

export const ROOT_FOLDER = '/';
export const SECRET_FOLDER_MAX_DEPTH = 10;
export const SECRET_FOLDER_MAX_PER_ENVIRONMENT = 500;

const SEGMENT_REGEX = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/**
 * Canonical absolute folder path ("/", "/db", "/services/billing"), or an error. Folder grants
 * and token scopes compare these strings, so there must be exactly one spelling per folder:
 * anything ambiguous (`..`, `//`, a trailing `/`, non-ASCII look-alikes) is refused, and case is
 * folded. The ASCII check runs before folding because some non-ASCII letters lower-case to ASCII.
 */
export function normalizeSecretFolderPath(
  input: string
): { path: string } | { error: string } {
  if (input === ROOT_FOLDER) return { path: ROOT_FOLDER };
  if (!input.startsWith('/'))
    return { error: 'folder path must start with "/" (e.g. /db)' };
  if (input.endsWith('/'))
    return { error: 'folder path cannot end with "/"' };
  if (!/^[\x21-\x7e]+$/.test(input))
    return { error: 'folder path may only contain ASCII characters' };
  const segments = input.toLowerCase().slice(1).split('/');
  for (const segment of segments) {
    if (segment === '')
      return { error: 'folder path cannot contain empty segments ("//")' };
    if (!SEGMENT_REGEX.test(segment)) {
      return {
        error:
          'folder names may only use a-z, 0-9, "-" and "_", must start with a letter or digit, and are at most 63 characters',
      };
    }
  }
  if (segments.length > SECRET_FOLDER_MAX_DEPTH) {
    return {
      error: `folders can be at most ${SECRET_FOLDER_MAX_DEPTH} levels deep`,
    };
  }
  return { path: `/${segments.join('/')}` };
}

export const SecretFolderPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .transform((value, ctx) => {
    const result = normalizeSecretFolderPath(value);
    if ('error' in result) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: result.error });
      return z.NEVER;
    }
    return result.path;
  });

/** Boundary-aware prefix test: "/billing" contains "/billing/eu" but not "/billing-evil". */
export function isWithinFolder(path: string, folder: string): boolean {
  return (
    folder === ROOT_FOLDER || path === folder || path.startsWith(`${folder}/`)
  );
}

export function parentFolderPath(path: string): string | null {
  if (path === ROOT_FOLDER) return null;
  return path.slice(0, path.lastIndexOf('/')) || ROOT_FOLDER;
}

export function folderName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** `path` and every folder above it except root, outermost first. */
export function folderAndAncestors(path: string): string[] {
  const out: string[] = [];
  for (let p: string | null = path; p && p !== ROOT_FOLDER; p = parentFolderPath(p)) out.unshift(p);
  return out;
}

/**
 * One string naming a secret within an environment. Root secrets keep their bare key, so every
 * response and request that carried a key before folders existed is unchanged: "HOST" is the
 * root secret, "/db/HOST" the one in /db.
 */
export function secretName(folderPath: string, key: string): string {
  return folderPath === ROOT_FOLDER ? key : `${folderPath}/${key}`;
}

export function splitSecretName(name: string): { path: string; key: string } {
  const slash = name.lastIndexOf('/');
  if (slash === -1) return { path: ROOT_FOLDER, key: name };
  return { path: name.slice(0, slash) || ROOT_FOLDER, key: name.slice(slash + 1) };
}

/**
 * Agent key patterns match the full "/path/KEY". A pattern without a leading "/" is a root-folder
 * pattern, so patterns written before folders existed never reach into one. `*` stays within one
 * path segment; a trailing "/**" covers a folder and everything below it.
 */
export function matchesSecretPattern(pattern: string, name: string): boolean {
  const absoluteName = name.startsWith('/') ? name : `/${name}`;
  const absolutePattern = pattern.startsWith('/') ? pattern : `/${pattern}`;
  if (absolutePattern.endsWith('/**')) {
    const folder = absolutePattern.slice(0, -3) || ROOT_FOLDER;
    return isWithinFolder(splitSecretName(absoluteName).path, folder);
  }
  // Same `*` semantics as workload-identity's matchesGlob, which can't be imported here without a
  // cycle (it needs this module's path schema).
  const escaped = absolutePattern.replace(/[.*+?^${}()|[\]\\]/g, ch => (ch === '*' ? '[^/]*' : `\\${ch}`));
  return new RegExp(`^${escaped}$`).test(absoluteName);
}

/** `flatten=prefix`: /db/HOST -> DB__HOST, /my-app/db/HOST -> MY_APP__DB__HOST. A folder starting
 *  with a digit gets a leading "_", since an env var name can't start with one. */
export function flattenSecretName(name: string): string {
  const { path, key } = splitSecretName(name);
  if (path === ROOT_FOLDER) return key;
  const prefix = path.slice(1).split('/').map(s => s.toUpperCase().replace(/-/g, '_')).join('__');
  return `${/^[0-9]/.test(prefix) ? '_' : ''}${prefix}__${key}`;
}

/** `prefix`: DB__HOST. `none`: keep the full name, "/db/HOST", for callers that map names themselves. */
export const FLATTEN_MODES = ['prefix', 'none'] as const;
export type FlattenMode = (typeof FLATTEN_MODES)[number];

/**
 * Turns secret names into the flat key map a process environment needs. Without `flatten`, two
 * folders holding the same key is a collision the caller must report rather than pick a winner.
 */
export function flattenSecretNames(
  names: Iterable<string>,
  flatten?: FlattenMode
): { keys: Map<string, string>; collisions: Record<string, string[]> } {
  const byOutput = new Map<string, string[]>();
  for (const name of names) {
    const output =
      flatten === 'none' ? name : flatten === 'prefix' ? flattenSecretName(name) : splitSecretName(name).key;
    byOutput.set(output, [...(byOutput.get(output) ?? []), name]);
  }
  const keys = new Map<string, string>();
  const collisions: Record<string, string[]> = {};
  for (const [output, sources] of byOutput) {
    if (sources.length > 1) collisions[output] = sources.sort();
    else keys.set(sources[0]!, output);
  }
  return { keys, collisions };
}

export const SecretFolderSchema = z.object({
  path: z.string(),
  name: z.string(),
  parentPath: z.string(),
  description: z.string().nullable(),
  /** the environment that defines this folder; differs from the requested one when inherited */
  ownerEnvironmentSlug: z.string(),
  inherited: z.boolean(),
  /** secrets directly in this folder, inherited ones included */
  secretCount: z.number().int(),
  /** what the calling member may do in this folder; null for tokens and agents */
  myPermissions: z.array(PermissionSchema).nullable(),
});
export type SecretFolder = z.infer<typeof SecretFolderSchema>;

export const CreateSecretFolderRequestSchema = z.object({
  path: SecretFolderPathSchema,
  description: z.string().max(500).nullable().optional(),
});
export type CreateSecretFolderRequest = z.input<typeof CreateSecretFolderRequestSchema>;

/** Moves/renames a folder (`newPath`), changes its description, or both. */
export const UpdateSecretFolderRequestSchema = z
  .object({
    path: SecretFolderPathSchema,
    newPath: SecretFolderPathSchema.optional(),
    description: z.string().max(500).nullable().optional(),
  })
  .refine(v => v.newPath !== undefined || v.description !== undefined, {
    message: 'provide newPath, description, or both',
  });
export type UpdateSecretFolderRequest = z.input<typeof UpdateSecretFolderRequestSchema>;

export const SECRET_IMPORT_MAX_PER_ENVIRONMENT = 100;

/** Links another folder's secrets into a folder ("secret imports"). */
export const SecretImportSchema = z.object({
  id: z.string(),
  path: z.string(),
  /** both null when the caller can't see the source folder */
  sourceEnvironmentSlug: z.string().nullable(),
  sourcePath: z.string().nullable(),
  /** later positions win over earlier ones; the folder's own secrets win over every import */
  position: z.number().int(),
  createdAt: z.string(),
});
export type SecretImport = z.infer<typeof SecretImportSchema>;

export const CreateSecretImportRequestSchema = z.object({
  path: SecretFolderPathSchema.default(ROOT_FOLDER),
  sourceEnvironmentSlug: z.string().min(1),
  sourcePath: SecretFolderPathSchema.default(ROOT_FOLDER),
});
export type CreateSecretImportRequest = z.input<typeof CreateSecretImportRequestSchema>;

export const UpdateSecretImportRequestSchema = z.object({
  position: z.number().int().min(0),
});
export type UpdateSecretImportRequest = z.infer<typeof UpdateSecretImportRequestSchema>;
