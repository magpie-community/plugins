# Magpie 用 Monoize プロバイダープラグイン

[English](README.md) · [简体中文](README.zh.md) · [繁體中文](README.zh-TW.md)

Monoize は Rust で書かれた AI API ゲートウェイです。
OpenAI Responses、Chat Completions、Anthropic Messages、Gemini GenerateContent の間でプロトコルを変換します。
1 つの論理モデルを複数の上流 Channel にルーティングし、同じプロセス内で管理コンソールを提供します。

このプラグインは、1 つ以上の Monoize インスタンスを [Magpie](https://usemagpie.ai/) に接続するサードパーティ製アダプターです。
各アカウントに Monoize のアドレスと API キーを指定します。
Magpie は OpenCode v1 のプロバイダー形式とパスワード入力を使用します。
このパッケージには OpenCode 2 用のアダプターも含まれています。

## インストールとログイン

コミュニティのパッケージが配布されるまでは、このプラグインディレクトリの絶対パスを追加してください。

```bash
magpie plugin add /absolute/path/to/plugin-directory
```

コミュニティがパッケージを受け入れて配布した後は、パッケージ名でインストールできます。
Magpie のプラグイン画面で `Monoize` を検索することもできます。

```bash
magpie plugin add @magpie-community/opencode-monoize-auth
```

ログインしてプロバイダーを更新します。

```bash
magpie plugin login monoize
magpie provider refresh monoize
```

ローカルフォルダーを使う場合、Magpie はそこから直接読み込むため、ディレクトリを同じ場所に保持してください。
案内に従って Monoize のアドレスと API キーを入力します。
例えば `http://localhost:8080` または `https://monoize.example.com/v1` を指定します。
アドレスにはデプロイ先のサブパスを含めることができます。
プラグインはアカウントの保存前に `GET /v1/models` でキーを検証します。
Magpie はキーをプラグイン認証ストアに保存します。
アプリでログインした場合は、Monoize プロバイダー画面でモデルを取得してください。
OpenCode 2 はキーを保存してからモデルを検出します。ログイン時にキーは検証されません。
ターミナル画面では入力中のキーが表示される場合があります。

別のキーやインスタンスを追加するには、ログインを繰り返します。
アカウントを追加した後は、プロバイダーのモデル一覧を更新してください。
すべてのアカウントは `monoize` プロバイダーのモデルプールを共有します。
Magpie はモデル ID を一覧に含むアカウントへリクエストをルーティングします。
異なるインスタンスで同じ ID を使うモデルは、互換性のあるものにしてください。
互換性がない場合は、Magpie で各アカウントのモデルを選択してください。

## モデルとリクエスト

プラグインは各キーで利用できるモデルを一覧表示します。
`GET /v1beta/models` が入力と出力の制限を返す場合は、その値も読み取ります。
`claude-*` は既定で Messages を使用します。
GPT-5、GPT-6、`o` シリーズ、Codex は Responses を使用します。
その他のモデル ID は既定で Chat Completions を使用します。
初期推論設定もモデル ID から推定するため、独自の別名は Magpie での調整が必要な場合があります。

プラグインは Chat Completions、Responses、Messages を Magpie に通知します。
Magpie は Gemini クライアントのリクエストを通知されたプロトコルに変換してから Monoize に転送します。
Magpie は通知されたプロトコルの対応リクエストをそのまま中継できます。
Monoize は設定されたルーティング、変換、モデル制限を引き続き適用します。
モデル一覧にはチャットに対応しないモデルも含まれる場合があります。
クライアントとタスクに適したモデルだけを選択してください。

## 残高と制限

Magpie のアカウント画面と `magpie quota` でウォレット残高を確認できます。
API キーでサブアカウントが有効な場合は、その残高を表示します。
それ以外の場合はキーの所有者の残高を表示します。
無制限の残高は `Unlimited` と表示します。
残高は参考情報であり、ゼロになってもアカウントは無効になりません。
有効なプランや無料モデルでは、引き続きリクエストできる場合があります。
API キーの残高エンドポイントはプランの使用量を返さないため、プラグインはプラン枠を表示しません。
プランの使用量と実際の請求額は Monoize のダッシュボードで確認してください。
