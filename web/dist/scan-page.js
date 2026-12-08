import {LoadConnection} from './load-connection.js';
import {SCAN_DEFAULT,PV_SEARCH,scanProfile,physicalReading,runHardwareScan,hardwareCsv,averageScanPoints} from './hardware-scan.js';
import {maximumPowerPoint} from './pv-model.js';
import {codeToVolts} from './dac-protocol.js';
import {animatePanelEntry} from './ui-motion.js';
import {chartPalette,resizeCanvas,withAlpha} from './chart-style.js';
export function mountScanPage(root, device, onConnectionChange) {
  const $=id=>root.querySelector("#"+id);
  const palette=chartPalette(), linkStatus=root.querySelector('.scan-connection');
  const plotMargin={l:62,r:20,t:24,b:36};
  const idleInspect='移动到曲线上查看同一扫描点的电压、电流与功率';
  const view={active:false,link:null,busy:false,controller:null,points:[],profile:SCAN_DEFAULT,phase:'idle',
    target:null,collected:0,load:null,latest:null,message:'连接 USB 设备后开始实测。',complete:false,reason:'partial',hovered:null,task:null,bounds:null,mpp:null};
  let latestRender=0, drawFrame;
  let curve=[],tableLength=-1,tableComplete,tableBounds;
  const names={checking:'检查被测电源与保护限值',arming:'开启 DAC 扫描会话',setting:'变更 DAC 输出',settling:'等待负载稳定',averaging:'记录并平均',recorded:'保存扫描点',disarming:'结束会话并归零',complete:'扫描完成',stopped:'已停止',error:'扫描失败',idle:'尚未开始'};
  const stages={search:'端点搜索',coarse:'粗扫',refine:'功率细扫',verify:'峰值复测'};
  const fields=['scanAutoRange','scanMaxDac','scanPoints','scanSettle','scanSamples','scanInterval','scanCurrentLimit','scanVoltageLimit'];
  const autoSelected=()=>$('scanAutoRange').checked;
  function options(){return scanProfile({autoRange:autoSelected(),minDacVolts:$('scanMinDac').valueAsNumber,maxDacVolts:$('scanMaxDac').valueAsNumber,pointCount:Number($('scanPoints').value),
    settleMs:Number($('scanSettle').value),sampleCount:Number($('scanSamples').value),sampleIntervalMs:Number($('scanInterval').value),
    maxCurrentMa:Number($('scanCurrentLimit').value),maxVoltageMv:Math.round($('scanVoltageLimit').valueAsNumber*1000)});}
  function render(){
    const running=!!view.controller;
    onConnectionChange();
    $('scanLink').textContent=device.connected?'USB 已连接 · 实测采样':'尚未连接 USB';
    linkStatus.classList.toggle('is-connected',device.connected);
    if(view.active){
      const dot=document.getElementById('statusDot'),title=document.getElementById('connectionTitle'),detail=document.getElementById('connectionDetail'),badge=document.getElementById('sampleStatus');
      dot?.classList.toggle('connected',device.connected);
      if(title)title.textContent=device.connected?'USB 设备已连接':'等待连接设备';
      if(detail)detail.textContent=view.latest?`当前：${view.latest.voltage.toFixed(4)} V · ${view.latest.current.toFixed(5)} A`:device.connected?'当前页面已接入共享 USB 连接。':'选择 ADS1115 Custom HID。';
      if(badge)badge.textContent=running?'扫描中':view.latest?'采样正常':device.connected?'等待采样':'尚无采样';
    }
    $('scanLoad').textContent=view.load?`DAC 扫描会话${view.load.enabled?'运行中':'未运行'} · 不控制运放 EN`:'DAC 会话待查询 · 不控制运放 EN';
    $('scanLoadCode').textContent=view.load?.known?`当前 DAC 设定 ${codeToVolts(view.load.code).toFixed(5)} V`:'DAC 设定待确认';
    $('pvStart').disabled=!view.link||view.busy||running||!view.latest;
    $('pvStart').textContent=running?'扫描进行中…':'开始实测扫描';
    $('pvStop').disabled=!view.link||view.busy;
    $('pvExport').disabled=running||!view.points.length;
    for(const id of fields)$(id).disabled=running||view.busy;
    const auto=autoSelected(),autoResult=running||view.points.length?view.profile.autoRange:auto;
    $('scanMinDac').disabled=auto||running||view.busy;
    $('scanMinDacField').hidden=auto;
    $('scanMaxDacLabel').textContent=auto?'DAC 搜索上限 / V':'DAC 扫描上限 / V';
    $('scanPointsLabel').textContent=auto?'粗扫点数':'扫描点数';
    $('scanRangeHint').textContent=auto?`从零码开始，在设定的 DAC 上限内寻找端点，再对最大功率点附近细扫 ${PV_SEARCH.refinementRounds} 轮。`:
      '扫描范围须满足 0 ≤ 下限 < 上限 ≤ 1.5 V，扫描点包含上下限。';
    $('scanEndpointHint').textContent=autoResult?
      `零码电流绝对值 ≤ ${PV_SEARCH.openCurrentA*1000} mA 时识别为近开路。端电压为零码参考的 0～${PV_SEARCH.shortVoltageRatio*100}%，且连续两组平均电流均 ≥ ${PV_SEARCH.openCurrentA*1000} mA 时识别为近短路。`:
      '按手动范围逐点测量，展示起点电压和最后完成点的电流。';
    $('pvSource').textContent=running?'硬件实测 · '+names[view.phase]:view.complete?'实测扫描完成':view.points.length?'实测部分点':'等待实测';
    $('pvStatus').textContent=view.message;
    $('pvProgress').max=autoResult?Math.max(1,view.points.length):view.profile.pointCount;
    $('pvProgress').value=view.points.length;
    if(running&&autoResult)$('pvProgress').removeAttribute('value');
    $('pvProgressText').textContent=autoResult?`${view.points.length} 次测量`:`${view.points.length} / ${view.profile.pointCount} 点`;
    $('pvDac').textContent=view.target?`${view.target.dacVolts.toFixed(5)} V · 0x${view.target.dacCode.toString(16).toUpperCase().padStart(4,'0')}`:'—';
    $('pvReadingCount').textContent=`${view.complete?view.points.at(-1)?.sampleCount||0:view.collected} / ${view.profile.sampleCount}`;
    $('scanLive').textContent=view.latest?`当前：${view.latest.voltage.toFixed(4)} V · ${view.latest.current.toFixed(5)} A`:'等待有效电流/电压样本';
    const first=autoResult?view.bounds?.open:view.points[0],last=autoResult?view.bounds?.short:view.points.at(-1);
    $('pvOpenLabel').textContent=autoResult?'近开路电压':'扫描起点电压';
    $('pvShortLabel').textContent=autoResult?'近短路电流':'最后完成点电流';
    $('pvOpen').textContent=first?first.voltage.toFixed(4):'—';
    $('pvShort').textContent=last?last.current.toFixed(5):'—';
    $('pvOpenDetail').textContent=autoResult?(first?'已确认 · DAC 零码':view.bounds?'零码电流未达到近开路判据':'等待识别'):'手动下限处的实测电压';
    $('pvShortDetail').textContent=autoResult?(last?`已确认 · DAC ${last.dacVolts.toFixed(5)} V`:view.bounds?.upper!=null?'达到搜索上限，未识别近短路':
      ['stopped','error'].includes(view.phase)?'扫描中止，尚未识别':'等待识别'):'最近完整测量的电流';
    const tableChanged=tableLength!==view.points.length||tableComplete!==view.complete||tableBounds!==view.bounds;
    if(tableChanged)curve=view.profile.autoRange?averageScanPoints(view.points):view.points;
    const mpp=view.mpp??(autoResult&&view.complete?null:maximumPowerPoint(curve));
    $('pvMpp').textContent=mpp?mpp.power.toFixed(5):'—';
    $('pvMetricSource').textContent=view.mpp?'复测平均':autoResult?'搜索区间':'实测点';
    $('pvMppDetail').textContent=mpp?`${mpp.voltage.toFixed(4)} V · ${mpp.current.toFixed(5)} A · ${view.mpp?'两组复测':autoResult?'当前候选':'已记录点最大值'}`:
      view.complete?'未测得正向输出功率':'等待扫描点';
    const range=autoResult?`DAC 0～${view.bounds?.upper!=null?codeToVolts(view.bounds.upper).toFixed(5):view.profile.maxDacVolts} V · 粗扫 ${view.profile.pointCount} 点`:
      `DAC ${view.profile.minDacVolts}～${view.profile.maxDacVolts} V · ${view.profile.pointCount} 点`;
    $('scanPlan').textContent=`${range} · 等待 ${view.profile.settleMs} ms · ${view.profile.sampleCount} 次平均 · 间隔 ${view.profile.sampleIntervalMs} ms`;
    root.querySelectorAll('[data-pv-step]').forEach(el=>el.classList.toggle('is-current',running&&el.dataset.pvStep===view.phase));
    if(!tableChanged)return;
    tableLength=view.points.length;tableComplete=view.complete;tableBounds=view.bounds;
    $('pvTableSource').textContent='真实 ADC 样本 · 每行一个完整平均窗口';
    const fragment=document.createDocumentFragment();
    for(const p of view.points){const tr=document.createElement('tr');
      const label=autoResult?
        p===first?'近开路':p===last?'近短路':`${stages[p.scanStage]}${p.scanRound?' '+p.scanRound:''}`:
        p.index===0?'用户设定下限':p.index===last?.index&&view.complete?'用户设定上限':'实测点';
      [p.index+1,p.dacVolts.toFixed(5),p.voltage.toFixed(5),p.current.toFixed(6),p.power.toFixed(6),p.sampleCount,label]
        .forEach(v=>{const td=document.createElement('td');td.textContent=v;tr.append(td);});
      fragment.append(tr);
    }
    if(!view.points.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=7;td.className='empty-cell';td.textContent='尚无实测点。连接后点击开始扫描。';tr.append(td);fragment.append(tr);}
    $('pvRows').replaceChildren(fragment);scheduleDraw();
  }
  async function refreshDevice(){
    if(!device.connected)return;
    const link=new LoadConnection(null,null,{
      onSample:frame=>{
        try{view.latest=physicalReading(frame);}catch{view.latest=null;}
        if(!view.controller&&performance.now()-latestRender>100){latestRender=performance.now();render();}
      },
      onState:load=>{view.load=load;},
      onDisconnect:error=>{
        view.controller?.abort();
        view.link=null;view.latest=null;view.load=null;
        view.message=error.message;
        link.close().catch(()=>{});
        render();
      }
    },device);
    try{
      await link.start();
      if(!device.connected)return;
      view.link=link;
      view.message='已连接。扫描只改变 DAC 并读取 ADC，全程不控制运放 EN。';
    }catch(error){await link.close();throw error;}
  }
  async function connect(){
    if(view.busy||view.controller)return;
    view.busy=true;render();
    try{
      if(device.connected){
        if(view.link)await view.link.stop();
        await view.link?.close();
        await device.disconnect();
        view.link=null;view.load=null;view.latest=null;
        view.message='已断开。EN 保持手动设定电平。';
      }else if(await device.connect()){
        await refreshDevice();
      }
    }catch(error){view.message=error.message;}
    finally{view.busy=false;render();}
  }
  async function start(){
    if(!view.link||view.controller||view.busy)return;
    try{view.profile=options();}catch(error){view.message=error.message;render();return;}
    const controller=new AbortController();view.controller=controller;
    view.points=[];view.complete=false;view.reason='partial';view.hovered=null;view.bounds=null;view.mpp=null;
    const link=view.link;
    view.task=(async()=>{
      try{
        const result=await runHardwareScan({control:link,signal:controller.signal,profile:view.profile,
          onUpdate:update=>{
            Object.assign(view,update);
            const target=update.target,stage=stages[target?.scanStage];
            const step=target?(stage?` · ${stage}${target.scanRound?' '+target.scanRound:''} · 第 ${target.index+1} 次`:
              ` · 第 ${target.index+1}/${view.profile.pointCount} 点`):'';
            view.message=`${names[update.phase]}${step}${update.phase==='averaging'?` · ${update.collected}/${view.profile.sampleCount}`:''}`;
            render();
          }});
        view.complete=true;view.reason=result.reason;view.load=result.shutdown;
        view.message=view.profile.autoRange?
          `完成 ${view.points.length} 次测量，${result.reason==='near_short'?'已确认近短路':'达到搜索上限，未识别近短路'}。DAC 已归零。`:
          `完成 ${view.points.length} 点，DAC 已归零；运放 EN 保持不变。曲线由真实电压、电流测量生成。`;
      }catch(error){view.reason=error.name==='AbortError'?'user_stop':'error';view.phase=error.name==='AbortError'?'stopped':'error';view.message=`${error.name==='AbortError'?'扫描已停止':error.message}；保留 ${view.points.length} 个完整点。${view.load?.status==='OK'&&view.load?.known&&view.load?.enabled===false&&view.load?.code===0?'已收到 DAC 零码回复。':'DAC 归零未确认，请核对硬件状态。'}运放 EN 由调试页手动控制。`;}
      finally{view.controller=null;render();}
    })();
    await view.task;
  }
  async function stop(){
    view.controller?.abort();
    if(!view.link)return;
    try{const ack=await view.link.stop();view.load=ack;if(!view.controller)view.message='DAC 已发送零码；EN 保持手动设定电平。';}
    catch(error){view.message=`DAC 归零未确认：${error.message}。EN 保持手动设定电平。`;}
    render();
  }
  function voltageDomain(mpp){
    const values=curve.map(point=>point.voltage);
    if(mpp)values.push(mpp.voltage);
    return [Math.min(0,...values),Math.max(.1,...values)*1.08];
  }
  function plot(canvas,key,color,unit){
    const surface=resizeCanvas(canvas);
    if(!surface)return;
    const {context:c,width:w,height:h}=surface,m=plotMargin,pw=w-m.l-m.r,ph=h-m.t-m.b;
    const mpp=view.mpp??(view.profile.autoRange&&view.complete?null:maximumPowerPoint(curve));
    const yvals=curve.map(p=>p[key]);
    if(mpp)yvals.push(mpp[key]);
    const [loX,hiX]=voltageDomain(mpp);
    const minSpan=key==='current'?0.01:0.001,loY=Math.min(0,...yvals)-minSpan*.1,hiY=Math.max(minSpan,...yvals)*1.1;
    const x=v=>m.l+(v-loX)/(hiX-loX)*pw,y=v=>m.t+ph-(v-loY)/(hiY-loY)*ph;
    const divisions=w<300?4:5;
    c.lineWidth=1;c.strokeStyle=palette.grid;c.fillStyle=palette.text;
    for(let n=0;n<=divisions;n++){
      const fraction=n/divisions,yy=m.t+ph*fraction,xx=m.l+pw*fraction;
      c.save();c.setLineDash(n===divisions?[]:[3,4]);
      c.beginPath();c.moveTo(m.l,yy);c.lineTo(w-m.r,yy);
      if(n>0&&n<divisions){c.moveTo(xx,m.t);c.lineTo(xx,m.t+ph);}
      c.stroke();c.restore();
      c.textAlign='right';c.fillText((hiY-(hiY-loY)*fraction).toPrecision(3),m.l-8,yy+4);
      c.textAlign='center';c.fillText((loX+(hiX-loX)*fraction).toFixed(3),xx,h-18);
    }
    c.fillStyle=color;c.textAlign='left';c.fillText(unit,m.l,14);
    c.textAlign='right';c.fillStyle=palette.text;c.fillText('电压 / V',w-m.r,h-3);
    if(!view.points.length){c.textAlign='center';c.fillText('等待实测点',m.l+pw/2,m.t+ph/2);return;}
    c.save();c.beginPath();c.rect(m.l,m.t,pw,ph);c.clip();
    c.strokeStyle=color;c.lineWidth=2;c.lineCap='round';c.lineJoin='round';c.beginPath();
    curve.forEach((p,i)=>{if(i)c.lineTo(x(p.voltage),y(p[key]));else c.moveTo(x(p.voltage),y(p[key]));});c.stroke();
    for(const p of curve){c.beginPath();c.arc(x(p.voltage),y(p[key]),2.8,0,Math.PI*2);c.fillStyle=color;c.fill();}c.restore();
    if(mpp){
      const mx=x(mpp.voltage),my=y(mpp[key]);
      c.beginPath();c.arc(mx,my,8,0,Math.PI*2);c.fillStyle=withAlpha(palette.peak,0.2);c.fill();
      c.beginPath();c.arc(mx,my,4.5,0,Math.PI*2);c.fillStyle=palette.peak;c.fill();
    }
    const selected=curve.find(p=>p.dacCode===view.hovered);
    if(selected){
      const sx=x(selected.voltage),sy=y(selected[key]);
      c.strokeStyle=withAlpha(color,0.45);c.setLineDash([3,4]);c.beginPath();c.moveTo(sx,m.t);c.lineTo(sx,m.t+ph);c.stroke();c.setLineDash([]);
      c.fillStyle=withAlpha(color,0.18);c.beginPath();c.arc(sx,sy,9,0,Math.PI*2);c.fill();
      c.strokeStyle=color;c.lineWidth=2;c.fillStyle='#ffffff';c.beginPath();c.arc(sx,sy,4.5,0,Math.PI*2);c.fill();c.stroke();
    }
  }
  function scheduleDraw(){
    if(drawFrame)return;
    drawFrame=requestAnimationFrame(()=>{
      drawFrame=null;
      plot($('pvIvChart'),'current',palette.current,'电流 / A');
      plot($('pvPvChart'),'power',palette.power,'功率 / W');
    });
  }
  $('scanAutoRange').addEventListener('change',()=>{
    render();
    animatePanelEntry($('scanModePanel'));
  });
  $('pvStart').addEventListener('click',start);$('pvStop').addEventListener('click',stop);
  $('pvExport').addEventListener('click',()=>{const blob=new Blob([hardwareCsv(view.points,view.profile,view.complete,view.reason,view.bounds,view.mpp)],{type:'text/csv;charset=utf-8'});const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`PV_HARDWARE_${Date.now()}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
  for(const id of ['pvIvChart','pvPvChart']){
    const canvas=$(id);new ResizeObserver(scheduleDraw).observe(canvas.parentElement);
    canvas.addEventListener('pointermove',event=>{
      if(!view.points.length)return;
      const rect=canvas.getBoundingClientRect(),{l,r}=plotMargin;
      const [lo,hi]=voltageDomain(view.mpp);
      const voltage=lo+(event.clientX-rect.left-l)/(canvas.clientWidth-l-r)*(hi-lo);
      const p=curve.reduce((best,p)=>!best||Math.abs(p.voltage-voltage)<Math.abs(best.voltage-voltage)?p:best,null);
      if(view.hovered!==p.dacCode){view.hovered=p.dacCode;$('pvInspect').textContent=`DAC ${p.dacVolts.toFixed(5)} V · ${p.voltage.toFixed(5)} V · ${p.current.toFixed(6)} A · ${p.power.toFixed(6)} W`;scheduleDraw();}
    });
    canvas.addEventListener('pointerleave',()=>{view.hovered=null;$('pvInspect').textContent=idleInspect;scheduleDraw();});
  }
  return {
    get busy() { return view.busy; },
    get connectionLocked() { return view.busy || !!view.controller; },
    toggleConnection: connect,
    async enter(){
      view.active=true;
      view.busy=true;
      render();
      try{await refreshDevice();}
      catch(error){view.message=error.message;}
      finally{view.busy=false;render();}
    },
    async leave(){
      view.active=false;
      view.controller?.abort();
      await view.link?.close();
      await view.task;
      Object.assign(view,{link:null,controller:null,task:null,points:[],phase:'idle',target:null,
        collected:0,load:null,latest:null,complete:false,reason:'partial',hovered:null,bounds:null,mpp:null,
        message:'正在等待设备状态。'});
      latestRender=0;
      $('pvInspect').textContent=idleInspect;
      render();
    }
  };
}
