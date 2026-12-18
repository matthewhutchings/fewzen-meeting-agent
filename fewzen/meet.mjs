import {createInterface} from 'node:readline/promises'
import {spawn} from 'node:child_process'
import {mkdirSync,readFileSync,readdirSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {mcp,save,session,ingest,flush} from './sync.mjs'

const input=createInterface({input:process.stdin,output:process.stdout})
const ask=async q=>(await input.question(q)).trim()
const clean=v=>String(v).replace(/[\u0000-\u001f\u007f-\u009f]/g,' ')
const dir=join(homedir(),'Library','Application Support','Fewzen Meet')
const api=mcp(process.env.FEWZEN_MCP_KEY)
const recover=process.argv.includes('--recover')
const instructions='You are Fewzen AI, a disclosed AI meeting assistant. Only answer when addressed as Fewzen or Fuse N. Answer briefly in the language used. Use ask_agent for sync status or any external request. You cannot promise, publish, approve, contact others, or change tasks. No access to prior client records. Never invent results. The operator handles transcript storage.'
async function run(){
  if(!process.env.FEWZEN_MCP_KEY || (!recover&&!process.env.AGENTCALL_API_KEY))throw Error('Missing credentials')
  await api.start()
  const {workspaces}=await api.call('list_workspaces')
  const choices=workspaces.filter(w=>w.role==='staff' && w.capabilities?.canWrite!==false)
  if(!choices.length)throw Error('No writable staff workspace')
  mkdirSync(dir,{recursive:true,mode:0o700})
  if(recover){
    const files=readdirSync(dir).filter(f=>/^meet-[0-9a-f-]+\.json$/.test(f))
    files.forEach((f,i)=>console.log(i+1,f))
    const name=files[Number(await ask('Recovery file number: '))-1]
    if(!name)throw Error('No session selected')
    const file=join(dir,name), s=JSON.parse(readFileSync(file))
    const w=choices.find(w=>w.id===s.workspaceId)
    if(!w || name!==s.id+'.json')throw Error('Workspace mismatch')
    if(await ask('Re-sync closed call into '+clean(w.company+' / '+w.name)+'? Type SYNC: ')!=='SYNC')return
    s.ended=true
    await flush(s,api,()=>save(file,s))
    console.log('Recovery complete.');return
  }
  choices.forEach((w,i)=>console.log(i+1,clean(w.company+' / '+w.name)))
  const w=choices[Number(await ask('Select the destination workspace number: '))-1]
  if(!w)throw Error('No workspace selected')
  const url=(await ask('Google Meet link: ')).split('?')[0]
  if(!/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(url))throw Error('Use a standard Google Meet URL')
  console.log('Private draft in',clean(w.company+' / '+w.name),'\nAgentCall processes the call and uses credits. A local transcript is also retained.')
  if(await ask('After everyone agrees to AI processing and transcription, type JOIN: ')!=='JOIN')return
  const fresh=await api.call('get_workspace',{workspaceId:w.id})
  if(fresh.role!=='staff'||fresh.capabilities?.canWrite===false||!Number.isInteger(fresh.version))throw Error('Staff write access required')
  const s=session(w.id,fresh.version), file=join(dir,s.id+'.json')
  const persist=()=>save(file,s)
  persist()
  console.log('Local recovery:',file,'\nType leave and press Return to stop.')
  const child=spawn(process.execPath,['scripts/node/bridge-visual.js',url,'--name','Fewzen AI','--template','fewzen',
    '--voice-strategy','realtime','--transcript-events','--search','off','--audience','team',
    '--trigger-words','Fewzen,Fuse N,Fusion','--context',instructions],
    {env:{HOME:homedir(),PATH:process.env.PATH,AGENTCALL_API_URL:'https://api.agentcall.dev',AGENTCALL_API_KEY:process.env.AGENTCALL_API_KEY},
    stdio:['pipe','pipe','ignore']})
  child.stdin.on('error',()=>{})
  const send=obj=>{if(child.stdin.writable)child.stdin.write(JSON.stringify(obj)+'\n')}
  const stop=()=>{send({command:'leave'});setTimeout(()=>{if(child.exitCode===null)child.kill('SIGINT')},4500).unref()}
  input.on('line',line=>{if(line.trim().toLowerCase()==='leave')stop()})
  input.on('SIGINT',stop)
  process.on('SIGINT',stop)
  process.on('SIGTERM',stop)
  input.on('close',()=>{if(child.exitCode===null)stop()})
  let running, synced=0, failed=false
  function sync(){
    if(running)return running
    running=flush(s,api,persist).then(()=>{
      if(s.previous&&synced!==s.lines.length){
        synced=s.lines.length
        console.log('Fewzen saved',synced,'entries · version',s.version)
      }
      failed=false
    }).catch(e=>{failed=true;console.error('Sync pending:',clean(e.message))}).finally(()=>{running=null})
    return running
  }
  const timer=setInterval(sync,5000)
  const exit=new Promise(resolve=>child.once('close',resolve))
  let ready=false
  for await(const line of createInterface({input:child.stdout})){
    let e
    try{e=JSON.parse(line)}catch{continue}
    if(ingest(s,e)){
      persist()
      console.log(clean(s.lines.at(-1)))
    }else if(e.event==='agent.request'){
      const status=/sync|transcri|saved/i.test(e.question||'')
      send({command:'inject.natural',request_id:e.request_id,final:true,
        text:status?'Fewzen has confirmed '+synced+' entries. '+(failed?'Sync pending.':''):'That action is outside my permissions for this call.'})
    }else if(e.event==='error'||e.event==='command.error'){
      console.error('AgentCall:',clean(e.message).replaceAll(process.env.AGENTCALL_API_KEY,'[hidden]').slice(0,200))
    }else if(e.event?.startsWith('call.')){
      console.log(clean(e.event),clean(e.reason||''))
      if(e.event==='call.ended' && e.reason==='connection_lost')console.warn('Connection lost. Check Meet and remove the bot if still present.')
      if(e.event==='call.bot_ready'&&!ready){
        ready=true
        send({command:'inject.natural',text:'Introduce yourself as Fewzen AI and say this call is being transcribed. Say “Fewzen” to address me.'})
      }
    }
  }
  clearInterval(timer)
  const code=await exit
  if(running)await running
  s.ended=true;persist()
  await sync()
  if(failed)throw Error('Run recovery after fixing the connection.')
  if(!ready||code!==0)throw Error('Check AgentCall access, credits, network and Meet admission.')
  console.log(s.lines.length?'Private draft synced.':'No transcript received. No meeting written.')
}
run().catch(e=>{console.error(clean(e.message));process.exitCode=1}).finally(()=>input.close())
