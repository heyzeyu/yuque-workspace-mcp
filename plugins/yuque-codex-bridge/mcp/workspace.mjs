import {randomUUID,createHash} from 'node:crypto';
import {cliStatus} from '../scripts/runtime.mjs';
import {z} from '../vendor/dist/tools.mjs';
import {connection,status,requireAuth,safeError,UserError} from '../scripts/access.mjs';
import {describe,reads,writes,schema,validate,perform,mcpClient} from './operations.mjs';

const parameters=z.record(z.unknown()).optional();
const routes={
  get_yuque_workspace_status:{
    description:'查看语雀 Workspace 站点及凭据来源。verify=true 才请求当前用户，仅返回验证状态。',
    input:z.object({verify:z.boolean().optional()})
  },
  describe_yuque_operation:{
    description:'列出语雀操作，或返回一个操作的官方参数定义。已知用法可直接执行。',
    input:z.object({operation:z.enum([...reads,...writes]).optional()})
  },
  read_yuque_operation:{
    description:'通过官方 MCP 读取语雀 YMD、文档章节、小记或画板。普通搜索、列表和版本查询优先用插件管理的官方 CLI。',
    input:z.object({operation:z.enum(reads),parameters})
  },
  preview_yuque_write:{
    description:'本机检查一次语雀写入，返回 10 分钟有效的一次性预览 ID，不发送写请求。敏感操作核实目标和用户授权。新建文档会尝试加入目录。',
    input:z.object({operation:z.enum(writes),parameters:z.record(z.unknown())})
  },
  commit_yuque_write:{
    description:'仅在用户已明确授权目标和内容后提交指定预览。写后回读并检查目录或版本。结果不明时先核实，禁止自动重发。',
    input:z.object({preview_id:z.string().uuid(),confirmed:z.literal(true)})
  }
};
export const catalog=Object.entries(routes).map(([name,{description,input}])=>{
  const write=name==='commit_yuque_write';
  return {name,description,inputSchema:schema(input.strict()),annotations:{
    readOnlyHint:!write,destructiveHint:write,idempotentHint:!write && name!=='preview_yuque_write',
    openWorldHint:!['describe_yuque_operation','preview_yuque_write'].includes(name)
  }};
});

function text(data) {return {type:'text',text:JSON.stringify(data)};}
function fingerprint(c) {
  return createHash('sha256').update(JSON.stringify([c.host,c.source,c.token])).digest('hex');
}
function summary(operation,params) {
  const result={...params};
  for (const field of ['body','text','dsl','description']) {
    if (!Object.hasOwn(result,field)) continue;
    const raw=typeof result[field]==='string'?result[field]:JSON.stringify(result[field]);
    result[field]={length:raw.length,start:raw.slice(0,200),truncated:raw.length>200};
  }
  const risks=[];
  if (operation==='yuque_create_doc') risks.push('官方处理器会尝试将文档加入目录根节点。若部分失败，请先检查目录，禁止重复建文。');
  if ('public' in params) risks.push('可见性设置为 '+params.public+'，核对共享范围。');
  if (operation==='yuque_update_doc' && 'body' in params) risks.push('替换全文。单节修改优先使用 yuque_update_doc_section。');
  if (/delete|member|update_toc/.test(operation)) risks.push('核实删除、权限或目录变更的确切对象。');
  return {operation,parameters:result,risks};
}

export function workspace({getConnection=connection,now=Date.now}={}) {
  const pending=new Map();
  const ttl=600000;
  return async function call(name,raw={}) {
    let mutating=false,operation;
    try {
      if (!Object.hasOwn(routes,name)) throw new UserError('UNKNOWN_TOOL');
      if (Buffer.byteLength(JSON.stringify(raw))>2*1024*1024) throw new UserError('INPUT_TOO_LARGE 最大 2 MiB。');
      const parsed=routes[name].input.strict().safeParse(raw);
      if (!parsed.success) throw new UserError('INVALID_ARGUMENTS 请检查工具参数，提交须 confirmed=true。');
      const args=parsed.data;
      for (const [id,item] of pending) if (item.expires<=now()) pending.delete(id);
      if (name==='describe_yuque_operation') return {content:[text(describe(args.operation))]};
      if (name==='get_yuque_workspace_status') {
        const c=getConnection(), result={...status(c),cli:cliStatus()};
        if (args.verify) {
          if (!(await mcpClient(c).getUser())?.id) throw new UserError('INVALID_RESPONSE 语雀未返回用户标识。');
          result.verified=true;
          result.verification_scope='identity_only';
          result.target_write_access='not_checked';
        }
        return {content:[text(result)]};
      }
      let params,c;
      if (name==='commit_yuque_write') {
        const preview=pending.get(args.preview_id);
        if (!preview) throw new UserError('PREVIEW_UNAVAILABLE 预览已用、已过期或不存在。请核对原操作结果。');
        pending.delete(args.preview_id); // consume before any await, including failed writes
        c=requireAuth(getConnection());
        if (fingerprint(c)!==preview.account) throw new UserError('ACCOUNT_CHANGED 站点或身份已更换，请重新核对。');
        ({operation,params}=preview);
        mutating=true;
      } else {
        operation=args.operation;
        const preview=name==='preview_yuque_write';
        params=validate(operation,args.parameters??{},preview);
        c=getConnection();
        if (preview) {
          const id=randomUUID();
          if (pending.size>=16) pending.delete(pending.keys().next().value);
          pending.set(id,{operation,params,account:fingerprint(c),expires:now()+ttl});
          return {content:[text({preview_id:id,expires_in_seconds:ttl/1000,submitted:false,
            ...status(c),...summary(operation,params)})]};
        }
        requireAuth(c);
      }
      const result=await perform(operation,params,c);
      const content=result.map(part=>({type:'text',text:part.text.replaceAll(c.token,'[REDACTED]')}));
      if (mutating) content.unshift(text({operation,submitted:true,read_back_required:true}));
      return {content};
    } catch (error) {
      return {isError:true,content:[text({error:safeError(error,mutating),...(mutating?{
        operation,preview_id:raw.preview_id,check_before_retry:true,retry:false,
        next_step:'按原站点和身份回读预览中的目标，核对版本、目录或已有记录。预览已消费，禁止自动重发。'
      }:{})})]};
    }
  };
}
