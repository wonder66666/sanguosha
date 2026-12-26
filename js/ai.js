'use strict';
/* =====================================================================
 * AI 对手逻辑（启发式 + 可训练参数）
 * 身份场中 AI 不知晓隐藏身份，仅凭行为推测（G.sus 矩阵）判断敌友；
 * 关键决策概率/阈值集中在 AI.W，可由 TRAIN 训练器自博弈进化调优。
 * ===================================================================== */

const AI = {
  /* 训练可调参数：训练器按胜负以进化策略微调此对象
   * （2026-12 固化：单挑局自博弈 10 轮 × 1000 局训练成果，先手胜率稳定于 55%~60%） */
  W: {
    wuxieSelf: 0.617, wuxieAlly: 0.209, wuxieBenefit: 0.543, wuxieCounter: 0.765, neiWuxieZhu: 0.922,
    saveAlly: 0.541, neiSaveZhu: 0.29,
    aoeFoesMin: 1.536, aoeMargin: 0.8,  /* AOE 门槛：非友数 ≥ min 且 非友-友 ≥ margin */
    duelHandMax: 1,                     /* 决斗目标手牌数上限 */
    duelShaFight: 0.82,                 /* 决斗每轮出杀意愿（可放弃留牌；对手为主公时上浮） */
    guanshiMin: 4.09,                   /* 贯石斧发动最低手牌数 */
    shandianProb: 0.95, jiedaoProb: 0.545,
    zhuqueProb: 0.615,                  /* 朱雀羽扇发动意愿（目标有藤甲时必定发动） */
    zhuPress: 5.58,                     /* 主公压制基础分（先手立威） */
    probe: 2.09,                        /* 对中立目标的试探攻击分 */
    discardDefBoost: 3.67,              /* 血量危急时防御牌保留加成 */
    discardAtkBoost: 0.99,              /* 血量健康时进攻牌保留加成 */
    guicaiProb: 0.87,                   /* 鬼才改判意愿 */
    luoyiProb: 0.3,                     /* 裸衣发动意愿 */
  },
  /* 价值评估：数值越高越重要（用于保留/夺取/弃置决策） */
  cardValue(c, p) {
    let v = 5;
    const hurt = p && p.hp < p.maxHp;
    switch (c.name) {
      case '桃': v = hurt ? 9.5 : 8; break;
      case '闪': v = 7; break;
      case '无懈可击': v = 7.5; break;
      case '杀': v = c.nature === 'normal' ? 6 : 6.5; break;
      case '酒': v = 4; break;
      case '无中生有': v = 7; break;
      case '过河拆桥': v = 5.5; break;
      case '顺手牵羊': v = 5.5; break;
      case '决斗': v = 5; break;
      case '借刀杀人': v = 4; break;
      case '南蛮入侵': case '万箭齐发': v = 6.5; break;
      case '桃园结义': v = 4; break;
      case '五谷丰登': v = 5; break;
      case '火攻': v = 3.5; break;
      case '铁索连环': v = 3; break;
      case '乐不思蜀': v = 7; break;
      case '兵粮寸断': v = 5; break;
      case '闪电': v = 1.5; break;
      default:
        if (c.cat === 'equip') {
          v = c.equipSub === 'weapon' ? 5.5 + (c.range || 1) * 0.4
            : c.equipSub === 'armor' ? 6.5 : 5;
        }
    }
    return v;
  },

  /* ---------------- 出牌阶段 ---------------- */
  /* 主动技决策（制衡/苦肉/青囊/结姻/离间/反间/仁德）：出牌阶段首尾各决策一轮 */
  async useActiveSkills(p) {
    if (stalePlayer(p) || !p.alive || G.over || G.frozen) return;
    let guard = 0;
    while (guard++ < 6) {
      const skills = typeof activeSkillsOf === 'function' ? activeSkillsOf(p) : [];
      if (!skills.length) break;
      let used = false;
      if (skills.includes('制衡') && p.hand.length >= 4 && Math.random() < 0.8)
        used = await doZhiHeng(p) || used;   /* 手牌多时换牌 */
      if (!used && skills.includes('苦肉') && p.hp >= 2 && p.hand.length <= 2 && Math.random() < 0.75)
        used = await doKuRou(p) || used;   /* 体力健康且手牌紧时卖血换牌 */
      if (!used && skills.includes('青囊')) {
        const t = alivePlayers().filter(q => q.hp < q.maxHp && (q === p || isAlly(p, q) || q.hp <= 2))
          .sort((a, b) => (a.hp / a.maxHp) - (b.hp / b.maxHp))[0];
        if (t && (t.hp <= 2 || t === p)) used = await doQingNang(p, t) || used;   /* 优先救残血 */
      }
      if (!used && skills.includes('结姻') && p.hp < p.maxHp) {
        const t = alivePlayers().filter(q => q !== p && genderOf(q) === 'male' && q.hp < q.maxHp && (isAlly(p, q) || q.identity === 'zhu'))[0];
        if (t) used = await doJieYin(p, t) || used;   /* 双方回血 */
      }
      if (!used && skills.includes('反间') && p.hand.length >= 2 && p.hp === p.maxHp) {
        const t = alivePlayers().filter(q => q !== p && !isAlly(p, q))[0];
        if (t) used = await doFanJian(p, t) || used;   /* 满血时的输出技 */
      }
      if (!used && skills.includes('离间')) {
        const males = alivePlayers().filter(q => q !== p && genderOf(q) === 'male' && !isAlly(p, q));
        if (males.length >= 2) used = await doLiJian(p) || used;   /* 两名男性敌手互斗 */
      }
      if (!used && skills.includes('仁德') && p.hp < p.maxHp && p.hand.length >= 3) {
        const t = alivePlayers().filter(q => q !== p && (isAlly(p, q) || q.identity === 'zhu'))[0];
        if (t) used = await doRenDe(p, t) || used;   /* 送牌回血 */
      }
      if (!used && skills.includes('神速') && p.hp >= 2 && Math.random() < 0.35)
        used = await doShenSu(p) || used;   /* 神速选项二：弃次要装备换杀并跳过出牌（askBool 再把关） */
      if (!used && skills.includes('蛊惑') && p.hp < p.maxHp && p.hand.length >= 2 && Math.random() < 0.5) {
        /* 真蛊惑：扣置与声明同名的牌，敢于质疑者失去体力 */
        const c = p.hand.find(x => GUHUO_DECL.includes(x.name) && x.name !== '桃' && playabilityOf(p, x.name).ok);
        if (c) used = await doGuHuoResolve(p, c.uid, c.name) || used;
      }
      if (!used) break;
      await delay(500);
    }
  },

  async playPhase(p) {
    if (stalePlayer(p)) return;
    await delay(600);
    await this.useActiveSkills(p);
    let guard = 0;
    while (p.alive && !G.over && !G.frozen && !stalePlayer(p) && guard++ < 60) {
      const act = this.nextAction(p);
      if (!act) break;
      await this.execAction(p, act);
      await delay(650);
    }
    await this.useActiveSkills(p);   /* 收尾再决策一轮（出牌受伤后的回血等） */
  },

  async execAction(p, act) {
    if (act.kind === 'sheMao') {
      const [c1, c2] = act.cost;
      [c1, c2].forEach(c => { removeCard(p, c); toDiscard(c); });
      const virt = { ...c1, name: '杀', nature: 'normal', cat: 'basic', equipSub: null };
      log(`${pName(p)} 发动【丈八蛇矛】：将两张手牌当【杀】使用。`, 'weapon');
      p.shaUsed++;
      p.shaThisTurn = true;
      await useSha(p, virt, act.targets, { drunk: p.drunk });
      return;
    }
    /* AI 出装备牌必为装备意图：强制按原牌结算，防奇袭转化劫持（用黑装备当拆桥仅限人类操作） */
    await playCard(p, act.card, act.targets || [],
      act.card.cat === 'equip' ? { ...(act.extra || {}), asOverride: null } : (act.extra || {}));
  },

  nextAction(p) {
    const hand = p.hand;
    /* 转化感知查找：会被转化技改为其他牌名的（如奇袭把黑色南蛮转为过河拆桥），
     * 不能按本名分支决策——AOE/全场牌按无目标打出会在单目标结算时 pName(undefined) 崩溃 */
    const find = name => {
      const c = hand.find(x => x.name === name);
      if (!c) return null;
      const as = convertedAs(p, c);
      return (as == null || as === name) ? c : null;
    };
    const W = this.W;
    /* 非"疑似队友"角色（敌 + 中立）：锦囊试探与拉牌差的对象 */
    const notAllies = () => alivePlayers().filter(q => q !== p && !isAlly(p, q));

    /* 1. 无中生有（先补充手牌信息） */
    const wz = find('无中生有');
    if (wz) return { kind: 'play', card: wz, targets: [] };

    /* 2. 拉牌差锦囊：过河拆桥（解除己方判定区威胁优先）→ 顺手牵羊；奇袭（甘宁）：低价值黑牌当拆桥 */
    const pickChaiCard = () => {
      const chai = find('过河拆桥');
      if (chai) return chai;
      if (hasSkill(p, '奇袭')) {
        /* 黑 AOE 牌（南蛮/万箭）被奇袭转化后只能当拆桥结算，纳入候选避免弃置浪费 */
        return hand.find(c => suitColor(c) === 'black' && c.name !== '杀' && c.name !== '无懈可击'
          && c.cat !== 'equip' && (this.cardValue(c, p) <= 3.5 || c.name === '南蛮入侵' || c.name === '万箭齐发')) || null;
      }
      return null;
    };
    const chai = pickChaiCard();
    if (chai) {
      const rescue = alivePlayers().filter(q =>
        (q === p || isAlly(p, q)) && q.judgments.some(j => j.name === '乐不思蜀' || j.name === '兵粮寸断'));
      if (rescue.length) return { kind: 'play', card: chai, targets: [rescue[0]] };
    }
    const shunshou = find('顺手牵羊');
    if (shunshou) {
      const t = notAllies().filter(q => distance(p, q) <= 1 && regionCards(q).length > 0)
        .sort((a, b) => this.regionRichScore(b) - this.regionRichScore(a))[0];
      if (t) return { kind: 'play', card: shunshou, targets: [t] };
    }
    if (chai) {
      const t = notAllies().filter(q => regionCards(q).length > 0)
        .sort((a, b) => this.regionRichScore(b) - this.regionRichScore(a))[0];
      if (t) return { kind: 'play', card: chai, targets: [t] };
    }

    /* 3. 五谷丰登 */
    const wugu = find('五谷丰登');
    if (wugu && G.deck.length + G.discard.length >= alivePlayers().length)
      return { kind: 'play', card: wugu, targets: [] };

    /* 3.5 出杀前先上武器与 -1 坐骑：扩大攻击范围/缩短距离，保证出杀与伤害锦囊时已就位
     * （主公第一轮先手压制同样走此步） */
    for (const c of hand) {
      if (c.cat !== 'equip') continue;
      if (c.equipSub === 'weapon') {
        const cur = p.equips.weapon;
        const better = !cur || c.range > (cur.range || 0) ||
          (c.name === '诸葛连弩' && cur.name !== '诸葛连弩');
        if (better) return { kind: 'play', card: c, targets: [] };
      } else if (c.equipSub === 'horseM' && !p.equips.horseM) {
        return { kind: 'play', card: c, targets: [] };
      }
    }

    /* 4. 伤害锦囊：南蛮/万箭 → 决斗 → 火攻 → 借刀杀人 */
    for (const name of ['南蛮入侵', '万箭齐发']) {
      const c = find(name);
      if (!c) continue;
      const others = othersOf(p);
      const foesN = others.filter(q => !isAlly(p, q)).length;
      const alliesN = others.length - foesN;
      if (foesN >= W.aoeFoesMin && foesN - alliesN >= W.aoeMargin) return { kind: 'play', card: c, targets: [] };
    }
    const duel = find('决斗');
    if (duel && pickShaInHand(p)) {
      const t = notAllies().filter(q => q.hand.length <= W.duelHandMax || q.hp === 1)
        .sort((a, b) => this.shaScore(p, b) - this.shaScore(p, a))[0];
      if (t) return { kind: 'play', card: duel, targets: [t] };
    }
    const huogong = find('火攻');
    if (huogong && p.hand.length >= 2) {
      const t = notAllies().filter(q => q.hand.length > 0)
        .sort((a, b) => a.hand.length - b.hand.length)[0];
      if (t) return { kind: 'play', card: huogong, targets: [t] };
    }
    const jiedao = find('借刀杀人');
    if (jiedao && Math.random() < W.jiedaoProb) {
      const cand = notAllies().filter(a => {
        if (!a.equips.weapon) return false;
        return othersOf(a).some(b => inShaRange(a, b));
      });
      if (cand.length) {
        const a = cand[0];
        /* B 优先选 A 攻击范围内的非友角色，否则选自己（拿武器或让 A 消耗） */
        const victim = othersOf(a).filter(x => !isAlly(p, x)).find(x => inShaRange(a, x)) || p;
        if (victim) return { kind: 'play', card: jiedao, targets: [a, victim] };
      }
    }

    /* 5. 铁索连环（属性伤害铺垫） */
    const tiesuo = find('铁索连环');
    if (tiesuo) {
      const attr = hand.some(c => c.nature && c.nature !== 'normal') ||
        hand.some(c => c.name === '火攻') ||
        (p.equips.weapon && p.equips.weapon.name === '朱雀羽扇');
      const unchained = notAllies().filter(q => !q.chained);
      if (attr && unchained.length >= 2)
        return { kind: 'play', card: tiesuo, targets: unchained.slice(0, 2), extra: { tiesuoMode: 'use' } };
      if (attr && unchained.length === 1 && !p.chained)
        return { kind: 'play', card: tiesuo, targets: [unchained[0]], extra: { tiesuoMode: 'use' } };
      return { kind: 'play', card: tiesuo, targets: [], extra: { tiesuoMode: 'recast' } };
    }

    /* 6. 杀（酒杀 → 杀 → 丈八蛇矛，每回合限一次，响应不受限；龙胆/武圣转化由 pickShaInHand 自动覆盖） */
    const crossbow = p.equips.weapon && p.equips.weapon.name === '诸葛连弩';
    const canSha = crossbow || p.shaUsed < 1 || hasSkill(p, '咆哮');
    const sha = canSha ? pickShaInHand(p) : null;
    const jiu = find('酒');
    const targets = othersOf(p).filter(t => inShaRange(p, t) && !isAlly(p, t))
      .sort((a, b) => this.shaScore(p, b) - this.shaScore(p, a));
    const bestShaT = targets[0];
    if (bestShaT && this.shaScore(p, bestShaT) > 0) {
      if (!p.drunkUsed && jiu && sha && bestShaT.hp === 2)
        return { kind: 'play', card: jiu, targets: [] };   /* 先酒再杀 */
      if (sha) return { kind: 'play', card: sha, targets: [bestShaT] };
    }
    if (!sha && canSha && p.equips.weapon && p.equips.weapon.name === '丈八蛇矛'
      && hand.length >= 2 && bestShaT) {
      const cost = hand.slice().sort((a, b) => this.cardValue(a, p) - this.cardValue(b, p)).slice(0, 2);
      if (cost.every(c => c.cat !== 'equip') && this.shaScore(p, bestShaT) > 0)
        return { kind: 'sheMao', cost, targets: [bestShaT] };
    }

    /* 7. 回复：桃园结义 / 桃 */
    const taoyuan = find('桃园结义');
    if (taoyuan) {
      const alliesHurt = alliesOf(p).concat([p]).filter(q => q.hp < q.maxHp).length;
      const foesHurt = notAllies().filter(q => q.hp < q.maxHp).length;
      if (alliesHurt >= 1 && alliesHurt > foesHurt) return { kind: 'play', card: taoyuan, targets: [] };
    }
    const peach = find('桃');
    if (peach && p.hp < p.maxHp && (p.hp <= 2 || p.hand.length >= 6))
      return { kind: 'play', card: peach, targets: [] };

    /* 9. 延时类锦囊：乐不思蜀 → 兵粮寸断 → 闪电 */
    const le = find('乐不思蜀');
    if (le) {
      const t = notAllies().filter(q => !q.judgments.some(j => j.name === '乐不思蜀'))
        .sort((a, b) => (this.shaScore(p, b) + b.hand.length * 0.5) - (this.shaScore(p, a) + a.hand.length * 0.5))[0];
      if (t && t.hand.length >= 1) return { kind: 'play', card: le, targets: [t] };
    }
    const bing = find('兵粮寸断');
    if (bing) {
      const t = notAllies().filter(q => distance(p, q) <= 1 && !q.judgments.some(j => j.name === '兵粮寸断'))
        .sort((a, b) => b.hand.length - a.hand.length)[0];
      if (t) return { kind: 'play', card: bing, targets: [t] };
    }
    const shandian = find('闪电');
    if (shandian && !p.judgments.some(j => j.name === '闪电') && p.hp >= 3 && Math.random() < W.shandianProb)
      return { kind: 'play', card: shandian, targets: [] };

    /* 10. 出牌阶段即将结束时：上防具与 +1 防御马，先输出后自保 */
    for (const c of hand) {
      if (c.cat !== 'equip' || p.equips[c.equipSub]) continue;
      if (c.equipSub === 'armor' || c.equipSub === 'horseP')
        return { kind: 'play', card: c, targets: [] };
    }

    return null;
  },

  shaScore(p, t) {
    if (t === p || !t.alive) return 0;
    const W = this.W;
    if (G.mode.kind === 'identity' && G.sus.length) {
      const sus = G.sus[p.idx][t.idx];
      if (p.identity === 'zhu') {
        /* 主公压制：对中立者也保留基础分（先手主动立威），嫌疑越高分越高 */
        let s = W.zhuPress + Math.max(0, sus) * 2 + (3 - Math.min(3, t.hp)) * 2 + (t.hp <= 1 ? 12 : 0);
        if (sus <= SUS_FRIEND) s -= 8;    /* 疑似忠臣不动 */
        return s;
      }
      if (!isEnemy(p, t)) {
        if (isAlly(p, t)) return 0;
        /* 中立目标：保留试探性攻击分（观察其反应继续推理身份） */
        return W.probe + Math.max(0, sus) + (t.hp <= 1 ? 8 : 0);
      }
      let s = 10 + (3 - Math.min(3, t.hp)) * 2 + (t.hp <= 1 ? 15 : 0);
      if (p.identity === 'fan') {
        if (t.identity === 'zhu') s += 8;                        /* 主公开置 */
        else if (sus <= SUS_FRIEND) s += 3;                      /* 疑似忠臣（救过主公） */
        else if (sus >= SUS_ENEMY) s -= 3;                       /* 疑似同伙不打 */
      } else if (p.identity === 'zhong') {
        s += Math.max(0, sus) * 1.5;                             /* 嫌疑越高越优先除掉 */
      } else if (p.identity === 'nei') {
        /* 内奸：场况用推测计数，而非真实身份 */
        const fansLeft = alivePlayers().filter(x => x !== p && G.sus[p.idx][x.idx] >= SUS_ENEMY).length;
        const zhongsLeft = alivePlayers().filter(x => x !== p && x.identity !== 'zhu' && G.sus[p.idx][x.idx] <= SUS_FRIEND).length;
        if (fansLeft === 0 && zhongsLeft === 0) s += t.identity === 'zhu' ? 10 : 0;
        else if (fansLeft === 0) s += sus <= SUS_FRIEND ? 8 : (t.identity === 'zhu' ? -6 : 0);
        else if (zhongsLeft === 0) s += Math.max(0, sus) * 1.5 + (t.identity === 'zhu' ? -6 : 0);
        else s += t.identity === 'zhu' ? -8 : 2;
      }
      return s;
    }
    /* 非身份场：阵营公开 */
    if (!isEnemy(p, t)) return 0;
    return 10 + (3 - Math.min(3, t.hp)) * 2 + (t.hp <= 1 ? 15 : 0);
  },

  regionRichScore(q) {
    let s = 0;
    if (q.equips.weapon) s += 3;
    if (q.equips.armor) s += 2.5;
    if (q.equips.horseP || q.equips.horseM) s += 1.5;
    s += Math.min(3, q.hand.length) * 0.5;
    return s;
  },

  /* ---------------- Bridge 决策实现 ---------------- */
  async askBool(p, ctx) {
    const W = this.W;
    switch (ctx.type) {
      case 'bagua': return true;
      case 'dodge': return true;
      case 'guanshifu':
        return !isAlly(p, ctx.target) && p.hand.length >= W.guanshiMin && p.hand.filter(c => c.cat !== 'equip').length >= 2;
      case 'hanbing':
        return ctx.target && !isAlly(p, ctx.target) && ctx.target.hp >= 3;
      case 'zhuque':
        /* 目标有藤甲时普通杀无效——火焰化价值极高必发动；其余按权重 */
        if (ctx.target && hasArmor(ctx.target, '藤甲')) return true;
        return Math.random() < W.zhuqueProb;
      case 'tieji': return true;                     /* 马超铁骑：判定免费尝试禁闪 */
      case 'guicai': return Math.random() < W.guicaiProb;   /* 司马懿鬼才：改判 */
      case 'fankui': return true;                    /* 司马懿反馈：白拿一张牌 */
      case 'ganglie': return true;                   /* 来源手牌 ≥ 2 时才会被询问，弃牌优先于受伤 */
      case 'luoyi': return Math.random() < W.luoyiProb;   /* 许褚裸衣 */
      case 'keji': return p.hand.length > Math.max(0, p.hp) + 1;   /* 溢出较多才跳过弃牌 */
      case 'luoshen': return true;                   /* 甄姬洛神：黑色判定循环 */
      case 'cixiong': return true;                   /* 雌雄双股剑：对异性必发动，白赚摸牌或拆牌 */
      case 'cixiong-drop': return p.hand.length > 2; /* 手牌充裕时弃牌响应，否则让对方摸 */
      case 'yiji': return true;                      /* 遗计：白观两张并任意分配 */
      case 'ganglie': return true;                   /* 刚烈：无成本威胁技，必发动 */
      case 'ganglie-drop': return p.hand.length >= 4 && p.hp > 1;   /* 手牌充裕且非残血才弃两张，否则受 1 点伤害 */
      case 'jianxiong': return true;                 /* 奸雄：白拿造成伤害的牌 */
      case 'hujia': return isAlly(p, ctx.by) && p.hp > 1;   /* 护驾：主公是友方且非残血时代打闪 */
      case 'jijiang': return isAlly(p, ctx.by);      /* 激将：主公是友方时代打杀 */
      case 'hujia-self': return true;                /* AI 主公护驾：请求魏势力代打（成员仍有拒绝权） */
      case 'jijiang-self': return true;              /* AI 主公激将：请求蜀势力代打 */
      case 'yaowu': return p.hp <= 2 && p.hp < p.maxHp;   /* 耀武：残血时选回血，否则摸牌 */
      case 'wangzun': return true;                   /* 妄尊：白摸一张 */
      case 'tuxi': return p.hand.length <= 2 || alivePlayers().some(q => q !== p && !isAlly(p, q) && q.hand.length >= 3);   /* 突袭：拆敌牌差 */
      case 'liuli': return p.hand.length >= 2 && !isAlly(p, ctx.user);   /* 流离：有牌可弃且非友方杀才转移 */
      case 'biyue': return true;                     /* 闭月：白摸一张 */
      case 'tianxiang':
        /* 天香：非友方造成的大伤害或残血时转移给他人（对方摸一张牌可接受），需有红桃/红颜黑桃手牌 */
        return !!ctx.source && !isAlly(p, ctx.source) && (p.hp <= 1 || ctx.amount >= 2)
          && p.hand.some(c => c.suit === 'heart' || c.suit === 'spade');
      case 'leiji':
        /* 雷击：免费判定，体力健康或场上有残血时发动 */
        return p.hp >= 2 || alivePlayers().some(q => q !== p && q.hp < q.maxHp);
      case 'guidao':
        /* 鬼道：有黑色手牌时适度改判（闪电/乐不思蜀等关键判定改向有利） */
        return Math.random() < 0.6;
      case 'jushou':
        /* 据守：体力健康且手牌紧时摸三张换跳过一回合 */
        return p.hp >= 2 && p.hand.length <= 2;
      case 'shensu-draw':
        /* 神速选项一：手牌充裕时跳摸牌换杀 */
        return p.hand.length >= 3;
      case 'shensu-discard':
        /* 神速选项二：体力健康才弃装备换杀（具体弃哪张由区域选牌决策） */
        return p.hp >= 2;
      case 'guhuo-query': {
        /* 质疑：声明高价值牌（桃/无中生有）时适度质疑；残血不冒险 */
        if (p.hp <= 1) return false;
        if (ctx.declared === '桃' || ctx.declared === '无中生有') return Math.random() < 0.4;
        return Math.random() < 0.2;
      }
      default: return false;
    }
  },

  async askSave(p, target, opts) {
    if (p === target) return opts.peach ? 'peach' : (opts.jiu ? 'jiu' : null);
    const W = this.W;
    const ally = isAlly(p, target);
    if (!ally) {
      if (G.mode.kind === 'identity') {
        /* 主公开置：忠臣必救主公；内奸前期拿主公当盾 */
        if (p.identity === 'zhong' && target.identity === 'zhu') return opts.peach ? 'peach' : null;
        if (p.identity === 'nei' && target.identity === 'zhu' && Math.random() < W.neiSaveZhu)
          return opts.peach ? 'peach' : null;
        /* 推测友意深的疑似队友濒死：适度救援 */
        if (G.sus.length && G.sus[p.idx][target.idx] <= SUS_FRIEND && Math.random() < W.saveAlly * 0.6)
          return opts.peach ? 'peach' : null;
      }
      return null;
    }
    if (Math.random() < W.saveAlly) return opts.peach ? 'peach' : null;
    return null;
  },

  async askWuxie(p, ctx) {
    const wuxie = p.hand.find(c => c.name === '无懈可击');
    if (!wuxie) return null;
    const W = this.W;
    const tn = ctx.trickName || ctx.trick.name;   /* 转化技后的显示名（奇袭黑牌当拆桥），反抵时回退实体牌名 */
    const harmful = ['乐不思蜀', '兵粮寸断', '闪电', '过河拆桥', '顺手牵羊', '决斗', '借刀杀人', '南蛮入侵', '万箭齐发', '火攻'].includes(tn);

    if (ctx.countering || tn === '无懈可击') {
      /* 反抵：之前的【无懈可击】保护了某人 */
      if (ctx.target && (ctx.target === p || isAlly(p, ctx.target)) && Math.random() < W.wuxieCounter) return wuxie;
      return null;
    }
    if (!ctx.target) return null;

    if (tn === '无中生有' || tn === '五谷丰登') {
      if (!isAlly(p, ctx.target) && Math.random() < W.wuxieBenefit) return wuxie;
      return null;
    }
    if (!harmful) return null;

    if (ctx.target === p && Math.random() < W.wuxieSelf) return wuxie;
    if (isAlly(p, ctx.target) && Math.random() < W.wuxieAlly) return wuxie;
    /* 身份场：推测友意深的疑似队友也帮挡 */
    if (G.mode.kind === 'identity' && G.sus.length && G.sus[p.idx][ctx.target.idx] <= SUS_FRIEND
      && Math.random() < W.wuxieAlly * 0.7) return wuxie;
    if (G.mode.kind === 'identity' && p.identity === 'nei' && ctx.target.identity === 'zhu' && Math.random() < W.neiWuxieZhu) return wuxie;
    return null;
  },

  async askPlayOutSha(p, ctx) {
    const W = this.W;
    const sha = pickShaInHand(p);
    if (!sha) return false;
    if (ctx.type === 'jiedao') return !isAlly(p, ctx.target);
    if (ctx.type === 'duel') {
      /* 决斗不强制出杀：按权重权衡是否继续（放弃则受 1 点伤害，保留手牌） */
      if (isAlly(p, ctx.other) && ctx.other.identity !== 'zhu') return false;
      const w = Math.min(1, W.duelShaFight + (ctx.other.identity === 'zhu' ? 0.2 : 0));
      return Math.random() < w;
    }
    if (ctx.type === 'aoe') return true;
    return true;
  },

  async askShaFollow(p, ctx) {
    return !!pickShaInHand(p) && !isAlly(p, ctx.target);
  },

  async chooseHandCard(p, ctx) {
    if (ctx.type === 'guicai-pick') {
      /* 鬼才改判：选价值最低的手牌 */
      return p.hand.slice().sort((a, b) => this.cardValue(a, p) - this.cardValue(b, p))[0] || null;
    }
    if (ctx.type === 'cixiong-discard') {
      /* 雌雄双股剑：弃价值最低的手牌 */
      return p.hand.slice().sort((a, b) => this.cardValue(a, p) - this.cardValue(b, p))[0] || null;
    }
    if (ctx.type === 'huogong-show') {
      /* 展示价值最低的手牌 */
      return p.hand.slice().sort((a, b) => this.cardValue(a, p) - this.cardValue(b, p))[0] || null;
    }
    if (ctx.type === 'huogong-discard') {
      return ctx.matches.slice().sort((a, b) => this.cardValue(a, p) - this.cardValue(b, p))[0] || null;
    }
    if (ctx.type === 'qingnang-cost') {
      /* 青囊：弃价值最低的手牌 */
      return p.hand.slice().sort((a, b) => this.cardValue(a, p) - this.cardValue(b, p))[0] || null;
    }
    if (ctx.type === 'fanjian-give') {
      /* 反间：优先给与对方所选花色不同的牌（造成伤害），否则给价值最低 */
      const diff = ctx.suit ? p.hand.filter(c => c.suit !== ctx.suit) : [];
      const pool = diff.length ? diff : p.hand;
      return pool.slice().sort((a, b) => this.cardValue(a, p) - this.cardValue(b, p))[0] || null;
    }
    if (ctx.type === 'tianxiang-pick' || ctx.type === 'guidao-pick' || ctx.type === 'guhuo-pick') {
      /* 天香弃牌/鬼道改判/蛊惑扣牌：候选中选价值最低（蛊惑避开桃） */
      const pool = (ctx.matches || []).slice();
      const avoid = pool.filter(c => c.name !== '桃');
      return (avoid.length ? avoid : pool).sort((a, b) => this.cardValue(a, p) - this.cardValue(b, p))[0] || null;
    }
    return null;
  },

  keepBonus(c, p) {
    const W = this.W;
    const hpLow = p && p.hp <= 2;
    /* 血量危急：死保防御牌（桃 / 闪） */
    if (c.name === '桃') return hpLow ? 3 + W.discardDefBoost : 3;
    if (c.name === '闪') return hpLow ? W.discardDefBoost : 2.5;
    if (c.name === '无懈可击') return 2;
    /* 血量健康：适当保留进攻牌追求下轮爆发 */
    if (!hpLow && (c.name === '杀' || c.name === '酒' || c.name === '决斗'
      || c.name === '南蛮入侵' || c.name === '万箭齐发'))
      return W.discardAtkBoost;
    return 0;
  },

  async chooseHandCards(p, ctx) {
    const keepSorted = () => p.hand.slice()
      .sort((a, b) => (this.cardValue(a, p) + this.keepBonus(a, p)) - (this.cardValue(b, p) + this.keepBonus(b, p)));
    if (ctx.type === 'zhiheng') {
      /* 制衡：手牌 ≥ 4 时弃至剩 3 张（弃保留价值最低者）；否则不发动 */
      if (p.hand.length < 4) return null;
      return keepSorted().slice(0, p.hand.length - 3);
    }
    if (ctx.type === 'rende-give') {
      /* 仁德：给出至多 2 张低价值非防御牌（触发回血） */
      return keepSorted().slice(0, Math.min(2, p.hand.length));
    }
    const n = ctx.need || 1;
    /* 弃"保留价值"最低的牌：cardValue + keepBonus（危急时防御牌权重陡增） */
    return keepSorted().slice(0, n);
  },

  async chooseCardsFromRegions(p, ctx) {
    const owner = ctx.owner || p;
    const list = [];
    for (const z of ctx.zones) {
      if (z === 'hand') owner.hand.forEach(c => list.push(c));
      else if (z === 'weapon' && owner.equips.weapon && !(ctx.exclude || []).includes(owner.equips.weapon)) list.push(owner.equips.weapon);
      else if (z === 'armor' && owner.equips.armor) list.push(owner.equips.armor);
      else if (z === 'horses') {
        if (owner.equips.horseP) list.push(owner.equips.horseP);
        if (owner.equips.horseM) list.push(owner.equips.horseM);
      } else if (z === 'judge') owner.judgments.forEach(c => list.push(c));
    }
    if (!list.length) return [];
    const score = c => {
      /* 己方判定区的负面锦囊价值极高（应尽快解除） */
      if (ctx.zones.includes('judge') && owner.judgments.includes(c)) {
        if (c.name === '乐不思蜀' || c.name === '兵粮寸断') return 10;
        if (c.name === '闪电') return isAlly(p, owner) ? 10 : 1;
      }
      if (owner !== p) {
        if (c.equipSub === 'weapon') return 8;
        if (c.equipSub === 'armor') return 7.5;
        if (c.equipSub === 'horseP' || c.equipSub === 'horseM') return 6;
        return this.cardValue(c, owner) * 0.7 + 1;
      }
      /* 弃自己的牌：选价值最低 */
      if (c.cat === 'equip') return 2;
      return this.cardValue(c, p);
    };
    return list.slice().sort((a, b) => score(a) - score(b)).slice(0, ctx.need || 1);
  },

  /* 通用目标代答：multi 为正整数时返回数组，否则返回单个玩家或 null */
  async chooseTarget(p, ctx) {
    const cands = (ctx.candidates || []).slice().filter(q => q.alive);
    if (!cands.length) return ctx.multi ? [] : null;
    if (ctx.multi) {
      /* 突袭等多选：手牌最多的优先 */
      return cands.sort((a, b) => b.hand.length - a.hand.length).slice(0, ctx.multi);
    }
    if (ctx.type === 'yiji') {
      /* 遗计：优先交给主公/疑似队友，无人可选则自己保留 */
      const allies = cands.filter(q => q !== p && q.identity === 'zhu');
      return allies.length ? allies[0] : null;
    }
    if (ctx.type === 'qingnang-target') {
      /* 青囊：优先残血的自己/友方 */
      const pool = cands.filter(q => q === p || isAlly(p, q) || q.hp <= 2);
      return (pool.length ? pool : cands).sort((a, b) => (a === p ? 9 : a.hp) - (b === p ? 9 : b.hp))[0];
    }
    if (ctx.type === 'tianxiang-to') {
      /* 天香：优先体力充裕的友方代伤（其摸一张牌），否则转给伤害来源以外的角色 */
      const friend = cands.filter(q => isAlly(p, q) && q.hp >= 2).sort((a, b) => b.hp - a.hp)[0];
      if (friend) return friend;
      return cands.filter(q => q !== ctx.source)[0] || cands[0];
    }
    if (ctx.type === 'fanjian-target' || ctx.type === 'lijian-a' || ctx.type === 'lijian-b' || ctx.type === 'liuli-target') {
      /* 输出/转移类：优先非友方 */
      const foe = cands.filter(q => !isAlly(p, q))[0];
      return foe || cands[0];
    }
    if (ctx.type === 'rende-target' || ctx.type === 'jieyin-target') {
      /* 送牌/结姻：优先主公与疑似队友 */
      const ally = cands.filter(q => isAlly(p, q) || q.identity === 'zhu')[0];
      return ally || cands[0];
    }
    return cands[0];
  },

  /* 观星：按价值重排，价值高的置顶先摸、差的置底（top 数组末位最先摸，故反序） */
  async askGuanXing(p, cards) {
    const sorted = cards.slice().sort((a, b) => this.cardValue(b, p) - this.cardValue(a, p));
    const topCount = Math.max(1, Math.ceil(cards.length / 2));
    return { top: sorted.slice(0, topCount).reverse(), bottom: sorted.slice(topCount) };
  },

  /* 反间：被反间方猜花色（按常见分布加权随机） */
  async askPickSuit(p, ctx) {
    const r = Math.random();
    if (r < 0.32) return 'spade';
    if (r < 0.58) return 'club';
    if (r < 0.82) return 'heart';
    return 'diamond';
  },

  async chooseFromPool(p, ctx) {
    const hurt = p.hp < p.maxHp;
    return ctx.pool.slice().sort((a, b) => this.cardValue(b, p) - this.cardValue(a, p))[0] || null;
  },
};
