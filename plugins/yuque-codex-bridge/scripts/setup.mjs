#!/usr/bin/env node
import {connection, status, requireAuth, safeError, UserError, guardRequest} from './access.mjs';
import {cliStatus, loadCli} from './runtime.mjs';
import {runRead} from './commands.mjs';

const [command,...args]=process.argv.slice(2);
try {
  if (command==='cli') await runRead(args);
  else if (command==='install-cli' && (!args.length || (args.length===1 && args[0]==='--offline'))) {
    await loadCli({offline:args[0]==='--offline'});
    console.log(JSON.stringify(cliStatus()));
  }
  else if (['status','verify'].includes(command) && !args.length) {
    const c=connection(), result={...status(c),cli:cliStatus()};
    if (command==='verify') {
      const {YuqueClient}=await import('../vendor/dist/tools.mjs');
      const client=new YuqueClient(requireAuth(c).token, c.host+'/api/v2');
      client.client.interceptors.request.use(cfg=>guardRequest(cfg,c.host,true));
      if (!(await client.getUser())?.id) throw new UserError('INVALID_RESPONSE 语雀未返回用户标识。');
      result.verified=true;
    }
    console.log(JSON.stringify(result));
  } else throw new UserError('用法 node scripts/setup.mjs status | verify | install-cli [--offline] | cli --help');
} catch (error) {
  const usage=error?.name==='CommanderError' || error?.exitCode===2;
  console.error(JSON.stringify({error:usage?'参数有误，请在子命令后加 --help 查看用法。':safeError(error)}));
  process.exitCode=usage || error instanceof UserError ? 2 : 1;
}
