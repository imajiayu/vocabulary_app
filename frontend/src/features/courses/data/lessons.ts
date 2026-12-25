/**
 * 课时索引数据
 *
 * 静态数据，课程增加新课时时需更新此文件
 */

export interface LessonMeta {
  week: number
  day: number
  /** 文件名（不含扩展名），如 'w1d1' */
  id: string
  title: string
  topic: string
  /** 词汇预载页 */
  vocab?: boolean
  /** 复习日 */
  review?: boolean
}

export interface FutureWeek {
  week: number
  title: string
  topic: string
}

// ── 乌克兰语课程 ──

export const ukrainianLessons: LessonMeta[] = [
  // 第1周：名词的性
  { week: 1, day: 1, id: 'w1d1', title: '词汇预载与热身', topic: '本周 97 个词的词义与拼写', vocab: true },
  { week: 1, day: 2, id: 'w1d2', title: '三种性别', topic: '看词尾选 мій/моя/моє 和 він/вона/воно' },
  { week: 1, day: 3, id: 'w1d3', title: '阴性名词', topic: '-а/-я 结尾；你的 твій/твоя/твоє' },
  { week: 1, day: 4, id: 'w1d4', title: '中性名词', topic: 'питання、ім\'я 与不变形外来词' },
  { week: 1, day: 5, id: 'w1d5', title: '看不出性别的词', topic: '-ь、-ість 与 ніч、річ 这类词' },
  { week: 1, day: 6, id: 'w1d6', title: '指人的例外', topic: 'тато、колега、дитина 与判断顺序' },
  { week: 1, day: 7, id: 'w1d7', title: '复习：名词的性', topic: '性别判断、我的 / 你的、代词综合练习', review: true },

  // 第2周：名词的复数
  { week: 2, day: 1, id: 'w2d1', title: '词汇预载与热身', topic: '认熟本周新词，用新词复习性', vocab: true },
  { week: 2, day: 2, id: 'w2d2', title: '这个、这些', topic: 'цей/ця/це/ці，分清「这是桌子」和「这张桌子」' },
  { week: 2, day: 3, id: 'w2d3', title: '阳性复数（一）词尾', topic: '加 -и 还是 -і：студенти, ключі, музеї' },
  { week: 2, day: 4, id: 'w2d4', title: '阳性复数（二）词干变化', topic: 'стіл → столи, день → дні, друг → друзі' },
  { week: 2, day: 5, id: 'w2d5', title: '阴性复数，два 和 дві', topic: 'сумки, площі, речі；两个、三个、四个' },
  { week: 2, day: 6, id: 'w2d6', title: '中性复数和不规则复数', topic: 'вікна, місця, очі, люди, діти, кошенята' },
  { week: 2, day: 7, id: 'w2d7', title: '复习：名词的复数', topic: '三性复数 + цей / наш / два 混合练习', review: true },

  // 第3周：主格与宾格
  { week: 3, day: 1, id: 'w3d1', title: '词汇预载与热身', topic: '本周新词 + 11 个动词的「我」形式', vocab: true },
  { week: 3, day: 2, id: 'w3d2', title: '什么是格；主格', topic: '七格一览、主格的用法、у мене є' },
  { week: 3, day: 3, id: 'w3d3', title: '宾格（一）：不变的词', topic: '东西：阳性、中性和复数都不变' },
  { week: 3, day: 4, id: 'w3d4', title: '宾格（二）：阴性名词', topic: '-а → -у，-я → -ю；-ь 和辅音结尾不变' },
  { week: 3, day: 5, id: 'w3d5', title: '宾格（三）：人和动物', topic: '阳性加 -а / -я；分清 кого 和 що' },
  { week: 3, day: 6, id: 'w3d6', title: '宾格（四）：词干变化和例外', topic: 'кота、пса、тата、колегу；四步判断' },
  { week: 3, day: 7, id: 'w3d7', title: '复习：主格与宾格', topic: '主格宾格混合练习 + 错题对照', review: true },

  // 第4周：综合运用
  { week: 4, day: 1, id: 'w4d1', title: '词汇预载与热身', topic: '职业、交通、衣服、吃喝 + хочу 我想要', vocab: true },
  { week: 4, day: 2, id: 'w4d2', title: '我的家', topic: 'мій/твій/наш/цей 配对，тут/там/ось' },
  { week: 4, day: 3, id: 'w4d3', title: '在城里', topic: 'Тут є… 有什么、有几个，复数与 два/дві' },
  { week: 4, day: 4, id: 'w4d4', title: '人和职业', topic: '主格句型、男女职业词、чи 提问' },
  { week: 4, day: 5, id: 'w4d5', title: '吃喝与购物', topic: '东西做宾语，про + 宾格' },
  { week: 4, day: 6, id: 'w4d6', title: '家人和动物', topic: '人和动物的宾格，词干变化' },
  { week: 4, day: 7, id: 'w4d7', title: '综合测验', topic: '短文阅读 + 性、数、格混合练习', review: true },
]

export const ukrainianFutureWeeks: FutureWeek[] = [
  { week: 5, title: '动词现在时变位', topic: 'Дієвідмінювання дієслів' },
  { week: 6, title: '动词变位巩固 + 日常对话', topic: '简单日常对话' },
  { week: 7, title: '属格与数量', topic: 'Родовий відмінок' },
  { week: 8, title: '形容词性数配合', topic: 'Прикметники' },
  { week: 9, title: '与格', topic: 'Давальний відмінок' },
  { week: 10, title: '工具格', topic: 'Орудний відмінок' },
  { week: 11, title: '方位格', topic: 'Місцевий відмінок' },
  { week: 12, title: '动词过去时', topic: 'Минулий час' },
  { week: 13, title: '动词的体与将来时', topic: 'Вид дієслова. Майбутній час' },
  { week: 14, title: '综合复习', topic: '整合所有语法知识' },
]

export const ukrainianWeekTitles: Record<number, string> = {
  1: '名词的性（Рід іменників）',
  2: '名词的复数（Множина）',
  3: '主格与宾格（Називний і Знахідний відмінок）',
  4: '综合运用：家、城市、职业、购物',
}

// ── 按课程 ID 获取数据 ──

export function getLessonsByCourse(courseId: string) {
  switch (courseId) {
    case 'ukrainian':
      return { lessons: ukrainianLessons, futureWeeks: ukrainianFutureWeeks, weekTitles: ukrainianWeekTitles }
    default:
      return { lessons: [], futureWeeks: [], weekTitles: {} }
  }
}
