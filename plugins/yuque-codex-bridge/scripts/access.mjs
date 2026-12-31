export class UserError extends Error {}
export function hostFor(env = process.env) {
  const raw = (env.YUQUE_HOST || env.YUQUE_API_BASE_URL || 'https://www.yuque.com').trim();
  if (!/^(?:https:\/\/)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*yuque\.com(?:\/api\/v2)?\/?$/i.test(raw))
    throw new UserError('INVALID_HOST 请配置语雀 HTTPS 站点根地址或 /api/v2。');
  return new URL(/^https:\/\//i.test(raw) ? raw : 'https://' + raw).origin;
}

export function connection(env = process.env) {
  const host = hostFor(env);
  for (const key of ['YUQUE_TOKEN','YUQUE_PERSONAL_TOKEN']) {
    const token = env[key]?.trim();
    if (token) return {host,token,source:key};
  }
  return {host,source:null};
}
export function requireAuth(c) {
  if (!c.token) throw new UserError('NO_TOKEN 请在本机配置 YUQUE_TOKEN 或 YUQUE_PERSONAL_TOKEN。请勿在对话中发送令牌。');
  return c;
}
export function status(c) {
  return {host:c.host,configured:Boolean(c.token),source:c.source,verified:null};
}

// Only native Yuque API paths may carry the personal token. Disable redirects even within a space.
export function guardRequest(config, host, readOnly) {
  if (config.baseURL !== host + '/api/v2' || !/^\/(?!\/)/.test(config.url) ||
      /[\\?#\x00-\x1F]|(?:^|\/)\.{1,2}(?:\/|$)|%(?:2e|25|5c)/i.test(config.url) ||
      !(readOnly ? ['get'] : ['get','post','put','delete']).includes(config.method)) {
    throw new UserError('BLOCKED_REQUEST 请求路径或方法不在语雀接口范围内。');
  }
  config.maxRedirects = 0;
  return config;
}
export function safeError(error, write = false) {
  if (error instanceof UserError) return error.message;
  const code = Number(error?.statusCode ?? error?.response?.status);
  const hint = {
    400:'参数有误', 401:'请在相同站点用 get_yuque_workspace_status 的 verify=true 核对身份，再核对空间和令牌权限。身份有效不代表可编辑。', 403:'请检查原空间、资源角色和令牌权限范围，勿切换账号重试',
    404:'未找到目标或无权访问。核对站点、空间、知识库路径和文档 ID，不能据此认定文档已被删除', 409:'版本冲突或存在未发布草稿，请重读后核对',
    422:'格式或参数不受支持', 429:'请求受限'
  }[code];
  if (hint) return 'HTTP '+code+' '+hint;
  return write ? 'MUTATION_OUTCOME_UNKNOWN 写入结果未知，先回读核实，禁止自动重试。'
    : 'READ_FAILED 请检查网络、代理、站点和参数。';
}
