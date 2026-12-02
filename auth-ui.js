(() => {
  const transport = window.fetch.bind(window);
  let state;
  const pending = new Set();
  const $ = id => document.getElementById(id);

  function element(tag, text, attributes) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (attributes) Object.assign(node, attributes);
    return node;
  }

  function redirect(url) {
    for (const controller of pending) controller.abort();
    document.body.replaceChildren();
    window.location.replace(url);
  }

  function changed(response) {
    const version = response.headers.get('X-DMP-Access');
    if (state && version && version !== state.version) {
      redirect(location.href);
      return true;
    }
    return false;
  }

  window.fetch = async (input, options = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return transport(input, options);
    const headers = new Headers(options.headers || (input instanceof Request ? input.headers : undefined));
    headers.set('X-DMP-Request', '1');
    const controller = new AbortController();
    const sourceSignal = options.signal || (input instanceof Request ? input.signal : null);
    const abort = () => controller.abort(sourceSignal.reason);
    if (sourceSignal?.aborted) abort();
    else sourceSignal?.addEventListener('abort',abort,{once:true});
    pending.add(controller);
    try {
      const response = await transport(input,{...options,headers,signal:controller.signal,cache:'no-store'});
      if (response.status === 401 && url.pathname !== '/api/auth/login') {
        redirect('/login');
        throw Error('セッションの有効期限が切れました。');
      }
      if (changed(response)) throw Error('権限が変更されました。');
      if (response.status === 403 && state) await refresh();
      return response;
    } finally {
      sourceSignal?.removeEventListener('abort',abort);
      pending.delete(controller);
    }
  };

  async function request(url, body, signal) {
    const response = await fetch(url,body===undefined ? {signal} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data = await response.json();
    if (!response.ok) throw Error(data.error || '処理に失敗しました。');
    return data;
  }

  async function refresh() {
    let response;
    try { response = await transport('/api/auth/me',{cache:'no-store',signal:AbortSignal.timeout(8000)}); }
    catch { return false; }
    if (response.status===401) { redirect('/login'); return false; }
    if (!response.ok) return false;
    const next = await response.json();
    if (state && next.version!==state.version) { redirect(location.pathname==='/admin' && next.account.role!=='admin' ? '/' : location.href); return false; }
    state = next;
    return true;
  }

  function can(feature, edit = false) {
    if (!state) return false;
    return state.account.role==='admin' || (Object.hasOwn(state.account.permissions,feature) &&
      (!edit || state.account.permissions[feature]==='edit'));
  }
  window.dmpCan = can;

  function field(form,label,name,type='text',attrs={}) {
    const input = element('input',null,{name,type,...attrs});
    const wrapper = element('label',label);
    wrapper.append(input);
    form.append(wrapper);
    return input;
  }

  function button(text, onClick) {
    const node = element('button',text,{type:'button'});
    if (onClick) node.addEventListener('click',onClick);
    return node;
  }

  function submit(form,label,task) {
    const trigger = element('button',label,{type:'submit'});
    const status = element('p');
    status.setAttribute('role','status');
    form.append(trigger,status);
    form.addEventListener('submit',async event => {
      event.preventDefault();
      trigger.disabled=true;
      status.textContent='';
      try { await task(Object.fromEntries(new FormData(form)),status); }
      catch(error) { status.textContent=error.message; }
      finally { trigger.disabled=false; }
    });
  }

  function logout() {
    const trigger = button('ログアウト',async () => {
      trigger.disabled=true;
      try { await request('/api/auth/logout',{}); redirect('/login'); }
      catch(error) { trigger.disabled=false; trigger.textContent=error.message; }
    });
    return trigger;
  }

  function accountMenu() {
    const menu = element('nav',null,{className:'auth-account-menu'});
    menu.setAttribute('aria-label','アカウント');
    menu.append(element('strong',state.account.handle_name));
    if (!state.account.must_change) {
      menu.append(element('a','パスワード変更',{href:'/account'}));
      if (state.account.role==='admin') menu.append(element('a','アカウント管理・履歴',{href:'/admin'}));
    }
    menu.append(logout());
    return menu;
  }

  function login(root) {
    document.body.classList.add('auth-login');
    root.append(element('h2','ログイン'));
    const form = element('form',null,{className:'auth-form'});
    field(form,'DMP ID','dmpId','text',{inputMode:'numeric',pattern:'[0-9]{1,50}',required:true,autocomplete:'username'});
    const password = field(form,'パスワード','password','password',{required:true,autocomplete:'current-password',maxLength:256});
    const show = button('パスワードを表示',() => {
      password.type=password.type==='password'?'text':'password';
      show.setAttribute('aria-label',password.type==='password'?'パスワードを表示':'パスワードを隠す');
      show.setAttribute('aria-pressed',String(password.type==='text'));
    });
    show.setAttribute('aria-pressed','false');
    show.className='auth-password-toggle';
    show.setAttribute('aria-label','パスワードを表示');
    show.replaceChildren();
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');
    icon.setAttribute('viewBox','0 0 24 24');
    icon.setAttribute('aria-hidden','true');
    const outline=document.createElementNS(icon.namespaceURI,'path');
    outline.setAttribute('d','M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z');
    const slash=document.createElementNS(icon.namespaceURI,'path');
    slash.setAttribute('d','M4 4l16 16');
    slash.classList.add('auth-eye-slash');
    icon.append(outline,slash);show.append(icon);
    const control=element('span',null,{className:'auth-password-control'});
    const label=password.parentElement;
    password.id='login-password';
    label.htmlFor=password.id;
    label.after(control);
    control.append(password,show);
    submit(form,'ログイン',async(data) => {
      await request('/api/auth/login',data);
      form.reset();
      redirect('/');
    });
    root.append(form);
  }

  function passwordPage(root) {
    root.append(element('h2','パスワード変更'));
    if (state.account.must_change) root.append(element('p','利用を開始するには、仮パスワードを変更してください。'),logout());
    else root.append(element('a','ツールへ戻る',{href:'/'}));
    const form = element('form',null,{className:'auth-form'});
    field(form,'現在のパスワード','current','password',{required:true,autocomplete:'current-password',maxLength:256});
    field(form,'新しいパスワード（8文字以上）','password','password',{required:true,autocomplete:'new-password',minLength:8,maxLength:256});
    field(form,'新しいパスワードの確認','confirm','password',{required:true,autocomplete:'new-password',minLength:8,maxLength:256});
    form.append(element('p','このツール専用の、長く固有のパスワードを推奨します。',{className:'hint'}));
    submit(form,'変更する',async ({current,password,confirm}) => {
      if (password!==confirm) throw Error('新しいパスワードと確認欄が一致しません。');
      await request('/api/auth/password',{current,password});
      form.reset();
      redirect('/');
    });
    root.append(form);
  }

  function permissionEditor(form, initial, role) {
    const group = element('fieldset');
    group.append(element('legend','機能別権限'));
    const choices = new Map();
    for (const [key,[label,editable]] of Object.entries(state.features)) {
      if (key==='checkin') continue;
      const row = element('div',null,{className:'auth-permission-row'});
      row.append(element('span',label));
      const view = field(row,'閲覧・利用','','checkbox',{checked:Object.hasOwn(initial,key)});
      const edit = editable && field(row,'編集・保存','','checkbox',{checked:initial[key]==='edit'});
      if (edit) {
        edit.disabled=!view.checked;
        view.addEventListener('change',() => {
          edit.disabled=!view.checked;
          if (!view.checked) edit.checked=false;
        });
      }
      choices.set(key,{view,edit});
      group.append(row);
    }
    function toggle(value) {
      for (const {view,edit} of choices.values()) {
        view.checked=value;
        if (edit) { edit.checked=value; edit.disabled=!value; }
      }
    }
    group.append(button('全権限付与',()=>toggle(true)),button('全権限解除',()=>toggle(false)));
    const sync = () => { group.hidden=role.value==='admin'; };
    role.addEventListener('change',sync);
    sync();
    form.append(group);
    return () => ({
      ...(Object.hasOwn(initial,'checkin')?{checkin:initial.checkin}:{}),
      ...Object.fromEntries([...choices].filter(([,item])=>item.view.checked)
        .map(([key,{edit}])=>[key,edit?.checked?'edit':'view']))
    });
  }

  function roleSelector(form,value='user') {
    const label = element('label','種別');
    const select = element('select',null,{name:'role'});
    select.append(element('option','一般',{value:'user'}),element('option','管理者',{value:'admin'}));
    select.value=value;
    label.append(select);form.append(label);
    return select;
  }

  function time(value) {
    return value ? new Date(value).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}) : '—';
  }

  const auditNames = {
    'walkIn.save':'当日枠予想の保存', 'walkIn.confirm':'当日枠予想の確定', 'walkIn.verify':'大会結果の完全性確認',
    login:'ログイン', 'password.change':'パスワード変更', 'account.create':'アカウント発行',
    'account.permissions':'権限変更', 'account.suspend':'停止', 'account.resume':'再開',
    'account.password-reset':'仮パスワード再発行', 'data.delete':'データ削除',
    'decks.save':'デッキマスター保存', 'decks.image':'デッキ画像保存', 'history.save':'使用デッキ保存',
    'players.save':'プレイヤー保存', 'players.import':'選手一括取込', 'results.import':'大会結果取込',
    'results.provisional':'大会結果への仮反映', 'prediction.save':'母数予測の保存',
    'matching.load':'対戦表取込', 'matching.save':'デッキメモ更新', 'drafts.save':'仮デッキ保存',
    'memoArchives.save':'デッキメモアーカイブ保存', 'memoArchives.import':'使用デッキへの取込',
    'matchingArchives.save':'対戦表アーカイブ保存', 'rps.create':'じゃんけん記録登録','rps.update':'じゃんけん記録編集'
  };

  const auditColumns=['日時','操作内容','操作者','対象','結果'];

  function admin(root) {
    const secret = element('dialog');
    secret.setAttribute('aria-label','仮パスワード');
    function reveal(password) {
      const input = element('input',null,{value:password,readOnly:true,autocomplete:'off'});
      input.setAttribute('aria-label','仮パスワード');
      const status = element('p');
      status.setAttribute('role','status');
      secret.replaceChildren(element('h3','発行した仮パスワード'),input,
        button('コピー',async()=>{input.select();try{await navigator.clipboard.writeText(input.value);status.textContent='コピーしました。';}catch{status.textContent='選択した文字列をコピーしてください。';}}),
        button('閉じる',()=>secret.close()),status);
      secret.showModal();
    }
    secret.addEventListener('close',()=>secret.replaceChildren());
    const issue = element('section');
    const form = element('form',null,{className:'auth-form',id:'auth-issue-form',hidden:true});
    const openIssue=button('アカウントを発行',()=>{
      form.hidden=!form.hidden;
      openIssue.setAttribute('aria-expanded',String(!form.hidden));
      if (!form.hidden) id.focus();
    });
    openIssue.setAttribute('aria-expanded','false');
    openIssue.setAttribute('aria-controls',form.id);
    issue.append(openIssue);
    const id = field(form,'DMP ID','dmpId','text',{inputMode:'numeric',required:true,pattern:'[0-9]{1,50}'});
    const name = field(form,'ハンドルネーム（選手DBに未登録の場合）','handleName','text',{maxLength:100});
    id.addEventListener('change',async () => {
      if (!id.checkValidity()) return;
      const value=id.value;
      try {const result=await request('/api/admin/player-name?'+new URLSearchParams({dmpId:value}));if(id.value===value){name.value=result.handleName||'';name.readOnly=Boolean(result.handleName);}}
      catch {name.readOnly=false;}
    });
    const role = roleSelector(form);
    const permissions = permissionEditor(form,{},role);
    submit(form,'仮パスワードを生成して発行',async (data,status) => {
      const result=await request('/api/admin/accounts',{...data,permissions:permissions()});
      form.reset();name.readOnly=false;
      form.querySelectorAll('input[type=checkbox]').forEach(input=>{input.checked=false;input.dispatchEvent(new Event('change'));});
      role.dispatchEvent(new Event('change'));
      reveal(result.password);status.textContent='アカウントを発行しました。';await accounts.load(1);
    });
    issue.append(form);

    const accounts = filteredList('アカウント一覧','/api/admin/accounts','accounts',filter=>{
      field(filter,'DMP ID・ハンドルネーム','q','search',{maxLength:100});
    },(account,load)=>{
      const block = element('article',null,{className:'auth-record'});
      block.append(element('h3',account.handle_name+' / '+account.dmp_id),
        element('p',`${account.role==='admin'?'管理者':'一般'} ／ ${account.active?'有効':'停止中'} ／ 作成 ${time(account.created_at)} ／ 最終ログイン ${time(account.last_login_at)}`));
      const details=element('details');details.append(element('summary','権限設定'));
      const form=element('form',null,{className:'auth-form'});
      const role=roleSelector(form,account.role);
      if (account.last_active_admin) {
        role.querySelector('option[value=user]').disabled=true;
        form.append(element('p','最後の有効な管理者です。停止・降格はできません。',{className:'hint'}));
      }
      const read=permissionEditor(form,account.permissions,role);
      const base='/api/admin/accounts/'+account.id;
      submit(form,'権限を保存',async data=>{await request(base+'/permissions',{role:data.role,permissions:read()});await refresh();await load();});
      details.append(form);block.append(details);
      const status=element('p');status.setAttribute('role','status');
      function action(label, task, disabled=false) {
        const trigger=button(label,async()=>{
          if (!confirm(account.handle_name+' のアカウントを'+label+'しますか？')) return;
          trigger.disabled=true;
          try {await task();await load();}
          catch(error){status.textContent=error.message;}
          finally{trigger.disabled=false;}
        });
        trigger.disabled=disabled;
        block.append(trigger);
      }
      action(account.active?'停止':'再開',()=>request(base+'/status',{active:!account.active}),account.last_active_admin);
      if(account.id!==state.account.id)action('仮パスワード再発行',async()=>{const result=await request(base+'/reset',{});reveal(result.password);});
      block.append(status);
      return block;
    });
    const audit=filteredList('操作履歴','/api/admin/audit','entries',filter=>{
      field(filter,'ユーザー（HN・DMP ID）','actor','search',{maxLength:100});
      const operation=element('label','操作種別');
      const select=element('select',null,{name:'operation'});
      select.append(element('option','すべて',{value:''}));
      for(const [value,label] of Object.entries(auditNames)) select.append(element('option',label,{value}));
      operation.append(select);filter.append(operation);
      field(filter,'開始日','from','date');field(filter,'終了日','to','date');
    },entry=>{
      const row=element('tr');
      const identity=(name,id)=>[name?.trim(),id].filter(Boolean).join(' / ') || '—';
      const values=[time(entry.created_at),auditNames[entry.operation] || entry.operation,
        identity(entry.actor_name,entry.actor),entry.target_dmp_id ? identity(entry.target_name,entry.target_dmp_id) : entry.target||'—',
        entry.success?'成功':'失敗'];
      for(const [index,value] of values.entries()) {
        const cell=element('td',value);
        cell.dataset.label=auditColumns[index];
        if(index===1 && entry.details) {
          const details=element('details');
          details.append(element('summary','詳細'),element('pre',JSON.stringify(entry.details,null,2)));
          cell.append(details);
        }
        row.append(cell);
      }
      return row;
    },auditColumns);
    root.append(element('a','ツールへ戻る',{href:'/'}),issue,accounts.section,audit.section,secret);
    void accounts.load(1);void audit.load(1);
  }

  function filteredList(title,url,key,fields,render,columns) {
    const section=element('section',null,{className:'auth-list'});
    const form=element('form',null,{className:'auth-form auth-filters'});
    const list=element(columns?'tbody':'div'),status=element('p');status.setAttribute('role','status');
    let view=list;
    if(columns) {
      view=element('table',null,{className:'auth-audit-table'});
      view.setAttribute('aria-label',title);
      const head=view.createTHead().insertRow();
      for(const label of columns) head.append(element('th',label,{scope:'col'}));
      view.append(list);
    }
    const pagination=element('nav',null,{hidden:true});
    pagination.setAttribute('aria-label',title+'のページ');
    let page=1, version=0, filters=new URLSearchParams();
    const previous=button('前へ',()=>load(page-1));
    const next=button('次へ',()=>load(page+1));
    previous.disabled=next.disabled=true;
    pagination.append(previous,next);
    fields(form);
    form.append(element('button','絞り込む',{type:'submit'}));
    form.addEventListener('submit',event=>{
      event.preventDefault();
      filters=new URLSearchParams([...new FormData(form)].filter(([,value])=>value));
      void load(1);
    });
    async function load(target=page) {
      const generation=++version;
      const query=new URLSearchParams(filters);
      query.set('page',target);
      try {
        const data=await request(url+'?'+query);
        if(generation!==version)return;
        page=data.page;
        list.replaceChildren(...data[key].map(item=>render(item,load)));
        status.textContent=data[key].length?page+'ページ':'該当する記録はありません。';
        previous.disabled=page===1;next.disabled=!data.more;
        pagination.hidden=page===1&&!data.more;
        view.hidden=Boolean(columns&&!data[key].length);
      } catch(error) {if(generation===version)status.textContent=error.message;}
    }
    section.append(element('h2',title),form,view,status,pagination);
    return {section,load};
  }

  const pages = {
    participants:['participants','prediction','walkIn'], results:['results','history'], events:['events','usage','bestFour'],
    'deck-memo':['matching','memoArchives','matchingArchives'], winrate:['winrate'],
    players:['players'], rps:['rps'], decks:['decks']
  };

  function workspace() {
    const body=document.body;
    body.classList.add('auth-live');
    document.dispatchEvent(new Event('dmp-workspace-ready'));
    for (const [key] of Object.entries(state.features)) {
      body.classList.toggle('auth-no-'+key,!can(key));
      body.classList.toggle('auth-no-edit-'+key,!can(key,true));
    }
    body.classList.toggle('auth-no-admin',state.account.role!=='admin');
    const permitted=Object.entries(pages).filter(([,keys])=>keys.some(key=>can(key))).map(([page])=>page);
    for (const page of Object.keys(pages)) {
      if (!permitted.includes(page)) {
        $('menu-'+page).classList.add('auth-hidden');
        $('page-'+page).classList.add('auth-hidden');
      }
    }
    if (!permitted.includes('events')) $('page-event-detail').classList.add('auth-hidden');
    if (!permitted.includes('players') && !permitted.includes('rps')) $('page-player-detail').classList.add('auth-hidden');
    if (!permitted.some(page=>['winrate','players','rps','decks'].includes(page))) {
      $('menu-more').classList.add('auth-hidden');
      body.classList.add('auth-no-more');
    }
    $('memo-author').value=state.account.handle_name;
    if (!can('participants') && (can('prediction') || can('walkIn'))) {
      const label=can('prediction')?'母数予測':'当日枠予想';
      $('menu-participants').querySelector('span').textContent=label;
      $('page-participants').querySelector('h2').textContent=label;
      $('current-page-label').textContent=label;
      if(can('prediction'))$('get-event').classList.remove('auth-participants');
    }
    if (!can('events') && (can('usage') || can('bestFour'))) {
      $('menu-events').querySelector('span').textContent='環境分析';
      $('page-events').querySelector('h2').textContent='環境分析';
      $('page-events').querySelector('.page-description').textContent='期間とフォーマットを指定して集計します。';
    }
    if (!can('results') && can('history')) {
      $('menu-results').querySelector('span').textContent='使用デッキ';
      $('page-results').querySelector('h2').textContent='使用デッキ記録';
      $('get-result').textContent='記録を表示';
    }
    if (!can('decks',true)) document.querySelector('[data-deck-format="all"]').textContent='すべて';
    document.querySelector('.workspace-bar').append(accountMenu());
    if (!permitted.length) {
      document.querySelector('.menu').classList.add('auth-hidden');
      $('current-page-label').classList.add('auth-hidden');
      $('main').prepend(element('p','利用可能な機能がありません。'));
    } else if (permitted[0]!=='participants') $('menu-'+permitted[0]).click();
  }

  async function start() {
    const root=$('auth-root');
    if (location.pathname==='/login') {login(root);return;}
    if (!await refresh()) {
      const message='アカウントを確認できませんでした。ページを再読み込みしてください。';
      if (root) root.textContent=message;
      else {
        document.body.replaceChildren(element('p',message,{className:'auth-container'}));
        document.documentElement.classList.remove('auth-pending');
      }
      return;
    }
    if (root) {
      if (location.pathname==='/admin') admin(root);
      else passwordPage(root);
    } else {
      workspace();
      document.documentElement.classList.remove('auth-pending');
    }
    setInterval(()=>{void check();},10000);
    window.addEventListener('focus',()=>void check(true));
    window.addEventListener('pageshow',event=>{if(event.persisted)void check(true);});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)void check(true);});
  }

  let checking;
  async function check(hide = false) {
    if (document.hidden) return;
    if (hide) document.documentElement.classList.add('auth-pending');
    checking ??= refresh().catch(()=>false).finally(()=>{checking=null;});
    if (await checking) document.documentElement.classList.remove('auth-pending');
    else document.documentElement.classList.add('auth-pending');
  }

  document.addEventListener('DOMContentLoaded',()=>void start());
})();
