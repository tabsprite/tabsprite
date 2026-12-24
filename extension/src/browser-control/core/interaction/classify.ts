// The sensitivity classifier: deterministic, from the accessible name and structural facts.
// It answers what the action will do; for forms, whether it will submit one. It follows the ideas of huashu-chrome's
// payment gate (vocabulary, and a money amount next to a generic confirmation label), written independently, and is
// deliberately kept at that scope for the first version: vocabulary, money next to a generic label, form ownership
// and HTML implicit submission, with no wider heuristics (the user's direction, 2026-10-04).
// The vocabulary errs toward inclusion: a false positive costs one prompt, a false negative an irreversible action.
import type { SensitiveCategory } from '../../protocol/results';
import type { FormFacts } from '../../probe';
import { quote } from '../text';

/** Builds a case-insensitive matcher: English phrases match on word boundaries, Chinese phrases anywhere. */
function vocabulary(english: string[], chinese: string[]): RegExp {
  const words = english.map(w => w.trim().split(/\s+/).join('\\s*'));
  return new RegExp(`\\b(?:${words.join('|')})\\b|${chinese.join('|')}`, 'i');
}

export const PAY_WORDS = vocabulary(
  [
    'pay',
    'payment',
    'pay now',
    'buy',
    'buy now',
    'purchase',
    'checkout',
    'check out',
    'place order',
    'place the order',
    'order now',
    'complete order',
    'complete purchase',
    'complete booking',
    'book now',
    'subscribe',
    'donate',
    'confirm and pay',
    'transfer money',
    'top up',
  ],
  [
    '付款',
    '支付',
    '购买',
    '下单',
    '结账',
    '结算',
    '充值',
    '订阅',
    '转账',
    '捐款',
    '購買',
    '下單',
    '結帳',
    '結賬',
    '結算',
    '儲值',
    '加值',
    '訂閱',
    '轉帳',
    '轉賬',
    '提交订单',
    '提交訂單',
    '确认订单',
    '確認訂單',
  ],
);
export const DELETE_WORDS = vocabulary(
  [
    'delete',
    'remove',
    'discard',
    'deactivate',
    'destroy',
    'erase',
    'purge',
    'trash',
    'unsubscribe',
    'cancel subscription',
    'cancel my subscription',
    'cancel account',
    'cancel membership',
    'cancel order',
    'close account',
  ],
  ['删除', '移除', '清空', '注销', '取消订阅', '刪除', '註銷', '取消訂閱'],
);
export const SUBMIT_WORDS = vocabulary(
  [
    'submit',
    'send',
    'publish',
    'post',
    'confirm',
    'apply',
    'sign up',
    'register',
    'save',
    'update',
    'create',
    'approve',
    'reject',
  ],
  [
    '提交',
    '发送',
    '发布',
    '确认',
    '保存',
    '更新',
    '创建',
    '批准',
    '拒绝',
    '驳回',
    '送出',
    '傳送',
    '發送',
    '發佈',
    '發布',
    '確認',
    '儲存',
    '建立',
    '創建',
    '核准',
    '拒絕',
    '駁回',
  ],
);
/** A cookie banner's refusal ("Reject all", "Reject cookies"), which is not a write although "reject" is. */
export const COOKIE_REJECT = /cookie|^reject\s+all$|^(?:拒绝所有|全部拒绝|拒绝全部|拒絕所有|全部拒絕|拒絕全部)$/i;
/** Granting access: protected, like a payment. */
export const GRANT_WORDS = vocabulary(
  ['authorize', 'authorise', 'allow access', 'grant access', 'give access'],
  ['授权', '允许访问', '授予访问', '授權', '允許存取', '允許訪問', '授予存取', '授予訪問'],
);
/** An affirmative label, which grants access on a consent page; "Allow" alone elsewhere is a cookie banner's. */
export const AFFIRMATIVE =
  /^(?:allow|continue|accept|approve|agree|yes|允许|继续|接受|同意|批准|允許|繼續|核准)(?:\b|$)/i;
/** The address path of a consent page. */
const CONSENT_PATH = /oauth|authori[sz]e|consent/i;

function onConsentPage(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return CONSENT_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
/** A generic confirmation label: pay when a money amount is next to it. */
export const GENERIC_CONFIRM =
  /^(?:confirm|ok|okay|continue|next|proceed|agree|submit|yes|确认|确定|继续|下一步|確認|確定|繼續)(?:\b|$)/i;
/**
 * Whole titles of pages that show or manage billing, orders or keys. Opening one pays for nothing, although its title or
 * the description under it holds sensitive words ("Billing: purchase credits and manage payment methods").
 */
const VIEW_TITLES = new RegExp(
  `^(?:${[
    'billing(?: (?:&|and) (?:payments?|invoices|usage|plans?))?',
    '(?:billing|payments?|subscriptions?) (?:settings|history|overview|details)',
    '(?:manage )?(?:billing|payment methods?|subscriptions?)',
    '(?:my )?(?:subscriptions?|orders|purchases|invoices)',
    '(?:purchase|order) history',
    'api keys',
    'usage',
    '账单(?:与付款|和付款|管理|记录|设置)?',
    '帳單(?:與付款|和付款|管理|紀錄|記錄|設定)?',
    '(?:付款|支付)(?:方式|记录|紀錄|記錄|历史|歷史|设置|設定|管理)',
    '(?:购买|充值|订阅)(?:记录|历史)',
    '(?:購買|儲值|加值|訂閱)(?:紀錄|記錄|歷史)',
    '订阅管理|管理订阅|我的订阅',
    '訂閱管理|管理訂閱|我的訂閱',
    'API ?(?:密钥|金鑰)',
  ].join('|')})$`,
  'i',
);
/** An address that acts when it is opened, whatever the link's title says. */
const ACTION_PATH =
  /(?:^|[/?&=_-])(?:buy|pay|purchase|checkout|subscribe|unsubscribe|delete|remove|cancel)(?:$|[/?&=_-])/i;
/** The words of a link that leads to a product: "Buy, iPhone 17", "iPhone 17 from $799 Buy". */
const BUY_WORDS = /\bbuy\b|购买|購買/gi;
/** Words that say the purchase happens at once. */
const AT_ONCE = /\b(?:now|instantly|(?:1|one)[\s-]*(?:click|tap))\b|立即|立刻|马上|馬上|直接|一键|一鍵/i;
/** What a buying link's name can hold besides a product: prices and filler. */
const NO_PRODUCT =
  /[$€£¥￥₹₩]\s?\d[\d.,]*|\d[\d.,]*\s?(?:usd|eur|gbp|jpy|cny|rmb|元|円)|\b(?:usd|eur|gbp|jpy|cny|rmb)\b|\b(?:from|for|it|this|that|item|product|here|online|today|a|an|the|to|and|or|more|again)\b|商品|产品|產品|此|该|該|本|这个|這個|起/gi;
/** An address that may order or pay when it is opened. "buy" counts alone, not in the name of a page ("buy-iphone"). */
const ORDER_PATH =
  /(?:^|[/_.-])(?:pay|payments?|purchase|check[_-]?out|order|place[_-]?order|subscribe|cart|basket|add[_-]?to[_-]?(?:cart|bag)|buy[_-]?(?:now|it)|(?:1|one)[_-]?click|confirm|delete|remove|cancel)(?:$|[/_.-])|\/buy(?:$|[/.])/i;
/**
 * Names that are the payment itself. These are the user's step whatever a model thinks of them; other names with
 * payment words can also belong to a page about paying.
 */
const PAY_COMMANDS = new RegExp(
  `^(?:${[
    '(?:pay|buy|order|book)(?: it)? now',
    'pay',
    '(?:buy|pay|order) (?:with|using|via) .{1,40}',
    '(?:place|complete|submit|confirm)(?: (?:the|your|my))? (?:order|purchase|payment|booking)',
    'confirm (?:and|&) pay',
    'transfer money',
    '(?:立即|马上|馬上|确认|確認|去|一键|一鍵)?(?:支付|付款|下单|下單)',
    '(?:立即|马上|馬上|确认|確認|一键|一鍵)(?:购买|購買|订阅|訂閱|转账|轉帳|轉賬|充值|儲值)',
    '(?:提交|确认|確認)(?:订单|訂單)',
  ].join('|')})[\\s\\d.,:!$€£¥￥₹₩]*(?:USD|EUR|GBP|JPY|CNY|RMB|元|円)?$`,
  'i',
);
/** The same for granting access, deleting and sending: the whole name is the act. */
const GRANT_COMMANDS =
  /^(?:authori[sz]e|(?:allow|grant|give) access|(?:确认|確認|同意|立即)?(?:授权|授權)|允许访问|授予访问|允許存取|允許訪問|授予存取|授予訪問)$/i;
const DELETE_COMMANDS = new RegExp(`^(?:${DELETE_WORDS.source})$`, 'i');
const SUBMIT_COMMANDS = /^(?:submit|send|publish|post|提交|发送|发布|送出|傳送|發送|發佈|發布)$/i;
const DELETE_CLASSES = /(^|[\s_-])(delete|remove|destroy|trash|discard)([\s_-]|$)/i;

export interface ClassifyInput {
  /** activate: a click, or Enter/Space on a focused button or link; enter: Enter in a field or submit:true. */
  mode: 'activate' | 'enter';
  /** The accessible name read during revalidation. */
  name: string;
  role: string;
  facts: FormFacts;
  /** The address of the frame the element is in, for the consent-page rule of `grant`. */
  url?: string;
}

export interface Classification {
  category: SensitiveCategory | null;
  reason: string;
  /** Known by the whole name or by the form it submits, not only by a word in the name, which a judge has to weigh. */
  certain?: boolean;
}

/**
 * Whether the element is a plain link to a page that only shows or manages things. The accessible name must begin with
 * the title, so a link whose aria-label says something else is judged by that label.
 */
function opensViewPage(name: string, facts: FormFacts): boolean {
  const link = facts.pageLink;
  if (!link || !VIEW_TITLES.test(link.heading) || DELETE_CLASSES.test(facts.classes)) return false;
  const { pathname, search } = new URL(link.url);
  return name.toLowerCase().startsWith(link.heading.toLowerCase()) && !ACTION_PATH.test(pathname + search);
}

/**
 * Whether the element is a plain link to a product's page, where the user's choices come before any payment. The name
 * must hold a product besides the buying word, and nothing else that is sensitive.
 */
function opensProductPage(name: string, facts: FormFacts): boolean {
  const link = facts.pageLink;
  if (!link || name.search(BUY_WORDS) < 0 || AT_ONCE.test(name) || DELETE_CLASSES.test(facts.classes)) return false;
  const rest = name.replace(BUY_WORDS, ' ');
  if ([PAY_WORDS, GRANT_WORDS, DELETE_WORDS].some(words => words.test(rest))) return false;
  if (!/\p{L}{2}/u.test(rest.replace(NO_PRODUCT, ' '))) return false;
  const { pathname, search } = new URL(link.url);
  return !search && !ORDER_PATH.test(pathname);
}

/**
 * What the name says. `choice` is for a radio button: choosing an option pays for nothing, though its label can hold a
 * price or a way to pay ("M5 Ultra chip, buy from $5499"). The button that follows is judged by its own name.
 */
function byName(name: string, money: string, url?: string, choice = false): Classification | null {
  // Cancelling a subscription is destructive, not a payment, though the Chinese phrase holds the word for subscribing.
  if (!choice && (PAY_COMMANDS.test(name.trim()) || PAY_WORDS.test(name.replace(/取消(?:订阅|訂閱)/g, ''))))
    return { category: 'pay', reason: `the name ${quote(name)} is payment vocabulary` };
  // Grant before submit, so a consent form's submit button is a grant.
  if (GRANT_WORDS.test(name)) return { category: 'grant', reason: `the name ${quote(name)} grants access` };
  if (AFFIRMATIVE.test(name.trim()) && onConsentPage(url)) {
    return { category: 'grant', reason: `${quote(name)} on a consent page` };
  }
  if (!choice && GENERIC_CONFIRM.test(name.trim()) && money) {
    return { category: 'pay', reason: `${quote(name)} next to the amount ${quote(money, 40)}` };
  }
  if (DELETE_WORDS.test(name))
    return { category: 'delete', reason: `the name ${quote(name)} is destructive vocabulary` };
  return null;
}

/**
 * Whether Enter in a field submits its form owner (HTML implicit submission): the form has a default button that is
 * not disabled, or no submit button at all and at most one field that blocks implicit submission.
 */
export function enterSubmits(facts: FormFacts): boolean {
  const form = facts.form;
  if (!form) return false;
  if (form.defaultButton) return !form.defaultButton.disabled;
  return !form.hasSubmitButton && form.blockingFields <= 1;
}

export function classify(input: ClassifyInput): Classification {
  const { facts } = input;
  const name = input.name.trim();
  if (input.mode === 'enter') {
    // Enter in a text field with no form sends what it holds in chat, comment and message boxes (item 6).
    if (!facts.form && facts.textEntry && !facts.searchField) {
      return {
        category: 'submit',
        certain: true,
        reason: 'Enter in a text field with no form (a chat or comment box sends on Enter)',
      };
    }
    if (!facts.form || !enterSubmits(facts)) return { category: null, reason: 'Enter does not submit a form here' };
    // The default button's name says what the submission does; a search form is exempt from submit only, so pay
    // and delete still need the user, as they would for a click on that button. Both its accessible name and the
    // probe's approximation are checked: either one is enough.
    const names = [facts.form.defaultButton?.accessibleName, facts.form.defaultButton?.name].filter(
      (n): n is string => !!n,
    );
    for (const button of names) {
      const named = byName(button, facts.money, input.url);
      if (named)
        return { ...named, certain: true, reason: `Enter submits the form through ${quote(button)}: ${named.reason}` };
    }
    if (facts.form.search) return { category: null, reason: 'a search form' };
    return {
      category: 'submit',
      certain: true,
      reason: `Enter submits the form (${facts.form.method.toUpperCase()} ${quote(facts.form.action)})`,
    };
  }
  if (opensViewPage(name, facts)) return { category: null, reason: 'a link to a page that shows or manages things' };
  if (opensProductPage(name, facts)) return { category: null, reason: 'a link to the page of a product' };
  // Only the browser's own radio button: an element with the role can do anything when it is clicked.
  const choice = facts.tag === 'input' && facts.type === 'radio';
  const named = byName(name, facts.money, input.url, choice);
  if (named?.category === 'pay') {
    const submits = facts.submitter && facts.form?.method === 'post' && PAY_WORDS.test(name);
    return { ...named, certain: submits || (!facts.pageLink && PAY_COMMANDS.test(name)) };
  }
  // A form that is sent, other than a search, does what its button says.
  const sends = facts.submitter && !!facts.form && !facts.form.search;
  const certain = (commands: RegExp) => sends || (!facts.pageLink && commands.test(name));
  if (named?.category === 'grant') {
    return { ...named, certain: certain(GRANT_COMMANDS) || (!facts.pageLink && onConsentPage(input.url)) };
  }
  if (named) return { ...named, certain: certain(DELETE_COMMANDS) };
  if (DELETE_CLASSES.test(facts.classes))
    return {
      category: 'delete',
      certain: sends,
      reason: `its class or test ID (${quote(facts.classes, 80)}) is destructive`,
    };
  if (sends && facts.form) {
    return {
      category: 'submit',
      certain: true,
      reason: `it submits its form (${facts.form.method.toUpperCase()} ${quote(facts.form.action)})`,
    };
  }
  if (SUBMIT_WORDS.test(name) && !facts.form?.search && !COOKIE_REJECT.test(name))
    return {
      category: 'submit',
      certain: certain(SUBMIT_COMMANDS),
      reason: `the name ${quote(name)} is submission vocabulary`,
    };
  return { category: null, reason: 'not submit, pay or delete' };
}
