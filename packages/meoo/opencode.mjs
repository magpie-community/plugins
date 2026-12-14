// OpenCode 1.x（以及 magpie 插件宿主）的入口。
//
// OpenCode 1.x 会把 main 的每个导出当作一个插件函数；index.mjs 里的 `_internal`
// 是测试与派生用的对象，不能出现在这里，否则整个包会被拒绝加载。
// OpenCode 2.x 走 exports["."] 的 opencode2.mjs，它再回到这里取插件函数。
export { MeooAuthPlugin } from "./index.mjs"