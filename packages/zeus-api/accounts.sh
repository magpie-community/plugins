#!/bin/sh
# The menu only reads the selection. Magpie handles all sign-in prompts.
usage() {
    printf '%s\n' '用法  sh accounts.sh [zeus-api|codex|claude|gemini|copilot]' >&2
    exit 2
}

add_account() {
    case "$1" in
        zeus-api)
            printf '%s\n' '仅在 Magpie 提示时输入 Zeus 密钥。请勿输入其他厂商的密钥。'
            magpie plugin login zeus-api || return 1
            if ! magpie provider refresh zeus-api; then
                printf '%s\n' '宙斯已登录。模型刷新失败，请在供应商卡片上点击「获取模型」重试。' >&2
                return 3
            fi
            ;;
        codex|claude|gemini|copilot)
            printf '%s\n' '请仅在厂商官方页面授权，按 Magpie 提示完成登录。'
            magpie accounts add "$1" || return 1
            ;;
        *) usage ;;
    esac
    printf '请在 Magpie 的 Agent 页选择 %s/ 开头的模型。\n' "$1"
}

[ "$#" -le 1 ] || usage
if ! command -v magpie >/dev/null 2>&1; then
    printf '%s\n' '未在 PATH 中找到 magpie。请安装 Magpie 并启用命令行后重试。' >&2
    exit 1
fi
if [ "$#" -eq 1 ]; then
    add_account "$1"
    exit "$?"
fi

while :; do
    printf '\n%s\n\n' '  magpie-zeus   添加账号'
    printf '%s\n' '  1   宙斯 Zeus API Key' \
        '  2   ChatGPT' \
        '  3   Claude（需保留本机 Claude Code）' \
        '  4   Gemini Code Assist（需符合条件的 Google Cloud 项目）' \
        '  5   GitHub Copilot' \
        '  0   退出'
    printf '\n  可直接添加官方账号。请选择 [0-5] '
    IFS= read -r choice || exit 0
    case "$choice" in
        0) exit 0 ;;
        1) provider=zeus-api ;;
        2) provider=codex ;;
        3) provider=claude ;;
        4) provider=gemini ;;
        5) provider=copilot ;;
        *) printf '%s\n' '请输入 0 到 5 之间的数字。' >&2; continue ;;
    esac
    add_account "$provider"
    if [ "$?" -eq 1 ]; then
        printf '%s\n' '本次登录未完成。请查看上方 Magpie 的提示，可重新选择。' >&2
    fi
done
