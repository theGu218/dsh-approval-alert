// 合成几个候选提示音（44.1kHz / 16bit / mono WAV），用于试听后挑选。
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const RATE = 44100
const OUT = dirname(fileURLToPath(import.meta.url))

function wav(parts, totalDuration, gain = 0.7) {
  const total = Math.max(1, Math.floor(RATE * totalDuration))
  const buf = Buffer.alloc(44 + total * 2)
  const data = new Float32Array(total)
  for (const part of parts) {
    const start = Math.floor(part.at * RATE)
    const length = Math.min(Math.floor(RATE * part.duration), total - start)
    for (let i = 0; i < length; i++) {
      const t = i / RATE
      const env = part.env(t)
      let v = 0
      for (const [freq, amp] of part.partials) v += Math.sin(2 * Math.PI * freq * t) * amp
      data[start + i] += v * env
    }
  }

  let peak = 0
  for (const v of data) peak = Math.max(peak, Math.abs(v))
  const scale = peak > 0 ? (gain * 32767) / peak : 0

  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + total * 2, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(1, 22) // mono
  buf.writeUInt32LE(RATE, 24)
  buf.writeUInt32LE(RATE * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(total * 2, 40)

  for (let i = 0; i < total; i++) {
    const v = Math.max(-1, Math.min(1, (data[i] * scale) / 32767))
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2)
  }
  return buf
}

/** 柔和包络：4ms 淡入 + 指数衰减 */
function soft(t, tau) {
  const attack = 1 - Math.exp(-t / 0.004)
  return attack * Math.exp(-t / tau)
}

const sounds = {
  // A. 柔和双音（纯五度上行，像"叮—咚"通知）
  'candidate-1-chime': () =>
    wav(
      [
        { at: 0, duration: 0.55, env: (t) => soft(t, 0.22), partials: [[880, 1], [1760, 0.12]] },
        { at: 0.16, duration: 0.65, env: (t) => soft(t, 0.28), partials: [[1318.5, 1], [2637, 0.08]] },
      ],
      0.95,
    ),

  // B. 单音轻铃（长衰减，像敲一下小铃）
  'candidate-2-bell': () =>
    wav(
      [
        { at: 0, duration: 1.1, env: (t) => soft(t, 0.5), partials: [[1046.5, 1], [2093, 0.25], [3139.5, 0.1]] },
      ],
      1.1,
      0.6,
    ),

  // C. 双短音（两声轻轻的"嘟"，最不像报错）
  'candidate-3-pulse': () =>
    wav(
      [
        { at: 0, duration: 0.09, env: (t) => soft(t, 0.035), partials: [[523.25, 1], [1046.5, 0.2]] },
        { at: 0.16, duration: 0.11, env: (t) => soft(t, 0.04), partials: [[659.25, 1], [1318.5, 0.2]] },
      ],
      0.4,
      0.55,
    ),

  // D. 三连上行（叮-叮-叮，轻快）
  'candidate-4-triple': () =>
    wav(
      [
        { at: 0, duration: 0.3, env: (t) => soft(t, 0.1), partials: [[659.25, 1]] },
        { at: 0.1, duration: 0.32, env: (t) => soft(t, 0.11), partials: [[783.99, 1]] },
        { at: 0.2, duration: 0.4, env: (t) => soft(t, 0.14), partials: [[987.77, 1]] },
      ],
      0.65,
      0.6,
    ),

  // E. 完成音：下行「叮—咚」（纯四度下行，柔和收尾，与审批的上行三连明显区分）
  'done': () =>
    wav(
      [
        { at: 0, duration: 0.5, env: (t) => soft(t, 0.22), partials: [[783.99, 1], [1567.98, 0.08]] },
        { at: 0.18, duration: 0.72, env: (t) => soft(t, 0.3), partials: [[587.33, 1], [1174.66, 0.08]] },
      ],
      1.0,
      0.6,
    ),

  // F. 错误音：低音下行小三度（A4→F4），两声柔和低鸣，与完成音明显区分、不刺耳
  'error': () =>
    wav(
      [
        { at: 0, duration: 0.4, env: (t) => soft(t, 0.16), partials: [[440, 1], [880, 0.06]] },
        { at: 0.18, duration: 0.55, env: (t) => soft(t, 0.22), partials: [[349.23, 1], [698.46, 0.06]] },
      ],
      0.85,
      0.6,
    ),
}

mkdirSync(join(OUT, 'candidates'), { recursive: true })
for (const [name, build] of Object.entries(sounds)) {
  const file = join(OUT, 'candidates', `${name}.wav`)
  writeFileSync(file, build())
  console.log(file)
}

// 出厂音效直接写进 sounds/（alert = 三连上行 D，done = 下行「叮—咚」E）
const SOUNDS = join(OUT, '..', 'sounds')
mkdirSync(SOUNDS, { recursive: true })
writeFileSync(join(SOUNDS, 'alert.wav'), sounds['candidate-4-triple']())
writeFileSync(join(SOUNDS, 'done.wav'), sounds['done']())
writeFileSync(join(SOUNDS, 'error.wav'), sounds['error']())
console.log(join(SOUNDS, 'alert.wav'))
console.log(join(SOUNDS, 'done.wav'))
