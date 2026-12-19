'use strict';
/* =====================================================================
 * 三国杀 · 游戏核心引擎
 * 回合流程 / 距离 / 出牌合法性 / 锦囊结算 / 伤害·濒死·死亡 / 胜负判定
 * 说明：所有需要玩家决策的环节通过 Bridge（UI 与 AI 的统一接口）异步询问。
 * ===================================================================== */

const G = {
  mode: null, players: [], deck: [], discard: [],
  turnIdx: 0, phase: '', over: false, winner: null,
  loopDone: true,  /* 当前局 gameLoop 是否已完全退出（训练器据此防竞态） */
  frozen: false,   /* 返回选场/重开时置 true：冻结旧局的日志、询问与渲染 */
  fast: false,     /* 训练器快速模式：跳过 UI 渲染与延时 */
  round: 1,        /* 行动轮次（主公第一轮先手压制用） */
  sus: [],         /* 身份推测矩阵 sus[观察者idx][目标idx]：>0 疑似反贼（敌），<0 疑似忠臣（友） */
};

/* ------------------------- 基础工具 ------------------------- */
function log(msg, cls) {
  if (G.frozen || G.fast) return;
  if (window.Bridge) Bridge.appendLog(msg, cls);
  else console.log(msg);
}
function refresh() { if (G.fast) return; if (window.Bridge) Bridge.refresh(); }
function delay(ms) { return new Promise(r => setTimeout(r, G.fast ? 0 : ms)); }
function alivePlayers() { return G.players.filter(p => p.alive); }
function othersOf(p) { return alivePlayers().filter(q => q !== p); }
function hasArmor(p, name) { return p.alive && p.equips.armor && p.equips.armor.name === name; }
function suitColor(card) { return SUIT[card.suit].color; }

/* ------------------------- 牌堆管理 ------------------------- */
function reshuffleIfNeeded() {
  if (G.deck.length === 0 && G.discard.length > 0) {
    G.deck = shuffleArr(G.discard);
    G.discard = [];
    log('牌堆已摸空，弃牌堆重新洗入牌堆。', 'sys');
  }
}
function drawFor(p, n, silent) {
  if (stalePlayer(p)) return [];
  const got = [];
  for (let i = 0; i < n; i++) {
    reshuffleIfNeeded();
    if (!G.deck.length) break;
    const c = G.deck.pop();
    p.hand.push(c);
    got.push(c);
  }
  if (!silent && got.length) log(`${p.name} 摸 ${got.length} 张牌。`);
  refresh();
  return got;
}
/* 牌进弃牌堆：同时写入右侧弃牌记录区（tag 标注来源场景），联机时广播给 client */
function toDiscard(card, tag, by) {
  G.discard.push(card);
  if (G.fast || G.frozen) return;   /* 训练局/旧局中断不记录 */
  appendDiscardLog(card, tag, by ? pName(by) : null);
  if (window.Net && Net.hosting && Net.inGame) Net.pushDiscard(card, tag, by);
}
function pName(p) { return `${p.name}${p === UIState.human ? '（你）' : ''}`; }

/* 玩家是否属于当前对局：旧局的异步流程在新局开始后必须静默退出 */
function stalePlayer(p) { return !G.players.length || !G.players.includes(p); }

function removeCard(p, card) {
  let i = p.hand.indexOf(card);
  if (i >= 0) { p.hand.splice(i, 1); return; }
  for (const k of ['weapon', 'armor', 'horseP', 'horseM']) {
    if (p.equips[k] === card) { p.equips[k] = null; return; }
  }
  i = p.judgments.indexOf(card);
  if (i >= 0) p.judgments.splice(i, 1);
}
function regionCards(p) {
  return [...p.hand,
    ...['weapon', 'armor', 'horseP', 'horseM'].map(k => p.equips[k]).filter(Boolean),
    ...p.judgments];
}
/* 区域内牌数：镜像端他人 hand 为空数组（仅 handCount），以 handCount 补齐计数 */
function regionCardCount(p) {
  const extra = p.handCount != null ? Math.max(0, p.handCount - p.hand.length) : 0;
  return regionCards(p).length + extra;
}

/* ------------------------- 距离与范围 ------------------------- */
function distSteps(a, b) {
  /* 距离按存活角色的座次环绕计算（阵亡角色不计入，其余人重新环绕） */
  const list = alivePlayers();
  const ai = list.indexOf(a), bi = list.indexOf(b);
  if (ai < 0 || bi < 0) return 1;
  const d = Math.abs(ai - bi);
  return Math.min(d, list.length - d);
}
function distance(a, b) {
  let d = distSteps(a, b);
  if (b.equips.horseP) d += 1;
  if (a.equips.horseM) d -= 1;
  return Math.max(1, d);
}
function attackRange(p) {
  const w = p.equips.weapon;
  return w ? (w.range || 1) : 1;
}
function inShaRange(p, t) { return distance(p, t) <= attackRange(p); }

/* ------------------------- 阵营关系 -------------------------
 * 非身份场：同身份即同队（公开）。
 * 身份场：AI 不知晓隐藏身份，仅凭行为推测（G.sus 矩阵）判断敌友：
 *   削弱主公的大概率是反贼，救主公/杀反贼的大概率是忠臣；
 *   主公与死者身份公开；内奸独行，先借忠臣除贼，最后再翻脸。 */
const SUS_ENEMY = 4;    /* 敌意 ≥ 4 → 视为敌人 */
const SUS_FRIEND = -4;  /* 友意 ≤ -4 → 视为疑似队友 */

function initSuspicion() {
  G.sus = G.players.map(a => G.players.map(b => {
    if (a === b) return 0;
    /* 主公开置身份：初始把主公当潜在队友；主公对所有人中立 */
    return b.identity === 'zhu' ? -5 : 0;
  }));
}

/* 行为观察：source 对 target 的 damage/save/kill/wuxie 行为，
 * 更新所有存活观察者（含 target 自己）对 source 的身份推测 */
function observeAction(source, target, kind) {
  if (!G.mode || G.mode.kind !== 'identity' || !G.sus.length) return;
  if (!source || !target || source === target || !source.alive) return;
  if (kind !== 'kill' && !target.alive) return;
  for (const o of G.players) {
    if (!o.alive || o === source) continue;
    const cur = G.sus[o.idx][source.idx];
    let delta = 0;
    if (kind === 'damage') {
      if (target.identity === 'zhu') delta = 8;                 /* 削弱主公 → 大概率反贼 */
      else if (target === o) delta = 4;                          /* 谁打我谁可疑 */
      else if (G.sus[o.idx][target.idx] > 2) delta = -2;         /* 打“我看是敌”的人 → 像友 */
      else if (G.sus[o.idx][target.idx] < -2) delta = 4;         /* 打“我看是友”的人 → 像敌 */
    } else if (kind === 'save') {
      if (target === o) delta = -7;                              /* 雪中送炭，最友好 */
      else if (target.identity === 'zhu') delta = -6;            /* 救主公 → 像忠臣 */
      else if (G.sus[o.idx][target.idx] > 2) delta = 4;          /* 敌的救星 → 像敌 */
      else if (G.sus[o.idx][target.idx] < -2) delta = -2;        /* 救友 → 像友 */
    } else if (kind === 'kill') {
      /* 死者身份已亮明（公开信息） */
      if (target.identity === 'fan') delta = -6;                 /* 杀反贼 → 像忠/内 */
      else if (target.identity === 'zhong' && source.identity === 'zhu') delta = 0;
      else if (target.identity === 'zhong') delta = 2;           /* 杀忠臣 → 像反贼 */
      else if (target.identity === 'zhu') delta = -8;            /* 杀主公 → 定是反贼/内 */
    } else if (kind === 'wuxie') {
      if (target === o) delta = -5;
      else if (target.identity === 'zhu') delta = -4;
      else if (G.sus[o.idx][target.idx] > 2) delta = -2;
      else if (G.sus[o.idx][target.idx] < -2) delta = 3;
    }
    if (!delta) continue;
    let nv = cur + delta;
    /* 主公身份公开：对主公的怀疑封顶（不可能被猜成反贼） */
    if (source.identity === 'zhu') nv = Math.min(nv, -3);
    G.sus[o.idx][source.idx] = Math.max(-10, Math.min(10, nv));
  }
}

function isAlly(a, b) {
  if (a === b || !a.alive || !b.alive) return false;
  if (G.mode.kind !== 'identity') return a.identity === b.identity;  // 排位/单挑：同身份即同队
  if (!G.sus.length) return false;
  /* 身份场（推测视角） */
  if (a.identity === 'zhu') return G.sus[a.idx][b.idx] <= SUS_FRIEND;
  if (a.identity === 'zhong') return b.identity === 'zhu' || G.sus[a.idx][b.idx] <= SUS_FRIEND;
  if (a.identity === 'fan') return b.identity !== 'zhu' && G.sus[a.idx][b.idx] >= SUS_ENEMY;  /* 打主公狠的疑似同伙 */
  return false;  /* 内奸独行 */
}
function isEnemy(a, b) {
  if (!a.alive || !b.alive || a === b) return false;
  if (G.mode.kind !== 'identity') return !isAlly(a, b);
  if (!G.sus.length) return false;
  if (a.identity === 'zhu') return G.sus[a.idx][b.idx] >= SUS_ENEMY;
  if (a.identity === 'zhong') return b.identity !== 'zhu' && G.sus[a.idx][b.idx] >= SUS_ENEMY;
  if (a.identity === 'fan') {
    if (b.identity === 'zhu') return true;                       /* 主公开置：必敌 */
    return G.sus[a.idx][b.idx] <= SUS_FRIEND;                    /* 疑似忠臣为敌；同伙/中立非敌 */
  }
  /* 内奸：疑似反贼为敌；反贼清完（按推测）后主公与疑似忠臣皆转敌 */
  const fansLeft = alivePlayers().filter(q => q !== a && G.sus[a.idx][q.idx] >= SUS_ENEMY).length;
  if (b.identity === 'zhu') return fansLeft === 0;
  if (G.sus[a.idx][b.idx] >= SUS_ENEMY) return true;
  if (G.sus[a.idx][b.idx] <= SUS_FRIEND) return fansLeft === 0;
  return false;
}
function alliesOf(p) { return alivePlayers().filter(q => q !== p && isAlly(p, q)); }

/* ------------------------- 出牌合法性 ------------------------- */
/* 返回 {ok, why, targets:'self'|'none'|'one'|'borrow'|'tiesuo', candidates:[], multi}
 * multi>1 时为方天画戟多目标杀 */
function playability(p, card) {
  const bad = why => ({ ok: false, why });
  const alive = alivePlayers();
  switch (card.name) {
    case '杀': {
      const crossbow = p.equips.weapon && p.equips.weapon.name === '诸葛连弩';
      if (!crossbow && p.shaUsed >= 1) return bad('本回合已使用过【杀】');
      const cands = othersOf(p).filter(t => inShaRange(p, t));
      if (!cands.length) return bad('攻击范围内没有可攻击的角色');
      const multi = (p.hand.length === 1 && p.equips.weapon && p.equips.weapon.name === '方天画戟') ? 3 : 1;
      return { ok: true, mode: 'targets', candidates: cands, min: 1, max: multi };
    }
    case '桃': {
      if (p.hp >= p.maxHp) return bad('体力已满，出牌阶段【桃】只能对自己使用');
      return { ok: true, mode: 'self' };
    }
    case '酒': {
      if (p.drunkUsed) return bad('每回合限使用一次【酒】');
      return { ok: true, mode: 'self' };
    }
    case '无中生有': return { ok: true, mode: 'confirm' };
    case '无懈可击': return bad('【无懈可击】只能在响应锦囊时使用');
    case '过河拆桥': {
      const cands = othersOf(p).filter(t => regionCardCount(t) > 0);
      if (!cands.length) return bad('场上没有有牌的其他角色');
      return { ok: true, mode: 'targets', candidates: cands, min: 1, max: 1 };
    }
    case '顺手牵羊': {
      const cands = othersOf(p).filter(t => distance(p, t) <= 1 && regionCardCount(t) > 0);
      if (!cands.length) return bad('距离 1 以内没有可取牌的角色');
      return { ok: true, mode: 'targets', candidates: cands, min: 1, max: 1 };
    }
    case '决斗': {
      const cands = othersOf(p);
      if (!cands.length) return bad('没有其他存活角色');
      return { ok: true, mode: 'targets', candidates: cands, min: 1, max: 1 };
    }
    case '借刀杀人': {
      const cands = othersOf(p).filter(a => {
        if (!a.equips.weapon) return false;
        return othersOf(a).some(b => inShaRange(a, b));
      });
      if (!cands.length) return bad('没有装备武器且其攻击范围内有其他角色的目标');
      return { ok: true, mode: 'targets', candidates: cands, min: 1, max: 1, borrow: true };
    }
    case '南蛮入侵': case '万箭齐发': {
      if (!othersOf(p).length) return bad('没有其他存活角色');
      return { ok: true, mode: 'confirm' };
    }
    case '桃园结义': return { ok: true, mode: 'confirm' };
    case '五谷丰登': return { ok: true, mode: 'confirm' };
    case '火攻': {
      const cands = othersOf(p).filter(t => (t.handCount != null ? t.handCount : t.hand.length) > 0);
      if (!cands.length) return bad('没有有手牌的目标');
      return { ok: true, mode: 'targets', candidates: cands, min: 1, max: 1 };
    }
    case '铁索连环': return { ok: true, mode: 'tiesuo' };
    case '乐不思蜀': {
      const cands = othersOf(p).filter(t => !t.judgments.some(j => j.name === '乐不思蜀'));
      if (!cands.length) return bad('所有角色的判定区都已有【乐不思蜀】');
      return { ok: true, mode: 'targets', candidates: cands, min: 1, max: 1 };
    }
    case '兵粮寸断': {
      const cands = othersOf(p).filter(t => distance(p, t) <= 1 && !t.judgments.some(j => j.name === '兵粮寸断'));
      if (!cands.length) return bad('距离 1 以内没有可使用的目标');
      return { ok: true, mode: 'targets', candidates: cands, min: 1, max: 1 };
    }
    case '闪电': {
      if (p.judgments.some(j => j.name === '闪电')) return bad('你的判定区已有【闪电】');
      return { ok: true, mode: 'self' };
    }
    default:
      if (card.cat === 'equip') return { ok: true, mode: 'self' };
      return bad('此牌不能主动使用');
  }
}

/* ------------------------- 无懈可击（全场读条同时响应） ------------------------- */
/* 每一层响应：所有持有【无懈可击】的角色同时进入 WUXIE_WINDOW 毫秒读条，
 * 第一个打出者生效；无人打出则视为全部放弃。被抵消后进入反抵层，重新读条（最深 8 层）。
 * ctx = {user, trick, target, countering} ; 返回 true 表示最终被抵消 */
const WUXIE_WINDOW = 5000;

async function askWuxie(ctx) {
  let countered = false;
  let depth = ctx.depth || 0;
  let cur = { user: ctx.user, trick: ctx.trick, target: ctx.target };
  while (depth < 8 && !G.over && !G.frozen) {
    const holders = alivePlayers().filter(q => q.hand.some(c => c.name === '无懈可击'));
    if (!holders.length) break;
    const hideBar = Bridge.showWuxieBar(cur, depth);
    let winner = null;
    try { winner = await raceWuxie(holders, cur, depth, countered); }
    finally { hideBar(); }
    if (!winner) break;
    const wuxieCard = winner.hand.find(c => c.name === '无懈可击');
    removeCard(winner, wuxieCard);
    toDiscard(wuxieCard, '无懈对拼', winner);
    log(`${pName(winner)} 使用【无懈可击】${depth === 0 ? '抵消' : '反抵'}${cur.target ? `了针对 ${pName(cur.target)} 的效果` : ''}。`, 'wuxie');
    observeAction(winner, cur.target, 'wuxie');
    refresh();
    countered = !countered;
    depth++;
    cur = { user: winner, trick: wuxieCard, target: cur.target, countering: true };
  }
  return countered;
}

/* 全场同时响应：第一个打出者生效；读条窗口结束仍无人打出则全部放弃 */
function raceWuxie(holders, cur, depth, countered) {
  return new Promise(resolve => {
    let settled = false;
    let dlg = null;
    const finish = q => {
      if (!settled) { settled = true; if (dlg) dlg.cancel(); resolve(q); }
    };
    if (G.frozen) { resolve(null); return; }
    const wctx = { ...cur, depth, countered };
    /* AI：随机反应延迟后决策，模拟真实读条抢答 */
    holders.filter(q => !q.isHuman).forEach(q => {
      (async () => {
        await delay(250 + Math.floor(Math.random() * 2400));
        if (settled || G.over || !q.hand.some(c => c.name === '无懈可击')) return;
        const card = await AI.askWuxie(q, wctx);
        if (card && !settled) finish(q);
      })();
    });
    /* 人类（本地 + 远程联机玩家）：各自弹出 5 秒倒计时响应窗，第一个打出者生效 */
    let firstDlg = null;
    holders.filter(q => q.isHuman).forEach(q => {
      const d = Bridge.askWuxie(q, wctx);
      if (!firstDlg) firstDlg = d;
      d.promise.then(v => { if (v && !settled) finish(q); });
    });
    if (firstDlg) dlg = firstDlg;
    setTimeout(() => finish(null), G.fast ? 5 : WUXIE_WINDOW);
  });
}

/* ------------------------- 判定 ------------------------- */
async function judgeCard(p, reason) {
  if (stalePlayer(p)) return { uid: -1, name: '杀', suit: 'spade', rank: 1, pack: 'std', cat: 'basic', nature: 'normal', equipSub: null, range: null };
  reshuffleIfNeeded();
  const c = G.deck.pop();
  await Bridge.showJudge(p, c, reason);
  toDiscard(c, `判定·${reason}`, p);
  refresh();
  return c;
}

/* ------------------------- 伤害 / 濒死 / 死亡 ------------------------- */
async function applyDamage(target, amount, nature, source, opts = {}) {
  if (stalePlayer(target) || !target.alive || amount <= 0 || G.over) return;
  const ignoreArmor = !!opts.ignoreArmor;
  if (nature === 'fire' && hasArmor(target, '藤甲') && !ignoreArmor) amount += 1;
  if (hasArmor(target, '白银狮子') && !ignoreArmor) amount = Math.max(1, amount - 1);

  if (target.chained && nature !== 'normal') {
    /* 连环传导：从目标起所有连环状态角色依次受到同来源同程度同属性伤害 */
    const list = [];
    const start = target.idx;
    for (let i = 0; i < G.players.length; i++) {
      const q = G.players[(start + i) % G.players.length];
      if (q.alive && q.chained) list.push(q);
    }
    list.forEach(q => { q.chained = false; });
    log(`连环状态触发！${list.map(pName).join(' → ')} 依次受到传导伤害。`, 'chain');
    for (const q of list) {
      if (G.over) return;
      await applyDamageCore(q, amount, nature, source);
    }
    return;
  }
  await applyDamageCore(target, amount, nature, source);
}

async function applyDamageCore(target, amount, nature, source) {
  if (stalePlayer(target)) return;
  observeAction(source, target, 'damage');
  target.hp -= amount;
  const natStr = nature === 'fire' ? '火焰' : (nature === 'thunder' ? '雷电' : '');
  log(`${pName(target)} 受到 ${source ? pName(source) + ' 造成的' : ''}${amount} 点${natStr}伤害。`, 'damage');
  Bridge.flashDamage(target);
  refresh();
  await delay(500);
  if (target.hp <= 0) await dyingFlow(target, source);
}

/* 濒死流程：从当前回合角色开始按行动顺序询问求桃 */
async function dyingFlow(target, source) {
  if (stalePlayer(target)) return;
  while (target.hp <= 0 && target.alive && !G.over) {
    let acted = false;
    const order = [];
    const start = G.players[G.turnIdx] ? G.turnIdx : 0;
    for (let i = 0; i < G.players.length; i++) {
      const q = G.players[(start + i) % G.players.length];
      if (q.alive) order.push(q);
    }
    for (const asker of order) {
      if (target.hp > 0 || G.over) break;
      if (!asker.alive) continue;
      const peach = asker.hand.find(c => c.name === '桃');
      const jiu = (asker === target) ? asker.hand.find(c => c.name === '酒') : null;
      if (!peach && !jiu) continue;
      const pick = await Bridge.askSave(asker, target, { peach, jiu });
      if (pick === 'peach' && peach) {
        removeCard(asker, peach); toDiscard(peach);
        target.hp += 1; acted = true;
        log(`${pName(asker)} 对 ${pName(target)} 使用【桃】，其回复 1 点体力。`, 'heal');
      } else if (pick === 'jiu' && jiu) {
        removeCard(asker, jiu); toDiscard(jiu);
        target.hp += 1; acted = true;
        log(`${pName(asker)} 濒死时使用【酒】，回复 1 点体力。`, 'heal');
      }
      if (acted) observeAction(asker, target, 'save');
      refresh();
    }
    if (!acted) break;
  }
  if (target.hp <= 0 && target.alive) await killPlayer(target, source);
}

async function killPlayer(p, source) {
  if (stalePlayer(p)) return;
  p.alive = false; p.hp = 0; p.revealed = true; p.chained = false;
  log(`${pName(p)} 阵亡！身份亮明：${IDENTITY[p.identity].name}。`, 'death');
  observeAction(source, p, 'kill');
  [...p.hand].forEach(c => toDiscard(c, '阵亡', p)); p.hand = [];
  ['weapon', 'armor', 'horseP', 'horseM'].forEach(k => {
    if (p.equips[k]) { toDiscard(p.equips[k], '阵亡', p); p.equips[k] = null; }
  });
  p.judgments.forEach(c => toDiscard(c, '阵亡', p)); p.judgments = [];

  if (G.mode.rewards && source && source.alive && source !== p) {
    if (p.identity === 'fan') {
      drawFor(source, 3);
      log(`${pName(source)} 杀死反贼，摸三张牌。`, 'reward');
    }
    if (source.identity === 'zhu' && p.identity === 'zhong') {
      [...source.hand].forEach(c => toDiscard(c, '惩罚弃牌', source)); source.hand = [];
      ['weapon', 'armor', 'horseP', 'horseM'].forEach(k => {
        if (source.equips[k]) { toDiscard(source.equips[k], '惩罚弃牌', source); source.equips[k] = null; }
      });
      log(`主公杀死忠臣，弃置所有牌。`, 'reward');
    }
  }
  checkVictory();
  refresh();
}

function checkVictory() {
  if (G.over) return;
  const P = G.players;
  if (G.mode.kind === 'identity') {
    const zhu = P.find(x => x.identity === 'zhu');
    const fans = P.filter(x => x.alive && x.identity === 'fan');
    const neis = P.filter(x => x.alive && x.identity === 'nei');
    if (!zhu.alive) {
      const alive = P.filter(x => x.alive);
      if (alive.length === 1 && alive[0].identity === 'nei')
        G.winner = { side: 'nei', text: `内奸获胜！${pName(alive[0])} 成为唯一存活者。` };
      else
        G.winner = { side: 'fan', text: '反贼获胜！主公已被击败。' };
    } else if (fans.length === 0 && neis.length === 0) {
      G.winner = { side: 'zhu', text: '主公方获胜！所有反贼与内奸均被消灭。' };
    }
  } else if (G.mode.kind === 'team') {
    const zhong = P.filter(x => x.alive && x.identity === 'zhong');
    const fan = P.filter(x => x.alive && x.identity === 'fan');
    if (!zhong.length) G.winner = { side: 'fan', text: '反贼方（2、3号位）获胜！' };
    else if (!fan.length) G.winner = { side: 'zhong', text: '忠臣方（1、4号位）获胜！' };
  } else if (G.mode.kind === 'duel') {
    const alive = P.filter(x => x.alive);
    if (alive.length === 1) {
      const id = IDENTITY[alive[0].identity].name;
      G.winner = { side: alive[0].identity, text: `${pName(alive[0])} 获胜！（${id}方）` };
    }
  }
  if (G.winner) {
    G.over = true;
    log(G.winner.text, 'victory');
  }
}

/* ------------------------- 打出【杀】响应 ------------------------- */
function pickShaInHand(p) {
  return p.hand.find(c => c.name === '杀') || null;
}

/* ------------------------- 使用【杀】 ------------------------- */
async function useSha(user, card, targets, opts = {}) {
  const weapon = user.equips.weapon;
  const ignoreArmor = !!(weapon && weapon.name === '青釭剑');
  let nature = card.nature;
  const isBlack = suitColor(card) === 'black';

  for (const t of ccwSort(user, targets)) {
    if (!t.alive || G.over) continue;
    if (nature === 'normal' && weapon && weapon.name === '朱雀羽扇') {
      /* 朱雀羽扇：杀指定目标后询问使用者是否改为火焰伤害（对方知情后再决定是否出闪） */
      const use = await Bridge.askBool(user, {
        type: 'zhuque', target: t,
        prompt: `【朱雀羽扇】：是否将对 ${pName(t)} 的【杀】改为火焰伤害？`,
      });
      if (use) {
        nature = 'fire';
        log(`${pName(user)} 发动【朱雀羽扇】，将【杀】改为火焰伤害。`, 'weapon');
      }
    }
    if (!ignoreArmor && isBlack && hasArmor(t, '仁王盾')) {
      log(`${pName(t)} 的【仁王盾】使黑色【杀】无效。`, 'armor');
      continue;
    }
    if (!ignoreArmor && nature === 'normal' && hasArmor(t, '藤甲')) {
      log(`${pName(t)} 的【藤甲】使普通【杀】无效。`, 'armor');
      continue;
    }
    let dodged = await askDodge(t, { ignoreArmor, user, nature });   /* true = 目标已用【闪】/八卦阵闪避 */

    if (dodged && weapon && weapon.name === '贯石斧') {
      const use = await Bridge.askBool(user, {
        type: 'guanshifu', target: t,
        prompt: `【贯石斧】生效：是否弃置两张牌强制命中 ${pName(t)}？`,
      });
      if (use) {
        const cost = await Bridge.chooseCardsFromRegions(user, {
          type: 'discard2', need: 2, zones: ['hand', 'weapon', 'armor', 'horses'],
          exclude: [weapon],   /* 贯石斧不能弃置自身 */
          prompt: '请选择两张牌弃置（贯石斧强制命中，不能弃贯石斧自身）',
        });
        if (cost && cost.length === 2) {
          cost.forEach(c => { removeCard(user, c); toDiscard(c, '贯石斧', user); });
          log(`${pName(user)} 发动【贯石斧】，弃置两张牌强制命中。`, 'weapon');
          dodged = false;
        }
      }
    }

    if (dodged) {
      /* 青龙偃月刀：可对相同目标追杀 */
      if (weapon && weapon.name === '青龙偃月刀') {
        let chasing = true;
        while (chasing && t.alive && !G.over) {
          const again = await Bridge.askShaFollow(user, { target: t, prompt: `【青龙偃月刀】：是否对 ${pName(t)} 再使用一张【杀】？` });
          if (!again) break;
          const sha2 = pickShaInHand(user);
          if (!sha2) { log(`${pName(user)} 没有可用的【杀】。`); break; }
          removeCard(user, sha2); toDiscard(sha2, '打出', user);
          log(`${pName(user)} 追加使用 ${cardLabel(sha2)} 攻击 ${pName(t)}。`, 'weapon');
          const dodged2 = await askDodge(t, { ignoreArmor, user });
          if (!dodged2) {
            await shaHit(user, t, 1, nature, ignoreArmor);
            chasing = false;
          }
        }
      }
      continue;
    }
    await shaHit(user, t, opts.drunk ? 2 : 1, nature, ignoreArmor);
  }
  opts.drunk = false;
  user.drunk = false;   /* 【酒】的加成随本次【杀】结算完毕而消耗 */
  refresh();
}

async function shaHit(user, t, amount, nature, ignoreArmor) {
  const weapon = user.equips.weapon;
  /* 寒冰剑：防止伤害改为弃置两张牌 */
  if (weapon && weapon.name === '寒冰剑' && regionCards(t).length >= 2) {
    const use = await Bridge.askBool(user, {
      type: 'hanbing', target: t,
      prompt: `【寒冰剑】：是否防止对 ${pName(t)} 的伤害，改为弃置其两张牌？`,
    });
    if (use) {
      const picks = await Bridge.chooseCardsFromRegions(user, {
        type: 'discardFrom', need: 2, zones: ['hand', 'weapon', 'armor', 'horses'], owner: t,
        prompt: `弃置 ${pName(t)} 的两张牌（寒冰剑）`,
      });
      if (picks && picks.length === 2) {
        picks.forEach(c => { removeCard(t, c); toDiscard(c, '寒冰剑', user); });
        log(`${pName(user)} 发动【寒冰剑】，弃置了 ${pName(t)} 的两张牌。`, 'weapon');
        return;
      }
    }
  }
  let dmg = amount;
  if (weapon && weapon.name === '古锭刀' && t.hand.length === 0) {
    dmg += 1;
    log(`【古锭刀】锁定技：目标没有手牌，伤害+1。`, 'weapon');
  }
  await applyDamage(t, dmg, nature, user, { ignoreArmor });

  /* 麒麟弓：造成伤害后可弃置目标一张坐骑 */
  if (t.alive && weapon && weapon.name === '麒麟弓' && (t.equips.horseP || t.equips.horseM)) {
    const horse = await Bridge.chooseCardsFromRegions(user, {
      type: 'discardFrom', need: 1, zones: ['horses'], owner: t,
      prompt: `【麒麟弓】：可弃置 ${pName(t)} 的一张坐骑牌`,
    });
    if (horse && horse.length === 1) {
      removeCard(t, horse[0]); toDiscard(horse[0], '麒麟弓', user);
      log(`${pName(user)} 发动【麒麟弓】，弃置了 ${pName(t)} 的坐骑。`, 'weapon');
    }
  }
}

/* 询问目标是否闪避：八卦阵 → 闪 */
async function askDodge(t, ctx) {
  /* 八卦阵 */
  if (hasArmor(t, '八卦阵') && !ctx.ignoreArmor) {
    const use = await Bridge.askBool(t, {
      type: 'bagua', user: ctx.user,
      prompt: `${ctx.user ? pName(ctx.user) : ''}对你使用${ctx.nature === 'fire' ? '火焰' : ''}【杀】，是否发动【八卦阵】进行判定？`,
    });
    if (use) {
      const r = await judgeCard(t, '八卦阵');
      if (suitColor(r) === 'red') {
        log(`【八卦阵】判定为红色，视为 ${pName(t)} 打出了一张【闪】。`, 'armor');
        return true;
      }
      log(`【八卦阵】判定不为红色，防具未生效。`, 'armor');
    }
  }
  while (true) {
    const shan = t.hand.find(c => c.name === '闪');
    if (!shan) return false;
    const use = await Bridge.askBool(t, {
      type: 'dodge', user: ctx.user,
      prompt: `${ctx.user ? pName(ctx.user) : ''}对你使用${ctx.nature === 'fire' ? '火焰' : ''}【杀】，是否使用【闪】？（当前 ${t.hand.filter(c => c.name === '闪').length} 张）`,
    });
    if (!use) return false;
    removeCard(t, shan); toDiscard(shan, '打出', t);
    log(`${pName(t)} 使用 ${cardLabel(shan)} 抵消了【杀】。`, 'dodge');
    refresh();
    return true;
  }
}

/* ------------------------- 锦囊结算 ------------------------- */
/* 从 start 起按逆时针（行动顺序：下家 = idx 递增方向）排列的存活玩家 */
function ccwFrom(start) {
  const order = [];
  for (let i = 0; i < G.players.length; i++) {
    const q = G.players[(start.idx + i) % G.players.length];
    if (q.alive) order.push(q);
  }
  return order;
}
/* 将目标列表按“从 user 起逆时针”的顺序排序（多目标锦囊的结算顺序） */
function ccwSort(user, list) {
  const ordered = ccwFrom(user).filter(q => list.includes(q));
  return ordered.concat(list.filter(q => !ordered.includes(q)));
}

async function resolveDuel(user, target) {
  let cur = target, other = user;
  while (!G.over && cur.alive && other.alive) {
    const sha = pickShaInHand(cur);
    const play = sha ? await Bridge.askPlayOutSha(cur, {
      type: 'duel', other,
      prompt: `【决斗】：是否打出【杀】回应 ${pName(other)}？（你的【杀】：${cur.hand.filter(c => c.cat === 'basic' && c.name.includes('杀')).length} 张）`,
    }) : false;
    if (!play || !sha) {
      await applyDamage(cur, 1, 'normal', other);
      break;
    }
    removeCard(cur, sha); toDiscard(sha, '打出', cur);
    log(`${pName(cur)} 打出 ${cardLabel(sha)} 应战。`, 'trick');
    [cur, other] = [other, cur];
  }
}

/* 南蛮入侵 / 万箭齐发 */
async function resolveAOE(user, card) {
  const need = card.name === '南蛮入侵' ? '杀' : '闪';
  /* 由当前回合角色起逆时针逐个结算，每名目标结算前均有无懈读条 */
  for (const t of ccwSort(user, othersOf(user))) {
    if (G.over) return;
    log(`【${card.name}】结算：${pName(t)}`, 'trick');
    if (await askWuxie({ user, trick: card, target: t })) { log(`【${card.name}】对 ${pName(t)} 的效果被抵消。`, 'wuxie'); continue; }
    if (hasArmor(t, '藤甲')) {
      log(`${pName(t)} 的【藤甲】使【${card.name}】无效。`, 'armor');
      continue;
    }
    const resp = t.hand.find(c => c.name === need);
    const use = resp ? await Bridge.askPlayOutSha(t, {
      type: 'aoe', need, user,
      prompt: `【${card.name}】：请打出一张【${need}】，否则受到 1 点伤害。（你有 ${t.hand.filter(c => c.name === need).length} 张【${need}】）`,
    }) : false;
    if (use && resp) {
      removeCard(t, resp); toDiscard(resp, '打出', t);
      log(`${pName(t)} 打出 ${cardLabel(resp)} 响应。`, 'trick');
    } else {
      await applyDamage(t, 1, 'normal', user);
    }
  }
}

/* 桃园结义 */
async function resolveTaoYuan(user, card) {
  for (const t of ccwSort(user, alivePlayers())) {
    if (G.over) return;
    if (t.hp >= t.maxHp) continue;
    if (await askWuxie({ user, trick: card, target: t })) continue;
    t.hp = Math.min(t.maxHp, t.hp + 1);
    log(`${pName(t)} 回复 1 点体力（桃园结义）。`, 'heal');
    refresh();
    await delay(300);
  }
}

/* 五谷丰登：中央亮牌区全员依次选牌，已选牌变灰并标注归属号位 */
async function resolveWuGu(user, card) {
  const alive = alivePlayers();
  const pool = [];
  for (let i = 0; i < alive.length; i++) {
    reshuffleIfNeeded();
    if (!G.deck.length) break;
    pool.push(G.deck.pop());
  }
  if (!pool.length) return;
  log(`【五谷丰登】亮出：${pool.map(cardLabel).join('、')}`, 'trick');
  const picks = [];   /* 已选标注 [{uid, seat}]，随选牌实时同步到亮牌区 */
  Bridge.showWuGuBoard(pool.slice(), picks.slice());
  await delay(600);
  const order = ccwFrom(user);   /* 从使用者起逆时针选牌 */
  for (const q of order) {
    if (!pool.length) break;
    if (G.over) { Bridge.hideWuGuBoard(); pool.forEach(toDiscard); return; }
    if (await askWuxie({ user, trick: card, target: q })) { log(`${pName(q)} 的选牌被抵消。`, 'wuxie'); continue; }
    const pick = await Bridge.chooseFromPool(q, {
      type: 'wugu', pool,
      prompt: `【五谷丰登】：请选择获得一张牌`,
    });
    if (pick) {
      pool.splice(pool.indexOf(pick), 1);
      q.hand.push(pick);
      picks.push({ uid: pick.uid, seat: q.idx });
      Bridge.updateWuGuBoard(picks.slice());
      log(`${pName(q)} 获得 ${cardLabel(pick)}。`, 'trick');
      refresh();
      await delay(600);
    }
  }
  Bridge.hideWuGuBoard();
  pool.forEach(toDiscard);
}

/* 火攻 */
async function resolveHuoGong(user, card, target) {
  if (await askWuxie({ user, trick: card, target })) return;
  const shown = await Bridge.chooseHandCard(target, {
    type: 'huogong-show', viewer: user,
    prompt: `${pName(user)} 对你使用【火攻】，请选择展示一张手牌`,
  });
  if (!shown) return;
  log(`${pName(target)} 展示了 ${cardLabel(shown)}。`, 'trick');
  await delay(600);
  const matches = user.hand.filter(c => c.suit === shown.suit);
  if (!matches.length) {
    log(`${pName(user)} 没有同花色（${SUIT[shown.suit].name}）手牌，【火攻】未造成伤害。`);
    return;
  }
  const discard = await Bridge.chooseHandCard(user, {
    type: 'huogong-discard', matches, target,
    prompt: `是否弃置一张${SUIT[shown.suit].name}手牌，对 ${pName(target)} 造成 1 点火焰伤害？（可取消）`,
  });
  if (discard) {
    removeCard(user, discard); toDiscard(discard, '火攻', user);
    log(`${pName(user)} 弃置 ${cardLabel(discard)}，【火攻】命中！`, 'trick');
    await applyDamage(target, 1, 'fire', user);
  } else {
    log(`${pName(user)} 放弃了【火攻】的弃牌。`);
  }
}

/* 铁索连环：mode='use'（targets）或 'recast' */
async function resolveTieSuo(user, card, mode, targets) {
  if (mode === 'recast') {
    removeCard(user, card); toDiscard(card, '重铸', user);
    log(`${pName(user)} 重铸【铁索连环】，摸一张牌。`);
    drawFor(user, 1, true);   /* 摸牌日志已含在重铸文案中，silent 避免重复 */
    return;
  }
  /* 使用（横置/重置）结算后，此牌同样正常进入弃牌堆 */
  removeCard(user, card); toDiscard(card);
  for (const t of ccwSort(user, targets)) {
    if (!t.alive) continue;
    if (await askWuxie({ user, trick: card, target: t })) continue;
    t.chained = !t.chained;
    log(`${pName(t)} ${t.chained ? '被横置，进入连环状态 🔗' : '被重置，解除连环状态'}。`, 'chain');
  }
  refresh();
}

/* 借刀杀人 */
async function resolveJieDao(user, card, a, b) {
  if (await askWuxie({ user, trick: card, target: a })) { log('【借刀杀人】被抵消。', 'wuxie'); return; }
  const sha = pickShaInHand(a);
  const agree = sha ? await Bridge.askPlayOutSha(a, {
    type: 'jiedao', target: b, user,
    prompt: `${pName(user)} 对你使用【借刀杀人】：是否对 ${pName(b)} 使用一张【杀】？否则将武器交给对方。`,
  }) : false;
  if (agree && sha) {
    removeCard(a, sha); toDiscard(sha);
    log(`${pName(a)} 被借刀，使用 ${cardLabel(sha)} 攻击 ${pName(b)}。`, 'trick');
    await useSha(a, sha, [b], {});
  } else {
    const w = a.equips.weapon;
    if (w) {
      a.equips.weapon = null;
      user.hand.push(w);
      log(`${pName(a)} 将 ${cardLabel(w)} 交给了 ${pName(user)}。`, 'trick');
      refresh();
    }
  }
}

/* 放置延时锦囊：官方规则——使用置入判定区时不能被无懈响应，响应时机在即将判定时 */
async function placeDelayed(user, card, target) {
  removeCard(user, card);
  card._by = user;   /* 记录使用者：判定前无懈的敌友判断依据（临时标记，不参与联机序列化） */
  target.judgments.push(card);
  log(`${pName(user)} 将【${card.name}】置于 ${pName(target)} 的判定区。`, 'trick');
  refresh();
}

/* ------------------------- 主出牌入口 ------------------------- */
async function playCard(p, card, targets = [], extra = {}) {
  if (stalePlayer(p) || !p.alive) return;
  log(`${pName(p)} 使用 ${cardLabel(card)}${targets.length ? ' → ' + targets.map(t => pName(t)).join('、') : ''}。`, 'play');
  Bridge.notifyPlay(p, card);

  switch (card.name) {
    case '杀': {
      p.shaUsed++;
      removeCard(p, card); toDiscard(card);
      await useSha(p, card, targets, { drunk: p.drunk });
      break;
    }
    case '桃': {
      removeCard(p, card); toDiscard(card);
      p.hp = Math.min(p.maxHp, p.hp + 1);
      log(`${pName(p)} 回复 1 点体力（当前 ${p.hp}/${p.maxHp}）。`, 'heal');
      break;
    }
    case '酒': {
      removeCard(p, card); toDiscard(card);
      p.drunkUsed = true; p.drunk = true;
      log(`${pName(p)} 使用【酒】，本回合下一张【杀】伤害+1。`, 'play');
      break;
    }
    case '无中生有': {
      removeCard(p, card); toDiscard(card);
      if (!(await askWuxie({ user: p, trick: card, target: p }))) drawFor(p, 2);
      break;
    }
    case '过河拆桥': {
      const t = targets[0];
      removeCard(p, card); toDiscard(card);
      if (await askWuxie({ user: p, trick: card, target: t })) break;
      const pick = await Bridge.chooseCardsFromRegions(p, {
        type: 'discardFrom', need: 1, zones: ['hand', 'weapon', 'armor', 'horses', 'judge'], owner: t,
        prompt: `弃置 ${pName(t)} 区域里的一张牌`,
      });
      if (pick && pick.length === 1) {
        removeCard(t, pick[0]); toDiscard(pick[0], '过河拆桥', p);
        log(`${pName(p)} 弃置了 ${pName(t)} 的 ${cardLabel(pick[0])}。`, 'trick');
      }
      break;
    }
    case '顺手牵羊': {
      const t = targets[0];
      removeCard(p, card); toDiscard(card);
      if (await askWuxie({ user: p, trick: card, target: t })) break;
      const pick = await Bridge.chooseCardsFromRegions(p, {
        type: 'takeFrom', need: 1, zones: ['hand', 'weapon', 'armor', 'horses', 'judge'], owner: t,
        prompt: `获得 ${pName(t)} 区域里的一张牌`,
      });
      if (pick && pick.length === 1) {
        removeCard(t, pick[0]);
        p.hand.push(pick[0]);
        log(`${pName(p)} 获得了 ${pName(t)} 的 ${cardLabel(pick[0])}。`, 'trick');
      }
      break;
    }
    case '决斗': {
      const t = targets[0];
      removeCard(p, card); toDiscard(card);
      if (!(await askWuxie({ user: p, trick: card, target: t }))) await resolveDuel(p, t);
      break;
    }
    case '借刀杀人': {
      const [a, b] = targets;
      removeCard(p, card); toDiscard(card);
      await resolveJieDao(p, card, a, b);
      break;
    }
    case '南蛮入侵': case '万箭齐发': {
      removeCard(p, card); toDiscard(card);
      await resolveAOE(p, card);
      break;
    }
    case '桃园结义': {
      removeCard(p, card); toDiscard(card);
      await resolveTaoYuan(p, card);
      break;
    }
    case '五谷丰登': {
      removeCard(p, card); toDiscard(card);
      await resolveWuGu(p, card);
      break;
    }
    case '火攻': {
      const t = targets[0];
      removeCard(p, card); toDiscard(card);
      await resolveHuoGong(p, card, t);
      break;
    }
    case '铁索连环': {
      await resolveTieSuo(p, card, extra.tiesuoMode || 'use', targets);
      break;
    }
    case '乐不思蜀': case '兵粮寸断': case '闪电': {
      const t = card.name === '闪电' ? p : targets[0];
      await placeDelayed(p, card, t);
      break;
    }
    default: {
      if (card.cat === 'equip') {
        removeCard(p, card);
        equipTo(p, card);
      }
    }
  }
  refresh();
}

function equipTo(p, card) {
  if (stalePlayer(p)) return;
  const slot = card.equipSub === 'weapon' ? 'weapon'
    : card.equipSub === 'armor' ? 'armor'
    : card.equipSub === 'horseP' ? 'horseP' : 'horseM';
  const old = p.equips[slot];
  if (old) {
    p.equips[slot] = null;
    toDiscard(old);
    log(`${pName(p)} 弃置了旧的 ${cardLabel(old)}。`, 'equip');
    if (old.name === '白银狮子') {
      p.hp = Math.min(p.maxHp, p.hp + 1);
      log(`${pName(p)} 失去【白银狮子】，回复 1 点体力。`, 'heal');
    }
  }
  p.equips[slot] = card;
  log(`${pName(p)} 装备了 ${cardLabel(card)}。`, 'equip');
  refresh();
}

/* ------------------------- 回合流程 ------------------------- */
async function resolveJudgmentZone(p) {
  while (p.judgments.length && p.alive && !G.over && !G.frozen) {
    const j = p.judgments.pop();  /* 后放置的先判定 */
    log(`${pName(p)} 的判定阶段：结算【${j.name}】。`, 'judge');
    /* 官方规则：即将判定时才可打出无懈可击抵消这一张延时锦囊牌，
     * 被抵消则该牌直接置入弃牌堆、判定不进行（无判定牌、无效果） */
    if (await askWuxie({ user: j._by || p, trick: j, target: p })) {
      if (j.name === '闪电') {
        /* 项目裁定：闪电被无懈抵消后不弃置，转移至下家判定区继续流转 */
        log(`【闪电】的判定被抵消，移至下家判定区。`, 'wuxie');
        const n = G.players.length;
        let t = G.players[(p.idx + 1) % n];
        for (let i = 0; i < n && !t.alive; i++) t = G.players[(t.idx + 1) % n];
        if (t.alive && !t.judgments.some(x => x.name === '闪电')) {
          t.judgments.push(j);
        } else {
          toDiscard(j, '无懈抵消', p);
          log(`下家判定区已有【闪电】或无法放置，【闪电】置入弃牌堆。`);
        }
      } else {
        toDiscard(j, '无懈抵消', p);
        log(`【${j.name}】的判定被抵消，置入弃牌堆。`, 'wuxie');
      }
      refresh();
      continue;
    }
    const r = await judgeCard(p, j.name);
    if (j.name === '乐不思蜀') {
      if (suitColor(r) === 'red') log('判定为红桃，【乐不思蜀】失效。', 'judge');
      else { p.skipPlay = true; log('判定不为红桃，将跳过出牌阶段！', 'judge'); }
    } else if (j.name === '兵粮寸断') {
      if (r.suit === 'club') log('判定为梅花，【兵粮寸断】失效。', 'judge');
      else { p.skipDraw = true; log('判定不为梅花，将跳过摸牌阶段！', 'judge'); }
    } else if (j.name === '闪电') {
      if (r.suit === 'spade' && r.rank >= 2 && r.rank <= 9) {
        log(`判定为 ${cardLabel(r)}，【闪电】命中！`, 'judge');
        await applyDamage(p, 3, 'thunder', null);
      } else {
        log(`判定为 ${cardLabel(r)}，【闪电】移至下家判定区。`, 'judge');
        const n = G.players.length;
        let t = G.players[(p.idx + 1) % n];
        for (let i = 0; i < n && !t.alive; i++) t = G.players[(t.idx + 1) % n];
        if (t.alive && !t.judgments.some(x => x.name === '闪电')) {
          t.judgments.push(j);
        } else {
          toDiscard(j, '判定·闪电', p);
          log(`下家判定区已有【闪电】或无法放置，【闪电】置入弃牌堆。`);
        }
        refresh();
        continue;  /* 闪电不弃置，已移动 */
      }
    }
    toDiscard(j, `判定·${j.name}`, p);   /* 延时锦囊结算完成弃置，与判定牌同标签 */
    refresh();
  }
  p.skipDraw = p.skipDraw || false;
}

async function playerTurn(p) {
  if (stalePlayer(p)) return;
  G.turnIdx = p.idx;
  p.shaUsed = 0; p.drunkUsed = false; p.drunk = false; p.skipPlay = false; p.skipDraw = false;
  G.phase = '准备阶段';
  log(`── ${pName(p)} 的回合 ──`, 'turn');
  Bridge.setPhase(`${pName(p)} · 准备阶段`);
  refresh();
  await delay(400);

  G.phase = '判定阶段';
  Bridge.setPhase(`${pName(p)} · 判定阶段`);
  await resolveJudgmentZone(p);
  if (G.over) return;
  await delay(300);

  G.phase = '摸牌阶段';
  if (p.skipDraw) {
    log(`${pName(p)} 跳过摸牌阶段。`, 'skip');
    Bridge.setPhase(`${pName(p)} · 跳过摸牌`);
  } else {
    Bridge.setPhase(`${pName(p)} · 摸牌阶段`);
    let n = 2;
    if (G.mode.kind === 'team' && p.idx === 0 && !p.firstDrawDone) { n = 1; log(`${pName(p)}（1号位）首个摸牌阶段只摸一张牌。`, 'rule'); }
    p.firstDrawDone = true;
    drawFor(p, n);
  }
  await delay(300);

  if (!G.over) {
    G.phase = '出牌阶段';
    if (p.skipPlay) {
      log(`${pName(p)} 跳过出牌阶段。`, 'skip');
      Bridge.setPhase(`${pName(p)} · 跳过出牌`);
    } else {
      Bridge.setPhase(`${pName(p)} · 出牌阶段`);
      if (p.isHuman) await Bridge.humanPlayPhase(p);
      else await AI.playPhase(p);
    }
  }
  if (G.over) return;
  await delay(200);

  G.phase = '弃牌阶段';
  Bridge.setPhase(`${pName(p)} · 弃牌阶段`);
  while (p.hand.length > Math.max(0, p.hp) && !G.over) {
    const need = p.hand.length - Math.max(0, p.hp);
    const picks = await Bridge.chooseHandCards(p, {
      type: 'discard-phase', need,
      prompt: `弃牌阶段：请弃置 ${need} 张手牌（手牌上限 = 当前体力 ${Math.max(0, p.hp)}）`,
    });
    if (!picks || !picks.length) break;
    picks.forEach(c => { removeCard(p, c); toDiscard(c, '弃牌阶段', p); });
    log(`${pName(p)} 弃置 ${picks.map(cardLabel).join('、')}。`, 'discard');
    refresh();
  }

  G.phase = '结束阶段';
  Bridge.setPhase(`${pName(p)} · 结束阶段`);
  await delay(300);
}

async function gameLoop() {
  G.loopDone = false;
  try {
    /* 捕获本局玩家数组引用：newGame 会换代 G.players，旧局的 gameLoop 依此立即退出，
     * 避免旧循环拿到新局玩家继续推进（双循环并发导致死锁/幽灵终局面板） */
    const myPlayers = G.players;
    let t = 0;
    while (!G.over && !G.frozen && G.players === myPlayers) {
      const p = G.players[t];
      if (p.alive) await playerTurn(p);
      if (G.over || G.frozen || G.players !== myPlayers) break;
      t = (t + 1) % G.players.length;
      if (t === 0) G.round++;
    }
    if (G.frozen || G.players !== myPlayers) return;   /* 被重开/新局打断，不弹终局面板 */
    if (G.fast) return;   /* 训练局：不弹终局面板，由训练器轮询 G.over 结算 */
    Bridge.setPhase('游戏结束');
    refresh();
    Bridge.showGameOver();
  } finally {
    /* 本局 gameLoop 完全退出（含训练局）：训练器等 loopDone 再复位 G.fast，
     * 避免旧循环在 fast 复位后走到 showGameOver 弹出幽灵终局面板 */
    G.loopDone = true;
  }
}

/* ------------------------- 开局 ------------------------- */
function newGame(modeKey, humanIdentity, netSeats) {
  clearDiscardLog();   /* 新局开始：清空上一局右侧弃牌记录区 */
  G.frozen = false;   /* 新局开始，解除冻结 */
  const mode = MODES[modeKey];
  G.mode = mode;   /* 单机/联机 host 均依赖全局模式引用（渲染与 AI 决策） */
  let players;
  if (netSeats) {
    /* 联机局：房主指定座次/名字/身份（主公固定 1 号位），remote 座位由远程成员操控 */
    players = netSeats.map((s, i) => ({
      idx: i,
      name: `${i + 1}号位·${s.name}`,
      identity: s.identity,
      revealed: mode.kind !== 'identity' || s.identity === 'zhu',
      maxHp: mode.hp + (mode.lordBonus && s.identity === 'zhu' ? 1 : 0),
      hp: mode.hp + (mode.lordBonus && s.identity === 'zhu' ? 1 : 0),
      hand: [], judgments: [], chained: false,
      equips: { weapon: null, armor: null, horseP: null, horseM: null },
      alive: true, isHuman: true, remote: !!s.remote,
      memberId: s.memberId || null,
      shaUsed: 0, drunk: false, drunkUsed: false,
      skipDraw: false, skipPlay: false, firstDrawDone: false,
    }));
  } else {
    let humanIdx = humanSeatFor(mode);
    /* 主公永远是 1 号位：座位修正已下沉到 assignIdentities（选主公直接落座 1 号位、
     * 选其他身份随机到 1 号位时人类改坐），此处无需前置处理 */
    const assigned = assignIdentities(mode, humanIdx, humanIdentity);
    const ids = assigned.ids;
    humanIdx = assigned.humanIdx;   /* 人类随机到 1 号位但非主公身份时改坐（主公固定 1 号位） */
    players = ids.map((id, i) => ({
      idx: i,
      name: seatName(i, mode),
      identity: id,
      revealed: mode.kind !== 'identity' || id === 'zhu',
      maxHp: mode.hp + (mode.lordBonus && id === 'zhu' ? 1 : 0),
      hp: mode.hp + (mode.lordBonus && id === 'zhu' ? 1 : 0),
      hand: [], judgments: [], chained: false,
      equips: { weapon: null, armor: null, horseP: null, horseM: null },
      alive: true, isHuman: i === humanIdx,
      shaUsed: 0, drunk: false, drunkUsed: false,
      skipDraw: false, skipPlay: false, firstDrawDone: false,
    }));
  }
  G.players = players;
  /* 供 UI 层使用：本地人类玩家引用（远程联机成员不占本地视角） */
  UIState.human = G.players.find(p => p.isHuman && !p.remote) || null;
  G.deck = shuffleArr(buildDeck());
  G.discard = [];
  G.turnIdx = 0;
  G.phase = '';
  G.over = false;
  G.winner = null;
  G.round = 1;
  initSuspicion();   /* 身份推测矩阵重置（身份场 AI 凭行为推测敌友） */

  /* 起始手牌（排位赛 4 号位 +1） */
  for (const p of G.players) {
    let n = mode.startHand;
    if (mode.kind === 'team' && p.idx === 3) n += 1;
    drawFor(p, n, true);
  }

  const human = G.players.find(p => p.isHuman);
  log(`【${mode.name}】开局！${mode.identityBrief}`, 'sys');
  if (netSeats) {
    /* 联机局：座位/身份是私人信息，各端自行打印（host 在 startNetGame、client 在首个快照） */
    if (mode.kind === 'identity') log(`主公是 ${pName(G.players[0])}（体力上限 ${G.players[0].maxHp}）。`, 'sys');
  } else {
    log(`你的座位：${human.name}，你的身份：${IDENTITY[human.identity].name}。`, 'sys');
    if (mode.kind === 'identity' && human.identity !== 'zhu') {
      log(`主公是 ${pName(G.players[0])}（体力上限 ${G.players[0].maxHp}）。`, 'sys');
    }
  }
  refresh();
  gameLoop();
}
