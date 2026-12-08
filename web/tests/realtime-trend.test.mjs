import test from 'node:test';
import assert from 'node:assert/strict';
import { trendValues, TrendBuffer } from '../dist/realtime-trend.js';

const sample = {seq:1,status:0,mask:7,mux:[0,6,7,8],uv:[10000,500000,1234567,0]};
test('trend uses ADC volts or a single physical unit, and invalid channels become gaps', () => {
  assert.deepEqual(trendValues(sample,'adc'),[.01,.5,1.234567]);
  assert.deepEqual(trendValues(sample,'voltage'),[2]);
  assert.ok(Math.abs(trendValues(sample,'current')[0]-100)<1e-10);
  assert.ok(Math.abs(trendValues(sample,'power')[0]-200)<1e-10);
  assert.ok(trendValues({...sample,uv:[-10000,500000,0,0]},'current')[0]<0);
  assert.deepEqual(trendValues({...sample,mask:6},'adc'),[null,.5,1.234567]);
  assert.deepEqual(trendValues({...sample,mask:6},'power'),[null]);
  assert.deepEqual(trendValues({...sample,status:1},'adc'),[null,null,null]);
});
test('trend keeps only recent bounded data, ignores duplicates, and preserves discontinuities', () => {
  const buffer = new TrendBuffer();
  buffer.append(sample,0); buffer.append(sample,1);
  assert.equal(buffer.points.length,1);
  buffer.append({...sample,seq:3},10,true);
  assert.equal(buffer.points[1].breakBefore,true);
  buffer.append({...sample,seq:4},120001);
  assert.deepEqual(buffer.points.map(p=>p.sample.seq),[3,4]);
  buffer.clear(); assert.equal(buffer.points.length,0);
  for (let seq=0;seq<6002;seq++) buffer.append({...sample,seq},seq);
  assert.equal(buffer.points.length,6000); assert.equal(buffer.points[0].sample.seq,2);
});
