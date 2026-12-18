'use strict';
/* =====================================================================
 * 场次（游戏模式）与身份配置
 * 规则来源：三国杀官方规则 / OL 排位机制 / 欢乐成双官方描述，经网络查证。
 * ===================================================================== */

/* 身份渲染色：主公红 / 忠臣黄 / 反贼绿 / 内奸蓝（未知身份灰，见 .id-badge.unknown） */
const IDENTITY = {
  zhu:   { name: '主公', color: '#e05a50', desc: '消灭所有反贼和内奸。开局亮明身份。' },
  zhong: { name: '忠臣', color: '#d9a441', desc: '保护主公，与主公共同消灭所有反贼和内奸。' },
  fan:   { name: '反贼', color: '#3f9d55', desc: '杀死主公即获胜。' },
  nei:   { name: '内奸', color: '#4a90d9', desc: '先消灭所有反贼与忠臣，最后成为唯一存活者并击败主公。' },
};

/* 各场次配置 */
const MODES = {
  duel: {
    key: 'duel',
    name: '单挑场',
    players: 2,
    kind: 'duel',               // 两人对战
    hp: 4,
    lordBonus: false,
    startHand: 4,
    rewards: false,             // 无身份奖惩
    tagline: '两人 · 一对一决斗',
    desc: '两名玩家正面交锋，随机一方为主公方先手。先击败对手者获胜。',
    identityBrief: '主公方（先手） 对 反贼方',
  },
  rank: {
    key: 'rank',
    name: '排位赛（欢乐成双）',
    players: 4,
    kind: 'team',               // 2v2 组队
    hp: 4,
    lordBonus: false,
    startHand: 4,
    rewards: false,
    tagline: '四人 · 2v2 组队对抗',
    desc: '欢乐成双规则：1、4 号位一队（忠臣方），2、3 号位一队（反贼方）。1 号位首个摸牌阶段少摸一张牌，4 号位起始手牌+1。率先淘汰对方全队者获胜。',
    identityBrief: '忠臣方：1、4 号位 ｜ 反贼方：2、3 号位',
  },
  five: {
    key: 'five',
    name: '军争五人场',
    players: 5,
    kind: 'identity',
    bag: ['zhu', 'zhong', 'fan', 'fan', 'nei'],
    hp: 4,
    lordBonus: true,            // 主公体力上限+1
    startHand: 4,
    rewards: true,
    tagline: '五人 · 经典身份场',
    desc: '身份配置：1 主公、1 忠臣、2 反贼、1 内奸。主公亮明身份且体力上限+1，其余身份暗置。',
    identityBrief: '主公×1 · 忠臣×1 · 反贼×2 · 内奸×1',
  },
  eight: {
    key: 'eight',
    name: '军争八人场',
    players: 8,
    kind: 'identity',
    bag: ['zhu', 'zhong', 'zhong', 'fan', 'fan', 'fan', 'fan', 'nei'],
    hp: 4,
    lordBonus: true,
    startHand: 4,
    rewards: true,
    tagline: '八人 · 大型身份场',
    desc: '身份配置：1 主公、2 忠臣、4 反贼、1 内奸。主公亮明身份且体力上限+1，其余身份暗置。',
    identityBrief: '主公×1 · 忠臣×2 · 反贼×4 · 内奸×1',
  },
};

/* 身份场中，玩家可选身份（含随机） */
const CHOOSABLE = [
  { key: 'random', name: '随机' },
  { key: 'zhu', name: '主公' },
  { key: 'zhong', name: '忠臣' },
  { key: 'fan', name: '反贼' },
  { key: 'nei', name: '内奸' },
];

/* 工具：洗牌（Fisher-Yates） */
function shuffleArr(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ------------------------------------------------------------------
 * 分配身份与座次
 * 返回 identities 数组（下标=座位号，0 号位先手）
 * humanIdx：人类玩家的座位；humanIdentity：人类期望身份（'random' 随机）
 * ------------------------------------------------------------------ */
function assignIdentities(mode, humanIdx, humanIdentity) {
  const n = mode.players;
  let ids = new Array(n).fill(null);

  /* 主公永远是 1 号位：身份场人类选择主公身份时直接落座 1 号位（契约自洽，调用方无需前置修正） */
  if (mode.kind === 'identity' && humanIdentity === 'zhu') humanIdx = 0;

  if (mode.kind === 'identity') {
    const bag = mode.bag.slice();
    /* 洗去主公，主公固定为 1 号位（座位 0），其余洗匀入 1..n-1 号位 */
    const zhuPos = bag.indexOf('zhu');
    bag.splice(zhuPos, 1);
    const rest = shuffleArr(bag);
    ids[0] = 'zhu';
    for (let i = 1; i < n; i++) ids[i] = rest[i - 1];

    /* 按人类的选择调整（主公永远是 1 号位：主公身份不参与换座） */
    if (humanIdentity && humanIdentity !== 'random') {
      const seatWithIdentity = ids.indexOf(humanIdentity);
      if (humanIdentity === 'zhu' || seatWithIdentity === -1) {
        /* 选主公：上方已把人类座位定为 0；身份不存在 → 忽略 */
      } else if (humanIdx === 0) {
        /* 人类随机到 1 号位但身份非主公：主公必须固定 1 号位 → 人类改坐到该身份所在座位 */
        humanIdx = seatWithIdentity;
      } else if (humanIdx !== seatWithIdentity) {
        [ids[humanIdx], ids[seatWithIdentity]] = [ids[seatWithIdentity], ids[humanIdx]];
      }
    }
  } else if (mode.kind === 'team') {
    /* 欢乐成双：队形固定（1、4 号位忠臣方，2、3 号位反贼方），人类随机落座决定队伍 */
    ids = ['zhong', 'fan', 'fan', 'zhong'];
  } else if (mode.kind === 'duel') {
    /* 单挑：1 号位恒主公方（先手），人类随机落座决定主公方/反贼方 */
    ids = ['zhu', 'fan'];
  }
  /* 返回修正后的人类座位：主公固定 1 号位约束可能改变人类落座 */
  return { ids, humanIdx };
}

/* 人类玩家的座位（各模式随机） */
function humanSeatFor(mode) {
  return Math.floor(Math.random() * mode.players);
}

/* 玩家显示名 */
function seatName(i, mode) {
  return `${i + 1}号位`;
}
