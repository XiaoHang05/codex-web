// Keep only aggregate durations in this tab. Never retain paths, IDs or payloads.
const timings=new Map();
export async function timedLoad(label,operation){
 const started=performance.now();
 try{return await operation;}
 finally{
  const elapsed=Math.round(performance.now()-started);
  timings.set(label,{elapsed,peak:Math.max(elapsed,timings.get(label)?.peak||0)});
 }
}
export function loadTimings(){return Array.from(timings,([label,{elapsed,peak}])=>[label,elapsed+' / '+peak+' ms']);}

export function paintLoad(element,text,{busy=false,retry}={}){
 const label=element.querySelector('[data-load-text]');
 clearInterval(element.elapsedTimer);
 label.textContent=text;
 if(busy&&text){
  const start=performance.now();
  element.elapsedTimer=setInterval(()=>{
   const seconds=Math.floor((performance.now()-start)/1000);
   if(seconds>=2)label.textContent=text+' · '+seconds+' 秒';
  },1000);
 }
 element.dataset.loading=String(busy);
 element.hidden=!text;
 const button=element.querySelector('button');
 if(button){button.hidden=!retry;button.onclick=retry||null;}
}

export function waitForLive(events,ready,signal,message,timeout=15000){
 if(ready())return Promise.resolve();
 return new Promise((resolve,reject)=>{
  const stop=()=>{
   clearTimeout(timer);
   events.removeEventListener('change',check);
   signal.removeEventListener('abort',abort);
  };
  const abort=()=>{stop();reject(signal.reason);};
  const check=()=>{if(ready()){stop();resolve();}};
  const timer=setTimeout(()=>{stop();reject(Error(message));},timeout);
  events.addEventListener('change',check);
  signal.addEventListener('abort',abort,{once:true});
  if(signal.aborted)abort();
 });
}
