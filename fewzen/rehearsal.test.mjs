import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtempSync, mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {once} from 'node:events'
import vm from 'node:vm'

test('orb preview starts and switches state without a network connection',()=>{
 const html=readFileSync('ui-templates/fewzen/index.html','utf8')
 const elements={}
 let frames=0
 const ctx=new Proxy({createRadialGradient:()=>({addColorStop(){}})}, {get:(obj,k)=>obj[k]||(()=>{})})
 const env=vm.createContext({URLSearchParams,location:{protocol:'file:',search:''},requestAnimationFrame(){frames++},
  document:{body:{},getElementById:id=>elements[id]??={getContext:()=>ctx},querySelector:()=>({})}})
 env.window=env
 vm.runInContext(readFileSync('ui-templates/agentcall-audio.js','utf8'),env)
 vm.runInContext(html.split('<script>')[1].split('</script>')[0],env)
 assert.equal(frames,1)
 assert.equal(elements.name.textContent,'Fewzen AI')
 env.document.body.onclick()
 assert.match(elements.status.textContent,/speaking/)
})

test('pilot with simulated MCP and meeting processes writes live then closed',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'fz-rehearsal-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 mkdirSync(join(dir,'scripts/node'),{recursive:true})
 writeFileSync(join(dir,'fake.mjs'),`import {appendFileSync} from 'node:fs'
 let v=1
 globalThis.fetch=async (url,opts)=>{
 const {id,method,params:p}=JSON.parse(opts.body)
 const workspace={id:'demo',role:'staff',company:'Example',name:'Sandbox',version:v}
 let data={}
 if(p.name==='list_workspaces')data={workspaces:[workspace]}
 if(p.name==='get_workspace')data=workspace
 if(p.name==='save_meeting'){
 if(p.arguments.expectedVersion!==v)throw Error('Version mismatch')
 appendFileSync('written',JSON.stringify(p.arguments.data)+'\\n')
 data={version:++v}
 }
 return Response.json({jsonrpc:'2.0',id,result:{protocolVersion:'2025-06-18',structuredContent:data}})
 }`)
 writeFileSync(join(dir,'scripts/node/bridge-visual.js'),`if(process.env.FEWZEN_MCP_KEY||!process.argv.includes('fewzen')) process.exit(2)
 const emit=obj=>console.log(JSON.stringify(obj))
 emit({event:'call.bot_ready'})
 emit({event:'user.message',speaker:'Alex',text:'Fewzen, hello'})
 emit({event:'voice.text',text:'Hi, Alex.'})
 process.stdin.on('data',d=>{if(d.toString().includes('leave'))process.exit(0)})`)
 const c=spawn(process.execPath,['--import','./fake.mjs',resolve('fewzen/meet.mjs')],{
   cwd:dir,env:{HOME:dir,FEWZEN_MCP_KEY:'fake',AGENTCALL_API_KEY:'fake'},timeout:12000})
 let out=''
 c.stdout.on('data',b=>{
  const s=b.toString();out+=s
  if(s.includes('workspace number:'))c.stdin.write('1\n')
  if(s.includes('Meet link:'))c.stdin.write('https://meet.google.com/abc-defg-hij\n')
  if(s.includes('type JOIN:'))c.stdin.write('JOIN\n')
  if(s.includes('Fewzen saved'))c.stdin.write('leave\n')
 })
 c.stderr.on('data',b=>out+=b)
 const [code]=await once(c,'close')
 assert.equal(code,0,out)
 const [live,closed]=readFileSync(join(dir,'written'),'utf8').trim().split('\n').map(JSON.parse)
 assert.equal(live.id,closed.id)
 assert.match(live.summary,/Live transcription/)
 assert.match(closed.summary,/Session closed/)
 assert.match(closed.transcript,/Alex: Fewzen, hello.*\n.*Fewzen AI: Hi, Alex\./)
})
