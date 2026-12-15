"""Makes src/data/fuelAirports.json (public US airports that sell fuel) from the FAA NASR snapshot
in the npm package @squawk/airport-data (MIT; the data itself is FAA public data).

Used to suggest fuel stops. Get it with:  npm pack @squawk/airport-data   then unpack it, and run
    python scripts/fuel-airports-to-json.py package/data/airports.json.gz
Each row is [id, name, lat, lon, elevationFt, fuelTypes, runways], where fuelTypes is the FAA's
list ("100LL,A") and each runway is [id, lengthFt, widthFt, surface, lit (1/0), trueHeadingDeg].
Re-run every few months, with the fixes: the FAA updates airports every 28 days.
"""
import gzip, json, sys

d = json.load(gzip.open(sys.argv[1]))
rows = []
for x in d['records']:
    if x.get('facilityType') != 'AIRPORT' or x.get('useType') != 'PUBLIC' or x.get('status') != 'OPEN' or not x.get('fuelTypes'):
        continue
    rws = []
    for r in x.get('runways') or []:
        if not r.get('lengthFt') or str(r.get('id', '')).upper().startswith('H'):
            continue
        ends = r.get('ends') or []
        hdg = ends[0].get('trueHeadingDeg') if ends else None
        lit = 1 if r.get('lighting') not in (None, 'NONE') else 0
        rws.append([r['id'], int(r['lengthFt']), int(r.get('widthFt') or 0), r.get('surfaceType') or '', lit, hdg])
    if not rws:
        continue
    rows.append([x.get('icao') or x['faaId'], x['name'], round(x['lat'], 4), round(x['lon'], 4), round(x['elevationFt']), x['fuelTypes'], rws])
rows.sort()
with open('src/data/fuelAirports.json', 'w', encoding='utf-8') as f:
    json.dump({'source': 'FAA NASR via @squawk/airport-data', 'cycle': d['meta']['nasrCycleDate'], 'airports': rows}, f, separators=(',', ':'))
print(len(rows), 'airports with fuel, cycle', d['meta']['nasrCycleDate'])
