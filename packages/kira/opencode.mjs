// OpenCode 1.x（以及 magpie 的插件宿主）只认插件函数：导出里只要有一个非函数，
// 1.x 就会拒绝加载整个包。所以 1.x 的入口是这一层薄壳，OpenCode 2.x 载入 opencode2.mjs。
export { KiraAuthPlugin } from './index.mjs'
