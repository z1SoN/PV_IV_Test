"""Native USB HID bench check. ONLY use with the user-confirmed unloaded MOS.

Uses the same commands and raw sample mapping as the scan page. This is real
USB/firmware evidence, separate from the browser's simulated-HID UI tests.
Dependency: hidapi 0.15.0, installed locally under build/hid-python.
"""
import argparse
from collections import deque
import csv
import json
from pathlib import Path
import secrets
import struct
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'build/hid-python'))
import hid


class Board:
    def __init__(self):
        devices = [d for d in hid.enumerate(0x0483, 0x5750)
                   if d.get('usage_page') == 0xff00 and d.get('usage') == 1]
        if len(devices) != 1:
            raise RuntimeError(f'Expected one exact project HID device, found {len(devices)}')
        self.device = hid.device()
        self.device.open_path(devices[0]['path'])
        self.token = secrets.randbelow(0xffffffff) + 1
        self.command_id = 0
        self.frames = deque(maxlen=2048)
        self.acks = []
        self.last_ping = time.monotonic()
        self.control(0x10)

    def control(self, kind, text=None):
        data = bytearray(64)
        data[0], data[1] = kind, 1
        struct.pack_into('<I', data, 60, self.token)
        if text:
            encoded = text.encode('ascii')
            assert len(encoded) <= 57
            data[2] = len(encoded)
            data[3:3 + len(encoded)] = encoded
        if self.device.write(bytes([0]) + data) != 65:
            raise RuntimeError('HID output report write failed')

    def read(self):
        data = bytes(self.device.read(64, timeout_ms=40))
        if not data:
            return None
        if len(data) != 64 or data[1] != 1:
            raise RuntimeError('Invalid HID report')
        if struct.unpack_from('<I', data, 60)[0] != self.token:
            return None
        if data[0] == 1:
            frame = {'seq': struct.unpack_from('<I', data, 4)[0],
                     'device_ms': struct.unpack_from('<I', data, 8)[0],
                     'status': data[2], 'mask': data[3], 'mux': list(data[20:24]),
                     'uv': list(struct.unpack_from('<4i', data, 32))}
            self.frames.append(frame)
            return frame
        if data[0] == 2:
            text = data[3:3 + data[2]].decode('ascii').strip()
            if text.startswith('LIMIT,'):
                f = text.split(',')
                ack = dict(id=int(f[1]), status=f[2], kind='limit', current_ma=int(f[3]),
                           power_mw=int(f[4]), voltage_mv=int(f[5]))
                self.acks.append(ack)
                return ack
            if not text.startswith('LOAD,'):
                raise RuntimeError(f'Load firmware unavailable: {text}')
            f = text.split(',')
            ack = dict(id=int(f[1]), status=f[2], enabled=int(f[3]), code=int(f[4]),
                       device_ms=int(f[5]), known=int(f[6]), reason=int(f[7]))
            self.acks.append(ack)
            return ack
        return None

    def command(self, command, code=None, expected='OK'):
        self.command_id += 1
        self.control(3, f'{command},{self.command_id}' + (f',{code}' if code is not None else '') + '\n')
        deadline = time.monotonic() + 1.8
        while time.monotonic() < deadline:
            result = self.read()
            if result and result.get('id') == self.command_id:
                if result['status'] != expected:
                    raise RuntimeError(f'{command}: {result}')
                self.last_ping = time.monotonic()
                return result
        raise TimeoutError(f'{command} did not return matching ACK')

    def fresh(self, applied_ms, settle_ms=160, count=8, interval_ms=25):
        readings = []
        barrier = False
        last_ms = None
        last_seq = None
        deadline = time.monotonic() + settle_ms / 1000 + count * interval_ms / 1000 + 3
        while len(readings) < count:
            if time.monotonic() >= deadline:
                raise TimeoutError('Fresh ADC sample window timed out')
            if time.monotonic() - self.last_ping >= .45:
                ack = self.command('LOADPING')
                assert ack['enabled'] == 1
            if not self.frames:
                self.read()
                continue
            sample = self.frames.popleft()
            elapsed = (sample['device_ms'] - applied_ms) & 0xffffffff
            if elapsed > 0x7fffffff or elapsed < settle_ms:
                continue
            assert sample['status'] == 0 and sample['mask'] & 3 == 3
            assert sample['mux'] == [0, 6, 7, 8]
            if sample['seq'] == last_seq:
                continue
            last_seq = sample['seq']
            if not barrier:
                barrier = True
                continue
            if last_ms is not None and ((sample['device_ms'] - last_ms) & 0xffffffff) < interval_ms:
                continue
            sample['voltage'] = sample['uv'][1] * 4 / 1e6
            sample['current'] = sample['uv'][0] / 1e6 / .1
            last_ms = sample['device_ms']
            readings.append(sample)
        return readings

    def close(self):
        try:
            self.command('LOADSTOP')
        finally:
            self.control(0x11)
            self.device.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--points', type=int, default=41)
    parser.add_argument('--max-dac', type=float, default=.5)
    parser.add_argument('--hold-seconds', type=int, default=0)
    args = parser.parse_args()
    assert 2 <= args.points <= 101 and 0 < args.max_dac <= .5  # bench probe stays within unloaded test range
    out = ROOT / 'build/load-scan-20261101'
    out.mkdir(parents=True, exist_ok=True)
    board = Board()
    points = []
    checks = {}
    result = {'status': 'running', 'source': 'REAL_USB_HID_UNLOADED_MOS',
              'supply': '3.3 V jumper (user confirmed)', 'points': points, 'checks': checks}
    try:
        initial = board.command('LOADGET')
        board.command('LOADSTOP')
        board.command('LOADSET', 1, expected='ERR_NOT_ARMED')
        checks['reject_unarmed'] = True
        # Ensure real ADC telemetry has arrived before ARM.
        until = time.monotonic() + 1
        while time.monotonic() < until and not board.frames:
            board.read()
        board.command('LOADARM')
        max_code = round(args.max_dac / 2.5 * 65536)
        for index in range(args.points):
            code = round(max_code * index / (args.points - 1))
            board.frames.clear()
            ack = board.command('LOADSET', code)
            assert ack['enabled'] == 1 and ack['known'] == 1 and ack['code'] == code
            readings = board.fresh(ack['device_ms'])
            point = {'index': index, 'dac_code': code, 'dac_theory_v': code / 65536 * 2.5,
                     'voltage_v': sum(s['voltage'] for s in readings) / len(readings),
                     'current_a': sum(s['current'] for s in readings) / len(readings),
                     'power_w': sum(s['voltage'] * s['current'] for s in readings) / len(readings),
                     'sample_count': len(readings), 'samples': readings}
            points.append(point)
            print(f"point {index + 1}/{args.points}: DAC={code}, V={point['voltage_v']:.6f}, I={point['current_a']:.6f}", flush=True)
        stopped = board.command('LOADSTOP')
        assert stopped['enabled'] == 0 and stopped['code'] == 0 and stopped['known'] == 1
        checks['full_scan_and_normal_shutdown'] = True
        board.command('LOADARM')
        board.command('LOADSET', 2621)
        start = time.monotonic()
        while time.monotonic() - start < 2.4:
            board.read()  # Deliberately no LOADPING/LOADSET.
        expired = board.command('LOADGET')
        assert expired['enabled'] == 0 and expired['code'] == 0 and expired['reason'] == 1
        checks['control_lease_timeout_shutdown'] = expired
        board.command('LOADARM')
        board.command('LOADSET', 2621)
        stop = board.command('LOADSTOP')
        assert stop['enabled'] == 0 and stop['code'] == 0
        checks['explicit_stop_shutdown'] = True
        board.command('LOADARM')
        board.command('LOADSET', 2621)
        board.control(0x11)
        time.sleep(.08)
        board.token = secrets.randbelow(0xffffffff) + 1
        board.control(0x10)
        reconnected = board.command('LOADGET')
        assert reconnected['enabled'] == 0 and reconnected['code'] == 0 and reconnected['reason'] == 2
        checks['hid_stop_and_new_session_shutdown'] = reconnected
        if args.hold_seconds:
            board.command('LOADARM')
            board.command('LOADSET', 2621)
            print('GATE_HOLD_ACTIVE: DAC about 0.1 V, enabled, MOS has no external load', flush=True)
            until = time.monotonic() + min(args.hold_seconds, 180)
            while time.monotonic() < until and not (out / 'end-hold.flag').exists():
                if time.monotonic() - board.last_ping >= .45:
                    board.command('LOADPING')
                board.read()
            board.command('LOADSTOP')
            print('GATE_HOLD_FINISHED: disabled, DAC zero', flush=True)
        result['initial'] = initial
        result['final'] = board.command('LOADGET')
        result['status'] = 'pass'
    except BaseException as exc:
        result['status'] = 'fail'
        result['error'] = repr(exc)
        raise
    finally:
        try:
            board.close()
        finally:
            result['acks'] = board.acks
            (out / 'native-hid-result.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
            with (out / 'native-hid-points.csv').open('w', newline='', encoding='utf-8-sig') as f:
                writer = csv.DictWriter(f, fieldnames=['index','dac_code','dac_theory_v','voltage_v','current_a','power_w','sample_count'])
                writer.writeheader()
                writer.writerows({k:v for k,v in p.items() if k != 'samples'} for p in points)
    print('PASS: real USB DAC/EN/ADC scan, explicit stop, lease expiry and session reset', flush=True)


if __name__ == '__main__':
    main()
