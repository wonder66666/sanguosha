'use strict';
/* =====================================================================
 * 三国杀 · 军争牌堆数据（160 张）
 * 构成：标准版 104 张 + EX 牌 4 张 + 军争篇 52 张
 *      （按用户要求，不引入木牛流马等宝物牌）
 * 已核对：总数 160；♠♥♣♦ 各 40 张；
 *        点数分布：2、Q 各 14 张，其余点数各 12 张。
 * ===================================================================== */

const SUIT = {
  spade:   { sym: '♠', name: '黑桃', color: 'black' },
  heart:   { sym: '♥', name: '红桃', color: 'red'   },
  club:    { sym: '♣', name: '梅花', color: 'black' },
  diamond: { sym: '♦', name: '方块', color: 'red'   },
};

const RANK_STR = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' };
function rankStr(r) { return RANK_STR[r] || String(r); }

/* ------------------------------------------------------------------
 * 牌堆简表：[牌名, 花色, 点数, 来源包]
 * 来源包：std=标准版  ex=EX牌  jc=军争篇
 * ------------------------------------------------------------------ */
const RAW_DECK = [
  /* ===== 基本牌 · 杀（普通杀 30 张，仅标准版） ===== */
  ['杀','spade',7,'std'], ['杀','spade',8,'std'], ['杀','spade',8,'std'],
  ['杀','spade',9,'std'], ['杀','spade',9,'std'], ['杀','spade',10,'std'], ['杀','spade',10,'std'],
  ['杀','heart',10,'std'], ['杀','heart',10,'std'], ['杀','heart',11,'std'],
  ['杀','club',2,'std'], ['杀','club',3,'std'], ['杀','club',4,'std'], ['杀','club',5,'std'],
  ['杀','club',6,'std'], ['杀','club',7,'std'], ['杀','club',8,'std'], ['杀','club',8,'std'],
  ['杀','club',9,'std'], ['杀','club',9,'std'], ['杀','club',10,'std'], ['杀','club',10,'std'],
  ['杀','club',11,'std'], ['杀','club',11,'std'],
  ['杀','diamond',6,'std'], ['杀','diamond',7,'std'], ['杀','diamond',8,'std'],
  ['杀','diamond',9,'std'], ['杀','diamond',10,'std'], ['杀','diamond',13,'std'],
  /* ===== 基本牌 · 属性【杀】14 张（军争：火杀 5 + 雷杀 9，牌名同为【杀】，仅附加属性） ===== */
  ['杀','heart',4,'jc','fire'], ['杀','heart',7,'jc','fire'], ['杀','heart',10,'jc','fire'],
  ['杀','diamond',4,'jc','fire'], ['杀','diamond',5,'jc','fire'],
  ['杀','spade',4,'jc','thunder'], ['杀','spade',5,'jc','thunder'], ['杀','spade',6,'jc','thunder'],
  ['杀','spade',7,'jc','thunder'], ['杀','spade',8,'jc','thunder'],
  ['杀','club',5,'jc','thunder'], ['杀','club',6,'jc','thunder'], ['杀','club',7,'jc','thunder'], ['杀','club',8,'jc','thunder'],
  /* ===== 基本牌 · 闪 24 张（标准 15 + 军争 9） ===== */
  ['闪','heart',2,'std'], ['闪','heart',2,'std'], ['闪','heart',13,'std'],
  ['闪','diamond',2,'std'], ['闪','diamond',2,'std'], ['闪','diamond',3,'std'],
  ['闪','diamond',4,'std'], ['闪','diamond',5,'std'], ['闪','diamond',6,'std'],
  ['闪','diamond',7,'std'], ['闪','diamond',8,'std'], ['闪','diamond',9,'std'],
  ['闪','diamond',10,'std'], ['闪','diamond',11,'std'], ['闪','diamond',11,'std'],
  ['闪','heart',8,'jc'], ['闪','heart',9,'jc'], ['闪','heart',11,'jc'], ['闪','heart',12,'jc'],
  ['闪','diamond',6,'jc'], ['闪','diamond',7,'jc'], ['闪','diamond',8,'jc'],
  ['闪','diamond',10,'jc'], ['闪','diamond',11,'jc'],
  /* ===== 基本牌 · 桃 12 张（标准 8 + 军争 4） ===== */
  ['桃','heart',3,'std'], ['桃','heart',4,'std'], ['桃','heart',6,'std'],
  ['桃','heart',7,'std'], ['桃','heart',8,'std'], ['桃','heart',9,'std'], ['桃','heart',12,'std'],
  ['桃','diamond',12,'std'],
  ['桃','heart',5,'jc'], ['桃','heart',6,'jc'], ['桃','diamond',2,'jc'], ['桃','diamond',3,'jc'],
  /* ===== 基本牌 · 酒 5 张（军争） ===== */
  ['酒','spade',3,'jc'], ['酒','spade',9,'jc'], ['酒','club',3,'jc'], ['酒','club',9,'jc'],
  ['酒','diamond',9,'jc'],
  /* ===== 锦囊牌（非延时） ===== */
  ['无中生有','heart',7,'std'], ['无中生有','heart',8,'std'], ['无中生有','heart',9,'std'],
  ['无中生有','heart',11,'std'],
  ['过河拆桥','spade',3,'std'], ['过河拆桥','spade',4,'std'], ['过河拆桥','spade',12,'std'],
  ['过河拆桥','heart',12,'std'], ['过河拆桥','club',3,'std'], ['过河拆桥','club',4,'std'],
  ['顺手牵羊','spade',3,'std'], ['顺手牵羊','spade',4,'std'], ['顺手牵羊','spade',11,'std'],
  ['顺手牵羊','diamond',3,'std'], ['顺手牵羊','diamond',4,'std'],
  ['决斗','spade',1,'std'], ['决斗','club',1,'std'], ['决斗','diamond',1,'std'],
  ['借刀杀人','club',12,'std'], ['借刀杀人','club',13,'std'],
  ['无懈可击','spade',11,'std'], ['无懈可击','club',12,'std'], ['无懈可击','club',13,'std'],
  ['无懈可击','diamond',12,'ex'],
  ['无懈可击','heart',1,'jc'], ['无懈可击','heart',13,'jc'], ['无懈可击','spade',13,'jc'],
  ['南蛮入侵','spade',7,'std'], ['南蛮入侵','spade',13,'std'], ['南蛮入侵','club',7,'std'],
  ['万箭齐发','heart',1,'std'],
  ['桃园结义','heart',1,'std'],
  ['五谷丰登','heart',3,'std'], ['五谷丰登','heart',4,'std'],
  ['火攻','heart',2,'jc'], ['火攻','heart',3,'jc'], ['火攻','diamond',12,'jc'],
  ['铁索连环','club',10,'jc'], ['铁索连环','club',11,'jc'], ['铁索连环','club',12,'jc'],
  ['铁索连环','club',13,'jc'], ['铁索连环','spade',11,'jc'], ['铁索连环','spade',12,'jc'],
  /* ===== 锦囊牌（延时） ===== */
  ['乐不思蜀','spade',6,'std'], ['乐不思蜀','heart',6,'std'], ['乐不思蜀','club',6,'std'],
  ['兵粮寸断','club',4,'jc'], ['兵粮寸断','spade',10,'jc'],
  ['闪电','spade',1,'std'], ['闪电','heart',12,'ex'],
  /* ===== 装备牌 · 武器 ===== */
  ['诸葛连弩','club',1,'std'], ['诸葛连弩','diamond',1,'std'],
  ['雌雄双股剑','spade',2,'std'],
  ['青釭剑','spade',6,'std'],
  ['青龙偃月刀','spade',5,'std'],
  ['丈八蛇矛','spade',12,'std'],
  ['贯石斧','diamond',5,'std'],
  ['方天画戟','diamond',12,'std'],
  ['麒麟弓','heart',5,'std'],
  ['寒冰剑','spade',2,'ex'],
  ['古锭刀','spade',1,'jc'],
  ['朱雀羽扇','diamond',1,'jc'],
  /* ===== 装备牌 · 防具 ===== */
  ['八卦阵','spade',2,'std'], ['八卦阵','club',2,'std'],
  ['仁王盾','club',2,'ex'],
  ['藤甲','spade',2,'jc'], ['藤甲','club',2,'jc'],
  ['白银狮子','club',1,'jc'],
  /* ===== 装备牌 · 坐骑 ===== */
  ['绝影','spade',5,'std'], ['的卢','club',5,'std'], ['爪黄飞电','heart',13,'std'],
  ['赤兔','heart',5,'std'], ['大宛','spade',13,'std'], ['紫骍','diamond',13,'std'],
  ['骅骝','diamond',13,'jc'],
];

/* ------------------------------------------------------------------
 * 卡牌规则信息（名称 → 类别 / 说明），供界面悬浮提示与规则面板使用
 * ------------------------------------------------------------------ */
const CARD_INFO = {
  '杀': { cat: 'basic', desc: '出牌阶段对攻击范围内的一名其他角色使用，造成 1 点伤害。每个出牌阶段限使用一张（装备【诸葛连弩】后不限）。普通/火/雷【杀】为同一种牌：共用次数限制，响应【南蛮入侵】【决斗】等时均可打出；火【杀】造成火焰伤害、雷【杀】造成雷电伤害，均可被【铁索连环】传导（对装备【藤甲】者火焰伤害+1）。' },
  '闪': { cat: 'basic', desc: '当你成为【杀】或【万箭齐发】的目标时使用，抵消之。只能在响应时打出或使用。' },
  '桃': { cat: 'basic', desc: '出牌阶段对自己使用，回复 1 点体力；或当有角色处于濒死状态时对其使用，令其回复 1 点体力。' },
  '酒': { cat: 'basic', desc: '①出牌阶段对自己使用（每回合限一次）：本回合下一张【杀】伤害+1；②处于濒死状态时对自己使用：回复 1 点体力。不能对其他角色使用。' },
  '无中生有': { cat: 'trick', desc: '出牌阶段对你自己使用，摸两张牌。' },
  '过河拆桥': { cat: 'trick', desc: '出牌阶段对任意一名有牌的其他角色使用，你弃置其区域里的一张牌（手牌、装备或判定区）。' },
  '顺手牵羊': { cat: 'trick', desc: '出牌阶段对距离为 1 以内的一名有牌的其他角色使用，你获得其区域里的一张牌。' },
  '决斗': { cat: 'trick', desc: '出牌阶段对一名其他角色使用。由目标角色先开始，你与其轮流打出一张【杀】，首先不出【杀】的一方受到另一方造成的 1 点伤害。' },
  '借刀杀人': { cat: 'trick', desc: '出牌阶段对装备区里有武器牌的一名其他角色 A 使用，并指定其攻击范围内的一名角色 B（不能是 A 自己，可以是你）。A 需对 B 使用一张【杀】，否则将其装备区里的武器牌交给你。' },
  '无懈可击': { cat: 'trick', desc: '当一张锦囊牌生效前使用，抵消该锦囊对一名角色产生的效果；也可以抵消另一张【无懈可击】产生的效果。' },
  '南蛮入侵': { cat: 'trick', desc: '出牌阶段使用，除你以外的所有角色需打出一张【杀】，否则受到你造成的 1 点伤害。' },
  '万箭齐发': { cat: 'trick', desc: '出牌阶段使用，除你以外的所有角色需打出一张【闪】，否则受到你造成的 1 点伤害。' },
  '桃园结义': { cat: 'trick', desc: '出牌阶段使用，所有角色回复 1 点体力。' },
  '五谷丰登': { cat: 'trick', desc: '出牌阶段使用，你亮出牌堆顶等同于现存角色数的牌，然后从你开始，每名角色选择并获得其中一张。' },
  '火攻': { cat: 'trick', desc: '出牌阶段对一名有手牌的角色使用。目标展示一张手牌，然后你可以弃置一张与其展示牌花色相同的手牌，对其造成 1 点火焰伤害。' },
  '铁索连环': { cat: 'trick', desc: '①出牌阶段对一至两名角色使用，横置或重置其武将牌（连环状态）；②重铸：出牌阶段弃置此牌并摸一张牌。处于连环状态的角色受到属性伤害后，会传导给其余连环状态的角色。' },
  '乐不思蜀': { cat: 'delayed', desc: '出牌阶段对任意一名其他角色使用，置于其判定区。其判定阶段判定：若结果不为红桃，跳过其出牌阶段。' },
  '兵粮寸断': { cat: 'delayed', desc: '出牌阶段对距离为 1 的一名其他角色使用，置于其判定区。其判定阶段判定：若结果不为梅花，跳过其摸牌阶段。' },
  '闪电': { cat: 'delayed', desc: '出牌阶段置于你自己的判定区。你的判定阶段判定：若结果为黑桃 2~9，你受到 3 点雷电伤害；否则将【闪电】移至下家的判定区。' },
  '诸葛连弩': { cat: 'equip', sub: 'weapon', range: 1, desc: '锁定技，你使用【杀】无次数限制。攻击范围 1。' },
  '雌雄双股剑': { cat: 'equip', sub: 'weapon', range: 2, desc: '当你使用【杀】指定一名异性角色为目标后，可令其选择：弃置一张手牌，或令你摸一张牌。（本实现无武将性别，此技能不发动）攻击范围 2。' },
  '青釭剑': { cat: 'equip', sub: 'weapon', range: 2, desc: '锁定技，当你使用【杀】指定目标后，无视其防具。攻击范围 2。' },
  '青龙偃月刀': { cat: 'equip', sub: 'weapon', range: 3, desc: '当你使用的【杀】被【闪】抵消时，你可以立即对相同的目标再使用一张【杀】。攻击范围 3。' },
  '丈八蛇矛': { cat: 'equip', sub: 'weapon', range: 3, desc: '你可以将两张手牌当一张【杀】使用或打出。攻击范围 3。' },
  '贯石斧': { cat: 'equip', sub: 'weapon', range: 3, desc: '当你使用的【杀】被【闪】抵消时，你可以弃置两张牌，令此【杀】依然生效。攻击范围 3。' },
  '方天画戟': { cat: 'equip', sub: 'weapon', range: 4, desc: '当你使用的【杀】是你最后的手牌时，此【杀】可额外指定至多两名目标（合计至多三名）。攻击范围 4。' },
  '麒麟弓': { cat: 'equip', sub: 'weapon', range: 5, desc: '当你使用【杀】对目标角色造成伤害时，你可以弃置其装备区里的一张坐骑牌。攻击范围 5。' },
  '寒冰剑': { cat: 'equip', sub: 'weapon', range: 2, desc: '当你使用【杀】即将对目标造成伤害时，你可以防止此伤害，改为依次弃置其两张牌。攻击范围 2。' },
  '古锭刀': { cat: 'equip', sub: 'weapon', range: 2, desc: '锁定技，当你使用【杀】对没有手牌的目标角色造成伤害时，此伤害+1。攻击范围 2。' },
  '朱雀羽扇': { cat: 'equip', sub: 'weapon', range: 4, desc: '你可以将一张普通【杀】当火【杀】使用。攻击范围 4。' },
  '八卦阵': { cat: 'equip', sub: 'armor', desc: '每当你需要使用或打出【闪】时，你可以进行判定：若结果为红色，视为你打出了一张【闪】。' },
  '仁王盾': { cat: 'equip', sub: 'armor', desc: '锁定技，黑色的【杀】对你无效。' },
  '藤甲': { cat: 'equip', sub: 'armor', desc: '锁定技：普通【杀】、【南蛮入侵】、【万箭齐发】对你无效；但你受到的火焰伤害+1。' },
  '白银狮子': { cat: 'equip', sub: 'armor', desc: '锁定技，你每次受到伤害时，最多减少 1 点；当你失去装备区里的【白银狮子】时，你回复 1 点体力。' },
  '绝影': { cat: 'equip', sub: 'horseP', desc: '+1 坐骑：其他角色计算与你的距离+1。' },
  '的卢': { cat: 'equip', sub: 'horseP', desc: '+1 坐骑：其他角色计算与你的距离+1。' },
  '爪黄飞电': { cat: 'equip', sub: 'horseP', desc: '+1 坐骑：其他角色计算与你的距离+1。' },
  '骅骝': { cat: 'equip', sub: 'horseP', desc: '+1 坐骑：其他角色计算与你的距离+1。' },
  '赤兔': { cat: 'equip', sub: 'horseM', desc: '-1 坐骑：你计算与其他角色的距离-1。' },
  '大宛': { cat: 'equip', sub: 'horseM', desc: '-1 坐骑：你计算与其他角色的距离-1。' },
  '紫骍': { cat: 'equip', sub: 'horseM', desc: '-1 坐骑：你计算与其他角色的距离-1。' },
};

const WEAPON_RANGE = {
  '诸葛连弩': 1, '雌雄双股剑': 2, '青釭剑': 2, '青龙偃月刀': 3, '丈八蛇矛': 3,
  '贯石斧': 3, '方天画戟': 4, '麒麟弓': 5, '寒冰剑': 2, '古锭刀': 2, '朱雀羽扇': 4,
};

let __cardUid = 1;

/* 由简表生成一张牌实例（第 5 参为属性 fire/thunder，仅属性【杀】使用） */
function makeCard(name, suit, rank, pack, nature) {
  const info = CARD_INFO[name];
  const card = {
    uid: __cardUid++,
    name, suit, rank, pack,
    cat: info.cat,
    nature: nature || 'normal',
    equipSub: info.sub || null,
    range: info.range || null,
  };
  return card;
}

/* 生成完整 160 张军争牌堆（未洗牌） */
function buildDeck() {
  return RAW_DECK.map(d => makeCard(d[0], d[1], d[2], d[3], d[4]));
}

/* 牌的显示名（含花色点数；属性【杀】显示为【火杀】/【雷杀】） */
function cardLabel(c) {
  const nat = c.nature === 'fire' ? '火' : (c.nature === 'thunder' ? '雷' : '');
  return `${SUIT[c.suit].sym}${rankStr(c.rank)}【${nat}${c.name}】`;
}

/* 牌的类别中文名 */
function cardCatName(c) {
  if (c.cat === 'basic') return '基本牌';
  if (c.cat === 'trick') return '锦囊牌';
  if (c.cat === 'delayed') return '延时锦囊';
  if (c.cat === 'equip') {
    if (c.equipSub === 'weapon') return '武器';
    if (c.equipSub === 'armor') return '防具';
    return '坐骑';
  }
  return '卡牌';
}

/* 用于规则面板的牌堆明细（按花色+点数排序） */
function deckTableRows() {
  const suitOrder = ['spade', 'heart', 'club', 'diamond'];
  return buildDeck()
    .slice()
    .sort((a, b) =>
      suitOrder.indexOf(a.suit) - suitOrder.indexOf(b.suit) ||
      a.rank - b.rank ||
      a.name.localeCompare(b.name, 'zh'))
    .map(c => ({
      suit: SUIT[c.suit], rank: rankStr(c.rank), name: c.name,
      pack: c.pack === 'std' ? '标准' : (c.pack === 'ex' ? 'EX' : '军争'),
      cat: cardCatName(c),
    }));
}
