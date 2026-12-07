import type { ConditionOperator, ConditionRule } from './schemas';
import { DEFAULT_BRANCH_HANDLE } from './schemas';
import { renderTemplate, type TemplateContext } from './template';

/** 计算单条规则：左值为表达式渲染后的字符串 */
export function evaluateOperator(left: string, operator: ConditionOperator, right: string): boolean {
  switch (operator) {
    case 'equals':
      return left.trim() === right.trim();
    case 'not_equals':
      return left.trim() !== right.trim();
    case 'contains':
      return right !== '' && left.includes(right);
    case 'regex': {
      if (right.length > 500) return false;
      try {
        return new RegExp(right).test(left);
      } catch {
        return false;
      }
    }
    case 'exists':
      return left.trim() !== '';
    default:
      return false;
  }
}

export interface ConditionEvaluation {
  matchedHandle: string;
  matchedLabel: string;
  details: { ruleId: string; label: string; left: string; operator: ConditionOperator; right: string; matched: boolean }[];
}

/** 按顺序命中第一条满足条件的分支；均不满足时命中 default */
export function evaluateConditionRules(rules: ConditionRule[], defaultLabel: string, ctx: TemplateContext): ConditionEvaluation {
  const details: ConditionEvaluation['details'] = [];
  let matched: ConditionRule | null = null;
  for (const rule of rules) {
    const left = renderTemplate(rule.expression, ctx);
    const ok = matched === null && evaluateOperator(left, rule.operator, rule.value);
    details.push({ ruleId: rule.id, label: rule.label, left, operator: rule.operator, right: rule.value, matched: ok });
    if (ok) matched = rule;
  }
  if (matched) return { matchedHandle: matched.id, matchedLabel: matched.label || matched.id, details };
  return { matchedHandle: DEFAULT_BRANCH_HANDLE, matchedLabel: defaultLabel || '默认', details };
}

export const OPERATOR_LABELS: Record<ConditionOperator, string> = {
  equals: '等于',
  not_equals: '不等于',
  contains: '包含',
  regex: '正则匹配',
  exists: '非空存在',
};
