// Bundle locally with @noble/hashes 1.8.2 and esbuild 0.25.12. No CDN or upload in this worker.
import {sha256} from '@noble/hashes/sha2'
import {bytesToHex} from '@noble/hashes/utils'
self.onmessage=async ({data:file})=>{
 try{
  const hash=sha256.create(),unit=2*1024*1024
  for(let i=0;i<file.size;i+=unit){
    hash.update(new Uint8Array(await file.slice(i,i+unit).arrayBuffer()))
  }
  self.postMessage(bytesToHex(hash.digest()))
 }catch{self.postMessage(null)}
}
