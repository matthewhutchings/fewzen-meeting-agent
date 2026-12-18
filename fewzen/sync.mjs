import {randomUUID} from 'node:crypto'
import {writeFileSync, renameSync} from 'node:fs'

export function mcp(key, request=fetch) {
  let protocol='2025-06-18', seq=0
  async function rpc(method,params) {
    const id=++seq
    const res=await request('https://fewzen.com/api/mcp',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(18000),
      headers:{Authorization:'Bearer '+key,Accept:'application/json, text/event-stream',
        'Content-Type':'application/json','MCP-Protocol-Version':protocol},
      body:JSON.stringify({jsonrpc:'2.0',id,method,params})
    })
    if (!res.ok) throw Error('MCP HTTP '+res.status)
    const body=await res.json()
    if(body.id!==id || body.error || !body.result) throw Error('Invalid MCP response')
    if(body.result.isError) throw Error(body.result._meta?.['fewzen/failure_category']||'tool failure')
    return body.result
  }
  return {
    async start(){
      const init=await rpc('initialize',{protocolVersion:protocol,capabilities:{},clientInfo:{name:'fewzen-meet',version:'0.1.0'}})
      protocol=init.protocolVersion
      await this.call('get_workspace_guide')
    },
    async call(name,args={}){
      if(!['get_workspace_guide','list_workspaces','get_workspace','save_meeting'].includes(name)) throw Error('Denied tool')
      return (await rpc('tools/call',{name,arguments:args})).structuredContent
    }
  }
}

export function save(file,state){
  writeFileSync(file+'.tmp',JSON.stringify(state),{mode:0o600})
  renameSync(file+'.tmp',file)
}

export function session(workspaceId,version){
  const now=new Date()
  return {workspaceId,version,id:'meet-'+randomUUID(),date:now.toLocaleDateString('sv-SE',{timeZone:'Europe/London'}),
    lines:[],ended:false,previous:null,pending:null}
}
export function ingest(state,event){
  if(!['user.message','voice.text'].includes(event.event)||!event.text?.trim()) return false
  const who=event.event==='voice.text'?'Fewzen AI':event.speaker||'Guest'
  const time=event.timestamp||new Date().toISOString()
  const line='['+time+'] '+who+': '+event.text.trim()
  if(event.timestamp && state.lines.includes(line))return false
  state.lines.push(line)
  return true
}
function draft(s){
  return {id:s.id,title:'Fewzen AI · Google Meet · '+s.date,date:s.date,
    summary:(s.ended?'Session closed':'Live transcription')+' · '+s.lines.length+' entries. Unverified speech recognition and AI responses.',
    nextStep:'Review transcript and confirm actions before sharing.', transcript:s.lines.join('\n')}
}
export async function flush(s,api,persist){
  if(!s.lines.length)return
  for(let attempts=0; attempts<4; attempts++){
    if(!s.pending){
      const data=draft(s)
      if(data.transcript.length>100000)throw Error('Transcript exceeds Fewzen limit. Full copy retained locally.')
      if(s.previous?.summary===data.summary && s.previous.transcript===data.transcript)return
      s.pending={data,workspaceId:s.workspaceId,expectedVersion:s.version,requestId:randomUUID()}
      persist()
    }
    try{
      const result=await api.call('save_meeting',s.pending)
      if(!Number.isInteger(result.version))throw Error('Missing saved version')
      s.version=result.version
      s.previous=s.pending.data
      s.pending=null
      persist()
    }catch(e){
      if(e.message!=='conflict')throw e
      const fresh=await api.call('get_workspace',{workspaceId:s.workspaceId})
      const current=fresh.snapshot.meetings?.find(m=>m.id===s.id)
      if(s.previous ? !current || Object.entries(s.previous).some(([k,v])=>current[k]!==v) : current)
        throw Error('Meeting edited remotely. Automatic overwrite blocked.')
      s.version=fresh.version
      s.pending=null
      persist()
    }
  }
  if(s.pending || s.previous?.summary!==draft(s).summary)throw Error('Sync still pending')
}
