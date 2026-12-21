'use strict';
/* =====================================================================
 * 入口：模式选择界面 / 全局事件接线
 * 依赖（按加载顺序）：cards.js → modes.js → rules.js → engine.js → ai.js → ui.js
 * ===================================================================== */

let lastModeKey = null;
let lastIdentity = 'random';

/* ------------------------- 选场界面 ------------------------- */
function renderModeSelect() {
  const wrap = document.getElementById('mode-cards');
  wrap.innerHTML = '';
  Object.values(MODES).forEach(m => {
    const card = document.createElement('div');
    card.className = 'mode-card';
    card.innerHTML = `
      <div class="mode-name">${m.name}</div>
      <div class="mode-tagline">${m.tagline}</div>
      <div class="mode-desc">${m.desc}</div>
      <div class="mode-brief">${m.identityBrief}</div>
      <button class="mode-start">进入对局</button>`;
    card.querySelector('.mode-start').addEventListener('click', () => enterMode(m.key));
    wrap.appendChild(card);
  });
}

/* 进入模式：身份场先选身份（含随机），其余直接开局 */
async function enterMode(modeKey) {
  /* 守卫上移：身份场先弹身份选择窗再调 startGame，拦截需在此处才能直接拒绝 */
  if (window.TRAIN && TRAIN.running) { alert('AI 正在自训练中，请等待训练完成后再开始对局。'); return; }
  const mode = MODES[modeKey];
  let identity = 'random';
  if (mode.kind === 'identity') {
    const r = await showModal({
      title: `【${mode.name}】`,
      prompt: '请选择你的身份（主公固定 1 号位先手并亮明身份，其余玩家身份暗置、随机落座）：',
      buttons: CHOOSABLE.map(c => ({
        label: c.name,
        value: c.key,
        primary: c.key === 'random',
      })),
    });
    if (!r) return;
    identity = r;
  }
  startGame(modeKey, identity);
}

/* ------------------------- 开局 ------------------------- */
async function startGame(modeKey, identity, heroId) {
  /* 训练中禁止开新对局：避免冻结/重置训练局与权重进化过程 */
  if (window.TRAIN && TRAIN.running) { alert('AI 正在自训练中，请等待训练完成后再开始对局。'); return; }
  /* 选将：未指定武将时（进入模式/重开）弹出选将窗，AI 互斥随机分配其余武将 */
  if (heroId === undefined) {
    heroId = await uiPickHeroDialog([]);
    if (!heroId) return;   /* 点「取消」：退出开局，留在选场界面 */
  }
  G.frozen = true;   /* 若有旧局在跑，先冻结其日志与决策（newGame 会解除） */
  const rb = document.getElementById('btn-restart');
  if (rb) rb.disabled = false;   /* 恢复重开按钮（终局面板曾禁用它） */
  lastModeKey = modeKey;
  lastIdentity = identity;
  document.getElementById('screen-mode').classList.add('hidden');
  document.getElementById('screen-game').classList.remove('hidden');

  /* 清理上一局的 UI 状态（center-info 内的元素由 buildBoard 动态创建，首局时可能尚不存在） */
  document.getElementById('log-list').innerHTML = '';
  const pb = document.getElementById('phase-banner');
  if (pb) pb.textContent = '';
  const jd = document.getElementById('judge-display');
  if (jd) jd.innerHTML = '';
  UIState.busy = false;
  UIState.human = null;
  UIState.endResolve = null;
  resetSelection();
  closeModal();

  newGame(modeKey, identity, null, heroId);   /* 引擎创建玩家后自动设置 UIState.human */
  buildBoard();
}

/* 终局面板按钮（由 ui.js 的 showGameOverOverlay 调用） */
function restartSameMode() {
  if (window.Net && Net.joined && Net.inGame) { Net.startNetGame(); return; }   /* 联机：重新分座开局 */
  if (lastModeKey) startGame(lastModeKey, lastIdentity);
  else backToModeSelect();
}
function backToModeSelect() {
  if (window.Net && Net.joined) { Net.backToRoom(); return; }   /* 联机：回房间而非选场 */
  G.frozen = true;   /* 冻结仍在运行的旧局异步流程 */
  const rb = document.getElementById('btn-restart');
  if (rb) rb.disabled = false;   /* 恢复重开按钮 */
  document.getElementById('screen-game').classList.add('hidden');
  document.getElementById('screen-mode').classList.remove('hidden');
}

/* ------------------------- 事件接线 ------------------------- */
function init() {
  document.getElementById('btn-heroes').addEventListener('click', openHeroesPanel);
  document.getElementById('btn-heroes-back').addEventListener('click', () => {
    document.getElementById('screen-heroes').classList.add('hidden');
    document.getElementById('screen-mode').classList.remove('hidden');
  });
  document.getElementById('btn-confirm').addEventListener('click', confirmPlay);
  /* 窗口尺寸变化：座位椭圆布局重算（防多人场重叠） */
  window.addEventListener('resize', () => { if (typeof layoutSeats === 'function') layoutSeats(); });
  document.getElementById('btn-cancel').addEventListener('click', () => {
    resetSelection();
    updateAll();
  });
  document.getElementById('btn-end').addEventListener('click', endPlayPhase);
  document.getElementById('btn-sorthand').addEventListener('click', () => {
    const p = UIState.human;
    if (!p) return;
    if (window.Net && Net.clientMode && Net.inGame && Net.hostConn && Net.hostConn.open) {
      Net.hostConn.send({ t: 'sortHand' });   /* 远程成员：请求 host 排序后快照同步回本端 */
      return;
    }
    sortHandCards(p);
  });
  document.getElementById('btn-shemao').addEventListener('click', startSheMao);
  document.getElementById('btn-rules').addEventListener('click', openRules);
  document.getElementById('btn-rules-mode').addEventListener('click', openRules);
  document.getElementById('log-toggle').addEventListener('click', () => {
    document.getElementById('log-panel').classList.toggle('hidden');
    if (typeof layoutSeats === 'function') layoutSeats();   /* 面板显隐改变牌桌宽度，重排座位椭圆 */
  });
  /* 主页竖排菜单 ↔ 模式卡二级视图（模式选择展开 / 返回主页恢复） */
  const homeMenu = document.getElementById('home-menu');
  const modeCards = document.getElementById('mode-cards');
  const homeBack = document.getElementById('btn-home-back');
  document.getElementById('btn-mode-select').addEventListener('click', () => {
    homeMenu.classList.add('hidden');
    modeCards.classList.remove('hidden');
    homeBack.classList.remove('hidden');
  });
  homeBack.addEventListener('click', () => {
    homeMenu.classList.remove('hidden');
    modeCards.classList.add('hidden');
    homeBack.classList.add('hidden');
  });
  document.getElementById('btn-online').addEventListener('click', () => { if (window.Net) Net.openLobby(); });
  document.getElementById('btn-restart').addEventListener('click', async () => {
    if (window.Net && Net.clientMode && Net.inGame) {
      const r = await showModal({
        title: '退出联机对局',
        prompt: '联机对局由房主控制。确定退出并离开房间吗？',
        buttons: [
          { label: '退出房间', value: true, primary: true },
          { label: '继续对局', value: null },
        ],
      });
      if (r) Net.leaveRoom();
      return;
    }
    const r = await showModal({
      title: '重开对局',
      prompt: '返回选场界面？当前对局进度将丢失。',
      buttons: [
        { label: '返回选场', value: true, primary: true },
        { label: '继续对局', value: null },
      ],
    });
    if (r) backToModeSelect();
  });
  renderModeSelect();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

/* ------------------------- URL 参数批处理训练通道 -------------------------
 * 无 UI 入口的隐藏通道（主页不显示任何按键）：仅当 URL 带 ?autotrain=1 时激活。
 * 供 Edge headless（--dump-dom + --virtual-time-budget）流水线取回结果：训练
 * 完成后把各轮经验总结与最终权重 base64 写入隐藏节点 #train-result，并置
 * document.title = TRAIN-DONE；w 参数可选注入上批最终权重（接力进化）。 */
(function () {
  const qs = new URLSearchParams(location.search);
  if (qs.get('autotrain') !== '1' || !window.TRAIN) return;
  window.alert = m => console.log('[alert]', m);   /* headless 下不弹窗阻塞 */
  const w = qs.get('w');
  if (w) {
    try { Object.assign(AI.W, JSON.parse(decodeURIComponent(escape(atob(w))))); }
    catch (e) { console.error('[autotrain] 接力权重注入失败', e); }
  }
  const rounds = Math.max(1, parseInt(qs.get('rounds') || '1', 10) || 1);
  const games = Math.max(1, parseInt(qs.get('games') || '100', 10) || 100);
  const modeKey = qs.get('mode') || 'duel';
  TRAIN.runCampaign(rounds, games, modeKey).then(() => {
    const pre = document.createElement('pre');
    pre.id = 'train-result';
    pre.style.display = 'none';
    pre.textContent = btoa(unescape(encodeURIComponent(JSON.stringify({ rounds: TRAIN.rounds, W: AI.W }))));
    document.body.appendChild(pre);
    document.title = 'TRAIN-DONE';
    console.log('[autotrain] 完成，结果已写入 #train-result');
  }).catch(e => {
    document.title = 'TRAIN-ERROR';
    console.error('[autotrain] 训练异常', e);
  });
})();
