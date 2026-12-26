/* ==================== 武将系统：标准包 27 名（2013 新标准版口径）+ 神话再临·风 8 名 ====================
 * 名单：魏 9 / 蜀 9 / 吴 10 / 群 7（风包并入各势力：夏侯渊/曹仁/黄忠/魏延/小乔/周泰/张角/于吉）。
 * 技能文本已逐条对照官网资料站（sanguosha.cn 武将详情页）核对；
 * 华雄「耀武」官网页面文本不全，按官方完整规则补全红色/非红色两分支。
 * ready = 进入开局选将池（标准包 27 名 + 风包 8 名全部可选）。
 * pack: 'wind' = 神话再临・风包（图鉴/选将按包分组展示，kingdom 保持原势力归属）。
 * 立绘 assets/heroes/<id>.jpg 为经典形象原画（游卡官方，取自 BWIKI 武将原画库）。 */

const HEROES = [
  /* ---------- 魏 7 ---------- */
  { id: 'caocao', name: '曹操', title: '魏武帝', kingdom: 'wei', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '奸雄', desc: '当你受到伤害后，你可以获得造成此伤害的牌。' },
      { name: '护驾', desc: '主公技，当你需要使用或打出【闪】时，你可以令其他魏势力角色选择是否打出一张【闪】（视为由你使用或打出）。' },
    ] },
  { id: 'simayi', name: '司马懿', title: '狼顾之鬼', kingdom: 'wei', gender: 'male', hp: 3, ready: true,
    skills: [
      { name: '反馈', desc: '当你受到伤害后，你可以获得伤害来源的一张牌。' },
      { name: '鬼才', desc: '当一名角色的判定牌生效前，你可以打出一张手牌代替之。' },
    ] },
  { id: 'xiahoudun', name: '夏侯惇', title: '独眼的罗刹', kingdom: 'wei', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '刚烈', desc: '当你受到伤害后，你可以进行判定，若结果不为红桃，则伤害来源选择一项：1.弃置两张手牌；2.受到你造成的1点伤害。' },
    ] },
  { id: 'zhangliao', name: '张辽', title: '前将军', kingdom: 'wei', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '突袭', desc: '摸牌阶段，你可以放弃摸牌，改为获得至多两名其他角色的各一张手牌。' },
    ] },
  { id: 'xuchu', name: '许褚', title: '虎痴', kingdom: 'wei', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '裸衣', desc: '摸牌阶段，你可以少摸一张牌，然后本回合你使用【杀】或【决斗】造成伤害时，此伤害+1。' },
    ] },
  { id: 'guojia', name: '郭嘉', title: '早终的先知', kingdom: 'wei', gender: 'male', hp: 3, ready: true,
    skills: [
      { name: '天妒', desc: '当你的判定牌生效后，你可以获得此牌。' },
      { name: '遗计', desc: '当你受到1点伤害后，你可以观看牌堆顶的两张牌，然后将这些牌交给任意角色。' },
    ] },
  { id: 'zhenji', name: '甄姬', title: '薄幸的美人', kingdom: 'wei', gender: 'female', hp: 3, ready: true,
    skills: [
      { name: '洛神', desc: '准备阶段，你可以进行判定，当黑色判定牌生效后，你获得之。若结果为黑色，你可以重复此流程。' },
      { name: '倾国', desc: '你可以将一张黑色手牌当【闪】使用或打出。' },
    ] },

  /* ---------- 魏（风包并入）：夏侯渊 / 曹仁 ---------- */
  { id: 'xiayhouyuan', name: '夏侯渊', title: '疾行的猎豹', kingdom: 'wei', pack: 'wind', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '神速', desc: '你可以选择一至两项：1. 跳过此回合的摸牌阶段；2. 弃置一张装备区里的牌并跳过此回合的出牌阶段。你每以此法跳过一个阶段，视为使用一张无距离限制的【杀】（不计入次数限制，每项每回合限一次）。' },
    ] },
  { id: 'caoren', name: '曹仁', title: '大将军', kingdom: 'wei', pack: 'wind', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '据守', desc: '回合结束阶段开始时，你可以摸三张牌，然后翻面（翻面的角色跳过其下一个回合）。' },
    ] },

  /* ---------- 蜀 7 ---------- */
  { id: 'liubei', name: '刘备', title: '乱世的枭雄', kingdom: 'shu', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '仁德', desc: '出牌阶段，你可以将任意张手牌交给其他角色，然后若你于此阶段内给出第二张“仁德”牌时，你回复1点体力。' },
      { name: '激将', desc: '主公技，当你需要使用或打出【杀】时，你可以令其他蜀势力角色选择是否打出一张【杀】（视为由你使用或打出）。' },
    ] },
  { id: 'guanyu', name: '关羽', title: '美髯公', kingdom: 'shu', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '武圣', desc: '你可以将一张红色牌（装备牌除外）当【杀】使用或打出。' },
    ] },
  { id: 'zhangfei', name: '张飞', title: '万夫不当', kingdom: 'shu', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '咆哮', desc: '锁定技，你使用【杀】无次数限制。' },
    ] },
  { id: 'zhugeliang', name: '诸葛亮', title: '迟暮的丞相', kingdom: 'shu', gender: 'male', hp: 3, ready: true,
    skills: [
      { name: '观星', desc: '准备阶段，你可以观看牌堆顶的X张牌（X为全场角色数且最多为5），然后将其中任意数量的牌置于牌堆顶，将其余的牌置于牌堆底。' },
      { name: '空城', desc: '锁定技，若你没有手牌，则你不能被选择为【杀】或【决斗】的目标。' },
    ] },
  { id: 'zhaoyun', name: '赵云', title: '少年将军', kingdom: 'shu', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '龙胆', desc: '你可以将一张【杀】当【闪】、【闪】当【杀】使用或打出。' },
    ] },
  { id: 'machao', name: '马超', title: '一骑当千', kingdom: 'shu', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '马术', desc: '锁定技，你计算与其他角色的距离-1。' },
      { name: '铁骑', desc: '当你使用【杀】指定一个目标后，你可以进行判定，若结果为红色，该角色不能使用【闪】响应此【杀】。' },
    ] },
  { id: 'huangyueying', name: '黄月英', title: '归隐的杰女', kingdom: 'shu', gender: 'female', hp: 3, ready: true,
    skills: [
      { name: '集智', desc: '当你使用一张普通锦囊牌时，你可以摸一张牌。' },
      { name: '奇才', desc: '锁定技，你使用锦囊牌无距离限制。' },
    ] },

  /* ---------- 蜀（风包并入）：黄忠 / 魏延 ---------- */
  { id: 'huangzhong', name: '黄忠', title: '老当益壮', kingdom: 'shu', pack: 'wind', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '烈弓', desc: '锁定技，当你使用【杀】指定一个目标后，若其手牌数不小于你的体力值，或其手牌数不大于你的攻击范围，此【杀】不可被【闪】响应。' },
    ] },
  { id: 'weiyan', name: '魏延', title: '嗜血的独狼', kingdom: 'shu', pack: 'wind', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '狂骨', desc: '锁定技，当你对距离 1 以内的一名角色造成伤害后，你回复 1 点体力。' },
    ] },

  /* ---------- 吴 8 ---------- */
  { id: 'sunquan', name: '孙权', title: '年轻的贤君', kingdom: 'wu', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '制衡', desc: '出牌阶段限一次，你可以弃置任意张牌，然后摸等量的牌。' },
      { name: '救援', desc: '主公技，锁定技，其他吴势力角色对你使用【桃】回复的体力+1。' },
    ] },
  { id: 'ganning', name: '甘宁', title: '锦帆游侠', kingdom: 'wu', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '奇袭', desc: '你可以将一张黑色牌当【过河拆桥】使用。' },
    ] },
  { id: 'lvmeng', name: '吕蒙', title: '白衣渡江', kingdom: 'wu', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '克己', desc: '若你未于出牌阶段内使用或打出过【杀】，则你可以跳过弃牌阶段。' },
    ] },
  { id: 'huanggai', name: '黄盖', title: '轻身为国', kingdom: 'wu', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '苦肉', desc: '出牌阶段，你可以失去1点体力，然后摸两张牌。' },
    ] },
  { id: 'zhouyu', name: '周瑜', title: '大都督', kingdom: 'wu', gender: 'male', hp: 3, ready: true,
    skills: [
      { name: '英姿', desc: '摸牌阶段，你可以多摸一张牌。' },
      { name: '反间', desc: '出牌阶段限一次，你可以令一名其他角色选择一种花色，然后该角色获得你的一张手牌并展示之，若此牌的花色与其所选的花色不同，则你对其造成1点伤害。' },
    ] },
  { id: 'daqiao', name: '大乔', title: '国色天香', kingdom: 'wu', gender: 'female', hp: 3, ready: true,
    skills: [
      { name: '国色', desc: '你可以将一张方块牌当【乐不思蜀】使用。' },
      { name: '流离', desc: '当你成为【杀】的目标时，你可以弃置一张牌并选择你攻击范围内的一名其他角色（不能是此【杀】的使用者），然后将此【杀】转移给该角色。' },
    ] },
  { id: 'luxun', name: '陆逊', title: '儒生雄才', kingdom: 'wu', gender: 'male', hp: 3, ready: true,
    skills: [
      { name: '谦逊', desc: '锁定技，你不能被选择为【顺手牵羊】和【乐不思蜀】的目标。' },
      { name: '连营', desc: '当你失去最后的手牌时，你可以摸一张牌。' },
    ] },
  { id: 'sunshangxiang', name: '孙尚香', title: '弓腰姬', kingdom: 'wu', gender: 'female', hp: 3, ready: true,
    skills: [
      { name: '枭姬', desc: '当你失去装备区里的一张牌时，你可以摸两张牌。' },
      { name: '结姻', desc: '出牌阶段限一次，你可以弃置两张手牌并选择一名已受伤的男性角色，然后你与其各回复1点体力。' },
    ] },

  /* ---------- 吴（风包并入）：小乔 / 周泰 ---------- */
  { id: 'xiaoqiao', name: '小乔', title: '矫情之花', kingdom: 'wu', pack: 'wind', gender: 'female', hp: 3, ready: true,
    skills: [
      { name: '天香', desc: '当你受到伤害时，你可以弃置一张红桃手牌，将此伤害转移给一名其他角色，然后该角色摸一张牌。' },
      { name: '红颜', desc: '锁定技，你的黑桃手牌均视为红桃牌。' },
    ] },
  { id: 'zhoutai', name: '周泰', title: '历战之躯', kingdom: 'wu', pack: 'wind', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '不屈', desc: '锁定技，当你进入濒死状态时，你亮出牌堆顶的一张牌，若此牌点数与你武将牌上的“不屈”牌点数均不同，你将体力回复至 1 点并脱离濒死状态；否则你继续处于濒死状态。' },
    ] },

  /* ---------- 群 5 ---------- */
  { id: 'huatuo', name: '华佗', title: '神医', kingdom: 'qun', gender: 'male', hp: 3, ready: true,
    skills: [
      { name: '急救', desc: '你的回合外，你可以将一张红色牌当【桃】使用。' },
      { name: '青囊', desc: '出牌阶段限一次，你可以弃置一张手牌，然后令一名已受伤的角色回复1点体力。' },
    ] },
  { id: 'lvbu', name: '吕布', title: '武的化身', kingdom: 'qun', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '无双', desc: '锁定技，你使用的【杀】需两张【闪】才能抵消；与你进行【决斗】的角色每次需打出两张【杀】。' },
    ] },
  { id: 'diaochan', name: '貂蝉', title: '绝世的舞姬', kingdom: 'qun', gender: 'female', hp: 3, ready: true,
    skills: [
      { name: '闭月', desc: '结束阶段，你可以摸一张牌。' },
      { name: '离间', desc: '出牌阶段限一次，你可以弃置一张牌并选择两名其他男性角色，然后令其中一名男性角色视为对另一名男性角色使用一张【决斗】。' },
    ] },
  { id: 'yuanshu', name: '袁术', title: '野心渐增', kingdom: 'qun', gender: 'male', hp: 4, ready: true,
    skills: [
      { name: '妄尊', desc: '主公的准备阶段，你可以摸一张牌。若如此做，本回合主公的手牌上限-1。' },
      { name: '同疾', desc: '锁定技，若你的手牌数大于你的体力值，则攻击范围内含有你的角色使用的【杀】，不能选择除你以外的角色为目标。' },
    ] },
  { id: 'huaxiong', name: '华雄', title: '飞扬跋扈', kingdom: 'qun', gender: 'male', hp: 6, ready: true,
    skills: [
      { name: '耀武', desc: '锁定技，当你受到【杀】造成的伤害时，若此【杀】为红色，伤害来源须选择一项：回复1点体力，或摸一张牌；否则你摸一张牌。' },
    ] },

  /* ---------- 群（风包并入）：张角 / 于吉 ---------- */
  { id: 'zhangjiao', name: '张角', title: '天公将军', kingdom: 'qun', pack: 'wind', gender: 'male', hp: 3, ready: true,
    skills: [
      { name: '雷击', desc: '当你使用或打出【闪】时，你可以令一名其他角色进行判定，若结果为黑桃，你对其造成 2 点雷电伤害；若结果为红桃，其回复 1 点体力。' },
      { name: '鬼道', desc: '一名角色的判定牌生效前，你可以用黑色牌替换之' },
    ] },
  { id: 'yuji', name: '于吉', title: '太平教主', kingdom: 'qun', pack: 'wind', gender: 'male', hp: 3, ready: true,
    skills: [
      { name: '蛊惑', desc: '出牌阶段，你可以扣置一张手牌，声明并视为使用一张基本牌或普通锦囊牌，然后其他角色依次选择是否质疑：无人质疑则按你所述生效；有人质疑则开扣置牌——若与所声明牌名相同，质疑者各失去 1 点体力，此牌生效；若不同，质疑者各摸一张牌，此牌作废。' },
    ] },
];

function heroById(id) {
  return HEROES.find(h => h.id === id) || null;
}
function heroOf(p) {
  return p && p.heroId ? heroById(p.heroId) : null;
}
function hasSkill(p, skillName) {
  const h = heroOf(p);
  return !!(h && h.skills.some(s => s.name === skillName));
}
function kingdomOf(p) {
  const h = heroOf(p);
  return h ? h.kingdom : null;
}
function genderOf(p) {
  const h = heroOf(p);
  return h ? h.gender : null;
}
/* 以武将名称呼：有武将时返回武将名，无则退回原称呼 */
function heroName(p) {
  const h = heroOf(p);
  return h ? h.name : null;
}
