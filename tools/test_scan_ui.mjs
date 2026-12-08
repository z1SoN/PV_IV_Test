// Browser UI + simulated HID ONLY. See native-hid-result.json for separate real-board evidence.
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Users/USER/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const isEdge=process.env.UI_BROWSER==='edge';
const root=fileURLToPath(new URL('../',import.meta.url)),out=new URL(isEdge?'../build/edge-motion/scan/':'../build/lightblue-ui/scan/',import.meta.url);
await mkdir(out,{recursive:true});
const server=spawn(process.execPath,['web/server.mjs'],{cwd:root,env:{...process.env,PORT:'18769'},stdio:['ignore','pipe','pipe']});
let browser;
try{
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw new Error('server failed');})]);
  browser=await chromium.launch({executablePath:isEdge?'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe':'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1050}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    const trace={commands:[],code:0,enabled:false,token:0,time:0,seq:0,known:true,supplyV:2,currentMa:120,powerMw:250,voltageMv:2500,reason:0,
      starts:0,opens:0,closes:0,stops:0,protectionReasons:[],protectionPings:0,hideTripSample:false};
    const hid=new EventTarget();
    const realCreate=URL.createObjectURL.bind(URL);URL.createObjectURL=blob=>{window.__scanCsv=blob.text();return realCreate(blob);};
    class Device extends EventTarget{
      constructor(){super();this.opened=false;this.vendorId=0x0483;this.productId=0x5750;this.timer=null;}
      async open(){trace.opens++;this.opened=true;}
      async close(){trace.closes++;this.opened=false;clearInterval(this.timer);}
      emit(b){const e=new Event('inputreport');Object.assign(e,{device:this,reportId:0,data:new DataView(b.buffer)});this.dispatchEvent(e);}
      sample(){
        const b=new Uint8Array(64),v=new DataView(b.buffer);b[0]=1;b[1]=1;b[3]=7;trace.time+=10;
        v.setUint32(4,trace.seq++,true);v.setUint32(8,trace.time,true);b.set([0,6,7,8],20);
        const rawI=trace.enabled?Math.round(trace.code/65536*2.5*800):0;
        v.setInt16(24,rawI,true);v.setInt32(32,rawI*125,true);
        const loadV=trace.enabled&&trace.pvKneeV?trace.code/65536*2.5/trace.pvKneeV:0;
        const rawV=Math.round(trace.supplyV*Math.max(0,1-loadV)/4/0.000125);v.setInt16(26,rawV,true);v.setInt32(36,rawV*125,true);
        if(trace.enabled){
          const current=Math.abs(rawI*0.00125),voltage=Math.abs(rawV*0.000125*4);
          const reason=current*1000>trace.currentMa?6:voltage*1000>trace.voltageMv?8:current*voltage*1000>trace.powerMw?7:0;
          if(reason){
            trace.enabled=false;trace.code=0;trace.reason=reason;trace.protectionReasons.push(reason);
            // Firmware may trip before the host's sampling window sees the peak.
            // The next frames are zero; LOADPING must still report the protection.
            if(trace.hideTripSample)return;
          }
        }
        v.setInt16(28,20000,true);v.setInt32(40,2500000,true);v.setUint32(60,trace.token,true);this.emit(b);
      }
      async sendReport(id,b){assertPacket(id,b);const token=new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(60,true);
        if(b[0]===0x10){trace.starts++;trace.token=token;if(trace.enabled)trace.code=0;trace.enabled=false;clearInterval(this.timer);this.sample();this.timer=setInterval(()=>this.sample(),20);return;}
        if(b[0]===0x11){trace.stops++;trace.enabled=false;trace.code=0;clearInterval(this.timer);return;}
        if(b[0]!==3)return;
        const text=new TextDecoder().decode(b.slice(3,3+b[2]));trace.commands.push(text);const f=text.trim().split(',');
        if(f[0]==='LOADARM'){trace.code=0;trace.enabled=true;trace.known=true;trace.reason=0;}
        if(f[0]==='LOADSET')trace.code=Number(f[2]);
        if(f[0]==='LOADSTOP'){trace.enabled=false;trace.code=0;trace.reason=5;}
        if(f[0]==='LIMITSET'){[trace.currentMa,trace.powerMw,trace.voltageMv]=f.slice(2).map(Number);}
        if(f[0]==='LOADPING'&&!trace.enabled&&trace.reason>=6)trace.protectionPings++;
        let textReply;
        if(f[0]==='DACGET')textReply=`DAC,${f[1]},OK,${trace.code},2500000,1\r\n`;
        else if(f[0]==='ENGET')textReply=`EN,${f[1]},OK,1,1,1\r\n`;
        else if(f[0]==='WAVEGET')textReply=`WAVE,${f[1]},OK,0,${trace.code},1,0,0,3\r\n`;
        else if(f[0].startsWith('LIMIT'))textReply=`LIMIT,${f[1]},OK,${trace.currentMa},${trace.powerMw},${trace.voltageMv}\r\n`;
        else textReply=`LOAD,${f[1]},${f[0]==='LOADPING'&&!trace.enabled&&trace.reason>=6?'ERR_PROTECT':'OK'},${Number(trace.enabled)},${trace.code},${trace.time},1,${trace.reason}\r\n`;
        const payload=new TextEncoder().encode(textReply);
        const r=new Uint8Array(64);r[0]=2;r[1]=1;r[2]=payload.length;r.set(payload,3);new DataView(r.buffer).setUint32(60,token,true);this.emit(r);
      }
    }
    function assertPacket(id,b){if(id!==0||b.length!==64)throw new Error('invalid report');}
    const d=new Device();hid.requestDevice=async()=>[d];Object.defineProperty(navigator,'hid',{value:hid,configurable:true});
    trace.unplug=()=>{clearInterval(d.timer);trace.enabled=false;trace.code=0;d.opened=false;const e=new Event('disconnect');Object.assign(e,{device:d});hid.dispatchEvent(e);};
    window.__scanTest=trace;
  });
  await page.goto('http://127.0.0.1:18769/scan.html');
  const autoRange=page.getByRole('switch',{name:'启用自动端点搜索与功率细扫'});
  assert.equal(await autoRange.isChecked(),false);
  assert.ok(await page.locator('#scanMinDac').isVisible());
  assert.ok(await page.locator('#pvStart').isDisabled());
  assert.equal(await page.locator('#pvRows tr').count(),1);assert.equal(await page.locator('#pvOpen').textContent(),'—');
  await page.locator('#connect').click();
  await page.waitForFunction(()=>!document.getElementById('pvStart').disabled);
  assert.deepEqual(await page.evaluate(()=>window.__scanTest.commands.map(c=>c.split(',')[0])),['LOADGET','LIMITGET']);
  assert.ok((await page.locator('#scanLoad').textContent()).includes('不控制运放 EN'));
  await page.emulateMedia({reducedMotion:'no-preference'});
  await autoRange.evaluate(input=>input.addEventListener('change',()=>{
    window.__scanModeDuration=document.getElementById('scanModePanel').getAnimations()[0]?.effect.getTiming().duration;
  },{once:true}));
  await autoRange.check();
  assert.equal(await page.evaluate(()=>window.__scanModeDuration),500);
  assert.ok(await page.locator('#scanMinDac').isHidden());
  await page.evaluate(()=>{window.__scanTest.pvKneeV=0.04;});
  for(const [id,value]of [['scanPoints','7'],['scanSettle','10'],['scanSamples','2'],['scanInterval','5']])await page.locator('#'+id).fill(value);
  await page.locator('#pvStart').click();
  assert.ok(await autoRange.isDisabled());
  await page.waitForFunction(()=>!document.getElementById('pvStart').disabled&&document.getElementById('pvStatus').textContent.includes('已确认近短路'));
  assert.equal(await page.locator('#pvOpen').textContent(),'2.0000');
  assert.ok(Math.abs(Number(await page.locator('#pvShort').textContent())-0.038)<0.002);
  assert.ok(Math.abs(Number(await page.locator('#pvMpp').textContent())-0.02)<0.001);
  assert.equal(await page.locator('#pvMetricSource').textContent(),'复测平均');
  assert.ok(await page.locator('#pvRows tr').filter({hasText:'功率细扫 3'}).count());
  await page.locator('#pvExport').click();await page.waitForFunction(()=>!!window.__scanCsv);
  assert.ok((await page.evaluate(()=>window.__scanCsv)).includes('HARDWARE_IV,true,near_short'));
  assert.equal(await page.evaluate(()=>window.__scanTest.code),0);
  await page.evaluate(()=>{window.__scanTest.pvKneeV=null;window.__scanTest.commands=[];window.__scanCsv=null;});
  await autoRange.press('Space');
  assert.equal(await autoRange.isChecked(),false);
  assert.equal(await page.locator('#scanMinDac').inputValue(),'0');
  const beforeInvalid=await page.evaluate(()=>window.__scanTest.commands.length);
  for(const value of ['','-0.01','0.05','0.06']){
    await page.locator('#scanMinDac').fill(value);await page.locator('#pvStart').click();
    assert.ok((await page.locator('#pvStatus').textContent()).includes('DAC 扫描范围需满足'));
    assert.equal(await page.evaluate(()=>window.__scanTest.commands.length),beforeInvalid);
  }
  await page.locator('#scanMinDac').fill('0');
  for(const [id,value]of [['scanPoints','3'],['scanSettle','10'],['scanSamples','2'],['scanInterval','5']])await page.locator('#'+id).fill(value);
  await page.locator('#pvStart').click();
  await page.waitForFunction(()=>document.getElementById('pvStatus').textContent.includes('完成 3 点'));
  assert.equal(await page.locator('#pvRows tr').count(),3);
  let trace=await page.evaluate(()=>window.__scanTest);
  assert.equal(trace.enabled,false);assert.equal(trace.code,0);
  assert.deepEqual(trace.commands.filter(c=>c.startsWith('LOADSET,')).map(c=>Number(c.trim().split(',')[2])),[0,656,1311]);
  assert.equal(await page.locator('#pvOpen').textContent(),'2.0000');
  assert.ok((await page.locator('#pvStatus').textContent()).includes('运放 EN 保持不变'));
  await page.locator('#pvExport').click();await page.waitForFunction(()=>!!window.__scanCsv);
  const csv=await page.evaluate(()=>window.__scanCsv);assert.ok(csv.includes('HARDWARE_IV,true'));
  await writeFile(new URL('mock-scan.csv',out),csv);
  await page.screenshot({path:fileURLToPath(new URL('scan-desktop.png',out)),fullPage:true});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:fileURLToPath(new URL('scan-mobile.png',out)),fullPage:true});
  await page.setViewportSize({width:1440,height:1050});
  const beforeRange=await page.evaluate(()=>window.__scanTest.commands.length);
  await page.locator('#scanMinDac').fill('0.01');await page.locator('#scanMaxDac').fill('0.03');
  await page.locator('#pvStart').click();
  assert.ok(await page.locator('#scanMinDac').isDisabled());assert.ok(await page.locator('#scanMaxDac').isDisabled());
  await page.waitForFunction(()=>document.getElementById('pvStatus').textContent.includes('完成 3 点'));
  assert.deepEqual(await page.evaluate(start=>window.__scanTest.commands.slice(start).filter(c=>c.startsWith('LOADSET,')).map(c=>Number(c.trim().split(',')[2])),beforeRange),[262,524,786]);
  assert.equal(await page.evaluate(()=>window.__scanTest.code),0);
  assert.ok((await page.locator('#scanPlan').textContent()).includes('DAC 0.01～0.03 V'));
  assert.ok((await page.locator('#pvRows tr').first().textContent()).includes('用户设定下限'));
  assert.ok((await page.locator('#pvRows tr').last().textContent()).includes('用户设定上限'));
  await page.evaluate(()=>{window.__scanCsv=null;});await page.locator('#pvExport').click();
  await page.waitForFunction(()=>!!window.__scanCsv);
  const rangeCsv=await page.evaluate(()=>window.__scanCsv);
  const [rangeHeader,...rangeRows]=rangeCsv.trim().split('\r\n').map(row=>row.split(','));
  assert.ok(rangeRows.every(row=>row[rangeHeader.indexOf('min_dac_v')]==='0.01'&&row[rangeHeader.indexOf('max_dac_v')]==='0.03'));
  await writeFile(new URL('mock-bounded-scan.csv',out),rangeCsv);
  await page.screenshot({path:fileURLToPath(new URL('bounded-scan-desktop.png',out)),fullPage:true});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:fileURLToPath(new URL('bounded-scan-mobile.png',out)),fullPage:true});
  await page.setViewportSize({width:1440,height:1050});
  await page.locator('#scanMinDac').fill('0');await page.locator('#scanMaxDac').fill('0.05');
  await page.evaluate(()=>{window.__scanTest.hideTripSample=true;window.__scanTest.supplyV=6;});
  assert.equal(await page.locator('#scanPowerLimit').count(),0);
  await page.locator('#scanVoltageLimit').fill('7');await page.locator('#scanCurrentLimit').fill('1000');
  await page.locator('#scanMaxDac').fill('0.9');await page.locator('#scanSamples').fill('64');
  for(let attempt=0;attempt<2;attempt++){
    const pings=await page.evaluate(()=>window.__scanTest.protectionPings);
    await page.locator('#pvStart').click();
    await page.waitForFunction(()=>!document.getElementById('pvStart').disabled&&document.getElementById('pvStatus').textContent.includes('输入功率超过退出限值'));
    assert.ok(await page.evaluate(previous=>window.__scanTest.protectionPings>previous,pings));
    assert.equal(await page.evaluate(()=>window.__scanTest.enabled),false);
    assert.equal(await page.evaluate(()=>window.__scanTest.code),0);
    assert.ok((await page.locator('#pvStatus').textContent()).includes('已收到 DAC 零码回复'));
  }
  await page.screenshot({path:fileURLToPath(new URL('power-protection.png',out)),fullPage:true});
  // Lower the requested DAC endpoint; keep the same protection threshold.
  await page.locator('#scanMaxDac').fill('0.5');await page.locator('#scanSamples').fill('2');
  await page.locator('#pvStart').click();
  await page.waitForFunction(()=>document.getElementById('pvStatus').textContent.includes('完成 3 点'));
  assert.equal(await page.evaluate(()=>window.__scanTest.starts),1);
  assert.equal(await page.evaluate(()=>window.__scanTest.powerMw),5000);
  assert.deepEqual(await page.evaluate(()=>window.__scanTest.protectionReasons),[7,7]);
  assert.equal(await page.evaluate(()=>window.__scanTest.code),0);
  await page.screenshot({path:fileURLToPath(new URL('power-protection-restarted.png',out)),fullPage:true});
  await page.locator('#scanCurrentLimit').fill('120');await page.locator('#scanVoltageLimit').fill('2.5');
  await page.locator('#scanMaxDac').fill('0.05');
  await page.evaluate(()=>{window.__scanTest.hideTripSample=false;});
  const arms=await page.evaluate(()=>window.__scanTest.commands.filter(c=>c.startsWith('LOADARM,')).length);
  await page.evaluate(()=>{window.__scanTest.supplyV=0;});
  await page.locator('#pvStart').click();
  await page.waitForFunction(()=>document.getElementById('pvStatus').textContent.includes('未检测到被测电源'));
  assert.equal(await page.evaluate(()=>window.__scanTest.commands.filter(c=>c.startsWith('LOADARM,')).length),arms);
  await page.evaluate(()=>{window.__scanTest.supplyV=2;});
  await page.locator('#scanCurrentLimit').fill('10');await page.locator('#pvStart').click();
  await page.waitForFunction(()=>document.getElementById('pvStatus').textContent.includes('电流超过退出限值'));
  assert.equal(await page.evaluate(()=>window.__scanTest.enabled),false);
  await page.locator('#scanCurrentLimit').fill('120');await page.locator('#scanSamples').fill('64');
  await page.locator('#pvStart').click();
  await page.waitForFunction(()=>document.getElementById('pvStatus').textContent.includes('记录并平均'));
  await page.locator('#pvStop').click();
  await page.waitForFunction(()=>document.getElementById('pvStatus').textContent.includes('扫描已停止'));
  assert.equal(await page.evaluate(()=>window.__scanTest.code),0);
  await page.locator('#pvStart').click();
  await page.waitForFunction(()=>document.getElementById('pvStatus').textContent.includes('记录并平均'));
  await page.evaluate(()=>window.__scanTest.unplug());
  await page.waitForFunction(()=>document.getElementById('pvStart').disabled&&document.getElementById('pvStatus').textContent.includes('未确认'));
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.setViewportSize({width:1440,height:1050});
  await page.locator('#connect').click();
  await page.locator('#pvStart:enabled').waitFor();
  await page.locator('#pvStart').click();
  await page.waitForFunction(()=>window.__scanTest.enabled);
  const beforeSwitch=await page.evaluate(()=>({
    opens:window.__scanTest.opens,closes:window.__scanTest.closes,
    stops:window.__scanTest.stops,starts:window.__scanTest.starts,token:window.__scanTest.token
  }));
  await page.locator('.sidebar-nav .selection-indicator.is-positioned').waitFor({state:'visible'});
  await page.evaluate(()=>{
    window.__usbButton=document.getElementById('connect');
    window.__sidebarMoved=false;
    document.querySelector('.sidebar-nav .selection-indicator').addEventListener('transitionrun',event=>{
      if(event.propertyName==='transform')window.__sidebarMoved=true;
    });
  });
  await page.locator('.sidebar-nav a[href="./"]').click();
  await page.waitForURL('http://127.0.0.1:18769/');
  await page.waitForFunction(()=>window.__sidebarMoved);
  await page.waitForFunction(()=>document.getElementById('enOutput')?.textContent==='1');
  await page.locator('#connect:enabled').waitFor();
  assert.equal(await page.evaluate(()=>document.getElementById('connect')===window.__usbButton),true);
  assert.equal(await page.locator('button#connect').count(),1);
  const afterSwitch=await page.evaluate(()=>({
    opens:window.__scanTest.opens,closes:window.__scanTest.closes,stops:window.__scanTest.stops,
    starts:window.__scanTest.starts,token:window.__scanTest.token,enabled:window.__scanTest.enabled,
    code:window.__scanTest.code
  }));
  assert.deepEqual(afterSwitch,{...beforeSwitch,starts:beforeSwitch.starts+1,
    token:beforeSwitch.token%0xffffffff+1,enabled:false,code:0});
  await page.evaluate(()=>{window.__scanTest.code=123;});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.locator('#connect').isVisible(),true);
  const usbBounds=await page.locator('#connect').boundingBox();
  assert.ok(usbBounds.x<30&&usbBounds.y+usbBounds.height>814);
  await page.locator('.page-tabs a[href="./scan.html"]').click();
  await page.waitForURL('http://127.0.0.1:18769/scan.html');
  await page.locator('#pvStart:enabled').waitFor();
  assert.equal(await page.locator('#pvExport').isDisabled(),true);
  assert.equal(await page.evaluate(()=>window.__scanTest.code),123);
  assert.equal(await page.evaluate(()=>window.__scanTest.opens),beforeSwitch.opens);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goBack();
  await page.waitForURL('http://127.0.0.1:18769/');
  await page.locator('#connect:enabled').waitFor();
  await page.locator('.page-tabs .selection-indicator').waitFor({state:'visible'});
  assert.equal(await page.evaluate(()=>window.__scanTest.opens),beforeSwitch.opens);
  assert.equal(await page.evaluate(()=>document.querySelector('.page-tabs .selection-indicator').getAnimations().length),0);
  await page.locator('#connect').click();
  await page.waitForFunction(expected=>window.__scanTest.closes===expected,beforeSwitch.closes+1);
  assert.deepEqual(errors,[]);
  await writeFile(new URL('RESULT.json',out),JSON.stringify({status:'pass',hardware:'SIMULATED HID ONLY',checks:['query-only connection','DAC-only scan lifecycle','zero before baseline','invalid DAC bounds send no commands','nonzero DAC lower and upper bounds included','bounds locked while scanning','DAC range preserved in CSV and labels','current protection exit','power protection reported by heartbeat','unchanged overload trips again on retry','power protection restart without reconnecting or raising limits','normal zero at end','stop cancels partial point','repeated scans request new zero ACK','disconnect invalidates control','no EN drive claims','CSV and desktop/mobile layout'],pageErrors:errors},null,2));
  console.log('PASS: DAC-only scan UI, completion/stop/protection/restart/unplug, CSV and layout (simulated HID).');
  console.log('PASS: desktop, mobile and history navigation reset device sessions without closing USB.');
  console.log('PASS: automatic PV endpoints, three refinement rounds, confirmed peak and CSV (simulated HID).');
}finally{await browser?.close();server.kill();await once(server,'exit');}
