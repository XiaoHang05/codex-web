import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {uploadAvailable,transfer} from '../public/codex/attachment-upload.js';

const config={endpoint:'/fixture/uploads',directory:'/fixture/files'};
const file=new File(['hello!'],'clip.mp4',{type:'video/mp4'});
const id='fixture',signal=new AbortController().signal;
test('upload configuration only accepts a same-origin endpoint',()=>{
  for(const endpoint of ['//host/uploads','https://host/path','/../foo','/uploads?query']){
    assert.equal(uploadAvailable({...config,endpoint}),false);
  }
  assert.equal(uploadAvailable(undefined),false);
  assert(uploadAvailable(config));
});

test('lost response resumes from the confirmed offset and uses the final name',async t=>{
  const state={id,size:file.size,offset:0,chunkSize:3,completed:false};
  const chunks=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.redirect,'error');
    assert(Object.hasOwn(options.headers,'X-CSRF-Token'));
    if(options.method==='PATCH'){
      assert.equal(url,config.endpoint+'/'+id);
      const data=Buffer.from(await options.body.arrayBuffer());
      assert.equal(options.headers['X-Chunk-Sha256'],createHash('sha256').update(data).digest('hex'));
      assert.equal(Number(options.headers['X-Upload-Offset']),state.offset);
      chunks.push(data);
      state.offset+=data.length;
      if(chunks.length===1)throw Error('lost response');
    }else if(url.endsWith('/complete')){
      state.completed=true;state.name='clip (1).mp4';
    }else assert.equal(JSON.parse(options.body).id,id);
    return Response.json(state);
  });
  const progress=[],send=()=>transfer(config,file,id,signal,value=>progress.push(value));
  await assert.rejects(send,/lost response/);
  assert.equal(await send(),'clip (1).mp4');
  assert.deepEqual(progress,[0,3,6]);
  assert.equal(await send(),'clip (1).mp4');
  assert.equal(Buffer.concat(chunks).toString(),'hello!');
});

test('rejects unexpected offsets, unsafe completion names and cancelled transfers',async t=>{
  const state={id,size:file.size,offset:file.size+1,chunkSize:3,completed:true,name:'../clip.mp4'};
  const request=t.mock.method(globalThis,'fetch',async()=>Response.json(state));
  const send=(s=signal)=>transfer(config,file,id,s,()=>{});
  await assert.rejects(send(),/上传进度/);
  state.offset=file.size;
  await assert.rejects(send(),/未确认保存/);
  await assert.rejects(send(AbortSignal.abort()),/已取消/);
  assert.equal(request.mock.callCount(),2);
});
