"""Real HID queries only: never starts a waveform or writes DAC / EN."""
import json
from pathlib import Path
import secrets
import struct
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'build/hid-python'))
sys.path.insert(0, str(ROOT / 'build/waveform/python-deps'))
import hid

devices = []
for _ in range(24):
    devices = [d for d in hid.enumerate(0x0483, 0x5750)
               if d.get('usage_page') == 0xff00 and d.get('usage') == 1]
    if devices:
        break
    time.sleep(.25)
if len(devices) != 1:
    raise RuntimeError(f'Expected one project HID, found {len(devices)}')
device = hid.device()
device.open_path(devices[0]['path'])
token = secrets.randbelow(0xffffffff) + 1
result = {'scope': 'REAL_HID_QUERY_ONLY_NO_WAVE_START', 'acks': [], 'samples': []}


def send(kind, text=''):
    data = bytearray(64)
    data[0], data[1] = kind, 1
    struct.pack_into('<I', data, 60, token)
    payload = text.encode('ascii')
    data[2] = len(payload)
    data[3:3 + len(payload)] = payload
    assert device.write(bytes([0]) + data) == 65


try:
    send(0x10)
    for index, command in enumerate(['WAVEGET', 'DACGET', 'ENGET'], start=1):
        send(3, f'{command},{index}\n')
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            packet = bytes(device.read(64, timeout_ms=50))
            if not packet or struct.unpack_from('<I', packet, 60)[0] != token:
                continue
            if packet[0] == 1:
                result['samples'].append({'status': packet[2], 'mask': packet[3],
                    'mux': list(packet[20:24]), 'uv': list(struct.unpack_from('<4i', packet, 32))})
                continue
            if packet[0] == 2:
                text = packet[3:3 + packet[2]].decode('ascii').strip()
                fields = text.split(',')
                if fields[1] == str(index):
                    assert fields[2] == 'OK', text
                    result['acks'].append(text)
                    break
        else:
            raise TimeoutError(f'{command} did not reply')
        send(0x12)
    assert result['acks'][0].split(',')[3:6] == ['0', '0', '1'], result
    assert result['acks'][0].split(',')[-1] == '3', result
    assert result['acks'][1].split(',')[3] == '0', result
    assert result['acks'][2].split(',')[3:6] == ['0', '0', '1'], result
    result['passed'] = True
finally:
    send(0x11)
    device.close()
    out = ROOT / 'build/waveform'
    out.mkdir(exist_ok=True, parents=True)
    (out / 'real-hid-query.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
print(json.dumps(result, ensure_ascii=False))
