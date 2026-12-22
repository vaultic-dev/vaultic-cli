import type { RotationProviderDescriptor, RotationProvidersResponse } from '../shared/index.js';
import type { ApiClient } from '../lib/api.js';
import { serverExecutedPlugin } from './server-executed.js';
import type { RotationPlugin } from './types.js';

export * from './types.js';

/**
 * Every rotation provider runs server-side, so the CLI keeps no provider list of its own: any
 * `--provider` name is relayed, and the server (which owns the catalog, `GET /rotation/providers`)
 * refuses one it doesn't know with the list of what it does support. A CLI older or newer than
 * the server therefore never hides a provider the server has
 * (docs/feature/10-more-rotation-providers.md).
 */
export function getRotationPlugin(name: string): RotationPlugin {
  if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(`Invalid rotation provider name "${name}". Run 'vaultic rotation-providers' to list them.`);
  }
  return serverExecutedPlugin(name);
}

/** The server's rotation template catalog. */
export async function fetchRotationProviders(api: ApiClient): Promise<RotationProviderDescriptor[]> {
  const res = await api.get<RotationProvidersResponse>('/rotation/providers');
  return res.providers;
}
