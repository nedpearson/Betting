"""NWS / Kalshi daily-high agreement study, Nov 21–Dec 19, 2026.

Python 3.11+, standard library only. Run from the repository root:

    python3 scripts/weather_settlement_audit.py /tmp/weather-verify/public > /tmp/cli-check.json

Use --download on the first run to collect missing public records. Subsequent
runs default to offline verification. The external archive contains 124 public responses. Preserve the exact bytes
as STATION.json (IEM annual CLI index), SERIES.json (settled Kalshi listing),
and PRODUCT.txt (NWS full text linked in the CLI index for each date). The
source URLs are constructed below. Each file has a sibling FILE.receipt JSON
containing url, finalURL, status, retrieved (ISO time with zone) and sha256
of the raw response. Hashes check local consistency, not publisher identity.

Require 116 distinct station-days and six finalized contracts per day. Invalid
or missing evidence stops the run. Inspect mismatches even on a successful run.
The Weather Company is the stated settlement source. NWS reports were issued
after the stated trading deadline. This study measures historical agreement
only and must never supply features for predictions made before close.
"""
import argparse
import hashlib
import json
import re
import time
from urllib.request import Request, urlopen
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

IEM = 'https://mesonet.agron.iastate.edu'
KALSHI = 'https://external-api.kalshi.com/trade-api/v2/markets'
START = date(2026, 11, 21)
STATIONS = {
    # Series, UTC hours west (standard time), WFO, WMO heading, CLI site, exchange city
    'KNYC': ('KXHIGHNY', 5, 'OKX', 'CDUS41', 'CENTRAL PARK NY', 'New York City'),
    'KMDW': ('KXHIGHCHI', 6, 'LOT', 'CDUS43', 'CHICAGO-MIDWAY', 'Chicago'),
    'KMIA': ('KXHIGHMIA', 5, 'MFL', 'CDUS42', 'MIAMI', 'Miami'),
    'KLAX': ('KXHIGHLAX', 8, 'LOX', 'CDUS46', 'LOS ANGELES INTL AIRPORT CA', 'Los Angeles'),
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def stamp(value):
    t = datetime.fromisoformat(value)
    require(t.tzinfo is not None, 'Unzoned timestamp')
    return t.timestamp()


def collect(root, name, url):
    target = root / name
    receipt = root / (name + '.receipt')
    if target.exists() or receipt.exists():
        return
    time.sleep(0.6)
    with urlopen(Request(url, headers={'User-Agent': 'BridgeBox public weather settlement research'}), timeout=25) as response:
        require(response.status == 200 and response.geturl() == url, 'Unexpected source for ' + name)
        raw = response.read()
    meta = dict(url=url, finalURL=url, status=200, retrieved=datetime.now(UTC).isoformat(),
                sha256=hashlib.sha256(raw).hexdigest())
    with target.open('xb') as f:
        f.write(raw)
    with receipt.open('x') as f:
        json.dump(meta, f)


def read(root, name, url, download):
    if download:
        collect(root, name, url)
    raw = (root / name).read_bytes()
    receipt = json.loads((root / (name + '.receipt')).read_bytes())
    require(receipt['url'] == receipt['finalURL'] == url and receipt['status'] == 200
            and hashlib.sha256(raw).hexdigest() == receipt['sha256'], 'Bad receipt for ' + name)
    return (json.loads(raw) if name.endswith('.json') else raw.decode().replace('\r', '')), stamp(receipt['retrieved'])


def report(root, index, station, day, month, end, download):
    _, _, office, wmo, site, _ = STATIONS[station]
    tag = 'CLI' + station[1:]
    row, = [r for r in index if r['valid'] == day.isoformat()]
    product = row['product']
    require(row['station'] == station and row['wfo'] == office
            and re.fullmatch(r'\d{12}-K' + office + '-' + wmo + '-' + tag + r'(?:-[A-Z0-9]+)?', product)
            and row['link'] == '/api/1/nwstext/' + product, 'Wrong CLI product')
    text, retrieved = read(root, product + '.txt', IEM + row['link'], download)
    issued = datetime.strptime(product[:12], '%Y%m%d%H%M').replace(tzinfo=UTC)
    header = rf'^{wmo} K{office} {issued:%d%H%M}(?: [A-Z]+)?\s*\n{tag}\s*$'
    title = f'...THE {site} CLIMATE SUMMARY FOR {month.upper()} {day.day} {day.year}...'
    require(end <= issued.timestamp() <= retrieved and re.search(header, text, re.MULTILINE)
            and 'NATIONAL WEATHER SERVICE' in text and 'CLIMATE REPORT' in text
            and title in ' '.join(text.split()), 'Report station, calendar day or issuance mismatch')
    value, = re.findall(r'TEMPERATURE \(F\)\s+YESTERDAY\s+MAXIMUM\s+(-?\d+)R?\s', text)
    require(int(value) == row['high'], 'Raw CLI and parsed index disagree')
    return int(value), issued.timestamp()


def bounds(m):
    lo, hi = m.get('floor_strike'), m.get('cap_strike')
    if m['strike_type'] == 'less' and type(hi) is int and lo is None:
        return -float('inf'), hi - 1, f'T{hi}', f'less than {hi}'
    if m['strike_type'] == 'greater' and type(lo) is int and hi is None:
        return lo + 1, float('inf'), f'T{lo}', f'greater than {lo}'
    require(m['strike_type'] == 'between' and type(lo) is int and hi == lo + 1, 'Bad bracket')
    return lo, hi, f'B{lo + 0.5}', f'between {lo}-{hi}'


def settlement(listing, retrieved, station, day, month, end, high):
    series, _, _, _, _, city = STATIONS[station]
    event = f'{series}-{day:%y}{month[:3].upper()}{day:%d}'
    markets = [m for m in listing if m['event_ticker'] == event]
    require(len(markets) == len({m['ticker'] for m in markets}) == 6, 'Duplicate or missing bracket')
    value, = {m['expiration_value'] for m in markets}
    require(re.fullmatch(r'-?\d+(?:\.0+)?', value), 'Invalid exchange temperature')
    actual = int(value.split('.')[0])
    times = [stamp(m['settlement_ts']) for m in markets]
    require(end <= min(times) <= max(times) <= retrieved, 'Settlement time mismatch')
    close, = {stamp(m['close_time']) for m in markets}
    # Historical metadata changed on Dec 11. Check the explicit calendar rule
    # independently and never assume trades were possible until the later timestamp.
    require(close in (end-60, end+3600), 'Unknown close metadata')
    last = f'The Last Trading Time will be 11:59 PM local time on {month} {day:%d, %Y} regardless of any data releases or events occurring.'
    spans = []
    for m in markets:
        lo, hi, suffix, phrase = bounds(m)
        rule = (f'If the maximum temperature recorded at {city} (CLI{station[1:]}) for '
                f'{month[:3]} {day.day}, {day.year}, is {phrase}° fahrenheit according to The Weather Company, '
                'then the market resolves to Yes.')
        require(m['market_type'] == 'binary' and m['status'] == 'finalized' and m.get('series_ticker', series) == series
                and m['ticker'] == event+'-'+suffix and stamp(m['open_time']) < close
                and m['early_close_condition'].startswith(last) and m['rules_primary'] == rule, 'Contract or rule mismatch')
        hit = lo <= actual <= hi
        require(m['result'] == ('yes' if hit else 'no') and m['settlement_value_dollars'] == ('1.0000' if hit else '0.0000'),
                'Result or payout mismatch')
        spans.append((lo, hi))
    spans.sort()
    require(spans[0][0] == -float('inf') and spans[-1][1] == float('inf')
            and all(a[1]+1 == b[0] for a, b in zip(spans, spans[1:])), 'Gap or overlap in brackets')
    same = any(lo <= high <= hi and lo <= actual <= hi for lo, hi in spans)
    return actual, same, int((close-end)/60), min(times)


def audit(root, download=False):
    if download:
        root.mkdir(parents=True, exist_ok=True)
    rows = []
    for station, (series, offset, *_) in STATIONS.items():
        index, _ = read(root, station+'.json', f'{IEM}/json/cli.py?station={station}&year=2026', download)
        listing, retrieved = read(root, series+'.json', f'{KALSHI}?series_ticker={series}&status=settled'
                                  '&limit=1000&min_settled_ts=1795219200&max_settled_ts=1797811200', download)
        require(listing['cursor'] == '', 'Incomplete Kalshi listing')
        for i in range(29):
            day = START + timedelta(days=i)
            month = 'November' if day.month == 11 else 'December'
            end = stamp(day.isoformat()+'T00:00:00Z') + (24+offset)*3600
            try:
                high, issued = report(root, index['results'], station, day, month, end, download)
                actual, same, delta, settled = settlement(listing['markets'], retrieved, station, day, month, end, high)
            except (ValueError, KeyError, TypeError, OSError) as exc:
                raise ValueError(f'{station} {day} failed verification') from exc
            rows.append(dict(station=station, date=day.isoformat(), nws=high, exchange=actual, sameWinner=same,
                             closeOffset=delta, minutesAfterDayEnd=(issued-end)/60, minutesBeforeSettlement=(settled-issued)/60))
    return dict(all=summary(rows), byStation={s: summary([r for r in rows if r['station'] == s]) for s in STATIONS},
                mismatches=[r for r in rows if r['nws'] != r['exchange'] or not r['sameWinner']])


def summary(rows):
    def span(key):
        values = [r[key] for r in rows]
        return [round(min(values), 2), round(max(values), 2)]
    return dict(matched=len(rows), exactHigh=sum(r['nws'] == r['exchange'] for r in rows),
                sameWinner=sum(r['sameWinner'] for r in rows), afterSettlement=sum(r['minutesBeforeSettlement'] < 0 for r in rows),
                closeOffsetMinutes=Counter(r['closeOffset'] for r in rows),
                issuedAfterDayEndMinutesRange=span('minutesAfterDayEnd'), issuedBeforeSettlementMinutesRange=span('minutesBeforeSettlement'))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('receipts', type=Path)
    parser.add_argument('--download', action='store_true', help='Collect missing public records first')
    args = parser.parse_args()
    print(json.dumps(audit(args.receipts, args.download), indent=2))
