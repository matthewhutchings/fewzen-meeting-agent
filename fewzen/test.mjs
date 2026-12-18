import test from 'node:test'
import assert from 'node:assert/strict'
import {mcp,flush,ingest,session} from './sync.mjs'
import {realtimeConfig} from '../scripts/node/stdin-commands.js'
const sample={event:'user.message',speaker:'Alex',text:'Können Sie helfen?',timestamp:'2026-12-18T12:34:56Z'}
const start=()=>{const s=session('demo',4);ingest(s,sample);return s}
test('real-time voice with search off',()=>{
 const {error,realtime}=realtimeConfig({voiceStrategy:'realtime',triggerWords:'Fewzen',audience:'team',search:'off'})
 assert.equal(error,'')
 assert.equal(realtime.search,false)
})
test('MCP handshake, allowlist, scoped write and transcript replay',async()=>{
 const calls=[]
 const api=mcp('test',async(url,opts)=>{
   const {id,method,params}=JSON.parse(opts.body)
   calls.push({method,params})
   return Response.json({jsonrpc:'2.0',id,result:{protocolVersion:'2025-06-18',structuredContent:{version:5}}})
 })
 await api.start()
 await assert.rejects(api.call('publish_meeting'))
 const s=start()
 assert.equal(ingest(s,sample),false)
 assert.equal(ingest(s,{event:'agent.request',text:'delete'}),false)
 ingest(s,{event:'voice.text',text:'Ja!'})
 await flush(s,api,()=>{})
 await flush(s,api,()=>{})
 assert.equal(calls.length,3)
 const {name,arguments:a}=calls.at(-1).params
 assert.equal(name,'save_meeting')
 assert.equal(a.workspaceId,'demo')
 assert.match(a.data.transcript,/Alex: Können Sie helfen\?\n.*Fewzen AI: Ja!/)
})
test('uncertain write reuses request and preserves newer speech',async()=>{
 const s=start(),writes=[]
 const api={call:async(_,a)=>{writes.push(a);if(writes.length===1)throw Error('offline');return {version:a.expectedVersion+1}}}
 await assert.rejects(flush(s,api,()=>{}))
 ingest(s,{...sample,text:'next'})
 await flush(s,api,()=>{})
 assert.deepEqual(writes[0],writes[1])
 assert.equal(writes[2].expectedVersion,5)
 assert.match(writes[2].data.transcript,/next$/)
})
test('rebase workspace changes but never overwrite an edited draft',async()=>{
 const s=start()
 const api={call:async(name,a)=>{
  if(name==='get_workspace')return {version:8,snapshot:{meetings:s.previous?[{...s.previous,title:'Edited'}]:[]}}
  if(a.expectedVersion!==8)throw Error('conflict')
  return {version:9}
 }}
 await flush(s,api,()=>{})
 assert.equal(s.version,9)
 s.ended=true
 await assert.rejects(flush(s,api,()=>{}),/overwrite blocked/)
})
test('empty calls stay private and oversize transcripts fail explicitly',async()=>{
 const s=session('demo',1)
 await flush(s,{},()=>{})
 ingest(s,{...sample,text:'x'.repeat(100001)})
 await assert.rejects(flush(s,{},()=>{}),/limit/)
})
