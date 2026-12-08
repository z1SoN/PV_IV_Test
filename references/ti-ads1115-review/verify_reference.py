"""Compare current register encodings to the pinned TI reference, without hardware I/O.

This performs static expression/field checks, not execution of either C driver.
Run from any directory with: python -X utf8 references/ti-ads1115-review/verify_reference.py
"""
from pathlib import Path
import hashlib
import itertools
import json
import re
import struct

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent
TI = ROOT / 'references/ti-ads1115-official'
current_h = (ROOT / 'Core/Inc/ads1115.h').read_text(encoding='utf-8')
current_c = (ROOT / 'Core/Src/ads1115.c').read_text(encoding='utf-8')
ti_h = (TI / 'ads1115.h').read_text(encoding='utf-8')
branch = re.search(r'#ifndef ADS1115\b(.*?)#else(.*?)#endif', ti_h, re.S)
assert branch, 'TI device selection branch not found'
ti_ads = ti_h[:branch.start()] + branch.group(2) + ti_h[branch.end():]

def definitions(text):
    pattern = r'^\s*#define\s+(\w+)\s+\(?\s*(?:\(uint16_t\)\s*)?(0x[0-9a-fA-F]+|\d+)[uUlL]*\b'
    return {m.group(1): int(m.group(2), 0) for m in re.finditer(pattern, text, re.M)}

ti, own = definitions(ti_ads), definitions(current_c)
enums = {}
for body, name in re.findall(r'typedef\s+enum\s*\{([^}]+)\}\s*(\w+)\s*;', current_h, re.S):
    items, number = {}, 0
    for item in body.split(','):
        item = re.sub(r'/\*.*?\*/', '', item, flags=re.S).strip()
        if not item:
            continue
        parts = item.split('=')
        if len(parts) > 1:
            number = int(parts[1].strip(), 0)
        items[parts[0].strip()] = number
        number += 1
    enums[name] = items

mux_names = [(f'ADS1115_MUX_DIFF_{a}_{b}', f'CONFIG_MUX_AIN{a}_AIN{b}')
             for a, b in [(0, 1), (0, 3), (1, 3), (2, 3)]]
mux_names += [(f'ADS1115_MUX_AIN{i}_GND', f'CONFIG_MUX_AIN{i}_GND') for i in range(4)]
gain_names = [('ADS1115_GAIN_' + x.replace('p', 'V'), 'CONFIG_PGA_' + x + 'V')
              for x in ['6p144', '4p096', '2p048', '1p024', '0p512', '0p256']]
rate_names = [(f'ADS1115_RATE_{r}_SPS', f'CONFIG_DR_{r}SPS')
              for r in [8, 16, 32, 64, 128, 250, 475, 860]]
shift_mux = int(re.search(r'mux\s*<<\s*(\d+)', current_c).group(1))
shift_gain = int(re.search(r'dev->gain\s*<<\s*(\d+)', current_c).group(1))
shift_rate = int(re.search(r'dev->data_rate\s*<<\s*(\d+)', current_c).group(1))
checks = []
for (a, b), (g, h), (r, s) in itertools.product(mux_names, gain_names, rate_names):
    actual = (own['ADS1115_CONFIG_OS'] | enums['ADS1115_Mux'][a] << shift_mux
              | enums['ADS1115_Gain'][g] << shift_gain | own['ADS1115_CONFIG_SINGLE_SHOT']
              | enums['ADS1115_DataRate'][r] << shift_rate | own['ADS1115_CONFIG_COMP_OFF'])
    expected = (ti['CONFIG_OS_CONV_START'] | ti[b] | ti[h] | ti['CONFIG_MODE_SS']
                | ti[s] | ti['CONFIG_COMP_QUE_DISABLE'])
    checks.append(dict(mux=a, gain=g, rate=r, current_hex=f'0x{actual:04X}',
                       ti_hex=f'0x{expected:04X}', match=actual == expected))
assert len(checks) == 384 and all(c['match'] for c in checks)
manifest = json.loads((TI / 'DOWNLOAD_MANIFEST.json').read_text(encoding='utf-8-sig'))
for item in manifest['files']:
    assert hashlib.sha256((TI / item['file']).read_bytes()).hexdigest().upper() == item['sha256']
snapshots = {}
for relative in ['Core/Src/ads1115.c', 'Core/Inc/ads1115.h', 'Core/Src/main.c', 'Core/Src/usb_telemetry.c']:
    data = (ROOT / relative).read_bytes()
    destination = OUT / 'current-snapshot' / relative
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(data)
    snapshots[relative] = hashlib.sha256(data).hexdigest()
result = dict(ti_commit=manifest['commit'], scope='Static encodings only; no TI driver execution or hardware A/B test',
              configurations_checked=len(checks), config_mismatches=sum(not c['match'] for c in checks),
              default_single_ain0_4v096_860sps='0xC3E3', diff_ain2_ain3_4v096_860sps='0xB3E3',
              ti_single_shot_860_predelay_us=758, current_single_shot_860_predelay_us=900000 // 860 + 30,
              reference_hashes_verified=len(manifest['files']), current_source_hashes=snapshots,
              canonical_signed_examples={f'0x{v:04X}': struct.unpack('>h', v.to_bytes(2, 'big'))[0]
                                         for v in [0, 0x7fff, 0x8000, 0xffff]})
(OUT / 'register-comparison.json').write_text(json.dumps(checks, indent=2), encoding='utf-8')
(OUT / 'CHECK_RESULT.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
print(json.dumps(result, indent=2))
