(() => {
  const $=id=>document.getElementById(id);
  const panel=$('walk-in-panel');
  if(!panel)return;
  const form=$('walk-in-filters'), openForm=$('walk-in-open'), mode=$('walk-in-mode');
  const status=$('walk-in-status'), content=$('walk-in-content');
  const save=$('walk-in-save'), confirmButton=$('walk-in-confirm'), verifyButton=$('walk-in-verify-result');
  const candidates=$('walk-in-candidates'), selected=$('walk-in-selected');
  const editing=()=>window.dmpCan?.('walkIn',true);
  let key=null, state=null, choices=new Map(), dirty=false, editVersion=0;
  let epoch=0, request=0, filterRequest=0, page=1, busy=false, activeFilters;
  let openRequest=0, manualKey=null, eventName=null, verifiedKey=null, displayMode='registered';
  const eventInput=$('event-url'), yearInput=openForm.elements.year;
  const modes=[...mode.querySelectorAll('button')];
  const sameTriple=(a,b)=>a&&b&&['shopId','eventId','seq'].every(field=>a[field]===b[field]);
  function matchesInput(){
    if(!key)return false;
    try{return sameTriple(key,resultEventKey(eventInput.value.trim()));}
    catch{return false;}
  }
  const keyString=value=>JSON.stringify([value?.year,value?.shopId,value?.eventId,value?.seq]);
  const person=p=>p.name+' / '+p.id;
  const clock=value=>new Date(value).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'});
  const pword=value=>value==null?'算出対象なし':value.toFixed(1)+'%';
  const element=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
  const captureFilters=()=>Object.fromEntries(new FormData(form));
  function metrics(target, entries){
    target.replaceChildren(...entries.map(([label,value])=>{
      const card=document.createElement('div');
      card.append(element('dt',label),element('dd',value));
      return card;
    }));
  }
  function updateWarning(){
    const warning=$('walk-in-warning');
    warning.textContent=(state?.rosterStatus==='pending'?'参加表明を取得中です。':
      state?.rosterStatus==='failed'?'最新の参加表明を確認できませんでした。確定するには参加者を再取得してください。':
      state?.rosterStatus==='ready'&&!state.canConfirm?'大会結果を取得済み、または取得中のため予想は確定できません。':'')+
      (key&&!matchesInput()?' 入力欄の大会URLと表示中の大会が異なります。対象大会を読み込んでください。':'')+
      (dirty?' 選択に未保存の変更があります。':'');
    warning.hidden=!warning.textContent;
  }
  function warnBeforeLeaving(event){
    event.preventDefault();
    event.returnValue='';
  }
  function setDirty(value){
    dirty=value;
    if(value)window.addEventListener('beforeunload',warnBeforeLeaving);
    else window.removeEventListener('beforeunload',warnBeforeLeaving);
  }
  function setFilters(value) {
    for(const field of ['scope','period','startDate','endDate'])form.elements[field].value=value[field]||'';
    showDates();
  }
  function showDates(){
    form.querySelectorAll('[data-walk-custom]').forEach(label=>{label.hidden=form.elements.period.value!=='custom';});
  }
  async function api(path, options){
    const res=await fetch(path,options);
    const result=await res.json();
    if(!res.ok||!result.success)throw Error(result.error||'読み込みに失敗しました。');
    return result;
  }
  function query(value) {return new URLSearchParams(value).toString();}
  function actionAvailability(){
    const blocked=busy||!state||!matchesInput();
    save.disabled=blocked;
    confirmButton.disabled=blocked||!state?.canConfirm||dirty;
    confirmButton.textContent=state?.confirmation?'予想を再確定する':'予想を確定する';
    verifyButton.hidden=!state?.resultCheck||!state?.confirmation;
    verifyButton.disabled=blocked;
    candidates.inert=selected.inert=blocked;
  }
  function renderChoices(){
    selected.replaceChildren();
    for(const p of choices.values()){
      const row=element('li',person(p));
      if(editing()){
        const remove=element('button','解除');
        remove.type='button';remove.disabled=busy;
        remove.setAttribute('aria-label',person(p)+' を解除');
        remove.onclick=()=>{
          choices.delete(p.id);setDirty(true);
          for(const checkbox of candidates.querySelectorAll('input[type=checkbox]'))if(checkbox.value===p.id)checkbox.checked=false;
          renderChoices();
        };
        row.append(remove);
      }
      selected.append(row);
    }
    if(!choices.size)selected.append(element('li','選択なし'));
    $('walk-in-selected-count').textContent='選択済み '+choices.size+'人';
    updateWarning();
    actionAvailability();
  }
  function showVerification(){
    const holder=$('walk-in-verification-lists');
    const expanded=new Set([...holder.querySelectorAll('details[open]')].map(details=>details.dataset.section));
    holder.replaceChildren();
    const verification=state.verification, snapshot=state.confirmation;
    const heading=$('walk-in-verification-status');
    heading.dataset.status=verification.status;
    heading.textContent=({
      unconfirmed:'未確定のため検証できません。',
      incomplete:'検証未完了。照合できる大会結果がありません。',
      restricted:'大会結果の閲覧権限が必要です。',
      provisional:'暫定値。全員分の結果が揃ったか未確認です。',
      complete:'照合済み。'
    })[verification.status];
    if(snapshot){
      holder.append(element('p','予想確定 '+clock(snapshot.confirmedAt)+' ／ 参加表明取得 '+clock(snapshot.rosterAt)));
      const contents=document.createElement('details');
      contents.dataset.section='snapshot';
      contents.open=expanded.has('snapshot');
      contents.append(element('summary','確定内容'));
      for(const [label,rows] of [['参加表明',snapshot.registered],['選択済み',snapshot.selected],['有効な予想当日枠',snapshot.effective]]){
        if(!rows)continue;
        const list=document.createElement('ul');
        for(const p of rows)list.append(element('li',person(p)+(Object.hasOwn(p,'deckName')?' ／ '+(p.deckName||'デッキ不明'):'')));
        contents.append(element('h4',label+' '+rows.length+'人'),list);
      }
      holder.append(contents);
    }
    if(state.resultCheck && snapshot){
      const review=document.createElement('details'),list=document.createElement('ul');
      review.dataset.section='review';
      review.open=expanded.has('review');
      review.append(element('summary','確認対象の大会結果 '+state.resultCheck.count+'人'),list);
      for(const p of state.resultCheck.roster)list.append(element('li',person(p)));
      holder.append(review);
    }
    if(!['complete','provisional'].includes(verification.status))return;
    const cards=document.createElement('dl');
    cards.className='walk-metrics';
    metrics(cards,[['的中率',pword(verification.hitRate)],['捕捉率',pword(verification.coverage)],
      ['予想参加人数',verification.predicted+'人'],[verification.status==='provisional'?'取得済み人数':'実参加人数',verification.actual+'人'],
      ['人数差（予想 − 結果）',verification.difference+'人']]);
    holder.prepend(cards);
    holder.append(element('p','捕捉率の対象は、予想確定時点の参加表明一覧にいなかった実参加者です。'));
    for(const [label,rows] of [['的中',verification.hits],['予想外の参加表明外参加者',verification.unexpected],
      ...(verification.status==='complete'?[['予想したが不参加',verification.absent]]:[])]){
      const group=document.createElement('details'),list=document.createElement('ul');
      group.dataset.section=label;
      group.open=expanded.has(label);
      group.append(element('summary',label+' '+rows.length+'人'),list);
      list.append(...rows.map(p=>element('li',person(p))));
      holder.append(group);
    }
  }
  function publish(){
    for(const button of modes)button.setAttribute('aria-pressed',String(button.value===displayMode));
    window.renderWalkInMode?.(state&&key?{key,state,mode:displayMode}:null);
  }
  function renderState(){
    content.hidden=false;
    const weekday='日月火水木金土'[new Date(state.eventDate+'T00:00:00Z').getUTCDay()];
    $('walk-in-event').textContent=[state.eventName||eventName,state.eventDate+'（'+weekday+'）'].filter(Boolean).join(' ／ ');
    $('walk-in-event-key').textContent='店舗ID '+key.shopId+' ／ 大会ID '+key.eventId+' ／ 開催回 '+key.seq;
    $('walk-in-roster-status').textContent='参加表明の最終正常取得 '+clock(state.rosterAt)+
      (state.updatedAt?' ／ 選択の最終保存 '+clock(state.updatedAt):' ／ 選択の保存履歴なし');
    for(const button of modes)button.disabled=!state.registered&&button.value!=='walk';
    if(!state.registered)displayMode='walk';
    const count=state.registered?.length;
    metrics($('walk-in-counts'),[
      ...(count==null?[]:[['参加表明者',count+'人']]),['有効な予想当日枠',state.walk.length+'人'],
      ...(count==null?[]:[['合計予想人数',(count+state.walk.length)+'人']])
    ]);
    renderChoices();showVerification();publish();
  }
  async function load(keepDraft=true) {
    const scope=epoch, serial=++request;
    try{
      const data=await api('/api/walk-in?'+query(key));
      if(scope!==epoch||serial!==request)return;
      state=data;
      if(!keepDraft||!dirty){
        setDirty(false);editVersion=data.version;
        choices=new Map(data.selected.map(p=>[p.id,p]));
        if(!activeFilters)setFilters(data.filters);
      }
      status.textContent=dirty&&editVersion!==data.version?'別の利用者が更新しました。「保存済み予想を表示」で選択を読み直してください。':'';
      renderState();
      await loadCandidates(activeFilters?page:1,Boolean(activeFilters));
    }catch(error){if(scope===epoch&&serial===request)status.textContent=error.message;}
  }
  async function loadCandidates(target=1, reuse=false){
    if(!key||!state)return;
    const scope=epoch,serial=++filterRequest;
    if(!reuse)activeFilters=captureFilters();
    try{
      const data=await api('/api/walk-in/candidates?'+query({...key,...activeFilters,page:target}));
      if(scope!==epoch||serial!==filterRequest)return;
      page=data.page;
      if(page>1&&!data.candidates.length){await loadCandidates(1,true);return;}
      candidates.replaceChildren();
      const {weekday,weekdayCount,startDate,endDate}=data.filters;
      $('walk-in-candidate-status').textContent='候補 '+data.total+'人 ／ '+startDate+'〜'+endDate+' ／ '+
        '日月火水木金土'[weekday]+'曜日 '+weekdayCount+'回'+(data.total?' ／ '+((page-1)*50+1)+'〜'+((page-1)*50+data.candidates.length)+'人を表示':'');
      for(const p of data.candidates){
        const row=document.createElement('tr');
        if(editing()){
          const cell=element('td',''),label=element('label','');
          cell.className='walk-candidate-choice';
          const check=document.createElement('input');
          check.type='checkbox';check.value=p.id;check.checked=choices.has(p.id);
          check.setAttribute('aria-label',person(p)+' を選択');
          check.onchange=()=>{
            if(busy)return;
            if(check.checked)choices.set(p.id,p);else choices.delete(p.id);
            setDirty(true);renderChoices();
          };
          label.append(check);cell.append(label);row.append(cell);
        }
        for(const [field,value] of [['HN',p.name],['DMP ID',p.id],['参加回数',p.eventCount+'回'],
          ['参加週数',p.weekCount+' / '+weekdayCount+'週'],['最終参加日',p.lastDate],['最新デッキ',p.latestDeck||'不明']]){
          const cell=element('td',value);
          cell.dataset.label=field;
          row.append(cell);
        }
        candidates.append(row);
      }
      if(!data.candidates.length){
        const row=document.createElement('tr'),cell=element('td','該当する選手はいません。');
        cell.colSpan=editing()?7:6;row.append(cell);candidates.append(row);
      }
      $('walk-in-pages').hidden=page===1&&!data.more;
      $('walk-in-prev').disabled=page===1;$('walk-in-next').disabled=!data.more;
    }catch(error){if(scope===epoch&&serial===filterRequest)$('walk-in-candidate-status').textContent=error.message;}
  }
  function allowDiscard(){
    return !busy&&(!dirty||confirm('未保存の選択を破棄しますか？'));
  }
  function resetYear(){
    manualKey=null;yearInput.value='';yearInput.disabled=true;yearInput.required=false;
    $('walk-in-manual-year').hidden=true;
  }
  function clear(){
    epoch++;openRequest++;key=null;state=null;eventName=null;verifiedKey=null;setDirty(false);busy=false;activeFilters=null;page=1;choices.clear();
    displayMode='registered';content.hidden=true;status.textContent=''; candidates.replaceChildren();selected.replaceChildren();resetYear();publish();
  }
  function attach(next){
    if(!window.dmpCan?.('walkIn'))return;
    if(keyString(next)!==keyString(key)){
      if(!allowDiscard())return;
      clear();
    }
    key={year:next.year,shopId:next.shopId,eventId:next.eventId,seq:next.seq};
    eventName=next.eventName||eventName;
    if(next.verified)verifiedKey=key;
    resetYear();
    void load();
  }
  async function openSaved(parsed,explicit=false){
    const serial=++openRequest;
    const value=eventInput.value;
    try{
      let year;
      if(sameTriple(manualKey,parsed))year=Number(yearInput.value);
      else if(sameTriple(verifiedKey,parsed))year=verifiedKey.year;
      else ({year}=await api('/api/walk-in/event?'+query(parsed)));
      if(serial!==openRequest||value!==eventInput.value)return;
      if(!year){
        manualKey=parsed;yearInput.disabled=false;yearInput.required=true;
        $('walk-in-manual-year').hidden=false;
        status.textContent='大会URLから開催年を一意に確認できません。開催年を入力してください。';
        yearInput.focus();
        return;
      }
      const next={...parsed,year};
      if(explicit&&dirty&&keyString(next)===keyString(key)){
        if(!allowDiscard())return;
        busy=true;actionAvailability();
        try{await load(false);}
        finally{busy=false;actionAvailability();}
        return;
      }
      attach(next);
    }catch(error){if(serial===openRequest)status.textContent=error.message;}
  }
  async function mutate(path,method,body){
    if(busy||!matchesInput())return;
    const scope=epoch;
    busy=true;actionAvailability();
    try {
      await api(path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify({...key,...body})});
      if(scope!==epoch)return;
      setDirty(false);
      await load(false);
    }catch(error){if(scope===epoch)status.textContent=error.message;}
    finally{if(scope===epoch){busy=false;actionAvailability();}}
  }
  document.addEventListener('dmp-workspace-ready',()=>{panel.hidden=!window.dmpCan?.('walkIn');});
  window.walkInPrediction={
    attach, clear, allowDiscard, openSaved,
    prepare(next){
      if(busy)return false;
      openRequest++;resetYear();
      if(key&&(!sameTriple(key,next)||(next.year&&next.year!==key.year))){
        if(!allowDiscard())return false;
        clear();
      }
      return true;
    },
    reload(){if(key&&!busy)void load();},
    mode(){return displayMode;}
  };
  eventInput.addEventListener('input',()=>{openRequest++;resetYear();updateWarning();actionAvailability();});
  openForm.addEventListener('submit',event=>{
    event.preventDefault();
    if(busy)return;
    try{void openSaved(resultEventKey(eventInput.value.trim()),true);}
    catch(error){status.textContent=error.message;}
  });
  mode.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(button&&!button.disabled){displayMode=button.value;publish();}
  });
  form.elements.period.addEventListener('change',showDates);
  form.addEventListener('submit',event=>{event.preventDefault();void loadCandidates(1);});
  $('walk-in-prev').onclick=()=>void loadCandidates(page-1,true);
  $('walk-in-next').onclick=()=>void loadCandidates(page+1,true);
  save.onclick=()=>void mutate('/api/walk-in','PUT',{version:editVersion,filters:captureFilters(),selectedIds:[...choices.keys()]});
  confirmButton.onclick=()=>{
    if(confirm('保存済みの選択と最終正常取得の参加表明者を確定しますか？')){
      void mutate('/api/walk-in/confirm','POST',{version:state.version,rosterRevision:state.rosterRevision});
    }
  };
  verifyButton.onclick=()=>{
    if(confirm('取得した '+state.resultCheck.count+' 人が、全員分の大会結果であることを確認しましたか？')){
      void mutate('/api/walk-in/verify-result','POST',{confirmed:true,resultRevision:state.resultCheck.revision});
    }
  };
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&key&&!busy)void load();});
})();
