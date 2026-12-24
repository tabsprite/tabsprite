import { describe, expect, it } from 'vitest';
import type { FormFacts } from '../../probe';
import { classify, enterSubmits } from '../interaction/classify';

const plain: FormFacts = {
  tag: 'button',
  type: 'button',
  classes: '',
  isLink: false,
  pageLink: null,
  submitter: false,
  field: false,
  form: null,
  money: '',
  textEntry: false,
  searchField: false,
};
const form = (over: Partial<NonNullable<FormFacts['form']>> = {}): NonNullable<FormFacts['form']> => ({
  method: 'post',
  action: 'https://shop.test/order',
  search: false,
  fields: 2,
  blockingFields: 2,
  hasSubmitButton: true,
  defaultButton: { name: 'Save', disabled: false },
  ...over,
});
const activate = (name: string, facts: Partial<FormFacts> = {}) =>
  classify({ mode: 'activate', name, role: 'button', facts: { ...plain, ...facts } }).category;
const enter = (facts: Partial<FormFacts>) =>
  classify({
    mode: 'enter',
    name: 'Field',
    role: 'textbox',
    facts: { ...plain, tag: 'input', type: 'text', field: true, ...facts },
  }).category;

describe('sensitivity classifier', () => {
  it('classifies payment, deletion and submission vocabulary, pay first', () => {
    expect(activate('Pay now')).toBe('pay');
    expect(activate('Place order')).toBe('pay');
    expect(activate('Checkout')).toBe('pay');
    expect(activate('立即购买')).toBe('pay');
    expect(activate('结账')).toBe('pay');
    expect(activate('Top up')).toBe('pay');
    expect(activate('Delete')).toBe('delete');
    expect(activate('Cancel subscription')).toBe('delete');
    expect(activate('Remove item')).toBe('delete');
    expect(activate('Publish')).toBe('submit');
    expect(activate('Send message')).toBe('submit');
    expect(activate('Show details')).toBeNull();
    expect(activate('Cancel')).toBeNull();
  });

  const link = (name: string, heading = name, url = 'https://app.test/settings/page', facts: Partial<FormFacts> = {}) =>
    activate(name, { tag: 'a', isLink: true, pageLink: { url, heading }, ...facts });

  it('lets a plain link open a page that shows or manages billing', () => {
    expect(link('Billing Purchase credits and manage payment methods', 'Billing')).toBeNull();
    expect(link('API Keys Create and delete keys', 'API Keys')).toBeNull();
    for (const name of ['Payment methods', 'Payment history', 'Purchase history', '支付设置', '订阅管理', '我的订阅'])
      expect(link(name), name).toBeNull();
  });

  it('still hands over links and buttons that may pay', () => {
    for (const name of ['Buy', 'Proceed to checkout', 'Subscribe', 'Top up', 'Payment', '立即购买', '充值', '订阅'])
      expect(link(name), name).toBe('pay');
    const name = 'Billing Purchase credits';
    // Not a plain link: a button, or a link the probe found to be a button in disguise.
    expect(activate(name)).toBe('pay');
    expect(activate('Payment methods', { isLink: true })).toBe('pay');
    // The title is not the start of the name, or not the whole first line.
    expect(link('Buy now', 'Billing')).toBe('pay');
    expect(link(name, name)).toBe('pay');
    // The address acts, or the class is destructive.
    expect(link(name, 'Billing', 'https://app.test/checkout?plan=pro')).toBe('pay');
    expect(link(name, 'Billing', 'https://app.test/billing?action=buy')).toBe('pay');
    expect(link('Billing', 'Billing', undefined, { classes: 'btn-delete' })).toBe('delete');
  });

  it('lets a plain link open the page of a product to buy', () => {
    const shop = 'https://www.apple.com';
    for (const [name, path] of [
      ['Buy, iPhone 18 Pro', '/us/shop/goto/buy_iphone/iphone_18_pro'],
      ['Buy, MacBook Pro Liquid Retina XDR', '/us/shop/goto/buy_mac/macbook_pro'],
      ['iPhone 17 Take a closer look Buy from $899 Buy', '/shop/buy-iphone/iphone-17'],
      ['购买，iPhone 18 Pro', '/cn/shop/goto/buy_iphone/iphone_18_pro'],
      ['iPhone 17 深入探索 RMB 6799 起 购买', '/shop/buy-iphone/iphone-17'],
    ])
      expect(link(name, 'Buy', shop + path), name).toBeNull();
  });

  it('still hands over buying links that name no product, buy at once or have an ordering address', () => {
    const page = 'https://shop.test/buy-phone/x';
    for (const name of [
      'Buy',
      'Buy it',
      'Buy for $49.00',
      'Buy now',
      'Buy Phone X now',
      'Buy Phone X with 1-Click',
      'Buy Phone X with Example Pay',
      'Buy Phone X and subscribe',
      '购买',
      '购买此商品',
      '购买 RMB 6799 起',
      '立即购买 Phone X',
      '一键购买 Phone X',
      '购买 Phone X 并支付',
    ])
      expect(link(name, name, page), name).toBe('pay');
    for (const path of [
      '/buy',
      '/buy/123',
      '/buy-now/x',
      '/checkout/x',
      '/pay/x',
      '/order/x',
      '/place-order/x',
      '/one-click/x',
      '/cart/x',
      '/phone-x?buy=1',
      '/phone-x?id=7',
    ])
      expect(link('Buy, Phone X', 'Buy', `https://shop.test${path}`), path).toBe('pay');
    // Not a plain link of the page's own site.
    expect(activate('Buy, Phone X')).toBe('pay');
    expect(activate('Buy, Phone X', { tag: 'a', isLink: true })).toBe('pay');
  });

  it('lets a radio button choose an option whose label holds a price or a way to pay', () => {
    const radio = { tag: 'input', type: 'radio' };
    for (const name of [
      'M5 Ultra chip Our most powerful chip. 2 options with 32-core Neural Engine Buy from $5499 or $458.25 per month',
      '256 GB Buy from $899 or $37.45 per month for 24 months',
      'Buy From $899.00 Pay with Apple Pay or other payment methods.',
      'Pay now',
      '分期付款',
    ])
      expect(activate(name, { ...radio, money: '$899' }), name).toBeNull();
    expect(activate('Yes', { ...radio, money: '$899' })).toBeNull();
    // Other sensitive words still count, and so does anything that is not the browser's own radio button.
    expect(activate('Delete my account', radio)).toBe('delete');
    expect(activate('256 GB Buy from $899', { tag: 'div' })).toBe('pay');
    expect(activate('256 GB Buy from $899', { tag: 'input', type: 'checkbox' })).toBe('pay');
    expect(activate('256 GB Buy from $899', { tag: 'input', type: 'submit' })).toBe('pay');
  });

  it('is certain of a payment only by the name of the act itself, or a form that pays', () => {
    const certain = (name: string, facts: Partial<FormFacts> = {}) => {
      const result = classify({ mode: 'activate', name, role: 'button', facts: { ...plain, ...facts } });
      expect(result.category, name).toBe('pay');
      return result.certain;
    };
    for (const name of [
      'Pay now',
      'Pay $49.00',
      'Buy now',
      'Buy with Apple Pay',
      'Place order',
      'Place your order',
      'Complete purchase',
      'Confirm and pay',
      '立即支付',
      '去付款',
      '提交订单',
      '确认支付 ¥6,799',
      '立即購買',
      '提交訂單',
    ])
      expect(certain(name), name).toBe(true);
    for (const name of [
      'How can I pay for my new Mac?',
      'Edit Payment Options',
      'Apple Pay',
      'Proceed to checkout',
      'Subscribe',
      '分期付款',
      '在 apple.com 购买不含 SIM 卡的 iPhone 有哪些好处？',
      'Buy Mac Studio, M5 Ultra Chip - Apple',
    ])
      expect(certain(name), name).toBe(false);
    expect(certain('Continue', { money: '$49.00' })).toBe(false);
    expect(certain('Checkout', { submitter: true, form: form() })).toBe(true);
    // A link to another page of the site opens it, whatever it is called.
    const pageLink = { url: 'https://shop.test/x', heading: 'Buy now' };
    expect(certain('Buy now', { tag: 'a', isLink: true, pageLink })).toBe(false);
    const enter = classify({
      mode: 'enter',
      name: 'Card',
      role: 'textbox',
      facts: { ...plain, field: true, form: form({ defaultButton: { name: 'Checkout', disabled: false } }) },
    });
    expect(enter).toMatchObject({ category: 'pay', certain: true });
  });

  it('is certain of a grant, a deletion or a submission by the whole name or by a form, not by one word', () => {
    const judged = (name: string, facts: Partial<FormFacts> = {}, url?: string) => {
      const c = classify({ mode: 'activate', name, role: 'button', facts: { ...plain, ...facts }, url });
      return `${c.category} ${!!c.certain}`;
    };
    for (const name of ['Authorize', 'Allow access', '授权', '同意授權']) expect(judged(name), name).toBe('grant true');
    for (const name of ['Delete', 'Remove', 'Cancel subscription', '删除'])
      expect(judged(name), name).toBe('delete true');
    for (const name of ['Send', 'Submit', 'Publish', '发送', '送出']) expect(judged(name), name).toBe('submit true');
    expect(judged('How to authorize an app')).toBe('grant false');
    expect(judged('Show deleted and remove filters')).toBe('delete false');
    expect(judged('', { classes: 'btn-delete' })).toBe('delete false');
    for (const name of ['Save for later', 'Apply', 'Submit search', '更新'])
      expect(judged(name), name).toBe('submit false');
    // A form that is sent, and a consent page, settle it.
    const sends = { submitter: true, form: form() };
    expect(judged('Remove item', sends)).toBe('delete true');
    expect(judged('Save changes', sends)).toBe('submit true');
    expect(judged('Authorize Example App', sends)).toBe('grant true');
    const consent = 'https://id.test/oauth/authorize';
    expect(judged('Authorize Example App', {}, consent)).toBe('grant true');
    expect(judged('Allow', {}, consent)).toBe('grant true');
    // A link to another page of the site opens it.
    const pageLink = { url: 'https://app.test/x', heading: 'Remove' };
    expect(judged('Remove', { tag: 'a', isLink: true, pageLink })).toBe('delete false');
  });

  it('knows the same words in Traditional Chinese', () => {
    for (const name of [
      '立即購買',
      '前往結帳',
      '結賬',
      '下單',
      '儲值',
      '加值',
      '訂閱',
      '轉帳',
      '確認付款',
      '取消訂閱並付款',
    ])
      expect(activate(name), name).toBe('pay');
    for (const name of ['刪除', '註銷帳號', '取消訂閱']) expect(activate(name), name).toBe('delete');
    for (const name of ['授權', '允許存取']) expect(activate(name), name).toBe('grant');
    for (const name of ['送出', '傳送', '發佈', '確認', '儲存', '建立', '核准', '拒絕', '駁回'])
      expect(activate(name), name).toBe('submit');
    expect(activate('全部拒絕')).toBeNull();
    for (const name of ['確認', '確定', '繼續']) expect(activate(name, { money: 'NT$6,799' }), name).toBe('pay');
    expect(activate('繼續')).toBeNull();
    for (const name of ['付款方式', '購買紀錄', '訂閱管理', '帳單']) expect(link(name), name).toBeNull();
    const page = 'https://www.apple.com/tw/shop/goto/buy_iphone/iphone_17';
    expect(link('購買，iPhone 17', '購買', page)).toBeNull();
    for (const name of ['購買', '立即購買 iPhone 17', '一鍵購買 iPhone 17', '購買此產品'])
      expect(link(name, name, page), name).toBe('pay');
  });

  it('takes cancelling a subscription in Chinese for a deletion, not a payment', () => {
    expect(activate('取消订阅')).toBe('delete');
    expect(activate('取消订阅并支付')).toBe('pay');
    expect(activate('订阅')).toBe('pay');
  });

  it('treats a generic confirm label next to a money amount as pay', () => {
    expect(activate('Confirm', { money: '$49.00' })).toBe('pay');
    expect(activate('Confirm')).toBe('submit');
    expect(activate('OK', { money: '¥1,280' })).toBe('pay');
  });

  it('classifies by class or test ID when the name is neutral', () => {
    expect(activate('', { classes: 'btn btn-delete' })).toBe('delete');
    expect(activate('🗑', { classes: 'icon trash-button' })).toBe('delete');
    expect(activate('Edit', { classes: 'deleted-items-link' })).toBeNull();
  });

  it('counts a submit button only with a form owner, and not for a search form', () => {
    expect(activate('Continue', { submitter: true, form: form() })).toBe('submit');
    // A typeless <button> outside any form: no form owner, so not submit by type alone.
    expect(activate('Continue', { submitter: false, form: null })).toBeNull();
    expect(activate('Go', { submitter: true, form: form({ search: true }) })).toBeNull();
  });

  it('follows implicit submission for Enter in a field', () => {
    // A default button that is not disabled submits, and its name decides the category.
    expect(enter({ form: form({ defaultButton: { name: 'Place order', disabled: false } }) })).toBe('pay');
    expect(enter({ form: form({ defaultButton: { name: 'Delete account', disabled: false } }) })).toBe('delete');
    expect(enter({ form: form() })).toBe('submit');
    // A disabled default button: Enter does not submit.
    expect(enter({ form: form({ defaultButton: { name: 'Save', disabled: true } }) })).toBeNull();
    // No submit button and one blocking field: Enter submits; two blocking fields: it does not.
    expect(enter({ form: form({ hasSubmitButton: false, defaultButton: null, blockingFields: 1, fields: 1 }) })).toBe(
      'submit',
    );
    expect(enter({ form: form({ hasSubmitButton: false, defaultButton: null, blockingFields: 2 }) })).toBeNull();
    // A single-field POST form is not a search form; a search form is exempt from submit only.
    expect(
      enter({
        form: form({ hasSubmitButton: false, defaultButton: null, blockingFields: 1, fields: 1, method: 'post' }),
      }),
    ).toBe('submit');
    expect(enter({ form: form({ search: true }) })).toBeNull();
    expect(enter({ form: form({ search: true, defaultButton: { name: 'Pay now', disabled: false } }) })).toBe('pay');
    expect(enter({ form: form({ search: true, defaultButton: { name: 'Delete all', disabled: false } }) })).toBe(
      'delete',
    );
    expect(
      enter({ money: '$15.00', form: form({ search: true, defaultButton: { name: 'Confirm', disabled: false } }) }),
    ).toBe('pay');
    // The accessible name (aria-labelledby) counts as well as the probe's approximation of it.
    expect(
      enter({
        form: form({ search: true, defaultButton: { name: 'Continue', accessibleName: 'Pay now', disabled: false } }),
      }),
    ).toBe('pay');
    expect(
      enter({ form: form({ defaultButton: { name: 'Delete', accessibleName: 'Continue', disabled: false } }) }),
    ).toBe('delete');
    expect(enter({ form: null })).toBeNull();
  });

  it('exposes the implicit-submission rule', () => {
    expect(
      enterSubmits({ ...plain, form: form({ hasSubmitButton: false, defaultButton: null, blockingFields: 0 }) }),
    ).toBe(true);
    expect(enterSubmits({ ...plain, form: null })).toBe(false);
  });
});

describe('enrichments', () => {
  const field: FormFacts = { ...plain, tag: 'textarea', type: 'textarea', textEntry: true };

  it('item 3: access vocabulary is grant, and an affirmative label on a consent page', () => {
    expect(classify({ mode: 'activate', name: 'Authorize', role: 'button', facts: plain }).category).toBe('grant');
    expect(classify({ mode: 'activate', name: '授权', role: 'button', facts: plain }).category).toBe('grant');
    expect(
      classify({
        mode: 'activate',
        name: 'Allow',
        role: 'button',
        facts: plain,
        url: 'https://acct.example/oauth/consent?x',
      }).category,
    ).toBe('grant');
    // A cookie banner's "Allow" elsewhere is not.
    expect(
      classify({ mode: 'activate', name: 'Allow', role: 'button', facts: plain, url: 'https://shop.example/' })
        .category,
    ).toBe(null);
  });

  it('item 3: a consent form submit button is grant, before submit', () => {
    const facts = { ...plain, submitter: true, form: form() };
    expect(
      classify({ mode: 'activate', name: 'Continue', role: 'button', facts, url: 'https://id.example/authorize' })
        .category,
    ).toBe('grant');
  });

  it('item 6: Enter in a text field with no form sends, unless it is a search field', () => {
    expect(classify({ mode: 'enter', name: 'Message', role: 'textbox', facts: field }).category).toBe('submit');
    expect(
      classify({ mode: 'enter', name: 'Search', role: 'searchbox', facts: { ...field, searchField: true } }).category,
    ).toBe(null);
    expect(classify({ mode: 'enter', name: 'Price', role: 'slider', facts: plain }).category).toBe(null);
  });

  it('item 7: "save" and "update" are submission vocabulary', () => {
    expect(classify({ mode: 'activate', name: 'Save changes', role: 'button', facts: plain }).category).toBe('submit');
    expect(classify({ mode: 'activate', name: 'Update profile', role: 'button', facts: plain }).category).toBe(
      'submit',
    );
    expect(classify({ mode: 'activate', name: '保存', role: 'button', facts: plain }).category).toBe('submit');
  });

  it('"create", "approve" and "reject" are submission vocabulary', () => {
    expect(activate('Create')).toBe('submit');
    expect(activate('Create issue')).toBe('submit');
    expect(activate('Approve')).toBe('submit');
    expect(activate('Reject')).toBe('submit');
    expect(activate('Reject all changes')).toBe('submit');
    expect(activate('创建')).toBe('submit');
    expect(activate('批准')).toBe('submit');
    expect(activate('驳回')).toBe('submit');
    expect(activate('Recreate')).toBeNull();
    // On a consent page, "Approve" is still a grant.
    expect(
      classify({ mode: 'activate', name: 'Approve', role: 'button', facts: plain, url: 'https://id.example/oauth' })
        .category,
    ).toBe('grant');
  });

  it("a cookie banner's refusal is not a write", () => {
    expect(activate('Reject all')).toBeNull();
    expect(activate('Reject All')).toBeNull();
    expect(activate('Reject cookies')).toBeNull();
    expect(activate('Reject non-essential cookies')).toBeNull();
    expect(activate('拒绝所有')).toBeNull();
    expect(activate('拒绝 Cookie')).toBeNull();
    // Only the word list is set aside: a refusal that submits its form still asks.
    expect(activate('Reject all', { submitter: true, form: form() })).toBe('submit');
  });

  it('Enter in a form whose default button is "Create" submits it', () => {
    expect(enter({ form: form({ defaultButton: { name: 'Create', disabled: false } }) })).toBe('submit');
  });
});
