const BASE_ALLOWED_NAMES: readonly string[] = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SystemRoot",
  "TEMP",
  "TMP",
  "TMPDIR",
  "CLAUDE_CONFIG_DIR",
  "LANG",
];

const BASE_ALLOWED_PREFIXES: readonly string[] = ["XDG_", "LC_"];

const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type RuntimeEnvExtra = {
  /** Variable names (for example an API key) copied from the parent only because the caller says so. */
  readonly passthrough?: readonly string[];
  /** Variables set explicitly; these win over anything copied from the parent. */
  readonly set?: Readonly<Record<string, string>>;
  /** Case-insensitive name matching (Windows semantics). Defaults to the current platform. */
  readonly caseInsensitive?: boolean;
};

export class RuntimeEnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeEnvError";
  }
}

function assertValidName(name: string): void {
  if (!ENV_NAME_PATTERN.test(name)) {
    throw new RuntimeEnvError(`Invalid environment variable name: ${JSON.stringify(name)}`);
  }
}

function assertValidValue(name: string, value: string): void {
  if (value.includes("\0")) {
    throw new RuntimeEnvError(`Environment variable ${name} contains a NUL character`);
  }
}

/**
 * Builds the minimal environment for a runtime CLI. Only allow-listed variables and the
 * ones the caller names explicitly are copied from `parentEnv`; everything else is dropped.
 */
export function buildRuntimeEnv(
  parentEnv: Readonly<Record<string, string | undefined>>,
  extra: RuntimeEnvExtra = {},
): Record<string, string> {
  const caseInsensitive = extra.caseInsensitive ?? process.platform === "win32";
  const normalize = (name: string): string => (caseInsensitive ? name.toUpperCase() : name);

  const passthrough = extra.passthrough ?? [];
  for (const name of passthrough) assertValidName(name);

  const allowedNames = new Set(
    [...BASE_ALLOWED_NAMES, ...passthrough].map((name) => normalize(name)),
  );
  const prefixes = BASE_ALLOWED_PREFIXES.map((prefix) => normalize(prefix));

  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(parentEnv)) {
    if (value === undefined || name.includes("\0") || value.includes("\0")) continue;
    const key = normalize(name);
    const allowed = allowedNames.has(key) || prefixes.some((prefix) => key.startsWith(prefix));
    if (allowed) result[name] = value;
  }

  for (const [name, value] of Object.entries(extra.set ?? {})) {
    assertValidName(name);
    assertValidValue(name, value);
    for (const existing of Object.keys(result)) {
      if (existing !== name && normalize(existing) === normalize(name)) delete result[existing];
    }
    result[name] = value;
  }

  return result;
}
