import {tools,z,zodToJsonSchema,YuqueClient,YuqueHttp,parseBookRef,deleteBook,deleteDoc,createBook,updateGroupMember,removeGroupMember} from '../vendor/dist/tools.mjs';
import {guardRequest, UserError, requireAuth} from '../scripts/access.mjs';

const id = z.union([z.string().trim().min(1),z.number().int().positive()]);
const member = {login:id, user:id};
const extra = {
  yuque_create_group_book: {
    description:'在指定团队下新建知识库。public 可为 0 私有、1 公开、2 组织内。',
    inputSchema:z.object({login:id,name:z.string().trim().min(1),slug:z.string().min(1),
      description:z.string().optional(),public:z.number().int().min(0).max(2).optional(),enhancedPrivacy:z.boolean().optional()}),
    run:(http,{login,...data})=>createBook(http,'group',login,data)
  },
  yuque_delete_book: {
    description:'删除指定知识库及其内容，须获得用户对准确目标的明确授权。',
    inputSchema:z.object({repo_id:id}),
    run:(http,p)=>deleteBook(http,parseBookRef(String(p.repo_id)))
  },
  yuque_delete_doc: {
    description:'删除指定文档。须核对知识库和文档。',
    inputSchema:z.object({repo_id:id,doc_id:id}),
    run:(http,p)=>deleteDoc(http,parseBookRef(String(p.repo_id)),p.doc_id)
  },
  yuque_set_group_member: {
    description:'添加或调整团队成员。role 可为 0 管理员、1 成员、2 只读。',
    inputSchema:z.object({...member,role:z.number().int().min(0).max(2)}),
    run:(http,p)=>updateGroupMember(http,p.login,p.user,p.role)
  },
  yuque_remove_group_member: {
    description:'从团队移除指定成员。',
    inputSchema:z.object(member),
    run:(http,p)=>removeGroupMember(http,p.login,p.user)
  }
};
const operations = {...tools,...extra};
export const reads = [
  'yuque_get_user','yuque_search','yuque_list_books','yuque_get_book','yuque_list_docs',
  'yuque_get_doc','yuque_get_doc_outline','yuque_get_doc_section','yuque_list_doc_versions',
  'yuque_get_doc_version','yuque_get_toc','yuque_list_notes','yuque_get_note','yuque_get_resource'
];
export const writes = [
  'yuque_create_book','yuque_update_book','yuque_create_doc','yuque_update_doc','yuque_update_doc_section',
  'yuque_update_toc','yuque_create_note','yuque_update_note','yuque_create_resource','yuque_update_resource',
  ...Object.keys(extra)
];
export const schema = s => zodToJsonSchema(s,{$refStrategy:'none',target:'jsonSchema7'});
export function describe(operation) {
  if (!operation) return {reads,writes};
  if (!Object.hasOwn(operations,operation)) throw new UserError('UNKNOWN_OPERATION');
  const {description,inputSchema}=operations[operation];
  return {operation,mode:reads.includes(operation)?'read':'write',description,parameters:schema(inputSchema)};
}

function invalid(field) { throw new UserError('INVALID_PARAMETERS 请检查 '+field+'，可用 describe_yuque_operation 查看参数。'); }
function checkLocator(key,value) {
  if (typeof value==='number') {
    if (!Number.isSafeInteger(value) || value<=0) invalid(key);
    return;
  }
  const parts=value.split('/');
  if (key==='repo_id' ? !(parts.length===2 || /^\d+$/.test(value)) : parts.length!==1) invalid(key);
  if (parts.some(s=>!s || s==='.' || s==='..' || /[%?#\\\s\x00-\x1F]/.test(s))) invalid(key);
}
function checkToc(value) {
  let data;
  try {data=JSON.parse(value);} catch {invalid('toc_data');}
  if (!data || !['appendNode','prependNode','editNode','removeNode'].includes(data.action)) invalid('toc_data.action');
  if (data.action_mode && !['child','sibling'].includes(data.action_mode)) invalid('toc_data.action_mode');
  if (!data.node_uuid && (['editNode','removeNode'].includes(data.action) ||
      !['DOC','LINK','TITLE'].includes(data.type) ||
      (data.type==='DOC' && !data.doc_id && !data.doc_ids?.length))) invalid('toc_data.node_uuid / type / doc_id');
}
export function validate(operation,params,write) {
  if (!(write?writes:reads).includes(operation)) throw new UserError('WRONG_OPERATION');
  const parsed=operations[operation].inputSchema.safeParse(params);
  if (!parsed.success) invalid(parsed.error.issues.map(i=>i.path[0]||'parameters').join(', '));
  const p=parsed.data;
  if (Object.keys(params).some(k=>!Object.hasOwn(p,k))) invalid('未声明字段');
  for (const key of ['repo_id','doc_id','note_id','version_id','login','user','slug']) {
    if (p[key]!==undefined) checkLocator(key,p[key]);
  }
  if (p.public!==undefined && !(operation.endsWith('_book')?[0,1,2]:[0,1]).includes(p.public)) invalid('public');
  if (p.format!==undefined && !['lake','markdown','html'].includes(p.format)) invalid('format');
  for (const key of ['name','title','query']) if (p[key]!==undefined && !p[key].trim()) invalid(key);
  if (operation==='yuque_update_doc') {
    const metadata=p.title!==undefined || p.slug!==undefined || p.public!==undefined;
    if (!metadata && p.body===undefined) invalid('文档更新内容');
    if (p.body!==undefined && metadata && (!p.format || p.format==='markdown'))
      invalid('请分开更新 YMD 正文和元数据');
  }
  if (operation==='yuque_update_book' && Object.keys(p).length<2) invalid('知识库更新内容');
  if (p.ref==='.' || p.ref==='..') invalid('ref');
  if (p.toc_data!==undefined) checkToc(p.toc_data);
  return p;
}

export function mcpClient(c,readOnly=true) {
  const client=new YuqueClient(requireAuth(c).token,c.host+'/api/v2');
  client.client.interceptors.request.use(config=>guardRequest(config,c.host,readOnly));
  return client;
}
export async function perform(operation,p,c) {
  if (Object.hasOwn(extra,operation)) {
    const http=new YuqueHttp({token:requireAuth(c).token,host:c.host,maxRetries:0});
    http.axios.interceptors.request.use(config=>guardRequest(config,c.host,false));
    const result=await extra[operation].run(http,p);
    return [{type:'text',text:JSON.stringify(result??{ok:true})}];
  }
  const client=mcpClient(c,reads.includes(operation));
  if (p.url!==undefined) {
    let url;
    try {url=new URL(p.url);} catch {invalid('url');}
    if (url.origin!==c.host || url.username || url.password) invalid('url 站点');
  }
  // The upstream YMD API addresses a numeric doc ID globally. Resolve it against the named
  // book before writing, and reject incompatible rich-document types.
  if (operation==='yuque_update_doc' && typeof p.doc_id==='number' && p.body!==undefined) {
    const doc=await client.getDoc(p.repo_id,p.doc_id);
    if (doc?.id!==p.doc_id || ['Sheet','Table','Board','Thread'].includes(doc.type) ||
        ['lakesheet','laketable'].includes(doc.format)) invalid('知识库、文档 ID 或文档类型');
  }
  // A status-only PUT must resend the existing note body. The upstream handler
  // substitutes empty strings for missing fields. Refuse a partial read instead.
  if (operation==='yuque_update_note' && p.body===undefined) {
    const fetchNote=client.getNote.bind(client);
    client.getNote=async id=>{
      const note=await fetchNote(id);
      if (note?.id!==id || !['source','html','abstract'].every(k=>typeof note.content?.[k]==='string'))
        throw new UserError('INCOMPLETE_NOTE 小记原文读取不完整，未提交归档或恢复。');
      return note;
    };
  }
  const result=await tools[operation].run(client,p);
  return result.content;
}
