let predictionParticipants = [];
let predictionDecks = [];
let participantEvent = null;
let dmpPredictionParticipants = [];
let checkinSnapshots = new Map();
let participantGeneration = 0;
function currentPredictionTargets(){
  const preview=globalThis.walkInDisplay;
  if(preview){
    const e=preview.state.registered||[];
    const w=preview.state.walk.map(p=>({...p,walkIn:true,readOnlyPrediction:true}));
    const current=participantEvent&&String(participantEvent.year)===String(preview.key.year)&&
      ['shopId','eventId','seq'].every(field=>participantEvent[field]===preview.key[field]);
    const byId=new Map(current?dmpPredictionParticipants.map(p=>[String(p.id).trim().replace(/^0+/,''),p]):[]);
    const rows=e.map(p=>byId.get(p.id)||{...p,readOnlyPrediction:true});
    return preview.mode==='walk'?w:preview.mode==='combined'?[...rows,...w]:rows;
  }
  return predictionTargets(predictionParticipants, document.getElementById('checkin-confirmed-only')?.checked || false);
}
function renderCheckinCounts(){
 const targets=currentPredictionTargets();
 const count=document.getElementById('participant-count');
 if(globalThis.walkInDisplay){
   const {state}=globalThis.walkInDisplay;
   const registered=state.registered?.length;
   if(count)count.textContent=(registered==null?'':'参加表明 '+registered+'人 ／ ')+
     '有効な予想当日枠 '+state.walk.length+'人 ／ '+(registered==null?'':'合計 '+(registered+state.walk.length)+'人 ／ ')+'表示・集計 '+targets.length+'人';
   return;
 }
 if(count)count.textContent=`表示・集計対象：${targets.length}人（全参加者：${predictionParticipants.length}人）`;
 const node=document.getElementById('checkin-counts');
 if(node)node.textContent=`DMP参加表明者：${dmpPredictionParticipants.length}人 ／ 当日枠：${predictionParticipants.filter(p=>p.dayOf).length}人 ／ 参加確定者：${predictionParticipants.filter(p=>p.confirmed===true).length}人 ／ 参加未確定・未確認者：${predictionParticipants.filter(p=>p.confirmed!==true).length}人 ／ 母数予想対象：${currentPredictionTargets().length}人`;
}


function renderPredictionSummary() {
  renderCheckinCounts();
  if (globalThis.dmpCan?.('prediction')===false) return;
  const visibleDecks=globalThis.walkInDisplay?.state.decks||predictionDecks;
  const summary = buildPredictionSummary(currentPredictionTargets(), visibleDecks);
  renderDeckPieChart(document.getElementById('prediction-summary-pie'),
    summary.decks.map(deck=>deck.unknown?{...deck,deckName:'予想不明'}:{...deck,image_url:visibleDecks.find(master=>master.name===deck.deckName)?.image_url}),{total:summary.participantCount});
  const status = document.getElementById("prediction-summary-status");
  const list = document.getElementById("prediction-summary-list");
  list.replaceChildren();
  status.replaceChildren();
  status.className = "summary-metrics";
  for (const [label, value] of [["予想対象者", summary.participantCount + "人"],
    ["予想済み", summary.predictedCount + "人"], ["不明", summary.unknownCount + "人"],
    ["予想カバー率", summary.coverage + "%"]]) {
    const metric = document.createElement("div");
    const title = document.createElement("span"); title.textContent = label;
    const number = document.createElement("strong"); number.textContent = value;
    metric.appendChild(title); metric.appendChild(number); status.appendChild(metric);
  }
  for (const deck of summary.decks) {
    const row = document.createElement("tr");
    for (const value of [deck.deckName, deck.count + "人", deck.percentage + "%"]) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.appendChild(cell);
    }
    list.appendChild(row);
  }
}

function createPredictionCell(participant, decks, event, onPredictionChanged = () => {}) {
  const cell = document.createElement("td");
  cell.className = "prediction-cell";
  cell.addEventListener("click", event => event.stopPropagation());
  let prediction = participant.prediction;
  const label = document.createElement("div");
  const select = createDeckSelect(decks, {format:event.format});
  select.setAttribute("aria-label", participant.name + "の手動予想デッキ");
  select.children[0].textContent = '不明';
  const save = document.createElement("button");
  save.textContent = "手動で保存";
  const reset = document.createElement("button");
  reset.textContent = "自動予想に戻す";
  const status = document.createElement("small");
  status.setAttribute("role", "status");
  const render = () => {
    label.textContent = (prediction.finalDeckName || "不明") +
      (prediction.source === "manual" ? "（手動）" : prediction.autoStatus === "unavailable" ? "（履歴取得失敗）" : "（自動）");
    label.dataset.source = prediction.source === "manual" ? "手動" : "自動";
    label.title = label.textContent;
    const current = prediction.hasManualPrediction ? prediction.manualDeckId : decks.find(d => d.name === prediction.autoDeckName)?.id;
    select.setSavedDeck(current, prediction.finalDeckName);
    reset.disabled = !prediction.hasManualPrediction;
  };
  const update = async mode => {
    select.disabled = save.disabled = reset.disabled = true;
    status.textContent = "保存中...";
    try {
      const response = await fetch(participant.id == null ? "/api/checkin-prediction" : "/api/event-deck-prediction", {
        method: "PUT", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({...event, dmpId: participant.id == null ? undefined : String(participant.id), externalKey:participant.externalKey, mode,
          deckId: select.value ? Number(select.value) : null})
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "保存できませんでした。");
      prediction = {...prediction,
        hasManualPrediction: data.hasManualPrediction,
        manualDeckId: data.manualDeckId, manualDeckName: data.manualDeckName,
        finalDeckName: data.hasManualPrediction ? data.manualDeckName : prediction.autoDeckName,
        source: data.hasManualPrediction ? "manual" : prediction.autoDeckName ? "auto" : "unknown"};
      participant.prediction = prediction;
      onPredictionChanged();
      globalThis.walkInPrediction?.reload();
      render();
      status.textContent = mode === "auto" ? "自動予想に戻しました。" : "保存しました。";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      select.disabled = save.disabled = false;
      reset.disabled = !prediction.hasManualPrediction;
    }
  };
  save.addEventListener("click", () => update("manual"));
  reset.addEventListener("click", () => update("auto"));
  cell.append(label);
  if (!participant.readOnlyPrediction && globalThis.dmpCan?.('prediction',true) !== false) {
    reset.className='auth-admin';
    cell.append(select, save, reset, status);
  }
  render();
  return cell;
}

console.log(
  "新しいscript.jsが読み込まれています"
);


// ========================================
// メニュー・ページ取得
// ========================================

const menuParticipants =
  document.getElementById(
    "menu-participants"
  );

const menuResults =
  document.getElementById(
    "menu-results"
  );

const menuEvents =
  document.getElementById(
    "menu-events"
  );

const menuPlayers =
  document.getElementById(
    "menu-players"
  );

  const menuDecks =
  document.getElementById(
    "menu-decks"
  );


const pageParticipants =
  document.getElementById(
    "page-participants"
  );

const pageResults =
  document.getElementById(
    "page-results"
  );

const pageEvents =
  document.getElementById(
    "page-events"
  );

const pageEventDetail =
  document.getElementById(
    "page-event-detail"
  );

const pagePlayers =
  document.getElementById(
    "page-players"
  );

const pagePlayerDetail =
  document.getElementById(
    "page-player-detail"
  );

  const pageDecks =
  document.getElementById(
    "page-decks"
  );

// ========================================
// 全ページを非表示
// ========================================

function hideAllPages() {
  const analysis = document.getElementById("page-winrate");
  if (analysis) analysis.style.display = "none";
  document.getElementById("page-rps").style.display = "none";
  document.getElementById("page-deck-memo").style.display = "none";

  pageParticipants.style.display =
    "none";

  pageResults.style.display =
    "none";

  pageEvents.style.display =
    "none";

  pageEventDetail.style.display =
    "none";

  pagePlayers.style.display =
    "none";

  pagePlayerDetail.style.display =
    "none";

    pageDecks.style.display =
  "none";
}


// ========================================
// 全メニューのactiveを解除
// ========================================

function clearActiveMenus() {
  document.getElementById("menu-winrate")?.classList.remove("active");
  document.getElementById("menu-rps").classList.remove("active");
  document.getElementById("menu-deck-memo").classList.remove("active");

  menuParticipants.classList.remove(
    "active"
  );

  menuResults.classList.remove(
    "active"
  );

  menuEvents.classList.remove(
    "active"
  );

  menuPlayers.classList.remove(
    "active"
  );
  menuDecks.classList.remove(
  "active"
);
}


// ========================================
// 参加表明
// ========================================

menuParticipants.addEventListener(
  "click",
  () => {

    hideAllPages();
    clearActiveMenus();

    pageParticipants.style.display =
      "block";

    menuParticipants.classList.add(
      "active"
    );
  }
);


// ========================================
// 大会結果
// ========================================

menuResults.addEventListener(
  "click",
  () => {

    hideAllPages();
    clearActiveMenus();

    pageResults.style.display =
      "block";

    menuResults.classList.add(
      "active"
    );
  }
);


// ========================================
// 大会一覧
// ========================================

menuEvents.addEventListener(
  "click",
  async () => {

    hideAllPages();
    clearActiveMenus();

    pageEvents.style.display =
      "block";

    menuEvents.classList.add(
      "active"
    );

    await loadEvents();
  }
);


// ========================================
// プレイヤー
// ========================================

menuPlayers.addEventListener(
  "click",
  () => {

    hideAllPages();
    clearActiveMenus();

    pagePlayers.style.display =
      "block";

    menuPlayers.classList.add(
      "active"
    );
  }
);

// ========================================
// デッキ管理ページ
// ========================================

menuDecks.addEventListener(
  "click",
  () => {

    hideAllPages();
    clearActiveMenus();

    pageDecks.style.display =
      "block";

    menuDecks.classList.add(
      "active"
    );

    loadDecks();
  }
);


// ========================================
// 参加表明者取得
// ========================================

const button =
  document.getElementById(
    "get-event"
  );


button.addEventListener(
  "click",
  async () => {

    const input =
      document.getElementById(
        "event-url"
      ).value.trim();


    try {

      const url =
        new URL(input);


      const shopId =
        url.searchParams.get(
          "ShopID"
        );

      const eventId =
        url.searchParams.get(
          "EventID"
        );

      const seq =
        url.searchParams.get(
          "Seq"
        );


      if (
        !shopId ||
        !eventId ||
        !seq
      ) {

        alert(
          "ShopID、EventID、またはSeqを取得できませんでした。"
        );

        return;
      }


      if(globalThis.walkInPrediction?.prepare({shopId,eventId,seq})===false)return;
      const loadGeneration=++participantGeneration;
      button.disabled = true;
      button.textContent = "参加者取得中…";
      document.getElementById("participant-load-status").textContent = "参加者を取得しています…";

      // --------------------------
      // 参加者取得
      // --------------------------

      const response =
        await fetch(
          "/api/participants" + (globalThis.dmpCan?.("participants")===false?"?purpose=prediction":""),
          {
            method:
              "POST",

            headers: {
              "Content-Type":
                "application/json"
            },

            body:
              JSON.stringify({
                shopId:
                  shopId,

                eventId:
                  eventId,

                seq:
                  seq
              })
          }
        );


      const data =
        await response.json();


      if (!response.ok) {

        throw new Error(
          data.detail ||
          data.error ||
          "参加者データを取得できませんでした。"
        );
      }


      if(loadGeneration!==participantGeneration)return;
      if(document.getElementById('event-url').value.trim()!==input){
        document.getElementById('participant-load-status').textContent='大会URLが変更されました。表示する大会を再取得してください。';
        return;
      }
      const year=data.eventDate?Number(data.eventDate.slice(0,4)):null;
      if(year&&globalThis.walkInPrediction?.prepare({year,shopId,eventId,seq})===false){
        document.getElementById("participant-load-status").textContent = "表示中の大会を維持しました。";
        return;
      }

      // --------------------------
      // 参加者一覧表示
      // --------------------------

      const list =
        document.getElementById(
          "participant-list"
        );


      list.innerHTML =
        "";


      document.getElementById("participant-format").textContent = "大会フォーマット：" + (DECK_FORMAT_LABELS[data.format] || "不明");
      participantGeneration++;
      participantEvent={shopId,eventId,seq,format:data.format,year:data.eventDate?.slice(0,4)};
      if(globalThis.dmpCan?.('walkIn') && year){
        globalThis.walkInPrediction?.attach({year,shopId,eventId,seq,eventName:data.eventName,verified:true});
      } else if(globalThis.dmpCan?.('walkIn')) {
        void globalThis.walkInPrediction?.openSaved({shopId,eventId,seq});
      }
      dmpPredictionParticipants=[...new Map(data.participants.map(p=>[String(p.id),{...p,id:String(p.id),dayOf:false}])).values()];
      checkinSnapshots.clear();
      predictionParticipants = dmpPredictionParticipants;
      predictionDecks = data.decks;
      renderPredictionSummary();


      renderParticipantRows(data);

      document.getElementById("participant-load-status").textContent = "参加者を取得しました。" + (data.recentDecksMessage || '');
    } catch (error) {
      globalThis.walkInPrediction?.reload();
      document.getElementById("participant-load-status").textContent = "取得に失敗しました。" + error.message;

      console.error(
        error
      );


      alert(
        "参加者ページを取得できませんでした。\n" +
        error.message
      );
    } finally {
      button.disabled = false;
      button.textContent = "参加者を取得";
    }
  }
);


// ========================================
// 参加表明リセット
// ========================================

const resetButton =
  document.getElementById(
    "reset"
  );


resetButton.addEventListener(
  "click",
  () => {
    if(globalThis.walkInPrediction?.allowDiscard()===false)return;
    document.getElementById("participant-load-status").textContent = "";
    participantGeneration++;
    participantEvent=null;
    globalThis.walkInPrediction?.clear();
    dmpPredictionParticipants=[];
    checkinSnapshots.clear();
    document.getElementById('checkin-load-status').textContent='';
    predictionParticipants = [];
    predictionDecks = [];
    document.getElementById("participant-format").textContent = "大会フォーマット：不明";
    renderPredictionSummary();


    document.getElementById(
      "event-url"
    ).value =
      "";


    document.getElementById(
      "shop-id"
    ).textContent =
      "-";


    document.getElementById(
      "event-id"
    ).textContent =
      "-";


    document.getElementById(
      "seq"
    ).textContent =
      "-";


    const participantUrl =
      document.getElementById(
        "participant-url"
      );


    participantUrl.href =
      "#";

    participantUrl.textContent =
      "-";


    document.getElementById(
      "participant-list"
    ).innerHTML =
      "";


    document.getElementById(
      "participant-count"
    ).textContent =
      "表示・集計対象：0人（全参加者：0人）";
  }
);


// ========================================
// 大会結果取得
// ========================================

const resultButton =
  document.getElementById(
    "get-result"
  );


resultButton.addEventListener(
  "click",
  async () => {

    const input =
      document.getElementById(
        "result-url"
      ).value.trim();


    if (!input) {

      alert(
        "大会詳細URLを入力してください。"
      );

      return;
    }


    void setMemoImportTarget(null);

    try {

      resultButton.disabled =
        true;

      resultButton.textContent =
        globalThis.dmpCan?.("results")===false ? "使用デッキ取得中..." : "大会結果取得中...";


      // --------------------------
      // 大会詳細URLをサーバーへ送信
      // --------------------------

      const historyOnly=globalThis.dmpCan?.('results')===false;
      const data = historyOnly ? await fetchHistoryView(input) : await fetchResultsView(input);
      globalThis.walkInPrediction?.reload();

      document.getElementById("result-event-name").textContent = data.eventName || "大会名未取得";
      document.getElementById("result-event-date").textContent = data.eventDate || "開催日未取得";


      // --------------------------
      // 大会情報表示
      // --------------------------

      document.getElementById(
        "result-year"
      ).textContent =
        data.year;


      document.getElementById(
        "result-shop-id"
      ).textContent =
        data.shopId;


      document.getElementById(
        "result-event-id"
      ).textContent =
        data.eventId;


      document.getElementById(
        "result-held"
      ).textContent =
        data.held;


      // --------------------------
      // 保存済みデッキ取得
      // --------------------------

      const deckResponse =
        historyOnly || globalThis.dmpCan?.('history') === false ? null : await fetch(
          "/api/deck-history" +
          "?shopId=" +
          encodeURIComponent(
            data.shopId
          ) +
          "&eventId=" +
          encodeURIComponent(
            data.eventId
          ) +
          "&seq=" +
          encodeURIComponent(
            data.held
          )
        );


      const deckData =
        deckResponse ? await deckResponse.json() : {decks:[]};


      if (deckResponse && !deckResponse.ok) {

        throw new Error(
          deckData.detail ||
          deckData.error ||
          "保存済みデッキを取得できませんでした。"
        );
      }


      // --------------------------
      // DMP IDごとに保存済みデッキ整理
      // --------------------------

      const masterResponse = globalThis.dmpCan?.("history") === false ? null : await fetch("/api/decks?sort=usage", {cache:"no-store"});
      const masterData = masterResponse ? await masterResponse.json() : {decks:[]};
      if (masterResponse && !masterResponse.ok) throw new Error(masterData.error || "デッキ一覧を取得できませんでした。");

      data.deckCatalog = masterData.decks;
      const savedDecks = {};


      deckData.decks.forEach(
        (deck) => {

          const dmpId =
            String(
              deck.dmp_id
            );


          if (
            !savedDecks[
              dmpId
            ]
          ) {

            savedDecks[
              dmpId
            ] =
              deck.deck_name;
          }
        }
      );


      // --------------------------
      // 結果一覧
      // --------------------------

      const list =
        document.getElementById(
          "result-list"
        );


      list.innerHTML =
        "";


      const resultDeckInputs = new Map();

      data.participants.forEach(
        (participant) => {

          const row =
            document.createElement(
              "tr"
            );


          // 順位
          const rankCell =
            document.createElement(
              "td"
            );

          rankCell.className = "auth-results";
          rankCell.textContent =
            participant.rank ??
            "-";


          // DMP ID
          const idCell =
            document.createElement(
              "td"
            );

          idCell.textContent =
            participant.id ??
            "-";


          // ハンドルネーム
          const nameCell =
            document.createElement(
              "td"
            );

          nameCell.textContent =
            participant.name ??
            "-";


          // デッキ入力
          const deckCell =
            document.createElement(
              "td"
            );


          deckCell.classList.add('auth-history');
          const savedDeck = participant.deckName || savedDecks[String(participant.id)];
          participant.deckName = savedDeck || null;
          const deckInput = createDeckSelect(masterData.decks, {format:data.format, deckName:savedDeck, label:participant.name + "の使用デッキ"});
          deckInput.classList.add('auth-history-edit');
          resultDeckInputs.set(String(participant.id), deckInput);
          const deckNote = document.createElement("small");
          deckNote.textContent = deckInput.unmatchedDeckName
            ? "保存済み：" + deckInput.unmatchedDeckName + "（マスター未登録）。正式デッキを選んで保存するまで履歴は維持されます。" : "保存済み：" + (savedDeck || "未登録");
          deckInput.onSavedDeck = () => {
            participant.deckName = masterData.decks.find(deck => String(deck.id) === deckInput.value)?.name || deckInput.unmatchedDeckName || null;
            participant.deckConflict = Boolean(participant.provisionalDeckName && participant.provisionalDeckName !== participant.deckName);
            if(participant.deckConflict)row.dataset.deckConflict = 'true';
            else delete row.dataset.deckConflict;
            renderResultsDistribution(data);
            deckNote.textContent = deckInput.unmatchedDeckName
              ? "保存済み：" + deckInput.unmatchedDeckName + "（マスター未登録）" : "保存済み：" + (deckInput.value ? deckInput.selectedOptions[0].textContent : "未登録");
            if(participant.deckConflict)deckNote.textContent += ' ／ 仮登録：' + participant.provisionalDeckName + '（差異あり・上書きなし）';
          };
          if(participant.deckConflict)row.dataset.deckConflict = 'true';
          if(participant.deckConflict)deckNote.textContent += " ／ 仮登録：" + participant.provisionalDeckName + "（差異あり・上書きなし）";
          deckCell.appendChild(deckNote);

          deckCell.appendChild(
            deckInput
          );


          // 保存ボタン
          const saveCell =
            document.createElement(
              "td"
            );


          const saveButton =
            document.createElement(
              "button"
            );


          saveButton.textContent =
            "保存";


          saveButton.addEventListener(
            "click",
            async () => {

              const deckId = Number(deckInput.value);
              if (!deckInput.value) {
                alert("デッキを選択してください。未選択では履歴を変更しません。");
                return;
              }
              deckInput.disabled = true;

              saveButton.disabled =
                true;

              saveButton.textContent =
                "保存中...";


              try {

                const saveResponse =
                  await fetch(
                    "/api/deck-history",
                    {
                      method:
                        "POST",

                      headers: {
                        "Content-Type":
                          "application/json"
                      },

                      body:
                        JSON.stringify({
                          dmpId:
                            participant.id,

                          shopId:
                            data.shopId,

                          eventId:
                            data.eventId,

                          seq:
                            data.held,

                          eventDate:
                            data.eventDate,

                          deckId: deckId
                        })
                    }
                  );


                const saveData =
                  await saveResponse.json();


                if (!saveResponse.ok) {

                  throw new Error(
                    saveData.detail ||
                    saveData.error ||
                    "デッキを保存できませんでした。"
                  );
                }


                deckInput.setSavedDeck(deckId, saveData.normalizedDeckName);
                deckNote.textContent = "保存済み：" + saveData.normalizedDeckName;
                participant.deckName = saveData.normalizedDeckName;
                participant.deckConflict = Boolean(participant.provisionalDeckName && participant.provisionalDeckName !== participant.deckName);
                if(participant.deckConflict) {
                  row.dataset.deckConflict = 'true';
                  deckNote.textContent += ' ／ 仮登録：' + participant.provisionalDeckName + '（差異あり・上書きなし）';
                } else delete row.dataset.deckConflict;
                renderResultsDistribution(data);

                saveButton.textContent =
                  "保存済み";


                alert(
                  participant.name +
                  " のデッキを保存しました。\n\n" +
                  saveData.normalizedDeckName +
                  "\n大会開催日：" +
                  data.eventDate
                );


              } catch (error) {

                console.error(
                  error
                );


                alert(
                  "デッキを保存できませんでした。\n" +
                  error.message
                );


                saveButton.disabled =
                  false;

                saveButton.textContent =
                  "保存";
              } finally {
                deckInput.disabled = false;
                saveButton.disabled = false;
              }
            }
          );


          deckInput.addEventListener("change", () => { saveButton.textContent = "保存"; });

          if(data.resultKind === 'provisional' || !participant.id) {
            deckInput.disabled = true; saveButton.disabled = true;
            saveButton.textContent = '仮登録';
            deckNote.textContent += ' ／ 変更は元のデッキメモで行い、再反映してください。';
            idCell.textContent = participant.id || 'DMP ID未対応';
          }
          saveCell.classList.add('auth-history-edit');
          saveCell.appendChild(saveButton);


          row.appendChild(
            rankCell
          );

          row.appendChild(
            idCell
          );

          row.appendChild(
            nameCell
          );

          row.appendChild(
            deckCell
          );

          row.appendChild(
            saveCell
          );


          list.appendChild(
            row
          );
        }
      );


      renderResultsDistribution(data);
      if (!historyOnly && globalThis.dmpCan?.('memoArchives')!==false && globalThis.dmpCan?.('history',true)!==false) {
        void setMemoImportTarget(data.resultKind === "provisional" ? null : {shopId:String(data.shopId),eventId:String(data.eventId),seq:String(data.held)},resultDeckInputs);
      }

      document.getElementById(
        "result-count"
      ).textContent =
        "取得件数：" +
        data.count +
        "人";


      alert(
        (historyOnly ? "使用デッキ記録を取得しました。\n" : "大会結果を取得しました。\n") +
        data.count +
        "人\n\n" +
        "開催日：" +
        data.eventDate
      );


    } catch (error) {

      console.error(
        error
      );


      alert(
        "大会結果を取得できませんでした。\n" +
        error.message
      );


    } finally {

      resultButton.disabled =
        false;

      resultButton.textContent =
        globalThis.dmpCan?.("results")===false ? "記録を表示" : "大会結果を取得";
    }
  }
);


// ========================================
// 大会結果リセット
// ========================================

const resultResetButton =
  document.getElementById(
    "result-reset"
  );


resultResetButton.addEventListener(
  "click",
  () => {
    void setMemoImportTarget(null);


    document.getElementById(
      "result-url"
    ).value =
      "";


    document.getElementById("result-event-name").textContent = "-";
    document.getElementById("result-event-date").textContent = "-";

    document.getElementById(
      "result-year"
    ).textContent =
      "-";


    document.getElementById(
      "result-shop-id"
    ).textContent =
      "-";


    document.getElementById(
      "result-event-id"
    ).textContent =
      "-";


    document.getElementById(
      "result-held"
    ).textContent =
      "-";


    document.getElementById(
      "result-list"
    ).innerHTML =
      "";


    document.getElementById(
      "result-count"
    ).textContent =
      "取得件数：0人";
    document.getElementById('results-distribution').hidden = true;
    document.getElementById('result-kind').textContent = '大会結果';
    document.getElementById('result-source-warning').textContent = '';
  }
);


// ========================================
// 大会一覧
// ========================================

const reloadEventsButton =
  document.getElementById(
    "reload-events"
  );


function initializeAnalysisCloseButtons(){
  for(const [buttonId,panelId,openerId] of [
    ['close-deck-period','deck-period-summary','show-deck-period'],
    ['close-deck-trends','deck-trends','show-deck-trends']
  ]){
    document.getElementById(buttonId).addEventListener('click',()=>{
      document.getElementById(panelId).hidden=true;
      document.getElementById(openerId).focus();
    });
  }
}
initializeAnalysisCloseButtons();
let eventFilters=parseEventFilters({});
let loadedEvents=null;
const eventNameSearch=document.getElementById('events-name-search');
function selectedEvents(){return filterEventsByName(loadedEvents||[],eventNameSearch.value);}
function readEventAnalysisFilters(){
 if(globalThis.dmpCan?.('events')===false) return {...eventFilters,eventName:eventNameSearch.value.trim()};
 if(loadedEvents===null)throw Error('大会一覧の取得完了後に分析を表示してください。');
 return {...eventFilters,eventIds:selectedEvents().map(event=>event.id)};
}
let eventAnalysisTimer=null,pendingTrend=false,pendingPeriod=false,pendingBestFour=false;
function refreshVisibleEventAnalysis(){
 pendingTrend ||= !document.getElementById('deck-trends').hidden;
 pendingPeriod ||= !document.getElementById('deck-period-summary').hidden;
 pendingBestFour ||= !document.getElementById('best-four-summary').hidden;
 if(pendingTrend)deckTrendControls.clear();
 if(pendingPeriod)deckPeriodControls.clear();
 if(pendingBestFour)bestFourControls.clear();
 clearTimeout(eventAnalysisTimer);
 eventAnalysisTimer=setTimeout(()=>{eventAnalysisTimer=null;if(pendingTrend)void deckTrendControls.load();if(pendingPeriod)void deckPeriodControls.load();if(pendingBestFour)void bestFourControls.load();pendingTrend=false;pendingPeriod=false;pendingBestFour=false;},180);
}
const deckTrendControls=createDeckTrendControls(readEventAnalysisFilters);
const deckPeriodControls=createDeckPeriodControls(readEventAnalysisFilters);
const bestFourControls=createBestFourControls(()=>({...readEventAnalysisFilters(),eventName:eventNameSearch.value.trim(),events:selectedEvents()}));
const filterError=document.getElementById('event-filter-error');
function restoreEventFilters(){
 try{eventFilters=parseEventFilters(Object.fromEntries(new URLSearchParams(location.search)));filterError.textContent='';}
 catch(error){eventFilters=parseEventFilters({});filterError.textContent=error.message;}
 document.getElementById('events-start-date').value=eventFilters.startDate;
 document.getElementById('events-end-date').value=eventFilters.endDate;
 document.querySelectorAll('[data-format]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.format===eventFilters.format)));
}
function applyEventFilters(format=eventFilters.format,reset=false){
 if(eventResetControls.busy)return;
 try{
  const next=parseEventFilters({format,startDate:reset?'':document.getElementById('events-start-date').value,endDate:reset?'':document.getElementById('events-end-date').value});
  const url=new URL(location.href);for(const key of ['format','startDate','endDate'])url.searchParams.delete(key);
  new URLSearchParams(eventFilterQuery(next)).forEach((value,key)=>url.searchParams.set(key,value));
  if(reset)eventNameSearch.value='';
  history.pushState(null,'',url);restoreEventFilters();void loadEvents();
 }catch(error){filterError.textContent=error.message;}
}
restoreEventFilters();
document.getElementById('event-filter-form').addEventListener('submit',e=>{e.preventDefault();applyEventFilters();});
document.getElementById('event-period-reset').addEventListener('click',()=>applyEventFilters(eventFilters.format,true));
document.querySelectorAll('[data-format]').forEach(button=>button.addEventListener('click',()=>applyEventFilters(button.dataset.format)));
window.addEventListener('popstate',()=>{if(eventResetControls.busy)return;restoreEventFilters();menuEvents.click();});
const eventResetControls = createEventResetControls(afterReset => loadEvents(afterReset));
let eventsLoadVersion = 0;
let refreshTrendAfterLoad=false,refreshPeriodAfterLoad=false,refreshBestFourAfterLoad=false;
function renderLoadedEvents(){
  if(loadedEvents===null)return;
  const list=document.getElementById('event-list');
  const visible=selectedEvents();
  // Rebuild the deletion controller from visible rows so hidden matches cannot be selected.
  eventResetControls.beginLoad();
  list.replaceChildren();
  document.getElementById('event-count').textContent=eventNameSearch.value.trim()
    ? `表示：${visible.length}件 / 取得済み：${loadedEvents.length}件`
    : `保存大会数：${visible.length}件`;
  if(!visible.length)list.textContent='条件に一致する大会がありません。';
  for(const event of visible)list.appendChild(createEventCard(event,eventResetControls,openEventDetail));
  eventResetControls.endLoad();
}
eventNameSearch.addEventListener('input',()=>{if(!eventResetControls.busy){renderLoadedEvents();refreshVisibleEventAnalysis();}});
for(const id of ['events-start-date','events-end-date'])document.getElementById(id).addEventListener('input',()=>applyEventFilters());
async function loadEvents(afterReset = false) {
  if (eventResetControls.busy && !afterReset) return;
  clearTimeout(eventAnalysisTimer);eventAnalysisTimer=null;
  refreshTrendAfterLoad ||= pendingTrend||!document.getElementById('deck-trends').hidden;pendingTrend=false;
  refreshPeriodAfterLoad ||= pendingPeriod||!document.getElementById('deck-period-summary').hidden;pendingPeriod=false;
  refreshBestFourAfterLoad ||= pendingBestFour||!document.getElementById('best-four-summary').hidden;pendingBestFour=false;
  deckTrendControls.clear();
  deckPeriodControls.clear();
  bestFourControls.clear();
  const version = ++eventsLoadVersion;
  loadedEvents=null;
  eventResetControls.beginLoad();

  const list =
    document.getElementById(
      "event-list"
    );

  const count =
    document.getElementById(
      "event-count"
    );


  list.textContent = '読み込み中...';

  if(globalThis.dmpCan?.('events')===false){
    if(refreshTrendAfterLoad)void deckTrendControls.load();
    if(refreshPeriodAfterLoad)void deckPeriodControls.load();
    if(refreshBestFourAfterLoad)void bestFourControls.load();
    refreshTrendAfterLoad=refreshPeriodAfterLoad=refreshBestFourAfterLoad=false;
    eventResetControls.endLoad();
    return;
  }
  try {

    const response =
      await fetch(
        "/api/events?" + eventFilterQuery(eventFilters)
      );


    const data =
      await response.json();


    if (version !== eventsLoadVersion) return;
    if (!response.ok) {

      throw new Error(
        data.detail ||
        data.error ||
        "大会一覧を取得できませんでした。"
      );
    }


    loadedEvents=data.events || [];
    renderLoadedEvents();
    if(refreshTrendAfterLoad)void deckTrendControls.load();
    if(refreshPeriodAfterLoad)void deckPeriodControls.load();
    if(refreshBestFourAfterLoad)void bestFourControls.load();
    refreshTrendAfterLoad=false;refreshPeriodAfterLoad=false;refreshBestFourAfterLoad=false;

  } catch (error) {
    if (version !== eventsLoadVersion) return;

    console.error(
      error
    );


    count.textContent =
      "保存大会数：-";


    list.textContent = '大会一覧を取得できませんでした。';

    alert(
      "大会一覧を取得できませんでした。\n" +
      error.message
    );
  } finally {
    if (version === eventsLoadVersion) eventResetControls.endLoad();
  }
}


reloadEventsButton.addEventListener(
  "click",
  async () => {

    await loadEvents();
  }
);


// ========================================
// 大会詳細・デッキ母数
// ========================================

const backEventsButton =
  document.getElementById(
    "back-events"
  );


let eventResultsRequest = 0;

async function loadEventResults(event) {
  const request = ++eventResultsRequest;
  const resultStatus = document.getElementById("event-results-status");
  const resultList = document.getElementById("event-results-list");
  resultList.replaceChildren();
  resultStatus.textContent = "読み込み中...";
  const addRow = (list, values) => {
    const row = document.createElement("tr");
    for (const value of values) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.appendChild(cell);
    }
    list.appendChild(row);
    return row;
  };
  try {
    const query = new URLSearchParams({shopId: event.shop_id, eventId: event.event_id, seq: event.seq});
    const response = await fetch("/api/event-results?" + query);
    const data = await response.json();
    if (request !== eventResultsRequest) return;
    if (!response.ok) throw new Error(data.error || "取得に失敗しました。");
    resultStatus.textContent = data.count ? "保存済み：" + data.count + "人。" + (globalThis.dmpCan?.('players')===false?'':'プレイヤーをクリックすると個人ページを表示します。') : "保存済み大会結果がありません。";
    for (const player of data.participants) {
      const row = addRow(resultList, [player.rank == null ? "順位不明" : player.rank + "位", player.id, player.name, player.deckName?.trim() ? player.deckName : "未登録"]);
      row.children[3].classList.add("auth-history");
      if(globalThis.dmpCan?.("players")===false)continue;
      row.className = "event-result-player";
      row.addEventListener("click", () => openPlayerDetail(player.id));
      const button = document.createElement("button");
      button.className = "player-detail-link";
      button.textContent = player.name;
      button.addEventListener("click", event => {
        event.stopPropagation();
        openPlayerDetail(player.id);
      });
      row.children[2].replaceChildren(button);
    }
  } catch (error) {
    if (request !== eventResultsRequest) return;
    resultStatus.textContent = "大会結果を取得できませんでした。" + error.message;
  }
}

let eventSummaryVersion=0;
document.getElementById('prediction-view-list').addEventListener('click',()=>setDeckSummaryView('list','prediction'));
document.getElementById('prediction-view-pie').addEventListener('click',()=>setDeckSummaryView('pie','prediction'));
document.getElementById('deck-view-list').addEventListener('click',()=>setDeckSummaryView('list'));
document.getElementById('deck-view-pie').addEventListener('click',()=>setDeckSummaryView('pie'));
async function openEventDetail(
  event
) {
  const summaryVersion=++eventSummaryVersion;
  setDeckSummaryView('list');
  document.getElementById('deck-summary-pie').textContent='読み込み中...';
  if(globalThis.dmpCan?.("results")!==false)void loadEventResults(event);

  pageParticipants.style.display =
    "none";

  pageResults.style.display =
    "none";

  pageEvents.style.display =
    "none";

  pageEventDetail.style.display =
    "block";


  menuParticipants.classList.remove(
    "active"
  );

  menuResults.classList.remove(
    "active"
  );

  menuEvents.classList.add(
    "active"
  );


  document.getElementById(
    "detail-event-name"
  ).textContent =
    event.event_name ||
    "大会名未取得";


  let dateText =
    "-";


  if (event.event_date) {

    const date =
      new Date(
        event.event_date
      );


    dateText =
      date.toLocaleDateString(
        "ja-JP",
        {
          timeZone:
            "Asia/Tokyo"
        }
      );
  }


  document.getElementById(
    "detail-event-info"
  ).textContent =
    dateText +
    "　参加者" +
    event.participant_count +
    "人";


  const summary =
    document.getElementById(
      "deck-summary"
    );


  const list =
    document.getElementById(
      "deck-summary-list"
    );


  if(globalThis.dmpCan?.('usage')===false)return;
  summary.textContent =
    "読み込み中...";


  list.innerHTML =
    "";


  try {

    const response =
      await fetch(
        "/api/event-deck-summary" +
        "?shopId=" +
        encodeURIComponent(
          event.shop_id
        ) +
        "&eventId=" +
        encodeURIComponent(
          event.event_id
        ) +
        "&seq=" +
        encodeURIComponent(
          event.seq
        )
      );


    const data =
      await response.json();


    if(summaryVersion!==eventSummaryVersion)return;
    if (!response.ok) {

      throw new Error(
        data.detail ||
        data.error ||
        "デッキ母数を取得できませんでした。"
      );
    }


    summary.textContent =
      "参加者：" +
      data.participantCount +
      "人 ／ デッキ入力済み：" +
      data.registeredCount +
      "人 ／ 未入力：" +
      data.unregisteredCount +
      "人";


    const summaryItems=eventSummaryItems(data);
    renderDeckPieChart(document.getElementById('deck-summary-pie'),summaryItems,{total:data.participantCount});

    // ====================================
    // 入力済みデッキ
    // ====================================

    data.decks.forEach(
      (deck) => {

        // --------------------------
        // 母数行
        // --------------------------

        const row =
          document.createElement(
            "tr"
          );


        row.style.cursor =
          "pointer";


        row.title =
          "クリックして使用者を表示";


        const nameCell =
          document.createElement(
            "td"
          );


        nameCell.textContent =
          "▶ " +
          deck.deckName;


        const countCell =
          document.createElement(
            "td"
          );


        countCell.textContent =
          deck.count +
          "人";


        const percentageCell =
          document.createElement(
            "td"
          );


        percentageCell.textContent =
          deck.percentage +
          "%";


        row.appendChild(
          nameCell
        );

        row.appendChild(
          countCell
        );

        row.appendChild(
          percentageCell
        );


        list.appendChild(
          row
        );


        // --------------------------
        // 使用者表示行
        // --------------------------

        const playerRow =
          document.createElement(
            "tr"
          );


        playerRow.style.display =
          "none";


        const playerCell =
          document.createElement(
            "td"
          );


        playerCell.colSpan =
          3;


        // 使用者一覧の箱
        const playerBox =
          document.createElement(
            "div"
          );


        playerBox.style.padding =
          "10px 20px";


        // タイトル
        const title =
          document.createElement(
            "strong"
          );


        title.textContent =
          deck.deckName +
          " 使用者";


        playerBox.appendChild(
          title
        );


        // --------------------------
        // 使用者テーブル
        // --------------------------

        const playerTable =
          document.createElement(
            "table"
          );


        playerTable.style.marginTop =
          "10px";


        const thead =
          document.createElement(
            "thead"
          );


        const headerRow =
          document.createElement(
            "tr"
          );


        const idHeader =
          document.createElement(
            "th"
          );


        idHeader.textContent =
          "DMP ID";


        const nameHeader =
          document.createElement(
            "th"
          );


        nameHeader.textContent =
          "ハンドルネーム";


        headerRow.appendChild(
          idHeader
        );

        headerRow.appendChild(
          nameHeader
        );


        thead.appendChild(
          headerRow
        );


        playerTable.appendChild(
          thead
        );


        const tbody =
          document.createElement(
            "tbody"
          );


        deck.players.forEach(
  (player) => {

    const userRow =
      document.createElement(
        "tr"
      );


    // --------------------------
    // クリックできるようにする
    // --------------------------

    userRow.style.cursor =
      "pointer";

    userRow.title =
      "クリックしてプレイヤー詳細を表示";


    // --------------------------
    // DMP ID
    // --------------------------

    const idCell =
      document.createElement(
        "td"
      );


    idCell.textContent =
      player.dmpId;


    // --------------------------
    // ハンドルネーム
    // --------------------------

    const handleCell =
      document.createElement(
        "td"
      );


    handleCell.textContent =
      player.handleName;


    // --------------------------
    // 個人ページへ移動
    // --------------------------

    if (globalThis.dmpCan?.("players")!==false) userRow.addEventListener(
      "click",
      (event) => {

        event.stopPropagation();

        openPlayerDetail(
          player.dmpId
        );
      }
    );


    userRow.appendChild(
      idCell
    );

    userRow.appendChild(
      handleCell
    );


    tbody.appendChild(
      userRow
    );
  }
);


        playerTable.appendChild(
          tbody
        );


        playerBox.appendChild(
          playerTable
        );


        playerCell.appendChild(
          playerBox
        );


        playerRow.appendChild(
          playerCell
        );


        list.appendChild(
          playerRow
        );


        // --------------------------
        // 開閉処理
        // --------------------------

        let isOpen =
          false;


        row.addEventListener(
          "click",
          () => {

            isOpen =
              !isOpen;


            if (isOpen) {

              playerRow.style.display =
                "table-row";


              nameCell.textContent =
                "▼ " +
                deck.deckName;


            } else {

              playerRow.style.display =
                "none";


              nameCell.textContent =
                "▶ " +
                deck.deckName;
            }
          }
        );
      }
    );


    // ====================================
    // デッキ未入力
    // ====================================

    if (
      data.unregisteredCount > 0
    ) {

      const row =
        document.createElement(
          "tr"
        );


      const nameCell =
        document.createElement(
          "td"
        );


      nameCell.textContent =
        "デッキ未入力";


      const countCell =
        document.createElement(
          "td"
        );


      countCell.textContent =
        data.unregisteredCount +
        "人";


      const percentageCell =
        document.createElement(
          "td"
        );


      const percentage = summaryItems[summaryItems.length-1].percentage;

      percentageCell.textContent =
        percentage +
        "%";


      row.appendChild(
        nameCell
      );

      row.appendChild(
        countCell
      );

      row.appendChild(
        percentageCell
      );


      list.appendChild(
        row
      );
    }


    // ====================================
    // データなし
    // ====================================

    if (
      data.decks.length === 0 &&
      data.unregisteredCount === 0
    ) {

      const row =
        document.createElement(
          "tr"
        );


      const cell =
        document.createElement(
          "td"
        );


      cell.colSpan =
        3;


      cell.textContent =
        "デッキデータはありません。";


      row.appendChild(
        cell
      );


      list.appendChild(
        row
      );
    }


  } catch (error) {
    if(summaryVersion!==eventSummaryVersion)return;
    document.getElementById('deck-summary-pie').textContent='デッキ母数を取得できませんでした。';


    console.error(
      error
    );


    summary.textContent =
      "デッキ母数を取得できませんでした。";


    alert(
      "デッキ母数を取得できませんでした。\n" +
      error.message
    );
  }
}


// ========================================
// 大会一覧へ戻る
// ========================================

backEventsButton.addEventListener(
  "click",
  () => {

    pageParticipants.style.display =
      "none";

    pageResults.style.display =
      "none";

    pageEventDetail.style.display =
      "none";

    pageEvents.style.display =
      "block";


    menuParticipants.classList.remove(
      "active"
    );

    menuResults.classList.remove(
      "active"
    );

    menuEvents.classList.add(
      "active"
    );
  }
);

// ========================================
// プレイヤー検索
// ========================================

const playerSearchButton =
  document.getElementById(
    "player-search-button"
  );

const playerSearchInput =
  document.getElementById(
    "player-search-input"
  );


async function searchPlayers() {

  const query =
    playerSearchInput.value.trim();

  if (!query) {
    alert(
      "DMP IDまたはハンドルネームを入力してください。"
    );

    return;
  }


  const list =
    document.getElementById(
      "player-search-list"
    );

  const count =
    document.getElementById(
      "player-search-count"
    );


  list.innerHTML =
    `
      <tr>
        <td colspan="2">
          検索中...
        </td>
      </tr>
    `;


  try {

    const response =
      await fetch(
        "/api/player-search?includeRpsGuests=1&q=" +
        encodeURIComponent(query)
      );


    const data =
      await response.json();


    if (!response.ok) {

      throw new Error(
        data.detail ||
        data.error ||
        "プレイヤーを検索できませんでした。"
      );
    }


    list.innerHTML =
      "";


    count.textContent =
      "検索結果：" +
      data.count +
      "人";


    if (
      !data.players ||
      data.players.length === 0
    ) {

      list.innerHTML =
        `
          <tr>
            <td colspan="2">
              該当するプレイヤーが見つかりませんでした。
            </td>
          </tr>
        `;

      return;
    }


    data.players.forEach(
      (player) => {

        const row =
          document.createElement(
            "tr"
          );


        row.style.cursor =
          "pointer";

        row.title =
          "クリックしてプレイヤー詳細を表示";


        const idCell =
          document.createElement(
            "td"
          );

        idCell.textContent =
          player.dmp_id || `DMP ID未登録 #${player.guest_id}`;


        const nameCell =
          document.createElement(
            "td"
          );

        nameCell.textContent =
          player.handle_name;


        row.appendChild(
          idCell
        );

        row.appendChild(
          nameCell
        );


        row.addEventListener(
          "click",
          () => {

            openPlayerDetail(
              player.dmp_id, player.guest_id
            );
          }
        );


        list.appendChild(
          row
        );
      }
    );


  } catch (error) {

    console.error(
      error
    );


    list.innerHTML =
      `
        <tr>
          <td colspan="2">
            検索に失敗しました。
          </td>
        </tr>
      `;


    alert(
      "プレイヤーを検索できませんでした。\n" +
      error.message
    );
  }
}


// ========================================
// 検索ボタン
// ========================================

playerSearchButton.addEventListener(
  "click",
  async () => {

    await searchPlayers();
  }
);


// ========================================
// Enterキーでも検索
// ========================================

playerSearchInput.addEventListener(
  "keydown",
  async (event) => {

    if (event.key === "Enter") {

      await searchPlayers();
    }
  }
);

// ========================================
// プレイヤー詳細表示
// ========================================

async function openPlayerDetail(
  dmpId, guestId, rpsOnly = false
) {

  try {

    const response =
      await fetch(
        guestId ? "/api/rps/guests/" + encodeURIComponent(guestId)
          : "/api/player-detail?dmpId=" + encodeURIComponent(dmpId) + (rpsOnly?"&rpsOnly=1":"")
      );


    const data =
      await response.json();


    if (!response.ok) {

      throw new Error(
        data.detail ||
        data.error ||
        "プレイヤー情報を取得できませんでした。"
      );
    }


    // --------------------------
    // ページ切り替え
    // --------------------------

    hideAllPages();
    clearActiveMenus();

    pagePlayerDetail.style.display =
      "block";

    menuPlayers.classList.add(
      "active"
    );


    pagePlayerDetail.dataset.returnPage = rpsOnly ? 'rps' : 'players';
    pagePlayerDetail.classList.toggle('auth-rps-detail',rpsOnly);
    document.getElementById('back-players').textContent=rpsOnly?'じゃんけん記録へ戻る':'検索へ戻る';

    document.getElementById(
      "player-detail-name"
    ).textContent =
      data.player.handleName;


    document.getElementById(
      "player-detail-id"
    ).textContent =
      data.player.dmpId ? "DMP ID：" + data.player.dmpId
        : "DMP ID未登録・記録先 #" + data.player.guestId;


    // --------------------------
    // 使用デッキ集計
    // --------------------------

    renderPlayerInsights(data);

    // --------------------------
    // 大会履歴
    // --------------------------

    const historyList =
      document.getElementById(
        "player-history-list"
      );


    const historyCount =
      document.getElementById(
        "player-history-count"
      );


    historyList.innerHTML =
      "";


    historyCount.textContent =
      "登録済み大会：" +
      data.historyCount +
      "件";


    if (
      !data.history ||
      data.history.length === 0
    ) {

      historyList.innerHTML =
        `
          <tr>
            <td colspan="3">
              大会履歴がありません。
            </td>
          </tr>
        `;

    } else {

      data.history.forEach(
        (history) => {

          const row =
            document.createElement(
              "tr"
            );


          // 開催日
          const dateCell =
            document.createElement(
              "td"
            );


          if (history.eventDate) {

            const date =
              new Date(
                history.eventDate
              );


            dateCell.textContent =
              date.toLocaleDateString(
                "ja-JP"
              );

          } else {

            dateCell.textContent =
              "-";
          }


          // 大会名
          const eventCell =
            document.createElement(
              "td"
            );

          eventCell.textContent =
            history.eventName ||
            "大会名未登録";


          // 使用デッキ
          const deckCell =
            document.createElement(
              "td"
            );

          deckCell.textContent =
            history.deckName;


          row.appendChild(
            dateCell
          );

          row.appendChild(
            eventCell
          );

          row.appendChild(
            deckCell
          );


          historyList.appendChild(
            row
          );
        }
      );
    }


  } catch (error) {

    console.error(
      error
    );


    alert(
      "プレイヤー情報を取得できませんでした。\n" +
      error.message
    );
  }
}


// ========================================
// プレイヤー検索へ戻る
// ========================================

const backPlayersButton =
  document.getElementById(
    "back-players"
  );


backPlayersButton.addEventListener(
  "click",
  () => {

    if (pagePlayerDetail.dataset.returnPage==='rps') {
      document.getElementById('menu-rps').click();
      return;
    }
    hideAllPages();
    clearActiveMenus();

    pagePlayers.style.display =
      "block";

    menuPlayers.classList.add(
      "active"
    );
  }
);

// ========================================
// デッキ一覧を読み込む
// ========================================

let deckManagementFormat = 'original';
let selectedDeckId = null;
let deckSearchQuery = '';
let deckManagementData = {decks:[]};
let deckLoadVersion = 0;
let deckAddFormats;
function initializeDeckFormats() {
  const tabs=document.getElementById('deck-format-tabs');
  for(const [format,label] of [...Object.entries(DECK_FORMAT_LABELS),['all','すべて（所属を編集）']]) {
    const button=document.createElement('button');button.textContent=label;button.type='button';

    button.dataset.deckFormat=format;button.addEventListener('click',()=>{deckManagementFormat=format;selectedDeckId=null;renderDeckManagement();});tabs.appendChild(button);
  }
  document.getElementById('deck-search').addEventListener('input',event=>{deckSearchQuery=event.target.value;renderDeckManagement();});
  document.getElementById('deck-back-to-list').addEventListener('click',()=>{selectedDeckId=null;renderDeckManagement();});
  deckAddFormats=createFormatChoices(['original']);document.getElementById('deck-add-formats').appendChild(deckAddFormats);
}
initializeDeckFormats();
async function loadDecks() {
  const request=++deckLoadVersion;
  try {
    const response =
      await fetch(
        "/api/decks"
      );

    const data =
      await response.json();


    if (!response.ok) {
      throw new Error(
        data.detail ||
        data.error ||
        "デッキ一覧を取得できませんでした。"
      );
    }


    if(request!==deckLoadVersion)return;
    deckManagementData=data;
    if(selectedDeckId!==null&&!data.decks.some(deck=>deck.id===selectedDeckId))selectedDeckId=null;
    renderDeckManagement();
  } catch(error) {
    if(request===deckLoadVersion)alert('デッキ一覧を取得できませんでした。\n'+error.message);
  }
}
function renderDeckManagement() {
  try {
    const data=deckManagementData;
    const editing=selectedDeckId!==null;
    document.getElementById('deck-back-to-list').hidden=!editing;
    document.getElementById('deck-search-area').hidden=editing;
    document.getElementById('deck-add-panel').hidden=editing;
    document.getElementById('deck-management-heading').textContent=editing?'デッキを編集':'登録済みデッキ';
    const deckCount =
      document.getElementById(
        "deck-count"
      );

    const deckList =
      document.getElementById(
        "deck-management-list"
      );


    for(const button of document.getElementById('deck-format-tabs').children) button.setAttribute('aria-pressed',String(button.dataset.deckFormat===deckManagementFormat));
    const query=deckSearchQuery.normalize('NFKC').toLocaleLowerCase().trim();
    const visibleDecks=deckCandidates(data.decks,deckManagementFormat).filter(deck=>deck.name.normalize('NFKC').toLocaleLowerCase().includes(query));
    deckCount.textContent =
      "登録数：" +
      visibleDecks.length;


    deckList.innerHTML = "";
    deckCount.hidden=editing;
    if(!editing){
      if(!visibleDecks.length)deckList.textContent='条件に一致するデッキがありません。';
      for(const deck of visibleDecks){
        const row=document.createElement('button');row.type='button';row.className='deck-management-row';
        const label=document.createElement('span');label.textContent=deck.name;
        const arrow=document.createElement('span');arrow.textContent='›';arrow.setAttribute('aria-hidden','true');
        row.setAttribute('aria-label',deck.name+'を編集');row.append(label,arrow);
        row.addEventListener('click',()=>{selectedDeckId=deck.id;renderDeckManagement();document.getElementById('deck-back-to-list').focus();});
        deckList.appendChild(row);
      }
      return;
    }

    // デッキがまだない場合
    if (
      !data.decks ||
      !data.decks.some(deck=>deck.id===selectedDeckId)
    ) {
      deckList.innerHTML =
        `
          <p>
            登録されているデッキはありません。
          </p>
        `;

      return;
    }


    // ====================================
    // デッキごとに表示
    // ====================================

    data.decks.filter(deck=>deck.id===selectedDeckId).forEach(
      (deck) => {

        const deckBox =
          document.createElement(
            "div"
          );


        const formats=createFormatChoices(deck.formats || []);
        const formatSave=document.createElement('button');formatSave.textContent='対応フォーマットを保存';
        formatSave.addEventListener('click',async()=>{
          const selected=formats.selectedFormats();
          if(!selected.length){alert('対応フォーマットを1つ以上選択してください。');return;}
          formatSave.disabled=true;
          try {
            const response=await fetch('/api/decks/'+deck.id+'/formats',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({formats:selected})});
            const result=await response.json();if(!response.ok)throw new Error(result.error);
            await loadDecks();
          }catch(error){alert(error.message);}finally{formatSave.disabled=false;}
        });

        deckBox.style.padding =
          "15px";

        deckBox.style.marginBottom =
          "15px";

        deckBox.style.border =
          "1px solid #ddd";

        deckBox.style.borderRadius =
          "8px";


        // --------------------------
        // 正式名称
        // --------------------------

        const name =
          document.createElement(
            "h3"
          );

        name.textContent =
          deck.name;

        name.style.marginTop =
          "0";

          // --------------------------
// 正式名称編集
// --------------------------

const editArea =
  document.createElement(
    "div"
  );

editArea.className =
  "input-area";

editArea.style.marginBottom =
  "10px";


const editInput =
  document.createElement(
    "input"
  );

editInput.type =
  "text";

editInput.value =
  deck.name;

editInput.placeholder =
  "正式デッキ名";


const editButton =
  document.createElement(
    "button"
  );

editButton.textContent =
  "名前を編集";


editButton.addEventListener(
  "click",
  async () => {

    const newName =
      editInput.value.trim();


    if (!newName) {
      alert(
        "デッキ名を入力してください。"
      );

      return;
    }


    if (newName === deck.name) {
      alert(
        "デッキ名が変更されていません。"
      );

      return;
    }


    try {

      const response =
        await fetch(
          "/api/decks/" +
          deck.id,
          {
            method: "PUT",

            headers: {
              "Content-Type":
                "application/json"
            },

            body:
              JSON.stringify({
                name: newName
              })
          }
        );


      const result =
        await response.json();


      if (!response.ok) {
        throw new Error(
          result.detail ||
          result.error ||
          "デッキ名を編集できませんでした。"
        );
      }


      await loadDecks();


    } catch (error) {

      console.error(
        error
      );

      alert(
        "デッキ名を編集できませんでした。\n" +
        error.message
      );
    }
  }
);


editArea.appendChild(
  editInput
);

editArea.appendChild(
  editButton
);

        // --------------------------
        // 別名表示
        // --------------------------

        const aliasText =
          document.createElement(
            "p"
          );


        if (
          deck.aliases &&
          deck.aliases.length > 0
        ) {
          aliasText.textContent =
            "別名：" +
            deck.aliases.join(
              " / "
            );
        } else {
          aliasText.textContent =
            "別名：なし";
        }


        // --------------------------
        // 別名入力欄
        // --------------------------

        const aliasArea =
          document.createElement(
            "div"
          );

        aliasArea.className =
          "input-area";


        const aliasInput =
          document.createElement(
            "input"
          );

        aliasInput.type =
          "text";

        aliasInput.placeholder =
          "別名を入力";


        const aliasButton =
          document.createElement(
            "button"
          );

        aliasButton.textContent =
          "別名を追加";


        // --------------------------
        // 別名追加
        // --------------------------

        aliasButton.addEventListener(
          "click",
          async () => {

            const alias =
              aliasInput.value.trim();


            if (!alias) {
              alert(
                "別名を入力してください。"
              );

              return;
            }


            try {
              const response =
                await fetch(
                  "/api/deck-aliases",
                  {
                    method: "POST",

                    headers: {
                      "Content-Type":
                        "application/json"
                    },

                    body:
                      JSON.stringify({
                        deckId:
                          deck.id,

                        alias:
                          alias
                      })
                  }
                );


              const result =
                await response.json();


              if (!response.ok) {
                throw new Error(
                  result.detail ||
                  result.error ||
                  "別名を追加できませんでした。"
                );
              }


              aliasInput.value =
                "";


              await loadDecks();


            } catch (error) {
              console.error(
                error
              );

              alert(
                "別名を追加できませんでした。\n" +
                error.message
              );
            }
          }
        );


        aliasArea.appendChild(
          aliasInput
        );

        aliasArea.appendChild(
          aliasButton
        );


        deckBox.appendChild(name);
        if(globalThis.dmpCan?.('decks',true)!==false)deckBox.append(formats,formatSave);
        editArea.classList?.add('auth-decks-edit');
        aliasArea.classList?.add('auth-decks-edit');
        deckBox.appendChild(editArea);
        deckBox.appendChild(aliasText);
        deckBox.appendChild(aliasArea);

        const mergeArea = document.createElement("div");
        mergeArea.className = "deck-merge-area";
        const mergeLabel = document.createElement("label");
        mergeLabel.textContent = "「" + deck.name + "」の統合先";
        const mergeSelect = document.createElement("select");
        mergeSelect.id = "merge-target-" + deck.id;
        mergeLabel.htmlFor = mergeSelect.id;
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "統合先を選択してください";
        mergeSelect.appendChild(placeholder);
        data.decks.filter(candidate => candidate.id !== deck.id)
          .sort((a, b) => b.usage_count - a.usage_count).forEach(candidate => {
          const option = document.createElement("option");
          option.value = String(candidate.id);
          option.textContent = candidate.name;
          mergeSelect.appendChild(option);
        });
        const mergeButton = document.createElement("button");
        mergeButton.textContent = "このデッキを統合";
        mergeButton.disabled = true;
        mergeSelect.addEventListener("change", () => {
          mergeButton.disabled = !mergeSelect.value;
        });
        mergeButton.addEventListener("click", async () => {
          const target = data.decks.find(candidate => String(candidate.id) === mergeSelect.value);
          if (!target || mergeButton.disabled) return;
          if (!confirm(
            "統合元：「" + deck.name + "」\n統合先：「" + target.name + "」\n\n" +
            "使用履歴と別名を統合先へ移し、統合元のデッキを削除します。\n" +
            "この操作は元に戻せません。統合しますか？"
          )) return;
          mergeButton.disabled = true;
          mergeSelect.disabled = true;
          mergeButton.textContent = "統合中...";
          try {
            const response = await fetch("/api/decks/" + deck.id + "/merge", {
              method: "POST",
              headers: {"Content-Type": "application/json"},
              body: JSON.stringify({targetDeckId: target.id})
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || "デッキを統合できませんでした。");
            alert("統合しました。\n履歴更新：" + result.updatedHistoryCount +
              "件\n別名移動：" + result.movedAliasCount + "件");
            await loadDecks();
          } catch (error) {
            alert("デッキ統合に失敗しました。\n" + error.message);
          } finally {
            mergeButton.disabled = !mergeSelect.value;
            mergeSelect.disabled = false;
            mergeButton.textContent = "このデッキを統合";
          }
        });
        mergeArea.appendChild(mergeLabel);
        mergeArea.appendChild(mergeSelect);
        mergeArea.appendChild(mergeButton);
        if(globalThis.dmpCan?.("decks",true)!==false)deckBox.appendChild(createDeckImageEditor(deck));
        mergeArea.classList?.add("auth-admin");
        deckBox.appendChild(mergeArea);


        deckList.appendChild(
          deckBox
        );
      }
    );


  } catch (error) {
    console.error(
      error
    );

    alert(
      "デッキ一覧を取得できませんでした。\n" +
      error.message
    );
  }
}

// ========================================
// 正式デッキ名を追加
// ========================================

const deckNameInput =
  document.getElementById(
    "deck-name-input"
  );

const deckAddButton =
  document.getElementById(
    "deck-add-button"
  );


async function addDeck() {
  const name =
    deckNameInput.value.trim();


  if (!name) {
    alert(
      "デッキ名を入力してください。"
    );

    return;
  }


  try {
    const response =
      await fetch(
        "/api/decks",
        {
          method: "POST",

          headers: {
            "Content-Type":
              "application/json"
          },

          body:
            JSON.stringify({
              name: name, formats: deckAddFormats.selectedFormats()
            })
        }
      );


    const data =
      await response.json();


    if (!response.ok) {
      throw new Error(
        data.detail ||
        data.error ||
        "デッキを追加できませんでした。"
      );
    }


    // 入力欄を空にする
    deckNameInput.value =
      "";


    // 一覧を更新
    await loadDecks();


  } catch (error) {
    console.error(
      error
    );

    alert(
      "デッキを追加できませんでした。\n" +
      error.message
    );
  }
}


// 追加ボタン
deckAddButton.addEventListener(
  "click",
  addDeck
);


// Enterキーでも追加
deckNameInput.addEventListener(
  "keydown",
  (event) => {

    if (event.key === "Enter") {
      addDeck();
    }
  }
);

if(new URLSearchParams(location.search).has("format")||new URLSearchParams(location.search).has("startDate")||new URLSearchParams(location.search).has("endDate"))menuEvents.click();

globalThis.renderWalkInMode = view=>{
 globalThis.walkInDisplay=view;
 const format=view?view.state.format:participantEvent?.format;
 document.getElementById('participant-format').textContent='大会フォーマット：'+(DECK_FORMAT_LABELS[format]||'不明');
 renderParticipantRows();
 renderPredictionSummary();
};
function renderParticipantRows() {
 const preview=globalThis.walkInDisplay;
 const title=document.getElementById('participant-list-title');
 if(title)title.textContent=preview&&preview.mode!=='registered'?'予想参加者一覧':'参加表明者';
 const event=preview?.key||participantEvent;
 const data={decks:preview?.state.decks||predictionDecks,format:preview?preview.state.format:participantEvent?.format};
 if(!event){document.getElementById('participant-list').replaceChildren();return;}
 const {shopId,eventId,seq}=event;
 for(const [id,value] of [['shop-id',shopId],['event-id',eventId],['seq',seq]]){
   document.getElementById(id).textContent=value;
 }
 const link=document.getElementById('participant-url');
 link.href='https://www.dmp-ranking.com/Deckbuild/Event/EventParticipantsList?'+
   new URLSearchParams({shop:shopId,event:eventId,held:seq,official:'false'});
 link.textContent=link.href;
 const list=document.getElementById('participant-list');
 const displayedParticipants=predictionParticipants;
 list.replaceChildren();
      currentPredictionTargets().forEach(
        (participant) => {

          const row =
            document.createElement(
              "tr"
            );


          const idCell =
            document.createElement(
              "td"
            );

          idCell.textContent =
            participant.id ?? "DMP ID未確認";


          const nameCell =
            document.createElement(
              "td"
            );

          nameCell.textContent =
            participant.name;


          const deckCell =
            document.createElement(
              "td"
            );


          deckCell.classList.add("auth-history");
          if (participant.id == null) {
            deckCell.textContent = "DMP ID未確認のため履歴照合なし";
          } else if (participant.prediction?.autoStatus === "unavailable") {
            deckCell.textContent = "履歴取得失敗";
          } else if (!participant.recentDecks?.length) {
            deckCell.textContent = participant.id == null ? "DMP ID未確認のため履歴照合なし" : "履歴なし";
          } else {
            const histories = document.createElement("ul");
            histories.className = "recent-decks";
            for (const history of participant.recentDecks) {
              const item = document.createElement("li");
              const date = document.createElement("small");
              date.textContent = history.eventDate;
              item.appendChild(document.createTextNode(history.deckName));
              item.appendChild(date);
              item.title = history.eventName || "大会名未登録";
              histories.appendChild(item);
            }
            deckCell.appendChild(histories);
          }
          const playerButton = document.createElement("button");
          playerButton.className = "player-detail-link";
          playerButton.textContent = participant.name;
          playerButton.addEventListener("click", event => {
            event.stopPropagation();
            openPlayerDetail(participant.id);
          });
          if(participant.id != null && globalThis.dmpCan?.("players")!==false) nameCell.replaceChildren(playerButton);
          const badge=document.createElement('small');
          if(preview&&preview.mode!=='registered')badge.className=participant.walkIn?'walk-badge walk-badge-predicted':'walk-badge';
          badge.textContent=participant.walkIn?' 予想当日枠': globalThis.dmpCan ? ' DMP参加表明' :
            (participant.dayOf?' 当日枠':' DMP参加表明')+(participant.confirmed===true?'・参加確定':participant.confirmed===false?'・参加未確定':'・参加状態未確認');
          nameCell.appendChild(badge);
          row.className = "event-result-player";
          if(participant.id != null && globalThis.dmpCan?.("players")!==false) row.addEventListener("click", () => openPlayerDetail(participant.id));

          row.appendChild(
            idCell
          );

          row.appendChild(
            nameCell
          );

          row.appendChild(
            deckCell
          );


          if(participant.prediction) row.appendChild(createPredictionCell(participant, data.decks, {shopId, eventId, seq, format:data.format}, () => {
            for(const p of [...dmpPredictionParticipants,...[...checkinSnapshots.values()].flatMap(snapshot=>snapshot.participants)]) {
              if(participant.id != null ? String(p.id)===String(participant.id) : p.externalKey===participant.externalKey) p.prediction=participant.prediction;
            }
            if (predictionParticipants === displayedParticipants) renderPredictionSummary();
          }));

          list.appendChild(
            row
          );
        }
      );

}
document.getElementById('checkin-confirmed-only').addEventListener('change',()=>{renderParticipantRows();renderPredictionSummary();});
document.getElementById('event-url').addEventListener('change',event=>{
 if(globalThis.dmpCan?.('participants')!==false || globalThis.dmpCan?.('prediction')!==false) return;
 const input=event.currentTarget,value=input.value;
 resetButton.click();
 input.value=value;
});
document.getElementById('get-checkins').addEventListener('click',async()=>{
 const status=document.getElementById('checkin-load-status'), trigger=document.getElementById('get-checkins');
 if(!participantEvent && globalThis.dmpCan?.('participants')===false && globalThis.dmpCan?.('prediction')===false) {
  try {participantEvent=resultEventKey(document.getElementById('event-url').value.trim());}
  catch(error){status.textContent=error.message;return;}
 }
 if(!participantEvent){status.textContent='先にDMP参加表明者を取得してください。';return;}
 const generation=participantGeneration;
 trigger.disabled=true;status.textContent='チェックイン参加者を取得しています…';
 try {
  const response=await fetch('/api/checkin-participants',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...participantEvent,sourceUrl:document.getElementById('checkin-url').value.trim()})});
  const data=await response.json();if(!response.ok)throw new Error(data.error||'取得に失敗しました。');
  if(generation!==participantGeneration)return;
  const oldKeys=new Set(predictionParticipants.map(p=>p.id!=null?'dmp:'+p.id:p.externalKey));
  checkinSnapshots.set(data.provider+':'+data.sourceKey,{participants:data.participants,statusParticipants:data.statusParticipants||data.participants});
  predictionParticipants=mergeCheckins(dmpPredictionParticipants,[...checkinSnapshots.values()].flatMap(snapshot=>snapshot.participants),[...checkinSnapshots.values()].flatMap(snapshot=>snapshot.statusParticipants));
  const added=predictionParticipants.filter(p=>!oldKeys.has(p.id!=null?'dmp:'+p.id:p.externalKey)).length;
  if(!predictionDecks.length && data.decks?.length)predictionDecks=data.decks;
  renderParticipantRows({...data,decks:predictionDecks,format:participantEvent.format || data.format});renderPredictionSummary();
  status.textContent=`取得しました。今回追加：${added}人。`+(data.recentDecksMessage||'');
 }catch(error){if(generation===participantGeneration)status.textContent='取得失敗：'+error.message;}
 finally{trigger.disabled=false;}
});
