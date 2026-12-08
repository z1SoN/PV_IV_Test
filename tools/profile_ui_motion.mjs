// Isolated Edge UI profiling. Never connects to USB or controls real hardware.
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {chromium}=require('C:/Users/USER/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const root=fileURLToPath(new URL('../',import.meta.url));
const out=new URL('../build/edge-motion/',import.meta.url);
await mkdir(out,{recursive:true});
const server=spawn(process.execPath,['web/server.mjs'],{cwd:root,env:{...process.env,PORT:'18771'},stdio:['ignore','pipe','pipe']});
let browser;
try {
  await once(server.stdout,'data');
  browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  const result={scope:'HEADLESS EDGE UI ONLY; frame timing does not prove visible GPU smoothness',browser:browser.version(),cases:[]};
  for(const width of [1440,390]) {
    const page=await browser.newPage({viewport:{width,height:900},reducedMotion:'no-preference'});
    await page.addInitScript(()=>{
      window.__uiAnimations=[];
      const original=Element.prototype.animate;
      Element.prototype.animate=function(frames,options){
        window.__uiAnimations.push({element:this.tagName+'.'+this.className,properties:[...new Set(frames.flatMap(f=>Object.keys(f)))]});
        return original.call(this,frames,options);
      };
    });
    await page.goto('http://127.0.0.1:18771/');
    await page.locator('.wave-presets').scrollIntoViewIfNeeded();
    const data=await page.evaluate(async()=>{
      const times=[];let previous=performance.now(),running=true;
      function tick(now){times.push(now-previous);previous=now;if(running)requestAnimationFrame(tick);}
      requestAnimationFrame(tick);
      for(const shape of [1,6,2,0,3,5,1,0]){
        document.querySelector(`[data-wave-preset="${shape}"]`).click();
        await new Promise(resolve=>setTimeout(resolve,90));
      }
      await new Promise(resolve=>setTimeout(resolve,400));running=false;
      const sorted=[...times].sort((a,b)=>a-b);
      return {frames:times.length,p95Ms:sorted[Math.floor(sorted.length*.95)],maxMs:Math.max(...times),over32Ms:times.filter(t=>t>32).length,
        animations:window.__uiAnimations,
        overflow:document.documentElement.scrollWidth>innerWidth,
        finalShape:document.getElementById('waveShape').value};
    });
    result.cases.push({width,...data});
    await page.close();
  }
  const label=process.argv[2]||'after';
  await writeFile(new URL(`profile-${label}.json`,out),JSON.stringify(result,null,2));
  console.log(JSON.stringify({label,browser:result.browser,cases:result.cases.map(({animations,...c})=>({...c,animationCount:animations.length,layoutAnimations:animations.filter(a=>a.properties.includes('height')).length}))},null,2));
}finally{await browser?.close();server.kill();await once(server,'exit');}
