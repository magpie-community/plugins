# magpie-aipy

爱派 AiPy（Trustoken）for magpie：四种登录入口、带单价的模型目录、灵石余额、自动签到、每日任务、活动中心与会员等级。

Install:

```powershell
magpie plugin add github:nircikt/magpie-aipy
magpie provider on aipy
```

Verify with: `magpie plugin list`, `magpie providers`, `magpie provider test aipy`, `magpie models`.

Sign in from the provider card using **本机会话导入**, **手机号登录（弹窗）**, **浏览器登录**, or **从备份恢复账号**. The plugin then loads live models, pricing, balance, check-in status, tasks, activities, and membership level.

Invite rewards are **1,000 灵石 / 人** for the inviter (`quota_for_inviter=5,000,000`); the plugin does not send invitations for you.

Provider options:

- `invite-first`: use the current saved invite code for new sign-ups.
- `mark-relogin`: mark an account with an expired login token as needing re-login; disabled by default so permanent gateway tokens can still call models.

Development: `node scripts/check.mjs && node --test tests/*.test.mjs`

MIT，见 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md)。
