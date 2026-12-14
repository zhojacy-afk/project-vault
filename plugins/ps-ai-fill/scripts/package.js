const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),JSZip=require('jszip');
(async()=>{
  const root=path.join(__dirname,'..'),out=path.join(root,'dist');await fs.mkdir(out,{recursive:true});
  const archive=new JSZip();const plugin=path.join(root,'plugin');
  for(const name of (await fs.readdir(plugin)).sort())archive.file('plugin/'+name,await fs.readFile(path.join(plugin,name)));
  archive.file('使用说明.md',await fs.readFile(path.join(root,'README.md')));
  archive.file('LICENSE',await fs.readFile(path.join(root,'LICENSE')));
  const bytes=await archive.generateAsync({type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:6}});
  const zipPath=path.join(out,'选区AI-0.1.0-开发加载包.zip');await fs.writeFile(zipPath,bytes);
  const unpacked=await JSZip.loadAsync(bytes);if(!unpacked.file('plugin/manifest.json'))throw new Error('Missing manifest in package');
  for(const entry of Object.values(unpacked.files))if(!entry.dir)await entry.async('uint8array');
  await fs.writeFile(path.join(out,'SHA256.txt'),crypto.createHash('sha256').update(bytes).digest('hex')+'  '+path.basename(zipPath)+'\n');
  console.log(zipPath);console.log('Verified ZIP entries:',Object.keys(unpacked.files).length);
})().catch(e=>{console.error(e);process.exitCode=1;});
