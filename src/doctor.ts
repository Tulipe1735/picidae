import { execFileSync, spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { egoCommand } from './ego-bridge.ts'
import { findChromeExecutable } from './executor.ts'
import { findRustNativeBinary, nativePlatform } from './native.ts'

export function runDoctor() {
  const nodeMajor = Number(process.versions.node.split('.')[0])
  const chrome = findChromeExecutable()
  const { bin } = egoCommand()
  const probe = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
  const egoVersion = probe.status === 0 ? (probe.stdout + probe.stderr).match(/ego-browser ([\d.]+)/)?.[1] : null
  let gitVersion: string | null = null
  try {
    gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    gitVersion = null
  }
  const rustLinux = findRustNativeBinary('x11')
  const rustWin32 = findRustNativeBinary('win32')
  let rustCapabilities: unknown = null
  const activeRust = findRustNativeBinary(nativePlatform())
  if (activeRust) {
    const res = spawnSync(activeRust, ['capabilities'], { encoding: 'utf8', timeout: 3000 })
    if (res.status === 0 && res.stdout.trim()) {
      try {
        rustCapabilities = JSON.parse(res.stdout)
      } catch {
        rustCapabilities = res.stdout.trim()
      }
    }
  }
  let rustcVersion: string | null = null
  for (const rustcBin of ['rustc', join(homedir(), '.cargo', 'bin', 'rustc')]) {
    try {
      rustcVersion = execFileSync(rustcBin, ['--version'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (rustcVersion) break
    } catch {
      // try next candidate
    }
  }
  const checks = {
    node: {
      ok: nodeMajor >= 22,
      version: process.versions.node,
      typescript: (process.features as any)?.typescript ?? null,
    },
    git: { ok: Boolean(gitVersion), version: gitVersion },
    ego: { ok: Boolean(egoVersion), version: egoVersion ?? null, executablePath: bin },
    chrome: {
      ok: Boolean(chrome) || process.platform === 'win32',
      executablePath: chrome ?? (process.platform === 'win32' ? 'channel:chrome' : null),
    },
    nativeRust: {
      ok: Boolean(activeRust),
      linuxBinary: rustLinux,
      win32Binary: rustWin32,
      macosBinary: findRustNativeBinary('macos'),
      capabilities: rustCapabilities,
      rustc: rustcVersion,
    },
  }
  return {
    ok: checks.node.ok && checks.git.ok && (checks.ego.ok || checks.chrome.ok),
    platform: process.platform,
    checks,
  }
}
