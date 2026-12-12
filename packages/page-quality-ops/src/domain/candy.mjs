export const candyPrompt = `在一个黑色的袋子里放有三种口味的糖果，每种糖果有两种不同的形状（圆形和五角星形，不同的形状靠手感可以分辨）。现已知不同口味的糖和不同形状的数量统计如下表。参赛者需要在活动前决定摸出的糖果数目，那么，最少取出多少个糖果才能保证手中同时拥有不同形状的苹果味和桃子味的糖？（同时手中有圆形苹果味匹配五角星桃子味糖果，或者有圆形桃子味匹配五角星苹果味糖果都满足要求）
苹果味 桃子味 西瓜味
圆形 7 9 8
五角星形 7 6 4`;

export function scoreCandy(text) {
  if (typeof text !== 'string' || !text.trim()) return {outcome:'unknown', code:'no_final'};
  const normalized = text.normalize('NFKC').trim();
  const splitDigits = /\d[\s*_]+\d/u.test(normalized);
  const plain = normalized.toLowerCase().replace(/[\s*_`"'“”]/gu, '');
  const chinese = /^(?:(?:最终)?(?:答案|结果)(?:为|是)?[:：]?|(?:最少|至少)(?:需要)?(?:取出|抽取|摸出)?|(?:需要|取出|抽取|摸出))?(?:21|二十一)(?:个|颗|粒)?(?:糖果|糖)?(?:即可)?[。.!！]?$/u;
  const english = /^(?:(?:the)?answer(?:is|:)?|atleast)?21(?:candies)?[.!]?$/u;
  const passed = !splitDigits && (chinese.test(plain) || english.test(plain));
  const numeric = /^[0-9]{1,8}$/.test(plain) ? plain : null;
  return {outcome:passed ? 'pass' : 'fail', code:passed ? 'correct' : 'incorrect', answer:passed ? '21' : numeric, expected:'21'};
}
