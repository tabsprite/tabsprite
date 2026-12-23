import en from '../../extension/src/ui/locales/en.json' with { type: 'json' };
import zhCN from '../../extension/src/ui/locales/zh_CN.json' with { type: 'json' };
import zhTW from '../../extension/src/ui/locales/zh_TW.json' with { type: 'json' };

export function messages(language: string) {
  return /^zh[-_](TW|HK|Hant)/i.test(language) ? zhTW : /^zh/i.test(language) ? zhCN : en;
}
