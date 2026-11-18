import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { resolvePaths } from './config.js';

export const HERDR_PLUGIN_ID = 'herdr.mobile-bridge';

function firstNonEmpty(env, names) {
  for (const name of names) {
    const value = env?.[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

/**
 * Resolve the directories used by shell-invoked launcher and configure
 * commands. Herdr injects both plugin roots into hook processes, but users
 * normally run these commands from a regular shell where only the Herdr CLI
 * knows the registered config directory. Explicit paths and documented
 * environment aliases keep their existing precedence; otherwise ask Herdr for
 * the plugin config directory and derive the matching state directory.
 */
export function resolvePluginPaths(options = {}) {
  const env = options.env || process.env;
  const explicit = options.configDir !== undefined || options.stateDir !== undefined;
  if (explicit) {
    return {
      paths: resolvePaths(env, { configDir: options.configDir, stateDir: options.stateDir }),
      source: 'explicit',
    };
  }

  const envConfig = firstNonEmpty(env, ['HERDR_PLUGIN_CONFIG_DIR']);
  const envState = firstNonEmpty(env, ['HERDR_PLUGIN_STATE_DIR']);
  const aliasConfig = firstNonEmpty(env, ['HERDR_MOBILE_BRIDGE_CONFIG_DIR', 'BRIDGE_CONFIG_DIR']);
  const aliasState = firstNonEmpty(env, ['HERDR_MOBILE_BRIDGE_STATE_DIR', 'BRIDGE_STATE_DIR']);
  if (envConfig || envState || aliasConfig || aliasState) {
    return {
      paths: resolvePaths(env, {
        configDir: envConfig || aliasConfig,
        stateDir: envState || aliasState,
      }),
      source: 'environment',
    };
  }

  const command = options.herdrCommand || env.HERDR_BIN_PATH || 'herdr';
  const run = options.execFileSync || execFileSync;
  let herdrConfigDir;
  try {
    herdrConfigDir = String(run(command, ['plugin', 'config-dir', HERDR_PLUGIN_ID], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2_000,
    })).trim();
    if (!herdrConfigDir) herdrConfigDir = undefined;
  } catch {
    herdrConfigDir = undefined;
  }
  if (herdrConfigDir) {
    const home = firstNonEmpty(env, ['HOME', 'USERPROFILE']) || homedir();
    const stateHome = firstNonEmpty(env, ['XDG_STATE_HOME']) || join(home, '.local', 'state');
    const stateDir = join(stateHome, 'herdr', 'plugins', HERDR_PLUGIN_ID);
    return {
      paths: resolvePaths(env, { configDir: herdrConfigDir, stateDir }),
      source: 'herdr',
    };
  }
  return {
    paths: resolvePaths(env),
    source: 'standalone',
  };
}
