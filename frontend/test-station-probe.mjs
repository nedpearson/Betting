// Explicit integration check for public NWS station coverage. Does not publish observations.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { eventPlan, iso, stationDay } from './scripts/live-evidence.mjs'

const live = process.env.NWS_STATION_PROBE === '1' ||
  (process.env.GITHUB_REPOSITORY === 'nedpearson/Betting' && process.env.GITHUB_HEAD_REF === 'fix/station-day-pagination')
if (live) {
  const now = Date.now()
  for (const city of ['nyc','chi','mia','aus','lax','den']) {
    let plan = eventPlan(city, now)
    if (now < plan.day.start) plan = eventPlan(city, now - 86400000)
    test('NWS pagination and gap detection at ' + plan.city.station, { timeout: 45000 }, async t => {
      const times = []
      const read = async url => {
        const r = await fetch(url, { headers: { 'User-Agent': 'Betting public research (https://github.com/nedpearson/Betting)',
          Accept: 'application/geo+json, application/json' }, credentials: 'omit', redirect: 'error',
          cache: 'no-store', signal: AbortSignal.timeout(10000) })
        assert.equal(r.status, 200)
        const body = await r.json()
        t.diagnostic(JSON.stringify({ rows: body.features?.length, more: !!body.pagination?.next,
          station: body.features?.[0]?.properties?.station, latest: body.features?.[0]?.properties?.timestamp,
          oldest: body.features?.at(-1)?.properties?.timestamp, dayStart: iso(plan.day.start) }))
        for (const row of body.features) times.push(Date.parse(row.properties.timestamp))
        return {body, receipt:{ url,received:iso(Date.now()) }}
      }
      const result = await stationDay(plan, read).catch(error => {
        // Independently confirm the interval against actual timestamps. A
        // missing observation is still a failed capture in the live journal.
        for (let i = 1; i < times.length; i++) {
          const old = Math.max(times[i], plan.day.start), recent = times[i-1]
          if (recent - old > 5400000) {
            assert.equal(error.message, 'Gap in NWS observations at '+plan.city.station+' from '+iso(old)+' to '+iso(recent))
            t.diagnostic('WITHHELD · '+error.message)
            return null
          }
        }
        throw error
      })
      if (!result) return t.skip('Real station gap confirmed. No usable station day.')
      assert.ok(result.body.features.length > 0)
      const last = Date.parse(result.body.features[0].properties.timestamp)
      assert.ok(Date.now() - last < 90 * 60000, 'Slow observation feed')
    })
  }
}
