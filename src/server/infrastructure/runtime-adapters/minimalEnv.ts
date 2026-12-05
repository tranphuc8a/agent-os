const EXACT_NAMES = new Set([
  "PATH",
  "PATHEXT",
  "HOME",
  "USER",
  "LOGNAME",
  "USERNAME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "CLAUDE_CONFIG_DIR",
]);

const PREFIXES = ["XDG_"];

/**
 * Environment for the fixed probe commands: only what a CLI needs to find its own installation
 * and login state. Tokens and API keys are never forwarded. Windows names are case-insensitive,
 * so they are compared upper-cased there (the original spelling is kept in the result).
 */
export function minimalEnv(
  source: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  extraNames: readonly string[] = [],
): Record<string, string> {
  const fold = (name: string): string => (platform === "win32" ? name.toUpperCase() : name);
  const extra = new Set(extraNames.map(fold));
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const key = fold(name);
    if (EXACT_NAMES.has(key) || PREFIXES.some((prefix) => key.startsWith(prefix)) || extra.has(key)) {
      result[name] = value;
    }
  }
  return result;
}
