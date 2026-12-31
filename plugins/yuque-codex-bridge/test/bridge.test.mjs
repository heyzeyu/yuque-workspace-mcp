import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readdirSync,readFileSync,existsSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {loadCli,cacheRoot,ensureCli} from '../scripts/runtime.mjs';
import {tools,axios} from '../vendor/dist/tools.mjs';
import {plan as nativePlan,readCommands} from '../scripts/commands.mjs';
import {connection,hostFor,guardRequest,status,safeError} from '../scripts/access.mjs';
import {describe,reads,writes,validate} from '../mcp/operations.mjs';
import {catalog,workspace} from '../mcp/workspace.mjs';

const {buildProgram}=await loadCli({offline:true});
const plan=args=>nativePlan(args,buildProgram);
const root=fileURLToPath(new URL('../',import.meta.url));
const manifest=JSON.parse(readFileSync(join(root,'.codex-plugin/plugin.json'),'utf8'));
const cfg={host:'https://www.yuque.com',token:'offline-test-token',source:'test'};
const offline={YUQUE_BRIDGE_CACHE_DIR:cacheRoot,PATH:process.env.PATH};
const parse=(r,i=0)=>JSON.parse(r.content[i].text);
const read='read_yuque_operation',preview='preview_yuque_write',commit='commit_yuque_write';
const sample={operation:'yuque_create_note',parameters:{body:'test note'}};
function mock(handler=()=>({})) {
  const requests=[];
  axios.defaults.adapter=async config=>{
    assert.equal(config.headers.get('X-Auth-Token'),cfg.token);
    assert.equal(config.maxRedirects,0);
    requests.push(config);
    return {data:{data:await handler(config)},status:200,statusText:'OK',headers:{},config};
  };
  return {call:workspace({getConnection:()=>cfg}),requests};
}
async function previewId(call,op=sample) {
  const result=await call(preview,op);
  assert.ok(!result.isError,JSON.stringify(result));
  assert.equal(parse(result).submitted,false);
  return parse(result).preview_id;
}

test('pinned CLI command tree and all read help are available offline',()=>{
  const cli=buildProgram();
  assert.equal(cli.version(),'1.1.0');
  function leaves(cmd,path=[]) {
    return cmd.commands.length ? cmd.commands.flatMap(ch=>leaves(ch,[...path,ch.name()])) : [path.join(' ')];
  }
  const all=leaves(cli);
  assert.equal(all.length,26);
  assert.equal(readCommands.length,17);
  for (const command of all) {
    if (readCommands.includes(command)) assert.match(plan([...command.split(' '),'--help']).help,/Usage/);
    else assert.throws(()=>plan(command.split(' ')),error=>{
      assert.match(error.message,/MCP_REQUIRED READ_ONLY/);
      assert.ok(writes.some(operation=>error.message.includes(' '+operation+'，')),command);
      for (const name of [preview,commit]) {
        assert.ok(error.message.includes(name) && catalog.some(tool=>tool.name===name));
      }
      return true;
    });
  }
});

test('a single plugin provides its CLI, all skills and stdio server without a global command',()=>{
  const config=JSON.parse(readFileSync(join(root,manifest.mcpServers),'utf8'));
  assert.deepEqual(Object.keys(config.mcpServers),['yuque_workspace']);
  const server=config.mcpServers.yuque_workspace;
  assert.equal(server.command,'node');
  assert.ok(existsSync(join(root,server.args[0])));
  const skills=join(root,manifest.skills);
  const official=readdirSync(skills).filter(n=>n.startsWith('yuque-') && n!=='yuque-workspace');
  assert.equal(official.length,6);
  for (const n of official) {
    const doc=readFileSync(join(skills,n,'SKILL.md'),'utf8');
    for (const snippet of ['author: yuque','scripts/setup.mjs cli','yuque_workspace',preview,commit])
      assert.ok(doc.includes(snippet),n+' '+snippet);
  }
  const opts={cwd:root,encoding:'utf8',env:{PATH:'',YUQUE_BRIDGE_CACHE_DIR:cacheRoot}};
  const version=spawnSync(process.execPath,['scripts/setup.mjs','cli','--version'],opts);
  assert.equal(version.stdout.trim(),buildProgram().version());
  const write=spawnSync(process.execPath,['scripts/setup.mjs','cli','book','create','example','--group','--name','sensitive'],opts);
  assert.equal(write.status,2);
  assert.match(write.stderr,/yuque_create_group_book/);
  assert.doesNotMatch(write.stderr,/sensitive/);
});

test('status, write redirects and the MCP service need no initial installation',t=>{
  const dir=mkdtempSync(join(tmpdir(),'yuque-empty-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const opts={cwd:root,encoding:'utf8',env:{PATH:'',YUQUE_BRIDGE_CACHE_DIR:dir}};
  const status=spawnSync(process.execPath,['scripts/setup.mjs','status'],opts);
  assert.equal(status.status,0);
  assert.equal(JSON.parse(status.stdout).cli.installed,false);
  const blocked=spawnSync(process.execPath,['scripts/setup.mjs','cli','doc','delete'],opts);
  assert.match(blocked.stderr,/MCP_REQUIRED/);
  const rpc=JSON.stringify({jsonrpc:'2.0',method:'tools/list',id:1})+'\n';
  const server=spawnSync(process.execPath,['mcp/server.mjs'],{...opts,input:rpc,timeout:5000});
  assert.equal(JSON.parse(server.stdout).result.tools.length,5);
  assert.deepEqual(readdirSync(dir),[]);
});

test('a modified installation is rejected before import',t=>{
  const dir=mkdtempSync(join(tmpdir(),'yuque-integrity-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const modules=join(dir,basename(ensureCli({offline:true})),'node_modules');
  mkdirSync(modules,{recursive:true});
  writeFileSync(join(modules,'changed.txt'),'unexpected');
  const result=spawnSync(process.execPath,['scripts/setup.mjs','cli','--version'],{
    cwd:root,encoding:'utf8',env:{PATH:'',YUQUE_BRIDGE_CACHE_DIR:dir}
  });
  assert.equal(result.status,2);
  assert.match(result.stderr,/CHECKSUM_MISMATCH/);
});

test('read commands cannot pass credentials, mutation flags, or alternate hosts',()=>{
  for (const raw of ['search a --token=b','doc get --host https://example.com','doc list org/b --body-file file',
    'user info -- --token','book list group --timeout=1','doc get org/b ..','group member remove x y --yes','--json doc create']){
    assert.throws(()=>plan(raw.split(' ')),/READ_ONLY/);
  }
  const r=spawnSync(process.execPath,['scripts/setup.mjs','cli','doc','get','a/b','c','--token',cfg.token],{cwd:root,encoding:'utf8',env:offline});
  assert.equal(r.status,2);
  assert.doesNotMatch(r.stdout+r.stderr,/offline-test-token/);
});

test('native CLI sends a guarded GET and prints JSON',()=>{
  const code=`import {loadCli} from './scripts/runtime.mjs';
    const {axios}=await loadCli({offline:true});
    import {runRead} from './scripts/commands.mjs';
    axios.defaults.adapter=async c=>({status:200,headers:{},config:c,data:{data:{
      url:c.url,method:c.method,redirect:c.maxRedirects,type:c.params.type,q:c.params.q,
      configured:c.headers.get('X-Auth-Token')===process.env.YUQUE_TOKEN}}});
    await runRead(['search','部署 流程','--type','book']);`;
  const r=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:root,encoding:'utf8',env:{...offline,YUQUE_PERSONAL_TOKEN:cfg.token}});
  assert.equal(r.status,0,r.stderr.slice(-500));
  assert.deepEqual(JSON.parse(r.stdout),{url:'/search',method:'get',redirect:0,type:'repo',q:'部署 流程',configured:true});
});

test('credentials remain local, configuration precedence and origin checks',()=>{
  const c=connection({...offline,YUQUE_TOKEN:cfg.token,YUQUE_PERSONAL_TOKEN:'other'});
  assert.equal(c.source,'YUQUE_TOKEN');
  assert.ok(!JSON.stringify(status(c)).includes(cfg.token));
  assert.equal(status(connection(offline)).configured,false);
  assert.equal(hostFor({YUQUE_API_BASE_URL:'https://team.yuque.com/api/v2/'}),'https://team.yuque.com');
  for (const host of ['https://yuque.com.evil.invalid','https://a@www.yuque.com','http://www.yuque.com','https://www.yuque.com/a','//example.com'])
    assert.throws(()=>hostFor({YUQUE_HOST:host}),/INVALID_HOST/);
  const base={baseURL:cfg.host+'/api/v2',method:'get'};
  for (const url of ['/../bad','//example.com','/repos/a/../doc','/repo/%2e%2e/x','/user?x=1'])
    assert.throws(()=>guardRequest({...base,url},cfg.host,true),/BLOCKED_REQUEST/);
  assert.throws(()=>guardRequest({...base,url:'/user',method:'put'},cfg.host,true),/BLOCKED_REQUEST/);
});

test('24 official operations mapped once, native schemas and 5 CLI extensions',()=>{
  assert.equal(Object.keys(tools).length,24);
  assert.equal(new Set([...reads,...writes]).size,29);
  assert.equal(catalog.length,5);
  for (const op of Object.keys(tools)) assert.equal(Number(reads.includes(op))+Number(writes.includes(op)),1);
  for (const op of [...reads,...writes]) assert.equal(describe(op).parameters.type,'object');
  assert.throws(()=>describe('__proto__'));
  assert.equal(catalog.filter(t=>!t.annotations.readOnlyHint).length,1);
});
test('type checks and write separation precede all network activity',async()=>{
  const {call,requests}=mock();
  for (const item of [sample,{operation:'toString'},{operation:'yuque_get_doc',parameters:{repo_id:'../hack',doc_id:'start'}},
    {operation:'yuque_get_note',parameters:{note_id:3,host:cfg.host}}]) assert.ok((await call(read,item)).isError);
  for (const item of [
    {operation:'yuque_get_user'},
    {operation:'yuque_update_doc',parameters:{repo_id:1,doc_id:2,title:'x',body:'b'}},
    {operation:'yuque_update_doc_section',parameters:{doc_id:1,ref:'section:a',body:'x'}},
    {operation:'yuque_update_toc',parameters:{repo_id:2,toc_data:'[]'}},
    {operation:'yuque_set_group_member',parameters:{login:'org',user:'u',role:8}},
    {operation:'yuque_update_resource',parameters:{resource_type:'board',doc_id:5,resource_id:'r',text:'x',dsl:{}}}
  ]) assert.ok((await call(preview,item)).isError);
  assert.equal(requests.length,0);
});

test('verification only exposes status, missing auth stays offline',async()=>{
  const {call,requests}=mock(()=>({id:42,name:'private-name'}));
  assert.equal(parse(await call('get_yuque_workspace_status')).verified,null);
  assert.equal(requests.length,0);
  const result=await call('get_yuque_workspace_status',{verify:true});
  assert.equal(parse(result).verified,true);
  assert.equal(requests.length,1);
  assert.ok(!JSON.stringify(result).includes('private-name'));
  const unauth=workspace({getConnection:()=>connection(offline)});
  assert.match(parse(await unauth(read,{operation:'yuque_get_user'})).error,/NO_TOKEN/);
  assert.equal(requests.length,1);
});

test('real note handler, one preview can be consumed only once, even concurrently',async()=>{
  const {call,requests}=mock(()=>({id:777,content:{source:'test note'}}));
  const preview_id=await previewId(call);
  assert.ok((await call(commit,{preview_id,confirmed:false})).isError);
  assert.ok((await call(commit,{preview_id,confirmed:true,parameters:{body:'swapped'}})).isError);
  assert.equal(requests.length,0);
  const attempts=await Promise.all([0,1].map(()=>call(commit,{preview_id,confirmed:true})));
  assert.equal(attempts.filter(r=>r.isError).length,1);
  const success=attempts.find(r=>!r.isError);
  assert.equal(parse(success,1).id,777);
  assert.equal(parse(success).read_back_required,true);
  assert.equal(requests.length,1);
  assert.equal(requests[0].method,'post');
  assert.equal(requests[0].url,'/notes');
  assert.equal(JSON.parse(requests[0].data).body,'test note');
});

test('expired or switched account cannot submit a pending operation',async()=>{
  const {requests}=mock();
  let c=cfg,clock=0;
  const call=workspace({getConnection:()=>c,now:()=>clock});
  const id=await previewId(call);
  clock+=600001;
  assert.match(parse(await call(commit,{preview_id:id,confirmed:true})).error,/PREVIEW_UNAVAILABLE/);
  const next=await previewId(call);
  c={...cfg,token:'another'};
  assert.match(parse(await call(commit,{preview_id:next,confirmed:true})).error,/ACCOUNT_CHANGED/);
  assert.equal(requests.length,0);
});

test('uncertain writes are not retried and errors never expose credentials',async()=>{
  const {call,requests}=mock(()=>{throw new Error(cfg.token);});
  const preview_id=await previewId(call);
  const result=await call(commit,{preview_id,confirmed:true});
  assert.match(parse(result).error,/MUTATION_OUTCOME_UNKNOWN/);
  assert.equal(parse(result).retry,false);
  assert.equal(parse(result).preview_id,preview_id);
  assert.equal(parse(result).operation,'yuque_create_note');
  assert.ok(!JSON.stringify(result).includes(cfg.token));
  assert.ok((await call(commit,{preview_id,confirmed:true})).isError);
  assert.equal(requests.length,1);
});

test('official YMD creation and partial TOC failure preserve document receipt',async()=>{
  const {call,requests}=mock(c=>{
    if (c.url.endsWith('/toc')) throw new Error('TOC failed');
    return {doc_id:92,book_id:3,title:'决议'};
  });
  const preview_id=await previewId(call,{operation:'yuque_create_doc',parameters:{repo_id:'team/manual',title:'决议',body:'## 结论'}});
  const result=await call(commit,{preview_id,confirmed:true});
  assert.equal(parse(result,1).id,92);
  assert.match(result.content[2].text,/failed to auto-append/);
  assert.deepEqual(requests.map(c=>c.method+' '+c.url),['post /yfm/docs','put /repos/team/manual/toc']);
  assert.equal(JSON.parse(requests[0].data).yfm,'## 结论');
});

test('official section handler preserves content hash on a targeted change',async()=>{
  const {call,requests}=mock(()=>({doc_id:12,section:{body:'new',content_hash:'new-hash'}}));
  const preview_id=await previewId(call,{operation:'yuque_update_doc_section',parameters:{doc_id:12,ref:'section:1',expected_content_hash:'old-hash',body:'new'}});
  const result=await call(commit,{preview_id,confirmed:true});
  assert.equal(parse(result,1).section.content_hash,'new-hash');
  assert.equal(requests[0].url,'/yfm/docs/12/sections/section%3A1');
  assert.equal(JSON.parse(requests[0].data).expected_content_hash,'old-hash');
});

test('CLI-only management operations call pinned native methods with no retries',async()=>{
  const {call,requests}=mock(()=>({id:42}));
  for(const [operation,parameters] of [
    ['yuque_create_group_book',{login:'org',name:'test',slug:'test'}],
    ['yuque_set_group_member',{login:'org',user:'test',role:2}],
    ['yuque_remove_group_member',{login:'org',user:'test'}],
    ['yuque_delete_doc',{repo_id:'org/test',doc_id:123}],
    ['yuque_delete_book',{repo_id:'org/test'}]
  ]) {
    const preview_id=await previewId(call,{operation,parameters});
    assert.equal(parse(await call(commit,{preview_id,confirmed:true})).submitted,true);
  }
  assert.deepEqual(requests.map(c=>c.method+' '+c.url),['post /groups/org/repos','put /groups/org/users/test','delete /groups/org/users/test','delete /repos/org/test/docs/123','delete /repos/org/test']);
});
test('real stdio initialize, list and status work without access to token storage',()=>{
  const reqs=[
    ['initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}}],
    ['notifications/initialized',{}],['tools/list',{}],['tools/call',{name:'get_yuque_workspace_status',arguments:{}}]
  ].map(([method,params],i)=>JSON.stringify({jsonrpc:'2.0',id:i===1?undefined:i+1,method,params})).join('\n')+'\n';
  const r=spawnSync(process.execPath,['mcp/server.mjs'],{cwd:root,input:reqs,env:{...offline,PATH:''},encoding:'utf8',timeout:5000});
  assert.equal(r.status,0,r.stderr.slice(-500));
  const messages=r.stdout.trim().split('\n').map(JSON.parse);
  const response=id=>messages.find(m=>m.id===id)?.result;
  assert.equal(response(1).serverInfo.name,'yuque_workspace');
  assert.equal(response(1).serverInfo.version,manifest.version);
  assert.equal(response(3).tools.length,5);
  assert.equal(parse(response(4)).configured,false);
});

test('seven skills, their relative references and named operations resolve',()=>{
  const dir=join(root,'skills'),skills=readdirSync(dir).filter(n=>n.startsWith('yuque-'));
  assert.equal(skills.length,7);
  for(const name of skills) {
    const body=readFileSync(join(dir,name,'SKILL.md'),'utf8');
    assert.ok(body.includes('name: '+name+'\n'));
    for(const [,link] of body.matchAll(/\]\(((?:references\/|\.\.\/)[^)]+)\)/g))
      assert.ok(existsSync(join(dir,name,link)),link);
    for(const [op] of body.matchAll(/\byuque_(?:list|get|search|create|update)[a-z_]*/g))
      assert.ok(reads.includes(op)||writes.includes(op),op);
  }
});

test('official board reads target the configured space and never follow supplied foreign URLs',async()=>{
  const {call,requests}=mock(()=>({resource_id:'board1',type:'flowchart'}));
  const parameters={resource_type:'board',resource_id:'board1',doc_id:1};
  const operation='yuque_get_resource';
  assert.equal(parse(await call(read,{operation,parameters})).resource_id,'board1');
  assert.deepEqual(requests[0].params,{resource_id:'board1',doc_id:1});
  assert.equal(requests[0].url,'/yfm/boards');
  delete parameters.doc_id;
  parameters.url='https://unrelated.invalid/a/b/doc';
  assert.ok((await call(read,{operation,parameters})).isError);
  assert.equal(requests.length,1);
});
test('document replacement checks the book and native document type before mutation',async()=>{
  const {call,requests}=mock(()=>({id:99,type:'Sheet'}));
  const preview_id=await previewId(call,{operation:'yuque_update_doc',parameters:{repo_id:12,doc_id:99,body:'x'}});
  assert.ok((await call(commit,{preview_id,confirmed:true})).isError);
  assert.deepEqual(requests.map(c=>c.method+' '+c.url),['get /repos/12/docs/99']);
});
test('a section conflict is visible and never replayed',async()=>{
  const {call,requests}=mock(()=>{throw {response:{status:409,data:{message:cfg.token}}};});
  const preview_id=await previewId(call,{operation:'yuque_update_doc_section',parameters:{doc_id:12,ref:'section:1',expected_content_hash:'old-hash',body:'new'}});
  const result=await call(commit,{preview_id,confirmed:true});
  assert.match(parse(result).error,/409/);
  assert.ok(!JSON.stringify(result).includes(cfg.token));
  assert.equal(requests.length,1);
});
test('the official note archive request preserves the original body and uses numeric status',async()=>{
  const content={source:'old',html:'<p>old</p>',abstract:'old'};
  const {call,requests}=mock(c=>c.method==='get'?{id:8,status:0,content}:{data:{id:8,status:9,content}});
  const preview_id=await previewId(call,{operation:'yuque_update_note',parameters:{note_id:8,status:'archived'}});
  const result=await call(commit,{preview_id,confirmed:true});
  assert.equal(parse(result,1).status,9);
  assert.deepEqual(requests.map(c=>c.method),['get','put']);
  assert.deepEqual(JSON.parse(requests[1].data),{...content,status:9});
});
test('missing original note content cannot become an empty archived note',async()=>{
  const {call,requests}=mock(()=>({id:8,status:0}));
  const preview_id=await previewId(call,{operation:'yuque_update_note',parameters:{note_id:8,status:'archived'}});
  assert.match(parse(await call(commit,{preview_id,confirmed:true})).error,/INCOMPLETE_NOTE/);
  assert.deepEqual(requests.map(c=>c.method),['get']);
});
test('sensitive values in a successful read are redacted',async()=>{
  const {call}=mock(()=>({id:123,name:cfg.token}));
  assert.doesNotMatch(JSON.stringify(await call(read,{operation:'yuque_get_user'})),/offline-test-token/);
});

test('access diagnostics distinguish identity, scope and invisible targets',()=>{
  assert.match(safeError({statusCode:401}),/verify=true/);
  assert.match(safeError({response:{status:403}}),/资源角色/);
  assert.match(safeError({statusCode:404}),/不能据此认定/);
});
