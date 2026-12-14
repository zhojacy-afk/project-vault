'use strict';
const nodeHTTPS=require('node:https');
const {createProxyAgent}=require('./system-proxy.cjs');

// The caller validates the public HTTPS domain and every supplied IPv4 address.
// Try alternate TCP addresses before sending HTTP; never replay a sent request.
// Do not use Chromium net.request here: it can replay POST after a socket reset.
function createRequest({https=nodeHTTPS}={}){
 return function request(target,options,callback){
  if(target.proxy){
   const agent=createProxyAgent(target.proxy);
   try{
    const req=https.request(target.url,{...options,agent},callback);
    req.transportMode='node-system-proxy';
    req.once('close',()=>agent.destroy());
    return req;
   }catch(error){agent.destroy();throw error;}
  }
  const addresses=target.addresses?.length?target.addresses:[{address:target.address,family:4}];
  const req=https.request(target.url,{...options,autoSelectFamily:true,autoSelectFamilyAttemptTimeout:500,
   lookup:(_hostname,lookupOptions,cb)=>cb(null,lookupOptions.all?addresses:addresses[0].address,4)
  },callback);
  req.transportMode='node-direct';
  return req;
 };
}
module.exports={request:createRequest(),createRequest};
