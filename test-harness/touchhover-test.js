// タッチホバー抑止フィルタ（v5）検証テスト
// touchhover.js（スクリプト本体）をスタブページで実行し「何が届く/届かない/何が要求されるか」を実測する
//
// v5の設計（v4からの追加）:
//  - ボタンが押まれている（buttons>0）＝ドラッグの操作パイプライン → 什么都许容
//    （press→move→release の列で完結する。move/overを止めるとゲームAS3のドラッグが壊れ、
//      ドロップ先が列表本体＝レシピ消去になる＝実測の不具合）
//  - 操作終了時の解除要求は「動かずに離されたタップ」のみ。動かされたドラッグは
//    ゲーム自身の離され処理に任せる（閾値10px）
//  v4から不変:
//  1. タッチ運用（直前ポインターがtouch）のホバー（ボタン非押下）は由来を問わず遮断
//  2. 実マウス→タッチ切り替え時の解除要求。実行はCDP trusted入力（判定と要求だけを担当）
//
// v6追加（操作系二重発火の抑止。フィルタの判定検証＝位置づけは既存と同じ。
//   dispatchEventは非可信なので「ゲームの反応」は写さない。実機側の実流確認は
//   一時計装[KB-PROBE]で実施済み（2026-12-15・確認後に計装は除去））:
//  - タッチ運用中、Ruffleステージ上の位置への互換マウス系操作（mousedown/mouseup/click/dblclick）は遮断
//    （Ruffle組み込み要素相当＝ruffle-playerタグ/canvasで代替。判定子はtouchhover.jsのSTAGE_SELECTOR）
//  - タッチ運用中、ステージ外（素のDOMボタン。clickが唯一の経路）は従来どおり通過
//  - 実マウス運用（由来mouse）は従来どおりすべて通過
//  - タップ（動かずに離された）での解除要求は従来どおり発火（v4/v5の動作・不変）
//
// v7追加（2026-12-16・単発チャネル化の機構テスト。案A＝DOM touch*遮断→実測で無変化＝否定。
//   案B＝touch由来pointer*遮断→タッチが完全に効かなくなった＝pointer系が唯一の実経路と確定。
//   分離の余地なし。判定ケース（v7/v8節）は確定後に削除し、確定状態（v6+v6b）のテストのみ残す）
//
// v6b追加（2026-12-16・タップ末尾の解除の着弾遅延）:
//  このスタックではタップ後にゲーム内のマウス位置が動くとロールアウトでトグルUIが閉じる
//  （開いてからも同様＝実測）。永続カーソルがない公式アプリと同挙動にはなれないため、
//  着弾を大きく遅延させる設計判断（運用値30秒・対症策。テストはフックで2秒）。
//  実マウス→タッチ切替時の即時解除（本丸）は不変。テストで両方検証する
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

// スクリプト本体（単一の源）
const FILTER = fs.readFileSync(path.join(__dirname, '..', 'touchhover.js'), 'utf8');

const PAGE = `<!doctype html><html><head></head><body style="margin:0">
<div id="target" style="width:400px;height:400px;background:#eee"></div>
<ruffle-player id="rufflehost" style="display:block;width:200px;height:200px;background:#888"><canvas id="rufflecanvas" width="200" height="200" style="display:block"></canvas></ruffle-player>
<div id="plainbtn" style="width:200px;height:200px;background:#7f7"></div>
<script>
window.__counts = { native: {}, synth: {} };
window.__clearRequests = 0;
window.__kbHoverClearRequest = function() { window.__clearRequests++; };
window.__kbTapClearDelayMs = 2000; // テストは2秒で回す（運用値30秒はtouchhover.jsの側）
var TYPES = ['pointerdown','pointerup','pointermove','pointerover','pointerenter','pointerleave','pointerout',
             'mousemove','mouseover','mouseenter','mouseleave','mouseout','mousedown','mouseup','click'];
var t = document.getElementById('target');
TYPES.forEach(function(type) {
  t.addEventListener(type, function(e) {
    var bucket = e._kbSynthetic ? 'synth' : 'native';
    window.__counts[bucket][type] = (window.__counts[bucket][type] || 0) + 1;
  });
});
window.__dispP = function(type, pt, x, y, buttons) {
  document.getElementById('target').dispatchEvent(
    new PointerEvent(type, { bubbles: true, pointerType: pt, clientX: x, clientY: y, buttons: buttons || 0 }));
};
window.__dispM = function(type, x, y) {
  document.getElementById('target').dispatchEvent(
    new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
};
// v6: 要素別の通過カウントと、要素指定のディスパッチャ（Ruffle相当/素のDOM）
window.__elcounts = {};
var ELTYPES = ['pointerdown','pointerup','pointerover','mousedown','mouseup','click','dblclick'];
['rufflehost','rufflecanvas','plainbtn'].forEach(function(id) {
  var el = document.getElementById(id); var store = {}; window.__elcounts[id] = store;
  ELTYPES.forEach(function(type) {
    el.addEventListener(type, function(e) { store[type] = (store[type] || 0) + 1; });
  });
});
window.__dispP2 = function(id, type, pt, x, y) {
  document.getElementById(id).dispatchEvent(
    new PointerEvent(type, { bubbles: true, pointerType: pt, clientX: x, clientY: y }));
};
window.__dispM2 = function(id, type, x, y) {
  document.getElementById(id).dispatchEvent(
    new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
};
</script>
</body></html>`;

function check(label, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(JSON.stringify({ check: label, expected, actual, pass }));
  return pass;
}

async function js(win, code) {
  return win.webContents.executeJavaScript(code);
}

const settle = () => new Promise(r => setTimeout(r, 200));

app.whenReady().then(async () => {
  setTimeout(() => { console.log('TIMEOUT'); app.exit(2); }, 90000).unref?.();

  const win = new BrowserWindow({
    width: 800, height: 600, show: false,
    webPreferences: { offscreen: true, nodeIntegration: false, contextIsolation: false }
  });
  await win.loadURL('data:text/html;base64,' + Buffer.from(PAGE).toString('base64'));

  let allPass = true;
  const native = async (type) => JSON.parse(await js(win, "JSON.stringify(window.__counts.native)"))[type];
  const clearRequests = async () => await js(win, 'window.__clearRequests');

  // --- フィルタ適用 ---
  await js(win, FILTER);

  // --- 実マウス運用: ホバーは许容。このホバーが「古い状態」の元になる ---
  await js(win, "window.__dispP('pointerover','mouse',100,200)");
  await js(win, "window.__dispP('pointermove','mouse',100,200)");
  await settle();
  allPass &= check('マウス運用: pointerover/pointermoveは届く', await native('pointerover'), 1);
  allPass &= check('同: pointermove', await native('pointermove'), 1);
  allPass &= check('マウス運用中は解除要求しない（要求0）', await clearRequests(), 0);

  // --- タッチ引き継ぎ: 最初のタッチイベントで古いホバー状態の解除を要求する ---
  await js(win, "window.__dispP('pointerdown','touch',120,240)");
  await settle();
  allPass &= check('操作(pointerdown)は许容', await native('pointerdown'), 1);
  allPass &= check('切り替えで解除要求（v4: CDP経由）', await clearRequests(), 1);

  // --- タッチ運用中の「ホバー」（ボタン非押下）は由来を問わず遮断 ---
  await js(win, "window.__dispP('pointerover','touch',100,200)");
  await js(win, "window.__dispP('pointermove','touch',100,200)");
  await settle();
  allPass &= check('touch運用中のpointeroverは遮断', await native('pointerover'), 1);
  allPass &= check('同: pointermove', await native('pointermove'), 1);

  // --- 操作終了: 動かずに離されたタップ → 解除要求はv6bにより着弾遅延（約2秒） ---
  await js(win, "window.__dispP('pointerup','touch',120,240)"); // 押し位置(120,240)から無移動＝タップ
  await settle();
  allPass &= check('操作(pointerup)は许容', await native('pointerup'), 1);
  allPass &= check('v6b: タップ直後の着弾なし（要求は1＝切替時のみ）', await clearRequests(), 1);
  await new Promise((r) => setTimeout(r, 2300)); // 遅延着弾を待つ
  allPass &= check('v6b: タップ解除要求は遅延着弾する（1→2）', await clearRequests(), 2);

  // --- ドラッグ列（v5の要点）: 押下→移動→領域内要素へover→離す。什么都许容で、要求しない ---
  await js(win, "window.__dispP('pointerdown','touch',100,100,1)"); // 押下（許容）
  await settle();
  allPass &= check('ドラッグ: pointerdownは许容', await native('pointerdown'), 2);
  await js(win, "window.__dispP('pointermove','touch',300,300,1)"); // ボタン押下中の移動＝操作 → 许容
  await js(win, "window.__dispP('pointerover','touch',300,300,1)"); // ボタン押下中のover＝ドラッグ応答 → 许容
  await settle();
  allPass &= check('ドラッグ: ボタン押下中のpointermoveは许容', await native('pointermove'), 2);
  allPass &= check('ドラッグ: ボタン押下中のpointeroverは许容', await native('pointerover'), 2);
  await js(win, "window.__dispP('pointerup','touch',300,300)"); // 押下位置から200px動いた＝ドラッグ完了
  await settle();
  allPass &= check('ドラッグ: pointerupは许容', await native('pointerup'), 2);
  allPass &= check('ドラッグでは解除要求しない（ゲーム自身の離され処理＝要求2のまま）', await clearRequests(), 2);

  // --- 実マウス復帰: 再び许容 ---
  await js(win, "window.__dispP('pointerover','mouse',100,200)");
  await settle();
  allPass &= check('マウス復帰後のpointeroverは许容', await native('pointerover'), 3);

  // クリックは许容
  await js(win, "document.getElementById('target').dispatchEvent(new MouseEvent('click', {bubbles:true})); 'ok'");
  await settle();
  allPass &= check('クリックは许容', await native('click'), 1);

  // --- 再インストールで状態リセット確認 ---
  await js(win, FILTER);
  await js(win, "window.__dispP('pointerover','touch',100,200)");
  await settle();
  allPass &= check('再適用後もtouch由来（ボタン非押下）は遮断（二重登録なし）', await native('pointerover'), 3);

  await js(win, 'window.__kbTouchHoverCleanup();');
  await js(win, "window.__dispP('pointerover','touch',100,200)");
  await settle();
  allPass &= check('クリーンアップ後はtouch由来でも届く', await native('pointerover'), 4);

  // ===== v6: 操作系二重発火の抑止（フィルタの判定検証） =====
  // クリーンアップ後に再適用＝状態初期化（直前ポインター種別nullから開始）
  const elcount = async (id, type) => JSON.parse(await js(win, "JSON.stringify(window.__elcounts['" + id + "'])"))[type] || 0;
  await js(win, FILTER);

  // 主経路（タッチのポインタ列）でタッチ運用を確立する。主経路は何もしない
  await js(win, "window.__dispP2('rufflecanvas','pointerdown','touch',100,100)");
  await js(win, "window.__dispP2('rufflecanvas','pointerup','touch',100,100)"); // 無移動＝タップ
  await settle();
  allPass &= check('v6:タッチpointerdown（ステージ内）は许容', await elcount('rufflecanvas', 'pointerdown'), 1);
  allPass &= check('v6:タッチpointerup（ステージ内）は许容', await elcount('rufflecanvas', 'pointerup'), 1);
  allPass &= check('v6b:タップ直後の着弾なし（v6b前の時点＝2のまま）', await clearRequests(), 2);
  await new Promise((r) => setTimeout(r, 2300)); // 遅延着弾を待つ
  allPass &= check('v6b:タップ解除要求は遅延着弾する（2→3）', await clearRequests(), 3);

  // 二重目＝ブラウザ合成の互換マウス系。ステージ上の位置は遮断（主経路のみ通す）
  await js(win, "window.__dispM2('rufflecanvas','mousedown',100,100)");
  await js(win, "window.__dispM2('rufflecanvas','mouseup',100,100)");
  await js(win, "window.__dispM2('rufflecanvas','click',100,100)");
  await js(win, "window.__dispM2('rufflecanvas','dblclick',100,100)");
  await js(win, "window.__dispM2('rufflehost','click',50,50)"); // 組み込み要素自身の位置
  await settle();
  allPass &= check('v6:タッチ運用中・ステージ上のmousedownは遮断', await elcount('rufflecanvas', 'mousedown'), 0);
  allPass &= check('v6:同 mouseup', await elcount('rufflecanvas', 'mouseup'), 0);
  allPass &= check('v6:同 click', await elcount('rufflecanvas', 'click'), 0);
  allPass &= check('v6:同 dblclick', await elcount('rufflecanvas', 'dblclick'), 0);
  allPass &= check('v6:同（Ruffle組み込み要素自身の位置）', await elcount('rufflehost', 'click'), 0);

  // ステージ外（素のDOM要素）は従来どおり许容（ページ上のDOMボタンの唯一経路はclick）
  await js(win, "window.__dispM2('plainbtn','click',100,100)");
  await settle();
  allPass &= check('v6:タッチ運用中・素のDOM要素（ステージ外）のclickは许容', await elcount('plainbtn', 'click'), 1);

  // 実マウス運用: 由来mouseは何もかも许容（v4から不変）
  await js(win, "window.__dispP2('rufflecanvas','pointerover','mouse',100,100)");
  await js(win, "window.__dispM2('rufflecanvas','click',100,100)");
  await settle();
  allPass &= check('v6:実マウス運用のmouse由来pointeroverは许容', await elcount('rufflecanvas', 'pointerover'), 1);
  allPass &= check('v6:実マウス運用のmouse由来clickは许容', await elcount('rufflecanvas', 'click'), 1);

  // 実マウス→タッチ復帰: 切り替え解除要求（既存機構・不変）。その後のステージ上clickは再び遮断
  await js(win, "window.__dispP2('plainbtn','pointerdown','touch',20,20)");
  await settle();
  allPass &= check('v6:切り替え解除要求は従来どおり（3→4）', await clearRequests(), 4);
  allPass &= check('v6:タッチpointerdown（ステージ外の素のDOM）は许容', await elcount('plainbtn', 'pointerdown'), 1);
  await js(win, "window.__dispM2('rufflecanvas','click',100,100)");
  await settle();
  allPass &= check('v6:タッチ復帰後のステージ上clickは遮断（1のまま）', await elcount('rufflecanvas', 'click'), 1);

  console.log(JSON.stringify({ overall: allPass ? 'ALL PASS' : 'FAIL' }));
  app.exit(allPass ? 0 : 1);
});
