import {loadCli} from './runtime.mjs';
import {connection, guardRequest, requireAuth, UserError} from './access.mjs';

export const readCommands = [
  'ping','auth status','user info','user groups','search','book list','book get',
  'doc list','doc get','doc versions','doc version','toc get','group members',
  'stats group','stats members','stats books','stats docs'
];
// Name the corresponding MCP operation without forwarding any values or authorizing a write.
const writePaths = new Map([
  ['book create','yuque_create_book'], ['book update','yuque_update_book'], ['book delete','yuque_delete_book'],
  ['doc create','yuque_create_doc'], ['doc update','yuque_update_doc'], ['doc delete','yuque_delete_doc'],
  ['toc update','yuque_update_toc'], ['group member set','yuque_set_group_member'],
  ['group member remove','yuque_remove_group_member']
]);
const blocked = () => { throw new UserError('READ_ONLY 仅可执行列出的查询。禁止传令牌、站点、文件或额外全局参数。'); };
function readPath(args) {
  const path = readCommands.find(p=>p.split(' ').every((part,i)=>part===args[i]));
  if (!path) {
    for (const [command,op] of writePaths) {
      if (!command.split(' ').every((part,i)=>part===args[i])) continue;
      const operation=command==='book create' && args.includes('--group') ? 'yuque_create_group_book' : op;
      throw new UserError('MCP_REQUIRED READ_ONLY 本次未写入。用本插件 yuque_workspace 的 preview_yuque_write 预览 '+operation+'，仅在用户明确授权后调用 commit_yuque_write。');
    }
    blocked();
  }
  return path;
}
export function plan(args,buildProgram) {
  const root=buildProgram();
  if (args.length === 1 && ['-v','--version'].includes(args[0])) return {help:root.version()};
  if (!args.length || (args.length === 1 && ['-h','--help'].includes(args[0])))
    return {help:'yuque-open-cli '+root.version()+' · 只读，自动输出 JSON\n'+readCommands.join('\n')+'\n在命令后加 --help 查看参数。'};
  const path=readPath(args);
  const parts=path.split(' ');
  const cmd=parts.reduce((c,name)=>c.commands.find(child=>child.name()===name),root);
  const tail=args.slice(parts.length);
  if (tail.length===1 && ['--help','-h'].includes(tail[0])) return {help:cmd.helpInformation()};
  const allowed=new Set(['--json',...cmd.options.map(o=>o.long)]);
  for (const word of tail) {
    if (typeof word!=='string' || word.includes('\0') ||
        (word.startsWith('-') && !allowed.has(word.split('=')[0])) ||
        (path!=='search' && /(^|\/)\.{1,2}(\/|$)/.test(word))) blocked();
  }
  return {root,argv:['--json',...args]};
}

// Called once in the standalone CLI process. No shell, credential flags or global CLI installation.
export async function runRead(args) {
  if (args.length && !(args.length===1 && ['--version','-v','--help','-h'].includes(args[0]))) readPath(args);
  if (args.some(word=>/^--(?:token|host|timeout|body-file)(?:=|$)/.test(word))) blocked();
  const {buildProgram,axios}=await loadCli();
  const {help,root,argv}=plan(args,buildProgram);
  if (help) { console.log(help); return; }
  const c=requireAuth(connection());
  const transport=axios.getAdapter(axios.defaults.adapter);
  axios.defaults.adapter=config=>transport(guardRequest(config,c.host,true));
  process.env.YUQUE_TOKEN=c.token;
  process.env.YUQUE_HOST=c.host;
  await root.parseAsync(argv,{from:'user'});
}
