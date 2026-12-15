import Cocoa
import ApplicationServices
import Darwin
import Foundation

// MARK: - CLI Argument Parsing Helpers

let cliArgs = Array(CommandLine.arguments.dropFirst())
let tStart = CFAbsoluteTimeGetCurrent()

func sanitizeHostAppEnvHint(_ raw: String?) -> String {
    guard let s = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else {
        return ""
    }
    let base = URL(fileURLWithPath: s).lastPathComponent
    let cleaned = String(base.unicodeScalars.filter { $0.value >= 0x20 && $0.value < 0x7F })
        .trimmingCharacters(in: .whitespacesAndNewlines)
    if cleaned.isEmpty || cleaned.lowercased().hasPrefix("python") {
        return ""
    }
    return String(cleaned.prefix(64))
}

func detectResponsibleHostApp(envHint: String? = ProcessInfo.processInfo.environment["GEMINI_AGENT_HOST_APP"]) -> String {
    var curPid = getppid()
    var outermostApp = ""
    var fallbackProc = ""
    for _ in 0..<14 {
        if curPid <= 1 { break }
        var matchedApp = ""
        if let app = NSRunningApplication(processIdentifier: curPid),
           let url = app.bundleURL, url.pathExtension == "app" {
            matchedApp = url.lastPathComponent
        }
        var pathBuf = [CChar](repeating: 0, count: 4096)
        let len = proc_pidpath(curPid, &pathBuf, UInt32(pathBuf.count))
        if len > 0 {
            let p = String(cString: pathBuf)
            if matchedApp.isEmpty, let r = p.range(of: ".app/") {
                let appPath = String(p[..<r.lowerBound]) + ".app"
                matchedApp = URL(fileURLWithPath: appPath).lastPathComponent
            }
            if fallbackProc.isEmpty {
                fallbackProc = URL(fileURLWithPath: p).lastPathComponent
            }
        }
        if !matchedApp.isEmpty && !matchedApp.lowercased().hasPrefix("python") {
            // 沿进程树向上持续取最外层 .app（跳过 Python.framework/Resources/Python.app），精准命中最外层宿主如 Magpie.app
            outermostApp = matchedApp
        } else if !matchedApp.isEmpty && outermostApp.isEmpty {
            outermostApp = matchedApp
        }
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, curPid]
        var kp = kinfo_proc()
        var kpSize = MemoryLayout<kinfo_proc>.size
        if sysctl(&mib, 4, &kp, &kpSize, nil, 0) != 0 || kpSize == 0 {
            break
        }
        let nextPid = kp.kp_eproc.e_ppid
        if nextPid == curPid || nextPid <= 1 { break }
        curPid = nextPid
    }
    if !outermostApp.isEmpty && !outermostApp.lowercased().hasPrefix("python") {
        return outermostApp
    }
    // 若常驻守护进程已通过 start_new_session 脱离会话被 PID 1 收养（父链仅剩 Python.app），回退至启动时记录的宿主提示
    let hint = sanitizeHostAppEnvHint(envHint)
    if !hint.isEmpty { return hint }
    if !outermostApp.isEmpty { return outermostApp }
    return fallbackProc.isEmpty ? "Host App (e.g. Magpie.app / Terminal)" : fallbackProc
}

func missingAccessibilityMessage(hostApp: String) -> String {
    let helperPath = CommandLine.arguments.first ?? "gemini-agent-ax"
    return "macOS Accessibility permission is required: enable \(hostApp) in System Settings -> Privacy & Security -> Accessibility (if it still fails after enabling, restart \(hostApp) or also allow \(helperPath)). Quick command: open \"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility\""
}

func elapsedMs() -> Double {
    return ((CFAbsoluteTimeGetCurrent() - tStart) * 10000.0).rounded() / 10.0
}

func parseFlagValue(_ flag: String) -> String? {
    var i = 1
    while i < cliArgs.count {
        if cliArgs[i] == flag, i + 1 < cliArgs.count {
            return cliArgs[i + 1]
        }
        i += 1
    }
    return nil
}

func parseMultiFlagValues(_ flag: String) -> [String] {
    var out: [String] = []
    var i = 1
    while i < cliArgs.count {
        if cliArgs[i] == flag, i + 1 < cliArgs.count {
            out.append(cliArgs[i + 1])
            i += 2
        } else {
            i += 1
        }
    }
    return out
}

func hasFlag(_ flag: String) -> Bool {
    return cliArgs.contains(flag)
}

func parsePolicy() -> RunPolicy {
    if let raw = parseFlagValue("--policy"), let p = RunPolicy(rawValue: raw) {
        return p
    }
    return .strictBackground
}

@main
struct GeminiAgentAXEntry {
    static func main() {
        // 统一单一顶层出口：保证所有子命令作用域内的 `defer { restoreSidebarScroll(...) }` 100% 正常执行后再退出！
        let res = dispatchCommand()
        emitAndExit(res)
    }
}

func dispatchCommand() -> JSONResult {
    guard let cmd = cliArgs.first else {
        return JSONResult(
            ok: false,
            code: HelperExitCode.invalidArgs.rawValue,
            error: "用法: gemini-agent-ax <self-test|check|resolve-mount|conv-status|send|stop|prepare-slot> [options]"
        )
    }

    // MARK: - Zero-UI Pure Self-Test Command (for CI & unit tests)

    if cmd == "self-test" {
        var failures: [String] = []

        // 1. Protobuf field 4 解析
        let pbSample = Data([0x22, 0x05, 0x75, 0x73, 0x65, 0x72, 0x32]) // field 4 = "user2"
        if parseActiveUserAliasFromAccountConfigData(pbSample) != "user2" {
            failures.append("protobuf_field4_parse")
        }
        let pbBad = Data([0x22, 0x05, 0xFF, 0xFF]) // truncated
        if parseActiveUserAliasFromAccountConfigData(pbBad) != nil {
            failures.append("protobuf_truncated_must_fail")
        }

        // 2. 五态徽标精确段分类 + 对抗标题防误分类
        if classifySidebarBadge("测试会话，将在恢复联网后发送") != .pendingSend { failures.append("badge_pending_zh") }
        if classifySidebarBadge("Task, will send when back online") != .pendingSend { failures.append("badge_pending_en") }
        if classifySidebarBadge("任务失败") != .failed { failures.append("badge_failed_zh") }
        if classifySidebarBadge("My task, Failed") != .failed { failures.append("badge_failed_en") }
        if classifySidebarBadge("Needs attention") != .needsAttention { failures.append("badge_attention_en") }
        if classifySidebarBadge("进行中") != .inProgress { failures.append("badge_inprogress_zh") }
        if classifySidebarBadge("普通标题") != .none { failures.append("badge_none") }
        // 对抗普通会话标题：绝不能因为标题包含 failed / pending send / running / prefix 短语而误判徽标！
        if classifySidebarBadge("Fix failed login") != .none { failures.append("badge_title_failed_false_positive") }
        if classifySidebarBadge("Design pending send flow") != .none { failures.append("badge_title_pending_false_positive") }
        if classifySidebarBadge("Explain running processes") != .none { failures.append("badge_title_running_false_positive") }
        if classifySidebarBadge("排查失败原因与正在运行的脚本") != .none { failures.append("badge_title_zh_false_positive") }
        if classifySidebarBadge("将在恢复联网后发送功能设计") != .none { failures.append("badge_prefix_pending_zh_fp") }
        if classifySidebarBadge("Could not complete the API design") != .none { failures.append("badge_prefix_failed_en_fp") }
        if classifySidebarBadge("Design, will send when back online architecture") != .none { failures.append("badge_prefix_pending_en_fp") }
        if classifySidebarBadge("Failed, In progress") != .unknown { failures.append("badge_conflict_must_be_unknown") }

        // 7. 现场目录 dev:ino 校验与账号契约纯函数测试
        var tmpSt = stat()
        if lstat("/tmp", &tmpSt) == 0 {
            if verifyProjectDevInoStrict(projectDir: "/tmp", expectedDevIno: "\(tmpSt.st_dev):\(tmpSt.st_ino)") {
                failures.append("dev_ino_must_reject_symlink")
            }
        }
        var realSt = stat()
        if lstat("/private/tmp", &realSt) == 0 {
            let goodKey = "\(realSt.st_dev):\(realSt.st_ino)"
            if !verifyProjectDevInoStrict(projectDir: "/private/tmp", expectedDevIno: goodKey) {
                failures.append("dev_ino_accept_valid_dir")
            }
            if verifyProjectDevInoStrict(projectDir: "/private/tmp", expectedDevIno: "0:0") {
                failures.append("dev_ino_reject_mismatch")
            }
        }
        if !matchesExpectedAccount("user2", actualAccount: "user2") ||
           matchesExpectedAccount("user2", actualAccount: "user1") ||
           matchesExpectedAccount("user2", actualAccount: nil) {
            failures.append("expected_account_guard")
        }
        if isAllowOnceButtonStrict(id: "", title: "allow, always", desc: "") {
            failures.append("reject_allow_comma_always")
        }

        // 3. 停止确认徽标白名单（严格拒绝 pendingSend / unknown / inProgress / needsAttention）
        if isStableStoppedBadge(.pendingSend) || isStableStoppedBadge(.unknown) || isStableStoppedBadge(.inProgress) || isStableStoppedBadge(.needsAttention) {
            failures.append("stop_badge_must_reject_non_stable")
        }
        if !isStableStoppedBadge(.none) || !isStableStoppedBadge(.unread) || !isStableStoppedBadge(.failed) {
            failures.append("stop_badge_accept_stable")
        }

        // 4. 工具确认严格排斥「始终允许 / 允许整个会话 / Allow all」，且要求一次性明示或同卡存在始终允许对照选项
        if isAllowOnceButtonStrict(id: "", title: "始终允许", desc: "") { failures.append("reject_always_zh") }
        if isAllowOnceButtonStrict(id: "", title: "Always Allow", desc: "") { failures.append("reject_always_en") }
        if isAllowOnceButtonStrict(id: "", title: "Allow for this session", desc: "") { failures.append("reject_session_en") }
        if isAllowOnceButtonStrict(id: "", title: "Allow", desc: "Allow all tools") { failures.append("reject_allow_all_desc") }
        if !isAllowOnceButtonStrict(id: "tab_stop_允许一次", title: "允许一次", desc: "") { failures.append("accept_explicit_allow_once_zh") }
        if !isAllowOnceButtonStrict(id: "", title: "Allow once", desc: "") { failures.append("accept_allow_once_en") }
        // 卡片上下文防误点测试：孤立裸 "Allow" / "允许" 无对照始终允许按钮时必须拒绝！
        if pickAllowOnceButtonIndexForTest([(id: "", title: "Allow", desc: ""), (id: "", title: "Deny", desc: "")]) != nil {
            failures.append("reject_ambiguous_bare_allow_without_sibling")
        }
        if pickAllowOnceButtonIndexForTest([(id: "tab_stop_允许", title: "允许", desc: ""), (id: "", title: "拒绝", desc: "")]) != nil {
            failures.append("reject_ambiguous_bare_zh_without_sibling")
        }
        if pickAllowOnceButtonIndexForTest([
            (id: "tab_stop_允许", title: "允许", desc: ""),
            (id: "", title: "始终允许", desc: ""),
            (id: "", title: "拒绝", desc: ""),
        ]) != 0 {
            failures.append("accept_bare_zh_with_permanent_sibling")
        }
        // 严格拒绝否定型文案（如 Don't allow all / Deny all / Never allow / 不允许全部）充当永久允许对照按钮！
        if pickAllowOnceButtonIndexForTest([
            (id: "", title: "Allow", desc: ""),
            (id: "", title: "Don't allow all", desc: ""),
        ]) != nil {
            failures.append("reject_dont_allow_all_as_permanent_sibling")
        }
        if pickAllowOnceButtonIndexForTest([
            (id: "", title: "Allow", desc: ""),
            (id: "", title: "Never allow", desc: ""),
        ]) != nil {
            failures.append("reject_never_allow_as_permanent_sibling")
        }
        if pickAllowOnceButtonIndexForTest([
            (id: "", title: "允许", desc: ""),
            (id: "", title: "不允许全部", desc: ""),
        ]) != nil {
            failures.append("reject_zh_neg_all_as_permanent_sibling")
        }
        if pickAllowOnceButtonIndexForTest([
            (id: "", title: "Allow", desc: ""),
            (id: "", title: "Always Allow", desc: ""),
            (id: "", title: "Deny", desc: ""),
        ]) != 0 {
            failures.append("accept_bare_en_with_always_allow_sibling")
        }
        // 验证 tab_stop_* 合法永久允许 ID 不被 "stop" 误伤，且待点击按钮自身的否定文案必须被拦截
        if pickAllowOnceButtonIndexForTest([
            (id: "tab_stop_allow", title: "Allow", desc: ""),
            (id: "tab_stop_always_allow", title: "Always Allow", desc: ""),
        ]) != 0 {
            failures.append("accept_tab_stop_always_allow_id")
        }
        if pickAllowOnceButtonIndexForTest([
            (id: "tab_stop_允许", title: "允许", desc: ""),
            (id: "tab_stop_始终允许", title: "始终允许", desc: ""),
        ]) != 0 {
            failures.append("accept_tab_stop_zh_always_id")
        }
        if isExplicitAllowOnceButton(id: "tab_stop_allow_once", title: "Never allow", desc: "") {
            failures.append("reject_button_self_never_allow")
        }
        if isExplicitAllowOnceButton(id: "", title: "Allow once", desc: "Don't allow") {
            failures.append("reject_button_self_dont_allow_desc")
        }
        if isBareAllowCandidateButton(id: "tab_stop_允许", title: "不允许", desc: "") {
            failures.append("reject_button_self_zh_neg")
        }

        // 5. 写回核对必须精确一致，且草稿回滚零容忍空白差异
        if promptReadbackMatches(expected: "hello world", actual: "hello") { failures.append("readback_exact_mismatch") }
        if !promptReadbackMatches(expected: "hello world", actual: "  hello world \n") { failures.append("readback_exact_match") }
        if draftExactMatchesForRollback(expected: "hello world", actual: "hello world\n") { failures.append("rollback_reject_trailing_newline") }
        if !draftExactMatchesForRollback(expected: "hello world", actual: "hello world") { failures.append("rollback_accept_identical") }

        // 6. 路径边界保护与同名 basename 歧义检测
        if isAllowedMountRoot("/") || isAllowedMountRoot("/Users") || isAllowedMountRoot("/tmp") {
            failures.append("forbidden_mount_roots")
        }
        if isPath("/Users/a/proj2", under: "/Users/a/proj") {
            failures.append("path_prefix_boundary")
        }
        if !hasDuplicateFolderBasename(targetCanonical: "/Users/a/client1/app", connectedFolders: ["/Users/a/client1/app", "/Users/a/client2/app"]) {
            failures.append("dup_basename_detect")
        }
        if hasDuplicateFolderBasename(targetCanonical: "/Users/a/client1/app", connectedFolders: ["/Users/a/client1/app", "/Users/a/client2/web"]) {
            failures.append("dup_basename_false_positive")
        }

        // 7. 槽位标题清洗与侧边栏标题精确匹配（防止 `[GA] app #2` 误匹配 `[GA] app`）
        if sanitizeSlotTitle("  [GA]   demo\n\tapp  ") != "[GA] demo app" {
            failures.append("sanitize_slot_title_whitespace")
        }
        if sanitizeSlotTitle(String(repeating: "a", count: 80)).count != 64 {
            failures.append("sanitize_slot_title_truncate")
        }
        if !sidebarDescMatchesTitle("[GA] demo", expectedTitle: "[GA] demo") {
            failures.append("sidebar_title_exact")
        }
        if !sidebarDescMatchesTitle("[GA] demo, 未读", expectedTitle: "[GA] demo") {
            failures.append("sidebar_title_comma_badge")
        }
        if !sidebarDescMatchesTitle("[GA] demo · 进行中", expectedTitle: "[GA] demo") {
            failures.append("sidebar_title_dot_badge")
        }
        if sidebarDescMatchesTitle("[GA] demo #2", expectedTitle: "[GA] demo") {
            failures.append("sidebar_title_reject_numbered_suffix")
        }
        if sidebarDescMatchesTitle("[GA] demo extra", expectedTitle: "[GA] demo") {
            failures.append("sidebar_title_reject_space_suffix")
        }
        if detectResponsibleHostApp().isEmpty {
            failures.append("host_app_detect_empty")
        }
        if sanitizeHostAppEnvHint("/Applications/Magpie.app") != "Magpie.app" {
            failures.append("host_app_env_hint_parse")
        }
        if !sanitizeHostAppEnvHint("Python.app").isEmpty {
            failures.append("host_app_env_hint_skip_python")
        }

        let passed = failures.isEmpty
        return JSONResult(
            ok: passed,
            code: passed ? 0 : 1,
            message: passed ? "all native self-tests passed" : "self-tests failed: \(failures.joined(separator: ","))",
            error: passed ? nil : failures.joined(separator: ","),
            elapsed_ms: elapsedMs()
        )
    }

    let policy = parsePolicy()

    // 原生层硬边界：
    // 1) 除显式维护命令 prepare-slot 与 rename-slot 外，一律禁止 --policy explicit-setup；
    // 2) prepare-slot 与 rename-slot 属于显式维护命令，在 strict-background 策略下一律前置硬拒（早于 TCC 探针）。
    if cmd != "prepare-slot" && cmd != "rename-slot" && policy == .explicitSetup {
        return JSONResult(
            ok: false,
            code: HelperExitCode.strictBackgroundBlocked.rawValue,
            policy: policy.rawValue,
            error: "Subcommand \(cmd) does not allow explicit-setup policy (only prepare-slot and rename-slot are permitted)",
            submission_state: cmd == "send" ? SubmissionOutcomeState.preSendFailed.rawValue : nil,
            elapsed_ms: elapsedMs()
        )
    }
    if (cmd == "prepare-slot" || cmd == "rename-slot") && policy != .explicitSetup {
        return JSONResult(
            ok: false,
            code: HelperExitCode.strictBackgroundBlocked.rawValue,
            policy: policy.rawValue,
            error: "\(cmd) opens sidebar/folder menus and is blocked under strict-background policy; pass --policy explicit-setup explicitly",
            elapsed_ms: elapsedMs()
        )
    }

    // MARK: - Read-Only Mount Resolution (No AX permission needed)

    if cmd == "resolve-mount" {
        guard let targetDir = parseFlagValue("--dir"), !targetDir.isEmpty else {
            return JSONResult(ok: false, code: HelperExitCode.invalidArgs.rawValue, error: "resolve-mount requires --dir")
        }
        let absDir = canonicalPath(targetDir)
        let acct = resolveAccountAndConnectedFolders()
        if acct.state == .ambiguousOrMissing {
            return JSONResult(
                ok: false,
                code: HelperExitCode.accountAmbiguous.rawValue,
                error: acct.error ?? "Unable to uniquely identify active Gemini.app account",
                account_state: acct.state.rawValue,
                active_user_alias: acct.alias,
                connected_folders: [],
                target_dir: absDir,
                elapsed_ms: elapsedMs()
            )
        }
        if let best = findBestConnectedRoot(targetCanonical: absDir, roots: acct.connectedFolders) {
            let mode = (best == absDir) ? "exact" : "parent"
            return JSONResult(
                ok: true,
                code: 0,
                message: mode == "exact" ? "Target directory is directly authorized" : "Matched authorized parent folder: \(best)",
                account_state: acct.state.rawValue,
                active_user_alias: acct.alias,
                connected_folders: acct.connectedFolders,
                folder_mode: mode,
                mount_dir: best,
                target_dir: absDir,
                elapsed_ms: elapsedMs()
            )
        }
        return JSONResult(
            ok: false,
            code: HelperExitCode.unmountedOrNoSlot.rawValue,
            error: "Target directory \(absDir) is not authorized in Gemini.app for active account (\(acct.alias ?? "unknown")). Please connect this folder (or a parent folder) in Gemini.app first.",
            account_state: acct.state.rawValue,
            active_user_alias: acct.alias,
            connected_folders: acct.connectedFolders,
            folder_mode: "unconnected",
            mount_dir: "",
            target_dir: absDir,
            elapsed_ms: elapsedMs()
        )
    }

    // MARK: - Check (Read-Only Environment & TCC Probe)

    let trusted = AXIsProcessTrusted()

    if cmd == "check" {
        let installed = FileManager.default.fileExists(atPath: kGeminiAppPath)
        let app = getGeminiApp()
        let running = (app != nil)
        let acct = resolveAccountAndConnectedFolders()
        var hasWindow: Bool? = nil
        var hasSidebar: Bool? = nil
        if trusted, let runningApp = app {
            let axApp = AXUIElementCreateApplication(runningApp.processIdentifier)
            if let mw = getMainWindow(axApp) {
                hasWindow = true
                hasSidebar = hasAnySidebarConversation(mw)
            } else {
                hasWindow = false
                hasSidebar = false
            }
        }
        if !trusted {
            let hostApp = detectResponsibleHostApp()
            return JSONResult(
                ok: false,
                code: HelperExitCode.missingAccessibility.rawValue,
                error: missingAccessibilityMessage(hostApp: hostApp),
                trusted: false,
                host_app: hostApp,
                gemini_installed: installed,
                gemini_running: running,
                account_state: acct.state.rawValue,
                active_user_alias: acct.alias,
                connected_folders: acct.connectedFolders,
                elapsed_ms: elapsedMs()
            )
        }
        let hostApp = detectResponsibleHostApp()
        let ok = installed && acct.state != .ambiguousOrMissing
        return JSONResult(
            ok: ok,
            code: ok ? 0 : (installed ? HelperExitCode.accountAmbiguous.rawValue : HelperExitCode.appUnavailable.rawValue),
            message: ok ? "Environment and Accessibility permission ready" : (acct.error ?? "Gemini.app is not installed at /Applications/Gemini.app"),
            error: ok ? nil : (acct.error ?? "Gemini.app is not installed at /Applications/Gemini.app"),
            trusted: true,
            host_app: hostApp,
            gemini_installed: installed,
            gemini_running: running,
            main_window_available: hasWindow,
            sidebar_visible: hasSidebar,
            account_state: acct.state.rawValue,
            active_user_alias: acct.alias,
            connected_folders: acct.connectedFolders,
            elapsed_ms: elapsedMs()
        )
    }

    if !trusted {
        let hostApp = detectResponsibleHostApp()
        return JSONResult(
            ok: false,
            code: HelperExitCode.missingAccessibility.rawValue,
            error: missingAccessibilityMessage(hostApp: hostApp),
            trusted: false,
            host_app: hostApp,
            submission_state: cmd == "send" ? SubmissionOutcomeState.preSendFailed.rawValue : nil,
            elapsed_ms: elapsedMs()
        )
    }

    // MARK: - conv-status (Strict Read-Only unless explicit whitelist allows single tool approval)

    if cmd == "conv-status" {
        guard let convId = parseFlagValue("--conv-id"), !convId.isEmpty else {
            return JSONResult(ok: false, code: HelperExitCode.invalidArgs.rawValue, error: "conv-status 需要 --conv-id")
        }
        let expectedAccount = parseFlagValue("--expected-account") ?? ""
        let allowTools = Set(parseMultiFlagValues("--allow-tool"))
        let projectDirFlag = parseFlagValue("--project-dir") ?? ""
        let expectedDevInoFlag = parseFlagValue("--expected-dev-ino") ?? ""
        let verifyIdle = hasFlag("--verify-idle")
        var accountVerified = false
        if !expectedAccount.isEmpty {
            let acctNow = resolveAccountAndConnectedFolders()
            if acctNow.state == .ambiguousOrMissing || !matchesExpectedAccount(expectedAccount, actualAccount: acctNow.alias) {
                return JSONResult(
                    ok: false,
                    code: HelperExitCode.accountAmbiguous.rawValue,
                    policy: RunPolicy.strictBackground.rawValue,
                    error: "当前账号与租约账号 \(expectedAccount) 不一致或不可确定，拒绝工具确认等副作用",
                    account_state: acctNow.state.rawValue,
                    active_user_alias: acctNow.alias,
                    conv_id: convId,
                    account_verified: false,
                    elapsed_ms: elapsedMs()
                )
            }
            accountVerified = true
        }
        let appRes = resolveGeminiApp(policy: .strictBackground)
        guard let app = appRes.app else {
            return JSONResult(ok: false, code: appRes.code.rawValue, policy: RunPolicy.strictBackground.rawValue, error: appRes.error, gemini_running: false, conv_id: convId, elapsed_ms: elapsedMs())
        }
        let axApp = AXUIElementCreateApplication(app.processIdentifier)
        let winRes = resolveMainWindow(axApp, app: app, policy: .strictBackground)
        guard winRes.window != nil else {
            return JSONResult(ok: false, code: winRes.code.rawValue, policy: RunPolicy.strictBackground.rawValue, error: winRes.error, gemini_running: true, main_window_available: false, conv_id: convId, elapsed_ms: elapsedMs())
        }
        let sbRes = checkOrEnsureSidebarVisible(axApp, policy: .strictBackground)
        guard sbRes.ok else {
            return JSONResult(ok: false, code: sbRes.code.rawValue, policy: RunPolicy.strictBackground.rawValue, error: sbRes.error, gemini_running: true, main_window_available: true, sidebar_visible: false, conv_id: convId, elapsed_ms: elapsedMs())
        }

        let search = findSidebarConversationWithScroll(axApp, convId: convId)
        defer { restoreSidebarScroll(axApp, search: search) }
        guard let item = search.item else {
            return JSONResult(
                ok: true,
                code: 0,
                policy: RunPolicy.strictBackground.rawValue,
                message: "侧边栏未找到目标会话",
                gemini_running: true,
                conv_id: convId,
                conv_found: false,
                badge: ConversationBadge.unknown.rawValue,
                elapsed_ms: elapsedMs()
            )
        }

        var currentItem = item
        var convFoundNow = true
        var selectedNow = isElementOrRowSelected(currentItem.element)
        var waitingTool: String? = nil
        var approvedTool: String? = nil
        var hasStopOut: Bool? = nil
        var stopButtonState = "unprobed"
        var confirmErr: String? = nil

        func probeStopStrict(_ w: AXUIElement) {
            switch hasStopButtonStrict(w) {
            case .some(true):
                hasStopOut = true
                stopButtonState = "present"
            case .some(false):
                hasStopOut = false
                stopButtonState = "absent"
            case .none:
                hasStopOut = nil
                stopButtonState = "uncertain"
            }
            // 探测结束后必须立即复核同一主窗口、目标会话仍存在、仍处于选中态及最新徽标，防止探测期间失选导致旧选中态漏放！
            guard let wPost = getMainWindow(axApp),
                  CFEqual(wPost, w) else {
                selectedNow = false
                hasStopOut = nil
                stopButtonState = "uncertain"
                return
            }
            guard let afterItem = findSidebarConversationById(wPost, convId: convId) else {
                convFoundNow = false
                selectedNow = false
                hasStopOut = nil
                stopButtonState = "uncertain"
                return
            }
            currentItem = afterItem
            let stillSelected = isElementOrRowSelected(afterItem.element)
            selectedNow = stillSelected
            if !stillSelected {
                hasStopOut = nil
                stopButtonState = "uncertain"
            }
        }

        if currentItem.badge == .needsAttention {
            let sel = selectConversationStrict(axApp, convId: convId, item: currentItem)
            if sel.ok, let wNow = getMainWindow(axApp) {
                if let refreshed = findSidebarConversationById(wNow, convId: convId) {
                    currentItem = refreshed
                    selectedNow = isElementOrRowSelected(refreshed.element)
                } else {
                    selectedNow = false
                }
                if selectedNow {
                    let acctGuard: () -> (error: String, isAccountDrift: Bool)? = {
                        if !expectedAccount.isEmpty {
                            let aNow = resolveAccountAndConnectedFolders()
                            if aNow.state == .ambiguousOrMissing || !matchesExpectedAccount(expectedAccount, actualAccount: aNow.alias) {
                                return ("点击允许前激活账号发生变更或不可确定（要求 \(expectedAccount)），已拒绝自动批准", true)
                            }
                        }
                        guard let wChk = getMainWindow(axApp),
                              let curChk = findSidebarConversationById(wChk, convId: convId),
                              isElementOrRowSelected(curChk.element) else {
                            return ("点击允许前目标会话失去选中态，已拒绝自动批准", false)
                        }
                        return nil
                    }
                    let insp = inspectOrApproveToolConfirmation(
                        wNow,
                        allowedTools: allowTools,
                        projectDir: projectDirFlag,
                        expectedDevIno: expectedDevInoFlag,
                        prePressGuard: acctGuard
                    )
                    if insp.accountDrift {
                        return JSONResult(
                            ok: false,
                            code: HelperExitCode.accountAmbiguous.rawValue,
                            policy: RunPolicy.strictBackground.rawValue,
                            error: insp.error,
                            conv_id: convId,
                            conv_found: true,
                            conv_selected: selectedNow,
                            badge: currentItem.badge.rawValue,
                            account_verified: false,
                            elapsed_ms: elapsedMs()
                        )
                    }
                    waitingTool = insp.detectedToolName
                    approvedTool = insp.approvedToolName
                    confirmErr = insp.error
                    probeStopStrict(wNow)
                }
            }
        } else {
            if verifyIdle && !selectedNow {
                let sel = selectConversationStrict(axApp, convId: convId, item: currentItem)
                if sel.ok, let wNow = getMainWindow(axApp),
                   let refreshed = findSidebarConversationById(wNow, convId: convId) {
                    currentItem = refreshed
                    selectedNow = isElementOrRowSelected(refreshed.element)
                }
            }
            if selectedNow, let wNow = getMainWindow(axApp) {
                if let refreshed = findSidebarConversationById(wNow, convId: convId) {
                    currentItem = refreshed
                    selectedNow = isElementOrRowSelected(refreshed.element)
                } else {
                    selectedNow = false
                }
                if selectedNow {
                    probeStopStrict(wNow)
                }
            }
        }

        // 若启用了 --verify-idle 且传入了 --expected-account，则在完成正文探测后再二次复核账号一致性
        if verifyIdle && !expectedAccount.isEmpty {
            let acctAfter = resolveAccountAndConnectedFolders()
            if acctAfter.state == .ambiguousOrMissing || !matchesExpectedAccount(expectedAccount, actualAccount: acctAfter.alias) {
                return JSONResult(
                    ok: false,
                    code: HelperExitCode.accountAmbiguous.rawValue,
                    policy: RunPolicy.strictBackground.rawValue,
                    error: "空闲核验期间激活账号发生变更或不可确定（要求 \(expectedAccount)）",
                    account_state: acctAfter.state.rawValue,
                    active_user_alias: acctAfter.alias,
                    conv_id: convId,
                    conv_found: true,
                    conv_selected: selectedNow,
                    badge: currentItem.badge.rawValue,
                    account_verified: false,
                    elapsed_ms: elapsedMs()
                )
            }
            accountVerified = true
        }

        let inProg = (currentItem.badge == .inProgress) || (hasStopOut == true)
        return JSONResult(
            ok: true,
            code: 0,
            policy: RunPolicy.strictBackground.rawValue,
            message: "status_ok",
            error: confirmErr,
            gemini_running: true,
            conv_id: convId,
            conv_found: convFoundNow,
            conv_selected: selectedNow,
            badge: convFoundNow ? currentItem.badge.rawValue : ConversationBadge.unknown.rawValue,
            in_progress: convFoundNow ? inProg : false,
            pending_send: convFoundNow && (currentItem.badge == .pendingSend),
            needs_attention: convFoundNow && (currentItem.badge == .needsAttention && approvedTool == nil),
            failed_badge: convFoundNow && (currentItem.badge == .failed),
            has_stop_button: hasStopOut,
            stop_button_state: stopButtonState,
            account_verified: (!expectedAccount.isEmpty ? accountVerified : nil),
            sidebar_desc: currentItem.desc,
            waiting_tool_name: waitingTool,
            tool_allowed: approvedTool,
            elapsed_ms: elapsedMs()
        )
    }

    // MARK: - send (Strict-Background Targeted Conversation Send, Never Pops Folder Menu)

    if cmd == "send" {
        guard let convId = parseFlagValue("--conv-id"), !convId.isEmpty,
              let mountDirRaw = parseFlagValue("--mount-dir"), !mountDirRaw.isEmpty,
              let prompt = parseFlagValue("--prompt"), !prompt.isEmpty else {
            return JSONResult(
                ok: false,
                code: HelperExitCode.invalidArgs.rawValue,
                error: "send 需要 --conv-id、--mount-dir 与 --prompt",
                submission_state: SubmissionOutcomeState.preSendFailed.rawValue
            )
        }
        let skipPostWait = hasFlag("--skip-post-wait")
        let expectedAccount = parseFlagValue("--expected-account") ?? ""
        let mountCanonical = canonicalPath(mountDirRaw)

        let acct = resolveAccountAndConnectedFolders()
        if acct.state == .ambiguousOrMissing {
            return JSONResult(
                ok: false,
                code: HelperExitCode.accountAmbiguous.rawValue,
                policy: RunPolicy.strictBackground.rawValue,
                error: acct.error,
                account_state: acct.state.rawValue,
                submission_state: SubmissionOutcomeState.preSendFailed.rawValue,
                elapsed_ms: elapsedMs()
            )
        }
        guard matchesExpectedAccount(expectedAccount, actualAccount: acct.alias) else {
            return JSONResult(
                ok: false,
                code: HelperExitCode.accountAmbiguous.rawValue,
                policy: RunPolicy.strictBackground.rawValue,
                error: "激活账号已变更为 \(acct.alias ?? "unknown")（租约要求 \(expectedAccount)），发送前中止",
                account_state: acct.state.rawValue,
                active_user_alias: acct.alias,
                mount_dir: mountCanonical,
                submission_state: SubmissionOutcomeState.preSendFailed.rawValue,
                elapsed_ms: elapsedMs()
            )
        }
        guard acct.connectedFolders.contains(mountCanonical) else {
            return JSONResult(
                ok: false,
                code: HelperExitCode.unmountedOrNoSlot.rawValue,
                policy: RunPolicy.strictBackground.rawValue,
                error: "挂载目录 \(mountCanonical) 未在当前账号（\(acct.alias ?? "")）的授权列表中，拒绝发送",
                account_state: acct.state.rawValue,
                active_user_alias: acct.alias,
                mount_dir: mountCanonical,
                submission_state: SubmissionOutcomeState.preSendFailed.rawValue,
                elapsed_ms: elapsedMs()
            )
        }

        let appRes = resolveGeminiApp(policy: .strictBackground)
        guard let app = appRes.app else {
            return JSONResult(ok: false, code: appRes.code.rawValue, policy: RunPolicy.strictBackground.rawValue, error: appRes.error, submission_state: SubmissionOutcomeState.preSendFailed.rawValue, elapsed_ms: elapsedMs())
        }
        let axApp = AXUIElementCreateApplication(app.processIdentifier)
        let winRes = resolveMainWindow(axApp, app: app, policy: .strictBackground)
        guard winRes.window != nil else {
            return JSONResult(ok: false, code: winRes.code.rawValue, policy: RunPolicy.strictBackground.rawValue, error: winRes.error, submission_state: SubmissionOutcomeState.preSendFailed.rawValue, elapsed_ms: elapsedMs())
        }
        let sbRes = checkOrEnsureSidebarVisible(axApp, policy: .strictBackground)
        guard sbRes.ok else {
            return JSONResult(ok: false, code: sbRes.code.rawValue, policy: RunPolicy.strictBackground.rawValue, error: sbRes.error, submission_state: SubmissionOutcomeState.preSendFailed.rawValue, elapsed_ms: elapsedMs())
        }

        let search = findSidebarConversationWithScroll(axApp, convId: convId)
        defer { restoreSidebarScroll(axApp, search: search) }
        guard let item = search.item else {
            return JSONResult(ok: false, code: HelperExitCode.conversationLost.rawValue, policy: RunPolicy.strictBackground.rawValue, error: "侧边栏未找到目标会话 \(convId)", conv_id: convId, conv_found: false, submission_state: SubmissionOutcomeState.preSendFailed.rawValue, elapsed_ms: elapsedMs())
        }

        if item.badge == .inProgress || item.badge == .pendingSend || item.badge == .needsAttention || item.badge == .failed {
            return JSONResult(
                ok: false,
                code: HelperExitCode.slotUnhealthy.rawValue,
                policy: RunPolicy.strictBackground.rawValue,
                error: "目标会话 \(convId) 当前徽标状态为 \(item.badge.rawValue)，拒绝发送",
                conv_id: convId,
                conv_found: true,
                badge: item.badge.rawValue,
                pending_send: (item.badge == .pendingSend),
                submission_state: SubmissionOutcomeState.preSendFailed.rawValue,
                elapsed_ms: elapsedMs()
            )
        }

        let sel = selectConversationStrict(axApp, convId: convId, item: item)
        guard sel.ok, let mwNow = getMainWindow(axApp) else {
            return JSONResult(ok: false, code: HelperExitCode.sendFailed.rawValue, policy: RunPolicy.strictBackground.rawValue, error: "无法确认已选中目标会话 \(convId)", ax_error_code: sel.axErr?.rawValue, conv_id: convId, submission_state: SubmissionOutcomeState.preSendFailed.rawValue, elapsed_ms: elapsedMs())
        }

        if hasStopButtonStrict(mwNow) != false {
            return JSONResult(ok: false, code: HelperExitCode.slotUnhealthy.rawValue, policy: RunPolicy.strictBackground.rawValue, error: "会话 \(convId) 正文存在 stop_button 或 AX 读取不确定，拒绝发送", conv_id: convId, has_stop_button: hasStopButtonStrict(mwNow), submission_state: SubmissionOutcomeState.preSendFailed.rawValue, elapsed_ms: elapsedMs())
        }

        let mountBase = URL(fileURLWithPath: mountCanonical).lastPathComponent
        let dupBase = hasDuplicateFolderBasename(targetCanonical: mountCanonical, connectedFolders: acct.connectedFolders)
        let chipOk = hasExactFolderChip(
            mwNow,
            expectedName: mountBase,
            expectedCanonicalPath: dupBase ? mountCanonical : nil
        )
        guard chipOk else {
            let reason = dupBase
                ? "检测到多个已授权目录重名「\(mountBase)」且界面未暴露完整路径，为防跨项目串话拒绝发送"
                : "会话 \(convId) 未挂载预期根目录标签「\(mountBase)」，拒绝发送"
            return JSONResult(
                ok: false,
                code: HelperExitCode.unmountedOrNoSlot.rawValue,
                policy: RunPolicy.strictBackground.rawValue,
                error: reason,
                mount_dir: mountCanonical,
                conv_id: convId,
                submission_state: SubmissionOutcomeState.preSendFailed.rawValue,
                elapsed_ms: elapsedMs()
            )
        }

        let sub = submitPromptStrict(
            axApp,
            convId: convId,
            prompt: prompt,
            skipPostWait: skipPostWait,
            expectedAccount: expectedAccount,
            mountCanonical: mountCanonical
        )
        return JSONResult(
            ok: sub.state == .confirmed,
            code: sub.code.rawValue,
            policy: RunPolicy.strictBackground.rawValue,
            message: sub.state == .confirmed ? "sent_confirmed" : sub.state.rawValue,
            error: sub.error,
            ax_error_code: sub.axError?.rawValue,
            account_state: acct.state.rawValue,
            active_user_alias: acct.alias,
            mount_dir: mountCanonical,
            conv_id: convId,
            conv_found: true,
            pending_send: (sub.state == .pendingSend),
            submission_state: sub.state.rawValue,
            draft_protected: sub.draftProtected,
            draft_len: sub.draftLen > 0 ? sub.draftLen : nil,
            elapsed_ms: elapsedMs()
        )
    }

    // MARK: - stop (Strict Targeted Stop: Never Confuses pendingSend/unknown with Stopped!)

    if cmd == "stop" {
        guard let convId = parseFlagValue("--conv-id"), !convId.isEmpty else {
            return JSONResult(ok: false, code: HelperExitCode.invalidArgs.rawValue, error: "stop 需要 --conv-id", stopped: false)
        }
        let expectedAccount = parseFlagValue("--expected-account") ?? ""
        if !expectedAccount.isEmpty {
            let acctNow = resolveAccountAndConnectedFolders()
            if acctNow.state == .ambiguousOrMissing || !matchesExpectedAccount(expectedAccount, actualAccount: acctNow.alias) {
                return JSONResult(
                    ok: false,
                    code: HelperExitCode.accountAmbiguous.rawValue,
                    policy: RunPolicy.strictBackground.rawValue,
                    error: "当前账号与租约账号 \(expectedAccount) 不一致或不可确定，拒绝操作 stop",
                    account_state: acctNow.state.rawValue,
                    active_user_alias: acctNow.alias,
                    conv_id: convId,
                    stopped: false,
                    elapsed_ms: elapsedMs()
                )
            }
        }
        let waitSec = Double(parseFlagValue("--wait-sec") ?? "") ?? 15.0
        let appRes = resolveGeminiApp(policy: .strictBackground)
        guard let app = appRes.app else {
            return JSONResult(ok: false, code: appRes.code.rawValue, policy: RunPolicy.strictBackground.rawValue, error: appRes.error, conv_id: convId, stopped: false, elapsed_ms: elapsedMs())
        }
        let axApp = AXUIElementCreateApplication(app.processIdentifier)
        let winRes = resolveMainWindow(axApp, app: app, policy: .strictBackground)
        guard winRes.window != nil else {
            return JSONResult(ok: false, code: winRes.code.rawValue, policy: RunPolicy.strictBackground.rawValue, error: winRes.error, conv_id: convId, stopped: false, elapsed_ms: elapsedMs())
        }
        let sbRes = checkOrEnsureSidebarVisible(axApp, policy: .strictBackground)
        guard sbRes.ok else {
            return JSONResult(ok: false, code: sbRes.code.rawValue, policy: RunPolicy.strictBackground.rawValue, error: sbRes.error, conv_id: convId, stopped: false, elapsed_ms: elapsedMs())
        }

        let search = findSidebarConversationWithScroll(axApp, convId: convId)
        defer { restoreSidebarScroll(axApp, search: search) }
        guard let item = search.item else {
            return JSONResult(ok: false, code: HelperExitCode.conversationLost.rawValue, policy: RunPolicy.strictBackground.rawValue, error: "未找到会话 \(convId)", conv_id: convId, conv_found: false, stopped: false, elapsed_ms: elapsedMs())
        }

        // pendingSend 或 unknown（如 AX 属性读取失败）无法确认停止，直接返回 stopped=false 交由上层隔离！
        if item.badge == .pendingSend || item.badge == .unknown {
            return JSONResult(
                ok: false,
                code: HelperExitCode.submissionUnknown.rawValue,
                policy: RunPolicy.strictBackground.rawValue,
                error: "会话当前状态为 \(item.badge.rawValue)，无法确认已停止，交由上层隔离",
                conv_id: convId,
                conv_found: true,
                badge: item.badge.rawValue,
                pending_send: (item.badge == .pendingSend),
                stopped: false,
                elapsed_ms: elapsedMs()
            )
        }

        let sel = selectConversationStrict(axApp, convId: convId, item: item)
        guard sel.ok, let mw = getMainWindow(axApp) else {
            return JSONResult(ok: false, code: HelperExitCode.sendFailed.rawValue, policy: RunPolicy.strictBackground.rawValue, error: "未能切入目标会话 \(convId)", conv_id: convId, stopped: false, elapsed_ms: elapsedMs())
        }

        // 切入后重新 fresh 读取目标会话选中态、徽标与 stop_button（绝不沿用切换前缓存状态！）
        guard let freshItem = findSidebarConversationById(mw, convId: convId),
              isElementOrRowSelected(freshItem.element),
              freshItem.badge != .pendingSend,
              freshItem.badge != .unknown else {
            return JSONResult(ok: false, code: HelperExitCode.submissionUnknown.rawValue, policy: RunPolicy.strictBackground.rawValue, error: "切入后会话未选中或处于 pendingSend/unknown，无法确认停止", conv_id: convId, stopped: false, elapsed_ms: elapsedMs())
        }

        guard let stopStateNow = hasStopButtonStrict(mw) else {
            return JSONResult(ok: false, code: HelperExitCode.submissionUnknown.rawValue, policy: RunPolicy.strictBackground.rawValue, error: "无法可靠读取正文 stop_button 状态，拒绝假报停止", conv_id: convId, stopped: false, elapsed_ms: elapsedMs())
        }
        // 所有成功停止路径（包括初始已见无 stop_button 的场景）统一经过下方连续两拍稳定验证，绝不单拍捷径放行！
        if stopStateNow == true,
           let content = findContentContainer(mw),
           let sbtn = axFind(content, maxDepth: 14, pred: { axString($0, "AXIdentifier") == "stop_button" }) {
            if !expectedAccount.isEmpty {
                let acctStop = resolveAccountAndConnectedFolders()
                if acctStop.state == .ambiguousOrMissing || !matchesExpectedAccount(expectedAccount, actualAccount: acctStop.alias) {
                    return JSONResult(ok: false, code: HelperExitCode.accountAmbiguous.rawValue, policy: RunPolicy.strictBackground.rawValue, error: "点击 stop 前账号发生漂移或不可确定，拒绝操作", conv_id: convId, stopped: false, elapsed_ms: elapsedMs())
                }
            }
            guard let wPreStop = getMainWindow(axApp),
                  let selPreStop = findSidebarConversationById(wPreStop, convId: convId),
                  isElementOrRowSelected(selPreStop.element) else {
                return JSONResult(ok: false, code: HelperExitCode.submissionUnknown.rawValue, policy: RunPolicy.strictBackground.rawValue, error: "点击 stop 前目标会话失去选中态，拒绝操作", conv_id: convId, stopped: false, elapsed_ms: elapsedMs())
            }
            let perr = axPress(sbtn)
            if perr != .success {
                return JSONResult(ok: false, code: HelperExitCode.sendFailed.rawValue, policy: RunPolicy.strictBackground.rawValue, error: "点击 stop_button 失败", ax_error_code: perr.rawValue, conv_id: convId, stopped: false, elapsed_ms: elapsedMs())
            }
        }
        var lastBadge: ConversationBadge = .unknown
        var lastHasStop: Bool? = nil
        var lastSidebarDesc: String? = nil
        var sawUncertain = false
        var stableStreak = 0
        let stoppedOk = waitUntil(timeoutSec: max(1.0, waitSec), intervalMs: 200) {
            guard let wNow = getMainWindow(axApp),
                  let cur = findSidebarConversationById(wNow, convId: convId),
                  isElementOrRowSelected(cur.element) else {
                lastBadge = .unknown
                lastHasStop = nil
                sawUncertain = true
                return true // 立即中止等待并判定失败，绝不允许后续侥幸放行！
            }
            lastBadge = cur.badge
            lastSidebarDesc = cur.desc
            if cur.badge == .pendingSend || cur.badge == .unknown {
                sawUncertain = true
                return true
            }
            guard let hasStopNow = hasStopButtonStrict(wNow) else {
                lastHasStop = nil
                sawUncertain = true
                return true
            }
            lastHasStop = hasStopNow
            if !hasStopNow && isStableStoppedBadge(cur.badge) {
                stableStreak += 1
                return stableStreak >= 2
            }
            stableStreak = 0
            return false
        }
        if stoppedOk && !sawUncertain && stableStreak >= 2 && !expectedAccount.isEmpty {
            let acctEnd = resolveAccountAndConnectedFolders()
            if acctEnd.state == .ambiguousOrMissing || !matchesExpectedAccount(expectedAccount, actualAccount: acctEnd.alias) {
                return JSONResult(
                    ok: false,
                    code: HelperExitCode.accountAmbiguous.rawValue,
                    policy: RunPolicy.strictBackground.rawValue,
                    error: "停止确认结束前账号发生漂移或不可确定，拒绝确认停止",
                    conv_id: convId,
                    stopped: false,
                    elapsed_ms: elapsedMs()
                )
            }
        }
        let finalStopped = stoppedOk && !sawUncertain && stableStreak >= 2
        let stopBtnStateOut: String = {
            if let hs = lastHasStop { return hs ? "present" : "absent" }
            return "uncertain"
        }()
        return JSONResult(
            ok: finalStopped,
            code: finalStopped ? 0 : HelperExitCode.submissionUnknown.rawValue,
            policy: RunPolicy.strictBackground.rawValue,
            message: finalStopped ? "stopped_confirmed" : (sawUncertain ? "stop_uncertain_state" : "stop_timeout"),
            error: finalStopped ? nil : "等待停止确认失败（最新徽标：\(lastBadge.rawValue)，stop_button=\(stopBtnStateOut)，uncertain=\(sawUncertain)），交由上层隔离",
            conv_id: convId,
            conv_found: true,
            badge: lastBadge.rawValue,
            pending_send: (lastBadge == .pendingSend),
            has_stop_button: lastHasStop,
            stop_button_state: stopBtnStateOut,
            sidebar_desc: lastSidebarDesc,
            stopped: finalStopped,
            elapsed_ms: elapsedMs()
        )
    }

    // MARK: - prepare-slot (Explicit Maintenance Only — Refused Under strict-background!)

    if cmd == "prepare-slot" {
        guard policy == .explicitSetup else {
            return JSONResult(
                ok: false,
                code: HelperExitCode.strictBackgroundBlocked.rawValue,
                policy: policy.rawValue,
                error: "prepare-slot 会操作文件夹菜单，strict-background 策略下禁止执行；必须显式传 --policy explicit-setup",
                elapsed_ms: elapsedMs()
            )
        }
        guard let mountRaw = parseFlagValue("--mount-dir"), !mountRaw.isEmpty,
              let projRaw = parseFlagValue("--project-dir"), !projRaw.isEmpty else {
            return JSONResult(ok: false, code: HelperExitCode.invalidArgs.rawValue, error: "prepare-slot 需要 --mount-dir 与 --project-dir")
        }
        let mountCanonical = canonicalPath(mountRaw)
        let projCanonical = canonicalPath(projRaw)
        let acct = resolveAccountAndConnectedFolders()
        if acct.state == .ambiguousOrMissing {
            return JSONResult(ok: false, code: HelperExitCode.accountAmbiguous.rawValue, policy: policy.rawValue, error: acct.error, elapsed_ms: elapsedMs())
        }
        guard acct.connectedFolders.contains(mountCanonical), isPath(projCanonical, under: mountCanonical) else {
            return JSONResult(ok: false, code: HelperExitCode.unmountedOrNoSlot.rawValue, policy: policy.rawValue, error: "挂载目录未授权或项目不在挂载目录内", mount_dir: mountCanonical, target_dir: projCanonical, elapsed_ms: elapsedMs())
        }

        let appRes = resolveGeminiApp(policy: .explicitSetup)
        guard let app = appRes.app else {
            return JSONResult(ok: false, code: appRes.code.rawValue, policy: policy.rawValue, error: appRes.error, elapsed_ms: elapsedMs())
        }
        let axApp = AXUIElementCreateApplication(app.processIdentifier)
        let winRes = resolveMainWindow(axApp, app: app, policy: .explicitSetup)
        guard let mw = winRes.window else {
            return JSONResult(ok: false, code: winRes.code.rawValue, policy: policy.rawValue, error: winRes.error, elapsed_ms: elapsedMs())
        }
        let sbRes = checkOrEnsureSidebarVisible(axApp, policy: .explicitSetup)
        guard sbRes.ok else {
            return JSONResult(ok: false, code: sbRes.code.rawValue, policy: policy.rawValue, error: sbRes.error, elapsed_ms: elapsedMs())
        }

        let beforeIds = Set(listSidebarConversations(mw).map { $0.id })
        let snap = captureDesktopSnapshot(app: app, mw: mw)
        var restoreSteps: [String] = []
        var restored = false
        func restoreOnce() {
            if !restored {
                restoreSteps = restoreDesktopSnapshot(snap, app: app, axApp: axApp)
                restored = true
            }
        }
        defer { restoreOnce() }

        guard startNewTaskExplicit(axApp, mw) else {
            restoreOnce()
            return JSONResult(ok: false, code: HelperExitCode.strictBackgroundBlocked.rawValue, policy: policy.rawValue, error: "新建任务模式对话失败", desktop_restored: restored, restore_steps: restoreSteps, elapsed_ms: elapsedMs())
        }
        let dupBasePrep = hasDuplicateFolderBasename(targetCanonical: mountCanonical, connectedFolders: acct.connectedFolders)
        let bindRes = bindAuthorizedFolderViaMenuExplicit(
            axApp,
            mountCanonical: mountCanonical,
            hasDuplicateBasename: dupBasePrep
        )
        restoreOnce()
        guard bindRes.ok else {
            return JSONResult(ok: false, code: HelperExitCode.unmountedOrNoSlot.rawValue, policy: policy.rawValue, error: bindRes.error, desktop_restored: restored, restore_steps: restoreSteps, elapsed_ms: elapsedMs())
        }

        let requestedNameRaw = parseFlagValue("--name") ?? ""
        let defaultProjName = URL(fileURLWithPath: projCanonical).lastPathComponent
        let targetSlotName = sanitizeSlotTitle(
            requestedNameRaw.isEmpty ? "[GA] \(defaultProjName.isEmpty ? "project" : defaultProjName)" : requestedNameRaw
        )
        let initPrompt = "\(targetSlotName) 专属后台任务槽位初始化（project=\(projCanonical), mount=\(mountCanonical)），请只回复 OK，不要修改任何文件。"
        let sub = submitPromptStrict(axApp, convId: "", prompt: initPrompt, skipPostWait: false)
        guard sub.state == .confirmed else {
            return JSONResult(ok: false, code: sub.code.rawValue, policy: policy.rawValue, error: sub.error ?? "槽位初始化发送未确认", submission_state: sub.state.rawValue, desktop_restored: restored, restore_steps: restoreSteps, elapsed_ms: elapsedMs())
        }

        // 严格唯一归属校验：仅接受恰好 1 个新增且当前处于选中态的新会话；若有多个新增，绝不任选，全部上报 candidate_conv_ids 供上层隔离！
        var newConvId = ""
        var candidateIds: [String] = []
        var ambiguousAdded = false
        _ = waitUntil(timeoutSec: 6.0, intervalMs: 120) {
            guard let w2 = getMainWindow(axApp) else { return false }
            let added = listSidebarConversations(w2).filter { !beforeIds.contains($0.id) }
            if added.isEmpty { return false }
            candidateIds = added.map { $0.id }
            if added.count > 1 {
                ambiguousAdded = true
                return true
            }
            if let only = added.first, isElementOrRowSelected(only.element) {
                newConvId = only.id
                return true
            }
            return false
        }
        guard !ambiguousAdded, !newConvId.isEmpty else {
            return JSONResult(
                ok: false,
                code: HelperExitCode.slotUnhealthy.rawValue,
                policy: policy.rawValue,
                error: ambiguousAdded
                    ? "初始化后侧边栏出现多个新会话 ID（\(candidateIds.count) 个），无法唯一归属，已上报全部候选 ID 供隔离"
                    : "初始化已发送但未在侧边栏识别到唯一选中的新 conv_id，拒绝登记槽位",
                candidate_conv_ids: candidateIds.isEmpty ? nil : candidateIds,
                submission_state: SubmissionOutcomeState.submissionUnknown.rawValue,
                desktop_restored: restored,
                restore_steps: restoreSteps,
                elapsed_ms: elapsedMs()
            )
        }

        usleep(350_000)
        let idleReady = waitUntil(timeoutSec: 25.0, intervalMs: 250) {
            guard let w3 = getMainWindow(axApp),
                  let cur = findSidebarConversationById(w3, convId: newConvId),
                  isElementOrRowSelected(cur.element) else { return false }
            if !isStableStoppedBadge(cur.badge) || cur.badge == .failed {
                return false
            }
            return hasStopButtonStrict(w3) == false
        }
        guard idleReady else {
            return JSONResult(
                ok: false,
                code: HelperExitCode.slotUnhealthy.rawValue,
                policy: policy.rawValue,
                error: "槽位初始化回复在 25s 内未结束，已上报 conv_id 供上层隔离",
                conv_id: newConvId,
                submission_state: SubmissionOutcomeState.submissionUnknown.rawValue,
                desktop_restored: restored,
                restore_steps: restoreSteps,
                elapsed_ms: elapsedMs()
            )
        }

        // 在同一次 explicit-setup 维护窗口内尝试精确重命名侧边栏会话；若 UI 改版失败则安全降级不阻断建槽！
        let renameSnap = captureDesktopSnapshot(app: app, mw: mw)
        let renameRes = renameConversationExplicit(axApp, convId: newConvId, title: targetSlotName)
        let renameRestore = restoreDesktopSnapshot(renameSnap, app: app, axApp: axApp)
        let allRestoreSteps = restoreSteps + renameRestore
        let fallbackDesc = (renameRes.sidebarDesc ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let finalDisplayName = renameRes.ok ? (renameRes.appliedTitle ?? targetSlotName) : fallbackDesc

        return JSONResult(
            ok: true,
            code: 0,
            policy: policy.rawValue,
            message: "slot_ready",
            account_state: acct.state.rawValue,
            active_user_alias: acct.alias,
            mount_dir: mountCanonical,
            target_dir: projCanonical,
            conv_id: newConvId,
            conv_found: true,
            sidebar_desc: renameRes.sidebarDesc,
            display_name: finalDisplayName,
            renamed: renameRes.ok,
            rename_warning: renameRes.warning,
            desktop_restored: restored || !renameRestore.isEmpty,
            restore_steps: allRestoreSteps,
            elapsed_ms: elapsedMs()
        )
    }

    // MARK: - rename-slot (Explicit Maintenance Only — Refused Under strict-background!)

    if cmd == "rename-slot" {
        guard policy == .explicitSetup else {
            return JSONResult(
                ok: false,
                code: HelperExitCode.strictBackgroundBlocked.rawValue,
                policy: policy.rawValue,
                error: "rename-slot 会操作侧边栏上下文菜单与重命名弹窗，strict-background 策略下禁止执行；必须显式传 --policy explicit-setup",
                elapsed_ms: elapsedMs()
            )
        }
        guard let convId = parseFlagValue("--conv-id"), !convId.isEmpty,
              let rawName = parseFlagValue("--name"), !rawName.isEmpty else {
            return JSONResult(ok: false, code: HelperExitCode.invalidArgs.rawValue, error: "rename-slot 需要 --conv-id 与 --name")
        }
        let cleanName = sanitizeSlotTitle(rawName)
        guard !cleanName.isEmpty else {
            return JSONResult(ok: false, code: HelperExitCode.invalidArgs.rawValue, error: "rename-slot 的 --name 清洗后不能为空")
        }
        let expectedAcct = parseFlagValue("--expected-account") ?? ""
        let acct = resolveAccountAndConnectedFolders()
        if !expectedAcct.isEmpty {
            if acct.state == .ambiguousOrMissing || !matchesExpectedAccount(expectedAcct, actualAccount: acct.alias) {
                return JSONResult(
                    ok: false,
                    code: HelperExitCode.accountAmbiguous.rawValue,
                    policy: policy.rawValue,
                    error: "活跃账号与槽位所属账号不一致（期望 \(expectedAcct)，实际 \(acct.alias ?? "unknown")）",
                    account_state: acct.state.rawValue,
                    active_user_alias: acct.alias,
                    conv_id: convId,
                    account_verified: false,
                    elapsed_ms: elapsedMs()
                )
            }
        }
        let appRes = resolveGeminiApp(policy: .explicitSetup)
        guard let app = appRes.app else {
            return JSONResult(ok: false, code: appRes.code.rawValue, policy: policy.rawValue, error: appRes.error, elapsed_ms: elapsedMs())
        }
        let axApp = AXUIElementCreateApplication(app.processIdentifier)
        let winRes = resolveMainWindow(axApp, app: app, policy: .explicitSetup)
        guard let mw = winRes.window else {
            return JSONResult(ok: false, code: winRes.code.rawValue, policy: policy.rawValue, error: winRes.error, elapsed_ms: elapsedMs())
        }
        let sbRes = checkOrEnsureSidebarVisible(axApp, policy: .explicitSetup)
        guard sbRes.ok else {
            return JSONResult(ok: false, code: sbRes.code.rawValue, policy: policy.rawValue, error: sbRes.error, elapsed_ms: elapsedMs())
        }

        let snap = captureDesktopSnapshot(app: app, mw: mw)
        var restoreSteps: [String] = []
        var restored = false
        func restoreOnce() {
            if !restored {
                restoreSteps = restoreDesktopSnapshot(snap, app: app, axApp: axApp)
                restored = true
            }
        }
        defer { restoreOnce() }

        let renameRes = renameConversationExplicit(axApp, convId: convId, title: cleanName)
        restoreOnce()
        guard renameRes.ok else {
            return JSONResult(
                ok: false,
                code: HelperExitCode.slotUnhealthy.rawValue,
                policy: policy.rawValue,
                error: renameRes.warning ?? "重命名会话失败",
                account_state: acct.state.rawValue,
                active_user_alias: acct.alias,
                conv_id: convId,
                sidebar_desc: renameRes.sidebarDesc,
                renamed: false,
                rename_warning: renameRes.warning,
                desktop_restored: restored,
                restore_steps: restoreSteps,
                elapsed_ms: elapsedMs()
            )
        }
        return JSONResult(
            ok: true,
            code: 0,
            policy: policy.rawValue,
            message: "slot_renamed",
            account_state: acct.state.rawValue,
            active_user_alias: acct.alias,
            conv_id: convId,
            conv_found: true,
            account_verified: !expectedAcct.isEmpty ? true : nil,
            sidebar_desc: renameRes.sidebarDesc,
            display_name: renameRes.appliedTitle ?? cleanName,
            renamed: true,
            desktop_restored: restored,
            restore_steps: restoreSteps,
            elapsed_ms: elapsedMs()
        )
    }

    return JSONResult(ok: false, code: HelperExitCode.invalidArgs.rawValue, error: "未知子命令：\(cmd)")
}
