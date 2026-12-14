"""Always-on, read-only provider telemetry. No exchange credentials or order routes."""
from __future__ import annotations
import json, math, os, secrets, threading, time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.parse import quote

UTC=timezone.utc
BASE="https://external-api.kalshi.com/trade-api/v2"
ROSTER=[
("MarketDiscovery","Public contract inventory"),("LiveMarketMonitor","Exchange transport and source timestamps"),
("SportsIntelligence","NHL scoreboard monitoring (research only)"),("CryptoIntelligence","Coinbase reference-feed monitoring"),
("EconomicIntelligence","BLS CPI release monitoring"),("WeatherIntelligence","NWS station observations"),
("NewsVerification","Official NWS alert provenance"),("QuantitativeForecasting","Independent forecast validation"),
("MarketMicrostructure","Public quote schema audit"),("ExpectedValueAnalyst","Research-only; uncertified models"),
("PortfolioRiskManager","Account risk service not connected"),("TradeExecutionAdvisor","Live execution disabled"),
("ModelValidation","Calibration evidence availability"),("BehavioralRisk","Account risk service not connected"),
("SystemReliability","Provider freshness and failures"),("ChiefInvestmentOfficer","Research-only; no recommendations")
]
def iso(t=None): return datetime.fromtimestamp(time.time() if t is None else t,UTC).isoformat()
def timestamp(value):
    if not isinstance(value,str): return None
    try:
        t=datetime.fromisoformat(value.replace("Z","+00:00"))
        return t.timestamp() if t.tzinfo is not None else None
    except ValueError: return None
def age_of(ts,now):
    n=timestamp(ts)
    return now-n if n is not None and n<=now else None
def classify(ok,ts,ttl,now):
    if not ok:return "DISCONNECTED"
    age=age_of(ts,now)
    if age is None:return "DEGRADED"
    return "STALE" if age>ttl else "CONNECTED"
class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None
def get(url):
    with build_opener(NoRedirect()).open(Request(url,headers={"User-Agent":"BridgeBox research telemetry","Accept":"application/json"}),timeout=8) as r:
        raw=r.read(2_000_001)
    if len(raw)>2_000_000:raise ValueError("oversize")
    return json.loads(raw)
def probe(name,desc,ttl,url,parse):
    start=time.monotonic()
    try:
        data=get(url); ts,summary=parse(data)
        if ts is not None and not isinstance(ts,str):raise ValueError("invalid timestamp")
        ok=True;error=None
    except Exception:
        ts=None;summary=None;ok=False;error="Provider request or schema validation failed"
    return {"name":name,"description":desc,"transport":"rest_poll","stale_after_sec":ttl,
        "last_source_ts":ts,"last_update_utc":iso(),"probe_latency_ms":round((time.monotonic()-start)*1000,1),
        "latency_ms_p50":None,"last_error":error,"settlement_grade":False,
        "licensing_note":"Public research reference; settlement equivalence not certified.",
        "ok":ok,"summary":summary}
def exchange(d):
    if type(d.get("exchange_active")) is not bool:raise ValueError("exchange status")
    return None,"Exchange status endpoint responded; no quote timestamp"
def markets(d):
    rows=d.get("markets")
    if not isinstance(rows,list):raise ValueError("market schema")
    valid=[m for m in rows if isinstance(m,dict) and isinstance(m.get("ticker"),str)]
    if len(valid)!=len(rows):raise ValueError("invalid market entry")
    def number(x):
        try:return float(x)
        except (TypeError,ValueError):return float("nan")
    quotes=sum(1 for m in valid if 0<=number(m.get("yes_bid_dollars"))<=number(m.get("yes_ask_dollars"))<=1)
    return None,f"{len(valid)} public NYC contracts; {quotes} valid bid/ask pairs. Source quote time unavailable."
def coinbase(d):
    price=float(d["price"])
    if not math.isfinite(price) or price<=0:raise ValueError("price")
    return d.get("time"),"BTC reference ticker schema valid"
def nws(d):
    p=d["properties"]; v=p["temperature"]
    if v.get("unitCode")!="wmoUnit:degC" or not isinstance(v.get("value"),(int,float)) or not math.isfinite(v["value"]):raise ValueError("temperature")
    return p.get("timestamp"),"Station observation schema valid"
def sports(d):
    # NHL scoreboard is a date-scoped public snapshot, not a timestamped live event stream.
    games=d.get("games")
    if not isinstance(d.get("currentDate"),str) or not isinstance(games,list):raise ValueError("scoreboard")
    datetime.fromisoformat(d["currentDate"])
    if any(not isinstance(g,dict) or not isinstance(g.get("id"),int) or not isinstance(g.get("gameState"),str) for g in games):raise ValueError("game schema")
    return None,f"NHL scoreboard date {d['currentDate']}: {len(games)} games. Source update timestamp unavailable."
def economy(d):
    if d.get("status")!="REQUEST_SUCCEEDED":raise ValueError("BLS request")
    series=d["Results"]["series"]
    if len(series)!=1 or series[0]["seriesID"]!="CUUR0000SA0":raise ValueError("BLS series")
    rows=[]
    for item in series[0]["data"]:
        period=item.get("period","")
        if len(period)==3 and period.startswith("M") and period[1:].isdigit() and 1<=int(period[1:])<=12:
            if item.get("value") in ("-", None):continue
            value=float(item["value"])
            if not math.isfinite(value):raise ValueError("invalid CPI")
            rows.append((int(item["year"]),int(period[1:])))
    if not rows:raise ValueError("no CPI observations")
    year,month=max(rows)
    return None,f"BLS CPI-U latest observation period: {year:04d}-{month:02d}. Publication timestamp not supplied."
def official_alerts(d):
    rows=d.get("features")
    if not isinstance(rows,list):raise ValueError("alert schema")
    stamps=[]
    for item in rows:
        props=item["properties"]
        if not isinstance(props.get("id"),str) or not isinstance(props.get("senderName"),str):raise ValueError("alert provenance")
        t=timestamp(props.get("sent"))
        if t is None or t>time.time():raise ValueError("alert timestamp")
        stamps.append(t)
    # An old active warning or an empty alert list is not an ingestion failure.
    return None,f"NWS Louisiana active-alert collection: {len(rows)} records; latest issued {iso(max(stamps)) if stamps else 'none'}. No collection update timestamp."
SLOW_PROBES=[
    (300,"sports_nhl","NHL scoreboard",300,"https://api-web.nhle.com/v1/score/",sports),
    (21600,"economic_bls","BLS CPI-U",2678400,"https://api.bls.gov/publicAPI/v2/timeseries/data/CUUR0000SA0",economy),
    (120,"news_nws_alerts","NWS Louisiana official alerts",300,"https://api.weather.gov/alerts/active?area=LA",official_alerts)
]
PROBES=[
("kalshi_rest","Kalshi exchange status",60,BASE+"/exchange/status",exchange),
("kalshi_market_snapshot","Kalshi public market snapshot",60,BASE+"/markets?series_ticker=KXHIGHNY&status=open&limit=50",markets),
("crypto_coinbase","Coinbase BTC reference",60,"https://api.exchange.coinbase.com/products/BTC-USD/ticker",coinbase),
]+[("nws_"+s,"NWS "+s+" station",5400,"https://api.weather.gov/stations/"+s+"/observations/latest",nws) for s in ("KNYC","KMDW","KMIA","KLAX")]
UNCONFIGURED=[
("weather_minutetemp","minuteTemp private WeatherEdge workspace","Separate protected service; no licensed data forwarded.",90),
("kalshi_ws","Kalshi streaming","No authenticated streaming feed connected.",15),
("economic_fred","FRED","FRED API not configured; BLS CPI monitored separately.",86400),
("weather_openmeteo","Open-Meteo","Model issue-time provenance not connected to this worker.",1800)]
class Registry:
    def __init__(self):
        self.lock=threading.Lock();self.rows={};self.history={};self.agents={};self.last_cycle=None
    def record(self,index,status,summary,failed=False):
        a=self.agents.setdefault(index,{"decisions_count":0,"errors_count":0,"recent_logs":deque(maxlen=6)})
        a["status"]=status;a["last_active_utc"]=iso()
        a["decisions_count"]+=int(not failed);a["errors_count"]+=int(failed)
        a["recent_logs"].append({"ts":a["last_active_utc"],"summary":summary})
    def update(self,results):
        with self.lock:
            for r in results:
                name=r["name"]; h=self.history.setdefault(name,{"recent":deque(maxlen=50),"messages":0,"errors":0})
                h["recent"].append(r["ok"]);h["messages"]+=int(r["ok"]);h["errors"]+=int(not r["ok"])
                self.rows[name]=r
            by=self.rows
            for i,key in [(0,"kalshi_market_snapshot"),(1,"kalshi_rest"),(3,"crypto_coinbase"),(8,"kalshi_market_snapshot")]:
                r=by.get(key)
                if r:self.record(i,"ACTIVE" if r["ok"] else "DEGRADED",r["summary"] or r["last_error"],not r["ok"])
            # Slow sources record work only when a new probe completes, never on cached cycles.
            slow_roles={"sports_nhl":2,"economic_bls":4,"news_nws_alerts":6}
            for r in results:
                if r["name"] in slow_roles:
                    self.record(slow_roles[r["name"]],"ACTIVE" if r["ok"] else "DEGRADED",r["summary"] or r["last_error"],not r["ok"])
            weather=[r for k,r in by.items() if k.startswith("nws_")]
            fresh=sum(classify(r["ok"],r["last_source_ts"],r["stale_after_sec"],time.time())=="CONNECTED" for r in weather)
            self.record(5,"ACTIVE" if fresh else "DEGRADED",f"{fresh}/{len(weather)} station observations within source-age thresholds")
            self.record(12,"ACTIVE","Calibration evidence audit completed: no independently certified probability dataset loaded")
            self.record(14,"ACTIVE",f"{len(by)} provider probes audited; stale sources excluded from freshness claims")
            self.last_cycle=time.time()
    def snapshot(self):
        with self.lock:
            now=time.time(); cycle_stale=self.last_cycle is None or now-self.last_cycle>120
            feeds=[]
            for k,r in self.rows.items():
                h=self.history[k]; age=age_of(r["last_source_ts"],now)
                state=classify(r["ok"],r["last_source_ts"],r["stale_after_sec"],now)
                if cycle_stale and state=="CONNECTED":state="STALE"
                feeds.append({**{k:v for k,v in r.items() if k not in ("ok","summary")},"state":state,
                    "age_sec":age,"messages_total":h["messages"],"errors_total":h["errors"],"reliability":sum(h["recent"])/len(h["recent"])})
            for name,desc,note,ttl in UNCONFIGURED:
                feeds.append({"name":name,"description":desc,"transport":"not_connected","state":"NOT_CONFIGURED","age_sec":None,
                    "stale_after_sec":ttl,"last_source_ts":None,"last_update_utc":None,"latency_ms_p50":None,"reliability":None,
                    "messages_total":0,"errors_total":0,"last_error":None,"settlement_grade":False,"licensing_note":note})
            agents=[]
            for i,(name,role) in enumerate(ROSTER):
                a=self.agents.get(i)
                row={"name":f"Agent-{i+1:02d}-{name}","role":role,"status":"NOT_CONFIGURED",
                    "last_active_utc":None,"decisions_count":None,"errors_count":None,"recent_logs":[]}
                if a:
                    row.update({**a,"recent_logs":list(a["recent_logs"])})
                    deadlines={2:360,4:21720,6:180}
                    last=age_of(row["last_active_utc"],now)
                    if cycle_stale or last is None or last>deadlines.get(i,120):row["status"]="STALE"
                elif i in (7,9,11,15):row["status"]="RESEARCH_GATE"
                agents.append(row)
            return {"agents":agents,"feeds":feeds,"last_cycle":iso(self.last_cycle) if self.last_cycle else None,
                "worker_verified":not cycle_stale,"operational_mode":"persistent_research",
                "calibration":{"status":"EVIDENCE_UNAVAILABLE","resolved_count":None,"note":"Independent forecast certification not established. Historical observations alone are insufficient."}}
REG=Registry()
def loop():
    last_slow={}
    while True:
        try:
            now=time.monotonic()
            batch=list(PROBES); due=[]
            for cadence,name,desc,ttl,url,parse in SLOW_PROBES:
                if name not in last_slow or now-last_slow[name]>=cadence:
                    if name=="sports_nhl":
                        # Dated endpoint avoids redirect; use a UTC date, clearly reported by provider.
                        url+=datetime.now(UTC).date().isoformat()
                    batch.append((name,desc,ttl,url,parse));due.append(name)
            with ThreadPoolExecutor(max_workers=4) as pool: results=list(pool.map(lambda p:probe(*p),batch))
            for name in due:last_slow[name]=time.monotonic()
            REG.update(results)
        except Exception:
            pass
        time.sleep(30)
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def send_json(self,status,data):
        raw=json.dumps(data,allow_nan=False).encode()
        self.send_response(status);self.send_header("Content-Type","application/json");self.send_header("Cache-Control","private, no-store")
        self.send_header("Content-Length",str(len(raw)));self.end_headers();self.wfile.write(raw)
    def do_GET(self):
        if self.path=="/healthz":return self.send_json(200,{"status":"process_running"})
        token=os.environ.get("BOI_TELEMETRY_TOKEN","")
        if not token or not secrets.compare_digest(self.headers.get("Authorization","").encode(),("Bearer "+token).encode()):return self.send_json(401,{"error":"Unauthorized"})
        if self.path!="/api/telemetry":return self.send_json(404,{"error":"Not found"})
        self.send_json(200,REG.snapshot())
    def do_POST(self):self.send_json(405,{"error":"Read-only service"})
if __name__=="__main__":
    if len(os.environ.get("BOI_TELEMETRY_TOKEN",""))<32:raise SystemExit("Telemetry secret required")
    threading.Thread(target=loop,daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0",int(os.environ.get("PORT","8080"))),Handler).serve_forever()
