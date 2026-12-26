import { mkdirSync, existsSync } from 'fs';
import { join } from 'path';

import { app } from 'electron';

declare const __KOMLA_ENV__: string;

const isStaging = typeof __KOMLA_ENV__ !== 'undefined' && __KOMLA_ENV__ === 'staging';

/** Base path for Komla data (`~/.komla`, or `~/.komla-staging` for staging builds). */
export function getKomlaBasePath(): string {
  if (process.env.KOMLA_DATA_DIR) {
    return process.env.KOMLA_DATA_DIR;
  }
  return join(app.getPath('home'), isStaging ? '.komla-staging' : '.komla');
}

export function ensureKomlaBasePath(): string {
  const basePath = getKomlaBasePath();
  if (!existsSync(basePath)) {
    mkdirSync(basePath, { recursive: true });
  }
  return basePath;
}
