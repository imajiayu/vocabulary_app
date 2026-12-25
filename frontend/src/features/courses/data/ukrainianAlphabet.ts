/**
 * 乌克兰语字母表（33 个，按标准顺序）
 *
 * 例词优先取自 UKA 词库：这些词在服务器上已有校正过的发音缓存（尤其是 г = /ɦ/），
 * 单个字母直接送 TTS 往往念不准，所以点击字母播放的是例词。
 */

export interface AlphabetLetter {
  upper: string
  lower: string
  /** 音标；软音符号自身不发音，用 ʲ 表示软化 */
  ipa: string
  word: string
  meaning: string
  /** 易错点提示 */
  note?: string
}

export const ukrainianAlphabet: AlphabetLetter[] = [
  { upper: 'А', lower: 'а', ipa: 'ɑ', word: 'автобус', meaning: '公交车' },
  { upper: 'Б', lower: 'б', ipa: 'b', word: 'банан', meaning: '香蕉' },
  { upper: 'В', lower: 'в', ipa: 'ʋ', word: 'весна', meaning: '春天', note: '词尾和辅音前接近 [w]' },
  { upper: 'Г', lower: 'г', ipa: 'ɦ', word: 'голова', meaning: '头', note: '带声的喉音 h，不是硬 g' },
  { upper: 'Ґ', lower: 'ґ', ipa: 'ɡ', word: 'ґудзик', meaning: '纽扣', note: '这个才是硬 g，较少见' },
  { upper: 'Д', lower: 'д', ipa: 'd', word: 'дерево', meaning: '树' },
  { upper: 'Е', lower: 'е', ipa: 'ɛ', word: 'екран', meaning: '屏幕', note: '不带 j，别和 є 混淆' },
  { upper: 'Є', lower: 'є', ipa: 'jɛ', word: 'Європа', meaning: '欧洲', note: '辅音后读作软化 + ɛ' },
  { upper: 'Ж', lower: 'ж', ipa: 'ʒ', word: 'жінка', meaning: '女人' },
  { upper: 'З', lower: 'з', ipa: 'z', word: 'завтра', meaning: '明天' },
  { upper: 'И', lower: 'и', ipa: 'ɪ', word: 'син', meaning: '儿子', note: '介于 i 和 e 之间，几乎不出现在词首' },
  { upper: 'І', lower: 'і', ipa: 'i', word: 'іграшка', meaning: '玩具' },
  { upper: 'Ї', lower: 'ї', ipa: 'ji', word: 'їжа', meaning: '食物', note: '永远读 ji' },
  { upper: 'Й', lower: 'й', ipa: 'j', word: 'його', meaning: '他的' },
  { upper: 'К', lower: 'к', ipa: 'k', word: 'кава', meaning: '咖啡' },
  { upper: 'Л', lower: 'л', ipa: 'l', word: 'лампа', meaning: '灯' },
  { upper: 'М', lower: 'м', ipa: 'm', word: 'мама', meaning: '妈妈' },
  { upper: 'Н', lower: 'н', ipa: 'n', word: 'небо', meaning: '天空', note: '形似拉丁 H，读 n' },
  { upper: 'О', lower: 'о', ipa: 'ɔ', word: 'око', meaning: '眼睛', note: '非重读时也读 o，不弱化成 a' },
  { upper: 'П', lower: 'п', ipa: 'p', word: 'парк', meaning: '公园' },
  { upper: 'Р', lower: 'р', ipa: 'r', word: 'риба', meaning: '鱼', note: '大舌音；形似拉丁 P' },
  { upper: 'С', lower: 'с', ipa: 's', word: 'сад', meaning: '花园', note: '形似拉丁 C，读 s' },
  { upper: 'Т', lower: 'т', ipa: 't', word: 'тато', meaning: '爸爸' },
  { upper: 'У', lower: 'у', ipa: 'u', word: 'урок', meaning: '课', note: '形似拉丁 Y，读 u' },
  { upper: 'Ф', lower: 'ф', ipa: 'f', word: 'фото', meaning: '照片' },
  { upper: 'Х', lower: 'х', ipa: 'x', word: 'хліб', meaning: '面包', note: '清音，比 г 摩擦更重' },
  { upper: 'Ц', lower: 'ц', ipa: 'ts', word: 'цукор', meaning: '糖' },
  { upper: 'Ч', lower: 'ч', ipa: 'tʃ', word: 'чай', meaning: '茶' },
  { upper: 'Ш', lower: 'ш', ipa: 'ʃ', word: 'школа', meaning: '学校' },
  { upper: 'Щ', lower: 'щ', ipa: 'ʃtʃ', word: 'щеня', meaning: '小狗', note: 'ш + ч 连读' },
  { upper: 'Ь', lower: 'ь', ipa: 'ʲ', word: 'день', meaning: '白天', note: '软音符号：本身不发音，软化前面的辅音' },
  { upper: 'Ю', lower: 'ю', ipa: 'ju', word: 'юнак', meaning: '小伙子', note: '辅音后读作软化 + u' },
  { upper: 'Я', lower: 'я', ipa: 'jɑ', word: 'яблуко', meaning: '苹果', note: '辅音后读作软化 + ɑ' },
]
