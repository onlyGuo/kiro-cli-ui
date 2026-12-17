// node-pty ships its macOS spawn-helper without the executable bit in some
// npm versions, which makes every pty spawn fail with "posix_spawnp failed".
import { chmodSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(import.meta.dirname, '..', 'node_modules', 'node-pty', 'prebuilds')
if (existsSync(dir)) {
  for (const platform of readdirSync(dir)) {
    const helper = join(dir, platform, 'spawn-helper')
    if (existsSync(helper)) chmodSync(helper, 0o755)
  }
}
