"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {normalizeBaseUrl, makeEditForm, parseImagesResponse, validateImageBytes, createClient} = require("../plugin/api");

const png = Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
const b64 = Buffer.from(png).toString("base64");
const ephemeral = require("node:crypto").randomUUID();
function options(extra = {}) { return {baseUrl: "https://api.example.com", key: ephemeral, model: "gpt-image-2", prompt: "replace sky", imageBytes: png, maskBytes: png, ...extra}; }

test("normalizes site root, versioned base and full edit endpoint", () => {
  assert.equal(normalizeBaseUrl(" https://API.Example.COM/ "), "https://api.example.com/v1");
  assert.equal(normalizeBaseUrl("https://api.example.com/v1/"), "https://api.example.com/v1");
  assert.equal(normalizeBaseUrl("https://example.com/proxy/v1/images/edits"), "https://example.com/proxy/v1");
});
test("rejects insecure, credential-bearing and malformed endpoints", () => {
  const malformed = new URL('https://example.com');
  malformed.username = 'test';
  for (const url of ["http://example.com", malformed.href, "https://example.com?key=secret", "https://example.com/#secret", "https://example.com\\@evil.com", "https://example.com:99999", "https://exa mple.com", "https://example..com"]) assert.throws(() => normalizeBaseUrl(url), {code: "INVALID_URL"});
});
test("multipart carries exact image and mask bytes, no credentials or legacy format", async () => {
  const form = makeEditForm(options());
  assert.equal(form.get("model"), "gpt-image-2");
  assert.equal(form.get("prompt"), "replace sky");
  assert.equal(form.get("n"), "1");
  assert.equal(form.get("size"), "1024x1024");
  assert.equal(form.get("response_format"), null);
  assert.equal(form.get("key"), null);
  assert.equal(form.get("image").type, "image/png");
  assert.deepEqual(new Uint8Array(await form.get("mask").arrayBuffer()), png);
});
test("requires real PNG signature, prompt and model before upload", () => {
  assert.throws(() => makeEditForm(options({prompt:" "})), {code:"INVALID_PROMPT"});
  assert.throws(() => makeEditForm(options({model:" "})), {code:"INVALID_MODEL"});
  assert.throws(() => makeEditForm(options({maskBytes:new Uint8Array([1,2,3])})), {code:"INVALID_IMAGE"});
});
test("recognizes standard base64, signed URL and data URL results", () => {
  assert.deepEqual(parseImagesResponse({data:[{b64_json:b64}]}), [{base64:b64,mime:"image/png"}]);
  assert.deepEqual(parseImagesResponse({data:[{url:"https://cdn.example.com/result.png?signature=secret"}]}), [{url:"https://cdn.example.com/result.png?signature=secret"}]);
  assert.equal(parseImagesResponse({data:[{url:"data:image/png;base64,"+b64}]} )[0].base64,b64);
  assert.equal(parseImagesResponse({data:Array(8).fill({b64_json:b64})}).length,4);
});
test("rejects HTML, insecure result links and asynchronous tasks", () => {
  assert.throws(() => validateImageBytes(new TextEncoder().encode("<html>not an image</html>")), {code:"INVALID_IMAGE"});
  assert.throws(() => parseImagesResponse({data:[{url:"http://cdn.example.com/image.png"}]}), {code:"INVALID_URL"});
  assert.throws(() => parseImagesResponse({task_id:"123"}), {code:"ASYNC_UNSUPPORTED"});
  assert.throws(() => parseImagesResponse({data:[{b64_json:"not:image"}]}), {code:"INVALID_RESPONSE"});
});

function fakeEnvironment() {
  const sent = [];
  class FakeXHR {
    constructor() { this.headers={}; this.status=200; }
    open(method,url) {this.method=method;this.url=url;}
    setRequestHeader(name,value) {this.headers[name]=value;}
    send(body) {this.body=body;sent.push(this);}
    abort() {this.aborted=true;if(this.onabort)this.onabort();}
    complete(json,status=200) {this.status=status;this.responseText=JSON.stringify(json);this.onload();}
  }
  return {sent,env:{XMLHttpRequest:FakeXHR,FormData,Blob}};
}
test("edit sends one authenticated POST and downloads result without Authorization", async () => {
  const {sent,env}=fakeEnvironment();const client=createClient(env);
  const request=client.requestEdits(options());
  assert.equal(sent.length,1);assert.equal(sent[0].method,"POST");
  assert.equal(sent[0].url,"https://api.example.com/v1/images/edits");
  assert.equal(sent[0].headers.Authorization,"Bearer " + ephemeral);
  assert.equal(sent[0].withCredentials,false);
  assert.equal(sent[0].headers["Content-Type"],undefined);
  sent[0].complete({data:[{url:"https://cdn.example.com/image.png?signature=secret"}]});
  const result=await request;
  const download=client.fetchResult(result.images[0]);
  assert.equal(sent[1].method,"GET");assert.deepEqual(sent[1].headers,{});
  assert.equal(sent[1].withCredentials,false);
  sent[1].response=png.buffer;sent[1].onload();
  assert.deepEqual(await download,{bytes:png,mime:"image/png"});
});
test("base64 decode validates image magic and uses no network", async () => {
  const {sent,env}=fakeEnvironment();const client=createClient(env);
  assert.deepEqual(await client.fetchResult({base64:b64}),{bytes:png,mime:"image/png"});
  assert.equal(sent.length,0);
  await assert.rejects(client.fetchResult({base64:Buffer.from("<html>forbidden</html>").toString("base64")}),{code:"INVALID_IMAGE"});
});
test("cancel aborts request; stale completion cannot resolve or block next request", async () => {
  const {sent,env}=fakeEnvironment();const client=createClient(env);
  const request=client.requestEdits(options());
  client.cancel();assert.equal(sent[0].aborted,true);
  sent[0].complete({data:[{b64_json:b64}]});
  await assert.rejects(request,{code:"CANCELLED",name:"AbortError"});
  const second=client.requestEdits(options());
  sent[1].complete({data:[{b64_json:b64}]});
  assert.equal((await second).images.length,1);
});
test("timeouts and HTTP errors do not retry or expose service body and secrets", async () => {
  for(const status of [401,403,429,500]) {
    const {sent,env}=fakeEnvironment();const client=createClient(env);const result=client.requestEdits(options());
    sent[0].complete({error:{message:ephemeral + " https://cdn.example.com?secret=leaked"}},status);
    await assert.rejects(result,e=>e.code==="HTTP_"+status&&!e.message.includes("secret")&&!e.message.includes(ephemeral));
    assert.equal(sent.length,1);
  }
  const {sent,env}=fakeEnvironment();const client=createClient(env);const result=client.requestEdits(options());
  sent[0].ontimeout();await assert.rejects(result,e=>e.code==="TIMEOUT"&&e.message.includes("计费"));
  assert.equal(sent.length,1);
});
test("a second simultaneous submit is rejected without another paid POST", async () => {
  const {sent,env}=fakeEnvironment();const client=createClient(env);const first=client.requestEdits(options());
  await assert.rejects(client.requestEdits(options()),{code:"BUSY"});assert.equal(sent.length,1);
  sent[0].complete({data:[{b64_json:b64}]});await first;
});
