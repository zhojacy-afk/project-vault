// Browser interaction check with explicit Photoshop/API mocks, not a native UXP test.
const fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {encodePNG}=require('../plugin/raster');
(async()=>{
 const root=path.join(__dirname,'..'),plugin=path.join(root,'plugin');await fs.mkdir(path.join(root,'docs'),{recursive:true});
 const pixels=new Uint8Array(64*64*4);for(let i=0;i<pixels.length;i+=4){pixels[i]=120;pixels[i+1]=165;pixels[i+2]=150;pixels[i+3]=255;}
 const fixture=Array.from(encodePNG(pixels,64,64));
 const rasterSource=await fs.readFile(path.join(plugin,'raster.js'),'utf8');
 const server=http.createServer(async(req,res)=>{try{const p=req.url==='/'?'index.html':req.url.slice(1);if(!/^[a-z.-]+$/.test(p))throw Error();const data=await fs.readFile(path.join(plugin,p));res.setHeader('Content-Type',p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':'text/html');res.end(data);}catch(_){res.statusCode=404;res.end();}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
 try{
  browser=await chromium.launch({headless:true,channel:'msedge'});const page=await browser.newPage({viewport:{width:360,height:1100},deviceScaleFactor:1});const pageErrors=[];page.on('pageerror',e=>pageErrors.push(String(e)));
  await page.addInitScript(({fixture,rasterSource})=>{
   const rasterModule={exports:{}};new Function('module','exports',rasterSource)(rasterModule,rasterModule.exports);
   window.__qa={calls:0,applies:0,failCapture:false,failDownload:false,delay:20,secure:{},cancelled:false};
   const api={normalizeBaseUrl(value){const u=new URL(value);if(u.protocol!=='https:')throw Error('请使用 HTTPS');return u.toString().replace(/\/$/,'');},createClient(){return {async requestEdits(){window.__qa.calls++;await new Promise(r=>setTimeout(r,window.__qa.delay));return {images:[{base64:'mock'}]};},async fetchResult(){if(window.__qa.failDownload)throw Error('图片下载失败');return {bytes:new Uint8Array(fixture),mime:'image/png'};},cancel(){window.__qa.cancelled=true;}};}};
   const host={async capture(){if(window.__qa.failCapture)throw Error('请先建立选区');return {imageBytes:new Uint8Array(fixture),documentID:42,documentName:'临时测试图',bounds:{side:640},selectionData:new Uint8Array([255])};},async apply(s){if(s.documentID!==42)throw Error('wrong document');window.__qa.applies++;return 10;}};
   const uxp={entrypoints:{setup(){}},storage:{secureStorage:{async setItem(k,v){window.__qa.secure[k]=v;},async getItem(k){if(!window.__qa.secure[k])throw Error('missing');return new TextEncoder().encode(window.__qa.secure[k]);},async removeItem(k){delete window.__qa.secure[k];}}}};
   window.require=name=>{if(name==='uxp')return uxp;if(name.includes('raster'))return rasterModule.exports;if(name.includes('host'))return host;if(name.includes('api'))return api;throw Error(name);};
  },{fixture,rasterSource});
  await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForTimeout(80);
  await page.screenshot({path:path.join(root,'docs','panel-preview.png')});
  assert.equal(await page.locator('#apply').isEnabled(),false);
  await page.fill('#baseUrl','https://api.example.com/v1');await page.locator('#baseUrl').blur();
  await page.click('#generate');assert.match(await page.locator('#status').innerText(),/API Key/);
  await page.fill('#apiKey','qa-only-fake-key');await page.click('#save');await page.waitForTimeout(30);
  const settings=await page.evaluate(()=>localStorage.getItem('settings-v1'));assert.ok(!settings.includes('qa-only-fake-key'));
  await page.click('#generate');await page.waitForFunction(()=>document.getElementById('status').textContent.includes('生成完成'));
  assert.equal(await page.locator('#apply').isEnabled(),true);await page.click('#apply');await page.waitForFunction(()=>document.getElementById('status').textContent.includes('已应用。'));
  assert.equal(await page.evaluate(()=>window.__qa.applies),1);assert.equal(await page.locator('#apply').isEnabled(),false);
  await page.evaluate(()=>window.__qa.failDownload=true);await page.click('#generate');await page.waitForFunction(()=>document.getElementById('status').textContent.includes('图片下载失败'));
  const downloadCalls=await page.evaluate(()=>window.__qa.calls);await page.evaluate(()=>window.__qa.failDownload=false);await page.click('#retryDownload');await page.waitForFunction(()=>document.getElementById('status').textContent.includes('生成完成'));assert.equal(await page.evaluate(()=>window.__qa.calls),downloadCalls);
  await page.evaluate(()=>window.__qa.delay=180);await page.click('#generate');await page.click('#cancel');await page.waitForTimeout(250);
  assert.match(await page.locator('#status').innerText(),/已停止/);assert.equal(await page.locator('#resultSection').isVisible(),false);
  const calls=await page.evaluate(()=>window.__qa.calls);await page.evaluate(()=>window.__qa.failCapture=true);await page.click('#generate');await page.waitForTimeout(40);assert.equal(await page.evaluate(()=>window.__qa.calls),calls);
  await page.fill('#baseUrl','https://example.com/v1');await page.locator('#baseUrl').blur();await page.waitForTimeout(30);assert.equal(await page.inputValue('#apiKey'),'');
  for(const width of [280,340,560]){await page.setViewportSize({width,height:800});assert.equal(await page.evaluate(()=>document.querySelector('.panel').scrollWidth>window.innerWidth),false);}
  assert.deepEqual(pageErrors,[]);await fs.writeFile(path.join(root,'docs','ui-check.json'),JSON.stringify({passed:true,checks:['missing key','secure-storage isolation','generate-preview-apply','single apply','retry download without second generation','cancel stale result','empty selection blocks upload','endpoint change clears key','no horizontal overflow 280/340/560','no browser errors'],environment:'Edge Chromium with explicit Photoshop and API mocks; not native UXP'},null,2));
  console.log('PASS: 10 browser interaction checks; native Photoshop and paid API not covered');
 }finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
