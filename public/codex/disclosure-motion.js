import {bottomDistance,nearBottom,defaultBottomThreshold} from './scroll-policy.js';
// Each action chooses its edge from the current conversation viewport.
const scrollOwners=new WeakMap();
// Contain wheel/touch scrolling only while the work list actually overflows.
export function mountWorkScrollContainment(messages){
 const observed=new Set();
 const resize=new ResizeObserver(sync);
 function sync(){
  const lists=[...messages.querySelectorAll('.work-list')],next=new Set(lists.flatMap(list=>[list,...list.children]));
  for(const node of observed)if(!next.has(node)){resize.unobserve(node);observed.delete(node);}
  for(const node of next)if(!observed.has(node)){observed.add(node);resize.observe(node);}
  for(const list of lists)list.classList.toggle('work-scroll-contained',list.clientHeight>0&&list.scrollHeight>list.clientHeight+1);
 }
 const changes=new MutationObserver(sync);changes.observe(messages,{childList:true,subtree:true,characterData:true});sync();
 return ()=>{changes.disconnect();resize.disconnect();};
}
// Streaming renders and composer resizing must respect an ongoing disclosure.
export function restoreDisclosureScroll(scroller){const owner=scrollOwners.get(scroller);if(!owner)return false;owner.restore();return true;}
export const upwardDisclosureDistance=defaultBottomThreshold;
// Initialize only lists revealed by this expansion; leave their parent list
// and subsequent manual scrolling alone.
export function positionWorkLists(sections,direction){
 for(const section of sections){
  const lists=[...(section.matches('.work-list')?[section]:[]),...section.querySelectorAll('.work-list')];
  for(const list of lists)if(list.clientHeight)list.scrollTop=direction==='up'?list.scrollHeight:0;
 }
}
export function disclosureAnchor(disclosure,closing,{edge=()=>disclosure.getBoundingClientRect().bottom}={}){
 const local=disclosure.closest('.work-list'),messages=disclosure.closest('.messages');
 messages?.dispatchEvent(new Event('disclosure-interaction'));
 const candidate=local&&local.scrollHeight>local.clientHeight+1?local:messages;
 // Use the conversation viewport, even inside a locally scrolling work list.
 const viewport=messages||candidate;
 const direction=nearBottom(viewport)?'up':'down';
 disclosure.dataset.expansionDirection=direction;
 const pinBottom=closing&&direction==='up'&&!!messages;
 const initialGap=pinBottom?bottomDistance(messages):0;
 const containers=[...new Set([local,candidate,messages].filter(Boolean))];
 // When the timeline is returning to bottom, keep a nested panel anchored
 // within its work list. That list may run out of room to scroll upward.
 const edgeContainers=pinBottom?(local?[local]:[]):containers;
 const readEdge=direction==='up'?()=>edge()-(pinBottom&&local?local.getBoundingClientRect().top:0):()=>disclosure.getBoundingClientRect().top;
 const fixedEdge=edgeContainers.length?readEdge():0;
 let started=false,finished=false,endEdge=fixedEdge,progress=()=>0;
 const ownsScroll=()=>disclosure.isConnected&&(!started||scrollOwners.get(viewport)===anchor);
 const anchor={direction,scroller:candidate,
  start(){started=true;for(const container of containers)scrollOwners.set(container,anchor);},
  // Measure the reachable final edge synchronously, without painting the final
  // layout. Short timelines can no longer support the original scroll offset.
  plan(change,undo){
   if(!edgeContainers.length)return;
   const positions=edgeContainers.map(container=>container.scrollTop);
   try{change();for(const container of edgeContainers)container.scrollTop+=readEdge()-fixedEdge;endEdge=readEdge();}
   finally{undo();edgeContainers.forEach((container,index)=>{container.scrollTop=positions[index];});}
  },
  track(readProgress){progress=readProgress;},
  release(){
   const resumeBottom=pinBottom&&ownsScroll();
   finished=true;anchor.restore();
   for(const container of containers)if(scrollOwners.get(container)===anchor)scrollOwners.delete(container);
   if(resumeBottom)messages.dispatchEvent(new Event('disclosure-bottom-restored'));
  },
  restore(){
   if(!ownsScroll())return;
   const fraction=finished?1:Math.max(0,Math.min(1,progress()||0));
   const target=fixedEdge+(endEdge-fixedEdge)*fraction;
   for(const container of edgeContainers){const delta=readEdge()-target;if(Math.abs(delta)>.1)container.scrollTop+=delta;}
   if(pinBottom){
    const gap=initialGap*(1-fraction);
    messages.scrollTop=gap>0?messages.scrollHeight-messages.clientHeight-gap:messages.scrollHeight;
   }
  }
 };
 return anchor;
}
