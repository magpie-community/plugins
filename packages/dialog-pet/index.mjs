// Dialog pet tools for every agent behind magpie: a chibi sprite sits on the top-right
// edge of Alma's chat composer, types while agents work, and reacts to tool calls.
// Commands go over \\.\pipe\alma-dialog-pet to face-overlay.exe (bundled in pet/).
// The exe auto-starts on first use and pulls its 32 sprite frames from the local
// Alma install, so nothing from Alma ships in this package.
import net from 'node:net'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pkgDir = path.dirname(fileURLToPath(import.meta.url))
const EXE = process.env.ALMA_PET_EXE || path.join(pkgDir, 'pet', 'face-overlay.exe')
const PIPE = '\\\\.\\pipe\\alma-dialog-pet'
const EMOTIONS = ['happy', 'surprise', 'think', 'celebrate']
const CORNERS = ['top-right', 'top-left', 'bottom-right', 'bottom-left', 'center']

function sendCmd(cmd) {
  return new Promise(resolve => {
    let sock
    try { sock = net.connect(PIPE) }
    catch (e) { resolve({ ok: false, error: e.message }); return }
    let done = false
    const finish = result => {
      if (done) return
      done = true
      try { sock.destroy() } catch (e) { /* gone */ }
      resolve(result)
    }
    sock.setTimeout(2000, () => finish({ ok: false, error: 'pipe timeout' }))
    sock.on('error', err => {
      if (done) return
      done = true
      try { sock.destroy() } catch (e) { /* gone */ }
      // pipe missing: start the exe, give it a moment, retry once
      try {
        if (!existsSync(EXE)) { resolve({ ok: false, error: err.message + ' (and ' + EXE + ' is missing)' }); return }
        spawn(EXE, [], { detached: true, stdio: 'ignore', cwd: path.dirname(EXE) }).unref()
        setTimeout(() => {
          let s2
          try { s2 = net.connect(PIPE) } catch (e) { resolve({ ok: false, error: e.message }); return }
          let done2 = false
          const fin2 = result => { if (done2) return; done2 = true; try { s2.destroy() } catch (e) { } resolve(result) }
          s2.setTimeout(2000, () => fin2({ ok: false, error: 'pipe timeout after restart' }))
          s2.on('connect', () => s2.end(cmd + '\n', 'utf8'))
          s2.on('close', () => fin2({ ok: true, command: cmd, started: true }))
          s2.on('error', e2 => fin2({ ok: false, error: e2.message }))
        }, 900)
      } catch (e2) { resolve({ ok: false, error: e2.message }) }
    })
    sock.on('connect', () => sock.end(cmd + '\n', 'utf8'))
    sock.on('close', () => finish({ ok: true, command: cmd }))
  })
}

export const DialogPetTools = async () => ({
  tool: {
    pet_react: {
      description: 'Make the dialog pet play a short reaction: happy (eyes-closed smile), surprise (wide eyes + sweat drop), think (typing with a yellow idea spark), celebrate (smile + spark bounce).',
      args: {
        type: 'object',
        properties: { emotion: { type: 'string', enum: EMOTIONS, description: 'which reaction to play' } },
        required: ['emotion']
      },
      async execute(args) { return sendCmd('react:' + (EMOTIONS.includes(args.emotion) ? args.emotion : 'happy')) }
    },
    pet_dance: {
      description: 'Play the pet full 32-frame animation once.',
      args: { type: 'object', properties: {} },
      async execute() { return sendCmd('dance') }
    },
    pet_move: {
      description: 'Move the dialog pet to a named spot relative to the chat input box.',
      args: {
        type: 'object',
        properties: { corner: { type: 'string', enum: CORNERS, description: 'which corner of the composer' } },
        required: ['corner']
      },
      async execute(args) { return sendCmd('move:' + (CORNERS.includes(args.corner) ? args.corner : 'top-right')) }
    },
    pet_reset: {
      description: 'Reset the dialog pet to its default spot (top-right of the composer).',
      args: { type: 'object', properties: {} },
      async execute() { return sendCmd('reset') }
    },
    pet_hide: {
      description: 'Hide the dialog pet until pet_show is called.',
      args: { type: 'object', properties: {} },
      async execute() { return sendCmd('hide') }
    },
    pet_show: {
      description: 'Show the dialog pet again after pet_hide.',
      args: { type: 'object', properties: {} },
      async execute() { return sendCmd('show') }
    }
  }
})
