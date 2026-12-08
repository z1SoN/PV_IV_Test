"""Finite 5 mV DAC test, allowed only while live I/V confirm no source voltage.
No EN writes. Leaves DAC at zero, never performs a power/load scan.
"""
import json
from pathlib import Path
import secrets
import struct
import sys
import time
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'build/waveform/python-deps'))
import hid
items=[d for d in hid.enumerate(0x0483,0x5750) if d.get('usage_page')==0xff00 and d.get('usage')==1]
assert len(items)==1
port=hid.device();port.open_path(items[0]['path'])
token=secrets.randbelow(0xffffffff)+1
result={'scope':'REAL_HID_FINITE_5MV_DAC_COMMAND_TEST_NO_SOURCE','acks':[],'samples':[],'passed':False}
pulse='--pulse' in sys.argv
if pulse: result['scope']='REAL_HID_EXACT_PULSE_5MV_DELAY227_WIDTH173'
enforce_input_guard=True
command_id=0

def send(kind,text=''):
    b=bytearray(64);b[0]=kind;b[1]=1;struct.pack_into('<I',b,60,token)
    payload=text.encode('ascii');b[2]=len(payload);b[3:3+len(payload)]=payload
    assert port.write(bytes([0])+b)==65

def read():
    b=bytes(port.read(64,timeout_ms=30))
    if not b or struct.unpack_from('<I',b,60)[0]!=token:return
    if b[0]==1:
        sample={'status':b[2],'mask':b[3],'uv':list(struct.unpack_from('<4i',b,32))}
        result['samples'].append(sample)
        assert sample['status']==0 and sample['mask']==7
        if enforce_input_guard:
            assert abs(sample['uv'][0])<=500 and abs(sample['uv'][1])<=25000,'Source I/V no longer near zero: stop test'
    elif b[0]==2:return b[3:3+b[2]].decode('ascii').strip().split(',')

def command(name,*args):
    global command_id
    command_id+=1;send(3,','.join(map(str,[name,command_id,*args]))+'\n')
    deadline=time.monotonic()+1
    while time.monotonic()<deadline:
        f=read()
        if f and f[1]==str(command_id):
            result['acks'].append(','.join(f));assert f[2]=='OK',f;return f
    raise TimeoutError(name)

try:
    send(0x10)
    end=time.monotonic()+.15
    while time.monotonic()<end:read()
    assert len(result['samples'])>=3,'Fresh ADC samples required'
    assert command('ENGET')[3:6]==['0','0','1']
    assert command('DACGET')[3]=='0'
    start=command('WAVESTART',1,0,131,400,0,1,173) if pulse else command('WAVESTART',0,0,131,400,50,1,0)
    assert start[3]=='1'
    end=time.monotonic()+(.26 if pulse else .24)
    while time.monotonic()<end:read()
    high=command('WAVEGET');assert high[3:6]==['1','131','1'],high
    end=time.monotonic()+(.24 if pulse else .26)
    while time.monotonic()<end:read()
    done=command('WAVEGET');assert done[3:]==['0','0','1','10','1','3'],done
    result['passed']=True
finally:
    enforce_input_guard=False
    try:
        result['stop_ack']=command('WAVESTOP')
    finally:
        send(0x11);port.close()
        (ROOT/('build/waveform-options/real-pulse.json' if pulse else 'build/waveform/real-finite-wave.json')).write_text(json.dumps(result,indent=2),encoding='utf-8')
print(json.dumps({'passed':result['passed'],'acks':result['acks'],'sample_count':len(result['samples'])}))
