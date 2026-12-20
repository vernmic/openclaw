export type TcpKeepAliveSettings = { hosts?: string[]; initialDelayMs?: number };

let settingsReader: (() => TcpKeepAliveSettings | undefined) | undefined;

export function registerTcpKeepAliveSettingsReader(
  reader: (() => TcpKeepAliveSettings | undefined) | undefined,
): void {
  settingsReader = reader;
}

export function readTcpKeepAliveSettings(): TcpKeepAliveSettings | undefined {
  try {
    return settingsReader?.();
  } catch {
    return undefined;
  }
}
