import fs from 'node:fs';
import { openDatabase } from '../server/db.js';
import {
  armInstanceSetup,
  instanceSetupState,
  rotateSetupLink,
  SetupError,
} from '../server/setup.js';
import { InstallerError } from './plan.js';

export interface PreparedSetupLink {
  action: 'armed' | 'rotated';
  token: string;
  expiresAt: string;
}

/**
 * The one database write the installer needs before first boot. Run it as the service
 * account so SQLite and its sidecar files are owned by the account that will use them.
 */
export function prepareSetupDatabase(
  dbPath: string,
  migrationsDir: string,
  action: 'install' | 'link',
  ttlMs?: number,
): PreparedSetupLink {
  if (action === 'link' && !fs.existsSync(dbPath)) {
    throw new InstallerError(
      'this installation has no database to issue a setup link for. Run the installer first',
    );
  }
  const { db } = openDatabase(dbPath, migrationsDir);
  try {
    const state = instanceSetupState(db);
    if (state === 'complete') {
      throw new InstallerError('setup is already complete; use the administrator account instead');
    }
    if (action === 'link') {
      if (state !== 'pending') {
        throw new InstallerError(
          'this installation has no pending setup. Run the installer to prepare it first',
        );
      }
      const rotated = rotateSetupLink(db, ttlMs === undefined ? {} : { ttlMs });
      return { action: 'rotated', ...rotated };
    }
    if (state === 'pending') {
      const rotated = rotateSetupLink(db, ttlMs === undefined ? {} : { ttlMs });
      return { action: 'rotated', ...rotated };
    }
    try {
      const armed = armInstanceSetup(db, ttlMs === undefined ? {} : { ttlMs });
      return { action: 'armed', ...armed };
    } catch (error) {
      if (error instanceof SetupError) {
        throw new InstallerError(error.message);
      }
      throw error;
    }
  } finally {
    db.close();
  }
}
