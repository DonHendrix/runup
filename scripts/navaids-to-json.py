"""Makes src/data/navaids.json (US VORs, NDBs, TACANs...) from OurAirports' navaids.csv.

aviationweather.gov's navaid lookup came back empty (Oct 2026), so Runup carries its own list.
Get the file from https://github.com/davidmegginson/ourairports-data (navaids.csv, public domain),
then:  python scripts/navaids-to-json.py navaids.csv
Each row is [id, name, type, lat, lon]. Re-run now and then: navaids change rarely.
"""
import csv, json, sys

TYPES = {'VOR-DME': 'VOR/DME', 'NDB-DME': 'NDB/DME'}
COUNTRIES = {'US', 'PR', 'VI', 'GU', 'AS', 'MP'}
rows = []
for x in csv.DictReader(open(sys.argv[1], encoding='utf-8')):
    if x['iso_country'] not in COUNTRIES or not x['latitude_deg'] or not x['longitude_deg']:
        continue
    rows.append([x['ident'].upper(), x['name'], TYPES.get(x['type'], x['type']), round(float(x['latitude_deg']), 4), round(float(x['longitude_deg']), 4)])
rows.sort()
with open('src/data/navaids.json', 'w', encoding='utf-8') as f:
    json.dump({'source': 'OurAirports navaids.csv (public domain)', 'navaids': rows}, f, separators=(',', ':'))
print(len(rows), 'navaids')
