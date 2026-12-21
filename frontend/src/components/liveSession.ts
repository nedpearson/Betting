import { useEffect, useState } from 'react'

export const available = () => !document.hidden && navigator.onLine
export function useLiveSession() {
  const [now, setNow] = useState(Date.now)
  const [session, change] = useState({ online: available(), version: 0 })
  useEffect(() => {
    let previous = Date.now()
    function reset(e?: Event) {
      const online = e?.type !== 'pagehide' && available()
      previous = Date.now()
      setNow(previous)
      change(s => ({ online, version: s.version + 1 }))
    }
    const timer = window.setInterval(() => {
      const next = Date.now()
      if (next - previous > 3000 || next < previous) reset()
      else setNow(next)
      previous = next
    }, 500)
    const events = ['online', 'offline', 'pagehide', 'pageshow']
    for (const e of events) window.addEventListener(e, reset)
    document.addEventListener('visibilitychange', reset)
    return () => {
      clearInterval(timer)
      for (const e of events) window.removeEventListener(e, reset)
      document.removeEventListener('visibilitychange', reset)
    }
  }, [])
  return { ...session, now, online: session.online && available() }
}

export function fresh(s: string, now: number, limit: number) {
  const age = Math.max(Date.now(), now) - Date.parse(s)
  return typeof s === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(s) && age >= -1500 && age < limit
}
type Snapshot = { fetched_at: string }
type Load<T> = { path:string, page?:T, error?:string, ms?:number }
// No overlapping requests. Abort superseded work and never expose a response under another URL.
export function usePage<T extends Snapshot>(path:string, interval:number, limit:number, now:number, timeoutMs = Math.min(10000, limit)) {
  const [state, save] = useState<Load<T>>({path:''})
  useEffect(() => {
    if (!path) { save({path:''}); return }
    let disposed=false, timer=0, failed=0, last=-Infinity
    let controller:AbortController
    save({path})
    async function refresh() {
      if (disposed || !available()) return
      controller = new AbortController()
      const timeout=window.setTimeout(()=>controller.abort(), timeoutMs)
      const started = performance.now()
      let delay=interval
      try {
        const res=await fetch(path,{cache:'no-store',signal:controller.signal})
        if (res.status===429) {
          const hint=Number(res.headers.get('retry-after'))
          delay=Math.max(30000,Number.isFinite(hint)?hint*1000:0)
        }
        if(!res.ok) throw Error()
        const page:T=await res.json()
        if (disposed || !available()) return
        if (!page || !fresh(page.fetched_at,Date.now(),limit) || Date.parse(page.fetched_at)<last)
          throw Error('Time check failed')
        last=Date.parse(page.fetched_at)
        save({path,page,ms:Math.round(performance.now()-started)})
        failed=0
      } catch (e) {
        if(disposed)return
        failed++
        delay=Math.max(delay===interval?0:delay, Math.min(60000,3000*2**Math.min(failed-1,5)))
        const reason=e instanceof Error && e.message==='Time check failed' ? e.message : 'Feed unavailable'
        save({path,error:reason+' · retrying in '+Math.ceil(delay/1000)+'s'})
      } finally {
        clearTimeout(timeout)
        if (!disposed) timer=window.setTimeout(refresh,delay)
      }
    }
    void refresh()
    return ()=>{disposed=true;clearTimeout(timer);controller?.abort()}
  },[path,interval,limit,timeoutMs])
  if (!path || state.path!==path || !available()) return {path} as Load<T>
  if (state.page && !fresh(state.page.fetched_at,now,limit)) return {path,error:'Snapshot expired · refreshing'} as Load<T>
  return state
}
