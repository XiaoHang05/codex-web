import {projectSetting} from './project-path.js';
import {sidebarIcon} from './sidebar-actions.js';
import {threadActivity} from './thread-activity.js';

const filters = {attention:'待处理', running:'运行中', reply:'新回复'};
const projectName = (row,names) => projectSetting(names,row.cwd || '') ||
  row.cwd?.split(/[\\/]/).filter(Boolean).at(-1) || row.cwd || '未指定项目';

export function activityRows(rows,feedback,names,query='',filter=''){
  const words=query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const counts={attention:0,running:0,reply:0}, matches=[];
  for(const row of rows){
    if(words.length){
      const text=[row.name,row.cwd,projectName(row,names)].join(' ').toLowerCase();
      if(!words.every(word=>text.includes(word)))continue;
    }
    const states={attention:row.needsAttention,running:row.running,reply:feedback.has(row.key)};
    for(const key of Object.keys(counts))if(states[key])counts[key]++;
    if(!filter||states[filter])matches.push(row);
  }
  return {counts,matches};
}

const icon=path=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+path+'"/></svg>';
function element(tag,cls,text){
  const node=document.createElement(tag);node.className=cls;
  if(text)node.textContent=text;
  return node;
}

export function mountActivity({$,onOpen,actions,showSidebar,togglePlan}){
  const search=$('search'),history=$('sidebar-history'),welcome=$('welcome');
  const bar=element('div','activity-filters'),results=element('section','activity-results');
  bar.setAttribute('role','group');bar.setAttribute('aria-label','按会话状态筛选');
  search.parentElement.insertAdjacentHTML('afterbegin',icon('M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6'));
  history.before(bar);history.prepend(results);
  const heading=element('div','activity-heading'),summary=element('span',''),clear=element('button','','清除筛选');
  summary.setAttribute('role','status');heading.append(summary,clear);
  const list=element('div','activity-list');results.append(heading,list);results.hidden=true;
  let filter='',data,savedTop=0;
  for(const [key,label] of Object.entries(filters)){
    const button=element('button','',label);button.dataset.filter=key;
    button.append(element('b','count'));bar.append(button);
    button.onclick=()=>{filter=filter===key?'':key;update(true);};
  }
  function reset(){
    filter='';search.value='';update(true);search.focus();
  }
  clear.onclick=reset;
  search.oninput=()=>update(true);
  search.onkeydown=event=>{
    if(event.isComposing||results.hidden)return;
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();reset();}
    if(event.key==='ArrowDown'){event.preventDefault();list.querySelector('.activity-open')?.focus();}
    if(event.key==='Enter'){event.preventDefault();list.querySelector('.activity-open')?.click();}
  };
  list.onkeydown=event=>{
    if(!event.target.matches('.activity-open')||!['ArrowUp','ArrowDown'].includes(event.key))return;
    event.preventDefault();
    const row=event.target.parentElement,up=event.key==='ArrowUp';
    const next=up?row.previousElementSibling:row.nextElementSibling;
    if(next)next.querySelector('.activity-open').focus();else if(up)search.focus();
  };

  welcome.classList.add('start-view');
  welcome.innerHTML=`
    <div class="start-hero">
      <h2>想一起完成什么？</h2>
      <button class="start-project">${sidebarIcon('folder')}<span>选择项目</span>${icon('m7 10 5 5 5-5')}</button>
      <svg class="start-art" viewBox="0 0 200 116" aria-hidden="true">
        <g fill="none" stroke="currentColor" stroke-linejoin="round">
          <path d="m18 63 80-46 81 46-81 46Z" stroke-dasharray="3 4" opacity=".4"/>
          <path d="m38 62 60-34 60 34-60 35Z" fill="currentColor" fill-opacity=".1" opacity=".5"/>
          <path d="m38 51 60-34 60 34-60 35Z" fill="var(--start-bg)" opacity=".8"/>
          <path d="m38 40 60-34 60 34-60 35Z" fill="var(--start-ink)"/>
          <path d="m77 29 18 10-18 10m24 0h19" stroke="var(--page)" stroke-width="4" stroke-linecap="round"/>
        </g>
      </svg>
    </div>
    <div class="start-actions">
      <button class="start-plan">${icon('M9 6h12M9 12h12M9 18h12M3 6l1 1 2-3M3 12l1 1 2-3M3 18h2')}计划模式</button>
      <button data-prompt="请梳理当前项目的目录结构、主要入口和数据流，列出建议优先阅读的文件。">${icon('m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16m6-14v16')}了解项目</button>
      <button data-prompt="请检查当前项目尚未提交的改动，按严重程度列出潜在回归和缺失的测试，标明文件和行号。">${icon('M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6M7 10l2 2 4-4')}检查改动</button>
    </div>
    <section class="start-continue"><div class="activity-heading"><h3>继续工作</h3><button>查找会话</button></div><div class="start-list"></div></section>`;
  const project=welcome.querySelector('.start-project'),plan=welcome.querySelector('.start-plan');
  project.onclick=()=>$('project-directory').click();
  plan.onclick=togglePlan;
  welcome.querySelector('.start-continue button').onclick=()=>{showSidebar();reset();};
  for(const button of welcome.querySelectorAll('[data-prompt]')){
    button.title=button.dataset.prompt;
    button.onclick=()=>{
      const input=$('input');if(input.disabled)return;
      input.value+=(input.value?'\n\n':'')+button.dataset.prompt;
      input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();
    };
  }

  function draw(target,rows,compact){
    const {feedback,names,selected}=data;
    const focused=target.contains(document.activeElement)?document.activeElement.closest('[data-key]')?.dataset.key:null;
    const nodes=rows.map(row=>{
      const item=element('div','activity-row'),button=element('button','activity-open');
      item.dataset.key=row.key;
      const reply=feedback.has(row.key),name=row.name||'会话',label=projectName(row,names);
      const source=row.sources.includes('desktop')?'桌面':'网页';
      button.title=[name,row.cwd,source,row.protected?'只读':''].filter(Boolean).join(' · ');
      button.setAttribute('aria-current',String(row.key===selected));
      const text=element('span','activity-text');
      text.append(element('strong','',name),element('small','',label+' · '+source));
      const state=row.needsAttention?'attention':reply?'reply':row.running?'running':'';
      button.append(threadActivity(row,reply),text);
      if(!compact){
        const status=element('span','activity-status',filters[state]);
        status.dataset.state=state;
        if(!state)status.innerHTML=icon('M5 12h14m-6-6 6 6-6 6');
        button.append(status);
      }else button.setAttribute('aria-label',[name,label,source,row.needsAttention?'待处理':'',reply?'新回复':'',row.running?'运行中':''].filter(Boolean).join('，'));
      button.onclick=()=>onOpen(row);item.append(button);
      if(compact)item.append(actions(row));
      return item;
    });
    target.replaceChildren(...nodes);
    if(focused)(nodes.find(node=>node.dataset.key===focused)?.firstChild||search).focus({preventScroll:true});
  }
  function update(changed=false){
    if(!data)return;
    const {rows,feedback,names}=data,query=search.value.trim();
    const {counts,matches}=activityRows(rows,feedback,names,query,filter);
    for(const button of bar.children){
      const key=button.dataset.filter;
      button.lastChild.textContent=counts[key];
      button.setAttribute('aria-pressed',String(key===filter));
    }
    const active=!!(query||filter);
    const wasActive=!results.hidden;
    if(active&&!wasActive)savedTop=history.scrollTop;
    results.hidden=!active;history.classList.toggle('filtering',active);
    if(active){
      summary.textContent=matches.length?matches.length+' 个会话':'没有匹配的会话';
      draw(list,matches.sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0)),true);
    }else list.replaceChildren();
    if(changed&&(active||wasActive))history.scrollTop=active?0:savedTop;
  }
  return {
    welcome,
    options(cwd,planning){
      project.title=cwd||'选择项目';
      project.querySelector('span').textContent=cwd?projectName({cwd},data?.names||{}):'选择项目';
      plan.setAttribute('aria-pressed',String(planning));
      plan.title=planning?'切回执行模式':'先制定计划';
    },
    render(next){
      data=next;update();
      if(next.selected)return;
      const priority=row=>row.needsAttention?3:next.feedback.has(row.key)?2:row.running?1:0;
      const top=[...next.rows].sort((a,b)=>priority(b)-priority(a)||(b.updatedAt||0)-(a.updatedAt||0)).slice(0,3);
      welcome.querySelector('.start-continue').hidden=!top.length;
      draw(welcome.querySelector('.start-list'),top,false);
    }
  };
}
