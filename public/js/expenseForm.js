'use strict';
// 新增支出表單：代墊/分攤 chips、即時匯率提示、自動平均分攤邏輯。
/* ===================== expense chips ===================== */
// 🔧 依需求調整：新增支出時「誰要分攤」不再預設全選所有成員，改成完全空白，
// 由使用者自行勾選要分攤的人。
// 🆕 [個別手動鎖定] 「誰要分攤？」現在套用跟「誰代墊付款？」完全一致的邏輯：
// 只要某一位的金額被使用者手動改過，就只鎖定那一位，剩下還沒被手動改過的人
// 會平均分攤「總金額 - 已手動輸入金額」的差額。不會再因為改了任何一格，
// 就整組停止自動平均；也不會因為新勾選一個人，金額就整包跳到那個人身上。
let participantsDirty = false; // 保留給編輯既有支出時使用：整體凍結自動平均，尊重原始存檔的分攤
// 記錄由使用者親自修改過金額的分攤成員；未列入者由系統平均管理差額。
let participantManualIds = new Set();
// 代墊多人時，記錄由使用者親自修改過金額的成員；未列入者由系統管理差額。
let payerManualIds = new Set();
// 🆕 [成員膠囊重新設計] 統一「勾選/取消勾選一個人」時要連動處理的三件事：
// 原生 checkbox 的 checked 狀態、外層 .chip 的 .checked 樣式 class、
// 金額欄位的 disabled 狀態（取消勾選順便清空金額，避免殘留舊值誤送出）。
// buildChips() 初始渲染、onChipToggle()、toggleAllParticipants()、
// mirrorPayersToParticipants() 都共用這個函式，避免同一段邏輯散落各處。
function setChipChecked(chip, checked){
  const checkbox = chip.querySelector('.chip-checkbox');
  if (checkbox) checkbox.checked = checked;
  chip.classList.toggle('checked', checked);
  const amt = chip.querySelector('.amt');
  if (amt){
    amt.disabled = !checked;
    if (!checked) amt.value = '';
  }
}
// 🆕 [手動標記視覺化] 同步「這格是手動輸入」的視覺標記（.chip.manual），
// 讓使用者一眼分辨哪些金額是自己打的、哪些是系統自動平分算出來的。
// 凡是會新增/刪除 payerManualIds 或 participantManualIds 內容的地方，
// 呼叫完之後都補呼叫這個函式同步畫面，避免每處各自重複判斷邏輯。
function syncManualMarks(prefix){
  const wrap = document.getElementById(prefix==='payer' ? 'payerChips' : 'participantChips');
  if (!wrap) return;
  const manualIds = prefix==='payer' ? payerManualIds : participantManualIds;
  wrap.querySelectorAll('.chip').forEach(chip=>{
    const isManual = manualIds.has(chip.dataset.id);
    chip.classList.toggle('manual', isManual);
    const amt = chip.querySelector('.amt');
    if (amt) amt.title = isManual ? '手動輸入的金額，平均分攤時不會被改掉' : '';
  });
}
// 🆕 更新欄位標題列右側的「已選 N 人」計數（見 index.html 的 .field-head
// / .field-meta）。找不到對應元素時安靜略過，不強制要求每個呼叫端都有
// 這段 UI，之後要不要在某個欄位顯示計數，加不加那個 <span> 都不影響邏輯。
function updateChipFieldMeta(containerOrId){
  const container = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
  if (!container) return;
  const field = container.closest('.field');
  const meta = field && field.querySelector('.field-meta');
  if (!meta) return;
  const checked = [...container.querySelectorAll('.chip.checked')];
  const n = checked.length;
  if (container.id === 'participantChips' && splitMode !== 'custom'){
    const total = parseFloat(document.getElementById('expAmount').value);
    const amts = checked.map(c=>parseFloat(c.querySelector('.amt').value) || 0);
    const even = amts.every(a=>a === amts[0]);
    meta.textContent = splitMode === 'self' ? '只算自己付的錢'
      : `已選 ${n} 人${n && total > 0 ? `，每人${even ? '' : '約'} ${fmtMoney(amts[0])}` : ''}`;
    meta.dataset.state = '';
    return;
  }
  // 即時顯示金額分配是否平衡（取代按下儲存才跳「總和不相符」的錯誤 toast）
  const total = parseFloat(document.getElementById('expAmount').value);
  let status = '', state = '';
  if (n && total > 0 && !(container.id === 'payerChips' && n === 1)){
    const sum = checked.reduce((s, c)=>s + (parseFloat(c.querySelector('.amt').value) || 0), 0);
    const diff = round2(total - sum);
    if (Math.abs(diff) <= 0.01){ status = '，已分完'; state = 'ok'; }
    else { status = diff > 0 ? `，還差 ${fmtMoney(diff)}` : `，超出 ${fmtMoney(-diff)}`; state = 'off'; }
  }
  meta.textContent = `已選 ${n} 人${status}`;
  meta.dataset.state = state;
}
function buildChips(containerId, prefix){
  const container = document.getElementById(containerId);
  if (prefix === 'payer') payerManualIds = new Set();
  if (prefix === 'participant') participantManualIds = new Set(); // 🆕 重建 chips 時重置手動標記
  container.innerHTML = trip.members.map(m=>`
    <div class="chip" data-id="${m.id}">
      <label class="chip-main">
        <input type="checkbox" class="chip-checkbox" ${act('change','onChipToggle',prefix,m.id,'$checked')}>
        <span class="chip-box" aria-hidden="true"></span>
        <span class="chip-label" title="${escapeHtml(m.name)}">${escapeHtml(m.name)}</span>
      </label>
      <span class="amt-row">
        <input type="number" class="amt" inputmode="decimal" step="0.01" min="0"
          aria-label="${escapeHtml(m.name)} 的金額" data-id="${m.id}" disabled
          ${act('input', prefix==='payer' ? 'onPayerAmountInput' : 'onParticipantAmountInput', m.id)}>
      </span>
    </div>`).join('') || '<p class="hint">尚未新增成員，請先到「設定 → 成員與分享」新增。</p>';
  updateChipFieldMeta(container);
  applyChipLayout();
  syncManualMarks(prefix); // 🆕 重建後保險起見清掉舊的手動標記樣式（此時集合已重設為空）
}
function onChipToggle(prefix, id, checked){
  const wrap = document.getElementById(prefix==='payer'?'payerChips':'participantChips');
  const chip = wrap.querySelector(`.chip[data-id="${id}"]`);
  if (!chip) return;
  setChipChecked(chip, checked);
  if (prefix === 'payer'){
    // 取消勾選即移除其手動值身分；目前仍勾選、未手動輸入者會重新平均分攤差額。
    if (!checked) payerManualIds.delete(id);
    rebalancePayerAmounts();
  } else if (prefix === 'participant'){
    // 🆕 分攤成員套用相同規則：取消勾選即移除手動身分；
    // 編輯既有支出時（participantsDirty=true）維持原本「不自動改寫」的保護。
    if (!checked) participantManualIds.delete(id);
    if (!participantsDirty) rebalanceParticipantAmounts();
  }
  syncManualMarks(prefix); // 🆕
  updateChipFieldMeta(wrap);
  renderExpenseHint();
}

// 使用者修改代墊金額後，該人的值不再由系統覆寫；其餘未手動輸入者則平均分攤差額。
function onPayerAmountInput(id){
  payerManualIds.add(id);
  rebalancePayerAmounts();
  syncManualMarks('payer'); // 🆕
  renderExpenseHint();
}

// 🆕 分攤成員版本：使用者修改某人的分攤金額後，只鎖定那一位，
// 其餘還沒手動輸入的成員平均分攤剩餘差額（編輯既有支出時不觸發，保留原始資料）。
function onParticipantAmountInput(id){
  participantManualIds.add(id);
  if (!participantsDirty) rebalanceParticipantAmounts();
  syncManualMarks('participant'); // 🆕
  renderExpenseHint();
}

// 差額平均分配給所有「尚未手動輸入」的代墊人，而不是全部塞給最後一位，
// 避免每次新勾選一位成員，金額就整包跳到那個人身上。
function rebalancePayerAmounts(){
  const wrap = document.getElementById('payerChips');
  const total = parseFloat(document.getElementById('expAmount').value);
  if (!wrap || !(total > 0)) return;

  const payers = [...wrap.querySelectorAll('.chip.checked')];
  if (!payers.length) return;

  // 單一代墊者永遠承接全額；此時不需要保留手動拆分狀態。
  if (payers.length === 1){
    payers[0].querySelector('.amt').value = total;
    return;
  }

  const autoPayers = payers.filter(chip => !payerManualIds.has(chip.dataset.id));
  // 所有付款人都已手動輸入時，尊重使用者的值，不再自動改寫。
  if (!autoPayers.length) return;

  const manualTotal = payers
    .filter(chip => payerManualIds.has(chip.dataset.id))
    .reduce((sum, chip) => sum + (parseFloat(chip.querySelector('.amt').value) || 0), 0);

  const remaining = Math.max(0, round2(total - manualTotal));
  const shares = equalSplit(remaining, autoPayers.map(chip => chip.dataset.id));
  shares.forEach(s => {
    const chip = wrap.querySelector(`.chip[data-id="${s.userId}"]`);
    if (chip) chip.querySelector('.amt').value = s.amount;
  });
}

// 🆕 分攤成員版本：與 rebalancePayerAmounts() 邏輯完全一致。
// 差額只平均分配給還沒被手動輸入過的分攤成員，不會整包跳到某一位身上。
function rebalanceParticipantAmounts(){
  const wrap = document.getElementById('participantChips');
  const total = parseFloat(document.getElementById('expAmount').value);
  if (!wrap || !(total > 0)) return;

  const participants = [...wrap.querySelectorAll('.chip.checked')];
  if (!participants.length) return;

  // 只有一位分攤成員時，該人永遠承擔全額。
  if (participants.length === 1){
    participants[0].querySelector('.amt').value = total;
    return;
  }

  const autoParticipants = participants.filter(chip => !participantManualIds.has(chip.dataset.id));
  // 所有分攤成員都已手動輸入時，尊重使用者的值，不再自動改寫。
  if (!autoParticipants.length) return;

  const manualTotal = participants
    .filter(chip => participantManualIds.has(chip.dataset.id))
    .reduce((sum, chip) => sum + (parseFloat(chip.querySelector('.amt').value) || 0), 0);

  const remaining = Math.max(0, round2(total - manualTotal));
  const shares = equalSplit(remaining, autoParticipants.map(chip => chip.dataset.id));
  shares.forEach(s => {
    const chip = wrap.querySelector(`.chip[data-id="${s.userId}"]`);
    if (chip) chip.querySelector('.amt').value = s.amount;
  });
}
/* ---------- 分攤方式：平均分攤／自訂金額／各付各的 ----------
   equal   所有勾選的人平分，金額不用顯示
   custom  顯示每個人的金額，改過的鎖定、其他人平分差額
   self    各付各的：分攤＝代墊的人和金額，跟著代墊即時更新，不會產生欠款 */
let splitMode = 'equal';
let idsBeforeSelf = null; // 切到「各付各的」之前勾了誰，切回來時還原
function setSplitModeState(mode){
  if (mode !== 'self') idsBeforeSelf = null;
  splitMode = mode;
  document.querySelectorAll('.seg-tab[data-split]').forEach(b=>b.setAttribute('aria-pressed', b.dataset.split === mode ? 'true' : 'false'));
  applyChipLayout();
}
// 金額欄位只在需要時出現：代墊兩個人以上、分攤選「自訂金額」
function applyChipLayout(){
  const payers = document.getElementById('payerChips'), parts = document.getElementById('participantChips');
  payers.classList.toggle('show-amt', payers.querySelectorAll('.chip.checked').length > 1);
  parts.classList.toggle('show-amt', splitMode === 'custom');
  // 平分時金額只給看，不能改
  parts.querySelectorAll('.amt').forEach(i=>{ i.readOnly = splitMode !== 'custom'; i.tabIndex = splitMode === 'custom' ? 0 : -1; });
  parts.hidden = splitMode === 'self';
  const all = document.getElementById('btnAllParticipants');
  const boxes = [...parts.querySelectorAll('.chip')];
  all.hidden = splitMode === 'self' || !boxes.length;
  all.textContent = boxes.length && boxes.every(c=>c.classList.contains('checked')) ? '全部取消' : '全選';
}
function setSplitMode(mode){
  if (mode === splitMode) return;
  const wrap = document.getElementById('participantChips');
  const from = splitMode;
  const checkedIds = () => [...wrap.querySelectorAll('.chip.checked')].map(c=>c.dataset.id);
  const restore = idsBeforeSelf;
  if (from === 'self' && mode === 'equal' && restore){
    wrap.querySelectorAll('.chip').forEach(c=>setChipChecked(c, restore.includes(c.dataset.id)));
  }
  participantsDirty = false;
  // 各付各的 → 自訂：保留目前的金額當起點；其他情況都重新平分
  participantManualIds = new Set(from === 'self' && mode === 'custom' ? checkedIds() : []);
  if (mode === 'self') idsBeforeSelf = checkedIds();
  setSplitModeState(mode);
  renderExpenseHint();
  syncManualMarks('participant');
}
function toggleAllParticipants(){
  const chips = [...document.querySelectorAll('#participantChips .chip')];
  const on = !chips.every(c=>c.classList.contains('checked'));
  chips.forEach(c=>setChipChecked(c, on));
  // 全選＝重新平分：清掉手動金額
  participantsDirty = false;
  participantManualIds = new Set();
  syncManualMarks('participant');
  renderExpenseHint();
}
// 各付各的：把分攤名單和金額同步成代墊的人
function mirrorPayersToParticipants(){
  const payers = new Map(readChipValues('payer').map(p=>[p.userId, p.amount]));
  document.querySelectorAll('#participantChips .chip').forEach(chip=>{
    const on = payers.has(chip.dataset.id);
    setChipChecked(chip, on);
    if (on) chip.querySelector('.amt').value = payers.get(chip.dataset.id);
  });
}
// 既有支出是用哪種方式分的。平分要跟現在的算法一模一樣才算，免得一打開就把存好的金額改掉
function detectSplitMode(exp){
  const known = new Set(trip.members.map(m=>m.id));
  if (![...exp.payers, ...exp.participants].every(p=>known.has(p.userId))) return 'custom';
  const same = (a, b) => a.length === b.length
    && a.every(x=>b.some(y=>y.userId === x.userId && Math.abs(y.amount - x.amount) < 0.005));
  if (same(exp.participants, exp.payers)) return 'self';
  const ids = trip.members.map(m=>m.id).filter(id=>exp.participants.some(p=>p.userId === id));
  return same(exp.participants, equalSplit(exp.amount, ids)) ? 'equal' : 'custom';
}
function readChipValues(prefix){
  const wrap = document.getElementById(prefix==='payer'?'payerChips':'participantChips');
  return [...wrap.querySelectorAll('.chip.checked')].map(c=>({
    userId: c.dataset.id,
    amount: parseFloat(c.querySelector('.amt').value) || 0
  }));
}
let expenseLiveRate = null; // { currency, rate, asOf } - 目前解析出的即時匯率
async function refreshExpenseLiveRate(){
  const currency = document.getElementById('expCurrency').value;
  if (currency === trip.baseCurrency){ expenseLiveRate = null; renderExpenseHint(); return; }
  const result = await fetchLiveRate(currency, trip.baseCurrency);
  // 使用者可能在等待期間又切換了幣別，回來時要確認還是同一個才套用
  if (document.getElementById('expCurrency').value !== currency) return;
  if (result){
    expenseLiveRate = { currency, rate: result.rate, asOf: result.asOf };
    trip.rates[currency] = result.rate; // 順便更新手動匯率表，之後查不到即時匯率時也有個還算新的備援值
  } else {
    expenseLiveRate = null;
  }
  renderExpenseHint();
}
function renderExpenseHint(){
  const amount = parseFloat(document.getElementById('expAmount').value) || 0;
  const currency = document.getElementById('expCurrency').value;
  const customInput = document.getElementById('expAmountInBase');
  const customBase = parseFloat(customInput.value);
  const isForeign = currency !== trip.baseCurrency;
  document.getElementById('expBaseCurrencyLabel').textContent = trip.baseCurrency;
  document.getElementById('expBaseAmountField').hidden = !isForeign;
  let rate, hintHtml;
  if (!isForeign){
    customInput.value = '';
    hintHtml = '';
  } else if (customInput.value.trim() !== ''){
    hintHtml = Number.isFinite(customBase) && customBase > 0
      ? `會用你填的金額：<b>${fmtMoney(customBase, trip.baseCurrency)} ${trip.baseCurrency}</b>`
      : `請輸入大於 0 的金額，或清空這一欄改用匯率換算。`;
  } else if (expenseLiveRate && expenseLiveRate.currency === currency){
    rate = expenseLiveRate.rate;
    const base = round2(amount*rate);
    hintHtml = `約 <b>${fmtMoney(base, trip.baseCurrency)}</b>（1 ${currency} ＝ ${rate} ${trip.baseCurrency}）`;
  } else {
    rate = trip.rates[currency];
    if (rate){
      const base = round2(amount*rate);
      hintHtml = `約 <b>${fmtMoney(base, trip.baseCurrency)}</b>（正在查詢最新匯率…）`;
    } else {
      hintHtml = `正在查詢 ${currency} 的匯率…`;
    }
  }
  document.getElementById('expBaseHint').innerHTML = hintHtml;

  // 代墊者有尚未手動輸入的金額時，將總額差額平均分配給這些人。
  rebalancePayerAmounts();
  if (splitMode === 'self') mirrorPayersToParticipants();
  // 🆕 分攤成員：套用相同規則。編輯既有支出時（participantsDirty=true）
  // 完全不自動改寫，尊重原始存檔的分攤金額；新增支出時則平均分配差額
  // 給所有尚未手動輸入過金額的分攤成員。
  else if (!participantsDirty){
    rebalanceParticipantAmounts();
  }
  updateChipFieldMeta('payerChips');
  updateChipFieldMeta('participantChips');
  applyChipLayout();
  updateExpenseSteps();
}
/* ---------- 三步驟：0 金額、1 誰付、2 誰分 ---------- */
let expenseStep = 0;
// 支出與轉帳表單共用：顯示第 n 步的內容、標示目前步驟
function showFormStep(bodyId, n){
  const body = document.getElementById(bodyId);
  body.querySelectorAll('.exp-pane').forEach(p=>{ p.hidden = Number(p.dataset.pane) !== n; });
  body.querySelectorAll('.exp-step').forEach(b=>{
    if (Number(b.dataset.step) === n) b.setAttribute('aria-current', 'step');
    else b.removeAttribute('aria-current');
  });
}
function setExpenseStep(n){
  expenseStep = n;
  updateExpenseSteps();
}
function updateExpenseSteps(){
  showFormStep('expenseFormBody', expenseStep);
  const amount = parseFloat(document.getElementById('expAmount').value);
  const names = id => {
    const on = [...document.querySelectorAll(`#${id} .chip.checked .chip-label`)].map(x=>x.textContent);
    if (!on.length) return '還沒選';
    if (on.length === trip.members.length && on.length > 2) return `全部 ${on.length} 人`;
    return on.length < 3 ? on.join('、') : `${on[0]}等 ${on.length} 人`;
  };
  document.getElementById('expStepVal0').textContent = amount > 0 ? `${fmtMoneyCompact(amount)} ${document.getElementById('expCurrency').value}` : '還沒填';
  document.getElementById('expStepVal1').textContent = names('payerChips');
  document.getElementById('expStepVal2').textContent = splitMode === 'self' ? '各付各的' : names('participantChips');
  // 新增：前兩步是「下一步」。編輯既有一筆：每一步都能直接儲存
  const last = expenseStep === 2 || !!editingExpenseId;
  document.getElementById('btnNextExpense').hidden = last;
  document.getElementById('btnSaveExpenseSync').hidden = !last;
}
function nextExpenseStep(){
  if (expenseStep === 0){
    if (!(parseFloat(document.getElementById('expAmount').value) > 0)){
      toast('請輸入大於 0 的金額。', 'error');
      document.getElementById('expAmount').focus();
      return;
    }
    const desc = document.getElementById('expDesc');
    if (!desc.value.trim()){
      // 在金額按 Enter：先跳到項目說明；已經在項目說明或按按鈕才提示
      if (document.activeElement !== document.getElementById('expAmount')){
        desc.setAttribute('aria-invalid', 'true');
        toast('請填寫項目說明', 'error');
      }
      desc.focus();
      return;
    }
  }
  if (expenseStep === 1 && !document.querySelector('#payerChips .chip.checked')){
    toast('請至少勾選一位先付錢的人。', 'error');
    return;
  }
  if (expenseStep < 2) setExpenseStep(expenseStep + 1);
  // 「下一步」換成「記下這筆」時，鍵盤焦點跟著走
  const btn = document.getElementById(expenseStep === 2 ? 'btnSaveExpenseSync' : 'btnNextExpense');
  if (!btn.hidden && expenseStep > 0) btn.focus({ preventScroll: true });
}
// 按鍵震動。Android 用 Vibration API；iPhone 沒有，改用切換開關（input switch）時系統給的輕震，
// 只有在點擊當下呼叫才有效，不支援的版本什麼都不會發生
let hapticSwitch = null;
function hapticTap(ms){
  if (navigator.vibrate){ navigator.vibrate(ms); return; }
  if (!matchMedia('(pointer:coarse)').matches || !('switch' in HTMLInputElement.prototype)) return;
  if (!hapticSwitch){
    hapticSwitch = document.createElement('label');
    hapticSwitch.className = 'visually-hidden';
    hapticSwitch.setAttribute('aria-hidden', 'true');
    hapticSwitch.innerHTML = '<input type="checkbox" switch tabindex="-1">';
    hapticSwitch.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;';
    document.body.appendChild(hapticSwitch);
  }
  hapticSwitch.click();
}
// Android：手指一按下就震，不等放開
document.addEventListener('pointerdown', ev => {
  if (ev.pointerType === 'touch' && navigator.vibrate && ev.target.closest('.exp-keys button')) hapticTap(12);
});
// 數字鍵盤。用 input 事件通知，跟實體鍵盤輸入走同一條路
function amountKey(inputId, k){
  const el = document.getElementById(inputId);
  if (!navigator.vibrate) hapticTap(12);
  el.value = k === '⌫' ? el.value.slice(0, -1) : cleanAmountText(el.value + k);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
// 觸控：放開才輸入，按下到放開移動不超過 TAP_SLOP 都算按到（算按下時那顆鍵）。
// 瀏覽器自己的容許距離很小，手指一滑就當成捲動、取消 click，數字就漏掉；所以改看 touchend，
// 它在頁面捲動後照樣會來。鍵盤區照常可以捲頁面，移動超過 TAP_SLOP 就當成捲動、不輸入。
// 之後跟著來的 click 吞掉，免得輸入兩次；滑鼠和鍵盤（Enter／空白鍵）照舊走 click。
{
  const TAP_SLOP = 16; // px
  const touches = new Map(); // touch.identifier → { b, x, y, far }
  let touchAt = 0;
  const padKey = t => t instanceof Element ? t.closest('.exp-keys button[data-click="amountKey"]') : null;
  document.addEventListener('touchstart', ev => {
    for (const t of ev.changedTouches){
      const b = padKey(t.target);
      if (b) touches.set(t.identifier, { b, x: t.clientX, y: t.clientY, far: false });
    }
  }, { passive: true });
  document.addEventListener('touchmove', ev => {
    for (const t of ev.changedTouches){
      const s = touches.get(t.identifier);
      if (s && Math.hypot(t.clientX - s.x, t.clientY - s.y) > TAP_SLOP) s.far = true;
    }
  }, { passive: true });
  document.addEventListener('touchend', ev => {
    for (const t of ev.changedTouches){
      const s = touches.get(t.identifier);
      if (!s) continue;
      touches.delete(t.identifier);
      touchAt = performance.now();
      if (!s.far && s.b.isConnected) runUiAction(s.b, ev, 'amountKey');
    }
  }, { passive: true });
  document.addEventListener('touchcancel', ev => {
    for (const t of ev.changedTouches) touches.delete(t.identifier);
  }, { passive: true });
  document.addEventListener('click', ev => {
    if (ev.detail && padKey(ev.target) && performance.now() - touchAt < 1000){ ev.stopPropagation(); ev.preventDefault(); }
  }, true);
}
// 長按刪除鍵半秒：整個金額清空；放開時的那一下 click 不再多刪
{
  let timer = null, swallow = false;
  const delKey = ev => {
    const b = ev.target.closest && ev.target.closest('.exp-keys button');
    return b && b.textContent === '⌫' ? b : null;
  };
  const stop = () => { clearTimeout(timer); timer = null; };
  document.addEventListener('pointerdown', ev => {
    stop();
    swallow = false;
    const b = ev.button === 0 && delKey(ev);
    if (!b) return;
    timer = setTimeout(() => {
      timer = null; swallow = true;
      hapticTap(35); // 全部清除：震久一點
      const el = b.closest('.exp-pane').querySelector('.amount-big');
      el.value = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, 500);
  });
  ['pointerup', 'pointercancel'].forEach(t => document.addEventListener(t, stop));
  document.addEventListener('pointerout', ev => { if (delKey(ev)) stop(); });
  document.addEventListener('contextmenu', ev => { if (delKey(ev)) ev.preventDefault(); });
  document.addEventListener('click', ev => {
    if (swallow && ev.detail && delKey(ev)){ ev.stopPropagation(); ev.preventDefault(); }
    swallow = false;
  }, true);
}
// 只留數字和一個小數點、小數最多兩位；貼上「1,200」也能用
function cleanAmountText(v){
  const s = String(v).normalize('NFKC').replace(/[^\d.]/g, '');
  const [int, ...dec] = s.split('.');
  const head = int.replace(/^0+(?=\d)/, '').slice(0, 9);
  return dec.length ? `${head || '0'}.${dec.join('').slice(0, 2)}` : head;
}
document.getElementById('expAmount').addEventListener('input', ev=>{
  const clean = cleanAmountText(ev.target.value);
  if (clean !== ev.target.value) ev.target.value = clean;
  renderExpenseHint();
});
document.getElementById('expAmountInBase').addEventListener('input', renderExpenseHint);
document.getElementById('expCurrency').addEventListener('change', ()=>{ document.getElementById('expAmountInBase').value = ''; renderExpenseHint(); refreshExpenseLiveRate(); });
