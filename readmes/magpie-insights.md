# Insights for magpie

English | [简体中文](README.zh-CN.md)

A page in magpie for your usage and accounts. It can also tell which model an account really answers with.

<p align="center"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/hero-en.webp" alt="Insights for magpie: the Overview, an account found to answer with another model, and the phone layout" width="100%"></p>

## What it does

- Checks whether an account swaps the model you picked for another. You can check several accounts and models together; the ones that do not fit are marked, with the model they look like. A subscription account that does not fit can be paused right there.
- Shows which projects, sessions and models your money goes to, what made today cost more than yesterday, and roughly what the month will come to.
- Shows how much of each account's quota is left, about when it runs out and when it resets.
- Shows why requests failed and which failures you need to do something about.
- Opens your Claude Code and Codex sessions with the cost of each question, pictures and diagrams included, and shows what every subagent did and what it cost. A session that is still running refreshes by itself.
- Has an AI assistant you can ask instead of looking. It can read your conversations and tell you what got done today, or change magpie's configuration after showing you the change.
- Turns a stretch of your records into a set of pictures, the report card, to send to friends.

<table>
<tr><td colspan="2"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/checks-en.webp" alt="Model checks"></td></tr>
<tr><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/overview-en.webp" alt="Overview"></td><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/usage-en.webp" alt="Usage"></td></tr>
<tr><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/analysis-en.webp" alt="Analysis"></td><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/requests-en.webp" alt="Requests &amp; sessions"></td></tr>
<tr><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/accounts-en.webp" alt="Accounts &amp; limits"></td><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/ai-en.webp" alt="AI assistant"></td></tr>
<tr><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/overview-dark-en.webp" alt="Dark theme"></td><td width="50%" valign="top" align="center"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/phone-en.webp" width="200" alt="On a phone"></td></tr>
</table>

## Install

Search for Insights on magpie's Plugins page, or [open it here](https://usemagpie.ai/p/magpie-insights), and press Install. On the command line it is `magpie plugin add magpie-insights`.

It then sits in the sidebar as Insights. Requires magpie 0.1.2836 or later.

## Notes

- Usage records are kept on your own computer. Conversations are read from it too, and you can turn that off in Settings.
- What you ask the AI assistant or a model check goes through magpie to the model in question. A check uses some of the account's quota and runs only when you start it.
- A check's result is a statistical judgement. Take it as a hint, not as proof.

[Everything it shows](https://github.com/vika2603/magpie-insights/blob/main/docs/reference.md#what-it-shows) · [Settings](https://github.com/vika2603/magpie-insights/blob/main/docs/reference.md#configuration) · [Privacy](https://github.com/vika2603/magpie-insights/blob/main/docs/reference.md#privacy) · [Troubleshooting](https://github.com/vika2603/magpie-insights/blob/main/docs/reference.md#troubleshooting) · [Development](https://github.com/vika2603/magpie-insights/blob/main/docs/reference.md#development)

MIT license. The report card's music is a part of [First Light Particles](https://opengameart.org/content/first-light-particles-%E2%80%93-cc0-atmospheric-pianoambient-track) by Yoiyami (CC0 1.0).
