# magpie-freepi-hybrid

Một plugin free-pi (`api.freepi.ai`) cho magpie, ghép từ ba plugin đang có:

| Nguồn | Lấy gì |
|---|---|
| [lizimu0/magpie-freepi](https://github.com/lizimu0/magpie-freepi) | nền: tách `protocol / login / relay / plugin`, khoá token theo origin + `redirect: "error"`, deep-merge giữ override model của người dùng, bảng context theo model, dedupe turn bằng sha256, version tự bám `latest` |
| [baijiu666/magpie-FreePI](https://github.com/baijiu666/magpie-FreePI) | kỷ luật lỗi: dán Bearer token làm phương thức đăng nhập thứ hai, `/session/reset` khi `concurrent_session`, 429 `concurrent` chờ `Retry-After`, `402`/`model_requires_credits` → 429 để magpie đổi account, tài liệu mã lỗi |
| [aqiu817/magpie-freepi](https://github.com/aqiu817/magpie-freepi) | cách đọc quota: `/me` → cửa sổ “今日额度” credits (hoặc USD), `resetsAt` UTC; ý tưởng strip promo banner (response-side) |

Provider id vẫn là **`freepi`** để dùng thay trực tiếp cho plugin đang cài.

## Ghi công

Bản này là bản ghép, không phải sản phẩm độc lập: phần lớn mã và tài liệu đến từ ba repo trên (MIT / Apache-2.0), và chúng đến lượt mình là bản dịch ngược giao thức của [free-pi-cli](https://www.npmjs.com/package/free-pi-cli). Không liên kết với free-pi.


## Cài

```sh
magpie plugin add github:van90bg/magpie-freepi-hybrid   # từ GitHub (public)
magpie plugin add ./magpie-freepi-hybrid                # hoặc từ folder đã clone
magpie plugin login freepi                        # chọn "浏览器登录" hoặc "粘贴 Bearer token"
```

Trong app: Plugins → Add → đường dẫn folder, rồi sign in ở dòng freepi.

## Khác biệt so với từng bản gốc

- **Đăng nhập**: hai cách — browser connect flow (`/auth/connect/start` + `/auth/connect/poll`) và dán Bearer token; cả hai đều xác minh bằng `/me` trước khi lưu.
- **Version**: mặc định `0.6.28`, tự nhận `latest` từ `/client-version` và áp ngay cho cả login lẫn chat; gặp `426 upgrade_required` thì refresh version rồi retry một lần.
- **Token safety**: chỉ gửi `authorization` tới đúng origin + prefix của `baseUrl`; mọi request `redirect: "error"`.
- **Giới hạn**: `maxConcurrency: 1` (server free-pi chỉ cho 1 request/account), context theo bảng riêng, output 32 768.
- **Quảng cáo**: một banner cho mỗi user turn (dedupe 60 s theo sha256 body), inline mỗi 5 turn, pixel Gravity chỉ theo host `trygravity.ai|com`.
- **Base URL riêng**: option `baseUrl` hoặc env `FREEPI_BASE_URL`.
- **Lease bền**: `x-session-id` lưu theo `${origin}:${tokenHash}` ở
  `${MAGPIE_FREEPI_DIR:-~/.magpie-freepi}/sessions.json` (0600) nên restart magpie không sinh client
  thứ hai; `401` xoá lease.
- **Fallback 32 model**: chụp từ `/client-version` ngày 2026-12-10, kèm `access`/`usage_x`.
- **Option `direct`**: bỏ proxy chain của magpie (`proxy: false`); mặc định vẫn đi qua chain.
- **Cửa sổ “曝光”**: số banner impression đã báo trong process này (aside, không dùng cho routing).
- **Strip promo banner**: mặc định bỏ đoạn promo `Using free-pi from another tool?` bọc bằng marker vô hình `U+2063/U+2060` khỏi `content`/`reasoning_content` của response JSON/SSE (kể cả marker bị cắt qua delta/chunk); không sửa lịch sử gửi upstream. Tắt bằng option `stripBanner: false`.

## Test

```sh
npm test
```

52 test: kế thừa từ bản nền, cộng test mới cho hai phương thức đăng nhập, merge config giữ override, cửa sổ quota, **session id riêng theo account**, lease bền qua restart, option `direct`, đếm impression và strip promo banner (JSON, SSE, marker split, option tắt).

```sh
npm run check      # 19 kiểm hình dạng gói (một entry, maxConcurrency 1, version ≥ min, fallback ≥ 30 model, không lộ token/đường dẫn máy)
```

## Một account, một group

free-pi từ chối khi một conversation bị gửi bằng account khác ("This conversation belongs to another free-pi account"). Vì plugin để magpie failover giữa các model, **đừng trộn hai account free-pi trong cùng một group**: tách theo vai (`group/reviewer` dùng account 1, `group/reviewer-2` dùng account 2).

## License

MIT.
