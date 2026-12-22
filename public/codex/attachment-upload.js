import {csrf} from './common.js';
import {imageInput} from './composer-queue.js';

const sources={
  photo:{accept:'image/*',capture:true},
  record:{accept:'video/*',capture:true},
  album:{accept:'image/*,video/*'},
  file:{}
};

function validName(value){
  return typeof value==='string'&&value!=='.'&&value!=='..'&&value.length>0&&!/[\\/\x00-\x1f\x7f]/.test(value);
}
export function uploadAvailable(config){
  return typeof config?.directory==='string'&&!!config.directory&&
    typeof config.endpoint==='string'&&/^\/(?:[\w-]+\/)*[\w-]+$/.test(config.endpoint);
}
async function sha256(blob){
  const bytes=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
async function request(url,method,body,signal,extra={}){
  const timeout=new AbortController();
  const cancel=()=>timeout.abort();
  signal.addEventListener('abort',cancel,{once:true});
  const timer=setTimeout(cancel,90000);
  try{
    if(signal.aborted)throw Error('已取消');
    const response=await fetch(url,{method,body,signal:timeout.signal,credentials:'same-origin',redirect:'error',
      headers:{'X-CSRF-Token':csrf,'Content-Type':'application/json',...extra}});
    const value=await response.json().catch(()=>null);
    if(!response.ok||!value)throw Error(value?.error||'上传失败，HTTP '+response.status);
    return value;
  }finally{
    clearTimeout(timer);signal.removeEventListener('abort',cancel);
  }
}

// Replaying initialization with the same id recovers the acknowledged offset,
// even when the last PATCH or completion succeeded but its reply was lost.
export async function transfer(config,file,id,signal,progress){
  if(!uploadAvailable(config))throw Error('未配置上传服务');
  const base=config.endpoint,task=base+'/'+id;
  const meta={id,name:file.name,size:file.size,identity:id+':'+file.lastModified};
  let state=await request(base,'POST',JSON.stringify(meta),signal);
  const check=()=>{
    if(state.id!==id||state.size!==file.size||!Number.isSafeInteger(state.offset)||state.offset<0||state.offset>file.size)
      throw Error('上传进度与文件不一致');
  };
  check();
  const chunkSize=state.chunkSize;
  if(!Number.isSafeInteger(chunkSize)||chunkSize<=0||chunkSize>16*1024*1024)throw Error('上传分块大小无效');
  progress(state.offset);
  while(state.offset<file.size){
    const offset=state.offset,chunk=file.slice(offset,offset+chunkSize);
    const checksum=await sha256(chunk);
    state=await request(task,'PATCH',chunk,signal,{'Content-Type':'application/octet-stream',
      'X-Upload-Offset':String(offset),'X-Upload-Length':String(chunk.size),'X-Chunk-Sha256':checksum});
    check();
    if(state.offset!==offset+chunk.size)throw Error('分块未完整保存');
    progress(state.offset);
  }
  if(!state.completed)state=await request(task+'/complete','POST','{}',signal);
  check();
  if(!state.completed||state.offset!==file.size||!validName(state.name))throw Error('文件未确认保存');
  return state.name;
}

function make(tag,cls,label){
  const node=document.createElement(tag);node.className=cls;
  if(label)node.textContent=label;
  if(tag==='button')node.type='button';
  return node;
}
const sizeLabel=n=>n<1024?n+' B':n<1048576?Math.ceil(n/1024)+' KB':(n/1048576).toFixed(1)+' MB';
const pendingMessage='附件尚未上传完成，请等待、重试或移除后再发送';

export function attachmentUploads({config,input,notice,changed,tab,blocked,thumbnail}){
  const enabled=uploadAvailable(config),tray=make('div','upload-tray');
  const local=new WeakMap(),details=new WeakMap();
  let entries=[],tail=Promise.resolve();
  tray.hidden=true;tray.setAttribute('aria-label','待发送附件');input.before(tray);
  function updateStatus(entry,detail=details.get(entry)){
    if(!detail)return;
    const status=entry.saved?'已上传':entry.error||'上传中 '+Math.floor(entry.offset/Math.max(entry.size,1)*100)+'%';
    detail.textContent=sizeLabel(entry.size)+' · '+status;detail.title=status;
  }
  function paint(){
    const warning=document.getElementById('notice');
    if(warning?.textContent===pendingMessage&&entries.every(entry=>entry.saved)){
      clearTimeout(warning.timer);warning.style.display='none';
    }
    tray.hidden=!entries.length;
    tray.replaceChildren(...entries.map(entry=>{
      const card=make('div','upload-card'),info=make('span','upload-info');
      const name=entry.saved||entry.name,title=make('strong','',name);
      title.title=name;
      const detail=make('small','');details.set(entry,detail);updateStatus(entry);
      if(entry.error)card.classList.add('failed');
      if(entry.image)card.append(thumbnail(entry.image.url));
      info.append(title,detail);card.append(info);
      if(entry.error&&local.has(entry)){
        const retry=make('button','upload-retry','重试');
        retry.onclick=()=>{start(entry);paint();};card.append(retry);
      }
      const remove=make('button','upload-remove','×');
      remove.setAttribute('aria-label','移除附件 '+name);
      remove.title=entry.saved?'从草稿移除，保留已上传的文件':'取消上传并移除';
      remove.onclick=()=>{
        local.get(entry)?.controller?.abort();local.delete(entry);
        entries=entries.filter(item=>item!==entry);paint();changed();
      };
      card.append(remove);
      return card;
    }));
  }
  function start(entry){
    const source=local.get(entry);
    source.controller=new AbortController();
    const {file,controller}=source;
    const signal=controller.signal;
    entry.error='';updateStatus(entry);
    tail=tail.then(async()=>{
      if(signal.aborted)return;
      try{
        const name=await transfer(config,file,entry.id,signal,offset=>{
          entry.offset=offset;updateStatus(entry);
        });
        const image=file.type.startsWith('image/')?await imageInput(file).catch(()=>null):null;
        if(signal.aborted)return;
        entry.saved=name;entry.image=image;local.delete(entry);
      }catch(error){
        if(signal.aborted)return;
        entry.error=error.name==='AbortError'?'上传超时':error.message||'上传失败';
      }
      if(entries.includes(entry))paint();
      changed();
    }).catch(error=>notice(error.message));
  }
  function add(files){
    if(!files.length||!enabled)return;
    if(blocked())return notice('当前会话暂不能添加附件');
    if(entries.length+files.length>32)return notice('每条消息最多上传 32 个附件');
    for(const file of files){
      const entry={id:crypto.randomUUID(),name:file.name,size:file.size,offset:0};
      local.set(entry,{file});entries=[...entries,entry];start(entry);
    }
    paint();changed();
  }
  function pick(kind){
    const active=tab(),picker=document.createElement('input');
    const source=sources[kind];
    picker.type='file';picker.hidden=true;
    if(source.accept)picker.accept=source.accept;
    if(source.capture)picker.setAttribute('capture','environment');
    else picker.multiple=true;
    picker.onchange=()=>{
      const files=Array.from(picker.files);picker.remove();
      if(active!==tab())return notice('会话已切换，请重新选择附件');
      add(files);
    };
    picker.oncancel=()=>picker.remove();
    document.body.append(picker);picker.click();
  }
  if(enabled){
    const box=input.closest('.composer');
    box.addEventListener('dragover',event=>{if(event.dataTransfer.types.includes('Files'))event.preventDefault();});
    box.addEventListener('drop',event=>{
      if(!event.dataTransfer.files.length)return;
      event.preventDefault();add([...event.dataTransfer.files]);
    });
  }
  return {enabled,pick,add,items:()=>entries,
    restore(saved){
      entries=enabled&&Array.isArray(saved)?saved.filter(item=>item&&validName(item.name)&&Number.isSafeInteger(item.size)):[];
      for(const entry of entries){
        if(entry.image?.type!=='image'||!/^data:image\/(?:png|jpeg|webp);base64,/.test(entry.image.url))delete entry.image;
        if(!validName(entry.saved)&&!local.has(entry)){delete entry.saved;entry.error='上传中断，请移除后重新选择';}
      }
      paint();
    },
    compose(text,images,textOnly){
      if(entries.some(entry=>!entry.saved))throw Error(pendingMessage);
      if(!entries.length)return {text,images:[...images]};
      const separator=config.directory.includes('\\')?'\\':'/';
      const paths=entries.map(entry=>config.directory+separator+entry.saved);
      const previews=textOnly?[]:entries.map(entry=>entry.image).filter(Boolean).slice(0,Math.max(0,8-images.length));
      return {text:[text,'已上传的附件：',...paths].filter(Boolean).join('\n'),images:[...images,...previews]};
    }
  };
}
