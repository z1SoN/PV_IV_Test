// Real Chrome with simulated HID only; no physical EN or DAC changes.
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Users/USER/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const isEdge=process.env.UI_BROWSER==='edge';
const root=fileURLToPath(new URL('../',import.meta.url)),out=new URL(isEdge?'../build/edge-motion/debug/':'../build/lightblue-ui/debug/',import.meta.url);
await mkdir(out,{recursive:true});
const server=spawn(process.execPath,['web/server.mjs'],{cwd:root,env:{...process.env,PORT:'18770'},stdio:['ignore','pipe','pipe']});
let browser;
try {
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw new Error('server failed');})]);
  browser=await chromium.launch({executablePath:isEdge?'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe':'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1050}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
    const hid=new EventTarget(),t={commands:[],seq:0,code:0,en:0,pin:0,mask:7,status:0,dropEn:false,dropDac:false,mismatch:false,unsupported:false,wave:false,reason:0,completed:0,dropWaveStart:false,dropWaveStop:false,waveVersion:3};
    class Device extends EventTarget {
      opened=false;timer=null;token=0;
      async open(){this.opened=true;}
      async close(){this.opened=false;clearInterval(this.timer);}
      emit(bytes){const event=new Event('inputreport');Object.assign(event,{device:this,reportId:0,data:new DataView(bytes.buffer)});this.dispatchEvent(event);}
      sample(){const b=new Uint8Array(64),v=new DataView(b.buffer);b[0]=1;b[1]=1;b[2]=t.status;b[3]=t.mask;b.set([0,6,7,8],20);
        if(t.wave){t.completed=Math.floor((Date.now()-t.startedAt)/t.period);if(t.cycles&&t.completed>=t.cycles){t.wave=false;t.code=0;t.reason=10;}}
        v.setUint32(4,t.seq++,true);v.setUint32(8,t.seq*50,true);
        [t.currentRaw??80,t.voltageRaw??4000,16000,0].forEach((raw,i)=>{v.setInt16(24+i*2,raw,true);v.setInt32(32+i*4,raw*125,true);});
        v.setUint32(60,this.token,true);this.emit(b);
      }
      async sendReport(id,b){
        if(id!==0||b.length!==64)throw new Error('invalid report');
        const token=new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(60,true);
        if(b[0]===0x10){this.token=token;this.sample();this.timer=setInterval(()=>this.sample(),50);return;}
        if(b[0]===0x11){clearInterval(this.timer);return;}
        if(b[0]!==3)return;
        const text=new TextDecoder().decode(b.slice(3,3+b[2])),f=text.trim().split(',');t.commands.push(text);
        let reply;
        if(f[0].startsWith('DAC')){
          if(f[0]==='DACSET')t.code=Number(f[2]);if(t.dropDac)return;
          reply=`DAC,${f[1]},OK,${t.code},2500000,1\r\n`;
        }else if(t.unsupported){reply=`ACK,${f[1]},ERR_FORMAT,0,0,6,7,8\r\n`;
        }else if(f[0].startsWith('WAVE')){
          let status='OK';
          if(f[0]==='WAVESTART'){t.wave=true;t.reason=0;t.completed=0;t.code=Number(f[3]);t.period=Number(f[5]);t.cycles=Number(f[7]);t.startedAt=Date.now();if(t.dropWaveStart)return;}
          if(f[0]==='WAVESTOP'){t.wave=false;t.code=0;t.reason=5;if(t.dropWaveStop)return;}
          reply=`WAVE,${f[1]},${status},${Number(t.wave)},${t.code},1,${t.reason},${t.completed}${t.waveVersion===1?'':','+t.waveVersion}\r\n`;
        }else{
          if(f[0]==='ENSET'){t.en=Number(f[2]);if(!t.mismatch)t.pin=t.en;}if(t.dropEn)return;
          reply=`EN,${f[1]},${t.mismatch?'ERR_GPIO':'OK'},${t.en},${t.pin},1\r\n`;
        }
        const payload=new TextEncoder().encode(reply),ack=new Uint8Array(64);ack[0]=2;ack[1]=1;ack[2]=payload.length;ack.set(payload,3);
        new DataView(ack.buffer).setUint32(60,token,true);this.emit(ack);
      }
    }
    const d=new Device();hid.requestDevice=async()=>[d];Object.defineProperty(navigator,'hid',{value:hid,configurable:true});
    t.reset=()=>{t.seq=0;t.en=0;t.pin=0;t.code=0;t.wave=false;t.reason=2;d.sample();};
    t.pause=()=>clearInterval(d.timer);
    t.resume=()=>{clearInterval(d.timer);d.timer=setInterval(()=>d.sample(),50);};
    t.unplug=()=>{clearInterval(d.timer);d.opened=false;const event=new Event('disconnect');Object.assign(event,{device:d});hid.dispatchEvent(event);};
    window.__debugTest=t;
  });
  await page.goto('http://127.0.0.1:18770/');
  assert.ok(await page.locator('#enEnable').isDisabled());
  await page.locator('#connect').click();
  await page.waitForFunction(()=>!document.getElementById('connect').disabled&&!document.getElementById('waveStart').disabled);
  assert.deepEqual(await page.evaluate(()=>window.__debugTest.commands.map(c=>c.split(',')[0])),['DACGET','ENGET','WAVEGET']);
  assert.equal(await page.locator('#enOutput').textContent(),'0');
  assert.equal(await page.locator('#inputVoltage').textContent(),'2.0000');
  assert.equal(await page.locator('#loadCurrent').textContent(),'100.000');
  assert.equal(await page.locator('#inputPower').textContent(),'200.000');
  assert.equal(await page.locator('#ain3Voltage').textContent(),'2.00000');
  assert.equal(await page.locator('#raw0').textContent(),'80');
  assert.equal(await page.locator('a[href="./monitor-history.html"]').count(),0);
  assert.equal((await page.request.get('http://127.0.0.1:18770/monitor-history.html')).status(),404);
  await page.waitForFunction(()=>Number(document.getElementById('trendCount').textContent)>5);
  const hasPrimaryCurve=()=>page.evaluate(()=>{
    const canvas=document.getElementById('trendChart'),pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    for(let i=0;i<pixels.length;i+=4)if(pixels[i+2]>150&&pixels[i+2]>pixels[i+1]+40&&pixels[i+1]>pixels[i]+40&&pixels[i+3]>100)return true;
    return false;
  });
  assert.equal(await hasPrimaryCurve(),true);
  assert.equal(await page.locator('#trendLegend input').count(),3);
  await page.locator('#trendLegend input').first().uncheck();
  await page.waitForFunction(()=>{
    const canvas=document.getElementById('trendChart'),p=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    for(let i=0;i<p.length;i+=4)if(p[i+2]>150&&p[i+2]>p[i+1]+40&&p[i+1]>p[i]+40&&p[i+3]>100)return false;
    return true;
  });
  assert.equal(await hasPrimaryCurve(),false);
  await page.locator('#trendLegend input').first().check();
  await page.locator('#trendView').selectOption('current');
  await page.waitForFunction(()=>document.getElementById('trendChart').getAttribute('aria-label').includes('mA'));
  assert.equal(await page.locator('#trendLegend input').count(),1);
  await page.locator('#trendWindow').selectOption('10');
  await page.locator('#trendPause').click();
  await page.waitForFunction(()=>document.getElementById('trendMode').textContent==='已暂停曲线');
  const frozenCount=await page.locator('#trendCount').textContent(),seq=await page.evaluate(()=>window.__debugTest.seq);
  await page.waitForFunction(seq=>window.__debugTest.seq>seq+3,seq);
  assert.equal(await page.locator('#trendCount').textContent(),frozenCount);
  assert.equal(await page.locator('#inputVoltage').textContent(),'2.0000');
  await page.locator('#trendPause').click();
  await page.waitForFunction(count=>Number(document.getElementById('trendCount').textContent)>Number(count),frozenCount);
  await page.evaluate(()=>window.__debugTest.pause());
  await page.locator('#trendClear').click();
  await page.waitForFunction(()=>document.getElementById('trendCount').textContent==='0');
  assert.equal(await page.locator('#inputVoltage').textContent(),'2.0000');
  await page.evaluate(()=>window.__debugTest.resume());
  await page.locator('#trendView').selectOption('adc');
  await page.evaluate(()=>scrollTo(0,0));
  await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
  await page.screenshot({path:fileURLToPath(new URL('overview-desktop.png',out))});
  for(let shape=0;shape<7;shape++){
    const beforePreset=await page.evaluate(()=>window.__debugTest.commands.length);
    await page.locator(`[data-wave-preset="${shape}"]`).click();
    assert.equal(await page.locator('#waveShape').inputValue(),String(shape));
    assert.equal(await page.locator('.wave-presets [aria-pressed="true"]').count(),1);
    assert.equal(await page.locator(`[data-wave-preset="${shape}"]`).getAttribute('aria-pressed'),'true');
    assert.equal(await page.evaluate(()=>window.__debugTest.commands.length),beforePreset,'visual selection sends no control commands');
    await page.waitForFunction(()=>{
      const group=document.querySelector('.wave-presets');
      const a=group.querySelector('[aria-pressed="true"]').getBoundingClientRect();
      const b=group.querySelector('.selection-indicator').getBoundingClientRect();
      return Math.abs(a.x-b.x)<1&&Math.abs(a.y-b.y)<1&&Math.abs(a.width-b.width)<1;
    });
    for(const [id,visible] of Object.entries({waveFrequency:[0,2,5,6].includes(shape),waveDuty:[0,6].includes(shape),waveCycles:shape!==1,waveEdge:shape===6,waveDelay:shape===1,waveWidth:shape===1,waveDuration:[3,4].includes(shape)})){
      assert.equal(await page.locator('#'+id).isVisible(),visible,`${shape}: ${id}`);
      assert.equal(await page.locator('#'+id).isDisabled(),!visible,`${shape}: ${id} enabled`);
    }
    if(shape===5){
      await page.evaluate(()=>{document.getElementById('waveDuty').value='';document.getElementById('waveEdge').value='';});
      assert.ok(!(await page.locator('#wavePlan').textContent()).includes('占空比'));
    }
    await page.locator('section[aria-label="负载波形发生器"]').screenshot({path:fileURLToPath(new URL(`wave-shape-${shape}.png`,out))});
    await page.locator('#waveStart').click();
    await page.waitForFunction(()=>document.getElementById('waveCapability').textContent==='正在输出');
    const args=await page.evaluate(()=>window.__debugTest.commands.filter(s=>s.startsWith('WAVESTART,')).at(-1).trim().split(',').slice(2).map(Number));
    if([1,2,3,4,5].includes(shape))assert.equal(args[4],0,'unused duty must not be sent as an active parameter');
    if([0,2,3,4,5].includes(shape))assert.equal(args[6],0,'unused edge must be zero');
    assert.ok(await page.locator('#dacApply').isDisabled());assert.ok(await page.locator('#enEnable').isDisabled());
    await page.locator('#waveStop').click();
    await page.waitForFunction(()=>document.getElementById('waveStatus').textContent.includes('零码确认'));
    assert.equal(await page.evaluate(()=>window.__debugTest.code),0);
    assert.equal(await page.locator('#enOutput').textContent(),'0');
  }
  // Finite pulse completes through firmware state rather than a browser waveform timer.
  await page.locator('[data-wave-preset="1"]').click();await page.locator('#waveDelay').fill('50');await page.locator('#waveWidth').fill('50');
  await page.locator('#waveStart').click();
  await page.waitForFunction(()=>document.getElementById('waveStatus').textContent.includes('指定次数已完成'));
  assert.equal(await page.locator('#waveCompleted').textContent(),'1');
  await page.locator('[data-wave-preset="0"]').click();
  assert.equal(await page.locator('#waveCurrentLimit,#wavePowerLimit,#waveVoltageLimit').count(),0);
  await page.evaluate(()=>{window.__debugTest.currentRaw=200;window.__debugTest.voltageRaw=7000;});
  await page.locator('#waveStart').click();
  await page.waitForFunction(()=>document.getElementById('waveCapability').textContent==='正在输出');
  const aboveLimitSeq=await page.evaluate(()=>window.__debugTest.seq);
  await page.waitForFunction(seq=>window.__debugTest.seq>seq+14,aboveLimitSeq);
  assert.equal(await page.evaluate(()=>window.__debugTest.wave),true);
  assert.ok(!(await page.evaluate(()=>window.__debugTest.commands)).some(c=>c.startsWith('LIMIT')));
  await page.locator('#waveStop').click();
  await page.waitForFunction(()=>document.getElementById('waveStatus').textContent.includes('零码确认'));
  await page.evaluate(()=>{window.__debugTest.currentRaw=80;window.__debugTest.voltageRaw=4000;});
  await page.evaluate(()=>{window.__debugTest.dropWaveStart=true;});await page.locator('#waveStart').click();
  await page.waitForFunction(()=>document.getElementById('waveStatus').textContent.includes('未收到 WAVE 确认'));
  assert.ok(await page.locator('#dacApply').isDisabled());
  await page.evaluate(()=>{window.__debugTest.dropWaveStart=false;});await page.locator('#waveStop').click();
  await page.waitForFunction(()=>document.getElementById('waveStatus').textContent.includes('零码确认'));
  await page.locator('#waveStart').click();
  await page.waitForFunction(()=>document.getElementById('waveCapability').textContent==='正在输出');
  await page.evaluate(()=>{window.__debugTest.dropWaveStop=true;});await page.locator('#waveStop').click();
  await page.waitForFunction(()=>document.getElementById('waveStatus').textContent.includes('未收到 WAVE 确认'));
  assert.equal(await page.locator('#waveCapability').textContent(),'输出状态待确认');
  assert.equal(await page.locator('#dacOutput').textContent(),'—');
  await page.evaluate(()=>{window.__debugTest.dropWaveStop=false;});await page.locator('#waveRead').click();
  await page.waitForFunction(()=>!document.getElementById('waveStart').disabled);
  const beforeInvalidWave=await page.evaluate(()=>window.__debugTest.commands.length);
  await page.locator('#waveHigh').fill('1.6');await page.locator('#waveStart').click();
  assert.equal(await page.evaluate(()=>window.__debugTest.commands.length),beforeInvalidWave);
  await page.locator('[data-wave-preset="0"]').click();
  await page.locator('#enDisable').click();
  await page.waitForFunction(()=>document.getElementById('enOutput').textContent==='1');
  await page.locator('#enEnable').click();
  await page.waitForFunction(()=>document.getElementById('enOutput').textContent==='0');
  await page.locator('#dacVoltage').fill('0.625');await page.locator('#dacApply').click();
  await page.waitForFunction(()=>document.getElementById('dacOutput').textContent==='0.62500');
  const before=await page.evaluate(()=>window.__debugTest.commands.length);
  await page.locator('#dacVoltage').fill('2.6');await page.locator('#dacApply').click();
  assert.equal(await page.evaluate(()=>window.__debugTest.commands.length),before);
  await page.locator('#dacZero').click();
  await page.waitForFunction(()=>document.getElementById('dacOutput').textContent==='0.00000');
  await page.evaluate(()=>{window.__debugTest.mask=6;});
  await page.waitForFunction(()=>document.getElementById('loadCurrent').textContent==='—');
  assert.equal(await page.locator('#inputPower').textContent(),'—');assert.equal(await page.locator('#inputVoltage').textContent(),'2.0000');
  await page.evaluate(()=>{window.__debugTest.mask=7;window.__debugTest.status=1;});
  await page.waitForFunction(()=>document.getElementById('inputVoltage').textContent==='—');
  await page.evaluate(()=>{window.__debugTest.status=0;});
  await page.waitForFunction(()=>document.getElementById('inputVoltage').textContent==='2.0000');
  await page.evaluate(()=>window.__debugTest.pause());
  await page.waitForFunction(()=>document.getElementById('sampleStatus').textContent==='采样已过期');
  assert.equal(await page.locator('#inputVoltage').textContent(),'—');
  await page.evaluate(()=>window.__debugTest.resume());
  await page.waitForFunction(()=>document.getElementById('sampleStatus').textContent==='采样正常');
  await page.evaluate(()=>{window.__debugTest.dropEn=true;});
  await page.locator('#enDisable').click();
  await page.waitForFunction(()=>document.getElementById('enStatus').textContent.includes('未收到 EN 确认'));
  assert.equal(await page.locator('#enOutput').textContent(),'—');assert.ok(await page.locator('#enEnable').isDisabled());
  await page.evaluate(()=>{window.__debugTest.dropEn=false;});await page.locator('#enRead').click();
  await page.waitForFunction(()=>document.getElementById('enOutput').textContent==='1');
  await page.evaluate(()=>{window.__debugTest.mismatch=true;});await page.locator('#enEnable').click();
  await page.waitForFunction(()=>document.getElementById('enStatus').textContent.includes('不一致'));
  assert.equal(await page.locator('#enOutput').textContent(),'—');
  await page.evaluate(()=>{window.__debugTest.mismatch=false;window.__debugTest.reset();});
  await page.waitForFunction(()=>document.getElementById('enStatus').textContent.includes('复位'));
  assert.equal(await page.locator('#dacOutput').textContent(),'—');assert.equal(await page.locator('#enOutput').textContent(),'—');
  await page.locator('#enRead').click();await page.locator('#dacRead').click();await page.locator('#waveRead').click();
  await page.waitForFunction(()=>!document.getElementById('enEnable').disabled&&!document.getElementById('dacApply').disabled);
  await page.waitForFunction(()=>Number(document.getElementById('trendCount').textContent)>5);
  // Fast changes must settle on the last selection; reduced motion keeps fields immediate.
  await page.locator('[data-wave-preset="1"]').click();
  await page.locator('[data-wave-preset="6"]').click();
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('[data-wave-preset="1"]').click();
  assert.ok(await page.locator('#waveWidth').isVisible());
  assert.ok(!(await page.locator('#waveFrequency').isVisible()));
  assert.equal(await page.evaluate(()=>document.querySelector('.wave-fields').parentElement.getAnimations().length),0);
  assert.equal(await page.locator('#enOutput').textContent(),'0');
  await page.locator('[data-wave-preset="0"]').click();
  await page.locator('#dacVoltage').fill('0.05');
  await page.evaluate(()=>scrollTo(0,0));
  await page.screenshot({path:fileURLToPath(new URL('debug-desktop.png',out)),fullPage:true});
  await page.locator('section[aria-label="负载波形发生器"]').screenshot({path:fileURLToPath(new URL('wave-desktop.png',out))});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:fileURLToPath(new URL('debug-mobile.png',out)),fullPage:true});
  await page.locator('section[aria-label="负载波形发生器"]').screenshot({path:fileURLToPath(new URL('wave-mobile.png',out))});
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>window.__debugTest.unplug());
  await page.waitForFunction(()=>document.getElementById('connectionTitle').textContent==='设备已断开');
  assert.equal(await page.locator('#enOutput').textContent(),'—');assert.ok(await page.locator('#dacApply').isDisabled());
  // An old waveform interface cannot interpret exact pulse-width options.
  await page.evaluate(()=>{window.__debugTest.waveVersion=2;});await page.locator('#connect').click();
  await page.waitForFunction(()=>document.getElementById('waveStatus').textContent.includes('旧版波形接口'));
  assert.ok(await page.locator('#waveStart').isDisabled());
  await page.evaluate(()=>window.__debugTest.unplug());
  await page.waitForFunction(()=>document.getElementById('connectionTitle').textContent==='设备已断开');
  // Old firmware's generic ACK must not be treated as an EN confirmation.
  await page.evaluate(()=>{window.__debugTest.unsupported=true;});await page.locator('#connect').click();
  await page.waitForFunction(()=>document.getElementById('enStatus').textContent.includes('未收到 EN 确认'));
  assert.equal(await page.locator('#enOutput').textContent(),'—');assert.ok(await page.locator('#enEnable').isDisabled());
  assert.deepEqual(errors,[]);
  await writeFile(new URL('RESULT.json',out),JSON.stringify({scope:'SIMULATED HID ONLY',passed:true,checks:['conversion','query-only connect','EN 0/1','DAC','input validation','partial/error/stale samples','lost ACK','GPIO mismatch','reset','unplug','old firmware','desktop/mobile','live canvas traces','curve visibility','physical unit selection','window selection','pause/resume/clear without affecting live readings','old interface removed','seven waveform presets and starts','wave/DAC exclusion','finite waveform completion','no waveform I/V/P thresholds','lost wave START ACK','wave parameter validation','wave stop/zero'],errors},null,2));
  console.log('PASS: debug UI, conversions, EN/DAC controls and failure handling (simulated HID only).');
}finally{if(browser)await browser.close();server.kill();await once(server,'exit');}
