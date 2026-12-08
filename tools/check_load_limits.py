"""Real HID protocol check with EN OFF throughout; never starts a load scan."""
import json
from pathlib import Path
from probe_load_path import Board, ROOT

out = ROOT / 'build/real-scan-20261101'
out.mkdir(parents=True, exist_ok=True)
board = Board()
result = {'status': 'running', 'scope': 'REAL_HID_CONFIGURATION_ONLY_NO_LOAD_ENABLE'}
try:
    result['before'] = board.command('LOADGET')
    assert result['before']['enabled'] == 0 and result['before']['code'] == 0
    result['initial_limits'] = board.command('LIMITGET')
    result['configured'] = board.command('LIMITSET', '120,250,2500')
    assert result['configured']['current_ma'] == 120
    assert result['configured']['power_mw'] == 250
    assert result['configured']['voltage_mv'] == 2500
    result['invalid_rejected'] = board.command('LIMITSET', '0,250,2500', expected='ERR_RANGE')
    result['after'] = board.command('LOADGET')
    assert result['after']['enabled'] == 0 and result['after']['code'] == 0
    result['status'] = 'pass'
finally:
    try:
        board.close()
    finally:
        result['acks'] = board.acks
        (out / 'native-hid-limits.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
print('PASS: real HID limit query/configuration/range rejection; load never armed')
