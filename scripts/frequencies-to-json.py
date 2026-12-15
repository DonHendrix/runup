"""Makes src/data/frequencies.json (US airport frequencies for the kneeboard) from OurAirports'
airport-frequencies.csv and airports.csv (public domain, https://github.com/davidmegginson/ourairports-data).

aviationweather.gov's airport data has no frequencies, so Runup carries its own list.
    python scripts/frequencies-to-json.py airport-frequencies.csv airports.csv
Re-run now and then. OurAirports is kept up by volunteers: the sheet says to check the Chart Supplement.
"""
import csv, json, sys
from collections import defaultdict

COUNTRIES = {'US', 'PR', 'VI', 'GU', 'AS', 'MP'}
ORDER = ['ATIS', 'AWOS', 'CLNC', 'GND', 'TWR', 'CTAF', 'UNICOM', 'APP/DEP', 'APP', 'DEP']


def label(t, desc):
    d = desc.upper()
    if t == 'ATIS': return 'ATIS'
    if t in ('ASOS', 'AWOS'): return 'AWOS' if t == 'AWOS' else 'ASOS'
    if t in ('CLD', 'GCCD') or 'CLNC' in d: return 'CLNC'
    if t == 'GND': return 'GND'
    if t == 'TWR': return 'TWR'
    if t == 'CTAF': return 'CTAF'
    if t in ('UNIC', 'A/G'): return 'CTAF' if 'CTAF' in d else 'UNICOM'
    if t in ('A/D', 'APP', 'DEP'):
        return 'APP/DEP' if t == 'A/D' or ('APP' in d and 'DEP' in d) else t
    return None


airports = {r['id']: r for r in csv.DictReader(open(sys.argv[2], encoding='utf-8')) if r['iso_country'] in COUNTRIES}
got = defaultdict(lambda: defaultdict(list))
for r in csv.DictReader(open(sys.argv[1], encoding='utf-8')):
    a = airports.get(r['airport_ref'])
    lab = label(r['type'], r['description'])
    try:
        mhz = float(r['frequency_mhz'])
    except ValueError:
        continue
    if not a or not lab or not 108 <= mhz < 137:   # VHF voice only (no UHF military)
        continue
    f = f'{mhz:.3f}'.rstrip('0')
    f = f + '0' if f.endswith('.') else f
    if f not in got[a['ident']][lab]:
        got[a['ident']][lab].append(f)

freqs, alias = {}, {}
for ident, labs in sorted(got.items()):
    if labs.get('ATIS'):                       # AWOS/ASOS only where there's no ATIS
        labs.pop('AWOS', None); labs.pop('ASOS', None)
    if labs.get('UNICOM') and labs.get('CTAF') and labs['UNICOM'] == labs['CTAF']:
        labs.pop('UNICOM')
    if labs.get('TWR'):                        # towered: CTAF is the tower, and UNICOM is just the FBO
        labs.pop('UNICOM', None)
        if labs.get('CTAF') == labs['TWR']:
            labs.pop('CTAF')
    freqs[ident] = [[k, '/'.join(labs[k][:2])] for k in ORDER + ['ASOS'] if labs.get(k)]
for a in airports.values():
    for code in (a['gps_code'], a['icao_code'], a['local_code']):
        if code and code != a['ident'] and a['ident'] in freqs and code not in freqs:
            alias[code] = a['ident']
with open('src/data/frequencies.json', 'w', encoding='utf-8') as f:
    json.dump({'source': 'OurAirports airport-frequencies.csv (public domain)', 'freqs': freqs, 'alias': alias}, f, separators=(',', ':'))
print(len(freqs), 'airports,', len(alias), 'other codes')
