import { parseArgs } from 'node:util'

// 运行前校验模式，避免把真模型请求降级为模拟，或把非视觉试次记到视觉组。
export function parseOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      framework: { type: 'string', default: 'appkit' },
      electron: { type: 'string' },
      'electron-ax': { type: 'string' },
      scenario: { type: 'string', default: 'm5' },
      typing: { type: 'string', default: 'local' },
      trigger: { type: 'string' },
      'return-ms': { type: 'string' },
      out: { type: 'string' },
      routing: { type: 'string' },
      'event-probe': { type: 'string' },
      'inspect-skylight': { type: 'boolean' },
      locator: { type: 'string' },
      'delay-ms': { type: 'string' },
      phase: { type: 'string' },
      fault: { type: 'string', default: 'none' },
      model: { type: 'string' },
      endpoint: { type: 'string' },
      protocol: { type: 'string' },
    },
  })
  const { framework } = values
  if (!['appkit', 'swiftui', 'electron'].includes(framework)) throw Error('Use --framework appkit|swiftui|electron')
  const electron = framework === 'electron'
  const electronAX = electron ? (values['electron-ax'] ?? 'manual') : undefined
  if (electron ? !['default', 'manual', 'app'].includes(electronAX) : values.electron || values['electron-ax']) {
    throw Error('Use --electron PATH and --electron-ax default|manual|app only with --framework electron')
  }
  const control = values.scenario === 'control'
  if (
    control &&
    (values.routing ||
      values.locator ||
      values['electron-ax'] ||
      values.phase ||
      (values.trigger && !['focus', 'focusB'].includes(values.trigger)))
  )
    throw Error('Invalid foreground control')
  const probe = values.scenario === 'probe'
  if (
    probe
      ? framework !== 'appkit' || !['click', 'key'].includes(values['event-probe']) || values.routing || values.locator
      : values['event-probe'] || values['inspect-skylight']
  )
    throw Error('Use --scenario probe --event-probe click|key [--inspect-skylight] with AppKit only')
  const takeover = values.scenario === 'm4'
  const discovery = values.scenario === 'm2'
  const visualTrial = values.scenario === 'm3'
  const phase = takeover ? (values.phase ?? 'between') : undefined
  const routing = values.routing ?? (visualTrial || (takeover && phase !== 'between') ? 'vision' : 'semantic')
  const locator = values.locator ?? (routing === 'semantic' ? null : 'mock')
  const delayMs = Number(values['delay-ms'] ?? 250)
  const fault = values.fault
  const negative = ['wrong', 'outside', 'blocked', 'rebuild', 'canvas', 'ambiguous'].includes(fault)
  if (
    !['semantic', 'tiered', 'vision'].includes(routing) ||
    ![null, 'mock', 'terra'].includes(locator) ||
    (locator === 'terra' &&
      (!values.model ||
        values['delay-ms'] ||
        ![
          'none',
          'canvas',
          'qualified',
          'alias',
          'labelled',
          'expired',
          'loss',
          'move',
          'resize',
          'occlude',
          'restore',
        ].includes(fault) ||
        phase === 'slow')) ||
    (locator !== 'terra' && (values.model || values.endpoint || values.protocol)) ||
    (routing === 'semantic' && (locator || values['delay-ms'])) ||
    (['wrong', 'outside', 'blocked', 'move', 'restore', 'resize', 'rebuild', 'occlude'].includes(fault) &&
      routing !== 'vision') ||
    (discovery && routing !== 'semantic') ||
    (fault === 'expired' && (locator !== 'terra' || routing !== 'vision')) ||
    (values.phase && !takeover) ||
    (takeover && !['between', 'early', 'mid', 'commit', 'slow'].includes(phase)) ||
    (takeover && phase !== 'between' && routing !== 'vision') ||
    !Number.isInteger(delayMs) ||
    delayMs < 0 ||
    delayMs > 60000 ||
    (fault !== 'none' &&
      !(
        visualTrial &&
        locator &&
        [
          'canvas',
          'ambiguous',
          'qualified',
          'labelled',
          'expired',
          'alias',
          'wrong',
          'outside',
          'blocked',
          'restore',
          'resize',
          'move',
          'rebuild',
          'occlude',
        ].includes(fault)
      ) &&
      !(
        fault === 'loss' &&
        values.scenario === 'm5' &&
        routing === 'vision' &&
        ['local', 'sustained'].includes(values.typing)
      ) &&
      !(
        fault === 'setup-loss' &&
        values.scenario === 'm5' &&
        electronAX === 'manual' &&
        routing === 'semantic' &&
        values.typing === 'sustained'
      ) &&
      !(
        fault === 'stream-start' &&
        visualTrial &&
        framework === 'appkit' &&
        routing === 'vision' &&
        locator === 'mock'
      ) &&
      !(fault === 'late' && takeover && phase !== 'between' && phase !== 'slow')) ||
    (phase === 'slow' && (framework !== 'appkit' || (values.trigger ?? 'focus') !== 'focus')) ||
    (fault === 'rebuild' && framework !== 'appkit') ||
    (electron && ['restore', 'resize', 'move', 'occlude', 'rebuild'].includes(fault)) ||
    (['qualified', 'alias', 'labelled', 'canvas', 'ambiguous'].includes(fault) &&
      (framework !== 'appkit' || routing !== 'tiered'))
  ) {
    throw Error('Invalid macOS experiment combination. See evals/cu/macos/methods.md')
  }
  const human = ['human', 'ime'].includes(values.typing)
  const composition = values.typing === 'composition'
  const sustained = values.typing === 'sustained'
  const stress = values.typing === 'stress'
  const axMode = framework === 'swiftui' ? 'swiftui' : electronAX === 'manual' ? 'electron' : 'standard'
  const trigger = takeover ? (values.trigger ?? 'focus') : control ? values.trigger : undefined
  if (
    values['return-ms'] !== undefined &&
    (!['focus', 'focusB'].includes(trigger) || !['0', '200'].includes(values['return-ms']))
  )
    throw Error('Invalid return delay')
  if (values.typing === 'burst' && (locator !== 'terra' || routing !== 'vision'))
    throw Error('Burst requires Terra vision')
  if (
    !['m2', 'm3', 'm4', 'm5', 'probe', 'control'].includes(values.scenario) ||
    !['local', 'stress', 'human', 'composition', 'sustained', 'ime', 'burst', 'takeover'].includes(values.typing) ||
    (values.typing === 'takeover' && !(takeover && trigger === 'focusB' && phase === 'mid' && fault === 'none')) ||
    (values.scenario !== 'm5' &&
      values.typing !== 'local' &&
      values.typing !== 'takeover' &&
      !(control && !trigger && values.typing === 'sustained')) ||
    (takeover
      ? !['focus', 'focusB', 'closeA', 'reopen', 'hide', 'minimize'].includes(trigger)
      : !control && values.trigger !== undefined)
  ) {
    throw Error('Invalid macOS experiment. See evals/cu/macos/methods.md')
  }
  return {
    values,
    framework,
    electron,
    electronAX,
    probe,
    control,
    takeover,
    discovery,
    visualTrial,
    phase,
    routing,
    locator,
    delayMs,
    fault,
    negative,
    human,
    composition,
    sustained,
    stress,
    axMode,
    trigger,
  }
}
