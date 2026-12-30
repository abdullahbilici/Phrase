import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const hostName =
  process.platform === 'win32' ? 'phrase_live.exe' : 'phrase_live'

// Visual Studio uses a per-configuration subdirectory. Single-config Ninja
// builds and the other platforms normally put the host directly under build.
export function builtHost(
  build = fileURLToPath(new URL('../build/', import.meta.url)),
) {
  return join(build, process.platform === 'win32' ? 'Release' : '', hostName)
}
