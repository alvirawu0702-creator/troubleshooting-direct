import {execFileSync} from 'node:child_process';
import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {existsSync,linkSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {expect,HttpError} from './errors.ts';
import {DEFAULT_GLM_MODEL,GLM_ENDPOINT,glmClient} from './glm.ts';

type SecretName='feishu'|'glm'|'field-guide-publisher'|'knowledge-api';
type GlmConfig={apiKey:string,model:string,settingsVersion:string};
const emptyGlm:GlmConfig={apiKey:'',model:DEFAULT_GLM_MODEL,settingsVersion:''};

function fileBytes(path:string) {
  try { return readFileSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code==='ENOENT') return undefined;
    throw error;
  }
}

// The Windows key file can only be unwrapped under the account running this local service.
function windowsKey(input:Buffer,operation:'Protect'|'Unprotect') {
  const script="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; "+
    '$inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); '+
    '$outputBytes=[System.Security.Cryptography.ProtectedData]::'+operation+
    '($inputBytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); '+
    '[Console]::Out.Write([Convert]::ToBase64String($outputBytes))';
  try {
    const powershell=join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const result=execFileSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{
      input:input.toString('base64'),encoding:'utf8',windowsHide:true,timeout:15000,stdio:['pipe','pipe','pipe']
    });
    return Buffer.from(result.trim(),'base64');
  } catch {
    throw new HttpError(500,'当前 Windows 账户无法访问本机设置的加密密钥');
  }
}

// linkSync publishes a completely written key exactly once, even on simultaneous first use.
function masterKey(directory:string,create:boolean) {
  const windows=process.platform==='win32';
  const path=join(directory,windows?'master.dpapi':'master.key');
  let stored=fileBytes(path);
  if (!stored) {
    expect(create && !['feishu','glm','field-guide-publisher','knowledge-api'].some(name=>existsSync(join(directory,name+'.sealed'))),500,'系统设置缺少加密密钥');
    const key=randomBytes(32);
    const protectedKey=windows ? windowsKey(key,'Protect') : key;
    const temporary=join(directory,randomUUID()+'.tmp');
    writeFileSync(temporary,protectedKey,{flag:'wx',mode:0o600,flush:true});
    try { linkSync(temporary,path); return key; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code!=='EEXIST') throw error;
      stored=readFileSync(path);
    } finally { unlinkSync(temporary); }
  }
  const key=windows ? windowsKey(stored,'Unprotect') : stored;
  expect(key.length===32,500,'本机设置的加密密钥无效');
  return key;
}

export function openAdminSettings(dataDir:string) {
  const directory=join(dataDir,'settings');
  mkdirSync(directory,{recursive:true,mode:0o700});
  let key:Buffer|undefined;
  const getKey=(create:boolean)=>key ??= masterKey(directory,create);
  const path=(name:SecretName)=>join(directory,name+'.sealed');
  const context=(name:SecretName)=>Buffer.from('flow-admin-settings/v1/'+name);

  function readSecret<T>(name:SecretName):T|undefined {
    const stored=fileBytes(path(name));
    if (!stored) return;
    const master=getKey(false);
    try {
      const decipher=createDecipheriv('aes-256-gcm',master,stored.subarray(0,12));
      decipher.setAAD(context(name));
      decipher.setAuthTag(stored.subarray(12,28));
      const plain=Buffer.concat([decipher.update(stored.subarray(28)),decipher.final()]);
      return JSON.parse(plain.toString('utf8')) as T;
    } catch { throw new HttpError(500,'本机系统设置损坏或无法解密'); }
  }
  function writeSecret<T>(name:SecretName,value:T) {
    const nonce=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',getKey(true),nonce);
    cipher.setAAD(context(name));
    const ciphertext=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
    const temporary=join(directory,randomUUID()+'.tmp');
    try {
      writeFileSync(temporary,Buffer.concat([nonce,cipher.getAuthTag(),ciphertext]),{flag:'wx',mode:0o600,flush:true});
      renameSync(temporary,path(name));
    } finally {
      try { unlinkSync(temporary); }
      catch (error) { if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error; }
    }
  }
  const readGlm=()=>readSecret<GlmConfig>('glm') ?? emptyGlm;
  function glmStatus() {
    const {apiKey,model,settingsVersion}=readGlm();
    return {provider:'glm' as const,region:'cn' as const,available:Boolean(apiKey),model,settingsVersion};
  }
  function saveGlm(body:{apiKey?:string,model?:string,clearKey?:boolean}) {
    expect(body && typeof body==='object' && !Array.isArray(body),422,'GLM 设置格式无效');
    const previous=readGlm();
    expect(body.model===undefined || typeof body.model==='string',422,'GLM 模型名称无效');
    const model=body.model===undefined ? previous.model : body.model.trim().toLowerCase();
    expect(/^glm-[a-z0-9][a-z0-9.-]{0,89}$/.test(model),422,'请输入有效的 GLM 模型名称');
    expect(body.clearKey===undefined || typeof body.clearKey==='boolean',422,'密钥操作无效');
    expect(!body.clearKey || body.apiKey===undefined,422,'清除凭据时请留空 API Key');
    if (body.apiKey!==undefined) expect(typeof body.apiKey==='string' && /^[\x21-\x7e]{1,1024}$/.test(body.apiKey),422,'GLM API Key 格式无效');
    const apiKey=body.clearKey ? '' : body.apiKey ?? previous.apiKey;
    if (previous.apiKey!==apiKey || previous.model!==model) {
      writeSecret('glm',{apiKey,model,settingsVersion:'glm-'+randomUUID()});
    }
    return glmStatus();
  }
  function glmExecution(request?:typeof fetch) {
    const status=glmStatus();
    expect(status.available,409,'请先在系统设置保存智谱 GLM API Key');
    const callModel=glmClient(status.model,()=>{
      const config=readGlm();
      expect(config.apiKey && config.settingsVersion===status.settingsVersion,409,'GLM 配置已变化，请重新核准外发片段');
      return config.apiKey;
    },request);
    return {...status,endpoint:GLM_ENDPOINT,callModel};
  }
  return {readSecret,writeSecret,glmStatus,saveGlm,glmExecution};
}
export type AdminSettings=ReturnType<typeof openAdminSettings>;
