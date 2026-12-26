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
/* 红颜（小乔）：你的黑桃手牌均视为红桃牌（服务于天香的红桃手牌校验） */
function effectiveSuit(p, card) {
  if (!card || !card.suit) return card ? card.suit : null;
  return (hasSkill(p, '红颜') && card.suit === 'spade') ? 'heart' : card.suit;
}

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
  if (!silent && got.length) log(`${pName(p)} 摸 ${got.length} 张牌。`);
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
/* 以武将名称呼：有武将时用武将名（联机快照同用，日志/弹窗自动带武将名） */
function pName(p) {
  const base = heroName(p) || p.name;
  return `${base}${p === UIState.human ? '（你）' : ''}`;
}

/* 玩家是否属于当前对局：旧局的异步流程在新局开始后必须静默退出 */
function stalePlayer(p) { return !G.players.length || !G.players.includes(p); }

function removeCard(p, card) {
  let i = p.hand.indexOf(card);
  if (i >= 0) {
    p.hand.splice(i, 1);
    /* 连营（陆逊）：失去最后的手牌时摸一张牌 */
    if (p.alive && !G.over && hasSkill(p, '连营') && p.hand.length === 0) {
      drawFor(p, 1, true);
      log(`${pName(p)} 发动【连营】，摸一张牌。`, 'skill');
      refresh();
    }
    return;
  }
  for (const k of ['weapon', 'armor', 'horseP', 'horseM']) {
    if (p.equips[k] === card) {
      p.equips[k] = null;
      triggerXiaoJi(p);
      return;
    }
  }
  i = p.judgments.indexOf(card);
  if (i >= 0) p.judgments.splice(i, 1);
}
/* 枭姬（孙尚香）：失去装备区里的一张牌时摸两张牌（removeCard 装备分支与换装替换旧装共用） */
function triggerXiaoJi(p) {
  if (p.alive && !G.over && hasSkill(p, '枭姬')) {
    drawFor(p, 2, true);
    log(`${pName(p)} 发动【枭姬】，摸两张牌。`, 'skill');
    refresh();
  }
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
  if (hasSkill(a, '马术')) d -= 1;   /* 马超・锁定技：计算与其他角色的距离 -1 */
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
/* 武将转化技：以实体牌为代价，视为使用另一张牌。每张牌至多一条转化路径，避免双路径歧义：
 * 国色（大乔）→ 方块牌当【乐不思蜀】（装备牌保留正常装备用途，防 AI 装备劫持）；
 * 武圣（关羽）→ 红色非杀非装备牌当【杀】（装备牌保留正常装备用途）；龙胆（赵云）→ 【闪】当【杀】；
 * 奇袭（甘宁）→ 任意黑色牌（含手牌/装备区的装备牌）当【过河拆桥】；装备意图经 extra.asOverride=null 绕过转化 */
function convertedAs(p, card) {
  if (hasSkill(p, '国色') && card.suit === 'diamond' && card.cat !== 'equip' && card.name !== '乐不思蜀') return '乐不思蜀';
  if (card.name === '杀') return null;
  if (hasSkill(p, '武圣') && suitColor(card) === 'red' && card.cat !== 'equip') return '杀';
  if (hasSkill(p, '龙胆') && card.name === '闪') return '杀';
  if (hasSkill(p, '奇袭') && suitColor(card) === 'black') return '过河拆桥';   /* 任意黑色牌（含装备区的牌） */
  return null;
}
function convertSkillOf(p, card) {
  if (hasSkill(p, '国色') && card.suit === 'diamond' && card.cat !== 'equip' && card.name !== '乐不思蜀') return '国色';
  if (hasSkill(p, '武圣') && suitColor(card) === 'red' && card.cat !== 'equip') return '武圣';
  if (hasSkill(p, '龙胆') && card.name === '闪') return '龙胆';
  return '奇袭';
}

/* 蛊惑（于吉）可声明的牌名：基本牌与普通锦囊（借刀/铁索/延时锦囊结算复杂，不在声明列表） */
const GUHUO_DECL = ['杀', '桃', '酒', '无中生有', '决斗', '过河拆桥', '顺手牵羊', '火攻', '南蛮入侵', '万箭齐发', '桃园结义', '五谷丰登'];

/* 返回 {ok, why, targets:'self'|'none'|'one'|'borrow'|'tiesuo', candidates:[], multi}
 * multi>1 时为方天画戟多目标杀 */
function playability(p, card) {
  const as = convertedAs(p, card);
  if (as) return playabilityOf(p, as);
  return playabilityOf(p, card.name, card);
}

function playabilityOf(p, name, card) {
  const bad = why => ({ ok: false, why });
  const alive = alivePlayers();
  switch (name) {
    case '杀': {
      const crossbow = p.equips.weapon && p.equips.weapon.name === '诸葛连弩';
      if (!crossbow && p.shaUsed >= 1 && !hasSkill(p, '咆哮')) return bad('本回合已使用过【杀】');   /* 咆哮（张飞・锁定）：无次数限制 */
      let cands = othersOf(p).filter(t => inShaRange(p, t));
      /* 空城（诸葛亮・锁定）：无手牌时不能被选择为【杀】的目标 */
      cands = cands.filter(t => !(hasSkill(t, '空城') && t.hand.length === 0));
      /* 同疾（袁术・锁定）：其手牌数大于体力值时，攻击范围含其的角色不能被选择为【杀】的目标 */
      const tj = alivePlayers().find(x => x !== p && x.alive && hasSkill(x, '同疾') && x.hand.length > x.hp);
      if (tj) cands = cands.filter(t => t === tj || !inShaRange(t, tj));
      /* 藤甲：普通【杀】对其无效（火【杀】除外），不能被选择为目标 */
      cands = cands.filter(t => !(hasArmor(t, '藤甲') && card.nature !== 'fire'));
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
      /* 奇才（黄月英・锁定）：使用锦囊无距离限制；谦逊（陆逊・锁定）：不能被选择为【顺手牵羊】的目标 */
      const cands = othersOf(p).filter(t => (hasSkill(p, '奇才') || distance(p, t) <= 1) && regionCardCount(t) > 0 && !hasSkill(t, '谦逊'));
      if (!cands.length) return bad(hasSkill(p, '奇才') ? '没有可取牌的目标' : '距离 1 以内没有可取牌的角色');
      return { ok: true, mode: 'targets', candidates: cands, min: 1, max: 1 };
    }
    case '决斗': {
      /* 空城（诸葛亮・锁定）：无手牌时不能被选择为【决斗】的目标 */
      const cands = othersOf(p).filter(t => !(hasSkill(t, '空城') && t.hand.length === 0));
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
      /* 谦逊（陆逊・锁定）：不能被选择为【乐不思蜀】的目标 */
      const cands = othersOf(p).filter(t => !t.judgments.some(j => j.name === '乐不思蜀') && !hasSkill(t, '谦逊'));
      if (!cands.length) return bad('没有可使用【乐不思蜀】的目标');
      return { ok: true, mode: 'targets', candidates: cands, min: 1, max: 1 };
    }
    case '兵粮寸断': {
      /* 奇才（黄月英・锁定）：使用锦囊无距离限制 */
      const cands = othersOf(p).filter(t => (hasSkill(p, '奇才') || distance(p, t) <= 1) && !t.judgments.some(j => j.name === '兵粮寸断'));
      if (!cands.length) return bad(hasSkill(p, '奇才') ? '没有可使用的目标' : '距离 1 以内没有可使用的目标');
      return { ok: true, mode: 'targets', candidates: cands, min: 1, max: 1 };
    }
    case '闪电': {
      if (p.judgments.some(j => j.name === '闪电')) return bad('你的判定区已有【闪电】');
      return { ok: true, mode: 'self' };
    }
    default:
      if (card && card.cat === 'equip') return { ok: true, mode: 'self' };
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
  let cur = { user: ctx.user, trick: ctx.trick, target: ctx.target, trickName: ctx.trickName };   /* trickName：转化技后的显示名（如奇袭黑牌当拆桥），反抵时重建 cur 不带 → 回退实体牌名 */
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
  let c = G.deck.pop();
  await Bridge.showJudge(p, c, reason);
  /* 鬼才（司马懿）：任意角色的判定牌生效前，可打出手牌代替之 */
  let jc = false;   /* 本判定是否已被改判（鬼才/鬼道合计至多一次，简化结算） */
  const guicaiHolders = alivePlayers().filter(q => hasSkill(q, '鬼才') && q.hand.length && !G.over && !G.frozen);
  for (const g of guicaiHolders) {
    if (G.over || G.frozen || !g.hand.length) continue;
    const use = await Bridge.askBool(g, {
      type: 'guicai', judge: c, reason,
      prompt: `${pName(p)} 的【${reason}】判定牌为 ${cardLabel(c)}，是否发动【鬼才】打出手牌代替之？`,
    });
    if (!use) continue;
    const pick = await Bridge.chooseHandCard(g, {
      type: 'guicai-pick', matches: g.hand.slice(),
      prompt: '请选择一张手牌作为新的判定牌（鬼才）',
    });
    if (!pick) continue;
    removeCard(g, pick);
    toDiscard(c, `鬼才·${reason}`, g);
    c = pick;
    jc = true;
    log(`${pName(g)} 发动【鬼才】，用 ${cardLabel(pick)} 代替判定牌。`, 'skill');
    refresh();
    await Bridge.showJudge(p, c, `${reason}·鬼才`);
    break;   /* 每次判定至多一名鬼才改判一次，简化结算 */
  }
  /* 鬼道（张角）：一名角色的判定牌生效前，可打出一张黑色手牌代替之 */
  if (!jc) {
    const guidaoHolders = alivePlayers().filter(q => hasSkill(q, '鬼道') && q.hand.some(cc => suitColor(cc) === 'black') && !G.over && !G.frozen);
    for (const g of guidaoHolders) {
      if (G.over || G.frozen) continue;
      const blacks = g.hand.filter(cc => suitColor(cc) === 'black');
      const use = await Bridge.askBool(g, {
        type: 'guidao', judge: c, reason,
        prompt: `${pName(p)} 的【${reason}】判定牌为 ${cardLabel(c)}，是否发动【鬼道】打出一张黑色手牌代替之？`,
      });
      if (!use) continue;
      const pick = await Bridge.chooseHandCard(g, {
        type: 'guidao-pick', matches: blacks,
        prompt: '请选择一张黑色手牌作为新的判定牌（鬼道）',
      });
      if (!pick) continue;
      removeCard(g, pick);
      const oldJudge = c;
      g.hand.push(oldJudge);   /* 项目规则裁定：鬼道改判后，原判定牌收入张角手中（不进弃牌堆） */
      c = pick;
      log(`${pName(g)} 发动【鬼道】，用 ${cardLabel(pick)} 代替判定牌，原判定牌 ${cardLabel(oldJudge)} 收入手牌。`, 'skill');
      refresh();
      await Bridge.showJudge(p, c, `${reason}·鬼道`);
      break;
    }
  }
  /* 判定牌生效：天妒（郭嘉）获得之，否则进入弃牌堆 */
  if (hasSkill(p, '天妒')) {
    p.hand.push(c);
    log(`${pName(p)} 发动【天妒】，获得判定牌 ${cardLabel(c)}。`, 'skill');
  } else {
    toDiscard(c, `判定·${reason}`, p);
  }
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
      await applyDamageCore(q, amount, nature, source, opts);
    }
    return;
  }
  await applyDamageCore(target, amount, nature, source, opts);
}

async function applyDamageCore(target, amount, nature, source, opts = {}) {
  if (stalePlayer(target)) return;
  /* 天香（小乔）：受到伤害时，可弃置一张红桃手牌（红颜使黑桃亦视为红桃），将此伤害转移给一名其他角色，其摸一张牌 */
  if (hasSkill(target, '天香') && target.alive && !G.over && amount > 0) {
    const txChain = Array.isArray(opts.txChain) ? opts.txChain : [];   /* 本伤害转移链中已发动过天香的角色（每人至多发动一次，防互指转移死循环） */
    const hearts = target.hand.filter(c => effectiveSuit(target, c) === 'heart');
    if (hearts.length && !txChain.includes(target)) {
      const use = await Bridge.askBool(target, {
        type: 'tianxiang', amount, source,
        prompt: `【天香】：是否弃置一张红桃手牌，将这 ${amount} 点伤害转移给一名其他角色？（其摸一张牌）`,
      });
      if (use) {
        const hc = await Bridge.chooseHandCard(target, {
          type: 'tianxiang-pick', matches: hearts.slice(),
          prompt: '【天香】：请选择一张红桃手牌弃置（取消则放弃转移）',
        });
        const to = hc ? await Bridge.chooseTarget(target, {
          type: 'tianxiang-to', candidates: othersOf(target),
          prompt: '【天香】：将伤害转移给哪名角色？（其摸一张牌）',
        }) : null;
        if (hc && to) {
          removeCard(target, hc);
          toDiscard(hc, '天香', target);
          log(`${pName(target)} 发动【天香】，弃置 ${cardLabel(hc)}，将 ${amount} 点伤害转移给 ${pName(to)}。`, 'skill');
          refresh();
          drawFor(to, 1, true);
          log(`${pName(to)} 摸一张牌（天香）。`, 'skill');
          refresh();
          await applyDamageCore(to, amount, nature, source, { ...opts, txChain: [...txChain, target] });   /* 新目标仍可再发动天香，但转移链内每人至多一次 */
          return;
        }
      }
    }
  }
  observeAction(source, target, 'damage');
  target.hp -= amount;
  const natStr = nature === 'fire' ? '火焰' : (nature === 'thunder' ? '雷电' : '');
  log(`${pName(target)} 受到 ${source ? pName(source) + ' 造成的' : ''}${amount} 点${natStr}伤害。`, 'damage');
  Bridge.flashDamage(target);
  refresh();
  await delay(500);
  if (target.hp <= 0) await dyingFlow(target, source);
  /* 狂骨（魏延・锁定）：对距离 1 以内的一名角色造成伤害后，回复 1 点体力（目标濒死/阵亡仍触发） */
  if (source && source !== target && source.alive && hasSkill(source, '狂骨') && !G.over
    && distance(source, target) <= 1 && source.hp < source.maxHp) {
    source.hp = Math.min(source.maxHp, source.hp + 1);
    log(`${pName(source)} 发动【狂骨】，回复 1 点体力。`, 'heal');
    refresh();
  }
  /* 受伤后技能（濒死结算完成后触发） */
  if (G.over || stalePlayer(target)) return;
  await afterDamageSkills(target, source, amount, opts.card);
}

/* 受伤后技能：奸雄（曹操）/ 遗计（郭嘉）/ 反馈（司马懿）/ 刚烈（夏侯悼） */
async function afterDamageSkills(target, source, amount = 1, card = null) {
  if (!target.alive) return;
  /* 奸雄（曹操）：受到伤害后，可获得造成此伤害的牌（须在弃牌堆中；虚拟杀经 _origin 取实体） */
  if (hasSkill(target, '奸雄') && card && target.alive && !G.over) {
    const real = card._origin || card;
    if (G.discard.includes(real)) {
      const use = await Bridge.askBool(target, {
        type: 'jianxiong', card: real,
        prompt: `【奸雄】：是否获得造成此伤害的牌 ${cardLabel(real)}？`,
      });
      if (use) {
        takeBackFromDiscard(real);
        target.hand.push(real);
        log(`${pName(target)} 发动【奸雄】，获得 ${cardLabel(real)}。`, 'skill');
        refresh();
      }
    }
  }
  /* 遗计（郭嘉）：每受到1点伤害，观看牌堆顶两张牌，然后将这些牌交给任意角色（含自己） */
  if (hasSkill(target, '遗计') && target.alive && !G.over) {
    for (let k = 0; k < amount; k++) {
      if (!target.alive || G.over || stalePlayer(target)) break;
      /* 非锁定技：每点伤害先询问是否发动（可对部分次数选择放弃） */
      const use = await Bridge.askBool(target, {
        type: 'yiji',
        prompt: `【遗计】：是否观看牌堆顶两张牌并交给任意角色？${amount > 1 ? `（第 ${k + 1}/${amount} 次）` : ''}`,
      });
      if (!use) continue;
      const got = drawFor(target, 2, true);
      if (!got.length) break;
      log(`【遗计】触发：${pName(target)} 观看了牌堆顶的 ${got.map(cardLabel).join('、')}。`, 'skill');
      refresh();
      await delay(400);
      for (const c of got) {
        const to = await Bridge.chooseTarget(target, {
          type: 'yiji', card: c, candidates: alivePlayers(),
          prompt: `【遗计】：将 ${cardLabel(c)} 交给谁？`,
        });
        if (to && to !== target) {
          const gi = target.hand.indexOf(c);
          if (gi >= 0) target.hand.splice(gi, 1);
          to.hand.push(c);
          log(`${pName(target)} 将 ${cardLabel(c)} 交给了 ${pName(to)}。`, 'skill');
          refresh();
        }
      }
    }
  }
  /* 反馈：获得伤害来源的一张牌（手牌随机抽取，装备区任选） */
  if (hasSkill(target, '反馈') && source && source !== target && source.alive && regionCards(source).length) {
    const use = await Bridge.askBool(target, {
      type: 'fankui', source,
      prompt: `【反馈】：是否获得 ${pName(source)} 的一张牌？`,
    });
    if (use) {
      const got = await Bridge.chooseCardsFromRegions(target, {
        type: 'takeFrom', need: 1, zones: ['hand', 'weapon', 'armor', 'horses'], owner: source,
        prompt: `获得 ${pName(source)} 的一张牌（反馈：其手牌随机抽取，装备区任选）`,
      });
      if (got && got.length === 1) {
        removeCard(source, got[0]);
        target.hand.push(got[0]);
        log(`${pName(target)} 发动【反馈】，获得了 ${pName(source)} 的 ${cardLabel(got[0])}。`, 'skill');
        refresh();
      }
    }
  }
  /* 刚烈：判定非红桃 → 来源弃两张手牌或受到 1 点伤害（非锁定技：先询问是否发动） */
  if (hasSkill(target, '刚烈') && source && source !== target && source.alive) {
    const go = await Bridge.askBool(target, {
      type: 'ganglie', by: source,
      prompt: `【刚烈】：是否发动判定？非红桃则 ${pName(source)} 须弃置两张手牌或受到你造成的 1 点伤害。`,
    });
    if (go) {
      const r = await judgeCard(target, '刚烈');
      if (r.suit !== 'heart') {   /* 仅红桃豁免（方块为红色但刚烈仍触发） */
        log(`【刚烈】判定不为红桃，${pName(source)} 须弃置两张手牌或受到 1 点伤害。`, 'skill');
        let done = false;
        if (source.hand.length >= 2) {
          const ok = await Bridge.askBool(source, {
            type: 'ganglie-drop', by: target,
            prompt: `【刚烈】：是否弃置两张手牌？否则你将受到 ${pName(target)} 造成的 1 点伤害。`,
          });
          if (ok) {
            const picks = await Bridge.chooseHandCards(source, {
              need: 2,
              prompt: '【刚烈】：请弃置两张手牌',
            });
            if (picks && picks.length === 2) {
              picks.forEach(c => { removeCard(source, c); toDiscard(c, '刚烈', source); });
              log(`${pName(source)} 因【刚烈】弃置 ${picks.map(cardLabel).join('、')}。`, 'skill');
              refresh();
              done = true;
            }
          }
        }
        if (!done) {
          log(`${pName(source)} 受到 ${pName(target)} 发动【刚烈】造成的 1 点伤害。`, 'skill');
          await applyDamage(source, 1, 'normal', target);
        }
      }
    }
  }
}

/* 濒死流程：从当前回合角色开始按行动顺序询问求桃 */
async function dyingFlow(target, source) {
  if (stalePlayer(target)) return;
  /* 不屈（周泰・锁定）：进入濒死状态时亮出牌堆顶一张牌，点数与已有“不屈”牌均不同则回复至 1 点脱离濒死；否则继续求桃 */
  if (hasSkill(target, '不屈') && target.hp <= 0 && target.alive && !G.over) {
    if (!Array.isArray(target.buqu)) target.buqu = [];
    reshuffleIfNeeded();
    if (G.deck.length) {
      const bc = G.deck.pop();
      if (!target.buqu.includes(bc.rank)) {
        target.buqu.push(bc.rank);
        target.hp = 1;
        log(`【不屈】${pName(target)} 亮出 ${cardLabel(bc)}（点数 ${bc.rank}），点数与已有不屈牌均不同，回复至 1 点体力并脱离濒死。`, 'skill');
        refresh();
        await delay(600);
        return;
      }
      toDiscard(bc, '不屈', target);
      log(`【不屈】${pName(target)} 亮出 ${cardLabel(bc)}（点数 ${bc.rank}），与已有不屈牌点数相同，置入弃牌堆，继续求桃。`, 'skill');
      refresh();
      await delay(500);
    }
  }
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
      const outOfTurn = G.players[G.turnIdx] !== asker;   /* 回合外判定（急救） */
      let peach = asker.hand.find(c => c.name === '桃');
      let peachVia = null;
      if (!peach && outOfTurn && hasSkill(asker, '急救')) {
        /* 急救（华佗）：回合外可将一张红色牌当【桃】使用 */
        peach = asker.hand.find(c => c.name !== '桃' && suitColor(c) === 'red');
        if (peach) peachVia = '急救';
      }
      /* 救援（孙权主公技・锁定）：其他吴势力角色对主公使用【桃】回复的体力 +1 */
      const rescue = asker !== target && hasSkill(target, '救援') && target.identity === 'zhu' && kingdomOf(asker) === 'wu';
      const jiu = (asker === target) ? asker.hand.find(c => c.name === '酒') : null;
      if (!peach && !jiu) continue;
      const pick = await Bridge.askSave(asker, target, { peach, jiu });
      if (pick === 'peach' && peach) {
        removeCard(asker, peach); toDiscard(peach);
        target.hp += rescue ? 2 : 1; acted = true;
        log(`${pName(asker)} 对 ${pName(target)} 使用【${peachVia ? peachVia + '：' + cardLabel(peach) + ' 当【桃】' : '桃'}】，其回复 ${rescue ? 2 : 1} 点体力${rescue ? '（救援）' : ''}。`, 'heal');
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
  p.alive = false; p.hp = 0; p.revealed = true; p.chained = false; p.buqu = null; p.facedown = false;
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
/* 响应出杀（决斗/AOE/借刀/青龙刀追杀）：真杀 → 龙胆【闪】当杀 → 武圣红牌当杀 */
function pickShaInHand(p) {
  const sha = p.hand.find(c => c.name === '杀');
  if (sha) return sha;
  if (hasSkill(p, '龙胆')) {
    const shan = p.hand.find(c => c.name === '闪');
    if (shan) return shan;
  }
  if (hasSkill(p, '武圣')) {
    const red = p.hand.find(c => c.name !== '杀' && c.name !== '闪' && suitColor(c) === 'red');
    if (red) return red;
  }
  return null;
}
/* 可作为【杀】打出的手牌数（弹窗文案统计用） */
function shaLikeCount(p) {
  let n = p.hand.filter(c => c.name === '杀').length;
  if (hasSkill(p, '龙胆')) n += p.hand.filter(c => c.name === '闪').length;
  else if (hasSkill(p, '武圣')) n += p.hand.filter(c => c.name !== '杀' && c.name !== '闪' && suitColor(c) === 'red').length;
  return n;
}
/* 响应出闪（万箭齐发等）：真闪 → 龙胆【杀】当闪 → 倾国黑色手牌当闪 */
function pickRespCard(p, name) {
  if (name === '杀') return pickShaInHand(p);
  const shan = p.hand.find(c => c.name === '闪');
  if (shan) return shan;
  if (hasSkill(p, '龙胆')) {
    const sha = p.hand.find(c => c.name === '杀');
    if (sha) return sha;
  }
  if (hasSkill(p, '倾国')) {
    const black = p.hand.find(c => c.name !== '闪' && c.cat !== 'equip' && suitColor(c) === 'black');
    if (black) return black;
  }
  return null;
}
/* 可作为【闪】打出的手牌数 */
function shanLikeCount(p) {
  let n = p.hand.filter(c => c.name === '闪').length;
  if (hasSkill(p, '龙胆')) n += p.hand.filter(c => c.name === '杀').length;
  else if (hasSkill(p, '倾国')) n += p.hand.filter(c => c.name !== '闪' && c.cat !== 'equip' && suitColor(c) === 'black').length;
  return n;
}
/* 转化牌进入杀结算时补齐杀牌形态（原牌花色保留、属性重置为普通） */
function asShaVirtual(card) {
  return { ...card, name: '杀', nature: 'normal', cat: 'basic', equipSub: null, range: null, _origin: card };
}
/* 从弃牌堆取回牌（天妒/洛神获得判定牌：判定牌已入堆，须避免堆内与手牌双重引用） */
function takeBackFromDiscard(c) {
  const i = G.discard.indexOf(c);
  if (i >= 0) G.discard.splice(i, 1);
}

/* ------------------------- 使用【杀】 ------------------------- */
async function useSha(user, card, targets, opts = {}) {
  const weapon = user.equips.weapon;
  const ignoreArmor = !!(weapon && weapon.name === '青釭剑');
  let nature = card.nature;
  const isBlack = !!card.suit && suitColor(card) === 'black';   /* 神速等虚拟杀无花色，不判黑 */

  const order = ccwSort(user, targets);
  for (const t of order) {
    if (!t.alive || G.over) continue;
    /* 流离（大乔）：成为【杀】的目标后，可弃置一张牌，将此【杀】转移给自己攻击范围内的另一名角色（不能是此杀的使用者）；每次使用至多转移一次 */
    if (hasSkill(t, '流离') && !opts.liuli) {
      const cands = othersOf(t).filter(q => q !== user && distance(t, q) <= attackRange(t));
      if (cands.length && regionCards(t).length) {
        const use = await Bridge.askBool(t, {
          type: 'liuli', user,
          prompt: `【流离】：是否弃置一张牌，将此【杀】转移给你攻击范围内的一名其他角色？`,
        });
        if (use) {
          const cost = await Bridge.chooseCardsFromRegions(t, {
            type: 'liuli-cost', need: 1, zones: ['hand', 'weapon', 'armor', 'horses'],
            prompt: '【流离】：请弃置一张牌',
          });
          if (cost && cost.length === 1) {
            const nt = await Bridge.chooseTarget(t, {
              type: 'liuli-target', candidates: cands,
              prompt: '【流离】：选择将【杀】转移给谁',
            });
            if (nt) {
              removeCard(t, cost[0]); toDiscard(cost[0], '流离', user);
              log(`${pName(t)} 发动【流离】，弃置 ${cardLabel(cost[0])}，将【杀】转移给 ${pName(nt)}。`, 'skill');
              refresh();
              order.push(nt);
              opts.liuli = true;
              continue;
            }
          }
        }
      }
    }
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
    /* 铁骑（马超）：杀指定目标后判定，红色则目标不能使用【闪】响应此【杀】（手牌闪与八卦阵均不可） */
    let ctxTieji = false;
    if (hasSkill(user, '铁骑')) {
      const use = await Bridge.askBool(user, {
        type: 'tieji', target: t,
        prompt: `【铁骑】：是否发动判定？若为红色，${pName(t)} 不能使用【闪】响应此【杀】。`,
      });
      if (use) {
        const r = await judgeCard(user, '铁骑');
        if (suitColor(r) === 'red') {
          ctxTieji = true;
          log(`【铁骑】判定为红色，${pName(t)} 不能使用【闪】响应！`, 'skill');
        } else {
          log(`【铁骑】判定不为红色，未生效。`, 'skill');
        }
      }
    }
    /* 烈弓（黄忠・锁定）：其手牌数不小于你的体力值，或其手牌数不大于你的攻击范围，此【杀】不可被其使用【闪】响应 */
    let ctxLieGong = false;
    if (hasSkill(user, '烈弓')) {
      if (t.hand.length >= user.hp || t.hand.length <= attackRange(user)) {
        ctxLieGong = true;
        log(`【烈弓】生效：${pName(t)} 不能使用【闪】响应此【杀】。`, 'skill');
      }
    }
    /* 雌雄双股剑：对异性角色使用【杀】，指定目标后可令其选择：弃置一张手牌，或令使用者摸一张牌 */
    const gg = genderOf(user), tg = genderOf(t);
    if (weapon && weapon.name === '雌雄双股剑' && gg && tg && gg !== tg) {
      const use = await Bridge.askBool(user, {
        type: 'cixiong', target: t,
        prompt: `【雌雄双股剑】：${pName(t)} 为异性角色，是否发动？`,
      });
      if (use) {
        log(`${pName(user)} 发动【雌雄双股剑】，${pName(t)} 须选择：弃置一张手牌，或令 ${pName(user)} 摸一张牌。`, 'weapon');
        let done = false;
        if (t.hand.length && await Bridge.askBool(t, {
          type: 'cixiong-drop', user,
          prompt: `【雌雄双股剑】：选择一项——【弃置】一张手牌；【放弃】则 ${pName(user)} 摸一张牌。`,
        })) {
          const c = await Bridge.chooseHandCard(t, {
            type: 'cixiong-discard', matches: t.hand.slice(),
            prompt: `【雌雄双股剑】：请选择弃置一张手牌（取消则 ${pName(user)} 摸一张牌）`,
          });
          if (c) {
            removeCard(t, c);
            toDiscard(c, '雌雄双股剑', user);
            log(`${pName(t)} 弃置 ${cardLabel(c)}。`, 'weapon');
            done = true;
          }
        }
        if (!done) {
          drawFor(user, 1, true);
          log(`${pName(t)} 未弃牌，${pName(user)} 摸一张牌。`, 'weapon');
        }
      }
    }
    let dodged = await askDodge(t, { ignoreArmor, user, nature, needShan: hasSkill(user, '无双') ? 2 : 1, noDodge: ctxTieji || ctxLieGong });   /* true = 目标已用【闪】/八卦阵闪避 */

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
            await shaHit(user, t, 1, nature, ignoreArmor, sha2);
            chasing = false;
          }
        }
      }
      continue;
    }
    await shaHit(user, t, (opts.drunk ? 2 : 1) + (user.bareCloth ? 1 : 0), nature, ignoreArmor, card);
  }
  opts.drunk = false;
  user.drunk = false;   /* 【酒】的加成随本次【杀】结算完毕而消耗 */
  refresh();
}

async function shaHit(user, t, amount, nature, ignoreArmor, card = null) {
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
  if (user.bareCloth && amount > 0) {
    /* 裸衣（许褚）：摸牌阶段发动后本回合杀/决斗伤害 +1（调用方已加进 amount，此处仅提示） */
    log(`【裸衣】生效：伤害 +1。`, 'skill');
  }
  if (weapon && weapon.name === '古锭刀' && t.hand.length === 0) {
    dmg += 1;
    log(`【古锭刀】锁定技：目标没有手牌，伤害+1。`, 'weapon');
  }
  await applyDamage(t, dmg, nature, user, { ignoreArmor, card });   /* card 透传：受伤后【奸雄】可从弃牌堆获得此牌 */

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
  /* 耀武（华雄・锁定）：受到红色【杀】伤害时，伤害来源须回复1点体力或摸一张牌；否则（非红色【杀】）华雄摸一张牌 */
  if (card && hasSkill(t, '耀武') && !G.over) {
    const shaCard = card._origin || card;
    if (shaCard.suit && suitColor(shaCard) === 'red' && user && user.alive) {   /* 神速等虚拟杀无花色，按非红结算 */
      log(`【耀武】生效：${pName(user)} 须回复 1 点体力或摸一张牌。`, 'skill');
      let healed = false;
      if (user.hp < user.maxHp) {
        healed = await Bridge.askBool(user, {
          type: 'yaowu', target: t,
          prompt: `【耀武】：是否回复 1 点体力？否则你摸一张牌。`,
        });
      }
      if (healed) {
        user.hp = Math.min(user.maxHp, user.hp + 1);
        log(`${pName(user)} 回复 1 点体力（耀武）。`, 'heal');
      } else {
        drawFor(user, 1, true);
        log(`${pName(user)} 摸一张牌（耀武）。`, 'skill');
      }
      refresh();
    } else if (t.alive) {
      drawFor(t, 1, true);
      log(`${pName(t)} 发动【耀武】，摸一张牌。`, 'skill');
      refresh();
    }
  }
}

/* 雷击（张角）：使用或打出【闪】时，可令一名其他角色进行判定——黑桃：对其造成 2 点雷电伤害；红桃：其回复 1 点体力 */
async function triggerLeiJi(zj) {
  if (!zj || !zj.alive || !hasSkill(zj, '雷击') || G.over || G.frozen) return;
  const others = othersOf(zj);
  if (!others.length) return;
  const use = await Bridge.askBool(zj, {
    type: 'leiji',
    prompt: '【雷击】：你使用/打出了【闪】，是否发动？（令一名其他角色判定：黑桃你对其造成 2 点雷电伤害；红桃其回复 1 点体力）',
  });
  if (!use) return;
  const t = await Bridge.chooseTarget(zj, {
    type: 'leiji-target', candidates: others,
    prompt: '【雷击】：选择一名其他角色进行判定',
  });
  if (!t) return;
  const r = await judgeCard(t, '雷击');
  if (r.suit === 'spade') {
    log(`【雷击】判定为 ${cardLabel(r)}（黑桃），${pName(zj)} 对 ${pName(t)} 造成 2 点雷电伤害。`, 'skill');
    refresh();
    await applyDamage(t, 2, 'thunder', zj);
  } else if (r.suit === 'heart') {
    if (t.hp < t.maxHp) {
      t.hp = Math.min(t.maxHp, t.hp + 1);
      log(`【雷击】判定为 ${cardLabel(r)}（红桃），${pName(t)} 回复 1 点体力。`, 'heal');
    } else {
      log(`【雷击】判定为 ${cardLabel(r)}（红桃），但 ${pName(t)} 体力已满，未生效。`, 'skill');
    }
    refresh();
  } else {
    log(`【雷击】判定为 ${cardLabel(r)}，未生效。`, 'skill');
  }
}

/* 询问目标是否闪避：八卦阵 → 闪（无双需连续抵消两张；铁骑禁闪——手牌与八卦阵均不可；龙胆/倾国可转化） */
async function askDodge(t, ctx) {
  const need = ctx.needShan || 1;
  let dodged = 0;
  /* 八卦阵：判定红色视为打出【闪】的防具；铁骑命中时目标不能使用【闪】响应，八卦阵亦不可发动 */
  if (hasArmor(t, '八卦阵') && !ctx.ignoreArmor && !ctx.noDodge) {
    const use = await Bridge.askBool(t, {
      type: 'bagua', user: ctx.user,
      prompt: `${ctx.user ? pName(ctx.user) : ''}对你使用${ctx.nature === 'fire' ? '火焰' : ''}【杀】，是否发动【八卦阵】进行判定？`,
    });
    if (use) {
      const r = await judgeCard(t, '八卦阵');
      if (suitColor(r) === 'red') {
        dodged++;
        log(`【八卦阵】判定为红色，视为 ${pName(t)} 打出了一张【闪】。`, 'armor');
        await triggerLeiJi(t);   /* 雷击：视为打出【闪】时触发 */
        if (dodged >= need) return true;
        log(`【无双】：还需再抵消一张【闪】。`, 'skill');
      } else {
        log(`【八卦阵】判定不为红色，防具未生效。`, 'armor');
      }
    }
  }
  /* 铁骑命中：目标不能使用【闪】响应 */
  if (ctx.noDodge) {
    log(`${pName(t)} 被【铁骑】压制，不能使用【闪】响应。`, 'skill');
    return false;
  }
  while (dodged < need) {
    let shan = pickRespCard(t, '闪');
    let by = t;
    if (!shan && hasSkill(t, '护驾') && t.identity === 'zhu') {
      /* 护驾（曹操主公技）：无闪可出时，可令魏势力角色代打一张【闪】 */
      const hj = await askLiegeBackup(t, '闪');
      if (hj) { shan = hj.card; by = hj.by; }
    }
    if (!shan) return false;
    if (by !== t) {
      removeCard(by, shan); toDiscard(shan, '打出', by);
      log(`${pName(t)} 发动【护驾】，${pName(by)} 打出 ${cardLabel(shan)} 抵消了【杀】。`, 'skill');
      refresh();
      dodged++;
      continue;
    }
    const asName = shan.name === '闪' ? null : (shan.name === '杀' ? '龙胆' : '倾国');
    const cnt = shanLikeCount(t);
    const use = await Bridge.askBool(t, {
      type: 'dodge', user: ctx.user,
      prompt: `${ctx.user ? pName(ctx.user) : ''}对你使用${ctx.nature === 'fire' ? '火焰' : ''}【杀】${need > 1 ? `（【无双】：须抵消 ${need} 张，已抵消 ${dodged} 张）` : ''}，是否使用${asName ? `【${asName}】将 ${cardLabel(shan)} 当【闪】打出` : '【闪】'}？（你有 ${cnt} 张可打出）`,
    });
    if (!use) return false;
    removeCard(t, shan); toDiscard(shan, '打出', t);
    log(`${pName(t)} 使用 ${cardLabel(shan)}${asName ? `（【${asName}】当【闪】）` : ''} 抵消了【杀】。`, 'dodge');
    refresh();
    dodged++;
    await triggerLeiJi(t);   /* 雷击：打出【闪】时触发 */
  }
  return true;
}

/* 护驾/激将（主公技）：主公需要打出【闪】/【杀】时，先由主公决定是否发动（不自动触发），
 * 发动后依次询问同势力角色是否代打；返回 {card, by} 或 null */
async function askLiegeBackup(leader, kind) {
  const skill = kind === '闪' ? '护驾' : '激将';
  if (!hasSkill(leader, skill) || leader.identity !== 'zhu' || !leader.alive || G.over) return null;
  const members = alivePlayers().filter(q => q !== leader && kingdomOf(q) === (kind === '闪' ? 'wei' : 'shu'));
  if (!members.some(m => pickRespCard(m, kind))) return null;   /* 无有牌的同势力角色，无从代打 */
  /* 主公技需主公自行发动：先询问主公是否请求代打，拒绝则视为未发动 */
  const launch = await Bridge.askBool(leader, {
    type: kind === '闪' ? 'hujia-self' : 'jijiang-self', by: leader,
    prompt: `【${skill}】（主公技）：是否请求其他${kind === '闪' ? '魏' : '蜀'}势力角色打出一张【${kind}】？`,
  });
  if (!launch) return null;
  for (const m of members) {
    const card = pickRespCard(m, kind);
    if (!card) continue;
    const use = await Bridge.askBool(m, {
      type: kind === '闪' ? 'hujia' : 'jijiang', by: leader, card,
      prompt: `【${skill}】（主公 ${pName(leader)} 需打出【${kind}】）：是否打出 ${cardLabel(card)}？`,
    });
    if (use) return { card, by: m };
  }
  return null;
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

async function resolveDuel(user, target, card = null) {
  let cur = target, other = user;
  while (!G.over && cur.alive && other.alive) {
    let sha = pickShaInHand(cur), by = cur, play = false;
    if (sha) {
      play = await Bridge.askPlayOutSha(cur, {
        type: 'duel', other,
        prompt: `【决斗】：是否打出【杀】回应 ${pName(other)}？（你可打出：${shaLikeCount(cur)} 张）`,
      });
    } else {
      const jj = await askLiegeBackup(cur, '杀');   /* 激将（刘备主公技）：无杀可打出时由蜀势力角色代打 */
      if (jj) { sha = jj.card; by = jj.by; play = true; }
    }
    if (!play || !sha) {
      await applyDamage(cur, other.bareCloth ? 2 : 1, 'normal', other, { card });   /* 裸衣：决斗伤害 +1 */
      break;
    }
    removeCard(by, sha); toDiscard(sha, '打出', by);
    cur.shaThisTurn = true;
    log(`${pName(cur)} 打出 ${cardLabel(sha)}${sha.name !== '杀' ? '（当【杀】）' : ''}${by !== cur ? `（激将：${pName(by)} 代打）` : ''} 应战。`, 'trick');
    /* 无双（吕布・锁定）：与其决斗时每次须连续打出两张【杀】 */
    if (hasSkill(other, '无双')) {
      let sha2 = pickShaInHand(cur), by2 = cur, played2 = false;
      if (sha2) {
        const play2 = await Bridge.askPlayOutSha(cur, {
          type: 'duel', other,
          prompt: `【无双】：${pName(other)} 的决斗须连续打出两张【杀】，请再打出一张（你可打出：${shaLikeCount(cur)} 张）`,
        });
        played2 = !!play2;
      } else {
        const jj = await askLiegeBackup(cur, '杀');   /* 激将：无双第二张杀同样可代打 */
        if (jj) { sha2 = jj.card; by2 = jj.by; played2 = true; }
      }
      if (played2 && sha2) {
        removeCard(by2, sha2); toDiscard(sha2, '打出', by2);
        cur.shaThisTurn = true;
        log(`${pName(cur)} 再打出 ${cardLabel(sha2)}${sha2.name !== '杀' ? '（当【杀】）' : ''}${by2 !== cur ? `（激将：${pName(by2)} 代打）` : ''} 应战（无双）。`, 'trick');
      }
      if (!played2) {
        await applyDamage(cur, other.bareCloth ? 2 : 1, 'normal', other, { card });
        break;
      }
    }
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
    let resp = pickRespCard(t, need), by = t, use = false;
    if (resp) {
      use = await Bridge.askPlayOutSha(t, {
        type: 'aoe', need, user,
        prompt: `【${card.name}】：请打出一张【${need}】，否则受到 1 点伤害。（你有 ${(need === '杀' ? shaLikeCount : shanLikeCount)(t)} 张可打出）`,
      });
    } else {
      const jj = await askLiegeBackup(t, need);   /* 激将/护驾（主公技）：无对应牌可打出时由同势力角色代打 */
      if (jj) { resp = jj.card; by = jj.by; use = true; }
    }
    if (use && resp) {
      removeCard(by, resp); toDiscard(resp, '打出', by);
      if (need === '杀') t.shaThisTurn = true;
      log(`${pName(t)} 打出 ${cardLabel(resp)}${resp.name !== need ? `（当【${need}】）` : ''}${by !== t ? `（${need === '杀' ? '激将' : '护驾'}：${pName(by)} 代打）` : ''} 响应。`, 'trick');
      if (need === '闪' && by === t) await triggerLeiJi(t);   /* 雷击：打出【闪】响应万箭时触发 */
    } else {
      await applyDamage(t, 1, 'normal', user, { card });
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
    await applyDamage(target, 1, 'fire', user, { card });   /* card 透传：受伤后【奸雄】可获得【火攻】 */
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
  let sha = pickShaInHand(a), by = a, agree = false;
  if (sha) {
    agree = await Bridge.askPlayOutSha(a, {
      type: 'jiedao', target: b, user,
      prompt: `${pName(user)} 对你使用【借刀杀人】：是否对 ${pName(b)} 使用一张【杀】？否则将武器交给对方。`,
    });
  } else {
    const jj = await askLiegeBackup(a, '杀');   /* 激将（刘备主公技）：无杀可打出时由蜀势力角色代打 */
    if (jj) { sha = jj.card; by = jj.by; agree = true; }
  }
  if (agree && sha) {
    removeCard(by, sha); toDiscard(sha, '打出', by);
    a.shaThisTurn = true;
    log(`${pName(a)} 被借刀，使用 ${cardLabel(sha)}${sha.name !== '杀' ? '（当【杀】）' : ''}${by !== a ? `（激将：${pName(by)} 代打）` : ''} 攻击 ${pName(b)}。`, 'trick');
    await useSha(a, sha.name === '杀' ? sha : asShaVirtual(sha), [b], {});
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
  /* 武将转化技：以实体牌为代价，视为使用另一张牌（实体牌正常进弃牌堆）
   * asOverride 显式指定（null=按原牌）：人类装备意图/AI 装备意图绕过转化，避免被奇袭劫持 */
  const as = extra && extra.asOverride !== undefined ? extra.asOverride : convertedAs(p, card);
  /* 统一目标校验（UI/AI/联机所有入口的最后防线）：单目标锦囊不允许自指（如火攻指定自己），
   * 借刀按 [持刀者, 被杀者] 双目标语义校验；铁索按 1~2 目标（重铸无目标） */
  const pb = playabilityOf(p, as || card.name, card);
  if (!pb.ok) return;   /* 牌当前不合法（次数/无目标/时机）：统一拒绝，防幽灵日志与异常结算 */
  if (pb.mode === 'targets') {
    const illegal = pb.borrow
      ? !(targets.length === 2 && pb.candidates.includes(targets[0])
        && targets[1] !== targets[0] && targets[1].alive && inShaRange(targets[0], targets[1]))
      : !(targets.length >= pb.min && targets.length <= pb.max
        && targets.every(t => pb.candidates.includes(t) && t.alive));
    if (illegal) return;
  }
  if (pb.mode === 'tiesuo' && (extra || {}).tiesuoMode !== 'recast'
    && !(targets.length >= 1 && targets.length <= 2 && targets.every(t => t.alive))) return;
  const asCard = as ? { ...card, name: as } : card;   /* 转化虚拟牌：锦囊结算与无懈读条按声明名显示（蛊惑/奇袭/国色等） */
  if (extra && extra.silent) {
    /* 扣置技（蛊惑）：默认文案会泄露扣置牌，由调用方输出声明式日志 */
    if (extra.asSkillName) log(`${pName(p)} 发动【${extra.asSkillName}】${extra.declared ? `，声明使用【${extra.declared}】` : ''}${targets.length ? ' → ' + targets.map(t => pName(t)).join('、') : ''}。`, 'skill');
  } else {
    log(as
      ? `${pName(p)} 发动【${convertSkillOf(p, card)}】，将 ${cardLabel(card)} 当【${as}】使用${targets.length ? ' → ' + targets.map(t => pName(t)).join('、') : ''}。`
      : `${pName(p)} 使用 ${cardLabel(card)}${targets.length ? ' → ' + targets.map(t => pName(t)).join('、') : ''}。`, 'play');
    Bridge.notifyPlay(p, asCard);
  }

  /* 集智（黄月英）：使用普通锦囊牌时摸一张牌（铁索重铸不算使用） */
  const asName2 = as || card.name;
  if (hasSkill(p, '集智') && ['无中生有', '过河拆桥', '顺手牵羊', '决斗', '借刀杀人', '南蛮入侵', '万箭齐发', '桃园结义', '五谷丰登', '火攻', '铁索连环', '乐不思蜀', '兵粮寸断'].includes(asName2)
    && !(asName2 === '铁索连环' && (extra || {}).tiesuoMode === 'recast')) {
    drawFor(p, 1, true);
    log(`${pName(p)} 发动【集智】，摸一张牌。`, 'skill');
    refresh();
  }

  switch (asCard.name) {
    case '杀': {
      p.shaUsed++;
      p.shaThisTurn = true;
      removeCard(p, card); toDiscard(card);
      await useSha(p, card.name === '杀' ? card : asShaVirtual(card), targets, { drunk: p.drunk });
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
      if (!(await askWuxie({ user: p, trick: asCard, trickName: as, target: p }))) drawFor(p, 2);
      break;
    }
    case '过河拆桥': {
      const t = targets[0];
      removeCard(p, card); toDiscard(card);
      if (await askWuxie({ user: p, trick: asCard, target: t, trickName: as })) break;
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
      if (await askWuxie({ user: p, trick: asCard, trickName: as, target: t })) break;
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
      if (!(await askWuxie({ user: p, trick: asCard, trickName: as, target: t }))) await resolveDuel(p, t, asCard);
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
      await resolveAOE(p, asCard);
      break;
    }
    case '桃园结义': {
      removeCard(p, card); toDiscard(card);
      await resolveTaoYuan(p, asCard);
      break;
    }
    case '五谷丰登': {
      removeCard(p, card); toDiscard(card);
      await resolveWuGu(p, asCard);
      break;
    }
    case '火攻': {
      const t = targets[0];
      removeCard(p, card); toDiscard(card);
      await resolveHuoGong(p, asCard, t);
      break;
    }
    case '铁索连环': {
      await resolveTieSuo(p, card, extra.tiesuoMode || 'use', targets);
      break;
    }
    case '乐不思蜀': case '兵粮寸断': case '闪电': {
      const t = asCard.name === '闪电' ? p : targets[0];
      await placeDelayed(p, asCard, t);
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
    triggerXiaoJi(p);   /* 换装失去旧装备同样触发枭姬 */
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

/* 神速（夏侯渊）：以此法跳过阶段后，视为使用一张无距离限制的【杀】（不计入出杀次数） */
async function doShenSuSha(p) {
  if (!p || !p.alive || G.over) return;
  const t = await Bridge.chooseTarget(p, {
    type: 'shensu-target', candidates: othersOf(p),
    prompt: '【神速】：视为对一名其他角色使用【杀】（无距离限制，取消则放弃）',
  });
  if (!t) return;
  const vSha = { uid: -2, name: '杀', suit: null, rank: 0, pack: 'std', cat: 'basic', nature: 'normal', equipSub: null, range: null };
  log(`${pName(p)} 视为对 ${pName(t)} 使用了一张【杀】（神速）。`, 'skill');
  refresh();
  await useSha(p, vSha, [t], { drunk: p.drunk });
}

/* 神速（夏侯渊）选项二：弃置一张装备区里的牌并跳过出牌阶段，视为使用一张无距离限制的【杀】
 * 返回 true 表示已发动（调用方应结束出牌阶段）；本地人类由 runSkill 结束，host 由 execSkillAct 返回值结束 */
async function doShenSu(p) {
  if (!hasSkill(p, '神速') || p.shenSuDiscard || !p.alive || G.over) return false;
  if (!(p.equips.weapon || p.equips.armor || p.equips.horseP || p.equips.horseM)) return false;
  const use = await Bridge.askBool(p, {
    type: 'shensu-discard',
    prompt: '【神速】：是否弃置一张装备区里的牌并跳过出牌阶段，视为使用一张无距离限制的【杀】？',
  });
  if (!use) return false;
  const eq = await Bridge.chooseCardsFromRegions(p, {
    type: 'shensu-discard', need: 1, zones: ['weapon', 'armor', 'horses'], owner: p,
    prompt: '【神速】：请弃置一张装备区里的牌',
  });
  if (!eq || !eq.length) return false;
  eq.forEach(c => { removeCard(p, c); toDiscard(c, '神速', p); });
  p.shenSuDiscard = true;
  log(`${pName(p)} 发动【神速】，弃置 ${cardLabel(eq[0])} 并跳过出牌阶段。`, 'skill');
  refresh();
  await doShenSuSha(p);
  return true;
}

/* 蛊惑（于吉）：出牌阶段扣置一张手牌，声明一张基本牌或普通锦囊使用；其他角色依次选择是否质疑：
 * 无人质疑按声明生效；有人质疑则亮出扣置牌——与声明同名则质疑者各失去 1 点体力且此牌生效，否则质疑者各摸一张牌且此牌作废 */
async function doGuHuo(p) {
  if (!hasSkill(p, '蛊惑') || !p.alive || G.over || !p.hand.length) return false;
  const opts = GUHUO_DECL.filter(n => playabilityOf(p, n).ok);
  if (!opts.length) return false;
  const pick = await Bridge.chooseHandCard(p, {
    type: 'guhuo-pick', matches: p.hand.slice(),
    prompt: '【蛊惑】：请选择一张手牌扣置（取消则放弃发动）',
  });
  if (!pick) return false;
  const declared = await Bridge.chooseChoice(p, {
    title: '【蛊惑】：声明使用',
    prompt: '扣置一张手牌，声明将其当哪张牌使用？',
    options: opts.map(n => ({ label: `【${n}】`, value: n })),
  });
  if (!declared || !GUHUO_DECL.includes(declared)) return false;
  return await doGuHuoResolve(p, pick.uid, declared);
}

/* 蛊惑声明后结算：目标选择 → 质疑链 → 按真假结算（单机与联机 host 共用；扣置牌仅在亮出时公开） */
async function doGuHuoResolve(p, pickUid, declared) {
  const card = p.hand.find(c => c.uid === pickUid);
  if (!card || !p.alive || G.over || !GUHUO_DECL.includes(declared)) return false;
  const pb = playabilityOf(p, declared, card);
  if (!pb.ok) return false;
  let targets = [];
  if (pb.mode === 'targets') {
    let ts = await Bridge.chooseTarget(p, {
      type: 'guhuo-target', candidates: pb.candidates, multi: pb.max || 1,
      prompt: `【蛊惑】：选择【${declared}】的目标`,
    });
    if (!ts) return false;
    ts = Array.isArray(ts) ? ts : [ts];
    if (!ts.length || !ts.every(t => t.alive)) return false;
    targets = ts;
  }
  log(`${pName(p)} 发动【蛊惑】，扣置一张手牌，声明使用【${declared}】${targets.length ? ' → ' + targets.map(t => pName(t)).join('、') : ''}。`, 'skill');
  refresh();
  await delay(500);
  /* 质疑链：其余角色依次选择是否质疑 */
  const challengers = [];
  for (const q of ccwFrom(p)) {
    if (q === p || !q.alive || G.over) continue;
    const ch = await Bridge.askBool(q, {
      type: 'guhuo-query', by: p, declared,
      prompt: `${pName(p)} 声明使用【${declared}】${targets.length ? `，目标 ${targets.map(t => pName(t)).join('、')}` : ''}。是否质疑？（质疑后亮出扣置牌）`,
    });
    if (ch) challengers.push(q);
  }
  const real = card.name === declared;
  if (!challengers.length) {
    log(`无人质疑【蛊惑】，按 ${pName(p)} 所述生效。`, 'skill');
    await playCard(p, card, targets, { asOverride: declared, silent: true, asSkillName: '蛊惑', declared });
    return true;
  }
  log(`【蛊惑】被质疑，${pName(p)} 亮出扣置的牌：${cardLabel(card)}（声明【${declared}】）。`, 'skill');
  refresh();
  await delay(600);
  if (real) {
    for (const q of challengers) {
      log(`${pName(q)} 质疑失败，失去 1 点体力。`, 'skill');
      await loseHp(q, 1);
    }
    log(`【蛊惑】确为真牌【${declared}】，此牌生效。`, 'skill');
    await playCard(p, card, targets, { asOverride: declared, silent: true, asSkillName: '蛊惑', declared });
    return true;
  }
  removeCard(p, card);
  toDiscard(card, '蛊惑', p);
  log(`【蛊惑】为假：${pName(p)} 的扣置牌置入弃牌堆，此牌作废。`, 'skill');
  for (const q of challengers) {
    drawFor(q, 1, true);
    log(`${pName(q)} 质疑成功，摸一张牌。`, 'skill');
  }
  refresh();
  return true;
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
        toDiscard(j, '判定·闪电', p);   /* 先弃置再结算伤害：受伤后【奸雄】可从弃牌堆获得【闪电】 */
        refresh();
        await applyDamage(p, 3, 'thunder', null, { card: j });
        continue;   /* 闪电已随命中弃置，跳过末尾统一弃置 */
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

/* ==================== 武将主动技（出牌阶段按钮） ==================== */
/* 失去体力：非伤害性扣血（不触发奸雄/刚烈/遗计/耀武），濒死仍走求桃流程 */
async function loseHp(p, n, reason) {
  if (stalePlayer(p) || !p.alive || n <= 0 || G.over) return;
  p.hp -= n;
  log(`${pName(p)} 失去 ${n} 点体力${reason ? `（${reason}）` : ''}。`, 'damage');
  Bridge.flashDamage(p);
  refresh();
  await delay(300);
  if (p.hp <= 0) await dyingFlow(p, null);
}

/* 制衡（孙权）：出牌阶段限一次，弃置任意张手牌，摸等量的牌 */
async function doZhiHeng(p, picks) {
  if (p.zhiHengUsed || !p.alive || G.over) return false;
  if (!picks) {
    if (!p.hand.length) return false;
    picks = await Bridge.chooseHandCards(p, {
      type: 'zhiheng', minPick: 1,
      prompt: '【制衡】：请选择要弃置的任意张手牌（可全部）',
    });
  }
  if (!picks || !picks.length) return false;
  p.zhiHengUsed = true;
  const num = picks.length;
  picks.forEach(c => { removeCard(p, c); toDiscard(c, '制衡', p); });
  drawFor(p, num, true);
  log(`${pName(p)} 发动【制衡】，弃置 ${num} 张牌，摸等量的牌。`, 'skill');
  refresh();
  return true;
}

/* 苦肉（黄盖）：出牌阶段，失去1点体力，摸两张牌 */
async function doKuRou(p) {
  if (!p.alive || G.over) return false;
  if (p.isHuman) {
    const ok = await Bridge.askBool(p, {
      type: 'kurou',
      prompt: '【苦肉】：是否失去 1 点体力，摸两张牌？',
    });
    if (!ok) return false;   /* 取消视为未发动 */
  }
  log(`${pName(p)} 发动【苦肉】。`, 'skill');
  await loseHp(p, 1, '苦肉');
  if (!p.alive || G.over || stalePlayer(p)) return true;
  drawFor(p, 2, true);
  log(`${pName(p)} 摸两张牌。`, 'skill');
  refresh();
  return true;
}

/* 青囊（华佗）：出牌阶段限一次，弃置一张手牌，令一名已受伤的角色回复1点体力 */
async function doQingNang(p, target, costCard) {
  if (p.qingNangUsed || !p.alive || G.over) return false;
  if (!costCard) {
    if (!p.hand.length) return false;
    costCard = await Bridge.chooseHandCard(p, {
      type: 'qingnang-cost', matches: p.hand.slice(),
      prompt: '【青囊】：请弃置一张手牌',
    });
    if (!costCard) return false;
    const cands = alivePlayers().filter(x => x.hp < x.maxHp);
    if (!cands.length) return false;
    target = await Bridge.chooseTarget(p, { type: 'qingnang-target', candidates: cands, prompt: '【青囊】：选择一名已受伤的角色回复 1 点体力' });
  }
  if (!costCard || !target || target.hp >= target.maxHp) return false;
  p.qingNangUsed = true;
  removeCard(p, costCard); toDiscard(costCard, '青囊', p);
  target.hp = Math.min(target.maxHp, target.hp + 1);
  log(`${pName(p)} 发动【青囊】，${pName(target)} 回复 1 点体力（当前 ${target.hp}/${target.maxHp}）。`, 'heal');
  refresh();
  return true;
}

/* 结姻（孙尚香）：出牌阶段限一次，弃置两张手牌并选择一名已受伤的男性角色，你与其各回复1点体力 */
async function doJieYin(p, target) {
  if (p.jieYinUsed || !p.alive || G.over) return false;
  if (p.hand.length < 2) return false;
  if (!target) {
    const cands = alivePlayers().filter(x => x !== p && genderOf(x) === 'male' && x.hp < x.maxHp);
    if (!cands.length) return false;
    target = await Bridge.chooseTarget(p, { type: 'jieyin-target', candidates: cands, prompt: '【结姻】：选择一名已受伤的男性角色' });
    if (!target) return false;
  }
  if (target === p || genderOf(target) !== 'male' || target.hp >= target.maxHp) return false;
  const picks = await Bridge.chooseHandCards(p, {
    type: 'jieyin-cost', need: 2,
    prompt: `【结姻】：请弃置两张手牌，与 ${pName(target)} 各回复 1 点体力`,
  });
  if (!picks || picks.length !== 2) return false;
  p.jieYinUsed = true;
  picks.forEach(c => { removeCard(p, c); toDiscard(c, '结姻', p); });
  p.hp = Math.min(p.maxHp, p.hp + 1);
  target.hp = Math.min(target.maxHp, target.hp + 1);
  log(`${pName(p)} 发动【结姻】，弃置两张手牌，与 ${pName(target)} 各回复 1 点体力。`, 'heal');
  refresh();
  return true;
}

/* 离间（貂蝉）：出牌阶段限一次，弃置一张牌，令一名男性角色视为对另一名男性角色使用【决斗】 */
async function doLiJian(p) {
  if (p.liJianUsed || !p.alive || G.over) return false;
  const males = alivePlayers().filter(x => x !== p && genderOf(x) === 'male');
  if (males.length < 2 || !regionCards(p).length) return false;
  const cost = await Bridge.chooseCardsFromRegions(p, {
    type: 'lijian-cost', need: 1, zones: ['hand', 'weapon', 'armor', 'horses'],
    prompt: '【离间】：请弃置一张牌（任意区域）',
  });
  if (!cost || cost.length !== 1) return false;
  const a = await Bridge.chooseTarget(p, { type: 'lijian-a', candidates: males, prompt: '【离间】：选择发起【决斗】的男性角色' });
  if (!a || a === p) return false;
  const b = await Bridge.chooseTarget(p, { type: 'lijian-b', candidates: males.filter(x => x !== a), prompt: '【离间】：选择【决斗】目标的男性角色' });
  if (!b || b === a || b === p) return false;
  p.liJianUsed = true;
  removeCard(p, cost[0]); toDiscard(cost[0], '离间', p);
  log(`${pName(p)} 发动【离间】，视为 ${pName(a)} 对 ${pName(b)} 使用【决斗】。`, 'skill');
  await resolveDuel(a, b);
  return true;
}

/* 反间（周瑜）：出牌阶段限一次，令一名其他角色选择一种花色，该角色获得你的一张手牌并展示，花色不符则你对其造成1点伤害 */
async function doFanJian(p, target) {
  if (p.fanJianUsed || !p.alive || G.over) return false;
  if (!p.hand.length) return false;
  if (!target) {
    const cands = othersOf(p);
    if (!cands.length) return false;
    target = await Bridge.chooseTarget(p, { type: 'fanjian-target', candidates: cands, prompt: '【反间】：选择一名其他角色' });
    if (!target) return false;
  }
  if (target === p) return false;
  p.fanJianUsed = true;
  const suit = await Bridge.askPickSuit(target, { by: p, prompt: `【反间】（${pName(p)} 对你使用）：请选择一种花色` });
  if (!suit) { p.fanJianUsed = false; return false; }
  log(`${pName(target)} 选择了花色【${SUIT[suit].name}】。`, 'skill');
  const c = await Bridge.chooseHandCard(p, {
    type: 'fanjian-give', matches: p.hand.slice(), suit,
    prompt: '【反间】：选择一张手牌交给对方（其将展示此牌）',
  });
  if (!c) { p.fanJianUsed = false; return false; }
  removeCard(p, c);
  target.hand.push(c);
  log(`${pName(target)} 获得 ${pName(p)} 的 ${cardLabel(c)} 并展示${c.suit === suit ? '——花色相同，无事发生。' : `——花色不同，${pName(p)} 对其造成 1 点伤害！`}`, 'skill');
  refresh();
  if (c.suit !== suit) await applyDamage(target, 1, 'normal', p);
  return true;
}

/* 仁德（刘备）：出牌阶段，将任意张手牌交给一名其他角色；本阶段给出第二张仁德牌时回复1点体力 */
async function doRenDe(p, target, picks) {
  if (!p.alive || G.over) return false;
  if (!picks) {
    if (!p.hand.length) return false;
    const cands = othersOf(p);
    if (!cands.length) return false;
    target = await Bridge.chooseTarget(p, { type: 'rende-target', candidates: cands, prompt: '【仁德】：选择一名其他角色，将手牌交给其' });
    if (!target) return false;
    picks = await Bridge.chooseHandCards(p, {
      type: 'rende-give', minPick: 1,
      prompt: `【仁德】：选择任意张手牌交给 ${pName(target)}`,
    });
    if (!picks || !picks.length) return false;
  }
  if (!target || target === p || !picks || !picks.length) return false;
  p.rendeCount = (p.rendeCount || 0) + picks.length;
  picks.forEach(c => { removeCard(p, c); target.hand.push(c); });
  log(`${pName(p)} 发动【仁德】，将 ${picks.map(cardLabel).join('、')} 交给 ${pName(target)}。`, 'skill');
  if (p.rendeCount >= 2 && !p.rendeHealed && p.hp < p.maxHp) {
    p.rendeHealed = true;
    p.hp = Math.min(p.maxHp, p.hp + 1);
    log(`${pName(p)} 本阶段给出第二张仁德牌，回复 1 点体力。`, 'heal');
  }
  refresh();
  return true;
}

/* 主动技可用性（UI 按钮 + 出牌阶段无牌可出检测共用） */
function activeSkillsOf(p) {
  if (!p.alive || G.over) return [];
  const list = [];
  if (hasSkill(p, '制衡') && !p.zhiHengUsed && p.hand.length) list.push('制衡');
  if (hasSkill(p, '苦肉')) list.push('苦肉');
  if (hasSkill(p, '青囊') && !p.qingNangUsed && p.hand.length && alivePlayers().some(x => x.hp < x.maxHp)) list.push('青囊');
  if (hasSkill(p, '结姻') && !p.jieYinUsed && p.hand.length >= 2 && alivePlayers().some(x => x !== p && genderOf(x) === 'male' && x.hp < x.maxHp)) list.push('结姻');
  if (hasSkill(p, '离间') && !p.liJianUsed && regionCards(p).length && alivePlayers().filter(x => x !== p && genderOf(x) === 'male').length >= 2) list.push('离间');
  if (hasSkill(p, '反间') && !p.fanJianUsed && p.hand.length && othersOf(p).length) list.push('反间');
  if (hasSkill(p, '仁德') && p.hand.length && othersOf(p).length) list.push('仁德');
  /* 奇袭（甘宁）：主动技按钮——有黑色手牌且场上有可拆目标时可用（选黑牌→选目标→当过河拆桥） */
  if (hasSkill(p, '奇袭') && p.hand.some(c => suitColor(c) === 'black') && playabilityOf(p, '过河拆桥').ok) list.push('奇袭');
  /* 神速（夏侯渊）：出牌阶段按钮——选项二（弃装备牌跳过出牌阶段）每回限一次且有装备牌时可用（选项一在摸牌阶段询问） */
  if (hasSkill(p, '神速') && !p.shenSuDiscard && (p.equips.weapon || p.equips.armor || p.equips.horseP || p.equips.horseM)) list.push('神速');
  /* 蛊惑（于吉）：主动技按钮——有手牌且声明列表中有当前可用的牌 */
  if (hasSkill(p, '蛊惑') && p.hand.length && GUHUO_DECL.some(n => playabilityOf(p, n).ok)) list.push('蛊惑');
  return list;
}

async function playerTurn(p) {
  if (stalePlayer(p)) return;
  G.turnIdx = p.idx;
  p.shaUsed = 0; p.drunkUsed = false; p.drunk = false; p.skipPlay = false; p.skipDraw = false;
  p.shaThisTurn = false; p.bareCloth = false;   /* 武将回合标记：克己/裸衣 */
  p.zhiHengUsed = false; p.qingNangUsed = false; p.jieYinUsed = false;
  p.liJianUsed = false; p.fanJianUsed = false; p.rendeCount = 0; p.rendeHealed = false;
  p.shenSuSkip = false; p.shenSuDiscard = false;   /* 武将回合标记：神速两项各限一次 */
  p.wangzunMark = false;   /* 武将回合标记：妄尊（袁术令主公手牌上限-1）/ 主动技限一次 */
  G.phase = '准备阶段';
  log(`── ${pName(p)} 的回合 ──`, 'turn');
  Bridge.setPhase(`${pName(p)} · 准备阶段`);
  refresh();
  await delay(400);
  /* 据守（曹仁）：翻面状态的角色跳过此回合并翻回正面 */
  if (p.facedown) {
    p.facedown = false;
    log(`${pName(p)} 因翻面跳过此回合，翻回正面。`, 'skip');
    Bridge.setPhase(`${pName(p)} · 翻面跳过`);
    refresh();
    await delay(600);
    return;
  }

  /* 妄尊（袁术）：主公的准备阶段，摸一张牌，本回合主公手牌上限-1 */
  if (p.identity === 'zhu' && !G.over && p.alive) {
    const wz = alivePlayers().find(x => x !== p && x.alive && hasSkill(x, '妄尊'));
    if (wz) {
      const use = await Bridge.askBool(wz, {
        type: 'wangzun', on: p,
        prompt: `【妄尊】：主公 ${pName(p)} 的准备阶段，是否摸一张牌？（本回合其手牌上限-1）`,
      });
      if (use) {
        drawFor(wz, 1, true);
        p.wangzunMark = true;
        log(`${pName(wz)} 发动【妄尊】，摸一张牌；本回合 ${pName(p)} 手牌上限-1。`, 'skill');
        refresh();
      }
    }
  }
  /* 观星（诸葛亮）：准备阶段观看牌堆顶X张（X=角色数≤5），将任意张置顶、其余置底 */
  if (hasSkill(p, '观星') && !G.over && p.alive) {
    const x = Math.min(G.players.length, 5);
    if (x > 0 && G.deck.length >= x) {
      const cards = G.deck.splice(G.deck.length - x, x);
      log(`${pName(p)} 发动【观星】，观看了牌堆顶 ${x} 张牌。`, 'skill');
      const arranged = await Bridge.askGuanXing(p, cards);
      /* 合法性：top+bottom 恰为观星全集且无外来牌（防实现缺陷丢牌/重复）；不合法回退原序全置顶 */
      const ok = arranged && Array.isArray(arranged.top) && Array.isArray(arranged.bottom)
        && arranged.top.length + arranged.bottom.length === x
        && arranged.top.concat(arranged.bottom).every(c => cards.includes(c));
      const top = ok ? arranged.top : cards;
      const bottom = ok ? arranged.bottom : [];
      G.deck.push(...bottom, ...top);   /* bottom 先入（更底），top 后入（堆顶） */
      refresh();
    }
  }

  /* 洛神（甄姬）：准备阶段判定，黑色则获得判定牌并可再次发动 */
  if (hasSkill(p, '洛神') && !G.over && p.alive) {
    let go = true;
    while (go && p.alive && !G.over && !G.frozen) {
      go = false;
      const use = await Bridge.askBool(p, {
        type: 'luoshen',
        prompt: `【洛神】：是否进行判定？若结果为黑色，你获得此判定牌并可再次发动。（手牌 ${p.hand.length} 张）`,
      });
      if (!use) break;
      const r = await judgeCard(p, '洛神');
      if (suitColor(r) === 'black') {
        takeBackFromDiscard(r);
        p.hand.push(r);
        log(`【洛神】判定为 ${cardLabel(r)}（黑色），${pName(p)} 获得此牌，可再次发动。`, 'skill');
        refresh();
        go = true;
      } else {
        log(`【洛神】判定为 ${cardLabel(r)}（红色），技能结束。`, 'skill');
      }
    }
  }

  G.phase = '判定阶段';
  Bridge.setPhase(`${pName(p)} · 判定阶段`);
  await resolveJudgmentZone(p);
  if (G.over) return;
  await delay(300);

  G.phase = '摸牌阶段';
  /* 神速（夏侯渊）选项一：跳过摸牌阶段，视为使用一张无距离限制的【杀】 */
  if (hasSkill(p, '神速') && !p.shenSuSkip && !p.skipDraw && !G.fast && p.alive && !G.over) {
    const use = await Bridge.askBool(p, {
      type: 'shensu-draw',
      prompt: '【神速】：是否跳过摸牌阶段，视为使用一张无距离限制的【杀】？',
    });
    if (use) {
      p.shenSuSkip = true;
      p.skipDraw = true;
      log(`${pName(p)} 发动【神速】，跳过摸牌阶段。`, 'skill');
      await doShenSuSha(p);
    }
  }
  if (p.skipDraw) {
    log(`${pName(p)} 跳过摸牌阶段。`, 'skip');
    Bridge.setPhase(`${pName(p)} · 跳过摸牌`);
  } else {
    Bridge.setPhase(`${pName(p)} · 摸牌阶段`);
    let n = 2;
    if (G.mode.kind === 'team' && p.idx === 0 && !p.firstDrawDone) { n = 1; log(`${pName(p)}（1号位）首个摸牌阶段只摸一张牌。`, 'rule'); }
    p.firstDrawDone = true;
    /* 英姿（周瑜）：摸牌阶段多摸一张牌 */
    if (hasSkill(p, '英姿') && !G.fast) n += 1;
    /* 裸衣（许褚）：少摸一张牌，本回合【杀】与【决斗】伤害 +1 */
    if (hasSkill(p, '裸衣') && !G.fast && n > 0) {
      const use = await Bridge.askBool(p, {
        type: 'luoyi',
        prompt: `【裸衣】：是否少摸一张牌？（摸 ${n - 1} 张，本回合你的【杀】与【决斗】伤害 +1）`,
      });
      if (use) {
        n -= 1;
        p.bareCloth = true;
        log(`${pName(p)} 发动【裸衣】，少摸一张牌，本回合【杀】/【决斗】伤害 +1。`, 'skill');
      }
    }
    /* 突袭（张辽）：可放弃摸牌，改为获得至多两名其他角色的各一张手牌 */
    if (hasSkill(p, '突袭') && !G.fast && n > 0) {
      const cands = othersOf(p).filter(t => t.hand.length);
      if (cands.length) {
        const maxTake = Math.min(n, cands.length);
        const use = await Bridge.askBool(p, {
          type: 'tuxi', max: maxTake,
          prompt: `【突袭】：是否放弃摸牌，改为获得至多 ${maxTake} 名其他角色的各一张手牌？`,
        });
        if (use) {
          const targets = await Bridge.chooseTarget(p, {
            type: 'tuxi-pick', candidates: cands, multi: maxTake,
            prompt: `【突袭】：选择至多 ${maxTake} 名角色，获得其各一张手牌（放弃摸牌 ${n} 张）`,
          });
          if (targets && targets.length) {
            n = 0;
            for (const t of targets) {
              /* 玩家自选：查看对方手牌并选一张获得（AI 走通用区域选牌决策） */
              const pick = await Bridge.chooseCardsFromRegions(p, {
                type: 'tuxi-take', need: 1, zones: ['hand'], owner: t, revealHand: true,
                prompt: `【突袭】：选择 ${pName(t)} 的一张手牌获得`,
              });
              const c = pick && pick[0];
              if (!c) break;
              removeCard(t, c);
              p.hand.push(c);
              log(`${pName(p)} 发动【突袭】，获得了 ${pName(t)} 的 ${cardLabel(c)}。`, 'skill');
            }
            refresh();
          }
        }
      }
    }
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
  /* 手牌上限：当前体力；妄尊（袁术）令主公本回合上限-1 */
  const handLimit = Math.max(0, p.hp - (p.wangzunMark ? 1 : 0));
  /* 克己（吕蒙）：本回合未使用或打出过【杀】时，可跳过弃牌阶段 */
  let skipDiscard = false;
  if (hasSkill(p, '克己') && !p.shaThisTurn && p.hand.length > handLimit && !G.over) {
    const use = await Bridge.askBool(p, {
      type: 'keji',
      prompt: `【克己】：本回合你未使用或打出过【杀】，是否跳过弃牌阶段？（当前手牌 ${p.hand.length} 张，上限 ${handLimit} 张）`,
    });
    if (use) {
      skipDiscard = true;
      log(`${pName(p)} 发动【克己】，跳过弃牌阶段。`, 'skill');
    }
  }
  while (!skipDiscard && p.hand.length > handLimit && !G.over) {
    const need = p.hand.length - handLimit;
    const picks = await Bridge.chooseHandCards(p, {
      type: 'discard-phase', need,
      prompt: `弃牌阶段：请弃置 ${need} 张手牌（手牌上限 = ${handLimit}${p.wangzunMark ? '，含【妄尊】-1' : ''}）`,
    });
    if (!picks || !picks.length) break;
    picks.forEach(c => { removeCard(p, c); toDiscard(c, '弃牌阶段', p); });
    log(`${pName(p)} 弃置 ${picks.map(cardLabel).join('、')}。`, 'discard');
    refresh();
  }

  G.phase = '结束阶段';
  Bridge.setPhase(`${pName(p)} · 结束阶段`);
  /* 闭月（貂蝉）：结束阶段摸一张牌 */
  if (hasSkill(p, '闭月') && p.alive && !G.over && !G.frozen) {
    const use = await Bridge.askBool(p, { type: 'biyue', prompt: '【闭月】：是否摸一张牌？' });
    if (use) {
      drawFor(p, 1, true);
      log(`${pName(p)} 发动【闭月】，摸一张牌。`, 'skill');
      refresh();
    }
  }
  /* 据守（曹仁）：结束阶段可摸三张牌并翻面（下回合被跳过） */
  if (hasSkill(p, '据守') && p.alive && !G.over && !G.frozen && !G.fast) {
    const use = await Bridge.askBool(p, {
      type: 'jushou',
      prompt: '【据守】：是否摸三张牌并翻面？（翻面：跳过你的下一个回合）',
    });
    if (use) {
      const got = drawFor(p, 3, true);
      p.facedown = true;
      log(`${pName(p)} 发动【据守】，摸 ${got.length} 张牌并翻面（下回合跳过）。`, 'skill');
      refresh();
    }
  }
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
/* 武将分配：单机局人类用所选武将（无则随机），AI 从剩余池互斥随机；训练局不带武将 */
function assignHeroIds(players, humanIdx, humanHeroId, mode) {
  if (window.TRAIN && TRAIN.running) return;   /* 训练局保持无技能纯净环境 */
  const readyIds = HEROES.filter(h => h.ready).map(h => h.id);
  const chosen = humanHeroId && readyIds.includes(humanHeroId) ? humanHeroId : null;
  const pool = shuffleArr(readyIds.filter(x => x !== chosen));
  players.forEach((p, i) => {
    if (i === humanIdx && chosen) { p.heroId = chosen; return; }
    p.heroId = pool.pop() || null;
  });
  /* 体力改用武将体力上限（主公加成保留） */
  players.forEach(p => {
    const h = heroOf(p);
    const base = h ? h.hp : mode.hp;
    const bonus = mode.lordBonus && p.identity === 'zhu' ? 1 : 0;
    p.maxHp = base + bonus;
    p.hp = base + bonus;
  });
}

function newGame(modeKey, humanIdentity, netSeats, humanHeroId) {
  clearDiscardLog();   /* 新局开始：清空上一局右侧弃牌记录区 */
  G.frozen = false;   /* 新局开始，解除冻结 */
  const mode = MODES[modeKey];
  G.mode = mode;   /* 单机/联机 host 均依赖全局模式引用（渲染与 AI 决策） */
  let players;
  if (netSeats) {
    /* 联机局：房主指定座次/名字/身份（主公固定 1 号位），remote 座位由远程成员操控 */
    players = netSeats.map((s, i) => {
      const h = s.heroId ? heroById(s.heroId) : null;
      const baseHp = h ? h.hp : mode.hp;   /* 体力改用武将体力 */
      return {
        idx: i,
        name: `${i + 1}号位·${s.name}`,
        identity: s.identity,
        heroId: h ? s.heroId : null,
        revealed: mode.kind !== 'identity' || s.identity === 'zhu',
        maxHp: baseHp + (mode.lordBonus && s.identity === 'zhu' ? 1 : 0),
        hp: baseHp + (mode.lordBonus && s.identity === 'zhu' ? 1 : 0),
        hand: [], judgments: [], chained: false,
        equips: { weapon: null, armor: null, horseP: null, horseM: null },
        alive: true, isHuman: true, remote: !!s.remote,
        memberId: s.memberId || null,
        shaUsed: 0, drunk: false, drunkUsed: false,
        skipDraw: false, skipPlay: false, firstDrawDone: false,
      };
    });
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
      heroId: null,
      revealed: mode.kind !== 'identity' || id === 'zhu',
      maxHp: mode.hp + (mode.lordBonus && id === 'zhu' ? 1 : 0),
      hp: mode.hp + (mode.lordBonus && id === 'zhu' ? 1 : 0),
      hand: [], judgments: [], chained: false,
      equips: { weapon: null, armor: null, horseP: null, horseM: null },
      alive: true, isHuman: i === humanIdx,
      shaUsed: 0, drunk: false, drunkUsed: false,
      skipDraw: false, skipPlay: false, firstDrawDone: false,
    }));
    /* 武将分配：人类用所选（无则随机），AI 互斥随机；体力随之改用武将体力 */
    assignHeroIds(players, humanIdx, humanHeroId, mode);
  }
  G.players = players;
  /* 供 UI 层使用：本地人类玩家引用（远程联机成员不占本地视角） */
  UIState.human = G.players.find(p => p.isHuman && !p.remote) || null;
  UIState.guessMarks = {};   /* 身份场推测标记随新局重置（覆盖单机/联机/训练全部开局路径） */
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
    log(`你的座位：${heroName(human) || human.name}，你的身份：${IDENTITY[human.identity].name}。`, 'sys');
    if (heroOf(human)) log(`你的武将：${heroName(human)}（体力 ${human.maxHp}，${heroOf(human).skills.map(s => s.name).join('/') || '无技能'}）。`, 'sys');
    if (mode.kind === 'identity' && human.identity !== 'zhu') {
      log(`主公是 ${pName(G.players[0])}（体力上限 ${G.players[0].maxHp}）。`, 'sys');
    }
  }
  refresh();
  gameLoop();
}
