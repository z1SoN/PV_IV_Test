import {waveProfile,waveArgs,waveCodeAt,codeToVolts,waveOptions,WAVE_SHAPES} from './waveform.js';
import {visibleWaveFields,transitionWaveFields,transitionContent} from './ui-motion.js';
import {chartPalette,resizeCanvas} from './chart-style.js';
const reasons={1:'通信超时，波形已停止',2:'连接已重置，波形已停止',3:'ADC 异常',4:'SPI 输出失败',5:'已停止并请求归零',6:'电流超限',7:'功率超限',8:'输入电压超限',9:'SPI 输出超时',10:'指定次数已完成，已请求归零'};
const errors={ERR_RANGE:'参数超出范围',ERR_BUSY:'DAC 正由扫描或波形占用，请先停止',ERR_ADC:'ADC 未就绪',ERR_EN:'请先在 EN 控制中输出 0 使能',ERR_NOT_READY:'当前固件不支持波形输出，请烧录新版固件',ERR_SPI:'SPI 输出失败',ERR_PROTECT:'波形因保护条件退出',ERR_FORMAT:'波形接口不匹配，请更新固件'};
const fields=['waveShape','waveLow','waveHigh','waveFrequency','waveDuty','waveCycles','waveEdge','waveDelay','waveWidth','waveDuration'];
const optionalFields={waveFrequency:'frequency',waveDuty:'duty',waveCycles:'cycles',waveEdge:'edge',waveDelay:'delay',waveWidth:'width',waveDuration:'duration'};
const optionHints=[
  '方波：频率、占空比和周期数决定重复阶跃。',
  '单次脉冲：按延迟等待后输出指定宽度的脉冲，固定执行一次，随后 DAC 归零。',
  '对称三角波：上升与下降各占半个周期，不使用占空比。',
  '上升斜坡：在单程时长内由最小值升至最大值；重复时快速跳回最小值。',
  '下降斜坡：在单程时长内由最大值降至最小值；重复时快速跳回最大值。',
  '正弦波：由最小值开始，幅度、偏置和频率由上下限与频率决定，不使用占空比。',
  '梯形波：脉冲段占比包含上升、高电平保持和下降；上升与下降时间相同。'
];
export class WavePanel {
  constructor({root,connection,onChange}) {
    this.connection=connection;this.onChange=onChange;this.$=id=>root.querySelector('#'+id);
    this.presets=root.querySelectorAll('[data-wave-preset]');
    this.canvas=this.$('wavePreview');
    this.palette=chartPalette();
    this.generation=0;this.connected=false;this.running=false;this.busy=false;this.uncertain=false;this.supported=false;
    this.$('waveStart').addEventListener('click',()=>this.start());
    this.$('waveStop').addEventListener('click',()=>this.stop());
    this.$('waveRead').addEventListener('click',()=>this.read());
    fields.forEach(id=>this.$(id).addEventListener('input',()=>{this.render();this.schedulePreview();}));
    this.presets.forEach(button=>button.addEventListener('click',()=>{
      const preset=Number(button.dataset.wavePreset);
      this.$('waveShape').value=String(preset);this.$('waveLow').value='0';this.$('waveHigh').value='0.05';
      this.$('waveFrequency').value=preset===3||preset===4?'0.2':'1';
      this.$('waveDuty').value=preset===1?'10':'50';this.$('waveCycles').value=[1,3,4].includes(preset)?'1':'0';
      this.$('waveEdge').value=preset===6?'50':'10';
      this.$('waveDelay').value='900';this.$('waveWidth').value='100';this.$('waveDuration').value='5000';
      this.render();this.schedulePreview();
    }));
    new ResizeObserver(()=>this.schedulePreview()).observe(this.canvas.parentElement);
    this.render();this.schedulePreview();
  }
  get locked(){return this.busy||this.running||this.uncertain;}
  setEnabled(connected,en){this.connected=connected;this.en=en;this.render();}
  reset(){this.generation++;clearInterval(this.timer);this.timer=null;this.running=false;this.busy=false;this.uncertain=false;this.supported=false;this.ack=null;this.message='等待连接后读取波形接口。';this.$('waveApplied').textContent='当前连接尚未启动波形。';this.render();}
  profile(){return waveProfile({shape:this.$('waveShape').value,low:this.$('waveLow').value,high:this.$('waveHigh').value,frequency:this.$('waveFrequency').value,duty:this.$('waveDuty').value,cycles:this.$('waveCycles').value,edge:this.$('waveEdge').value,delay:this.$('waveDelay').value,width:this.$('waveWidth').value,duration:this.$('waveDuration').value});}
  render(){
    this.$('waveStart').disabled=!this.connected||!this.supported||this.locked||!this.en?.known||this.en.level!==0||this.en.pin!==0;
    this.$('waveStop').disabled=!this.connected;
    this.$('waveRead').disabled=!this.connected||this.busy;
    const shape=Number(this.$('waveShape').value),options=waveOptions(shape);
    const changed=this.renderedShape!==undefined&&this.renderedShape!==shape;
    const fieldPanel=this.$('waveShape').closest('.wave-layout').firstElementChild;
    const previous=changed?visibleWaveFields(fieldPanel):null;
    fields.forEach(id=>{
      const used=!optionalFields[id]||options[optionalFields[id]];
      this.$(id).disabled=this.locked||!used;
      if(optionalFields[id])this.$(id).closest('label').hidden=!used;
    });
    this.$('waveLowLabel').textContent=shape===1?'脉冲前电平 / V':shape===0||shape===6?'低电平 / V':'最小电压 / V';
    this.$('waveHighLabel').textContent=shape===1?'脉冲电平 / V':shape===0||shape===6?'高电平 / V':'最大电压 / V';
    this.$('waveDutyLabel').textContent=shape===6?'脉冲段占比 / %':'高电平占空比 / %';
    this.$('waveFrequency').max=[2,5].includes(shape)?'10':'100';
    this.$('waveOptionHint').textContent=optionHints[shape];
    this.presets.forEach(b=>{
      b.disabled=this.locked;
      const selected=String(Number(b.dataset.wavePreset)===shape);
      if(b.getAttribute('aria-pressed')!==selected)b.setAttribute('aria-pressed',selected);
    });
    if(changed){transitionWaveFields(fieldPanel,previous);transitionContent(this.canvas);}
    this.renderedShape=shape;
    this.$('waveCapability').textContent=this.uncertain?'输出状态待确认':this.running?'正在输出':this.supported?'设备接口已就绪':'接口未确认';
    this.$('waveStatus').textContent=this.message||'等待连接后读取波形接口。';
    this.$('waveCompleted').textContent=this.ack?String(this.ack.completed):'—';
  }
  notify(ack){this.render();this.onChange(ack);}
  async send(command,args,generation){
    const connection=this.connection();
    if(!connection)throw new Error('设备未连接');
    const ack=await connection.requestCommand('wave',command,args);
    if(generation!==this.generation||connection!==this.connection())return null;
    this.ack=ack;this.supported=ack.status!=='ERR_NOT_READY'&&ack.version>=3;this.running=ack.running;
    this.uncertain=!ack.known;
    if(!ack.running)clearInterval(this.timer);
    this.message=ack.running?`波形运行中，已完成 ${ack.completed} 个周期。`:(reasons[ack.reason]||'波形未运行。');
    if(ack.version<3)this.message='设备为旧版波形接口，请烧录新版固件以取消波形退出限值。';
    if(ack.status!=='OK'){this.message=errors[ack.status]||ack.status;this.notify(ack);throw new Error(this.message+(reasons[ack.reason]?`：${reasons[ack.reason]}`:''));}
    this.notify(ack);return ack;
  }
  heartbeat(){
    clearInterval(this.timer);const generation=this.generation;
    this.timer=setInterval(async()=>{
      if(!this.running||this.pinging||this.busy)return;
      this.pinging=true;
      try{await this.send('WAVEPING',[],generation);}
      catch(error){if(generation===this.generation){clearInterval(this.timer);this.uncertain=this.running||!this.ack?.known;this.message=error.message;this.notify();}}
      finally{this.pinging=false;}
    },500);
  }
  async read(){
    if(!this.connected||this.busy)return;
    const generation=this.generation;
    try{const ack=await this.send('WAVEGET',[],generation);if(ack?.running)this.heartbeat();}
    catch(error){if(generation===this.generation){this.message=error.message;this.notify();}}
  }
  async start(){
    if(this.locked||!this.connected)return;
    if(!this.supported){this.message='请先确认新版波形接口已就绪。';this.notify();return;}
    if(!this.en?.known||this.en.level!==0||this.en.pin!==0){this.message='请先在 EN 控制中输出 0 使能。';this.notify();return;}
    let profile;
    try{profile=this.profile();}catch(error){this.message=error.message;this.notify();return;}
    const connection=this.connection(),generation=++this.generation;clearInterval(this.timer);
    this.busy=true;this.message='正在请求启动波形…';this.notify();let started=false;
    try{
      started=true;
      const ack=await this.send('WAVESTART',waveArgs(profile),generation);
      if(!ack)return;
      if(!ack.running||!ack.known)throw new Error('设备未确认波形正在输出，请停止并重新读取');
      this.$('waveApplied').textContent=profile.shape===1?`最近一次启动：单次脉冲 · 延迟 ${profile.period-profile.edge} ms · 宽度 ${profile.edge} ms · 1 次`:
        `最近一次启动：${WAVE_SHAPES[profile.shape]} · ${[3,4].includes(profile.shape)?'单程 '+profile.period+' ms':profile.frequency.toFixed(4)+' Hz · '+profile.period+' ms'} · ${profile.cycles?profile.cycles+' 次':'连续'}`;
      this.heartbeat();
    }catch(error){if(generation===this.generation){this.uncertain=started;this.message=error.message;}}
    finally{if(generation===this.generation){this.busy=false;this.notify();}}
  }
  async stop(){
    if(!this.connected)return;
    const generation=++this.generation;clearInterval(this.timer);
    this.busy=true;this.message='正在停止波形并请求 DAC 归零…';this.notify();
    try{
      const ack=await this.send('WAVESTOP',[],generation);if(!ack)return;
      if(ack.running||!ack.known||ack.code!==0)throw new Error('停止或 DAC 归零未确认，请核对设备状态');
      this.uncertain=false;this.message='已收到停止及 DAC 零码确认，EN 保持手动电平。';
    }catch(error){if(generation===this.generation){this.uncertain=true;this.message=error.message;}}
    finally{if(generation===this.generation){this.busy=false;this.notify(this.uncertain?undefined:this.ack);}}
  }
  schedulePreview(){
    if(this.previewFrame)return;
    this.previewFrame=requestAnimationFrame(()=>{
      this.previewFrame=null;
      this.preview();
    });
  }
  preview(){
    const plot=resizeCanvas(this.canvas);
    if(!plot)return;
    const {context:ctx,width:w,height:h}=plot;
    const left=50,right=w-16,top=12,bottom=h-24;
    ctx.strokeStyle=this.palette.grid;ctx.lineWidth=1;
    ctx.save();ctx.setLineDash([3,4]);
    ctx.beginPath();ctx.moveTo(left,top);ctx.lineTo(right,top);ctx.moveTo(left,(top+bottom)/2);ctx.lineTo(right,(top+bottom)/2);ctx.stroke();
    ctx.restore();
    ctx.beginPath();ctx.moveTo(left,bottom);ctx.lineTo(right,bottom);ctx.stroke();
    try{
      const c=this.profile(),highMs=Math.floor(c.period*c.duty/100);
      const timing=c.shape===1?`延迟 ${c.period-c.edge} ms · 宽度 ${c.edge} ms · 仅 1 次`:[3,4].includes(c.shape)?`单程 ${c.period} ms`:`${(1000/c.period).toFixed(4)} Hz · 周期 ${c.period} ms`;
      this.$('wavePlan').textContent=`${timing} · DAC ${codeToVolts(c.low).toFixed(5)}～${codeToVolts(c.high).toFixed(5)} V${c.shape===0?' · 高电平 '+highMs+' ms（'+(100*highMs/c.period).toFixed(2)+'%）':''}${c.shape===6?' · 上升/下降各 '+c.edge+' ms · 高电平保持 '+(highMs-2*c.edge)+' ms · 低电平保持 '+(c.period-highMs)+' ms':''}`;
      const max=Math.max(codeToVolts(c.high)*1.1,.01),y=v=>bottom-v/max*(bottom-top),span=c.period*(c.cycles?Math.min(c.cycles,2):2);
      ctx.fillStyle=this.palette.text;ctx.textAlign='right';
      ctx.fillText(max.toFixed(3)+' V',left-6,15);ctx.fillText('0',left-6,bottom+4);
      ctx.fillText(span+' ms',right,h-6);ctx.textAlign='left';ctx.fillText('0',left,h-6);
      ctx.strokeStyle=this.palette.current;ctx.lineWidth=2;ctx.lineJoin='round';ctx.lineCap='round';ctx.beginPath();
      for(let i=0;i<=400;i++){
        const time=span*i/400,code=c.cycles&&time>=c.period*c.cycles?0:waveCodeAt(c,time);
        const x=left+i/400*(right-left),py=y(codeToVolts(code));if(i)ctx.lineTo(x,py);else ctx.moveTo(x,py);
      }
      ctx.stroke();
    }catch(error){this.$('wavePlan').textContent=error.message;}
  }
}
