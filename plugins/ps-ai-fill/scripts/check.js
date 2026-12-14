const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..','plugin'),manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
if(manifest.manifestVersion!==5||manifest.host.app!=='PS'||manifest.host.data.apiVersion!==2)throw new Error('Invalid UXP manifest');
for(const f of fs.readdirSync(root)){if(f.endsWith('.js'))new vm.Script(fs.readFileSync(path.join(root,f),'utf8'),{filename:f});}
const html=fs.readFileSync(path.join(root,manifest.main),'utf8');
for(const m of html.matchAll(/(?:src|href)="([^"#:]+)"/g))if(!fs.existsSync(path.join(root,m[1])))throw new Error('Missing '+m[1]);
for(const m of fs.readFileSync(path.join(root,'main.js'),'utf8').matchAll(/\$\("([a-zA-Z]+)"\)/g))if(!html.includes('id="'+m[1]+'"'))throw new Error('Missing UI element '+m[1]);
console.log('PASS: syntax, manifest, UI references, local assets');
