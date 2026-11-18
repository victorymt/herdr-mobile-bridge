import { readFileSync } from 'node:fs';

/**
 * Read the Linux process identity used by runtime markers. The bridge is a
 * Linux-only plugin, but keeping this probe best-effort preserves compatibility
 * with injected process APIs and older markers on non-/proc filesystems.
 */
export function inspectProcess(pid) {
  const numeric = Number(pid);
  if (!Number.isInteger(numeric) || numeric <= 0) return undefined;
  let state;
  let startTime;
  let cmdline;
  try {
    const stat = readFileSync(`/proc/${numeric}/stat`, 'utf8');
    const closingParen = stat.lastIndexOf(')');
    if (closingParen >= 0) {
      const fields = stat.slice(closingParen + 1).trim().split(/\s+/);
      if (fields[0]) state = fields[0];
      // After the comm field, index 19 is field 22 (starttime).
      if (fields[19]) startTime = fields[19];
    }
  } catch {
    // /proc may be unavailable in a test or restricted container.
  }
  try {
    cmdline = readFileSync(`/proc/${numeric}/cmdline`, 'utf8');
  } catch {
    // Best effort; start time is sufficient when available.
  }
  if (!state && !startTime && !cmdline) return undefined;
  return { state, startTime, cmdline };
}
