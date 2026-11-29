export function accountSettings(api,say) {
  const field=id=>document.getElementById(id);
  const dialog=field('account-dialog');
  const form=field('account-form');
  const username=field('manage-username');
  const password=field('manage-password');
  const role=field('manage-role');
  const active=field('manage-active');
  let accounts=[];
  let editing;
  let saving=false;

  function open(account) {
    editing=account;
    form.reset();
    username.value=account?.username || '';
    password.required=!account;
    role.value=account?.role || 'editor';
    active.checked=account?.active ?? true;
    say('account-dialog-title',account?'编辑账号':'新建账号');
    say('manage-password-hint',account?'留空保留当前密码。新密码至少 8 个字符。':'密码至少 8 个字符。');
    say('account-form-status');
    dialog.showModal();
    username.focus();
  }
  function render() {
    const list=field('accounts-list');
    const rows=[...accounts].sort((a,b)=>a.username.localeCompare(b.username)).map(account=>{
      const row=document.createElement('li');
      const details=document.createElement('div');
      const name=document.createElement('strong');
      name.textContent=account.username;
      const summary=document.createElement('small');
      summary.textContent=(account.role==='admin'?'管理员':'编辑者')+' · '+(account.active?'已启用':'已停用');
      details.append(name,summary);
      const edit=document.createElement('button');
      edit.id='edit-account-'+account.id;
      edit.type='button';
      edit.className='secondary';
      edit.textContent='编辑';
      edit.setAttribute('aria-label','编辑账号 '+account.username);
      edit.onclick=()=>open(account);
      row.append(details,edit);
      return row;
    });
    list.replaceChildren(...rows);
  }
  field('account-create').onclick=()=>open();
  field('account-cancel').onclick=()=>dialog.close();
  dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
  dialog.addEventListener('close',()=>{password.value='';editing=undefined;});
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(saving)return;
    const prior=editing;
    const data={username:username.value.trim(),role:role.value,active:active.checked};
    if(password.value)data.password=password.value;
    saving=true;
    form.inert=true;
    form.setAttribute('aria-busy','true');
    say('account-form-status','正在保存…');
    try {
      const path='/settings/accounts'+(prior?'/'+encodeURIComponent(prior.id):'');
      const account=await api(path,prior?'PATCH':'POST',data);
      if(account.requiresLogin) {
        password.value='';
        location.replace('/admin/?login=account-updated');
        return;
      }
      accounts=accounts.filter(item=>item.id!==account.id).concat(account);
      dialog.close();
      render();
      field('edit-account-'+account.id)?.focus();
      say('accounts-status','已保存账号 '+account.username+'。');
    } catch(error) {
      say('account-form-status',error.message,true);
    } finally {
      saving=false;
      form.inert=false;
      form.removeAttribute('aria-busy');
    }
  });
  return {load(config){accounts=config.items;render();}};
}
