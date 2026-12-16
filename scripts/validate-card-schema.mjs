/**
 * Validates the 3-bucket card schema (ADR-0009) and character metadata in game/cards.js.
 */

export const ALLOWED_CARD_TOP_KEYS = new Set([
  'allowsExtraFuhaSpend',
  'alwaysMiss',
  'arm',
  'boost',
  'boostText',
  'canInitiateFaceUp',
  'copies',
  'critical',
  'criticalText',
  'exBonusPow',
  'exExtraGaugeCost',
  'forceCost',
  'freeIfEmptyHand',
  'fuha',
  'gaugeCost',
  'grd',
  'guardEqualsHandSize',
  'hooks',
  'isAstral',
  'keepsEddieOnCleanup',
  'key',
  'name',
  'neverLeavesPlay',
  'noHitWithoutContinuousBoost',
  'notes',
  'owner',
  'pow',
  'range',
  'rangeIncludeIfSideSwapped',
  'sealAfterUse',
  'spd',
  'spdPerGaugeCard',
  'text',
  'type',
]);

export const ALLOWED_CARD_HOOK_KEYS = new Set([
  'after',
  'afterInteractiveMove',
  'afterLoseAllArmor',
  'afterSelfMove',
  'afterStunCheck',
  'armBonusIfDefending',
  'before',
  'beforeInteractiveMove',
  'beforeOptionalForceSpendForPow',
  'beforeOptionalKunaiSpend',
  'blocksOpponentPassThrough',
  'bonusIfSideSwapped',
  'doublePositivePowBonuses',
  'dynamicRangeMaxBonus',
  'fromChargedCardStatMods',
  'goesToGaugeEvenOnMiss',
  'hit',
  'hitImmuneToFasterAttacks',
  'hitOptionalKunaiSpend',
  'ignoreArmor',
  'ignoreGuard',
  'interactiveAfter',
  'interactiveHit',
  'liveRangePowBonus',
  'liveStatMods',
  'moveForceDirection',
  'moveMax',
  'moveMin',
  'movementImmune',
  'onWasHitAtRange1',
  'optionalForceSpendForPow',
  'optionalGaugeSpend',
  'optionalRetreat',
  'powAndGuardBonusIfOppMoved',
  'powBonusIfInitiating',
  'powBonusIfOwnContinuousBoost',
  'rangeImmuneRanges',
  'rangeMaxBonusIfInitiating',
  'selfArmorZero',
  'selfBoostAndSustainAfterHit',
  'spdBonusIfDefending',
  'spdBonusIfInitiating',
  'spdBonusPerRangeAtSetTime',
  'statModsVsOpponentAttack',
  'stunImmune',
  'thenPush',
]);

export const ALLOWED_CARD_CRITICAL_KEYS = new Set([
  'after',
  'before',
  'hit',
  'ignoreArmor',
  'ignoreGuard',
  'immuneToMinRangeAtLeast',
  'inlineEffect',
  'rangeImmuneRanges',
  'rangeMaxBonus',
  'statMods',
  'stunImmune',
]);

export const ALLOWED_BOOST_KEYS = new Set([
  'advantageIfOpponentStunnedThisStrike',
  'afterArrange',
  'afterLoseAllArmor',
  'blocksOpponentPassThrough',
  'bonusAction',
  'cancelable',
  'choice',
  'conditionalAttackBuff',
  'conditionalMayTriggerStrike',
  'conditionalTriggersStrikeIfCharged',
  'continuous',
  'defenderStatMods',
  'discardsAllContinuousBoosts',
  'discardsAnyContinuousBoost',
  'discardsOppBoost',
  'doublePositivePowBonuses',
  'drawIfOpponentStunnedThisStrike',
  'drawOnPassThrough',
  'expireToGaugeAfterTurns',
  'expireToGaugeAtStartOfNextTurn',
  'force',
  'forcesFreeCritical',
  'forcesOpponentWildSwingOnInitiate',
  'gaugeBattery',
  'grantsBeforeAdvance',
  'grantsBeforeCloseWithBonus',
  'grantsBeforeRetreat',
  'grantsAnotherTurn',
  'grantsBurstAction',
  'grantsNormalsBeforeAdvance',
  'ignoreArmor',
  'ignoreGuard',
  'initiatorStatMods',
  'liveStatModsVsOpponentAttack',
  'mayTriggerStrike',
  'moveSpec',
  'movementImmune',
  'nowClose',
  'nowDraw',
  'onCleanupIfWasHit',
  'onEndOfStrike',
  'onEndOfStrikeMaxRange',
  'onHit',
  'onWasHitAtRange1',
  'opponentCannotMove',
  'opponentPowMod',
  'optionalForceSpend',
  'optionalForceSpendForPowOnHit',
  'powPerGaugeCardMax',
  'rangeImmuneRanges',
  'rangeMaxBonus',
  'resolve',
  'sealAfterUse',
  'spdBonusIfBonusPowAtLeast',
  'statMods',
  'stunImmune',
  'sustainIfNoNormalUsed',
  'sustainIfNotStunned',
  'sustainIfNotStunnedCost',
  'sustainOnHitGaugeCost',
  'toFuhaInstead',
  'toGaugeAfterStrike',
  'toGaugeIfHitThisStrike',
  'toGaugeIfWasHitThisStrike',
  'toGaugeInstead',
  'triggersStrike',
  'wallJumpEdgeBonus',
]);

export const ALLOWED_FUHA_KEYS = new Set([
  'statMods',
  'rangeMaxBonus',
  'ignoreArmor',
  'after',
]);

export const ALLOWED_CHAR_KEYS = new Set([
  'action', 'actionForceCost', 'actionStrikeHitHook', 'actionStrikePowBonus',
  'attackAfterHook', 'attackBeforeHook', 'attackHitHook', 'attackRangeBonus',
  'attackStatMods', 'blurb', 'canExceedAction', 'canGoFaceUp', 'cardCleanupFor',
  'changeCardsForceBonus', 'chargedStatBonus', 'edgePushLifeLoss', 'exceedCost',
  'exceedIsPenalty', 'exceedText', 'exceededSideSwapHit',
  'extraCriticalStatsIfOpponentAtRange1', 'faceUpStatBonus', 'freeCriticalMinRange',
  'freePassThroughMove', 'gaugeCostsFree', 'gaugeIsBoostArmory',
  'grantsMutualCriticalPow', 'hasChargeZone', 'hasFuha', 'hasKunai', 'innateText',
  'invalidStrikeCard', 'isCustom', 'isStreetFighter', 'key', 'lowHandThreshold',
  'maxHandSize', 'maxKunai', 'mayRetreatAfterBoost', 'mayStrikeAfterChangeCards',
  'mayStrikeAfterContinuousBoost', 'mayStrikeOnMovePassThrough', 'multiCancelBurst',
  'name', 'normals', 'normalsAfterHook', 'normalsHitHook', 'normalsRangeBonus',
  'normalsRangeMinBonus', 'normalsStatMods', 'onAfterStrike', 'onCancel',
  'onEndOfTurnDraw', 'onExceed', 'onPassThroughOpponent', 'onReshuffle',
  'onStartingHand', 'onStrikeCleanup', 'onWasHitAtRange1',
  'optionalExceedLifeThreshold', 'overdrive', 'overdrivePreference', 'persona',
  'powBonusIfCanceledThisTurn', 'preferredExceedReserveGauge',
  'prefersRangeDiversity', 'rangeConditionalStatBonus', 'revertOnNonStrikeTurn',
  'sealsUltras', 'selfMoveCap', 'setTimeOption', 'sideSwapRangeInclude',
  'silhouettePose', 'specials', 'specialsRangeFromEddie',
  'specialsUltrasStatModsIfAtEdge', 'startingKunai', 'stunGatedPayoff', 'ultraCostAdjust',
  'usesEddie', 'usesWhirlwind', 'wildSwingCriticalStatMods', 'wildSwingDeckPurge',
  'wildSwingStatMods',
]);

export const ALLOWED_BOOST_CHOICE_KINDS = new Set([
  'card_name',
  'normal_name',
  'range_name',
  'boost_target',
  'discard_boost',
  'push_pull',
  'direction',
  'eddie_space',
  'any_space',
  'deck_look',
  'deck_arrange',
  'self_advance',
  'self_move_up_to',
  'teleport_space',
  'optional_hand_to_gauge',
  'opp_hand_discard',
  'whirlwind_scouter',
]);

const DEFERRED_CRITICAL_ALLOWLIST = new Set(['chunli:lightning_legs']);
const FULL_WORD_STAT_MOD_RE = /[+\-]\s*\d+(?:~\d+)?\s*(Power|Speed|Armor|Guard|Range)\b/i;

function validateCard(card, loc, errors) {
  if (!card || typeof card !== 'object') {
    errors.push(`${loc}: card is not an object`);
    return;
  }
  const id = `${loc} (${card.key || 'unknown'})`;

  for (const key of Object.keys(card)) {
    if (!ALLOWED_CARD_TOP_KEYS.has(key)) {
      errors.push(`${id}: disallowed or misplaced top-level key "${key}"`);
    }
  }

  if (card.hooks !== undefined) {
    if (!card.hooks || typeof card.hooks !== 'object' || Array.isArray(card.hooks)) {
      errors.push(`${id}: hooks must be an object`);
    } else {
      for (const key of Object.keys(card.hooks)) {
        if (!ALLOWED_CARD_HOOK_KEYS.has(key)) {
          errors.push(`${id}: disallowed hooks key "${key}"`);
        }
      }
    }
  }

  if (card.critical !== undefined) {
    if (!card.critical || typeof card.critical !== 'object' || Array.isArray(card.critical)) {
      errors.push(`${id}: critical must be an object`);
    } else {
      for (const key of Object.keys(card.critical)) {
        if (!ALLOWED_CARD_CRITICAL_KEYS.has(key)) {
          errors.push(`${id}: disallowed critical key "${key}"`);
        }
      }
    }
  }

  if (card.boost !== undefined) {
    if (!card.boost || typeof card.boost !== 'object' || Array.isArray(card.boost)) {
      errors.push(`${id}: boost must be an object`);
    } else {
      for (const key of Object.keys(card.boost)) {
        if (!ALLOWED_BOOST_KEYS.has(key)) {
          errors.push(`${id}: disallowed boost key "${key}"`);
        }
      }
      if (card.boost.drawIfOpponentStunnedThisStrike !== undefined) {
        const val = card.boost.drawIfOpponentStunnedThisStrike;
        if (!Number.isInteger(val) || val < 1) {
          errors.push(`${id}: boost.drawIfOpponentStunnedThisStrike must be a positive integer (got ${JSON.stringify(val)})`);
        }
      }
      if (card.boost.choice !== undefined) {
        const ch = card.boost.choice;
        if (!ch || typeof ch !== 'object' || Array.isArray(ch) || !ALLOWED_BOOST_CHOICE_KINDS.has(ch.kind)) {
          errors.push(`${id}: boost.choice must be { kind } with a valid kind (got ${JSON.stringify(ch)})`);
        } else {
          if (ch.kind === 'deck_arrange') {
            if (!Number.isInteger(ch.count) || ch.count < 1) {
              errors.push(`${id}: boost.choice (deck_arrange) requires positive integer count`);
            }
            if (ch.pickToHand !== undefined && (!Number.isInteger(ch.pickToHand) || ch.pickToHand < 0)) {
              errors.push(`${id}: boost.choice (deck_arrange) pickToHand must be a non-negative integer`);
            }
          } else if (ch.kind === 'teleport_space') {
            if (!Number.isInteger(ch.maxDist) || ch.maxDist < 1) {
              errors.push(`${id}: boost.choice (teleport_space) requires positive integer maxDist`);
            }
          } else if (ch.kind === 'self_move_up_to') {
            if (!Number.isInteger(ch.max) || ch.max < 1) {
              errors.push(`${id}: boost.choice (self_move_up_to) requires positive integer max`);
            }
          } else if (ch.kind === 'self_advance') {
            if (!Number.isInteger(ch.min) || ch.min < 0 || !Number.isInteger(ch.max) || ch.max < ch.min) {
              errors.push(`${id}: boost.choice (self_advance) requires integer min >= 0 and max >= min`);
            }
          }
        }
      }
    }
  }
  if (card.fuha !== undefined) {
    if (!card.fuha || typeof card.fuha !== 'object' || Array.isArray(card.fuha)) {
      errors.push(`${id}: fuha must be a plain object`);
    } else {
      for (const key of Object.keys(card.fuha)) {
        if (!ALLOWED_FUHA_KEYS.has(key)) {
          errors.push(`${id}: disallowed fuha key "${key}"`);
        }
      }
    }
  }

  const cardTag = `${card.owner || 'shared'}:${card.key || 'unknown'}`;
  if (card.text && /\bCritical\b/i.test(card.text)) {
    errors.push(`${id}: attack text must not embed Critical clauses (move to criticalText)`);
  }
  const hasNonEmptyCrit = !!(card.critical && Object.keys(card.critical).length > 0);
  if (hasNonEmptyCrit && !card.criticalText) {
    errors.push(`${id}: has critical effect object without criticalText`);
  }
  if (card.criticalText && !hasNonEmptyCrit && !DEFERRED_CRITICAL_ALLOWLIST.has(cardTag)) {
    errors.push(`${id}: has criticalText without non-empty critical effect object`);
  }
  if (card.boost && card.boostText) {
    const isCont = !!card.boost.continuous;
    const hasPlus = card.boostText.startsWith('[+] ');
    if (isCont && !hasPlus) {
      errors.push(`${id}: continuous boostText must start with "[+] "`);
    }
    if (!isCont && card.boostText.startsWith('[+]')) {
      errors.push(`${id}: non-continuous boostText must not start with "[+]"`);
    }
    if (/\u2014/.test(card.boostText)) {
      errors.push(`${id}: boostText must not include flavor-name em-dash ("\u2014")`);
    }
  }
  for (const field of ['text', 'boostText', 'criticalText']) {
    if (card[field] && FULL_WORD_STAT_MOD_RE.test(card[field])) {
      errors.push(`${id}: ${field} must use abbreviated stat modifiers (POW/SPD/ARM/GRD/RNG), found "${card[field].match(FULL_WORD_STAT_MOD_RE)[0]}"`);
    }
  }
}

export function validateCardCatalog({ NORMALS, GG_NORMALS, CHARACTERS }) {
  const errors = [];
  if (!Array.isArray(NORMALS)) errors.push('NORMALS must be an array');
  else NORMALS.forEach((c, i) => validateCard(c, `NORMALS[${i}]`, errors));

  if (!Array.isArray(GG_NORMALS)) errors.push('GG_NORMALS must be an array');
  else GG_NORMALS.forEach((c, i) => validateCard(c, `GG_NORMALS[${i}]`, errors));

  if (!CHARACTERS || typeof CHARACTERS !== 'object') {
    errors.push('CHARACTERS must be an object');
  } else {
    for (const [charKey, charDef] of Object.entries(CHARACTERS)) {
      for (const ck of Object.keys(charDef)) {
        if (!ALLOWED_CHAR_KEYS.has(ck)) {
          errors.push(`CHARACTERS.${charKey}: disallowed character key "${ck}"`);
        }
      }
      if (charDef.key !== charKey) {
        errors.push(`CHARACTERS.${charKey}.key must equal "${charKey}" (got ${JSON.stringify(charDef.key)})`);
      }
      if (charDef.canGoFaceUp !== undefined && typeof charDef.canGoFaceUp !== 'function') {
        errors.push(`CHARACTERS.${charKey}.canGoFaceUp must be a function when present`);
      }
      if (charDef.isCustom !== undefined && typeof charDef.isCustom !== 'boolean') {
        errors.push(`CHARACTERS.${charKey}.isCustom must be a boolean when present`);
      }
      if (charDef.persona !== undefined) {
        const p = charDef.persona;
        const allowedStyles = new Set(['rushdown', 'zoner', 'grappler', 'footsies', 'mixup', 'counter', 'setup']);
        if (!p || typeof p !== 'object' || Array.isArray(p)) {
          errors.push(`CHARACTERS.${charKey}.persona must be an object when present`);
        } else {
          if (!allowedStyles.has(p.style)) {
            errors.push(`CHARACTERS.${charKey}.persona.style must be a valid persona style (got ${JSON.stringify(p.style)})`);
          }
          if (!Array.isArray(p.preferredRanges) || p.preferredRanges.length !== 2 ||
              !Number.isInteger(p.preferredRanges[0]) || !Number.isInteger(p.preferredRanges[1]) ||
              p.preferredRanges[0] < 1 || p.preferredRanges[1] > 8 || p.preferredRanges[0] > p.preferredRanges[1]) {
            errors.push(`CHARACTERS.${charKey}.persona.preferredRanges must be [lo, hi] within 1..8`);
          }
          if (typeof p.aggression !== 'number' || p.aggression < 0 || p.aggression > 1) {
            errors.push(`CHARACTERS.${charKey}.persona.aggression must be a number in [0, 1]`);
          }
          if (typeof p.defensiveHabit !== 'number' || p.defensiveHabit < 0 || p.defensiveHabit > 1) {
            errors.push(`CHARACTERS.${charKey}.persona.defensiveHabit must be a number in [0, 1]`);
          }
          if (!Array.isArray(p.signatureKeys)) {
            errors.push(`CHARACTERS.${charKey}.persona.signatureKeys must be an array`);
          } else if (Array.isArray(charDef.specials)) {
            const specKeys = new Set(charDef.specials.map((s) => s && s.key).filter(Boolean));
            for (const sk of p.signatureKeys) {
              if (!specKeys.has(sk)) {
                errors.push(`CHARACTERS.${charKey}.persona.signatureKeys contains unknown special key "${sk}"`);
              }
            }
          }
        }
      }
      if (!Array.isArray(charDef.specials)) {
        errors.push(`CHARACTERS.${charKey}.specials must be an array`);
      } else {
        charDef.specials.forEach((c, i) => {
          validateCard(c, `CHARACTERS.${charKey}.specials[${i}]`, errors);
          if (c && typeof c === 'object') {
            if ((c.fuha || c.allowsExtraFuhaSpend || (c.boost && c.boost.toFuhaInstead)) && !charDef.hasFuha) {
              errors.push(`CHARACTERS.${charKey}.specials[${i}] (${c.key}): uses Fuha mechanic without charDef.hasFuha`);
            }
            if (c.hooks && (c.hooks.fromChargedCardStatMods || c.hooks.conditionalTriggersStrikeIfCharged) && !charDef.hasChargeZone) {
              errors.push(`CHARACTERS.${charKey}.specials[${i}] (${c.key}): uses Charge mechanic without charDef.hasChargeZone`);
            }
          }
        });
      }
      for (const field of ['innateText', 'exceedText']) {
        const txt = charDef[field];
        if (txt && FULL_WORD_STAT_MOD_RE.test(txt)) {
          errors.push(`CHARACTERS.${charKey}.${field}: must use abbreviated stat modifiers (POW/SPD/ARM/GRD/RNG), found "${txt.match(FULL_WORD_STAT_MOD_RE)[0]}"`);
        }
      }
      if (charDef.action) {
        const actionClauseRe = /(?:^|[\n.\s])(?:\{\d+\}\s*)?Action:\s*([^\n]+)/i;
        const innateAfter = (charDef.innateText || '').split(' \u2014 ')[1] || (charDef.innateText || '');
        if (!actionClauseRe.test(innateAfter)) {
          errors.push(`CHARACTERS.${charKey}.innateText: character has .action but innateText lacks parseable "Action:" clause`);
        }
        if (!charDef.action.normalOnly) {
          const exceedAfter = (charDef.exceedText || '').split(' \u2014 ')[1] || (charDef.exceedText || '');
          if (!actionClauseRe.test(exceedAfter)) {
            errors.push(`CHARACTERS.${charKey}.exceedText: character has Exceed-usable .action but exceedText lacks parseable "Action:" clause`);
          }
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

export function assertValidCardCatalog(catalog) {
  const { ok, errors } = validateCardCatalog(catalog);
  if (!ok) {
    throw new Error(`Card catalog schema validation failed (${errors.length} error(s)):\n- ${errors.slice(0, 20).join('\n- ')}`);
  }
}
