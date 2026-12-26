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
  guessMarks: {},       /* 身份场推测标记：{[player.idx]: 'zhong'|'nei'|'fan'}（仅自己可见，新局重置） */
  playExtra: null,      /* 出牌意图附加：{asOverride:null}=按原牌（装备），避免被奇袭转化劫持 */
  pick: null,           /* 手牌区点选模式：{cards,equips,min,max,picked,prompt,allowCancel,_resolve} */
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

    if (opts.html) {
      const d = document.createElement('div');
      d.className = 'modal-html';
      d.innerHTML = opts.html;
      box.appendChild(d);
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
            const minN = opts.minPick != null ? opts.minPick : opts.need;
            if (ok) ok.disabled = picked.length < minN;
            if (hintEl) hintEl.textContent = opts.need != null ? `已选 ${picked.length} / ${opts.need}` : `已选 ${picked.length} 张`;
          } else { closeModal(); resolve(opts.multiSelect ? [item] : item); }
        });
      });
      box.appendChild(grid);
    }

    if (opts.multiSelect) {
      hintEl = document.createElement('div');
      hintEl.className = 'modal-hint';
      hintEl.textContent = opts.need != null ? `已选 ${picked.length} / ${opts.need}` : '已选 0 张';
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

/* ============================ 武将图鉴 / 选将 ============================ */
const KINGDOM_META = {
  wei: { name: '魏', cls: 'k-wei' },
  shu: { name: '蜀', cls: 'k-shu' },
  wu: { name: '吴', cls: 'k-wu' },
  qun: { name: '群', cls: 'k-qun' },
};

/* 图鉴体力珠（官方风：绿珠列 = 体力上限） */
function heroBeadsHTML(hp) {
  let s = '';
  for (let i = 0; i < hp; i++) s += '<i></i>';
  return s;
}

/* 官方风竖卡：左势力竖条（章+竖名）+ 原画 + 体力珠列 + 卡下称号 */
function heroCardHTML(h) {
  const meta = KINGDOM_META[h.kingdom];
  return `<div class="hx-cell"><div class="hero-card ready" data-id="${h.id}">
    <img src="assets/heroes/${h.id}.jpg" alt="${h.name}" draggable="false">
    <div class="hx-rail kb-${h.kingdom}"><span class="hx-k">${meta.name}</span><span class="hx-vname">${h.name}</span></div>
    <div class="hx-beads">${heroBeadsHTML(h.hp)}</div>
  </div><div class="hx-sub">${h.title}</div></div>`;
}

/* 武将图鉴（官方风）：羊皮纸底 + 左侧扩展包导航（标准包 / 神话再临·风包） + 菱形标题条 + 官方竖卡网格 */
function openHeroesPanel() {
  document.getElementById('screen-mode').classList.add('hidden');
  document.getElementById('screen-heroes').classList.remove('hidden');
  const list = document.getElementById('heroes-list');
  const std = HEROES.filter(h => h.pack !== 'wind');
  const wind = HEROES.filter(h => h.pack === 'wind');
  list.innerHTML = `
    <div class="hx-layout">
      <div class="hx-nav">
        <div class="hx-nav-item active" data-g="std">标准包<small>${std.length} 名</small></div>
        <div class="hx-nav-item hx-nav-parent" data-g="sml">神话再临</div>
        <div class="hx-nav-item hx-nav-sub" data-g="wind">风包<small>${wind.length} 名</small></div>
      </div>
      <div class="hx-main">
        <div class="hx-titlebar"><i></i><span id="hx-title"></span><i></i></div>
        <div id="hx-grid" class="hero-grid"></div>
      </div>
    </div>`;
  const GROUPS = {
    std: { title: `标准包　${std.length} 名`, arr: std },
    sml: { title: `神话再临　${wind.length} 名`, arr: wind },
    wind: { title: `神话再临 · 风包　${wind.length} 名`, arr: wind },
  };
  const renderGroup = (title, arr) => {
    list.querySelector('#hx-title').textContent = title;
    const grid = list.querySelector('#hx-grid');
    grid.innerHTML = arr.map(heroCardHTML).join('');
    grid.querySelectorAll('.hero-card').forEach(el =>
      el.addEventListener('click', () => showHeroDetail(el.dataset.id)));
  };
  list.querySelectorAll('.hx-nav-item').forEach(n =>
    n.addEventListener('click', () => {
      list.querySelectorAll('.hx-nav-item').forEach(m => m.classList.toggle('active', m === n));
      const g = GROUPS[n.dataset.g];
      renderGroup(g.title, g.arr);
    }));
  renderGroup(GROUPS.std.title, GROUPS.std.arr);   /* 默认展示标准包 */
}

function showHeroDetail(id) {
  const h = heroById(id);
  if (!h) return;
  const meta = KINGDOM_META[h.kingdom];
  /* 技能类型标：描述含“主公技”→主 / “锁定技”→锁（官方风类型章） */
  const stag = s => s.desc.includes('主公技') ? '主' : s.desc.includes('锁定技') ? '锁' : '';
  document.querySelectorAll('.hx-overlay').forEach(o => o.remove());
  const ov = document.createElement('div');
  ov.className = 'hx-overlay';
  ov.innerHTML = `
    <div class="hx-panel">
      <div class="hx-head">
        <span class="hx-k-big kb-${h.kingdom}">${meta.name}</span>
        <div class="hx-head-t"><span class="hx-name">${h.name}</span><span class="hx-htitle">${h.title}</span></div>
        <div class="hx-head-meta"><span class="hx-beads">${heroBeadsHTML(h.hp)}</span>
          <span class="hx-meta-txt">${meta.name}势力 · 体力 ${h.hp} · ${h.gender === 'female' ? '女' : '男'}将</span></div>
      </div>
      <div class="hx-skills">
        ${h.skills.map(s => `<div class="hx-skill"><span class="hx-sname">${s.name}</span>` +
          (stag(s) ? `<b class="hx-stag">${stag(s)}</b>` : '') +
          `<p>${s.desc}</p></div>`).join('')}
      </div>
    </div>`;
  ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
  document.body.appendChild(ov);
}

/* 开局选将：takenIds（数组引用，联机时随他端选择增长）中的武将变灰显示「已选择」；
 * 联机时他端选择后 net.js 派发 'sgs-heroes-update' 事件，弹窗自动重绘灰名单。
 * 返回所选 heroId；点「取消」返回 null（单机视为放弃开局，联机重新弹出选将窗） */
function uiPickHeroDialog(takenIds) {
  return new Promise(resolve => {
    const root = document.getElementById('modal-root');
    root.classList.remove('hidden');
    root.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'modal-box hero-pick-box';
    box.innerHTML = `
      <div class="modal-title">选择武将</div>
      <div class="modal-prompt">选择一名开局武将（他人已选的武将变灰，不能再选）：</div>
      <div class="hero-grid hero-pick-grid"></div>
      <div class="modal-btns">
        <button id="hero-pick-cancel">取消</button>
        <button id="hero-pick-random" class="btn-primary">🎲 随机选择</button>
      </div>`;
    root.appendChild(box);
    const grid = box.querySelector('.hero-pick-grid');
    const pool = HEROES.filter(h => h.ready);
    const available = () => pool.filter(h => !takenIds.includes(h.id));
    const render = () => {
      const card = h => {
        const taken = takenIds.includes(h.id);
        const meta = KINGDOM_META[h.kingdom];
        /* 仿图鉴竖卡结构（hx-cell 包裹），不显示武将称号 */
        return `<div class="hx-cell"><div class="hero-card${taken ? ' taken' : ' ready'}" data-id="${h.id}">
          <img src="assets/heroes/${h.id}.jpg" alt="${h.name}" draggable="false">
          <div class="hx-rail kb-${h.kingdom}"><span class="hx-k">${meta.name}</span><span class="hx-vname">${h.name}</span></div>
          <div class="hx-beads">${heroBeadsHTML(h.hp)}</div>
          ${taken ? '<span class="hero-flag">已选择</span>' : ''}
        </div></div>`;
      };
      /* 按扩展包分组：标准包在前，神话再临·风包在后 */
      const std = pool.filter(h => h.pack !== 'wind');
      const wind = pool.filter(h => h.pack === 'wind');
      grid.innerHTML =
        `<div class="pick-group-label">标准包</div>` + std.map(card).join('') +
        `<div class="pick-group-label pick-group-label2">神话再临 · 风包</div>` + wind.map(card).join('');
      grid.querySelectorAll('.hero-card:not(.taken)').forEach(el => {
        el.addEventListener('click', () => {
          window.removeEventListener('sgs-heroes-update', render);
          closeModal();
          resolve(el.dataset.id);
        });
      });
    };
    render();
    window.addEventListener('sgs-heroes-update', render);
    box.querySelector('#hero-pick-random').addEventListener('click', () => {
      const av = available();
      if (!av.length) return;
      window.removeEventListener('sgs-heroes-update', render);
      closeModal();
      resolve(av[Math.floor(Math.random() * av.length)].id);
    });
    box.querySelector('#hero-pick-cancel').addEventListener('click', () => {
      window.removeEventListener('sgs-heroes-update', render);
      closeModal();
      resolve(null);
    });
  });
}

/* ============================ 卡牌渲染 ============================ */
function makeCardEl(card, mini) {
  const el = document.createElement('div');
  const suit = SUIT[card.suit];
  el.className = `gcard ${suit.color} cat-${card.cat}` + (mini ? ' mini' : '');
  /* 属性【杀】（火 / 雷）：官方牌面为对应色"杀"字 + 属性小标 */
  const isAttrSha = card.name === '杀' && card.nature && card.nature !== 'normal';
  const nm = isAttrSha ? '杀' : card.name;
  /* 牌名排版：<=2 字单行；>=3 字拆两行（前 2 字 + 余字），横排楷体 */
  const nameHTML = nm.length <= 2 ? nm : `${nm.slice(0, 2)}<i>${nm.slice(2)}</i>`;
  const elem = isAttrSha ? `<span class="gc-elem">${card.nature === 'fire' ? '火' : '雷'}</span>` : '';
  /* 类别章：基本 / 锦囊（延时锦囊带 ◖ 标）/ 装备（⚔武器 🛡防具 🐎坐骑） */
  const catText = card.cat === 'basic' ? '基本' : card.cat === 'equip' ? '装备' : '锦囊';
  const catIcon = card.cat === 'delayed' ? '◖'
    : card.cat === 'equip' ? (card.equipSub === 'weapon' ? '⚔' : card.equipSub === 'armor' ? '🛡' : '🐎') : '';
  /* 装备牌附属：武器攻击范围 / 坐骑 +1 -1 */
  let extra = '';
  if (card.equipSub === 'weapon') extra = `<div class="gc-range">${card.range || 1}<i>攻击范围</i></div>`;
  else if (card.equipSub === 'horseP') extra = '<div class="gc-mount plus">+1</div>';
  else if (card.equipSub === 'horseM') extra = '<div class="gc-mount minus">-1</div>';
  el.innerHTML = `
    <div class="gc-corner">${suit.sym}${rankStr(card.rank)}</div>
    <div class="gc-art" aria-hidden="true"><span>${nm[0]}</span></div>
    <div class="gc-name${isAttrSha ? ' sha-' + card.nature : ''}">${nameHTML}${elem}</div>
    <div class="gc-cat-v"><span>${catText}</span>${catIcon ? `<b>${catIcon}</b>` : ''}</div>
    ${extra}`;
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

/* ============================ 观星弹窗（官方风） ============================ */
/* 「牌堆顶」「牌堆底」两行横排：拖动卡牌可在两堆间移动并插入任意位置（区内重排 / 跨区任意排布 / 两两互换），
 * 点击卡牌快速移至另一堆末尾；金色读条倒计时，超时按当前排布自动提交。
 * cards 语义：牌堆顶 x 张（cards 末位是原堆顶第一张、最先摸到）；每行不足处显示官方风空槽框。
 * 顶行从左到右为依次摸到顺序；底行最左的牌位于牌堆最底下（最后被摸到）、最右的最先被摸到；
 * 返回 {top, bottom}：引擎 push(...bottom, ...top) 后数组末位最先摸 → top 取反序、bottom 按原序 */
function openGuanXingDialog(cards, seconds) {
  return new Promise(resolve => {
    const root = document.getElementById('modal-root');
    root.classList.remove('hidden');
    root.innerHTML = '';
    const topArr = cards.slice().reverse();   /* 顶区显示序：最左 = 最先摸 */
    const botArr = [];                        /* 底区显示序：最左 = 底部最浅（先被摸到） */
    const box = document.createElement('div');
    box.className = 'gx-box';
    box.innerHTML = `
      <div class="gx-title">观星</div>
      <div class="gx-hint">拖动卡牌可在两行间任意移动、重排与两两互换；点击卡牌快速移至另一堆末尾；牌堆底行最左的牌位于牌堆最底下（最后被摸到）</div>
      <div class="gx-zones">
        <div class="gx-zone-label">牌堆顶</div>
        <div class="gx-zone top"></div>
        <div class="gx-zone-label">牌堆底</div>
        <div class="gx-zone bottom"></div>
      </div>
      <div class="gx-foot">
        <div class="gx-timer-text">移动窗口中牌的位置 <b class="gx-sec"></b></div>
        <div class="gx-bar"><div class="gx-bar-fill"></div></div>
        <button class="gx-ok">确定</button>
      </div>`;
    root.appendChild(box);
    const zones = { top: box.querySelector('.gx-zone.top'), bottom: box.querySelector('.gx-zone.bottom') };
    let done = false;
    const submit = () => {
      if (done) return;
      done = true;
      clearInterval(timer);
      closeModal();
      /* 顶行最左最先摸 → push 后数组末位最先摸，取反序；底行最左在牌堆最底、最后被摸到 → push 先者更深，按原序 */
      resolve({ top: topArr.slice().reverse(), bottom: botArr.slice() });
    };
    const removeCard = uid => {
      const ti = topArr.findIndex(c => c.uid === uid);
      if (ti >= 0) return topArr.splice(ti, 1)[0];
      const bi = botArr.findIndex(c => c.uid === uid);
      return bi >= 0 ? botArr.splice(bi, 1)[0] : null;
    };
    /* drop 时按鼠标 X 相对各卡/空槽中点计算插入下标（悬停左半 → 插其前，右半 → 插其后） */
    const dropIndexAt = (zoneEl, clientX) => {
      const els = [...zoneEl.querySelectorAll('.gcard, .gx-slot')];
      for (let i = 0; i < els.length; i++) {
        const r = els[i].getBoundingClientRect();
        if (clientX < r.left + r.width / 2) return i;
      }
      return els.length;
    };
    const render = () => {
      ['top', 'bottom'].forEach(zn => {
        const zone = zones[zn];
        const arr = zn === 'top' ? topArr : botArr;
        zone.innerHTML = '';
        arr.forEach(c => {
          const el = makeCardEl(c, true);
          el.draggable = true;
          el.addEventListener('dragstart', e => {
            e.dataTransfer.setData('text/plain', c.uid);
            e.dataTransfer.effectAllowed = 'move';
            el.classList.add('gx-dragging');
          });
          el.addEventListener('dragend', () => el.classList.remove('gx-dragging'));
          el.addEventListener('click', () => {
            if (done) return;
            const card = removeCard(c.uid);
            if (!card) return;
            (zn === 'top' ? botArr : topArr).push(card);
            render();
          });
          zone.appendChild(el);
        });
        /* 官方风空槽位框补齐至总数：既是视觉占位，也是拖拽落点（牌总连续靠左排布） */
        for (let i = arr.length; i < cards.length; i++) {
          const slot = document.createElement('div');
          slot.className = 'gx-slot';
          slot.innerHTML = `<span>${zn === 'top' ? '牌堆顶' : '牌堆底'}</span>`;
          zone.appendChild(slot);
        }
      });
    };
    Object.entries(zones).forEach(([zn, zone]) => {
      zone.addEventListener('dragover', e => {
        if (done) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        zone.classList.add('gx-over');
      });
      zone.addEventListener('dragleave', e => {
        if (!zone.contains(e.relatedTarget)) zone.classList.remove('gx-over');
      });
      zone.addEventListener('drop', e => {
        if (done) return;
        e.preventDefault();
        zone.classList.remove('gx-over');
        const uid = e.dataTransfer.getData('text/plain');
        const srcArr = topArr.some(c => c.uid === uid) ? topArr : botArr;
        const srcIdx = srcArr.findIndex(c => c.uid === uid);
        const dstArr = zn === 'top' ? topArr : botArr;
        /* 下标按拖拽前 DOM 计算；落在空槽区视为追加到本行末尾（clamp 到现有牌数） */
        let idx = Math.min(dropIndexAt(zone, e.clientX), dstArr.length);
        const card = removeCard(uid);
        if (!card) return;
        /* 同区内下标大于源位时需 -1 抵消移除后元素左移 */
        if (srcArr === dstArr && idx > srcIdx) idx--;
        dstArr.splice(idx, 0, card);
        render();
      });
    });
    render();
    box.querySelector('.gx-ok').addEventListener('click', submit);
    /* 读条倒计时：超时按当前排布自动提交（兜底弹窗被外部覆盖 / 玩家离开） */
    const secEl = box.querySelector('.gx-sec');
    const fill = box.querySelector('.gx-bar-fill');
    const secs = seconds || 30;
    let left = secs;
    secEl.textContent = left;
    const timer = setInterval(() => {
      left--;
      secEl.textContent = Math.max(0, left);
      fill.style.width = `${Math.max(0, left / secs) * 100}%`;
      if (left <= 0) submit();
    }, 1000);
  });
}

/* ============================ 桌面渲染 ============================ */
/* 座位/面板称呼：有武将时以武将名为主称呼，原名（座次·昵称）作小字副称 */
function seatLabel(p) {
  const h = heroOf(p);
  if (!h) return p.name;
  return `${h.name}<span class="seat-sub">${p.name}</span>`;
}

/* 对局头像：有武将时显示经典形象小图（裁脸部），无则不显示 */
function heroAvatar(p, cls) {
  const h = heroOf(p);
  if (!h) return '';
  return `<img class="avatar${cls ? ' ' + cls : ''}" src="assets/heroes/${h.id}.jpg" alt="${h.name}" draggable="false">`;
}

function buildBoard() {
  const board = document.getElementById('board');
  board.innerHTML = '';
  board.insertAdjacentHTML('beforeend', `
    <div class="totem" aria-hidden="true"><div class="totem-ring"></div><div class="totem-ring r2"></div><span class="totem-char">殺</span></div>
    <div class="embers" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></div>
    <div id="center-info">
      <div id="judge-display"></div>
      <div class="stage-bar"><span id="stage-tag"></span><div id="phase-banner"></div></div>
      <div id="target-hint"></div>
      <div id="toast"></div>
    </div>`);
  G.players.forEach(p => {
    const seat = document.createElement('div');
    seat.className = 'seat';
    seat.id = `seat-${p.idx}`;
    const h = heroOf(p);
    seat.innerHTML = `
      <div class="seat-box">
        <div class="hero-art" ${h ? `style="background-image:url('assets/heroes/${h.id}.jpg')"` : ''}></div>
        ${kdBadgeHTML(p)}
        <div class="hero-vname">${h ? h.name : (p.name || '')}</div>
        <div class="id-slot"><span class="id-badge unknown">身份？</span></div>
        <div class="hand-count-box" title="手牌数"><span class="hc-icon">🂠</span><span class="hc-num">-</span></div>
        <div class="eq-col"></div>
        <div class="hp-beads"></div>
      </div>
      <div class="judge-docks"></div>
      <div class="seat-pos">${p.idx + 1}号位</div>`;
    seat.addEventListener('click', () => onSeatClick(p));
    board.appendChild(seat);
  });
  layoutSeats();
  updateAll();
}

/* 座位椭圆布局：人类固定正下方、按座次逆时针（屏幕 y 向下，角度递增为顺时针故取减号）。
 * 按人数与视口尺寸动态调椭圆半径并缩放卡片（transform scale），迭代至相邻座位矩形无重叠——
 * 几人场都不重叠；窗口 resize 时由 main.js 重新调用 */
function layoutSeats() {
  const board = document.getElementById('board');
  if (!board || !G.players || !G.players.length) return;
  const n = G.players.length;
  const W = board.clientWidth || 900, H = board.clientHeight || 560;
  const humanIdx = UIState.human ? UIState.human.idx : 0;
  const CW = 140, CH = 205;   /* seat-box + 卡右缘外挂判定图标列（15px）+ 号位近似总尺寸 */
  let scale = n >= 8 ? 0.84 : n >= 6 ? 0.92 : 1;
  const ptsOf = R => G.players.map(p => {
    const rad = (90 - (p.idx - humanIdx) * (360 / n)) * Math.PI / 180;
    return { x: (0.5 + R * Math.cos(rad)) * W, y: (0.46 + R * 0.72 * Math.sin(rad)) * H };
  });
  const clash = pts => pts.some((a, i) => pts.some((b, j) => j > i &&
    Math.abs(a.x - b.x) < CW * scale + 10 && Math.abs(a.y - b.y) < CH * scale - 8));
  let R = n <= 2 ? 0.34 : (n <= 5 ? 0.36 : 0.40);
  for (let guard = 0; guard < 60; guard++) {
    const pad = CH * scale / 2 + 6;
    const maxR = Math.min(
      0.5 - (CW * scale / 2 + 14) / W,        /* 左右两侧不出界 */
      (0.46 * H - pad) / (0.72 * H),          /* 顶部不出界 */
      (0.54 * H - pad) / (0.72 * H)           /* 底部不出界 */
    );
    if (!clash(ptsOf(R)) && R <= maxR) break;
    if (R < maxR) { R += 0.008; continue; }   /* 先扩椭圆半径拉开间距 */
    if (scale <= 0.62) break;                 /* 极窄窗口极限：接受轻微重叠 */
    scale -= 0.03;                            /* 半径到顶仍重叠/出界 → 缩小卡片重算 */
  }
  G.players.forEach(p => {
    const seat = document.getElementById(`seat-${p.idx}`);
    if (!seat) return;
    const rad = (90 - (p.idx - humanIdx) * (360 / n)) * Math.PI / 180;
    seat.style.left = `${(50 + R * 100 * Math.cos(rad))}%`;   /* R 为 0~0.5 小数，写入需 ×100 转百分点 */
    seat.style.top = `${(46 + R * 72 * Math.sin(rad))}%`;
    seat.style.setProperty('--seat-scale', scale);
  });
}

function identityBadgeHTML(p) {
  if (p.revealed) {
    const id = IDENTITY[p.identity];
    return `<span class="id-badge" style="border-color:${id.color};color:${id.color}">${id.name}</span>`;
  }
  /* 身份场：已有推测 → 显示身份色虚线章「X？」；否则显示可点击的「身份？」 */
  const g = UIState.guessMarks[p.idx];
  if (g && IDENTITY[g]) {
    const id = IDENTITY[g];
    return `<span class="id-badge guess" style="border-color:${id.color};color:${id.color}">${id.name}？</span>`;
  }
  return `<span class="id-badge unknown${guessable(p) ? ' guessable' : ''}">身份？</span>`;
}

/* 身份场：他人身份暗置且存活时可标记推测（主公与死者已亮明，自己无需推测） */
function guessable(p) {
  return !!(G.mode && G.mode.kind === 'identity' && !p.revealed && p.alive && p !== UIState.human);
}

/* 推测身份弹窗：忠/内/反任选，「未知」清除；纯本地 UI 记录，不影响结算与 AI */
function openGuessDialog(p) {
  if (!guessable(p)) return;
  showModal({
    title: '推测身份',
    prompt: `记录你对 ${pName(p)} 的身份推测（仅自己可见，可随时修改或清除）：`,
    buttons: [
      { label: '忠臣', value: 'zhong' },
      { label: '内奸', value: 'nei' },
      { label: '反贼', value: 'fan' },
      { label: '未知（清除标记）', value: null },
    ],
  }).then(v => {
    if (v) UIState.guessMarks[p.idx] = v;
    else delete UIState.guessMarks[p.idx];
    updateAll();
  });
}

/* 武将详情弹窗：点击任意武将座位查看其技能与装备/判定区情况（联机镜像数据齐全，全端可用） */
function openHeroDetail(p) {
  const h = heroOf(p);
  if (!h) { toastMsg('暂无武将信息'); return; }
  const km = KINGDOM_META[h.kingdom] || { name: '', cls: '' };
  const idTxt = p.revealed ? IDENTITY[p.identity].name : '身份未亮';
  const handN = p.handCount != null ? p.handCount : p.hand.length;
  const skills = (h.skills || []).map(sk =>
    `<div class="hd-skill"><b class="hd-skill-name">${sk.name}</b><span class="hd-skill-desc">${sk.desc}</span></div>`
  ).join('') || '<div class="hd-empty">（无技能）</div>';
  const eqRow = (label, card) => card
    ? `<div class="hd-row"><span class="hd-row-label">${label}</span><b class="hd-row-card">${cardLabel(card)}</b></div>` : '';
  const eqHTML = (eqRow('武器', p.equips.weapon) + eqRow('防具', p.equips.armor)
    + eqRow('+1坐骑', p.equips.horseP) + eqRow('-1坐骑', p.equips.horseM))
    || '<div class="hd-empty">（无装备）</div>';
  const judgeSec = p.judgments.length
    ? `<div class="hd-sec">判定区</div><div class="hd-row"><span class="hd-row-label">延时锦囊</span>${p.judgments.map(c => `<b class="hd-row-card">${cardLabel(c)}</b>`).join(' ')}</div>` : '';
  showModal({
    title: `${h.name} · ${h.title}`,
    html: `
      <div class="hero-detail">
        <div class="hd-head">
          <div class="hd-art" style="background-image:url('assets/heroes/${h.id}.jpg')"></div>
          <div class="hd-base">
            <div class="hd-badges"><span class="kd-badge ${km.cls}">${km.name}</span><span class="hd-id">${idTxt}</span></div>
            <div class="hd-hp">体力 <b>${p.hp}</b> / ${p.maxHp} ${hpHearts(p)}</div>
            <div class="hd-hand">手牌 <b>${handN}</b> 张${p.chained ? ' · 🔗连环' : ''}${p.facedown ? ' · 🌙翻面' : ''}${Array.isArray(p.buqu) && p.buqu.length ? ` · 不屈×${p.buqu.length}` : ''}${p.alive ? '' : ' · 已阵亡'}</div>
          </div>
        </div>
        <div class="hd-sec">技能</div>
        ${skills}
        <div class="hd-sec">装备</div>
        ${eqHTML}
        ${judgeSec}
      </div>`,
    buttons: [{ label: '关闭', value: null, primary: true }],
  });
}

function hpHearts(p) {
  let s = '';
  for (let i = 0; i < p.maxHp; i++) s += i < p.hp ? '❤' : '♡';
  return s;
}

/* 座位卡装备四栏（官方风）：从上到下依次 武器/防具/+1马/-1马；已装备显示花色点数+牌名，空槽半透明图标 */
function eqColHTML(p) {
  const slots = [
    { icon: '⚔', label: '武器', card: p.equips.weapon },
    { icon: '🛡', label: '防具', card: p.equips.armor },
    { icon: '🐎', label: '+1马', card: p.equips.horseP },
    { icon: '🐎', label: '-1马', card: p.equips.horseM },
  ];
  return slots.map(s => {
    if (!s.card) return `<div class="eq-slot empty" title="${s.label}：空"><i>${s.icon}</i>${s.label}</div>`;
    const su = SUIT[s.card.suit];
    return `<div class="eq-slot filled" title="${s.label}：${cardLabel(s.card)}"><b class="sr-${su ? su.color : 'black'}">${su ? su.sym : ''}${rankStr(s.card.rank)}</b>${s.card.name}</div>`;
  }).join('');
}

/* 体力分级色：高于上限 2/3 绿、介于 1/3~2/3 黄、低于 1/3 红（容器类 hp-green/yellow/red 驱动满珠着色） */
function hpStateOf(p) {
  if (!p.maxHp) return 'green';
  if (p.hp > p.maxHp * 2 / 3) return 'green';
  if (p.hp >= p.maxHp / 3) return 'yellow';
  return 'red';
}

/* 体力珠（官方风）：当前体力满珠 + 已失体力空珠（满珠颜色由容器分级类决定） */
function hpBeadsHTML(p) {
  let s = '';
  for (let i = 0; i < p.maxHp; i++) s += `<span class="bead${i < p.hp ? '' : ' off'}"></span>`;
  return s;
}

/* 判定区延时锦囊小图标（官方风）：卡右缘外竖列「乐 / 兵 / ⚡」色块（不遮原画），悬停看牌名花色与描述 */
function judgeDocksHTML(p) {
  return p.judgments.map(j => {
    const su = SUIT[j.suit];
    const meta = j.name === '乐不思蜀' ? { icon: '乐', cls: 'le' }
      : j.name === '兵粮寸断' ? { icon: '兵', cls: 'bl' }
      : { icon: '⚡', cls: 'sd' };
    return `<span class="judge-dock ${meta.cls}" title="判定区【${j.name}】${su ? ` ${su.sym}${rankStr(j.rank)}` : ''}\n${CARD_INFO[j.name] ? CARD_INFO[j.name].desc : ''}">${meta.icon}</span>`;
  }).join('');
}

/* 势力圆章（魏蓝/蜀红/吴绿/群灰） */
function kdBadgeHTML(p) {
  const hh = heroOf(p);
  const km = hh ? KINGDOM_META[hh.kingdom] : null;
  return km ? `<span class="kd-badge ${km.cls}">${km.name}</span>` : '';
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

    const slot = box.querySelector('.id-slot');
    slot.innerHTML = identityBadgeHTML(p);
    /* 推测入口：身份场他人未公开身份章可点击（阻断冒泡，避免触发座位点选目标） */
    const gb = slot.querySelector('.id-badge.guessable, .id-badge.guess');
    if (gb) gb.addEventListener('click', e => { e.stopPropagation(); openGuessDialog(p); });
    const beads = box.querySelector('.hp-beads');
    beads.innerHTML = hpBeadsHTML(p);
    beads.classList.remove('hp-green', 'hp-yellow', 'hp-red');
    beads.classList.add('hp-' + hpStateOf(p));
    const handBox = box.querySelector('.hand-count-box .hc-num');
    if (handBox) handBox.textContent = p.handCount != null ? p.handCount : p.hand.length;

    /* 卡内装备四栏（官方风：原画下半部，从上到下 武器/防具/+1马/-1马，空槽半透明） */
    const eqCol = seat.querySelector('.eq-col');
    if (eqCol) eqCol.innerHTML = eqColHTML(p);
    /* 判定区延时锦囊小图标：卡右缘外竖列（不遮原画） */
    const docks = seat.querySelector('.judge-docks');
    if (docks) docks.innerHTML = judgeDocksHTML(p);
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
      const posEl = s.querySelector('.seat-pos');
      (posEl || s).appendChild(tag);
    }
    if (tag) tag.textContent = p !== human ? `距离${distance(human, p)}` : '';
  });

  renderSelfPanel();
}

function equipChips(p) {
  const e = p.equips;
  const c = [];
  if (e.weapon) c.push(`<span class="chip eq-chip" data-slot="weapon" title="武器：${e.weapon.name}（攻击范围 ${e.weapon.range}）">⚔${e.weapon.name}·${e.weapon.range}</span>`);
  if (e.armor) c.push(`<span class="chip eq-chip" data-slot="armor" title="防具：${e.armor.name}">🛡${e.armor.name}</span>`);
  if (e.horseP) c.push(`<span class="chip eq-chip" data-slot="horseP" title="+1坐骑：${e.horseP.name}（其他角色计算与你的距离 +1）">🐎+1 ${e.horseP.name}</span>`);
  if (e.horseM) c.push(`<span class="chip eq-chip" data-slot="horseM" title="-1坐骑：${e.horseM.name}（你计算与其他角色的距离 -1）">🐎-1 ${e.horseM.name}</span>`);
  return c.join('');
}

function renderSelfPanel() {
  const p = UIState.human;
  if (!p) return;
  const sp = document.getElementById('self-panel');
  if (sp) sp.classList.toggle('chained', !!(p.alive && p.chained));   /* 铁索环绕自身面板 */
  const id = IDENTITY[p.identity];
  const h0 = heroOf(p);
  document.getElementById('self-identity').innerHTML =
    `<div class="self-art" ${h0 ? `style="background-image:url('assets/heroes/${h0.id}.jpg')"` : ''}></div>` +
    `<div class="self-info"><div class="self-badges">${kdBadgeHTML(p)}` +
    `<span class="id-badge big" style="border-color:${id.color};color:${id.color}">${id.name}</span></div>` +
    `<span class="self-name">${seatLabel(p)}</span></div>`;
  document.getElementById('self-hp').innerHTML = `<span class="hp-beads h hp-${hpStateOf(p)}">${hpBeadsHTML(p)}</span> <span class="hp-num">${p.hp}/${p.maxHp}</span>`;
  const eqBox = document.getElementById('self-eq');
  eqBox.innerHTML = equipChips(p) + (p.chained ? `<span class="chip chain">🔗连环</span>` : '') + (p.facedown ? `<span class="chip">🌙翻面</span>` : '') ||
    '<span class="dim">（无装备）</span>';
  if (!eqBox.innerHTML.trim()) eqBox.innerHTML = '<span class="dim">（无装备）</span>';
  /* 手牌区点选模式：装备区候选牌金边高亮，点击选中 */
  const pk = UIState.pick;
  if (pk && pk.equips.length) {
    eqBox.querySelectorAll('.eq-chip').forEach(chip => {
      const eqCard = p.equips[chip.dataset.slot];
      if (!eqCard || !pk.equips.includes(eqCard)) return;
      chip.classList.add('pick-able');
      chip.title += '（点击选择）';
      chip.addEventListener('click', () => pickHandClick(eqCard));
    });
  }
  /* 奇袭（甘宁）：自己出牌阶段时，装备区黑色装备金边提示，点击当【过河拆桥】使用 */
  eqBox.querySelectorAll('.eq-chip').forEach(chip => {
    const eqCard = p.equips[chip.dataset.slot];
    if (!eqCard || !(hasSkill(p, '奇袭') && suitColor(eqCard) === 'black')
      || G.phase !== '出牌阶段' || G.players[G.turnIdx] !== p
      || UIState.busy || !p.alive || G.over) return;
    chip.classList.add('qixi-able');
    chip.title += '（点击当【过河拆桥】使用）';
    chip.addEventListener('click', async () => {
      if (UIState.busy) return;
      const ok = await showModal({
        title: '【奇袭】',
        prompt: `将装备区的 ${cardLabel(eqCard)} 当【过河拆桥】使用？`,
        buttons: [
          { label: '当【过河拆桥】使用', value: true, primary: true },
          { label: '取消', value: false },
        ],
      });
      if (!ok || UIState.busy) return;
      const pb = playabilityOf(p, '过河拆桥');
      if (!pb.ok) { toastMsg(pb.why); return; }
      enterPlay(p, eqCard, pb);
    });
  });
  document.getElementById('self-judge').innerHTML =
    p.judgments.map(j => {
      const su = SUIT[j.suit];
      return `<span class="chip judge-chip" title="${CARD_INFO[j.name] ? CARD_INFO[j.name].desc : ''}">${j.name}${su ? ` <b class="sr-${su.color}">${rankStr(j.rank)}${su.sym}</b>` : ''}</span>`;
    }).join('') || '<span class="dim">（判定区空）</span>';

  /* 手牌（点选模式：候选牌高亮待点其余置灰；普通模式按出牌合法性渲染） */
  const hand = document.getElementById('hand-area');
  hand.innerHTML = '';
  p.hand.forEach(card => {
    const el = makeCardEl(card);
    const as = typeof convertedAs === 'function' ? convertedAs(p, card) : null;
    if (as) el.title = `【${card.name}】\n${CARD_INFO[card.name] ? CARD_INFO[card.name].desc : ''}\n（武将技：当【${as}】使用）`;
    if (pk) {
      if (pk.cards.includes(card)) {
        el.classList.add('pick-able');
        if (pk.picked.includes(card)) el.classList.add('picked');
        el.addEventListener('click', () => pickHandClick(card));
      } else el.classList.add('dim');
    } else {
      const myTurn = G.players[G.turnIdx] === p && G.phase === '出牌阶段';
      if (myTurn && !UIState.busy) {
        const pb = playability(p, card);
        if (!pb.ok) el.classList.add('dim');
        if (UIState.sel === card) el.classList.add('picked');
        el.addEventListener('click', () => onHandClick(card));
      } else el.classList.add('dim');
    }
    hand.appendChild(el);
  });

  /* 蛇矛按钮 */
  const smBtn = document.getElementById('btn-shemao');
  const w = p.equips.weapon;
  const myPlayPhase = G.players[G.turnIdx] === p && G.phase === '出牌阶段';
  const canSheMao = w && w.name === '丈八蛇矛' && p.hand.length >= 2 && !UIState.busy
    && myPlayPhase
    && (p.equips.weapon.name === '诸葛连弩' || p.shaUsed < 1)
    && othersOf(p).some(t => inShaRange(p, t));
  smBtn.classList.toggle('hidden', !canSheMao);

  /* 武将主动技按钮（制衡/苦肉/青囊/结姻/离间/反间/仁德/奇袭）：单机直接执行；联机发请求由房主执行 */
  renderSkillButtons(p, myPlayPhase && !UIState.busy);

  /* 结束按钮：有可出牌时高亮，无牌可出时弱化（仍可点击）+ 5 秒读条自动结束 */
  const endBtn = document.getElementById('btn-end');
  const inPlayPhase = myPlayPhase && !G.over && p.alive;
  endBtn.disabled = !(myPlayPhase && !UIState.busy);
  endBtn.classList.toggle('hidden', !inPlayPhase);
  const canPlay = inPlayPhase && !UIState.busy && canPlayAnything(p);
  endBtn.classList.toggle('end-ready', inPlayPhase && !UIState.busy && canPlay);
  endBtn.classList.toggle('end-dim', inPlayPhase && !UIState.busy && !canPlay);
  manageEndTimer(p, canPlay);
}

/* 出牌阶段是否还有可做的事：任意手牌可出 / 主动技可用 */
function canPlayAnything(p) {
  if (typeof activeSkillsOf === 'function' && activeSkillsOf(p).length) return true;
  return p.hand.some(card => playability(p, card).ok);
}

/* 5 秒读条：出牌阶段无牌可出时倒计时自动结束；有牌可出/结算中/阶段结束则取消 */
let endTimerId = null, endCdStart = 0;
function manageEndTimer(p, canPlay) {
  const inPhase = G.players[G.turnIdx] === p && G.phase === '出牌阶段' && !G.over && p.alive;
  if (endTimerId) { clearInterval(endTimerId); endTimerId = null; }
  const endBtn = document.getElementById('btn-end');
  if (!endBtn) return;
  if (!inPhase || canPlay || UIState.busy) {
    endBtn.textContent = '结束出牌阶段';
    endBtn.classList.remove('counting');
    return;
  }
  endCdStart = Date.now();
  endBtn.classList.add('counting');
  const tick = () => {
    if (G.players[G.turnIdx] !== p || G.phase !== '出牌阶段' || G.over || !p.alive) {
      if (endTimerId) { clearInterval(endTimerId); endTimerId = null; }
      endBtn.textContent = '结束出牌阶段';
      endBtn.classList.remove('counting');
      return;
    }
    const left = 5 - (Date.now() - endCdStart) / 1000;
    if (left <= 0) {
      if (endTimerId) { clearInterval(endTimerId); endTimerId = null; }
      endBtn.textContent = '结束出牌阶段';
      endBtn.classList.remove('counting');
      endPlayPhase();   /* 统一入口：单机直接回调，联机客户端上报 end */
      return;
    }
    endBtn.textContent = `结束出牌阶段 ${Math.ceil(left)}s`;
  };
  tick();
  endTimerId = setInterval(tick, 250);
}

/* 武将主动技按钮区（动态创建，挂在蛇矛按钮旁） */
function renderSkillButtons(p, enabled) {
  let wrap = document.getElementById('skill-btns');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = 'skill-btns';
    const sm = document.getElementById('btn-shemao');
    if (sm && sm.parentNode) sm.parentNode.insertBefore(wrap, sm);
  }
  const skills = (typeof activeSkillsOf === 'function') ? activeSkillsOf(p) : [];   /* 联机客户端同样渲染：镜像含 heroId/hand/used 标记，可正确计算可用性 */
  wrap.innerHTML = '';
  skills.forEach(name => {
    const b = document.createElement('button');
    b.className = 'btn-skill';
    b.textContent = name;
    b.disabled = !enabled;
    b.title = `发动【${name}】`;
    b.addEventListener('click', () => runSkill(name));
    wrap.appendChild(b);
  });
}

async function runSkill(name) {
  const p = UIState.human;
  if (!p || UIState.busy) return;
  const inNetClient = window.Net && Net.inGame && Net.clientMode;
  if (inNetClient && Net._playQid == null) { toastMsg('当前不在你的出牌阶段，无法发动技能'); return; }
  UIState.busy = true;
  resetSelection();
  updateAll();
  try {
    if (inNetClient) {
      /* 联机客户端：奇袭在本地收集（黑牌弹窗+目标点选）后经 doPlay 联机通道提交；
       * 其余技能直接请求 host 执行，引擎内部的选牌/选目标经远程询问桥回到本端弹窗 */
      if (name === '奇袭') {
        const submitted = await doQiXi(p);
        if (!submitted) { UIState.busy = false; updateAll(); }   /* 取消：复位；已提交则 doPlay 持锁等快照 */
        return;
      }
      const qid = Net._playQid;
      Net._playQid = null;
      Net.send({ t: 'ans', qid, value: { skill: name } });
      return;   /* 保持结算锁，等待 host 结算后的快照解锁 */
    }
    if (name === '制衡') await doZhiHeng(p);
    else if (name === '苦肉') await doKuRou(p);
    else if (name === '青囊') await doQingNang(p);
    else if (name === '结姻') await doJieYin(p);
    else if (name === '离间') await doLiJian(p);
    else if (name === '反间') await doFanJian(p);
    else if (name === '仁德') await doRenDe(p);
    else if (name === '奇袭') await doQiXi(p);
    else if (name === '神速') {
      const ended = await doShenSu(p);
      if (ended) endPlayPhase();   /* 选项二生效：跳过出牌阶段 */
    }
    else if (name === '蛊惑') await doGuHuo(p);
  } catch (e) { console.error(e); }
  UIState.busy = false;
  updateAll();
}

/* ============================ 交互：手牌与目标 ============================ */
function toastMsg(text) {
  const t = document.getElementById('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2200);
}

async function onHandClick(card) {
  if (UIState.busy) return;
  const p = UIState.human;
  /* 奇袭（甘宁）：黑色装备牌可当【过河拆桥】，弹窗选用途，避免转化劫持装备功能 */
  if (hasSkill(p, '奇袭') && card.cat === 'equip' && suitColor(card) === 'black') {
    const act = await showModal({
      title: '【奇袭】',
      prompt: `如何使用 ${cardLabel(card)}？`,
      buttons: [
        { label: '装备', value: 'equip', primary: true },
        { label: '当【过河拆桥】使用', value: 'chai' },
        { label: '取消', value: null },
      ],
    });
    if (!act) return;
    if (act === 'equip') {
      const pb = playabilityOf(p, card.name, card);
      if (!pb.ok) { toastMsg(pb.why); return; }
      enterPlay(p, card, pb, { asOverride: null });
      return;
    }
    const pb = playabilityOf(p, '过河拆桥');
    if (!pb.ok) { toastMsg(pb.why); return; }
    enterPlay(p, card, pb);
    return;
  }
  const pb = playability(p, card);
  if (!pb.ok) { toastMsg(pb.why); return; }
  enterPlay(p, card, pb);
}

/* 进入出牌流程：记录 sel/pb/playExtra 并按模式提示（targets → 点座位；tiesuo → 模式弹窗；self/confirm → 确认条） */
function enterPlay(p, card, pb, extra) {
  resetSelection();
  UIState.sel = card;
  UIState.pb = pb;
  UIState.playExtra = extra || null;
  const asName = typeof convertedAs === 'function' ? convertedAs(p, card) : null;
  const dispName = extra && extra.asOverride === null ? card.name
    : (asName && asName !== card.name ? asName : card.name);
  if (pb.mode === 'tiesuo') { askTieSuoMode(card); return; }
  if (pb.mode === 'targets') {
    UIState.targeting = { min: pb.min, max: pb.max, candidates: pb.candidates };
    UIState.targets = [];
    showTargetHint(`请选择【${dispName}】的目标${pb.max > 1 ? `（可选 1~${pb.max} 个）` : ''}`, true);
    updateAll();
    return;
  }
  /* self / confirm：直接确认框（装备意图显示“装备”） */
  showTargetHint(`${card.cat === 'equip' && dispName === card.name ? '确认装备【' : '确认使用【'}${dispName}】？`);
  setBannerButtons(true);
  updateAll();
}

function onSeatClick(p) {
  /* 非目标点选时：点击武将查看其技能与装备详情；结算/手牌区点选中不弹，避免覆盖引擎弹窗或挡住选牌 */
  if (!UIState.targeting) {
    if (UIState.busy || UIState.pick) return;
    openHeroDetail(p);
    return;
  }
  /* 带 _resolve 的点选（主动技/引擎流程 chooseTarget）在结算锁中放行，否则技能目标选择死锁 */
  if (UIState.busy && !UIState.targeting._resolve) return;
  if (!UIState.targeting.candidates.includes(p) || !p.alive) return;
  const tgt = UIState.targeting;

  /* 通用点选（主动技/引擎流程 chooseTarget、丈八蛇矛目标） */
  if (tgt._resolve) {
    if ((tgt.max || 1) > 1) {
      /* 多选（突袭等）：点击累积，选满自动确认 */
      if (UIState.targets.includes(p)) UIState.targets = UIState.targets.filter(x => x !== p);
      else UIState.targets.push(p);
      if (UIState.targets.length >= tgt.max) {
        const r = tgt._resolve;
        const picked = UIState.targets.slice();
        UIState.targeting = null; UIState.targets = [];
        showTargetHint('');
        r(picked);
      } else {
        showTargetHint(`已选 ${UIState.targets.length}/${tgt.max} 名目标，继续点击选择`, true);
        updateAll();
      }
      return;
    }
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
    showTargetHint(`${pName(p)} 将被借刀：请选择其需使用【杀】的目标 B（不能是 A 自己）`, true);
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
  showTargetHint(`已选 ${UIState.targets.length}/${tgt.min}~${tgt.max} 名目标，点击「确认使用」生效`, true);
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
  showTargetHint('请选择 1~2 名角色横置/重置（可含自己），选好后点击「确认使用」', true);
  updateAll();
}

/* 通用提示条：文本 + 多按钮（按钮 onClick 自行收尾）；showTargetHint 为目标点选专用包装 */
function showPickHint(text, buttons) {
  const el = document.getElementById('target-hint');
  if (!el) return;
  el.innerHTML = '';
  if (!text) return;
  el.appendChild(document.createTextNode(text));
  (buttons || []).forEach(b => {
    const btn = document.createElement('button');
    btn.className = b.primary ? 'hint-primary' : 'hint-cancel';
    btn.textContent = b.label;
    btn.disabled = !!b.disabled;
    btn.addEventListener('click', b.onClick);
    el.appendChild(btn);
  });
}

function showTargetHint(text, cancelable) {
  showPickHint(text, cancelable ? [{ label: '取消', onClick: cancelTargeting }] : []);
}

/* ===================== 手牌区点选模式 =====================
 * 引擎/技能需要选牌时不再弹窗：候选牌在手牌区/装备区高亮（pick-able），其余置灰，点击选择。
 * 单选（min=max=1）点击即生效；选 N 张（min=max>1）选满自动确认；任意张（min<max）用确认按钮。 */
function pickHandCards(opts) {
  return new Promise(resolve => {
    resetSelection();
    UIState.pick = {
      cards: opts.cards || [],
      equips: opts.equips || [],
      min: opts.min != null ? opts.min : 1,
      max: opts.max != null ? opts.max : (opts.min != null ? opts.min : 1),
      picked: [],
      prompt: opts.prompt || '请选择手牌',
      allowCancel: opts.allowCancel !== false,
      _resolve: resolve,
    };
    updateAll();
    renderPickHint();
  });
}

function pickHandClick(card) {
  const pk = UIState.pick;
  if (!pk) return;
  if (pk.min === 1 && pk.max === 1) { finishPick([card]); return; }   /* 单选：点击即生效 */
  const i = pk.picked.indexOf(card);
  if (i >= 0) pk.picked.splice(i, 1);                                 /* 再点反选 */
  else if (pk.picked.length < pk.max) pk.picked.push(card);
  else return;                                                        /* 已选满：只可反选 */
  if (pk.min === pk.max && pk.picked.length >= pk.min) { finishPick(pk.picked.slice()); return; }
  updateAll();
  renderPickHint();
}

function finishPick(cards) {
  const pk = UIState.pick;
  if (!pk) return;
  UIState.pick = null;
  showPickHint('');
  updateAll();
  pk._resolve(cards);
}

function cancelPick() {
  const pk = UIState.pick;
  if (!pk) return;
  UIState.pick = null;
  showPickHint('');
  updateAll();
  pk._resolve(null);
}

function renderPickHint() {
  const pk = UIState.pick;
  if (!pk) return;
  const n = pk.picked.length;
  let text = pk.prompt;
  if (pk.min === pk.max) text += pk.max > 1 ? `（已选 ${n}/${pk.max}，选满自动确认）` : '（点击选择）';
  else text += `（已选 ${n}/${pk.min}~${pk.max}）`;
  const buttons = [];
  if (pk.min < pk.max) buttons.push({ label: '确认', primary: true, disabled: n < pk.min, onClick: () => finishPick(pk.picked.slice()) });
  if (pk.allowCancel) buttons.push({ label: '取消', onClick: cancelPick });
  showPickHint(text, buttons);
}

/* 取消目标点选：主动技/引擎流程（带 _resolve）返回 null/[]，技能视为未发动；
 * 普通出牌选目标则清空选择回到手牌状态 */
function cancelTargeting() {
  const t = UIState.targeting;
  resetSelection();
  if (t && t._resolve) t._resolve((t.max || 1) > 1 ? [] : null);
  updateAll();
}

function setBannerButtons(show) {
  const bar = document.getElementById('confirm-bar');
  bar.classList.toggle('hidden', !show);
}

function resetSelection() {
  UIState.sel = null; UIState.pb = null; UIState.targets = [];
  UIState.borrowA = null; UIState.targeting = null; UIState.sheMao = null;
  UIState.tieSuoExtra = null; UIState.playExtra = null;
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
  doPlay(card, t, { ...(UIState.tieSuoExtra || {}), ...(UIState.playExtra || {}) });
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

/* 奇袭（甘宁）主动技按钮：选一张黑色手牌 → 点选一名有牌的其他角色 → 当【过河拆桥】使用；
 * 两步均可取消，视为未发动。黑杀/黑装备走此按钮时按明确的奇袭意图强制转化（直接点牌仍按原用途） */
async function doQiXi(p) {
  if (!hasSkill(p, '奇袭')) return false;
  const picks = await pickHandCards({
    cards: p.hand.filter(c => suitColor(c) === 'black'),
    min: 1, max: 1,
    prompt: '【奇袭】：请点击一张黑色手牌当【过河拆桥】使用',
    allowCancel: true,
  });
  if (!picks || !picks.length) return false;                 /* 取消选牌：视为未发动 */
  const card = picks[0];
  const pb = playabilityOf(p, '过河拆桥');
  if (!pb.ok) { toastMsg(pb.why); return false; }
  const targets = await pickTargetsInteractive({
    candidates: pb.candidates, min: 1, max: 1,
    hint: `【奇袭】将 ${cardLabel(card)} 当【过河拆桥】使用：请点击目标角色`,
  });
  if (!targets || !targets.length) return false;             /* 取消目标：视为未发动 */
  await doPlay(card, targets, { asOverride: '过河拆桥' });
  return true;
}

/* 丈八蛇矛：两牌当杀 */
async function startSheMao() {
  const p = UIState.human;
  if (UIState.busy) return;
  const picks = await pickHandCards({
    cards: p.hand,
    min: 2, max: 2,
    prompt: '【丈八蛇矛】：请点击两张手牌当【杀】使用',
    allowCancel: true,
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
    Net.send({ t: 'ans', qid, value: { sheMao: picks.map(c => c.uid), targets: targets.map(x => x.idx) } });
    return;
  }
  UIState.busy = true;
  const [c1, c2] = picks;
  [c1, c2].forEach(c => { removeCard(p, c); toDiscard(c); });
  const virt = { ...c1, name: '杀', nature: 'normal', cat: 'basic', equipSub: null };
  log(`${pName(p)} 发动【丈八蛇矛】：将两张手牌当【杀】使用。`, 'weapon');
  p.shaUsed++;
  await useSha(p, virt, targets, { drunk: p.drunk });
  UIState.busy = false;
  updateAll();
}

/* 目标点选（通用：等待玩家点击座位；max>1 时点击累积，选满自动确认） */
function pickTargetsInteractive(opts) {
  const cands = (opts.candidates || []).filter(q => q.alive);
  if (!cands.length) return Promise.resolve(opts.multi ? [] : null);   /* 无合法目标：直接返回，避免死等 */
  return new Promise(resolve => {
    UIState.targeting = { ...opts, candidates: cands };
    UIState.targets = [];
    UIState.targeting._resolve = resolve;
    showTargetHint(opts.hint || '请点击座位选择目标', true);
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
    <div class="modal-prompt">${pName(ctx.user)} 的【${ctx.trickName || ctx.trick.name}】${ctx.target && ctx.target !== p ? `指向 ${pName(ctx.target)}` : ''}${ctx.countering ? '（这是一次反抵）' : ''}，是否使用【无懈可击】抵消？</div>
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
    while (list.children.length > 300) list.removeChild(list.firstChild);   /* 防长局日志 DOM 无限膨胀 */
  },
  refresh() {
    if (G.fast) return;
    if (window.Net && Net.hosting && Net.inGame) Net.broadcastSnap();   /* 联机：状态快照广播 */
    updateAll();
  },
  setPhase(text) {
    if (G.frozen || G.fast) return;
    const b = document.getElementById('phase-banner');
    const tag = document.getElementById('stage-tag');
    const m = String(text).split('·');
    if (tag) tag.textContent = m.length > 1 ? m[1].trim() : '';
    if (b) b.textContent = m.length > 1 ? m[0].trim() : String(text);
    /* 阶段切换同步重渲染自身面板：装备区奇袭金边等随阶段/回合显隐 */
    if (UIState.human) renderSelfPanel();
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
      <div class="wuxie-bar-sub">${pName(cur.user)} 的【${cur.trickName || cur.trick.name}】${cur.target ? ` → ${pName(cur.target)}` : ''}</div>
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
      tieji: { title: '【铁骑】', yes: '发动判定（红色则目标不能出闪）', no: '不发动' },
      guicai: { title: '【鬼才】', yes: '打出手牌代替判定牌', no: '不发动' },
      fankui: { title: '【反馈】', yes: '获得其一张牌', no: '放弃' },
      yiji: { title: '【遗计】', yes: '发动（观牌堆顶两张并分配）', no: '不发动' },
      ganglie: { title: '【刚烈】', yes: '发动判定（非红桃则其弃两张牌或受 1 点伤害）', no: '不发动' },
      'ganglie-drop': { title: '【刚烈】', yes: '弃置两张手牌', no: '受到 1 点伤害' },
      luoyi: { title: '【裸衣】', yes: '少摸一张牌（本回合杀/决斗伤害+1）', no: '正常摸牌' },
      keji: { title: '【克己】', yes: '跳过弃牌阶段', no: '正常弃牌' },
      luoshen: { title: '【洛神】', yes: '发动判定（黑色获得并可再来）', no: '停止' },
      cixiong: { title: '【雌雄双股剑】', yes: '发动（令其弃牌或你摸牌）', no: '不发动' },
      'cixiong-drop': { title: '【雌雄双股剑】', yes: '弃置一张手牌', no: '令对方摸一张牌' },
      jianxiong: { title: '【奸雄】', yes: '获得造成伤害的牌', no: '放弃' },
      kurou: { title: '【苦肉】', yes: '失去 1 点体力，摸两张牌', no: '不发动' },
      hujia: { title: '【护驾】', yes: '打出【闪】护驾', no: '不打出' },
      jijiang: { title: '【激将】', yes: '打出【杀】激将', no: '不打出' },
      'hujia-self': { title: '【护驾】（主公技）', yes: '请求魏势力角色代打【闪】', no: '不发动' },
      'jijiang-self': { title: '【激将】（主公技）', yes: '请求蜀势力角色代打【杀】', no: '不发动' },
      yaowu: { title: '【耀武】', yes: '回复 1 点体力', no: '改为摸一张牌' },
      wangzun: { title: '【妄尊】', yes: '摸一张牌（主公手牌上限-1）', no: '不发动' },
      tuxi: { title: '【突袭】', yes: '放弃摸牌，改为获得手牌', no: '正常摸牌' },
      liuli: { title: '【流离】', yes: '弃牌转移【杀】', no: '不转移' },
      biyue: { title: '【闭月】', yes: '摸一张牌', no: '不发动' },
      tianxiang: { title: '【天香】', yes: '弃红桃手牌，转移伤害', no: '不发动' },
      leiji: { title: '【雷击】', yes: '发动（令一名其他角色判定）', no: '不发动' },
      guidao: { title: '【鬼道】', yes: '打出黑色手牌代替判定牌', no: '不发动' },
      jushou: { title: '【据守】', yes: '摸三张牌并翻面（下回合跳过）', no: '不发动' },
      'shensu-draw': { title: '【神速】', yes: '跳过摸牌阶段，视为使用【杀】', no: '正常摸牌' },
      'shensu-discard': { title: '【神速】', yes: '弃装备牌并跳过出牌阶段', no: '不发动' },
      'guhuo-query': { title: '【蛊惑】质疑', yes: '质疑（亮出扣置牌）', no: '不质疑' },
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
    if (opts.peach) buttons.push({ label: `使用【桃】${opts.peach.name !== '桃' ? `（${cardLabel(opts.peach)} 当【桃】）` : ''}救 ${target.name}`, value: 'peach', primary: true });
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

  /* 通用多选弹窗（蛊惑声明等）：本地人类直接弹窗；远程成员走 choices 通道；AI 返回 null 放弃 */
  async chooseChoice(p, ctx) {
    if (G.frozen || stalePlayer(p)) return null;
    if (!p.isHuman) return null;
    if (p.remote) return Net.askRemote(p, { kind: 'choices', title: ctx.title, prompt: ctx.prompt, options: ctx.options });
    return await showModal({
      title: ctx.title || '请选择', prompt: ctx.prompt || '',
      buttons: (ctx.options || []).map(o => ({ label: o.label, value: o.value })),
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
    /* 手牌区点选：候选牌在手牌区高亮，其余置灰，不弹窗；火攻展示不可取消，其余可取消 */
    const titles = {
      'huogong-show': '【火攻】：请点击展示一张手牌',
      'huogong-discard': '【火攻】：请点击弃置一张同花色手牌',
      'guicai-pick': '【鬼才】：请点击一张手牌替换判定',
      'cixiong-discard': '【雌雄双股剑】：请点击弃置一张手牌',
      'qingnang-cost': '【青囊】：请点击弃置一张手牌',
      'fanjian-give': '【反间】：请点击选择给予的手牌',
    };
    const r = await pickHandCards({
      cards: ctx.type === 'huogong-show' ? p.hand : (ctx.matches || []),
      min: 1, max: 1,
      prompt: titles[ctx.type] || ctx.prompt || '请选择一张手牌',
      allowCancel: ctx.type !== 'huogong-show',
    });
    return r && r.length ? r[0] : null;
  },

  async chooseHandCards(p, ctx) {
    if (G.frozen || stalePlayer(p)) return null;
    if (!p.isHuman) return AI.chooseHandCards(p, ctx);
    if (p.remote) {
      /* 远程端同样手牌区点选：min 任意张语义（min<max 确认按钮）、cancel 取消语义随消息下发 */
      const uids = await Net.askRemote(p, {
        kind: 'handN', prompt: ctx.prompt, need: ctx.need,
        min: ctx.minPick != null ? ctx.minPick : ctx.need,
        cancel: ctx.type !== 'discard-phase',
        cards: p.hand.map(cardNetDef),
      });
      if (!uids || !uids.length) return null;
      return uids.map(u => p.hand.find(c => c.uid === u)).filter(Boolean);
    }
    /* 手牌区点选：need 张选满自动确认；minPick 任意张需点确认；弃牌阶段不可取消 */
    const minPick = ctx.minPick != null ? ctx.minPick : ctx.need;
    const r = await pickHandCards({
      cards: p.hand,
      min: minPick != null ? minPick : 1,
      max: ctx.need != null ? ctx.need : p.hand.length,
      prompt: ctx.prompt || '请选择手牌',
      allowCancel: ctx.type !== 'discard-phase',
    });
    return r || null;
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
        owner.hand.forEach(c => items.push({ card: c, hidden: owner !== p && !ctx.revealHand, label: '手牌' }));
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
      owner.hand.forEach(c => items.push({ card: c, hidden: owner !== p && !ctx.revealHand, label: '手牌' }));
    if (zones.includes('weapon') && owner.equips.weapon && !(ctx.exclude || []).includes(owner.equips.weapon)) items.push({ card: owner.equips.weapon, label: '武器' });
    if (zones.includes('armor') && owner.equips.armor) items.push({ card: owner.equips.armor, label: '防具' });
    if (zones.includes('horses')) {
      if (owner.equips.horseP) items.push({ card: owner.equips.horseP, label: '+1坐骑' });
      if (owner.equips.horseM) items.push({ card: owner.equips.horseM, label: '-1坐骑' });
    }
    if (zones.includes('judge')) owner.judgments.forEach(c => items.push({ card: c, label: '判定区' }));
    if (!items.length) return [];
    /* 自己的手牌+装备区（贯石斧/流离/离间）：手牌区点选；他人的手牌（背面）或判定区保留弹窗 */
    const hasJudge = zones.includes('judge') && owner.judgments.length;
    if (owner === p && !hasJudge) {
      const r = await pickHandCards({
        cards: items.filter(it => it.label === '手牌').map(it => it.card),
        equips: items.filter(it => it.label !== '手牌').map(it => it.card),
        min: ctx.need || 1, max: ctx.need || 1,
        prompt: ctx.type === 'takeFrom' ? (ctx.prompt || '请点击获得一张牌') : (ctx.prompt || '请点击选择要弃置的牌'),
        allowCancel: true,
      });
      return r || null;
    }
    const r2 = await showModal({
      title: (ctx.type === 'takeFrom' || ctx.type === 'tuxi-take') ? '获得一张牌' : '选择要弃置的牌',
      prompt: ctx.prompt + (owner !== p ? `（目标：${owner.name}）` : '（你自己的牌）'),
      cards: items,
      multiSelect: (ctx.need || 1) > 1,
      need: ctx.need || 1,
      buttons: (ctx.type === 'discard2')
        ? [{ label: `确认（选满后可用）`, value: '__pick', primary: true, disabled: true }, { label: '取消', value: null }]
        : [{ label: `确认（选满后可用）`, value: '__pick', primary: true, disabled: true }],
    });
    if (!r2) return null;
    const cards = (Array.isArray(r2) ? r2 : [r2]).map(x => x.card);
    return cards.length ? cards : null;
  },

  /* 通用目标点选：multi 为正整数时可点选多个（返回数组），否则单选（返回单个玩家或 null） */
  async chooseTarget(p, ctx) {
    if (G.frozen || stalePlayer(p)) return ctx.multi ? [] : null;
    if (!p.isHuman) return AI.chooseTarget(p, ctx);
    if (p.remote) {
      /* 远程成员：候选目标发 idx 列表，本端座位点选后回传（60s 无响应由 host 兜底取消） */
      const idxs = await Net.askRemote(p, {
        kind: 'target', prompt: ctx.prompt || '请点击座位选择目标', multi: ctx.multi || 1,
        cands: (ctx.candidates || []).filter(q => q.alive).map(q => q.idx),
      });
      if (!idxs) return ctx.multi ? [] : null;
      const arr = (Array.isArray(idxs) ? idxs : [idxs]).filter(i => G.players[i] && G.players[i].alive);
      if (ctx.multi) return arr;
      return arr.length ? G.players[arr[0]] : null;
    }
    if (ctx.multi) {
      const ts = await pickTargetsInteractive({
        candidates: ctx.candidates, min: 1, max: ctx.multi,
        hint: ctx.prompt || '请点击座位选择目标',
      });
      return ts || [];
    }
    const ts = await pickTargetsInteractive({
      candidates: ctx.candidates, min: 1, max: 1,
      hint: ctx.prompt || '请点击座位选择目标',
    });
    return ts && ts.length ? ts[0] : null;
  },

  /* 观星（诸葛亮）：官方风弹窗点击移动牌堆顶/底；返回 {top, bottom} 或 null（默认原序置顶） */
  async askGuanXing(p, cards) {
    if (G.frozen || stalePlayer(p)) return null;
    if (!p.isHuman) return AI.askGuanXing(p, cards);
    if (p.remote) {
      /* 远程成员：本端同款观星弹窗自选，回 {top:[uids], bottom:[uids]} 由 host 映射回实体牌 */
      const r = await Net.askRemote(p, { kind: 'guanxing', cards: cards.map(cardNetDef) });
      if (!r || !Array.isArray(r.top) || !Array.isArray(r.bottom)) return null;
      const mapU = uids => uids.map(u => cards.find(c => c.uid === u)).filter(Boolean);
      return { top: mapU(r.top), bottom: mapU(r.bottom) };
    }
    return await openGuanXingDialog(cards, 30);
  },

  /* 反间（周瑜）：目标选择一种花色 */
  async askPickSuit(p, ctx) {
    if (G.frozen || stalePlayer(p)) return null;
    if (!p.isHuman) return AI.askPickSuit(p, ctx);
    if (p.remote) return Net.askRemote(p, { kind: 'suit', prompt: ctx.prompt });   /* 远程成员弹窗自选花色 */
    return await showModal({
      title: '【反间】：选择花色',
      prompt: ctx.prompt,
      buttons: [
        { label: '♠ 黑桃', value: 'spade', primary: true },
        { label: '♥ 红桃', value: 'heart' },
        { label: '♣ 梅花', value: 'club' },
        { label: '♦ 方块', value: 'diamond' },
      ],
    });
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
