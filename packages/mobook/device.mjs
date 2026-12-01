// 设备身份：只生成固定的 deviceToken 与客户端名，**不读取本机硬件**。
//
// 评审结论（2026-11-30）：硬件序列号读出来只写进 metadata，没有任何请求会发送它，
// 所以不再探测硬件（PowerShell / ioreg / system_profiler / dmi 全部删除）：
//   - 手机号登录：deviceToken 由手机号派生，同一账号在任何机器上都是同一台客户端；
//   - 粘贴 Cookie：纯复用登录态，不登记设备；
//   - 导入本机客户端：沿用客户端自己的登录态，不登记设备。
import { createHash } from 'node:crypto'

// deviceIdFrom 生成客户端的 deviceToken（43 字符 base64url：服务端把它当作不透明设备号）。
// 只写进本地 metadata，登录取 token 时作为 deviceToken 提交，用来登记一台独立客户端。
export function deviceIdFrom(seed) {
  const digest = createHash('sha256').update('device-token|' + String(seed ?? '').trim(), 'utf8').digest()
  return digest.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '').slice(0, 43)
}

// windowsClientName 生成“本地客户端名称”，采用 Windows 自动命名格式（DESKTOP-XXXXXXX）。
// 中间 7 位是用户名（账号 uid / 手机号）做一次 MD5 后的前 7 位（大写十六进制），因此：
//   - 同一个用户永远是同一个名称（换机器也不变），插件每次登录都能复用这台客户端；
//   - 不同用户名称不同，不会互相顶掉对方的客户端。
// 只写进本地 metadata，绝不发给墨宝；登录后登记客户端时作为 botName 提交。
export function windowsClientName(seed) {
  const text = String(seed ?? '').trim() || 'magpie'
  const digest = createHash('md5').update(text, 'utf8').digest('hex').toUpperCase()
  return 'DESKTOP-' + digest.slice(0, 7)
}
