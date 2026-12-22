import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,copyFileSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,renameSync,rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {UserError} from './access.mjs';

const source=fileURLToPath(new URL('./cli-runtime/',import.meta.url));
const lock=JSON.parse(readFileSync(join(source,'package-lock.json'),'utf8'));
export const version=lock.packages['node_modules/yuque-open-cli'].version;
const expected='11c4c6921163d87756c75c4b46b3a14b7742e862757451b56be9105066d6813d';
export const cacheRoot=resolve(process.env.YUQUE_BRIDGE_CACHE_DIR||join(homedir(),'.cache','yuque-codex-bridge'));
const target=join(cacheRoot,'cli-'+version+'-'+expected.slice(0,12));

// Include names and file contents, excluding only npm's machine-specific installation metadata.
export function treeDigest(runtime) {
  const hash=createHash('sha256');
  function visit(dir,base) {
    if (!lstatSync(dir).isDirectory()) throw new Error('Unexpected runtime directory');
    for (const name of readdirSync(dir).sort()) {
      if (!base && name==='.package-lock.json') continue;
      const file=join(dir,name),entry=base+name,stat=lstatSync(file);
      if (stat.isDirectory()) visit(file,entry+'/');
      else if (stat.isFile()) hash.update(entry+'\0'+stat.size+'\0').update(readFileSync(file));
      else throw new Error('Unexpected runtime entry');
    }
  }
  if (!lstatSync(runtime).isDirectory()) throw new Error('Invalid runtime');
  visit(join(runtime,'node_modules'),'');
  return hash.digest('hex');
}
function verified(path) {
  try {return treeDigest(path)===expected;} catch {return false;}
}
export function cliStatus() {
  const installed=existsSync(target);
  return {version,installed,verified:installed && verified(target)};
}
function install(offline) {
  for (const [key,pkg] of Object.entries(lock.packages)) {
    if (key && (!pkg.resolved?.startsWith('https://registry.npmjs.org/') || !pkg.integrity?.startsWith('sha512-')))
      throw new UserError('INVALID_LOCK 缺少固定的 npm 来源或完整性信息。');
  }
  mkdirSync(cacheRoot,{recursive:true,mode:0o700});
  const temp=mkdtempSync(join(cacheRoot,'.install-'));
  try {
    for (const name of ['package.json','package-lock.json']) copyFileSync(join(source,name),join(temp,name));
    // Never pass the personal token, user npm settings or Git credentials to the installer.
    const env={HOME:temp,USERPROFILE:temp};
    for (const k of ['PATH','SystemRoot','SYSTEMROOT','TEMP','TMP','TMPDIR','HTTPS_PROXY','HTTP_PROXY','NO_PROXY','NODE_EXTRA_CA_CERTS'])
      if (process.env[k]) env[k]=process.env[k];
    const windows=process.platform==='win32';
    const args=windows?[join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js')]:[];
    args.push('ci','--ignore-scripts','--no-audit','--no-fund','--omit=dev','--bin-links=false',
      '--registry=https://registry.npmjs.org','--cache',join(cacheRoot,'npm'),'--fetch-retries=1','--fetch-timeout=30000');
    if (offline) args.push('--offline');
    try {
      execFileSync(windows?process.execPath:'npm',args,{cwd:temp,env,timeout:105000,stdio:'ignore'});
    } catch (e) {
      if (e.code==='ENOENT') throw new UserError('NPM_REQUIRED 首次安装需要 Node.js 20+ 和 npm。');
      throw new UserError('INSTALL_FAILED 请检查 npm、网络或离线缓存，然后运行 node scripts/setup.mjs install-cli。');
    }
    if (!verified(temp)) throw new UserError('CHECKSUM_MISMATCH 下载内容校验失败，未运行 CLI。');
    try {renameSync(temp,target);}
    catch (e) {if (!verified(target)) throw e;} // another process completed installation
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
}
export function ensureCli({offline=false}={}) {
  const state=cliStatus();
  if (state.installed && !state.verified)
    throw new UserError('CHECKSUM_MISMATCH 本地 CLI 内容发生变化，拒绝执行。请检查缓存或指定新的 YUQUE_BRIDGE_CACHE_DIR。');
  if (!state.installed) {
    try {install(offline);}
    catch (e) {
      if (e instanceof UserError) throw e;
      throw new UserError('CACHE_UNAVAILABLE 请检查语雀 CLI 缓存目录的写权限。');
    }
  }
  return target;
}
export async function loadCli(options) {
  const root=ensureCli(options);
  const load=file=>import(pathToFileURL(join(root,'node_modules',file)).href);
  const [{buildProgram},{default:axios}]=await Promise.all([load('yuque-open-cli/dist/cli.js'),load('axios/index.js')]);
  if (buildProgram().version()!==version) throw new UserError('CLI_VERSION_MISMATCH');
  return {buildProgram,axios};
}
