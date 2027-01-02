import type { Register } from 'claude-code'

// Plexus (src/message-box.mjs) asks, this answers: what the message box holds,
// and whether a text could be put into it. Between the questions it does
// nothing at all. The wrapper loads it with --plugin-dir; nothing is installed.
type Order = { do: 'wait' } | { do: 'read' } | { do: 'fill'; text: string; over: string }
type Box = { box: string; there: boolean; filled?: boolean }

const MINUTE = 60_000

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    let held = ''

    // An empty box and none at all look the same. Only one that had something
    // in it and now has not is worth the question, which changes nothing.
    const look = async (): Promise<Box> => {
      const { text } = await $.prompt.read()
      if (text !== '' || held === '') return { box: (held = text), there: text !== '' }
      const empty = await $.prompt.fill({ text: '', mode: 'append' })
      if (empty.isFilled) held = empty.text
      return { box: empty.text, there: empty.isFilled }
    }

    // Takes the place of exactly the text that Plexus knows of, never of
    // something that was typed since. A panel that is still being drawn, or a
    // word that an input method is still working on, gets some time.
    const fill = async (text: string, over: string): Promise<Box> => {
      for (let n = 0; n < 40; n++) {
        const now = await $.prompt.read()
        if (now.text !== over) { held = now.text; return { box: now.text, there: now.text !== '', filled: false } }
        const done = await $.prompt.fill(over === '' ? { text, mode: 'append' } : { text, mode: 'replace' })
        if (done.isFilled) { held = done.text; return { box: done.text, there: true, filled: true } }
        await $.clock.sleep(500)
      }
      return { box: over, there: false, filled: false }
    }

    const follow = async () => {
      let pause = 1000
      let report: object = {}
      let hello = true
      let fresh = true
      for (;;) {
        try {
          const place = (await $.env.get('PLEXUS_MESSAGE_BOX')) ?? `${$.plugin.root}/../../.plexus/connection.json`
          const { url, token } = JSON.parse(await $.fs.read(place))
          // A conversation that nothing has been sent in yet.
          fresh = fresh && (await $.session.messages({ last: 1 }) as unknown[]).length === 0
          const answer = await $.http.fetch(`${url}/api/message-box`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, timeoutMs: 9 * MINUTE,
            body: JSON.stringify({ session: await $.session.id(), cwd: e.cwd, hello, fresh, ...report }),
          })
          if (!answer.ok) throw new Error(`Plexus answered ${answer.status}`)
          hello = false
          pause = 1000
          const order = JSON.parse(answer.text) as Order
          report = order.do === 'read' ? await look() : order.do === 'fill' ? await fill(order.text, order.over) : {}
        } catch {
          // Plexus is not running, or starts again: then from the beginning.
          hello = true
          report = {}
          await $.clock.sleep(pause)
          pause = Math.min(pause * 2, MINUTE)
        }
      }
    }
    follow().catch(() => {})
    return started
  })
}
