'use strict';
/* =====================================================================
 * 界面与交互层（Bridge：引擎 ↔ 人类玩家 UI / AI 的统一决策接口）
 * ===================================================================== */

const UIState = {
  human: null,          /* 当前人类玩家 */
  busy: false,          /* 结算中，禁止操作 */
  sel: null,            /* 选中的手牌 */
  pb: null,             /* 该牌的 playability 结果 */
  targets: [],          /* 已选目标 */
  borrowA: null,        /* 借刀杀人第一步选中的 A */
  targeting: null,      /* {min,max,candidates} */
  endResolve: null,     /* 出牌阶段结束回调 */
  sheMao: null,         /* 丈八蛇矛选牌中 */
  wuguPick: null,       /* 五谷丰登亮牌区点选中 {pool, resolve} */
};

/* ============================ 模态框 ============================ */
function closeModal() {
  const root = document.getElementById('modal-root');
  root.innerHTML = '';
  root.classList.add('hidden');
}

/* 通用对话框：buttons → [{label,value,primary}]；cards → [{card,hidden,label}]
 * multiSelect 时点选 need 张后按确认；返回 value 或 [cards] 或 null */
function showModal(opts) {
  return new Promise(resolve => {
    const root = document.getElementById('modal-root');
    root.classList.remove('hidden');
    root.innerHTML = '';

    const box = document.createElement('div');
    box.className = 'modal-box';

    const title = document.createElement('div');
    title.className = 'modal-title';
    title.textContent = opts.title || '请选择';
    box.appendChild(title);

    if (opts.prompt) {
      const p = document.createElement('div');
      p.className = 'modal-prompt';
      p.textContent = opts.prompt;
      box.appendChild(p);
    }

    let picked = [];
    let hintEl = null;
    if (opts.cards && opts.cards.length) {
      const grid = document.createElement('div');
      grid.className = 'modal-cards';
      opts.cards.forEach(item => {
        const el = item.hidden ? makeCardBackEl() : makeCardEl(item.card, true);
        if (item.label) {
          const tag = document.createElement('div');
          tag.className = 'card-zone-tag';
          tag.textContent = item.label;
          const wrap = document.createElement('div');
          wrap.className = 'card-with-tag';
          wrap.appendChild(el); wrap.appendChild(tag);
          grid.appendChild(wrap);
        } else grid.appendChild(el);
        el.addEventListener('click', () => {
          if (opts.multiSelect) {
            if (picked.includes(item)) { picked = picked.filter(x => x !== item); el.classList.remove('picked'); }
            else { picked.push(item); el.classList.add('picked'); }
            const ok = box.querySelector('.btn-primary');
            if (ok) ok.disabled = picked.length !== opts.need;
            if (hintEl) hintEl.textContent = `已选 ${picked.length} / ${opts.need}`;
          } else { closeModal(); resolve(opts.multiSelect ? [item] : item); }
        });
      });
      box.appendChild(grid);
    }

    if (opts.multiSelect) {
      hintEl = document.createElement('div');
      hintEl.className = 'modal-hint';
      hintEl.textContent = `已选 ${picked.length} / ${opts.need}`;
      box.appendChild(hintEl);
    }

    const btnRow = document.createElement('div');
    btnRow.className = 'modal-btns';
    (opts.buttons || []).forEach(b => {
      const btn = document.createElement('button');
      btn.textContent = b.label;
      if (b.primary) btn.className = 'btn-primary';
      if (b.disabled) btn.disabled = true;
      btn.addEventListener('click', () => {
        if (b.value === '__pick' ) { closeModal(); resolve(picked); return; }
        closeModal(); resolve(b.value);
      });
      btnRow.appendChild(btn);
    });
    if (btnRow.children.length) box.appendChild(btnRow);

    root.appendChild(box);
  });
}

/* ============================ 卡牌渲染 ============================ */
function makeCardEl(card, mini) {
  const el = document.createElement('div');
  const suit = SUIT[card.suit];
  el.className = `gcard ${suit.color} cat-${card.cat}` + (mini ? ' mini' : '');
  /* 属性【杀】（火 / 雷）：左上角元素图标 */
  const elem = card.nature === 'fire' ? '<span class="gc-elem">🔥</span>'
    : card.nature === 'thunder' ? '<span class="gc-elem">⚡</span>' : '';
  /* 装备牌角标：武器攻击范围 / 坐骑 +1 / -1 */
  let badge = '';
  if (card.equipSub === 'weapon') badge = `<span class="gc-badge">范围${card.range}</span>`;
  else if (card.equipSub === 'horseP') badge = '<span class="gc-badge plus">+1</span>';
  else if (card.equipSub === 'horseM') badge = '<span class="gc-badge minus">-1</span>';
  el.innerHTML = `
    <div class="gc-top"><span class="gc-rank">${elem}${rankStr(card.rank)}</span><span class="gc-suit">${suit.sym}</span></div>
    <div class="gc-name">${card.name}</div>
    <div class="gc-cat"><span>${cardCatName(card)}</span>${badge}</div>`;
  el.title = `【${card.name}】\n${CARD_INFO[card.name] ? CARD_INFO[card.name].desc : ''}`;
  return el;
}
function makeCardBackEl() {
  const el = document.createElement('div');
  el.className = 'gcard back';
  el.innerHTML = `<div class="gc-back-mark">杀</div>`;
  el.title = '未知的手牌';
  return el;
}

/* ============================ 桌面渲染 ============================ */
function buildBoard() {
  const board = document.getElementById('board');
  board.innerHTML = '';
  board.insertAdjacentHTML('beforeend', `
    <div id="center-info">
      <div id="judge-display"></div>
      <div id="phase-banner"></div>
      <div id="target-hint"></div>
      <div id="toast"></div>
    </div>`);
  const humanIdx = UIState.human.idx;
  const n = G.players.length;
  G.players.forEach(p => {
    const seat = document.createElement('div');
    seat.className = 'seat';
    seat.id = `seat-${p.idx}`;
    /* 人类玩家固定在正下方；下家（idx+1）应在其右手边 → 座位按逆时针排布
     * （屏幕 y 轴向下，角度递增为屏幕顺时针，故取减号） */
    const angle = 90 - (p.idx - humanIdx) * (360 / n);
    const rad = angle * Math.PI / 180;
    const R = n <= 2 ? 34 : (n <= 5 ? 36 : 40);   /* 椭圆半径百分比 */
    seat.style.left = `${50 + R * Math.cos(rad)}%`;
    seat.style.top = `${46 + R * 0.72 * Math.sin(rad)}%`;
    seat.innerHTML = `
      <div class="seat-box">
        <div class="seat-head">
          <span class="seat-name">${p.name}</span>
          <span class="id-badge"></span>
        </div>
        <div class="seat-hp"></div>
        <div class="seat-meta"></div>
        <div class="seat-eq"></div>
        <div class="seat-judge"></div>
      </div>`;
    seat.addEventListener('click', () => onSeatClick(p));
    board.appendChild(seat);
  });
  updateAll();
}

function identityBadgeHTML(p) {
  if (p.revealed) {
    const id = IDENTITY[p.identity];
    return `<span class="id-badge" style="border-color:${id.color};color:${id.color}">${id.name}</span>`;
  }
  return `<span class="id-badge unknown">身份？</span>`;
}

function hpHearts(p) {
  let s = '';
  for (let i = 0; i < p.maxHp; i++) s += i < p.hp ? '❤' : '♡';
  return s;
}

function updateAll() {
  if (!G.players.length) return;
  const human = UIState.human;
  G.players.forEach(p => {
    const seat = document.getElementById(`seat-${p.idx}`);
    if (!seat) return;
    const box = seat.querySelector('.seat-box');
    seat.classList.toggle('active', G.players[G.turnIdx] === p && p.alive);
    seat.classList.toggle('dead', !p.alive);
    seat.classList.toggle('dying', p.alive && p.hp <= 0);
    const targetable = UIState.targeting && UIState.targeting.candidates.includes(p) && p.alive;
    seat.classList.toggle('targetable', !!targetable);
    seat.classList.toggle('targeted', UIState.targets.includes(p));
    /* 铁索连环：横置角色的座位框横向绕上铁索（解除时移除） */
    seat.classList.toggle('chained', !!(p.alive && p.chained));

    box.querySelector('.seat-head .id-badge').outerHTML = identityBadgeHTML(p);
    box.querySelector('.seat-hp').innerHTML = `<span class="hearts">${hpHearts(p)}</span>`;

    const chips = [];
    /* 联机镜像玩家手牌数用 handCount（手牌数组只有本人可见） */
    chips.push(`<span class="chip">🂠×${p.handCount != null ? p.handCount : p.hand.length}</span>`);
    const eq = box.querySelector('.seat-eq');
    eq.innerHTML = chips.join('') + equipChips(p) + (p.chained ? `<span class="chip chain" title="连环状态">🔗</span>` : '');
    box.querySelector('.seat-judge').innerHTML = p.judgments.map(j =>
      `<span class="chip judge-chip" title="${CARD_INFO[j.name].desc}">${j.name === '乐不思蜀' ? '乐' : j.name === '兵粮寸断' ? '兵' : '⚡'}</span>`).join('');
    seat.title = p.alive ? '' : '已阵亡';

    /* 与你的距离提示 */
    let distTip = '';
    if (p !== human && p.alive) distTip = ` · 距你${distance(human, p)}`;
    seat.dataset.dist = distTip;
  });

  /* 顶栏 */
  document.getElementById('tb-mode').textContent = G.mode.name;
  document.getElementById('tb-deck').textContent = `牌堆 ${G.deck.length} ｜ 弃牌 ${G.discard.length}`;
  const cur = G.players[G.turnIdx];
  document.getElementById('tb-turn').textContent = cur ? `当前行动：${cur.name}` : '';

  /* 座位上的距离小标（换代后残留的旧座位顺带清理） */
  document.querySelectorAll('.seat').forEach(s => {
    const p = G.players[parseInt(s.id.split('-')[1], 10)];
    if (!p) { s.remove(); return; }
    let tag = s.querySelector('.dist-tag');
    if (p !== human && p.alive && !tag) {
      tag = document.createElement('span');
      tag.className = 'dist-tag';
      s.querySelector('.seat-head').appendChild(tag);
    }
    if (tag) tag.textContent = p !== human ? `距离${distance(human, p)}` : '';
  });

  renderSelfPanel();
}

function equipChips(p) {
  const e = p.equips;
  const c = [];
  if (e.weapon) c.push(`<span class="chip eq-chip" title="武器：${e.weapon.name}（攻击范围 ${e.weapon.range}）">⚔${e.weapon.name}·${e.weapon.range}</span>`);
  if (e.armor) c.push(`<span class="chip eq-chip" title="防具：${e.armor.name}">🛡${e.armor.name}</span>`);
  if (e.horseP) c.push(`<span class="chip eq-chip" title="+1坐骑：${e.horseP.name}（其他角色计算与你的距离 +1）">🐎+1 ${e.horseP.name}</span>`);
  if (e.horseM) c.push(`<span class="chip eq-chip" title="-1坐骑：${e.horseM.name}（你计算与其他角色的距离 -1）">🐎-1 ${e.horseM.name}</span>`);
  return c.join('');
}

function renderSelfPanel() {
  const p = UIState.human;
  if (!p) return;
  const sp = document.getElementById('self-panel');
  if (sp) sp.classList.toggle('chained', !!(p.alive && p.chained));   /* 铁索环绕自身面板 */
  const id = IDENTITY[p.identity];
  document.getElementById('self-identity').innerHTML =
    `<span class="id-badge big" style="border-color:${id.color};color:${id.color}">${id.name}</span>
     <span class="self-name">${p.name}</span>`;
  document.getElementById('self-hp').innerHTML = `<span class="hearts">${hpHearts(p)}</span> <span class="hp-num">${p.hp}/${p.maxHp}</span>`;
  document.getElementById('self-eq').innerHTML =
    equipChips(p) + (p.chained ? `<span class="chip chain">🔗连环</span>` : '') ||
    '<span class="dim">（无装备）</span>';
  if (!document.getElementById('self-eq').innerHTML.trim()) document.getElementById('self-eq').innerHTML = '<span class="dim">（无装备）</span>';
  document.getElementById('self-judge').innerHTML =
    p.judgments.map(j => `<span class="chip judge-chip" title="${CARD_INFO[j.name].desc}">${j.name}</span>`).join('') || '<span class="dim">（判定区空）</span>';

  /* 手牌 */
  const hand = document.getElementById('hand-area');
  hand.innerHTML = '';
  p.hand.forEach(card => {
    const el = makeCardEl(card);
    const myTurn = G.players[G.turnIdx] === p && G.phase === '出牌阶段';
    if (myTurn && !UIState.busy) {
      const pb = playability(p, card);
      if (!pb.ok) el.classList.add('dim');
      if (UIState.sel === card) el.classList.add('picked');
      el.addEventListener('click', () => onHandClick(card));
    } else el.classList.add('dim');
    hand.appendChild(el);
  });

  /* 蛇矛按钮 */
  const smBtn = document.getElementById('btn-shemao');
  const w = p.equips.weapon;
  const canSheMao = w && w.name === '丈八蛇矛' && p.hand.length >= 2 && !UIState.busy
    && G.players[G.turnIdx] === p && G.phase === '出牌阶段'
    && (p.equips.weapon.name === '诸葛连弩' || p.shaUsed < 1)
    && othersOf(p).some(t => inShaRange(p, t));
  smBtn.classList.toggle('hidden', !canSheMao);

  /* 结束按钮 */
  const endBtn = document.getElementById('btn-end');
  endBtn.disabled = !(G.players[G.turnIdx] === p && G.phase === '出牌阶段' && !UIState.busy);
  endBtn.classList.toggle('hidden', !(G.players[G.turnIdx] === p && G.phase === '出牌阶段'));
}

/* ============================ 交互：手牌与目标 ============================ */
function toastMsg(text) {
  const t = document.getElementById('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2200);
}

function onHandClick(card) {
  if (UIState.busy) return;
  const p = UIState.human;
  const pb = playability(p, card);
  if (!pb.ok) { toastMsg(pb.why); return; }
  resetSelection();
  UIState.sel = card;
  UIState.pb = pb;

  if (pb.mode === 'tiesuo') { askTieSuoMode(card); return; }
  if (pb.mode === 'targets') {
    UIState.targeting = { min: pb.min, max: pb.max, candidates: pb.candidates };
    UIState.targets = [];
    showTargetHint(`请选择【${card.name}】的目标${pb.max > 1 ? `（可选 1~${pb.max} 个）` : ''}`);
    updateAll();
    return;
  }
  /* self / confirm：直接确认框 */
  showTargetHint(`确认使用【${card.name}】？`);
  setBannerButtons(true);
  updateAll();
}

function onSeatClick(p) {
  if (UIState.busy || !UIState.targeting) return;
  if (!UIState.targeting.candidates.includes(p) || !p.alive) return;
  const tgt = UIState.targeting;

  /* 通用点选（如丈八蛇矛目标） */
  if (tgt._resolve) {
    const r = tgt._resolve;
    UIState.targeting = null; UIState.targets = [];
    showTargetHint('');
    r([p]);
    return;
  }

  /* 借刀杀人：第一步选持刀者 A，第二步选 A 要攻击的 B */
  if (UIState.pb && UIState.pb.borrow && !UIState.borrowA) {
    UIState.borrowA = p;
    UIState.targets = [p];
    const bs = othersOf(p).filter(b => inShaRange(p, b));
    UIState.targeting = { min: 1, max: 1, candidates: bs };
    showTargetHint(`${pName(p)} 将被借刀：请选择其需使用【杀】的目标 B（不能是 A 自己）`);
    updateAll();
    return;
  }
  if (UIState.pb && UIState.pb.borrow && UIState.borrowA) {
    UIState.targets = [UIState.borrowA, p];
    confirmPlay();
    return;
  }

  if (tgt.max === 1) {
    UIState.targets = [p];
    confirmPlay();
    return;
  }
  /* 多目标（方天画戟 / 铁索连环） */
  if (UIState.targets.includes(p)) UIState.targets = UIState.targets.filter(x => x !== p);
  else if (UIState.targets.length < tgt.max) UIState.targets.push(p);
  setBannerButtons(UIState.targets.length >= tgt.min);
  const hint = document.getElementById('target-hint');
  hint.textContent = `已选 ${UIState.targets.length}/${tgt.min}~${tgt.max} 名目标，点击「确认使用」生效`;
  updateAll();
}

async function askTieSuoMode(card) {
  const mode = await showModal({
    title: '【铁索连环】',
    prompt: '请选择使用方式：',
    buttons: [
      { label: '连环（横置/重置 1~2 名角色）', value: 'use', primary: true },
      { label: '重铸（弃置此牌并摸一张牌）', value: 'recast' },
      { label: '取消', value: null },
    ],
  });
  if (mode === null) { resetSelection(); updateAll(); return; }
  if (mode === 'recast') { await doPlay(card, [], { tiesuoMode: 'recast' }); return; }
  UIState.tieSuoExtra = { tiesuoMode: 'use' };
  UIState.targeting = { min: 1, max: 2, candidates: alivePlayers() };
  UIState.targets = [];
  showTargetHint('请选择 1~2 名角色横置/重置（可含自己），选好后点击「确认使用」');
  updateAll();
}

function showTargetHint(text) {
  const el = document.getElementById('target-hint');
  if (el) el.textContent = text;
}

function setBannerButtons(show) {
  const bar = document.getElementById('confirm-bar');
  bar.classList.toggle('hidden', !show);
}

function resetSelection() {
  UIState.sel = null; UIState.pb = null; UIState.targets = [];
  UIState.borrowA = null; UIState.targeting = null; UIState.sheMao = null;
  UIState.tieSuoExtra = null;
  setBannerButtons(false);
  showTargetHint('');
}

async function doPlay(card, targets, extra) {
  const p = UIState.human;
  if (window.Net && Net.clientMode && Net.inGame) {
    /* 联机客户端：本地只做选择，执行交给房主（快照回包后解锁） */
    UIState.busy = true;
    resetSelection();
    updateAll();
    if (Net._playQid != null) {
      const qid = Net._playQid;
      Net._playQid = null;
      Net.send({ t: 'ans', qid, value: { card: card.uid, targets: (targets || []).map(x => x.idx), extra: extra || {} } });
    }
    return;
  }
  UIState.busy = true;
  resetSelection();
  updateAll();
  try { await playCard(p, card, targets || [], extra || {}); }
  catch (e) { console.error(e); }
  UIState.busy = false;
  if (G.over || !p.alive) endPlayPhase();
  updateAll();
}

function confirmPlay() {
  const card = UIState.sel;
  if (!card || !UIState.pb) return;
  const t = UIState.targets.slice();
  const pb = UIState.pb;
  if (pb.mode === 'targets' && t.length < pb.min) return;
  doPlay(card, t, UIState.tieSuoExtra);
}

/* 人类出牌阶段主循环（Promise 由「结束出牌阶段」或死亡/终局触发） */
function humanPlayPhase(p) {
  return new Promise(resolve => {
    UIState.endResolve = resolve;
    updateAll();
  });
}
function endPlayPhase() {
  if (window.Net && Net.clientMode && Net.inGame && Net._playQid != null) {
    /* 联机客户端：结束出牌阶段 → 通知房主 */
    const qid = Net._playQid;
    Net._playQid = null;
    UIState.busy = true;
    resetSelection();
    updateAll();
    Net.send({ t: 'ans', qid, value: { end: true } });
    return;
  }
  if (UIState.endResolve) {
    const r = UIState.endResolve;
    UIState.endResolve = null;
    resetSelection();
    r();
  }
}

/* 丈八蛇矛：两牌当杀 */
async function startSheMao() {
  const p = UIState.human;
  if (UIState.busy) return;
  const picks = await showModal({
    title: '【丈八蛇矛】',
    prompt: '请选择两张手牌当【杀】使用：',
    cards: p.hand.map(c => ({ card: c })),
    multiSelect: true, need: 2,
    buttons: [{ label: '确认（选满 2 张后可用）', value: '__pick', primary: true, disabled: true }, { label: '取消', value: null }],
  });
  if (!picks || picks.length !== 2) return;
  const targets = await pickTargetsInteractive({
    candidates: othersOf(p).filter(t => inShaRange(p, t)),
    min: 1, max: 1,
    hint: '请选择【杀】的目标',
  });
  if (!targets) return;
  if (window.Net && Net.clientMode && Net.inGame && Net._playQid != null) {
    /* 联机客户端：蛇矛发牌交给房主执行 */
    const qid = Net._playQid;
    Net._playQid = null;
    UIState.busy = true;
    updateAll();
    Net.send({ t: 'ans', qid, value: { sheMao: picks.map(x => x.card.uid), targets: targets.map(x => x.idx) } });
    return;
  }
  UIState.busy = true;
  const [c1, c2] = picks.map(x => x.card);
  [c1, c2].forEach(c => { removeCard(p, c); toDiscard(c); });
  const virt = { ...c1, name: '杀', nature: 'normal', cat: 'basic', equipSub: null };
  log(`${pName(p)} 发动【丈八蛇矛】：将两张手牌当【杀】使用。`, 'weapon');
  p.shaUsed++;
  await useSha(p, virt, targets, { drunk: p.drunk });
  UIState.busy = false;
  updateAll();
}

/* 目标点选（通用：等待玩家点击座位） */
function pickTargetsInteractive(opts) {
  return new Promise(resolve => {
    UIState.targeting = { ...opts, candidates: opts.candidates };
    UIState.targets = [];
    UIState.targeting._resolve = resolve;
    showTargetHint(opts.hint || '请点击座位选择目标');
    updateAll();
  });
}

/* 无懈可击 5 秒倒计时响应窗：返回 {promise, cancel}（cancel 由引擎在读条结束时调用） */
function askWuxieDialog(p, ctx) {
  let settled = false;
  let resolveFn = null;
  const promise = new Promise(resolve => { resolveFn = resolve; });
  const finish = v => { if (!settled) { settled = true; closeModal(); resolveFn(v); } };
  const wuxie = p.hand.find(c => c.name === '无懈可击');
  if (!wuxie) { resolveFn(null); return { promise, cancel() {} }; }
  const root = document.getElementById('modal-root');
  root.classList.remove('hidden');
  root.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'modal-box';
  box.innerHTML = `
    <div class="modal-title">【无懈可击】响应</div>
    <div class="modal-prompt">${pName(ctx.user)} 的【${ctx.trick.name}】${ctx.target && ctx.target !== p ? `指向 ${pName(ctx.target)}` : ''}${ctx.countering ? '（这是一次反抵）' : ''}，是否使用【无懈可击】抵消？</div>
    <div class="modal-timer"><div class="modal-timer-fill"></div></div>
    <div class="modal-hint">读条结束未响应视为放弃</div>
    <div class="modal-btns">
      <button class="btn-primary" id="wx-use">使用【无懈可击】</button>
      <button id="wx-skip">放弃</button>
    </div>`;
  root.appendChild(box);
  box.querySelector('#wx-use').addEventListener('click', () => finish(wuxie));
  box.querySelector('#wx-skip').addEventListener('click', () => finish(null));
  const timer = setTimeout(() => finish(null), 5000);
  return { promise, cancel() { clearTimeout(timer); finish(null); } };
}

/* ============================ Bridge ============================ */
const Bridge = {
  appendLog(msg, cls) {
    if (G.frozen || G.fast) return;
    if (window.Net && Net.hosting && Net.inGame) Net.pushLog(msg, cls);   /* 联机：日志同步给成员 */
    const list = document.getElementById('log-list');
    if (!list) return;
    const el = document.createElement('div');
    el.className = 'log-item ' + (cls || '');
    el.textContent = msg;
    list.appendChild(el);
    list.scrollTop = list.scrollHeight;
  },
  refresh() {
    if (G.fast) return;
    if (window.Net && Net.hosting && Net.inGame) Net.broadcastSnap();   /* 联机：状态快照广播 */
    updateAll();
  },
  setPhase(text) {
    if (G.frozen || G.fast) return;
    const b = document.getElementById('phase-banner');
    if (b) b.textContent = text;
  },
  flashDamage(p) {
    if (G.frozen || G.fast || stalePlayer(p)) return;
    const seat = document.getElementById(`seat-${p.idx}`);
    if (seat) { seat.classList.add('hit'); setTimeout(() => seat.classList.remove('hit'), 600); }
  },
  notifyPlay(p, card) {
    if (G.frozen || G.fast || stalePlayer(p)) return;
    const j = document.getElementById('judge-display');
    if (!j) return;
    clearTimeout(j._timer);
    j.innerHTML = `<div class="play-toast">${pName(p)} 使用 ${cardLabel(card)}</div>`;
    j._timer = setTimeout(() => { j.innerHTML = ''; }, 1500);
  },

  /* 无懈可击全场读条（返回隐藏函数；与 notifyPlay/showJudge 共用 judge-display 并互斥） */
  showWuxieBar(cur, depth) {
    if (G.frozen || G.fast || (cur.user && stalePlayer(cur.user))) return () => {};
    const j = document.getElementById('judge-display');
    if (!j) return () => {};
    clearTimeout(j._timer);
    j.innerHTML = `<div class="wuxie-bar">
      <div class="wuxie-bar-title">无懈可击响应中${depth > 0 ? '（反抵）' : ''}…</div>
      <div class="wuxie-bar-track"><div class="wuxie-bar-fill"></div></div>
      <div class="wuxie-bar-sub">${pName(cur.user)} 的【${cur.trick.name}】${cur.target ? ` → ${pName(cur.target)}` : ''}</div>
    </div>`;
    const hide = () => { clearTimeout(j._timer); j.innerHTML = ''; };
    j._timer = setTimeout(hide, 5000);
    return hide;
  },

  async showJudge(p, card, reason) {
    if (G.frozen || G.fast || stalePlayer(p)) return;
    const j = document.getElementById('judge-display');
    if (j) { clearTimeout(j._timer); j.innerHTML = ''; }   /* 与中央读条/提示互斥：清除中央残留 */
    /* 判定牌展示在屏幕右侧固定面板 */
    const panel = document.getElementById('judge-panel');
    if (!panel) return;
    panel.classList.remove('hidden');
    panel.innerHTML = `<div class="judge-wrap">
      <div class="judge-title">${pName(p)} 为【${reason}】进行判定</div>
      ${makeCardEl(card).outerHTML}
    </div>`;
    await delay(1400);
    panel.classList.add('hidden');
    panel.innerHTML = '';
  },

  showGameOver() {
    if (!G.frozen && !G.fast) {
      if (window.Net && Net.hosting && Net.inGame) Net.broadcastGameOver();   /* 联机：终局同步 */
      showGameOverOverlay();
    }
  },

  /* ---------- 决策询问：人类弹窗 / 远程成员回传 / AI 决策 ---------- */
  async humanPlayPhase(p) {
    if (stalePlayer(p)) return;   /* 旧局残留调用直接结束 */
    if (p.remote) return Net.remotePlayPhase(p);   /* 联机远程成员：host 校验执行 */
    return humanPlayPhase(p);
  },

  async askBool(p, ctx) {
    if (G.frozen || stalePlayer(p)) return false;
    if (!p.isHuman) return AI.askBool(p, ctx);
    if (p.remote) return Net.askRemote(p, { kind: 'bool', type: ctx.type, prompt: ctx.prompt });
    const labels = {
      dodge: { title: '是否使用【闪】？', yes: '使用【闪】', no: '不闪' },
      bagua: { title: '是否发动【八卦阵】判定？', yes: '发动判定', no: '不发动' },
      guanshifu: { title: '【贯石斧】', yes: '弃两张牌，强制命中', no: '放弃' },
      hanbing: { title: '【寒冰剑】', yes: '防止伤害，改为弃置其两张牌', no: '正常造成伤害' },
      zhuque: { title: '【朱雀羽扇】', yes: '改为火焰伤害', no: '保持普通伤害' },
    };
    const l = labels[ctx.type] || { title: ctx.prompt, yes: '确认', no: '取消' };
    const r = await showModal({
      title: l.title, prompt: ctx.prompt,
      buttons: [{ label: l.yes, value: true, primary: true }, { label: l.no, value: false }],
    });
    return r === true;
  },

  async askSave(p, target, opts) {
    if (G.frozen || stalePlayer(p)) return null;
    if (!p.isHuman) return AI.askSave(p, target, opts);
    if (p.remote) return Net.askRemote(p, {
      kind: 'save', self: p === target, targetIdx: target.idx, targetName: target.name,
      peach: !!opts.peach, jiu: !!opts.jiu,
    });
    const buttons = [];
    if (opts.peach) buttons.push({ label: '使用【桃】救 ' + target.name, value: 'peach', primary: true });
    if (opts.jiu) buttons.push({ label: '使用【酒】自救', value: 'jiu', primary: true });
    buttons.push({ label: '不救', value: null });
    return await showModal({
      title: p === target ? '你处于濒死状态！' : `${target.name} 处于濒死状态！`,
      prompt: p === target ? '是否使用【桃】/【酒】回复 1 点体力？' : '是否对其使用【桃】？',
      buttons,
    });
  },

  /* 无懈可击响应：返回 {promise, cancel}（本地人类弹 5 秒倒计时窗；远程成员走网络；AI 由引擎读条竞速另行调用） */
  askWuxie(p, ctx) {
    if (G.frozen || stalePlayer(p) || !p.isHuman)
      return { promise: Promise.resolve(null), cancel() {} };
    if (p.remote) return Net.askRemoteWuxie(p, ctx);
    return askWuxieDialog(p, ctx);
  },

  async askPlayOutSha(p, ctx) {
    if (G.frozen || stalePlayer(p)) return false;
    if (!p.isHuman) return AI.askPlayOutSha(p, ctx);
    if (p.remote) return Net.askRemote(p, {
      kind: 'playOutSha', type: ctx.type, need: ctx.need || null,
      otherName: ctx.other ? ctx.other.name : '',
      targetName: ctx.target ? ctx.target.name : '',
      userName: ctx.user ? ctx.user.name : '',
      prompt: ctx.prompt || '',
    });
    /* 标题按响应类型惰性构造：对象字面量会立即求值所有分支，
     * 而 AOE 场景 ctx 没有 other 字段，直接构造会 pName(undefined) 崩溃 */
    let title = ctx.prompt;
    if (ctx.type === 'duel') title = `【决斗】：是否打出一张【杀】回应 ${pName(ctx.other)}？`;
    else if (ctx.type === 'aoe') title = `【${ctx.need === '杀' ? '南蛮入侵' : '万箭齐发'}】：是否打出一张【${ctx.need}】？`;
    else if (ctx.type === 'jiedao') title = `【借刀杀人】：是否对 ${pName(ctx.target)} 使用一张【杀】？否则将武器交给 ${pName(ctx.user)}`;
    return await showModal({
      title,
      prompt: ctx.prompt || '',
      buttons: [
        { label: '打出', value: true, primary: true },
        { label: '不打出', value: false },
      ],
    });
  },

  async askShaFollow(p, ctx) {
    if (G.frozen || stalePlayer(p)) return false;
    if (!p.isHuman) return AI.askShaFollow(p, ctx);
    if (p.remote) return Net.askRemote(p, { kind: 'shaFollow', prompt: ctx.prompt });
    return await showModal({
      title: '【青龙偃月刀】',
      prompt: ctx.prompt,
      buttons: [
        { label: '再使用一张【杀】', value: true, primary: true },
        { label: '取消', value: false },
      ],
    });
  },

  async chooseHandCard(p, ctx) {
    if (G.frozen || stalePlayer(p)) return null;
    if (!p.isHuman) return AI.chooseHandCard(p, ctx);
    if (p.remote) {
      const cards = ctx.type === 'huogong-show' ? p.hand : (ctx.matches || []);
      const uid = await Net.askRemote(p, { kind: 'hand1', type: ctx.type, prompt: ctx.prompt, cards: cards.map(cardNetDef) });
      return uid != null ? cards.find(c => c.uid === uid) || null : null;
    }
    const r = await showModal({
      title: ctx.type === 'huogong-show' ? '【火攻】：展示手牌' : '【火攻】：弃置同花色手牌',
      prompt: ctx.prompt,
      cards: (ctx.type === 'huogong-show' ? p.hand : ctx.matches).map(c => ({ card: c })),
      buttons: ctx.type === 'huogong-show' ? [] : [{ label: '放弃（不弃牌）', value: null }],
    });
    return r && r.card ? r.card : null;
  },

  async chooseHandCards(p, ctx) {
    if (G.frozen || stalePlayer(p)) return null;
    if (!p.isHuman) return AI.chooseHandCards(p, ctx);
    if (p.remote) {
      const uids = await Net.askRemote(p, { kind: 'handN', prompt: ctx.prompt, need: ctx.need, cards: p.hand.map(cardNetDef) });
      if (!uids || !uids.length) return null;
      return uids.map(u => p.hand.find(c => c.uid === u)).filter(Boolean);
    }
    const r = await showModal({
      title: '请选择手牌',
      prompt: ctx.prompt,
      cards: p.hand.map(c => ({ card: c })),
      multiSelect: true, need: ctx.need,
      buttons: [
        { label: `确认弃置（选满 ${ctx.need} 张后可用）`, value: '__pick', primary: true, disabled: true },
      ],
    });
    return r ? r.map(x => x.card) : null;
  },

  async chooseCardsFromRegions(p, ctx) {
    if (G.frozen || stalePlayer(p)) return null;
    if (!p.isHuman) return AI.chooseCardsFromRegions(p, ctx);
    if (p.remote) {
      /* 远程成员：枚举候选牌（他选手牌只发背面），回传索引映射回真实卡牌 */
      const owner = ctx.owner || p;
      const items = [];
      const zones = ctx.zones || [];
      if (zones.includes('hand') && owner.hand.length)
        owner.hand.forEach(c => items.push({ card: c, hidden: owner !== p, label: '手牌' }));
      if (zones.includes('weapon') && owner.equips.weapon && !(ctx.exclude || []).includes(owner.equips.weapon)) items.push({ card: owner.equips.weapon, label: '武器' });
      if (zones.includes('armor') && owner.equips.armor) items.push({ card: owner.equips.armor, label: '防具' });
      if (zones.includes('horses')) {
        if (owner.equips.horseP) items.push({ card: owner.equips.horseP, label: '+1坐骑' });
        if (owner.equips.horseM) items.push({ card: owner.equips.horseM, label: '-1坐骑' });
      }
      if (zones.includes('judge')) owner.judgments.forEach(c => items.push({ card: c, label: '判定区' }));
      if (!items.length) return [];
      const idxs = await Net.askRemote(p, {
        kind: 'region', type: ctx.type, prompt: ctx.prompt, need: ctx.need || 1,
        ownerName: owner !== p ? owner.name : '',
        items: items.map(it => ({ label: it.label, hidden: !!it.hidden, def: it.hidden ? null : cardNetDef(it.card) })),
      });
      if (!idxs) return null;
      const arr = Array.isArray(idxs) ? idxs : [idxs];
      const cards = arr.map(i => items[i] && items[i].card).filter(Boolean);
      return cards.length ? cards : null;
    }
    const owner = ctx.owner || p;
    const items = [];
    const zones = ctx.zones || [];
    if (zones.includes('hand') && owner.hand.length)
      owner.hand.forEach(c => items.push({ card: c, hidden: owner !== p, label: owner !== p ? '手牌' : '手牌' }));
    if (zones.includes('weapon') && owner.equips.weapon && !(ctx.exclude || []).includes(owner.equips.weapon)) items.push({ card: owner.equips.weapon, label: '武器' });
    if (zones.includes('armor') && owner.equips.armor) items.push({ card: owner.equips.armor, label: '防具' });
    if (zones.includes('horses')) {
      if (owner.equips.horseP) items.push({ card: owner.equips.horseP, label: '+1坐骑' });
      if (owner.equips.horseM) items.push({ card: owner.equips.horseM, label: '-1坐骑' });
    }
    if (zones.includes('judge')) owner.judgments.forEach(c => items.push({ card: c, label: '判定区' }));
    if (!items.length) return [];
    const r = await showModal({
      title: ctx.type === 'takeFrom' ? '获得一张牌' : '选择要弃置的牌',
      prompt: ctx.prompt + (owner !== p ? `（目标：${owner.name}）` : '（你自己的牌）'),
      cards: items,
      multiSelect: (ctx.need || 1) > 1,
      need: ctx.need || 1,
      buttons: (ctx.type === 'discard2')
        ? [{ label: `确认（选满后可用）`, value: '__pick', primary: true, disabled: true }, { label: '取消', value: null }]
        : [{ label: `确认（选满后可用）`, value: '__pick', primary: true, disabled: true }],
    });
    if (!r) return null;
    const cards = (Array.isArray(r) ? r : [r]).map(x => x.card);
    return cards.length ? cards : null;
  },

  async chooseFromPool(p, ctx) {
    if (G.frozen || stalePlayer(p)) return null;
    if (!p.isHuman) return AI.chooseFromPool(p, ctx);
    if (p.remote) {
      const uid = await Net.askRemote(p, { kind: 'pool', prompt: ctx.prompt, pool: ctx.pool.map(cardNetDef) });
      return uid != null ? ctx.pool.find(c => c.uid === uid) || null : null;
    }
    /* 本地人类：中央亮牌区直接点选（亮牌区已由 resolveWuGu 先行亮出全部候选牌） */
    if (wuguCtx && wuguCtx.pool.length && ctx.pool.every(c => wuguCtx.pool.includes(c))) {
      return await new Promise(resolve => {
        UIState.wuguPick = { pool: ctx.pool, resolve };
        renderWuguBoard();
      });
    }
    /* 兜底：无亮牌区 → 弹窗选牌 */
    const r = await showModal({
      title: '【五谷丰登】',
      prompt: ctx.prompt,
      cards: ctx.pool.map(c => ({ card: c })),
      buttons: [],
    });
    return r && r.card ? r.card : null;
  },

  showWuGuBoard(pool, picks) {
    if (G.fast) return;   /* 训练局不渲染 */
    if (window.Net && Net.hosting && Net.inGame) Net.pushWuGu('show', pool, picks);
    wuguShow(pool, picks);
  },

  updateWuGuBoard(picks) {
    if (G.fast) return;
    if (window.Net && Net.hosting && Net.inGame) Net.pushWuGu('update', null, picks);
    wuguUpdate(picks);
  },

  hideWuGuBoard() {
    if (G.fast) return;
    if (window.Net && Net.hosting && Net.inGame) Net.pushWuGu('hide');
    wuguHide();
  },
};

/* 引擎层通过 window.Bridge 访问决策接口（const 声明不会自动挂载到 window） */
window.Bridge = Bridge;

/* ==================== 五谷丰登：中央亮牌区 ====================
 * 亮出牌堆顶人数张牌排成一行；某人选定后该牌变灰并标注「X号位」；
 * 轮到本地玩家/联机本人时牌变为可点选，点击即完成选择。
 * （位于 Bridge 对象外部：对象字面量内不能出现 let/function 语句） */
let wuguCtx = null;   /* { pool:[card], picks:[{uid, seat}] } */

function wuguShow(pool, picks = []) {
  wuguCtx = { pool, picks };
  renderWuguBoard();
}

function wuguUpdate(picks = []) {
  if (!wuguCtx) return;
  wuguCtx.picks = picks;
  renderWuguBoard();
}

function wuguHide() {
  wuguCtx = null;
  UIState.wuguPick = null;
  const b = document.getElementById('wugu-board');
  if (b) b.classList.add('hidden');
}

/* ====================== 弃牌/判定记录区（日志列上方） ====================== */
function appendDiscardLog(card, tag, byName) {
  if (G.fast || G.frozen) return;   /* 训练局/旧局中断不记录 */
  const list = document.getElementById('discard-log-list');
  if (!list) return;
  const item = document.createElement('div');
  item.className = 'discard-item';
  item.title = `${cardLabel(card)}${tag ? `（${tag}${byName ? ` · ${byName}` : ''}）` : ''}`;
  item.appendChild(makeCardEl(card));
  /* 花色点数 + 牌名行：属性杀显示为雷杀/火杀（牌数据 name 仍为「杀」，仅显示前缀） */
  const nat = card.nature === 'fire' ? '火' : (card.nature === 'thunder' ? '雷' : '');
  const suitCls = SUIT[card.suit].color === 'red' ? ' red' : '';
  item.insertAdjacentHTML('beforeend',
    `<div class="discard-name"><span class="discard-suit${suitCls}">${SUIT[card.suit].sym}${rankStr(card.rank)}</span> ${nat}${card.name}</div>
     <span class="discard-tag">${tag || '弃置'}</span>`);
  list.prepend(item);   /* 最新在上 */
  while (list.children.length > 40) list.removeChild(list.lastChild);   /* 保留最近 40 条 */
}

function clearDiscardLog() {
  const list = document.getElementById('discard-log-list');
  if (list) list.innerHTML = '';
}

function renderWuguBoard() {
  const board = document.getElementById('wugu-board');
  if (!board || !wuguCtx) return;
  board.classList.remove('hidden');
  const cardsEl = board.querySelector('#wugu-cards');
  const titleEl = board.querySelector('#wugu-title');
  cardsEl.innerHTML = '';
  const taken = new Map(wuguCtx.picks.map(x => [x.uid, x.seat]));
  const canPickNow = !!(UIState.wuguPick || (window.Net && Net.clientMode && Net._poolWait));
  let anyPickable = false;
  wuguCtx.pool.forEach(c => {
    const el = document.createElement('div');
    el.className = 'wugu-card';
    el.appendChild(makeCardEl(c));
    const seat = taken.get(c.uid);
    if (seat != null) {
      el.classList.add('taken');
      el.insertAdjacentHTML('beforeend', `<span class="wugu-owner-badge">${seat + 1}号位</span>`);
    } else if (canPickNow) {
      el.classList.add('pickable');
      anyPickable = true;
      el.addEventListener('click', () => onWuguCardClick(c));
    }
    cardsEl.appendChild(el);
  });
  if (titleEl) {
    titleEl.textContent = anyPickable
      ? '【五谷丰登】轮到你选牌：点击一张'
      : (wuguCtx.picks.length ? `【五谷丰登】已选 ${wuguCtx.picks.length} 张，等待其他玩家…` : '【五谷丰登】亮出的牌');
  }
}

function onWuguCardClick(card) {
  if (!wuguCtx || wuguCtx.picks.some(x => x.uid === card.uid) || !wuguCtx.pool.includes(card)) return;
  /* 联机 client：本地点选 → 回传 host（uid），并即时标注自己的号位 */
  if (window.Net && Net.clientMode && Net._poolWait) {
    const w = Net._poolWait;
    Net._poolWait = null;
    wuguCtx.picks = [...wuguCtx.picks, { uid: card.uid, seat: UIState.human ? UIState.human.idx : 0 }];
    renderWuguBoard();
    w(card.uid);
    return;
  }
  /* 本地单机人类：resolve 选择 */
  if (UIState.wuguPick) {
    const r = UIState.wuguPick.resolve;
    UIState.wuguPick = null;
    wuguCtx.picks = [...wuguCtx.picks, { uid: card.uid, seat: UIState.human ? UIState.human.idx : 0 }];
    renderWuguBoard();
    r(card);
  }
}

/* ============================ 规则面板 ============================ */
function openRules() {
  const root = document.getElementById('rules-root');
  root.classList.remove('hidden');
  root.innerHTML = `
    <div class="rules-box">
      <div class="rules-head">
        <span>三国杀 · 规则说明（军争牌堆 160 张）</span>
        <button id="rules-close">关闭</button>
      </div>
      <div class="rules-body">
        <div class="rules-tabs">${RULES_SECTIONS.map((s, i) =>
          `<button class="rules-tab" data-i="${i}">${s.title}</button>`).join('')}</div>
        <div class="rules-content" id="rules-content"></div>
      </div>
    </div>`;
  document.getElementById('rules-close').addEventListener('click', () => {
    root.classList.add('hidden'); root.innerHTML = '';
  });
  const content = document.getElementById('rules-content');
  const show = i => {
    content.innerHTML = RULES_SECTIONS[i].html;
    content.scrollTop = 0;
    document.querySelectorAll('.rules-tab').forEach(b => b.classList.toggle('on', b.dataset.i === String(i)));
    const slot = document.getElementById('deck-table-slot');
    if (slot && RULES_SECTIONS[i].key === 'deck') {
      const rows = deckTableRows();
      slot.innerHTML = `<table class="deck-table"><tr><th>花色</th><th>点数</th><th>牌名</th><th>类别</th><th>来源</th></tr>` +
        rows.map(r => `<tr><td class="${r.suit.color}">${r.suit.sym} ${r.suit.name}</td><td>${r.rank}</td><td>【${r.name}】</td><td>${r.cat}</td><td>${r.pack}</td></tr>`).join('') +
        `</table><p>共 ${rows.length} 张。</p>`;
    }
  };
  document.querySelectorAll('.rules-tab').forEach(b =>
    b.addEventListener('click', () => show(parseInt(b.dataset.i, 10))));
  show(0);
}

/* ============================ 终局面板 ============================ */
function showGameOverOverlay() {
  /* 终局面板与顶栏「重开」确认框层叠时会造成按钮互相遮挡，终局期间禁用重开 */
  const rb = document.getElementById('btn-restart');
  if (rb) rb.disabled = true;
  const root = document.getElementById('gameover-root');
  root.classList.remove('hidden');
  const winSide = G.winner ? G.winner.side : '';
  const rows = G.players.map(p => {
    const id = IDENTITY[p.identity];
    const win = (G.mode.kind === 'identity')
      ? ((winSide === 'zhu' && (id === IDENTITY.zhu.name || p.identity === 'zhu' || p.identity === 'zhong')) ||
         (winSide === 'fan' && p.identity === 'fan') ||
         (winSide === 'nei' && p.identity === 'nei'))
      : winSide === p.identity;
    return `<tr class="${win ? 'win-row' : ''}">
      <td>${p.name}${p === UIState.human ? '（你）' : ''}</td>
      <td style="color:${id.color}">${id.name}</td>
      <td>${p.alive ? '存活' : '阵亡'}</td>
      <td>${win ? '胜利' : '失败'}</td></tr>`;
  }).join('');
  root.innerHTML = `
    <div class="modal-box gameover-box">
      <div class="modal-title">${G.winner ? G.winner.text : '游戏结束'}</div>
      <table class="deck-table go-table"><tr><th>玩家</th><th>身份</th><th>状态</th><th>结果</th></tr>${rows}</table>
      <div class="modal-btns">
        <button id="go-again" class="btn-primary" style="${window.Net && Net.clientMode ? 'display:none' : ''}">再来一局（同模式）</button>
        <button id="go-back">${window.Net && Net.clientMode ? '返回房间' : '返回选场'}</button>
      </div>
    </div>`;
  document.getElementById('go-again').addEventListener('click', () => {
    root.classList.add('hidden');
    restartSameMode();
  });
  document.getElementById('go-back').addEventListener('click', () => {
    root.classList.add('hidden');
    backToModeSelect();
  });
}

/* ==================== 手牌区：单行展示 + 横向拖动/滚轮滚动 ==================== */
/* 整理手牌：按 杀/雷杀/火杀/闪/酒/桃/普通锦囊/延时锦囊/武器/防具/-1马/+1马 稳定排序 */
function handSortKey(c) {
  if (c.name === '杀') return c.nature === 'thunder' ? 2 : (c.nature === 'fire' ? 3 : 1);
  if (c.name === '闪') return 4;
  if (c.name === '酒') return 5;
  if (c.name === '桃') return 6;
  if (c.cat === 'trick') return 7;
  if (c.cat === 'delayed') return 8;
  if (c.cat === 'equip') {
    if (c.equipSub === 'weapon') return 9;
    if (c.equipSub === 'armor') return 10;
    if (c.equipSub === 'horseM') return 11;
    if (c.equipSub === 'horseP') return 12;
  }
  return 13;
}
function sortHandCards(p) {
  if (!p || !p.hand) return;
  p.hand.sort((a, b) => handSortKey(a) - handSortKey(b));   /* Array.sort 稳定：同类别保持原顺序 */
  refresh();
  if (window.Net && Net.hosting && Net.inGame) Net.scheduleSnap();   /* 联机：手牌顺序同步给远程玩家 */
}
(function enableHandDrag() {
  const hand = document.getElementById('hand-area');
  if (!hand) return;
  let down = false, moved = false, startX = 0, startLeft = 0;
  hand.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    down = true; moved = false;
    startX = e.clientX; startLeft = hand.scrollLeft;
  });
  window.addEventListener('pointermove', e => {
    if (!down) return;
    const dx = e.clientX - startX;
    if (!moved && Math.abs(dx) > 5) { moved = true; hand.classList.add('dragging'); }
    if (moved) hand.scrollLeft = startLeft - dx;
  });
  window.addEventListener('pointerup', () => {
    if (down && moved) {
      /* 本次是拖动而非点击：拦截紧随其后的 click，避免误选手牌 */
      const stop = ev => { ev.stopPropagation(); ev.preventDefault(); };
      hand.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => hand.removeEventListener('click', stop, true), 0);
    }
    down = false; moved = false;
    hand.classList.remove('dragging');
  });
  /* 鼠标滚轮直接横向滚动手牌 */
  hand.addEventListener('wheel', e => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      hand.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });
})();
