"""Makes worker/data/fixes.json (US named fixes, waypoints, VFR waypoints) from the FAA NASR snapshot
in the npm package @squawk/fix-data (MIT; the data itself is FAA public data).

aviationweather.gov's fix lookup failed (502, Oct 2026), so Runup carries its own list in the Worker.
Get it with:  npm pack @squawk/fix-data   then unpack it, and run
    python scripts/fixes-to-json.py package/data/fixes.json.gz
Each row is [id, lat, lon]. Re-run every few months: the FAA updates fixes every 28 days.
"""
import gzip, json, sys

d = json.load(gzip.open(sys.argv[1]))
rows = sorted({(x['identifier'].upper(), round(x['lat'], 4), round(x['lon'], 4))
               for x in d['records'] if len(x['identifier']) == 5 and x['identifier'].isalpha()})
with open('worker/data/fixes.json', 'w', encoding='utf-8') as f:
    json.dump({'source': 'FAA NASR via @squawk/fix-data', 'cycle': d['meta']['nasrCycleDate'], 'fixes': [list(r) for r in rows]}, f, separators=(',', ':'))
print(len(rows), 'fixes, cycle', d['meta']['nasrCycleDate'])
