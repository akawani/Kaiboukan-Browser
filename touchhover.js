// タッチ操作時のホバー抑止（常設、v6）※全フレームで実行される
// v6追加: 操作系の二重発火抑止（タップ1回でゲームに二重の入力が届く問題の解消）
//   タッチ1回では pointer/touch 主経路に加えて、タッチ末尾でブラウザが合成する
//   互換マウス系（mousedown/mouseup/click/dblclick）も可信入力としてゲームに届く。
//   通常ボタンでは二重発火は無害だが、トグル系UIでは「開く→閉じる」になる（実測）。
//   → タッチ運用中（既存ホバー遮断と同じ判定）はポインタ主経路だけ通し、
//     互換マウス系の操作イベントを Ruffle ステージ上の位置に限り遮断する。
//     · 素のDOMボタンの唯一経路はclickなので、ステージ外（＝ページ上のDOM）は止めない
//     · 実マウス運用（由来mouse）は何もかも従来どおり通過
//     · 実機確認済み（2026-12-15。一時計装[KB-PROBE]は実働確認後に除去）
// v6b追加（2026-12-16）: タップ末尾の解除だけを約2秒遅延させる
//   クリックで出るメニューは「マウス移動（ロールアウト）」で閉じる仕様（公式アプリ比較で確定＝
//   ゲーム仕様ではなく当方の合成マウス移動が原因。開き切る前に解除が着弾して閉じていた）。
//   → 解除を着弾遅延（メニュー開き切り確認後）。実マウス→タッチ切替時の即時解除は本丸なので不変。
//   2秒遅延後も閉じるなら「開いた後のロールアウトでも閉じる」型→その旨を実測で記録し再考
// v7（2026-12-16・テスト済み・確定）: タッチ系の二重経路のどちらが実経路かを実測で確定した。
//   案A（DOM touch*遮断）＝無変化→DOM touch系は inert。案B（touch由来pointer*遮断）＝タッチが
//   完全に効かなくなった→pointer系が唯一の実経路。分離の余地なし＝轻タップでの即閉じは
//   このスタックではゲーム側（Ruffle）の動作として受け入れ（公式アプリが正常なのは実装が別で、
//   タッチでゲーム内カーソルを動かさない＝ロールアウトしないから。物理マウス運用は正常）。
//   残るレバーは着弾遅延のみ（ユーザー設計判断・30秒＝上のv6b）。機構スイッチは検証後に削除
//   - 実マウス運用（カーソル表示あり）: ホバーは通常どおり许容する
//   - タッチ運用（カーソル非表示状態）: ホバー系イベントは由来を問わず抑止する
//     （カーソル非表示時のmouse*はOS合成＝実カーソル由来ではないため）
//   - 実マウス→タッチへ切り替わった時 / タッチ操作の終了時に、ホバー状態を解除する。
//     解除の実行はメインプロセス経由（CDPのtrusted入力）で行う。
//     実測: 当スクリプトの判定・要求自体は正しく動く（実機ログで確認済み）が、
//     dispatchEvent由来のJS合成イベントではゲームは反応しない（ trusted入力のみ聞く ）。
//     → 要求をIPCでメインプロセスに送り、CDPで「本物のマウス移動」として打つ（v4）。
//     DOM合成経路はフォールバックとして残す。
// 操作イベントそのもの（pointerdown/up/touch*）とクリック・ボタン押下は许容する。
// ただしv6の二重発火抑止（DEDUP_OP_SET）: 互換マウス系の操作イベントのみ、タッチ運用中に
// Ruffleステージ上の位置なら遮断する（ポインタ主経路を通すので二重目）。それ以外は従来どおり。
(function() {
  if (typeof window.__kbTouchHoverCleanup === 'function') {
    window.__kbTouchHoverCleanup();
  }
  var lastPointerType = null;
  var lastMouseHoverTarget = null; // 実マウス運用時にホバーしていた要素（切り替え時に解除対象）
  var lastMousePos = null;
  // 観察するイベント（操作系もホバー系も。単一ハンドラで二重処理を防ぐ）
  // v6: マウス系の操作系（mousedown/mouseup/click/dblclick）を追加（遮断はDEDUP_OP_SETの規則に従う）
  var LISTEN_TYPES = ['pointerdown', 'pointermove', 'pointerover', 'pointerenter',
                      'pointerleave', 'pointerout', 'pointerup', 'pointercancel',
                      'mousemove', 'mouseover', 'mouseenter', 'mouseleave', 'mouseout',
                      'mousedown', 'mouseup', 'click', 'dblclick'];
  // 抑止対象（ホバー系）の判定。操作系は抑止しない
  var BLOCK_SET = {};
  ['pointermove', 'pointerover', 'pointerenter', 'pointerleave', 'pointerout',
   'mousemove', 'mouseover', 'mouseenter', 'mouseleave', 'mouseout'].forEach(function(t) { BLOCK_SET[t] = true; });
  // v6: 操作系の二重発火抑止対象（ブラウザ合成の互換マウス系）。
  // 　ポインタ主経路を通すので、こちらを落とす。実マウス由来（由来mouse）は対象外。
  var DEDUP_OP_SET = {};
  ['mousedown', 'mouseup', 'click', 'dblclick'].forEach(function(t) { DEDUP_OP_SET[t] = true; });
  // 実装確認（v6）: 対象ノードがRuffleステージ内か。素のDOM要素（ステージ外）は
  // clickが唯一の経路なので止めてはいけない → 判定できるときだけTrue（迷ったらFalse）
  var STAGE_SELECTOR = 'ruffle-player, ruffle-embed, ruffle-object, ruffle-html, ruffle-selfhosted, canvas, [class*="ruffle" i], [id*="ruffle" i]';
  function isStageNode(t) {
    if (!t || t.nodeType !== 1 || typeof t.closest !== 'function') return false;
    try { return !!t.closest(STAGE_SELECTOR); } catch (e) { return false; }
  }

  function isSynthetic(e) { return !!e._kbSynthetic; }

  function updateOrigin(e) {
    if (e.pointerType !== undefined) {
      lastPointerType = e.pointerType;
      return e.pointerType;
    }
    // マウス系イベントは直前ポインター種別で判定（タッチ操作時はタップ由来の合成扱い）
    return lastPointerType;
  }

  // 要素の領域外（＝ゲーム内容の外＝レターボックス側の何もない所）の座標
  function outsideRect(el) {
    var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (!r || !r.width || !r.height) return { x: -10, y: -10 };
    return { x: Math.max(r.left - 20, -10), y: r.bottom + 20 };
  }

  // ホバー解除: 内部マウス位置を何もない所へ動かしてから退去する（座標付きの合成）。
  // 移動→退去の順。ゲーム本体側のリスナーに届くよう、元の対象要素にディスパッチする。
  function targetTag(t) {
    return t && t.tagName ? String(t.tagName).toLowerCase() : String(t);
  }

  // ホバー解除の実行: 実測で「ゲームはJS合成（dispatchEvent）イベントに反応しない」ため、
  // 本体はメインプロセスへの要求（＝CDPによるtrusted入力）として発火する。
  // 経路: テスト用シンク（__kbHoverClearRequest）→ require（プレロード適用済みフレーム）
  //       → コンソール中継（[KB-REQ]＝世界の壁を跨げる唯一の実経路・機構そのもの）
  //       → 最終フォールバック＝DOM合成（効かないことまで実測済み）
  function requestClear(target) {
    if (typeof window.__kbHoverClearRequest === 'function') {
      try { window.__kbHoverClearRequest(); return; } catch (e) {}
    }
    if (typeof require === 'function') {
      try { require('electron').ipcRenderer.send('kb-hover-clear'); return; } catch (e) {}
    }
    try { console.log('[KB-REQ] hover-clear 対象=' + targetTag(target)); return; } catch (e) {}
    synthesizeClear(target);
  }

  function synthesizeClear(target) {
    var p = outsideRect(target);
    var base = { clientX: p.x, clientY: p.y, screenX: p.x, screenY: p.y };
    var mv = new MouseEvent('mousemove', Object.assign({ bubbles: true, cancelable: true }, base));
    mv._kbSynthetic = true;
    target.dispatchEvent(mv);
    var mo = new MouseEvent('mouseout', Object.assign({ bubbles: true, cancelable: true }, base));
    mo._kbSynthetic = true;
    target.dispatchEvent(mo);
    var ml = new MouseEvent('mouseleave', base);
    ml._kbSynthetic = true;
    target.dispatchEvent(ml);
    var pmv = new PointerEvent('pointermove', Object.assign({ bubbles: true, cancelable: true, pointerType: 'touch' }, base));
    pmv._kbSynthetic = true;
    target.dispatchEvent(pmv);
    var po = new PointerEvent('pointerout', Object.assign({ bubbles: true, cancelable: true, pointerType: 'touch' }, base));
    po._kbSynthetic = true;
    target.dispatchEvent(po);
    var pl = new PointerEvent('pointerleave', Object.assign({ pointerType: 'touch' }, base));
    pl._kbSynthetic = true;
    target.dispatchEvent(pl);
  }

  // 押し位置（ドラッグ検知用）: 押下位置から動かずに離されたものが「タップ」。
  // 動かされたものは「ドラッグ」＝ゲーム自身の離され処理（ドロップ判定）が完結すべきで、
  // ここから割り込んでマウス位置を動かすとドロップ先が列表本体＝レシピ消去になる（実測）
  var DRAG_THRESHOLD = 10; // px
  var lastPressPos = null;
  // v6b: タップ末尾の解除の着弾遅延。このスタックでは「タップ後にゲーム内のマウス位置を
  // 動かす＝ロールアウト」でトグルUIが閉じる（実測。公式アプリにこの問題がないのは
  // Androidタッチに永続カーソルがないからで、当方で同じ芸当はできない）。両立できないため
  // 着弾を大きく遅延させる（ユーザー設計判断・対症策。切替時の即時解除＝本丸には使わない）
  // window.__kbTapClearDelayMs で上書き可（テストハーネスはここで高速化する）
  var TAP_CLEAR_DELAY_MS = (typeof window.__kbTapClearDelayMs === 'number')
    ? window.__kbTapClearDelayMs : 30000;

  function observe(e) {
    var prev = lastPointerType; // このイベント「前」の状態（切り替え検知用）
    var origin = updateOrigin(e);
    if (origin === 'mouse') {
      lastMouseHoverTarget = e.target;
      lastMousePos = { x: e.clientX, y: e.clientY };
    } else if (origin === 'touch' && prev === 'mouse' && lastMouseHoverTarget) {
      // 実マウス→タッチへの切り替え: 古いホバー状態（当たり判定）を解除する
      var old = lastMouseHoverTarget;
      setTimeout(function() { requestClear(old); }, 0);
    }
    if (e.type === 'pointerdown') {
      lastPressPos = { x: e.clientX, y: e.clientY };
    }
    if ((e.type === 'pointerup' || e.type === 'pointercancel') && origin === 'touch') {
      var moved = lastPressPos &&
        (Math.abs(e.clientX - lastPressPos.x) > DRAG_THRESHOLD || Math.abs(e.clientY - lastPressPos.y) > DRAG_THRESHOLD);
      if (moved) {
        return; // ドラッグ（動かれた）＝ゲーム自身の離され処理に任せる（何もしない）
      }
      var target = e.target;
      if (target && target.nodeType === 1) {
        setTimeout(function() { requestClear(target); }, TAP_CLEAR_DELAY_MS); // v6b: 着弾遅延
      }
    }
  }

  function handler(e) {
    if (isSynthetic(e)) return; // ホバー解除用イベントは通過させる
    observe(e);
    var origin = updateOrigin(e);
    // v6: 単一ジェスチャの二重目を落とす（ポインタ主経路のみ通過させる）
    if (DEDUP_OP_SET[e.type] && origin === 'touch' && isStageNode(e.target)) {
      e.stopImmediatePropagation();
      if (e.cancelable) {
        e.preventDefault();
      }
      return;
    }
    if (!BLOCK_SET[e.type]) return; // 操作系（pointerdown/up等）は许容
    if (origin !== 'touch') return; // 実マウス（カーソル表示あり）のホバーは许容
    // ボタンが押まれている＝ドラッグの操作パイプライン（操作でありホバーではない）→ 什么都许容。
    // （ドラッグは press→move→release の列で完結する。ここでmove/overを止めると
    //   ゲームAS3のドラッグ機構が壊れ、ドロップ先が列表本体＝「レシピ消去」になる＝実測の不具合）
    if (e.buttons !== undefined && e.buttons > 0) return;
    e.stopImmediatePropagation();
    if (e.cancelable) {
      e.preventDefault();
    }
  }

  function cleanup() {
    for (var i = 0; i < LISTEN_TYPES.length; i++) {
      document.removeEventListener(LISTEN_TYPES[i], handler, true);
    }
    window.__kbTouchHoverCleanup = null;
  }
  window.__kbTouchHoverCleanup = cleanup;
  for (var i = 0; i < LISTEN_TYPES.length; i++) {
    document.addEventListener(LISTEN_TYPES[i], handler, true);
  }
})();
