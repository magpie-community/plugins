# Sub2API Account

This provider adds account-level Sub2API subscription windows to Magpie. Use it when the subscription is visible in the Sub2API dashboard but the model key's usage endpoint does not report it. Relay Pool can already read usage exposed to the model key. Both integrations use the same subscription allowance if configured for the same subscription.

1. Select **Sub2API Account** in Magpie, then choose the email and password sign-in.
2. Enter the HTTPS URL of your own Sub2API instance, the subscription group number, the existing model API key for that group, and the protocol it serves.
3. Sign in with your Sub2API dashboard account. The selected subscription's limits, current usage and reset times appear on the quota card when the server provides them.

The group number is selected manually. Check the key's group in Sub2API before using the window for routing. The plugin uses the API key for model discovery and inference. Dashboard credentials go only to the configured HTTPS origin, and quota requests use the access token from sign-in. The password is used during sign-in and is not saved by the plugin. Magpie saves the model key and the access and refresh tokens as part of its account credentials. The access-token-only sign-in does not renew; use it if you already have an access token and only need a temporary quota reading. Interactive challenges such as TOTP are not handled by the email and password form.

The live account test used Magpie 0.1.6643 and Sub2API 0.2.29 with a separate database, test account and seeded subscription counters. Login, model discovery, token rotation, and the three quota windows with reset timestamps were verified. That test did not send a model-generation request. The quota card and the host-managed renewal were verified in Magpie.

## 中文

通过面板账号读取 Sub2API 的日、周、月订阅额度和重置时间，模型发现和调用继续使用用户提供的 API Key。Relay Pool 读取模型 Key 可见的用量。两个入口指向同一份订阅时，共用该订阅额度。

在 Magpie 里选择 **Sub2API Account**，填写自建站点的 HTTPS 地址、模型 Key 所属的订阅分组编号、API Key 和站点支持的模型协议，再登录面板账号。分组编号由用户指定，请在 Sub2API 的密钥页面核对。日、周、月额度和重置时间以接口实际提供的字段为准。

密码只用于登录。Magpie 的账号凭据保存模型 Key、访问令牌和刷新令牌。单独导入的访问令牌只能临时读额度；邮箱密码表单不处理交互式二步验证。
