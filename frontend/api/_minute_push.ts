import webPush from 'web-push';
import { randomUUID } from 'node:crypto';
import { encoded, subscription } from './_watch_device.ts';

type FeedEvent = {
  id:number; city:'nyc'|'chi'|'mia'|'lax'|'all';
  kind:'missing'|'stale'|'collector'|'recovered'|'test';
  at:string; lastGood:string|null;
};
type Keys = { publicKey:string; privateKey:string };

const instant = (value:unknown) => typeof value==='string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value)
  ? Date.parse(value) : NaN;

// Counts reflect acceptance by the push service, not a receipt from the device.
export async function sendMinuteAlert(event:FeedEvent, devices:unknown[], keys:Keys) {
  const counts={delivered:0,failed:0};
  if (!Array.isArray(devices)) return counts;
  const now=Date.now(), at=instant(event?.at);
  const lastGood=event?.lastGood===null ? null : instant(event?.lastGood);
  const test=event?.kind==='test';
  const lifetime=test ? 30000 : 300000;
  if (!Number.isSafeInteger(event?.id) || event.id<1 ||
      !['nyc','chi','mia','lax','all'].includes(event.city) ||
      (test ? (event.city!=='all' || devices.length!==1 || lastGood!==null)
        : !['missing','stale','collector','recovered'].includes(event.kind)) ||
      !(at<=now+2000 && now-at<lifetime) || (lastGood!==null && !(lastGood>0 && lastGood<=at)) ||
      !encoded(keys?.publicKey,65) || !encoded(keys?.privateKey,32))
    return {delivered:0,failed:devices.length};

  // A retry must not extend the lifetime of an outdated incident.
  const expires=Math.min(at,now)+lifetime;
  // Older workers already understand the test envelope. It cannot clear a real incident.
  const payload=JSON.stringify(test
    ? {type:'my-bets-test',source:'minute-feed',nonce:randomUUID(),expires}
    : {type:'minute-feed',id:event.id,city:event.city,kind:event.kind,at,lastGood,expires});
  const seen=new Set<string>();
  await Promise.all(devices.map(async raw=>{
    const sub=subscription(raw);
    if (!sub) { counts.failed++; return; }
    if (seen.has(sub.endpoint)) return;
    seen.add(sub.endpoint);
    try {
      await webPush.sendNotification(sub,payload,{
        TTL:Math.ceil((expires-now)/1000), urgency:'high', topic:test?'minute-test':'minute-'+event.city, timeout:4000,
        vapidDetails:{subject:'https://betting.bridgebox.ai',publicKey:keys.publicKey,privateKey:keys.privateKey},
      });
      counts.delivered++;
    } catch { counts.failed++; }
  }));
  return counts;
}
