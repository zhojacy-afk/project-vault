import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requestJSON, uploadQueuedBatches } from '../collector.mjs';

async function serve(t,handler){
  const server=http.createServer(handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  return `http://127.0.0.1:${server.address().port}`;
}
function queue(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'traffic-queue-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('partial HTTP response rejects instead of hanging a collector request',async t=>{
  const url=await serve(t,(_req,res)=>{
    res.writeHead(200,{'Content-Type':'application/json','Content-Length':'200'});
    res.write('{"partial":');setTimeout(()=>res.destroy(),20);
  });
  const started=Date.now();
  await assert.rejects(requestJSON({url},'/',{timeout:1500}),/响应中断|响应未完整接收|aborted|reset/i);
  assert.ok(Date.now()-started<1000,'response abort should settle promptly without waiting for the deadline');
});

test('total deadline ends a response that keeps sending bytes forever',async t=>{
  const url=await serve(t,(_req,res)=>{
    res.writeHead(200,{'Content-Type':'application/json'});res.write(' ');
    const timer=setInterval(()=>res.write(' '),15);res.on('close',()=>clearInterval(timer));
  });
  const started=Date.now();
  await assert.rejects(requestJSON({url},'/',{timeout:120}),/请求超时/);
  const elapsed=Date.now()-started;
  assert.ok(elapsed>=90&&elapsed<1500,`total deadline should end the request, took ${elapsed}ms`);
});

test('damaged JSON and permanently rejected batches are preserved without blocking later uploads',async t=>{
  const dir=queue(t),accepted=[];
  const url=await serve(t,(req,res)=>{
    let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
      const data=JSON.parse(body),status=data.reject||200;
      if(status===200)accepted.push(data.batchId);
      res.writeHead(status,{'Content-Type':'application/json'});res.end('{}');
    });
  });
  fs.writeFileSync(path.join(dir,'01.json'),'{broken');
  fs.writeFileSync(path.join(dir,'02.json'),JSON.stringify({batchId:'bad-format',reject:400}));
  fs.writeFileSync(path.join(dir,'03.json'),JSON.stringify({batchId:'too-large',reject:413}));
  fs.writeFileSync(path.join(dir,'04.json'),JSON.stringify({batchId:'valid'}));
  assert.deepEqual(await uploadQueuedBatches(dir,url,crypto.randomUUID()),{ok:true,quarantined:3});
  assert.deepEqual(accepted,['valid']);
  assert.deepEqual(fs.readdirSync(dir),['failed']);
  assert.equal(fs.readFileSync(path.join(dir,'failed','01.json'),'utf8'),'{broken');
  assert.equal(fs.readdirSync(path.join(dir,'failed')).filter(name=>name.endsWith('.json')).length,3);
});

test('authentication failure retains the whole pending queue and resumes after authorization is restored',async t=>{
  const dir=queue(t),accepted=[];let authorized=false,requests=0;
  const url=await serve(t,(req,res)=>{
    let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
      requests++;if(authorized)accepted.push(JSON.parse(body).batchId);
      res.writeHead(authorized?200:401,{'Content-Type':'application/json'});res.end('{}');
    });
  });
  for(let i=1;i<=2;i++)fs.writeFileSync(path.join(dir,`${i}.json`),JSON.stringify({batchId:`batch-${i}`}));
  assert.deepEqual(await uploadQueuedBatches(dir,url,crypto.randomUUID()),{ok:false,status:401,quarantined:0});
  assert.equal(requests,1);assert.equal(fs.readdirSync(dir).length,2);
  authorized=true;
  assert.deepEqual(await uploadQueuedBatches(dir,url,crypto.randomUUID()),{ok:true,quarantined:0});
  assert.deepEqual(accepted,['batch-1','batch-2']);assert.deepEqual(fs.readdirSync(dir),[]);
});
