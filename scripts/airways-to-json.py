"""Makes src/data/airways.json (US Victor, Jet, T and Q routes and the other FAA airways) from the
FAA NASR snapshot in the npm package @squawk/airway-data (MIT; the data itself is FAA public data).

Runup uses it to fill in the points along an airway in a route like "CWK V17 ACT".
Get it with:  npm pack @squawk/airway-data   then unpack it, and run
    python scripts/airways-to-json.py package/data/airways.json.gz
Each airway is a list of its stretches (the same name can be used in the lower 48, Alaska and
Hawaii); each stretch is its points in order, [id, lat, lon]. Re-run with the fixes (every few months).
"""
import gzip, json, sys

d = json.load(gzip.open(sys.argv[1]))
airways = {}
for r in d['records']:
    pts = []
    for w in r['waypoints']:
        wid = (w.get('identifier') or w.get('name') or '').upper()
        if 'lat' in w and 'lon' in w:
            pts.append([wid, round(w['lat'], 4), round(w['lon'], 4)])
    if len(pts) >= 2:
        airways.setdefault(r['designation'].upper(), []).append(pts)
with open('src/data/airways.json', 'w', encoding='utf-8') as f:
    json.dump({'source': 'FAA NASR via @squawk/airway-data', 'cycle': d['meta']['nasrCycleDate'], 'airways': airways}, f, separators=(',', ':'))
print(len(airways), 'airways,', sum(len(p) for s in airways.values() for p in s), 'points, cycle', d['meta']['nasrCycleDate'])
