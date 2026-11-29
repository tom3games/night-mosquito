import '../mute-auto.mjs'   // ブラウザでは絶対に音を出さない。音は記録して ffmpeg で後から重ねる
// X 投稿用の縦長プレイ動画（1080x1920・30fps・H.264＋AAC）。node promo/film.mjs   （PROBE=1 で下見: 出来事の時刻だけ出す）
// ゲーム内 bot（bots.js の pro）で遊ばせ、見せ場の区間だけ撮る。形: 等速 → 4倍速 → 等速（寸前・落ちる）→ 結果の手配書 → 題名
// 撮影用の写しは使わない（nm の窓口がもともと出ている）。bots.js はページに足して使う
import { chromium } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve, open, Recorder, mix, encode, inspect, stills, FPS } from '../../_shared/promo-film.mjs'

const ROOT = new URL('..', import.meta.url).pathname
const SLUG = 'night-mosquito', SEED = +(process.env.SEED || 7), PROBE = !!process.env.PROBE
const TMP = process.env.FRAMES || join(tmpdir(), `${SLUG}-frames-${Date.now()}`)
const OUT_DIR = join(homedir(), 'Desktop/バカゲー動画'); mkdirSync(OUT_DIR, { recursive: true })
// 区間 [始まり秒, 終わり秒, 速度(1 か 4), bot]。ゲーム内の秒。'end' は死んで結果が出るまで
const CUTS = JSON.parse(process.env.CUTS || '[[0,9,1,"pro"],[9,44,4,"pro"],[44,"end",1,"pro"]]')
const RESULT_SEC = +(process.env.RESULT_SEC || 4)

const srv = await serve(ROOT)
const { b, p, errs } = await open({ chromium, port: srv.port, path: '/', ready: '__nmReady' })
await p.addScriptTag({ path: join(ROOT, 'bots.js') })
await p.evaluate(sd => {
  const F = window.__film
  F.hookSnd(); F.on()
  localStorage.removeItem('nm_best')
  nm.start(sd, { tut: false })
  nm.dbg.pause(false)
  F.evN = 0; F.last = {}
}, SEED)

// 1コマごと。a: { until: 秒 | 'end', bot, buzzOff }
const tick = (F, a) => {
  const S = nm.state(), W = nm.W
  if (a.bot !== F.botName) { F.botName = a.bot; nm.dbg.input(a.bot === 'idle' ? () => ({ sx: 0, sy: 0, v: 0 }) : window.__bot(a.bot)) }
  // 出来事の記録
  const sig = S.who.map(x => x.join('/')).join(' ')
  if (sig !== F.sig) { F.sig = sig; F.mark('who ' + sig, S.t) }
  if (S.near !== F.nearN) { F.nearN = S.near; F.mark('near ' + S.near, S.t) }
  if (!S.alive && !F.died) { F.died = 1; F.mark('death ' + S.death + ' by ' + (W && W.killer), S.t) }
  // 蚊の羽音は gain を直接いじるので、ゲームと同じ式で音量を上書き（撮影時はブラウザが無音）
  const v = Math.hypot(nm.M.vel.x, nm.M.vel.y, nm.M.vel.z)
  F.gain('buzz', nm.mode === 'play' && nm.M.alive ? 0.05 + v * 0.05 : 0.0001)
  if (nm.mode === 'result' && F.resF == null) F.resF = F.all || 0
  F.all = (F.all || 0) + 1
  if (a.until === 'end') return F.resF != null && F.all - F.resF >= (a.hold || 1)
  return S.t >= a.until || nm.mode === 'result'
}

// 4倍速: 4コマ進めて1コマだけ撮る。一発の音は入れない（ループの BGM と環境音と羽音だけ）
async function runFast(rec, arg, max = 30 * 600) {
  let k = 0
  for (; k < max; k++) {
    const done = await p.evaluate(([src, arg]) => {
      const F = window.__film; F.ff = true; F.ffBuf = []
      const fn = (0, eval)('(' + src + ')')
      let r = false
      for (let i = 0; i < 4 && !r; i++) { r = fn(F, arg); F.adv(1000 / 30) }
      F.f++
      return r
    }, [tick.toString(), arg])
    await p.screenshot({ path: join(rec.dir, `f${String(rec.n).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 90 }); rec.n++
    if (done) break
  }
  return k
}

const rec = new Recorder(p, TMP)
if (PROBE) {
  await rec.run(tick, { ff: true, max: 30 * 400, arg: { until: 'end', bot: process.env.BOT || 'pro' } })
  console.log(JSON.stringify(await p.evaluate(() => ({ notes: window.__film.notes.map(n => n[0] + '@' + n[2]).join('\n'), result: nm.W.result }))))
  console.log('errors', errs)
  await b.close(); srv.close(); process.exit(0)
}

const segs = []
let prevEnd = 0
for (const [t0, t1, speed, bot] of CUTS) {
  const v0 = rec.sec
  const arg = { until: t1, bot, hold: Math.round(RESULT_SEC * FPS) }
  // 始まりまで（前の区間の終わりと同じ秒ならそのまま続ける）
  if (t0 > prevEnd) await rec.run(tick, { ff: true, max: 30 * 600, arg: { until: t0, bot } })
  if (speed === 4) await runFast(rec, arg)
  else await rec.run(tick, { max: 30 * 400, arg })
  prevEnd = t1 === 'end' ? 1e9 : t1
  segs.push([t0, t1, speed, v0, rec.sec])
}
// 題名（最後の 2.2 秒）。ゲームの題字と同じ書体
await p.evaluate(() => {
  const c = document.createElement('div'); c.textContent = '夏の夜の蚊'
  // 手配書の見出しと被らないよう、下の帯（ボタンの所）に出す
  c.style.cssText = 'position:fixed;left:0;right:0;bottom:0;height:19%;display:flex;align-items:center;justify-content:center;z-index:99998;background:#1b1612;font:400 46px "Potta One",serif;color:#fff3d6;letter-spacing:.08em;pointer-events:none'
  document.body.appendChild(c)
})
await rec.run(tick, { max: 66, arg: { until: 'end', bot: 'idle', hold: 1e9 } })
const log = await p.evaluate(() => ({ rec: window.__film.rec, gains: window.__film.gains, notes: window.__film.notes }))
await b.close(); srv.close()

const dur = rec.sec
const wav = join(TMP, 'mix.wav'), out = join(OUT_DIR, `${SLUG}-x-1080x1920.mp4`)
mix({ rec: log.rec, gains: log.gains, dur, root: ROOT, out: wav })
encode({ frames: TMP, wav, out })
const info = inspect(out)
const st = stills(out, [0.5, ...segs.map(s => (s[3] + s[4]) / 2), dur - 0.6], join(TMP, 'still'))
writeFileSync(join(ROOT, 'promo/film-log.json'), JSON.stringify({ seed: SEED, cuts: CUTS, segs, info, notes: log.notes, errs, frames: TMP, stills: st }, null, 1))
console.log(JSON.stringify({ out, info, segs, errs, stills: st }, null, 1))
